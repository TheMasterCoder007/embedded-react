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
import {resolveOptions} from '../compiler/options.mts';
import {compilePanel} from '../compiler/package/assemble.mts';
import {OP} from '../compiler/package/bytecode.mts';
import {FunctionKind} from '../compiler/package/format.mts';
import type {ProgramFunction} from '../compiler/package/format.mts';

// A large branch's update code is a helper the update calls, and a small one stays in the function around it. What
// the split shows is checked in both flows by the pages frames.

const OPTIONS = resolveOptions({
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
});

/** The firmware's default ERB_MAX_FUNCTION_WORDS. */
const MAX_FUNCTION_WORDS = 16384;

const HEAD =
  "import {useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

/** `count` numbers from 0, as an array literal. */
const numbers = (count: number): string =>
  `[${Array.from({length: count}, (_, index) => index).join(', ')}]`;

/** A page component with `cells` views state colours, and `jsx` after them. */
const page = (cells: number, jsx = ''): string =>
  `const CELLS = ${numbers(cells)};\n` +
  'function Page({count, step}: {count: number; step: number}) {\n' +
  '  return <View>{CELLS.map(cell => <View key={cell} style={{width: 4, height: 4, ' +
  "backgroundColor: (cell + count * step) % 3 === 0 ? '#f00' : '#00f'}} />)}" +
  `${jsx}</View>;\n}\n`;

/** An app that shows one of `pages` pages, with `jsx` after them. */
const appOf = (pages: number, jsx = ''): string => {
  const pick = (index: number): string =>
    index === pages - 1
      ? `<Page count={count} step={${index + 1}} />`
      : `page === ${index} ? <Page count={count} step={${index + 1}} /> : ${pick(index + 1)}`;
  return (
    'export function App() {\n' +
    '  const [page, setPage] = useState(0);\n' +
    '  const [count, setCount] = useState(0);\n' +
    '  const [open, setOpen] = useState(false);\n' +
    `  return <View><Pressable onPress={() => { setPage((page + 1) % ${pages}); setCount(count + 1); ` +
    `setOpen(!open); }}><Text>next</Text></Pressable>{${pick(0)}}${jsx}</View>;\n}\n`
  );
};

/**
 * A program's functions, and the update's place among them.
 *
 * @param source  The app.
 *
 * @returns The functions, the update's index, and the most nodes the panel builds.
 */
function lowered(source: string): {
  functions: ProgramFunction[];
  update: number;
  nodeCount: number;
} {
  const {program} = compilePanel(source, OPTIONS);
  return {
    functions: program.functions,
    update: program.panels[0].updateFunction,
    nodeCount: program.panels[0].nodeCount,
  };
}

/**
 * The functions a function calls.
 *
 * @param programFunction  The function.
 *
 * @returns Each CALL's target, in order.
 */
function callsOf(programFunction: ProgramFunction): number[] {
  const words = new Map(
    Object.values(OP).map(({code, words: length}) => [code, length]),
  );
  const calls: number[] = [];
  const {code} = programFunction;
  for (let at = 0; at < code.length; at += words.get(code[at] & 0xff)!) {
    if ((code[at] & 0xff) === OP.CALL.code) {
      calls.push(code[at] >>> 16);
    }
  }
  return calls;
}

/** The helpers of the update, by what they are. */
const helpersOf = (functions: ProgramFunction[], what: string): number[] =>
  functions.flatMap((programFunction, index) =>
    programFunction.kind === FunctionKind.helper &&
    programFunction.debug.name === what
      ? [index]
      : [],
  );

describe('the update of an app with large pages', () => {
  const {functions, update, nodeCount} = lowered(HEAD + page(120) + appOf(5));
  const pages = helpersOf(functions, 'the update of a branch');

  it('has a helper for each page, which the update calls', () => {
    expect(pages).toHaveLength(5);
    expect(callsOf(functions[update])).toEqual(pages);
    expect(pages.every(helper => helper > update)).toBe(true);
  });

  it('keeps every function within the words one function holds', () => {
    const total = functions.reduce(
      (words, programFunction) => words + programFunction.code.length,
      0,
    );
    expect(total).toBeGreaterThan(MAX_FUNCTION_WORDS);
    for (const programFunction of functions) {
      expect(programFunction.code.length).toBeLessThan(MAX_FUNCTION_WORDS);
    }
    expect(functions[update].code.length).toBeLessThan(600);
  });

  it('needs the nodes of one page, not of all of them', () => {
    expect(nodeCount).toBeLessThan(2 * 120);
  });
});

