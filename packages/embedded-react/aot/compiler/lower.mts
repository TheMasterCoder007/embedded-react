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

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {types} from '@babel/core';
import {checkNumber, lowerWithChecks, runChecks, whenTyped} from './check.mts';
import {
  evalStatic,
  rethrowFoldLimit,
  setBinding,
  withUndefined,
} from './static-eval.mts';
import {
  abandonBoot,
  beginBoot,
  endBoot,
  setBootLowering,
  setBootSource,
} from './boot.mts';
import {
  findShadowedClockCalls,
  inferWideSlots,
  lowerExpr,
} from './expressions.mts';
import {
  findComponent,
  bindFoldedPattern,
  declaredNames,
  moduleScope,
  collectState,
  settleBootInitials,
  collectComponents,
  collectHelpers,
  collectFontImports,
  collectImageImports,
  collectSvgImports,
  collectCallbacks,
  collectMemos,
  collectEffects,
  collectNativeEvents,
  bindConst,
} from './collect.mts';
import {collectAnims, collectRefs} from './animations.mts';
import {lowerBody, lowerEffect, lowerNativeEvent} from './handlers.mts';
import {collectPanResponders} from './pan-responder.mts';
import {expandComponentTables} from './component-tables.mts';
import {findReturned, markHooksAfterReturns} from './component-returns.mts';
import {emitReturned} from './control-flow.mts';
import {emitNode} from './nodes.mts';
import {fontUses, recordKeyboardFontUse} from './fonts.mts';
import {lowerKeyboardConfig} from './keyboard.mts';
import {itemValueAt} from './list-items.mts';
import {normalizeUndefined, parseApp} from './parse.mts';
import {collectNativeModules, optionalModulesOf} from './native-modules.mts';
import {readValueTypes} from './nullable-states.mts';
import type {NativeModule} from './native-modules.mts';
import {inlineCustomHooks} from './custom-hooks.mts';
import {lowerAsync} from './async.mts';
import {collectFields, lowerClasses} from './classes.mts';
import {lowerModuleState} from './module-state.mts';
import {
  namesComponentsRead,
  refuseConstantChanges,
} from './constant-changes.mts';
import {collectSavedData, lowerSavedData} from './saved-data.mts';
import type {SavedData} from './saved-data.mts';
import {
  bindCallbackFields,
  lowerStoredCallbacks,
  mapLists,
  newStoredCallbacks,
} from './stored-callbacks.mts';
import {rewriteWindowDimensions} from './window-dimensions.mts';
import {alertState, emitAlertDialogs, rewriteAlerts} from './alerts.mts';
import {rewriteFocusCalls} from './focus-calls.mts';
import {rewriteKeyboardDismiss} from './keyboard-dismiss.mts';
import {Out} from './out.mts';
import type {BlockStatement} from '@babel/types';
import type {ResolvedOptions} from './options.mts';
import {
  conditionalsOf,
  isStateDriven,
  nodesOf,
  updatedVectorOf,
} from './ir/nodes.mts';
import {
  expressionReads,
  listStates,
  nodeReads,
  vectorReads,
  workedStates,
} from './ir/reads.mts';
import type {IrApp} from './ir/app.mts';
import type {IrSlotStore} from './ir/source.mts';
import {wideSlotOf} from './ir/types.mts';
import type {SlotWidths} from './ir/types.mts';
import type {IrElement} from './ir/nodes.mts';
import type {IrCallback, IrStmt} from './ir/statements.mts';
import {bindRenderValues} from './list-order.mts';
import type {
  Env,
  FontUse,
  FunctionProp,
  ListState,
  Local,
  ScalarState,
  Scope,
  StateRecord,
} from './types.mts';
import {
  bindContextUses,
  contextsOf,
  refuseHiddenContexts,
} from './contexts.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Settles what only the whole app decides. With nothing for an update to re-apply there is no update,
 * so no body ends by asking for one. A composition that no start waits on has no waits for a stop to end.
 *
 * @param output  The lowered app's functions.
 * @param hasUpdate  The app has an update.
 */
