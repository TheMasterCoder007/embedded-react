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
 * The package backend: lowers the IR to a Flow B program for one panel.
 *
 * The tree becomes the root template and its constant prop sets. State, refs and values worked out at boot are
 * slots in the arena. Handlers, timer callbacks, effects, the boot function and the update function are
 * bytecode (codegen.mts). The update re-sets a node when a state it reads changed, sets
 * the props of a node that reads only boot values once, in its first pass, and queues the effects.
 *
 * An <Svg> drawing is a tape (vectors.mts): a baked one is committed when its node is built, and the update
 * rebuilds one state drives, after the nodes. setKeyboardConfig is the keyboard table, which
 * the runtime hands the engine at load.
 *
 * Animations (animations.mts): each animation is a leaf descriptor, each on_complete callback an
 * animation-done function, each completion a helper.
 *
 * A list is a pool of rows in the arena. Its `.map` is a row template, built once per row in the update's first
 * pass; a row shows while the list holds it. Rows whose nodes and handlers
 * are the same share a template, and a row handler reads its item through the row it was built for.
 *
 * A conditional on state is a branch template for each branch that has an element. The update destroys a branch
 * once its test picks another, then builds the one picked, before the first sibling after it that is built. All
 * the destroys of a pass come before its builds, so the panel's nodes are the most any one state of the app shows
 * at once. A conditional in a list row builds every branch with the row instead, and shows the one picked. The
 * code of a large branch is a helper the update calls, so no function holds more than one branch and the small
 * ones in it.
 *
 * A PanResponder is a handler for each responder event and a query function for each should-set predicate,
 * bound on each node that spreads it. Its gesture state is slots, kept by its grant, release and terminate
 * handlers, and a callback reads the gesture through them and EVT.
 *
 * An effect runs after an update pass, and one that set state asks for another, which shows what it set, as
 * React renders again after an effect sets state. A dep-driven effect checks its deps itself, when it runs,
 * each in turn. The mount effects run one after another, after the first pass; one that set state has the
 * pass after it queue the next.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {FONT_SIZE_MAX} from '../../../assets/font-limits.mts';
import {
  aotError,
  constantText,
  ENGINE_STRING_MAX,
  locateError,
} from '../diagnostics.mts';
import {
  hasRuntimeProps,
  isStateDriven,
  nodesOf,
  branchElements,
  stateDrivenVectorOf,
  updatedVectorOf,
} from '../ir/nodes.mts';
import {
  expressionReads,
  listReads,
  nodeReads,
  vectorReads,
  workedReads,
} from '../ir/reads.mts';
import {armedFlag} from '../ir/functions.mts';
import {AnimationPlan, doneFunctions, startPressFade} from './animations.mts';
import {bufferNeeds} from './buffer-needs.mts';
import {Arena, NO_INITIAL} from './arena.mts';
import {CallbackPlan} from './callbacks.mts';
import {FunctionBuilder, OP} from './bytecode.mts';
import {internedStates} from './enums.mts';
import {longestLiteral, stringCaps} from './string-caps.mts';
import {Codegen, notYet} from './codegen.mts';
import {
  BindingKind,
  ENGINE_VALUES,
  EventField,
  FLAG_DEBUG,
  FRAME_CELLS,
  FunctionKind,
  MAX_SPANS,
  NO_FUNCTION,
  NONE,
  Resource,
  SlotFlag,
  TemplateKind,
  ValueType,
} from './format.mts';
import {
  abiProp,
  constantPropEntry,
  floatBits,
  stringPropEntry,
} from './props.mts';
import {ProgramTables} from './tables.mts';
import {itemValueAt, rowEntries} from '../list-items.mts';
import {commitDrawing, VectorPlan} from './vectors.mts';
import type {Slot} from './arena.mts';
import type {CallbackSet, StoredCallback} from '../types.mts';
import type {Label, Register} from './bytecode.mts';
import type {ExprType, InputText, ProgramSlots} from './codegen.mts';
import type {SourcePosition} from '../diagnostics.mts';
import type {IrApp} from '../ir/app.mts';
import type {
  IrKeyboard,
  IrKeyboardKey,
  IrKeyIcon,
  IrKeyKind,
} from '../ir/keyboard.mts';
import {lowerCheck} from './checks.mts';
import type {IrBootSlot} from '../ir/boot.mts';
import type {IrExpr, IrNativeCall} from '../ir/expressions.mts';
import type {IrCompletion} from '../ir/animations.mts';
import type {
  IrDepEffect,
  IrMountEffect,
  IrNativeEventHandler,
  IrPressFade,
  NativeEvent,
} from '../ir/functions.mts';
import type {IrPanResponder, IrPanRole} from '../ir/pan-responder.mts';
import type {
  IrCallback,
  IrFocus,
  IrScrollTo,
  IrStmt,
  IrUpdateVector,
} from '../ir/statements.mts';
import type {
  IrBranch,
  IrChild,
  IrConditional,
  IrElement,
  IrNode,
} from '../ir/nodes.mts';
import type {IrStateDrivenVector} from '../ir/vectors.mts';
import type {StateReads} from '../ir/reads.mts';
import type {ResolvedOptions} from '../options.mts';
import type {TextSpan} from '../style-text.mts';
import type {
  ListState,
  Local,
  MountScope,
  ScalarState,
  StateRecord,
} from '../types.mts';
import type {
  Program,
  ProgramBinding,
  ProgramFunction,
  ProgramKey,
  ProgramKeyboard,
  ProgramNeed,
  ProgramPropEntry,
  ProgramRow,
  ProgramState,
  ProgramTape,
  ProgramTemplate,
  ProgramTemplateNode,
} from './writer.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A handler as a function: the callback, and the event it is entered with. */
interface HandlerFunction {
  index: number;
  callback: IrCallback;
  /** A <TouchableOpacity>'s fade, started before the callback. */
  fade: IrPressFade | null;
  event: number;
  name: string;
  /** For a <TextInput>'s onChangeText, the input it reads. */
  input: InputText | undefined;
  /** Bound in a list row: entered with the row it was built for. */
  inRow: boolean;
  /** A PanResponder event's: the responder's gesture state, and what the handler keeps of it. */
  gesture?: {statePrefix: string; role: IrPanRole};
  /** A PanResponder query's predicate, which the function returns. */
  test?: IrExpr;
}

/** A node in a list row that code reaches: its handle array, and its row. */
interface RowHandle {
  array: Slot;
  row: number;
}

/** A `.map` over a list: where its rows are built, and each row's template. */
interface Pool {
  list: ListState;
  rows: IrElement[];
  parent: IrNode;
  /** The siblings after it: the rows go before the first of them that is built. */
  after: IrChild[];
  anchors: Anchor[];
  /** The branch it is built with, or null for the first pass. */
  within: Within | null;
  templates: number[];
}

/** A conditional that builds the branch its test picks, and destroys it once the test picks another. */
interface Branching {
  conditional: IrConditional;
  /** The branches that build something, in source order; branch k is `alternatives[k - 1]`. */
  alternatives: IrElement[];
  /** Each branch's template. */
  templates: number[];
  parent: IrNode;
  /** The siblings after it: a branch goes before the first of them that is built. */
  after: IrChild[];
  anchors: Anchor[];
  /** The branch it sits in, or null when the root template builds its parent. */
  within: Within | null;
  /** The branch built, or 0 for none. */
  built: Slot;
  /** The built branch's first node. */
  root: Slot;
  /** The conditionals in its branches, at any depth, which go when it does. */
  nested: Branching[];
}

/** A branch of a conditional: what is in it is built only while the conditional has it built. */
interface Within {
  branching: Branching;
  /** Its number, from 1. */
  alternative: number;
}

/** A sibling something built later may go before: a node, a pool's first row, or a branch while one is built. */
type Anchor =
  {kind: 'node'; node: IrNode} | {kind: 'branching'; branching: Branching};

/** Lowers a part of the update that may be a helper, in the codegen of the function it ends up in. */
type UpdatePart = (codegen: Codegen) => void;

/** The pools and conditionals of a tree, and the branch each node sits in. */
interface TreePlan {
  pools: Pool[];
  /** Each conditional that builds its branches, each before those in its branches. */
  branchings: Branching[];
  places: Map<IrNode, Within>;
}

/** A branch whose components own something, which starts again each time the branch is built. */
interface Mount {
  scope: MountScope;
  branching: Branching;
  /** The branches of its conditional it is built with, by number. */
  alternatives: Set<number>;
  /** 0 while it isn't built, 1 once it is, and 2 once its mount effects have run. */
  state: Slot;
  /** Its components' mount effects, in the order they run. */
  effects: IrMountEffect[];
  /** Their effects with a cleanup. */
  cleanups: IrDepEffect[];
  /** The timer functions their code starts. */
  timers: string[];
}

/** A dep-driven effect's copy of one dep, and the type it is kept in. */
interface DepCopy {
  slot: Slot;
  type: ExprType;
}

/** What the effects keep between runs, and the passes that run them. */
interface EffectSlots {
  /** Each dep-driven effect's copy of each dep. */
  copies: Map<IrDepEffect, DepCopy[]>;
  /** Set while the dep checks queued wait for the first of them to start, and until the mount effects end. */
  checksQueued: Slot | null;
  /** The next mount effect the update queues, plus one; 0 for none. */
  mountNext: Slot | null;
  /** The mount effects the load runs: those outside every branch. */
  mounts: IrMountEffect[];
}

