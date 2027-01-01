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

import type {BootValue} from './boot.mts';
import type {Contexts, Provider} from './contexts.mts';
import type {SourcePosition} from './diagnostics.mts';
import type {IrBootSlot} from './ir/boot.mts';
import type * as t from '@babel/types';
import type {Out} from './out.mts';
import type {IrPropValue, IrShow} from './ir/nodes.mts';
import type {IrExpr} from './ir/expressions.mts';
import type {IrPanResponder} from './ir/pan-responder.mts';
import type {IrStaticDecl} from './ir/functions.mts';
import type {IrSlotStore, IrSource} from './ir/source.mts';
import type {IrCallback, IrStmt} from './ir/statements.mts';
import type {NativeModule} from './native-modules.mts';
import type {ResolveInstances} from './classes.mts';
import type {SlotWidths, WideSlot} from './ir/types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A function the compiler can inline or compile: a declaration, a function expression, or an arrow. */
export type FunctionNode =
  t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression;

/** Compile-time bindings a constant fold can read: module consts, folded component consts, static props. */
export type Scope = Record<string, unknown>;

/** The kind of slot that holds a value: a 32-bit int (booleans included), a float, a 64-bit int, or a string. */
export type SlotKind = 'int' | 'float' | 'i64' | 'string';

/** What a slot's kind records about the value in it. */
export interface SlotValue {
  slotKind: SlotKind;
  /** The value is a JS boolean, which renders as nothing on its own and as "true"/"false" when concatenated. */
  isBoolean?: boolean;
  /** A 64-bit constant, which converts like any number, as opposed to a runtime timestamp. */
  isLiteral?: boolean;
  /** Whole-number math worked out in 64 bits beside a timestamp, as opposed to the timestamp itself. */
  wide?: boolean;
}

/** One column of a list item: a string, a number or a boolean, at a path into the item. */
export interface ItemField {
  /** The path joined with dots: `pos.x`. A list of plain values has one field, keyed ''. */
  key: string;
  path: string[];
  kind: 'string' | 'int' | 'float' | 'bool';
  /** Some item leaves it out, so its row holds a flag for whether it is there. */
  optional?: boolean;
  /** It holds a stored callback: the callbacks it can name. Its kind is 'int'. */
  callbacks?: CallbackSet;
}

/** The fields of each item in a list, the union of its initial items' fields. */
export interface ItemStruct {
  fields: ItemField[];
  /** The items are plain values, not objects: one field, keyed ''. */
  plain?: boolean;
}

/** A name bound at runtime: a handler local, a dynamic prop, or a list row's item (which has a `struct`). */
export interface Local extends SlotValue {
  /** What a local with no `expression` is known by in the function that holds it. */
  name?: string;
  struct?: ItemStruct;
  /** A list row's item: the list it is a row of. */
  list?: ListState;
  /** A list row's item: the row it is. */
  row?: number;
  /** A row of a filtered or sorted list: its row and index count in this list, which holds the row of `list`. */
  through?: ListState;
  /** The row a filter or sort visits, which reads no state. */
  visit?: boolean;
  /** `list[i]`: the row, worked out at run time. */
  index?: IrExpr;
  /** `list[i]` reads as undefined past the list's end instead of faulting, as `list[i]?.field` does. */
  guarded?: boolean;
  /** What it was set from, which the typing pass reads when it infers slot widths. */
  source?: IrSource;
  /** The typed expression it stands for, when every read of it is that expression (a memo, a prop). */
  expression?: IrExpr;
  /** A `let`, which assignments may set: the key its width is inferred under. */
  assignable?: string;
  /** A `let`: what it was declared with, which the typing pass reads when it infers slot widths. */
  declared?: IrSource;
  /** A `for` loop's counter, which only the loop sets. */
  counter?: boolean;
  /** The lowest and highest value a `for` loop's counter takes, which bounds a loop inside it. */
  range?: [number, number];
}

/** An expression and the environment it is read in, for a value lowered again where it is used. */
export interface WrittenValue {
  node: t.Expression;
  environment: Env;
}

