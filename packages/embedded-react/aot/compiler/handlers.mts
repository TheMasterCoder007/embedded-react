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

import {parseColor, parsePath} from '../../src/embedded-react/svg-ops.mts';
import type {ColorInput} from '../../src/embedded-react/svg-ops.mts';
import {
  aotError,
  constantText,
  ENGINE_STRING_MAX,
  withLoc,
} from './diagnostics.mts';
import {FIELD_SEPARATOR, fieldDisplay, LET_FIELD} from './field-names.mts';
import type {AotError, SourcePosition} from './diagnostics.mts';
import {
  evalStatic,
  foldScope,
  hasBinding,
  RuntimeLeaf,
} from './static-eval.mts';
import {ALERT_CALL, raiseAlert, withAlertBase} from './alerts.mts';
import {
  BLUR_CALL,
  FOCUS_CALL,
  isFocusCall,
  lowerBlur,
  lowerFocus,
} from './focus-calls.mts';
import {KEYBOARD_DISMISS_CALL} from './keyboard-dismiss.mts';
import {fieldsUnder} from './list-items.mts';
import {
  lowerNativeCall,
  nativeCalleeOf,
  nativeEventOf,
  nativeRecordCallOf,
  recordTreeOf,
  valueCount,
} from './native-modules.mts';
import {itemCallback, listChainOf, orderStatements} from './list-order.mts';
import type {ItemCallback, ListChain} from './list-order.mts';
import {handlerSplitList, lowerSplitInto} from './list-split.mts';
import {
  boundObjectOf,
  constantFieldsOf,
  expandObjectDeclarator,
  isMadeName,
  lowerRecordSet,
  objectTreeOf,
} from './records.mts';
import type {ObjectBinding, RecordLowering} from './records.mts';
import {narrowOn, narrowed} from './tagged-records.mts';
import {
  calledFunctionOf,
  exits,
  helperEnvironment,
  hidesFunction,
  helperOf,
  statementsOf,
} from './helper-values.mts';
import type {CalledFunction} from './helper-values.mts';
import {lowerFor, lowerForOf, visitLocal} from './loops.mts';
import {rowItemOf} from './list-order.mts';
import {
  callbackFieldOf,
  callbackListOf,
  callbackValue,
  callbacksOf,
  mapCallOf,
  storedCallOf,
} from './stored-callbacks.mts';
import {listFieldChangeOf} from './list-fields.mts';
import {methodOf} from './classes.mts';
import {switchAsIf} from './switch-cases.mts';
import {isReturnSet, updaterStatements} from './updaters.mts';
import {
  actionChoice,
  actionEnvironment,
  prunedStatements,
} from './reducers.mts';
import {whenTyped} from './check.mts';
import {
  copyLocal,
  holdLater,
  localShape,
  setLater,
  settledOf,
  shapeOf,
  typedLater,
} from './typing.mts';
import {
  bareLocalOf,
  binarySource,
  stateRead,
  is64BitLocal,
  is64BitSlot,
  mix64Error,
  staticInt,
  isTime64,
  constDivisor,
  lowerSource,
  typeSource,
  slotValueOf,
  lowerExpr,
  lowerExprWide,
  lowerText,
  lowerLogText,
  buildsText,
  knownTest,
  eitherNullishOf,
  statePresenceOf,
  foundItemOf,
} from './expressions.mts';
import {nullishOf, splitFallback} from './nullable-states.mts';
import {isFn} from './collect.mts';
import {keepingStates, readingLatest} from './kept-states.mts';
import {
  isAnimatedCall,
  resolveAnim,
  animValues,
  lowerAnimateStart,
  stopWaitOwner,
} from './animations.mts';
import {
  svgNum,
  CAP_MAP,
  JOIN_MAP,
  arcTape,
  circleTape,
  rectTape,
  lineTape,
  checkedTapeNumber,
  dashEntries,
  checkVectorPaints,
  vectorPaintOf,
  DEFAULT_MITER_LIMIT,
} from './svg.mts';
import {
  isScrollToCall,
  lowerScrollTo,
  SCROLL_POSITION_FIELDS,
} from './scroll-to.mts';
import {armedFlag} from './ir/functions.mts';
import {types} from '@babel/core';
import type * as t from '@babel/types';
import type {Out} from './out.mts';
import type {IrExpr, NativeType} from './ir/expressions.mts';
import {
  BOOL,
  FUNCTION,
  INT,
  isConvertible64,
  isIntSlot,
  isTime,
  refType,
  STRING,
} from './ir/types.mts';
import type {IrDepEffect} from './ir/functions.mts';
import type {IrSource} from './ir/source.mts';
import type {WideSlot} from './ir/types.mts';
import type {IrStaticDecl} from './ir/functions.mts';
import type {
  IrCallback,
  IrItemValue,
  IrStmt,
  IrTimer,
  IrUpdateVector,
} from './ir/statements.mts';
import type {IrText} from './ir/text.mts';
import type {IrGeometry, IrTapeValue, IrVectorPaint} from './ir/vectors.mts';
import type {
  SlotKind,
  EffectRecord,
  Env,
  FunctionNode,
  ItemField,
  ItemStruct,
  ListState,
  Local,
  PanCallback,
  PanResponderRecord,
  RecordState,
  Reducer,
  RefRecord,
  ScalarState,
  SlotValue,
  StateRecord,
  StateTable,
  StatementContext,
  ValueSink,
  ValueRef,
} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The slot a native event's value of each type is read as: an Int64 converts like any number. */
const VALUE_SLOTS: Record<NativeType, SlotValue> = {
  int: {slotKind: 'int'},
  float: {slotKind: 'float'},
  bool: {slotKind: 'int', isBoolean: true},
  int64: {slotKind: 'i64', isLiteral: true},
  string: {slotKind: 'string'},
};

/** The constant 0, which a remainder by 0 or ±1 stores. */
const ZERO: IrExpr = {kind: 'number', value: 0, type: INT};

/** Keys an AST node keeps besides what it says: where it is, and its comments. */
const POSITION_KEYS = new Set([
  'loc',
  'start',
  'end',
  'range',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

/** Update locals made so far, which numbers the next one's name. */
let updateRows = 0;

/** Counts the native calls whose record is kept, to name its locals as no JS binding can be named. */
let keptRecords = 0;

/** Each updateVector shape key and the numbers its array takes, for errors. */
const UPDATE_VECTOR_ARGUMENTS: Record<string, string> = {
  arc: '[cx, cy, r, startAngle, endAngle]',
  circle: '[cx, cy, r]',
  rect: '[x, y, width, height] or [x, y, width, height, rx, ry]',
  line: '[x1, y1, x2, y2]',
};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Whether a value is left out of an item: null or undefined.
 *
 * @param node  The value.
 *
 * @returns Whether it is.
 */
const leavesOut = (node: t.Node): boolean =>
  node.type === 'NullLiteral' ||
  (node.type === 'Identifier' && node.name === 'undefined');

/**
 * Whether two expressions are written the same, wherever they are.
 *
 * @param first  One.
 * @param second  The other.
 *
 * @returns Whether they are.
 */
function sameNode(first: unknown, second: unknown): boolean {
  if (first === second) return true;
  if (
    !first ||
    !second ||
    typeof first !== 'object' ||
    typeof second !== 'object' ||
    Array.isArray(first) !== Array.isArray(second)
  ) {
    return false;
  }
  const keysOf = (value: object): string[] =>
    Object.keys(value).filter(key => !POSITION_KEYS.has(key));
  const firstKeys = keysOf(first);
  return (
    firstKeys.length === keysOf(second).length &&
    firstKeys.every(key =>
      sameNode(
        (first as Record<string, unknown>)[key],
        (second as Record<string, unknown>)[key],
      ),
    )
  );
}

/**
 * Whether an expression reads any of some names.
 *
 * @param node  The expression.
 * @param names  The names.
 *
 * @returns Whether it does.
 */
function mentions(node: unknown, names: ReadonlySet<string>): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(child => mentions(child, names));
  const astNode = node as t.Node;
  if (astNode.type === 'Identifier') return names.has(astNode.name);
  return Object.entries(astNode).some(
    ([key, child]) =>
      !POSITION_KEYS.has(key) &&
      !(
        key === 'property' &&
        (astNode.type === 'MemberExpression' ||
          astNode.type === 'OptionalMemberExpression') &&
        !astNode.computed
      ) &&
      !(
        key === 'key' &&
        astNode.type === 'ObjectProperty' &&
        !astNode.computed
      ) &&
      mentions(child, names),
  );
}

/**
 * The value an item's field is set to, checked against the field.
 *
 * @param field  The field.
 * @param valueNode  Its value.
 * @param listState  The list.
 * @param environment  The expression environment.
 *
 * @returns The value.
 */
function itemValue(
  field: ItemField,
  valueNode: t.Node,
  listState: ListState,
  environment: Env,
): IrItemValue {
  if (field.kind === 'string') {
    const text = lowerText(valueNode, environment);
    checkConstantFits(
      text,
      `field "${field.key}" of list state "${listState.name}"`,
    );
    return {field, text};
  }
  const value = lowerExpr(valueNode, environment);
  if (settledOf(value)?.type.kind === 'function') {
    throw aotError(
      `AOT: list state "${listState.name}" holds values, and a stored callback isn't one`,
      'keep callbacks in a class field that starts as [] or new Map().',
    );
  }
  if ((field.kind === 'bool') !== (shapeOf(value) === 'bool')) {
    throw aotError(
      `AOT: field "${field.key || 'value'}" of list state "${listState.name}" holds ${field.kind === 'bool' ? 'a boolean' : 'a number'}`,
      'give it a value of the same kind as the initial ones.',
    );
  }
  return {
    field,
    value:
      field.kind === 'bool'
        ? value
        : storeValue(value, () => field.kind as SlotKind),
  };
}

/**
 * The fields an appended item sets, by key: an object literal's, nested ones flattened into dotted keys, or a plain
 * value's one field. A field set to null or undefined is left out.
 *
 * @param item  The appended item.
 * @param struct  The list's fields.
 * @param listName  The list, for errors.
 *
 * @returns Each field's value.
 */
function appendedFields(
  item: t.Expression,
  struct: ItemStruct,
  listName: string,
): Map<string, t.Node> {
  const given = new Map<string, t.Node>();
  if (struct.plain) {
    if (item.type === 'ObjectExpression') {
      throw aotError(
        `AOT: list state "${listName}" holds plain values, not objects`,
        'append a value of the same kind as the initial ones.',
      );
    }
    if (!leavesOut(item)) {
      given.set('', item);
    }
    return given;
  }

  const visit = (object: t.ObjectExpression, path: string[]): void => {
    for (const property of object.properties) {
      if (property.type !== 'ObjectProperty' || property.computed) {
        throw aotError(
          'AOT: an appended item must be an object literal of plain fields',
          'write each field out: {title: t, n: 1}. Spreads, methods and computed keys are not lowered.',
        );
      }
      const fieldPath = [...path, propertyKey(property)];
      if (property.value.type === 'ObjectExpression') {
        visit(property.value, fieldPath);
        continue;
      }
      // A field set to null or undefined, or an object of fields set to one, is left out.
      const name = fieldPath.join('.');
      const isField = struct.fields.some(field => field.key === name);
      if (
        !isField &&
        !(leavesOut(property.value) && fieldsUnder(struct, fieldPath).length)
      ) {
        throw noField(listName, name);
      }
      if (!leavesOut(property.value)) {
        given.set(name, property.value);
      }
    }
  };
  if (item.type !== 'ObjectExpression') {
    throw new Error('AOT: appended list items must be object literals');
  }
  visit(item, []);
  return given;
}

/**
 * An object property's key.
 *
 * @param property  The property.
 *
 * @returns The key.
 */
const propertyKey = (property: t.ObjectProperty): string =>
  (property.key as t.Identifier).name ??
  String((property.key as t.StringLiteral).value);

/**
 * The error for a field a list's items don't have.
 *
 * @param listName  The list.
 * @param name  The field.
 *
 * @returns The error.
 */
const noField = (listName: string, name: string): Error =>
  aotError(
    `AOT: list state "${listName}" has no field "${name}"`,
    "a list's fields are those of its initial items. Give one of them the field, and leave it out of the " +
      'others to make it optional.',
  );

/**
 * A list row index: a whole number.
 *
 * @param node  The index.
 * @param listName  The list, for errors.
 * @param environment  The expression environment.
 *
 * @returns The index.
 */
function rowIndexOf(node: t.Node, listName: string, environment: Env): IrExpr {
  const index = lowerExpr(node, environment);
  whenTyped(() => {
    if (index.type.kind !== 'int') {
      throw aotError(
        `AOT: an index into "${listName}" must be a whole number`,
        'an index is an int: Math.floor(x) or a whole-number state.',
      );
    }
  });
  return index;
}

/**
 * The index `items.filter((_, i) => i !== n)` removes: n.
 *
 * @param callback  The filter's function.
 *
 * @returns n, or null when the filter is no such test.
 */
function filteredIndex(callback: ItemCallback): t.Node | null {
  const {itemName, indexName, body} = callback;
  const isIndex = (node: t.Node): boolean =>
    node.type === 'Identifier' && node.name === indexName;
  const other =
    indexName &&
    body.type === 'BinaryExpression' &&
    (body.operator === '!==' || body.operator === '!=')
      ? isIndex(body.left)
        ? body.right
        : isIndex(body.right)
          ? body.left
          : null
      : null;
  const names = new Set([itemName, indexName].filter(Boolean) as string[]);
  return other && !mentions(other, names) ? other : null;
}

/** What an update reads: the list, and which item is the row it replaces. */
interface RowUpdate {
  list: ListState;
  listName: string;
  environment: Env;
  /**
   * Whether an expression is the replaced item, or the object at a path in it: `item`, `item.pos`.
   *
   * @param node  The expression.
   * @param path  The path.
   *
   * @returns Whether it is.
   */
  isRow(node: t.Node, path: string[]): boolean;
}

/**
 * Whether an expression is the object at a path in an item: `base.pos.x` for ['pos', 'x'].
 *
 * @param node  The expression.
 * @param path  The path.
 * @param isItem  Whether an expression is the item.
 *
 * @returns Whether it is.
 */
function isPathOf(
  node: t.Node,
  path: string[],
  isItem: (node: t.Node) => boolean,
): boolean {
  let current = node;
  for (let index = path.length - 1; index >= 0; index--) {
    if (
      current.type !== 'MemberExpression' ||
      current.computed ||
      (current.property as t.Identifier).name !== path[index]
    ) {
      return false;
    }
    current = current.object;
  }
  return isItem(current);
}

/**
 * The statements an update runs on a row: `if`s for a ternary's tests, and a `setRow` for each item it builds.
 * A branch that gives back the item itself changes nothing.
 *
 * @param node  What the update gives the row.
 * @param update  The update.
 *
 * @returns The statements.
 */
function updateBody(node: t.Node, update: RowUpdate): IrStmt[] {
  if (update.isRow(node, [])) {
    return [];
  }
  if (node.type === 'ConditionalExpression') {
    const consequent = updateBody(node.consequent, update);
    const alternate = updateBody(node.alternate, update);
    if (!consequent.length && !alternate.length) {
      return [];
    }
    return [
      {
        kind: 'if',
        test: lowerExprWide(node.test, update.environment),
        consequent,
        alternate: alternate.length ? alternate : null,
      },
    ];
  }
  return [setRow(node, update)];
}

/**
 * Sets a row to an item: a spread of the row's own item keeps the fields it doesn't set; without one, every field
 * it leaves out is undefined from then on.
 *
 * @param node  The item.
 * @param update  The update.
 *
 * @returns The statement.
 */
function setRow(node: t.Node, update: RowUpdate): IrStmt {
  const {list, listName, environment} = update;
  const {struct} = list;
  const given = new Map<ItemField, t.Node>();
  const cleared = new Set<ItemField>();
  // A key written twice takes its last value, as in JS.
  const give = (field: ItemField, value: t.Node): void => {
    cleared.delete(field);
    given.set(field, value);
  };
  const clear = (field: ItemField): void => {
    given.delete(field);
    cleared.add(field);
  };
  if (struct.plain) {
    if (node.type === 'ObjectExpression') {
      throw aotError(
        `AOT: list state "${listName}" holds plain values, not objects`,
        'give a value of the same kind as the initial ones.',
      );
    }
    if (leavesOut(node)) {
      clear(struct.fields[0]);
    } else {
      give(struct.fields[0], node);
    }
  } else {
    if (node.type !== 'ObjectExpression') {
      throw aotError(
        `AOT: an item of "${listName}" must be replaced with an object literal`,
        'spread the item and set the fields that change: {...item, done: true}.',
      );
    }
    const visit = (object: t.ObjectExpression, path: string[]): void => {
      const seen = new Set<ItemField>();
      let keeps = false;
      object.properties.forEach((property, position) => {
        if (property.type === 'SpreadElement') {
          if (position !== 0 || !update.isRow(property.argument, path)) {
            throw aotError(
              'AOT: an updated item can spread only the item it replaces, first',
              path.length
                ? `spread the same object: {...item, ${path[0]}: {...item.${path.join('.')}, x: 1}}.`
                : 'spread the item, then set the fields that change: {...item, done: true}.',
            );
          }
          keeps = true;
          return;
        }
        if (property.type !== 'ObjectProperty' || property.computed) {
          throw aotError(
            'AOT: an updated item must be an object literal of plain fields',
            'write each field out: {...item, title: t, n: 1}. Methods and computed keys are not lowered.',
          );
        }
        const fieldPath = [...path, propertyKey(property)];
        const fields = fieldsUnder(struct, fieldPath);
        if (!fields.length) {
          throw noField(listName, fieldPath.join('.'));
        }
        // A key written again replaces all an earlier value set under it.
        fields.forEach(field => {
          seen.add(field);
          given.delete(field);
          cleared.delete(field);
        });
        const {value} = property;
        if (value.type === 'ObjectExpression') {
          visit(value, fieldPath);
        } else if (leavesOut(value)) {
          fields.forEach(field => clear(field));
        } else if (
          fields.length === 1 &&
          fields[0].key === fieldPath.join('.')
        ) {
          give(fields[0], value);
        } else if (!update.isRow(value, fieldPath)) {
          throw aotError(
            `AOT: field "${fieldPath.join('.')}" of list state "${listName}" holds an object`,
            `set its fields with an object literal: {...item, ${fieldPath[0]}: {...item.${fieldPath.join('.')}, x: 1}}.`,
          );
        }
      });
      if (!keeps) {
        for (const field of fieldsUnder(struct, path)) {
          if (!seen.has(field)) {
            clear(field);
          }
        }
      }
    };
    visit(node, []);
  }

  const values: IrItemValue[] = [];
  for (const field of struct.fields) {
    const valueNode = given.get(field);
    if (cleared.has(field)) {
      field.optional = true;
    } else if (valueNode) {
      values.push(itemValue(field, valueNode, list, environment));
    }
  }
  return {kind: 'setRow', list, values, cleared: [...cleared]};
}

/**
 * The local an update's row index is read through. Each has a name of its own, which no JS name can clash with.
 *
 * @returns The local.
 */
function updateRowLocal(): Local {
  return {slotKind: 'int', name: `#row${updateRows++}`};
}

/**
 * Whether an expression reads a row of a list by index: `items[k]`, under the list's name or the name a setter's
 * updater gives it.
 *
 * @param node  The expression.
 * @param listState  The list.
 * @param listName  What the setter's argument calls it.
 * @param environment  The expression environment.
 *
 * @returns Whether it does.
 */
function readsRowsOf(
  node: unknown,
  listState: ListState,
  listName: string,
  environment: Env,
): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) {
    return node.some(child =>
      readsRowsOf(child, listState, listName, environment),
    );
  }
  const astNode = node as t.Node;
  if (
    (astNode.type === 'MemberExpression' ||
      astNode.type === 'OptionalMemberExpression') &&
    astNode.computed &&
    astNode.object.type === 'Identifier' &&
    (astNode.object.name === listName ||
      environment.state.get(astNode.object.name) === listState)
  ) {
    return true;
  }
  return Object.entries(astNode).some(
    ([key, child]) =>
      !POSITION_KEYS.has(key) &&
      readsRowsOf(child, listState, listName, environment),
  );
}