/** Everything lowering one program shares. */
interface Lowering {
  app: IrApp;
  slots: ProgramSlots;
  images: ReadonlySet<string>;
  /** Each node handle code reaches, by node, outside the list rows. */
  handles: Map<IrNode, Slot>;
  rowHandles: Map<IrNode, RowHandle>;
  /** Each list's row layout. */
  rows: ProgramRow[];
  pools: Pool[];
  branchings: Branching[];
  /** The branches whose components own something, each before those inside it. */
  mounts: Mount[];
  /** The branch each node in one sits in. */
  places: Map<IrNode, Within>;
  /** The branch and row templates, after the root. */
  templates: ProgramTemplate[];
  /** The buffer a <TextInput>'s onChangeText reads its text into. */
  inputText: Slot | null;
  /** The buffer each node with a text the update builds keeps it in: the engine reads it there. */
  textBuffers: Map<IrNode, Slot>;
  /** Handlers by name and event, in function order. */
  handlers: Map<string, HandlerFunction>;
  bindings: ProgramBinding[];
  /** Toggled by a handler that set state, so the update runs. */
  requested: Slot | null;
  /** Set only at load: it guards the props the update sets once, and runs the update's first pass. */
  once: Slot | null;
  /** Set until the update's first pass has built the rows outside the branches, so no later pass builds them. */
  rowsPending: Slot | null;
  /** Toggled by the resize function, so the update sets again what reads the screen's size. */
  resized: Slot | null;
  effects: EffectSlots;
  /**
   * The function each dep-driven effect checks its deps in, each mount effect's, and the ones a branch's mount
   * effects and cleanups run in.
   */
  effectFunctions: {
    checks: number[];
    mounts: number[];
    built: Map<Mount, number>;
    destroyed: Map<Mount, number>;
  };
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The most a u16 count or size in the format holds: a row's bytes, a panel's nodes, the row fields. */
const MAX_U16 = 0xffff;

/** Each engine event as the prop that takes it: ER_EVENT_LONG_PRESS → onLongPress. */
const EVENT_NAMES = new Map<number, string>(
  [...ENGINE_VALUES]
    .filter(([name]) => name.startsWith('ER_EVENT_'))
    .map(([name, value]) => [
      value,
      `on${name
        .slice('ER_EVENT_'.length)
        .toLowerCase()
        .replace(/(?:^|_)([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        )}`,
    ]),
);

/**
 * The words of update code past which a branch is a helper of its own. Smaller ones stay in the function around
 * them, so an app with many small conditionals doesn't use up ERB_MAX_FUNCTIONS.
 */
const UPDATE_SPLIT_WORDS = 512;

/** BUILD's instance operand when the template is no list row's. */
const NO_REGISTER = 0xff;

/** The most fields a row has: ROWGET names one in a byte. */
const MAX_ROW_FIELDS = 255;

/** Key kind → its ERKeyboardKey type. */
const KEY_TYPES: Record<IrKeyKind, string> = {
  char: 'ER_KEYBOARD_KEY_CHAR',
  layer: 'ER_KEYBOARD_KEY_LAYER',
  backspace: 'ER_KEYBOARD_KEY_BACKSPACE',
  done: 'ER_KEYBOARD_KEY_DONE',
  cursorLeft: 'ER_KEYBOARD_KEY_CURSOR_LEFT',
  cursorRight: 'ER_KEYBOARD_KEY_CURSOR_RIGHT',
};

/** Key icon → its ERKeyboardIcon. */
const KEY_ICON_VALUES: Record<IrKeyIcon, string> = {
  backspace: 'ER_KEYBOARD_ICON_BACKSPACE',
  enter: 'ER_KEYBOARD_ICON_ENTER',
  shift: 'ER_KEYBOARD_ICON_SHIFT',
  hide: 'ER_KEYBOARD_ICON_HIDE',
};

/** The highlight layer that means "never highlighted". */
const NEVER_HIGHLIGHTED = 255;

const MORE_NATIVE_EVENTS_HINT =
  'To allow more, set ER_AOT_MAX_NATIVE_EVENTS (the maxNativeEvents option) and build the firmware with ' +
  'ERB_MAX_NATIVE_EVENTS to match.';

/** A TextSpan's constant fields, in their ABI ids' order. */
const SPAN_FIELDS = [
  'color',
  'font_size',
  'font_weight',
  'font_style',
  'text_decoration',
  'letter_spacing',
] as const;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Refuses what a package can't lower yet, pointing at where it is.
 *
 * @param what  What the app uses.
 * @param location  Where in the source, when it is known.
 */
function notYetAt(what: string, location?: SourcePosition): never {
  try {
    notYet(what);
  } catch (error) {
    locateError(error, location);
    throw error;
  }
}

/** Whether the update sets a node's props once, at load: they read only boot values, or it has spans. */
const isSetOnce = (node: IrNode): boolean =>
  !isStateDriven(node) && (hasRuntimeProps(node) || node.spans !== null);

/*----------------------------------------------------------------------------------------------------------------------
 - Slots
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Every string local a statement list declares.
 *
 * @param statements  The statements.
 * @param found  Collects each local's name.
 */
function stringLocals(statements: IrStmt[], found: Set<string>): void {
  for (const statement of statements) {
    if (
      statement.kind === 'declareLocal' &&
      statement.initializer.type.kind === 'string'
    ) {
      found.add(statement.name);
    } else if (statement.kind === 'if') {
      stringLocals(statement.consequent, found);
      stringLocals(statement.alternate ?? [], found);
    } else if (statement.kind === 'block') {
      stringLocals(statement.body, found);
    } else if (statement.kind === 'loop') {
      stringLocals(statement.body, found);
      stringLocals(statement.step, found);
    }
  }
}

/**
 * Every native call in a value that returns strings, at any depth: each copies them into buffers of its own.
 *
 * @param value  The statements, or any part of them.
 * @param found  Collects the calls.
 * @param seen  What has been walked, so a value reached twice is walked once.
 */
function stringNativeCalls(
  value: unknown,
  found: Set<IrNativeCall>,
  seen = new Set<object>(),
): void {
  if (!value || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach(child => stringNativeCalls(child, found, seen));
    return;
  }
  const record = value as Record<string, unknown>;
  const call = record as Partial<IrNativeCall>;
  if (
    call.import &&
    call.callArguments &&
    call.import.results.includes('string')
  ) {
    found.add(call as IrNativeCall);
  }
  for (const [key, child] of Object.entries(record)) {
    // Where a value came from repeats its reads, and a location holds none.
    if (key !== 'source' && key !== 'location') {
      stringNativeCalls(child, found, seen);
    }
  }
}

/** An updateVector, scrollTo or focus call, and where it is in the source. */
type NodeCall = Extract<IrStmt, IrUpdateVector | IrScrollTo | IrFocus>;

/**
 * Every updateVector, scrollTo and focus call a statement list makes.
 *
 * @param statements  The statements.
 * @param found  Collects the calls.
 */
function nodeCalls(statements: IrStmt[], found: NodeCall[]): void {
  for (const statement of statements) {
    if (
      statement.kind === 'updateVector' ||
      statement.kind === 'scrollTo' ||
      statement.kind === 'focus'
    ) {
      found.push(statement);
    } else if (statement.kind === 'if') {
      nodeCalls(statement.consequent, found);
      nodeCalls(statement.alternate ?? [], found);
    } else if (statement.kind === 'block') {
      nodeCalls(statement.body, found);
    } else if (statement.kind === 'loop') {
      nodeCalls(statement.body, found);
      nodeCalls(statement.step, found);
    }
  }
}

/**
 * Every state and list a statement list sets.
 *
 * @param statements  The statements.
 * @param found  Collects the states.
 */
function statesSet(statements: IrStmt[], found: Set<StateRecord>): void {
  for (const statement of statements) {
    if (statement.kind === 'setState' || statement.kind === 'setStateText') {
      found.add(statement.state);
    } else if ('list' in statement) {
      found.add(statement.list);
    } else if (statement.kind === 'if') {
      statesSet(statement.consequent, found);
      statesSet(statement.alternate ?? [], found);
    } else if (statement.kind === 'block') {
      statesSet(statement.body, found);
    } else if (statement.kind === 'loop') {
      statesSet(statement.body, found);
      statesSet(statement.step, found);
    }
  }
}

/**
 * A slot that holds a stored callback, or none.
 *
 * @param set  The callbacks it can name.
 * @param slots  The program's slots.
 *
 * @returns The slot, which starts with none.
 */
function functionSlot(set: CallbackSet, slots: ProgramSlots): Slot {
  return Object.assign(slots.arena.slot(ValueType.function, NO_FUNCTION), {
    aux: slots.callbacks.set(set),
  });
}

/**
 * The type a dep's copy is kept in.
 *
 * @param dependency  The dep.
 *
 * @returns Its type.
 */
function depType(dependency: IrExpr): ExprType {
  switch (dependency.type.kind) {
    case 'bool':
    case 'float':
    case 'int64':
    case 'string':
      return dependency.type.kind;
    default:
      return 'int';
  }
}

/**
 * Whether a dep-driven effect or its cleanup sets state, so an update runs after it.
 *
 * @param effect  The effect.
 *
 * @returns Whether it does.
 */
const setsState = (effect: IrDepEffect): boolean => {
  const states = new Set<StateRecord>();
  statesSet(effect.body, states);
  statesSet(effect.cleanup ?? [], states);
  return states.size > 0;
};

/**
 * Whether a mount effect sets state, so an update runs after it.
 *
 * @param mountEffect  The mount effect.
 *
 * @returns Whether it does.
 */
const mountUpdates = (mountEffect: IrMountEffect): boolean =>
  mountEffect.kind === 'inline'
    ? mountEffect.callback.updatesState
    : mountEffect.kind === 'call' && mountEffect.updatesState;

/**
 * Every statement list the program runs outside the update and boot functions.
 *
 * @param app  The app.
 *
 * @returns The lists.
 */
function bodies(app: IrApp): IrStmt[][] {
  const {output} = app;
  return [
    ...output.handlers.flatMap(handler =>
      handler.kind === 'callback'
        ? [handler.callback.body]
        : handler.kind === 'panEvent' && handler.event.callback
          ? [handler.event.callback.body]
          : [],
    ),
    ...output.timerFunctions.map(timer => timer.callback!.body),
    ...output.storedCallbacks.map(stored => stored.callback!.body),
    ...output.nativeEventHandlers.map(handler => handler.callback.body),
    ...output.effectFunctions.map(effectFunction =>
      effectFunction.kind === 'mount'
        ? effectFunction.body
        : effectFunction.kind === 'cleanup'
          ? effectFunction.effect.cleanup!
          : effectFunction.effect.body,
    ),
    ...output.mountEffects.flatMap(mountEffect =>
      mountEffect.kind === 'inline' ? [mountEffect.callback.body] : [],
    ),
    ...completionsOf(app).map(completion => completion.body),
  ];
}

/**
 * Every animation completion, in the order the app declares them.
 *
 * @param app  The app.
 *
 * @returns The completions.
 */
const completionsOf = (app: IrApp): IrCompletion[] =>
  app.output.animationCallbacks.flatMap(callback =>
    callback.kind === 'completion' ? [callback.completion] : [],
  );

/**
 * A state's slot: a scalar's own, or a list's pool.
 *
 * @param state  The state.
 * @param slots  The program's slots.
 *
 * @returns The slot.
 */
const stateSlotOf = (state: StateRecord, slots: ProgramSlots): Slot =>
  state.kind === 'list'
    ? slots.lists.get(state)!.slot
    : slots.states.get(state)!;

/**
 * The first node an element builds.
 *
 * @param element  The element.
 *
 * @returns The node.
 */
const firstNode = (element: IrElement): IrNode =>
  element.kind === 'component' ? firstNode(element.root) : element.node;

/**
 * Walks a tree for its pools and the conditionals that build their branches, and the branch each node sits in.
 * A list inside a list's row is refused.
 *
 * @param element  The element.
 * @param within  The branch it sits in, or null.
 * @param plan  Collects what the walk finds.
 * @param arena  Lays out each conditional's slots.
 */
function planTree(
  element: IrElement,
  within: Within | null,
  plan: TreePlan,
  arena: Arena,
): void {
  if (element.kind === 'component') {
    planTree(element.root, within, plan, arena);
    return;
  }
  const {node} = element;
  if (within) {
    plan.places.set(node, within);
  }
  node.children.forEach((child, index) => {
    const after = node.children.slice(index + 1);
    if (child.kind === 'element') {
      planTree(child.element, within, plan, arena);
    } else if (child.kind === 'conditional' && child.toggle) {
      branchElements(child).forEach(branch =>
        planTree(branch, within, plan, arena),
      );
    } else if (child.kind === 'conditional') {
      const branching: Branching = {
        conditional: child,
        alternatives: branchElements(child),
        templates: [],
        parent: node,
        after,
        anchors: [],
        within,
        built: arena.slot(ValueType.int, 0),
        root: arena.slot(ValueType.node),
        nested: [],
      };
      plan.branchings.push(branching);
      for (let outer = within; outer; outer = outer.branching.within) {
        outer.branching.nested.push(branching);
      }
      branching.alternatives.forEach((alternative, place) =>
        planTree(alternative, {branching, alternative: place + 1}, plan, arena),
      );
    } else {
      for (const row of child.rows) {
        const nested = nodesOf(row).find(rowNode =>
          rowNode.children.some(rowChild => rowChild.kind === 'pool'),
        );
        if (nested) {
          notYetAt('a list inside a list row', nested.location);
        }
        if (within) {
          nodesOf(row).forEach(rowNode => plan.places.set(rowNode, within));
        }
      }
      plan.pools.push({
        list: child.list,
        rows: child.rows,
        parent: node,
        after,
        anchors: [],
        within,
        templates: [],
      });
    }
  });
}

/**
 * The branches whose components own something: state, refs, animated values, effects or timers.
 *
 * @param app  The app.
 * @param branchings  The tree's conditionals that build their branches, each before those in its branches.
 * @param arena  Lays out each branch's slot.
 *
 * @returns The branches, each before those inside it.
 */
function planMounts(
  app: IrApp,
  branchings: Branching[],
  arena: Arena,
): Mount[] {
  const {output} = app;
  const mounts: Mount[] = [];
  for (const branching of branchings) {
    // A conditional that is another's branch shares its branching, so a scope may hold several of its branches.
    const found = new Map<MountScope, Set<number>>();
    const visit = (branch: IrBranch, scopes: MountScope[]): void => {
      if (branch?.kind === 'conditional') {
        const {scopes: own} = branch;
        visit(branch.whenTrue, own ? [...scopes, own.whenTrue] : scopes);
        visit(branch.whenFalse, own ? [...scopes, own.whenFalse] : scopes);
        return;
      }
      if (!branch) {
        return;
      }
      const alternative = branching.alternatives.indexOf(branch) + 1;
      for (const scope of scopes) {
        found.set(scope, (found.get(scope) ?? new Set()).add(alternative));
      }
    };
    visit(branching.conditional, []);
    for (const [scope, alternatives] of found) {
      const effects = output.mountEffects.filter(
        mountEffect => mountEffect.scope === scope,
      );
      const timers = output.timerFunctions.flatMap(timer =>
        timer.scope === scope ? [timer.name] : [],
      );
      if (
        !scope.states.length &&
        !scope.refs.length &&
        !scope.animations.length &&
        !effects.length &&
        !timers.length
      ) {
        continue;
      }
      mounts.push({
        scope,
        branching,
        alternatives,
        state: arena.slot(ValueType.int, 0),
        effects,
        cleanups: effects.flatMap(mountEffect =>
          mountEffect.kind === 'depEffect' && mountEffect.effect.hasCleanup
            ? [mountEffect.effect]
            : [],
        ),
        timers,
      });
    }
  }
  return mounts;
}

/**
 * The siblings something goes before, in order: each branch until one that is always built when they are.
 *
 * @param after  The siblings after it.
 * @param pools  The tree's pools.
 * @param branchings  The tree's conditionals that build their branches.
 *
 * @returns The anchors; none when it goes last.
 */
function anchorsOf(
  after: IrChild[],
  pools: Pool[],
  branchings: Branching[],
): Anchor[] {
  const anchors: Anchor[] = [];
  for (const child of after) {
    const first =
      child.kind === 'element'
        ? child.element
        : child.kind === 'pool'
          ? (pools.find(pool => pool.rows === child.rows)?.rows[0] ?? null)
          : child.toggle
            ? (branchElements(child)[0] ?? null)
            : null;
    if (first) {
      anchors.push({kind: 'node', node: firstNode(first)});
      return anchors;
    }
    if (child.kind === 'conditional' && !child.toggle) {
      anchors.push({
        kind: 'branching',
        branching: branchings.find(
          branching => branching.conditional === child,
        )!,
      });
    }
  }
  return anchors;
}

/**
 * Plans every slot the program uses, then lays the arena out.
 *
 * @param app  The app.
 * @param tables  The program's tables.
 * @param caps  The buffer sizes, and the timers that run at once.
 *
 * @returns The slots, the node handles, and the bookkeeping bits.
 */
function planSlots(
  app: IrApp,
  tables: ProgramTables,
  caps: ResolvedOptions['caps'],
): Pick<
  Lowering,
  | 'slots'
  | 'handles'
  | 'rowHandles'
  | 'rows'
  | 'pools'
  | 'branchings'
  | 'mounts'
  | 'places'
  | 'inputText'
  | 'textBuffers'
  | 'requested'
  | 'once'
  | 'rowsPending'
  | 'resized'
  | 'effects'
> {
  const {output} = app;
  const arena = new Arena();
  const animations = new AnimationPlan(app, arena);
  const slots: ProgramSlots = {
    arena,
    tables,
    states: new Map(),
    lists: new Map(),
    refs: new Map(),
    boot: new Map(),
    stringLocals: new Map(),
    nativeStrings: new Map(),
    enums: new Map(),
    kept: new Map(),
    hoisted: new Map(),
    armed: new Map(),
    timerFunctions: new Map(),
    callbacks: new CallbackPlan(),
    animations,
    gestures: new Map(),
    vectors: new VectorPlan(arena),
  };

  // String state with a closed set of values is an interned enum, starting at its initial value (the first).
  for (const [state, values] of internedStates(app)) {
    slots.enums.set(state, {
      set: slots.enums.size,
      values,
    });
  }

  // Each string buffer is sized from the values that reach it.
  const stringCap = stringCaps(
    app,
    new Map([...slots.enums].map(([state, {values}]) => [state, values])),
    caps.listStrCap - 1,
  );

  // State, each with a dirty bit when a node reads it.
  for (const state of app.state) {
    if (state.kind === 'list') {
      continue;
    }
    const interned = slots.enums.get(state);
    // One the boot function sets starts at 0, so nothing of the build's panel is left in the package.
    const initial = state.bootInitial
      ? state.slotKind === 'string'
        ? ''
        : 0
      : state.initial;
    const slot = state.callbacks
      ? functionSlot(state.callbacks, slots)
      : interned
        ? Object.assign(arena.slot(ValueType.enum, 0), {aux: interned.set})
        : state.slotKind === 'string'
          ? arena.slot(
              ValueType.string,
              tables.string(String(initial)),
              stringCap.state(state),
            )
          : state.slotKind === 'i64'
            ? arena.slot(
                ValueType.int64,
                tables.constant64(BigInt(Math.trunc(Number(initial)))),
              )
            : state.slotKind === 'float'
              ? arena.slot(ValueType.float, floatBits(Number(initial)))
              : arena.slot(
                  state.isBoolean ? ValueType.bool : ValueType.int,
                  Math.trunc(Number(initial)) | 0,
                );
    // A host value an effect's deps may read runs an update when it is set.
    if (state.isWatched || (state.host && output.dependencyEffects.length)) {
      arena.track(slot);
    }
    slots.states.set(state, slot);
  }

  // The copy a body keeps of a state it sets and then reads: a slot like the state's, which nothing watches.
  for (const state of output.keptStates) {
    const interned = slots.enums.get(state);
    slots.kept.set(
      state,
      state.callbacks
        ? functionSlot(state.callbacks, slots)
        : interned
          ? Object.assign(arena.slot(ValueType.enum, 0), {aux: interned.set})
          : state.slotKind === 'string'
            ? arena.slot(
                ValueType.string,
                tables.string(''),
                stringCap.state(state),
              )
            : state.slotKind === 'i64'
              ? arena.slot(ValueType.int64, tables.constant64(0n))
              : state.slotKind === 'float'
                ? arena.slot(ValueType.float, 0)
                : arena.slot(
                    state.isBoolean ? ValueType.bool : ValueType.int,
                    0,
                  ),
    );
  }

  // A list is a pool of rows, empty at load; the boot function appends its first items. Each row field is
  // 4-aligned, and a string field holds its cap and a terminator.
  const rows: ProgramRow[] = [];
  for (const state of app.state) {
    if (state.kind !== 'list') {
      continue;
    }
    if (!state.struct.fields.length) {
      notYet(`list state "${state.name}", whose items have no fields`);
    }
    const entries = rowEntries(state.struct);
    if (entries.length > MAX_ROW_FIELDS) {
      throw aotError(
        `AOT: list state "${state.name}" has ${entries.length} fields, but a package row holds ${MAX_ROW_FIELDS}`,
        'give the items fewer fields, or fewer that some items leave out (each of those takes two).',
      );
    }
    let size = 0;
    const fields = entries.map(({field, presence}) => {
      const isString = !presence && field.kind === 'string';
      const capacity = isString ? stringCap.field(state, field.key) : 0;
      // A callback field names its set where a string field keeps its cap.
      const holdsCallback = !presence && field.callbacks;
      const entry = {
        type: presence
          ? ValueType.bool
          : holdsCallback
            ? ValueType.function
            : ValueType[field.kind],
        cap: holdsCallback ? slots.callbacks.set(holdsCallback) : capacity,
        offset: size,
      };
      size += isString ? (capacity + 1 + 3) & ~3 : 4;
      return entry;
    });
    if (size > MAX_U16) {
      throw aotError(
        `AOT: a row of list state "${state.name}" takes ${size} bytes, but a package row holds ${MAX_U16 - 3}`,
        'shorten its strings, or give the items fewer text fields.',
      );
    }
    const slot = arena.list(rows.length, size, state.capacity);
    rows.push({size, fields});
    if (state.isWatched) {
      arena.track(slot);
    }
    // An appended item's text is built in a buffer of its own, then copied into the row.
    const buffers = new Map(
      state.struct.fields
        .filter(field => field.kind === 'string')
        .map(field => [
          field.key,
          arena.slot(
            ValueType.string,
            undefined,
            stringCap.field(state, field.key),
          ),
        ]),
    );
    slots.lists.set(state, {slot, buffers});
  }
  const fieldCount = rows.reduce((count, row) => count + row.fields.length, 0);
  if (fieldCount > MAX_U16) {
    throw aotError(
      `AOT: the lists have ${fieldCount} fields in all, but a package holds ${MAX_U16}`,
      'use fewer lists, or give their items fewer fields.',
    );
  }

  for (const ref of app.refs) {
    if (ref.kind !== 'value') {
      continue;
    }
    slots.refs.set(
      ref,
      ref.slotKind === 'i64'
        ? arena.slot(
            ValueType.int64,
            tables.constant64(BigInt(Math.trunc(ref.initial))),
          )
        : ref.slotKind === 'float'
          ? arena.slot(ValueType.float, floatBits(ref.initial))
          : arena.slot(ValueType.int, Math.trunc(ref.initial) | 0),
    );
  }

  // Boot values: a fraction is kept as a double.
  for (const bootSlot of app.boot.slots) {
    // A saved string is loaded straight into its field, which is the only thing that reads it.
    const savedField =
      bootSlot.saved && bootSlot.type.kind === 'string'
        ? app.state.find(
            state =>
              state.kind === 'scalar' &&
              state.field &&
              state.bootInitial === bootSlot,
          )
        : undefined;
    if (savedField) {
      slots.boot.set(bootSlot, slots.states.get(savedField as ScalarState)!);
      continue;
    }
    const slot =
      bootSlot.type.kind === 'float'
        ? arena.slot(ValueType.double)
        : bootSlot.type.kind === 'string'
          ? arena.slot(
              ValueType.string,
              undefined,
              bootSlot.initializer.kind === 'expr'
                ? longestLiteral(bootSlot.initializer.expression)
                : 1,
            )
          : arena.slot(
              bootSlot.type.kind === 'bool' ? ValueType.bool : ValueType.int,
            );
    slot.flags |= SlotFlag.bootOnly;
    slots.boot.set(bootSlot, slot);
  }

  // The effect locals a cleanup reads, and each effect's armed flag and copy of each dep.
  for (const declaration of output.effectDeclarations) {
    if (declaration.kind === 'local') {
      slots.hoisted.set(
        declaration.name,
        declaration.slotKind === 'string'
          ? arena.slot(
              ValueType.string,
              undefined,
              stringCap.local(declaration.name),
            )
          : arena.slot(
              declaration.slotKind === 'i64'
                ? ValueType.int64
                : declaration.slotKind === 'float'
                  ? ValueType.float
                  : ValueType.int,
            ),
      );
    } else if (declaration.kind === 'armed') {
      slots.armed.set(
        armedFlag(declaration.effect.id),
        arena.slot(ValueType.bool),
      );
    }
  }
  const copies = new Map<IrDepEffect, DepCopy[]>();
  for (const effect of output.dependencyEffects) {
    copies.set(
      effect,
      effect.dependencies.map(dependency => {
        const type = depType(dependency);
        return {
          type,
          slot:
            type === 'string'
              ? arena.slot(
                  ValueType.string,
                  undefined,
                  stringCap.value(dependency),
                )
              : arena.slot(ValueType[type]),
        };
      }),
    );
  }

  const locals = new Set<string>();
  for (const body of bodies(app)) {
    stringLocals(body, locals);
  }
  for (const state of app.state) {
    if (state.kind === 'scalar' && state.worked) {
      stringLocals(state.worked.rebuild, locals);
    }
  }
  for (const name of locals) {
    if (!slots.hoisted.has(name)) {
      slots.stringLocals.set(
        name,
        arena.slot(ValueType.string, undefined, stringCap.local(name)),
      );
    }
  }

  // A native call's string result can be anything a write holds. A record's strings take a buffer each, one after
  // another, as CALLNS names the first.
  const nativeCalls = new Set<IrNativeCall>();
  stringNativeCalls(bodies(app), nativeCalls);
  stringNativeCalls(
    app.boot.slots.map(bootSlot => bootSlot.initializer),
    nativeCalls,
  );
  for (const call of nativeCalls) {
    const buffers = call.import.results
      .filter(type => type === 'string')
      .map(() =>
        arena.slot(ValueType.string, undefined, ENGINE_STRING_MAX.ER_TEXT_MAX),
      );
    slots.nativeStrings.set(call, buffers[0]);
  }

  const nodes = nodesOf(app.root);
  // A <TextInput>'s onChangeText reads the input's text, through its handle.
  const handles = new Map<IrNode, Slot>();
  const readsInput = (node: IrNode): boolean =>
    node.wiring.some(
      wire => wire.kind === 'event' && wire.event === 'ER_EVENT_CHANGE_TEXT',
    );
  // An updateVector call draws on the node its ref holds, and a scrollTo call scrolls it: the last one built with
  // the ref.
  const calls: NodeCall[] = [];
  for (const body of bodies(app)) {
    nodeCalls(body, calls);
  }
  const callOf = new Map(calls.map(call => [call.node, call]));
  const refNodes = new Map<string, IrNode>();
  for (const node of nodes) {
    for (const wire of node.wiring) {
      if (wire.kind === 'ref' && callOf.has(wire.slot)) {
        refNodes.set(wire.slot, node);
      }
    }
  }
  const drawnOn = new Map(
    [...refNodes].map(([ref, node]) => [node, callOf.get(ref)!.kind]),
  );
  for (const call of calls) {
    if (call.kind !== 'scrollTo') continue;
    const node = refNodes.get(call.node);
    if (
      node?.type !== 'ER_NODE_SCROLL_VIEW' &&
      node?.type !== 'ER_NODE_FLAT_LIST'
    ) {
      const error = aotError(
        'AOT: scrollTo() takes a ref that is on a <ScrollView>',
        'put ref={…} on the <ScrollView> to scroll, and pass its `.current`.',
      );
      locateError(error, node?.location ?? call.location);
      throw error;
    }
  }
  const reached = (node: IrNode): boolean =>
    isStateDriven(node) ||
    isSetOnce(node) ||
    readsInput(node) ||
    stateDrivenVectorOf(node) !== null;

  const {pools, branchings, places}: TreePlan = {
    pools: [],
    branchings: [],
    places: new Map(),
  };
  planTree(app.root, null, {pools, branchings, places}, arena);
  const mounts = planMounts(app, branchings, arena);
  for (const placed of [...pools, ...branchings]) {
    placed.anchors = anchorsOf(placed.after, pools, branchings);
  }
  // Rows and branches are built under their parent, before an anchor.
  const builtUnder = new Set(
    [...pools, ...branchings].flatMap(placed => [
      placed.parent,
      ...placed.anchors.flatMap(anchor =>
        anchor.kind === 'node' ? [anchor.node] : [],
      ),
    ]),
  );

  // A row's node keeps its handle in an array by the row, one array for each place in the row that needs one.
  const rowHandles = new Map<IrNode, RowHandle>();
  for (const pool of pools) {
    const arrays: Slot[] = [];
    const anchoring =
      pool.rows.length > 0 && builtUnder.has(firstNode(pool.rows[0]));
    pool.rows.forEach((rowElement, row) =>
      nodesOf(rowElement).forEach((node, place) => {
        if (readsInput(node)) {
          notYetAt('onChangeText in a list row', node.location);
        }
        if (drawnOn.has(node)) {
          notYetAt(
            `${drawnOn.get(node)} on a node in a list row`,
            node.location,
          );
        }
        // Every row's first node, when the first row's is an anchor, so the rows can still share a template.
        if (reached(node) || (anchoring && place === 0)) {
          arrays[place] ??= arena.slot(ValueType.node, 0, pool.list.capacity);
          rowHandles.set(node, {array: arrays[place], row});
        }
      }),
    );
  }

  // A branch's first node keeps its handle in its conditional's slot, which every branch of it shares.
  for (const branching of branchings) {
    for (const alternative of branching.alternatives) {
      handles.set(firstNode(alternative), branching.root);
    }
  }
  for (const node of nodes) {
    if (drawnOn.has(node) && places.has(node)) {
      const error = aotError(
        drawnOn.get(node) === 'scrollTo'
          ? 'AOT: scrollTo scrolls a node a conditional builds and destroys'
          : drawnOn.get(node) === 'focus'
            ? 'AOT: focus() focuses a node a conditional builds and destroys'
            : 'AOT: updateVector draws on a node a conditional builds and destroys',
        'keep the node built and show it with visible={…} instead.',
      );
      locateError(error, node.location);
      throw error;
    }
    if (
      !rowHandles.has(node) &&
      !handles.has(node) &&
      (reached(node) || builtUnder.has(node) || drawnOn.has(node))
    ) {
      handles.set(node, arena.slot(ValueType.node));
    }
  }
  for (const [ref, node] of refNodes) {
    slots.vectors.refNodes.set(ref, handles.get(node)!);
  }
  const inputText = nodes.some(readsInput)
    ? arena.slot(ValueType.string, undefined, ENGINE_STRING_MAX.ER_TEXT_MAX)
    : null;
  const textBuffers = new Map<IrNode, Slot>();
  for (const node of nodes) {
    if (node.text && constantText(node.text) === null) {
      textBuffers.set(
        node,
        arena.slot(ValueType.string, undefined, stringCap.text(node.text)),
      );
    }
  }

  // Each PanResponder's gesture state.
  for (const pan of output.panResponders) {
    slots.gestures.set(pan.statePrefix, {
      granted: arena.slot(ValueType.bool),
      baseDeltaX: arena.slot(ValueType.int),
      baseDeltaY: arena.slot(ValueType.int),
      x0: arena.slot(ValueType.int),
      y0: arena.slot(ValueType.int),
    });
  }

  const requestsUpdate =
    output.handlers.some(handler =>
      handler.kind === 'callback'
        ? handler.callback.updatesState
        : handler.kind === 'panEvent' && !!handler.event.callback?.updatesState,
    ) ||
    output.timerFunctions.some(timer => timer.callback!.updatesState) ||
    output.storedCallbacks.some(stored => stored.callback!.updatesState) ||
    output.nativeEventHandlers.some(handler => handler.callback.updatesState) ||
    output.mountEffects.some(
      mountEffect =>
        mountUpdates(mountEffect) ||
        (mountEffect.kind === 'depEffect' && setsState(mountEffect.effect)),
    ) ||
    output.dependencyEffects.some(setsState) ||
    completionsOf(app).some(completion => completion.updatesState);
  const requested = requestsUpdate
    ? arena.track(arena.slot(ValueType.bool))
    : null;
  const hasEffects =
    output.dependencyEffects.length > 0 || output.mountEffects.length > 0;
  const once =
    hasEffects ||
    pools.length ||
    nodes.some(
      node =>
        isStateDriven(node) || isSetOnce(node) || stateDrivenVectorOf(node),
    )
      ? arena.track(arena.slot(ValueType.bool))
      : null;
  const resized = app.boot.slots.some(
    bootSlot => bootSlot.initializer.kind === 'screen',
  )
    ? arena.track(arena.slot(ValueType.bool))
    : null;
  // A value, not a dirty bit: the host can set every bit on a running app.
  const rowsPending = pools.some(pool => !pool.within)
    ? arena.slot(ValueType.bool, 1)
    : null;

  // The mount effects run each dep-driven effect first, so its checks wait for the last of them.
  const loadMounts = output.mountEffects.filter(
    mountEffect => !mountEffect.scope,
  );
  const checksQueued = output.dependencyEffects.length
    ? arena.slot(ValueType.bool, loadMounts.length ? 1 : 0)
    : null;
  // The first mount effect is queued by the first pass.
  const mountNext = loadMounts.length ? arena.slot(ValueType.int, 1) : null;

  if (output.timerFunctions.length) {
    arena.timerTable(caps.maxTimers);
  }
  // A pass queues each dep-driven effect's check unless a batch is waiting to start, so the queue holds one waiting
  // batch, the rest of the one running, and the next mount effect.
  if (hasEffects) {
    arena.eventQueue(2 * output.dependencyEffects.length + 1);
  }
  // A branch's mount effects wait once, and so does what ends it.
  arena.eventQueue(
    mounts.filter(mount => mount.effects.length).length +
      mounts.filter(endsLater).length,
  );

  arena.layOut();
  return {
    slots,
    handles,
    rowHandles,
    rows,
    pools,
    branchings,
    mounts,
    places,
    inputText,
    textBuffers,
    requested,
    once,
    rowsPending,
    resized,
    effects: {copies, checksQueued, mountNext, mounts: loadMounts},
  };
}

/*----------------------------------------------------------------------------------------------------------------------
 - Templates
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A node's constant props as a prop set: its style, then a placeholder,
 * text, and image known at compile time.
 *
 * @param node  The node.
 * @param lowering  The program being lowered.
 *
 * @returns The set's entries.
 */
function constantProps(node: IrNode, lowering: Lowering): ProgramPropEntry[] {
  const {tables} = lowering.slots;
  const entries = node.constantProps.map(prop =>
    constantPropEntry(prop.field, prop.value),
  );
  if (node.placeholder != null) {
    entries.push(
      stringPropEntry('placeholder', tables.string(node.placeholder)),
    );
  }

  const text = node.text ? constantText(node.text) : null;
  if (text !== null) {
    entries.push(stringPropEntry('text', tables.string(text)));
  }

  // The runtime only loads a package whose images are all in its own asset pack.
  if (node.image?.kind === 'static') {
    if (!lowering.images.has(node.image.name)) {
      throw aotError(
        `AOT: the package has no image named "${node.image.name}"`,
        'import the image file, so the build bakes it into the package.',
      );
    }
    entries.push(stringPropEntry('image_name', tables.string(node.image.name)));
  }

  if (node.fontFamily?.kind === 'static') {
    entries.push(
      stringPropEntry('font_family', tables.string(node.fontFamily.name)),
    );
  }

  return entries;
}

/**
 * The handler function an event on a node runs, made the first time. A handler bound to two events is one
 * function per event, since a function's kind is the event it is entered with, an onChangeText one per
 * input, since it reads its own, and an onScroll one per ScrollView. Each row has its own handler; rows whose handlers have the same
 * code share one function, so they can share a template.
 *
 * @param name  The handler.
 * @param eventName  The event, an ER_EVENT_* name.
 * @param node  The node it is bound to.
 * @param lowering  The program being lowered.
 * @param inRow  Whether the node is in a list row.
 *
 * @returns The function's index.
 */
function handlerFunction(
  name: string,
  eventName: string,
  node: IrNode,
  lowering: Lowering,
  inRow: boolean,
): number {
  // A PanResponder's handlers are wired as a responder, not by name.
  const handler = lowering.app.output.handlers.find(
    candidate => candidate.kind !== 'panEvent' && candidate.name === name,
  );
  if (!handler || handler.kind === 'panEvent') {
    throw new Error(`AOT internal: no handler "${name}"`);
  }
  // A press fade runs the app's own handler for the event after it, when it has one.
  const then =
    handler.kind === 'pressFade'
      ? handler.then
        ? lowering.app.output.handlers.find(
            candidate =>
              candidate.kind === 'callback' && candidate.name === handler.then,
          )
        : null
      : handler;
  if (then === undefined || (then && then.kind !== 'callback')) {
    throw new Error(`AOT internal: no handler for "${name}"`);
  }
  const readsInput = eventName === 'ER_EVENT_CHANGE_TEXT';
  // One per ScrollView, in a row too, so the runtime can tell whose scroll is waiting.
  const scrolls = eventName === 'ER_EVENT_SCROLL';
  const made: Omit<HandlerFunction, 'index'> = {
    callback: then?.callback ?? {body: [], updatesState: false},
    fade: handler.kind === 'pressFade' ? handler.fade : null,
    event: ENGINE_VALUES.get(eventName)!,
    name,
    input: readsInput
      ? {node: lowering.handles.get(node)!, text: lowering.inputText!}
      : undefined,
    inRow,
  };
  // Compared by code alone, so where each handler is in the source doesn't keep two apart.
  const key = inRow
    ? `row ${scrolls ? `${node.id} ` : ''}${JSON.stringify({...handlerBody({...made, index: NONE}, lowering), debug: undefined})}`
    : `${name} ${eventName}${readsInput || scrolls ? ` ${node.id}` : ''}`;
  const existing = lowering.handlers.get(key);
  if (existing) {
    return existing.index;
  }
  const index = lowering.handlers.size;
  lowering.handlers.set(key, {...made, index});
  return index;
}

/**
 * A PanResponder's bindings: a handler for each of its events, then a query function for each predicate.
 * Each function is made once, however many nodes spread the responder.
 *
 * @param pan  The responder.
 * @param lowering  The program being lowered.
 *
 * @returns The bindings.
 */
function responderBindings(
  pan: IrPanResponder,
  lowering: Lowering,
): ProgramBinding[] {
  const made = (key: string, entry: Omit<HandlerFunction, 'index'>): number => {
    const existing = lowering.handlers.get(key);
    if (existing) {
      return existing.index;
    }
    const index = lowering.handlers.size;
    lowering.handlers.set(key, {...entry, index});
    return index;
  };
  const common = {fade: null, input: undefined, inRow: false};
  return [
    ...pan.events.map(event => {
      const kind = ENGINE_VALUES.get(event.event)!;
      return {
        kind: BindingKind.event,
        event: kind,
        target: made(`pan ${pan.functionPrefix} ${event.role}`, {
          ...common,
          callback: event.callback ?? {body: [], updatesState: false},
          event: kind,
          name: `${pan.name} ${event.role}`,
          gesture: {statePrefix: pan.statePrefix, role: event.role},
        }),
      };
    }),
    ...pan.queries.map(query => {
      const kind = ENGINE_VALUES.get(query.query)!;
      return {
        kind: BindingKind.query,
        event: kind,
        target: made(`pan ${pan.functionPrefix} query ${kind}`, {
          ...common,
          callback: {body: [], updatesState: false},
          event: FunctionKind.query + kind,
          name: `${pan.name} query`,
          test: query.test,
        }),
      };
    }),
  ];
}

/**
 * An element and everything under it as template nodes, each before its children. A conditional's branches are
 * branch templates of their own, except in a list row, where all of them are built and the update shows the
 * chosen one. A list's rows are row templates of their own. What a node needs that a package can't lower yet is
 * refused at the node's element.
 *
 * @param element  The element.
 * @param lowering  The program being lowered.
 * @param nodes  Collects the template nodes.
 * @param inRow  Whether the element is a list row's.
 */
function templateNodes(
  element: IrElement,
  lowering: Lowering,
  nodes: ProgramTemplateNode[],
  inRow = false,
): void {
  if (element.kind === 'component') {
    templateNodes(element.root, lowering, nodes, inRow);
    return;
  }

  const {node} = element;
  let children: IrElement[];
  try {
    const bindings: ProgramBinding[] = [];
    for (const wire of node.wiring) {
      if (wire.kind === 'bind') {
        bindings.push(lowering.slots.animations.binding(wire.bind));
      } else if (wire.kind === 'event') {
        bindings.push({
          kind: BindingKind.event,
          event: ENGINE_VALUES.get(wire.event)!,
          target: handlerFunction(
            wire.handler,
            wire.event,
            node,
            lowering,
            inRow,
          ),
        });
      } else if (wire.kind === 'responder') {
        bindings.push(...responderBindings(wire.pan, lowering));
      } else if (wire.kind === 'vectorTables') {
        // A drawing state drives is committed by the update instead, and a ref needs nothing itself.
        const tape = lowering.slots.vectors.tableTape(wire.tables);
        if (tape !== null) {
          bindings.push({kind: BindingKind.tape, event: 0, target: tape});
        }
      }
    }

    children = node.children.flatMap(child =>
      child.kind === 'element'
        ? [child.element]
        : child.kind === 'conditional' && child.toggle
          ? branchElements(child)
          : [],
    );

    // A node the update sets starts with no props.
    const handle = inRow
      ? lowering.rowHandles.get(node)?.array
      : lowering.handles.get(node);
    nodes.push({
      type: ENGINE_VALUES.get(node.type)!,
      children: children.length,
      props:
        isStateDriven(node) || isSetOnce(node)
          ? NONE
          : lowering.slots.tables.propSet(constantProps(node, lowering)),
      handle: handle?.index ?? NONE,
      bindings: bindings.length ? lowering.bindings.length : 0,
      bindingCount: bindings.length,
      debug: node.location && {
        line: node.location.line,
        column: node.location.column + 1,
        uses: node.uses.map(use => ({line: use.line, column: use.column + 1})),
      },
    });
    lowering.bindings.push(...bindings);
  } catch (error) {
    locateError(error, node.location);
    throw error;
  }

  for (const child of children) {
    templateNodes(child, lowering, nodes, inRow);
  }
}

/**
 * Each list row's template. Rows whose nodes and bindings are the same share one.
 *
 * @param lowering  The program being lowered.
 */
function rowTemplates(lowering: Lowering): void {
  const made = new Map<string, number>();
  for (const pool of lowering.pools) {
    pool.templates = pool.rows.map(row => {
      const first = lowering.bindings.length;
      const nodes: ProgramTemplateNode[] = [];
      templateNodes(row, lowering, nodes, true);
      const key = JSON.stringify({
        nodes: nodes.map(node => ({
          ...node,
          bindings: node.bindingCount ? node.bindings - first : 0,
          debug: undefined,
        })),
        bindings: lowering.bindings.slice(first),
      });
      const existing = made.get(key);
      if (existing !== undefined) {
        lowering.bindings.length = first;
        return existing;
      }
      // The root template is first, so a row template's index is its place after it.
      const index = lowering.templates.push({kind: TemplateKind.row, nodes});
      made.set(key, index);
      return index;
    });
  }
}

/**
 * Each branch's template, for every conditional that builds its branches.
 *
 * @param lowering  The program being lowered.
 */
function branchTemplates(lowering: Lowering): void {
  for (const branching of lowering.branchings) {
    branching.templates = branching.alternatives.map(alternative => {
      const nodes: ProgramTemplateNode[] = [];
      templateNodes(alternative, lowering, nodes);
      // The root template is first, so a branch template's index is its place after it.
      return lowering.templates.push({kind: TemplateKind.branch, nodes});
    });
  }
}

/**
 * The most nodes an element and everything under it hold at once: every row of a list, and the largest branch
 * of a conditional, or all of them in a list row.
 *
 * @param element  The element.
 * @param counts  How many a node counts for.
 *
 * @returns The nodes.
 */
function mostBuilt(
  element: IrElement,
  counts: (node: IrNode) => number,
): number {
  if (element.kind === 'component') {
    return mostBuilt(element.root, counts);
  }
  const sum = (elements: IrElement[]): number =>
    elements.reduce((total, each) => total + mostBuilt(each, counts), 0);
  let total = counts(element.node);
  for (const child of element.node.children) {
    if (child.kind === 'element') {
      total += mostBuilt(child.element, counts);
    } else if (child.kind === 'pool') {
      total += sum(child.rows);
    } else if (child.toggle) {
      total += sum(branchElements(child));
    } else {
      total += Math.max(
        0,
        ...branchElements(child).map(branch => mostBuilt(branch, counts)),
      );
    }
  }
  return total;
}

/**
 * The needs a single element sets, each with that element's place in the source: how deep translucent groups
 * nest, the largest node that turns through the transform source, and the largest drawing.
 *
 * @param root  The app's root element.
 * @param vectors  The app's tapes.
 *
 * @returns The needs, without those of amount 0.
 */
function sizeNeeds(root: IrElement, vectors: VectorPlan): ProgramNeed[] {
  const buffers = bufferNeeds(root);
  // An updateVector call's tape has no element.
  const drawnAt = new Map<number, SourcePosition | undefined>();
  for (const node of nodesOf(root)) {
    for (const wire of node.wiring) {
      const tape =
        wire.kind === 'vectorTables'
          ? vectors.tapeOf(wire.tables)
          : wire.kind === 'stateDrivenVector'
            ? vectors.tapeOf(wire.vector)
            : undefined;
      if (tape !== undefined) {
        drawnAt.set(tape, node.location);
      }
    }
  }
  const largest = (
    count: (tape: ProgramTape) => number,
  ): {amount: number; source: SourcePosition | undefined} => {
    let amount = 0;
    let source: SourcePosition | undefined;
    vectors.tapes.forEach((tape, index) => {
      if (count(tape) > amount) {
        amount = count(tape);
        source = drawnAt.get(index);
      }
    });
    return {amount, source};
  };
  return [
    {resource: Resource.opacityDepth, ...buffers.opacityDepth},
    {resource: Resource.transformWidth, ...buffers.transformWidth},
    {resource: Resource.transformHeight, ...buffers.transformHeight},
    {resource: Resource.vectorTape, ...largest(tape => tape.floats.length)},
    {resource: Resource.vectorPaints, ...largest(tape => tape.paints.length)},
    {
      resource: Resource.vectorGradients,
      ...largest(tape => tape.gradients.length),
    },
  ].filter(need => need.amount > 0);
}

/**
 * The props of a node an animated value drives. The engine binds a node and prop to a value once, however
 * often it is asked.
 *
 * @param node  The node.
 * @param slotName  The value's slot.
 *
 * @returns The props.
 */
function boundProps(node: IrNode, slotName: string): number {
  const props = new Set<string>();
  for (const wire of node.wiring) {
    if (wire.kind === 'bind' && wire.bind.slotName === slotName) {
      props.add(wire.bind.prop);
    }
  }
  return props.size;
}

/**
 * Refuses an animated value that drives more node props at once than the engine binds to one value, which
 * would leave the rest still.
 *
 * @param app  The lowered app.
 * @param max  The most the engine binds to one value.
 *
 * @returns The most any one value drives at once.
 */
function mostValueBindings(app: IrApp, max: number): number {
  let most = 0;
  for (const value of app.animations) {
    const count = mostBuilt(app.root, node => boundProps(node, value.slotName));
    if (count > max) {
      const error = aotError(
        `AOT: the animated value "${value.declared?.name ?? value.slotName}" drives ${count} node properties ` +
          `at once, but the engine binds at most ${max} to one value`,
        'put the nodes in one parent and animate that, or drive some of them from a second useAnimatedValue ' +
          'started with the first (Animated.parallel). If your engine build raised ERUI_MAX_VALUE_BINDINGS, ' +
          'set ER_AOT_MAX_VALUE_BINDINGS to match when running the AOT.',
      );
      error.aotLoc = value.declared?.location;
      throw error;
    }
    most = Math.max(most, count);
  }
  return most;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Sets a node's props again: its constant set, what state drives, its image and its text, then spans when it
 * has them and the update sets it once.
 *
 * @param codegen  The update function's codegen.
 * @param node  The node.
 * @param lowering  The program being lowered.
 */
function setNode(codegen: Codegen, node: IrNode, lowering: Lowering): void {
  const {builder} = codegen;
  const {tables} = lowering.slots;
  const spans = isSetOnce(node) ? node.spans : null;
  if (spans && spans.length > MAX_SPANS) {
    notYet(`more than ${MAX_SPANS} nested <Text> spans`);
  }

  // Span styles are props too.
  const entries = constantProps(node, lowering);
  spans?.forEach((span, index) =>
    SPAN_FIELDS.forEach(field =>
      entries.push(
        constantPropEntry(
          `spans[${index}].${field}`,
          (span as TextSpan)[field],
        ),
      ),
    ),
  );
  builder.abx('PROPS', 0, tables.propSet(entries));

  for (const {field, value} of node.stateProps) {
    codegen.setProp(field, value);
  }
  if (node.image?.kind === 'value') {
    const image = node.image.value;
    codegen.scoped(() =>
      builder.abx(
        'PSETS',
        codegen.valueAs(image, 'string').index,
        abiProp('image_name').id,
      ),
    );
  }
  if (node.fontFamily?.kind === 'value') {
    const family = node.fontFamily.value;
    codegen.scoped(() =>
      builder.abx(
        'PSETS',
        codegen.valueAs(family, 'string').index,
        abiProp('font_family').id,
      ),
    );
  }
  if (node.text && constantText(node.text) === null) {
    const {parts} = node.text;
    codegen.scoped(() => {
      codegen.text(parts);
      builder.abx('FMTTEXT', 0, lowering.textBuffers.get(node)!.index);
    });
  }
  spans?.forEach((span, index) =>
    builder.abx('SPANTEXT', index, tables.string(span.text)),
  );
  if (spans) {
    builder.abc('SPANS', spans.length);
  }

  codegen.scoped(() =>
    builder.abc('COMMIT', nodeHandle(codegen, node, lowering).index),
  );
}

/**
 * A node's handle: from its slot, or a list row's from its handle array.
 *
 * @param codegen  The function's codegen.
 * @param node  The node.
 * @param lowering  The program being lowered.
 *
 * @returns A node register.
 */
function nodeHandle(
  codegen: Codegen,
  node: IrNode,
  lowering: Lowering,
): Register {
  const {builder} = codegen;
  const handle = builder.register('node');
  const inRow = lowering.rowHandles.get(node);
  if (inRow) {
    builder.abc(
      'GETNI',
      handle.index,
      codegen.load('int', inRow.row).index,
      0,
      inRow.array.index,
    );
  } else {
    builder.abx('GET64', handle.index, lowering.handles.get(node)!.index);
  }
  return handle;
}

/**
 * Builds under a parent, before the first anchor that is built: emits the BUILD for each node it may go before.
 *
 * @param codegen  The update function's codegen.
 * @param parent  The parent's handle.
 * @param anchors  What it goes before.
 * @param lowering  The program being lowered.
 * @param build  Emits the BUILD, before a node.
 */
function buildBefore(
  codegen: Codegen,
  parent: Register,
  anchors: Anchor[],
  lowering: Lowering,
  build: (before: Register) => void,
): void {
  const {builder} = codegen;
  const done = builder.label();
  for (const anchor of anchors) {
    if (anchor.kind === 'node') {
      codegen.scoped(() => build(nodeHandle(codegen, anchor.node, lowering)));
      builder.place(done);
      return;
    }
    const absent = builder.label();
    codegen.scoped(() => {
      const {branching} = anchor;
      builder.branch(
        'JF',
        absent,
        codegen.truthy(codegen.get(branching.built)),
      );
      const before = builder.register('node');
      builder.abx('GET64', before.index, branching.root.index);
      build(before);
      builder.branch('JMP', done);
    });
    builder.place(absent);
  }
  // BUILD before the parent itself puts it last.
  build(parent);
  builder.place(done);
}

/**
 * Builds every row of a list under its parent, last row first, each before the row after it.
 *
 * @param codegen  The update function's codegen.
 * @param pool  The list's pool.
 * @param lowering  The program being lowered.
 */
function buildPool(codegen: Codegen, pool: Pool, lowering: Lowering): void {
  const {builder} = codegen;
  codegen.scoped(() => {
    const parent = nodeHandle(codegen, pool.parent, lowering);
    const row = builder.register('int');
    const built = [builder.register('node'), builder.register('node')];
    const last = pool.templates.length - 1;
    for (let index = last; index >= 0; index--) {
      builder.abx('LOADI', row.index, index);
      const build = (before: Register): void =>
        builder.abc(
          'BUILD',
          built[index % 2].index,
          parent.index,
          before.index,
          pool.templates[index] | (row.index << 16),
        );
      if (index === last) {
        buildBefore(codegen, parent, pool.anchors, lowering, build);
      } else {
        build(built[(index + 1) % 2]);
      }
    }
  });
}

/**
 * Builds lists last first, so a list just before another goes before that one's first row, already built.
 *
 * @param codegen  The update function's codegen.
 * @param pools  The lists, in source order.
 * @param lowering  The program being lowered.
 */
function buildPools(codegen: Codegen, pools: Pool[], lowering: Lowering): void {
  [...pools].reverse().forEach(pool => buildPool(codegen, pool, lowering));
}

/**
 * Sets a slot back to the value it is loaded with.
 *
 * @param codegen  The function's codegen.
 * @param slot  The slot.
 * @param tables  The program's tables.
 */
function resetSlot(codegen: Codegen, slot: Slot, tables: ProgramTables): void {
  const {builder} = codegen;
  codegen.scoped(() => {
    switch (slot.type) {
      case ValueType.int:
      case ValueType.bool:
        setConstant(codegen, slot, slot.init);
        break;
      case ValueType.float: {
        const value = builder.register('float');
        builder.abx('LOADK', value.index, tables.constant32(slot.init));
        builder.abx('SET32', value.index, slot.index);
        break;
      }
      case ValueType.enum:
        builder.abx(
          'SET32',
          codegen.enumValue(slot.aux, slot.init).index,
          slot.index,
        );
        break;
      case ValueType.int64: {
        const value = builder.register('int64');
        builder.abx(
          'LOADK64',
          value.index,
          slot.init === NO_INITIAL ? tables.constant64(0n) : slot.init,
        );
        builder.abx('SET64', value.index, slot.index);
        break;
      }
      case ValueType.string: {
        const value = builder.register('string');
        builder.abx(
          'LOADS',
          value.index,
          slot.init === NO_INITIAL ? tables.string('') : slot.init,
        );
        builder.abx('SETS', value.index, slot.index);
        break;
      }
    }
  });
}

/**
 * Starts what a branch's components own again: their state, lists and refs as the load leaves them.
 *
 * @param codegen  The update function's codegen.
 * @param mount  The branch.
 * @param lowering  The program being lowered.
 */
function resetMount(codegen: Codegen, mount: Mount, lowering: Lowering): void {
  const {builder} = codegen;
  const {slots} = lowering;
  for (const state of mount.scope.states) {
    if (state.kind === 'list') {
      const pool = slots.lists.get(state);
      // A list worked out from others is filled by the update.
      if (!pool || state.derived || state.constant || state.handlerSplit) {
        continue;
      }
      builder.abx('CLEAR', 0, pool.slot.index);
      appendInitialItems(state, codegen, lowering);
      continue;
    }
    const slot = slots.states.get(state);
    if (!slot || state.host || state.worked || state.field) {
      continue;
    }
    const {bootInitial} = state;
    if (bootInitial) {
      codegen.scoped(() =>
        codegen.set(
          slot,
          codegen.value({
            kind: 'boot',
            slot: bootInitial,
            type: bootInitial.type,
          }),
        ),
      );
    } else {
      resetSlot(codegen, slot, slots.tables);
    }
  }
  for (const ref of mount.scope.refs) {
    const slot = ref.kind === 'value' ? slots.refs.get(ref) : undefined;
    if (slot) {
      resetSlot(codegen, slot, slots.tables);
    }
  }
}

/**
 * Starts the branches a conditional's branch is built with, before it is built: what their components own is set
 * back, and their mount effects wait for the pass to end.
 *
 * @param codegen  The update function's codegen.
 * @param branching  The conditional.
 * @param alternative  The branch being built.
 * @param lowering  The program being lowered.
 */
function startMounts(
  codegen: Codegen,
  branching: Branching,
  alternative: number,
  lowering: Lowering,
): void {
  const {builder} = codegen;
  for (const mount of lowering.mounts) {
    if (mount.branching !== branching || !mount.alternatives.has(alternative)) {
      continue;
    }
    // One that holds the branch built before goes on as it is.
    const going = builder.label();
    codegen.scoped(() =>
      builder.branch('JT', going, codegen.truthy(codegen.get(mount.state))),
    );
    resetMount(codegen, mount, lowering);
    const effects = lowering.effectFunctions.built.get(mount);
    setConstant(codegen, mount.state, effects === undefined ? 2 : 1);
    if (effects !== undefined) {
      builder.abx('EFFECT', 0, effects);
    }
    builder.place(going);
  }
}

/**
 * Ends the branches that go with a conditional's branch as it is destroyed: their cleanups, and the stop of their
 * timers and animations, wait for the pass to end.
 *
 * @param codegen  The update function's codegen.
 * @param branching  The conditional.
 * @param choice  The branch its tests pick now.
 * @param lowering  The program being lowered.
 */
function endMounts(
  codegen: Codegen,
  branching: Branching,
  choice: Register,
  lowering: Lowering,
): void {
  const {builder} = codegen;
  for (const mount of lowering.mounts) {
    const own = mount.branching === branching;
    if (!own && !branching.nested.includes(mount.branching)) {
      continue;
    }
    const kept = builder.label();
    codegen.scoped(() => {
      builder.branch('JF', kept, codegen.truthy(codegen.get(mount.state)));
      // One that holds the branch picked now goes on.
      if (own) {
        for (const alternative of mount.alternatives) {
          builder.branch(
            'JT',
            kept,
            codegen.same(choice, codegen.load('int', alternative)),
          );
        }
      }
    });
    setConstant(codegen, mount.state, 0);
    const ended = lowering.effectFunctions.destroyed.get(mount);
    if (ended !== undefined) {
      builder.abx('EFFECT', 0, ended);
    }
    builder.place(kept);
  }
}

/**
 * The branch a conditional's tests pick: its number, or 0 for one that builds nothing.
 *
 * @param codegen  The function's codegen.
 * @param branching  The conditional.
 * @param choice  The int register it goes in; a new one when left out.
 *
 * @returns The register.
 */
function picked(
  codegen: Codegen,
  branching: Branching,
  choice: Register = codegen.builder.register('int'),
): Register {
  const {builder} = codegen;
  const pick = (branch: IrBranch): void => {
    if (branch?.kind !== 'conditional') {
      builder.abx(
        'LOADI',
        choice.index,
        branch ? branching.alternatives.indexOf(branch) + 1 : 0,
      );
      return;
    }
    const otherwise = builder.label();
    const end = builder.label();
    codegen.scoped(() =>
      builder.branch('JF', otherwise, codegen.condition(branch.test)),
    );
    pick(branch.whenTrue);
    builder.branch('JMP', end);
    builder.place(otherwise);
    pick(branch.whenFalse);
    builder.place(end);
  };
  pick(branching.conditional);
  return choice;
}

/**
 * The state a conditional's tests read, those of the conditionals that are its branches included.
 *
 * @param conditional  The conditional.
 *
 * @returns Its reads.
 */
function conditionalReads(conditional: IrConditional): StateReads {
  const reads = new Set<StateRecord>();
  const tests = [
    expressionReads(conditional.test),
    ...[conditional.whenTrue, conditional.whenFalse].map(branch =>
      branch?.kind === 'conditional' ? conditionalReads(branch) : new Set(),
    ),
  ];
  for (const found of tests) {
    if (!found) {
      return null;
    }
    found.forEach(state => reads.add(state as StateRecord));
  }
  return reads;
}

/**
 * The dirty bits of a set of slots, as a mask per dirty word.
 *
 * @param slots  The slots.
 *
 * @returns Each word's mask.
 */
function dirtyMasks(slots: Slot[]): Map<number, number> {
  const words = new Map<number, number>();
  for (const slot of slots) {
    const word = slot.dirtyBit >> 5;
    words.set(
      word,
      ((words.get(word) ?? 0) | (1 << (slot.dirtyBit & 31))) >>> 0,
    );
  }
  return words;
}

/**
 * Runs `body` only when one of a set of dirty bits is set in this update pass.
 *
 * @param builder  The update function.
 * @param slots  The slots whose bits guard it.
 * @param body  Emits what it guards.
 */
function whenDirty(
  builder: FunctionBuilder,
  slots: Slot[],
  body: () => void,
): void {
  const run = builder.label();
  const skip = builder.label();
  for (const [word, mask] of dirtyMasks(slots)) {
    builder.branchIfDirty(word, mask, run);
  }
  builder.branch('JMP', skip);
  builder.place(run);
  body();
  builder.place(skip);
}

/**
 * Writes a constant to a 4-byte slot.
 *
 * @param codegen  The function's codegen.
 * @param slot  The slot.
 * @param value  The value.
 */
function setConstant(codegen: Codegen, slot: Slot, value: number): void {
  codegen.scoped(() =>
    codegen.builder.abx(
      'SET32',
      codegen.load(slot.type === ValueType.bool ? 'bool' : 'int', value).index,
      slot.index,
    ),
  );
}

/**
 * Splits the update: a part whose code is over UPDATE_SPLIT_WORDS is a helper, called where it would have been,
 * and a smaller one is lowered there. A part is lowered once to be measured, after the parts in it are decided.
 *
 * @class UpdateParts
 */
class UpdateParts {
  private readonly slots: ProgramSlots;
  /** The function the first helper is. */
  private readonly first: number;
  /** Whether each part measured so far is a helper, by its key. */
  private readonly split = new Map<string, boolean>();
  /** The helpers called so far, in function order: each is called only from the update or a helper before it. */
  private readonly called: {what: string; part: UpdatePart}[] = [];
  /** How many parts are being measured: a call lowered meanwhile names no helper. */
  private measuring = 0;

  /**
   * @param slots  The program's slots.
   * @param first  The function after the update.
   */
  constructor(slots: ProgramSlots, first: number) {
    this.slots = slots;
    this.first = first;
  }

  /**
   * Lowers a part where it is, or a call to it as a helper.
   *
   * @param codegen  The codegen of the function it is part of.
   * @param key  Names the part.
   * @param what  What the part is, for an error and the debug file.
   * @param part  Lowers the part. It reads no register of the function it is part of.
   * @param inline  Lowers the part where it is, when that differs: it may read the function's registers.
   */
  emit(
    codegen: Codegen,
    key: string,
    what: string,
    part: UpdatePart,
    inline: UpdatePart = part,
  ): void {
    let split = this.split.get(key);
    if (split === undefined) {
      const builder = new FunctionBuilder(FunctionKind.helper, what);
      this.measuring++;
      try {
        part(new Codegen(builder, this.slots));
      } finally {
        this.measuring--;
      }
      split = builder.position > UPDATE_SPLIT_WORDS;
      this.split.set(key, split);
    }
    if (!split) {
      inline(codegen);
      return;
    }
    let helper = 0;
    if (!this.measuring) {
      helper = this.first + this.called.length;
      this.called.push({what, part});
    }
    codegen.builder.abx('CALL', 0, helper);
  }

  /**
   * Lowers the helpers the update called, and those they call in turn.
   *
   * @returns The helpers, in function order.
   */
  finish(): ProgramFunction[] {
    const helpers: ProgramFunction[] = [];
    // A helper lowered here may call more.
    for (let next = 0; next < this.called.length; next++) {
      const {what, part} = this.called[next];
      const builder = new FunctionBuilder(FunctionKind.helper, what);
      part(new Codegen(builder, this.slots));
      helpers.push(builder.finish());
    }
    return helpers;
  }
}

/**
 * The update function and its helpers. The update destroys the branches a state change no longer picks, sets what
 * it sets again, each node outside the branches when a state it reads changed, and the nodes set once in the first
 * pass; then, for each conditional, the branch picked: built with all of its props, or when it is built already,
 * each of its nodes a state change reaches, then the conditionals in it the same way; then the effects it runs,
 * queued. A large branch is a helper, so one that isn't built costs a test, and no function holds more than a
 * branch and the small ones in it.
 *
 * @param lowering  The program being lowered.
 * @param index  The function the update is.
 *
 * @returns The update, then its helpers; none when nothing needs an update.
 */
function updateFunctions(lowering: Lowering, index: number): ProgramFunction[] {
  const {output} = lowering.app;
  const nodes = nodesOf(lowering.app.root);
  const updated = nodes.filter(isStateDriven);
  const setOnce = nodes.filter(isSetOnce);
  const drawings = nodes.flatMap(node => {
    const vector = stateDrivenVectorOf(node);
    return vector ? [{node, vector}] : [];
  });
  const derivedLists = lowering.app.state.flatMap(state =>
    state.kind === 'list' && state.derived ? [state] : [],
  );
  const workedValues = lowering.app.state.flatMap(state =>
    state.kind === 'scalar' && state.worked ? [state] : [],
  );
  if (
    !derivedLists.length &&
    !workedValues.length &&
    !updated.length &&
    !setOnce.length &&
    !drawings.length &&
    !lowering.branchings.length &&
    !output.dependencyEffects.length &&
    !output.mountEffects.length
  ) {
    return [];
  }

  const builder = new FunctionBuilder(FunctionKind.update, 'the update');
  const codegen = new Codegen(builder, lowering.slots);
  const parts = new UpdateParts(lowering.slots, index + 1);
  const {mountNext} = lowering.effects;
  const located = (within: Codegen, node: IrNode, lower: () => void): void => {
    within.builder.at(node.location);
    try {
      lower();
    } catch (error) {
      locateError(error, node.location);
      throw error;
    }
  };
  const draw = (
    within: Codegen,
    node: IrNode,
    vector: IrStateDrivenVector,
  ): void =>
    located(within, node, () =>
      commitDrawing(within, vector, lowering.slots.vectors, () =>
        nodeHandle(within, node, lowering),
      ),
    );
  // Set again when a state it reads changed, or the screen's size did; what reads something no state write flags
  // (a ref, the clock) is set on every pass.
  const {resized} = lowering;
  const whenRead = (
    within: Codegen,
    reads: StateReads,
    lower: () => void,
  ): void => {
    const bits = reads
      ? [...reads].map(state => stateSlotOf(state, lowering.slots))
      : [];
    if (bits.length && bits.every(slot => slot.flags & SlotFlag.tracked)) {
      whenDirty(within.builder, resized ? [...bits, resized] : bits, lower);
    } else {
      lower();
    }
  };

  // The lists filtered or sorted in render, and the values memos and helpers loop for, worked out first, each after
  // what it reads, as what reads them counts what they read.
  const rebuilds = [
    ...derivedLists.map(list => ({
      order: list.derived!.order ?? 0,
      reads: () => listReads(list),
      statements: list.derived!.rebuild,
    })),
    ...workedValues.map(value => ({
      order: value.worked!.order,
      reads: () => workedReads(value),
      statements: value.worked!.rebuild,
    })),
  ];
  if (workedValues.length) rebuilds.sort((a, b) => a.order - b.order);
  for (const {reads, statements} of rebuilds) {
    whenRead(codegen, reads(), () =>
      codegen.scoped(() => codegen.statements(statements)),
    );
  }

  // Each branch by its conditional and number, and the conditionals that sit in it.
  const {branchings, places} = lowering;
  const branchKey = (branching: Branching, alternative: number): string =>
    `${branchings.indexOf(branching)}.${alternative}`;
  const conditionalsIn = new Map<string, Branching[]>();
  for (const branching of branchings) {
    const {within} = branching;
    const key = within ? branchKey(within.branching, within.alternative) : '';
    conditionalsIn.set(key, [...(conditionalsIn.get(key) ?? []), branching]);
  }

  // The branches a test no longer picks, destroyed before anything is built, with the conditionals in them. The
  // conditionals in a branch that stays are checked after it.
  const destroyBranches = (within: Codegen, inner: Branching[]): void => {
    for (const branching of inner) {
      within.scoped(() => {
        const done = within.builder.label();
        const kept = within.builder.label();
        const built = within.get(branching.built);
        within.builder.branch('JF', done, within.truthy(built));
        whenRead(within, conditionalReads(branching.conditional), () =>
          within.scoped(() => {
            const choice = picked(within, branching);
            within.builder.branch('JT', kept, within.same(choice, built));
            const destroy = (target: Codegen, now: Register): void => {
              const root = target.builder.register('node');
              target.builder.abx('GET64', root.index, branching.root.index);
              target.builder.abc('DESTROY', root.index);
              endMounts(target, branching, now, lowering);
              for (const each of [branching, ...branching.nested]) {
                setConstant(target, each.built, 0);
              }
            };
            // A helper works out the picked branch again, as it reads none of these registers.
            parts.emit(
              within,
              `end ${branchings.indexOf(branching)}`,
              'the end of a branch',
              helper => destroy(helper, picked(helper, branching)),
              inline => destroy(inline, choice),
            );
            within.builder.branch('JMP', done);
          }),
        );
        within.builder.place(kept);
        const holding = branching.alternatives.flatMap((_, place) =>
          conditionalsIn.has(branchKey(branching, place + 1))
            ? [place + 1]
            : [],
        );
        for (const alternative of holding) {
          const key = branchKey(branching, alternative);
          const other = within.builder.label();
          within.scoped(() =>
            within.builder.branch(
              'JF',
              other,
              within.same(built, within.load('int', alternative)),
            ),
          );
          parts.emit(
            within,
            `destroy ${key}`,
            'the destroys in a branch',
            helper => destroyBranches(helper, conditionalsIn.get(key)!),
          );
          if (alternative !== holding.at(-1)) {
            within.builder.branch('JMP', done);
          }
          within.builder.place(other);
        }
        within.builder.place(done);
      });
    }
  };
  destroyBranches(codegen, conditionalsIn.get('') ?? []);

  // The rows, the props that read only boot values, and the drawings that do, built once, outside the branches.
  const atRoot = (node: IrNode): boolean => !places.has(node);
  const rootPools = lowering.pools.filter(pool => !pool.within);
  const rootSetOnce = setOnce.filter(atRoot);
  const builtOnce = drawings.filter(
    ({node}) => !updatedVectorOf(node) && atRoot(node),
  );
  const buildRows = (): void => {
    const {rowsPending} = lowering;
    if (!rowsPending) {
      return;
    }
    codegen.scoped(() => {
      const skip = builder.label();
      const pending = builder.register('bool');
      builder.abx('GET32', pending.index, rowsPending.index);
      builder.branch('JF', skip, pending);
      buildPools(codegen, rootPools, lowering);
      setConstant(codegen, rowsPending, 0);
      builder.place(skip);
    });
  };
  const setRootOnce = (): void => {
    rootSetOnce.forEach(node =>
      located(codegen, node, () => setNode(codegen, node, lowering)),
    );
    builtOnce.forEach(({node, vector}) => draw(codegen, node, vector));
  };
  buildRows();
  if (rootSetOnce.length || builtOnce.length) {
    // What reads the screen's size is set again when it changes.
    whenDirty(
      builder,
      resized ? [lowering.once!, resized] : [lowering.once!],
      setRootOnce,
    );
  }

  // The nodes outside the branches, then the drawings.
  for (const node of updated.filter(atRoot)) {
    located(codegen, node, () =>
      whenRead(codegen, nodeReads(node), () =>
        setNode(codegen, node, lowering),
      ),
    );
  }
  for (const {node, vector} of drawings) {
    if (updatedVectorOf(node) && atRoot(node)) {
      whenRead(codegen, vectorReads(vector), () => draw(codegen, node, vector));
    }
  }

  // A branch its conditional picks. One that isn't built is built with its rows, then all of its props. One that
  // is has its nodes set, then its drawings, and what it set once set again when the screen's size changes. Then
  // the conditionals in it.
  const setBranch = (
    within: Codegen,
    branching: Branching,
    alternative: number,
  ): void => {
    const inside = (place: Within | null | undefined): boolean =>
      place?.branching === branching && place.alternative === alternative;
    const own = nodes.filter(node => inside(places.get(node)));
    const ownDrawings = drawings.filter(({node}) => inside(places.get(node)));
    const ownUpdated = own.filter(isStateDriven);
    const drawnAgain = ownDrawings.filter(({node}) => updatedVectorOf(node));
    const ownSetOnce = resized ? own.filter(isSetOnce) : [];
    const drawnOnce = resized
      ? ownDrawings.filter(({node}) => !updatedVectorOf(node))
      : [];
    const sets =
      ownUpdated.length +
      drawnAgain.length +
      ownSetOnce.length +
      drawnOnce.length;
    const isBuilt = within.builder.label();
    const inner = within.builder.label();
    within.scoped(() =>
      within.builder.branch(
        'JT',
        sets ? isBuilt : inner,
        within.truthy(within.get(branching.built)),
      ),
    );
    within.scoped(() => {
      startMounts(within, branching, alternative, lowering);
      const parent = nodeHandle(within, branching.parent, lowering);
      const root = within.builder.register('node');
      buildBefore(within, parent, branching.anchors, lowering, before =>
        within.builder.abc(
          'BUILD',
          root.index,
          parent.index,
          before.index,
          branching.templates[alternative - 1] | (NO_REGISTER << 16),
        ),
      );
      setConstant(within, branching.built, alternative);
      buildPools(
        within,
        lowering.pools.filter(pool => inside(pool.within)),
        lowering,
      );
      own
        .filter(node => isStateDriven(node) || isSetOnce(node))
        .forEach(node =>
          located(within, node, () => setNode(within, node, lowering)),
        );
      ownDrawings.forEach(({node, vector}) => draw(within, node, vector));
    });
    if (sets) {
      within.builder.branch('JMP', inner);
      within.builder.place(isBuilt);
      for (const node of ownUpdated) {
        located(within, node, () =>
          whenRead(within, nodeReads(node), () =>
            setNode(within, node, lowering),
          ),
        );
      }
      for (const {node, vector} of drawnAgain) {
        whenRead(within, vectorReads(vector), () => draw(within, node, vector));
      }
      if (resized && (ownSetOnce.length || drawnOnce.length)) {
        whenDirty(within.builder, [resized], () => {
          ownSetOnce.forEach(node =>
            located(within, node, () => setNode(within, node, lowering)),
          );
          drawnOnce.forEach(({node, vector}) => draw(within, node, vector));
        });
      }
    }
    within.builder.place(inner);
    setBranches(
      within,
      conditionalsIn.get(branchKey(branching, alternative)) ?? [],
    );
  };
  // The branch each conditional has built, or the one its tests pick when none is, outer ones first.
  const setBranches = (within: Codegen, inner: Branching[]): void => {
    for (const branching of inner) {
      const done = within.builder.label();
      within.scoped(() => {
        const choice = within.builder.register('int');
        const chosen = within.builder.label();
        within.builder.abx('GET32', choice.index, branching.built.index);
        within.builder.branch('JT', chosen, within.truthy(choice));
        picked(within, branching, choice);
        within.builder.place(chosen);
        branching.alternatives.forEach((_, place) => {
          const alternative = place + 1;
          const other = within.builder.label();
          within.scoped(() =>
            within.builder.branch(
              'JF',
              other,
              within.same(choice, within.load('int', alternative)),
            ),
          );
          parts.emit(
            within,
            `set ${branchKey(branching, alternative)}`,
            'the update of a branch',
            helper => setBranch(helper, branching, alternative),
          );
          if (alternative < branching.alternatives.length) {
            within.builder.branch('JMP', done);
          }
          within.builder.place(other);
        });
      });
      within.builder.place(done);
    }
  };
  setBranches(codegen, conditionalsIn.get('') ?? []);

  // Each dep-driven effect checks its deps when it runs, each in turn. A batch already waiting sees what this pass
  // shows, so another isn't queued.
  const {checksQueued} = lowering.effects;
  if (checksQueued) {
    codegen.scoped(() => {
      const skip = builder.label();
      const waiting = builder.register('bool');
      builder.abx('GET32', waiting.index, checksQueued.index);
      builder.branch('JT', skip, waiting);
      setConstant(codegen, checksQueued, 1);
      for (const check of lowering.effectFunctions.checks) {
        builder.abx('EFFECT', 0, check);
      }
      builder.place(skip);
    });
  }

  // The first mount effect, then each one after a mount effect that set state.
  if (mountNext) {
    const {mounts} = lowering.effectFunctions;
    const loadMounts = lowering.effects.mounts;
    const queued = loadMounts.flatMap((_, mount) =>
      mount === 0 || mountUpdates(loadMounts[mount - 1]) ? [mount] : [],
    );
    for (const mount of queued) {
      codegen.scoped(() => {
        const skip = builder.label();
        const next = builder.register('int');
        const isNext = builder.register('bool');
        builder.abx('GET32', next.index, mountNext.index);
        builder.abc(
          'EQ',
          isNext.index,
          next.index,
          codegen.load('int', mount + 1).index,
        );
        builder.branch('JF', skip, isNext);
        builder.abx('EFFECT', 0, mounts[mount]);
        builder.place(skip);
      });
    }
    setConstant(codegen, mountNext, 0);
  }
  return [builder.finish(), ...parts.finish()];
}

/**
 * Toggles the request bit, so the update runs after a function that set state, even when no value changed.
 *
 * @param codegen  The function's codegen.
 * @param lowering  The program being lowered.
 */
function requestUpdate(codegen: Codegen, lowering: Lowering): void {
  const {requested} = lowering;
  if (!requested) {
    return;
  }
  const {builder} = codegen;
  codegen.scoped(() => {
    const flag = builder.register('bool');
    builder.abx('GET32', flag.index, requested.index);
    builder.abc('NOT', flag.index, flag.index);
    builder.abx('SET32', flag.index, requested.index);
  });
}

/**
 * A handler's name in the debug table, as the source writes it: a callback's own name, or the event prop an arrow
 * is written in.
 *
 * @param handler  The handler.
 *
 * @returns The name.
 */
function handlerName(handler: HandlerFunction): string {
  const callback = /^(?:layout_|scroll_)?callback_(?:c\d+_)?(.+)$/.exec(
    handler.name,
  );
  if (callback) {
    return callback[1];
  }
  const event = EVENT_NAMES.get(handler.event);
  return /^handler_\d+$/.test(handler.name) && event ? event : handler.name;
}

/**
 * Names the item a list row's handler reads, as the row it is entered with.
 *
 * @param codegen  The handler's codegen.
 * @param callback  The handler's callback.
 * @param row  The row's register.
 */
function nameRowItem(
  codegen: Codegen,
  callback: IrCallback,
  row: Register,
): void {
  const items = new Map<string, Local>();
  const seen = new Set<object>();
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value)) {
      return;
    }
    seen.add(value);
    const node = value as {kind?: string; item?: Local};
    if (
      (node.kind === 'itemField' || node.kind === 'itemPresent') &&
      node.item?.name &&
      node.item.list &&
      !node.item.index
    ) {
      items.set(node.item.name, node.item);
    }
    for (const child of Object.values(value)) {
      visit(child);
    }
  };
  visit(callback.body);
  for (const [name, item] of items) {
    codegen.builder.name({
      name,
      type: 'row',
      register: row.index,
      list: codegen.listPool(item.list!).slot.index,
      ...(item.through && {
        through: codegen.listPool(item.through).slot.index,
      }),
      parameter: true,
    });
  }
}