/** What a useState / useHostValue slot and a list state have in common. */
interface StateSlot {
  /** The JS name, which reads resolve. */
  name: string;
  /** The storage name: the JS name, prefixed for an inlined component instance. */
  slotName: string;
  /** The setter's JS name; none for a host value. */
  setter: string | undefined;
  /** A node or drawing reads it, so a write flags it for the update to set them again. */
  isWatched?: boolean;
  /** Where its initial value is, for errors about it. */
  initialAt?: SourcePosition;
  /** A useReducer's reducer, which each dispatch (its setter) runs. */
  reducer?: Reducer;
  /** A field of a class instance: setting it doesn't render again, and a read gives what it holds now. */
  field?: boolean;
}

/** A useReducer's reducer: `(state, action) => next`, inlined at each dispatch. */
export interface Reducer {
  /** Its name, for errors: the function's, or `reducer` for one written inline. */
  name: string;
  functionNode: FunctionNode;
}

/** A scalar state: one field of the ErAppState struct. */
export interface ScalarState extends StateSlot {
  kind: 'scalar';
  slotKind: SlotKind;
  isBoolean: boolean;
  /** Its initial value: a string for a string slot, a number otherwise. */
  initial: number | string;
  /** Fed by the host through an input (useHostValue). */
  host: boolean;
  /** What it holds once widened to 64 bits. */
  widened?: WideSlot;
  /** An initial value derived from `screen`, until settleBootInitials settles it. */
  bootValue?: BootValue;
  /** The boot value it starts at; `initial` is then what that is on the build's panel. */
  bootInitial?: IrBootSlot;
  /** A value a memo or a helper works out with a loop in render, which the update works out again. */
  worked?: WorkedValue;
  /** A field that holds a stored callback, or none: the callbacks it can name. Its slot kind is 'int'. */
  callbacks?: CallbackSet;
  /** It can hold null: whether it holds a value now. */
  presence?: Presence;
  /** A string state that only ever holds these constants, which a constant object can be read by. */
  heldStrings?: string[];
}

/**
 * Whether a state that can hold null holds a value. While it doesn't, its slots hold 0, '' or false, so a test of
 * it, or a comparison, reads as JS does.
 */
export interface Presence {
  /** The hidden slot: 1 while it holds a value. */
  state: ScalarState;
  /** The nullish values it is started or set with, which a strict comparison tells apart. */
  nullish: Set<'null' | 'undefined'>;
}

/** How the update works out a value a memo or a helper loops for in render. */
export interface WorkedValue {
  /** Works it out into its state. */
  rebuild: IrStmt[];
  /** When it was made, among these and the lists worked out in render, so each is rebuilt after what it reads. */
  order: number;
}

/** Where a handler, effect, or timer works out a value a helper loops for: before the statement that reads it. */
export interface ValueSink {
  statements: IrStmt[];
  state: StateTable;
  output: Out;
}

/** A list state: a fixed-capacity struct array and a count. */
export interface ListState extends StateSlot {
  kind: 'list';
  struct: ItemStruct;
  items: unknown[];
  capacity: number;
  /** A constant array read by a runtime index: its rows are set at boot and never change. */
  constant?: boolean;
  /**
   * A list worked out in render, which the update rebuilds: one filtered or sorted holds row numbers of its source,
   * and one split from a string holds the pieces.
   */
  derived?: DerivedList;
  /** A list a handler, effect or timer splits a string into, filled where its `const` is. */
  handlerSplit?: boolean;
  /** The storage prefix of the inlined instance a list the compiler made belongs to, whose name doesn't carry it. */
  instancePrefix?: string;
}

/** One `filter` or `sort` of a list, and the environment its function is read in. */
export interface OrderStep {
  kind: 'filter' | 'sort';
  /** The function it is given, if any. */
  callback: t.Node | undefined;
  /** The call, for errors: `items.filter`. */
  what: string;
  environment?: Env;
}

/** How a list worked out in render is rebuilt. */
export interface DerivedList {
  /** For a filtered or sorted list, the list whose rows it holds: a list state, a constant array, or a split. */
  source?: ListState;
  /** The filters and sorts, in the order they run, which a list worked out from this one goes on from. */
  steps: OrderStep[];
  /** Rebuilds it: the rows the filters keep, in the order the sorts leave them, or a string's pieces. */
  rebuild: IrStmt[];
  /** What the rebuild works out (tests and compare functions or the split's string), for what it reads. */
  tests: IrExpr[];
  /** When it was made, among these and the values worked out in render (see WorkedValue). */
  order?: number;
}

