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

import {describe, expect, it} from 'vitest';
import {compilePackage} from '../compile.mts';
import {OP} from '../compiler/package/bytecode.mts';
import {FunctionKind} from '../compiler/package/format.mts';
import {entryRuns, worstCases} from '../compiler/package/worst-case.mts';
import {budgetWarning} from '../size-report.mts';
import type {Program} from '../compiler/package/writer.mts';

// The most instructions a run can execute, worked out as the verifier does, and the build's warning past the budget.

const SCREEN = {screen: {width: 240, height: 320}};

/** An instruction word: the opcode, A, and Bx as 16 bits. */
const word = (name: string, operandA: number, operandBx: number): number =>
  (OP[name].code | (operandA << 8) | ((operandBx & 0xffff) << 16)) >>> 0;

/** A program of functions given as their kind and words, with templates of the node counts given. */
const programOf = (
  functions: [kind: number, code: number[]][],
  templateNodes: number[] = [],
  callbacks: number[][] = [],
): Program =>
  ({
    functions: functions.map(([kind, code], index) => ({
      kind,
      code,
      debug: {name: `function_${index}`, lines: [{offset: 0, line: 7}]},
    })),
    templates: templateNodes.map(count => ({nodes: Array(count).fill({})})),
    callbacks,
  }) as unknown as Program;

const RET = word('RET', 0, 0);

/** An app whose interval handler loops the given number of times. */
const loopingApp = (
  steps: number,
): string => `import {useEffect, useState} from 'react';
import {Text, View} from 'embedded-react';
export function App() {
  const [runs, setRuns] = useState(0);
  useEffect(() => {
    const id = setInterval(() => {
      let total = 0;
      for (let step = 1; step <= ${steps}; step++) {
        total += Math.trunc((step * 7919 + runs) / 13);
        total = total % 1000003;
      }
      setRuns(total);
    }, 500);
    return () => clearInterval(id);
  }, []);
  return (
    <View>
      <Text>runs {runs}</Text>
    </View>
  );
}`;

