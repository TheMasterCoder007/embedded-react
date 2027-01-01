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

import {attemptLowering, checkNumber, whenTyped} from './check.mts';
import {
  copyLocal,
  holdLater,
  holdsUntyped,
  readLocalOf,
  readStateOf,
  localShape,
  shapeOf,
  typedLater,
} from './typing.mts';
import type {Shape} from './typing.mts';
import {traverse} from '@babel/core';
import {isContextRead} from './contexts.mts';
import {
  ENGINE_STRING_MAX,
  aotError,
  locateError,
  withLoc,
} from './diagnostics.mts';
import {
  bootSlotOf,
  containsBoot,
  foldBoot,
  isBoot,
  wholeBootValue,
} from './boot.mts';
import {
  InstanceValue,
  RefusedValue,
  RuntimeLeaf,
  evalStatic,
  setBinding,
  fixedDigitsProblem,
  foldScope,
  hasBinding,
  holdsRuntime,
  includesProblem,
  type NumberReader,
  isNaNCall,
  markShadowedCall,
  numberReaderOf,
  numberReaderProblem,
  searchProblem,
  toStringProblem,
  padFillProblem,
  padWidthProblem,
  rethrowFoldLimit,
  slicePositionProblem,
  withUndefined,
  testable,
  nullableObjects,
} from './static-eval.mts';
import {lowerGestureField} from './pan-responder.mts';
import {derivedListOf, rowItemOf} from './list-order.mts';
import {
  callbackComparison,
  callbackListOf,
  functionAsValue,
  mapReadOf,
} from './stored-callbacks.mts';
import {MAX_LIST_CAPACITY} from './options.mts';
import {fieldsUnder, inferItemStruct, itemReadOf} from './list-items.mts';
import {helperValueOf, returnedExpression} from './helper-values.mts';
import {findIndexOf, listCallLoopOf, listCallOf} from './list-calls.mts';
import {workedValueOf} from './worked-values.mts';
import {isObjectTree, propertyKey} from './records.mts';
import {
  builtValueOf,
  keepWritten,
  pickedMember,
  runtimeFieldOf,
  unknownPick,
  writtenOf,
} from './picked-values.mts';
import {
  lowerNativeCall,
  nativeAvailableOf,
  unkeptRecordError,
  nativeCalleeOf,
  readsNativeModule,
} from './native-modules.mts';
import {
  lowerTagTest,
  narrowOn,
  narrowed,
  tagTestOf,
} from './tagged-records.mts';
import {unkeptScrollError} from './scroll-to.mts';
import type * as t from '@babel/types';
import type {BootValue} from './boot.mts';
import type {AotError, SourcePosition} from './diagnostics.mts';
import type {IrSlotStore, IrSource, IrSourceDivisor} from './ir/source.mts';
import type {
  SlotKind,
  Env,
  ItemField,
  ListState,
  Local,
  Presence,
  ScalarState,
  Scope,
  SlotValue,
  WrittenValue,
} from './types.mts';
import type {
  DatePartName,
  EventField,
  FloatMath,
  IrArithmetic,
  IrBoolean,
  IrCompare,
  IrExpr,
  IrLocal,
  IrNumber,
  IrString,
  IrTyped,
  LayoutField,
  NativeType,
  WholeHelper,
} from './ir/expressions.mts';
import type {IrType, SlotWidths} from './ir/types.mts';
import type {
  IrText,
  IrTextBoolean,
  IrTextEdit,
  IrTextPart,
  IrTextValue,
} from './ir/text.mts';
import {TEXT_END} from './ir/text.mts';
import {splitFallback} from './nullable-states.mts';
import {isConstantObject, stringLookupOf} from './string-lookups.mts';
import {
  BOOL,
  FLOAT,
  FUNCTION,
  INT,
  INT64_NUMBER,
  INT64_MATH,
  STRING,
  TIME,
  isBoolean,
  isConvertible64,
  isIntSlot,
  isTime,
  int64Join,
  int64Of,
  stateType,
  refType,
  slotOf,
  typeOfSlot,
  typeOfSlotValue,
  wideSlotOf,
} from './ir/types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A JS expression split into text parts, and whether JS would treat it as a string. */
interface TextParts {
  isString: boolean;
  parts: IrTextPart[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The binary operators lowered as arithmetic, and those lowered as comparisons. */
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const COMPARE = new Set(['<', '>', '<=', '>=', '==', '!=', '===', '!==']);

/** The saturating helper each whole-number operator lowers to in the IR. */
const CHECKED_HELPER: Record<string, WholeHelper> = {
  '+': 'add',
  '-': 'sub',
  '*': 'mul',
};

/** Expressions an app may write over values worked out at boot, which then read as one boot slot. */
const WHOLE_BOOT_TYPES = new Set([
  'BinaryExpression',
  'UnaryExpression',
  'LogicalExpression',
  'ConditionalExpression',
  'CallExpression',
]);

/** The range of an int. */
const INT_MIN = -(2 ** 31);
export const INT_MAX = 2 ** 31 - 1;

/** The type a native method's result is read as. */
const NATIVE_TYPES: Record<NativeType, IrType> = {
  int: INT,
  float: FLOAT,
  bool: BOOL,
  int64: INT64_NUMBER,
  string: STRING,
};

/** The Math functions that keep a whole number whole. */
const WHOLE_MATH = new Set([
  'floor',
  'ceil',
  'round',
  'trunc',
  'abs',
  'min',
  'max',
]);

/** The Date getters, each one part of a date. */
const DATE_GETTERS: ReadonlySet<string> = new Set<DatePartName>([
  'getHours',
  'getMinutes',
  'getSeconds',
  'getDay',
  'getDate',
  'getMonth',
  'getFullYear',
]);

/** The helper that rounds `a / b` for two whole numbers the way each Math function does. */
const INT_ROUND_DIVISION = new Map<string, WholeHelper>([
  ['floor', 'floordiv'],
  ['ceil', 'ceildiv'],
  ['round', 'rounddiv'],
  ['trunc', 'div'],
]);

/** The Math functions of one argument, and of two, that are worked out on floats. */
const FLOAT_MATH_UNARY = new Set([
  'sin',
  'cos',
  'tan',
  'sqrt',
  'abs',
  'round',
  'floor',
  'ceil',
]);
const FLOAT_MATH_BINARY = new Set(['min', 'max', 'atan2', 'pow']);

/** While the typing pass infers slot widths: the slots it takes to hold 64 bits, and what each holds. */
let assumedWide: SlotWidths | null = null;

/** How a state or local whose type the typing pass works out is typed while it infers slot widths. */
const assumedTypes = new WeakMap<object, () => IrType>();

/** The fields of an onLayout rect. */
const LAYOUT_FIELDS = new Set(['x', 'y', 'width', 'height']);

/** The event field each field of a press event's `nativeEvent` reads. */
const PRESS_FIELDS: ReadonlyMap<string, EventField> = new Map([
  ['locationX', 'locationX'],
  ['locationY', 'locationY'],
  ['pageX', 'x'],
  ['pageY', 'y'],
]);

/** The largest 32-bit int. */
const INT32_MAX = 0x7fffffff;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A 64-bit timestamp met a float, which would round it.
 *
 * @returns The error, for the caller to throw.
 */
export const mix64Error = (): AotError =>
  aotError(
    'AOT: a 64-bit time value cannot be mixed with a float',
    'Date.now() and performance.now() are whole milliseconds in a 64-bit integer, and a ' +
      'float would round them. Keep the arithmetic whole — e.g. Math.floor(ms / 1000), not ' +
      'ms * 0.001.',
  );

/**
 * A 64-bit timestamp met a boolean in `&&` / `||` / `?:`, where JS would hand back the boolean itself.
 *
 * @param what  The construct, for the message.
 *
 * @returns The error, for the caller to throw.
 */
const bool64Error = (what: string): AotError =>
  aotError(
    `AOT: ${what} cannot mix a boolean with a 64-bit time value`,
    'JS would give back the boolean itself (and false renders as no text), which a 64-bit ' +
      'integer cannot hold. Use a number on both sides, e.g. `on ? Date.now() : 0`.',
  );

/**
 * A Date is made only to read one part of it at once, as in Flow A's lite profile: there are no Date objects to
 * keep.
 *
 * @returns The error, for the caller to throw.
 */
const dateObjectError = (): AotError =>
  aotError(
    'AOT: Date objects are not kept — only Date.now() and a part read at once, as in new Date(ms).getHours()',
    'keep time as milliseconds from Date.now(), and read a part where it is used with new Date(ms) and ' +
      'getHours, getMinutes, getSeconds, getDay, getDate, getMonth or getFullYear.',
  );

/**
 * The Date a getter is called on at once, `new Date()` or `new Date(ms)`, when `node` is such a call.
 *
 * @param node  The call.
 * @param environment  The expression environment.
 *
 * @returns The getter and the Date's argument (null for now), or null when the call is something else.
 */
function dateGetterOf(
  node: t.CallExpression,
  environment: Env,
): {part: DatePartName; time: t.Expression | null} | null {
  const {callee} = node;
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    callee.property.type !== 'Identifier' ||
    callee.object.type !== 'NewExpression' ||
    callee.object.callee.type !== 'Identifier' ||
    callee.object.callee.name !== 'Date' ||
    environment.shadowedClock?.has(callee.object)
  ) {
    return null;
  }

  const getter = callee.property.name;
  const dateArguments = callee.object.arguments;
  if (!DATE_GETTERS.has(getter) || node.arguments.length) {
    throw aotError(
      `AOT: unsupported Date method ${getter}(…)`,
      'a Date gives getHours(), getMinutes(), getSeconds(), getDay(), getDate(), getMonth() and ' +
        'getFullYear(), each with no arguments. Build other text from those parts.',
    );
  }
  if (dateArguments.length > 1 || dateArguments[0]?.type === 'SpreadElement') {
    throw aotError(
      'AOT: a Date is made from now or from milliseconds: new Date() or new Date(ms)',
      'pass the milliseconds since the epoch, as Date.now() gives them.',
    );
  }

  return {
    part: getter as DatePartName,
    time: (dateArguments[0] as t.Expression | undefined) ?? null,
  };
}

/**
 * Types a Date getter: the time it reads has to be whole milliseconds.
 *
 * @param part  The getter.
 * @param time  The time, typed.
 *
 * @returns The part, an int.
 */
function typeDatePart(part: DatePartName, time: IrExpr): IrExpr {
  if (time.type.kind !== 'int' && time.type.kind !== 'int64') {
    throw aotError(
      `AOT: new Date(ms) takes whole milliseconds, not a ${time.type.kind}`,
      'pass a whole number, e.g. a state that holds Date.now(), or Math.floor(ms).',
    );
  }

  return {kind: 'datePart', part, time, type: INT};
}

/**
 * The `Date` / `performance` calls whose name is the app's own binding — a const, a param, an import —
 * rather than the global, so they are not the engine clock. Babel's scopes decide, as JS would. A call of the
 * app's own `Number`, `parseInt` or `parseFloat` is marked the same way, for the folds too.
 *
 * @param ast  The parsed app.
 *
 * @returns The shadowed calls.
 */
export function findShadowedClockCalls(ast: t.File): WeakSet<t.Node> {
  const calls = new WeakSet<t.Node>();
  traverse(ast, {
    'CallExpression|NewExpression'(path) {
      const callee = (path.node as t.CallExpression | t.NewExpression).callee;
      const id = callee.type === 'MemberExpression' ? callee.object : callee;
      if (id.type !== 'Identifier' || !path.scope.getBinding(id.name)) return;
      if (id.name === 'Date' || id.name === 'performance') {
        calls.add(path.node);
      } else if (NUMBER_READERS.has(id.name)) {
        markShadowedCall(path.node);
      }
    },
  });

  return calls;
}

/**
 * `node` as an integer compile-time constant, or null.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The integer, or null when the expression is not one.
 */
export function staticInt(node: t.Node, environment: Env): number | null {
  try {
    const value = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
      'strict',
    );
    return Number.isInteger(value) ? (value as number) : null;
  } catch {
    return null;
  }
}

/**
 * A compile-time number, typed. A whole number too big for an int is a 64-bit constant, so whole-number math
 * keeps it exact; past 64 bits it is a float.
 *
 * @param value  The number.
 *
 * @returns Its constant.
 */
function numConst(value: number): IrNumber {
  if (!Number.isInteger(value) || value < -(2 ** 63) || value >= 2 ** 63) {
    return {kind: 'number', value, type: FLOAT};
  }

  if (value < INT_MIN || value > INT_MAX) {
    return {kind: 'number', value, type: INT64_NUMBER};
  }

  return {kind: 'number', value, type: INT};
}

/**
 * A compile-time number as written. One that ends up a float (a fraction, or past 64 bits) is checked by the
 * check pass, at the expression: a float holds no NaN or Infinity, a folded `0 / 0` say.
 *
 * @param value  The number.
 * @param location  Where it is.
 *
 * @returns Its source.
 */
function numberSource(
  value: number,
  location: SourcePosition | undefined,
): IrSource {
  if (numConst(value).type.kind === 'float') {
    checkNumber(value);
  }

  return {kind: 'number', value, location};
}

/**
 * A read of a value worked out at boot. One boot cannot work out is taken at the build's panel instead, which
 * the panel at boot must then give too.
 *
 * @param value  The value.
 * @param location  Where it is read.
 *
 * @returns Its source.
 */
function bootSource(
  value: BootValue,
  location: SourcePosition | undefined,
): IrSource {
  const slot = bootSlotOf(value);
  if (slot) {
    return {
      kind: 'fixed',
      expression: {kind: 'boot', slot, type: slot.type},
      location,
    };
  }

  const buildValue = foldBoot(value);
  if (typeof buildValue === 'number') return numberSource(buildValue, location);
  if (typeof buildValue === 'string') {
    return {kind: 'string', value: buildValue, location};
  }

  if (typeof buildValue === 'boolean') {
    return {kind: 'boolean', value: buildValue, location};
  }

  throw new Error(
    'AOT: a value derived from the panel size cannot be used in a dynamic expression',
  );
}

/**
 * Whether an expression names a binding that is, or holds, a value worked out at boot.
 *
 * @param node  The expression.
 * @param scope  The constants it reads.
 *
 * @returns True when it does.
 */
function readsBootName(node: unknown, scope: Scope): boolean {
  if (typeof node !== 'object' || node === null) return false;
  if (Array.isArray(node)) return node.some(item => readsBootName(item, scope));
  const typed = node as t.Node;
  if (typed.type === 'Identifier') {
    return hasBinding(scope, typed.name) && containsBoot(scope[typed.name]);
  }

  // A member's name and an object key are not reads.
  if (typed.type === 'MemberExpression') {
    return (
      readsBootName(typed.object, scope) ||
      (typed.computed && readsBootName(typed.property, scope))
    );
  }

  if (typed.type === 'ObjectProperty' && !typed.computed) {
    return readsBootName(typed.value, scope);
  }

  return Object.entries(typed).some(
    ([key, value]) => key !== 'loc' && readsBootName(value, scope),
  );
}

/**
 * An expression that depends only on the panel, read as a whole from its boot slot, so it is worked out once and
 * in double precision. Null for one that also reads state, or that boot cannot work out.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param location  Where it is.
 *
 * @returns Its source, or null.
 */
function wholeBootSource(
  node: t.Node,
  environment: Env,
  location: SourcePosition | undefined,
): IrSource | null {
  const scope = foldScope(environment, environment.constants ?? {});
  if (!readsBootName(node, scope)) return null;
  let value: unknown;
  try {
    value = evalStatic(node, scope, 'boot');
  } catch {
    return null;
  }

  if (!isBoot(value) || !value.lowerable) return null;
  const whole = wholeBootValue(node, scope, value);
  const slot = whole && bootSlotOf(whole);
  return slot
    ? {
        kind: 'fixed',
        expression: {kind: 'boot', slot, type: slot.type},
        location,
      }
    : null;
}

/**
 * A compile-time string.
 *
 * @param value  The string.
 *
 * @returns Its constant.
 */
const stringConst = (value: string): IrString => ({
  kind: 'string',
  value,
  type: STRING,
});

/**
 * A compile-time boolean, held in an int slot.
 *
 * @param value  The boolean.
 *
 * @returns Its constant.
 */
const boolConst = (value: boolean): IrBoolean => ({
  kind: 'boolean',
  value,
  type: BOOL,
});

/**
 * A read of a local, typed as the local is.
 *
 * @param local  The local.
 *
 * @returns The read.
 */
const localRead = (local: Local): IrLocal => ({
  kind: 'local',
  local,
  type: typeOfSlotValue(local),
});

/**
 * Whole-number math JS would not cut to 32 bits: `+ - *`, negation, `%`, and the Math functions that keep a
 * whole number whole. Beside a 64-bit value all of it is worked out in 64 bits, however deep it sits.
 *
 * @param node  The expression.
 *
 * @returns Whether it is such math.
 */
const keepsMath64Node = (node: t.Node): boolean =>
  (node.type === 'BinaryExpression' &&
    (Boolean(CHECKED_HELPER[node.operator]) || node.operator === '%')) ||
  (node.type === 'UnaryExpression' && node.operator === '-') ||
  (node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'Math' &&
    WHOLE_MATH.has((node.callee.property as t.Identifier).name));

/**
 * keepsMath64Node, for a source expression.
 *
 * @param source  The expression.
 *
 * @returns Whether it is whole-number math JS would not cut to 32 bits.
 */
const keepsMath64 = (source: IrSource): boolean =>
  (source.kind === 'binary' &&
    (Boolean(CHECKED_HELPER[source.operator]) || source.operator === '%')) ||
  (source.kind === 'unary' && source.operator === '-') ||
  (source.kind === 'math' && source.wholeMath);

/**
 * A 64-bit value computed at runtime from a timestamp, as opposed to a 64-bit constant or whole-number math
 * widened to 64 bits beside one.
 *
 * @param expression  The lowered expression.
 *
 * @returns Whether it is a timestamp.
 */
export const isTime64 = (expression: IrTyped): boolean =>
  isTime(expression.type);

/**
 * Besides a float, a 64-bit number that is not a time converts, as in JS; only a timestamp refuses.
 *
 * @param operands  The operands.
 *
 * @returns The operands, with any such number converted to float when one of them is a float.
 */
const litPeers = (...operands: IrExpr[]): IrExpr[] =>
  operands.some(operand => operand.type.kind === 'float')
    ? operands.map((operand): IrExpr =>
        isConvertible64(operand.type)
          ? {kind: 'toFloat', operand, type: FLOAT}
          : operand,
      )
    : operands;

/**
 * The error for a divisor that is not a constant where a time's has to be one.
 *
 * @param location  Where the divisor is.
 *
 * @returns The error, for the caller to throw.
 */
function nonConstantDivisorError(
  location: SourcePosition | undefined,
): AotError {
  const error = aotError(
    'AOT: a 64-bit time value can only be divided by a constant',
    'the divisor must be known at compile time — e.g. `ms % 1000`, `Math.floor(ms / ' +
      '60000)`. For a divisor from state, reduce the timestamp first: `(ms % 86400000) / ' +
      'period`.',
  );
  if (location) {
    error.aotLoc = location;
  }

  return error;
}