export type StateRecord = ScalarState | ListState;

/** An object state: a fixed-layout record with one scalar state per field, keyed by its path joined with dots. */
export interface RecordState {
  kind: 'record';
  name: string;
  setter: string | undefined;
  fields: Map<string, ScalarState>;
  /** What reads of it fold to: its fields' reads, nested as the object is. */
  value: Record<string, unknown>;
  /** An object that takes one of several shapes: the field naming the shape, and the shapes. */
  tag?: RecordTag;
  /** A useReducer's reducer, which each dispatch (its setter) runs. */
  reducer?: Reducer;
  /** A field of a class instance (see StateSlot). */
  field?: boolean;
  /** It can hold null: whether it holds an object now. */
  presence?: Presence;
}

/** A tagged record's shapes, told apart by a hidden slot holding the shape's index. */
export interface RecordTag {
  /** The field whose constant names the shape: `kind`. */
  key: string;
  /** The hidden slot. */
  state: ScalarState;
  /** Each shape's value of the tag field. */
  values: (string | number | boolean)[];
  /** Each shape's fields by their paths joined with dots, the tag left out. */
  shapes: Set<string>[];
}

/** A component's state, by JS name (reads) and by setter name (writes). A record's fields are keyed `name.path`. */
export interface StateTable {
  byName: Map<string, StateRecord>;
  bySetter: Map<string, StateRecord | RecordState>;
  /** For class fields: what each starts as, by the name it is kept under. */
  starting?: Map<string, unknown>;
}

/** A `useRef(number)`: a mutable slot that does not re-render. */
export interface ValueRef {
  kind: 'value';
  slotName: string;
  slotKind: 'int' | 'float' | 'i64';
  initial: number;
  /** What it holds once widened to 64 bits. */
  widened?: WideSlot;
  /** Whether the app reads or writes it; an unused ref declares nothing. */
  used: boolean;
}

/** A `useRef()` / `useRef(null)`: holds an node handle, captured by `ref={r}` on an element. */
export interface NodeRef {
  kind: 'node';
  slotName: string;
  slotKind: 'node';
  used: boolean;
}

export type RefRecord = ValueRef | NodeRef;

/** A useAnimatedValue: an engine-side ERAnimationValueHandle. */
export interface AnimRecord {
  slotName: string;
  initial: number;
  /** The app's name for it and where it is declared; none for one the compiler adds. */
  declared?: {name: string; location: SourcePosition | undefined};
}

/** The fixed-buffer caps, resolved per compile (see resolveOptions). */
export interface Caps {
  listCap: number;
  listStrCap: number;
  maxTextSpans: number;
  maxTimers: number;
  maxVectorTape: number;
  maxValueBindings: number;
  maxImports: number;
  maxNativeEvents: number;
}

/**
 * How the element being emitted is placed. `show` is set on a list row, and under a conditional in one: the
 * element exists either way, and the update shows it only while the condition holds.
 */
export interface EmitOptions {
  show?: IrShow;
}

/** The name of a constant in er_scene.h. */
export type EngineName = `ER_${string}`;

/** A constant prop value: a number, or a constant er_scene.h names. */
export type PropConstant = number | EngineName;

/** An ERProps field set from a compile-time constant. */
export interface StaticAssign {
  field: string;
  value: PropConstant;
}

/** An ERProps field set from a runtime value, re-applied in the update. */
export interface DynAssign {
  field: string;
  value: IrPropValue;
}

/** A gradient as svg-ops flattens it, its geometry in the op-tape's coordinates. */
export interface VectorGradient {
  type: number;
  stops: {offset: number; color: number}[];
  ax?: number;
  ay?: number;
  bx?: number;
  by?: number;
  r?: number;
}

