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

import {describe, it, expect} from 'vitest';
import {compilePackage} from '../compile.mts';
import {lowerApp} from '../compiler/lower.mts';
import {resolveOptions} from '../compiler/options.mts';

// A const a component works out from state or props in render, behind each closer binding of its name, used each way
// a value is: the closest binding always decides.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useMemo, useState} from 'react';\n" +
  "import {Pressable, Text, TextInput, View} from 'embedded-react';\n";

interface Source {
  /** The const, worked out from `from`. */
  declare: (from: string) => string;
  /** A test on it. */
  test: string;
  /** How text shows it. */
  shown: string;
  /** A constant of the same kind, for a closer binding. */
  other: string;
  /** It is in a child, worked out from a prop the App gives the state. */
  inChild?: boolean;
}

const SOURCES: Record<string, Source> = {
  number: {
    declare: from => `const v = ${from} * 2;`,
    test: 'v > 4',
    shown: 'v',
    other: '7',
  },
  boolean: {
    declare: from => `const v = ${from} > 3;`,
    test: 'v',
    shown: 'String(v)',
    other: 'true',
  },
  'picked string': {
    declare: from => `const v = ${from} > 3 ? 'high' : 'low';`,
    test: "v === 'high'",
    shown: 'v',
    other: "'high'",
  },
  'built text': {
    declare: from => `const v = 'n=' + ${from};`,
    test: "v === 'n=1'",
    shown: 'v',
    other: "'n=1'",
  },
  'built text through a name': {
    declare: from => `const base = 'n=' + ${from};\n  const v = base;`,
    test: "v === 'n=1'",
    shown: 'v',
    other: "'n=1'",
  },
  chained: {
    declare: from => `const base = ${from} + 1;\n  const v = base * 2;`,
    test: 'v > 4',
    shown: 'v',
    other: '7',
  },
  'from a prop': {
    declare: from => `const v = ${from} * 2;`,
    test: 'v > 4',
    shown: 'v',
    other: '7',
    inChild: true,
  },
};

type Closer =
  | 'none'
  | 'module const'
  | 'list row'
  | 'handler const'
  | 'child reads the module const'
  | 'child prop';
const CLOSERS: Closer[] = [
  'none',
  'module const',
  'list row',
  'handler const',
  'child reads the module const',
  'child prop',
];

type Use = 'text' | 'style' | 'and' | 'handler' | 'effect';
const USES: Use[] = ['text', 'style', 'and', 'handler', 'effect'];

/** The app for one case, or null when the use doesn't apply to the closer binding. */
function appFor(source: Source, closer: Closer, use: Use): string | null {
  if (closer === 'list row' && use === 'effect') return null;
  if (closer === 'handler const' && use !== 'handler') return null;

  const handlerConst =
    closer === 'handler const' ? `const v = ${source.other}; ` : '';
  const useJsx: Record<Use, string> = {
    text: `<Text>{${source.shown}}</Text>`,
    style: `<View style={{opacity: ${source.test} ? 1 : 0.5}} />`,
    and: `{${source.test} && <Text>big</Text>}`,
    handler:
      `<Pressable onPress={() => { ${handlerConst}if (${source.test}) { setOut(out + 1); } }}>` +
      '<Text>x</Text></Pressable>',
    effect: '',
  };
  const effect =
    use === 'effect'
      ? `useEffect(() => { if (${source.test}) { setOut(1); } }, [v]);`
      : '';
  const jsx =
    closer === 'list row'
      ? `{[${source.other}].map(v => <View key="r">${useJsx[use]}</View>)}`
      : useJsx[use];

  const moduleConst =
    closer === 'module const' || closer === 'child reads the module const'
      ? `const v = ${source.other};\n`
      : '';
  const inChild =
    closer === 'child reads the module const' || closer === 'child prop';
  const inner = inChild
    ? `function Inner(${closer === 'child prop' ? '{v}: any' : ''}) {\n` +
      `  const [out, setOut] = useState(0);\n  ${effect}\n` +
      `  return <View>${jsx}</View>;\n}\n`
    : '';
  const hostUse = inChild
    ? `<Inner${closer === 'child prop' ? ` v={${source.other}}` : ''} />`
    : jsx;
  const hostEffect = inChild ? '' : effect;

  const host = (from: string) =>
    `  const [out, setOut] = useState(0);\n  ${source.declare(from)}\n  ${hostEffect}\n` +
    `  return <View><Text>{out}</Text>${hostUse}</View>;\n`;
  const app = source.inChild
    ? `function Box({n}: {n: number}) {\n${host('n')}}\n` +
      'export function App() {\n  const [count] = useState(1);\n  return <Box n={count} />;\n}\n'
    : `export function App() {\n  const [count] = useState(1);\n${host('count')}}\n`;
  return `${HEAD}${moduleConst}${inner}${app}`;
}