function settleFunctions(output: Out, hasUpdate: boolean): void {
  const idleOwners = new Set(
    [...output.animationWaits.values()]
      .filter(record => !record.isStarted)
      .map(record => record.owner),
  );
  const settleStmts = (statements: IrStmt[]): void => {
    for (const statement of statements) {
      if (statement.kind === 'stopAnimations') {
        if (
          statement.waitOwner !== null &&
          idleOwners.has(statement.waitOwner)
        ) {
          statement.waitOwner = null;
        }
      } else if (statement.kind === 'if') {
        settleStmts(statement.consequent);
        settleStmts(statement.alternate ?? []);
      } else if (statement.kind === 'block' || statement.kind === 'loop') {
        settleStmts(statement.body);
      }
    }
  };
  const settle = (callback: IrCallback | null): void => {
    if (!callback) return;
    if (!hasUpdate) {
      callback.updatesState = false;
    }
    settleStmts(callback.body);
  };

  for (const handler of output.handlers) {
    if (handler.kind === 'callback') {
      settle(handler.callback);
    } else if (handler.kind === 'panEvent') {
      settle(handler.event.callback);
    }
  }
  for (const timer of output.timerFunctions) {
    settle(timer.callback);
  }
  for (const stored of output.storedCallbacks) {
    settle(stored.callback);
  }
  for (const handler of output.nativeEventHandlers) {
    settle(handler.callback);
  }
  for (const animationCallback of output.animationCallbacks) {
    if (animationCallback.kind === 'completion') {
      settle(animationCallback.completion);
    }
  }
  for (const effectFunction of output.effectFunctions) {
    if (effectFunction.kind === 'mount') {
      settleStmts(effectFunction.body);
    } else if (effectFunction.kind === 'cleanup') {
      settleStmts(effectFunction.effect.cleanup!);
    } else {
      settleStmts(effectFunction.effect.body);
    }
  }
  for (const mountEffect of output.mountEffects) {
    if (mountEffect.kind === 'inline') {
      settle(mountEffect.callback);
    } else if (mountEffect.kind === 'call' && !hasUpdate) {
      mountEffect.updatesState = false;
    }
  }
}

/**
 * Flags each state a node, drawing, or conditional reads, so a write to it marks it changed and the update sets
 * them again. One that also reads something untracked is set on every update, so its reads need no flag.
 *
 * @param root  The app's tree.
 * @param derivedLists  The lists filtered, sorted or split in render.
 * @param workedValues  The values memos and helpers loop for in render.
 */
function watchState(
  root: IrElement,
  derivedLists: ListState[],
  workedValues: ScalarState[],
): void {
  const reads = [
    ...nodesOf(root).flatMap(node => {
      const vector = updatedVectorOf(node);
      return [nodeReads(node), vector && vectorReads(vector)];
    }),
    ...conditionalsOf(root).map(conditional =>
      expressionReads(conditional.test),
    ),
    // A handler can read a filtered or sorted list that nothing draws, which must still be rebuilt.
    ...derivedLists.map(listStates),
    // So can a value a memo or a helper loops for.
    ...workedValues.map(workedStates),
  ];
  for (const read of reads) {
    read?.forEach(record => {
      record.isWatched = true;
    });
  }
}

/**
 * Refuses state a package cannot hold: a number in a list item that isn't finite, and a host value that would take
 * the name of the setter every app exports for the wall clock. A field an item leaves out starts at 0.
 *
 * @param stateRecords  The app's state, then each inlined instance's.
 */
function checkStateRecords(stateRecords: StateRecord[]): void {
  for (const record of stateRecords) {
    if (record.kind !== 'list') continue;
    for (const item of record.items) {
      for (const field of record.struct.fields) {
        const {present, value} = itemValueAt(item, field);
        if (field.kind === 'string' || field.kind === 'bool' || !present) {
          continue;
        }
        const number = Number(value);
        if (field.kind === 'float' || !Number.isFinite(number)) {
          checkNumber(number);
        }
      }
    }
  }
}

/**
 * Widens each int slot that has to hold 64 bits. A state or ref slot is typed from its initial value, so
 * `useState(0)` is an int until a setter stores Date.now() in it; the values lowering stored into the int slots
 * say which hold a timestamp or a number past the int range, following one through every slot it reaches.
 *
 * @param wide  Takes the slots widened, and what each holds.
 * @param stores  Every value lowering stored into an int slot.
 */
function widenSlots(wide: SlotWidths, stores: IrSlotStore[]): void {
  for (const [slot, width] of inferWideSlots(stores, new Map())) {
    wide.set(slot, width);
  }

  for (const {slot, target} of stores) {
    const width = wideSlotOf(wide, slot);
    if (target && width) {
      target.slotKind = 'i64';
      target.widened = width;
    }
  }
}