/**
 * The divisor of a timestamp's `%` or Math.floor / ceil / round / trunc(a / b), which has to be a constant;
 * for one from state, an app reduces the timestamp first. A constant 0 gives JS's answer as the int math
 * converts it: a remainder of 0, or a quotient saturated by the dividend's sign.
 *
 * @param node  The divisor.
 * @param environment  The expression environment.
 *
 * @returns The divisor's value.
 */
export function constDivisor(node: t.Node, environment: Env): number {
  const divisor = staticInt(node, environment);
  if (divisor !== null) return divisor;

  throw nonConstantDivisorError(node.loc?.start);
}

/**
 * The divisor a source expression records, which has to be a constant (see constDivisor).
 *
 * @param divisor  The divisor.
 *
 * @returns Its value.
 */
function sourceDivisor(divisor: IrSourceDivisor): number {
  if (divisor.constant !== null) return divisor.constant;

  throw nonConstantDivisorError(divisor.location);
}

/**
 * `+ - * %` with a 64-bit value on either side, kept whole. `+ - *` saturate at the int64 limits. With a
 * timestamp in it, `%` takes a constant; whole-number math widened beside one takes any divisor, as the int
 * `%` does. The result narrows back to int when the divisor or the dividend fits one, so `ms % 1000` is an
 * ordinary number again. `/` is refused: JS would give a fraction, and the whole-number division is written
 * Math.floor(a / b).
 *
 * @param source  The binary expression.
 * @param left  Its typed left operand.
 * @param right  Its typed right operand.
 *
 * @returns The typed expression.
 */
function typeArith64(
  source: Extract<IrSource, {kind: 'binary'}>,
  left: IrExpr,
  right: IrExpr,
): IrExpr {
  if (left.type.kind === 'float' || right.type.kind === 'float') {
    throw mix64Error();
  }

  if (source.operator === '/') {
    throw aotError(
      'AOT: `/` on a 64-bit time value is not supported',
      'JS division gives a fraction, which a 64-bit integer cannot hold. Use Math.floor(a / ' +
        'b) for whole units — e.g. Math.floor(ms / 1000) for seconds.',
    );
  }

  // With no timestamp on either side, this is whole-number math widened to 64 bits.
  const isWide = !isTime64(left) && !isTime64(right);

  // `%`: zero/±1 divisors give 0, a timestamp needs a constant divisor, and the result narrows to int if it fits.
  if (source.operator === '%') {
    const staticDivisor = source.divisor.constant;
    // JS gives NaN for a zero divisor, which is 0 here, as the int `%` has it.
    if (staticDivisor === 0) return numConst(0);

    if (isWide && staticDivisor === null) {
      return {
        kind: 'helper',
        helper: 'mod',
        bits: 64,
        callArguments: [left, right],
        type: INT64_MATH,
      };
    }

    const divisor = sourceDivisor(source.divisor);
    // ±1 leaves no remainder, and INT64_MIN % -1 overflows.
    if (divisor === 1 || divisor === -1) return numConst(0);

    if (Math.abs(divisor) <= INT32_MAX || isIntSlot(left.type)) {
      return {kind: 'narrowRemainder', left, right, type: INT};
    }

    return {
      kind: 'arithmetic',
      operator: '%',
      left,
      right,
      type: isWide ? INT64_MATH : TIME,
    };
  }

  // `+ - *`: the saturating 64-bit helper.
  return {
    kind: 'helper',
    helper: CHECKED_HELPER[source.operator],
    bits: 64,
    callArguments: [left, right],
    type: isWide ? INT64_MATH : TIME,
  };
}

/**
 * Math.floor / ceil / round / trunc over `a / b` with a 64-bit timestamp on either side, as exact integer
 * division by a constant (see constDivisor); a zero one saturates by the dividend's sign, as JS's ±Infinity
 * converts. Null when neither side is a timestamp, which leaves it to the whole-number or float path.
 *
 * @param mathFunction  The Math function's name.
 * @param division  Its one argument, the division.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed call, or null when it is not this case.
 */
function typeTimeRoundDiv(
  mathFunction: string,
  division: Extract<IrSource, {kind: 'binary'}>,
  math64: boolean,
): IrExpr | null {
  const dividend = typeSource(division.left, math64);
  const divisor = typeSource(division.right, math64);
  if (!isTime64(dividend) && !isTime64(divisor)) return null;

  if (dividend.type.kind === 'float' || divisor.type.kind === 'float') {
    throw mix64Error();
  }

  if (dividend.type.kind === 'string' || divisor.type.kind === 'string')
    return null;

  // Dividing by -1 is a negation, which saturates; a plain `/` would overflow on INT64_MIN / -1.
  if (sourceDivisor(division.divisor) === -1) {
    return {
      kind: 'helper',
      helper: 'neg',
      bits: 64,
      callArguments: [dividend],
      type: TIME,
    };
  }

  return {
    kind: 'helper',
    helper: INT_ROUND_DIVISION.get(mathFunction)!,
    bits: 64,
    callArguments: [dividend, divisor],
    type: TIME,
  };
}

/**
 * Math.floor / ceil / round / trunc over `a / b` with two whole numbers, as exact integer division: the float
 * path rounds an operand past 2^24, so Math.floor(16777217 / 1) would come out 16777216. A zero divisor keeps
 * JS's answer as an int (±Infinity saturates by the dividend's sign, 0 / 0 is 0), and
 * INT_MIN / -1 saturates too. Beside a 64-bit value, or with a 64-bit operand that is not a timestamp (a
 * constant past the int range, or math already widened), it divides in 64 bits, since JS would not cut the
 * operands to 32. Null for anything else, which leaves it to the float path.
 *
 * @param mathFunction  The Math function's name.
 * @param division  Its one argument, the division.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed call, or null when it is not this case.
 */
function typeIntRoundDiv(
  mathFunction: string,
  division: Extract<IrSource, {kind: 'binary'}>,
  math64: boolean,
): IrExpr | null {
  // Divide in 64 bits beside a 64-bit value, when both operands are whole numbers and neither is a timestamp.
  const dividend = typeSource(division.left, math64);
  const divisor = typeSource(division.right, math64);
  if (
    math64 ||
    dividend.type.kind === 'int64' ||
    divisor.type.kind === 'int64'
  ) {
    const isWhole = (operand: IrExpr) =>
      isIntSlot(operand.type) ||
      (operand.type.kind === 'int64' && !isTime64(operand));
    if (!isWhole(dividend) || !isWhole(divisor)) return null;
    return {
      kind: 'helper',
      helper: INT_ROUND_DIVISION.get(mathFunction)!,
      bits: 64,
      callArguments: [dividend, divisor],
      type: INT64_MATH,
    };
  }

  // Otherwise divide two ints in 32 bits; anything else is left to the float path.
  if (!isIntSlot(dividend.type) || !isIntSlot(divisor.type)) return null;
  return {
    kind: 'helper',
    helper: INT_ROUND_DIVISION.get(mathFunction)!,
    bits: 32,
    callArguments: [dividend, divisor],
    type: INT,
  };
}

/**
 * Math.* over a 64-bit timestamp: only what stays exact in whole numbers.
 *
 * @param mathFunction  The Math function's name.
 * @param argumentExpressions  Its typed arguments, at least one of them 64-bit.
 *
 * @returns The typed call.
 */
function typeMath64(
  mathFunction: string,
  argumentExpressions: IrExpr[],
): IrExpr {
  if (
    argumentExpressions.some(
      argumentExpression => argumentExpression.type.kind === 'float',
    )
  ) {
    throw mix64Error();
  }

  if (
    argumentExpressions.every(
      argumentExpression =>
        isIntSlot(argumentExpression.type) ||
        argumentExpression.type.kind === 'int64',
    )
  ) {
    // Whole-number math with no timestamp in it stays whole-number math.
    const isWide = !argumentExpressions.some(isTime64);
    // A timestamp is already whole, so rounding leaves it as it is.
    if (
      (mathFunction === 'floor' ||
        mathFunction === 'round' ||
        mathFunction === 'ceil' ||
        mathFunction === 'trunc') &&
      argumentExpressions.length === 1
    ) {
      return {
        kind: 'wholeRound',
        operand: argumentExpressions[0],
        type: isWide ? INT64_MATH : TIME,
      };
    }

    if (mathFunction === 'abs' && argumentExpressions.length === 1) {
      return {
        kind: 'helper',
        helper: 'abs',
        bits: 64,
        callArguments: [argumentExpressions[0]],
        type: isWide ? INT64_MATH : TIME,
      };
    }

    if (
      (mathFunction === 'min' || mathFunction === 'max') &&
      argumentExpressions.length === 2
    ) {
      return {
        kind: 'helper',
        helper: mathFunction,
        bits: 64,
        callArguments: [argumentExpressions[0], argumentExpressions[1]],
        type: isWide ? INT64_MATH : TIME,
      };
    }
  }

  throw aotError(
    `AOT: Math.${mathFunction}(...) on a 64-bit time value is not supported`,
    'Math.floor / round / ceil / trunc / abs / min / max keep a timestamp exact; for ' +
      'anything else, reduce it to a small number first, e.g. `ms % 1000`.',
  );
}

/**
 * Types a unary expression: a whole number negates through the saturating helper, anything else as itself.
 *
 * @param source  The expression.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed expression.
 */
function typeUnary(
  source: Extract<IrSource, {kind: 'unary'}>,
  math64: boolean,
): IrExpr {
  const operand = typeSource(source.operand, math64);
  if (
    (source.operator === '-' || source.operator === '+') &&
    operand.type.kind === 'string'
  ) {
    throw aotError(
      `AOT: unary "${source.operator}" on a string is not supported`,
      "JS would coerce the string to a number; the AOT doesn't. Keep the operand numeric.",
    );
  }

  // Negating the minimum overflows, so a whole number saturates the way `+ - *` do.
  if (
    source.operator === '-' &&
    (isIntSlot(operand.type) || operand.type.kind === 'int64')
  ) {
    const is64Bit = operand.type.kind === 'int64' || math64;
    return is64Bit
      ? {
          kind: 'helper',
          helper: 'neg',
          bits: 64,
          callArguments: [operand],
          type: operand.type.kind === 'int64' ? operand.type : INT64_MATH,
        }
      : {
          kind: 'helper',
          helper: 'neg',
          bits: 32,
          callArguments: [operand],
          type: INT,
        };
  }

  // Only `!` yields a boolean; unary +/- coerce to a number, so `+flag` drops its boolean-ness.
  return {
    kind: 'unary',
    operator: source.operator,
    operand,
    type:
      source.operator === '!'
        ? BOOL
        : isBoolean(operand.type)
          ? INT
          : operand.type,
  };
}

/**
 * Types a binary expression: arithmetic (whole numbers saturate, 64-bit beside a time, floats as floats) or a
 * comparison. Beside a 64-bit value, whole-number math on either side is typed again in 64 bits, as JS never
 * cuts it to 32.
 *
 * @param source  The expression.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed expression.
 */
function typeBinary(
  source: Extract<IrSource, {kind: 'binary'}>,
  math64: boolean,
): IrExpr {
  let left = typeSource(source.left, math64);
  let right = typeSource(source.right, math64);
  if (left.type.kind === 'int64' || right.type.kind === 'int64') {
    if (isIntSlot(left.type) && keepsMath64(source.left)) {
      left = typeSource(source.left, true);
    }

    if (isIntSlot(right.type) && keepsMath64(source.right)) {
      right = typeSource(source.right, true);
    }
  }
  [left, right] = litPeers(left, right);

  // Arithmetic: refuse strings, hand 64-bit math to typeArith64, and saturate whole-number `+ - *`.
  if (ARITHMETIC.has(source.operator)) {
    if (left.type.kind === 'string' || right.type.kind === 'string') {
      // String `+` has no single value; only a destination that holds text can lower it, via lowerText().
      if (source.operator === '+') {
        throw aotError(
          'AOT: string concatenation is not supported in this position',
          'a `+` chain over strings only works where the value lands in text: a <Text> body, a string ' +
            'useState setter, or a <TextInput value>.',
        );
      }
      // JS would coerce the string to a number; the AOT doesn't.
      throw aotError(
        `AOT: "${source.operator}" on a string is not supported`,
        'keep both operands numeric — a string cannot be coerced to a number here.',
      );
    }
    // `/` takes a 64-bit constant as an ordinary number; only a runtime 64-bit value is refused it.
    if (
      isTime64(left) ||
      isTime64(right) ||
      ((left.type.kind === 'int64' || right.type.kind === 'int64') &&
        (CHECKED_HELPER[source.operator] || source.operator === '%'))
    ) {
      return typeArith64(source, left, right);
    }

    if (source.operator === '/') {
      return {kind: 'floatDivide', left, right, type: FLOAT};
    }

    const isFloat = left.type.kind === 'float' || right.type.kind === 'float';
    const checkedHelper = !isFloat && CHECKED_HELPER[source.operator];
    if (checkedHelper) {
      return math64
        ? {
            kind: 'helper',
            helper: checkedHelper,
            bits: 64,
            callArguments: [left, right],
            type: INT64_MATH,
          }
        : {
            kind: 'helper',
            helper: checkedHelper,
            bits: 32,
            callArguments: [left, right],
            type: INT,
          };
    }

    // A 0 divisor (NaN in JS) or -1 (INT_MIN % -1 overflows) gives 0; other constants need no check.
    if (!isFloat && source.operator === '%') {
      const staticDivisor = source.divisor.constant;
      if (staticDivisor === 0 || staticDivisor === -1) {
        return numConst(0);
      }
      if (staticDivisor === null) {
        return {
          kind: 'helper',
          helper: 'mod',
          bits: 32,
          callArguments: [left, right],
          type: INT,
        };
      }
    }

    // fmod matches JS's `%` exactly, zero and infinite divisors included.
    if (isFloat && source.operator === '%') {
      return {
        kind: 'floatMath',
        mathFunction: 'mod',
        callArguments: [left, right],
        type: FLOAT,
      };
    }

    return {
      kind: 'arithmetic',
      operator: source.operator as IrArithmetic['operator'],
      left,
      right,
      type: isFloat ? FLOAT : INT,
    };
  }

  // Comparisons: strings by their text, everything else as a plain comparison yielding a boolean.
  if (COMPARE.has(source.operator)) {
    const comparison =
      source.operator === '==='
        ? '=='
        : source.operator === '!=='
          ? '!='
          : source.operator;
    if (left.type.kind === 'string' || right.type.kind === 'string') {
      if (slotOf(left.type) !== slotOf(right.type)) {
        // A strict comparison never coerces, so a string against a number is decided statically.
        if (source.operator === '===' || source.operator === '!==') {
          return boolConst(source.operator === '!==');
        }

        throw aotError(
          'AOT: a string cannot be compared with a number',
          `\`${source.operator}\` coerces the string to a number in JS, which the AOT doesn't reproduce. ` +
            `Compare like with like, or use === / !== (which never coerce).`,
        );
      }
      // Strings order by UTF-16 code unit, as JS orders them.
      if (comparison !== '==' && comparison !== '!=') {
        return {
          kind: 'compare',
          operator: comparison as IrCompare['operator'],
          left: {kind: 'stringOrder', left, right, type: INT},
          right: {kind: 'number', value: 0, type: INT},
          type: BOOL,
        };
      }

      return {
        kind: 'stringEquals',
        operator: comparison,
        left,
        right,
        type: BOOL,
      };
    }
    // A float compared with a timestamp would round it.
    if (
      (left.type.kind === 'int64' || right.type.kind === 'int64') &&
      (left.type.kind === 'float' || right.type.kind === 'float')
    ) {
      throw mix64Error();
    }

    // `true === 1` is false in JS but true in an int slot; fold it when the other side is surely a number.
    const isSurelyNumber = (isWrittenAsNumber: boolean, operand: IrExpr) =>
      !isBoolean(operand.type) &&
      (operand.type.kind === 'float' ||
        operand.type.kind === 'int64' ||
        isWrittenAsNumber);
    if (
      (source.operator === '===' || source.operator === '!==') &&
      ((isBoolean(left.type) && isSurelyNumber(source.rightIsNumber, right)) ||
        (isBoolean(right.type) && isSurelyNumber(source.leftIsNumber, left)))
    ) {
      return boolConst(source.operator === '!==');
    }

    return {
      kind: 'compare',
      operator: comparison as IrCompare['operator'],
      left,
      right,
      type: BOOL,
    };
  }

  throw new Error(`AOT: unsupported binary operator "${source.operator}"`);
}

/**
 * Types `&&` / `||`. JS returns an operand, so with a 64-bit side the value is kept instead of collapsing it
 * to 0/1.
 *
 * @param source  The expression.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed expression.
 */
function typeLogical(
  source: Extract<IrSource, {kind: 'logical'}>,
  math64: boolean,
): IrExpr {
  const [left, right] = litPeers(
    typeSource(source.left, math64),
    typeSource(source.right, math64),
  );
  if (left.type.kind === 'int64' || right.type.kind === 'int64') {
    if (left.type.kind === 'float' || right.type.kind === 'float') {
      throw mix64Error();
    }

    if (left.type.kind === 'string' || right.type.kind === 'string') {
      throw aotError(
        `AOT: "${source.operator}" cannot mix a 64-bit time value with a string`,
        'keep both sides numbers, or write the branch out: {ms ? ms : 0}.',
      );
    }

    if (isBoolean(left.type) || isBoolean(right.type)) {
      throw bool64Error(`"${source.operator}"`);
    }

    return {
      kind: 'pick',
      operator: source.operator,
      left,
      right,
      type: int64Join(left.type, right.type),
    };
  }

  // `test || false` is the test, when both are booleans.
  if (source.operator === '||' && isBoolean(left.type)) {
    if (right.kind === 'boolean' && !right.value) return left;
    if (left.kind === 'boolean' && !left.value && isBoolean(right.type)) {
      return right;
    }
  }
  // A check for null in front of a comparison that can't be true is never true either.
  if (
    source.operator === '&&' &&
    source.left.kind === 'fixed' &&
    isBoolean(left.type) &&
    right.kind === 'boolean' &&
    !right.value
  ) {
    return right;
  }

  // Otherwise the result is the truth of the expression, a boolean only when both operands are.
  return {
    kind: 'logical',
    operator: source.operator,
    left,
    right,
    type: isBoolean(left.type) && isBoolean(right.type) ? BOOL : INT,
  };
}

/**
 * Types `test ? consequent : alternate`. Both branches share one slot: float or 64-bit if either is, and a
 * 64-bit branch beside a float or a boolean one is refused.
 *
 * @param source  The expression.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed expression.
 */
function typeConditional(
  source: Extract<IrSource, {kind: 'conditional'}>,
  math64: boolean,
): IrExpr {
  const test = typeSource(source.test, math64);
  const [consequent, alternate] = litPeers(
    typeSource(source.consequent, math64),
    typeSource(source.alternate, math64),
  );
  // A string branch beside a numeric one has no single type, so refuse it here.
  if (
    (consequent.type.kind === 'string') !==
    (alternate.type.kind === 'string')
  ) {
    throw aotError(
      'AOT: a ternary cannot mix a string branch with a numeric one',
      "both branches must be the same kind — quote the number to keep it text, e.g. {ok ? '1' : 'none'}.",
    );
  }

  const eitherIs = (kind: SlotKind) =>
    slotOf(consequent.type) === kind || slotOf(alternate.type) === kind;
  if (eitherIs('i64') && eitherIs('float')) {
    throw mix64Error();
  }

  if (
    eitherIs('i64') &&
    (isBoolean(consequent.type) || isBoolean(alternate.type))
  ) {
    throw bool64Error('a ternary');
  }

  const slot = eitherIs('float')
    ? 'float'
    : eitherIs('i64')
      ? 'i64'
      : slotOf(consequent.type) === slotOf(alternate.type)
        ? slotOf(consequent.type)
        : 'int';
  return {
    kind: 'conditional',
    test,
    consequent,
    alternate,
    type:
      slot === 'i64'
        ? int64Join(consequent.type, alternate.type)
        : typeOfSlot(
            slot,
            isBoolean(consequent.type) && isBoolean(alternate.type),
          ),
  };
}

