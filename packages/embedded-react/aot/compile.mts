/*
 * Copyright 2026 Cory Lamming
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/*
 * `npm run aot [demo]` — the Flow B ahead-of-time compiler.
 *
 * Compiles a demo's JSX to a package (dist/app.erpkg) that the Flow B runtime verifies and runs: no QuickJS, no JS
 * at runtime. The program builds the engine node tree and wires state + events, so it fits an MCU with only
 * internal RAM.
 *
 * Supported subset (grows demo by demo; unsupported syntax throws "AOT: ..."):
 *   - View / Text / Pressable / TouchableOpacity / Image / ScrollView elements
 *   - StyleSheet + inline styles → ERProps (static values)
 *   - text with literal + {interpolation} segments (interpolations may reference state)
 *   - useState(initial) → state slots; on* handlers (onPress/onPressIn/onPressOut/onLongPress) → functions
 *   - setState(value) and setState(prev => expr); a small expression subset (literals, identifiers,
 *     + - * / %, comparisons, ?:)
 *
 * The compiler tracks which nodes depend on which state, so a state change re-sets ONLY the dependent
 * nodes — no diffing, no reconciler. See the root README (Flow B).
 *
 *   npm run aot                      # default demo (thermostat) — but use a minimal demo for the slice
 *   npm run aot -- watch-face        # a specific demo by folder name
 *   npm run aot -- <demo> --screen 240x320  # the panels the package keeps layouts for
 *
 * This file is the entry: compilePackage(src) compiles a source string (pure, so it can be unit-tested on
 * inline JSX), and the CLI at the bottom reads a demo's App.jsx and writes dist/app.erpkg. The
 * compiler itself lives in compiler/, one module per stage. The pipeline: parse the App.jsx → collect
 * the module's component, state, hooks & refs → lower each piece (expressions, styles/text, handlers,
 * nodes) → widen the slots that hold 64 bits and type the app → check it → write it as a package.
 *
 *   compiler/options.mts         resolveOptions — screen size + buffer caps, from opts, then ER_AOT_*
 *   compiler/types.mts           the types the stages share (Env, StatementContext, state/ref records)
 *   compiler/out.mts             Out — the handlers, effects and drawings lowering collects
 *   compiler/diagnostics.mts     aotError / withLoc / formatAotError — locate + hint unsupported syntax
 *   compiler/static-eval.mts     evalStatic — fold the compile-time-constant subset (styles, initials)
 *   compiler/expressions.mts     lowerExprWide — lower a JS expression (state/props/refs) to the IR
 *   compiler/ir/*.mts            the IR the stages lower to (ir/app.mts: the whole lowered app)
 *   compiler/parse.mts           parseApp — JSX/TSX source → AST (types stripped, `undefined` normalized)
 *   compiler/link.mts            linkApp — merge the app's own files the entry imports into its program
 *   compiler/collect.mts         moduleScope + collect{State, Components, Callbacks, Memos, Effects}
 *   compiler/animations.mts      collect{Anims,Refs}, Easing, interpolate, Animated.start() chains
 *   compiler/style-text.mts      attrExpr, collectStyleAssigns, buildText / text spans
 *   compiler/handlers.mts        on* arrow → statements (setters, refs, timers, effects, updateVector)
 *   compiler/pan-responder.mts   PanResponder.create → engine responder queries + events
 *   compiler/control-flow.mts    components / conditionals / .map — all UNROLL at compile time
 *   compiler/svg.mts             <Svg> subtree → flattenSvg ops/paints → er_node_set_vector_ops
 *   compiler/nodes.mts           emitNode — the element dispatcher + the generic host node
 *   compiler/elements/*.mts      typed components: Dial / Switch / TextInput / Modal / FlatList / …
 *   compiler/keyboard.mts        setKeyboardConfig({...}) → the keyboard config
 *   compiler/native-modules.mts  nativeModule() declarations and their interfaces → native calls
 *   compiler/lower.mts           lowerApp — run the stages above over the parsed app
 *   compiler/typing.mts          what lowering holds in place of a typed value, for the typing pass to fill in
 *   compiler/check.mts           the typing and check passes — what lowering recorded, run in order
 *   compiler/package/*.mts       the package backend: the IR as a Flow B program, its container and report
 *
 * The compiler is TypeScript (.mts), which Node runs by stripping the types. tools/stage-npm-package.mts
 * compiles it to JavaScript for the npm package.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {writeFileSync, mkdirSync, existsSync, readdirSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {readApp} from './app-files.mts';
import {bakePackageAssets} from './package-assets.mts';
import {
  appNeeds,
  budgetWarning,
  fitFlagsReport,
  needsReport,
} from './size-report.mts';
import {formatAotError} from './compiler/diagnostics.mts';
import {resolveOptions} from './compiler/options.mts';
import {bakeSvgArtifacts} from './compiler/collect.mts';
import {bakeSvgTextPaths} from './svg-text-elements.mts';
import {nativeHeaders} from './compiler/native-header.mts';
import {readModuleFile, readNativeFiles} from './compiler/native-files.mts';
import {demoFile} from './demo-file.mts';
import {
  assemblePackage,
  bakePackage,
  compilePanel,
  packPackage,
  resourceReport,
} from './compiler/package/assemble.mts';
import {placeOf, readDebugFile} from './compiler/package/debug-file.mts';
import {MAX_LAYOUTS, runCheck} from './compiler/package/checks.mts';
import {SizeSearch} from './compiler/package/layouts.mts';
import type {
  CompileOptions,
  ResolvedOptions,
  Screen,
} from './compiler/options.mts';
import type {
  PackageResult,
  PanelProgram,
} from './compiler/package/assemble.mts';
import type {LayoutCheck} from './compiler/package/checks.mts';
import type {Locate} from '../assets/bundle-positions.mts';
import type {PackageAssets} from './package-assets.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

const aotDirectory = dirname(fileURLToPath(import.meta.url)); // packages/embedded-react/aot
const repositoryRoot = resolve(aotDirectory, '../../..');
const demosDirectory = resolve(repositoryRoot, 'demos');
const distDirectory = resolve(aotDirectory, '..', 'dist');

/** Where the search for an app's layouts starts. */
const FIRST_SIZE: Screen = {width: 240, height: 320};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