/** An <Svg source> file baked to a vector op-tape (svgToVector), sized at its viewBox. */
export interface VectorArtifact {
  kind?: undefined;
  ops: number[];
  paints: number[];
  gradients?: VectorGradient[];
  width: number;
  height: number;
  /** SVG features the baker could not represent; when any are listed, the file is baked as a PNG instead. */
  dropped?: string[];
  /** The images its tape draws, each with its PNG's path. */
  images?: {name: string; png: string}[];
}

/** An <Svg source> file that used features the vector baker cannot represent, baked as a PNG. */
export interface RasterArtifact {
  kind: 'raster';
  name: string;
  width: number;
  height: number;
  /** The PNG's path, for the image baker. */
  png: string;
}

/** An <Svg source> file baked ahead of the compile (bakeSvgArtifacts). */
export type SvgArtifact = VectorArtifact | RasterArtifact;

/** An asset import: `import wxSun from './assets/wx_sun.png'` → name `wx_sun`, importPath as written. */
export interface AssetImport {
  name: string;
  importPath: string;
}

/** The sizes an app's text is drawn at in one font family. */
export interface FontUse {
  /** The family's name; '' is the built-in font. */
  family: string;
  /** The imported font file, source-relative; null for the built-in font or a family the firmware registers. */
  importPath: string | null;
  /** The sizes known at build time, ascending. */
  sizes: number[];
  /** Some text in the family takes a size the build can't know, so the sizes above are not all of them. */
  openSizes: boolean;
}

/** A `useEffect(fn, deps)` call. The deps are checked when the effect is compiled. */
export interface EffectRecord {
  functionNode: FunctionNode;
  dependencies: t.CallExpression['arguments'][number];
  node: t.CallExpression;
}

/** A PanResponder callback: an arrow or function expression, or a method of the config object. */
export type PanCallback = FunctionNode | t.ObjectMethod;

/** A `PanResponder.create({...})`, lowered onto the engine's responder queries and events. */
export interface PanResponderRecord {
  /** The JS name it is bound to. */
  name: string;
  /** Prefix of its gesture state (`<statePrefix>_granted`, …). */
  statePrefix: string;
  /** Prefix of its functions. */
  functionPrefix: string;
  /** The gesture's id, assigned when the responder is first wired to a node. */
  stateID: number;
  /** Should-set predicates, by engine query. */
  queries: Map<string, PanCallback>;
  /** Callbacks, by engine event. */
  events: Map<string, PanCallback>;
  /** The responder once lowered, so a second node that spreads it reuses it. */
  lowered: IrPanResponder | null;
  /** It was created in a useRef, so the JSX spreads `<name>.current.panHandlers`. */
  viaRefCurrent?: boolean;
}

/** How a component's body refers to the children it was given: a destructured local, or `props.children`. */
export interface ChildrenRef {
  kind: 'local' | 'props';
  name: string;
}

/** The children passed to an inlined component, emitted in the caller's scope wherever the body uses them. */
export interface ChildrenSlot {
  nodes: t.JSXElement['children'];
  scope: Scope;
  environment: Env;
  ref: ChildrenRef | null;
  /** Where the components the caller is inside are used: the children are the caller's nodes. */
  uses: SourcePosition[];
}

/** A function a handler, an effect or a timer declares or is passed, which it can store to be called later. */
export interface FunctionValue {
  /** What the app calls it, for errors. */
  name: string;
  node: FunctionNode;
  /** Where it was written, which its body reads. */
  environment: Env;
  state: StateTable;
}

/** The callbacks a store's values can name: every one put where it is read. */
export interface CallbackSet {
  /** The set this one became part of, once a callback was put in both their stores. */
  mergedInto?: CallbackSet;
  callbacks: StoredCallback[];
  /** What each call through it passes. */
  calls: IrExpr[][];
  /** The store, as the app writes it, for errors. */
  what: string;
}

/** A callback stored to be called later, compiled as a function of its own. */
export interface StoredCallback {
  /** Its function's name. */
  name: string;
  /** What the app calls it. */
  display: string;
  set: CallbackSet;
  /** The locals its body reads its parameters through, in order. */
  values: string[];
  /** The names the app gives its parameters. */
  valueNames: string[];
  /** Its body, once lowered. */
  callback: IrCallback | null;
}