/**
 * Types a Math call: exact integer division first, then 64-bit math, then whole-int abs/min/max/trunc, then
 * floats.
 *
 * @param source  The call.
 * @param math64  Whole-number math is worked out in 64 bits here.
 *
 * @returns The typed call.
 */
function typeMath(
  source: Extract<IrSource, {kind: 'math'}>,
  math64: boolean,
): IrExpr {
  const {mathFunction} = source;

  // Math.min and Math.max take any number of values, the IR's two: the rest go pairwise, left to right.
  if (
    (mathFunction === 'min' || mathFunction === 'max') &&
    source.callArguments.length > 2
  ) {
    const [first, second, ...rest] = source.callArguments;
    return typeMath(
      rest.reduce<typeof source>(
        (pairs, argument) => ({...source, callArguments: [pairs, argument]}),
        {...source, callArguments: [first, second]},
      ),
      math64,
    );
  }

  if (source.exactDivision) {
    const division = source.callArguments[0] as Extract<
      IrSource,
      {kind: 'binary'}
    >;
    const timeDivision = typeTimeRoundDiv(mathFunction, division, math64);
    if (timeDivision) return timeDivision;

    const intDivision = typeIntRoundDiv(mathFunction, division, math64);
    if (intDivision) return intDivision;
  }

  let argumentExpressions = litPeers(
    ...source.callArguments.map(argument => typeSource(argument, math64)),
  );
  if (
    argumentExpressions.some(
      argumentExpression => argumentExpression.type.kind === 'int64',
    )
  ) {
    // Whole-number Math keeps a 64-bit value exact, and a time takes nothing else; the rest works on floats.
    if (WHOLE_MATH.has(mathFunction) || argumentExpressions.some(isTime64)) {
      return typeMath64(mathFunction, argumentExpressions);
    }

    argumentExpressions = argumentExpressions.map(
      (argumentExpression): IrExpr =>
        argumentExpression.type.kind === 'int64'
          ? {kind: 'toFloat', operand: argumentExpression, type: FLOAT}
          : argumentExpression,
    );
  }

  // Keep int abs/min/max whole (a float rounds past 2^24); with math64, abs widens to keep |INT_MIN|.
  if (
    argumentExpressions.length &&
    argumentExpressions.every(argumentExpression =>
      isIntSlot(argumentExpression.type),
    )
  ) {
    if (mathFunction === 'abs' && argumentExpressions.length === 1) {
      return math64
        ? {
            kind: 'helper',
            helper: 'abs',
            bits: 64,
            callArguments: [argumentExpressions[0]],
            type: INT64_MATH,
          }
        : {
            kind: 'helper',
            helper: 'abs',
            bits: 32,
            callArguments: [argumentExpressions[0]],
            type: INT,
          };
    }

    if (
      (mathFunction === 'min' || mathFunction === 'max') &&
      argumentExpressions.length === 2
    ) {
      return {
        kind: 'helper',
        helper: mathFunction,
        bits: 32,
        callArguments: [argumentExpressions[0], argumentExpressions[1]],
        type: INT,
      };
    }
  }

  // Math.trunc stays an int: an int as is, a float truncated (toward zero, NaN as 0, saturating).
  if (mathFunction === 'trunc' && argumentExpressions.length === 1) {
    return isIntSlot(argumentExpressions[0].type)
      ? {kind: 'wholeRound', operand: argumentExpressions[0], type: INT}
      : {kind: 'trunc', operand: argumentExpressions[0], type: INT};
  }

  if (FLOAT_MATH_UNARY.has(mathFunction) && argumentExpressions.length === 1) {
    // An int is already whole, so rounding leaves it as it is; a float round trip would lose digits.
    const roundsToWhole =
      mathFunction === 'round' ||
      mathFunction === 'floor' ||
      mathFunction === 'ceil';
    if (roundsToWhole && isIntSlot(argumentExpressions[0].type)) {
      return {kind: 'wholeRound', operand: argumentExpressions[0], type: INT};
    }

    const floatCall: IrExpr = {
      kind: 'floatMath',
      mathFunction: mathFunction as FloatMath,
      callArguments: [argumentExpressions[0]],
      type: FLOAT,
    };
    // round/floor/ceil yield a whole number, kept as an int so %d / int assignments are correct.
    return roundsToWhole
      ? {kind: 'toInt', operand: floatCall, type: INT}
      : floatCall;
  }

  if (FLOAT_MATH_BINARY.has(mathFunction) && argumentExpressions.length === 2) {
    return {
      kind: 'floatMath',
      mathFunction: mathFunction as FloatMath,
      callArguments: [argumentExpressions[0], argumentExpressions[1]],
      type: FLOAT,
    };
  }

  throw new Error(
    `AOT: unsupported Math.${mathFunction}(...) (arity ${argumentExpressions.length})`,
  );
}

/**
 * A read of a local while slot widths are inferred, when the typing pass has yet to say what it holds: a local
 * is what it was set from, and a `let` what it was declared with or widened to, typed with the slots assumed so
 * far.
 *
 * @param local  The local.
 *
 * @returns The typed read.
 */
function assumedLocal(local: Local): IrExpr {
  const worked = assumedTypes.get(local);
  if (worked) return {kind: 'local', local, type: worked()};
  if (local.source) return typeSource(local.source, false);
  if (!local.assignable || !local.declared) return localRead(local);

  const declared = typeSource(local.declared, false);
  const width =
    declared.type.kind === 'int' ? assumedWide!.get(local.assignable) : null;
  return {
    kind: 'local',
    local,
    type: !width ? declared.type : width === 'float' ? FLOAT : int64Of(width),
  };
}

/**
 * Says how a state or local the typing pass works out the type of is typed while it infers slot widths.
 *
 * @param slot  The state or local.
 * @param type  Its type, with the slots assumed so far.
 */
export function assumeType(
  slot: Local | ScalarState,
  type: () => IrType,
): void {
  assumedTypes.set(slot, type);
}

/**
 * The type a state or local is taken to have while slot widths are inferred (see assumeType).
 *
 * @param slot  The state or local.
 *
 * @returns Its type, with the slots assumed so far.
 */
export const assumedTypeOf = (slot: Local | ScalarState): IrType =>
  assumedTypes.get(slot)!();

/**
 * The shape of a scalar state's value.
 *
 * @param state  The state.
 *
 * @returns The shape.
 */
export const stateShape = (state: ScalarState): Shape =>
  state.isBoolean ? 'bool' : localShape(state);

/**
 * Whether a state's type is settled where it is declared: only a whole-number slot widens.
 *
 * @param state  The state.
 *
 * @returns True for a string, a boolean or a float.
 */
const isSettledState = (state: ScalarState): boolean =>
  state.isBoolean ||
  (!holdsUntyped(state) &&
    (state.slotKind === 'string' || state.slotKind === 'float'));

/**
 * A read of a scalar state's value, typed once the slot's width is known.
 *
 * @param state  The state.
 * @param latest  It reads the value a setter left, not the render's.
 *
 * @returns The read.
 */
export function stateRead(state: ScalarState, latest = false): IrExpr {
  const source: IrSource = {
    kind: 'state',
    state,
    ...(latest ? {latest: true} : {}),
    location: undefined,
  };
  return isSettledState(state)
    ? typeSource(source, false)
    : typedLater(stateShape(state), () => typeSource(source, false), source);
}

/**
 * Whether a state or ref slot holds 64 bits, counting the slots the typing pass assumes to while it infers
 * widths.
 *
 * @param slot  The state or ref.
 *
 * @returns True for a 64-bit slot.
 */
export const is64BitSlot = (slot: {
  slotKind: string;
  slotName: string;
}): boolean =>
  slot.slotKind === 'i64' ||
  (slot.slotKind === 'int' &&
    wideSlotOf(assumedWide, slot.slotName) !== undefined);

/**
 * Whether a `let` holds 64 bits (see is64BitSlot).
 *
 * @param local  The local.
 *
 * @returns True for a 64-bit local.
 */
export const is64BitLocal = (local: Local): boolean =>
  (assumedWide ? assumedLocal(local).type : typeOfSlotValue(local)).kind ===
  'int64';

/**
 * The typing pass over one source expression: gives it its type and decides how it is computed. Pure, so a
 * subexpression can be typed again, as whole-number math beside a 64-bit value is. An AOT error is pinned to
 * the expression it is about, as lowering it would have been.
 *
 * @param source  The expression.
 * @param math64  Whole-number math is worked out in 64 bits around it.
 *
 * @returns The typed expression.
 */
export function typeSource(source: IrSource, math64: boolean): IrExpr {
  // 64-bit int math reaches only through whole-number math (keepsMath64); other expressions are typed as usual.
  const wide = math64 && keepsMath64(source);
  try {
    switch (source.kind) {
      case 'number':
        return numConst(source.value);
      case 'string':
        return stringConst(source.value);
      case 'boolean':
        return boolConst(source.value);
      case 'state': {
        const {state} = source;
        const worked = assumedWide ? assumedTypes.get(state) : undefined;
        if (worked) {
          return {
            kind: 'state',
            state,
            type: worked(),
            ...(source.latest ? {latest: true} : {}),
          };
        }

        const assumed =
          (state.slotKind === 'int' || state.slotKind === 'i64') &&
          !state.isBoolean
            ? wideSlotOf(assumedWide, state.slotName)
            : undefined;
        return {
          kind: 'state',
          state,
          type: assumed ? int64Of(assumed) : stateType(state),
          ...(source.latest ? {latest: true} : {}),
        };
      }
      case 'local':
        return assumedWide
          ? assumedLocal(source.local)
          : localRead(source.local);
      case 'ref': {
        const {ref} = source;
        const assumed =
          ref.kind === 'value' &&
          (ref.slotKind === 'int' || ref.slotKind === 'i64')
            ? wideSlotOf(assumedWide, ref.slotName)
            : undefined;
        return {
          kind: 'ref',
          ref,
          type: assumed ? int64Of(assumed) : refType(ref),
        };
      }
      case 'fixed':
        return source.expression;
      case 'unary':
        return typeUnary(source, wide);
      case 'binary':
        return typeBinary(source, wide);
      case 'logical':
        return typeLogical(source, wide);
      case 'conditional':
        return typeConditional(source, wide);
      case 'math':
        return typeMath(source, wide);
      case 'datePart':
        // A Date holds 64 bits, so whole-number math in its argument is worked out in 64.
        return typeDatePart(source.part, typeSource(source.time, true));
    }
  } catch (error) {
    locateError(error, source.location);
    throw error;
  }
}

/**
 * Infers the slots that have to hold 64 bits: an int slot a value stored into is a 64-bit number, once the
 * slots found so far are taken to hold 64 bits too, until no more are found. Each one holds a time when a time
 * is stored into it, and only 64-bit numbers otherwise. A `let` local given a fraction holds a float instead. A
 * value whose typing fails leaves its slot as it is; lowering it again reports the error.
 *
 * @param stores  Every value lowering stored into an int slot, or into a 64-bit one that holds no time yet.
 * @param wide  The slots already 64-bit.
 *
 * @returns Those slots, and every one inferred.
 */
export function inferWideSlots(
  stores: IrSlotStore[],
  wide: SlotWidths,
): SlotWidths {
  const inferred = new Map(wide);
  let grew = true;
  while (grew) {
    grew = false;
    for (const store of stores) {
      const width = inferred.get(store.slot);
      if (width === 'time' || width === 'float') continue;
      assumedWide = inferred;
      try {
        // Only a `let` that holds whole numbers widens.
        if (store.local) {
          const held = assumedLocal(store.local).type;
          if (held.kind !== 'int' && held !== INT64_NUMBER) continue;
        }

        const {type} = typeSource(store.value, store.math64?.() ?? false);
        // A `let` given a fraction holds floats.
        if (store.local && type.kind === 'float') {
          inferred.set(store.slot, 'float');
          grew = true;
          continue;
        }
        if (type.kind !== 'int64') continue;
        const holds = type.source === 'time' ? 'time' : 'number';
        if (holds === 'time' || !inferred.has(store.slot)) {
          inferred.set(store.slot, holds);
          grew = true;
        }
      } catch (error) {
        // The typing pass reports its error, with the widths inferred.
        if (String((error as Error)?.message).startsWith('AOT internal')) {
          throw error;
        }
      } finally {
        assumedWide = null;
      }
    }
  }

  return inferred;
}

/**
 * Whether an operand is written as a number, so a boolean on the other side of `===` never equals it: a
 * numeric literal, a negated one, or a non-boolean state read by name.
 *
 * @param node  The operand.
 * @param environment  The expression environment.
 *
 * @returns True when it is surely a number.
 */
const isWrittenAsNumber = (node: t.Node, environment: Env): boolean =>
  node.type === 'NumericLiteral' ||
  (node.type === 'UnaryExpression' &&
    node.argument.type === 'NumericLiteral') ||
  (node.type === 'Identifier' &&
    !environment.locals.has(node.name) &&
    (environment.state.get(node.name) as ScalarState | undefined)?.isBoolean ===
      false);

/**
 * A binary expression's source, from its operands' sources.
 *
 * @param node  The expression.
 * @param left  Its left operand's source.
 * @param right  Its right operand's source.
 * @param environment  The expression environment.
 *
 * @returns The source.
 */
export const binarySource = (
  node: t.BinaryExpression,
  left: IrSource,
  right: IrSource,
  environment: Env,
): IrSource => ({
  kind: 'binary',
  operator: node.operator,
  left,
  right,
  divisor: {
    constant: staticInt(node.right, environment),
    location: node.right.loc?.start,
  },
  leftIsNumber: isWrittenAsNumber(node.left, environment),
  rightIsNumber: isWrittenAsNumber(node.right, environment),
  location: node.loc?.start,
});

/**
 * A scroll handler read a touch field, which a scroll event doesn't carry.
 *
 * @param field  The field read.
 *
 * @returns The error to throw.
 */
function scrollTouchError(field: string): Error {
  return aotError(
    `AOT: a scroll event carries no touch, so it has no "${field}"`,
    'read e.scrollX / e.scrollY — the offset is all a scroll event has.',
  );
}

/**
 * Whether `node` is the handler's event, or its `nativeEvent` as React Native code reads it.
 *
 * @param node  The expression.
 * @param event  The event parameter's name, if the handler has one.
 *
 * @returns True for `<event>` or `<event>.nativeEvent`.
 */
function isEventRoot(node: t.Node, event: string | null | undefined): boolean {
  if (!event) return false;
  if (node.type === 'Identifier') return node.name === event;
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    node.object.name === event &&
    (node.property as t.Identifier).name === 'nativeEvent'
  );
}

/** A read into a list item: the item, and the field names under it. */
interface ItemPath {
  item: Local;
  path: string[];
}

/**
 * The type a list item's field reads as.
 *
 * @param field  The field.
 *
 * @returns Its type.
 */
export const fieldType = (field: ItemField): IrType =>
  field.callbacks
    ? FUNCTION
    : field.kind === 'bool'
      ? BOOL
      : typeOfSlot(field.kind);

/**
 * A member's key when it is a name: `a.b`, or `a['b']`.
 *
 * @param node  The member.
 *
 * @returns The key, or null for a computed one.
 */
export function memberKey(
  node: t.MemberExpression | t.OptionalMemberExpression,
): string | null {
  if (!node.computed) return (node.property as t.Identifier).name;
  return node.property.type === 'StringLiteral' ? node.property.value : null;
}

/**
 * A constant array read by a runtime index, kept as a list whose rows are set at boot and never change.
 *
 * @param array  The array.
 * @param node  What names it, for its name and errors.
 * @param environment  The expression environment.
 *
 * @returns The list.
 */
export function constantListOf(
  array: unknown[],
  node: t.Node,
  environment: Env,
): ListState {
  const lists = environment.constantLists;
  if (!lists) {
    throw new Error('AOT internal: no table for constant lists');
  }
  const known = lists.get(array);
  if (known) return known;

  if (holdsRuntime(array)) {
    throw aotError(
      'AOT: an array built from runtime values cannot be read by a runtime index',
      'index a constant array or a list state, or read a fixed element: rows[0].value.',
    );
  }
  const name = node.type === 'Identifier' ? node.name : 'array';
  if (array.length > MAX_LIST_CAPACITY) {
    throw aotError(
      `AOT: the array "${name}" has ${array.length} elements, but an array read by a runtime index holds ${MAX_LIST_CAPACITY}`,
      'split it into smaller arrays, or index a list state.',
    );
  }
  const list: ListState = {
    kind: 'list',
    name,
    slotName: `k${lists.size}_${name}`,
    setter: undefined,
    struct: inferItemStruct(array, `the array "${name}"`),
    items: array,
    capacity: array.length,
    constant: true,
    initialAt: node.loc?.start,
  };
  lists.set(array, list);
  return list;
}

/**
 * The list a computed member reads a row of by a runtime index: a list state, or a constant array. A constant
 * array's element at a constant index folds instead.
 *
 * @param node  The member.
 * @param environment  The expression environment.
 *
 * @returns The list, or null when it is neither.
 */
function indexedListOf(
  node: t.MemberExpression | t.OptionalMemberExpression,
  environment: Env,
): ListState | null {
  return listValueOf(node.object, environment, node.property);
}

/**
 * The list an expression names: a list state, a list worked out in render, or a constant array.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param index  The index it is read by, when a constant one folds the read instead.
 *
 * @returns The list, or null when it is none.
 */
export function listValueOf(
  node: t.Node,
  environment: Env,
  index?: t.Node,
): ListState | null {
  // A local hides a state of the same name.
  if (node.type === 'Identifier' && environment.locals.has(node.name)) {
    return null;
  }
  // A Map of callbacks keeps a list for each key.
  const kept = mapReadOf(node, environment);
  if (kept) return kept;
  if (node.type === 'Identifier' && environment.state.has(node.name)) {
    const record = environment.state.get(node.name)!;
    return record.kind === 'list' ? record : null;
  }
  const derived = derivedListOf(node, environment);
  if (derived) return derived;
  const scope = foldScope(environment, environment.constants ?? {});
  const folds = (part: t.Node): {value: unknown} | null => {
    try {
      return {value: evalStatic(part, scope, 'boot')};
    } catch (error) {
      rethrowFoldLimit(error);
      return null;
    }
  };
  if (index && folds(index)) return null;
  const array = folds(node)?.value;
  return Array.isArray(array) ? constantListOf(array, node, environment) : null;
}

/**
 * `LABELS[mode]`, a constant object read by a string, as a choice between the object's values (see stringLookupOf),
 * and `STYLES[mode].color`, a field of each.
 *
 * @param node  The read.
 * @param environment  The expression environment.
 *
 * @returns The choice, or null when the read is no such lookup.
 */
