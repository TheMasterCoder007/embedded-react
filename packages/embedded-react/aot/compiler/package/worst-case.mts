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
 * The most instructions one run of each entry point can execute, worked out as the verifier works it out at load:
 * the longest path through the function's branches, a loop its costliest pass times its bound, a call its
 * callee's worst case, and a BUILD the nodes its template creates. So of the branches a test picks between, only
 * the costliest counts. The firmware stops a run that passes its budget, ERB_EVENT_BUDGET.
 *
 * Branches go forward, so one pass over the code keeps the most any path has run on arriving at each branch
 * target still ahead. A function with more targets ahead at once than MAX_JOINS is summed instead: every
 * instruction once for each pass of the loops around it.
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
  /** The most a path had run on reaching the loop. */
  entry: number;
  /** The most one pass has run where a path leaves the loop or the function from inside it. */
  leaving: number;
}

/** The most any path so far has run on arriving at a branch target ahead. */
interface Join {
  target: number;
  cost: number;
  /** The loop the cost is counted from the start of a pass of, or null for the function's start. */
  loop: Loop | null;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The budget of a firmware that sets none: ERB_EVENT_BUDGET's default in erb_runtime.h. */
export const DEFAULT_EVENT_BUDGET = 100000;

/** Where the verifier's count stops: it adds and multiplies in 32 bits, saturating. */
const MAX_INSTRUCTIONS = 0xffffffff;

/** The most branch targets ahead at once: the verifier's ERB_COST_JOINS. */
const MAX_JOINS = 16;

/** The opcodes that branch forward when a test holds, and run on when it doesn't. */
const TESTS: ReadonlySet<number> = new Set(
  ['JT', 'JF', 'JDIRTY'].map(name => OP[name].code),
);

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
    loops.push({
      start,
      end: at,
      bound: operandBx(code[start - 1]) || 1,
      entry: 0,
      leaving: 0,
    });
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
    const inside = (loop: Loop, at: number): boolean =>
      at >= loop.start && at <= loop.end;
    // The innermost loop around an instruction: loops nest, so the one that ends first.
    const loopAt = (at: number): Loop | null =>
      loops.find(loop => inside(loop, at)) ?? null;
    const joins: Join[] = [];
    let tooManyJoins = false;
    // A path that leaves a loop from inside it counts as one of the loop's passes.
    const leave = (loop: Loop | null, target: number, cost: number): void => {
      if (loop && target > loop.end) {
        loop.leaving = Math.max(loop.leaving, cost);
      }
    };
    const arrive = (target: number, cost: number, loop: Loop | null): void => {
      leave(loop, target, cost);
      const join = joins.find(
        each => each.target === target && each.loop === loop,
      );
      if (join) {
        join.cost = Math.max(join.cost, cost);
      } else if (joins.length === MAX_JOINS) {
        tooManyJoins = true;
      } else {
        joins.push({target, cost, loop});
      }
    };
    // Every instruction once for each pass of the loops around it.
    let sum = 0;
    // The most any path has run on reaching the instruction, from the start of the pass of the loop around it.
    let path = 0;
    // Whether any path reaches the instruction: none does after a JMP, RET or TRAP, until a branch arrives.
    let reached = true;
    let worst = 0;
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
      step = saturated(step);
      const times = loops
        .filter(loop => inside(loop, at))
        .reduce((passes, loop) => saturated(passes * loop.bound), 1);
      sum = saturated(sum + saturated(step * times));

      for (let index = joins.length - 1; index >= 0; index--) {
        if (joins[index].target === at) {
          path = reached
            ? Math.max(path, joins[index].cost)
            : joins[index].cost;
          reached = true;
          joins.splice(index, 1);
        }
      }
      // A loop that starts here, the outer one first: a pass is counted from its start.
      for (let index = loops.length - 1; index >= 0; index--) {
        if (loops[index].start === at) {
          loops[index].entry = path;
          loops[index].leaving = 0;
          path = 0;
        }
      }
      const loop = loopAt(at);
      // Code no path reaches costs nothing.
      if (reached) {
        path = saturated(path + step);
        if (opcode === OP.JMP.code || TESTS.has(opcode)) {
          const next = at + OP_WORDS.get(opcode)!;
          arrive(next + ((code[at] >> 16) | 0), path, loop);
          reached = opcode !== OP.JMP.code;
        } else if (opcode === OP.RET.code || opcode === OP.TRAP.code) {
          if (loop) {
            loop.leaving = Math.max(loop.leaving, path);
          } else {
            worst = Math.max(worst, path);
          }
          reached = false;
        }
      }
      if (opcode === OP.LOOP.code && loop?.end === at) {
        // Every pass at its costliest, whether it loops again or leaves.
        const total = saturated(
          loop.entry + saturated(Math.max(path, loop.leaving) * loop.bound),
        );
        const outer =
          loops.find(each => each.end > loop.end && inside(each, at)) ?? null;
        // What left the loop arrives having run no more than the whole loop.
        for (const left of joins.filter(each => each.loop === loop)) {
          joins.splice(joins.indexOf(left), 1);
          arrive(left.target, total, outer);
        }
        if (!reached) {
          // Every pass returned, so the function ends having run the loop.
          if (outer) {
            outer.leaving = Math.max(outer.leaving, total);
          } else {
            worst = Math.max(worst, total);
          }
        }
        path = total;
      }
      if (!reached) {
        path = 0;
      }
    }
    return tooManyJoins ? sum : Math.max(worst, path);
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