describe('the update of an app with small branches', () => {
  it('stays one function', () => {
    const {functions} = lowered(
      HEAD + page(3) + appOf(3, '{open && <Text>{count}</Text>}'),
    );
    expect(helpersOf(functions, 'the update of a branch')).toEqual([]);
    expect(helpersOf(functions, 'the destroys in a branch')).toEqual([]);
  });

  it('keeps a small branch in the helper of the large one around it', () => {
    const {functions, update} = lowered(
      HEAD + page(120, '{count % 2 === 1 && <Text>{count}</Text>}') + appOf(2),
    );
    const pages = helpersOf(functions, 'the update of a branch');
    expect(pages).toHaveLength(2);
    expect(callsOf(functions[update])).toEqual(pages);
    pages.forEach(helper => expect(callsOf(functions[helper])).toEqual([]));
  });
});

describe('the update of an app with large branches inside large pages', () => {
  const panel =
    `const MARKS = ${numbers(60)};\n` +
    'function Panel({count}: {count: number}) {\n' +
    '  return <View>{MARKS.map(mark => <View key={mark} style={{width: 4, height: 4, ' +
    "backgroundColor: mark < count ? '#fff' : '#000'}} />)}</View>;\n}\n";
  const {functions, update} = lowered(
    HEAD +
      panel +
      page(120, '{count % 2 === 1 && <Panel count={count} />}') +
      appOf(2),
  );
  const branches = helpersOf(functions, 'the update of a branch');

  it('has a helper for each, called from the helper of its page', () => {
    expect(branches).toHaveLength(4);
    const pages = callsOf(functions[update]);
    expect(pages).toHaveLength(2);
    for (const helper of pages) {
      const inner = callsOf(functions[helper]);
      expect(inner).toHaveLength(1);
      expect(inner[0]).toBeGreaterThan(helper);
      expect(branches).toContain(inner[0]);
    }
  });
});

describe('the update of a page with many conditionals', () => {
  const notes =
    `const NOTES = ${numbers(40)};\n` +
    'function Page({count}: {count: number; step: number}) {\n' +
    '  return <View>{NOTES.map(note => <View key={note}>{count % (note + 2) === 0 && <Text>{note}</Text>}</View>)}</View>;\n}\n';
  const {functions, update} = lowered(HEAD + notes + appOf(2));
  const destroys = helpersOf(functions, 'the destroys in a branch');

  it('checks the conditionals in each page in a helper, before anything is built', () => {
    expect(destroys).toHaveLength(2);
    const calls = callsOf(functions[update]);
    expect(calls.slice(0, 2)).toEqual(destroys);
    expect(calls).toHaveLength(4);
  });

  it('calls only helpers that come after the caller', () => {
    functions.forEach((programFunction, index) =>
      callsOf(programFunction).forEach(callee =>
        expect(callee).toBeGreaterThan(index),
      ),
    );
  });
});

describe('the update of a page with many conditional components that have effects', () => {
  const marks =
    "import {useEffect} from 'react';\n" +
    'function Mark() {\n' +
    '  useEffect(() => {\n' +
    '    const timer = setInterval(() => {}, 1000);\n' +
    '    return () => clearInterval(timer);\n' +
    '  }, []);\n' +
    '  return <View />;\n}\n' +
    `const MARKS = ${numbers(100)};\n` +
    'function Page({count}: {count: number; step: number}) {\n' +
    '  return <View>{MARKS.map(mark => <View key={mark}>{count % (mark + 2) === 0 && <Mark />}</View>)}</View>;\n}\n';
  const {functions, update} = lowered(HEAD + marks + appOf(2));
  const ends = helpersOf(functions, 'the end of a branch');

  it('ends the pages, and what is mounted in them, in a helper', () => {
    expect(ends).toHaveLength(1);
    expect(callsOf(functions[update])[0]).toBe(ends[0]);
    expect(functions[ends[0]].code.length).toBeGreaterThan(512);
  });

  it('calls only helpers that come after the caller', () => {
    functions.forEach((programFunction, index) =>
      callsOf(programFunction).forEach(callee =>
        expect(callee).toBeGreaterThan(index),
      ),
    );
  });
});