export function stringLookupIn(
  node: t.Node,
  environment: Env,
): t.Expression | null {
  if (
    node.type !== 'MemberExpression' &&
    node.type !== 'OptionalMemberExpression'
  ) {
    return null;
  }
  let object: unknown;
  try {
    object = evalStatic(
      node.object,
      foldScope(environment, environment.constants ?? {}),
      'strict',
    );
  } catch (error) {
    rethrowFoldLimit(error);
    object = null;
  }
  if (
    node.computed &&
    isConstantObject(object) &&
    !foldsStatically(
      node.property,
      foldScope(environment, environment.constants ?? {}),
    )
  ) {
    // A prop or a const is read as what it was given, which can be the state.
    let written: WrittenValue = {
      node: node.property as t.Expression,
      environment,
    };
    for (let next = writtenOf(written.node, written.environment); next;) {
      written = next;
      next = writtenOf(written.node, written.environment);
    }
    const key = lowerExpr(written.node, written.environment);
    if (shapeOf(key) !== 'string') return null;
    return stringLookupOf(node, object, readStateOf(key));
  }

  // `STYLES[mode].color`: the field of each value.
  const inner = stringLookupIn(node.object, environment);
  if (!inner) return null;
  const each = (choice: t.Expression): t.Expression =>
    choice.type === 'ConditionalExpression'
      ? {
          ...choice,
          consequent: each(choice.consequent),
          alternate: each(choice.alternate),
        }
      : ({...node, object: choice} as t.Expression);
  return each(inner);
}

/**
 * What a member chain reads in a list item: a row's item (`item.pos.x`), a row by index (`items[i].title`), or a
 * plain value by index (`values[i]`). `?.` after an index reads undefined past the list's end.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The item and the path under it, or null when it reads no list item.
 */
function itemPathOf(node: t.Node, environment: Env): ItemPath | null {
  if (node.type === 'TSNonNullExpression') {
    return itemPathOf(node.expression, environment);
  }
  if (node.type === 'CallExpression') {
    const found = foundItemOf(node, environment);
    return found ? {item: found, path: []} : null;
  }
  if (node.type === 'Identifier') {
    const local = environment.locals.get(node.name);
    return local?.struct && local.list ? {item: local, path: []} : null;
  }
  if (
    node.type !== 'MemberExpression' &&
    node.type !== 'OptionalMemberExpression'
  ) {
    return null;
  }

  const key = memberKey(node);
  if (key !== null) {
    const base = itemPathOf(node.object, environment);
    if (!base) return null;
    const guards =
      node.optional && !base.path.length && base.item.index !== undefined;
    return {
      item: guards ? {...base.item, guarded: true} : base.item,
      path: [...base.path, key],
    };
  }

  const list = indexedListOf(node, environment);
  if (!list) return null;
  const index = lowerExpr(node.property, environment);
  whenTyped(() => {
    if (index.type.kind !== 'int') {
      throw aotError(
        `AOT: an index into "${list.name}" must be a whole number`,
        'an index is an int: Math.floor(x) or a whole-number state.',
      );
    }
  });
  // A plain value past the end is undefined; a field of an item there throws in JS, and faults here.
  const item = rowItemOf(list, {name: `${list.name}[]`, index} as Local);
  return {
    item: {...item, guarded: !!item.struct!.plain},
    path: [],
  };
}

/**
 * The item `items.find(…)` gives: the row its `findIndex` finds, which is no row when it finds none. A field of an
 * item that isn't there faults, as JS throws; `?.` and a plain value read as undefined.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The item, or null when the expression is no `find` on a list.
 */
export function foundItemOf(node: t.Node, environment: Env): Local | null {
  let call = node;
  while (
    call.type === 'TSNonNullExpression' ||
    call.type === 'TSAsExpression' ||
    call.type === 'TSSatisfiesExpression' ||
    call.type === 'ParenthesizedExpression'
  ) {
    call = call.expression;
  }
  const listCall = listCallOf(call);
  if (listCall?.method !== 'find') return null;
  const list = listValueOf(listCall.list, environment);
  if (!list) return null;
  const index = lowerExpr(findIndexOf(call as t.CallExpression), environment);
  const item = rowItemOf(list, {name: `${list.name}.find()`, index} as Local);
  return {...item, guarded: !!item.struct!.plain};
}

/**
 * The source of a read into a list item: a field, or whether an object of fields (or the item) is there, as
 * an object is truthy.
 *
 * @param itemPath  The read.
 * @param location  Where it is.
 *
 * @returns The source.
 */
function itemSource(
  {item, path}: ItemPath,
  location: SourcePosition | undefined,
): IrSource {
  const struct = item.struct!;
  const key = path.join('.');
  const field = struct.fields.find(entry => entry.key === key);
  if (field && (path.length || struct.plain)) {
    return {
      kind: 'fixed',
      expression: {kind: 'itemField', item, field, type: fieldType(field)},
      location,
    };
  }
  const fields = path.length ? fieldsUnder(struct, path) : [];
  if (path.length && !fields.length) {
    throw new Error(`AOT: unknown field "${key}" on a list item`);
  }
  return {
    kind: 'fixed',
    expression: {kind: 'itemPresent', item, fields, type: BOOL},
    location,
  };
}

/**
 * The row of a list a whole item names, `items[i]` or the item a `find` gives, for passing to a component.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The item, or null when it names none.
 */
export function listItemOf(node: t.Node, environment: Env): Local | null {
  const indexed = node.type === 'MemberExpression' && node.computed;
  if (!indexed && node.type !== 'Identifier' && !listCallOf(node)) return null;
  const itemPath = itemPathOf(node, environment);
  // A name passes this way only for an item a `find` gives; a row's own item passes as the row.
  return itemPath &&
    !itemPath.path.length &&
    !itemPath.item.struct!.plain &&
    (indexed || itemPath.item.index)
    ? itemPath.item
    : null;
}

/**
 * The list item a name or a read stands for whole: a loop's or a row's `item`, or `items[i]`.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The item, or null when it names none, or a plain value.
 */
export function wholeItemOf(node: t.Node, environment: Env): Local | null {
  if (node.type !== 'Identifier' && node.type !== 'MemberExpression') {
    return null;
  }
  const itemPath = itemPathOf(node, environment);
  return itemPath && !itemPath.path.length && !itemPath.item.struct!.plain
    ? itemPath.item
    : null;
}

/** A read of a state that can hold null, or of a field reached through one with `?.`. */
interface NullableRead {
  presence: Presence;
  /** The state, as the app names it. */
  name: string;
  /** An updater's parameter, which reads what the state holds now. */
  latest: boolean;
  /** It reads a field with `?.`, which is undefined while the object is null. */
  chained: boolean;
  /** It holds a number or a boolean, which null reads as 0 in arithmetic and ordering. */
  isNumber: boolean;
  /** It reads the whole object, which has no identity to compare. */
  isObject: boolean;
}

/**
 * The state that can hold null an expression reads: the state, a name that stands for it, or a field of an object
 * state reached through `?.`.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The read, or null.
 */
function nullableReadOf(node: t.Node, environment: Env): NullableRead | null {
  if (node.type === 'Identifier') {
    const local = environment.locals.get(node.name);
    if (local) {
      const source = local.source?.kind === 'state' ? local.source : null;
      const state =
        source?.state ??
        (local.expression ? readStateOf(local.expression) : null);
      return state?.presence
        ? {
            presence: state.presence,
            name: state.name,
            latest: !!source?.latest,
            chained: false,
            isNumber: state.kind === 'scalar' && state.slotKind !== 'string',
            isObject: state.kind !== 'scalar',
          }
        : null;
    }
    const record = environment.state.get(node.name);
    if (record) {
      return record.kind === 'scalar' && record.presence
        ? {
            presence: record.presence,
            name: record.name,
            latest: false,
            chained: false,
            isNumber: record.slotKind !== 'string',
            isObject: false,
          }
        : null;
    }
    const bound = hasBinding(environment.constants ?? {}, node.name)
      ? environment.constants[node.name]
      : null;
    const presence =
      bound && typeof bound === 'object' ? nullableObjects.get(bound) : null;
    return presence
      ? {
          presence,
          name: node.name,
          latest: false,
          chained: false,
          isNumber: false,
          isObject: true,
        }
      : null;
  }

  // `user?.name`: undefined while the object is null.
  if (
    node.type === 'OptionalMemberExpression' ||
    node.type === 'MemberExpression'
  ) {
    let object: t.Node = node;
    let chained = false;
    while (
      object.type === 'OptionalMemberExpression' ||
      object.type === 'MemberExpression'
    ) {
      chained ||= !!object.optional;
      object = object.object;
    }
    const root = chained ? nullableReadOf(object, environment) : null;
    return root
      ? {...root, chained: true, isNumber: false, isObject: false}
      : null;
  }
  return null;
}

/**
 * Whether a state that can hold null holds a value, as an expression: the state, a name that stands for it, or a
 * field reached through it with `?.`.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns A boolean expression, or null when it reads no such state.
 */
export function statePresenceOf(node: t.Node, environment: Env): IrExpr | null {
  const read = nullableReadOf(node, environment);
  return read ? stateRead(read.presence.state, read.latest) : null;
}

/**
 * Whether a ternary in text holds a value, where a branch is a state that can be null: printed as that branch prints.
 *
 * @param node  The ternary.
 * @param environment  The expression environment.
 * @param isOperand  Whether it is joined into a string, where missing prints as null or undefined.
 *
 * @returns Its missing text and presence, or null when both branches are always there.
 */
function nullableChoiceOf(
  node: t.ConditionalExpression,
  environment: Env,
  isOperand: boolean,
): {missing: string; present: IrExpr} | null {
  const branches = [node.consequent, node.alternate];
  const reads = branches.map(branch => nullableReadOf(branch, environment));
  if (!reads.some(Boolean)) return null;
  const kinds = new Set(
    reads.flatMap(read => (read ? [...nullishKindsOf(read)] : [])),
  );
  if (isOperand && kinds.size > 1) {
    throw textShapeError(
      node,
      'AOT: a ternary in text can be null or undefined, which print differently',
      'give each branch a fallback, such as (x ?? 0), or test it with == null first.',
    );
  }
  const there = (branch: t.Expression, index: number): t.Expression =>
    reads[index]
      ? ({
          ...branch,
          type: 'BinaryExpression',
          operator: '!=',
          left: branch,
          right: {...branch, type: 'NullLiteral'},
        } as unknown as t.BinaryExpression)
      : ({
          ...branch,
          type: 'BooleanLiteral',
          value: true,
        } as unknown as t.BooleanLiteral);
  const present = lowerExprWide(
    {
      ...node,
      consequent: there(node.consequent, 0),
      alternate: there(node.alternate, 1),
    } as t.ConditionalExpression,
    environment,
  );
  return {
    missing: !isOperand ? '' : kinds.has('null') ? 'null' : 'undefined',
    present,
  };
}

/**
 * The state's name when it can be both null and undefined, which share one slot.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The name, or null when it can be only one of them, or neither.
 */
export function eitherNullishOf(node: t.Node, environment: Env): string | null {
  const read = nullableReadOf(node, environment);
  return read && nullishKindsOf(read).size > 1 ? read.name : null;
}

/**
 * Whether a value is there, where it can be missing: a list item's field, an object of fields or an item, or a
 * local that stands for a field read.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns A boolean expression, or null when the value is always there.
 */
function presenceOf(node: t.Node, environment: Env): IrExpr | null {
  const itemPath = itemPathOf(node, environment);
  if (itemPath) {
    const read = itemSource(itemPath, undefined) as IrSource & {
      kind: 'fixed';
    };
    const {expression} = read;
    return expression.kind === 'itemField'
      ? {
          kind: 'itemPresent',
          item: expression.item,
          fields: [expression.field],
          type: BOOL,
        }
      : expression;
  }
  if (node.type === 'Identifier' && environment.locals.has(node.name)) {
    const local = environment.locals.get(node.name)!;
    const read = local.expression ? itemReadOf(local.expression) : null;
    if (read) {
      return {
        kind: 'itemPresent',
        item: read.item,
        fields: [read.field],
        type: BOOL,
      };
    }
  }
  return statePresenceOf(node, environment);
}

/**
 * Whether an expression can be null or undefined: a constant one, a state or field that can hold one, or a branch of
 * a choice that can.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns Whether it can.
 */
function canBeMissing(node: t.Node, environment: Env): boolean {
  if (isNullish(node, environment) || presenceOf(node, environment)) {
    return true;
  }
  if (node.type === 'ConditionalExpression') {
    return (
      canBeMissing(node.consequent, environment) ||
      canBeMissing(node.alternate, environment)
    );
  }
  return (
    node.type === 'LogicalExpression' &&
    ((node.operator !== '??' && canBeMissing(node.left, environment)) ||
      canBeMissing(node.right, environment))
  );
}

/**
 * Whether an expression is null or undefined, as a constant.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns Whether it is.
 */
function isNullish(node: t.Node, environment: Env): boolean {
  if (node.type === 'Identifier' && node.name === 'undefined') return true;
  try {
    return (
      evalStatic(node, foldScope(environment, environment.constants ?? {})) ==
      null
    );
  } catch (error) {
    rethrowFoldLimit(error);
    return false;
  }
}

/**
 * `x === undefined`, `x !== undefined`, `x == null` and `x != null` (either way round) on a value that can be
 * missing: whether it is there.
 *
 * @param node  The comparison.
 * @param environment  The expression environment.
 *
 * @returns A boolean expression, or null when it is no such test.
 */
function presenceTestOf(
  node: t.BinaryExpression,
  environment: Env,
): IrExpr | null {
  const {operator} = node;
  if (!['==', '!=', '===', '!=='].includes(operator)) return null;
  const loose = operator === '==' || operator === '!=';
  const nullishSide = (side: t.Node): 'null' | 'undefined' | null =>
    side.type === 'NullLiteral'
      ? 'null'
      : side.type === 'Identifier' && side.name === 'undefined'
        ? 'undefined'
        : null;
  const rightKind = nullishSide(node.right);
  const leftKind = rightKind ? null : nullishSide(node.left);
  const kind = rightKind ?? leftKind;
  const value = rightKind ? node.left : leftKind ? node.right : null;
  if (!value || !kind || value.type === 'PrivateName') return null;
  const negated = (present: IrExpr): IrExpr =>
    operator === '!=' || operator === '!=='
      ? present
      : {kind: 'unary', operator: '!', operand: present, type: BOOL};

  // A state that can hold null: a strict test names the one nullish value it holds.
  const read = nullableReadOf(value, environment);
  if (read) {
    const nullish = nullishKindsOf(read);
    if (!loose && (nullish.size !== 1 || !nullish.has(kind))) {
      const other = kind === 'null' ? 'undefined' : 'null';
      throw aotError(
        nullish.size > 1
          ? `AOT: "${operator} ${kind}" can't tell: "${read.name}" is set to both null and undefined`
          : `AOT: "${read.name}"${read.chained ? ' with ?.' : ''} is never ${kind}, only ${other}`,
        nullish.size > 1
          ? `compare with ${operator === '===' ? '==' : '!='} null, which is true for either.`
          : `compare with ${operator} ${other}, or with ${operator === '===' ? '==' : '!='} null.`,
      );
    }
    return negated(stateRead(read.presence.state, read.latest));
  }

  // Otherwise a list item's field: missing reads as undefined.
  if (kind === 'null' && !loose) return null;
  const present = presenceOf(value, environment);
  return present ? negated(present) : null;
}

/**
 * The nullish values a read can give: a field read with `?.` gives undefined.
 *
 * @param read  The read.
 *
 * @returns The nullish values.
 */
function nullishKindsOf(read: NullableRead): Set<'null' | 'undefined'> {
  return read.chained ? new Set(['undefined']) : read.presence.nullish;
}

/**
 * Refuses arithmetic or ordering on a state that can be missing where JS wouldn't read it as 0: undefined becomes
 * NaN, and null orders against a string as 0.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 */
function refuseNullableMath(node: t.BinaryExpression, environment: Env): void {
  if (
    !['+', '-', '*', '/', '%', '**', '<', '>', '<=', '>='].includes(
      node.operator,
    )
  )
    return;
  for (const side of [node.left, node.right]) {
    const read = nullableReadOf(side, environment);
    if (!read) continue;
    const canBeUndefined = nullishKindsOf(read).has('undefined');
    if (!canBeUndefined && read.isNumber) continue;
    const name = read.chained ? chainText(side) : read.name;
    throw aotError(
      canBeUndefined
        ? `AOT: "${name}" can be undefined, which "${node.operator}" doesn't read as 0`
        : node.operator === '+'
          ? `AOT: "${name}" can be null, which "+" adds as a number instead of joining as text`
          : `AOT: "${name}" can be null, which "${node.operator}" doesn't read as a string`,
      `give it a fallback first, such as (${name} ?? ${read.isNumber || canBeUndefined ? '0' : "''"}).`,
    );
  }
}

/**
 * A member chain as written, for a message: `user?.age`.
 *
 * @param node  The chain.
 *
 * @returns Its text.
 */
function chainText(node: t.Node): string {
  if (node.type === 'Identifier') return node.name;
  if (
    (node.type === 'MemberExpression' ||
      node.type === 'OptionalMemberExpression') &&
    node.property.type === 'Identifier' &&
    !node.computed
  ) {
    return `${chainText(node.object)}${node.optional ? '?.' : '.'}${node.property.name}`;
  }
  return '…';
}

/**
 * A member chain with each `?.` written as `.`.
 *
 * @param node  The chain.
 *
 * @returns The chain.
 */
function withoutOptional(node: t.Node): t.Node {
  if (
    node.type !== 'OptionalMemberExpression' &&
    node.type !== 'MemberExpression'
  ) {
    return node;
  }
  return {
    ...node,
    type: 'MemberExpression',
    object: withoutOptional(node.object),
    optional: false,
  } as t.MemberExpression;
}

/**
 * `a === b` where a side is a state that can hold null: equal when both hold no value, or both hold equal values.
 * While a state holds null its slots hold 0, '' or false, so the values alone can't tell.
 *
 * @param node  The comparison.
 * @param environment  The expression environment.
 * @param operand  Lowers an operand.
 * @param location  Where it is.
 *
 * @returns The source, or null when no side can hold null.
 */
