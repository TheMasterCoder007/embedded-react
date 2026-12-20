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
 - Stored callbacks
 *
 * A function a handler, an effect or a timer stores to be called later: in a class field, an array of them, or a
 * Map of arrays keyed by constants. Each becomes a function of its own, and a value that names one is its place
 * among the callbacks its store can hold, so the worst a call can reach is known at build time.
 ---------------------------------------------------------------------------------------------------------------------*/

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {aotError} from './diagnostics.mts';
import {fieldDisplay} from './field-names.mts';
import {withAlertBase} from './alerts.mts';
import {whenTyped} from './check.mts';
import {isFn} from './collect.mts';
import {
  assumeType,
  listValueOf,
  lowerExpr,
  lowerSource,
  typeSource,
} from './expressions.mts';
import {BOOL, FLOAT, FUNCTION, INT, STRING} from './ir/types.mts';
import {evalStatic, foldScope} from './static-eval.mts';
import {holdLater, shapeOf, walkedEntries, walkedKind} from './typing.mts';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {CallbackField} from './classes.mts';
import type {IrExpr} from './ir/expressions.mts';
import type {IrSource} from './ir/source.mts';
import type {IrType} from './ir/types.mts';
import type {IrStmt} from './ir/statements.mts';
import type {Out} from './out.mts';
import type {Shape} from './typing.mts';
import type {
  CallbackMap,
  CallbackSet,
  Caps,
  Env,
  FunctionValue,
  ItemStruct,
  ListState,
  Local,
  ScalarState,
  SlotValue,
  StateRecord,
  StateTable,
  StatementContext,
  StoredCallback,
  StoredCallbacks,
} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** lowerBody, which this file can't import without a cycle. */
type LowerBody = (
  statements: t.Statement[],
  environment: Env,
  state: StateTable,
  context: StatementContext,
) => IrStmt[];

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** How a callback store is used, for the errors that refuse anything else. */
const STORE_HINT =
  'a field that starts as [] or new Map() holds callbacks to call later. A [] field holds values only when the ' +
  'compiler can tell what each item added is: add a literal, a state or a constant, or start the field with an item.';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A field's name as the app writes it.
 *
 * @param key  The name it is kept under.
 *
 * @returns `bus.listeners`.
 */
const displayOf = fieldDisplay;

/**
 * The set a store's callbacks are in now, after any merges.
 *
 * @param set  The set the store was made with.
 *
 * @returns The set.
 */
export function setOf(set: CallbackSet): CallbackSet {
  let root = set;
  while (root.mergedInto) root = root.mergedInto;
  return root;
}

/**
 * Makes two stores share one set, as a callback put in both must be the same value in each.
 *
 * @param first  One store's set.
 * @param second  The other's.
 *
 * @returns The set they share.
 */
function mergeSets(first: CallbackSet, second: CallbackSet): CallbackSet {
  const kept = setOf(first);
  const merged = setOf(second);
  if (kept === merged) return kept;
  checkCalls(kept, merged.calls);
  kept.callbacks.push(...merged.callbacks);
  kept.calls.push(...merged.calls);
  merged.callbacks = [];
  merged.calls = [];
  merged.mergedInto = kept;
  return kept;
}

/**
 * The fields of a list that holds callbacks: one plain value.
 *
 * @param set  The callbacks it can hold.
 *
 * @returns The fields.
 */
const callbackStruct = (set: CallbackSet): ItemStruct => ({
  plain: true,
  fields: [{key: '', path: [], kind: 'int', callbacks: set}],
});

/**
 * The callbacks a list or a field holds, when it is a callback store.
 *
 * @param record  The list or the field.
 *
 * @returns Its set, or null for a list or a state of values.
 */
export function callbacksOf(
  record: StateRecord | undefined | null,
): CallbackSet | null {
  if (!record) return null;
  const set =
    record.kind === 'list'
      ? record.struct.plain && record.struct.fields[0]?.callbacks
      : record.callbacks;
  return set ? setOf(set) : null;
}

/**
 * A table for an app's stored callbacks.
 *
 * @returns The table, empty.
 */
export const newStoredCallbacks = (): StoredCallbacks => ({
  byFunction: new Map(),
  all: [],
  functions: new Map(),
  maps: new Map(),
});