export {
  bakePackage,
  bakeSvgArtifacts,
  bakeSvgTextPaths,
  nativeHeaders,
  packPackage,
  placeOf,
  readApp,
  readDebugFile,
  readModuleFile,
  readNativeFiles,
  resourceReport,
};

/**
 * Runs a compilation, annotating an AOT error with file:line:col + a source code-frame (+ hint) so the failure
 * points at the exact unsupported construct.
 *
 * @param source  The App.jsx/App.tsx source text.
 * @param demo  Demo name, for the file the error names when opts has none.
 * @param options  The compile's options.
 * @param resolved  The same options, resolved.
 * @param compile  The compile.
 *
 * @returns What the compile produced.
 */
function compileLocated<Result>(
  source: string,
  demo: string,
  options: CompileOptions,
  resolved: ResolvedOptions,
  compile: () => Result,
): Result {
  try {
    return compile();
  } catch (error: any) {
    // Point an AOT error at its place in the source; any other error passes through unchanged.
    if (
      error &&
      typeof error.message === 'string' &&
      error.message.startsWith('AOT:')
    ) {
      throw formatAotError(
        error,
        source,
        options.filename || `demos/${demo}/App.jsx`,
        resolved,
      );
    }

    throw error;
  }
}

/**
 * The sizes a package build was told to keep layouts for: options.screens, options.screen or ER_AOT_SCREEN_W/H.
 *
 * @param options  The build's options.
 *
 * @returns The sizes, or null to find every layout.
 */