function nullableEqualityOf(
  node: t.BinaryExpression,
  environment: Env,
  operand: (operandNode: t.Node) => IrSource,
  location: SourcePosition | undefined,
): IrSource | null {
  const {operator} = node;
  if (!['==', '!=', '===', '!=='].includes(operator)) return null;
  if (node.left.type === 'PrivateName') return null;
  const left = statePresenceOf(node.left, environment);
  const right = statePresenceOf(node.right, environment);
  if (!left && !right) return null;
  const leftRead = left ? nullableReadOf(node.left, environment)! : null;
  const rightRead = right ? nullableReadOf(node.right, environment)! : null;
  const nameOf = (side: t.Node, read: NullableRead) =>
    read.chained ? chainText(side) : read.name;

  // An object has no identity here, so only its presence can be compared.
  const object = leftRead?.isObject
    ? nameOf(node.left, leftRead)
    : rightRead?.isObject
      ? nameOf(node.right, rightRead)
      : null;
  if (object) {
    throw aotError(
      `AOT: "${object}" is an object that can be null, so "${operator}" can only compare it with null`,
      `compare one of its fields with ?., or test it with ${operator === '==' || operator === '===' ? '==' : '!='} null.`,
    );
  }

  // Two missing values are strictly equal only when both are null or both undefined.
  if (leftRead && rightRead && (operator === '===' || operator === '!==')) {
    const leftKinds = nullishKindsOf(leftRead);
    const rightKinds = nullishKindsOf(rightRead);
    const [leftKind] = leftKinds;
    if (
      leftKinds.size !== 1 ||
      rightKinds.size !== 1 ||
      !rightKinds.has(leftKind!)
    ) {
      throw aotError(
        `AOT: "${nameOf(node.left, leftRead)} ${operator} ${nameOf(node.right, rightRead)}" can't tell: one can be null while the other is undefined`,
        `compare with ${operator === '===' ? '==' : '!='}, which treats null and undefined as equal.`,
      );
    }
  }

  const fixed = (expression: IrExpr): IrSource => ({
    kind: 'fixed',
    expression,
    location,
  });
  const not = (source: IrSource): IrSource => ({
    kind: 'unary',
    operator: '!',
    operand: source,
    location,
  });
  const values = binarySource(
    node,
    operand(node.left),
    operand(node.right),
    environment,
  );
  const same: IrSource =
    left && right
      ? {
          kind: 'conditional',
          test: fixed(left),
          consequent: fixed(right),
          alternate: not(fixed(right)),
          location,
        }
      : fixed((left ?? right)!);
  return operator === '==' || operator === '==='
    ? {kind: 'logical', operator: '&&', left: same, right: values, location}
    : {
        kind: 'logical',
        operator: '||',
        left: not(same),
        right: values,
        location,
      };
}

/**
 * The local a member reads when it names a value worked out at run time in an array or object built in render.
 *
 * @param node  The member.
 * @param environment  The expression environment.
 *
 * @returns The local, or null.
 */
function runtimeLeafOf(
  node: t.MemberExpression,
  environment: Env,
): Local | null {
  const value = runtimeFieldOf(node, environment);
  if (value instanceof RefusedValue) throw value.error();
  return value instanceof RuntimeLeaf ? value.local : null;
}

/**
 * A test's outcome, when it is known at build time: an optional prop left out, say.
 *
 * @param test  The test.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The outcome, or null when the app works it out.
 */
export function knownTest(test: t.Expression, scope: Scope): boolean | null {
  try {
    return Boolean(testable(evalStatic(test, withUndefined(scope), 'strict')));
  } catch (error) {
    rethrowFoldLimit(error);
    return null;
  }
}

/**
 * Folds an array or object built in render: what folds stays a constant, and each value worked out at run time
 * becomes a RuntimeLeaf, so a `.map` over it unrolls and its constant fields still fold.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param scope  The constants it folds against.
 *
 * @returns The value.
 */
export function foldRuntime(
  node: t.Node,
  environment: Env,
  scope: Scope = environment.constants ?? {},
): unknown {
  try {
    return evalStatic(node, scope, 'boot');
  } catch (error) {
    rethrowFoldLimit(error);
  }

  if (node.type === 'ArrayExpression') {
    return node.elements.map(element => {
      if (!element || element.type === 'SpreadElement') {
        throw aotError(
          'AOT: an array built in render cannot have holes or spreads',
          'write each element out.',
        );
      }
      return foldRuntime(element, environment, scope);
    });
  }

  if (node.type === 'ObjectExpression') {
    const folded: Record<string, unknown> = {};
    for (const property of node.properties) {
      if (property.type === 'SpreadElement') {
        const spread = foldRuntime(property.argument, environment, scope);
        if (!isObjectTree(spread)) {
          throw aotError(
            'AOT: only an object can be spread into an object',
            'spread an object state or an object built from fields: {...p, x: 1}.',
          );
        }
        Object.assign(folded, spread);
        continue;
      }
      if (property.type !== 'ObjectProperty' || property.computed) {
        throw aotError(
          'AOT: an object built in render must be plain fields',
          'write each field out: {label: "A", value: n}. Methods and computed keys are not lowered.',
        );
      }
      const key =
        (property.key as t.Identifier).name ??
        String((property.key as t.StringLiteral).value);
      folded[key] = foldRuntime(property.value, environment, scope);
    }
    return folded;
  }

  const bound = node.type === 'Identifier' ? scope[node.name] : undefined;
  if (bound instanceof RuntimeLeaf) return bound;

  // A choice between two objects, or a field of one, is an object too.
  const built = builtValueOf(node, environment, scope);
  if (built) return built;
  const unknown = unknownPick(node, environment);
  if (unknown) throw unknown.error();

  return new RuntimeLeaf(lowerLocal(node, environment));
}

/**
 * Binds the names an object pattern destructures from an object built in render.
 *
 * @param pattern  The pattern.
 * @param value  The object.
 * @param environment  The expression environment; the bindings go into its constants.
 */
function bindPattern(
  pattern: t.ObjectPattern,
  value: Record<string, unknown>,
  environment: Env,
): void {
  const taken = new Set<string>();
  for (const property of pattern.properties) {
    if (property.type === 'RestElement') {
      if (property.argument.type !== 'Identifier') {
        throw aotError('AOT: a rest element must be a plain name');
      }
      setBinding(
        environment.constants,
        property.argument.name,
        Object.fromEntries(
          Object.entries(value).filter(([key]) => !taken.has(key)),
        ),
      );
      continue;
    }
    const key = propertyKey(property);
    if (!Object.hasOwn(value, key)) {
      throw aotError(
        `AOT: the object has no field "${key}" to destructure`,
        'destructure only the fields the object holds, by name.',
      );
    }
    taken.add(key);
    const field = value[key];
    if (property.value.type === 'Identifier') {
      setBinding(environment.constants, property.value.name, field);
    } else if (property.value.type === 'ObjectPattern' && isObjectTree(field)) {
      bindPattern(property.value, field, environment);
    } else {
      throw aotError(
        'AOT: a destructured field must be a plain name or a nested object pattern',
        'defaults never apply, since every field holds a value; drop the `= …`.',
      );
    }
  }
}

/**
 * Whether every name an object pattern takes is bound already.
 *
 * @param pattern  The pattern.
 * @param scope  The constants in reach.
 *
 * @returns True when each is.
 */
function isPatternBound(pattern: t.ObjectPattern, scope: Scope): boolean {
  return pattern.properties.every(property => {
    if (property.type === 'RestElement') return false;
    const {value} = property;
    if (value.type === 'Identifier') return hasBinding(scope, value.name);
    return value.type === 'ObjectPattern' && isPatternBound(value, scope);
  });
}

/**
 * Binds a `const` of a component body that builds an array or object in render from runtime values, as builtValueOf
 * gives it. A const that folds is bound already, and one that holds anything else is left alone.
 *
 * @param declarator  The const.
 * @param environment  The component's expression environment; the bindings go into its constants.
 */
export function bindBuiltValue(
  {id, init}: t.VariableDeclarator,
  environment: Env,
): void {
  const scope = environment.constants;
  if (!init || isContextRead(init)) return; // a context is bound from its provider (see bindContextUses)
  if (id.type === 'ObjectPattern') {
    if (isPatternBound(id, scope)) return; // folded already
    const value = foldRuntime(init, environment, scope);
    if (!isObjectTree(value)) {
      throw aotError(
        'AOT: only an object can be destructured',
        'destructure an object state, or an object built from fields.',
      );
    }
    bindPattern(id, value, environment);
    return;
  }
  if (
    id.type !== 'Identifier' ||
    hasBinding(scope, id.name) ||
    environment.locals.has(id.name)
  ) {
    return;
  }

  const value =
    init.type === 'ArrayExpression' ||
    init.type === 'ObjectExpression' ||
    init.type === 'ConditionalExpression' ||
    init.type === 'MemberExpression'
      ? (builtValueOf(init, environment, scope) ??
        unknownPick(init, environment))
      : null;
  if (value) {
    setBinding(scope, id.name, value);
  }
}

/**
 * The class instance an expression folds to, when it names one.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The instance, or null.
 */
function instanceValueOf(node: t.Node, environment: Env): InstanceValue | null {
  try {
    const value = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
      'boot',
    );
    return value instanceof InstanceValue ? value : null;
  } catch {
    return null;
  }
}

/**
 * The refusal of a class instance where a value the app works out is wanted.
 *
 * @param instance  The instance.
 * @param node  Where it is.
 *
 * @returns The error.
 */
function instanceAsValue(instance: InstanceValue, node: t.Node): AotError {
  const error = aotError(
    `AOT: instance "${instance.display}" can't be used as a value here`,
    'an instance can be passed as a prop or through a context, and its fields read and its methods called in ' +
      'the component it arrives in.',
  );
  error.aotLoc = node.loc?.start;
  return error;
}

/**
 * The refusal of a class instance picked by a test the app works out as it runs.
 *
 * @param branches  The expressions the test picks between.
 * @param node  The whole expression.
 * @param environment  The expression environment.
 *
 * @returns The error, or null when no branch is an instance.
 */
function pickedInstance(
  branches: t.Node[],
  node: t.Node,
  environment: Env,
): AotError | null {
  const picked = branches
    .map(branch => instanceValueOf(branch, environment))
    .find(instance => instance !== null);
  if (!picked) return null;
  const error = aotError(
    `AOT: instance "${picked.display}" is picked by a test worked out while the app runs`,
    "which instance a prop or a context holds is settled at build time, so it can't follow a state. " +
      'Pass one instance, and keep what changes in a field of it.',
  );
  error.aotLoc = node.loc?.start;
  return error;
}

/**
 * The refusal of a member of a class instance reached through a name the compiler doesn't follow.
 *
 * @param node  The member, or the call of it.
 * @param environment  The expression environment.
 *
 * @returns The error, or null when the member's object is no instance.
 */
function unfollowedInstance(node: t.Node, environment: Env): AotError | null {
  if (node.type !== 'MemberExpression') return null;
  const instance = instanceValueOf(node.object, environment);
  if (!instance) return null;
  const error = aotError(
    `AOT: instance "${instance.display}" is used through a name the compiler can't follow`,
    'use it through the prop or the context value that holds it, or a const made from one at the top of the ' +
      'component. An instance passed to a function as an argument is not followed.',
  );
  error.aotLoc = node.loc?.start;
  return error;
}

/**
 * Lowers one JS expression to its source: names resolved, constants folded, and each operand lowered and typed
 * in turn, so an error in it is reported before anything after it.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The source.
 */