/**
 * Binds the fields that hold callbacks: an array as a list of them, one that starts as null as a slot, and a Map
 * as a list for each key the app goes on to use.
 *
 * @param stores  The fields, as lowerClasses left them.
 * @param fields  The fields' slots, which take the lists and slots.
 * @param caps  The compile's caps.
 * @param stored  The app's stored callbacks, which take the Maps.
 */
export function bindCallbackFields(
  stores: CallbackField[],
  fields: StateTable,
  caps: Caps,
  stored: StoredCallbacks,
): void {
  for (const {key, kind, node} of stores) {
    const what = displayOf(key);
    const set = newSet(what);
    const initialAt = node.loc?.start;
    if (kind === 'map') {
      stored.maps.set(key, {what, key, set, lists: new Map(), initialAt});
      continue;
    }
    const record: StateRecord =
      kind === 'array'
        ? {
            kind: 'list',
            name: what,
            slotName: key,
            setter: `${key}=`,
            struct: callbackStruct(set),
            items: [],
            capacity: caps.listCap,
            field: true,
            initialAt,
          }
        : {
            kind: 'scalar',
            name: what,
            slotName: key,
            setter: `${key}=`,
            slotKind: 'int',
            isBoolean: false,
            initial: 0,
            host: false,
            field: true,
            callbacks: set,
            initialAt,
          };
    fields.byName.set(key, record);
    fields.bySetter.set(record.setter!, record);
  }
}

/**
 * The lists the app's Map fields keep, one for each key it used.
 *
 * @param stored  The app's stored callbacks.
 *
 * @returns The lists.
 */
export const mapLists = (stored: StoredCallbacks): ListState[] =>
  [...stored.maps.values()].flatMap(map => [...map.lists.values()]);

/**
 * An expression with the wrappers that leave its value alone taken off.
 *
 * @param node  The expression.
 *
 * @returns The expression inside.
 */
function unwrapped(node: t.Node): t.Node {
  let inner = node;
  while (
    inner.type === 'ParenthesizedExpression' ||
    inner.type === 'TSNonNullExpression' ||
    inner.type === 'TSAsExpression'
  ) {
    inner = inner.expression;
  }
  return inner;
}

/**
 * The Map field a call is a method of, and the method: `listeners.get(event)`.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The Map, the method's name and the arguments, or null.
 */
export function mapCallOf(
  node: t.Node,
  environment: Env,
): {
  map: CallbackMap;
  method: string;
  callArguments: t.CallExpression['arguments'];
} | null {
  const call = unwrapped(node);
  if (
    (call.type !== 'CallExpression' &&
      call.type !== 'OptionalCallExpression') ||
    (call.callee.type !== 'MemberExpression' &&
      call.callee.type !== 'OptionalMemberExpression') ||
    call.callee.computed ||
    call.callee.property.type !== 'Identifier'
  ) {
    return null;
  }
  const object = unwrapped(call.callee.object);
  const map =
    object.type === 'Identifier'
      ? environment.storedCallbacks?.maps.get(object.name)
      : undefined;
  return map
    ? {
        map,
        method: call.callee.property.name,
        callArguments: call.arguments,
      }
    : null;
}

/**
 * The list a Map field keeps for a key, made the first time the key is used.
 *
 * @param map  The Map.
 * @param keyNode  The key.
 * @param environment  The expression environment.
 *
 * @returns The list.
 */
function mapListOf(
  map: CallbackMap,
  keyNode: t.Node,
  environment: Env,
): ListState {
  let key: unknown;
  try {
    key = evalStatic(
      keyNode,
      foldScope(environment, environment.constants ?? {}),
      'strict',
    );
  } catch {
    key = undefined;
  }
  if (
    typeof key !== 'string' &&
    typeof key !== 'number' &&
    typeof key !== 'boolean'
  ) {
    const error = aotError(
      `AOT: a key of "${map.what}" isn't known at build time`,
      'a Map of callbacks keeps a fixed list for each key, so each key is a constant where the method is ' +
        'called: an enum member, a string or a number.',
    );
    error.aotLoc = keyNode.loc?.start;
    throw error;
  }
  let list = map.lists.get(key);
  if (!list) {
    list = {
      kind: 'list',
      name: `${map.what}.get(${JSON.stringify(key)})`,
      slotName: `${map.key}[${JSON.stringify(key)}]`,
      setter: undefined,
      struct: callbackStruct(map.set),
      items: [],
      capacity: environment.caps.listCap,
      field: true,
      initialAt: map.initialAt,
    };
    map.lists.set(key, list);
  }
  return list;
}

