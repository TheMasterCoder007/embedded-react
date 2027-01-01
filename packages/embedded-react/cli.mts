#!/usr/bin/env node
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

// embedded-react — the consumer CLI.
//
//   npx embedded-react dev [entry] [--port 3333]
//
// Runs the WASM simulator against the app in your current project: bundles your JSX, serves the prebuilt
// embedded-react.wasm host page, and hot-reloads on save (useState preserved). No native toolchain — the
// .wasm ships prebuilt in this package. See tools/web-sim/README.md.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {basename, dirname, relative, resolve, sep} from 'node:path';
import {tmpdir} from 'node:os';
import {spawnSync} from 'node:child_process';
import {buildApp, runDevServer} from './sim-server.mts';
import {
  packVendor,
  packApp,
  emitBootContainer,
} from './hotreload/pack-split.mts';
import {QUICKJS_TAG} from './assets/emit-container.mts';
import {runDeviceDevServer} from './hotreload/dev-device.mts';
import {GREEN, RED, tinted} from './tint.mts';
import {detectDevicePorts, preferCalloutPath} from './hotreload/uploader.mts';
import {resolveBoard} from './boards.mts';
import type {BoardOptions} from './boards.mts';
import {flashSlot, flashStamp, flashStampPath, packSlot} from './flash.mts';
import {
  ELF_MACHINE_ARM,
  ELF_MACHINE_RISCV,
  ELF_MACHINE_XTENSA,
  callChain,
  faultReport,
  mergeElfs,
  parseFaultRecord,
  readElf,
} from './fault-decode.mts';
import {DebugAdapter} from './debug-adapter.mts';
import type {AssetsConfig} from './assets/font-config.mts';
import type {Screen} from './aot/compiler/options.mts';
import type {Limits} from './aot/size-report.mts';

/** Where a flag sits in the arguments, and its value. */
interface FlagValue<Value> {
  value: Value;
  index: number;
  valueIndex: number;
}

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));

const DEFAULT_PORT = 3333;
function usage() {
  console.log(`embedded-react — React Native for embedded MCUs

Usage:
  embedded-react dev [entry] [--port <n>]      Run the WASM simulator with hot reload
  embedded-react dev --aot [App.jsx] [--port <n>] [--screen <WxH>]
                                               Run the Flow B simulator: the app compiled to a package
                                                 and reloaded on every save, with a debugger able to
                                                 attach ("simulator": true in a launch configuration).
  embedded-react dev [entry] --device [port]   Hot-reload on a real board over USB (Flow A): re-pack
                                                 the app and stream it on every save. Omit <port> (or
                                                 pass 'auto') to auto-detect the ESP32 USB-Serial-JTAG.
                                                 --aot  → Flow B: compile a package and send it instead.
                                                 --verbose  → also prints what is sent and the
                                                           firmware the board needs.
  embedded-react export [entry] [--out <dir>]  Build a self-contained static playground (no server)
  embedded-react build [entry] [--out <dir>]   Build the device artifact:
                                                 default → app.erpkg (Flow A: QuickJS bytecode + assets,
                                                           upload to the device's config region)
                                                 --aot   → app.erpkg (Flow B package, for the Flow B
                                                           runtime: write it to a slot with flash)
                                                           It has a layout for every panel size:
                                                           the screen picks one at boot.
                                                 --aot --screen <WxH>,<WxH>  keep only the layouts
                                                           those panels pick, to save flash
                                                 --aot --release  → a package without its debug
                                                           table
                                                 --aot writes app.erdbg beside the package in every
                                                           build: the source lines, state names, and
                                                           node lines, for host tools
                                                 --aot --bake  → app.erpkg.c (the package as a const
                                                           array, for a board with no spare partition)
                                                 --aot prints what the app needs of each firmware
                                                           limit, and writes it to app.needs.json
                                                 --aot --flags  → also prints the flags that fit the
                                                           app with nothing spare, to paste into CMake
                                                 --verbose  → also prints the details: the QuickJS
                                                           version, or with --aot the build id and the
                                                           size of each table in the program
                                                 --aot --limits <file>  → checks the app against the
                                                           limits a firmware build wrote, and fails
                                                           when one is too small
  embedded-react flash [package] --board <name> [--port <p>] [--changed]
                                               Write a package to the board's staging slot. The firmware
                                                 runs it at the next boot if it passes verification, and
                                                 keeps the last good package until then.
                                                 --changed  → write nothing when the last flash from
                                                           here wrote this package to this board
                                                 --board takes a built-in board, or one the project
                                                           declares in boards.config.js
                                                 --chip <chip>  → a board with no name, in place of
                                                           --board: rp2040, or an ESP chip as esptool
                                                           names it. An ESP32's slots are read from
                                                           the board; an RP2040 needs the slot options
                                                           below.
  embedded-react pack [package] --board <name> [--slot a|b] [--sequence <n>] [--out <dir>]
                                               Write a slot's image to a file, for a factory line or a
                                                 drag-and-drop UF2, without a board attached.
                                                 With --chip in place of --board, say where the
                                                 slots are:
                                                 --partitions <csv>  → the firmware's partitions.csv,
                                                           for its erb_a and erb_b
                                                 --slot-a <address> --slot-b <address>
                                                   --slot-bytes <size>  → or each slot's address and
                                                           the size of one
                                                 --flow-a  → the board's firmware runs Flow A
  embedded-react sign [package] --payload <file>
  embedded-react sign [package] --signature <file> [--out <file>]
                                               Sign a package for a firmware that checks signatures
                                                 (ErbConfig::verify). --payload writes the bytes to sign;
                                                 sign them with your own tool, then --signature adds the
                                                 result to the package, or to a copy at --out.
  embedded-react where <function> <offset> [--debug <file>] [--build <id>]
                                               Print the source line of a Flow B fault, from the function
                                                 and offset an error screen or log shows. Reads
                                                 dist/app.erdbg unless --debug names another; --build
                                                 refuses a file from another build.
  embedded-react decode-fault <record> --elf <firmware.elf> [--elf <more.elf>] [--debug <file>]
                              [--addr2line <tool>]
                                               Trace a hard fault from the record the board logs after the
                                                 reset ("fault record: ..."): the C call chain from the
                                                 firmware's ELF, and the app's source line. <record> is the
                                                 hex, or a file that holds it, such as a saved log. Reads
                                                 dist/app.erdbg when it is there, unless --debug names
                                                 another. File and line come from the toolchain's addr2line.
                                                 Give --elf once for each image of a firmware built as
                                                 several (a bootloader, a module it loads).
  embedded-react debug-adapter                 Debug a Flow B app from an editor: a debug adapter on stdin
                                                 and stdout, between the editor and GDB. An editor starts
                                                 it; the VS Code extension does.
  embedded-react native-header <package or file> [--out <dir>]
                                               Write a C header for each native module a device package
                                                 or a .ts file declares: its records, where each argument
                                                 starts, and an entry for the firmware's table.

  board   esp32-2432s028r, esp32-s3, esp32-p4, or rp2040-touch-lcd-1.69
  package defaults to dist/app.erpkg

  entry   dev/export/build use ./index.jsx, ./src/index.jsx, or package.json "main";
          build --aot uses ./App.jsx or ./src/App.jsx. Pass one to override.
`);
}

