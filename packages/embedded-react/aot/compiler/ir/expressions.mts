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

import type {IrBootSlot} from './boot.mts';
import type {IrType} from './types.mts';
import type {
  ItemField,
  ListState,
  Local,
  RefRecord,
  ScalarState,
  StoredCallback,
  CallbackSet,
} from '../types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What every expression node knows about its value. */
export interface IrTyped {
  type: IrType;
}

/** A whole-number helper that saturates where plain arithmetic would overflow. */
export type WholeHelper =
  | 'add'
  | 'sub'
  | 'mul'
  | 'neg'
  | 'mod'
  | 'abs'
  | 'min'
  | 'max'
  | 'floordiv'
  | 'ceildiv'
  | 'rounddiv'
  | 'div';

/** A Math function worked out on floats (`mod` is JS's `%` on a float). */
export type FloatMath =
  | 'sin'
  | 'cos'
  | 'tan'
  | 'sqrt'
  | 'abs'
  | 'round'
  | 'floor'
  | 'ceil'
  | 'min'
  | 'max'
  | 'atan2'
  | 'pow'
  | 'mod';

/** A touch field of the handler's event, or the value a <Dial> or <TextInput> hands its callback. */
export type EventField =
  | 'x'
  | 'y'
  | 'dx'
  | 'dy'
  | 'vx'
  | 'vy'
  | 'scrollX'
  | 'scrollY'
  | 'locationX'
  | 'locationY'
  | 'value'
  | 'value_start'
  | 'changed_text';

/** A field of the onLayout rect. */
export type LayoutField = 'x' | 'y' | 'width' | 'height';

/** A field of a PanResponder callback's gestureState. */
export type GestureField =
  | 'dx'
  | 'dy'
  | 'moveX'
  | 'moveY'
  | 'x0'
  | 'y0'
  | 'vx'
  | 'vy'
  | 'numberActiveTouches'
  | 'stateID';

/** A number known at compile time. */
export interface IrNumber extends IrTyped {
  kind: 'number';
  value: number;
}

/** A string known at compile time. */
export interface IrString extends IrTyped {
  kind: 'string';
  value: string;
}

/** A boolean known at compile time. */
export interface IrBoolean extends IrTyped {
  kind: 'boolean';
  value: boolean;
}

/** A read of a scalar useState / useHostValue. */
export interface IrState extends IrTyped {
  kind: 'state';
  state: ScalarState;
  /** An updater's parameter: it reads what the state holds now, not the copy its body keeps. */
  latest?: boolean;
}

/** A read of a value worked out at boot, from the panel size (`screen.width`, or a const derived from it). */
export interface IrBoot extends IrTyped {
  kind: 'boot';
  slot: IrBootSlot;
}

/** A read of a local: a handler `const`, a memo, a dynamic prop, an updater's parameter, or a list row. */
export interface IrLocal extends IrTyped {
  kind: 'local';
  local: Local;
}

/** `ref.current`. */
export interface IrRef extends IrTyped {
  kind: 'ref';
  ref: RefRecord;
}

/** `list.length` on a list state. */
export interface IrListLength extends IrTyped {
  kind: 'listLength';
  list: ListState;
}

/** `item.field` on a list row. */
export interface IrItemField extends IrTyped {
  kind: 'itemField';
  item: Local;
  field: ItemField;
}

/** Whether a list item, or some of its fields, is there: false where JS would read undefined. */
export interface IrItemPresent extends IrTyped {
  kind: 'itemPresent';
  item: Local;
  /** The fields read; none for the item itself, any of several for an object of fields. */
  fields: ItemField[];
}

/** A touch or scroll field of the handler's event (`e.x`, `e.vx`, `e.scrollY` …). */
export interface IrEvent extends IrTyped {
  kind: 'event';
  field: EventField;
}

/** A field of the onLayout rect (`e.layout.width` …). */
export interface IrLayout extends IrTyped {
  kind: 'layout';
  field: LayoutField;
}

/** `Date.now()` or `performance.now()`: the engine clock in 64-bit whole milliseconds. */
export interface IrClock extends IrTyped {
  kind: 'clock';
  clock: 'Date' | 'performance';
}