/**
 * Lowers `items.map(…)` as a list's next value: each row is visited, and set to what the function gives it.
 *
 * @param listState  The list.
 * @param listName  What the setter's argument calls it.
 * @param argument  The map's function.
 * @param environment  The expression environment.
 *
 * @returns The statements.
 */
function lowerItemsMap(
  listState: ListState,
  listName: string,
  argument: t.Node | undefined,
  environment: Env,
): IrStmt[] {
  const {itemName, indexName, body} = itemCallback(argument, `${listName}.map`);
  // The rows are set in place, one after another, so a read of another row could see its new value.
  if (readsRowsOf(body, listState, listName, environment)) {
    throw aotError(
      `AOT: ${listName}.map's function can't read other items of ${listName}`,
      'its items are set in place, so a read of another one could see its new value. Read it into a const ' +
        `before the setter: const first = ${listName}[0].n.`,
    );
  }
  const row = updateRowLocal();
  const locals = new Map(environment.locals);
  if (itemName) {
    locals.set(itemName, {
      name: itemName,
      struct: listState.struct,
      list: listState,
      index: {kind: 'local', local: row, type: INT},
    } as Local);
  }
  if (indexName) {
    locals.set(indexName, row);
  }
  const statements = updateBody(body, {
    list: listState,
    listName,
    environment: {...environment, locals},
    isRow: (node, path) =>
      isPathOf(
        node,
        path,
        item => item.type === 'Identifier' && item.name === itemName,
      ),
  });
  return statements.length
    ? [
        {
          kind: 'updateItems',
          list: listState,
          row,
          index: null,
          body: statements,
        },
      ]
    : [];
}

/**
 * Lowers `items.with(n, item)` as a list's next value: row n is set to the item. A negative n counts back from the
 * end, and a row past either end stops the app, as JS throws there.
 *
 * @param listState  The list.
 * @param listName  What the setter's argument calls it.
 * @param argumentNodes  The call's arguments.
 * @param environment  The expression environment.
 *
 * @returns The statements.
 */
function lowerItemsWith(
  listState: ListState,
  listName: string,
  argumentNodes: t.CallExpression['arguments'],
  environment: Env,
): IrStmt[] {
  const [indexNode, itemNode] = argumentNodes;
  if (
    argumentNodes.length !== 2 ||
    indexNode.type === 'SpreadElement' ||
    itemNode.type === 'SpreadElement'
  ) {
    throw aotError(
      `AOT: ${listName}.with takes an index and an item`,
      `e.g. ${listName}.with(n, {...${listName}[n], done: true}).`,
    );
  }
  const index = rowIndexOf(indexNode, listName, environment);
  const constantIndex = staticInt(indexNode, environment);
  // The replaced item: items[n], or a row's own item when n is that row's index. For a negative n, with() counts
  // back but items[n] is undefined, so what the update keeps from it isn't the row's.
  let keepsIndexed = false;
  const isItem = (node: t.Node): boolean => {
    if (
      node.type === 'MemberExpression' &&
      node.computed &&
      node.object.type === 'Identifier' &&
      node.object.name === listName
    ) {
      const same = sameNode(node.property, indexNode);
      keepsIndexed ||= same;
      return same;
    }
    const local =
      node.type === 'Identifier'
        ? environment.locals.get(node.name)
        : undefined;
    return (
      local?.list === listState &&
      local.row !== undefined &&
      local.row === constantIndex
    );
  };
  const row = updateRowLocal();
  const statements = updateBody(itemNode, {
    list: listState,
    listName,
    environment,
    isRow: (node, path) => isPathOf(node, path, isItem),
  });
  if (keepsIndexed && constantIndex !== null && constantIndex < 0) {
    throw aotError(
      `AOT: ${listName}.with(${constantIndex}, …) keeps fields of ${listName}[${constantIndex}], which is undefined`,
      `with() counts a negative index back from the end, but ${listName}[${constantIndex}] doesn't. ` +
        `Use the index it counts back to, e.g. ${listName}.length - 1.`,
    );
  }
  // Even an update that changes nothing reads the row, so an index past the end faults.
  return [
    {
      kind: 'updateItems',
      list: listState,
      row,
      index,
      body: statements,
      negativeKeeps: keepsIndexed && constantIndex === null,
    },
  ];
}

/**
 * The arguments of a call to a method of the list: `items.slice(…)`, or null when it is no such call.
 *
 * @param node  The expression.
 * @param listName  The list's name.
 * @param method  The method.
 *
 * @returns The arguments.
 */
function listCall(
  node: t.Node | null | undefined,
  listName: string,
  method: string,
): t.CallExpression['arguments'] | null {
  return node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === listName &&
    (node.callee.property as t.Identifier).name === method
    ? node.arguments
    : null;
}

/**
 * The index `[...items.slice(0, n), ...items.slice(n + 1)]` removes, or null when the list literal is not that.
 *
 * @param nextList  The list literal.
 * @param listName  The list's name.
 * @param environment  The expression environment.
 *
 * @returns n.
 */
function slicedOutIndex(
  nextList: t.ArrayExpression,
  listName: string,
  environment: Env,
): t.Node | null {
  const [first, second] = nextList.elements;
  if (
    nextList.elements.length !== 2 ||
    first?.type !== 'SpreadElement' ||
    second?.type !== 'SpreadElement'
  ) {
    return null;
  }
  const before = listCall(first.argument, listName, 'slice');
  const after = listCall(second.argument, listName, 'slice');
  if (before?.length !== 2 || after?.length !== 1) {
    return null;
  }
  const [start, end] = before;
  const [next] = after;
  const constantEnd = staticInt(end, environment);
  const constantNext = staticInt(next, environment);
  const followsOn =
    (next.type === 'BinaryExpression' &&
      next.operator === '+' &&
      sameNode(next.left, end) &&
      staticInt(next.right, environment) === 1) ||
    (constantEnd !== null && constantNext === constantEnd + 1);
  if (
    staticInt(start, environment) !== 0 ||
    !followsOn ||
    (constantEnd !== null && constantEnd < 0)
  ) {
    throw aotError(
      `AOT: only [...${listName}.slice(0, n), ...${listName}.slice(n + 1)] is supported to splice a list`,
      'it removes item n, which must not be negative.',
    );
  }
  return end;
}

/**
 * Lowers a list-state setter call (`setItems(...)`) to bounded list operations.
 *
 * @param listState  The list state.
 * @param nextList  The setter's argument: the list's next value.
 * @param environment  The expression environment.
 * @param listName  What the argument calls the list: its name, or an updater's parameter.
 *
 * @returns The statements.
 */
function lowerListOp(
  listState: ListState,
  nextList: t.CallExpression['arguments'][number],
  environment: Env,
  listName = listState.field ? listState.slotName : listState.name,
): IrStmt[] {
  const {capacity: capacity, struct} = listState;

  // setWords(text.split(',')) — the pieces replace the rows.
  const split = lowerSplitInto(listState, nextList, environment, listName);
  if (split) return split;

  // setItems([...items, a, b]) — append; setItems([]) — clear; [...items.slice(0, n), ...items.slice(n + 1)] — remove.
  if (nextList.type === 'ArrayExpression') {
    if (nextList.elements.length === 0) {
      return [{kind: 'clearList', list: listState}];
    }

    const slicedOut = slicedOutIndex(nextList, listName, environment);
    if (slicedOut) {
      return [
        {
          kind: 'removeItem',
          list: listState,
          index: rowIndexOf(slicedOut, listName, environment),
          negative: 'sliced',
        },
      ];
    }

    const [firstElement, ...appendedItems] = nextList.elements;
    if (
      firstElement?.type !== 'SpreadElement' ||
      (firstElement.argument as t.Identifier).name !== listName
    ) {
      throw new Error(
        `AOT: a list literal must spread the current list first: [...${listName}, item]`,
      );
    }

    // Each appended item fills the next free row; a full list drops it. A field it leaves out is 0 or "", and
    // optional from then on, so a read of it sees undefined.
    const statements: IrStmt[] = [];
    for (const item of appendedItems) {
      if (!item) {
        throw aotError('AOT: a list literal has an empty slot');
      }
      if (item.type === 'SpreadElement') {
        throw aotError(
          `AOT: a list literal can spread only the current list, first: [...${listName}, item]`,
        );
      }

      const given = appendedFields(item, struct, listName);
      const values: IrItemValue[] = [];
      for (const field of struct.fields) {
        const valueNode = given.get(field.key);
        if (valueNode) {
          values.push(itemValue(field, valueNode, listState, environment));
        } else {
          field.optional = true;
        }
      }

      statements.push({kind: 'appendItem', list: listState, values});
    }

    return statements;
  }

  // filter((_, i) => i !== n) removes item n; other filters and sorts change the rows in place.
  const chain = listChainOf(nextList);
  if (chain?.base.type === 'Identifier' && chain.base.name === listName) {
    const [step] = chain.steps;
    const index =
      chain.steps.length === 1 && step.kind === 'filter'
        ? filteredIndex(itemCallback(step.callback, step.what))
        : null;
    if (index) {
      return [
        {
          kind: 'removeItem',
          list: listState,
          index: rowIndexOf(index, listName, environment),
          negative: 'none',
        },
      ];
    }
    return lowerListOrder(listState, listName, chain, environment);
  }

  // toSpliced(n, 1) removes item n, counting a negative n back from the end.
  const splicedArguments = listCall(nextList, listName, 'toSpliced');
  if (splicedArguments) {
    const [start, count] = splicedArguments;
    if (
      splicedArguments.length !== 2 ||
      start.type === 'SpreadElement' ||
      staticInt(count, environment) !== 1
    ) {
      throw aotError(
        `AOT: only ${listName}.toSpliced(n, 1) is supported on a list`,
        'it removes item n.',
      );
    }
    return [
      {
        kind: 'removeItem',
        list: listState,
        index: rowIndexOf(start, listName, environment),
        negative: 'spliced',
      },
    ];
  }

  // map(item => …) and with(n, item) set items in place.
  const mapArguments = listCall(nextList, listName, 'map');
  if (mapArguments) {
    return lowerItemsMap(listState, listName, mapArguments[0], environment);
  }
  const withArguments = listCall(nextList, listName, 'with');
  if (withArguments) {
    return lowerItemsWith(listState, listName, withArguments, environment);
  }

  // slice(0, end) keeps the first items by JS rules: a negative end counts back, a large or missing one keeps all.
  const sliceArguments = listCall(nextList, listName, 'slice');
  if (sliceArguments) {
    const [start, end] = sliceArguments;
    if (start && staticInt(start, environment) !== 0) {
      throw aotError(
        `AOT: only ${listName}.slice(0, end) is supported on a list`,
        `a list is a fixed pool and a count, so a slice can only drop items from the end — ` +
          `e.g. ${listName}.slice(0, -1) drops the last one.`,
      );
    }

    if (!end) return [];

    // Settle a constant end here, clamped to ±capacity (past which nothing changes), so it needs no 64-bit math.
    const staticEnd = staticInt(end, environment);
    if (staticEnd !== null) {
      const clampedEnd = Math.max(-capacity, Math.min(capacity, staticEnd));
      if (clampedEnd === -1) {
        return [{kind: 'dropLastItem', list: listState}];
      }
      if (clampedEnd >= 0) {
        return [{kind: 'keepFirstItems', list: listState, count: clampedEnd}];
      }
      return [
        {
          kind: 'sliceItems',
          list: listState,
          end: {kind: 'number', value: clampedEnd, type: INT},
        },
      ];
    }

    // A runtime end applies the same JS rules when it runs.
    return [
      {
        kind: 'sliceItems',
        list: listState,
        end: asInt(lowerExpr(end, environment)),
      },
    ];
  }

  throw aotError(
    `AOT: unsupported list operation on "${listName}"`,
    `use [...${listName}, item], ${listName}.slice(0, n), [], ${listName}.filter(item => …), ` +
      `${listName}.toSorted((a, b) => …), ${listName}.toSpliced(n, 1), ${listName}.map(item => …) or ` +
      `${listName}.with(n, item).`,
  );
}

/**
 * Lowers filters and sorts as a list's next value: each changes the rows in place, a filter dropping the rows it
 * doesn't keep and a sort moving them, equal ones kept in order.
 *
 * @param listState  The list.
 * @param listName  What the setter's argument calls it.
 * @param chain  The filters and sorts.
 * @param environment  The expression environment.
 *
 * @returns The statements.
 */
function lowerListOrder(
  listState: ListState,
  listName: string,
  chain: ListChain,
  environment: Env,
): IrStmt[] {
  // The rows move as the steps run, so a read of another row could see a different one.
  for (const step of chain.steps) {
    if (readsRowsOf(step.callback, listState, listName, environment)) {
      throw aotError(
        `AOT: ${step.what}'s function can't read other items of ${listName}`,
        'its items move as it runs, so a read of another one could see a different item. Read it into a ' +
          `const before the setter: const first = ${listName}[0].n.`,
      );
    }
  }
  return orderStatements(
    listState,
    chain.steps.map(step => ({...step, environment})),
    {
      itemAt: position =>
        ({
          name: `${listName}[]`,
          struct: listState.struct,
          list: listState,
          index: {kind: 'local', local: position, type: INT},
        }) as Local,
      listName,
      source: listState,
    },
  );
}

/** A numeric slot a value is written to, as the typing pass finds it. */
interface StoreSlot {
  slotType: SlotKind;
  isBoolean: boolean;
}

/**
 * Records a value written to a whole-number state, ref or `let` slot, whose kind came from its initial value:
 * from every such value the typing pass infers the slots that hold 64 bits.
 *
 * @param value  The value's source.
 * @param slotName  The slot's name.
 * @param target  The state or ref, or the `let` local.
 * @param environment  The expression environment.
 */
function recordStore(
  value: IrSource,
  slotName: string,
  target: ScalarState | ValueRef | Local,
  environment: Env,
): void {
  environment.stores.push({
    slot: slotName,
    value,
    math64: environment.math64,
    ...('kind' in target ? {target} : {local: target}),
  });
}

/**
 * Checks a value written to a numeric slot, once both are typed. A timestamp cannot go into a float or boolean
 * slot (a 64-bit constant can go into a float one), and a 64-bit slot takes no floats.
 *
 * @param value  The typed value.
 * @param slot  The slot.
 * @param slotDescription  The slot, for the message.
 */
function checkStored(
  value: IrExpr,
  slot: StoreSlot,
  slotDescription: string,
): void {
  const {slotType, isBoolean} = slot;
  if (value.type.kind === 'int64' && slotType !== 'i64') {
    if (slotType === 'int' && !isBoolean) return;

    if (isConvertible64(value.type) && slotType === 'float') return;

    throw aotError(
      `AOT: a 64-bit time value cannot be stored in ${slotDescription}`,
      'give it a whole-number initial value — useState(0) or useRef(0) — and it widens to hold the timestamp.',
    );
  }

  if (slotType === 'i64' && value.type.kind === 'float') {
    throw mix64Error();
  }
}

/**
 * The environment a value stored in a slot is lowered in: a 64-bit slot takes int `+ - *` worked out in 64
 * bits.
 *
 * @param environment  The expression environment.
 * @param is64Bit  Whether the slot holds 64 bits, asked once its width is known.
 *
 * @returns The value's environment.
 */
function storeEnvironment(environment: Env, is64Bit: () => boolean): Env {
  const outer = environment.math64;
  return {...environment, math64: () => is64Bit() || Boolean(outer?.())};
}

/**
 * A typed value for an int destination. A float goes through a checked conversion: a plain one is undefined
 * for NaN or a value past the int range.
 *
 * @param value  The typed value.
 *
 * @returns The value as an int.
 */
const typedAsInt = (value: IrExpr): IrExpr =>
  value.type.kind === 'float'
    ? {kind: 'toInt', operand: value, type: INT}
    : value;