/**
 * The callback list a Map read names: `listeners.get(event)`, alone or with `|| []` or `?? []` after it. Every
 * key has a list, empty until something is put in it.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The list, or null.
 */
export function mapReadOf(node: t.Node, environment: Env): ListState | null {
  if (!environment.storedCallbacks?.maps.size) return null;
  const read = unwrapped(node);
  if (
    read.type === 'LogicalExpression' &&
    (read.operator === '||' || read.operator === '??') &&
    read.right.type === 'ArrayExpression' &&
    !read.right.elements.length
  ) {
    return mapReadOf(read.left, environment);
  }
  const call = mapCallOf(read, environment);
  if (call?.method !== 'get' || call.callArguments.length !== 1) return null;
  return mapListOf(call.map, call.callArguments[0], environment);
}

/**
 * The callback list an expression names: an array field, a name bound to one, or a Map field's list for a key.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The list, or null.
 */
export function callbackListOf(
  node: t.Node,
  environment: Env,
): ListState | null {
  const named = unwrapped(node);
  const list =
    mapReadOf(named, environment) ??
    (named.type === 'Identifier' ? listValueOf(named, environment) : null);
  return callbacksOf(list) ? list : null;
}

/**
 * The field that holds one callback an expression names.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The field's slot, or null.
 */
export function callbackFieldOf(
  node: t.Node,
  environment: Env,
): ScalarState | null {
  const named = unwrapped(node);
  if (named.type !== 'Identifier' || environment.locals.has(named.name)) {
    return null;
  }
  const record = environment.state.get(named.name);
  return record?.kind === 'scalar' && record.callbacks ? record : null;
}

/**
 * The function an expression is, where the compiler can tell: one written in place, or a name bound to one.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param state  The component's state table, for a function written in place.
 *
 * @returns The function, or null.
 */
export function functionValueOf(
  node: t.Node,
  environment: Env,
  state?: StateTable,
): FunctionValue | null {
  const value = unwrapped(node);
  if (value.type === 'Identifier') {
    return environment.locals.has(value.name)
      ? null
      : (environment.functions?.get(value.name) ?? null);
  }
  if (isFn(value) && state) {
    return {name: 'a function', node: value, environment, state};
  }
  return null;
}

/**
 * Adds the names a pattern binds.
 *
 * @param pattern  The pattern.
 * @param names  Takes the names.
 */
function bindPattern(
  pattern: t.Node | null | undefined,
  names: Set<string>,
): void {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      names.add(pattern.name);
      break;
    case 'ObjectPattern':
      pattern.properties.forEach(property =>
        bindPattern(
          property.type === 'RestElement' ? property.argument : property.value,
          names,
        ),
      );
      break;
    case 'ArrayPattern':
      pattern.elements.forEach(element => bindPattern(element, names));
      break;
    case 'AssignmentPattern':
      bindPattern(pattern.left, names);
      break;
    case 'RestElement':
      bindPattern(pattern.argument, names);
      break;
    default:
      break;
  }
}

/**
 * Every `var` a function's body declares, wherever it is written. The functions inside it keep their own.
 *
 * @param node  The node to search.
 * @param names  Takes the names.
 */
function hoistedIn(node: unknown, names: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach(each => hoistedIn(each, names));
    return;
  }
  const astNode = node as t.Node;
  if (typeof astNode.type !== 'string' || isFn(astNode)) return;
  if (astNode.type === 'VariableDeclaration' && astNode.kind === 'var') {
    astNode.declarations.forEach(declarator =>
      bindPattern(declarator.id, names),
    );
  }
  for (const [key, child] of Object.entries(astNode)) {
    if (key !== 'loc' && key !== 'extra') hoistedIn(child, names);
  }
}

/**
 * The names a block's own statements declare: `let`, `const`, a function and a class. A block inside it keeps
 * its own.
 *
 * @param statements  The block's statements, or a loop's declaration.
 * @param names  Takes the names.
 */
