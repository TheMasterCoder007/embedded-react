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
import {lowerApp} from '../compiler/lower.mts';
import {resolveOptions} from '../compiler/options.mts';
import type {IrStmt} from '../compiler/ir/statements.mts';

// A name a component reads as a function, from each place it can come from, behind each closer binding of the same
// name, used each way a function is: the closest binding always decides.

type Source =
  | 'prop given'
  | 'prop left out'
  | 'context given'
  | 'context left out'
  | 'module function'
  | 'module function passed as a prop';
type Closer =
  | 'none'
  | 'function written in the handler'
  | 'parameter given a function'
  | 'parameter given a value'
  | 'handler constant'
  | 'list row';
type Use = 'call' | 'optional call' | 'test' | 'forward';

const SOURCES: Source[] = [
  'prop given',
  'prop left out',
  'context given',
  'context left out',
  'module function',
  'module function passed as a prop',
];
const CLOSERS: Closer[] = [
  'none',
  'function written in the handler',
  'parameter given a function',
  'parameter given a value',
  'handler constant',
  'list row',
];
const USES: Use[] = ['call', 'optional call', 'test', 'forward'];

const STATEMENTS: Record<Exclude<Use, 'forward'>, string> = {
  call: 'fn();',
  'optional call': 'fn?.();',
  test: 'if (fn) { fn(); }',
};

/** The app for one case, or null when the use doesn't apply to the closer binding. */
function appFor(source: Source, closer: Closer, use: Use): string | null {
  if (use === 'forward' && closer !== 'none' && closer !== 'list row') {
    return null;
  }
  const statement = use === 'forward' ? '' : STATEMENTS[use];
  const takesProp =
    source.startsWith('prop') || source === 'module function passed as a prop';

  let helper = '';
  let handler = statement;
  let jsx = '';
  switch (closer) {
    case 'function written in the handler':
      handler = `const fn = () => mark(); ${statement}`;
      break;
    case 'handler constant':
      handler = `const fn = 0; ${statement}`;
      break;
    case 'parameter given a function':
      helper = `  const run = (fn: any) => { ${statement} };\n`;
      handler = 'run(() => mark());';
      break;
    case 'parameter given a value':
      helper = `  const run = (fn: any) => { ${statement} };\n`;
      handler = 'run(0);';
      break;
    case 'list row':
      jsx =
        use === 'forward'
          ? '{[1, 2].map(fn => <Inner key={fn} onDone={fn} />)}'
          : `{[1, 2].map(fn => <Pressable key={fn} onPress={() => { ${statement} }}><Text>r</Text></Pressable>)}`;
      break;
    case 'none':
      if (use === 'forward') jsx = '<Inner onDone={fn} />';
      break;
  }
  if (!jsx) {
    jsx = `<Pressable onPress={() => { ${handler} }}><Text>c</Text></Pressable>`;
  }

  const moduleCode =
    source === 'module function'
      ? "const fn = () => console.log('module');\n"
      : source === 'module function passed as a prop'
        ? 'const report = () => setDone(done + 1);\n'
        : '';
  const given =
    source === 'prop given'
      ? ' fn={() => setDone(done + 1)}'
      : source === 'module function passed as a prop'
        ? ' fn={report}'
        : '';
  const provided =
    source === 'context given'
      ? '{{fn: () => setDone(done + 1)}}'
      : source === 'context left out'
        ? '{{}}'
        : null;
  const child = `<C${given} mark={() => setDark(dark + 1)} />`;

  return (
    "import {createContext, useContext, useState} from 'react';\n" +
    "import {Pressable, Text, View} from 'embedded-react';\n" +
    moduleCode +
    'const Ctx = createContext<any>({});\n' +
    'function Inner({onDone}: any) { return <Pressable onPress={() => onDone?.()}><Text>i</Text></Pressable>; }\n' +
    `function C(${takesProp ? '{fn, mark}: any' : '{mark}: any'}) {\n` +
    (source.startsWith('context') ? '  const {fn} = useContext(Ctx);\n' : '') +
    `${helper}  return <View>${jsx}</View>;\n}\n` +
    'export function App() {\n' +
    '  const [done, setDone] = useState(0);\n' +
    '  const [dark, setDark] = useState(0);\n' +
    `  return <View>${provided ? `<Ctx.Provider value=${provided}>${child}</Ctx.Provider>` : child}` +
    '<Text>{done}{dark}</Text></View>;\n}\n'
  );
}

const setStates = (statements: IrStmt[]): string[] =>
  statements.flatMap((statement): string[] => {
    switch (statement.kind) {
      case 'setState':
        return [statement.state.name];
      case 'block':
      case 'loop':
        return setStates(statement.body);
      case 'if':
        return [
          ...setStates(statement.consequent),
          ...setStates(statement.alternate ?? []),
        ];
      default:
        return [];
    }
  });

/** The states the app's handlers set, or the refusal. */
function outcome(app: string): {states: string[]} | {refusal: string} {
  try {
    const {output} = lowerApp(
      app,
      resolveOptions({filename: 'App.tsx', screen: {width: 240, height: 320}}),
    );
    const states = output.handlers.flatMap(handler =>
      handler.kind === 'callback' ? setStates(handler.callback.body) : [],
    );
    return {states: [...new Set(states)]};
  } catch (error) {
    return {refusal: (error as Error).message.split('\n')[0]};
  }
}

const cases = SOURCES.flatMap(source =>
  CLOSERS.flatMap(closer =>
    USES.flatMap(use => {
      const app = appFor(source, closer, use);
      return app ? [{source, closer, use, app}] : [];
    }),
  ),
);

describe('a name read as a function', () => {
  it.each(cases)(
    '$source, behind $closer, used as $use',
    ({source, closer, use, app}) => {
      const result = outcome(app);

      // A refusal is the compiler's own, never a crash.
      if ('refusal' in result) {
        expect(result.refusal).toMatch(/^AOT: /);
      }
      const states = 'states' in result ? result.states : [];

      if (
        closer === 'function written in the handler' ||
        closer === 'parameter given a function'
      ) {
        expect(result).toEqual({states: ['dark']});
      } else if (closer !== 'none') {
        expect(states).toEqual([]);
      } else if (
        source === 'prop given' ||
        source === 'context given' ||
        source === 'module function passed as a prop'
      ) {
        expect(result).toEqual({states: ['done']});
      } else {
        expect(states).toEqual([]);
        if ('refusal' in result) expect(use).toBe('call');
      }
    },
  );
});