/**
 * `value` for an int destination (see typedAsInt).
 *
 * @param value  The lowered value.
 *
 * @returns The value as an int.
 */
const asInt = (value: IrExpr): IrExpr =>
  typedLater('number', () => typedAsInt(value), [value]);

/**
 * `value` for a slot: an int slot takes a float the way asInt does.
 *
 * @param value  The lowered value.
 * @param slotType  The slot's kind, asked once it is known.
 *
 * @returns The value the slot stores.
 */
const storeValue = (value: IrExpr, slotType: () => SlotKind): IrExpr =>
  typedLater(
    shapeOf(value),
    () => (slotType() === 'int' ? typedAsInt(value) : value),
    [value],
  );

/**
 * A read of a ref's current value.
 *
 * @param ref  The ref.
 *
 * @returns The read.
 */
const refRead = (ref: RefRecord): IrExpr => ({
  kind: 'ref',
  ref,
  type: refType(ref),
});

/**
 * Refuses a constant string too long for the buffer a write is built in, which would cut it short. A string
 * built at run time is checked when it is written instead.
 *
 * @param text  The text written.
 * @param what  What it is written into, for the error.
 */
function checkConstantFits(text: IrText, what: string): void {
  const constant = constantText(text);
  if (constant === null) {
    return;
  }

  const bytes = Buffer.byteLength(constant, 'utf8');
  if (bytes > ENGINE_STRING_MAX.ER_TEXT_MAX) {
    throw aotError(
      `AOT: ${what} is set to a ${bytes}-byte string, but a write holds ${ENGINE_STRING_MAX.ER_TEXT_MAX} bytes (ER_TEXT_MAX)`,
      'shorten the string: a write is built in a buffer that ER_TEXT_MAX in er_scene.h sizes.',
    );
  }
}

/**
 * Lowers a write of an expression into a scalar state slot: text for a string buffer (so a `+` chain keeps its
 * parts), a plain value otherwise.
 *
 * @param scalarState  The state slot.
 * @param valueNode  The value.
 * @param environment  The expression environment.
 *
 * @returns The write.
 */
function lowerScalarSet(
  scalarState: ScalarState,
  valueNode: t.Node,
  environment: Env,
): IrStmt {
  // A field keeps the kind of value it starts with, as a `let` does.
  const holds = (kind: string): Error =>
    aotError(
      `AOT: field "${scalarState.name}" holds ${kind}, so it can only be set to ${kind === 'a string' ? 'strings' : kind === 'a boolean' ? 'booleans' : 'numbers'}`,
      "a field's slot is typed from what it starts as. Keep a value of another kind in a field of its own.",
    );
  if (scalarState.slotKind !== 'string') {
    const lowered = lowerSource(
      valueNode,
      storeEnvironment(environment, () => is64BitSlot(scalarState)),
    );
    const value = lowered.expression;
    if (scalarState.field) {
      const shape = shapeOf(value);
      if (scalarState.isBoolean ? shape !== 'bool' : shape !== 'number') {
        throw holds(scalarState.isBoolean ? 'a boolean' : 'a number');
      }
    }
    if (
      (scalarState.slotKind === 'int' && !scalarState.isBoolean) ||
      scalarState.widened === 'number'
    ) {
      recordStore(
        lowered.source,
        scalarState.slotName,
        scalarState,
        environment,
      );
    }
    whenTyped(() =>
      checkStored(
        value,
        {slotType: scalarState.slotKind, isBoolean: scalarState.isBoolean},
        `${scalarState.field ? 'field' : 'state'} "${scalarState.name}"`,
      ),
    );

    return {
      kind: 'setState',
      state: scalarState,
      value: storeValue(value, () => scalarState.slotKind),
    };
  }

  if (
    scalarState.field &&
    !buildsText(valueNode, environment) &&
    shapeOf(lowerExpr(valueNode, environment)) !== 'string'
  ) {
    throw holds('a string');
  }
  const text = lowerText(valueNode, environment);
  checkConstantFits(
    text,
    `${scalarState.field ? 'field' : 'state'} "${scalarState.name}"`,
  );
  return {
    kind: 'setStateText',
    state: scalarState,
    text,
  };
}

/** How an object setter's writes are lowered. */
const RECORD_LOWERING: RecordLowering = {
  field: lowerScalarSet,
  test: (node, environment) => lowerExprWide(node, environment),
};

/**
 * Works out a write to a value ref, `ref.current = …` or a compound assignment, once the ref and the value are
 * typed. It does not trigger a re-render.
 *
 * @param expression  The assignment.
 * @param ref  The ref.
 * @param loweredValue  The right side: its source, and the typed value.
 * @param environment  The expression environment.
 *
 * @returns The write's operator and value.
 */
function typedRefWrite(
  expression: t.AssignmentExpression,
  ref: RefRecord,
  loweredValue: {source: IrSource; expression: IrExpr},
  environment: Env,
): Pick<Extract<IrStmt, {kind: 'writeRef'}>, 'operator' | 'value'> {
  const valueExpression = loweredValue.expression;
  const refHoldsTime = isTime(refType(ref));
  if (
    expression.operator === '/=' &&
    (refHoldsTime || isTime64(valueExpression))
  ) {
    throw aotError(
      'AOT: `/=` on a 64-bit time value is not supported',
      'JS division gives a fraction; write ref.current = Math.floor(ref.current / n) for whole units.',
    );
  }

  // A 64-bit `%=` keeps its constant divisor.
  const wideModuloDivisor =
    expression.operator === '%=' && (refHoldsTime || isTime64(valueExpression))
      ? constDivisor(expression.right, environment)
      : null;
  checkStored(
    valueExpression,
    {slotType: ref.slotKind as SlotKind, isBoolean: false},
    `ref "${((expression.left as t.MemberExpression).object as t.Identifier).name}"`,
  );
  const stored = (value: IrExpr): IrExpr =>
    ref.slotKind === 'int' ? typedAsInt(value) : value;

  // Whole-ref `+= -= *=`, float `/=` and float `%=` are the binary op, to share its checked and float math.
  const isWholeRef = ref.slotKind === 'int' || ref.slotKind === 'i64';
  const binaryOperation = (
    {'+=': '+', '-=': '-', '*=': '*'} as Record<string, string>
  )[expression.operator];
  const isFloatModulo =
    expression.operator === '%=' &&
    (ref.slotKind === 'float' || valueExpression.type.kind === 'float');
  if (
    (isWholeRef &&
      (binaryOperation ||
        (expression.operator === '/=' &&
          valueExpression.type.kind === 'float'))) ||
    isFloatModulo
  ) {
    const resultExpression = typeSource(
      binarySource(
        {
          type: 'BinaryExpression',
          operator: binaryOperation ?? expression.operator.slice(0, -1),
          left: expression.left,
          right: expression.right,
          loc: expression.loc,
        } as t.BinaryExpression,
        {kind: 'ref', ref, location: expression.left.loc?.start},
        loweredValue.source,
        environment,
      ),
      ref.slotKind === 'i64' || Boolean(environment.math64?.()),
    );

    return {operator: '=', value: stored(resultExpression)};
  }

  // Whole-number `/=` and `%=` use the checked helpers for JS's answer, in 64 bits on a 64-bit ref that holds no
  // time; a constant divisor other than 0 or -1 needs no check.
  const isWholeValue =
    isIntSlot(valueExpression.type) ||
    (valueExpression.type.kind === 'int64' && !isTime64(valueExpression));
  const refBits = ref.slotKind === 'i64' ? 64 : 32;
  if (
    ((ref.slotKind === 'int' && isIntSlot(valueExpression.type)) ||
      (ref.slotKind === 'i64' && !refHoldsTime && isWholeValue)) &&
    (expression.operator === '/=' || expression.operator === '%=')
  ) {
    const staticDivisor = staticInt(expression.right, environment);
    if (
      expression.operator === '/=' &&
      (staticDivisor === null || staticDivisor === 0 || staticDivisor === -1)
    ) {
      return {
        operator: '=',
        value: {
          kind: 'helper',
          helper: 'div',
          bits: refBits,
          callArguments: [refRead(ref), valueExpression],
          type: refType(ref),
        },
      };
    }

    if (
      expression.operator === '%=' &&
      (staticDivisor === 0 || staticDivisor === -1)
    ) {
      return {operator: '=', value: ZERO};
    }

    if (expression.operator === '%=' && staticDivisor === null) {
      return {
        operator: '=',
        value: {
          kind: 'helper',
          helper: 'mod',
          bits: refBits,
          callArguments: [refRead(ref), valueExpression],
          type: refType(ref),
        },
      };
    }
  }

  // A 64-bit `%=` by 0 or ±1 stores 0: no remainder, JS's NaN as 0, and no overflow on INT64_MIN % -1.
  if (
    wideModuloDivisor === 0 ||
    wideModuloDivisor === 1 ||
    wideModuloDivisor === -1
  ) {
    return {operator: '=', value: ZERO};
  }

  // Everything else is a plain assignment or compound assignment.
  return {
    operator: expression.operator,
    value:
      expression.operator === '=' ? stored(valueExpression) : valueExpression,
  };
}

/**
 * Resolves `node` to its ref when it is `<ref>.current` member access on a known value ref.
 *
 * @param node  An assignment or update target.
 * @param environment  The expression environment.
 *
 * @returns The ref, marked used, or null when the node is not such an access.
 */
function refTarget(
  node: t.Node | null | undefined,
  environment: Env,
): RefRecord | null {
  if (
    node?.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    (node.property as t.Identifier).name === 'current' &&
    environment.refs?.has(node.object.name)
  ) {
    const ref = environment.refs.get(node.object.name)!;
    ref.used = true;
    return ref;
  }

  return null;
}

/**
 * An imperative updateVector shape `{ arc:[…]|circle:[…]|rect:[x, y, w, h, rx?, ry?]|line:[…]|path:'…', fill, … }`:
 * its tape slots, the locals they need, and its static paint. Geometry coords and a `dashOffset` may reference
 * state, refs or event fields; the paint and the `dash` pattern must be static. The geometry is the same as the JSX path's. `tag` names any locals and must
 * be unique in the handler block they are written into.
 *
 * @param shapeNode  The shape's object literal.
 * @param environment  The expression environment.
 * @param tag  Names the shape's locals.
 *
 * @returns The shape's tape slots, the locals they need, and its paint.
 */
function imperativeShape(
  shapeNode: t.Node | null | undefined,
  environment: Env,
  tag: string,
): IrGeometry & {paint: IrVectorPaint} {
  // Index the shape's properties by name.
  if (shapeNode?.type !== 'ObjectExpression') {
    throw new Error('AOT: each updateVector shape must be an object literal');
  }

  const props: Record<string, t.Node> = {};
  for (const prop of shapeNode.properties) {
    if (prop.type !== 'ObjectProperty') {
      throw new Error(
        'AOT: spread/method in an updateVector shape not supported',
      );
    }
    props[
      (prop.key as t.Identifier).name ?? (prop.key as t.StringLiteral).value
    ] = prop.value;
  }

  // Lower whichever geometry key is present; array numbers may be runtime values, a path string must be static.
  const geometryArgs = (
    key: string,
    count: number,
    required = count,
  ): IrTapeValue[] => {
    if (props[key].type !== 'ArrayExpression') {
      throw new Error(`AOT: updateVector "${key}" must be an array literal`);
    }

    const elements = (props[key] as t.ArrayExpression).elements;
    const shapeHint = `${key}: ${UPDATE_VECTOR_ARGUMENTS[key]}.`;
    if (elements.length < required) {
      throw aotError(
        `AOT: updateVector "${key}" needs ${required} numbers (got ${elements.length})`,
        shapeHint,
      );
    }

    // A hole (`[1, , 3]`) has no value to lower; an optional rect radius left out is just a shorter array.
    return elements.slice(0, count).map((valueNode, position) => {
      if (!valueNode) {
        throw aotError(
          `AOT: updateVector "${key}" has an empty slot at position ${position}`,
          shapeHint,
        );
      }

      return {kind: 'float', value: lowerExpr(valueNode, environment)};
    });
  };
  let geometry: IrGeometry;
  if (props.arc) {
    const [cx, cy, radius, startDeg, endDeg] = geometryArgs('arc', 5);
    geometry = {entries: arcTape(cx, cy, radius, startDeg, endDeg), locals: []};
  } else if (props.circle) {
    const [cx, cy, radius] = geometryArgs('circle', 3);
    geometry = {entries: circleTape(cx, cy, radius), locals: []};
  } else if (props.rect) {
    const [x, y, width, height, rx = null, ry = null] = geometryArgs(
      'rect',
      6,
      4,
    );
    geometry = rectTape(x, y, width, height, rx, ry, tag);
  } else if (props.line) {
    const [x1, y1, x2, y2] = geometryArgs('line', 4);
    geometry = {entries: lineTape(x1, y1, x2, y2), locals: []};
  } else if (props.path) {
    geometry = {
      entries: parsePath(
        String(evalStatic(props.path, environment.constants ?? {})),
      ).map((value: number) => checkedTapeNumber(value)),
      locals: [],
    };
  } else {
    throw new Error(
      'AOT: an updateVector shape needs one of arc / circle / rect / line / path',
    );
  }

  // Fold the paint to its static record: fill, stroke, stroke width, miter limit, cap, join, fill rule.
  const paintValue = (key: string, fallback: unknown): unknown => {
    if (props[key] == null) return fallback;
    try {
      return evalStatic(props[key], environment.constants ?? {});
    } catch {
      throw new Error(`AOT: updateVector paint "${key}" must be static`);
    }
  };
  const paint = vectorPaintOf([
    parseColor(paintValue('fill', 'none') as ColorInput),
    parseColor(paintValue('stroke', 'none') as ColorInput),
    svgNum(paintValue('strokeWidth', 1), 1),
    svgNum(paintValue('miter', DEFAULT_MITER_LIMIT), DEFAULT_MITER_LIMIT),
    CAP_MAP[paintValue('cap', 'butt') as string] ?? 0,
    JOIN_MAP[paintValue('join', 'miter') as string] ?? 0,
    paintValue('fillRule', 'nonzero') === 'evenodd' ? 1 : 0,
  ]);

  // The dash pattern is static too; its offset may be a runtime value.
  const dash = dashEntries(
    paintValue('dash', null),
    props.dashOffset
      ? {kind: 'float', value: lowerExpr(props.dashOffset, environment)}
      : checkedTapeNumber(0),
  );

  return {...geometry, entries: [...dash, ...geometry.entries], paint};
}

/**
 * Lowers `updateVector(nodeRef, shapes, [x,y,w,h]?)`: fill a mutable op-tape, push it to the node, and
 * (optionally) hint the dirty sub-rect — the imperative fast path (drag) that bypasses the update. The call's
 * tables are declared here.
 *
 * @param expression  The updateVector call.
 * @param environment  The expression environment.
 * @param context  The statement compiler's context.
 *
 * @returns The statement.
 */
function lowerUpdateVector(
  expression: t.CallExpression,
  environment: Env,
  context: StatementContext,
): IrUpdateVector {
  // The first argument must be a node ref, and the second an array literal of shapes.
  const output = context.output;
  const [refArgument, shapesArgument, dirtyArgument] = expression.arguments;
  const ref =
    refArgument?.type === 'Identifier'
      ? environment.refs?.get(refArgument.name)
      : null;
  if (ref?.kind !== 'node') {
    throw new Error(
      'AOT: updateVector(ref, …) first arg must be a node ref (const r = useRef())',
    );
  }

  ref.used = true;
  if (shapesArgument?.type !== 'ArrayExpression') {
    throw new Error(
      'AOT: updateVector(ref, shapes, …) shapes must be an array literal',
    );
  }

  // Claim the id first so two updateVector calls in one handler get distinct locals, then lower each shape.
  const vectorId = output.svgCount++;
  const update: IrUpdateVector = {
    kind: 'updateVector',
    id: vectorId,
    node: ref.slotName,
    locals: [],
    tape: [],
    paints: [],
    dirty: null,
  };
  for (const shapeNode of shapesArgument.elements) {
    const shape = imperativeShape(
      shapeNode,
      environment,
      `uv${vectorId}_${update.paints.length}`,
    );
    update.locals.push(...shape.locals);
    update.tape.push(
      {kind: 'op', operation: 'ER_VECTOR_OP_SHAPE'},
      checkedTapeNumber(update.paints.length),
      ...shape.entries,
    );
    update.paints.push(shape.paint);
  }

  // Declare the op-tape and its paint table.
  checkVectorPaints(update.paints);
  output.vectors.push({kind: 'updateVector', update});

  // Hint the dirty sub-rect when the call gives one.
  if (dirtyArgument) {
    if (
      dirtyArgument.type !== 'ArrayExpression' ||
      dirtyArgument.elements.length < 4
    ) {
      throw new Error(
        'AOT: updateVector dirtyRect must be a [x, y, w, h] array literal',
      );
    }

    update.dirty = dirtyArgument.elements.slice(0, 4).map((edgeNode, edge) => {
      if (!edgeNode) {
        throw aotError(
          `AOT: updateVector dirtyRect has an empty slot at position ${edge}`,
        );
      }

      return lowerExpr(edgeNode, environment);
    });
  }

  return update;
}

/**
 * Lowers setInterval/setTimeout(cb, ms) to a timer, and registers cb as a timer function of its own.
 *
 * @param expression  The setInterval / setTimeout call.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The timer.
 */