/**
 * Lowers a Flow B app's JSX (or TSX) source, widens the slots that hold 64 bits, then runs the typing pass and
 * the check pass over what lowering recorded. Pure (no I/O); the package backend (package/) writes the result.
 *
 * @param source  The App.jsx/App.tsx source text.
 * @param options  compilePackage's options, resolved (see resolveOptions).
 *
 * @returns The lowered app.
 */
export function lowerApp(source: string, options: ResolvedOptions): IrApp {
  beginBoot();
  try {
    const wide: SlotWidths = new Map();
    const stores: IrSlotStore[] = [];
    const {result, checks} = lowerWithChecks(
      () => lowerProgram(source, options, wide, stores),
      () => widenSlots(wide, stores),
    );
    const app = {...result, boot: endBoot(), checks};
    runChecks(app.checks);
    return app;
  } finally {
    abandonBoot();
  }
}

/**
 * Runs the compiler passes over the parsed app, from its module scope and hooks through the element tree to its
 * effects, recording the values the check pass checks.
 *
 * @param source  The App.jsx/App.tsx source text.
 * @param options  compilePackage's options, resolved (see resolveOptions).
 * @param wide  Takes the slots the typing pass widens.
 * @param stores  Collects every value stored into an int slot.
 *
 * @returns The lowered app, without its checks.
 */