function sourceOf(node: t.Node, environment: Env): IrSource {
  const location = node.loc?.start;
  // An expression that depends only on the panel is read from a slot worked out at boot, in doubles as JS.
  const whole = WHOLE_BOOT_TYPES.has(node.type)
    ? wholeBootSource(node, environment, location)
    : null;
  if (whole) return whole;

  const operand = (operandNode: t.Node): IrSource =>
    lowerSource(operandNode, environment).source;
  switch (node.type) {
    case 'NumericLiteral':
      return numberSource(node.value, location);
    case 'StringLiteral':
      return {kind: 'string', value: node.value, location};
    case 'BooleanLiteral':
      return {kind: 'boolean', value: node.value, location};
    case 'Identifier': {
      // A name resolves to a local first, then to state, then to a compile-time constant.
      if (environment.locals.has(node.name)) {
        const local = environment.locals.get(node.name)!;
        // An item of a list of plain values is its one field; an item a `find` gives reads as whether it is there.
        if (local.list && (local.struct?.plain || local.index)) {
          return itemSource({item: local, path: []}, location);
        }
        return {kind: 'local', local, location};
      }

      if (environment.functions?.has(node.name)) {
        throw functionAsValue(node.name);
      }

      if (environment.state.has(node.name)) {
        const stateRecord = environment.state.get(node.name)!;
        // A field that holds a callback reads as the callback, or none.
        if (stateRecord.kind === 'scalar' && stateRecord.callbacks) {
          return {
            kind: 'fixed',
            expression: {kind: 'state', state: stateRecord, type: FUNCTION},
            location,
          };
        }
        if (stateRecord.kind === 'list') {
          throw new Error(
            `AOT: a list state ("${node.name}") can only be used via .length, .map or [index]`,
          );
        }

        return {kind: 'state', state: stateRecord, location};
      }

      if (hasBinding(environment.constants, node.name)) {
        const constantValue = environment.constants[node.name];
        if (constantValue instanceof RuntimeLeaf) {
          return {kind: 'local', local: constantValue.local, location};
        }
        if (constantValue instanceof RefusedValue) throw constantValue.error();
        if (constantValue instanceof InstanceValue) {
          throw instanceAsValue(constantValue, node);
        }
        if (isBoot(constantValue)) return bootSource(constantValue, location);
        if (typeof constantValue === 'number')
          return numberSource(constantValue, location);

        if (typeof constantValue === 'string') {
          return {kind: 'string', value: constantValue, location};
        }

        if (typeof constantValue === 'boolean') {
          return {kind: 'boolean', value: constantValue, location};
        }

        // An object state that can hold null reads, on its own, as whether it holds one.
        const presence = isObjectTree(constantValue)
          ? nullableObjects.get(constantValue)
          : undefined;
        if (presence) {
          return {kind: 'state', state: presence.state, location};
        }
        if (isObjectTree(constantValue)) {
          throw aotError(
            `AOT: "${node.name}" is an object, which can't be used as a value here`,
            `read one of its fields: ${node.name}.${Object.keys(constantValue)[0] ?? 'field'}.`,
          );
        }
      }
      if (readsNativeModule(node.name, environment)) {
        throw aotError(
          `AOT: the native module ${node.name} can only have its methods called`,
          `call a method of it, as in ${node.name}.read(0); it isn't a value to keep or pass on.`,
        );
      }
      throw new Error(
        `AOT: cannot resolve identifier "${node.name}" in a dynamic expression`,
      );
    }
    case 'UnaryExpression': {
      // A constant is negated here, so `-A` is its value, and -2147483648 is not an int overflow.
      const staticOperand =
        node.operator === '-' ? staticInt(node.argument, environment) : null;
      if (staticOperand !== null) return numberSource(-staticOperand, location);

      const operandSource = operand(node.argument);
      if (
        node.operator === '-' ||
        node.operator === '+' ||
        node.operator === '!'
      ) {
        return {
          kind: 'unary',
          operator: node.operator,
          operand: operandSource,
          location,
        };
      }

      throw new Error(`AOT: unsupported unary operator "${node.operator}"`);
    }
    case 'BinaryExpression': {
      // `handlers[i] === handler`: whether two stored callbacks are the same one.
      const sameCallback = callbackComparison(node, environment);
      if (sameCallback) {
        return {kind: 'fixed', expression: sameCallback, location};
      }

      // `s.kind === 'busy'`: a test of a tagged object's hidden tag.
      const tagTest = tagTestOf(node, environment);
      if (tagTest) {
        return {kind: 'fixed', expression: lowerTagTest(tagTest), location};
      }

      // `field === undefined`, `field != null` …: whether a list item's field is there.
      const presenceTest = presenceTestOf(node, environment);
      if (presenceTest) {
        return {kind: 'fixed', expression: presenceTest, location};
      }

      // `picked === id`: a state that holds null equals nothing but null.
      const nullableEquality = nullableEqualityOf(
        node,
        environment,
        operand,
        location,
      );
      if (nullableEquality) return nullableEquality;
      refuseNullableMath(node, environment);

      // Fold `+ - *` over two whole-number constants as JS would, so a product past int range stays exact.
      const leftConstant = CHECKED_HELPER[node.operator]
        ? staticInt(node.left, environment)
        : null;
      const rightConstant =
        leftConstant === null ? null : staticInt(node.right, environment);
      if (rightConstant !== null) {
        return numberSource(
          node.operator === '+'
            ? leftConstant! + rightConstant
            : node.operator === '-'
              ? leftConstant! - rightConstant
              : leftConstant! * rightConstant,
          location,
        );
      }

      return binarySource(
        node,
        operand(node.left),
        operand(node.right),
        environment,
      );
    }
    case 'LogicalExpression': {
      const picked = pickedInstance([node.left, node.right], node, environment);
      if (picked) throw picked;
      // `a ?? b`: b where a is a list item's field that isn't there; a value that is always there is a.
      if (node.operator === '??') {
        // `(a && b) ?? c` and the like: the fallback down each branch.
        const split = splitFallback(node, value =>
          canBeMissing(value, environment),
        );
        if (split) return operand(split);
        const present = presenceOf(node.left, environment);
        if (present) {
          return {
            kind: 'conditional',
            test: {kind: 'fixed', expression: present, location},
            consequent: operand(node.left),
            alternate: operand(node.right),
            location,
          };
        }
        return isNullish(node.left, environment)
          ? operand(node.right)
          : operand(node.left);
      }

      // Otherwise only `&&` and `||`.
      const operator =
        node.operator === '&&' || node.operator === '||' ? node.operator : null;
      if (!operator) {
        throw new Error(`AOT: unsupported logical operator "${node.operator}"`);
      }

      // The right side reads a tagged object as the left side's outcome leaves it.
      const narrowing = narrowOn(node.left, environment);
      return {
        kind: 'logical',
        operator: operator,
        left: operand(node.left),
        right: lowerSource(
          node.right,
          narrowed(
            environment,
            operator === '&&' ? narrowing.whenTrue : narrowing.whenFalse,
          ),
        ).source,
        location,
      };
    }
    case 'ConditionalExpression': {
      // Which instance a name holds is settled at build time, so a test that isn't can't pick one.
      const picked = pickedInstance(
        [node.consequent, node.alternate],
        node,
        environment,
      );
      if (picked) throw picked;
      const known = knownTest(
        node.test,
        foldScope(environment, environment.constants ?? {}),
      );
      if (known !== null) {
        return operand(known ? node.consequent : node.alternate);
      }
      const narrowing = narrowOn(node.test, environment);
      return {
        kind: 'conditional',
        test: operand(node.test),
        consequent: lowerSource(
          node.consequent,
          narrowed(environment, narrowing.whenTrue),
        ).source,
        alternate: lowerSource(
          node.alternate,
          narrowed(environment, narrowing.whenFalse),
        ).source,
        location,
      };
    }
    case 'MemberExpression': {
      const memberInstance = instanceValueOf(node, environment);
      if (memberInstance) throw instanceAsValue(memberInstance, node);
      const unfollowed = unfollowedInstance(node, environment);
      if (unfollowed) throw unfollowed;
      // Static fold: member access that resolves to a compile-time constant (e.g., a .map item's `.key`).
      try {
        const constantValue = evalStatic(
          node,
          foldScope(environment, environment.constants ?? {}),
          'boot',
        );
        if (isBoot(constantValue)) return bootSource(constantValue, location);
        // A number with no float form falls through too, so its check runs now, not in the check pass.
        if (typeof constantValue === 'number') {
          return attemptLowering(() => numberSource(constantValue, location));
        }

        if (typeof constantValue === 'string') {
          return {kind: 'string', value: constantValue, location};
        }

        if (typeof constantValue === 'boolean') {
          return {kind: 'boolean', value: constantValue, location};
        }
      } catch {
        /* not static — fall through to the dynamic member forms below */
      }

      // Otherwise the object must be one of the runtime forms below; `prop` is null for a computed member.
      const object = node.object;
      const prop = node.computed ? null : (node.property as t.Identifier).name;
      const fixed = (expression: IrExpr): IrSource => ({
        kind: 'fixed',
        expression,
        location,
      });
      const available = nativeAvailableOf(node, environment);
      if (available) return fixed(available);
      // `LABELS[mode]`: a constant object read by a string state, as a choice between its values.
      const lookup = stringLookupIn(node, environment);
      if (lookup) return operand(lookup);
      // `<list>.length` → the runtime count, of a filtered or sorted list too.
      if (prop === 'length') {
        const list =
          object.type === 'Identifier'
            ? environment.state.get(object.name)
            : derivedListOf(object, environment);
        if (list?.kind === 'list') {
          return fixed({kind: 'listLength', list, type: INT});
        }

        // `<string>.length`, as JS counts it.
        const text = countedString(object, environment);
        if (text) return fixed({kind: 'stringLength', text, type: INT});
      }

      // A value worked out at run time in an array or object built in render.
      const leaf = runtimeLeafOf(node, environment);
      if (leaf) {
        return {kind: 'local', local: leaf, location};
      }

      // `(dark ? DARK : LIGHT).gap`: a field of a choice written in place.
      const picked = pickedMember(node, environment);
      if (picked) {
        return lowerSource(picked.node, picked.environment).source;
      }

      // `item.field`, `item.pos.x`, `items[i].field` and `values[i]`: a field of a list item.
      const itemPath = itemPathOf(node, environment);
      if (itemPath) {
        return itemSource(itemPath, location);
      }

      // `<ref>.current` — a value ref's mutable slot.
      if (
        object.type === 'Identifier' &&
        environment.refs?.has(object.name) &&
        prop === 'current'
      ) {
        const ref = environment.refs.get(object.name)!;
        ref.used = true;
        return {kind: 'ref', ref, location};
      }

      // `<event>.x / .y / .dx / .dy` — touch fields of the handler's EREventData.
      if (
        object.type === 'Identifier' &&
        environment.event === object.name &&
        (prop === 'x' || prop === 'y' || prop === 'dx' || prop === 'dy')
      ) {
        if (environment.scroll) throw scrollTouchError(prop);
        return fixed({kind: 'event', field: prop, type: INT});
      }

      // `<event>.vx / .vy` — finger velocity (px/ms) at the last move; the engine measures it, a handler cannot.
      if (
        object.type === 'Identifier' &&
        environment.event === object.name &&
        (prop === 'vx' || prop === 'vy')
      ) {
        if (environment.scroll) throw scrollTouchError(prop);
        return fixed({kind: 'event', field: prop, type: FLOAT});
      }

      // `<event>.scrollX / .scrollY` — where an onScroll handler's ScrollView is now.
      if (
        object.type === 'Identifier' &&
        environment.event === object.name &&
        (prop === 'scrollX' || prop === 'scrollY')
      ) {
        if (!environment.scroll) {
          throw aotError(
            'AOT: only a scroll event carries a scroll offset',
            'read e.scrollX / e.scrollY inside an onScroll or onMomentumScrollEnd handler, or ask with scrollTo(ref.current).',
          );
        }
        return fixed({kind: 'event', field: prop, type: FLOAT});
      }

      // `<gestureState>.…` — the second argument of a PanResponder callback (see emitPanResponder).
      if (
        object.type === 'Identifier' &&
        environment.gesture === object.name &&
        prop
      ) {
        return fixed(lowerGestureField(prop, environment.pan));
      }

      // `<event>.layout.x / .y / .width / .height` — the onLayout rect, also read as
      // `<event>.nativeEvent.layout.…` as in React Native.
      if (
        object.type === 'MemberExpression' &&
        !object.computed &&
        (object.property as t.Identifier).name === 'layout' &&
        isEventRoot(object.object, environment.event)
      ) {
        if (!environment.layout) {
          throw aotError(
            'AOT: only an onLayout event carries a layout rect',
            'read e.layout (or e.nativeEvent.layout) inside an onLayout handler.',
          );
        }
        if (!LAYOUT_FIELDS.has(prop as string)) {
          throw new Error(
            `AOT: unknown onLayout rect field "${prop}" (use x / y / width / height)`,
          );
        }
        return fixed({kind: 'layout', field: prop as LayoutField, type: INT});
      }

      // `<event>.nativeEvent.locationX / .locationY / .pageX / .pageY` — where a press is, on its node and on the
      // screen, as in React Native.
      const pressField = prop ? PRESS_FIELDS.get(prop) : undefined;
      if (
        pressField &&
        object.type === 'MemberExpression' &&
        !object.computed &&
        (object.property as t.Identifier).name === 'nativeEvent' &&
        object.object.type === 'Identifier' &&
        object.object.name === environment.event
      ) {
        if (!environment.press) {
          throw aotError(
            'AOT: only a press event carries where the press landed',
            `read e.nativeEvent.${prop} inside an onPress, onPressIn, onPressOut or onLongPress handler; a touch ` +
              'handler reads e.x / e.y.',
          );
        }
        return fixed({kind: 'event', field: pressField, type: INT});
      }

      // `Math.PI` — the only Math constant.
      if (
        object.type === 'Identifier' &&
        object.name === 'Math' &&
        prop === 'PI'
      ) {
        return fixed({kind: 'pi', type: FLOAT});
      }
      // A field of a record a native method returns, read where it can't be kept.
      let root: t.Node = node;
      while (root.type === 'MemberExpression') root = root.object;
      const unkept =
        unkeptRecordError(root, environment) ?? unkeptScrollError(root);
      if (unkept) throw unkept;
      throw aotError(
        'AOT: unsupported member expression in a dynamic context',
        "in a handler or dynamic expression you can read state, `ref.current`, a list item's " +
          "field (`item.title`, `items[i].title`), a string's `length`, event fields (e.x / e.y / e.dx / e.dy / e.vx / e.vy / e.scrollX / e.scrollY / e.layout.* / e.nativeEvent.locationX / locationY / pageX / pageY), and " +
          'Math.PI — other member access must be a compile-time constant.',
      );
    }
    case 'OptionalMemberExpression': {
      // `items[i]?.field`, or `item.pos?.x`: a list item's field, undefined where it isn't there.
      const itemPath = itemPathOf(node, environment);
      if (itemPath) {
        return itemSource(itemPath, location);
      }

      // `user?.name`: the field of an object state that can hold null, which holds '' or 0 while it does. A test of
      // it, a comparison, `??` and text read whether the object is there.
      if (nullableReadOf(node, environment)) {
        return sourceOf(withoutOptional(node), environment);
      }
      throw aotError(
        'AOT: `?.` is only lowered on a list item',
        'read a field of a list item with it, as in `items[i]?.title` — anything else must be there.',
      );
    }
    case 'CallExpression': {
      // A search of a callback array is a statement of its own, since it is a loop.
      if (
        node.callee.type === 'MemberExpression' &&
        !node.callee.computed &&
        node.callee.property.type === 'Identifier' &&
        (node.callee.property.name === 'indexOf' ||
          node.callee.property.name === 'includes') &&
        callbackListOf(node.callee.object, environment)
      ) {
        throw aotError(
          `AOT: ${node.callee.property.name} on a callback array is used inside an expression`,
          'keep where the callback is in a const first, then test it: ' +
            'const index = handlers.indexOf(handler); if (index < 0) { … }.',
        );
      }
      const callee = node.callee;
      const unfollowedCall = unfollowedInstance(callee, environment);
      if (unfollowedCall) throw unfollowedCall;
      const unkeptScroll = unkeptScrollError(node);
      if (unkeptScroll) throw unkeptScroll;
      // `Sensors.read(channel)`: a native method's result.
      const nativeCallee = nativeCalleeOf(node, environment);
      if (nativeCallee) {
        const unkept = unkeptRecordError(node, environment);
        if (unkept) throw unkept;
        const call = lowerNativeCall(node, nativeCallee, environment);
        if (call.import.result === 'void') {
          const binding = (
            (callee as t.MemberExpression).object as t.Identifier
          ).name;
          throw aotError(
            `AOT: ${binding}.${nativeCallee.method}() returns nothing, so it has no value`,
            'call it as a statement of its own.',
          );
        }
        return {
          kind: 'fixed',
          expression: {
            kind: 'native',
            call,
            // A record was refused above.
            type: NATIVE_TYPES[call.import.result as NativeType],
          },
          location,
        };
      }
      // `new Date().getHours()`, `new Date(ms).getDay()` …: one part of the date, read at once.
      const dateGetter = dateGetterOf(node, environment);
      if (dateGetter) {
        return {
          kind: 'datePart',
          part: dateGetter.part,
          time: dateGetter.time
            ? operand(dateGetter.time)
            : {
                kind: 'fixed',
                expression: {kind: 'clock', clock: 'Date', type: TIME},
                location,
              },
          location,
        };
      }

      // Date.now() / performance.now() → the engine clock, as 64-bit whole milliseconds.
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.object.type === 'Identifier' &&
        (callee.object.name === 'Date' ||
          callee.object.name === 'performance') &&
        !environment.shadowedClock?.has(node)
      ) {
        if ((callee.property as t.Identifier).name === 'now') {
          return {
            kind: 'fixed',
            expression: {kind: 'clock', clock: callee.object.name, type: TIME},
            location,
          };
        }
        if (callee.object.name === 'Date') {
          throw dateObjectError();
        }
      }

      if (
        callee.type === 'Identifier' &&
        callee.name === 'Date' &&
        !environment.shadowedClock?.has(node)
      ) {
        throw dateObjectError();
      }

      // `text.startsWith(search)`, `text.endsWith(search)` and `text.indexOf(search)` on strings.
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier' &&
        STRING_SEARCHES.has(callee.property.name)
      ) {
        return (
          foldedSource(node, environment, location) ?? {
            kind: 'fixed',
            expression: lowerStringSearch(node, environment),
            location,
          }
        );
      }

      // `Number(text)`, `parseInt(text, 10)` and `parseFloat(text)`: the number a string spells, or NaN.
      const callScope = foldScope(environment, environment.constants ?? {});
      const reader = numberReaderOf(node, callScope);
      if (reader) {
        return (
          foldedSource(node, environment, location) ??
          numberReadSource(node, reader, environment, location)
        );
      }

      // `Number.isNaN(n)`: whether a number is NaN, which only a float can be.
      if (isNaNCall(node, callScope)) {
        const folded = foldedSource(node, environment, location);
        if (folded) return folded;
        const [valueNode, ...rest] = node.arguments;
        const value =
          valueNode && valueNode.type !== 'SpreadElement' && !rest.length
            ? lowerExprWide(valueNode, environment)
            : null;
        if (!value || shapeOf(value) !== 'number') {
          throw aotError(
            'AOT: Number.isNaN tests one number',
            'pass the number to test: Number.isNaN(Number(text)).',
          );
        }

        return {
          kind: 'fixed',
          expression: {kind: 'isNaN', operand: value, type: BOOL},
          location,
        };
      }

      // `text.includes(search)` on strings, a boolean.
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'includes'
      ) {
        return {
          kind: 'fixed',
          expression: lowerIncludes(node, environment),
          location,
        };
      }

      // `a.localeCompare(b)` on strings: -1, 0 or 1.
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier' &&
        callee.property.name === 'localeCompare'
      ) {
        return {
          kind: 'fixed',
          expression: lowerLocaleCompare(node, environment),
          location,
        };
      }

      // Math.*: a division under floor / ceil / round / trunc stays apart, for the typing pass to divide exactly.
      if (
        callee.type === 'MemberExpression' &&
        (callee.object as t.Identifier).name === 'Math'
      ) {
        const mathFunction = (callee.property as t.Identifier).name;
        if (mathFunction === 'random' && !node.arguments.length) {
          if (!environment.outsideRender || environment.workedInRender) {
            throw aotError(
              'AOT: Math.random() is called in render',
              'draw the number in a handler, an effect or a timer, and keep it in state: Flow A would draw ' +
                'a new one on every render, and Flow B only when what is beside it changes.',
            );
          }
          return {
            kind: 'fixed',
            expression: {kind: 'random', type: FLOAT},
            location,
          };
        }

        const division = node.arguments[0];
        const exactDivision =
          INT_ROUND_DIVISION.has(mathFunction) &&
          node.arguments.length === 1 &&
          division.type === 'BinaryExpression' &&
          division.operator === '/';
        return {
          kind: 'math',
          mathFunction,
          callArguments: exactDivision
            ? [
                binarySource(
                  division as t.BinaryExpression,
                  operand((division as t.BinaryExpression).left),
                  operand((division as t.BinaryExpression).right),
                  environment,
                ),
              ]
            : node.arguments.map(operand),
          exactDivision,
          wholeMath: keepsMath64Node(node),
          location,
        };
      }

      // `items.find(…)`: whether it found an item, or the plain value it found.
      const found = foundItemOf(node, environment);
      if (found) return itemSource({item: found, path: []}, location);

      // `items.some(…)`, `every`, `findIndex` and `reduce`: the loop each stands for, worked out as a value.
      const listCall = listCallOf(node);
      if (
        listCall &&
        listCall.method !== 'find' &&
        listValueOf(listCall.list, environment)
      ) {
        const loop = listCallLoopOf(node, environment);
        return workedValueOf(loop.call, loop.name, loop.helper, environment);
      }

      // A helper used as a value: its body as one expression.
      const helperValue = helperValueOf(node, environment);
      if (helperValue) return helperValue;

      // A string helper's result lives in the format buffer, which only a text takes.
      if (buildsText(node, environment)) {
        throw aotError(
          'AOT: a string built in place is used where only a kept one can be',
          'build it into a local first: `const text = name.trim();` then use text.',
        );
      }

      if (listCall) {
        throw aotError(
          `AOT: .${listCall.method} is called on something that is not a list`,
          'it goes over a list state, a constant array, or a filtered or sorted list: ' +
            'items.filter(item => item.done).some(item => item.price > 9). A list that `.map` makes is not kept, ' +
            'so read the items it is made from instead.',
        );
      }

      throw new Error(
        'AOT: unsupported call expression in a dynamic expression',
      );
    }
    case 'NewExpression':
      // `new Date(…)` gets the Date-specific error; any other constructor gets the generic one below.
      if (
        node.callee.type === 'Identifier' &&
        node.callee.name === 'Date' &&
        !environment.shadowedClock?.has(node)
      ) {
        throw dateObjectError();
      }
      break;
  }

  throw new Error(
    `AOT: unsupported expression "${node.type}" in a dynamic context`,
  );
}

/**
 * Lowers one JS expression to its source and types it, with the expression's location attached to any AOT
 * error either step throws.
 */
export const lowerSource = withLoc(
  (node: t.Node, environment: Env): {source: IrSource; expression: IrExpr} => {
    // Below a node that is not whole-number math, its operands are typed as usual (see keepsMath64Node).
    if (environment.math64 && !keepsMath64Node(node)) {
      environment = {...environment, math64: undefined};
    }

    const source = sourceOf(node, environment);
    // A constant's type, and one its source or its slot fixes, depends on no slot's width.
    if (
      source.kind === 'number' ||
      source.kind === 'string' ||
      source.kind === 'boolean' ||
      source.kind === 'fixed' ||
      (source.kind === 'state' && isSettledState(source.state)) ||
      (source.kind === 'ref' &&
        source.ref.slotKind !== 'int' &&
        source.ref.slotKind !== 'i64')
    ) {
      return {source, expression: typeSource(source, false)};
    }

    const {math64} = environment;
    return {
      source,
      expression: typedLater(
        sourceShape(source),
        () => typeSource(source, math64?.() ?? false),
        source,
      ),
    };
  },
);

/**
 * Lowers one JS expression to the IR: its source, typed by the typing pass.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The typed expression.
 */
export const lowerExprWide = (node: t.Node, environment: Env): IrExpr =>
  lowerSource(node, environment).expression;

/**
 * The shape of a source expression's value, which holds whatever the typing pass makes of its numbers.
 *
 * @param source  The expression.
 *
 * @returns The shape.
 */
export function sourceShape(source: IrSource): Shape {
  switch (source.kind) {
    case 'number':
      return 'number';
    case 'string':
      return 'string';
    case 'boolean':
      return 'bool';
    case 'state':
      return stateShape(source.state);
    case 'local':
      return localShape(source.local);
    case 'ref':
      return source.ref.kind === 'node' ? 'node' : 'number';
    case 'fixed':
      return shapeOf(source.expression);
    case 'unary': {
      if (source.operator === '!') return 'bool';
      const operand = sourceShape(source.operand);
      return operand === 'bool' ? 'number' : operand;
    }
    case 'binary':
      return COMPARE.has(source.operator) ? 'bool' : 'number';
    case 'logical':
      return sourceShape(source.left) === 'bool' &&
        sourceShape(source.right) === 'bool'
        ? 'bool'
        : 'number';
    case 'conditional': {
      const consequent = sourceShape(source.consequent);
      return consequent === sourceShape(source.alternate)
        ? consequent
        : 'number';
    }
    case 'math':
    case 'datePart':
      return 'number';
  }
}

/**
 * The local an expression is a bare read of, if it is one.
 *
 * @param lowered  The expression, and its source.
 *
 * @returns The local, or null.
 */
export function bareLocalOf(lowered: {
  source: IrSource;
  expression: IrExpr;
}): Local | null {
  return lowered.source.kind === 'local'
    ? lowered.source.local
    : readLocalOf(lowered.expression);
}

/**
 * What a slot holding an expression's value records about it. A bare local is the Local itself, so a list row keeps
 * its struct (extractProps copies it into a prop).
 *
 * @param expression  The expression.
 *
 * @returns The slot value.
 */
export function slotValueOf(expression: IrExpr): SlotValue {
  if (expression.kind === 'local') {
    return expression.local;
  }

  const value: SlotValue = {slotKind: slotOf(expression.type)!};
  if (expression.type.kind === 'bool') {
    value.isBoolean = true;
  } else if (
    expression.type.kind === 'int64' &&
    expression.type.source !== 'time'
  ) {
    value[expression.type.source === 'number' ? 'isLiteral' : 'wide'] = true;
  }

  return value;
}

/**
 * lowerExprWide, for a local that holds the value: with the source it was lowered from, which the typing pass
 * reads when it infers slot widths.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The slot value, its source, and the typed expression.
 */
export function lowerSourcedWide(
  node: t.Node,
  environment: Env,
): SlotValue & {source: IrSource; expression: IrExpr} {
  const lowered = lowerSource(node, environment);
  const local = bareLocalOf(lowered);
  const held = local
    ? (copyLocal(local, lowered) as Local & typeof lowered)
    : holdLater({...lowered}, shapeOf(lowered.expression), () =>
        slotValueOf(lowered.expression),
      );
  keepWritten(
    held,
    writtenOf(node, environment) ?? {node: node as t.Expression, environment},
  );
  return held;
}

/**
 * Lowers an expression a name is bound to: the local that every read of the name is.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The local.
 */
export function lowerLocal(node: t.Node, environment: Env): Local {
  // `items.find(…)` is the item it finds, which the name's fields are read from.
  const found = foundItemOf(node, environment);
  if (found) return found;

  const sourced = lowerSourcedWide(node, environment);
  const {source, expression} = sourced;
  const local = holdLater({source, expression}, shapeOf(expression), () =>
    slotValueOf(expression),
  );
  keepWritten(local, sourced);
  return local;
}