function lowerTimer(
  expression: t.CallExpression,
  environment: Env,
  state: StateTable,
  context: StatementContext,
): IrTimer {
  const callback = expression.arguments[0];
  if (!isFn(callback)) {
    throw aotError(
      'AOT: a setInterval/setTimeout callback must be an inline function',
      'pass an inline arrow, e.g. setInterval(() => setTick((t) => t + 1), 1000).',
    );
  }

  // Any delay is accepted here; the printer converts a timestamp or float one the way Flow A's setTimeout does.
  const delay = expression.arguments[1]
    ? lowerExprWide(expression.arguments[1], environment)
    : null;
  const isRepeating =
    (expression.callee as t.Identifier).name === 'setInterval';

  // Reserve the timer's slot before compiling its body, which may add timers of its own.
  const slot = context.output.timerFunctions.length;
  const timerFunctionName = `timer_${slot}`;
  context.output.timerFunctions.push({
    name: timerFunctionName,
    callback: null,
    scope: environment.owner,
  });
  context.output.timerFunctions[slot].callback = lowerHandler(
    callback,
    environment,
    state,
    context.output,
  );
  return {delay, isRepeating, functionName: timerFunctionName};
}

/**
 * Checks a setter called inside a loop. One for a list the loop visits is refused, as the loop would see the rows
 * it changes, where React's loops over the list as it was. So is a setter given a value that reads its own state:
 * React's reads the value from before the loop each time, so only the last call counts, where Flow B's would see
 * each call's.
 *
 * @param setter  The setter's name.
 * @param target  What it sets.
 * @param argument  What it is given.
 * @param environment  The expression environment.
 * @param loops  The lists each loop around it visits or is bounded by.
 */
function checkLoopSetter(
  setter: string,
  target: StateRecord | RecordState,
  argument: t.CallExpression['arguments'][number] | undefined,
  environment: Env,
  loops: ListState[][],
): void {
  if (target.kind === 'list' && loops.some(lists => lists.includes(target))) {
    throw aotError(
      `AOT: ${setter} can't change ${target.name} inside a loop over it`,
      'the loop would see the rows it changes, where React loops over the list as it was. Work out what to ' +
        'change in the loop, into a let, and set the list after it.',
    );
  }
  if (!argument || isFn(argument)) return;
  const names = new Set([target.name]);
  for (const [name, record] of environment.state) {
    if (record === target) names.add(name);
  }
  if (mentions(argument, names)) {
    throw aotError(
      `AOT: ${setter}(…) inside a loop must take an updater to read ${target.name}`,
      `React reads ${target.name} from before the loop each time, so only the last call would count. Write ` +
        `${setter}(previous => …), or work the value out in a let and set it after the loop.`,
    );
  }
}

/**
 * Lowers `x = …`, `x += …` or `x++` on a `let` local. A whole-number `let` given a fraction or a timestamp is
 * widened to hold it, once every store is lowered; a boolean or a string one holds only those.
 *
 * @param expression  The assignment or update.
 * @param target  The local's name.
 * @param local  The local.
 * @param environment  The expression environment.
 *
 * @returns The statement.
 */
function lowerLocalAssign(
  expression: t.AssignmentExpression | t.UpdateExpression,
  target: t.Identifier,
  local: Local,
  environment: Env,
): IrStmt {
  const {name} = target;
  if (!local.assignable) {
    if (local.list) {
      throw aotError(
        `AOT: "${name}" is a list's item, which can't be set`,
        `copy what you need into a let: let value = ${name}.value;`,
      );
    }
    throw aotError(
      local.counter
        ? `AOT: "${name}" is a loop's counter, which only the loop sets`
        : `AOT: "${name}" can't be assigned: only a \`let\` can`,
      local.counter
        ? `copy it into a let of its own first: let at = ${name};`
        : `declare it with let to change it: let ${name} = …;`,
    );
  }

  // What it is set to, as one expression: `x += e` is `x + e`, and `x++` is `x + 1`.
  const {loc} = expression;
  let valueNode: t.Expression;
  if (expression.type === 'UpdateExpression') {
    valueNode = {
      type: 'BinaryExpression',
      operator: expression.operator === '++' ? '+' : '-',
      left: target,
      right: {type: 'NumericLiteral', value: 1},
      loc,
    };
  } else if (expression.operator === '=') {
    valueNode = expression.right;
  } else {
    const operator = expression.operator.slice(0, -1);
    valueNode =
      operator === '&&' || operator === '||' || operator === '??'
        ? {
            type: 'LogicalExpression',
            operator,
            left: target,
            right: expression.right,
            loc,
          }
        : {
            type: 'BinaryExpression',
            operator: operator as t.BinaryExpression['operator'],
            left: target,
            right: expression.right,
            loc,
          };
  }

  const holds = (what: string): Error =>
    aotError(
      `AOT: "${name}" holds ${what}, so it can only be set to ${what === 'a string' ? 'strings' : what === 'a boolean' ? 'booleans' : 'numbers'}`,
      `a let keeps the kind of value it starts with; declare another let for a value of another kind.`,
    );
  const localName = local.name!;

  // A string is built in the local's buffer, which may be read to build it.
  if (localShape(local) === 'string') {
    if (buildsText(valueNode, environment)) {
      return {
        kind: 'assignLocal',
        name: localName,
        value: {kind: 'string', value: '', type: STRING},
        text: lowerText(valueNode, environment),
      };
    }
    const value = lowerExpr(valueNode, environment);
    if (shapeOf(value) !== 'string') throw holds('a string');
    whenTyped(() => {
      if (value.kind === 'string') {
        checkConstantFits(
          {parts: [{kind: 'literal', text: value.value}]},
          `local "${name}"`,
        );
      }
    });
    return {kind: 'assignLocal', name: localName, value};
  }

  const holdsBoolean = localShape(local) === 'bool';
  const lowered = lowerSource(
    valueNode,
    storeEnvironment(environment, () => is64BitLocal(local)),
  );
  const shape = shapeOf(lowered.expression);
  if (holdsBoolean ? shape !== 'bool' : shape === 'bool') {
    throw holds(holdsBoolean ? 'a boolean' : 'a number');
  }
  if (shape === 'string') throw holds('a number');
  if (!holdsBoolean) {
    recordStore(lowered.source, local.assignable, local, environment);
  }
  whenTyped(() =>
    checkStored(
      lowered.expression,
      {slotType: local.slotKind, isBoolean: holdsBoolean},
      `local "${name}"`,
    ),
  );
  return {
    kind: 'assignLocal',
    name: localName,
    value: storeValue(lowered.expression, () => local.slotKind),
  };
}

/**
 * The environment an updater's body reads: its parameter names the state's current value. A list's is the list,
 * an object's its fields, and a scalar's a read of its slot.
 *
 * @param target  The state set.
 * @param updater  The updater.
 * @param environment  The handler's environment.
 *
 * @returns The body's environment.
 */
function updaterEnvironment(
  target: StateRecord | RecordState,
  updater: FunctionNode,
  environment: Env,
): Env {
  const previousName = (updater.params[0] as t.Identifier | undefined)?.name;
  if (!previousName) return environment;

  // The parameter hides any local or state of its name.
  const locals = new Map<string, Local>(environment.locals);
  locals.delete(previousName);
  const state = new Map(environment.state);
  state.delete(previousName);
  if (target.kind === 'list') {
    return {
      ...environment,
      locals,
      state: state.set(previousName, target),
    };
  }
  if (target.kind === 'record') {
    return {
      ...environment,
      locals,
      state,
      constants: {...environment.constants, [previousName]: target.value},
    };
  }

  const previous = stateRead(target, true);
  locals.set(
    previousName,
    holdLater(
      {
        source: {
          kind: 'state',
          state: target,
          latest: true,
          location: undefined,
        },
        expression: previous,
      },
      shapeOf(previous),
      () => ({
        slotKind: target.slotKind,
        isBoolean: target.isBoolean,
        ...(target.widened === 'number' ? {isLiteral: true} : {}),
      }),
    ),
  );
  return {...environment, locals, state};
}

/**
 * Lowers a setter given an updater with a block body: the body runs in place, and each `return next` sets the
 * state through an updater of its own, then leaves the body.
 *
 * @param setter  The setter's name.
 * @param target  The state set.
 * @param updater  The updater.
 * @param environment  The handler's environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 * @param what  What the updater is, for errors.
 *
 * @returns The statements.
 */
function inlineUpdater(
  setter: string,
  target: StateRecord | RecordState,
  updater: FunctionNode & {body: t.BlockStatement},
  environment: Env,
  state: StateTable,
  context: StatementContext,
  what?: string,
): IrStmt[] {
  const statements = updaterStatements(
    setter,
    updater,
    target.kind === 'list',
    what,
  );
  const {helperList, usedReturn} = context;
  context.helperList = statements;
  context.usedReturn = false;
  try {
    const lowered = lowerStmts(
      statements,
      updaterEnvironment(target, updater, environment),
      state,
      context,
    );
    return context.usedReturn ? [{kind: 'block', body: lowered}] : lowered;
  } finally {
    context.helperList = helperList;
    context.usedReturn = usedReturn;
  }
}

/**
 * Lowers a dispatch: the reducer runs in place as an updater, its state parameter reading the state and its action
 * parameter bound to what is dispatched. Branches the action's constant fields rule out are dropped first.
 *
 * @param dispatch  The dispatch's name.
 * @param target  The state it sets.
 * @param reducer  The state's reducer.
 * @param action  What is dispatched.
 * @param environment  The handler's environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The statements.
 */
function inlineReducer(
  dispatch: string,
  target: StateRecord | RecordState,
  {name, functionNode}: Reducer,
  action: t.CallExpression['arguments'][number] | undefined,
  environment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] {
  const [stateParameter, actionParameter] =
    functionNode.params as t.Identifier[];
  if (!action || action.type === 'SpreadElement') {
    throw aotError(
      `AOT: ${dispatch} must be given an action`,
      `pass the action itself: ${dispatch}({type: 'increment'}).`,
    );
  }

  // An action that picks between two at run time dispatches each in a branch of its own.
  const choice = actionChoice(
    action as t.Expression,
    foldScope(environment, environment.constants ?? {}),
  );
  if (choice) {
    const dispatchOf = (picked: t.Expression) =>
      inlineReducer(
        dispatch,
        target,
        {name, functionNode},
        picked,
        environment,
        state,
        context,
      );
    return [
      {
        kind: 'if',
        test: lowerExprWide(choice.test, environment),
        consequent: dispatchOf(choice.whenTrue),
        alternate: dispatchOf(choice.whenFalse),
      },
    ];
  }

  const bodyEnvironment = actionEnvironment(
    actionParameter?.name,
    action as t.Expression,
    environment,
  );
  const statements: t.Statement[] =
    functionNode.body.type === 'BlockStatement'
      ? functionNode.body.body
      : [{type: 'ReturnStatement', argument: functionNode.body}];
  const unpruned = {
    type: 'ArrowFunctionExpression',
    params: stateParameter ? [stateParameter] : [],
    body: {type: 'BlockStatement', body: statements, directives: []},
    loc: functionNode.loc,
  } as unknown as FunctionNode & {body: t.BlockStatement};
  const readEnvironment = updaterEnvironment(target, unpruned, bodyEnvironment);
  const updater = {
    ...unpruned,
    body: {
      ...unpruned.body,
      body: prunedStatements(
        statements,
        foldScope(readEnvironment, readEnvironment.constants ?? {}),
      ),
    },
  };
  return inlineUpdater(
    dispatch,
    target,
    updater,
    bodyEnvironment,
    state,
    context,
    `reducer "${name}"`,
  );
}

/**
 * Whether an expression reads what changes at once: a field, a ref's `current`, or what a getter or a method gives.
 *
 * @param node  The expression.
 *
 * @returns Whether it does.
 */
function readsChanging(node: t.Node): boolean {
  // A field is kept as `store::count`, a name no local can have.
  if (node.type === 'Identifier') return node.name.includes('::');
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.property.name === 'current'
  ) {
    return true;
  }
  // A getter or a method may read any field, and a method may set one.
  if (
    node.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    methodOf(node.callee.name) !== undefined
  ) {
    return true;
  }
  if (isFn(node)) return false;
  return (types.VISITOR_KEYS[node.type] ?? []).some(key => {
    const child = (node as unknown as Record<string, unknown>)[key];
    return (Array.isArray(child) ? child : [child]).some(
      each =>
        each !== null &&
        typeof each === 'object' &&
        typeof (each as t.Node).type === 'string' &&
        readsChanging(each as t.Node),
    );
  });
}

/**
 * Whether an argument that reads a field can be held in a const: it gives a number, a boolean or a string, not a
 * list, an object or a function.
 *
 * @param node  The argument.
 * @param environment  The expression environment.
 *
 * @returns Whether it can.
 */
function holdsScalar(node: t.Node, environment: Env): boolean {
  switch (node.type) {
    case 'Identifier':
      return environment.state.get(node.name)?.kind === 'scalar';
    case 'MemberExpression': {
      if (
        node.computed &&
        node.object.type === 'Identifier' &&
        environment.state.get(node.object.name)?.kind === 'list'
      ) {
        const list = environment.state.get(node.object.name) as ListState;
        return Boolean(list.struct.plain);
      }
      return !node.computed || node.object.type !== 'MemberExpression';
    }
    case 'ObjectExpression':
    case 'ArrayExpression':
    case 'SpreadElement':
      return false;
    default:
      return !isFn(node);
  }
}

/** Counts the locals made to hold a method's arguments. */
let heldCount = 0;

/**
 * A statement whose method call has arguments that read a field or a ref, with each held in a const before it. A
 * method's parameters stand for what they are passed, and a field changes as soon as it is set, so its body would
 * read the field again after changing it. Only a statement with one method call is changed, as holding the
 * arguments of a later call would read them before an earlier one ran.
 *
 * @param statement  The statement.
 * @param environment  The expression environment.
 *
 * @returns The consts and the statement, or null when nothing needs holding.
 */
function heldArguments(
  statement: t.Statement,
  environment: Env,
): t.Statement[] | null {
  const evaluated =
    statement.type === 'ExpressionStatement'
      ? statement.expression
      : statement.type === 'ReturnStatement'
        ? statement.argument
        : statement.type === 'VariableDeclaration' &&
            statement.declarations.length === 1
          ? statement.declarations[0].init
          : null;
  if (!evaluated) return null;

  // The method calls the statement makes, outside functions written in it and other calls' arguments.
  const calls: t.CallExpression[] = [];
  const visit = (node: t.Node): void => {
    if (isFn(node)) return;
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      methodOf(node.callee.name) !== undefined
    ) {
      calls.push(node);
      return;
    }
    for (const key of types.VISITOR_KEYS[node.type] ?? []) {
      const child = (node as unknown as Record<string, unknown>)[key];
      for (const each of Array.isArray(child) ? child : [child]) {
        if (each && typeof each === 'object' && 'type' in each) {
          visit(each as t.Node);
        }
      }
    }
  };
  visit(evaluated);
  if (calls.length !== 1) return null;
  const [call] = calls;
  const callee = call.callee as t.Identifier;

  const declarations: t.Statement[] = [];
  const callArguments = call.arguments.map((argument, index) => {
    if (
      argument.type === 'SpreadElement' ||
      !readsChanging(argument) ||
      !holdsScalar(argument, environment)
    ) {
      return argument;
    }
    const name = `${callee.name}@argument${index + 1}#${heldCount++}`;
    declarations.push({
      type: 'VariableDeclaration',
      kind: 'const',
      declarations: [
        {
          type: 'VariableDeclarator',
          id: {type: 'Identifier', name},
          init: argument,
        },
      ],
      loc: argument.loc,
    } as t.VariableDeclaration);
    return {type: 'Identifier', name, loc: argument.loc} as t.Identifier;
  });
  if (!declarations.length) return null;
  // The statement is shared by every call of the function it is in, so the call is replaced in a copy.
  return [
    ...declarations,
    replacedOnPath(statement, call, {...call, arguments: callArguments}),
  ];
}

/**
 * A node with one node under it replaced, copying only the nodes on the way to it.
 *
 * @param node  The node.
 * @param target  The node to replace.
 * @param replacement  What takes its place.
 *
 * @returns The node, or a copy of it.
 */
function replacedOnPath<Node extends t.Node>(
  node: Node,
  target: t.Node,
  replacement: t.Node,
): Node {
  if ((node as t.Node) === target) return replacement as Node;
  let copy: Node | null = null;
  for (const key of types.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    const replace = (each: unknown): unknown =>
      each && typeof each === 'object' && 'type' in each
        ? replacedOnPath(each as t.Node, target, replacement)
        : each;
    const next = Array.isArray(child) ? child.map(replace) : replace(child);
    const isChanged = Array.isArray(child)
      ? child.some((each, index) => each !== (next as unknown[])[index])
      : next !== child;
    if (isChanged) {
      copy ??= {...node};
      (copy as unknown as Record<string, unknown>)[key] = next;
    }
  }
  return copy ?? node;
}

/**
 * Inlines a handler-statement call to a function: binds the call's args to its params, then lowers its body here,
 * in the current context. A helper's body is lowered in the current env and state; a function written elsewhere
 * (a prop, a context value, one written in a handler) in the env and state it was written in. A `return` in it
 * leaves the function, which becomes a block.
 *
 * @param called  The function.
 * @param callArguments  The call's arguments.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The function's body as statements.
 */
function inlineHelperCall(
  called: CalledFunction,
  callArguments: t.CallExpression['arguments'],
  environment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] {
  const {name, helper, home} = called;
  // An expression body is a single statement.
  const body = helper.body;
  const statements: t.Statement[] =
    body.type === 'BlockStatement'
      ? body.body
      : [{type: 'ExpressionStatement', expression: body}];

  const {helperList, usedReturn} = context;
  context.helperList = statements;
  context.usedReturn = false;
  try {
    const lowered = lowerStmts(
      statements,
      helperEnvironment(name, helper, callArguments, environment, state, home),
      home?.state ?? state,
      context,
    );
    // Its parameters stand for the values it is called with, so they hold none of their own.
    const parameters: IrStmt[] = helper.params.flatMap(parameter =>
      parameter.type === 'Identifier'
        ? [{kind: 'debugName', name: parameter.name}]
        : [],
    );
    return context.usedReturn || parameters.length
      ? [{kind: 'block', body: [...parameters, ...lowered]}]
      : lowered;
  } finally {
    context.helperList = helperList;
    context.usedReturn = usedReturn;
  }
}