function requestedScreens(options: CompileOptions): Screen[] | null {
  if (options.screens?.length) return options.screens;
  if (options.screen) return [options.screen];
  const fromEnv = (name: string): boolean =>
    (process.env[name] ?? '').trim() !== '';
  return fromEnv('ER_AOT_SCREEN_W') || fromEnv('ER_AOT_SCREEN_H')
    ? [resolveOptions(options).screen]
    : null;
}

/**
 * The error for an app with too many layouts, naming the value that took the most different values across them.
 *
 * @param panels  The layouts so far.
 * @param named  The build names its panels already.
 *
 * @returns The error.
 */
function tooManyLayouts(panels: PanelProgram[], named: boolean): Error {
  const values = new Map<string, Set<unknown>>();
  for (const {assumptions} of panels) {
    for (const assumption of assumptions) {
      const source = assumption.source ?? 'a value derived from `screen`';
      const seen = values.get(source) ?? new Set<unknown>();
      seen.add(assumption.kind === 'value' ? assumption.value : seen.size);
      values.set(source, seen);
    }
  }
  const [worst] = [...values].sort(
    ([, left], [, right]) => right.size - left.size,
  )[0] ?? ['the app'];
  return new Error(
    `AOT: this app needs more than ${MAX_LAYOUTS} layouts, because \`${worst}\` changes what is compiled at ` +
      'too many sizes.\n\nA breakpoint picks between a few layouts; a value worked out from `screen` belongs in ' +
      'a style, which boot works out. ' +
      (named
        ? 'Or name fewer panels.'
        : 'To build for fixed panels, name them: --screen 240x320,800x480.'),
  );
}

/**
 * Public entry for the package output: compile JSX source to a Flow B program section, and its debug section.
 *
 * With no sizes named, it finds the app's layouts: it compiles one, finds a size that layout's check rejects, and
 * compiles again until every size has a layout. Named sizes keep only the layouts they pick. An AOT error is annotated
 * with file:line:col + a source code-frame (+ hint), so the failure points at the exact unsupported construct.
 *
 * @param source  The App.jsx/App.tsx source text.
 * @param demo  Demo name, for the file an error names when opts has none.
 * @param compileOptions  filename, sourceFiles, svgArtifacts, ts, screens, release, and the screen and caps resolveOptions documents.
 *
 * @returns The program and debug sections, and what the package holds.
 */
export function compilePackage(
  source: string,
  demo = 'app',
  compileOptions: CompileOptions = {},
): PackageResult {
  const panels: PanelProgram[] = [];
  const checks = (): LayoutCheck[] =>
    panels.map(panel => panel.program.panels[0].check);
  const compileAt = (screen: Screen, searched: boolean): void => {
    const options = resolveOptions({...compileOptions, screen});
    const resolved: ResolvedOptions = searched
      ? {...options, screenFrom: 'search'}
      : options;
    panels.push(
      compileLocated(source, demo, compileOptions, resolved, () =>
        compilePanel(source, resolved),
      ),
    );
  };

  const requested = requestedScreens(compileOptions);
  if (requested) {
    const seen = new Set<string>();
    for (const screen of requested) {
      const {width, height} = resolveOptions({
        ...compileOptions,
        screen,
      }).screen;
      const size = `${width}x${height}`;
      if (seen.has(size)) {
        throw new Error(`AOT: the panel ${size} is listed twice`);
      }
      seen.add(size);
      if (!checks().some(check => runCheck(check, width, height))) {
        if (panels.length === MAX_LAYOUTS) throw tooManyLayouts(panels, true);
        compileAt({width, height}, false);
      }
    }
  } else {
    const search = new SizeSearch();
    let next: ReturnType<SizeSearch['next']> = FIRST_SIZE;
    while (next && next !== 'gave-up') {
      if (panels.length === MAX_LAYOUTS) throw tooManyLayouts(panels, false);
      compileAt(next, true);
      if (!runCheck(checks().at(-1)!, next.width, next.height)) {
        throw new Error(
          `AOT: the layout for ${next.width}x${next.height} doesn't take that size. This is a compiler bug.`,
        );
      }
      next = search.next(checks());
    }
    if (next === 'gave-up') {
      throw new Error(
        "AOT: can't tell which layouts this app needs: its checks are too intricate to work out for every size. " +
          'Name the panels it runs on: --screen 240x320,800x480.',
      );
    }
  }

  return assemblePackage(panels, compileOptions.release);
}