/**
 * Lowers an expression for a destination that holds an int, a float, or a string. A 64-bit value (a Date.now() /
 * performance.now() timestamp, or a whole number past the int range) would be cut narrowing into one of those, so it
 * is refused here; the destinations that hold 64 bits call lowerExprWide.
 *
 * The result carries its type. A destination that holds text lowers through lowerText instead.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The lowered expression; never 64-bit.
 */
export function lowerExpr(node: t.Node, environment: Env): IrExpr {
  const expression = lowerExprWide(node, environment);
  whenTyped(() => {
    if (expression.type.kind !== 'int64') return;

    const error = aotError(
      'AOT: a 64-bit value (Date.now() / performance.now(), or a whole number past ±2^31) cannot be used here',
      'keep it in state, a ref or a local, compare it, or show it in text. Anywhere else, ' +
        'reduce it to a small number first — e.g. `ms % 1000`, or `Math.floor(ms / 1000) % ' +
        '60`.',
    );
    if (node.loc) {
      error.aotLoc = node.loc.start;
    }

    throw error;
  });
  return expression;
}

/**
 * An aotError pinned to the expression that cannot be lowered to text (lowerTextParts is not withLoc-wrapped).
 *
 * @param node  The expression.
 * @param message  What is not supported.
 * @param hint  How to rewrite it.
 *
 * @returns The error, for the caller to throw.
 */
function textShapeError(node: t.Node, message: string, hint: string): AotError {
  const error = aotError(message, hint);
  if (node.loc) {
    error.aotLoc = node.loc.start;
  }

  return error;
}

/**
 * Whether an expression is a compile-time constant.
 *
 * @param node  The expression.
 * @param scope  The constants a fold may read.
 *
 * @returns True when it folds.
 */
function foldsStatically(node: t.Node, scope: Scope): boolean {
  try {
    evalStatic(node, scope, 'strict');
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether an expression builds a string at run time: a template literal, a string helper, or a string `+`. Only a
 * destination that holds text can take one, through lowerText.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns True when it builds a string.
 */
export function buildsText(node: t.Node, environment: Env): boolean {
  const scope = foldScope(environment, environment.constants ?? {});
  if (foldsStatically(node, scope)) return false;
  if (
    node.type === 'TemplateLiteral' ||
    textCallOf(node, environment, scope) !== null
  ) {
    return true;
  }

  // A const that builds text, or a helper that returns built text, builds it.
  if (builtTextOf(node, environment)) return true;
  const returned = returnedExpression(node, environment);
  if (returned) return buildsText(returned.node, returned.environment);

  return (
    node.type === 'BinaryExpression' &&
    node.operator === '+' &&
    lowerTextParts(node, environment, scope, true).isString
  );
}

/** The string helpers that build text. */
const TEXT_METHODS = new Set([
  'toFixed',
  'padStart',
  'slice',
  'toUpperCase',
  'toLowerCase',
  'trim',
  'trimStart',
  'trimEnd',
  'toString',
]);

/** A helper that builds text. */
type TextCall =
  | 'String'
  | 'toFixed'
  | 'padStart'
  | 'slice'
  | 'toUpperCase'
  | 'toLowerCase'
  | 'trim'
  | 'trimStart'
  | 'trimEnd'
  | 'toString';

/** The globals that read a number from text. */
const NUMBER_READERS = new Set(['Number', 'parseInt', 'parseFloat']);

/** The ends each trim call trims. */
const TRIM_ENDS = {trim: 'both', trimStart: 'start', trimEnd: 'end'} as const;

/** The searches of a string for another that give a boolean or a position. */
const STRING_SEARCHES = new Set(['startsWith', 'endsWith', 'indexOf']);

/**
 * The text helper a call is: `String(x)` or `x.toString()`, or `x.toFixed(n)`, `x.padStart(n, fill)`,
 * `x.slice(start, end)`, a trim, or `x.toUpperCase()` / `x.toLowerCase()`. A list's slice is not one.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read, which may shadow `String`.
 *
 * @returns The helper's name, or null for anything else.
 */
function textCallOf(
  node: t.Node,
  environment: Env,
  scope: Scope,
): TextCall | null {
  if (node.type !== 'CallExpression') return null;
  const {callee} = node;
  if (
    callee.type === 'Identifier' &&
    callee.name === 'String' &&
    !hasBinding(scope, 'String')
  ) {
    return 'String';
  }

  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    callee.property.type !== 'Identifier' ||
    !TEXT_METHODS.has(callee.property.name)
  ) {
    return null;
  }

  const isList =
    callee.object.type === 'Identifier' &&
    environment.state.get(callee.object.name)?.kind === 'list';
  return isList ? null : (callee.property.name as TextCall);
}

/**
 * A compile-time whole number a text helper takes.
 *
 * @param node  The argument, or undefined when it is left out.
 * @param fallback  The value JS uses when it is left out.
 * @param what  What the argument is, for errors.
 * @param environment  The expression environment.
 *
 * @returns The number.
 */
function helperInt(
  node: t.Node | undefined,
  fallback: number,
  what: string,
  environment: Env,
): number {
  if (!node) return fallback;
  const value = staticInt(node, environment);
  if (value === null) {
    throw textShapeError(
      node,
      `AOT: ${what} must be a compile-time whole number`,
      'the package bakes it into the instruction, so write a literal or a module constant.',
    );
  }

  return value;
}

/**
 * Lowers `x.toFixed(digits)` on a runtime number.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 *
 * @returns The text: the number, printed with that many decimals.
 */
function lowerToFixed(call: t.CallExpression, environment: Env): TextParts {
  const receiver = (call.callee as t.MemberExpression).object;
  const value = lowerExprWide(receiver, environment);
  if (shapeOf(value) !== 'number') {
    throw textShapeError(
      call,
      'AOT: toFixed is only supported on a number',
      'JS has toFixed on numbers only; call it on the number itself.',
    );
  }

  const digits = helperInt(
    call.arguments[0],
    0,
    "toFixed's digits",
    environment,
  );
  const problem = fixedDigitsProblem(digits);
  if (problem) {
    throw textShapeError(call, ...problem);
  }

  return {isString: true, parts: [{kind: 'value', value, digits}]};
}

/**
 * Lowers `x.padStart(width, fill)` on a runtime string.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 *
 * @returns The text: the string, padded.
 */
function lowerPadStart(
  call: t.CallExpression,
  environment: Env,
  scope: Scope,
): TextParts {
  const receiver = lowerTextParts(
    (call.callee as t.MemberExpression).object,
    environment,
    scope,
    true,
  );
  if (!receiver.isString) {
    throw textShapeError(
      call,
      'AOT: padStart is only supported on a string',
      'JS has padStart on strings only; convert first: String(n).padStart(2, "0").',
    );
  }

  // The same limits as a constant fold, checked before the receiver so a constant one gets the same error.
  const width = helperInt(
    call.arguments[0],
    0,
    "padStart's length",
    environment,
  );
  const widthProblem = padWidthProblem(width);
  if (widthProblem) {
    throw textShapeError(call, ...widthProblem);
  }

  const fillNode = call.arguments[1];
  let fill: unknown = ' ';
  if (fillNode) {
    try {
      fill = evalStatic(fillNode, scope, 'strict');
    } catch {
      fill = null;
    }
  }
  const fillProblem = padFillProblem(fill);
  if (fillProblem) {
    throw textShapeError(fillNode ?? call, ...fillProblem);
  }

  const piece = onePiece(
    receiver,
    call,
    'AOT: padStart can only pad one value',
    'pad each value on its own and join them after: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`.',
  );
  if (fill === '' || width <= 0) {
    return {isString: true, parts: [piece]};
  }

  return {
    isString: true,
    parts: [
      {
        ...piece,
        edits: [
          ...(piece.edits ?? []),
          {kind: 'pad', width, fill: fill as string},
        ],
      },
    ],
  };
}

/**
 * One of slice's positions: a constant cut to a whole number as JS cuts it, or a runtime whole number.
 *
 * @param node  The argument, or undefined when it is left out.
 * @param fallback  The position JS uses when it is left out.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 *
 * @returns The position.
 */
function slicePosition(
  node: t.Node | undefined,
  fallback: number,
  environment: Env,
  scope: Scope,
): IrExpr {
  if (!node) return numConst(fallback);
  if (node.type === 'SpreadElement') {
    throw textShapeError(
      node,
      'AOT: slice cannot take a spread',
      'pass the start and end themselves: text.slice(0, 3).',
    );
  }

  let constant: {value: unknown} | null = null;
  try {
    constant = {value: evalStatic(node, scope, 'strict')};
  } catch (error) {
    rethrowFoldLimit(error);
  }
  if (constant) {
    const problem = slicePositionProblem([constant.value]);
    if (problem) {
      throw textShapeError(node, ...problem);
    }

    const position = Math.trunc(constant.value as number) || 0;
    return numConst(Math.max(-TEXT_END, Math.min(TEXT_END, position)));
  }

  const position = lowerExpr(node, environment);
  whenTyped(() => {
    if (position.type.kind !== 'int') {
      throw textShapeError(
        node,
        "AOT: slice's start and end must be whole numbers",
        'a package cuts at whole positions; round it first: text.slice(0, Math.floor(n)).',
      );
    }
  });

  return position;
}

/**
 * The one piece a helper that edits a printed piece (padStart, slice) can work on.
 *
 * @param receiver  The text the helper is called on.
 * @param call  The call, for errors.
 * @param message  The error when there is more than one value, or none.
 * @param hint  How to rewrite it.
 *
 * @returns The piece.
 */
function onePiece(
  receiver: TextParts,
  call: t.Node,
  message: string,
  hint: string,
): IrTextValue | IrTextBoolean {
  const pieces = receiver.parts.filter(
    part => !(part.kind === 'literal' && part.text === ''),
  );
  const [piece] = pieces;
  if (pieces.length !== 1 || piece.kind === 'literal') {
    throw textShapeError(call, message, hint);
  }

  return piece;
}

/**
 * Lowers `x.slice(start, end)` on a runtime string.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 *
 * @returns The text: the part of the string between the two positions.
 */
function lowerSlice(
  call: t.CallExpression,
  environment: Env,
  scope: Scope,
): TextParts {
  const receiver = lowerTextParts(
    (call.callee as t.MemberExpression).object,
    environment,
    scope,
    true,
  );
  if (!receiver.isString) {
    throw textShapeError(
      call,
      'AOT: slice is only supported on a string',
      'on a number, convert first: String(n).slice(-2). A list slices only as list.slice(0, end).map(…).',
    );
  }

  const [startNode, endNode] = call.arguments;
  const start = slicePosition(startNode, 0, environment, scope);
  const end = slicePosition(endNode, TEXT_END, environment, scope);
  const piece = onePiece(
    receiver,
    call,
    'AOT: slice can only cut one value',
    'slice each value on its own and join them after: `${a.slice(0, 3)}-${b.slice(0, 3)}`.',
  );
  whenTyped(() => {
    if (
      piece.kind === 'value' &&
      piece.digits &&
      piece.value.type.kind !== 'float'
    ) {
      throw textShapeError(
        call,
        "AOT: slice cannot cut a whole number's toFixed",
        'its decimals are printed apart from it; slice String(n) and add the decimals after it.',
      );
    }
  });

  return {
    isString: true,
    parts: [
      {...piece, edits: [...(piece.edits ?? []), {kind: 'slice', start, end}]},
    ],
  };
}

/**
 * Lowers `x.toUpperCase()` or `x.toLowerCase()` on a runtime string. Its literal text changes case here, and each
 * value as it is printed; a whole number has no letters to change (see typedParts).
 *
 * @param call  The call.
 * @param method  Which of the two it is.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 *
 * @returns The text, in that case.
 */
function lowerCaseChange(
  call: t.CallExpression,
  method: 'toUpperCase' | 'toLowerCase',
  environment: Env,
  scope: Scope,
): TextParts {
  const receiver = lowerTextParts(
    (call.callee as t.MemberExpression).object,
    environment,
    scope,
    true,
  );
  if (!receiver.isString) {
    throw textShapeError(
      call,
      `AOT: ${method} is only supported on a string`,
      `JS has ${method} on strings only; convert first: String(on).${method}().`,
    );
  }

  const kind = method === 'toUpperCase' ? 'upper' : 'lower';
  return {
    isString: true,
    parts: receiver.parts.map(part => {
      if (part.kind === 'literal') {
        return {...part, text: part.text[method]()};
      }

      return {...part, edits: [...(part.edits ?? []), {kind}]};
    }),
  };
}

/**
 * Lowers `x.trim()`, `x.trimStart()` or `x.trimEnd()` on a runtime string.
 *
 * @param call  The call.
 * @param method  Which of the three it is.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 *
 * @returns The text, trimmed.
 */
function lowerTrim(
  call: t.CallExpression,
  method: keyof typeof TRIM_ENDS,
  environment: Env,
  scope: Scope,
): TextParts {
  const receiver = lowerTextParts(
    (call.callee as t.MemberExpression).object,
    environment,
    scope,
    true,
  );
  if (!receiver.isString) {
    throw textShapeError(
      call,
      `AOT: ${method} is only supported on a string`,
      `JS has ${method} on strings only; a number or a boolean has no whitespace to trim.`,
    );
  }

  const piece = onePiece(
    receiver,
    call,
    `AOT: ${method} can only trim one value`,
    `trim each value on its own and join them after: \`\${a.${method}()} \${b.${method}()}\`.`,
  );
  return {
    isString: true,
    parts: [
      {
        ...piece,
        edits: [
          ...(piece.edits ?? []),
          {kind: 'trim', ends: TRIM_ENDS[method]},
        ],
      },
    ],
  };
}

/**
 * Lowers `x.toString()`, which prints x as `String(x)` does.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 *
 * @returns The text.
 */
function lowerToString(
  call: t.CallExpression,
  environment: Env,
  scope: Scope,
): TextParts {
  const problem = toStringProblem(call.arguments.length > 0);
  if (problem) {
    throw textShapeError(call, ...problem);
  }

  return {
    isString: true,
    parts: lowerTextParts(
      (call.callee as t.MemberExpression).object,
      environment,
      scope,
      true,
    ).parts,
  };
}

/**
 * A call that folds to a constant, as its source.
 *
 * @param node  The call.
 * @param environment  The expression environment.
 * @param location  Where the call is.
 *
 * @returns The constant's source, or null when the call doesn't fold to a number, a string or a boolean.
 */
function foldedSource(
  node: t.Node,
  environment: Env,
  location: SourcePosition | undefined,
): IrSource | null {
  let value: unknown;
  try {
    value = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
      'strict',
    );
  } catch (error) {
    rethrowFoldLimit(error);
    return null;
  }

  if (typeof value === 'number') return numberSource(value, location);
  if (typeof value === 'string') return {kind: 'string', value, location};
  if (typeof value === 'boolean') return {kind: 'boolean', value, location};
  return null;
}

/**
 * A string a search or a count reads from a string register: a state, a local, a list item's field or a constant.
 *
 * @param node  The expression.
 * @param method  The method that reads it, for errors.
 * @param problemOf  The error when it isn't a string.
 * @param environment  The expression environment.
 *
 * @returns The string.
 */
function keptString(
  node: t.Node,
  method: string,
  problemOf: () => [string, string],
  environment: Env,
): IrExpr {
  // A string built in place lives in the format buffer, not in a string register.
  if (buildsText(node, environment)) {
    throw aotError(
      `AOT: ${method} needs a string kept somewhere, not one built in place`,
      `build it into a local first: \`const text = name.trim();\` then use text.`,
    );
  }

  const value = lowerExprWide(node, environment);
  if (shapeOf(value) !== 'string') {
    throw aotError(...problemOf());
  }

  return value;
}

/**
 * The string whose `length` a member expression reads, when its object is one.
 *
 * @param object  The member's object.
 * @param environment  The expression environment.
 *
 * @returns The string, or null when the object isn't a string a package can count.
 */
function countedString(object: t.Node, environment: Env): IrExpr | null {
  if (buildsText(object, environment)) {
    return keptString(object, 'length', () => ['', ''], environment);
  }
  if (object.type !== 'Identifier' && object.type !== 'MemberExpression') {
    return null;
  }

  // Tried first with its checks run at once, since the object may be nothing a package reads.
  try {
    const attempt = attemptLowering(() => lowerExprWide(object, environment));
    if (shapeOf(attempt) !== 'string') return null;
  } catch (error) {
    rethrowFoldLimit(error);
    return null;
  }

  return lowerExprWide(object, environment);
}

/**
 * Lowers `text.startsWith(search)`, `text.endsWith(search)` or `text.indexOf(search)` on runtime strings.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 *
 * @returns The boolean, or indexOf's position.
 */
function lowerStringSearch(call: t.CallExpression, environment: Env): IrExpr {
  const callee = call.callee as t.MemberExpression;
  const method = (callee.property as t.Identifier).name as
    'startsWith' | 'endsWith' | 'indexOf';
  const [searchNode, ...rest] = call.arguments;
  if (searchNode?.type === 'SpreadElement') {
    throw aotError(
      `AOT: ${method} cannot take a spread`,
      `pass the string to search for: name.${method}(x).`,
    );
  }

  const problem = searchProblem(
    method,
    searchNode ? '' : undefined,
    rest.length > 0,
  );
  if (problem) {
    throw aotError(...problem);
  }

  const text = keptString(
    callee.object,
    method,
    () => [
      `AOT: ${method} is only supported on a string`,
      `a package has ${method} on a string only.`,
    ],
    environment,
  );
  const search = keptString(
    searchNode,
    method,
    () => searchProblem(method, 0, false)!,
    environment,
  );
  return {
    kind: 'stringSearch',
    method,
    text,
    search,
    type: method === 'indexOf' ? INT : BOOL,
  };
}

/**
 * Lowers `Number(text)`, `parseInt(text, 10)` or `parseFloat(text)` on a runtime string: a float, which is NaN
 * when the text spells no number. `Number` of a number is the number.
 *
 * @param call  The call.
 * @param reader  The global it calls.
 * @param environment  The expression environment.
 * @param location  Where the call is.
 *
 * @returns The number's source.
 */
function numberReadSource(
  call: t.CallExpression,
  reader: NumberReader,
  environment: Env,
  location: SourcePosition | undefined,
): IrSource {
  const [valueNode, ...rest] = call.arguments;
  if (call.arguments.some(argument => argument.type === 'SpreadElement')) {
    throw aotError(
      `AOT: ${reader} cannot take a spread`,
      `pass the text itself: ${reader}(text${reader === 'parseInt' ? ', 10' : ''}).`,
    );
  }

  const restValues = rest.map(argument => {
    try {
      return evalStatic(
        argument,
        foldScope(environment, environment.constants ?? {}),
        'strict',
      );
    } catch {
      return undefined;
    }
  });
  const problemOf = (shape: 'string' | 'number' | 'other' | 'missing') =>
    numberReaderProblem(reader, shape, restValues);
  if (!valueNode) {
    throw aotError(...problemOf('missing')!);
  }

  if (buildsText(valueNode, environment)) {
    const problem = problemOf('string');
    if (problem) throw aotError(...problem);
    keptString(valueNode, reader, () => ['', ''], environment);
  }

  const {source, expression} = lowerSource(valueNode, environment);
  const shape = shapeOf(expression);
  const problem = problemOf(
    shape === 'string' || shape === 'number' ? shape : 'other',
  );
  if (problem) throw aotError(...problem);
  if (shape === 'number') return source;
  return {
    kind: 'fixed',
    expression: {kind: 'stringNumber', reader, text: expression, type: FLOAT},
    location,
  };
}