/**
 * Whether a name holds no value: a prop or a context value given none, or a constant `undefined` or `null`.
 *
 * @param name  The name.
 * @param environment  The expression environment.
 *
 * @returns Whether it does.
 */
function holdsNothing(name: string, environment: Env): boolean {
  if (environment.locals.has(name) || environment.state.has(name)) {
    return false;
  }
  const constants = environment.constants ?? {};
  return hasBinding(constants, name) && constants[name] == null;
}

/**
 * The refusal for a call to a name that is no function the compiler can follow, saying what the name is.
 *
 * @param name  The name called.
 * @param environment  The expression environment.
 *
 * @returns The error, for the caller to throw.
 */
function notCallable(name: string, environment: Env): AotError {
  const passed = environment.passed?.get(name);
  if (passed && holdsNothing(name, environment)) {
    return aotError(
      `AOT: ${passed} is called, but holds no function`,
      'give it a function where it is passed, or call it as `' +
        name +
        '?.()` so that nothing happens when there is none.',
    );
  }
  if (passed) {
    return aotError(
      `AOT: ${passed} is called, but holds no function the compiler can follow`,
      'pass a function written in place, a useCallback, or a function the caller was given itself. A function ' +
        "picked while the app runs (`dark ? onA : onB`) can't be followed: pass one function that picks, " +
        '`() => { if (dark) onA(); else onB(); }`.',
    );
  }
  return aotError(
    `AOT: "${name}" is not a known state setter`,
    `a handler can only call a setter from this component's own useState (e.g. setCount), ` +
      `a ref write, updateVector(…), Animated…start(), or a function the compiler can follow. "${name}" isn't ` +
      `one of those — arbitrary functions (fetch) can't be lowered.`,
  );
}

/**
 * Whether an expression names a function the compiler follows: a prop or context value, a useCallback, a helper,
 * or one written in a handler.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns Whether it does.
 */
function namesFunction(node: t.Node, environment: Env): boolean {
  if (node.type !== 'Identifier' || hidesFunction(node.name, environment)) {
    return false;
  }
  return Boolean(
    environment.functions?.has(node.name) ||
    environment.functionProps?.has(node.name) ||
    environment.callbacks?.has(node.name) ||
    environment.helpers?.has(node.name),
  );
}

/**
 * A test with each function it checks for settled: `if (onDone)` reads as true when the component was given a
 * function and false when it was given none. A `!`, `&&` or `||` over a settled side settles too.
 *
 * @param test  The test.
 * @param environment  The expression environment.
 *
 * @returns The test.
 */
function settledFunctionTest(
  test: t.Expression,
  environment: Env,
): t.Expression {
  const literal = (value: boolean) =>
    ({type: 'BooleanLiteral', value, loc: test.loc}) as t.BooleanLiteral;
  if (namesFunction(test, environment)) return literal(true);
  if (
    test.type === 'Identifier' &&
    environment.passed?.has(test.name) &&
    holdsNothing(test.name, environment)
  ) {
    return literal(false);
  }
  if (test.type === 'UnaryExpression' && test.operator === '!') {
    const argument = settledFunctionTest(test.argument, environment);
    return argument.type === 'BooleanLiteral'
      ? literal(!argument.value)
      : {...test, argument};
  }
  if (
    test.type === 'LogicalExpression' &&
    (test.operator === '&&' || test.operator === '||')
  ) {
    const left = settledFunctionTest(test.left, environment);
    const right = settledFunctionTest(test.right, environment);
    if (left.type === 'BooleanLiteral') {
      const decides = test.operator === '&&' ? !left.value : left.value;
      return decides ? left : right;
    }
    return {...test, left, right};
  }
  return test;
}

/** The console methods a package can call, as Flow A has them. */
const CONSOLE_METHODS = new Set(['log', 'warn', 'error']);

/**
 * Whether a call is `console.log`, `console.warn` or `console.error`, on the global console: not a local, a state
 * or a constant of that name.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 *
 * @returns True when it is.
 */
function isConsoleCall(call: t.CallExpression, environment: Env): boolean {
  const {callee} = call;
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    callee.object.type !== 'Identifier' ||
    callee.object.name !== 'console' ||
    callee.property.type !== 'Identifier' ||
    environment.locals.has('console') ||
    environment.state.has('console') ||
    'console' in (environment.constants ?? {})
  ) {
    return false;
  }
  if (!CONSOLE_METHODS.has(callee.property.name)) {
    throw aotError(
      `AOT: console.${callee.property.name} is not supported`,
      'a package has console.log, console.warn and console.error, each one line in the host log.',
    );
  }
  return true;
}

/**
 * Lowers one handler ExpressionStatement: a state setter, ref mutation, timer, updateVector, helper call, or
 * Animated.*(...).start() / .stop() (see lowerHandlerExpr, the located entry point).
 *
 * @param expression  The statement's expression.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The statements.
 */
function lowerHandlerExprImpl(
  expression: t.Expression,
  handlerEnvironment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] {
  const environment = handlerEnvironment.outsideRender
    ? handlerEnvironment
    : {...handlerEnvironment, outsideRender: true};
  // `Sensors.setLed(on)`: a native method called for what it does.
  if (expression.type === 'CallExpression') {
    const nativeCallee = nativeCalleeOf(expression, environment);
    if (nativeCallee) {
      return [
        {
          kind: 'callNative',
          call: lowerNativeCall(expression, nativeCallee, environment),
        },
      ];
    }
  }

  // console.log / warn / error(…) → one line for the host's log.
  if (
    expression.type === 'CallExpression' &&
    isConsoleCall(expression, environment)
  ) {
    const text = lowerLogText(expression.arguments, environment);
    return context.output.release ? [] : [{kind: 'log', text}];
  }

  // Alert.alert(…) → its dialog is built under the root, and the call sets the state that shows it.
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'Identifier' &&
    expression.callee.name === ALERT_CALL
  ) {
    const raised = raiseAlert(expression, environment, state, context.output);
    return lowerHandlerExprImpl(
      raised.setter,
      raised.environment,
      raised.state,
      context,
    );
  }

  // updateVector(ref, shapes, dirtyRect?) — imperative vector redraw (no update).
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'Identifier' &&
    expression.callee.name === 'updateVector'
  ) {
    return [lowerUpdateVector(expression, environment, context)];
  }

  // scrollTo(ref.current, {x, y}) — scrolls a ScrollView, its position dropped.
  if (isScrollToCall(expression)) {
    return [lowerScrollTo(expression as t.CallExpression, environment)];
  }

  // Keyboard.dismiss() — blurs the focused TextInput.
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'Identifier' &&
    expression.callee.name === KEYBOARD_DISMISS_CALL
  ) {
    return [{kind: 'dismissKeyboard'}];
  }

  // focus(ref.current) and blur() — move or drop the focus.
  if (isFocusCall(expression, FOCUS_CALL)) {
    return [lowerFocus(expression as t.CallExpression, environment)];
  }
  if (isFocusCall(expression, BLUR_CALL)) {
    return [lowerBlur(expression as t.CallExpression)];
  }

  // setInterval / setTimeout(cb, ms) → register a host-tick timer (the returned id is discarded here).
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'Identifier' &&
    (expression.callee.name === 'setInterval' ||
      expression.callee.name === 'setTimeout')
  ) {
    return [
      {
        kind: 'startTimer',
        timer: lowerTimer(expression, environment, state, context),
        idLocal: null,
      },
    ];
  }

  // clearInterval / clearTimeout(id) → deactivate the timer slot.
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'Identifier' &&
    (expression.callee.name === 'clearInterval' ||
      expression.callee.name === 'clearTimeout')
  ) {
    return [
      {
        kind: 'clearTimer',
        id: asInt(lowerExpr(expression.arguments[0], environment)),
      },
    ];
  }

  // `x = …`, `x += …` and `x++` on a local, which must be a `let`.
  const assigned =
    expression.type === 'AssignmentExpression'
      ? expression.left
      : expression.type === 'UpdateExpression'
        ? expression.argument
        : null;
  if (assigned?.type === 'Identifier') {
    const local = environment.locals.get(assigned.name);
    if (local) {
      return [
        lowerLocalAssign(
          expression as t.AssignmentExpression | t.UpdateExpression,
          assigned,
          local,
          environment,
        ),
      ];
    }
  }

  // `ref.current = expr` / `ref.current += expr` — a value ref write; does NOT trigger a re-render.
  if (expression.type === 'AssignmentExpression') {
    const ref = refTarget(expression.left, environment);
    if (!ref) {
      throw new Error(
        'AOT: a handler can only assign a `let`, a field or `ref.current`',
      );
    }

    // Lower the right side; the typing pass works out the write, once it knows the ref's width.
    const value = lowerSource(
      expression.right,
      storeEnvironment(environment, () => is64BitSlot(ref)),
    );
    if (ref.kind === 'value' && ref.slotKind !== 'float') {
      recordStore(value.source, ref.slotName, ref, environment);
    }
    const statement = {kind: 'writeRef', ref} as Extract<
      IrStmt,
      {kind: 'writeRef'}
    >;
    setLater(statement, ['operator', 'value'], () =>
      typedRefWrite(expression, ref, value, environment),
    );
    return [statement];
  }

  // `ref.current++` / `ref.current--`; a whole-number ref steps through the checked `+ 1` / `- 1`.
  if (expression.type === 'UpdateExpression') {
    const ref = refTarget(expression.argument, environment);
    if (!ref) {
      throw new Error(
        'AOT: a handler can only use ++/-- on a `let` local or `ref.current`',
      );
    }

    if (ref.slotKind === 'int' || ref.slotKind === 'i64') {
      const {operator} = expression;
      return [
        {
          kind: 'writeRef',
          ref,
          operator: '=',
          value: typedLater('number', () => ({
            kind: 'helper',
            helper: operator === '++' ? 'add' : 'sub',
            bits: ref.slotKind === 'i64' ? 64 : 32,
            callArguments: [
              refRead(ref),
              {kind: 'number', value: 1, type: INT},
            ],
            type: refType(ref),
          })),
        },
      ];
    }

    return [{kind: 'stepRef', ref, operator: expression.operator}];
  }

  // `anim.stop()` freezes each driven value; the cancel reports !finished, which ends any sequence or loop chain.
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'MemberExpression' &&
    (expression.callee.property as t.Identifier).name === 'stop' &&
    isAnimatedCall(resolveAnim(expression.callee.object, environment))
  ) {
    return [
      {
        kind: 'stopAnimations',
        handles: [...animValues(expression.callee.object, environment)],
        waitOwner: stopWaitOwner(
          expression.callee.object,
          environment,
          context,
        ),
      },
    ];
  }

  // Animated.*(…).start(), atomic or composed, is native-driven, so it sets no state and needs no update.
  if (
    expression.type === 'CallExpression' &&
    expression.callee.type === 'MemberExpression' &&
    (expression.callee.property as t.Identifier).name === 'start'
  ) {
    return [lowerAnimateStart(expression, environment, state, context)];
  }

  // A stored callback's call, or a callback store's method.
  const stored =
    storedCallOf(expression, environment) ??
    lowerStoreMethod(expression, environment, state, context);
  if (stored) return stored;

  // `todos.push(todo)` on a list field: its setter given the new list.
  const listChange = listFieldChangeOf(expression, environment);
  if (listChange) {
    return lowerHandlerExprImpl(listChange, environment, state, context);
  }

  // `onDone?.()`: the function it names, or nothing when the prop or context value holds none.
  if (
    expression.type === 'OptionalCallExpression' &&
    expression.callee.type === 'Identifier'
  ) {
    const called = calledFunctionOf(expression.callee.name, environment);
    if (called) {
      return inlineHelperCall(
        called,
        expression.arguments,
        environment,
        state,
        context,
      );
    }
    if (holdsNothing(expression.callee.name, environment)) return [];
    throw notCallable(expression.callee.name, environment);
  }

  // What is left must be a plain call: to a function or a state setter.
  if (
    expression.type !== 'CallExpression' ||
    expression.callee.type !== 'Identifier'
  ) {
    throw aotError(
      'AOT: a handler cannot hold this statement',
      'a handler holds state setter calls, `ref.current` writes, locals, `if`, `switch` and loops, timers, calls ' +
        'to helpers, methods and native modules, `Alert.alert`, `Keyboard.dismiss()`, `console.log` and ' +
        '`.start()` or `.stop()` on an animation. The Flow B subset guide lists each under "Handlers".',
    );
  }

  // A call to a helper, a useCallback, a function prop or context value, or a function written in the handler:
  // its body compiled here.
  const called = helperOf(expression, environment);
  if (called) {
    return inlineHelperCall(
      called,
      expression.arguments,
      environment,
      state,
      context,
    );
  }

  // A state setter. Flag the state change, which tells the caller to re-apply state once the body is done.
  const targetState =
    state.bySetter.get(expression.callee.name) ??
    environment.fields?.bySetter.get(expression.callee.name);
  if (!targetState) throw notCallable(expression.callee.name, environment);

  if (targetState.field) {
    if (environment.workedInRender) {
      throw aotError(
        `AOT: ${
          'slotName' in targetState &&
          targetState.slotName.endsWith(`${FIELD_SEPARATOR}${LET_FIELD}`)
            ? '`let`'
            : 'field'
        } "${targetState.name}" can't be set in render`,
        'a method that sets a field is called from a handler, an effect or a timer. In render, read the field ' +
          'or call a method that only works out a value.',
      );
    }
  } else {
    // Setting a field renders nothing again.
    context.stateChanged = true;
  }
  const setterArgument = expression.arguments[0];

  const setterCall = expression as t.CallExpression & {callee: t.Identifier};

  // An object's updater and reducer read its fields as they are now. A scalar's parameter is marked itself.
  if (
    targetState.kind === 'record' &&
    (targetState.reducer || isFn(setterArgument))
  ) {
    const slots = [
      ...targetState.fields.values(),
      targetState.tag?.state,
      targetState.presence?.state,
    ];
    return readingLatest(
      lowerSetter(setterCall, targetState, environment, state, context),
      new Set(slots.filter(slot => slot !== undefined)),
    );
  }
  if (targetState.kind === 'list' && targetState.field) {
    // The list is named `store::todos` inside; its errors show it as the app writes it.
    try {
      return lowerSetter(setterCall, targetState, environment, state, context);
    } catch (error) {
      const aot = error as AotError;
      if (typeof aot.message === 'string' && aot.message.startsWith('AOT:')) {
        aot.message = fieldDisplay(aot.message);
      }
      throw error;
    }
  }
  return lowerSetter(setterCall, targetState, environment, state, context);
}

/**
 * Lowers a state setter's call: a dispatch, an updater, or the new value itself.
 *
 * @param expression  The call.
 * @param targetState  The state it sets.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The statements.
 */
function lowerSetter(
  expression: t.CallExpression & {callee: t.Identifier},
  targetState: StateRecord | RecordState,
  environment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] {
  const setterArgument = expression.arguments[0];

  // A dispatch runs the reducer. Its reads of the state are an updater's, so inside a loop only the list rule holds.
  if (targetState.reducer && !isReturnSet(expression)) {
    if (context.loops?.length) {
      checkLoopSetter(
        expression.callee.name,
        targetState,
        undefined,
        environment,
        context.loops,
      );
    }
    return inlineReducer(
      expression.callee.name,
      targetState,
      targetState.reducer,
      setterArgument,
      environment,
      state,
      context,
    );
  }

  // A field is set at once, so a loop reads what its last visit left.
  if (context.loops?.length && !isReturnSet(expression) && !targetState.field) {
    checkLoopSetter(
      expression.callee.name,
      targetState,
      setterArgument,
      environment,
      context.loops,
    );
  }

  // An updater with a block body runs here, each `return next` setting the state.
  if (isFn(setterArgument) && setterArgument.body.type === 'BlockStatement') {
    return inlineUpdater(
      expression.callee.name,
      targetState,
      setterArgument as FunctionNode & {body: t.BlockStatement},
      environment,
      state,
      context,
    );
  }

  // A field that holds callbacks takes callbacks.
  if (targetState.kind === 'list' && callbacksOf(targetState)) {
    return lowerCallbackListSet(
      targetState,
      setterArgument,
      environment,
      state,
    );
  }
  if (targetState.kind === 'scalar' && targetState.callbacks) {
    return [
      {
        kind: 'setState',
        state: targetState,
        value: callbackValue(
          setterArgument,
          targetState.callbacks,
          environment,
          state,
          targetState.name,
          true,
        ),
      },
    ];
  }

  // A state that can hold null: whether it holds a value, then the value.
  const given = isFn(setterArgument)
    ? (setterArgument.body as t.Node)
    : setterArgument;
  if (
    targetState.kind !== 'list' &&
    !targetState.presence &&
    given &&
    nullishOf(given, foldScope(environment, environment.constants ?? {}))
  ) {
    throw aotError(
      `AOT: state "${targetState.name}" is set to null here, but its component never starts or sets it to null`,
      'a state keeps a slot for null when its own component starts it as null or sets it to null, or when its ' +
        'type allows it: useState<number | null>(…).',
    );
  }
  if (targetState.kind !== 'list' && targetState.presence) {
    const updater = isFn(setterArgument) ? setterArgument : null;
    return lowerNullableSet(
      targetState,
      updater ? (updater.body as t.Expression) : setterArgument,
      updater
        ? updaterEnvironment(targetState, updater, environment)
        : environment,
    );
  }

  if (targetState.kind === 'list') {
    // setItems(prev => …): the parameter names the list.
    if (isFn(setterArgument)) {
      const {itemName: previousName, body} = itemCallback(
        setterArgument,
        `${expression.callee.name}'s updater`,
      );
      if (!previousName) {
        return lowerListOp(targetState, body, environment);
      }
      return lowerListOp(
        targetState,
        body,
        {
          ...environment,
          state: new Map(environment.state).set(previousName, targetState),
        },
        previousName,
      );
    }
    return lowerListOp(targetState, setterArgument, environment);
  }

  // An object setter writes each field; setP(prev => …) binds the parameter to the object.
  if (targetState.kind === 'record') {
    if (isFn(setterArgument)) {
      return lowerRecordSet(
        targetState,
        setterArgument.body as t.Expression,
        updaterEnvironment(targetState, setterArgument, environment),
        RECORD_LOWERING,
      );
    }
    return lowerRecordSet(
      targetState,
      setterArgument,
      environment,
      RECORD_LOWERING,
    );
  }

  // A scalar setter takes either an updater function or the new value itself.
  if (
    setterArgument &&
    (setterArgument.type === 'ArrowFunctionExpression' ||
      setterArgument.type === 'FunctionExpression')
  ) {
    // setState(prev => expr): the param reads the current value, and the result is assigned.
    return [
      lowerScalarSet(
        targetState,
        setterArgument.body as t.Expression,
        updaterEnvironment(targetState, setterArgument, environment),
      ),
    ];
  }

  return [lowerScalarSet(targetState, setterArgument, environment)];
}