function blockDeclared(
  statements: (t.Node | null | undefined)[],
  names: Set<string>,
): void {
  for (const statement of statements) {
    if (!statement) continue;
    if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
      statement.declarations.forEach(declarator =>
        bindPattern(declarator.id, names),
      );
    } else if (
      statement.type === 'FunctionDeclaration' ||
      statement.type === 'ClassDeclaration'
    ) {
      bindPattern(statement.id, names);
    }
  }
}

/**
 * Every name a function reads from outside itself: identifiers that are values, not keys or member names, and
 * that no function or block around the read declares.
 *
 * @param node  The node to search.
 * @param bound  The names declared around it.
 * @param found  Takes each name with where it is first read.
 */
function readsIn(
  node: unknown,
  bound: ReadonlySet<string>,
  found: Map<string, t.Node>,
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach(each => readsIn(each, bound, found));
    return;
  }
  const astNode = node as t.Node;
  if (typeof astNode.type !== 'string') return;
  if (astNode.type === 'Identifier') {
    if (!bound.has(astNode.name) && !found.has(astNode.name)) {
      found.set(astNode.name, astNode);
    }
    return;
  }

  // A function, a block, a loop, a switch and a catch each hide the names they declare, inside them only.
  let inside: ReadonlySet<string> = bound;
  const declared = new Set(bound);
  if (isFn(astNode)) {
    astNode.params.forEach(parameter => bindPattern(parameter, declared));
    hoistedIn(astNode.body, declared);
    inside = declared;
  } else if (
    astNode.type === 'BlockStatement' ||
    astNode.type === 'StaticBlock'
  ) {
    blockDeclared(astNode.body, declared);
    inside = declared;
  } else if (astNode.type === 'SwitchStatement') {
    blockDeclared(
      astNode.cases.flatMap(switchCase => switchCase.consequent),
      declared,
    );
    inside = declared;
  } else if (astNode.type === 'ForStatement') {
    blockDeclared([astNode.init], declared);
    inside = declared;
  } else if (
    astNode.type === 'ForInStatement' ||
    astNode.type === 'ForOfStatement'
  ) {
    blockDeclared([astNode.left], declared);
    inside = declared;
  } else if (astNode.type === 'CatchClause') {
    bindPattern(astNode.param, declared);
    inside = declared;
  }

  for (const [key, child] of Object.entries(astNode)) {
    if (key === 'loc' || key === 'extra') continue;
    const isMemberName =
      key === 'property' &&
      (astNode.type === 'MemberExpression' ||
        astNode.type === 'OptionalMemberExpression') &&
      !astNode.computed;
    const isKey =
      key === 'key' && astNode.type === 'ObjectProperty' && !astNode.computed;
    if (!isMemberName && !isKey) readsIn(child, inside, found);
  }
}

/**
 * What a local holds that is gone once the function it was written in ends, if anything.
 *
 * @param local  The local.
 *
 * @returns What it is, for the refusal, or null for one a callback can read later.
 */
function goneWith(local: Local): string | null {
  if (local.list) return "a list row's item";
  if (!local.expression) return 'a local of the function it is written in';
  // A prop, a memo or a helper's argument stands for an expression, which is read where the callback runs.
  const seen = new Set<object>();
  const walk = (value: unknown): string | null => {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const each of value) {
        const found = walk(each);
        if (found) return found;
      }
      return null;
    }
    // A state or a list is read as it is when the callback runs.
    if ('slotName' in value) return null;
    switch (walkedKind(value)) {
      case 'event':
      case 'gesture':
      case 'layout':
        return "the handler's event";
      case 'itemField':
      case 'itemPresent':
        return "a list row's item";
      case 'local': {
        const read = (value as {local: Local}).local;
        return read.expression ? walk(read.expression) : goneWith(read);
      }
      default:
        break;
    }
    for (const [, child] of walkedEntries(value)) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  };
  const held = walk(local.expression);
  return held && `a value worked out from ${held}`;
}

/**
 * Refuses a callback that reads something gone by the time it is called: a local of the handler, effect or timer
 * it was written in, that one's event, or a list row's item.
 *
 * @param value  The function.
 *
 * @returns The props, helper arguments and constants it reads, which tell two uses of one function apart.
 */