// CLI entry (`node aot/compile.mts [demo]`), only when run directly: compile a demo into dist/app.erpkg.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  // Find the demo's App.tsx or App.jsx, listing the available demos when it is missing.
  const commandArguments = process.argv.slice(2);
  const screenAt = commandArguments.indexOf('--screen');
  const screens =
    screenAt < 0
      ? undefined
      : (commandArguments[screenAt + 1] ?? '').split(',').map(size => {
          const match = /^([1-9]\d*)x([1-9]\d*)$/i.exec(size);
          if (!match) {
            console.error(
              `AOT: --screen expects <width>x<height> (e.g. --screen 240x320), got: ${commandArguments[screenAt + 1] ?? '(nothing)'}`,
            );
            process.exit(1);
          }
          return {width: Number(match[1]), height: Number(match[2])};
        });
  const demo =
    commandArguments.find(
      (argument, index) =>
        !argument.startsWith('--') && (screenAt < 0 || index !== screenAt + 1),
    ) ||
    process.env.DEMO ||
    'thermostat';
  const appPath = demoFile(resolve(demosDirectory, demo), 'App');
  const availableDemos = existsSync(demosDirectory)
    ? readdirSync(demosDirectory, {withFileTypes: true})
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
    : [];
  if (!existsSync(appPath)) {
    console.error(
      `AOT: demo "${demo}" not found (expected ${appPath}). Available: ${availableDemos.join(', ') || '(none)'}`,
    );
    process.exit(1);
  }

  // Compile the app, reading its files and baking its .svg imports first so the compile itself stays pure (no I/O).
  let text: string;
  let locate: Locate;
  let result: PackageResult;
  try {
    const app = await readApp(appPath);
    ({text, locate} = app);
    result = compilePackage(app.source, demo, {
      ...app.options,
      screen: screens?.[0],
      screens,
    });
  } catch (error: any) {
    // Print just the message, no JS stack: a located AOT error already carries its location, code frame and hint.
    console.error(
      error && error.aotLoc ? error.message : error?.message || String(error),
    );
    process.exit(1);
  }

  // The package carries its images and imported fonts as an asset pack; each importPath is relative to App.jsx.
  const assetsConfigPath = resolve(demosDirectory, demo, 'assets.config.js');
  const assetsConfig = existsSync(assetsConfigPath)
    ? (await import(pathToFileURL(assetsConfigPath).href)).default || {}
    : {};
  let assets: PackageAssets;
  try {
    assets = bakePackageAssets(
      result,
      text,
      resolve(demosDirectory, demo),
      assetsConfig,
      locate,
    );
  } catch (error: any) {
    console.error(error?.message || String(error));
    process.exit(1);
  }

  const file = packPackage(result, assets.assetPack);
  mkdirSync(distDirectory, {recursive: true});
  writeFileSync(resolve(distDirectory, 'app.erpkg'), file.bytes);
  writeFileSync(resolve(distDirectory, 'app.erdbg'), result.debugFile);
  console.log(
    `AOT: compiled demo "${demo}" -> dist/app.erpkg, its debug file dist/app.erdbg`,
  );
  console.log(resourceReport(result, file).join('\n'));
  const needs = appNeeds(result, assets.fontJobs, assets.builtinSizes);
  console.log(needsReport(needs).join('\n'));
  console.log(fitFlagsReport(needs).join('\n'));
  const warning = budgetWarning(result);
  if (warning.length) console.warn(warning.join('\n'));
}