/**
 * Lowers a write to a state that can hold null. Null or undefined clears it: no value, and its slots back to 0, ''
 * or false. A ternary with a null side sets the side its test picks. Anything else is the value, and it holds one,
 * or holds one when the value read does.
 *
 * @param target  The state.
 * @param valueNode  The new value.
 * @param environment  The expression environment.
 *
 * @returns The writes.
 */
function lowerNullableSet(
  target: ScalarState | RecordState,
  valueNode: t.Node | undefined,
  environment: Env,
): IrStmt[] {
  const presence = target.presence!;
  const scope = foldScope(environment, environment.constants ?? {});
  const holds = (value: boolean): IrStmt =>
    lowerScalarSet(
      presence.state,
      {type: 'BooleanLiteral', value} as t.BooleanLiteral,
      environment,
    );
  const isNullish = (node: t.Node) => nullishOf(node, scope) !== null;

  if (!valueNode || isNullish(valueNode)) {
    const cleared = (field: ScalarState): IrStmt =>
      lowerScalarSet(
        field,
        (field.slotKind === 'string'
          ? {type: 'StringLiteral', value: ''}
          : field.isBoolean
            ? {type: 'BooleanLiteral', value: false}
            : {type: 'NumericLiteral', value: 0}) as t.Expression,
        environment,
      );
    const fields =
      target.kind === 'record' ? [...target.fields.values()] : [target];
    return [holds(false), ...fields.map(cleared)];
  }

  // A value that can be missing, here or down one of its branches.
  const canBeMissing = (node: t.Node): boolean =>
    isNullish(node) ||
    statePresenceOf(node, environment) !== null ||
    (node.type === 'ConditionalExpression' &&
      (canBeMissing(node.consequent) || canBeMissing(node.alternate))) ||
    (node.type === 'LogicalExpression' &&
      ((node.operator !== '??' && canBeMissing(node.left)) ||
        canBeMissing(node.right)));

  // A choice between values, one of which can be missing, sets the one it picks.
  const choice =
    valueNode.type === 'ConditionalExpression' &&
    (canBeMissing(valueNode.consequent) || canBeMissing(valueNode.alternate))
      ? {
          test: valueNode.test,
          whenTrue: valueNode.consequent,
          whenFalse: valueNode.alternate,
        }
      : valueNode.type === 'LogicalExpression' &&
          valueNode.operator !== '??' &&
          (canBeMissing(valueNode.left) || canBeMissing(valueNode.right))
        ? {
            test: valueNode.left,
            whenTrue:
              valueNode.operator === '&&' ? valueNode.right : valueNode.left,
            whenFalse:
              valueNode.operator === '&&' ? valueNode.left : valueNode.right,
          }
        : null;
  if (choice) {
    // A test that folds sets the side it picks.
    const known = knownTest(choice.test, scope);
    if (known !== null) {
      return lowerNullableSet(
        target,
        known ? choice.whenTrue : choice.whenFalse,
        environment,
      );
    }
    const narrowing = narrowOn(choice.test, environment);
    return [
      {
        kind: 'if',
        test: lowerExprWide(choice.test, environment),
        consequent: lowerNullableSet(
          target,
          choice.whenTrue,
          narrowed(environment, narrowing.whenTrue),
        ),
        alternate: lowerNullableSet(
          target,
          choice.whenFalse,
          narrowed(environment, narrowing.whenFalse),
        ),
      },
    ];
  }

  if (valueNode.type === 'LogicalExpression' && valueNode.operator === '??') {
    // `(a && b) ?? fallback` and the like set the fallback down each branch.
    const split = splitFallback(valueNode, canBeMissing);
    if (split) return lowerNullableSet(target, split, environment);

    // `source ?? fallback`, where the fallback can be missing too: the source while it holds a value.
    const {left, right} = valueNode;
    if (canBeMissing(right)) {
      const sourcePresent = statePresenceOf(left, environment);
      if (sourcePresent) {
        return [
          {
            kind: 'if',
            test: sourcePresent,
            consequent: lowerNullableSet(target, left, environment),
            alternate: lowerNullableSet(target, right, environment),
          },
        ];
      }
      if (isNullish(left)) return lowerNullableSet(target, right, environment);
      if (!canBeMissing(left)) {
        return lowerNullableSet(target, left, environment);
      }
      throw aotError(
        `AOT: state "${target.name}" is set to a ?? that can't tell when its left side is null`,
        'write it as a ternary: x !== null ? x : fallback.',
      );
    }
  }

  const present = statePresenceOf(valueNode, environment);
  const writes =
    target.kind === 'record'
      ? lowerRecordSet(target, valueNode, environment, RECORD_LOWERING)
      : [lowerScalarSet(target, valueNode, environment)];
  if (!present) return [...writes, holds(true)];
  return [
    {
      kind: 'setState',
      state: presence.state,
      value: storeValue(present, () => presence.state.slotKind),
    },
    ...writes,
  ];
}

/**
 * An expression with one node inside it replaced.
 *
 * @param node  The expression.
 * @param target  The node to replace.
 * @param replacement  What takes its place.
 *
 * @returns The expression, copied where it changed.
 */
function withReplaced<Node>(
  node: Node,
  target: t.Node,
  replacement: t.Node,
): Node {
  if ((node as unknown) === target) return replacement as unknown as Node;
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    return node.map(each =>
      withReplaced(each, target, replacement),
    ) as unknown as Node;
  }
  const copy: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(node)) {
    copy[key] = POSITION_KEYS.has(key)
      ? child
      : withReplaced(child, target, replacement);
  }
  return copy as Node;
}

/**
 * The statements that append callbacks to a callback list.
 *
 * @param list  The list.
 * @param values  The callbacks.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 *
 * @returns One append for each.
 */
function appendCallbacks(
  list: ListState,
  values: (t.Node | null)[],
  environment: Env,
  state: StateTable,
): IrStmt[] {
  const [field] = list.struct.fields;
  return values.map(value => {
    if (!value || value.type === 'SpreadElement') {
      throw aotError(
        `AOT: "${list.name}" can only spread itself, first: [...handlers, handler]`,
      );
    }
    return {
      kind: 'appendItem',
      list,
      values: [
        {
          field,
          value: callbackValue(
            value,
            field.callbacks!,
            environment,
            state,
            list.name,
          ),
        },
      ],
    };
  });
}

/**
 * Lowers what a callback list is set to: itself, itself with callbacks added, a new array of callbacks, or itself
 * filtered.
 *
 * @param list  The list.
 * @param next  Its next value.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 *
 * @returns The statements.
 */
function lowerCallbackListSet(
  list: ListState,
  next: t.Node,
  environment: Env,
  state: StateTable,
): IrStmt[] {
  const names = (node: t.Node): boolean =>
    callbackListOf(node, environment) === list;
  if (names(next)) return [];
  if (next.type === 'ArrayExpression') {
    const [first, ...rest] = next.elements;
    if (first?.type === 'SpreadElement') {
      if (!names(first.argument)) {
        throw aotError(
          `AOT: "${list.name}" can only spread itself, first: [...handlers, handler]`,
        );
      }
      return appendCallbacks(list, rest, environment, state);
    }
    return [
      {kind: 'clearList', list},
      ...appendCallbacks(list, next.elements, environment, state),
    ];
  }

  // A filter or a toSpliced of the list itself, read through a name the list is bound to.
  const chain = listChainOf(next as t.CallExpression['arguments'][number]);
  const base =
    chain?.base ??
    (next.type === 'CallExpression' && next.callee.type === 'MemberExpression'
      ? next.callee.object
      : null);
  if (base && names(base)) {
    const listName = `${list.slotName}@set`;
    return lowerListOp(
      list,
      withReplaced(next, base, {
        type: 'Identifier',
        name: listName,
      } as t.Identifier) as t.CallExpression['arguments'][number],
      {
        ...environment,
        state: new Map(environment.state).set(listName, list),
      },
      listName,
    );
  }
  throw aotError(
    `AOT: unsupported value for "${list.name}", which holds callbacks`,
    'set it to [], to itself with callbacks added, [...handlers, handler], or to itself filtered: ' +
      'handlers.filter(each => each !== handler).',
  );
}

/**
 * Lowers a method of a callback store called as a statement: push, splice and forEach on a callback list, and
 * set, delete and clear on a Map of them.
 *
 * @param expression  The statement's expression.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The statements, or null when it is no such call.
 */
function lowerStoreMethod(
  expression: t.Expression,
  environment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] | null {
  if (!environment.storedCallbacks) return null;
  const mapCall = mapCallOf(expression, environment);
  if (mapCall) {
    const {map, method, callArguments} = mapCall;
    if (method === 'clear' && !callArguments.length) {
      // The lists are only all known once the app is lowered, so each is named when the statement is typed.
      const clear: IrStmt = {kind: 'block', body: []};
      whenTyped(() => {
        (clear as Extract<IrStmt, {kind: 'block'}>).body = [
          ...map.lists.values(),
        ].map(list => ({kind: 'clearList', list}));
      });
      return [clear];
    }
    const list = callArguments.length
      ? callbackListOf(
          {
            type: 'CallExpression',
            callee: {
              type: 'MemberExpression',
              object: (
                (expression as t.CallExpression).callee as t.MemberExpression
              ).object,
              property: {type: 'Identifier', name: 'get'},
              computed: false,
            },
            arguments: [callArguments[0]],
          } as t.CallExpression,
          environment,
        )
      : null;
    if (list && method === 'set' && callArguments.length === 2) {
      return lowerCallbackListSet(list, callArguments[1], environment, state);
    }
    if (list && method === 'delete' && callArguments.length === 1) {
      return [{kind: 'clearList', list}];
    }
    throw aotError(
      `AOT: unsupported call "${map.what}.${method}(…)" on a Map of callbacks`,
      'a Map of callbacks takes get(key), set(key, handlers), delete(key) and clear().',
    );
  }

  if (
    expression.type !== 'CallExpression' ||
    expression.callee.type !== 'MemberExpression' ||
    expression.callee.computed ||
    expression.callee.property.type !== 'Identifier'
  ) {
    return null;
  }
  const list = callbackListOf(expression.callee.object, environment);
  if (!list) return null;
  const method = expression.callee.property.name;
  const callArguments = expression.arguments;
  switch (method) {
    case 'push':
      return appendCallbacks(list, callArguments, environment, state);
    case 'splice': {
      const [start, count] = callArguments;
      if (
        callArguments.length !== 2 ||
        start.type === 'SpreadElement' ||
        staticInt(count, environment) !== 1
      ) {
        throw aotError(
          `AOT: only splice(n, 1) is supported on "${list.name}"`,
          'it removes the callback at n.',
        );
      }
      return [
        {
          kind: 'removeItem',
          list,
          index: asInt(lowerExpr(start, environment)),
          negative: 'spliced',
        },
      ];
    }
    case 'forEach': {
      const [each] = callArguments;
      if (
        callArguments.length !== 1 ||
        !isFn(each) ||
        each.params.length !== 1 ||
        each.params[0].type !== 'Identifier'
      ) {
        throw aotError(
          `AOT: forEach on "${list.name}" takes one function of the callback: handlers.forEach(each => each(value))`,
        );
      }
      const body: t.Statement =
        each.body.type === 'BlockStatement'
          ? each.body
          : ({
              type: 'ExpressionStatement',
              expression: each.body,
              loc: each.body.loc,
            } as t.ExpressionStatement);
      return lowerForOf(
        {
          type: 'ForOfStatement',
          await: false,
          left: {
            type: 'VariableDeclaration',
            kind: 'const',
            declarations: [
              {type: 'VariableDeclarator', id: each.params[0], init: null},
            ],
          },
          right: expression.callee.object,
          body,
          loc: expression.loc,
          start: expression.start,
        } as t.ForOfStatement,
        environment,
        state,
        context,
        lowerStmts,
        true,
      );
    }
    default:
      throw aotError(
        `AOT: unsupported call "${method}" on "${list.name}", which holds callbacks`,
        'a callback array takes push(handler), indexOf(handler), splice(n, 1), filter(each => …), forEach and ' +
          'for…of.',
      );
  }
}

/**
 * Binds a `const` that holds no number, boolean or string of its own: a function, which later statements store; the
 * item a `find` gives; a callback list, which they read by the name; or `handlers.indexOf(handler)`, a search of one.
 *
 * @param name  The name declared.
 * @param declarator  The declaration.
 * @param kind  `const`, `let` or `var`.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 *
 * @returns The statements and the environment after them, or null when it is none of these.
 */
function bindStored(
  name: string,
  declarator: t.VariableDeclarator,
  kind: t.VariableDeclaration['kind'],
  environment: Env,
  state: StateTable,
): {statements: IrStmt[]; environment: Env} | null {
  const init = declarator.init!;
  const locals = new Map(environment.locals);
  locals.delete(name);
  const mustBeConst = (what: string): void => {
    if (kind !== 'const') {
      throw aotError(
        `AOT: ${what} in a handler, effect or timer must be a const`,
        `declare it with const: const ${name} = ….`,
      );
    }
  };
  if (isFn(init)) {
    mustBeConst('a function');
    const functions = new Map(environment.functions);
    const bound = {...environment, locals, functions};
    // The function reads the names around it, its own included.
    functions.set(name, {name, node: init, environment: bound, state});
    return {statements: [{kind: 'debugName', name}], environment: bound};
  }

  // `const found = items.find(…)`: the item it finds, read by the name.
  const foundItem = foundItemOf(init, environment);
  if (foundItem) {
    mustBeConst('an item a find gives');
    return {
      statements: [{kind: 'debugName', name}],
      environment: {
        ...environment,
        locals: locals.set(name, {...foundItem, name}),
      },
    };
  }
  if (!environment.storedCallbacks) return null;

  const list = callbackListOf(init, environment);
  if (list) {
    mustBeConst('a callback array');
    const functions = new Map(environment.functions);
    functions.delete(name);
    return {
      statements: [{kind: 'debugName', name, listName: list.slotName}],
      environment: {
        ...environment,
        locals,
        functions,
        state: new Map(environment.state).set(name, list),
      },
    };
  }

  // `handlers.indexOf(handler)`: the first row that holds the callback, or -1.
  if (
    init.type !== 'CallExpression' ||
    init.callee.type !== 'MemberExpression' ||
    init.callee.computed ||
    (init.callee.property as t.Identifier).name !== 'indexOf' ||
    init.arguments.length !== 1
  ) {
    return null;
  }
  const searched = callbackListOf(init.callee.object, environment);
  if (!searched) return null;
  const [field] = searched.struct.fields;
  const wanted = callbackValue(
    init.arguments[0],
    field.callbacks!,
    environment,
    state,
    searched.name,
  );
  const localName = `local_${name}@${declarator.start ?? 0}`;
  const found: Local = {name: localName, slotKind: 'int'};
  const visit = visitLocal();
  const row: IrExpr = {kind: 'local', local: visit, type: INT};
  const item = rowItemOf(searched, {name: 'item', index: row} as Local);
  return {
    statements: [
      {
        kind: 'declareLocal',
        name: localName,
        initializer: {kind: 'number', value: -1, type: INT},
        isHoisted: false,
        sourceName: name,
      },
      {
        kind: 'loop',
        bound: searched.capacity,
        visit,
        test: {
          kind: 'compare',
          operator: '<',
          left: row,
          right: {kind: 'listLength', list: searched, type: INT},
          type: BOOL,
        },
        body: [
          {
            kind: 'if',
            test: {
              kind: 'compare',
              operator: '==',
              left: {kind: 'itemField', item, field, type: FUNCTION},
              right: wanted,
              type: BOOL,
            },
            consequent: [
              {kind: 'assignLocal', name: localName, value: row},
              {kind: 'break'},
            ],
            alternate: null,
          },
        ],
        step: [],
      },
    ],
    environment: {...environment, locals: locals.set(name, found)},
  };
}

/** lowerHandlerExprImpl, with the expression's source location attached to any AOT error it throws. */
const lowerHandlerExpression = withLoc(lowerHandlerExprImpl);

/**
 * Lowers a list of handler statements to the IR. This one-statement lowering runs event handlers, effect bodies
 * (useEffect), timer callbacks, and inlined helper calls. Supports: `const x = expr` (a local, visible to later
 * statements), `if (cond) {...} else {...}`, state setters (list setters included), ref writes, timers,
 * updateVector() and Animated.*(...).start(), `switch` (as an if/else chain) and `return`. `context` accumulates
 * `stateChanged` (→ a trailing update) and `usedReturn` (an early `return` was lowered, so the body or helper is a
 * block it leaves, or an effect's function of its own). `context.bodyList` and `context.helperList` mark the
 * statements whose tail `return` needs no jump.
 *
 * @param statements  The statements.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context.
 *
 * @returns The lowered statements.
 */