function checkCaptures({name, node, environment}: FunctionValue): unknown[] {
  const reads = new Map<string, t.Node>();
  readsIn(node, new Set(), reads);
  const standIns: unknown[] = [];
  for (const [read, at] of reads) {
    const local = environment.locals.get(read);
    const what = local
      ? goneWith(local)
      : read === environment.event || read === environment.gesture
        ? "the handler's event"
        : environment.functions?.has(read)
          ? 'another function written beside it'
          : null;
    if (!what) {
      // A helper's argument reaches it as a local that stands for an expression, or as a constant.
      if (local) {
        standIns.push(local);
      } else if (environment.constants && read in environment.constants) {
        standIns.push(environment.constants[read]);
      }
      continue;
    }
    const error = aotError(
      `AOT: callback "${name}" captures "${read}", ${what}`,
      'a stored callback is called after the function it was written in has ended, so it can read state, refs, ' +
        'props and constants, and call setters. Keep the value it needs in a useState or a useRef, or pass it ' +
        'when the callback is called.',
    );
    error.aotLoc = at.loc?.start;
    throw error;
  }
  return standIns;
}

/**
 * The stored callback a function is, made the first time it is stored. A function stored again, or in another
 * store, is the same callback.
 *
 * @param value  The function.
 * @param set  The callbacks of the store it goes in, or is compared with.
 * @param environment  The expression environment.
 *
 * @returns The callback.
 */
function storedCallbackOf(
  value: FunctionValue,
  set: CallbackSet,
  environment: Env,
): StoredCallback {
  const stored = environment.storedCallbacks;
  if (!stored) {
    throw new Error('AOT internal: no table for stored callbacks');
  }
  const instance = value.environment.callbackPrefix ?? '';
  // The same function written once is one callback, unless a helper called twice gave it other arguments to read.
  const standIns = checkCaptures(value);
  const variants = stored.byFunction.get(value.node)?.get(instance) ?? [];
  const known = variants.find(
    variant =>
      variant.standIns.length === standIns.length &&
      variant.standIns.every((local, index) => local === standIns[index]),
  );
  if (known) {
    mergeSets(set, known.callback.set);
    return known.callback;
  }
  if (value.node.generator) {
    throw aotError(
      `AOT: callback "${value.name}" is a generator`,
      'a stored callback runs to its end when it is called. Write a plain function.',
    );
  }
  const callback = unwalked<StoredCallback>(
    {
      name: `callback_${stored.all.length}`,
      display: value.name,
      values: [],
      valueNames: [],
    },
    {set, callback: null},
  );
  setOf(set).callbacks.push(callback);
  stored.all.push(callback);
  stored.functions.set(callback, value);
  if (!stored.byFunction.has(value.node)) {
    stored.byFunction.set(value.node, new Map());
  }
  stored.byFunction
    .get(value.node)!
    .set(instance, [...variants, {standIns, callback}]);
  return callback;
}

/** No callback, as a value of a store. */
const noCallback = (store: CallbackSet): IrExpr => ({
  kind: 'callback',
  callback: null,
  store,
  type: FUNCTION,
});

/**
 * Whether an expression is null or undefined as written.
 *
 * @param node  The expression.
 *
 * @returns Whether it is.
 */
const isEmpty = (node: t.Node): boolean => {
  const value = unwrapped(node);
  return (
    value.type === 'NullLiteral' ||
    (value.type === 'Identifier' && value.name === 'undefined')
  );
};

/**
 * A callback read from where one is kept: a callback list's item, or a field that holds one.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The read and the callbacks it can name, or null.
 */
function storedRead(
  node: t.Node,
  environment: Env,
): {value: IrExpr; set: CallbackSet} | null {
  const read = unwrapped(node);
  const field = callbackFieldOf(read, environment);
  if (field) {
    return {
      value: {kind: 'state', state: field, type: FUNCTION},
      set: setOf(field.callbacks!),
    };
  }
  let list: ListState | null | undefined = null;
  if (read.type === 'Identifier') {
    list = environment.locals.get(read.name)?.list;
  } else if (
    (read.type === 'MemberExpression' ||
      read.type === 'OptionalMemberExpression') &&
    read.computed
  ) {
    list = callbackListOf(read.object, environment);
  }
  const set = callbacksOf(list);
  if (!set) return null;
  const value = lowerExpr(read, environment);
  return value.type.kind === 'function' ? {value, set} : null;
}

/**
 * A value for a callback store: a function, a callback read from another store, or with `allowNone`, null.
 *
 * @param node  The value.
 * @param set  The store's callbacks.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param what  The store, for errors.
 * @param allowNone  null and undefined are no callback.
 *
 * @returns The value.
 */