/**
 * A handler's function.
 *
 * @param handler  The handler.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function handlerBody(
  handler: HandlerFunction,
  lowering: Lowering,
): ProgramFunction {
  const builder = new FunctionBuilder(handler.event, handlerName(handler));
  // A row's handler is entered with its row, in its first register.
  const row = handler.inRow ? builder.reserved('int') : undefined;
  const codegen = new Codegen(builder, lowering.slots, {
    input: handler.input,
    row,
  });
  if (row) {
    nameRowItem(codegen, handler.callback, row);
  }
  if (handler.test) {
    return builder.finish(0, codegen.condition(handler.test));
  }
  if (handler.fade) {
    startPressFade(codegen, handler.fade, lowering.slots.animations);
  }
  const end = builder.label();
  if (handler.gesture) {
    keepGesture(codegen, handler.gesture, 'before', end, lowering);
  }
  codegen.statements(handler.callback.body);
  if (handler.callback.updatesState) {
    requestUpdate(codegen, lowering);
  }
  if (handler.gesture) {
    keepGesture(codegen, handler.gesture, 'after', end, lowering);
  }
  builder.place(end);
  return builder.finish(row ? 1 : 0);
}

/**
 * What a PanResponder event's handler keeps of the gesture around the app's callback: the grant
 * anchors it, unless it is already granted; release and terminate clear it after the callback; those and move
 * do nothing unless it is granted.
 *
 * @param codegen  The handler's codegen.
 * @param gesture  The responder's gesture state, and the handler's role.
 * @param when  Before the callback, or after it.
 * @param end  The end of the handler, where it returns.
 * @param lowering  The program being lowered.
 */