export function lowerStmts(
  statements: t.Statement[],
  bodyEnvironment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] {
  let environment = bodyEnvironment.outsideRender
    ? bodyEnvironment
    : {...bodyEnvironment, outsideRender: true};
  const lowered: IrStmt[] = [];
  // What each statement lowers to is marked with where it is, once the next one starts, after the values a helper
  // loops for that it reads.
  let from = 0;
  let location: SourcePosition | undefined;
  let before: ValueSink | undefined;
  const settle = () => {
    if (before?.statements.length)
      lowered.splice(from, 0, ...before.statements);
    markLoc(lowered, from, location);
  };
  for (
    let statementIndex = 0;
    statementIndex < statements.length;
    statementIndex++
  ) {
    settle();
    // A method's arguments that read a field are read before its body runs.
    const held = heldArguments(statements[statementIndex], environment);
    if (held) {
      statements = [
        ...statements.slice(0, statementIndex),
        ...held,
        ...statements.slice(statementIndex + 1),
      ];
    }
    const statement = statements[statementIndex];
    from = lowered.length;
    location = startOf(statement);
    before = {statements: [], state, output: context.output};
    environment = {...environment, before};

    // `const x = …` declares a local that the statements after it can read.
    if (statement.type === 'VariableDeclaration') {
      // An object's declaration expands into a local per field, put back in the queue.
      const queue: (t.VariableDeclarator | ObjectBinding)[] = [
        ...statement.declarations,
      ];
      // Each initializer's looping values go just before it, as a later one may read an earlier local.
      const sink = before;
      let declaratorFrom = lowered.length;
      const nextDeclarator = () => {
        lowered.splice(declaratorFrom, 0, ...sink.statements);
        sink.statements = [];
        declaratorFrom = lowered.length;
      };
      while (queue.length) {
        nextDeclarator();
        const entry = queue.shift()!;
        if (!('type' in entry)) {
          for (const field of constantFieldsOf(entry)) {
            lowered.push({kind: 'debugName', ...field});
          }
          const locals = new Map(environment.locals);
          locals.delete(entry.name);
          environment = {
            ...environment,
            locals,
            constants: {
              ...environment.constants,
              [entry.name]: boundObjectOf(entry, environment.locals),
            },
          };
          continue;
        }
        const declarator = entry;

        // A native method's record, or scrollTo's: its values kept in locals, then declared as an object of them,
        // or a field.
        const recordRoot = recordRootOf(declarator.init, environment);
        if (recordRoot) {
          const kept = recordRoot.keep(environment);
          lowered.push(kept.statement);
          environment = kept.environment;
          queue.unshift({
            ...declarator,
            init: recordRoot.replaced({
              type: 'Identifier',
              name: kept.name,
            } as t.Identifier),
          });
          continue;
        }

        const expanded = expandObjectDeclarator(declarator, environment);
        if (expanded) {
          if (statement.kind !== 'const') {
            throw aotError(
              'AOT: an object in a handler must be a `const`',
              'build a new object instead of changing this one, and declare it with const.',
            );
          }
          queue.unshift(...expanded.entries);
          if (expanded.locals.size) {
            environment = {
              ...environment,
              locals: new Map([...environment.locals, ...expanded.locals]),
            };
          }
          continue;
        }

        if (declarator.id.type !== 'Identifier') {
          throw new Error(
            'AOT: destructuring a handler local is not supported',
          );
        }

        if (!declarator.init) {
          throw new Error('AOT: a handler local must have an initializer');
        }

        // A function, a callback list or a callback's place in one: each is bound for the statements after it.
        const kept = bindStored(
          declarator.id.name,
          declarator,
          statement.kind,
          environment,
          state,
        );
        if (kept) {
          lowered.push(...kept.statements);
          environment = kept.environment;
          continue;
        }

        // `const anim = Animated.…` holds no value; `anim.start()`/`anim.stop()` compile the animation it names.
        if (isAnimatedCall(declarator.init)) {
          lowered.push({kind: 'debugName', name: declarator.id.name});
          const locals = new Map(environment.locals);
          locals.delete(declarator.id.name);
          environment = {
            ...environment,
            locals,
            animationLocals: new Map(environment.animationLocals).set(
              declarator.id.name,
              declarator.init,
            ),
          };
          continue;
        }

        // `const parts = text.split(',')` fills a list of the handler's own, read as `parts[i]` and `parts.length`.
        const split = handlerSplitList(
          declarator.id.name,
          declarator.init,
          statement.kind,
          environment,
        );
        if (split) {
          lowered.push(...split.statements, {
            kind: 'debugName',
            name: declarator.id.name,
            listName: split.list.slotName,
          });
          const locals = new Map(environment.locals);
          locals.delete(declarator.id.name);
          environment = {
            ...environment,
            locals,
            state: new Map(environment.state).set(
              declarator.id.name,
              split.list,
            ),
          };
          continue;
        }

        // A dep-driven effect's cleanup outlives the call, so the body's locals become slots. A `let`, and a local
        // that hides an outer one, has a name of its own, so the two keep apart, string buffers too.
        const isHoisted = Boolean(
          context.hoist && statements === context.bodyList,
        );
        const isLet = statement.kind !== 'const';
        const localName = isHoisted
          ? `${context.hoist!.prefix}${declarator.id.name}`
          : isLet || environment.locals.has(declarator.id.name)
            ? `local_${declarator.id.name}@${declarator.start ?? 0}`
            : `local_${declarator.id.name}`;

        // `const id = setInterval/setTimeout(…)` is an int timer-id local, so a later clearInterval(id) resolves.
        if (
          declarator.init.type === 'CallExpression' &&
          declarator.init.callee.type === 'Identifier' &&
          (declarator.init.callee.name === 'setInterval' ||
            declarator.init.callee.name === 'setTimeout')
        ) {
          // The id is only needed for a later clear*(); a mount effect drops its cleanup, so mark it used.
          if (isHoisted) {
            context.hoist!.declarations.push({
              kind: 'local',
              name: localName,
              slotKind: 'int',
            });
          }
          lowered.push({
            kind: 'startTimer',
            timer: lowerTimer(declarator.init, environment, state, context),
            idLocal: {
              name: localName,
              isHoisted,
              sourceName: declarator.id.name,
            },
          });
          environment = {
            ...environment,
            locals: new Map(environment.locals).set(declarator.id.name, {
              name: localName,
              slotKind: 'int',
            }),
          };

          continue;
        }

        // Any other initializer must lower to a number, a boolean or a string. A built string is text.
        const text = buildsText(declarator.init, environment)
          ? lowerText(declarator.init, environment)
          : undefined;
        const initial = text
          ? {
              source: undefined,
              expression: {kind: 'string', value: '', type: STRING} as IrExpr,
            }
          : lowerSource(declarator.init, environment);
        const {source: initialSource, expression: initialExpression} = initial;
        const localId = declarator.id.name;
        const shape = shapeOf(initialExpression);
        if (shape === 'string') {
          whenTyped(() => {
            if (initialExpression.kind === 'string') {
              checkConstantFits(
                {parts: [{kind: 'literal', text: initialExpression.value}]},
                `local "${localId}"`,
              );
            }
          });

          // Copy into a buffer of its own; aliasing a state slot would hide a self-read like `setLabel(t + '!')`.
          if (isHoisted) {
            context.hoist!.declarations.push({
              kind: 'local',
              name: localName,
              slotKind: 'string',
            });
          }
        } else if (shape !== 'number' && shape !== 'bool') {
          throw aotError(
            'AOT: a handler local must hold a number, a boolean or a string',
            'bind the value itself — e.g. `const id = item.id` — rather than a list item or a node ref.',
          );
        }

        // A whole-number `let` set to a fraction or a timestamp later holds one from the start. Later statements
        // read the name as the local; a `let` is read from where it is kept, whatever set it last.
        const letKey = `let@${declarator.id.name}@${declarator.start ?? 0}`;
        const widthOf = (): WideSlot | 'float' | undefined =>
          isLet && initialExpression.type.kind === 'int'
            ? environment.wide.get(letKey)
            : undefined;
        const bare =
          !isLet && initialSource
            ? bareLocalOf({
                source: initialSource,
                expression: initialExpression,
              })
            : null;
        const local: Local = bare
          ? copyLocal(bare, {name: localName, source: initialSource})
          : holdLater<Local>(
              isLet
                ? ({
                    name: localName,
                    assignable: letKey,
                    declared: initialSource,
                  } as Local)
                : ({name: localName, source: initialSource} as Local),
              shape,
              () => {
                const width = widthOf();
                const held: SlotValue = width
                  ? width === 'float'
                    ? {slotKind: 'float'}
                    : {
                        slotKind: 'i64',
                        ...(width === 'number' ? {isLiteral: true} : {}),
                      }
                  : slotValueOf(initialExpression);
                return isLet
                  ? {
                      slotKind: held.slotKind,
                      ...(held.isBoolean ? {isBoolean: true} : {}),
                      ...(held.isLiteral ? {isLiteral: true} : {}),
                      ...(held.wide ? {wide: true} : {}),
                    }
                  : held;
              },
            );
        if (isHoisted && shape !== 'string') {
          const declaration = {kind: 'local', name: localName} as Extract<
            IrStaticDecl,
            {kind: 'local'}
          >;
          context.hoist!.declarations.push(declaration);
          setLater(declaration, ['slotKind'], () => ({
            slotKind: local.slotKind,
          }));
        }

        const declare: Extract<IrStmt, {kind: 'declareLocal'}> = {
          kind: 'declareLocal',
          name: localName,
          initializer: initialExpression,
          ...(text ? {text} : {}),
          isHoisted,
          ...(!isMadeName(declarator.id) && {sourceName: localId}),
        };
        if (isLet && shape === 'number') {
          setLater(declare, ['widenedTo'], () => {
            const width = widthOf();
            const widenedTo: 'float' | 'int64' | undefined = !width
              ? undefined
              : width === 'float'
                ? 'float'
                : 'int64';
            return {widenedTo};
          });
        }
        lowered.push(declare);
        environment = {
          ...environment,
          locals: new Map(environment.locals).set(declarator.id.name, local),
        };
      }

      nextDeclarator();
      continue;
    }

    // `switch` runs as an if/else chain; a bare block lowers in place, its locals its own.
    if (statement.type === 'SwitchStatement') {
      lowered.push(
        ...lowerStmts([switchAsIf(statement)], environment, state, context),
      );
      continue;
    }

    if (statement.type === 'BlockStatement') {
      lowered.push(...lowerStmts(statement.body, environment, state, context));
      continue;
    }

    // `for` counts to a bound the compiler works out, and `for…of` visits a list's rows.
    if (statement.type === 'ForStatement') {
      lowered.push(
        ...lowerFor(statement, environment, state, context, lowerStmts),
      );
      continue;
    }

    if (statement.type === 'ForOfStatement') {
      lowered.push(
        ...lowerForOf(statement, environment, state, context, lowerStmts),
      );
      continue;
    }

    if (
      statement.type === 'BreakStatement' ||
      statement.type === 'ContinueStatement'
    ) {
      const word = statement.type === 'BreakStatement' ? 'break' : 'continue';
      if (statement.label) {
        throw located(
          aotError(
            `AOT: a labeled \`${word}\` is not supported`,
            'leave the inner loop with a plain break and test a let after it, or move the loops into a helper ' +
              'and return from it.',
          ),
          statement,
        );
      }
      if (!context.loops?.length) {
        throw located(
          aotError(`AOT: a \`${word}\` must be inside a loop`),
          statement,
        );
      }
      lowered.push({kind: word});
      continue;
    }

    if (statement.type === 'LabeledStatement') {
      throw located(
        aotError(
          'AOT: a labeled statement is not supported',
          'leave the inner loop with a plain break and test a let after it, or move the loops into a helper ' +
            'and return from it.',
        ),
        statement,
      );
    }

    if (
      statement.type === 'WhileStatement' ||
      statement.type === 'DoWhileStatement' ||
      statement.type === 'ForInStatement'
    ) {
      throw located(
        aotError(
          `AOT: a ${statement.type === 'ForInStatement' ? 'for…in' : 'while'} loop is not supported`,
          "a loop needs a bound the compiler can count. Write a for loop from a constant or a list's length to " +
            'another, or for (const item of items), and break out of it early.',
        ),
        statement,
      );
    }

    // An effect body's tail `return` is the cleanup, dropped on mount and armed if dep-driven; any other `return`
    // leaves the body or helper, the value it gives unused.
    if (statement.type === 'ReturnStatement') {
      const argument = statement.argument;
      const isLast = statementIndex === statements.length - 1;
      const isBodyTail = isLast && statements === context.bodyList;
      if (context.dependencyDriven && isFn(argument) && !isBodyTail) {
        const error = aotError(
          'AOT: a useEffect cleanup must be the last statement of the effect body',
          'a cleanup returned from inside an `if` would be dropped. Return `undefined` from the ' +
            'guard and put the single `return () => …` at the end of the body.',
        );

        if (statement.loc) {
          error.aotLoc = statement.loc.start;
        }

        throw error;
      }

      if (isBodyTail && context.cleanup && isFn(argument)) {
        context.cleanup.emit(argument, environment);
        lowered.push({kind: 'armCleanup', flag: context.cleanup.armed});
        continue;
      }

      // A body that works out a value keeps what it returns; elsewhere `return setX(…)` still sets it.
      if (context.returnsValue && argument) {
        lowered.push(...context.returnsValue(argument, environment));
      } else if (
        argument?.type === 'CallExpression' ||
        argument?.type === 'AssignmentExpression' ||
        argument?.type === 'UpdateExpression'
      ) {
        lowered.push(
          ...lowerHandlerExpression(argument, environment, state, context),
        );
      }

      if (
        isLast &&
        (statements === context.bodyList || statements === context.helperList)
      ) {
        continue;
      }

      context.usedReturn = true;
      lowered.push({kind: 'return'});
      continue;
    }

    // `if (…) { … } else { … }` lowers each branch in order: the test, then the consequent, then the alternate.
    if (statement.type === 'IfStatement') {
      const settled = settledFunctionTest(statement.test, environment);
      const test = lowerExprWide(settled, environment);
      // A settled test lowers only the branch that runs, so a call to a function that isn't there is never made.
      const runs = settled.type === 'BooleanLiteral' ? settled.value : null;
      // A test on a tagged object's tag narrows the fields each branch can read.
      const narrowing = narrowOn(statement.test, environment);
      const consequentStatements = statementsOf(statement.consequent);
      const alternateStatements = statement.alternate
        ? statementsOf(statement.alternate)
        : [];
      const consequent =
        runs === false
          ? []
          : lowerStmts(
              consequentStatements,
              narrowed(environment, narrowing.whenTrue),
              state,
              context,
            );
      const alternate =
        statement.alternate && runs !== true
          ? lowerStmts(
              alternateStatements,
              narrowed(environment, narrowing.whenFalse),
              state,
              context,
            )
          : null;
      lowered.push({kind: 'if', test, consequent, alternate});

      // The statements after a branch that returns, breaks or continues read what the other branch's test leaves.
      const inLoop = Boolean(context.loops?.length);
      if (exits(consequentStatements, inLoop)) {
        environment = narrowed(environment, narrowing.whenFalse);
      } else if (exits(alternateStatements, inLoop)) {
        environment = narrowed(environment, narrowing.whenTrue);
      }
      // Nothing after a settled branch that exits can run.
      if (
        (runs === true && exits(consequentStatements, inLoop)) ||
        (runs === false && exits(alternateStatements, inLoop))
      ) {
        break;
      }
      continue;
    }

    // Anything else must be an expression statement: a setter call, a ref write, a timer, and so on.
    if (statement.type !== 'ExpressionStatement') {
      throw aotError(
        `AOT: unsupported statement "${statement.type}" in event handler`,
        'a handler supports only `const` and `let` locals, `if`, `switch`, `for`, `for…of`, `return`, and ' +
          'expression statements (setters / ref and local writes / updateVector / Animated…start). ' +
          'try/catch is not lowered.',
      );
    }

    // A native method's record given straight to a call that takes one, setFix(Gps.fix()), or a field of it,
    // setLat(Gps.fix().lat): kept first, then passed by its name.
    let expression = statement.expression;
    const keptRoot = (argument: t.Node, index: number) => {
      const recordRoot = recordRootOf(argument, environment);
      return recordRoot &&
        (recordRoot.call !== argument ||
          takesRecord(
            expression as t.CallExpression,
            index,
            environment,
            state,
          ))
        ? recordRoot
        : null;
    };
    if (
      expression.type === 'CallExpression' &&
      expression.arguments.some(keptRoot)
    ) {
      const callArguments = expression.arguments.map((argument, index) => {
        const recordRoot = keptRoot(argument, index);
        if (!recordRoot) return argument;
        const kept = recordRoot.keep(environment);
        lowered.push(kept.statement);
        environment = kept.environment;
        return recordRoot.replaced({
          type: 'Identifier',
          name: kept.name,
        } as t.Identifier);
      });
      expression = {...expression, arguments: callArguments};
    }

    lowered.push(
      ...lowerHandlerExpression(expression, environment, state, context),
    );
  }

  settle();
  return lowered;
}

/**
 * An error located at a statement.
 *
 * @param error  The error.
 * @param statement  The statement.
 *
 * @returns The error.
 */
function located(error: AotError, statement: t.Node): AotError {
  if (statement.loc) error.aotLoc = statement.loc.start;
  return error;
}

/**
 * Lowers a body of its own: a handler's, a timer's, an animation completion's or an effect cleanup's. A `return` in
 * it leaves the block it becomes.
 *
 * @param statements  The body's statements.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param context  The statement compiler's context, new for this body.
 *
 * @returns The lowered statements.
 */
export function lowerBody(
  statements: t.Statement[],
  environment: Env,
  state: StateTable,
  context: StatementContext,
): IrStmt[] {
  context.bodyList = statements;
  const lowered = lowerStmts(statements, environment, state, context);
  return keepingStates(
    context.usedReturn ? [{kind: 'block', body: lowered}] : lowered,
    context.output,
  );
}

/**
 * Where a statement starts. An expression body made into a statement has no location of its own.
 *
 * @param statement  The statement.
 *
 * @returns Its start, if it has one.
 */
function startOf(statement: t.Statement): SourcePosition | undefined {
  return (
    statement.loc?.start ??
    (statement.type === 'ExpressionStatement'
      ? statement.expression.loc?.start
      : undefined)
  );
}

