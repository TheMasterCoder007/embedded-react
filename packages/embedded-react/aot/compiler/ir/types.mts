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

import type {SlotKind, RefRecord, ScalarState, SlotValue} from '../types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** Where a 64-bit whole number comes from, which decides how it mixes with other numbers. */
export type Int64Source =
  /** A time: a clock read, or a value computed from one. Only whole-number math keeps it exact. */
  | 'time'
  /**
   * A 64-bit number that is not a time: a constant past the int range, or a slot that only ever holds such
   * numbers. It converts like any other number.
   */
  | 'number'
  /** Whole-number math worked out in 64 bits beside a time, so it cannot overflow. */
  | 'math';

/** What an int slot widened to 64 bits holds: a time, or only 64-bit numbers that are not times. */
export type WideSlot = 'time' | 'number';

/** The slots widened to 64 bits, by name, and the `let` locals widened to a float, which hold 'float'. */
export type SlotWidths = Map<string, WideSlot | 'float'>;

/**
 * What a slot was widened to hold in 64 bits, if it was.
 *
 * @param widths  The widths.
 * @param slot  The slot's name.
 *
 * @returns What it holds, or undefined for a slot not widened to 64 bits.
 */
export function wideSlotOf(
  widths: SlotWidths | null | undefined,
  slot: string,
): WideSlot | undefined {
  const width = widths?.get(slot);
  return width === 'float' ? undefined : width;
}

/** The type of a value in the IR: what JS holds, whatever slot a backend stores it in. */
export type IrType =
  | {kind: 'bool'}
  | {kind: 'int'}
  | {kind: 'float'}
  | {kind: 'string'}
  | {kind: 'int64'; source: Int64Source}
  /** A list row's item, read only through its fields. */
  | {kind: 'struct'}
  /** A node ref's handle. */
  | {kind: 'node'}
  /** A stored callback, or none. */
  | {kind: 'function'};

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

export const BOOL: IrType = {kind: 'bool'};
export const INT: IrType = {kind: 'int'};
export const FLOAT: IrType = {kind: 'float'};
export const STRING: IrType = {kind: 'string'};
export const TIME: IrType = {kind: 'int64', source: 'time'};
export const INT64_NUMBER: IrType = {kind: 'int64', source: 'number'};
export const INT64_MATH: IrType = {kind: 'int64', source: 'math'};
export const STRUCT: IrType = {kind: 'struct'};
export const NODE: IrType = {kind: 'node'};
export const FUNCTION: IrType = {kind: 'function'};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The slot a value of a type is stored in: a boolean in an int, every 64-bit number in an int64. A list row's
 * item has none: it is read through its fields.
 *
 * @param type  The type.
 *
 * @returns The slot's kind, or undefined for a list row's item.
 */
export function slotOf(type: IrType): SlotKind | undefined {
  switch (type.kind) {
    case 'bool':
      return 'int';
    case 'int64':
      return 'i64';
    case 'struct':
      return undefined;
    case 'node':
      return 'node' as SlotKind; // a handle, which no number or text slot holds
    case 'function':
      return 'int';
    default:
      return type.kind;
  }
}

/**
 * The type of a 64-bit number from a source.
 *
 * @param source  Where it comes from.
 *
 * @returns The type.
 */
export const int64Of = (source: Int64Source): IrType =>
  source === 'time' ? TIME : source === 'number' ? INT64_NUMBER : INT64_MATH;

/**
 * The type of a value whose slot is known: a boolean when it holds one, a time when it is a 64-bit slot.
 *
 * @param slot  The slot's kind.
 * @param holdsBoolean  The value is a JS boolean.
 *
 * @returns The type.
 */
export function typeOfSlot(
  slot: SlotKind | undefined,
  holdsBoolean = false,
): IrType {
  if (holdsBoolean) {
    if (slot !== 'int') {
      throw new Error(`AOT internal: a boolean in a "${slot}" slot`);
    }
    return BOOL;
  }

  switch (slot) {
    case 'int':
      return INT;
    case 'float':
      return FLOAT;
    case 'string':
      return STRING;
    case 'i64':
      return TIME;
    case undefined:
      return STRUCT;
  }

  // Only a node ref's handle, cast to a slot, reaches here.
  return NODE;
}

/**
 * The type of a value from its slot, and what the slot records about it.
 *
 * @param value  The lowered value.
 *
 * @returns The type.
 */
export function typeOfSlotValue(value: SlotValue): IrType {
  if (value.isLiteral || value.wide) {
    if (value.slotKind !== 'i64' || (value.isLiteral && value.wide)) {
      throw new Error(
        'AOT internal: a 64-bit source on a value that is not one 64-bit number',
      );
    }
    return value.isLiteral ? INT64_NUMBER : INT64_MATH;
  }

  return typeOfSlot(value.slotKind, value.isBoolean);
}

/**
 * Whether a value is a time: a 64-bit number computed at runtime from a clock.
 *
 * @param type  The value's type.
 *
 * @returns True for a time.
 */
export const isTime = (type: IrType): boolean =>
  type.kind === 'int64' && type.source === 'time';

/**
 * Whether a value is a JS boolean.
 *
 * @param type  The value's type.
 *
 * @returns True for a boolean.
 */
export const isBoolean = (type: IrType): boolean => type.kind === 'bool';

/**
 * Whether a value is a 64-bit number that is not a time (a number past the int range, or whole-number math),
 * which converts to float like any other number.
 *
 * @param type  The value's type.
 *
 * @returns True for such a number.
 */
export const isConvertible64 = (type: IrType): boolean =>
  type.kind === 'int64' && type.source !== 'time';

/**
 * Whether a value is stored in an int: an int, or a boolean.
 *
 * @param type  The value's type.
 *
 * @returns True for an int slot.
 */
export const isIntSlot = (type: IrType): boolean =>
  type.kind === 'int' || type.kind === 'bool';

/**
 * The type of a 64-bit value picked from several (a ternary's branches, the operands of `&&` / `||`): a time
 * when any of them is one, a number when every 64-bit one is, whole-number math otherwise.
 *
 * @param types  The types it is picked from.
 *
 * @returns The picked value's type.
 */
export function int64Join(...types: IrType[]): IrType {
  const sources = types.flatMap(type =>
    type.kind === 'int64' ? [type.source] : [],
  );
  if (sources.includes('time')) return TIME;
  return sources.every(source => source === 'number')
    ? INT64_NUMBER
    : INT64_MATH;
}

/**
 * The type of a 64-bit slot: a time, unless it only ever holds 64-bit numbers that are not times.
 *
 * @param widened  What the slot was widened to hold, if it was.
 *
 * @returns The type of a read of the slot.
 */
const wideSlotType = (widened: WideSlot | undefined): IrType =>
  widened === 'number' ? INT64_NUMBER : TIME;

/**
 * The type of a scalar state's value.
 *
 * @param state  The state.
 *
 * @returns Its type.
 */
export const stateType = (state: ScalarState): IrType =>
  state.slotKind === 'i64'
    ? wideSlotType(state.widened)
    : typeOfSlot(state.slotKind, state.isBoolean);

/**
 * The type of a ref's current value.
 *
 * @param ref  The ref.
 *
 * @returns A node handle for a node ref, the value's type otherwise.
 */
export const refType = (ref: RefRecord): IrType =>
  ref.kind === 'node'
    ? NODE
    : ref.slotKind === 'i64'
      ? wideSlotType(ref.widened)
      : typeOfSlot(ref.slotKind);