/** Whether anything the app draws or runs reads the state `count`. */
function readsCount(app: string): boolean {
  const lowered = lowerApp(app, resolveOptions(SCREEN));
  const seen = new WeakSet();
  const json = JSON.stringify(
    [lowered.root, lowered.output.handlers, lowered.output.effectFunctions],
    (_key, value) => {
      if (value && typeof value === 'object') {
        if (seen.has(value)) return undefined;
        seen.add(value);
      }
      return value;
    },
  );
  return json.includes('"slotName":"count"');
}

describe('render constants worked out from state', () => {
  const cases: [string, Closer, Use][] = [];
  for (const name of Object.keys(SOURCES)) {
    for (const closer of CLOSERS) {
      for (const use of USES) {
        if (appFor(SOURCES[name], closer, use)) cases.push([name, closer, use]);
      }
    }
  }

  it.each(cases)('%s, closer %s, used in %s', (name, closer, use) => {
    const source = SOURCES[name];
    const app = appFor(source, closer, use)!;
    const readsTheConst = closer === 'none' || closer === 'module const';
    if (readsTheConst && name.startsWith('built text') && use !== 'text') {
      expect(() => readsCount(app)).toThrow(
        /the const "v" builds text, which can only be shown/,
      );
      return;
    }
    expect(readsCount(app)).toBe(readsTheConst);
  });
});

describe('render constants', () => {
  const appOf = (body: string, jsx: string) =>
    `${HEAD}export function App() {\n  const [count, setCount] = useState(1);\n  const [items] = useState([1, 2]);\n` +
    `  ${body}\n  return <View>${jsx}<Pressable onPress={() => setCount(count + 1)}><Text>+</Text></Pressable></View>;\n}\n`;
  const programOf = (source: string) =>
    compilePackage(source, 'app', {screen: SCREEN.screen}).program;

  it('compile to the same program as their expressions written in place', () => {
    expect(
      programOf(
        appOf(
          "const doubled = count * 2;\n  const label = count > 3 ? 'high' : 'low';\n  const isBig = count > 3;",
          '<Text>{doubled} {label}</Text><View style={{width: isBig ? 40 : 20}} />{isBig && <Text>big</Text>}',
        ),
      ),
    ).toEqual(
      programOf(
        appOf(
          '',
          "<Text>{count * 2} {count > 3 ? 'high' : 'low'}</Text>" +
            '<View style={{width: count > 3 ? 40 : 20}} />{count > 3 && <Text>big</Text>}',
        ),
      ),
    );
  });

  const UNWORKABLE = [
    'items.indexOf(count)',
    'typeof count',
    "items.indexOf(count) + 'x'",
    '`${items.indexOf(count)}`',
  ];

  it('are refused by name where they are read when they cannot be worked out', () => {
    for (const init of UNWORKABLE) {
      expect(() =>
        lowerApp(
          appOf(`const v = ${init};`, '<Text>{v}</Text>'),
          resolveOptions(SCREEN),
        ),
      ).toThrow(/the const "v" can't be worked out as the app runs/);
    }
  });

  it('are refused only when read', () => {
    for (const init of UNWORKABLE) {
      expect(() =>
        lowerApp(
          appOf(`const v = ${init};`, '<Text>{count}</Text>'),
          resolveOptions(SCREEN),
        ),
      ).not.toThrow();
    }
  });

  it('build text where it is shown, and set a string state with it', () => {
    expect(() =>
      lowerApp(
        `${HEAD}export function App() {\n  const [count, setCount] = useState(1);\n  const [last, setLast] = useState('');\n` +
          "  const label = `n=${count}`;\n  const line = label + '!';\n  const same = label;\n" +
          '  return <View><Text>{line} {same} {last}</Text><TextInput value={same} />' +
          '<Pressable onPress={() => setLast(same)}><Text>+</Text></Pressable></View>;\n}\n',
        resolveOptions(SCREEN),
      ),
    ).not.toThrow();
  });
});
