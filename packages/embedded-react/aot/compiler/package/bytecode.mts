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
 * Builds one function's bytecode: typed registers, instructions in the forms erb_format.h gives each opcode,
 * and forward branches to labels placed later.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {aotError} from '../diagnostics.mts';
import {OPCODES, ValueType} from './format.mts';
import type {SourcePosition} from '../diagnostics.mts';
import type {ProgramFunction, ProgramLine, ProgramLocal} from './writer.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** The register types the compiler uses. */
export type RegisterType =
  | 'int'
  | 'bool'
  | 'float'
  | 'int64'
  | 'double'
  | 'string'
  | 'enum'
  | 'node'
  | 'animation'
  | 'function';

/** A register: its first cell, and the type it holds for the whole function. */
export interface Register {
  index: number;
  type: RegisterType;
}

/** A place in the code that branches go to, placed after them. */
export interface Label {
  at: number | null;
  /** The branches to it, by the word index of their instruction. */
  branches: number[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** Each opcode by name, with its number and length. */
export const OP: Record<string, {code: number; words: number}> =
  Object.fromEntries(
    OPCODES.map(([name, , words], index) => [name, {code: index + 1, words}]),
  );

/** Register cells a function may have: the function record counts them in a byte. */
const MAX_REGISTERS = 255;

/** The longest branch forward, in words: a branch keeps its offset in a signed 16 bits. */
const MAX_BRANCH_OFFSET = 0x7fff;

/** The most loops in one function: the verifier's ERB_MAX_LOOPS. */
const MAX_LOOPS = 32;

/** The register types that take two cells. */
const WIDE: ReadonlySet<RegisterType> = new Set(['int64', 'double', 'node']);

/** The opcodes that read Bx as a signed 16 bits (ERB_SBX): an immediate, or a branch's offset. */
const SIGNED_BX: ReadonlySet<string> = new Set([
  'LOADI',
  'JMP',
  'JT',
  'JF',
  'JDIRTY',
  'LOOP',
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Classes
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * One function as it is built. Temporaries go back to a pool by type when released, so a long function
 * doesn't run out of registers.
 *
 * @class FunctionBuilder
 */
export class FunctionBuilder {
  private readonly code: number[] = [];
  /** Each cell's type, as the types table holds it. */
  private readonly cellTypes: number[] = [];
  private readonly pool = new Map<RegisterType, number[]>();
  /** Released runs of consecutive registers, by their types, at their first cell. */
  private readonly runs = new Map<string, number[]>();
  /** The types of each run, by its first cell. */
  private readonly runTypes = new Map<number, string>();
  /** Each run's registers, by its first. */
  private readonly runIndices = new Map<number, number[]>();
  /** Registers in use, in the order they were taken, for checkpoints. */
  private readonly taken: Register[] = [];
  /** Where each run of the code starts in the source, for the debug table. */
  private readonly lines: ProgramLine[] = [];
  /** The app's names for values, for the debug file, in the order they were named. */
  private readonly locals: ProgramLocal[] = [];
  /** The named locals not yet ended. */
  private readonly named: ProgramLocal[] = [];
  /** How many loops the function has so far. */
  private loops = 0;

  readonly kind: number;
  private readonly what: string;

  /**
   * @param kind  The function's kind (a FunctionKind or an EREventType).
   * @param what  What the function is, for an error.
   */
  constructor(kind: number, what: string) {
    this.kind = kind;
    this.what = what;
  }

  /** The next instruction's word index. */
  get position(): number {
    return this.code.length;
  }

  /**
   * Marks the code from here on as lowered from a place in the source.
   *
   * @param location  The place, if it has one.
   */
  at(location: SourcePosition | undefined): void {
    if (!location) {
      return;
    }
    // A mark nothing was written after is replaced.
    if (this.lines.at(-1)?.offset === this.position) {
      this.lines.pop();
    }
    const last = this.lines.at(-1);
    if (last?.line !== location.line || last.column !== location.column) {
      this.lines.push({
        offset: this.position,
        line: location.line,
        column: location.column,
      });
    }
  }

  /**
   * A register of a type: a released one when there is one, else a new one.
   *
   * @param type  Its type.
   *
   * @returns The register.
   */
  register(type: RegisterType): Register {
    const reused = this.pool.get(type)?.pop();
    const register = {index: reused ?? this.newRegister(type), type};
    this.taken.push(register);
    return register;
  }

  /**
   * A register of a type that is never released, for the rest of the function. Registers start at zero, so
   * one nothing writes keeps that value.
   *
   * @param type  Its type.
   *
   * @returns The register.
   */
  reserved(type: RegisterType): Register {
    return {index: this.newRegister(type), type};
  }

  /**
   * Registers in consecutive cells, as APPEND reads a row and CALLN its arguments: a released run of the same types
   * when there is one, else new ones. A two-cell register starts on an even cell, so a gap may come before it. A run
   * is released whole, and only ever reused as a run.
   *
   * @param types  Their types.
   *
   * @returns The registers.
   */
  consecutive(types: RegisterType[]): Register[] {
    const key = types.join(' ');
    const reused = this.runs.get(key)?.pop();
    let indices =
      reused === undefined ? undefined : this.runIndices.get(reused);
    if (!indices) {
      indices = types.map(type => this.newRegister(type));
      this.runTypes.set(indices[0], key);
      this.runIndices.set(indices[0], indices);
    }
    const registers = types.map((type, index) => ({
      index: indices[index],
      type,
    }));
    this.taken.push(registers[0]);
    return registers;
  }

  private newRegister(type: RegisterType): number {
    // A two-cell register starts on an even cell.
    if (WIDE.has(type) && this.cellTypes.length % 2) {
      this.cellTypes.push(ValueType.int);
    }
    const index = this.cellTypes.length;
    this.cellTypes.push(ValueType[type]);
    if (WIDE.has(type)) {
      this.cellTypes.push(ValueType.pair);
    }
    if (this.cellTypes.length > MAX_REGISTERS) {
      throw aotError(
        `AOT: ${this.what} needs more than ${MAX_REGISTERS} registers in a package`,
        'split it into smaller pieces.',
      );
    }
    return index;
  }

  /**
   * Names a value from here on, for the debug file. It holds it until its register is released, or until the code
   * that ends its block.
   *
   * @param local  The name and where the value is.
   */
  name(local: Omit<ProgramLocal, 'from' | 'to'>): void {
    const named = {...local, from: this.position, to: -1};
    this.locals.push(named);
    this.named.push(named);
  }

  /** How many named locals are open, for a block to end the ones it names. */
  get namedMark(): number {
    return this.named.length;
  }

  /**
   * Ends the locals named since a mark, here.
   *
   * @param mark  The mark.
   */
  endNamed(mark: number): void {
    for (const local of this.named.splice(mark)) {
      if (local.to < 0) {
        local.to = this.position;
      }
    }
  }

  /**
   * Ends the named locals a register holds, here.
   *
   * @param index  The register.
   */
  endRegister(index: number): void {
    for (const local of this.named) {
      if (local.register === index && local.to < 0) {
        local.to = this.position;
      }
    }
  }

  /** Where the registers taken so far end, for release. */
  checkpoint(): number {
    return this.taken.length;
  }

  /**
   * Releases every register taken since a checkpoint, except those kept.
   *
   * @param checkpoint  The checkpoint.
   * @param keep  Registers still in use.
   */
  release(checkpoint: number, ...keep: Register[]): void {
    const kept = this.taken.splice(checkpoint).filter(register => {
      if (keep.includes(register)) {
        return true;
      }
      this.endRegister(register.index);
      const run = this.runTypes.get(register.index);
      if (run !== undefined) {
        this.runs.set(run, [...(this.runs.get(run) ?? []), register.index]);
        return false;
      }
      const free = this.pool.get(register.type) ?? [];
      free.push(register.index);
      this.pool.set(register.type, free);
      return false;
    });
    this.taken.push(...kept);
  }

  /**
   * An instruction with A, B and C.
   *
   * @param name  The opcode.
   * @param operandA  A.
   * @param operandB  B.
   * @param operandC  C.
   * @param extension  The extension word, for an opcode that has one.
   */
  abc(
    name: string,
    operandA = 0,
    operandB = 0,
    operandC = 0,
    extension?: number,
  ): void {
    this.emit(
      name,
      this.fit(name, 'A', operandA, 0, 0xff) |
        (this.fit(name, 'B', operandB, 0, 0xff) << 8) |
        (this.fit(name, 'C', operandC, 0, 0xff) << 16),
      extension,
    );
  }

  /**
   * An instruction with A and a 16-bit Bx.
   *
   * @param name  The opcode.
   * @param operandA  A.
   * @param operandBx  Bx: an index, or a signed immediate or offset for the opcodes in SIGNED_BX.
   * @param extension  The extension word, for an opcode that has one.
   */
  abx(
    name: string,
    operandA: number,
    operandBx: number,
    extension?: number,
  ): void {
    this.emit(
      name,
      this.fit(name, 'A', operandA, 0, 0xff) |
        ((SIGNED_BX.has(name)
          ? this.fit(name, 'Bx', operandBx, -0x8000, 0x7fff) & 0xffff
          : this.fit(name, 'Bx', operandBx, 0, 0xffff)) <<
          8),
      extension,
    );
  }

  private emit(name: string, operands: number, extension?: number): void {
    const opcode = OP[name];
    const word = (opcode.code | (operands << 8)) >>> 0;
    if (opcode.words === 2) {
      const checked = this.fit(
        name,
        'extension',
        extension ?? 0,
        -0x80000000,
        0xffffffff,
      );
      this.code.push(word, checked >>> 0);
    } else {
      this.code.push(word);
    }
  }

  /**
   * An operand, checked to fit its field: one that doesn't would wrap to another value.
   *
   * @param name  The opcode.
   * @param field  The operand's field.
   * @param value  The operand.
   * @param min  The field's least value.
   * @param max  Its greatest.
   *
   * @returns The operand.
   */
  private fit(
    name: string,
    field: string,
    value: number,
    min: number,
    max: number,
  ): number {
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(
        `AOT internal: ${this.what} has ${name} with ${field} ${value}, outside ${min} to ${max}`,
      );
    }
    return value;
  }

  /** A label to branch to, placed later. */
  label(): Label {
    return {at: null, branches: []};
  }

  /**
   * Places a label here, and points the branches to it here.
   *
   * @param label  The label.
   */
  place(label: Label): void {
    label.at = this.position;
    for (const at of label.branches) {
      const offset = label.at - (at + wordsOf(this.code[at]));
      if (offset > MAX_BRANCH_OFFSET) {
        throw aotError(
          `AOT: ${this.what} has a branch too long for a package`,
          'split it into smaller pieces.',
        );
      }
      this.code[at] = ((this.code[at] & 0xffff) | (offset << 16)) >>> 0;
    }
  }

  /**
   * A forward branch to a label: JMP, or JT / JF on a bool register.
   *
   * @param name  JMP, JT or JF.
   * @param label  Where it goes.
   * @param test  The bool register JT and JF test.
   */
  branch(name: 'JMP' | 'JT' | 'JF', label: Label, test?: Register): void {
    label.branches.push(this.position);
    this.abx(name, test?.index ?? 0, 0);
  }

  /**
   * A counted loop: the body runs `bound` times, the counter going from `bound` down to 1. Only LOOPSET and LOOP
   * may write the counter, so it is a register no release hands out.
   *
   * @param counter  The counter.
   * @param bound  How many times.
   * @param body  Lowers the body.
   */
  loop(counter: Register, bound: number, body: () => void): void {
    if (++this.loops > MAX_LOOPS) {
      throw aotError(
        `AOT: ${this.what} has more than ${MAX_LOOPS} loops`,
        'move some of them into another handler or effect, or combine loops over the same list.',
      );
    }
    this.abx('LOOPSET', counter.index, bound);
    const start = this.position;
    body();
    const offset = start - (this.position + 1);
    if (-offset > MAX_BRANCH_OFFSET + 1) {
      throw aotError(
        `AOT: ${this.what} has a loop too long for a package`,
        'split it into smaller pieces.',
      );
    }
    this.abx('LOOP', counter.index, offset);
  }

  /**
   * A branch to a label when any of a dirty word's bits is set in this update pass.
   *
   * @param word  The dirty word.
   * @param mask  Its bits.
   * @param label  Where it goes.
   */
  branchIfDirty(word: number, mask: number, label: Label): void {
    label.branches.push(this.position);
    this.abx('JDIRTY', word, 0, mask);
  }

  /**
   * The finished function, ending in RET.
   *
   * @param parameters  Parameter cells.
   * @param result  What it returns, for a function that returns a value.
   *
   * @returns The function.
   */
  finish(parameters = 0, result?: Register): ProgramFunction {
    this.abc('RET', result?.index ?? 0);
    this.endNamed(0);
    return {
      kind: this.kind,
      parameters,
      result: result ? ValueType[result.type] : 0,
      types: [...this.cellTypes],
      code: [...this.code],
      debug: {
        name: this.what,
        lines: [...this.lines],
        locals: this.locals.map(local => ({...local})),
      },
    };
  }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An instruction's length, from its first word.
 *
 * @param word  The word.
 *
 * @returns Its length in words.
 */
function wordsOf(word: number): number {
  return OPCODES[(word & 0xff) - 1][2];
}