export function callbackValue(
  node: t.Node,
  set: CallbackSet,
  environment: Env,
  state: StateTable,
  what: string,
  allowNone = false,
): IrExpr {
  if (allowNone && isEmpty(node)) return noCallback(setOf(set));
  const value = functionValueOf(node, environment, state);
  if (value) {
    return {
      kind: 'callback',
      callback: storedCallbackOf(value, set, environment),
      store: setOf(set),
      type: FUNCTION,
    };
  }
  const read = storedRead(node, environment);
  if (read) {
    mergeSets(set, read.set);
    return read.value;
  }
  const error = aotError(
    `AOT: "${what}" holds callbacks, and this isn't one the compiler can follow`,
    'store a function written in the handler, effect or timer, or one passed straight to the method that ' +
      `stores it. ${STORE_HINT}`,
  );
  error.aotLoc = node.loc?.start;
  throw error;
}

/**
 * `a === b` where a side is a function or a stored callback: whether they are the same callback.
 *
 * @param node  The comparison.
 * @param environment  The expression environment.
 *
 * @returns The comparison, or null when neither side is a callback.
 */
export function callbackComparison(
  node: t.BinaryExpression,
  environment: Env,
): IrExpr | null {
  if (!['===', '!==', '==', '!='].includes(node.operator)) return null;
  if (!environment.storedCallbacks) return null;
  const operator = node.operator.startsWith('!') ? '!=' : '==';
  const sides = [node.left, node.right].map(side => ({
    node: side,
    read: storedRead(side, environment),
    value: functionValueOf(side, environment),
  }));
  const stored = sides.find(side => side.read);
  if (!stored && !sides.some(side => side.value)) return null;
  if (!stored) {
    throw aotError(
      'AOT: two functions are compared where neither is a stored callback',
      'compare a function with a callback read from where it is kept: handlers[i] === handler.',
    );
  }
  const other = sides.find(side => side !== stored)!;
  const {set} = stored.read!;
  let right: IrExpr;
  if (other.read) {
    mergeSets(set, other.read.set);
    right = other.read.value;
  } else if (other.value) {
    right = {
      kind: 'callback',
      callback: storedCallbackOf(other.value, set, environment),
      store: setOf(set),
      type: FUNCTION,
    };
  } else if (isEmpty(other.node)) {
    right = noCallback(setOf(set));
  } else {
    throw aotError(
      'AOT: a stored callback is compared with a value that is not one',
      'compare it with a function, another stored callback, or null.',
    );
  }
  return {
    kind: 'compare',
    operator,
    left: stored.read!.value,
    right,
    type: BOOL,
  };
}

/**
 * Checks that calls through a set pass the same number and kinds of values as the calls already seen.
 *
 * @param set  The set.
 * @param calls  The calls to check.
 */
function checkCalls(set: CallbackSet, calls: IrExpr[][]): void {
  const [first] = set.calls;
  if (!first) return;
  for (const call of calls) {
    const shapes = (values: IrExpr[]): string =>
      values.map(value => shapeOf(value)).join(', ') || 'nothing';
    if (shapes(call) !== shapes(first)) {
      throw aotError(
        `AOT: the callbacks of "${set.what}" are called with (${shapes(call)}) here and (${shapes(first)}) elsewhere`,
        'every call through a store passes the same number and kinds of values, as its callbacks are compiled ' +
          'once for all of them.',
      );
    }
  }
}

/**
 * What a callback's parameter holds: the widest of what the calls pass.
 *
 * @param set  The callbacks' set.
 * @param position  The parameter's place.
 *
 * @returns What it holds.
 */
export function parameterOf(set: CallbackSet, position: number): SlotValue {
  const root = setOf(set) as CallbackSet & {parameters?: SlotValue[]};
  root.parameters ??= [];
  const known = root.parameters[position];
  if (known) return known;
  const passed = root.calls
    .map(call => call[position])
    .filter(value => value && walkedKind(value) !== undefined);
  const type = joinedParameter(
    root,
    passed.map(value => value.type),
  );
  const held: SlotValue =
    type === BOOL
      ? {slotKind: 'int', isBoolean: true}
      : {slotKind: type.kind as 'string' | 'float' | 'int'};
  root.parameters[position] = held;
  return held;
}