function keepGesture(
  codegen: Codegen,
  gesture: NonNullable<HandlerFunction['gesture']>,
  when: 'before' | 'after',
  end: Label,
  lowering: Lowering,
): void {
  const {builder} = codegen;
  const slots = lowering.slots.gestures.get(gesture.statePrefix)!;
  const {role} = gesture;
  codegen.scoped(() => {
    if (when === 'before' && role !== 'reject') {
      const granted = codegen.get(slots.granted);
      builder.branch(role === 'grant' ? 'JT' : 'JF', end, granted);
    }
    if (when === 'before' && role === 'grant') {
      codegen.set(slots.granted, codegen.load('bool', 1));
      const fields: [Slot, number][] = [
        [slots.baseDeltaX, EventField.dx],
        [slots.baseDeltaY, EventField.dy],
        [slots.x0, EventField.x],
        [slots.y0, EventField.y],
      ];
      for (const [slot, field] of fields) {
        const value = builder.register('int');
        builder.abc('EVT', value.index, field);
        codegen.set(slot, value);
      }
    }
    if (when === 'after' && (role === 'release' || role === 'terminate')) {
      codegen.set(slots.granted, codegen.load('bool', 0));
      const zero = codegen.load('int', 0);
      codegen.set(slots.baseDeltaX, zero);
      codegen.set(slots.baseDeltaY, zero);
    }
  });
}