/** `Math.random()`: a float from 0 up to 1, new each time it is read. */
export interface IrRandom extends IrTyped {
  kind: 'random';
}

/** The Date getters that read one part of a date. */
export type DatePartName =
  | 'getHours'
  | 'getMinutes'
  | 'getSeconds'
  | 'getDay'
  | 'getDate'
  | 'getMonth'
  | 'getFullYear';

/** A getter of a Date: one part of the local date at a time. */
export interface IrDatePart extends IrTyped {
  kind: 'datePart';
  part: DatePartName;
  /** The time in 64-bit whole milliseconds, or an int to widen. */
  time: IrExpr;
}

/** `Math.PI`. */
export interface IrPi extends IrTyped {
  kind: 'pi';
}

/**
 * A field of a PanResponder callback's gestureState. Travel is measured from the grant, which the responder's
 * own state records; the point and velocity are the engine's event payload.
 */
export interface IrGesture extends IrTyped {
  kind: 'gesture';
  field: GestureField;
  /** The prefix of the responder's gesture state (`<prefix>_base_dx` …). */
  statePrefix: string;
  /** The responder's gesture id. */
  stateID: number;
}

/** A 64-bit constant converted to float beside a float, as JS converts any number. */
export interface IrToFloat extends IrTyped {
  kind: 'toFloat';
  operand: IrExpr;
}

/** Unary `-` / `+` on a float, or `!` on any value. */
export interface IrUnary extends IrTyped {
  kind: 'unary';
  operator: '-' | '+' | '!';
  operand: IrExpr;
}

/** A saturating whole-number helper, in 32 or 64 bits. */
export interface IrHelper extends IrTyped {
  kind: 'helper';
  helper: WholeHelper;
  bits: 32 | 64;
  callArguments: IrExpr[];
}

/** Plain arithmetic that cannot overflow: a float `+ - *`, or `%` by a constant that is safe. */
export interface IrArithmetic extends IrTyped {
  kind: 'arithmetic';
  operator: '+' | '-' | '*' | '%';
  left: IrExpr;
  right: IrExpr;
}

/** JS division: always a float. */
export interface IrFloatDivide extends IrTyped {
  kind: 'floatDivide';
  left: IrExpr;
  right: IrExpr;
}

/** A 64-bit remainder by a constant that fits an int, which fits an int itself. */
export interface IrNarrowRemainder extends IrTyped {
  kind: 'narrowRemainder';
  left: IrExpr;
  right: IrExpr;
}

/** A Math function worked out on floats. */
export interface IrFloatMath extends IrTyped {
  kind: 'floatMath';
  mathFunction: FloatMath;
  callArguments: IrExpr[];
}

/** Math.round / floor / ceil / trunc of a value that is already whole: the value itself. */
export interface IrWholeRound extends IrTyped {
  kind: 'wholeRound';
  operand: IrExpr;
}

/** Math.trunc of a float: toward zero, NaN as 0, saturating at the int range. */
export interface IrTrunc extends IrTyped {
  kind: 'trunc';
  operand: IrExpr;
}

/** A float that is already whole (a rounded result) converted to an int, saturating at the int range. */
export interface IrToInt extends IrTyped {
  kind: 'toInt';
  operand: IrExpr;
}

/** A numeric comparison or equality, yielding a boolean. */
export interface IrCompare extends IrTyped {
  kind: 'compare';
  operator: '<' | '>' | '<=' | '>=' | '==' | '!=';
  left: IrExpr;
  right: IrExpr;
}

/** String equality, yielding a boolean. */
export interface IrStringEquals extends IrTyped {
  kind: 'stringEquals';
  operator: '==' | '!=';
  left: IrExpr;
  right: IrExpr;
}

/** Strings' order by UTF-16 code unit: -1, 0 or 1. */
export interface IrStringOrder extends IrTyped {
  kind: 'stringOrder';
  left: IrExpr;
  right: IrExpr;
}

/** `haystack.includes(needle)` on strings, yielding a boolean. */
export interface IrStringIncludes extends IrTyped {
  kind: 'stringIncludes';
  haystack: IrExpr;
  needle: IrExpr;
}

/** A string's `length`, as JS counts it. */
export interface IrStringLength extends IrTyped {
  kind: 'stringLength';
  text: IrExpr;
}