/**
 * Lowers `text.includes(search)` on runtime strings.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 *
 * @returns The boolean.
 */
function lowerIncludes(call: t.CallExpression, environment: Env): IrExpr {
  const receiver = (call.callee as t.MemberExpression).object;
  const [needleNode, ...rest] = call.arguments;
  if (needleNode?.type === 'SpreadElement') {
    throw aotError(
      'AOT: includes cannot take a spread',
      'pass the string to search for: name.includes(x).',
    );
  }

  const problem = includesProblem(needleNode ? '' : undefined, rest.length > 0);
  if (problem) {
    throw aotError(...problem);
  }

  // A string built in place lives in the format buffer, not in a string register.
  const stringOf = (node: t.Node, problemOf: () => [string, string]) => {
    if (buildsText(node, environment)) {
      throw aotError(
        'AOT: includes needs a string kept somewhere, not one built in place',
        'build it into a local first: `const label = `${a} ${b}`;` then label.includes(x).',
      );
    }

    const value = lowerExprWide(node, environment);
    if (shapeOf(value) !== 'string') {
      throw aotError(...problemOf());
    }

    return value;
  };
  const haystack = stringOf(receiver, () => [
    'AOT: includes is only supported on a string',
    'JS has includes on strings and arrays; a package has it on a string only. Compare with === for one value.',
  ]);
  const needle = stringOf(needleNode, () => includesProblem(0, false)!);
  return {kind: 'stringIncludes', haystack, needle, type: BOOL};
}

/**
 * Lowers `text.localeCompare(other)` on runtime strings, which orders them as `<` does, with no locale rules.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 *
 * @returns -1, 0 or 1.
 */
function lowerLocaleCompare(call: t.CallExpression, environment: Env): IrExpr {
  const receiver = (call.callee as t.MemberExpression).object;
  const [otherNode, ...rest] = call.arguments;
  if (!otherNode || otherNode.type === 'SpreadElement' || rest.length) {
    throw aotError(
      'AOT: localeCompare takes one string',
      'pass just the string to compare with: a.name.localeCompare(b.name). Locales and options are not supported.',
    );
  }
  const stringOf = (node: t.Node): IrExpr => {
    if (buildsText(node, environment)) {
      throw aotError(
        'AOT: localeCompare needs a string kept somewhere, not one built in place',
        'build it into a local first: `const label = `${a} ${b}`;` then label.localeCompare(x).',
      );
    }
    const value = lowerExprWide(node, environment);
    if (shapeOf(value) !== 'string') {
      throw aotError(
        'AOT: localeCompare is only supported on strings',
        'compare numbers by subtracting them: (a, b) => a.n - b.n.',
      );
    }
    return value;
  };
  return {
    kind: 'stringOrder',
    left: stringOf(receiver),
    right: stringOf(otherNode),
    type: INT,
  };
}

/**
 * Text a constant renders as a standalone JSX child. React draws nothing for null, undefined, or a
 * boolean (see flattenTextChildren in Flow A), which is not how `+` treats the same values — a
 * concatenation operand goes through String() instead.
 *
 * @param value  The constant.
 *
 * @returns The text React would render for it.
 */
export function jsxChildText(value: unknown): string {
  if (value === undefined || value === null || typeof value === 'boolean') {
    return '';
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    throw aotError(
      'AOT: an object cannot be a <Text> child',
      'React refuses objects as children; render one of its fields: {p.label}.',
    );
  }
  return String(value);
}

/**
 * The text a render const builds, where a name reads one.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The text's expression, or undefined.
 */
function builtTextOf(node: t.Node, environment: Env): WrittenValue | undefined {
  if (
    node.type !== 'Identifier' ||
    environment.locals.has(node.name) ||
    environment.state.has(node.name) ||
    !hasBinding(environment.constants, node.name)
  ) {
    return undefined;
  }
  const bound = environment.constants[node.name];
  return bound instanceof RefusedValue ? bound.text : undefined;
}

/**
 * The refusal of a render const that can't be worked out, by name, from the error that says why.
 *
 * @param name  The const's name.
 * @param error  The error.
 *
 * @returns The refusal, or the error itself when it names a const already.
 */
export function renderConstError(name: string, error: unknown): AotError {
  rethrowFoldLimit(error);
  const cause = error as AotError;
  if (cause.message.startsWith('AOT: the const "')) return cause;
  const refusal = aotError(
    `AOT: the const "${name}" can't be worked out as the app runs: ${cause.message.replace(/^AOT: /, '')}`,
    cause.aotHint ??
      'work it out from state, props and other consts with numbers, booleans and strings.',
  );
  refusal.aotLoc = cause.aotLoc;
  return refusal;
}

/**
 * Splits a string-building `+` chain into text parts, following JS's own left-to-right typing: a `+`
 * is a concatenation only once one of its sides is a string, so `n + 1 + 'ms'` still adds before it
 * appends. Each part is literal text, a runtime value, or a boolean printed as a word.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read (already filtered by foldScope).
 * @param isOperand  The expression is an operand of `+`, where null / undefined / booleans print as words.
 *
 * @returns The parts, and whether JS would treat the expression as a string.
 */
function lowerTextParts(
  node: t.Node,
  environment: Env,
  scope: Scope,
  isOperand = false,
): TextParts {
  // `undefined` is "" as a child but "undefined" in a `+`; handled here, not in the fold every prop reader shares.
  if (node.type === 'Identifier' && node.name === 'undefined') {
    return {
      isString: false,
      parts: [{kind: 'literal', text: isOperand ? 'undefined' : ''}],
    };
  }

  // A compile-time constant becomes literal text; a value worked out at boot is a runtime value.
  try {
    const constantValue = evalStatic(node, scope, 'strict');
    return {
      isString: typeof constantValue === 'string',
      parts: [
        {
          kind: 'literal',
          text: isOperand ? String(constantValue) : jsxChildText(constantValue),
        },
      ],
    };
  } catch {
    /* not a compile-time constant — split it below */
  }

  // A `+` with a string on either side is a concatenation: its parts are both sides' parts in order.
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const leftParts = lowerTextParts(node.left, environment, scope, true);
    const rightParts = lowerTextParts(node.right, environment, scope, true);
    if (leftParts.isString || rightParts.isString) {
      return {isString: true, parts: [...leftParts.parts, ...rightParts.parts]};
    }
  }

  // A template literal is its strings and values in order, each value printed as String() prints it.
  if (node.type === 'TemplateLiteral') {
    const parts: IrTextPart[] = [];
    node.quasis.forEach((quasi, index) => {
      parts.push({kind: 'literal', text: quasi.value.cooked ?? ''});
      if (index < node.expressions.length) {
        parts.push(
          ...lowerTextParts(node.expressions[index], environment, scope, true)
            .parts,
        );
      }
    });
    return {isString: true, parts};
  }

  // A const that builds text is that text, built where it is shown.
  const builtText = builtTextOf(node, environment);
  if (builtText) {
    try {
      return lowerTextParts(
        builtText.node,
        builtText.environment,
        foldScope(builtText.environment, builtText.environment.constants),
        isOperand,
      );
    } catch (error) {
      throw renderConstError((node as t.Identifier).name, error);
    }
  }

  // A helper that returns text on its only path is that text, built where it is called.
  const returned = returnedExpression(node, environment);
  if (returned) {
    return lowerTextParts(
      returned.node,
      returned.environment,
      foldScope(returned.environment, returned.environment.constants),
      isOperand,
    );
  }

  // String(x) prints x as an operand of a string `+` would.
  const textCall = textCallOf(node, environment, scope);
  if (textCall === 'String') {
    const [argument] = (node as t.CallExpression).arguments;
    if (argument?.type === 'SpreadElement') {
      throw textShapeError(
        node,
        'AOT: String(...) cannot take a spread',
        'pass the value itself: String(n).',
      );
    }

    return {
      isString: true,
      parts: argument
        ? lowerTextParts(argument, environment, scope, true).parts
        : [],
    };
  }

  if (textCall === 'toFixed') {
    return lowerToFixed(node as t.CallExpression, environment);
  }

  if (textCall === 'padStart') {
    return lowerPadStart(node as t.CallExpression, environment, scope);
  }

  if (textCall === 'slice') {
    return lowerSlice(node as t.CallExpression, environment, scope);
  }

  if (textCall === 'toUpperCase' || textCall === 'toLowerCase') {
    return lowerCaseChange(
      node as t.CallExpression,
      textCall,
      environment,
      scope,
    );
  }

  if (
    textCall === 'trim' ||
    textCall === 'trimStart' ||
    textCall === 'trimEnd'
  ) {
    return lowerTrim(node as t.CallExpression, textCall, environment, scope);
  }

  if (textCall === 'toString') {
    return lowerToString(node as t.CallExpression, environment, scope);
  }

  // `picked ?? 'none'`: the value while the state holds one, else the fallback, each printed as JS prints it.
  if (node.type === 'LogicalExpression' && node.operator === '??') {
    const split = splitFallback(node, value =>
      canBeMissing(value, environment),
    );
    if (split) return lowerTextParts(split, environment, scope, isOperand);
    const fallback = nullableFallback(node, environment, scope, isOperand);
    if (fallback) return fallback;
    // A fallback that can be missing too prints as it does, so the choice is written out.
    if (canBeMissing(node.right, environment)) {
      if (isNullish(node.left, environment)) {
        return lowerTextParts(node.right, environment, scope, isOperand);
      }
      if (canBeMissing(node.left, environment)) {
        const choice = {
          ...node,
          type: 'ConditionalExpression',
          test: {
            ...node,
            type: 'BinaryExpression',
            operator: '!=',
            left: node.left,
            right: {...node, type: 'NullLiteral'},
          },
          consequent: node.left,
          alternate: node.right,
        } as unknown as t.ConditionalExpression;
        return lowerTextParts(choice, environment, scope, isOperand);
      }
    }
  }

  // A branch or operand that builds text needs its own format; refuse before lowerExpr's misleading error.
  const concatenates = (subExpression: t.Node) =>
    (subExpression.type === 'BinaryExpression' &&
      subExpression.operator === '+' &&
      lowerTextParts(subExpression, environment, scope, true).isString) ||
    ((subExpression.type === 'TemplateLiteral' ||
      textCallOf(subExpression, environment, scope) !== null) &&
      !foldsStatically(subExpression, scope));
  if (
    node.type === 'ConditionalExpression' &&
    (concatenates(node.test) ||
      concatenates(node.consequent) ||
      concatenates(node.alternate))
  ) {
    throw textShapeError(
      node,
      'AOT: a ternary in text cannot concatenate inside its test or a branch',
      'each branch must be a single value — a literal, a state, or a number. Build the ' +
        "joined string first (a string useState set from a handler), or split it: {on ? 'a' : " +
        "'b'}{on ? s : ''}.",
    );
  }

  if (
    node.type === 'LogicalExpression' &&
    (concatenates(node.left) || concatenates(node.right))
  ) {
    throw textShapeError(
      node,
      `AOT: "${node.operator}" in text cannot concatenate inside an operand`,
      "write it with plain values — {ok ? 'n=' : ''}{ok ? n : ''} — or build the joined " +
        'string first in a string useState.',
    );
  }

  // Anything else is one runtime value.
  const value = lowerExprWide(node, environment);

  // `&&`/`||` collapse to 0/1 and a ternary to one slot, so text matches JS only when operands agree in kind.
  if (
    node.type === 'LogicalExpression' &&
    node.operator !== '??' &&
    shapeOf(value) !== 'bool'
  ) {
    throw textShapeError(
      node,
      `AOT: "${node.operator}" in text evaluates to one of its operands, not to true/false`,
      `\`a ${node.operator} b\` is a or b unless both sides are already booleans — the ` +
        `package only has 0/1. Write the branch out instead: {cond ? 'yes' : ''}.`,
    );
  }

  const narrowing =
    node.type === 'ConditionalExpression'
      ? narrowOn(node.test, environment)
      : null;
  if (
    node.type === 'ConditionalExpression' &&
    (shapeOf(
      lowerExprWide(
        node.consequent,
        narrowed(environment, narrowing!.whenTrue),
      ),
    ) ===
      'bool') !==
      (shapeOf(
        lowerExprWide(
          node.alternate,
          narrowed(environment, narrowing!.whenFalse),
        ),
      ) ===
        'bool')
  ) {
    throw textShapeError(
      node,
      'AOT: a ternary in text mixes a boolean branch with a non-boolean one',
      'JS renders those differently (`cond ? true : 5` is "true" or "5") but they share one ' +
        'slot here. Make both branches the same kind.',
    );
  }

  // A list item's field that isn't there prints as undefined does, and a state that holds null as null does.
  const nullable = nullableReadOf(node, environment);
  if (isOperand && nullable && nullable.presence.nullish.size > 1) {
    throw textShapeError(
      node,
      `AOT: "${nullable.name}" is set to both null and undefined, which print differently`,
      `print a value for both, ${nullable.name} ?? '', or test it with == null first.`,
    );
  }
  const missing = nullable
    ? {
        missing: !isOperand
          ? ''
          : nullable.chained || !nullable.presence.nullish.has('null')
            ? 'undefined'
            : 'null',
        present: stateRead(nullable.presence.state, nullable.latest),
      }
    : itemReadOf(value)
      ? {missing: isOperand ? 'undefined' : ''}
      : node.type === 'ConditionalExpression'
        ? (nullableChoiceOf(node, environment, isOperand) ?? {})
        : {};

  // A boolean prints nothing as a child, "true"/"false" as an operand; isString stays false so `on + n` adds.
  if (shapeOf(value) === 'bool') {
    return isOperand
      ? {isString: false, parts: [{kind: 'booleanWord', value, ...missing}]}
      : {isString: false, parts: [{kind: 'literal', text: ''}]};
  }

  // A string that can be null isn't surely one, so `+` beside a number adds, as JS would, and is refused.
  return {
    isString: shapeOf(value) === 'string' && !nullable,
    parts: [{kind: 'value', value, ...missing}],
  };
}

/**
 * `x ?? fallback` in text, where x is a state that can hold null and the fallback is a constant: x's part, printing
 * the fallback while x holds no value, so the two may be of different kinds.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read.
 * @param isOperand  It is an operand of `+`.
 *
 * @returns The parts, or null when it is no such expression.
 */
function nullableFallback(
  node: t.LogicalExpression,
  environment: Env,
  scope: Scope,
  isOperand: boolean,
): TextParts | null {
  if (!nullableReadOf(node.left, environment)) return null;
  let fallback: unknown;
  try {
    fallback = evalStatic(node.right, scope, 'strict');
  } catch (error) {
    rethrowFoldLimit(error);
    return null;
  }
  if (!['string', 'number', 'boolean'].includes(typeof fallback)) return null;
  const missingText = isOperand ? String(fallback) : jsxChildText(fallback);
  // Its missing text is the fallback's, so it is lowered as a child, which prints nothing for null.
  const left = lowerTextParts(node.left, environment, scope);
  const [part] = left.parts;
  if (part?.kind === 'literal' && left.parts.length === 1 && !part.text) {
    // A boolean: nothing as a child, its word as an operand, and the fallback while it is missing.
    const text = (value: string): t.StringLiteral => ({
      type: 'StringLiteral',
      value,
      loc: node.loc,
      start: node.start,
      end: node.end,
      leadingComments: null,
      innerComments: null,
      trailingComments: null,
    });
    const shown: t.Expression = isOperand
      ? ({
          ...node,
          type: 'ConditionalExpression',
          test: node.left,
          consequent: text('true'),
          alternate: text('false'),
        } as unknown as t.ConditionalExpression)
      : text('');
    const choice = {
      ...node,
      type: 'ConditionalExpression',
      test: {
        ...node,
        type: 'BinaryExpression',
        operator: '!=',
        left: node.left,
        right: {...text(''), type: 'NullLiteral'},
      },
      consequent: shown,
      alternate: text(missingText),
    } as unknown as t.ConditionalExpression;
    return {
      ...lowerTextParts(choice, environment, scope, isOperand),
      isString: false,
    };
  }
  if (left.parts.length !== 1 || part.kind === 'literal' || !part.present) {
    return null;
  }
  // A string only when both sides are, so a `+` joins it only beside another string.
  return {
    isString:
      part.kind === 'value' &&
      shapeOf(part.value) === 'string' &&
      typeof fallback === 'string',
    parts: [
      {
        ...part,
        missing: missingText,
      },
    ],
  };
}

/** Whether a string helper changes a piece's case. */
const changesCase = (edit: IrTextEdit): boolean =>
  edit.kind === 'upper' || edit.kind === 'lower';

/**
 * Settles a text's parts once its values are typed: a whole number has no letters for toUpperCase or toLowerCase
 * to change, so it is printed as it is.
 *
 * @param parts  The parts.
 *
 * @returns The parts.
 */
function typedParts(parts: IrTextPart[]): IrTextPart[] {
  const cased = parts.filter(
    part =>
      part.kind === 'value' && part.edits?.some(edit => changesCase(edit)),
  ) as IrTextValue[];
  if (cased.length) {
    whenTyped(() => {
      for (const part of cased) {
        const {kind} = part.value.type;
        if (kind !== 'int' && kind !== 'int64') continue;
        const edits = part.edits!.filter(edit => !changesCase(edit));
        if (edits.length) {
          part.edits = edits;
        } else {
          delete part.edits;
        }
      }
    });
  }

  return parts;
}

/**
 * Lowers `console.log`'s arguments to the line it prints: each as a string `+` prints it, a space between them.
 *
 * @param callArguments  The call's arguments.
 * @param environment  The expression environment.
 *
 * @returns The line.
 */
export function lowerLogText(
  callArguments: t.CallExpression['arguments'],
  environment: Env,
): IrText {
  const scope = foldScope(environment, environment.constants ?? {});
  const parts: IrTextPart[] = [];
  callArguments.forEach((argument, index) => {
    if (argument.type === 'SpreadElement') {
      throw textShapeError(
        argument,
        'AOT: console.* cannot take a spread',
        'pass each value itself: console.log(a, b).',
      );
    }
    // An object or a list that folds would print as `+` prints it, "[object Object]".
    let folded: unknown;
    try {
      folded = evalStatic(argument, scope, 'strict');
    } catch {
      /* not a compile-time constant */
    }
    if (folded !== null && typeof folded === 'object') {
      throw textShapeError(
        argument,
        'AOT: console.* cannot print an object or a list',
        'print its fields or items: console.log(point.x, point.y).',
      );
    }
    if (index > 0) parts.push({kind: 'literal', text: ' '});
    parts.push(...lowerTextParts(argument, environment, scope, true).parts);
  });
  return {parts: typedParts(parts)};
}

/**
 * Lowers an expression to text for a char-buffer destination (a <Text> body, a string state slot, a
 * <TextInput value>). A string-building `+` chain becomes its parts in order; anything else is one value.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param scope  The constants a fold may read; by default the env's.
 *
 * @returns The text.
 */
export function lowerText(
  node: t.Node,
  environment: Env,
  scope: Scope = environment.constants ?? {},
): IrText {
  return {
    parts: typedParts(
      lowerTextParts(node, environment, foldScope(environment, scope)).parts,
    ),
  };
}