/**
 * A setTimeout or setInterval callback's function.
 *
 * @param name  The callback's name.
 * @param callback  The callback.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function timerBody(
  name: string,
  callback: IrCallback,
  lowering: Lowering,
): ProgramFunction {
  const builder = new FunctionBuilder(FunctionKind.timer, `timer ${name}`);
  const codegen = new Codegen(builder, lowering.slots);
  codegen.statements(callback.body);
  if (callback.updatesState) {
    requestUpdate(codegen, lowering);
  }
  return builder.finish();
}

/**
 * The handlers of each native event the app subscribes to, in the order they lowered.
 *
 * @param handlers  Every useNativeEvent's handler.
 *
 * @returns Them, grouped by event.
 */
function byEvent(handlers: IrNativeEventHandler[]): IrNativeEventHandler[][] {
  const groups = new Map<string, IrNativeEventHandler[]>();
  for (const handler of handlers) {
    const {name, version, signature} = handler.event;
    const key = `${name} ${version} ${signature}`;
    groups.set(key, [...(groups.get(key) ?? []), handler]);
  }
  return [...groups.values()];
}

/**
 * A native event's function: entered with its values, it runs each subscriber whose component is mounted. Whether
 * each one is mounted is read before any of them runs, as Flow A calls the subscribers it had when the event came.
 *
 * @param handlers  The event's subscribers.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function nativeEventBody(
  handlers: IrNativeEventHandler[],
  lowering: Lowering,
): ProgramFunction {
  const {event} = handlers[0];
  const builder = new FunctionBuilder(
    FunctionKind.nativeEvent,
    `native event ${event.name}`,
  );
  // The event's values from register 0, laid out as the runtime enters the function: an int64 on an even register.
  const values = event.params.map(type => builder.reserved(type));
  const last = values.at(-1);
  const parameterCells = last
    ? last.index + (last.type === 'int64' ? 2 : 1)
    : 0;
  const codegenOf = (handler: IrNativeEventHandler) =>
    new Codegen(builder, lowering.slots, {
      values: new Map(
        handler.values.map((name, position) => [name, values[position]]),
      ),
    });
  const mounted = handlers.map(handler => {
    if (!handler.mounted) {
      return null;
    }
    const test = handler.mounted;
    const kept = builder.reserved('bool');
    const codegen = codegenOf(handler);
    codegen.scoped(() =>
      builder.abc('MOVE', kept.index, codegen.condition(test).index),
    );
    return kept;
  });
  handlers.forEach((handler, index) => {
    const skip = builder.label();
    if (mounted[index]) {
      builder.branch('JF', skip, mounted[index]);
    }
    // Each subscriber names the values its own way.
    const codegen = codegenOf(handler);
    const mark = builder.namedMark;
    handler.valueNames.forEach((name, position) => {
      if (name !== null) {
        codegen.nameValue(name, {register: values[position]}, true);
      }
    });
    codegen.statements(handler.callback.body);
    builder.endNamed(mark);
    builder.place(skip);
  });
  if (handlers.some(handler => handler.callback.updatesState)) {
    requestUpdate(codegenOf(handlers[0]), lowering);
  }
  return builder.finish(parameterCells);
}

/**
 * An animation completion's helper: entered with what it was passed, which the body reads as `finished`.
 *
 * @param completion  The completion.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function completionBody(
  completion: IrCompletion,
  lowering: Lowering,
): ProgramFunction {
  const builder = new FunctionBuilder(
    FunctionKind.helper,
    `completion ${completion.name}`,
  );
  const finished = builder.reserved('bool');
  const codegen = new Codegen(builder, lowering.slots, {finished});
  codegen.nameValue('finished', {register: finished}, true);
  codegen.statements(completion.body);
  if (completion.updatesState) {
    requestUpdate(codegen, lowering);
  }
  return builder.finish(1);
}

/**
 * A stored callback's function: entered with what the call passes, in the registers its set's callbacks share.
 *
 * @param stored  The callback.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function storedCallbackBody(
  stored: StoredCallback,
  lowering: Lowering,
): ProgramFunction {
  const builder = new FunctionBuilder(
    FunctionKind.callback,
    `callback ${stored.display}`,
  );
  const values = lowering.slots.callbacks
    .parameters(stored.set)
    .map(type => builder.reserved(type));
  const codegen = new Codegen(builder, lowering.slots, {
    values: new Map(
      stored.values.map((name, position) => [name, values[position]]),
    ),
  });
  stored.valueNames.forEach((name, position) =>
    codegen.nameValue(name, {register: values[position]}, true),
  );
  codegen.statements(stored.callback!.body);
  if (stored.callback!.updatesState) {
    requestUpdate(codegen, lowering);
  }
  return builder.finish(values.length);
}

/**
 * The stored callbacks' functions, each before the callbacks it calls: a function only calls later ones. A callback
 * names another by its place in a set, so the code is the same wherever its function is put.
 *
 * @param lowering  The program being lowered.
 *
 * @returns The functions, in order, each with its callback.
 */