/** Locate the package's prebuilt simulator assets (the .wasm ships with this package). */
function simDirOrExit(): string {
  const simDir = resolve(PACKAGE_ROOT, 'sim');
  if (!existsSync(resolve(simDir, 'embedded-react.wasm'))) {
    console.error(
      'The prebuilt simulator (sim/embedded-react.wasm) is missing from this install.',
    );
    console.error(
      'A published embedded-react package ships it; building from source needs the Emscripten SDK.',
    );
    process.exit(1);
  }
  return simDir;
}

const libSrc = () => resolve(PACKAGE_ROOT, 'src/embedded-react/index.js');
const nodePaths = (cwd: string) => [
  resolve(PACKAGE_ROOT, 'node_modules'),
  resolve(cwd, 'node_modules'),
];

/** Resolve the app entry: an explicit arg, else common conventions, else package.json "main"/"source". */
function resolveEntry(cwd: string, explicit?: string | null): string {
  if (explicit) {
    const entryPath = resolve(cwd, explicit);
    if (!existsSync(entryPath)) {
      console.error(`Entry not found: ${entryPath}`);
      process.exit(1);
    }
    return entryPath;
  }
  for (const relativePath of [
    'index.jsx',
    'src/index.jsx',
    'index.tsx',
    'src/index.tsx',
    'App.jsx',
    'src/App.jsx',
  ]) {
    const entryPath = resolve(cwd, relativePath);
    if (existsSync(entryPath)) return entryPath;
  }
  const packageJsonPath = resolve(cwd, 'package.json');
  if (existsSync(packageJsonPath)) {
    try {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
      for (const entryField of [packageJson.source, packageJson.main]) {
        if (entryField) {
          const entryPath = resolve(cwd, entryField);
          if (existsSync(entryPath)) return entryPath;
        }
      }
    } catch {
      /* ignore */
    }
  }
  console.error(
    'No app entry found. Pass one explicitly:  embedded-react dev <entry.jsx>',
  );
  console.error(
    '(looked for ./index.jsx, ./src/index.jsx, … and package.json "main")',
  );
  process.exit(1);
}

function optValue(args: string[], flag: string): FlagValue<string> | null {
  const flagIndex = args.indexOf(flag);
  if (flagIndex < 0) return null;
  const value = args[flagIndex + 1];
  if (!value || value.startsWith('--')) {
    console.error(`Missing value for ${flag}\n`);
    usage();
    process.exit(1);
  }
  return {value, index: flagIndex, valueIndex: flagIndex + 1};
}

/** Like optValue, but the value is OPTIONAL: `--flag` alone → {value: null}; `--flag x` → {value: 'x'}. */
function optFlagMaybeValue(
  args: string[],
  flag: string,
): FlagValue<string | null> | null {
  const flagIndex = args.indexOf(flag);
  if (flagIndex < 0) return null;
  const nextArg = args[flagIndex + 1];
  const hasValue = nextArg != null && !nextArg.startsWith('--');
  return {
    value: hasValue ? nextArg : null,
    index: flagIndex,
    valueIndex: hasValue ? flagIndex + 1 : -1,
  };
}

/** A token that names a serial port rather than an app entry file (so `--device App.jsx` isn't a port). */
const looksLikeDevicePath = (token: string) =>
  /^(\/dev\/|com\d|\\\\\.\\)/i.test(token) ||
  /(tty|usbmodem|usbserial|cu\.)/i.test(token);

/**
 * Resolve the `--device` port. An explicit path is the universal, board-agnostic mechanism (any serial
 * port, any board). With no path we auto-detect — but only the ESP32-S3/C3 built-in USB-Serial-JTAG has a
 * fixed USB id to match on, so auto-detect is ESP32-only (at least for now); other boards fall through to the
 * explicit path. Prints an actionable message and exits when the serialport is missing, nothing matches, or
 * it's ambiguous.
 */
async function resolveDevicePortOrExit(
  explicit: string | null,
): Promise<string> {
  if (explicit && explicit !== 'auto') return preferCalloutPath(explicit);

  const {matches, all, serialportMissing} = await detectDevicePorts();
  if (serialportMissing) {
    console.error(
      "✗ on-device hot reload needs the 'serialport' package.\n" +
        '  Install it in your project:  npm i serialport',
    );
    process.exit(1);
  }
  if (matches.length === 1) {
    const port = matches[0];
    const path = preferCalloutPath(port.path);
    console.log(
      `✓ auto-detected ESP32 USB-Serial-JTAG at ${path}` +
        (port.serialNumber ? `  (SN ${port.serialNumber})` : ''),
    );
    return path;
  }
  if (matches.length === 0) {
    console.error("✗ couldn't auto-detect a board to hot-reload.");
    console.error(
      '  Auto-detect only covers the ESP32-S3/C3 built-in USB-Serial-JTAG (USB 303a:1001) — the one',
    );
    console.error(
      '  board with a fixed USB id. For any other board (STM32, RP2040, …) pass the port explicitly:',
    );
    console.error('      embedded-react dev --device <port>');
    if (all.length) {
      console.error('\n  Serial ports seen (pick yours):');
      for (const port of all)
        console.error(
          `   ${port.path}` +
            (port.vendorId && port.productId
              ? `  [${port.vendorId}:${port.productId}]`
              : '') +
            (port.manufacturer ? `  ${port.manufacturer}` : ''),
        );
    } else {
      console.error(
        '\n  (no serial ports detected at all — is anything connected? is the cable data-capable?)',
      );
    }
    console.error(
      '\n  On an ESP32, if auto-detect should have worked: use its NATIVE USB port (not the flashing UART),',
    );
    console.error(
      '  and make sure the firmware has on-device hot reload enabled.',
    );
    process.exit(1);
  }
  console.error(
    `✗ found ${matches.length} ESP32 USB-Serial-JTAG ports; pass one explicitly with --device <port>:`,
  );
  for (const port of matches)
    console.error(
      `   ${preferCalloutPath(port.path)}${port.serialNumber ? `  (SN ${port.serialNumber})` : ''}`,
    );
  process.exit(1);
}

