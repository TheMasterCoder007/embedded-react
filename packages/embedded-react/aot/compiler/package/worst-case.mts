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
 * The most instructions one run of each entry point can execute, summed as the verifier sums it at load: every
 * instruction once for each pass of the loops around it, a call its callee's worst case, and a BUILD the nodes
 * its template creates. The firmware stops a run that passes its budget, ERB_EVENT_BUDGET.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {OP} from './bytecode.mts';
import {FunctionKind} from './format.mts';
import type {Program, ProgramFunction} from './writer.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** One entry point: a function the runtime runs by itself, for an event, a timer, an effect or an update. */
export interface EntryRun {
  /** The most instructions one run of it can execute, which stops counting at MAX_INSTRUCTIONS. */
  instructions: number;
  /** The function's name in the debug table. */
  name: string;
  /** The line its code starts at, as the compile numbers it; 0 when the function has none. */
  line: number;
}

/** A counted loop: the words of its body, and how many times it runs. */
interface Loop {
  start: number;
  end: number;
  bound: number;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The budget of a firmware that sets none: ERB_EVENT_BUDGET's default in erb_runtime.h. */
export const DEFAULT_EVENT_BUDGET = 100000;

/** Where the verifier's count stops: it adds and multiplies in 32 bits, saturating. */
const MAX_INSTRUCTIONS = 0xffffffff;

/** Each opcode's length in words, by its number. */
const OP_WORDS = new Map(
  Object.values(OP).map(opcode => [opcode.code, opcode.words]),
);

/** The kinds the runtime never runs by itself: a helper is called, and a callback is called through a field. */
const CALLED_KINDS: ReadonlySet<number> = new Set([
  FunctionKind.helper,
  FunctionKind.callback,
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

const opcodeOf = (word: number): number => word & 0xff;
const operandBx = (word: number): number => word >>> 16;
const low16 = (word: number): number => word & 0xffff;
const saturated = (amount: number): number =>
  Math.min(amount, MAX_INSTRUCTIONS);

/**
 * The loops in a function. A LOOP branches back to the word after its LOOPSET, which holds the bound.
 *
 * @param code  The function's words.
 *
 * @returns Each loop.
 */
function loopsOf(code: readonly number[]): Loop[] {
  const loops: Loop[] = [];
  for (let at = 0; at < code.length; at += OP_WORDS.get(opcodeOf(code[at]))!) {
    if (opcodeOf(code[at]) !== OP.LOOP.code) continue;
    const start = at + OP.LOOP.words + ((code[at] >> 16) | 0);
    loops.push({start, end: at, bound: operandBx(code[start - 1]) || 1});
  }
  return loops;
}

/**
 * The most instructions one call of each function can execute.
 *
 * @param program  A layout's program.
 *
 * @returns Each function's worst case, in the functions' order.
 */
export function worstCases(program: Program): number[] {
  const costs: (number | undefined)[] = program.functions.map(() => undefined);
  const costOf = (index: number): number => {
    costs[index] ??= costOfFunction(program.functions[index]);
    return costs[index];
  };
  const costOfFunction = ({code}: ProgramFunction): number => {
    const loops = loopsOf(code);
    let cost = 0;
    for (
      let at = 0;
      at < code.length;
      at += OP_WORDS.get(opcodeOf(code[at]))!
    ) {
      const opcode = opcodeOf(code[at]);
      let step = 1;
      if (opcode === OP.CALL.code) {
        step += costOf(operandBx(code[at]));
      } else if (opcode === OP.CALLI.code) {
        // Whichever callback of the set costs the most.
        step += Math.max(
          0,
          ...program.callbacks[low16(code[at + 1])].map(costOf),
        );
      } else if (opcode === OP.BUILD.code) {
        step += program.templates[low16(code[at + 1])].nodes.length;
      }
      const times = loops
        .filter(loop => at >= loop.start && at <= loop.end)
        .reduce((passes, loop) => saturated(passes * loop.bound), 1);
      cost = saturated(cost + saturated(saturated(step) * times));
    }
    return cost;
  };
  return program.functions.map((_, index) => costOf(index));
}

/**
 * A layout's entry points, each with its worst case.
 *
 * @param program  The layout's program.
 *
 * @returns The entry points, in the functions' order.
 */
export function entryRuns(program: Program): EntryRun[] {
  const costs = worstCases(program);
  return program.functions.flatMap((programFunction, index) =>
    CALLED_KINDS.has(programFunction.kind)
      ? []
      : [
          {
            instructions: costs[index],
            name: programFunction.debug?.name ?? `function ${index}`,
            line: programFunction.debug?.lines[0]?.line ?? 0,
          },
        ],
  );
}