function storedCallbackFunctions(
  lowering: Lowering,
): {stored: StoredCallback; body: ProgramFunction}[] {
  const plan = lowering.slots.callbacks;
  const bodies = new Map(
    lowering.app.output.storedCallbacks.map(stored => [
      stored,
      storedCallbackBody(stored, lowering),
    ]),
  );
  const ordered: {stored: StoredCallback; body: ProgramFunction}[] = [];
  const state = new Map<StoredCallback, 'visiting' | 'done'>();
  const visit = (stored: StoredCallback): void => {
    if (state.get(stored) === 'done') return;
    if (state.get(stored) === 'visiting') {
      throw aotError(
        `AOT: callback "${stored.display}" can end up calling itself`,
        'a stored callback calls through a store that holds it, directly or through another callback. A call ' +
          'path that loops has no worst case, so publish from a handler, an effect or a timer instead.',
      );
    }
    state.set(stored, 'visiting');
    const {code} = bodies.get(stored)!;
    for (let at = 0; at < code.length; at += wordsOf(code[at])) {
      const opcode = code[at] & 0xff;
      if (opcode === OP.CALL.code) {
        throw aotError(
          `AOT: callback "${stored.display}" starts or stops an animation that has a completion function`,
          'a stored callback is compiled after the completion functions, and a function only calls later ones. ' +
            'Set a state in the callback, and start the animation from an effect that depends on it.',
        );
      }
      if (opcode === OP.CALLI.code) {
        plan.callbacks(code[at + 1] & 0xffff).forEach(visit);
      }
    }
    state.set(stored, 'done');
    // Callers are finished after what they call, so the order is reversed below.
    ordered.push({stored, body: bodies.get(stored)!});
  };
  lowering.app.output.storedCallbacks.forEach(visit);
  return ordered.reverse();
}