async function dev(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const deviceOption = optFlagMaybeValue(args, '--device');
  const aot = args.includes('--aot');
  const verbose = args.includes('--verbose');
  if (aot && !deviceOption) {
    await devAot(cwd, args);
    return;
  }

  // --device [port] → stream the app to a real board over USB on every save (on-device hot reload).
  // With no port (or `auto`), the ESP32 USB-Serial-JTAG is auto-detected. Otherwise → the WASM simulator.
  if (deviceOption) {
    // The token-after --device is normally the port. But `--device App.jsx` means "auto-detect + this
    // entry": if the value names an existing file (and isn't a device path), treat it as the entry.
    let deviceValue = deviceOption.value;
    let entryFromDeviceSlot = null;
    if (
      deviceValue &&
      deviceValue !== 'auto' &&
      !looksLikeDevicePath(deviceValue) &&
      existsSync(resolve(cwd, deviceValue))
    ) {
      entryFromDeviceSlot = deviceValue;
      deviceValue = null; // fall through to auto-detect
    }
    const explicit =
      entryFromDeviceSlot ??
      args.find(
        (arg, argIndex) =>
          !arg.startsWith('--') &&
          argIndex !== deviceOption.index &&
          argIndex !== deviceOption.valueIndex,
      );

    if (aot) {
      const appPath = resolveAppComponent(cwd, explicit);
      const device = await resolveDevicePortOrExit(deviceValue);
      await runDeviceDevServer({
        entry: appPath,
        projectRoot: cwd,
        device,
        label: appPath,
        verbose,
        compilePackage: async () => {
          const {result, file, withoutAssets} = await compileAppPackage(
            cwd,
            appPath,
          );
          const distDir = resolve(cwd, 'dist');
          mkdirSync(distDir, {recursive: true});
          writeFileSync(resolve(distDir, 'app.erdbg'), result.debugFile);
          return {
            data: Buffer.from(file.bytes),
            withoutAssets: withoutAssets && {
              data: Buffer.from(withoutAssets.file.bytes),
              assets: withoutAssets.assets,
            },
          };
        },
      });
      return;
    }

    const simDir = simDirOrExit();
    const entry = resolveEntry(cwd, explicit);
    const device = await resolveDevicePortOrExit(deviceValue);

    await runDeviceDevServer({
      entry,
      projectRoot: cwd,
      libSrc: libSrc(),
      nodePaths: nodePaths(cwd),
      simDir,
      device,
      label: entry,
      verbose,
    });
    return;
  }

  const portOption = optValue(args, '--port');
  const consumed = new Set(
    portOption ? [portOption.index, portOption.valueIndex] : [],
  );
  const explicit = args.find(
    (arg, argIndex) => !arg.startsWith('--') && !consumed.has(argIndex),
  );

  const simDir = simDirOrExit();
  const entry = resolveEntry(cwd, explicit);

  const port = portOption ? parseInt(portOption.value, 10) : DEFAULT_PORT;
  const outDir = resolve(tmpdir(), 'embedded-react-sim');
  mkdirSync(outDir, {recursive: true});

  await runDevServer({
    entry,
    projectRoot: cwd,
    libSrc: libSrc(),
    nodePaths: nodePaths(cwd),
    indexHtml: resolve(simDir, 'index.html'),
    simDir,
    outDir,
    port,
    label: entry,
  });
}

/**
 * `embedded-react dev --aot [App.jsx] [--port <n>] [--screen <WxH>]`: the Flow B simulator. It compiles a package on
 * every save and runs it in the Flow B runtime, for a browser to show and a debugger to attach to.
 */