describe('a worst case', () => {
  it('counts straight code by its instructions', () => {
    const program = programOf([
      [FunctionKind.timer, [word('LOADI', 0, 1), word('LOADI', 1, 2), RET]],
    ]);
    expect(worstCases(program)).toEqual([3]);
  });

  it('counts an instruction once for each pass of the loops around it', () => {
    const program = programOf([
      [
        FunctionKind.timer,
        [
          word('LOOPSET', 0, 1000),
          word('LOOPSET', 1, 1000),
          word('LOADI', 2, 1),
          word('LOOP', 1, -2),
          word('LOOP', 0, -4),
          RET,
        ],
      ],
    ]);
    // Outside both loops 2, in the outer one alone 2 x 1000, in both 2 x 1000 x 1000.
    expect(worstCases(program)).toEqual([2002002]);
  });

  it('adds a callee, the costliest callback of a set and the nodes a template builds', () => {
    const program = programOf(
      [
        [FunctionKind.timer, [word('CALL', 0, 1), RET]],
        [FunctionKind.helper, [word('LOADI', 0, 1), RET]],
        [FunctionKind.effect, [word('CALLI', 0, 0), 0, RET]],
        [
          FunctionKind.callback,
          [word('LOADI', 0, 1), word('LOADI', 0, 2), RET],
        ],
        [FunctionKind.update, [word('BUILD', 0, 0), 0, RET]],
      ],
      [12],
      [[1, 3]],
    );
    expect(worstCases(program)).toEqual([4, 2, 5, 3, 14]);
  });

  it('stops counting where the verifier does', () => {
    const loops = [0, 1, 2].map(counter => word('LOOPSET', counter, 65535));
    const program = programOf([
      [
        FunctionKind.timer,
        [
          ...loops,
          word('LOOP', 2, -1),
          word('LOOP', 1, -3),
          word('LOOP', 0, -5),
          RET,
        ],
      ],
    ]);
    expect(worstCases(program)).toEqual([0xffffffff]);
  });

  // The same programs, with the same counts, as the verifier's test_worst_case_paths.
  it('counts two branches as the longer one', () => {
    const program = programOf([
      [
        FunctionKind.timer,
        [
          word('JF', 0, 4),
          ...Array(3).fill(word('LOADI', 1, 1)),
          word('JMP', 0, 5),
          ...Array(5).fill(word('LOADI', 1, 2)),
          RET,
        ],
      ],
    ]);
    expect(worstCases(program)).toEqual([7]);
  });

  it('counts a loop as its longest pass times its bound', () => {
    const program = programOf([
      [
        FunctionKind.timer,
        [
          word('LOOPSET', 2, 10),
          word('JF', 0, 3),
          word('LOADI', 1, 1),
          word('LOADI', 1, 1),
          word('JMP', 0, 1),
          word('LOADI', 1, 2),
          // Leaves the loop early.
          word('JT', 0, 2),
          word('LOADI', 1, 3),
          word('LOOP', 2, -8),
          RET,
        ],
      ],
    ]);
    // The LOOPSET, ten passes of 7, and the return.
    expect(worstCases(program)).toEqual([72]);
  });

  it('ends a path at its return', () => {
    const program = programOf([
      [
        FunctionKind.timer,
        [
          word('JF', 0, 2),
          word('LOADI', 1, 1),
          RET,
          ...Array(3).fill(word('LOADI', 1, 2)),
          RET,
        ],
      ],
    ]);
    expect(worstCases(program)).toEqual([5]);
  });

  it('counts a loop every pass returns from', () => {
    const program = programOf([
      [
        FunctionKind.timer,
        [
          word('LOOPSET', 2, 10),
          word('LOADI', 1, 1),
          RET,
          word('LOOP', 2, -3),
          RET,
        ],
      ],
    ]);
    expect(worstCases(program)).toEqual([21]);
  });

  it('leaves out code no path reaches, and sums a function with too many branch targets ahead', () => {
    /** Two instructions a jump skips, then `tests` branches that each skip to a target of their own. */
    const codeOf = (tests: number): number[] => [
      word('JMP', 0, 2),
      word('LOADI', 1, 1),
      word('LOADI', 1, 1),
      ...Array(tests).fill(word('JT', 0, tests - 1)),
      ...Array(tests).fill(word('LOADI', 1, 2)),
      RET,
    ];
    const worst = (tests: number): number =>
      worstCases(programOf([[FunctionKind.timer, codeOf(tests)]]))[0];
    expect(worst(16)).toBe(codeOf(16).length - 2);
    expect(worst(17)).toBe(codeOf(17).length);
  });

  it('is listed for the functions the runtime runs by itself', () => {
    const program = programOf([
      [FunctionKind.timer, [word('CALL', 0, 1), RET]],
      [FunctionKind.helper, [RET]],
    ]);
    expect(entryRuns(program)).toEqual([
      {instructions: 3, name: 'function_0', line: 7},
    ]);
  });
});

describe("the build's budget warning", () => {
  it('says nothing of an app whose every run fits', () => {
    expect(
      budgetWarning(compilePackage(loopingApp(100), 'app', SCREEN)),
    ).toEqual([]);
  });

  it('names the handler whose loop can pass the default budget, and where it is', () => {
    const warning = budgetWarning(
      compilePackage(loopingApp(20000), 'app', {
        ...SCREEN,
        filename: 'App.tsx',
      }),
    );
    expect(warning).toHaveLength(3);
    expect(warning[0]).toContain('ERB_EVENT_BUDGET, 100000 by default');
    const [, place, instructions] =
      /^ {2}timer \w+ at (App\.tsx:\d+) can run (\d+) instructions$/.exec(
        warning[1],
      )!;
    expect(place).toBe('App.tsx:7');
    expect(Number(instructions)).toBeGreaterThan(100000);
  });

  it("reads the budget from the firmware's limits when they give one", () => {
    const result = compilePackage(loopingApp(20000), 'app', SCREEN);
    expect(budgetWarning(result, {ERB_EVENT_BUDGET: 1000000})).toEqual([]);
    expect(budgetWarning(result, {ERUI_MAX_NODES: 64})).toHaveLength(3);
    const tight = budgetWarning(
      compilePackage(loopingApp(100), 'app', SCREEN),
      {ERB_EVENT_BUDGET: 500},
    );
    expect(tight[0]).toContain('ERB_EVENT_BUDGET, 500)');
  });

  it("reads only the layout the firmware's screen picks", () => {
    const result = compilePackage(loopingApp(20000), 'app', SCREEN);
    expect(
      budgetWarning(result, {SCREEN_WIDTH: 240, SCREEN_HEIGHT: 320}),
    ).toHaveLength(3);
  });
});