/** A class field that holds a Map of callback arrays: one list for each key the app uses. */
export interface CallbackMap {
  /** The field, as the app writes it. */
  what: string;
  /** The name its slots are kept under. */
  key: string;
  set: CallbackSet;
  lists: Map<string | number | boolean, ListState>;
  initialAt?: SourcePosition;
}

/** The app's stored callbacks, and where they are kept. */
export interface StoredCallbacks {
  /** Each callback, by its function, then the component instance it was written in. */
  byFunction: Map<
    t.Node,
    Map<string, {standIns: unknown[]; callback: StoredCallback}[]>
  >;
  /** Every callback, in the order they were first stored. */
  all: StoredCallback[];
  /** The function each callback was written as. */
  functions: Map<StoredCallback, FunctionValue>;
  /** The Map fields, by the name each is read through. */
  maps: Map<string, CallbackMap>;
}

/** A callback prop: the caller's function, compiled in the caller's env and state. */
export interface FunctionProp {
  node: FunctionNode;
  environment: Env;
  state: StateTable;
}

/**
 * A branch a state-driven conditional builds and destroys. What the components in it own starts again each time it
 * is built, as a component React mounts does.
 */
export interface MountScope {
  /** The branch it sits in, or null outside any. */
  parent: MountScope | null;
  states: StateRecord[];
  refs: RefRecord[];
  animations: AnimRecord[];
}

/**
 * The expression environment: everything a JS expression can refer to while it is lowered. The App's
 * env is built once per compile; an inlined component, a list row, a handler, and an effect each extend it
 * with their own bindings.
 */
