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
import {writtenLeaves} from '../compiler/nullable-states.mts';
import {parse} from '@babel/parser';
import type {ScalarState} from '../compiler/types.mts';

// States that start as null: the kind each takes, the slot saying whether it holds a value, and what is refused.
// How they read is checked in both flows by the null-states and null-state-reads frames.

const TSX = {filename: 'App.tsx', screen: {width: 240, height: 320}};
const JSX = {filename: 'App.jsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

/**
 * An app with one state declared as `declaration`, pressed into the values in `presses`, and shown by `shown`.
 *
 * @param declaration  The state's declaration.
 * @param presses  What each button does.
 * @param shown  What the app shows.
 * @param before  What comes before the component.
 *
 * @returns The app.
 */
const appOf = (
  declaration: string,
  presses: string[],
  shown = '<Text>x</Text>',
  before = '',
) =>
  HEAD +
  before +
  'export function App() {\n' +
  `  ${declaration}\n` +
  '  return <View>' +
  presses
    .map(
      press =>
        `<Pressable onPress={() => { ${press} }}><Text>p</Text></Pressable>`,
    )
    .join('') +
  `${shown}</View>;\n}\n`;

/** The app's scalar slots, by name. */
const slotsOf = (source: string, options = TSX) => {
  const slots = new Map<string, ScalarState>();
  for (const state of lowerApp(source, resolveOptions(options)).state) {
    if (state.kind === 'scalar') slots.set(state.name, state);
  }
  return slots;
};

/** The message a compile fails with. */
const failure = (source: string, options = TSX): string => {
  try {
    compilePackage(source, 'app', options);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

describe('a state that starts as null', () => {
  it.each([
    ['number', 'useState<number | null>(null)', 'setX(3)', 'int', false],
    ['string', 'useState<string | null>(null)', "setX('a')", 'string', false],
    ['boolean', 'useState<boolean | null>(null)', 'setX(true)', 'int', true],
    [
      'literal strings',
      "useState<'a' | 'b' | null>(null)",
      "setX('b')",
      'string',
      false,
    ],
    [
      'undefined',
      'useState<number | undefined>(undefined)',
      'setX(3)',
      'int',
      false,
    ],
    [
      'a fraction',
      'useState<number | null>(null)',
      'setX(0.5)',
      'float',
      false,
    ],
  ])(
    'takes its kind from its type: %s',
    (_name, call, press, slotKind, isBoolean) => {
      const slots = slotsOf(
        appOf(`const [x, setX] = ${call};`, [press, 'setX(null)']),
      );
      expect(slots.get('x')).toMatchObject({slotKind, isBoolean});
      expect(slots.get('x?')).toMatchObject({isBoolean: true, initial: 0});
    },
  );

  it('takes its kind from the constants it is set to, with no type', () => {
    const slots = slotsOf(
      appOf(
        'const [x, setX] = useState(null);',
        ['setX(2.5)', 'setX(null)'],
        '<Text>{x}</Text>',
      ),
      JSX,
    );
    expect(slots.get('x')?.slotKind).toBe('float');
    expect(slots.get('x?')?.initial).toBe(0);
  });

  it('takes the type of an object from an interface or a type alias', () => {
    for (const before of [
      'interface User { name: string; age: number; }\n',
      'type User = {name: string; age: number};\n',
    ]) {
      const slots = slotsOf(
        appOf(
          'const [user, setUser] = useState<User | null>(null);',
          ['setUser(null)'],
          "<Text>{user?.name ?? 'none'}</Text>",
          before,
        ),
      );
      expect(slots.get('user.name')?.slotKind).toBe('string');
      expect(slots.get('user.age')?.slotKind).toBe('int');
      expect(slots.get('user?')?.initial).toBe(0);
    }
  });

  it('holds a value from the start when it starts with one and is set to null', () => {
    const slots = slotsOf(
      appOf('const [x, setX] = useState(5);', ['setX(null)']),
    );
    expect(slots.get('x')?.initial).toBe(5);
    expect(slots.get('x?')?.initial).toBe(1);
  });

  it('is a class field that starts as null and is given a value', () => {
    const before =
      'class Store {\n' +
      '  last: string | null = null;\n' +
      "  save() { this.last = this.last === null ? 'saved' : null; }\n" +
      '}\n' +
      'const store = new Store();\n';
    const slots = slotsOf(
      appOf(
        '',
        ['store.save()'],
        "<Text>{store.last ?? 'never'}</Text>",
        before,
      ),
    );
    expect(slots.get('store.last')?.slotKind).toBe('string');
    expect(slots.get('store.last?')?.initial).toBe(0);
  });

  it('is an effect dependency that changes when it gains or loses a value', () => {
    const source = appOf(
      'const [x, setX] = useState<number | null>(null);\n' +
        '  const [seen, setSeen] = useState(0);\n' +
        '  useEffect(() => { setSeen(seen + 1); }, [x]);',
      ['setX(0)', 'setX(null)'],
      '<Text>{seen}</Text>',
    );
    const {dependencyEffects} = lowerApp(source, resolveOptions(TSX)).output;
    expect(dependencyEffects[0].dependencies).toHaveLength(2);
  });
});

describe('a state whose type allows null', () => {
  it('keeps the slot when only a child sets it to null', () => {
    const source =
      HEAD +
      'function Picker({onPick}: {onPick: (id: number | null) => void}) {\n' +
      '  return <Pressable onPress={() => onPick(null)}><Text>-</Text></Pressable>;\n' +
      '}\n' +
      'export function App() {\n' +
      '  const [picked, setPicked] = useState<number | null>(5);\n' +
      "  return <View><Picker onPick={id => setPicked(id)} /><Text>{picked ?? 'none'}</Text></View>;\n" +
      '}\n';
    const slots = slotsOf(source);
    expect(slots.get('picked')?.initial).toBe(5);
    expect(slots.get('picked?')?.initial).toBe(1);
    // Without the type, the child's null is refused by name.
    expect(failure(source.replace('<number | null>', ''))).toContain(
      'AOT: state "picked" is set to null here, but its component never starts or sets it to null',
    );
  });

  it.each([
    'type Maybe = number | null;',
    'type Maybe = (number | null);',
    'type Id = number;\ntype Maybe = Id | null;',
    'type Missing = null;\ntype Maybe = number | Missing;',
  ])('keeps the slot when a type alias allows null: %s', alias => {
    const source =
      HEAD +
      `${alias}\n` +
      'function Picker({onPick}: {onPick: (id: Maybe) => void}) {\n' +
      '  return <Pressable onPress={() => onPick(null)}><Text>-</Text></Pressable>;\n' +
      '}\n' +
      'export function App() {\n' +
      '  const [picked, setPicked] = useState<Maybe>(5);\n' +
      "  return <View><Picker onPick={id => setPicked(id)} /><Text>{picked ?? 'none'}</Text></View>;\n" +
      '}\n';
    const slots = slotsOf(source);
    expect(slots.get('picked')?.initial).toBe(5);
    expect(slots.get('picked?')?.initial).toBe(1);
  });

  it('starts as undefined with no argument', () => {
    const slots = slotsOf(
      appOf('const [x, setX] = useState<number | undefined>();', ['setX(2)']),
    );
    expect(slots.get('x?')?.initial).toBe(0);
  });

  it("takes a reducer's state from the type it returns", () => {
    const before =
      "type Action = {type: 'pick'; id: number} | {type: 'clear'};\n" +
      'function reduce(state: number | null, action: Action): number | null {\n' +
      "  if (action.type === 'pick') return action.id;\n" +
      '  return null;\n' +
      '}\n';
    const slots = slotsOf(
      appOf(
        'const [picked, dispatch] = useReducer(reduce, null);',
        ["dispatch({type: 'pick', id: 4})", "dispatch({type: 'clear'})"],
        "<Text>{picked ?? 'none'}</Text>",
        before,
      ).replace('{useEffect, useState}', '{useEffect, useReducer, useState}'),
    );
    expect(slots.get('picked')?.slotKind).toBe('int');
    expect(slots.get('picked?')?.initial).toBe(0);
  });
});

describe('a write through a name that shadows the setter', () => {
  /** The values a body's calls write through `setX`. */
  const writes = (body: string) =>
    writtenLeaves(parse(body).program, 'setX').map(
      leaf => (leaf as {value?: unknown}).value,
    );

  it.each([
    ['a const in a block', '{ const setX = f; setX(1); }'],
    ['a let in a nested block', 'if (a) { let setX = f; setX(1); }'],
    ['a function declared in a block', '{ function setX(v) {} setX(1); }'],
    ['an arrow parameter', '(setX) => setX(1);'],
    ['a function parameter', 'function g(setX) { setX(1); }'],
    ['a destructured parameter', '({setX}) => setX(1);'],
    ['a parameter with a default', '(setX = f) => setX(1);'],
    ['a rest parameter', '(...[setX]) => setX(1);'],
    ['a for...of variable', 'for (const setX of list) setX(1);'],
    ['a for variable', 'for (let setX = f; ; ) setX(1);'],
    ['a caught error', 'try {} catch (setX) { setX(1); }'],
  ])('is not a write: %s', (_, body) => {
    expect(writes(body)).toEqual([]);
  });

  it.each([
    ['a call', 'setX(1);'],
    ['a call in an arrow', '() => setX(1);'],
    ['a call beside another parameter', '(setY) => setX(1);'],
    [
      'a call in a block that declares another name',
      '{ const setY = f; setX(1); }',
    ],
    ['a call after a block that shadows it', '{ const setX = f; } setX(1);'],
  ])('is a write: %s', (_, body) => {
    expect(writes(body)).toEqual([1]);
  });

  it("doesn't change what a state holds", () => {
    const shadowed = (declaration: string, written: string) =>
      HEAD +
      'export function App() {\n' +
      `  ${declaration}\n` +
      "  const [label, setLabel] = useState('a');\n" +
      `  return <View><Pressable onPress={() => { const setX = v => setLabel(v ?? 'none'); setX(${written}); }}><Text>p</Text></Pressable>` +
      '<Pressable onPress={() => setX(3)}><Text>p</Text></Pressable><Text>{label}</Text></View>;\n' +
      '}\n';
    // Started as null and set to a number: the shadow's string is not a second kind.
    const nullStart = slotsOf(
      shadowed('const [x, setX] = useState(null);', "'s'"),
      JSX,
    );
    expect(nullStart.get('x')?.slotKind).toBe('int');
    // Started as a number: the shadow's null gives it no hidden slot.
    const valueStart = slotsOf(
      shadowed('const [x, setX] = useState(0);', 'null'),
      JSX,
    );
    expect(valueStart.has('x?')).toBe(false);
  });
});

describe('a state that starts as null is refused', () => {
  it.each([
    [
      'only ever null',
      'const [x, setX] = useState(null);',
      ['setX(null)'],
      'AOT: state "x" is only ever null',
    ],
    [
      'only ever undefined',
      'const [x] = useState(undefined);',
      [],
      'AOT: state "x" is only ever undefined',
    ],
    [
      'set to two kinds',
      'const [x, setX] = useState(null);',
      ['setX(1)', "setX('a')"],
      'AOT: state "x" is set to a number in one place and a string in another',
    ],
    [
      "set only to values the compile can't tell, with no type",
      'const [x, setX] = useState(null);\n  const [n, setN] = useState(0);',
      ['setX(n)'],
      'AOT: can\'t tell what state "x" holds besides null',
    ],
    [
      'a list',
      'const [x, setX] = useState(null);',
      ['setX([1, 2])'],
      'AOT: list state "x" starts as null',
    ],
  ])('when %s', (_name, declaration, presses, message) => {
    expect(failure(appOf(declaration, presses), JSX)).toContain(message);
  });

  it.each([
    [
      'null and undefined, tested strictly',
      ['setX(1)', 'setX(undefined)'],
      'x === null',
      'AOT: "=== null" can\'t tell: "x" is set to both null and undefined',
    ],
    [
      'null only, tested for undefined',
      ['setX(1)'],
      'x === undefined',
      'AOT: "x" is never undefined, only null',
    ],
  ])('when it holds %s', (_name, presses, test, message) => {
    const source = appOf(
      'const [x, setX] = useState<number | null>(null);',
      presses,
      `<Text>{${test} ? 'a' : 'b'}</Text>`,
    );
    expect(failure(source)).toContain(message);
  });

  it('when a field reached with ?. is tested for null', () => {
    const source = appOf(
      'const [user, setUser] = useState<{age: number} | null>(null);',
      ['setUser({age: 1})'],
      "<Text>{user?.age === null ? 'a' : 'b'}</Text>",
    );
    expect(failure(source)).toContain(
      'AOT: "user" with ?. is never null, only undefined',
    );
  });

  it('when it is set to both and printed in a +', () => {
    const source = (shown: string) =>
      appOf(
        'const [x, setX] = useState<number | null>(null);',
        ['setX(1)', 'setX(undefined)'],
        `<Text>{${shown}}</Text>`,
      );
    expect(failure(source("'x ' + x"))).toContain(
      'AOT: "x" is set to both null and undefined, which print differently',
    );
    expect(() =>
      compilePackage(source("'x ' + (x ?? '')"), 'app', TSX),
    ).not.toThrow();
  });

  it('when two compared with === can hold different nullish values', () => {
    const source = (second: string, test: string) =>
      appOf(
        `const [a, setA] = useState<number | null>(null);\n  const [b, setB] = useState<number | ${second}>(${second});`,
        ['setA(1)', 'setB(1)'],
        `<Text>{${test} ? 'a' : 'b'}</Text>`,
      );
    expect(failure(source('undefined', 'a === b'))).toContain(
      'AOT: "a === b" can\'t tell: one can be null while the other is undefined',
    );
    expect(failure(source('undefined', 'a !== b'))).toContain(
      'AOT: "a !== b" can\'t tell',
    );
    expect(() =>
      compilePackage(source('undefined', 'a == b'), 'app', TSX),
    ).not.toThrow();
    expect(() =>
      compilePackage(source('null', 'a === b'), 'app', TSX),
    ).not.toThrow();
  });

  it.each(['===', '!==', '==', '!='])(
    'when an object is compared with %s to another',
    operator => {
      const source = appOf(
        'const [a, setA] = useState<{x: number} | null>(null);\n  const [b, setB] = useState<{x: number} | null>(null);',
        ['setA({x: 1})', 'setB({x: 2})'],
        `<Text>{a ${operator} b ? 'a' : 'b'}</Text>`,
      );
      expect(failure(source)).toContain(
        `AOT: "a" is an object that can be null, so "${operator}" can only compare it with null`,
      );
    },
  );

  it('names a field read with ?. when it compares it', () => {
    const source = appOf(
      'const [a, setA] = useState<{x: number} | null>(null);\n  const [n, setN] = useState<number | null>(null);',
      ['setA({x: 1})', 'setN(1)'],
      "<Text>{a?.x === n ? 'a' : 'b'}</Text>",
    );
    expect(failure(source)).toContain('AOT: "a?.x === n" can\'t tell');
  });

  it('accepts an object compared with null or a field compared', () => {
    const source = appOf(
      'const [a, setA] = useState<{x: number} | null>(null);\n  const [b, setB] = useState<{x: number} | null>(null);',
      ['setA({x: 1})', 'setB({x: 2})'],
      "<Text>{a === null ? 'a' : 'b'} {a != null ? 'a' : 'b'} {a?.x === b?.x ? 'a' : 'b'}</Text>",
    );
    expect(() => compilePackage(source, 'app', TSX)).not.toThrow();
  });

  it.each([
    [
      'number | undefined',
      'undefined',
      'x + 1',
      'AOT: "x" can be undefined, which "+" doesn\'t read as 0',
    ],
    [
      'number | undefined',
      'undefined',
      'x < 1',
      'AOT: "x" can be undefined, which "<" doesn\'t read as 0',
    ],
    [
      '{age: number} | null',
      'null',
      'x?.age * 2',
      'AOT: "x?.age" can be undefined, which "*" doesn\'t read as 0',
    ],
    [
      'string | null',
      'null',
      "x < 'b'",
      'AOT: "x" can be null, which "<" doesn\'t read as a string',
    ],
  ])(
    'when a %s starting as %s is read in %s where JS would not read it as 0',
    (type, start, shown, message) => {
      const source = appOf(
        `const [x, setX] = useState<${type}>(${start});`,
        [],
        `<Text>{${shown} ? 'a' : 'b'}</Text>`,
      );
      expect(failure(source)).toContain(message);
    },
  );

  it('when a string that can be null is added to anything but a string', () => {
    const source = (shown: string) =>
      appOf(
        'const [x, setX] = useState<string | null>(null);',
        ["setX('a')"],
        `<Text>{${shown}}</Text>`,
      );
    for (const shown of ['x + 1', 'x + x', '1 + x']) {
      expect(failure(source(shown))).toContain(
        'AOT: "x" can be null, which "+" adds as a number instead of joining as text',
      );
    }
    for (const shown of [
      "'s ' + x",
      "x + '!'",
      "(x ?? '') + 1",
      "'s ' + x + 1",
    ]) {
      expect(() => compilePackage(source(shown), 'app', TSX)).not.toThrow();
    }
  });

  it('starts a state with no initial value as undefined where its type can be null', () => {
    const source = (shown: string) =>
      appOf(
        'const [x, setX] = useState<number | null>();',
        ['setX(3)', 'setX(null)'],
        `<Text>{${shown}}</Text>`,
      );
    expect(failure(source("x === null ? 'a' : 'b'"))).toContain(
      'AOT: "=== null" can\'t tell: "x" is set to both null and undefined',
    );
    expect(() => compilePackage(source("x ?? 'u'"), 'app', TSX)).not.toThrow();
  });

  it('keeps a null slot for a state that starts from the screen', () => {
    const source = appOf(
      'const [x, setX] = useState<number | null>(screen.width / 2);',
      ['setX(null)', 'setX(5)'],
      "<Text>{x ?? 'n'}</Text>",
      "const screen = Dimensions.get('window');\n",
    ).replace('{Pressable, Text, View}', '{Dimensions, Pressable, Text, View}');
    expect(slotsOf(source).has('x?')).toBe(true);
  });

  it('when an effect depends on a state set to both null and undefined', () => {
    const source = (type: string, value: string) =>
      appOf(
        `const [x, setX] = useState<${type}>(null);\n` +
          '  const [seen, setSeen] = useState(0);\n' +
          '  useEffect(() => { setSeen(seen + 1); }, [x]);',
        [`setX(${value})`, 'setX(1)'],
        '<Text>{seen}</Text>',
      );
    expect(failure(source('number | null | undefined', 'undefined'))).toContain(
      'AOT: "x" is set to both null and undefined, which an effect can\'t tell apart',
    );
    expect(() =>
      compilePackage(source('number | null', 'null'), 'app', TSX),
    ).not.toThrow();
  });

  it('accepts arithmetic and ordering on a number that is only null', () => {
    const source = appOf(
      'const [x, setX] = useState<number | null>(null);\n  const [y, setY] = useState<number | undefined>(undefined);',
      ['setX(1)', 'setY(1)'],
      "<Text>{x + 1} {x < 1 ? 'a' : 'b'} {(y ?? 0) + 1}</Text>",
    );
    expect(() => compilePackage(source, 'app', TSX)).not.toThrow();
  });

  it('accepts a ?? whose left side is a choice that can be null', () => {
    const source = (value: string) =>
      appOf(
        'const [p, setP] = useState<number | null>(null);\n  const [q, setQ] = useState<number | null>(null);\n  const [x, setX] = useState<number | null>(null);',
        ['setP(1)', 'setQ(2)', `setX(${value})`],
        value.includes('??')
          ? `<Text>{x ?? 'n'} {${value}}</Text>`
          : "<Text>{x ?? 'n'}</Text>",
      );
    for (const value of [
      'p ?? q',
      '(p && 1) ?? q',
      '(p || q) ?? 3',
      '(p === 1 ? null : 3) ?? q',
      'p ?? q ?? 4',
      'p || q',
      'p && q',
    ]) {
      expect(() => compilePackage(source(value), 'app', TSX)).not.toThrow();
    }
  });

  it('accepts == null for either', () => {
    const source = appOf(
      'const [x, setX] = useState<number | null>(null);',
      ['setX(1)', 'setX(undefined)'],
      "<Text>{x == null ? 'a' : 'b'}</Text>",
    );
    expect(() => compilePackage(source, 'app', TSX)).not.toThrow();
  });
});