/** `text.startsWith(search)` or `text.endsWith(search)`, yielding a boolean, or `text.indexOf(search)`. */
export interface IrStringSearch extends IrTyped {
  kind: 'stringSearch';
  method: 'startsWith' | 'endsWith' | 'indexOf';
  text: IrExpr;
  search: IrExpr;
}

/** The number a string spells, as `Number`, `parseInt(text, 10)` or `parseFloat` reads it: a float, or NaN. */
export interface IrStringNumber extends IrTyped {
  kind: 'stringNumber';
  reader: 'Number' | 'parseInt' | 'parseFloat';
  text: IrExpr;
}

/** `Number.isNaN(operand)`, yielding a boolean. */
export interface IrIsNaN extends IrTyped {
  kind: 'isNaN';
  operand: IrExpr;
}

/** `&&` / `||` over truth values, yielding their truth. */
export interface IrLogical extends IrTyped {
  kind: 'logical';
  operator: '&&' | '||';
  left: IrExpr;
  right: IrExpr;
}

/** `&&` / `||` over 64-bit values, yielding the operand JS would yield. */
export interface IrPick extends IrTyped {
  kind: 'pick';
  operator: '&&' | '||';
  left: IrExpr;
  right: IrExpr;
}

/** `test ? consequent : alternate`. */
export interface IrConditional extends IrTyped {
  kind: 'conditional';
  test: IrExpr;
  consequent: IrExpr;
  alternate: IrExpr;
}

/** A value a native method takes or returns: an Int, a number, a boolean, an Int64 or a string. */
export type NativeType = 'int' | 'float' | 'bool' | 'int64' | 'string';

/** A record a native method takes or returns: its fields, in order. */
export interface NativeRecord {
  kind: 'record';
  /** The type's name, when the interface's file declares it by one. */
  name?: string;
  fields: {name: string; type: NativeValue}[];
}

/** A value of a native module's interface: one of the types, or a record of them. */
export type NativeValue = NativeType | NativeRecord;

/** A native method the package imports, as the firmware registers it. */
export interface NativeImport {
  /** `module.method`. */
  name: string;
  version: number;
  /**
   * The result, ':', then the parameters, each one of i, f, b, l or s, or a record of them; v as the result means
   * none. A record names its fields in order: {x:i,y:i}.
   */
  signature: string;
  /** The parameters' values one by one, a record's fields in order, as the cells hold them. */
  params: NativeType[];
  result: NativeType | 'void' | 'record';
  /** The result's values one by one, as params lists them: none for void. */
  results: NativeType[];
  /** The optional module it is part of, or null when the firmware must have it. */
  module: number | null;
}

/** A call to a native method, with an argument for each of its parameters. */
export interface IrNativeCall {
  import: NativeImport;
  callArguments: IrExpr[];
}

/** A native method's result. */
export interface IrNative extends IrTyped {
  kind: 'native';
  call: IrNativeCall;
}

/** A stored callback named outright, or no callback: what a store that holds none reads as. */
export interface IrCallbackValue extends IrTyped {
  kind: 'callback';
  callback: StoredCallback | null;
  /** The store it is compared with or put in, which says what no callback is one of. */
  store: CallbackSet;
}

/** A lowered JS expression, before any backend prints it. */
export type IrExpr =
  | IrNumber
  | IrString
  | IrBoolean
  | IrState
  | IrBoot
  | IrLocal
  | IrRef
  | IrListLength
  | IrItemField
  | IrItemPresent
  | IrEvent
  | IrLayout
  | IrClock
  | IrPi
  | IrGesture
  | IrToFloat
  | IrUnary
  | IrHelper
  | IrArithmetic
  | IrFloatDivide
  | IrNarrowRemainder
  | IrFloatMath
  | IrWholeRound
  | IrTrunc
  | IrToInt
  | IrCompare
  | IrStringEquals
  | IrStringOrder
  | IrStringIncludes
  | IrRandom
  | IrDatePart
  | IrStringLength
  | IrStringSearch
  | IrStringNumber
  | IrIsNaN
  | IrLogical
  | IrPick
  | IrConditional
  | IrNative
  | IrCallbackValue;