export interface Env {
  /** State in reach, by JS name. */
  state: Map<string, StateRecord>;
  /** Runtime bindings: handler locals, dynamic props, list rows. */
  locals: Map<string, Local>;
  /** Compile-time constants. */
  constants: Scope;
  /** The module's own constants, which an inlined component closes over instead of its caller's. */
  moduleConstants: Scope;
  animations: Map<string, AnimRecord>;
  refs: Map<string, RefRecord>;
  pans: Map<string, PanResponderRecord>;
  /** useCallback handlers, by name. */
  callbacks: Map<string, FunctionNode>;
  /** Plain helper functions a handler can inline, by name. */
  helpers: Map<string, FunctionNode>;
  /** Imported images: asset name → source-relative path. */
  imageNames: Map<string, string>;
  /** Imported fonts: family name → source-relative path. */
  fontFamilies: Map<string, string>;
  /** <Svg source> imports, by local name. */
  svgImports: Map<string, AssetImport>;
  svgArtifacts: Record<string, SvgArtifact>;
  caps: Caps;
  /** The slots the typing pass widens, and what each holds; empty until lowering is over. */
  wide: SlotWidths;
  /** Collects every value stored into an int slot, from which the typing pass infers the slots to widen. */
  stores: IrSlotStore[];
  /** `Date` / `performance` calls that name the app's own binding rather than the engine clock. */
  shadowedClock: WeakSet<t.Node>;
  /** Children passed to the component being inlined. */
  children?: ChildrenSlot | null;
  /** Inside a list row, whose conditionals build every branch and toggle it. */
  inListRow?: boolean;
  /** Whether what is being emitted is mounted: the conditions it is built under, and its list row being in use. */
  mounted?: IrExpr | null;
  /** The branch what is being emitted is built with, when a state-driven conditional builds it. */
  scope?: MountScope | null;
  /** The branch the component being emitted is built with, which its timers stop with. */
  owner?: MountScope | null;
  /** Lowering a handler, an effect or a timer, which runs apart from the render. */
  outsideRender?: boolean;
  /** Working out a value render reads, as statements, so still in render. */
  workedInRender?: boolean;
  /** Callback props of the component being inlined. */
  functionProps?: Map<string, FunctionProp>;
  /** The names the component being inlined was given, as props or from a context: what each is, for errors. */
  passed?: Map<string, string>;
  /**
   * Objects the component builds in render that hold a function, by name, as written, with what the name and each
   * name the object reads are bound to: a provider reads them where those are still bound the same.
   */
  heldObjects?: Map<
    string,
    {node: t.ObjectExpression; bound: unknown; reads: Map<string, unknown[]>}
  >;
  /** Namespaces the handlers an inlined component instance emits. */
  callbackPrefix?: string;
  /** The handler's event parameter, whose touch fields read EREventData. */
  event?: string | null;
  /** The handler is an onLayout handler, so its event carries the layout rect. */
  layout?: boolean;
  /** The handler is an onScroll or onMomentumScrollEnd handler, so its event carries the scroll offset and no touch. */
  scroll?: boolean;
  /** The handler is a press handler, so its event carries where on the node the press is. */
  press?: boolean;
  /** A PanResponder callback's gestureState parameter, and the responder it belongs to. */
  gesture?: string | null;
  pan?: PanResponderRecord | null;
  /** Whether whole-number math is worked out in 64 bits, for a 64-bit slot: asked once the slot's width is known. */
  math64?: () => boolean;
  /** Handler locals bound to an Animated composition, which `.start()` / `.stop()` compile. */
  animationLocals?: Map<string, t.Expression>;
  /** Constant arrays read by a runtime index, each kept as a list whose rows never change. */
  constantLists?: Map<unknown[], ListState>;
  /** Lists filtered or sorted in render, by the call that makes them, then the component instance and the list it starts from. */
  derivedLists?: Map<t.Node, Map<string, ListState>>;
  /** Helpers being inlined, so a recursive one is refused. */
  inlining?: ReadonlySet<string>;
  /** Values memos and helpers loop for in render, by the call, then the component instance and its arguments. */
  workedValues?: Map<t.Node, Map<string, ScalarState>>;
  /** Where the statement being lowered works out a value a helper loops for. */
  before?: ValueSink;
  /** Lists a handler, effect, or timer splits a string into, by the `const` that names them, then the component instance. */
  splitLists?: Map<t.Node, Map<string, ListState>>;
  /** The module's contexts. */
  contexts?: Contexts;
  /** The nearest provider of each context around what is being lowered. */
  providers?: Map<string, Provider>;
  /** The native modules the app declares, by the const each is bound to. */
  nativeModules?: Map<string, NativeModule>;
  /** In a handler, effect or timer: the environment it was lowered from, which an alert's dialog is built in. */
  alertBase?: Env;
  /** The slots of the class instances' fields, which every component reaches. */
  fields?: StateTable;
  /** Replaces a component's uses of the class instances its props and contexts hold. */
  resolveInstances?: ResolveInstances;
  /** The functions a handler, an effect or a timer declares or is passed, by name. */
  functions?: Map<string, FunctionValue>;
  /** The app's stored callbacks. */
  storedCallbacks?: StoredCallbacks;
}

/**
 * What the statement compiler carries through one body — a handler, an effect, a timer, or animation callback —
 * and reports back to the caller that wraps it in a function.
 */
export interface StatementContext {
  /** A statement set state, so the body ends with the update. */
  stateChanged: boolean;
  output: Out;
  /** The body's own top-level statements, which a tail `return` and hoisted locals are measured against. */
  bodyList?: t.Statement[];
  /** The statements of the helper being inlined, whose tail `return` needs no jump. */
  helperList?: t.Statement[];
  /** An early `return` was lowered, so the body or helper is a block it leaves, or an effect's function of its own. */
  usedReturn?: boolean;
  /** The body is a dep-driven effect. */
  dependencyDriven?: boolean;
  /** The body works out a value: each `return` gives it, as these statements. */
  returnsValue?: (argument: t.Expression, environment: Env) => IrStmt[];
  /** The loops around the statements being lowered, innermost last: the lists each visits or is bounded by. */
  loops?: ListState[][];
  /** The body's locals become slots named `<prefix><name>`, declared into `declarations`: its cleanup
   *  closure outlives the call. */
  hoist?: {prefix: string; declarations: IrStaticDecl[]};
  /** Compiles a dep-driven effect's `return () => …` into its companion cleanup function; `armed` is the flag
   *  that says the last run reached it. */
  cleanup?: {
    armed: string;
    emit: (functionNode: FunctionNode, environment: Env) => void;
  };
}