/**
 * The register-stack cells each function's deepest call path takes, its own frame included, as the runtime's
 * verifier works it out. A function only calls later ones.
 *
 * @param functions  The functions.
 * @param callbacks  The callback sets: each one's functions.
 *
 * @returns The deepest.
 */
function stackCells(
  functions: ProgramFunction[],
  callbacks: number[][],
): number {
  const depths: number[] = [];
  for (let index = functions.length - 1; index >= 0; index--) {
    const {code, types} = functions[index];
    let deepest = 0;
    for (let at = 0; at < code.length; at += wordsOf(code[at])) {
      if ((code[at] & 0xff) === OP.CALL.code) {
        deepest = Math.max(deepest, depths[code[at] >>> 16]);
      }
      if ((code[at] & 0xff) === OP.CALLI.code) {
        for (const callee of callbacks[code[at + 1] & 0xffff]) {
          deepest = Math.max(deepest, depths[callee]);
        }
      }
    }
    depths[index] = FRAME_CELLS + types.length + deepest;
  }
  return Math.max(0, ...depths);
}

/**
 * How many of some instructions a function has.
 *
 * @param programFunction  The function.
 * @param names  The opcodes.
 *
 * @returns The count.
 */
function countOps(programFunction: ProgramFunction, names: string[]): number {
  const codes = new Set(names.map(name => OP[name].code));
  let count = 0;
  for (
    let at = 0;
    at < programFunction.code.length;
    at += wordsOf(programFunction.code[at])
  ) {
    count += codes.has(programFunction.code[at] & 0xff) ? 1 : 0;
  }
  return count;
}

/**
 * An instruction's length, from its first word.
 *
 * @param word  The word.
 *
 * @returns Its length in words.
 */
const wordsOf = (word: number): number =>
  Object.values(OP).find(opcode => opcode.code === (word & 0xff))!.words;

/**
 * A dep-driven effect's run: the last run's cleanup, if that run reached it, then the body.
 *
 * @param effect  The effect.
 * @param codegen  The function's codegen.
 * @param lowering  The program being lowered.
 */
function runEffect(
  effect: IrDepEffect,
  codegen: Codegen,
  lowering: Lowering,
): void {
  runCleanup(effect, codegen, lowering);
  codegen.body(effect.body);
}

/**
 * An effect's cleanup, if its last run reached it.
 *
 * @param effect  The effect.
 * @param codegen  The function's codegen.
 * @param lowering  The program being lowered.
 */
function runCleanup(
  effect: IrDepEffect,
  codegen: Codegen,
  lowering: Lowering,
): void {
  const {builder} = codegen;
  if (!effect.hasCleanup) {
    return;
  }
  const armed = lowering.slots.armed.get(armedFlag(effect.id))!;
  const skip = builder.label();
  codegen.scoped(() => {
    const flag = builder.register('bool');
    builder.abx('GET32', flag.index, armed.index);
    builder.branch('JF', skip, flag);
  });
  setConstant(codegen, armed, 0);
  codegen.body(effect.cleanup ?? []);
  builder.place(skip);
}

/**
 * The function a dep-driven effect runs in after an update pass: it copies each dep that changed,
 * and runs the effect if one did.
 *
 * @param effect  The effect.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function checkedEffect(
  effect: IrDepEffect,
  lowering: Lowering,
): ProgramFunction {
  const builder = new FunctionBuilder(
    FunctionKind.effect,
    `effect ${effect.id}`,
  );
  const end = builder.label();
  // An early `return` still ends at the request.
  const ran = builder.label();
  const codegen = new Codegen(builder, lowering.slots, {onReturn: ran});
  const copies = lowering.effects.copies.get(effect)!;
  // The batch has started, so a write from here on needs one of its own.
  if (effect === lowering.app.output.dependencyEffects[0]) {
    setConstant(codegen, lowering.effects.checksQueued!, 0);
  }
  // One in a branch waits for the branch's mount effects, which run it first, and stops when it is destroyed.
  const mount = lowering.mounts.find(each => each.scope === effect.scope);
  if (mount) {
    codegen.scoped(() =>
      builder.branch(
        'JF',
        end,
        codegen.same(codegen.get(mount.state), codegen.load('int', 2)),
      ),
    );
  }
  const changed = builder.register('bool');
  builder.abx('LOADI', changed.index, 0);
  effect.dependencies.forEach((dependency, index) => {
    const {slot, type} = copies[index];
    codegen.scoped(() => {
      const value = codegen.valueAs(dependency, type);
      const same = builder.label();
      builder.branch('JT', same, codegen.same(value, codegen.get(slot)));
      codegen.set(slot, value);
      builder.abx('LOADI', changed.index, 1);
      builder.place(same);
    });
  });
  builder.branch('JF', end, changed);
  runEffect(effect, codegen, lowering);
  builder.place(ran);
  if (setsState(effect)) {
    requestUpdate(codegen, lowering);
  }
  builder.place(end);
  return builder.finish();
}

/**
 * A mount effect's run: its body, then for a dep-driven one a copy of each dep.
 *
 * @param mount  The mount effect.
 * @param builder  The function it runs in.
 * @param lowering  The program being lowered.
 *
 * @returns The codegen it was lowered with, for what the function does next.
 */
function runMountEffect(
  mount: IrMountEffect,
  builder: FunctionBuilder,
  lowering: Lowering,
): Codegen {
  const {output} = lowering.app;
  const end = builder.label();
  const codegen = new Codegen(builder, lowering.slots, {onReturn: end});
  switch (mount.kind) {
    case 'inline':
      codegen.body(mount.callback.body);
      break;
    case 'call': {
      const called = output.effectFunctions.find(
        effectFunction =>
          effectFunction.kind === 'mount' && effectFunction.name === mount.name,
      );
      codegen.body(called?.kind === 'mount' ? called.body : []);
      break;
    }
    case 'depEffect':
      runEffect(mount.effect, codegen, lowering);
      break;
  }
  builder.place(end);

  // A dep-driven effect keeps a copy of each dep, taken after it ran.
  if (mount.kind === 'depEffect') {
    const copies = lowering.effects.copies.get(mount.effect) ?? [];
    mount.effect.dependencies.forEach((dependency, dependencyIndex) =>
      codegen.scoped(() =>
        codegen.set(
          copies[dependencyIndex].slot,
          codegen.valueAs(dependency, copies[dependencyIndex].type),
        ),
      ),
    );
  }
  return codegen;
}

/**
 * The function a branch's mount effects run in, each time the branch is built.
 *
 * @param mount  The branch.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function builtEffects(mount: Mount, lowering: Lowering): ProgramFunction {
  const builder = new FunctionBuilder(FunctionKind.effect, 'a branch built');
  let codegen = new Codegen(builder, lowering.slots);
  for (const effect of mount.effects) {
    const checkpoint = builder.checkpoint();
    codegen = runMountEffect(effect, builder, lowering);
    builder.release(checkpoint);
  }
  if (
    mount.effects.some(
      effect =>
        mountUpdates(effect) ||
        (effect.kind === 'depEffect' && setsState(effect.effect)),
    )
  ) {
    requestUpdate(codegen, lowering);
  }
  // Its dep-driven effects check their deps from here on, unless it was destroyed while this waited.
  const end = builder.label();
  codegen.scoped(() =>
    builder.branch('JF', end, codegen.truthy(codegen.get(mount.state))),
  );
  setConstant(codegen, mount.state, 2);
  builder.place(end);
  return builder.finish();
}

/**
 * Whether a destroyed branch has anything to end: a cleanup to run, or a timer or an animation to stop.
 *
 * @param mount  The branch.
 *
 * @returns True when it has.
 */
function endsLater(mount: Mount): boolean {
  return (
    mount.cleanups.length > 0 ||
    mount.timers.length > 0 ||
    mount.scope.animations.length > 0
  );
}

/**
 * The function a destroyed branch ends in: the cleanup of each effect whose last run reached it, then its timers
 * and animations stopped. It waits in line behind the branch's mount effects, so what they start is stopped too
 * when the branch is destroyed before they run.
 *
 * @param mount  The branch.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function destroyedEffects(mount: Mount, lowering: Lowering): ProgramFunction {
  const builder = new FunctionBuilder(
    FunctionKind.effect,
    'a branch destroyed',
  );
  const codegen = new Codegen(builder, lowering.slots);
  for (const effect of mount.cleanups) {
    codegen.scoped(() => runCleanup(effect, codegen, lowering));
  }
  for (const timer of mount.timers) {
    builder.abx('TSTOP', 0, lowering.slots.timerFunctions.get(timer)!);
  }
  // Setting an animated value ends what animates it.
  for (const animation of mount.scope.animations) {
    const value = lowering.slots.animations.values.get(animation.slotName);
    if (value) {
      codegen.scoped(() =>
        builder.abx(
          'AVSET',
          codegen.load('float', animation.initial).index,
          value.index,
        ),
      );
    }
  }
  if (mount.cleanups.some(setsState)) {
    requestUpdate(codegen, lowering);
  }
  return builder.finish();
}

/**
 * The function a mount effect runs in, after the first update. One that set
 * state has the next pass queue the mount effect after it; any other queues it itself.
 *
 * @param index  The mount effect's place in the order.
 * @param lowering  The program being lowered.
 *
 * @returns The function.
 */
function mountEffect(index: number, lowering: Lowering): ProgramFunction {
  const loadMounts = lowering.effects.mounts;
  const mount = loadMounts[index];
  const builder = new FunctionBuilder(
    FunctionKind.effect,
    `mount effect ${index}`,
  );
  const codegen = runMountEffect(mount, builder, lowering);

  const hasNext = index + 1 < loadMounts.length;
  if (mountUpdates(mount)) {
    requestUpdate(codegen, lowering);
    if (hasNext) {
      setConstant(codegen, lowering.effects.mountNext!, index + 2);
    }
  } else if (hasNext) {
    builder.abx('EFFECT', 0, lowering.effectFunctions.mounts[index + 1]);
  }
  // After the last, the dep-driven effects check what the mount effects changed.
  if (!hasNext) {
    for (const check of lowering.effectFunctions.checks) {
      builder.abx('EFFECT', 0, check);
    }
  }
  return builder.finish();
}

/**
 * Appends a list's first items: a missing field is 0 or "", and a whole
 * number field is the value rounded.
 *
 * @param list  The list.
 * @param codegen  The boot function's codegen.
 * @param lowering  The program being lowered.
 */
function appendInitialItems(
  list: ListState,
  codegen: Codegen,
  lowering: Lowering,
): void {
  const {builder} = codegen;
  const entries = rowEntries(list.struct);
  for (const item of list.items) {
    codegen.scoped(() => {
      const row = builder.consecutive(
        entries.map(({field, presence}) =>
          presence ? 'bool' : field.kind === 'string' ? 'string' : field.kind,
        ),
      );
      entries.forEach(({field, presence}, index) => {
        const {present, value} = itemValueAt(item, field);
        if (field.kind === 'string' && !presence) {
          builder.abx(
            'LOADS',
            row[index].index,
            lowering.slots.tables.string(present ? String(value) : ''),
          );
          return;
        }
        const number =
          presence || field.kind === 'bool'
            ? Number(presence ? present : !!value)
            : Number(value) || 0;
        const kind = presence
          ? 'bool'
          : (field.kind as 'int' | 'float' | 'bool');
        codegen.scoped(() =>
          builder.abc(
            'MOVE',
            row[index].index,
            codegen.load(kind, kind === 'float' ? number : Math.round(number))
              .index,
          ),
        );
      });
      builder.abx(
        'APPEND',
        row[0].index,
        lowering.slots.lists.get(list)!.slot.index,
      );
    });
  }
}

/**
 * Works a boot value out and sets its slot.
 *
 * @param bootSlot  The value.
 * @param codegen  The function's codegen.
 * @param lowering  The program being lowered.
 */
function setBootValue(
  bootSlot: IrBootSlot,
  codegen: Codegen,
  lowering: Lowering,
): void {
  const {builder} = codegen;
  const slot = lowering.slots.boot.get(bootSlot)!;
  const {initializer} = bootSlot;
  codegen.scoped(() => {
    if (initializer.kind === 'screen') {
      const size = builder.register('int');
      builder.abx(
        'SCREEN',
        size.index,
        initializer.dimension === 'width' ? 0 : 1,
      );
      codegen.set(slot, size);
    } else if (initializer.kind === 'native') {
      const available = builder.register('bool');
      builder.abx('AVAIL', available.index, initializer.module);
      codegen.set(slot, available);
    } else {
      codegen.set(slot, codegen.value(initializer.expression));
    }
  });
}

/**
 * The resize function, which the runtime runs when the screen's size changes while the app runs: the boot values
 * worked out again, and the update asked to set what reads them. State and lists are left as they are.
 *
 * @param bootSlots  The values.
 * @param lowering  The program being lowered.
 *
 * @returns The function, or null when the app reads no screen size.
 */
function resizeFunction(
  bootSlots: IrBootSlot[],
  lowering: Lowering,
): ProgramFunction | null {
  const {resized} = lowering;
  if (!resized) {
    return null;
  }
  const builder = new FunctionBuilder(FunctionKind.resize, 'the screen size');
  const codegen = new Codegen(builder, lowering.slots, {inDoubles: true});
  for (const bootSlot of bootSlots) {
    if (bootSlot.initializer.kind !== 'native' && !bootSlot.saved) {
      setBootValue(bootSlot, codegen, lowering);
    }
  }
  codegen.scoped(() => {
    const flag = builder.register('bool');
    builder.abx('GET32', flag.index, resized.index);
    builder.abc('NOT', flag.index, flag.index);
    builder.abx('SET32', flag.index, resized.index);
  });
  return builder.finish();
}

