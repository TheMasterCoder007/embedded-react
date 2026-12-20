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

// A setter's argument is worked out once, before its body runs: each store, set each way, from each place a write
// is written, compiles as the argument held in a const first.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

/** The members of a store whose setters read `value` twice. */
const MEMBERS = [
  '$on: false',
  '$total: 0',
  'last: 0',
  'steps: 0',
  'get on() { return this.$on; }',
  'set on(value) { this.$on = value; this.last = value ? 1 : 2; }',
  'get total() { return this.$total; }',
  'set total(value) { this.$total = value; this.last = this.$total + value; }',
  "$label: 'a'",
  "copy: 'a'",
  'get label() { return this.$label; }',
  'set label(value) { this.$label = value; this.copy = value; }',
  "get marked() { return this.$label + '!'; }",
  'next() { this.steps += 1; return this.steps; }',
];

/** How the store is made, from its members. */
const STORES: Record<string, (members: string[]) => string> = {
  'an object': members => `const store = {\n  ${members.join(',\n  ')},\n};\n`,
  'a class instance': members =>
    'class Store {\n  ' +
    members
      .map(member => member.replace(/^(\$?\w+): (.+)$/, '$1 = $2;'))
      .join('\n  ') +
    '\n}\nconst store = new Store();\n',
};

/** A write through a setter of store S, and the same write with its argument held first. */
const WRITES: Record<string, [written: string, held: string]> = {
  'the field it sets, through its getter': [
    'S.on = !S.on;',
    'const held = !S.on; S.on = held;',
  ],
  'the field it sets': ['S.on = !S.$on;', 'const held = !S.$on; S.on = held;'],
  'a compound assignment': [
    'S.total += 2;',
    'const held = S.total + 2; S.total = held;',
  ],
  'an update': ['S.total++;', 'const held = S.total + 1; S.total = held;'],
  'a method that changes a field': [
    'S.total = S.next();',
    'const held = S.next(); S.total = held;',
  ],
  'a string, through its getter': [
    "S.label = S.label + '!';",
    "const held = S.label + '!'; S.label = held;",
  ],
  'a string a getter builds': [
    'S.label = S.marked;',
    'const held = S.marked; S.label = held;',
  ],
  'a method inside an expression': [
    'S.total = S.next() * 2;',
    'const held = S.next() * 2; S.total = held;',
  ],
};

/** Where the write is. */
type Caller = 'handler' | 'method' | 'child prop' | 'effect';
const CALLERS: Caller[] = ['handler', 'method', 'child prop', 'effect'];

/**
 * The app for one case.
 *
 * @param store  How the store is made.
 * @param write  The write, with S for the store.
 * @param caller  Where it is written.
 *
 * @returns The app.
 */
function appFor(
  store: (members: string[]) => string,
  write: string,
  caller: Caller,
): string {
  const members =
    caller === 'method'
      ? [...MEMBERS, `change() { ${write.replaceAll('S', 'this')} }`]
      : MEMBERS;
  const call =
    caller === 'method' ? 'store.change();' : write.replaceAll('S', 'store');
  const child =
    caller === 'child prop'
      ? 'function Child({store}: {store: any}) {\n' +
        `  return <Pressable onPress={() => { ${call} }}><Text>c</Text></Pressable>;\n}\n`
      : '';
  const effect =
    caller === 'effect' ? `  useEffect(() => { ${call} }, []);\n` : '';
  const press =
    caller === 'handler' || caller === 'method'
      ? `<Pressable onPress={() => { ${call} setShown(store.last); }}><Text>p</Text></Pressable>`
      : '';
  return (
    HEAD +
    store(members) +
    child +
    'export function App() {\n' +
    '  const [shown, setShown] = useState(0);\n' +
    effect +
    '  return <View>' +
    press +
    (caller === 'child prop' ? '<Child store={store} />' : '') +
    '<Pressable onPress={() => setShown(store.last + store.steps)}><Text>s</Text></Pressable>' +
    '<Text>{shown}{store.copy}</Text></View>;\n}\n'
  );
}

const programOf = (source: string) =>
  compilePackage(source, 'app', SCREEN).program;

describe("a setter's argument", () => {
  const cases = Object.entries(STORES).flatMap(([storeName, store]) =>
    Object.entries(WRITES).flatMap(([writeName, [written, held]]) =>
      CALLERS.map(caller => ({
        storeName,
        store,
        writeName,
        written,
        held,
        caller,
      })),
    ),
  );

  it.each(cases)(
    '$storeName, $writeName, from $caller: is worked out once',
    ({store, written, held, caller}) => {
      expect(programOf(appFor(store, written, caller))).toEqual(
        programOf(appFor(store, held, caller)),
      );
    },
  );

  it('is worked out once in a handler that is one expression', () => {
    const app = (handler: string) =>
      appFor(STORES['an object'], 'S.on = true;', 'handler').replace(
        '{ store.on = true; setShown(store.last); }',
        handler,
      );
    expect(programOf(app('(store.on = !store.on)'))).toEqual(
      programOf(app('{ const held = !store.on; store.on = held; }')),
    );
  });
});

describe('an object or a list from a getter or a method', () => {
  const app = (members: string, handler: string) =>
    HEAD +
    'class Store {\n' +
    "  items = [{id: 1, title: 'a'}];\n" +
    "  spare = [{id: 2, title: 'b'}];\n" +
    '  point = {x: 1, y: 2};\n' +
    '  other = {x: 3, y: 4};\n' +
    `  ${members}\n` +
    '}\n' +
    'const store = new Store();\n' +
    'export function App() {\n' +
    '  const [shown, setShown] = useState(0);\n' +
    `  return <View><Pressable onPress={() => { ${handler} setShown(shown + 1); }}><Text>p</Text></Pressable>` +
    '<Text>{shown}{store.items.length}{store.point.x}</Text></View>;\n}\n';
  const failure = (source: string): string => {
    try {
      compilePackage(source, 'app', SCREEN);
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('the compile passed');
  };

  // None of these compiled before arguments were held, and each is still refused for what it is, not for the const.
  it.each([
    [
      'an object field from a getter',
      'get origin() { return this.other; } set at(value) { this.point = value; }',
      'store.at = store.origin;',
      'is an object',
    ],
    [
      'an object a method writes',
      'makeObject() { return {x: 5, y: 0}; } set at(value) { this.point = value; }',
      'store.at = store.makeObject();',
      'ObjectExpression',
    ],
    [
      'a list field from a getter',
      'get rest() { return this.spare; } set all(value) { this.items = value; }',
      'store.all = store.rest;',
      'store::spare',
    ],
    [
      'a list a method writes',
      "fresh() { return [{id: 3, title: 'c'}]; } take(value) { this.items = value; }",
      'store.take(store.fresh());',
      'ArrayExpression',
    ],
  ])('%s is refused as it was', (_name, members, handler, message) => {
    const refusal = failure(app(members, handler));
    expect(refusal).toContain(message);
    expect(refusal).not.toContain('a handler local must hold');
  });
});