/**
 * An object with fields a walk over the lowered code does not go into: a set and a callback are named where a
 * callback is stored or called, and what they hold is lowered elsewhere.
 *
 * @param shown  The fields a walk reads.
 * @param kept  The fields it skips.
 *
 * @returns The object.
 */
function unwalked<Whole extends object>(
  shown: Partial<Whole>,
  kept: Partial<Whole>,
): Whole {
  for (const [key, value] of Object.entries(kept)) {
    Object.defineProperty(shown, key, {
      value,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  }
  return shown as Whole;
}

/**
 * A new, empty callback set.
 *
 * @param what  What the app calls its store.
 *
 * @returns The set.
 */
const newSet = (what: string): CallbackSet =>
  unwalked<CallbackSet & {parameters?: SlotValue[]}>(
    {what},
    {callbacks: [], calls: [], mergedInto: undefined, parameters: undefined},
  );

/** What each value passed to a stored callback was lowered from. */
const argumentSources = new WeakMap<IrExpr, IrSource>();

/**
 * The type one parameter of a set's callbacks has, from what every call passes for it.
 *
 * @param set  The set.
 * @param types  What each call passes.
 *
 * @returns The type: a string, a float, a boolean or an int.
 */
function joinedParameter(set: CallbackSet, types: IrType[]): IrType {
  const kinds = new Set(types.map(type => type.kind));
  if (kinds.has('function') || kinds.has('struct') || kinds.has('node')) {
    throw aotError(
      `AOT: the callbacks of "${set.what}" are passed a value that is not a number, a boolean or a string`,
      'pass the value itself, such as an id, in place of a list item, a node or a function.',
    );
  }
  if (kinds.has('int64')) {
    throw aotError(
      `AOT: the callbacks of "${set.what}" are passed a 64-bit value (Date.now() / performance.now(), or a whole number past ±2^31)`,
      'reduce it to a small number first, such as `ms % 1000`, or keep it in a field the callbacks read.',
    );
  }
  return kinds.has('string')
    ? STRING
    : kinds.has('float')
      ? FLOAT
      : kinds.has('bool') && kinds.size === 1
        ? BOOL
        : INT;
}

/**
 * A call through a stored callback.
 *
 * @param target  The callback, as a value.
 * @param set  The callbacks it can name.
 * @param callArguments  What the call passes.
 * @param environment  The expression environment.
 *
 * @returns The statement.
 */
export function callStored(
  target: IrExpr,
  set: CallbackSet,
  callArguments: t.CallExpression['arguments'],
  environment: Env,
): IrStmt {
  const root = setOf(set);
  if (environment.workedInRender || !environment.outsideRender) {
    throw aotError(
      `AOT: a callback of "${root.what}" is called in render`,
      'a stored callback is called from a handler, an effect or a timer.',
    );
  }
  const values = callArguments.map(argument => {
    if (argument.type === 'SpreadElement') {
      throw aotError(
        'AOT: a stored callback is called with a spread',
        'pass each value by itself.',
      );
    }
    const {source, expression} = lowerSource(argument, environment);
    argumentSources.set(expression, source);
    return expression;
  });
  checkCalls(root, [values]);
  root.calls.push(values);
  const statement: IrStmt = {
    kind: 'callStored',
    target,
    set: root,
    callArguments: values,
  };
  // A call found after the callbacks' parameters were typed has to fit them.
  whenTyped(() => {
    values.forEach((value, position) => {
      const held = parameterOf(root, position);
      if (
        held.slotKind === 'int' &&
        !held.isBoolean &&
        value.type.kind !== 'int'
      ) {
        throw aotError(
          `AOT: the callbacks of "${root.what}" are passed a whole number in one call and another kind of number in the next`,
          'pass the same kind of number in every call: Math.round(x) makes a whole number.',
        );
      }
    });
  });
  return statement;
}

/**
 * The call of a stored callback a statement makes, if it is one: a callback list's item, or a field that holds
 * one, which `?.` calls only when it holds one.
 *
 * @param expression  The statement's expression.
 * @param environment  The expression environment.
 *
 * @returns The statements, or null.
 */
export function storedCallOf(
  expression: t.Expression,
  environment: Env,
): IrStmt[] | null {
  if (
    expression.type !== 'CallExpression' &&
    expression.type !== 'OptionalCallExpression'
  ) {
    return null;
  }
  if (!environment.storedCallbacks) return null;
  const callee = unwrapped(expression.callee);
  if (
    callee.type !== 'Identifier' &&
    !(callee.type === 'MemberExpression' && callee.computed)
  ) {
    return null;
  }
  const read = storedRead(callee, environment);
  if (!read) return null;
  const call = callStored(
    read.value,
    read.set,
    expression.arguments,
    environment,
  );
  if (expression.type !== 'OptionalCallExpression' || !expression.optional) {
    return [call];
  }
  return [
    {
      kind: 'if',
      test: {
        kind: 'compare',
        operator: '!=',
        left: read.value,
        right: noCallback(read.set),
        type: BOOL,
      },
      consequent: [call],
      alternate: null,
    },
  ];
}

/**
 * The refusal of a function used where the compiler keeps no value for it.
 *
 * @param name  The function's name.
 *
 * @returns The error.
 */
export const functionAsValue = (name: string): AotError =>
  aotError(
    `AOT: function "${name}" is used as a value`,
    'a function written in a handler, an effect or a timer can be stored in a class field that holds ' +
      'callbacks, passed to a method that stores it, or compared with a stored callback.',
  );

/**
 * Lowers each stored callback's body, as a function of its own entered with what the calls pass. A callback of a
 * store nothing calls through is never run, so it has no body.
 *
 * @param stored  The app's stored callbacks.
 * @param output  Everything emitted so far.
 * @param lowerBody  lowerBody.
 */
export function lowerStoredCallbacks(
  stored: StoredCallbacks,
  output: Out,
  lowerBody: LowerBody,
): void {
  // A body may store more callbacks and call through more stores, so go on until none is left.
  for (;;) {
    const next = stored.all.find(
      callback => !callback.callback && setOf(callback.set).calls.length,
    );
    if (!next) break;
    const set = setOf(next.set);
    const {name, node, environment, state} = stored.functions.get(next)!;
    const [passed] = set.calls;
    if (node.params.length > passed.length) {
      const error = aotError(
        `AOT: callback "${name}" takes ${node.params.length} values, but "${set.what}" calls its callbacks with ${passed.length}`,
        'a parameter nothing is passed for would be undefined. Take only what the call passes.',
      );
      error.aotLoc = node.loc?.start;
      throw error;
    }
    const locals = new Map(environment.locals);
    const states = new Map(environment.state);
    const constants = {...environment.constants};
    const functions = new Map(environment.functions);
    next.values = passed.map((_, position) => `${next.name}_value${position}`);
    next.valueNames = [];
    node.params.forEach((parameter, position) => {
      if (parameter.type !== 'Identifier') {
        const error = aotError(
          `AOT: callback "${name}" must take plain parameters`,
          'name each parameter: (value) => …. Destructuring and defaults are not supported.',
        );
        error.aotLoc = parameter.loc?.start;
        throw error;
      }
      const shape: Shape = shapeOf(passed[position]);
      const local = holdLater<Local>(
        {name: next.values[position]} as Local,
        shape,
        () => parameterOf(set, position),
      );
      // While slot widths are inferred, it is what the calls found so far pass.
      assumeType(local, () =>
        joinedParameter(
          set,
          set.calls.flatMap(call => {
            const source = argumentSources.get(call[position]);
            return source ? [typeSource(source, false).type] : [];
          }),
        ),
      );
      locals.set(parameter.name, local);
      states.delete(parameter.name);
      functions.delete(parameter.name);
      delete constants[parameter.name];
      next.valueNames.push(parameter.name);
    });
    const statements: t.Statement[] =
      node.body.type === 'BlockStatement'
        ? node.body.body
        : [{type: 'ExpressionStatement', expression: node.body} as t.Statement];
    const context: StatementContext = {stateChanged: false, output};
    // Marked as lowered before its body is, so a callback that stores itself is found once.
    next.callback = {body: [], updatesState: false};
    const body = lowerBody(
      statements,
      withAlertBase({
        ...environment,
        locals,
        state: states,
        constants,
        functions,
        event: null,
        gesture: null,
        before: undefined,
      }),
      state,
      context,
    );
    next.callback = {body, updatesState: context.stateChanged};
  }
  for (const callback of stored.all) {
    callback.callback ??= {body: [], updatesState: false};
  }
}