/**
 * The boot function: the values worked out from the panel size, in double precision, and
 * each list's first items.
 *
 * @param bootSlots  The values.
 * @param lowering  The program being lowered.
 *
 * @returns The function, or null when the app has none.
 */
function bootFunction(
  bootSlots: IrBootSlot[],
  lowering: Lowering,
): ProgramFunction | null {
  const lists = lowering.app.state.filter(
    (state): state is ListState =>
      state.kind === 'list' && state.items.length > 0,
  );
  // A slot read only by a state's start is among bootSlots.
  if (!bootSlots.length && !lists.length) {
    return null;
  }
  const builder = new FunctionBuilder(FunctionKind.boot, 'the boot values');
  const codegen = new Codegen(builder, lowering.slots, {inDoubles: true});
  for (const list of lists) {
    appendInitialItems(list, codegen, lowering);
  }
  for (const bootSlot of bootSlots) {
    setBootValue(bootSlot, codegen, lowering);
  }

  // A state that starts at a value worked out at boot, after every value it can read.
  for (const state of lowering.app.state) {
    if (state.kind !== 'scalar' || !state.bootInitial) continue;
    const {bootInitial} = state;
    // A saved string was loaded into the state itself.
    if (
      lowering.slots.boot.get(bootInitial) === lowering.slots.states.get(state)
    ) {
      continue;
    }
    codegen.scoped(() =>
      codegen.set(
        lowering.slots.states.get(state)!,
        codegen.value({
          kind: 'boot',
          slot: bootInitial,
          type: bootInitial.type,
        }),
      ),
    );
  }
  return builder.finish();
}

/**
 * The keyboard table: setKeyboardConfig's look and layout, each size and key field cut to the bytes the engine's
 * ERKeyboardConfig keeps it in.
 *
 * @param keyboard  The keyboard.
 * @param tables  The program's tables.
 *
 * @returns The table.
 */
function keyboardTable(
  keyboard: IrKeyboard,
  tables: ProgramTables,
): ProgramKeyboard {
  const byte = (value: number | null): number => (value ?? 0) & 0xff;
  // The app's 0 is no slide, which the engine keeps as 0xffff; its own 0 is its default.
  const slideDuration = (duration: number | null): number =>
    duration == null ? 0 : duration <= 0 ? 0xffff : Math.min(duration, 0xfffe);
  const string = (text: string | null): number =>
    text == null ? NONE : tables.string(text);
  const programLayers = (layers: IrKeyboardKey[][][]): ProgramKey[][][] =>
    layers.map(layer =>
      layer.map(row =>
        row.map(key => ({
          label: string(key.label),
          text: string(key.text),
          type: ENGINE_VALUES.get(KEY_TYPES[key.kind])!,
          layer: byte(key.layer),
          span: byte(key.span),
          highlight: byte(key.highlightLayer ?? NEVER_HIGHLIGHTED),
          icon: ENGINE_VALUES.get(
            key.icon === null
              ? 'ER_KEYBOARD_ICON_NONE'
              : KEY_ICON_VALUES[key.icon],
          )!,
          fillColor: key.fillColor ?? 0,
          labelColor: key.labelColor ?? 0,
          oneShot: key.oneShot ? 1 : 0,
        })),
      ),
    );
  return {
    layers: programLayers(keyboard.layers ?? []),
    layouts: keyboard.layouts.map(layout => programLayers(layout.layers)),
    rowHeight: (keyboard.rowHeight ?? 0) & 0xffff,
    gridColumns: byte(keyboard.gridColumns),
    keyGap: byte(keyboard.keyGap),
    keyRadius: byte(keyboard.keyRadius),
    fontSize: Math.min(Math.max(keyboard.fontSize || 0, 0), FONT_SIZE_MAX),
    panelColor: keyboard.panelColor ?? 0,
    keyColor: keyboard.keyColor ?? 0,
    keyActiveColor: keyboard.keyActiveColor ?? 0,
    labelColor: keyboard.labelColor ?? 0,
    keyPressedColor: keyboard.keyPressedColor ?? 0,
    keyRepeatDelay: (keyboard.keyRepeatDelay ?? 0) & 0xffff,
    keyRepeatInterval: (keyboard.keyRepeatInterval ?? 0) & 0xffff,
    slideDuration: slideDuration(keyboard.slideDuration),
    fontFamily: string(keyboard.fontFamily),
  };
}

/**
 * Each state as the debug file names it, once the arena is laid out.
 *
 * @param app  The app.
 * @param slots  The program's slots.
 *
 * @returns The states, in the app's order.
 */
function debugStates(app: IrApp, slots: ProgramSlots): ProgramState[] {
  return app.state.map(state => {
    const prefix =
      (state.kind === 'list' ? state.instancePrefix : undefined) ??
      /^c\d+_/.exec(state.slotName)?.[0];
    const component = prefix ? app.output.instances.get(prefix) : undefined;
    const hidden =
      state.name.startsWith('#') ||
      (state.kind === 'list'
        ? Boolean(state.derived || state.handlerSplit || state.constant)
        : Boolean(state.worked));
    return {
      name: state.name,
      storage: state.slotName,
      ...(component && {component}),
      hidden,
      slot: stateSlotOf(state, slots).index,
      ...(state.kind === 'list' && {
        fields: rowEntries(state.struct).map(({field, presence}) =>
          presence ? `${field.key}?` : field.key,
        ),
      }),
    };
  });
}

/*----------------------------------------------------------------------------------------------------------------------
 - Program
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Lowers an app to a program for one panel.
 *
 * @param app  The lowered app.
 * @param options  The compile's options: the panel, and the string cap.
 *
 * @returns The program.
 */
export function lowerPackage(app: IrApp, options: ResolvedOptions): Program {
  const {screen} = options;
  const tables = new ProgramTables(options.caps.maxImports);
  const lowering: Lowering = {
    app,
    ...planSlots(app, tables, options.caps),
    images: new Set(app.images.map(image => image.name)),
    handlers: new Map(),
    bindings: [],
    templates: [],
    effectFunctions: {
      checks: [],
      mounts: [],
      built: new Map(),
      destroyed: new Map(),
    },
  };
  const {output} = app;

  // A row's handlers are compared by their code before the functions are numbered, so each timer they start
  // stands in by its own place until then.
  output.timerFunctions.forEach((timer, index) =>
    lowering.slots.timerFunctions.set(timer.name, index),
  );

  // A root the app's tree fills, unless the tree starts with one. The runtime sizes it to the real panel.
  const nodes: ProgramTemplateNode[] = app.startsAtScreen
    ? []
    : [
        {
          type: ENGINE_VALUES.get('ER_NODE_VIEW')!,
          children: 1,
          props: tables.propSet([]),
          handle: NONE,
          bindings: 0,
          bindingCount: 0,
        },
      ];
  templateNodes(app.root, lowering, nodes);
  branchTemplates(lowering);
  rowTemplates(lowering);

  // Every row is built, whether the list holds it or not, and the largest branch of each conditional; the root
  // template's own node too.
  const nodeCount = (app.startsAtScreen ? 0 : 1) + mostBuilt(app.root, () => 1);
  const vectorNodes = mostBuilt(app.root, node =>
    node.type === 'ER_NODE_VECTOR' ? 1 : 0,
  );
  const textInputs = mostBuilt(app.root, node =>
    node.type === 'ER_NODE_TEXT_INPUT' ? 1 : 0,
  );
  const valueBindings = mostValueBindings(app, options.caps.maxValueBindings);
  if (nodeCount > MAX_U16) {
    throw aotError(
      `AOT: the app needs ${nodeCount} nodes, but a package holds ${MAX_U16}`,
      'lower ER_AOT_LIST_CAP (the listCap option), or give the list rows fewer nodes.',
    );
  }
  // Handlers first, as the bindings number them, then the timer callbacks, the effects, and the boot and
  // update functions. Each is numbered before any code is written, since code names them.
  let next = lowering.handlers.size;
  for (const timer of output.timerFunctions) {
    lowering.slots.timerFunctions.set(timer.name, next++);
  }
  const {maxNativeEvents} = options.caps;
  if (output.nativeEventHandlers.length > maxNativeEvents) {
    throw aotError(
      `AOT: the app subscribes to native events ${output.nativeEventHandlers.length} times, but a package holds ` +
        `${maxNativeEvents}`,
      'each useNativeEvent counts once, and once for each row of a list it is in: subscribe in the component ' +
        `that holds the list instead. ${MORE_NATIVE_EVENTS_HINT}`,
    );
  }
  // An optional module's methods and events are all listed, used or not, so that whether it is there agrees with
  // Flow A, which looks for them all. An event nothing subscribes to has no function.
  for (const module of output.optionalModules) {
    module.methods.forEach(method => tables.nativeImport(method));
  }
  const subscribed = byEvent(output.nativeEventHandlers);
  const nativeEvent = (event: NativeEvent, handler: number) => ({
    name: tables.string(event.name),
    version: event.version,
    signature: tables.string(event.signature),
    function: handler,
    module: event.module ?? NONE,
  });
  const nativeEvents = subscribed.map(([{event}]) =>
    nativeEvent(event, next++),
  );
  const subscribedNames = new Set(subscribed.map(([{event}]) => event.name));
  for (const module of output.optionalModules) {
    for (const event of module.events) {
      if (!subscribedNames.has(event.name)) {
        nativeEvents.push(nativeEvent(event, NONE));
      }
    }
  }
  if (nativeEvents.length > maxNativeEvents) {
    throw aotError(
      `AOT: the app lists ${nativeEvents.length} native events, but a package holds ${maxNativeEvents}`,
      `an optional module counts every event its interface declares. ${MORE_NATIVE_EVENTS_HINT}`,
    );
  }
  lowering.effectFunctions = {
    checks: output.dependencyEffects.map(() => next++),
    mounts: lowering.effects.mounts.map(() => next++),
    built: new Map(
      lowering.mounts
        .filter(mount => mount.effects.length)
        .map(mount => [mount, next++]),
    ),
    destroyed: new Map(
      lowering.mounts.filter(endsLater).map(mount => [mount, next++]),
    ),
  };
  // Then the animations' done functions, and the completions they and the rest call, after every caller.
  const {animations} = lowering.slots;
  animations.number(next, next + animations.doneFunctions.size);
  const functions = [
    ...[...lowering.handlers.values()].map(handler =>
      handlerBody(handler, lowering),
    ),
    ...output.timerFunctions.map(timer =>
      timerBody(timer.name, timer.callback!, lowering),
    ),
    ...subscribed.map(handlers => nativeEventBody(handlers, lowering)),
    ...output.dependencyEffects.map(effect => checkedEffect(effect, lowering)),
    ...lowering.effects.mounts.map((_, index) => mountEffect(index, lowering)),
    ...[...lowering.effectFunctions.built.keys()].map(mount =>
      builtEffects(mount, lowering),
    ),
    ...[...lowering.effectFunctions.destroyed.keys()].map(mount =>
      destroyedEffects(mount, lowering),
    ),
    ...doneFunctions(
      animations,
      builder => new Codegen(builder, lowering.slots),
    ),
    ...[...animations.completions.values()].map(completion =>
      completionBody(completion, lowering),
    ),
  ];
  // Then the stored callbacks, after everything that calls through a store.
  for (const {stored, body} of storedCallbackFunctions(lowering)) {
    lowering.slots.callbacks.functions.set(stored, functions.push(body) - 1);
  }
  const callbacks = lowering.slots.callbacks.table();
  const boot = bootFunction(app.boot.slots, lowering);
  const bootIndex = boot ? functions.push(boot) - 1 : NONE;
  // The update's helpers come after it, as a call goes to a later function.
  const update = updateFunctions(lowering, functions.length);
  const updateIndex = update.length ? functions.length : NONE;
  functions.push(...update);
  // The runtime finds the resize function by its kind.
  const resize = resizeFunction(app.boot.slots, lowering);
  if (resize) {
    functions.push(resize);
  }

  // A completion that arrives while a function runs waits in the queue: each running tree's, and each one a
  // single function's starts and stops can end at once.
  if (animations.entries) {
    const endsIn = (programFunction: ProgramFunction): number =>
      countOps(programFunction, ['ASTART', 'AVSET', 'ASTOP']);
    // The update's helpers run with it.
    const ends = Math.max(
      0,
      update.reduce((total, part) => total + endsIn(part), 0),
      ...functions.map(endsIn),
    );
    lowering.slots.arena.eventQueue(animations.entries + 2 * ends);
  }
  // A scrollTo in a function fires onScroll, which waits in the queue until the function ends. The runtime keeps
  // one waiting event per ScrollView, and each scrollTo scrolls one, so a loop needs no more room.
  if (
    functions.some(
      programFunction =>
        programFunction.kind === ENGINE_VALUES.get('ER_EVENT_SCROLL'),
    )
  ) {
    let scrolls = 0;
    for (const programFunction of functions) {
      scrolls += countOps(programFunction, ['SCROLL', 'SCROLLE']);
    }
    lowering.slots.arena.eventQueue(scrolls);
  }
  // A function that moves or drops the focus fires onBlur and onFocus, which wait in the queue until it ends.
  // The runtime keeps what changed by then: one blur, and one focus when a focus() can give it. So a loop
  // needs no more room.
  if (
    functions.some(
      programFunction =>
        programFunction.kind === ENGINE_VALUES.get('ER_EVENT_BLUR') ||
        programFunction.kind === ENGINE_VALUES.get('ER_EVENT_FOCUS'),
    )
  ) {
    const count = (ops: string[]) =>
      functions.reduce(
        (total, programFunction) => total + countOps(programFunction, ops),
        0,
      );
    if (count(['FOCUS'])) {
      lowering.slots.arena.eventQueue(2);
    } else if (count(['BLUR'])) {
      lowering.slots.arena.eventQueue(1);
    }
  }
  const {regions, bytes} = lowering.slots.arena.regions(
    stackCells(functions, callbacks),
  );

  // Host values, by name, for erb_input_find().
  const inputs = app.state
    .filter(
      (state): state is ScalarState => state.kind === 'scalar' && state.host,
    )
    .sort((left, right) =>
      left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
    )
    .map(state => ({
      name: tables.string(state.name),
      slot: lowering.slots.states.get(state)!.index,
    }));

  return {
    flags: FLAG_DEBUG,
    panels: [
      {
        width: screen.width,
        height: screen.height,
        check: lowerCheck(app.boot.assumptions, screen),
        arenaBytes: bytes,
        nodeCount,
        rootTemplate: 0,
        bootFunction: bootIndex,
        updateFunction: updateIndex,
      },
    ],
    needs: [
      ...(vectorNodes
        ? [{resource: Resource.vectorNodes, amount: vectorNodes}]
        : []),
      // Each animated value runs one engine animation at a time.
      ...(animations.values.size
        ? [
            {
              resource: Resource.animationValues,
              amount: animations.values.size,
            },
            {resource: Resource.animations, amount: animations.values.size},
          ]
        : []),
      ...(valueBindings
        ? [{resource: Resource.valueBindings, amount: valueBindings}]
        : []),
      ...(app.images.length
        ? [{resource: Resource.images, amount: app.images.length}]
        : []),
      ...(textInputs
        ? [{resource: Resource.textInputs, amount: textInputs}]
        : []),
      ...sizeNeeds(app.root, lowering.slots.vectors),
    ],
    strings: tables.strings,
    const32: tables.const32,
    const64: tables.const64,
    regions,
    slots: lowering.slots.arena.slots,
    enums: [...lowering.slots.enums.values()].map(({values}) =>
      values.map(value => tables.string(value)),
    ),
    callbacks,
    rows: lowering.rows,
    propSets: tables.propSets,
    templates: [{kind: TemplateKind.root, nodes}, ...lowering.templates],
    bindings: lowering.bindings,
    functions,
    animations: animations.animations,
    imports: tables.imports,
    nativeEvents,
    inputs,
    interpolations: animations.interpolations,
    tapes: lowering.slots.vectors.tapes,
    keyboard: app.keyboard ? keyboardTable(app.keyboard, tables) : null,
    states: debugStates(app, lowering.slots),
  };
}