function lowerProgram(
  source: string,
  options: ResolvedOptions,
  wide: SlotWidths,
  stores: IrSlotStore[],
): Omit<IrApp, 'boot' | 'checks'> {
  // Parse the app and prepare the AST for the passes below.
  let nativeModules = new Map<string, NativeModule>();
  let saved: SavedData | null = null;
  const {ast, layout} = parseApp(source, options, typed => {
    nativeModules = collectNativeModules(typed.program, options.nativeFiles);
    saved = collectSavedData(typed.program, nativeModules, options.sourceFiles);
    readValueTypes(typed.program);
  });
  // A node's offsets count through every file, the entry first.
  setBootSource(layout.files.map(file => file.source).join(''));
  normalizeUndefined(ast);
  lowerSavedData(ast, saved);
  const readNames = namesComponentsRead(ast);
  expandComponentTables(ast);
  markHooksAfterReturns(ast.program);
  lowerAsync(ast);
  lowerModuleState(ast);
  const classes = lowerClasses(ast);
  refuseConstantChanges(ast, readNames);
  rewriteWindowDimensions(ast);
  const raisesAlerts = rewriteAlerts(ast);
  rewriteKeyboardDismiss(ast);
  rewriteFocusCalls(ast);
  inlineCustomHooks(ast);
  refuseHiddenContexts(ast);
  const shadowedClock = findShadowedClockCalls(ast);

  // Seed the module scope with image imports (each is its baked-name string) so consts that use them can fold.
  const {screen} = options;
  const imageImports = collectImageImports(ast.program);
  const svgImports = collectSvgImports(ast.program);
  const fontImports = collectFontImports(ast.program);
  // An image import is its asset's name, and a font import its family's.
  const assetSeed = Object.fromEntries(
    [...imageImports, ...fontImports].map(([local, assetImport]) => [
      local,
      assetImport.name,
    ]),
  );
  // An instance named on its own is a constant too.
  const scope: Scope = moduleScope(ast.program, screen, {
    ...assetSeed,
    ...classes.instances,
  });
  const fields = collectFields(classes, scope, options.caps, ast.program);
  const storedCallbacks = newStoredCallbacks();
  bindCallbackFields(classes.stores, fields, options.caps, storedCallbacks);
  // Snapshot module bindings before App's consts fold in: child components close over these, not App's shadows.
  const moduleConstants: Scope = {...scope};
  const declared = findComponent(ast.program);
  // Hide redeclared module names, then fold the body's static consts so responsive `if`s resolve at compile time.
  for (const name of declaredNames((declared.body as BlockStatement).body)) {
    delete scope[name];
  }

  // What the module itself can read, where a context's default is worked out.
  const imageNames = new Map(
    [...imageImports].map(([, imageImport]) => [
      imageImport.name,
      imageImport.importPath,
    ]),
  ); // asset name → path
  const fontFamilies = new Map(
    [...fontImports].map(([, fontImport]) => [
      fontImport.name,
      fontImport.importPath,
    ]),
  );
  const moduleEnvironment: Env = {
    state: new Map(fields.byName),
    fields,
    locals: new Map(),
    constants: moduleConstants,
    moduleConstants,
    animations: new Map(),
    refs: new Map(),
    pans: new Map(),
    callbacks: new Map(),
    helpers: collectHelpers(
      {type: 'BlockStatement', body: [], directives: []},
      ast.program,
    ),
    imageNames,
    fontFamilies,
    svgImports,
    svgArtifacts: options.svgArtifacts || {},
    caps: options.caps,
    wide,
    stores,
    shadowedClock,
    constantLists: new Map(),
    derivedLists: new Map(),
    workedValues: new Map(),
    splitLists: new Map(),
    functionProps: new Map(),
    children: null,
    nativeModules,
    resolveInstances: classes.resolve,
    storedCallbacks,
  };
  moduleEnvironment.contexts = {
    records: contextsOf(ast.program),
    defaults: moduleEnvironment,
  };

  // The App has no provider above it, so a context it reads is the default.
  const appLocals = new Map<string, Local>();
  const appFunctionProps = new Map<string, FunctionProp>();
  const appPassed = new Map<string, string>();
  const contextNames = bindContextUses(
    declared.body as BlockStatement,
    moduleEnvironment,
    {
      scope,
      locals: appLocals,
      functionProps: appFunctionProps,
      lists: new Map(),
      passed: appPassed,
    },
  );
  // An instance a context gives is used through the name bound to it.
  const component = classes.resolve(
    declared,
    contextNames,
    scope,
    shadowedClock,
  );

  for (const statement of (component.body as BlockStatement).body) {
    if (
      statement.type !== 'VariableDeclaration' ||
      statement.kind !== 'const'
    ) {
      continue;
    }

    for (const declarator of statement.declarations) {
      if (declarator.id.type === 'ObjectPattern' && declarator.init) {
        try {
          bindFoldedPattern(scope, declarator.id, declarator.init);
        } catch (error) {
          rethrowFoldLimit(error); // not a fold, so bindRenderValues binds it
        }
        continue;
      }
      if (declarator.id.type !== 'Identifier' || !declarator.init) continue;
      if (contextNames.has(declarator.id.name)) continue;
      try {
        setBinding(
          scope,
          declarator.id.name,
          bindConst(
            declarator.id.name,
            evalStatic(declarator.init, withUndefined(scope), 'boot'),
          ),
        );
      } catch (error) {
        rethrowFoldLimit(error);
        // A dynamic const must hide a same-named module const, or the JSX quietly renders the module value.
        delete scope[declarator.id.name];
      }
    }
  }

  // Collect the component's state; a state name hides any module const of the same name from the folds.
  const state = collectState(
    component.body as BlockStatement,
    scope,
    options.caps,
    '',
    ast.program,
    component.body,
    {
      environment: {
        ...moduleEnvironment,
        constants: scope,
        locals: appLocals,
        functionProps: appFunctionProps,
        passed: appPassed,
      },
      body: component.body as BlockStatement,
      program: ast.program,
    },
  );
  for (const name of state.byName.keys()) {
    delete scope[name];
  }
  // The fields' slots are kept with the App's state.
  for (const [name, field] of fields.byName) {
    state.byName.set(name, field);
  }
  const activeAlert = raisesAlerts ? alertState() : null;
  if (activeAlert) {
    state.byName.set(activeAlert.name, activeAlert);
    state.bySetter.set(activeAlert.setter!, activeAlert);
  }

  // Collect the component's other hooks, plus the file's helpers and child components.
  const returned = findReturned(component.body as BlockStatement, scope);
  const animations = collectAnims(component.body, scope);
  const refs = collectRefs(component.body, scope);
  for (const name of [...animations.keys(), ...refs.keys()]) {
    delete scope[name];
  }

  const pans = collectPanResponders(component.body);
  const callbacks = collectCallbacks(component.body);
  const memos = collectMemos(component.body);
  const helpers = collectHelpers(component.body, ast.program);
  const components = collectComponents(ast.program);

  // The expression environment every emitter compiles against.
  const environment: Env = {
    state: state.byName,
    locals: appLocals,
    constants: scope,
    moduleConstants, // what an inlined child component sees (see emitComponent)
    fields,
    animations: animations,
    refs,
    pans,
    callbacks,
    helpers,
    imageNames,
    fontFamilies,
    svgImports,
    svgArtifacts: options.svgArtifacts || {},
    caps: options.caps,
    wide,
    stores,
    shadowedClock,
    constantLists: moduleEnvironment.constantLists,
    derivedLists: moduleEnvironment.derivedLists,
    workedValues: moduleEnvironment.workedValues,
    splitLists: moduleEnvironment.splitLists,
    functionProps: appFunctionProps,
    passed: appPassed,
    contexts: moduleEnvironment.contexts,
    nativeModules,
    resolveInstances: classes.resolve,
    storedCallbacks,
  };

  // A value worked out at boot lowers its slot against the app's environment.
  setBootLowering(environment, lowerExpr);
  settleBootInitials(state.byName.values());

  // Before emit, bind what the body works out in render.
  bindRenderValues(component.body, memos, environment);

  // Emit the scene graph from the root JSX; `output` collects everything else it lowers.
  const output = new Out(components, ast.program);
  output.release = Boolean(options.release);
  output.optionalModules = optionalModulesOf(nativeModules);
  output.alertState = activeAlert;
  const keyboard = lowerKeyboardConfig(ast.program, moduleConstants); // a module-level setKeyboardConfig({...})
  if (keyboard) {
    recordKeyboardFontUse(keyboard, output);
  }
  output.keyboardLayouts = keyboard?.layouts.map(layout => layout.name) ?? [];
  const picked = emitReturned(returned, scope, output, environment, state);
  let root: IrElement;
  let startsAtScreen = false;
  if (picked && picked.kind !== 'conditional') {
    root = picked;
  } else {
    startsAtScreen = true;
    // An App that picks what it returns has nothing that is always built, so the tree starts at the screen's own
    // node, which holds what it picks.
    const view = types.jsxIdentifier('View');
    const container = types.jsxElement(
      types.jsxOpeningElement(view, [], true),
      null,
      [],
    );
    root = emitNode(container, scope, output, environment, state);
    if (picked) nodesOf(root)[0].children.push(picked);
  }

  // Emit registered only the images it reached; a dynamic source can't be enumerated, so bake every import.
  if (output.bakeAllImages) {
    for (const [, imageImport] of imageImports) {
      output.images.set(imageImport.name, imageImport.importPath);
    }
  }

  // Lower effects (mount-once or dep-driven) after emit, so output.timerFunctions includes handler timers too.
  for (const effect of collectEffects(component.body)) {
    lowerEffect(effect, environment, state, output);
  }
  for (const call of collectNativeEvents(component.body)) {
    lowerNativeEvent(call, environment, state, output);
  }

  // Each stored callback is a function of its own, lowered once every call through its store is known.
  lowerStoredCallbacks(storedCallbacks, output, lowerBody);
  output.storedCallbacks = storedCallbacks.all;

  // Every alert raised is known by now, so their dialogs go under the root, after everything else.
  emitAlertDialogs(root, output);

  // An update exists only when something has to be re-applied after a state change, or a list filtered or sorted
  // in render rebuilt.
  const derivedLists = [...environment.derivedLists!.values()].flatMap(
    lists => [...lists.values()],
  );
  const workedValues = [...environment.workedValues!.values()].flatMap(
    values => [...values.values()],
  );
  // What the tree reads is known once it is typed.
  whenTyped(() => {
    const hasUpdate =
      nodesOf(root).some(
        node => isStateDriven(node) || updatedVectorOf(node) !== null,
      ) ||
      conditionalsOf(root).some(conditional => !conditional.toggle) ||
      output.dependencyEffects.length > 0 ||
      derivedLists.length > 0 ||
      workedValues.length > 0;
    settleFunctions(output, hasUpdate);
    if (hasUpdate) {
      watchState(root, derivedLists, workedValues);
    }
  });

  // So are the sizes its text picks between.
  const fonts: FontUse[] = [];
  whenTyped(() => fonts.push(...fontUses(output, fontFamilies)));

  const stateRecords = [
    ...state.byName.values(),
    ...output.childStateRecords,
    ...environment.constantLists!.values(),
    ...derivedLists,
    ...workedValues,
    ...[...environment.splitLists!.values()].flatMap(lists => [
      ...lists.values(),
    ]),
    ...mapLists(storedCallbacks),
  ];
  checkStateRecords(stateRecords);

  return {
    state: stateRecords,
    refs: [...refs.values(), ...output.childRefs],
    animations: [...animations.values(), ...output.childAnimations],
    keyboard,
    root,
    startsAtScreen,
    images: [...output.images.entries()].map(([name, importPath]) => ({
      name,
      importPath,
    })),
    fonts,
    output,
  };
}