/**
 * Marks the statements lowered from one source statement with its location. One nested inside it, or inlined
 * from a helper, keeps its own.
 *
 * @param lowered  The statements lowered so far.
 * @param from  The first one the source statement lowered to.
 * @param location  Where the source statement is.
 */
function markLoc(
  lowered: IrStmt[],
  from: number,
  location: SourcePosition | undefined,
): void {
  for (let index = from; index < lowered.length; index++) {
    lowered[index].location ??= location;
  }
}

/**
 * Lowers a useEffect (App or child). Two shapes:
 *  - `useEffect(fn, [])` — MOUNT-ONCE: body runs after the initial the update (in the build).
 *  - `useEffect(fn, [dep…])` — DEP-DRIVEN: body becomes a function of its own; runs once at mount,
 *    then again after an update whenever a SCALAR dep changes (compared against a stored prev). It runs after
 *    the update pass, and one that set state asks for another pass, which shows it; an effect that keeps changing
 *    its deps stops the app at the runtime's pass limit, where React reports an update loop.
 *    A dep-driven `return () => …` becomes `effect_N_cleanup()`, run at the top of the next re-run.
 *
 * @param effect  The effect.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param output  Everything emitted so far; the effect is added to it.
 */
export function lowerEffect(
  effect: EffectRecord,
  componentEnvironment: Env,
  state: StateTable,
  output: Out,
): void {
  const environment = withAlertBase(componentEnvironment);
  // An expression body is a single statement.
  const body = effect.functionNode.body;
  const statements: t.Statement[] =
    body.type === 'BlockStatement'
      ? body.body
      : [{type: 'ExpressionStatement', expression: body}];

  // A function in the list, or a prop or context value given none, never changes in a package, so it is left out.
  if (effect.dependencies.type === 'ArrayExpression') {
    effect = {
      ...effect,
      dependencies: {
        ...effect.dependencies,
        elements: effect.dependencies.elements.filter(
          element =>
            element?.type !== 'Identifier' ||
            settledFunctionTest(element, environment).type !== 'BooleanLiteral',
        ),
      },
    };
  }

  // A mount-once effect (`[]`) runs once, from the build.
  const isMount =
    effect.dependencies.type === 'ArrayExpression' &&
    effect.dependencies.elements.length === 0;
  // In a branch a conditional builds it runs each time the branch is built, and its cleanup when that is destroyed.
  const {scope} = environment;
  const lastStatement = statements[statements.length - 1];
  const hasCleanup =
    lastStatement?.type === 'ReturnStatement' && isFn(lastStatement.argument);
  if (isMount && !(scope && hasCleanup)) {
    const context: StatementContext = {
      stateChanged: false,
      output,
      bodyList: statements,
    };
    const lowered = keepingStates(
      lowerStmts(statements, environment, state, context),
      output,
    );
    if (!context.usedReturn) {
      output.mountEffects.push({
        kind: 'inline',
        callback: {body: lowered, updatesState: context.stateChanged},
        scope,
      });

      return;
    }

    // With an early `return` the body gets its own function, so it cannot skip later mount effects.
    const name = `effect_${output.effectCount++}`;
    output.effectFunctions.push({kind: 'mount', name, body: lowered});
    output.mountEffects.push({
      kind: 'call',
      name,
      updatesState: context.stateChanged,
      scope,
    });

    return;
  }

  // A dep-driven effect gets its own function; each dep must be scalar, so a change shows against a stored copy.
  if (effect.dependencies.type !== 'ArrayExpression') {
    throw aotError(
      'AOT: a useEffect dependency list must be an array literal',
      'pass `[]` (run once) or `[a, b]` (re-run when a/b change).',
    );
  }
  const effectId = output.effectCount++;
  const dependencies = (
    effect.dependencies as t.ArrayExpression
  ).elements.flatMap(dependencyNode => {
    if (!dependencyNode) {
      throw aotError('AOT: a useEffect dependency must be an expression');
    }

    if (objectTreeOf(dependencyNode, environment)) {
      throw aotError(
        'AOT: a useEffect dependency on a whole object',
        'depend on the fields the effect reads: [p.x, p.y].',
      );
    }

    const dependencyExpression = lowerExprWide(dependencyNode, environment);
    const dependencyShape = shapeOf(dependencyExpression);
    if (dependencyShape === 'struct' || dependencyShape === 'node') {
      throw aotError(
        'AOT: useEffect dependencies must be scalar (number / bool / string)',
        'depend on scalar state values; object/array dependencies are not yet supported.',
      );
    }

    // A state that can hold null changes when it gains or loses a value, which its slots alone don't show.
    const either = eitherNullishOf(dependencyNode, environment);
    if (either) {
      throw aotError(
        `AOT: "${either}" is set to both null and undefined, which an effect can't tell apart`,
        'set it to only one of them, or depend on a value that is always there.',
      );
    }
    const present = statePresenceOf(dependencyNode, environment);
    return present ? [dependencyExpression, present] : [dependencyExpression];
  });

  // React runs the previous cleanup before a re-run; an `armed` flag records whether the last run reached it.
  const dependencyEffect: IrDepEffect = {
    id: effectId,
    dependencies,
    body: [],
    hasCleanup,
    cleanup: null,
    scope,
  };
  const context: StatementContext = {
    stateChanged: false,
    output,
    bodyList: statements,
    dependencyDriven: true,
  };

  // With a cleanup, hoist the body's locals and lower the tail `return () => …` into `<effect>_cleanup()`.
  if (hasCleanup) {
    context.hoist = {
      prefix: `effect${effectId}_local_`,
      declarations: output.effectDeclarations,
    };
    context.cleanup = {
      armed: armedFlag(effectId),
      emit: (cleanupFunction, cleanupEnvironment) => {
        const cleanupBody = cleanupFunction.body;
        const cleanupStatements: t.Statement[] =
          cleanupBody.type === 'BlockStatement'
            ? cleanupBody.body
            : [{type: 'ExpressionStatement', expression: cleanupBody}];
        const cleanupContext: StatementContext = {
          stateChanged: false,
          output,
        };
        dependencyEffect.cleanup = lowerBody(
          cleanupStatements,
          cleanupEnvironment,
          state,
          cleanupContext,
        );
        output.effectFunctions.push({
          kind: 'cleanup',
          effect: dependencyEffect,
        });
      },
    };

    output.effectDeclarations.push({kind: 'armed', effect: dependencyEffect});
  }

  // The effect function runs the last run's cleanup first, if that run armed it, then the body.
  dependencyEffect.body = keepingStates(
    lowerStmts(statements, environment, state, context),
    output,
  );
  output.effectFunctions.push({kind: 'effect', effect: dependencyEffect});

  output.mountEffects.push({
    kind: 'depEffect',
    effect: dependencyEffect,
    scope,
  });
  // A mount-once effect kept for its cleanup has no deps to check.
  if (isMount) return;

  // A copy of each dep, taken at mount; the update re-runs the effect when one no longer matches its copy.
  output.effectDeclarations.push({kind: 'deps', effect: dependencyEffect});
  output.dependencyEffects.push(dependencyEffect);
}

/** A call whose record is kept in locals before the statement that reads it. */
interface RecordRoot {
  call: t.CallExpression;
  /** Keeps the record, and binds it to a name no JS binding has. */
  keep: (environment: Env) => {
    statement: IrStmt;
    name: string;
    environment: Env;
  };
  /** The expression with the call replaced by another. */
  replaced: (by: t.Expression) => t.Expression;
}

/**
 * The call that returns a record at the root of an expression, a native method's or scrollTo's: the call itself,
 * or the record a field read starts from, `Gps.fix().place.lat`.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The call, or null.
 */
function recordRootOf(
  node: t.Node | null | undefined,
  environment: Env,
): RecordRoot | null {
  if (node?.type === 'MemberExpression') {
    const root = recordRootOf(node.object, environment);
    return (
      root && {
        ...root,
        replaced: by => ({...node, object: root.replaced(by)}),
      }
    );
  }
  if (isScrollToCall(node)) {
    const call = node as t.CallExpression;
    return {
      call,
      keep: inEnvironment => keepScrollPosition(call, inEnvironment),
      replaced: by => by,
    };
  }
  const callee = nativeRecordCallOf(node, environment);
  return (
    callee && {
      call: node as t.CallExpression,
      keep: inEnvironment =>
        keepNativeRecord(node as t.CallExpression, callee, inEnvironment),
      replaced: by => by,
    }
  );
}

/**
 * Whether a call takes a record as one of its arguments: an object state's setter, or a native method's record
 * parameter.
 *
 * @param call  The call.
 * @param index  The argument's position.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 *
 * @returns True when it does.
 */
function takesRecord(
  call: t.CallExpression,
  index: number,
  environment: Env,
  state: StateTable,
): boolean {
  if (
    call.callee.type === 'Identifier' &&
    (
      state.bySetter.get(call.callee.name) ??
      environment.fields?.bySetter.get(call.callee.name)
    )?.kind === 'record'
  ) {
    return true;
  }
  const callee = nativeCalleeOf(call, environment);
  const member = callee?.module.members.get(callee.method);
  return member?.kind === 'method' && typeof member.params[index] === 'object';
}

/**
 * Calls a native method that returns a record, keeping its values in locals, and binds the record to a name no JS
 * binding has, as an object of them.
 *
 * @param node  The call.
 * @param callee  Its module, method and record (see nativeRecordCallOf).
 * @param environment  The expression environment.
 *
 * @returns The call, the name, and the environment that binds it.
 */
function keepNativeRecord(
  node: t.CallExpression,
  callee: NonNullable<ReturnType<typeof nativeRecordCallOf>>,
  environment: Env,
): {statement: IrStmt; name: string; environment: Env} {
  const call = lowerNativeCall(node, callee, environment);
  const name = `#record${keptRecords++}`;
  const results = call.import.results.map((_, index) => `${name}_${index}`);
  const tree = recordTreeOf(
    callee.record,
    (index, type) =>
      new RuntimeLeaf({name: results[index], ...VALUE_SLOTS[type]}),
  );
  return {
    statement: {kind: 'callNative', call, results},
    name,
    environment: {
      ...environment,
      constants: {...environment.constants, [name]: tree},
    },
  };
}

/**
 * Scrolls with scrollTo, keeping the position it returns in locals, and binds the position to a name no JS binding
 * has, as an object of them.
 *
 * @param node  The call.
 * @param environment  The expression environment.
 *
 * @returns The call, the name, and the environment that binds it.
 */
function keepScrollPosition(
  node: t.CallExpression,
  environment: Env,
): {statement: IrStmt; name: string; environment: Env} {
  const name = `#record${keptRecords++}`;
  const results = SCROLL_POSITION_FIELDS.map(field => `${name}_${field}`);
  const position = Object.fromEntries(
    SCROLL_POSITION_FIELDS.map((field, index) => [
      field,
      new RuntimeLeaf({name: results[index], slotKind: 'float'}),
    ]),
  );
  return {
    statement: lowerScrollTo(node, environment, results),
    name,
    environment: {
      ...environment,
      constants: {...environment.constants, [name]: position},
    },
  };
}

/**
 * Lowers a `useNativeEvent(Module, 'event', handler)` to a handler the runtime runs with the event's values. The
 * handler does nothing while its component isn't mounted: the conditions it is built under, read as it runs.
 *
 * @param call  The call.
 * @param environment  The component's expression environment.
 * @param state  The component's state table.
 * @param output  Everything emitted so far; the handler is added to it.
 */
export function lowerNativeEvent(
  call: t.CallExpression,
  componentEnvironment: Env,
  state: StateTable,
  output: Out,
): void {
  const environment = withAlertBase(componentEnvironment);
  const {event, values: declared, handler} = nativeEventOf(call, environment);
  const index = output.nativeEventHandlers.length;

  // Each value is a register the handler is entered with, read by a name no JS binding can have. A record's fields
  // are values of their own, and the record is bound as an object of them; destructuring one declares its fields.
  const values = event.params.map(
    (_, position) => `#native${index}_${position}`,
  );
  const locals = new Map<string, Local>(environment.locals);
  const constants = {...environment.constants};
  const destructured: t.Statement[] = [];
  const valueNames: (string | null)[] = values.map(() => null);
  let first = 0;
  handler.params.forEach((parameter, position) => {
    const type = declared[position];
    const from = first;
    first += valueCount(type);
    if (typeof type === 'string') {
      valueNames[from] = (parameter as t.Identifier).name;
      locals.set((parameter as t.Identifier).name, {
        name: values[from],
        ...VALUE_SLOTS[type],
      });
      return;
    }
    // A destructured record's fields are locals the body declares.
    if (parameter.type === 'Identifier') {
      const nameLeaves = (tree: Record<string, unknown>, path: string) => {
        for (const [key, leaf] of Object.entries(tree)) {
          if (typeof leaf === 'number') {
            valueNames[leaf] = `${path}.${key}`;
          } else {
            nameLeaves(leaf as Record<string, unknown>, `${path}.${key}`);
          }
        }
      };
      nameLeaves(
        recordTreeOf(type, leaf => leaf, from),
        parameter.name,
      );
    }
    const name =
      parameter.type === 'Identifier'
        ? parameter.name
        : `#value${index}_${position}`;
    locals.delete(name);
    constants[name] = recordTreeOf(
      type,
      (leaf, leafType) =>
        new RuntimeLeaf({name: values[leaf], ...VALUE_SLOTS[leafType]}),
      from,
    );
    if (parameter.type === 'ObjectPattern') {
      destructured.push({
        type: 'VariableDeclaration',
        kind: 'const',
        declarations: [
          {
            type: 'VariableDeclarator',
            id: parameter,
            init: {type: 'Identifier', name},
          },
        ],
      } as t.VariableDeclaration);
    }
  });

  const body = handler.body;
  const statements: t.Statement[] = [
    ...destructured,
    ...(body.type === 'BlockStatement'
      ? body.body
      : [{type: 'ExpressionStatement', expression: body} as t.Statement]),
  ];
  const context: StatementContext = {stateChanged: false, output};
  const lowered = lowerBody(
    statements,
    {...environment, locals, constants},
    state,
    context,
  );
  output.nativeEventHandlers.push({
    name: `native_event_${index}`,
    event,
    values,
    valueNames,
    mounted: environment.mounted ?? null,
    callback: {body: lowered, updatesState: context.stateChanged},
  });
}

/**
 * Lowers an event handler to a callback. Its first parameter is the event, whose touch fields read
 * EREventData; a PanResponder callback's second is RN's gestureState (see lowerGestureField).
 *
 * @param functionNode  The handler.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param output  Everything emitted so far.
 * @param pan  The PanResponder the handler belongs to, if any.
 *
 * @returns The callback.
 */
export function lowerHandler(
  functionNode: PanCallback,
  environment: Env,
  state: StateTable,
  output: Out,
  pan: PanResponderRecord | null = null,
): IrCallback {
  // An expression body is a single statement.
  const body = functionNode.body;
  const statements: t.Statement[] =
    body.type === 'BlockStatement'
      ? body.body
      : [{type: 'ExpressionStatement', expression: body}];

  // The first parameter is the event (fields map to EREventData); a PanResponder's second is RN's gestureState.
  const eventParameter =
    functionNode.params[0]?.type === 'Identifier'
      ? functionNode.params[0].name
      : null;
  const gestureParameter =
    pan && functionNode.params[1]?.type === 'Identifier'
      ? functionNode.params[1].name
      : null;
  let handlerEnvironment = withAlertBase(environment);
  if (eventParameter) {
    handlerEnvironment = {...handlerEnvironment, event: eventParameter};
  }

  if (gestureParameter) {
    handlerEnvironment = {
      ...handlerEnvironment,
      gesture: gestureParameter,
      pan,
    };
  }

  // The body re-applies state-dependent props once at its end if it set state.
  const context: StatementContext = {stateChanged: false, output};
  return {
    body: lowerBody(statements, handlerEnvironment, state, context),
    updatesState: context.stateChanged,
  };
}

/**
 * Lowers a value-callback (e.g., Switch onValueChange) — binds its first param to `valueCode`, not an event.
 *
 * @param functionNode  The callback.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param output  Everything emitted so far.
 * @param slotKind  The value's kind.
 * @param isBoolean  The value is a boolean, so text prints it as true/false.
 * @param valueExpression  The value as a typed expression.
 * @param secondValueExpression  The second parameter's value as a typed expression, if any.
 *
 * @returns The callback.
 */
export function lowerValueHandler(
  functionNode: FunctionNode,
  componentEnvironment: Env,
  state: StateTable,
  output: Out,
  slotKind: SlotKind,
  isBoolean: boolean,
  valueExpression: IrExpr,
  secondValueExpression?: IrExpr,
): IrCallback {
  const environment = withAlertBase(componentEnvironment);
  // A <Switch> hands its callback a boolean; carry that so `'on=' + v` prints true/false, not 1/0.
  const valueParameter =
    functionNode.params[0]?.type === 'Identifier'
      ? functionNode.params[0].name
      : null;
  const locals = new Map<string, Local>(environment.locals);
  if (valueParameter) {
    locals.set(valueParameter, {
      slotKind,
      isBoolean,
      expression: valueExpression,
    });
  }

  // A RANGE <Dial>'s second parameter binds the same way, lowering to the event's value_start with no object on device.
  const secondParameter =
    functionNode.params[1]?.type === 'Identifier'
      ? functionNode.params[1].name
      : null;
  if (secondParameter && secondValueExpression) {
    locals.set(secondParameter, {slotKind, expression: secondValueExpression});
  }

  // Lower the body (an expression body is a single statement); it re-applies state once if it set any.
  const context: StatementContext = {stateChanged: false, output};
  const body = functionNode.body;
  const statements: t.Statement[] =
    body.type === 'BlockStatement'
      ? body.body
      : [{type: 'ExpressionStatement', expression: body}];
  return {
    body: lowerBody(statements, {...environment, locals}, state, context),
    updatesState: context.stateChanged,
  };
}
