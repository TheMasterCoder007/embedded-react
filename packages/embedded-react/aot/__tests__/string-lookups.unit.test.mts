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
import {parse} from '@babel/parser';
import {compilePackage} from '../compile.mts';
import {heldStringsOf} from '../compiler/string-lookups.mts';
import type * as t from '@babel/types';

// A constant object read by a string state: the strings a state can hold, every place the key can come from, every
// closer name that can hide it, and every place the read can be. What each shows is checked in both flows by the
// enums frames.

const TSX = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useReducer, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n" +
  "enum Mode { Heat = 'heat', Cool = 'cool', Off = 'off' }\n" +
  "const LABELS = {[Mode.Heat]: 'Heating', [Mode.Cool]: 'Cooling', [Mode.Off]: 'Off'};\n" +
  "const COLORS = {heat: '#e05030', cool: '#3090e0', off: '#808080'};\n" +
  'const WIDTHS = {heat: 160, cool: 100, off: 40};\n' +
  "const STYLES = {heat: {color: '#ffd040'}, cool: {color: '#a0e0ff'}, off: {color: '#c0c0c0'}};\n";

/** The message a compile fails with, or null when it passes. */
const failure = (source: string): string | null => {
  try {
    compilePackage(source, 'app', TSX);
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('the strings a state holds', () => {
  /**
   * The strings `mode` holds in a component whose handler is `press`.
   *
   * @param press  The handler's body.
   * @param before  Module code before the component.
   *
   * @returns The strings, or null.
   */
  const heldIn = (press: string, before = ''): string[] | null => {
    const program = parse(
      before +
        'function App() {\n' +
        "  const [mode, setMode] = useState('heat');\n" +
        "  const [other, setOther] = useState('x');\n" +
        `  const press = (flag) => { ${press} };\n` +
        '}\n',
      {sourceType: 'module', plugins: ['jsx', 'typescript']},
    ).program;
    const component = program.body.at(-1) as t.FunctionDeclaration;
    const declarator = (component.body.body[0] as t.VariableDeclaration)
      .declarations[0];
    const scope = {
      Mode: {Heat: 'heat', Cool: 'cool', Off: 'off'},
      NEXT: 'off',
      LIST: ['cool'],
    };
    return heldStringsOf(
      'mode',
      'heat',
      component.body,
      'setMode',
      (declarator.id as t.ArrayPattern).elements[1],
      scope,
    );
  };

  // Each way a value is written, as it is and under each closer name that hides one of its names.
  const WRITES: [string, string, string[] | null][] = [
    ['a literal', "setMode('cool');", ['heat', 'cool']],
    ['an enum member', 'setMode(Mode.Off);', ['heat', 'off']],
    ['a module const', 'setMode(NEXT);', ['heat', 'off']],
    ['a choice', "setMode(flag ? 'cool' : Mode.Off);", ['heat', 'cool', 'off']],
    ['its own value', 'setMode(mode);', ['heat']],
    [
      'an updater',
      "setMode(m => (m === 'heat' ? 'cool' : m));",
      ['heat', 'cool'],
    ],
    [
      'an updater with a body',
      "setMode(function (m) { if (m === 'off') return 'heat'; return m; });",
      ['heat'],
    ],
    ['another state', 'setMode(other);', null],
    ['text built from a state', 'setMode(`m${other}`);', null],
    ['a local', 'const next = other; setMode(next);', null],
    [
      'an updater keeping a copy',
      'setMode(m => { const k = other; return k; });',
      null,
    ],
    ['no value', 'setMode();', null],
    ['a spread', 'setMode(...LIST);', null],
    ['the setter passed on', 'const pick = setMode; pick(other);', null],
    ['the setter in an object', '({pick: setMode});', null],
    ['the setter as a shorthand', '({setMode});', null],
  ];
  const HIDES: [
    string,
    (write: string) => string,
    'kept' | 'ignored' | 'open',
  ][] = [
    ['nothing', write => write, 'kept'],
    [
      'the setter, by a local function',
      write => `const setMode = (value) => value; ${write}`,
      'ignored',
    ],
    [
      'the setter, by a parameter',
      write => `[1].forEach(setMode => { ${write} });`,
      'ignored',
    ],
    [
      'the setter, by a caught error',
      write => `try { flag(); } catch (setMode) { ${write} }`,
      'ignored',
    ],
    [
      'the state, by a block const',
      write => `{ const mode = other; ${write} }`,
      'open',
    ],
    [
      'a module const, by a loop variable',
      write => `for (const NEXT of [other]) { ${write} }`,
      'open',
    ],
    [
      'the enum, by a parameter',
      write => `[other].forEach(Mode => { ${write} });`,
      'open',
    ],
  ];
  const READS_STATE = (write: string) => /\bmode\b/.test(write);
  const READS_NEXT = (write: string) => /\bNEXT\b/.test(write);
  const READS_MODE_ENUM = (write: string) => /\bMode\./.test(write);
  const cases = HIDES.flatMap(([hide, wrap, outcome]) =>
    WRITES.map(([write, press, held]) => {
      let expected = held;
      if (outcome === 'ignored') expected = ['heat'];
      if (outcome === 'open') {
        const reads = hide.startsWith('the state')
          ? READS_STATE(press)
          : hide.startsWith('a module const')
            ? READS_NEXT(press)
            : READS_MODE_ENUM(press);
        if (reads && held) expected = null;
      }
      return [`${write}, hiding ${hide}`, wrap(press), expected] as const;
    }),
  );

  it.each(cases)('%s', (_name, press, expected) => {
    expect(heldIn(press)).toEqual(expected);
  });

  it('holds what a reducer returns, and its own state', () => {
    const program = parse(
      "function reduce(state, action) { if (action === 1) return 'cool'; return action === 2 ? Mode.Off : state; }",
      {sourceType: 'module'},
    ).program;
    expect(
      heldStringsOf(
        'mode',
        'heat',
        program,
        'dispatch',
        null,
        {Mode: {Off: 'off'}},
        program.body[0],
      ),
    ).toEqual(['heat', 'cool', 'off']);
  });

  it('is none for a number', () => {
    expect(
      heldStringsOf(
        'n',
        0,
        {type: 'Program', body: []} as never,
        'setN',
        null,
        {},
      ),
    ).toBeNull();
  });
});

describe('a constant object read by a string state', () => {
  // Where the key comes from: the code before the component that reads it, how the App declares it and writes it, and
  // its name where it is read.
  const SOURCES: [string, string, string, string, string][] = [
    [
      'a state',
      '',
      'const [mode, setMode] = useState<Mode>(Mode.Heat);',
      'setMode(Mode.Cool)',
      'mode',
    ],
    [
      'a render const',
      '',
      'const [mode, setMode] = useState<Mode>(Mode.Heat); const key = mode;',
      'setMode(Mode.Off)',
      'key',
    ],
    [
      'a reducer',
      "function reduce(state: string, action: number) { return action ? 'cool' : 'off'; }\n",
      "const [mode, dispatch] = useReducer(reduce, 'heat');",
      'dispatch(1)',
      'mode',
    ],
    [
      'a custom hook',
      "function useMode() { const [mode, setMode] = useState('heat'); return {mode, cool: () => setMode('cool')}; }\n",
      'const {mode, cool} = useMode();',
      'cool()',
      'mode',
    ],
    [
      'a class field',
      'class Thermo { mode: Mode = Mode.Heat; next() { this.mode = this.mode === Mode.Heat ? Mode.Cool : Mode.Heat; } }\n' +
        'const thermo = new Thermo();\n',
      '',
      'thermo.next()',
      'thermo.mode',
    ],
  ];
  // How the read reaches it: in the App, through one child, through two.
  const REACHES: [string, (use: string, key: string) => [string, string]][] = [
    ['in the App', (use, key) => ['', use.replaceAll('KEY', key)]],
    [
      'through a child',
      (use, key) => [
        `function Child({k}: {k: Mode}) { const [saved, setSaved] = useState(0); return <View>${use.replaceAll('KEY', 'k')}</View>; }\n`,
        `<Child k={${key}} />`,
      ],
    ],
    [
      'through two children',
      (use, key) => [
        `function Inner({k}: {k: Mode}) { const [saved, setSaved] = useState(0); return <View>${use.replaceAll('KEY', 'k')}</View>; }\n` +
          'function Outer({m}: {m: Mode}) { return <Inner k={m} />; }\n',
        `<Outer m={${key}} />`,
      ],
    ],
  ];
  // Every place the read can be.
  const USES: [string, string][] = [
    ['text', '<Text>{LABELS[KEY]}</Text>'],
    ['a template', '<Text>{`mode ${LABELS[KEY]}`}</Text>'],
    ['text added to', "<Text>{'mode ' + LABELS[KEY]}</Text>"],
    ['a colour', '<View style={{backgroundColor: COLORS[KEY], height: 4}} />'],
    ['a text colour', '<Text style={{color: COLORS[KEY]}}>c</Text>'],
    ['a width', '<View style={{width: WIDTHS[KEY], height: 4}} />'],
    ['a style', '<Text style={STYLES[KEY]}>s</Text>'],
    ['a style in a list', '<Text style={[{height: 12}, STYLES[KEY]]}>s</Text>'],
    ['a field of a style', '<Text style={{color: STYLES[KEY].color}}>s</Text>'],
    ['a test', "<Text>{WIDTHS[KEY] > 50 ? 'wide' : 'narrow'}</Text>"],
    ['arithmetic', '<Text>{WIDTHS[KEY] / 2}</Text>'],
    [
      'a handler',
      '<Pressable onPress={() => setSaved(WIDTHS[KEY])}><Text>{saved}</Text></Pressable>',
    ],
  ];

  /**
   * An app that declares its key, writes it with a press, and shows `shown`.
   *
   * @param before  Code before the component.
   * @param declare  The App's declarations.
   * @param press  The press's body.
   * @param shown  What the App shows.
   *
   * @returns The app.
   */
  const app = (before: string, declare: string, press: string, shown: string) =>
    HEAD +
    before +
    'export function App() {\n' +
    `  ${declare}\n` +
    '  const [saved, setSaved] = useState(0);\n' +
    `  return <View><Pressable onPress={() => { ${press}; }}><Text>p</Text></Pressable>` +
    `${shown}</View>;\n}\n`;

  const cases = SOURCES.flatMap(([source, before, declare, press, key]) =>
    REACHES.flatMap(([reach, place]) =>
      USES.map(([use, read]) => {
        const [child, shown] = place(read, key);
        return [
          `${use} ${reach}, from ${source}`,
          app(before + child, declare, press, shown),
        ];
      }),
    ),
  );

  it.each(cases)('compiles %s', (_name, source) => {
    expect(failure(source)).toBeNull();
  });

  // A closer name that hides the state: one that folds reads the constant, one that can hold anything is refused.
  const HIDDEN: [string, string, string | null][] = [
    [
      'a map over constants',
      "{['heat', 'off'].map(mode => <Text key={mode}>{LABELS[mode]}</Text>)}",
      null,
    ],
    ['a child given a constant', '<Child mode="off" />', null],
    [
      'a child given a state that can hold anything',
      '<Child mode={other} />',
      "LABELS is read by a string the compiler can't narrow to its keys",
    ],
    [
      'a handler const',
      '<Pressable onPress={() => { const mode = other; setSaved(WIDTHS[mode]); }}><Text>{saved}</Text></Pressable>',
      "WIDTHS is read by a string the compiler can't narrow to its keys",
    ],
  ];

  it.each(HIDDEN)('reads the state hidden by %s', (_name, shown, message) => {
    const result = failure(
      app(
        'function Child({mode}: {mode: string}) { return <Text>{LABELS[mode]}</Text>; }\n',
        "const [mode, setMode] = useState('heat'); const [other, setOther] = useState('heat');",
        "setMode('cool'); setOther(`x${saved}`)",
        `<Text>{LABELS[mode]}</Text>${shown}`,
      ),
    );
    if (message === null) {
      expect(result).toBeNull();
    } else {
      expect(result).toContain(message);
    }
  });

  it('refuses a state that can hold a string the object has no key for', () => {
    expect(
      failure(
        app(
          '',
          "const [mode, setMode] = useState('heat');",
          "setMode('fan')",
          '<Text>{LABELS[mode]}</Text>',
        ),
      ),
    ).toContain('state "mode" can hold "fan", which LABELS has no key for');
  });

  it('refuses a field set from a method argument', () => {
    const message = failure(
      app(
        "class Thermo { mode = 'heat'; set(value: string) { this.mode = value; } }\n" +
          'const thermo = new Thermo();\n',
        "const [typed, setTyped] = useState('cool');",
        'thermo.set(typed)',
        '<Text>{LABELS[thermo.mode]}</Text>',
      ),
    );
    expect(message).toContain(
      "LABELS is read by a string the compiler can't narrow to its keys",
    );
    expect(message).toContain(
      'set field "thermo.mode" only to constants that are keys of LABELS',
    );
  });

  it('refuses a state set from another', () => {
    const message = failure(
      app(
        '',
        "const [mode, setMode] = useState('heat'); const [typed, setTyped] = useState('');",
        'setMode(typed)',
        '<Text>{LABELS[mode]}</Text>',
      ),
    );
    expect(message).toContain(
      `set "mode" only to constants that are keys of LABELS, and don't pass its setter on`,
    );
  });

  it('compiles to the same package as the choice written out', () => {
    const declare = "const [mode, setMode] = useState('heat');";
    const press = "setMode(mode === 'heat' ? 'cool' : 'heat')";
    const lookup = compilePackage(
      app('', declare, press, '<Text>{LABELS[mode]}</Text>'),
      'app',
      TSX,
    );
    const choice = compilePackage(
      app(
        '',
        declare,
        press,
        "<Text>{mode === 'heat' ? LABELS['heat'] : LABELS['cool']}</Text>",
      ),
      'app',
      TSX,
    );
    expect(Buffer.from(lookup.program)).toEqual(Buffer.from(choice.program));
  });
});