async function devAot(cwd: string, args: string[]): Promise<void> {
  const portOption = optValue(args, '--port');
  const screenOption = optValue(args, '--screen');
  const [explicit] = bareArgs(
    args.filter(arg => arg !== '--aot'),
    ['--port', '--screen'],
  );
  const {LARGEST_SIDE, runAotDevServer} = await import('./aot-sim/server.mts');
  let screen: Screen | null = null;
  if (screenOption) {
    const match = /^([1-9]\d*)x([1-9]\d*)$/.exec(screenOption.value);
    const width = Number(match?.[1]);
    const height = Number(match?.[2]);
    if (!match || width > LARGEST_SIDE || height > LARGEST_SIDE) {
      console.error(
        `--screen takes one size here, as <width>x<height>, each from 1 to ${LARGEST_SIDE}.\n`,
      );
      process.exit(1);
    }
    screen = {width, height};
  }
  const simDir = simDirOrExit();
  if (!existsSync(resolve(simDir, 'embedded-react-aot.wasm'))) {
    console.error(
      'The prebuilt Flow B simulator (sim/embedded-react-aot.wasm) is missing from this install.',
    );
    process.exit(1);
  }
  const appPath = resolveAppComponent(cwd, explicit);
  const server = await runAotDevServer({
    entry: appPath,
    projectRoot: cwd,
    simDir,
    port: portOption ? parseInt(portOption.value, 10) : DEFAULT_PORT,
    screen,
    compile: async () => {
      const {result, file} = await compileAppPackage(cwd, appPath);
      const distDir = resolve(cwd, 'dist');
      mkdirSync(distDir, {recursive: true});
      writeFileSync(resolve(distDir, 'app.erdbg'), result.debugFile);
      return {package: file.bytes, debugFile: result.debugFile};
    },
  });
  console.log(
    `embedded-react Flow B simulator → http://localhost:${server.port}/`,
  );
  console.log(
    `watching ${relative(cwd, appPath)} — edit & save to reload. Ctrl-C to quit.`,
  );
  console.log(
    'Debug it from an editor with a launch configuration that has "simulator": true.',
  );
  const shutdown = async () => {
    await server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function exportApp(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const outIndex = args.indexOf('--out');
  const outDir = resolve(
    cwd,
    outIndex >= 0 ? args[outIndex + 1] : 'sim-export',
  );
  const explicit = args.find(
    (arg, argIndex) =>
      !arg.startsWith('--') && (outIndex < 0 || argIndex !== outIndex + 1),
  );

  const simDir = simDirOrExit();
  const entry = resolveEntry(cwd, explicit);
  const publicDir = resolve(outDir, 'public');
  mkdirSync(publicDir, {recursive: true});

  // Bundle the app + bake assets into public/, then drop the prebuilt module + host page alongside.
  await buildApp({
    entry,
    projectRoot: cwd,
    libSrc: libSrc(),
    nodePaths: nodePaths(cwd),
    outDir: publicDir,
  });
  for (const fileName of ['embedded-react.js', 'embedded-react.wasm'])
    copyFileSync(resolve(simDir, fileName), resolve(publicDir, fileName));
  copyFileSync(resolve(simDir, 'index.html'), resolve(outDir, 'index.html'));

  console.log(
    `✓ exported a static playground → ${relative(cwd, outDir) || '.'}/`,
  );
  console.log(
    `  serve it over http (e.g. \`npx serve ${relative(cwd, outDir) || '.'}\`) or deploy the folder to any static host.`,
  );
}

/** Resolve the root component file for the AOT compiler (App.jsx), distinct from the registry entry. */
function resolveAppComponent(cwd: string, explicit?: string | null): string {
  if (explicit) {
    const entryPath = resolve(cwd, explicit);
    if (!existsSync(entryPath)) {
      console.error(`Entry not found: ${entryPath}`);
      process.exit(1);
    }
    return entryPath;
  }
  for (const relativePath of [
    'App.jsx',
    'src/App.jsx',
    'App.tsx',
    'src/App.tsx',
  ]) {
    const entryPath = resolve(cwd, relativePath);
    if (existsSync(entryPath)) return entryPath;
  }
  console.error(
    'No App component found. Pass one explicitly:  embedded-react build --aot <App.jsx>',
  );
  process.exit(1);
}

/**
 * Compiles the App component with what goes into the build: its package file and its image and font jobs.
 * Throws with the reason, so a watch loop can carry on past a bad save.
 */
async function compileAppPackage(
  cwd: string,
  appPath: string,
  {
    screens = null,
    release = false,
    limits = null,
  }: {
    screens?: Screen[] | null;
    release?: boolean;
    limits?: Limits | null;
  } = {},
) {
  const {compilePackage, packPackage, readApp} =
    await import('./aot/compile.mts');
  const {bakePackageAssets} = await import('./aot/package-assets.mts');
  const {assetsReferenceOf} = await import('./assets/emit-container.mts');
  const appDir = dirname(appPath);
  // The app's own files, its baked .svg imports and its native modules' files, read here so the compile stays pure.
  const app = await readApp(appPath);
  // A package has every layout the app's breakpoints call for, and --screen <WxH>,<WxH> keeps only those the
  // sizes pick.
  const result = compilePackage(app.source, basename(dirname(appPath)), {
    ...app.options,
    screen: screens?.[0] ?? null, // null without --screen
    screens,
    release,
  });

  // Optional per-asset overrides (same file the JS flows read): assets.config.js
  //   export default { images: { 'bg': { format: 'rgb565' } }, fonts: { 'Manrope-Light': { sizes: [64, 72] } } }
  let assetsConfig: AssetsConfig = {};
  const assetsConfigPath = resolve(cwd, 'assets.config.js');
  if (existsSync(assetsConfigPath))
    assetsConfig =
      (
        await import(
          `${pathToFileURL(assetsConfigPath).href}?t=${statSync(assetsConfigPath).mtimeMs}`
        )
      ).default || {};
  const {assetPack, imageJobs, fontJobs, builtinSizes} = bakePackageAssets(
    result,
    app.text,
    appDir,
    assetsConfig,
    app.locate,
    limits,
  );
  const file = packPackage(result, assetPack);
  // The same package for a board that already keeps this asset pack.
  const withoutAssets = assetPack?.length
    ? {
        file: packPackage(result, assetPack, {withoutAssets: true}),
        assets: assetsReferenceOf(assetPack),
      }
    : undefined;
  return {
    result,
    file,
    withoutAssets,
    imageJobs,
    fontJobs,
    builtinSizes,
    paths: app.paths,
  };
}

/**
 * Flow B (--aot): compile the App component to a Flow B package (app.erpkg) with its assets inside, for the Flow B
 * runtime to load: for release without its debug table, and baked as a const array (app.erpkg.c) to link into the
 * firmware. Its debug file (app.erdbg) goes beside it.
 */
async function buildAot(
  cwd: string,
  explicit: string | undefined,
  outDir: string,
  screens: Screen[] | null,
  {
    release = false,
    bake = false,
    limitsPath = null,
    flags = false,
    verbose = false,
  }: {
    release?: boolean;
    bake?: boolean;
    limitsPath?: string | null;
    flags?: boolean;
    verbose?: boolean;
  } = {},
): Promise<void> {
  const {bakePackage, resourceReport} = await import('./aot/compile.mts');
  const {
    appNeeds,
    budgetWarning,
    compareNeeds,
    comparisonReport,
    fitFlagsReport,
    limitFailures,
    needsReport,
    parseLimits,
  } = await import('./aot/size-report.mts');
  // The firmware's limits are read before the compile, so a bad file fails at once.
  let limits: Limits | null = null;
  if (limitsPath) {
    try {
      limits = parseLimits(readFileSync(limitsPath, 'utf8'), limitsPath);
    } catch (error: any) {
      console.error(error.message);
      process.exit(1);
    }
  }
  // A file far outside the project reads better whole.
  const limitsBeside = limitsPath ? relative(cwd, limitsPath) : '';
  const limitsName = limitsBeside.startsWith(`..${sep}..${sep}..`)
    ? limitsPath!
    : limitsBeside;
  const appPath = resolveAppComponent(cwd, explicit);
  let compiled;
  try {
    compiled = await compileAppPackage(cwd, appPath, {
      screens,
      release,
      limits,
    });
  } catch (error: any) {
    console.error(
      error && error.aotLoc ? error.message : error?.message || String(error),
    );
    process.exit(1);
  }
  const {result, file, fontJobs, builtinSizes} = compiled;
  const needs = appNeeds(result, fontJobs, builtinSizes);
  const compared = limits ? compareNeeds(needs, limits, result) : [];
  const failures = limits ? limitFailures(needs, limits, compared) : [];
  if (limits && failures.length) {
    // Nothing is written: a package the firmware would refuse is not a build.
    console.error(needsReport(needs).join('\n'));
    console.error(
      `\nThe app doesn't fit the firmware's limits in ${limitsName}:\n` +
        failures.map(failure => `  ${failure}`).join('\n'),
    );
    process.exit(1);
  }
  const displayDir = relative(cwd, outDir) || '.';
  const name = bake ? 'app.erpkg.c' : 'app.erpkg';
  writeFileSync(
    resolve(outDir, name),
    bake ? bakePackage(file.bytes) : file.bytes,
  );
  writeFileSync(resolve(outDir, 'app.erdbg'), result.debugFile);
  writeFileSync(
    resolve(outDir, 'app.needs.json'),
    `${JSON.stringify(needs, null, 2)}\n`,
  );
  const [flashLine, tablesLine] = resourceReport(result, file).slice(-2);
  console.log(
    `Flow B package (${release ? 'release' : 'debug'}) → ${displayDir}/${name}, with app.erdbg and app.needs.json`,
  );
  console.log(flashLine);
  for (const font of fontJobs) {
    console.log(
      `  font ${font.family} at ${font.sizes.join(', ')} px, ${font.bpp} bpp`,
    );
  }
  if (verbose) {
    console.log(`  build ${hexBuildId(result.buildId)}`);
    console.log(tablesLine);
  }
  console.log(`\n${needsReport(needs).join('\n')}`);
  if (flags) console.log(`\n${fitFlagsReport(needs).join('\n')}`);
  if (limits) {
    console.log(`\n${comparisonReport(compared, limitsName).join('\n')}`);
  }
  const warning = budgetWarning(result, limits);
  if (warning.length) console.warn(`\n${warning.join('\n')}`);
}

/**
 * Flow A (default): bundle → QuickJS bytecode (via the prebuilt wasm) + baked assets → app.erpkg.
 *
 * The artifact is the vendor/app SPLIT: a vendor section (react + reconciler + the embedded-react lib,
 * ~94% of the bytecode) plus an app section. The device runs the vendor first, then the app — and on a
 * hot reload it keeps the resident vendor and swaps just the ~6% app section. The same firmware boots
 * this for production and hot-reloads it. The loader still accepts a plain monolithic container, so older
 * artifacts keep booting unchanged.
 */
async function buildContainer(
  cwd: string,
  explicit: string | undefined,
  outDir: string,
  verbose: boolean,
): Promise<void> {
  const simDir = simDirOrExit();
  const entry = resolveEntry(cwd, explicit);
  const librarySource = libSrc();
  const paths = nodePaths(cwd);

  // Release artifact: strip the embedded source text + debug tables from the bytecode (~8x smaller
  // erpkg; stack traces lose line numbers). The dev loop (`embedded-react dev`) keeps them.
  const vendor = await packVendor({
    libSrc: librarySource,
    nodePaths: paths,
    simDir,
    strip: true,
  });
  const app = await packApp({
    entry,
    projectRoot: cwd,
    libSrc: librarySource,
    nodePaths: paths,
    simDir,
    strip: true,
  });
  const container = await emitBootContainer({
    vendorBytecode: vendor.bytecode,
    appBytecode: app.bytecode,
    assetPack: app.assetPack,
  });

  const outPath = resolve(outDir, 'app.erpkg');
  writeFileSync(outPath, container);
  console.log(`Flow A package → ${relative(cwd, outPath) || 'app.erpkg'}`);
  console.log(
    `  flash: ${container.length} B (vendor ${vendor.bytecodeLen} B, app ${app.bytecodeLen} B` +
      (app.assetsLen ? `, assets ${app.assetsLen} B` : '') +
      ')',
  );
  if (verbose) {
    console.log(`  QuickJS ${QUICKJS_TAG}`);
    console.log(
      '  Install it in a package slot with `embedded-react flash --board esp32-s3`, or run it on the desktop host.',
    );
  }
}

/**
 * `embedded-react build [--aot [--release] [--bake] [--limits file]] [entry] [--out dir]
 * [--screen WxH[,WxH…]]` — produce the device artifact.
 */
async function build(args: string[]): Promise<void> {
  const cwd = process.cwd();
  // Every way out of a build ends by saying how it went.
  process.on('exit', code => {
    if (code === 0)
      console.log(tinted(process.stdout, GREEN, '\n✓ Build succeeded'));
    else console.error(tinted(process.stderr, RED, '\n✗ Build failed'));
  });
  const aot = args.includes('--aot');
  const flags = args.includes('--flags');
  const verbose = args.includes('--verbose');
  const release = args.includes('--release');
  const bake = args.includes('--bake');
  for (const flag of ['--release', '--bake', '--flags']) {
    if (args.includes(flag) && !aot) {
      console.error(`${flag} only applies to --aot.\n`);
      usage();
      process.exit(1);
    }
  }
  const outIndex = args.indexOf('--out');
  const outDir = resolve(cwd, outIndex >= 0 ? args[outIndex + 1] : 'dist');

  // --limits <file> (AOT only): the firmware's limits to check the app's needs against.
  const limitsIndex = args.indexOf('--limits');
  if (limitsIndex >= 0 && !aot) {
    console.error(
      "--limits only applies to --aot (a Flow A app's pools are measured on the board).\n",
    );
    usage();
    process.exit(1);
  }
  const limitsFile = limitsIndex >= 0 ? args[limitsIndex + 1] : null;
  if (limitsIndex >= 0 && (!limitsFile || limitsFile.startsWith('--'))) {
    console.error('--limits expects the file a firmware build wrote.\n');
    usage();
    process.exit(1);
  }
  const limitsPath = limitsFile ? resolve(cwd, limitsFile) : null;
  if (limitsPath && !existsSync(limitsPath)) {
    console.error(`No limits file at ${limitsPath}.`);
    process.exit(1);
  }

  // --screen <WxH> (AOT only): the panels to keep layouts for, comma-separated. Optional: a package has every
  // layout without it. Flow A reads the screen from the host at runtime.
  const screenIndex = args.indexOf('--screen');
  let screens: Screen[] | null = null;
  if (screenIndex >= 0) {
    if (!aot) {
      console.error(
        '--screen only applies to --aot (Flow A reads the panel size from the host at runtime).\n',
      );
      usage();
      process.exit(1);
    }
    const screenList = args[screenIndex + 1];
    const sizes = (screenList ?? '')
      .split(',')
      .map(size => /^([1-9]\d*)x([1-9]\d*)$/i.exec(size));
    if (!screenList || sizes.some(size => !size)) {
      console.error(
        `--screen expects <width>x<height> (e.g. --screen 240x320), got: ${screenList ?? '(nothing)'}\n`,
      );
      usage();
      process.exit(1);
    }
    screens = sizes.map(size => ({
      width: Number(size![1]),
      height: Number(size![2]),
    }));
  }

  // Consume the flag VALUES so they aren't mistaken for the entry (which is a bare, non-`--` token).
  const consumed = new Set<number>();
  if (outIndex >= 0) consumed.add(outIndex + 1);
  if (screenIndex >= 0) consumed.add(screenIndex + 1);
  if (limitsIndex >= 0) consumed.add(limitsIndex + 1);
  const explicit = args.find(
    (arg, argIndex) => !arg.startsWith('--') && !consumed.has(argIndex),
  );

  mkdirSync(outDir, {recursive: true});
  if (aot) {
    await buildAot(cwd, explicit, outDir, screens, {
      release,
      bake,
      limitsPath,
      flags,
      verbose,
    });
  } else await buildContainer(cwd, explicit, outDir, verbose);
}

/** Reads the package a `pack` or `flash` names, or dist/app.erpkg; exits saying how to build one when it's missing. */
function readPackageOrExit(cwd: string, explicit?: string): Buffer {
  const path = resolve(cwd, explicit ?? 'dist/app.erpkg');
  if (!existsSync(path)) {
    console.error(
      `No package at ${path}. Build one with: embedded-react build (Flow A) or embedded-react build --aot (Flow B)`,
    );
    process.exit(1);
  }
  return readFileSync(path);
}

/** The bare arguments, once the values of the listed flags are set aside. */
function bareArgs(args: string[], flagsWithValues: string[]): string[] {
  const consumed = new Set<number>();
  for (const flag of flagsWithValues) {
    const flagIndex = args.indexOf(flag);
    if (flagIndex >= 0) consumed.add(flagIndex + 1);
  }
  return args.filter(
    (arg, argIndex) => !arg.startsWith('--') && !consumed.has(argIndex),
  );
}

/** The options of `flash` and `pack` that name or describe the board, each with a value. */
const BOARD_FLAGS = [
  '--board',
  '--chip',
  '--partitions',
  '--slot-a',
  '--slot-b',
  '--slot-bytes',
];

/** What a `flash` or `pack` was given to find its board. */
const boardOptions = (args: string[]): BoardOptions => ({
  board: optValue(args, '--board')?.value,
  chip: optValue(args, '--chip')?.value,
  partitions: optValue(args, '--partitions')?.value,
  slotA: optValue(args, '--slot-a')?.value,
  slotB: optValue(args, '--slot-b')?.value,
  slotBytes: optValue(args, '--slot-bytes')?.value,
  flowA: args.includes('--flow-a'),
});

/** `embedded-react pack [package] --board <name> [--slot a|b] [--sequence n] [--out dir]` */
async function pack(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const outDir = resolve(cwd, optValue(args, '--out')?.value ?? 'dist');
  const sequence = Number(optValue(args, '--sequence')?.value ?? 1);
  try {
    const {board, name: boardName} = await resolveBoard(
      boardOptions(args),
      cwd,
    );
    const [explicit] = bareArgs(args, [
      ...BOARD_FLAGS,
      '--slot',
      '--sequence',
      '--out',
    ]);
    mkdirSync(outDir, {recursive: true});
    const packed = packSlot({
      packageBytes: readPackageOrExit(cwd, explicit),
      board,
      boardName,
      slotName: optValue(args, '--slot')?.value,
      sequence,
      outDir,
    });
    console.log(
      `✓ Slot ${packed.slot}, sequence ${packed.sequence} → ${relative(cwd, packed.file)}, for flash address 0x${packed.address.toString(16)}`,
    );
  } catch (error: any) {
    console.error(error.message);
    process.exit(1);
  }
}

/** `embedded-react flash [package] --board <name> [--port p] [--changed]` */
async function flash(args: string[]): Promise<void> {
  const cwd = process.cwd();
  try {
    const {board, name: boardName} = await resolveBoard(
      boardOptions(args),
      cwd,
      false,
    );
    const [explicit] = bareArgs(args, [...BOARD_FLAGS, '--port']);
    const packageBytes = readPackageOrExit(cwd, explicit);
    // What the last flash from here wrote, kept beside the package.
    const stampPath = flashStampPath(
      resolve(cwd, explicit ?? 'dist/app.erpkg'),
    );
    const port = optValue(args, '--port')?.value;
    const stamp = flashStamp(boardName, packageBytes, port);
    if (
      args.includes('--changed') &&
      existsSync(stampPath) &&
      readFileSync(stampPath, 'utf8') === stamp
    ) {
      console.log(
        '✓ The last flash wrote this package to the board: nothing to write.',
      );
      return;
    }
    rmSync(stampPath, {force: true});
    const written = flashSlot({
      packageBytes,
      board,
      port,
      log: line => console.log(line),
    });
    writeFileSync(stampPath, stamp);
    console.log(
      `✓ Package written to slot ${written.slot}, sequence ${written.sequence}. The board runs it at its next boot if it passes verification` +
        (written.lastGood
          ? `, and slot ${written.lastGood} stays as the last good package.`
          : '.'),
    );
  } catch (error: any) {
    console.error(error.message);
    process.exit(1);
  }
}

/** A build_id as the error screen shows it. */
const hexBuildId = (buildId: number): string =>
  (buildId >>> 0).toString(16).padStart(8, '0');

/** `embedded-react where <function> <offset> [--debug file] [--build id]` */
/** `sign`: writes the bytes a package's signature covers, or adds a signature made over them. */
async function sign(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const payloadOption = optValue(args, '--payload')?.value;
  const signatureOption = optValue(args, '--signature')?.value;
  const outOption = optValue(args, '--out')?.value;
  const [packageArg] = bareArgs(args, ['--payload', '--signature', '--out']);
  const packagePath = resolve(cwd, packageArg ?? 'dist/app.erpkg');
  if (!payloadOption === !signatureOption) {
    console.error(
      'Pass --payload <file> to write the bytes to sign, or --signature <file> to add a signature.\n',
    );
    usage();
    process.exit(1);
  }
  if (!existsSync(packagePath)) {
    console.error(`No package at ${packagePath}.`);
    process.exit(1);
  }
  const {attachSignature, signaturePayload} =
    await import('./assets/emit-container.mts');
  try {
    const container = readFileSync(packagePath);
    if (payloadOption) {
      const payloadPath = resolve(cwd, payloadOption);
      const payload = signaturePayload(container);
      writeFileSync(payloadPath, payload);
      console.log(
        `Wrote ${payload.length} bytes to sign to ${relative(cwd, payloadPath)}`,
      );
      return;
    }
    const signaturePath = resolve(cwd, signatureOption as string);
    if (!existsSync(signaturePath)) {
      console.error(`No signature at ${signaturePath}.`);
      process.exit(1);
    }
    const outPath = outOption ? resolve(cwd, outOption) : packagePath;
    const signature = readFileSync(signaturePath);
    writeFileSync(outPath, attachSignature(container, signature));
    console.log(
      `Signed ${relative(cwd, outPath)} (${signature.length}-byte signature)`,
    );
  } catch (error: any) {
    console.error(`${relative(cwd, packagePath)}: ${error.message}`);
    process.exit(1);
  }
}

async function where(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const debugPath = resolve(
    cwd,
    optValue(args, '--debug')?.value ?? 'dist/app.erdbg',
  );
  const buildOption = optValue(args, '--build')?.value;
  const [functionText, offsetText] = bareArgs(args, ['--debug', '--build']);
  const isCount = (text: string | undefined): text is string =>
    text !== undefined && /^\d+$/.test(text);
  if (!isCount(functionText) || !isCount(offsetText)) {
    console.error(
      'Pass the function and offset the error screen shows: embedded-react where 3 12\n',
    );
    usage();
    process.exit(1);
  }
  if (!existsSync(debugPath)) {
    console.error(
      `No debug file at ${debugPath}. Build the app with: embedded-react build --aot`,
    );
    process.exit(1);
  }
  const {placeOf, readDebugFile} = await import('./aot/compile.mts');
  let debugFile;
  try {
    debugFile = readDebugFile(readFileSync(debugPath, 'utf8'));
  } catch (error: any) {
    console.error(`${relative(cwd, debugPath)}: ${error.message}`);
    process.exit(1);
  }
  const fileBuild = hexBuildId(debugFile.buildId);
  if (buildOption !== undefined) {
    const wanted = buildOption.toLowerCase().replace(/^0x/, '');
    if (!/^[0-9a-f]{1,8}$/.test(wanted)) {
      console.error(
        `--build expects the build id the error screen shows (e.g. --build 1a2b3c4d), got: ${buildOption}`,
      );
      process.exit(1);
    }
    if (wanted.padStart(8, '0') !== fileBuild) {
      console.error(
        `${relative(cwd, debugPath)} is build ${fileBuild}, but the board runs build ${wanted.padStart(8, '0')}. ` +
          'Use the debug file of the build the board runs.',
      );
      process.exit(1);
    }
  }
  const places = placeOf(debugFile, Number(functionText), Number(offsetText));
  if (!places.length) {
    console.error(
      `Build ${fileBuild} has no source line for function ${functionText} at ${offsetText}.`,
    );
    process.exit(1);
  }
  for (const place of places) {
    // The panels number their functions apart, so each layout says where its own function is.
    const sizes = place.panels.map(panel => {
      const {width, height} = debugFile.panels[panel];
      return `${width}x${height}`;
    });
    const layouts =
      places.length > 1
        ? `layout${sizes.length > 1 ? 's' : ''} ${sizes.join(', ')}: `
        : '';
    console.log(
      `${layouts}${place.file}:${place.line}:${place.column}  ${place.function}`,
    );
  }
}

/** addr2line as each toolchain names it, by the ELF's machine, then the host's own. */
const ADDR2LINE_TOOLS: Record<number, string[]> = {
  [ELF_MACHINE_ARM]: ['arm-none-eabi-addr2line'],
  [ELF_MACHINE_XTENSA]: [
    'xtensa-esp32s3-elf-addr2line',
    'xtensa-esp32-elf-addr2line',
    'xtensa-esp-elf-addr2line',
  ],
  [ELF_MACHINE_RISCV]: ['riscv32-esp-elf-addr2line'],
};
const ADDR2LINE_HOST_TOOLS = ['llvm-addr2line', 'addr2line'];

/**
 * Asks addr2line for each address's file and line.
 *
 * @returns The lines by address, and the tool that gave them; null when no tool ran.
 */
function sourceLinesOf(
  elfPath: string,
  machine: number,
  addresses: number[],
  explicitTool: string | undefined,
  cwd: string,
): {lines: Map<number, string>; tool: string | null} {
  const lines = new Map<number, string>();
  const tools = explicitTool
    ? [explicitTool]
    : [...(ADDR2LINE_TOOLS[machine] ?? []), ...ADDR2LINE_HOST_TOOLS];
  for (const tool of tools) {
    const run = spawnSync(
      tool,
      ['-e', elfPath, ...addresses.map(address => `0x${address.toString(16)}`)],
      {encoding: 'utf8'},
    );
    if (run.error || run.status !== 0) {
      continue;
    }
    run.stdout
      .trim()
      .split('\n')
      .forEach((line, index) => {
        const place = /^(.*):(\d+)(?: \(discriminator \d+\))?$/.exec(
          line.trim(),
        );
        if (place && place[1] !== '??' && place[2] !== '0') {
          const inProject = relative(cwd, place[1]);
          lines.set(
            addresses[index],
            `${inProject.startsWith('..') ? resolve(place[1]) : inProject}:${place[2]}`,
          );
        }
      });
    return {lines, tool};
  }
  return {lines, tool: null};
}

/** `embedded-react decode-fault <record> --elf <firmware.elf> [--elf more.elf] [--debug file] [--addr2line tool]` */
async function decodeFault(args: string[]): Promise<void> {
  const cwd = process.cwd();
  // --elf may be given once for each image of the firmware.
  const elfOptions = args.filter(
    (_, argIndex) => argIndex > 0 && args[argIndex - 1] === '--elf',
  );
  const debugOption = optValue(args, '--debug')?.value;
  const [recordArg] = args.filter(
    (arg, argIndex) =>
      !arg.startsWith('--') &&
      !['--elf', '--debug', '--addr2line'].includes(args[argIndex - 1]),
  );
  if (!recordArg || !elfOptions.length) {
    console.error(
      'Pass the record the board logged and the firmware it runs: embedded-react decode-fault <record> --elf firmware.elf\n',
    );
    usage();
    process.exit(1);
  }
  const elfPaths = elfOptions.map(option => resolve(cwd, option));
  for (const elfPath of elfPaths) {
    if (!existsSync(elfPath)) {
      console.error(`No ELF at ${elfPath}.`);
      process.exit(1);
    }
  }
  const recordPath = resolve(cwd, recordArg);
  let record;
  let elf;
  try {
    record = parseFaultRecord(
      existsSync(recordPath) ? readFileSync(recordPath) : recordArg,
    );
    elf = mergeElfs(
      elfPaths.map(elfPath => {
        try {
          return readElf(readFileSync(elfPath));
        } catch (error: any) {
          throw new Error(`${relative(cwd, elfPath)}: ${error.message}`);
        }
      }),
    );
  } catch (error: any) {
    console.error(error.message);
    process.exit(1);
  }

  // The app's line: from the debug file of the same build, else what the board's own debug table gave.
  let appLine: string | null = null;
  let debugNote: string | null = null;
  if (record.app) {
    const app = record.app;
    const build = hexBuildId(app.buildId);
    appLine = app.file
      ? `${app.file}:${app.line}  (build ${build})`
      : `function ${app.function} at ${app.offset} (build ${build}): pass --debug with that build's app.erdbg for the line`;
    const debugPath = resolve(cwd, debugOption ?? 'dist/app.erdbg');
    if (existsSync(debugPath)) {
      const {placeOf, readDebugFile} = await import('./aot/compile.mts');
      try {
        const debugFile = readDebugFile(readFileSync(debugPath, 'utf8'));
        if (debugFile.buildId >>> 0 !== app.buildId) {
          debugNote = `${relative(cwd, debugPath)} is build ${hexBuildId(debugFile.buildId)}, but the board ran build ${build}: it wasn't used.`;
        } else {
          const place = placeOf(debugFile, app.function, app.offset).find(
            candidate => candidate.panels.includes(app.panel),
          );
          if (place) {
            appLine = `${place.file}:${place.line}:${place.column}  ${place.function}  (build ${build})`;
          }
        }
      } catch (error: any) {
        debugNote = `${relative(cwd, debugPath)}: ${error.message}`;
      }
    } else if (debugOption) {
      debugNote = `No debug file at ${debugPath}.`;
    }
  }

  const frames = callChain(record, elf);
  // Each image's own ELF has the lines for its frames.
  const source: {lines: Map<number, string>; tool: string | null} = {
    lines: new Map(),
    tool: null,
  };
  let anyAddress = false;
  elfPaths.forEach((elfPath, image) => {
    const addresses = frames
      .filter(
        frame =>
          frame.kind !== 'interrupt' &&
          frame.function !== null &&
          frame.image === image,
      )
      .map(frame => frame.address);
    if (!addresses.length) {
      return;
    }
    anyAddress = true;
    const found = sourceLinesOf(
      elfPath,
      elf.machine,
      addresses,
      optValue(args, '--addr2line')?.value,
      cwd,
    );
    found.lines.forEach((line, address) => source.lines.set(address, line));
    source.tool ??= found.tool;
  });
  console.log(faultReport(record, frames, source.lines, appLine).join('\n'));
  if (debugNote) {
    console.log(debugNote);
  }
  if (anyAddress && !source.tool) {
    console.log(
      'No addr2line found, so the chain has no files or lines: put the toolchain on PATH, or name its addr2line with --addr2line.',
    );
  }
}

/** `embedded-react native-header <package or file> [--out dir]` */
async function nativeHeader(args: string[]): Promise<void> {
  const cwd = process.cwd();
  const outDir = resolve(cwd, optValue(args, '--out')?.value ?? '.');
  const [target] = bareArgs(args, ['--out']);
  if (!target) {
    console.error(
      'Pass the package or the .ts file that declares the modules.\n',
    );
    usage();
    process.exit(1);
  }
  const {nativeHeaders, readModuleFile} = await import('./aot/compile.mts');
  let shownFile = target;
  try {
    const {path, source, files} = readModuleFile(target, cwd);
    shownFile = relative(cwd, path);
    const headers = nativeHeaders(source, files);
    mkdirSync(outDir, {recursive: true});
    for (const header of headers) {
      writeFileSync(resolve(outDir, header.file), header.text);
      console.log(
        `✓ ${header.module} → ${relative(cwd, resolve(outDir, header.file))}`,
      );
    }
  } catch (error: any) {
    const where = error?.aotLoc
      ? `${shownFile}:${error.aotLoc.line}:${error.aotLoc.column + 1}: `
      : '';
    console.error(where + (error?.message || String(error)));
    if (error?.aotHint) console.error(`  ${error.aotHint}`);
    process.exit(1);
  }
}

const [command, ...commandArgs] = process.argv.slice(2);
if (command === 'dev') {
  await dev(commandArgs);
} else if (command === 'export') {
  await exportApp(commandArgs);
} else if (command === 'build') {
  await build(commandArgs);
} else if (command === 'pack') {
  await pack(commandArgs);
} else if (command === 'flash') {
  await flash(commandArgs);
} else if (command === 'sign') {
  await sign(commandArgs);
} else if (command === 'where') {
  await where(commandArgs);
} else if (command === 'decode-fault') {
  await decodeFault(commandArgs);
} else if (command === 'debug-adapter') {
  // The protocol owns stdout from here.
  const adapter = new DebugAdapter({
    input: process.stdin,
    output: process.stdout,
  });
  // An editor may end the adapter without a disconnect: GDB and the GDB server end with it.
  process.on('exit', () => adapter.end(true));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => process.exit(0));
  }
} else if (command === 'native-header') {
  await nativeHeader(commandArgs);
} else if (
  !command ||
  command === '--help' ||
  command === '-h' ||
  command === 'help'
) {
  usage();
} else {
  console.error(`Unknown command: ${command}\n`);
  usage();
  process.exit(1);
}
