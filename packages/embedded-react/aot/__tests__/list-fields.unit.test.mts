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
import type {ListState} from '../compiler/types.mts';

// Class fields that hold a list of values: each way a field starts, changed each way an array is, from each place a
// change is written. A change in place compiles as the list's setter given the new list.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

/** How the field starts. */
const SOURCES: Record<string, {before: string; field: string}> = {
  'with items': {
    before: '',
    field: "todos = [{id: 1, title: 'milk', done: false}];",
  },
  'from a constant': {
    before: "const START = [{id: 1, title: 'milk', done: false}];\n",
    field: 'todos = START;',
  },
  empty: {
    before: 'interface Todo { id: number; title: string; done: boolean; }\n',
    field: 'todos: Todo[] = [];',
  },
};

/** A change, as a method of the array and as the setter's new list, of list L at index N. */
const CHANGES: Record<string, [inPlace: string, setter: string]> = {
  push: [
    "L.push({id: 9, title: 'z', done: true});",
    "L = [...L, {id: 9, title: 'z', done: true}];",
  ],
  pop: ['L.pop();', 'L = L.toSpliced(-1, 1);'],
  shift: ['L.shift();', 'L = L.toSpliced(0, 1);'],
  splice: ['L.splice(N, 1);', 'L = L.toSpliced(N, 1);'],
  sort: [
    'L.sort((a, b) => a.id - b.id);',
    'L = L.toSorted((a, b) => a.id - b.id);',
  ],
  'replace an item': [
    "L[N] = {id: 5, title: 'r', done: false};",
    "L = L.with(N, {id: 5, title: 'r', done: false});",
  ],
  "set an item's field": [
    'L[N].done = !L[N].done;',
    'L = L.with(N, {...L[N], done: !L[N].done});',
  ],
  'length = 0': ['L.length = 0;', 'L = [];'],
  'length = n': ['L.length = N;', 'L = L.slice(0, N);'],
};

/** Where the change is written. */
type Caller = 'method' | 'handler' | 'child prop' | 'effect';
const CALLERS: Caller[] = ['method', 'handler', 'child prop', 'effect'];

/**
 * The app for one case.
 *
 * @param source  How the field starts.
 * @param change  The change, with L for the list and N for an index.
 * @param caller  Where it is written.
 *
 * @returns The app.
 */
function appFor(
  source: {before: string; field: string},
  change: string,
  caller: Caller,
): string {
  const written = (list: string, index: string) =>
    change.replaceAll('L', list).replaceAll('N', index);
  const method =
    caller === 'method'
      ? `  change(index: number) {\n    ${written('this.todos', 'index')}\n  }\n`
      : '';
  const call =
    caller === 'method' ? 'store.change(1);' : written('store.todos', '1');
  const child =
    caller === 'child prop'
      ? 'function Child({store}: {store: Store}) {\n' +
        `  return <Pressable onPress={() => { ${call} }}><Text>c</Text></Pressable>;\n}\n`
      : '';
  const effect =
    caller === 'effect' ? `  useEffect(() => { ${call} }, []);\n` : '';
  const press =
    caller === 'method' || caller === 'handler'
      ? `<Pressable onPress={() => { ${call} }}><Text>p</Text></Pressable>`
      : '';
  return (
    HEAD +
    source.before +
    'class Store {\n' +
    `  ${source.field}\n` +
    '  next = 2;\n' +
    '  add(title: string) {\n' +
    '    this.todos.push({id: this.next, title, done: false});\n' +
    '    this.next += 1;\n' +
    '  }\n' +
    method +
    '}\n' +
    'const store = new Store();\n' +
    child +
    'export function App() {\n' +
    '  const [shown, setShown] = useState(0);\n' +
    effect +
    '  return <View>' +
    "<Pressable onPress={() => { store.add('more'); setShown(shown + 1); }}><Text>+</Text></Pressable>" +
    press +
    (caller === 'child prop' ? '<Child store={store} />' : '') +
    '{store.todos.map(todo => <Text key={todo.id}>{todo.title}{todo.done ? "!" : ""}</Text>)}' +
    '<Text>{store.todos.length}{shown}</Text></View>;\n}\n'
  );
}

const programOf = (source: string) =>
  compilePackage(source, 'app', SCREEN).program;

/** The message a compile fails with. */
const failure = (source: string): string => {
  try {
    compilePackage(source, 'app', SCREEN);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

const lower = (source: string) => lowerApp(source, resolveOptions(SCREEN));

/** The app's list, by the name the app writes. */
const listOf = (source: string, name: string): ListState => {
  const list = lower(source).state.find(state => state.name === name);
  if (list?.kind !== 'list') throw new Error(`no list "${name}"`);
  return list;
};

describe('a list field changed in place', () => {
  const cases = Object.entries(SOURCES).flatMap(([sourceName, source]) =>
    Object.entries(CHANGES).flatMap(([changeName, [inPlace, setter]]) =>
      CALLERS.map(caller => ({
        sourceName,
        source,
        changeName,
        inPlace,
        setter,
        caller,
      })),
    ),
  );

  it.each(cases)(
    '$sourceName, $changeName, from $caller: compiles as the setter',
    ({source, inPlace, setter, caller}) => {
      expect(programOf(appFor(source, inPlace, caller))).toEqual(
        programOf(appFor(source, setter, caller)),
      );
    },
  );
});

/** A store whose `[]` field is given what `add` is passed, called from a handler as `call`. */
const emptyFieldApp = (
  call: string,
  method = 'this.items.push(item);',
  extra = '',
) =>
  HEAD +
  'class Store {\n' +
  '  items = [];\n' +
  '  count = 3;\n' +
  `  add(item) { ${method} }\n` +
  '}\n' +
  'const store = new Store();\n' +
  'export function App() {\n' +
  "  const [name, setName] = useState('none');\n" +
  `${extra}` +
  `  return <View><Pressable onPress={() => { ${call} }}><Text>+</Text></Pressable>` +
  '<Text>{store.items.length}{name}</Text></View>;\n}\n';

describe('a field that starts as []', () => {
  it('holds callbacks when callbacks are stored in it', () => {
    const source = emptyFieldApp("store.add(() => setName('called'));");
    expect(
      listOf(source, 'store.items').struct.fields[0].callbacks,
    ).toBeTruthy();
  });

  it('holds values when values are, with rows from what is added and none to start', () => {
    const list = listOf(
      emptyFieldApp(
        'store.add(name);',
        'this.items.push({label: item, n: this.count, half: this.count / 2, on: this.count > 2});',
      ),
      'store.items',
    );
    expect(list.items).toEqual([]);
    expect(list.struct.fields.map(field => [field.key, field.kind])).toEqual([
      ['label', 'string'],
      ['n', 'int'],
      ['half', 'float'],
      ['on', 'bool'],
    ]);
  });

  it('takes plain values, and an item worked out in the method', () => {
    expect(
      listOf(emptyFieldApp('store.add(name);'), 'store.items').struct,
    ).toEqual({fields: [{key: '', path: [], kind: 'string'}], plain: true});
    expect(
      listOf(
        emptyFieldApp('store.add(1);', 'this.items.push(`#${item}`);'),
        'store.items',
      ).struct.fields[0].kind,
    ).toBe('string');
    expect(
      listOf(
        emptyFieldApp(
          'store.add(2);',
          'this.items = [...this.items, item * this.count];',
        ),
        'store.items',
      ).struct.fields[0].kind,
    ).toBe('int');
  });

  it('marks a field some items leave out as optional', () => {
    const list = listOf(
      emptyFieldApp(
        "store.add('x');",
        'this.items.push({id: 1}); this.items.push({id: 2, tag: item});',
      ),
      'store.items',
    );
    expect(
      list.struct.fields.map(field => [field.key, field.optional ?? false]),
    ).toEqual([
      ['id', false],
      ['tag', true],
    ]);
  });

  it('refuses callbacks and values in one field', () => {
    expect(
      failure(emptyFieldApp("store.add(() => setName('x')); store.add(4);")),
    ).toContain('AOT: field "store.items" is given both callbacks and values');
  });

  it('refuses an item whose kind it can not tell', () => {
    expect(
      failure(
        emptyFieldApp(
          'store.add({n: 1});',
          'this.items.push(item);',
          '  const pick = (event) => store.items.push({n: event.x});\n',
        ).replace('store.add({n: 1});', 'store.add({n: 1}); pick(null);'),
      ),
    ).toContain(
      'AOT: can\'t tell what an item added to field "store.items" holds',
    );
  });

  it.each([
    'this.items.push({value: item});',
    'this.items.push(item && 1);',
    'this.items.push(item ?? 0);',
    'this.items.push(item * 2);',
  ])('refuses %s when one call passes what it can not tell', method => {
    expect(
      failure(
        emptyFieldApp(
          'store.add(1); pick(null);',
          method,
          '  const pick = (event) => store.add(event.x);\n',
        ),
      ),
    ).toContain(
      'AOT: can\'t tell what an item added to field "store.items" holds',
    );
  });

  it('reads an item set by index', () => {
    expect(
      listOf(
        emptyFieldApp('store.add(1); store.add(2.5);', 'this.items[0] = item;'),
        'store.items',
      ).struct.fields[0].kind,
    ).toBe('float');
    expect(
      failure(
        emptyFieldApp(
          'store.add(1); pick(null);',
          'this.items.push(1); this.items[0] = item;',
          '  const pick = (event) => store.add(event.x);\n',
        ),
      ),
    ).toContain(
      'AOT: can\'t tell what an item added to field "store.items" holds',
    );
  });

  it('keeps the kind of a number a sign is put on', () => {
    expect(
      listOf(
        emptyFieldApp('store.add(2.5);', 'this.items.push(-item);'),
        'store.items',
      ).struct.fields[0].kind,
    ).toBe('float');
    expect(
      failure(
        emptyFieldApp(
          'store.add(1); pick(null);',
          'this.items.push(-item);',
          '  const pick = (event) => store.add(event.x);\n',
        ),
      ),
    ).toContain(
      'AOT: can\'t tell what an item added to field "store.items" holds',
    );
  });

  it("reads a prop's method calls from the instance the prop is given", () => {
    const source =
      HEAD +
      'class Store {\n  items = [];\n  add(item) { this.items.push(item); }\n}\n' +
      'class Hub {\n  fns = [];\n  add(fn) { this.fns.push(fn); }\n  run() { this.fns.forEach(f => f()); }\n}\n' +
      'const store = new Store();\nconst hub = new Hub();\n' +
      'function Child({to}) {\n' +
      '  return <Pressable onPress={() => { to.add(() => {}); }}><Text>c</Text></Pressable>;\n}\n' +
      'export function App() {\n' +
      "  const [name, setName] = useState('none');\n" +
      '  return <View><Pressable onPress={() => { store.add(1); hub.run(); setName(String(store.items.length)); }}>' +
      '<Text>+</Text></Pressable><Child to={hub} /><Text>{name}</Text></View>;\n}\n';
    expect(listOf(source, 'store.items').struct).toEqual({
      fields: [{key: '', path: [], kind: 'int'}],
      plain: true,
    });
    expect(listOf(source, 'hub.fns').struct.fields[0].callbacks).toBeTruthy();
  });
});

describe('a list field', () => {
  const store =
    'class Store {\n' +
    "  todos = [{id: 1, title: 'milk', done: false}];\n" +
    '  next = 2;\n' +
    '  add(title: string) {\n' +
    '    this.todos.push({id: this.next, title, done: false});\n' +
    '    this.next += 1;\n' +
    '  }\n' +
    '}\n' +
    'const store = new Store();\n';
  const appWith = (handler: string, jsx = '') =>
    HEAD +
    store +
    'export function App() {\n' +
    '  const [shown, setShown] = useState(0);\n' +
    `  return <View><Pressable onPress={() => { ${handler} }}><Text>+</Text></Pressable>${jsx}` +
    '<Text>{shown}</Text></View>;\n}\n';

  it('is read in render with map, filter, sort, length and an index', () => {
    expect(() =>
      programOf(
        appWith(
          "store.add('x');",
          '{store.todos.filter(todo => !todo.done).map(todo => <Text key={todo.id}>{todo.title}</Text>)}' +
            '{store.todos.toSorted((a, b) => b.id - a.id).map(todo => <Text key={todo.id}>{todo.id}</Text>)}' +
            '<Text>{store.todos.length}{store.todos[0]?.title}</Text>',
        ),
      ),
    ).not.toThrow();
  });

  it('refuses the array methods it does not take', () => {
    expect(
      failure(
        appWith("store.todos.unshift({id: 7, title: 'n', done: false});"),
      ),
    ).toContain(
      'AOT: unsupported call "unshift" on "store.todos", which holds a list',
    );
    expect(failure(appWith('store.todos.splice(0);'))).toContain(
      'AOT: only store.todos.splice(n, 1) is supported on a list field',
    );
    expect(failure(appWith('store.todos.pop(1);'))).toContain(
      'AOT: store.todos.pop() takes no arguments',
    );
  });

  it("refuses an item set by index on a field that doesn't hold a list", () => {
    const withSettings = (write: string) =>
      HEAD +
      'class Store {\n  settings = {sound: true, light: false};\n' +
      `  flip(key: string) { ${write} }\n}\n` +
      'const store = new Store();\n' +
      'export function App() {\n' +
      "  return <View><Pressable onPress={() => { store.flip('sound'); }}><Text>{String(store.settings.sound)}</Text></Pressable></View>;\n}\n";
    for (const write of [
      'this.settings[key] = false;',
      'this.settings[key].on = false;',
    ]) {
      expect(failure(withSettings(write))).toContain(
        'AOT: field "store.settings" doesn\'t hold a list, so it can\'t be set by a computed key',
      );
    }
  });

  it("refuses a length set on a field that doesn't hold a list", () => {
    const withText = (start: string) =>
      HEAD +
      "const START = 'abc';\n" +
      `class Store {\n  text = ${start};\n  cut() { this.text.length = 1; }\n}\n` +
      'const store = new Store();\n' +
      'export function App() {\n' +
      '  return <View><Pressable onPress={() => { store.cut(); }}><Text>{store.text}</Text></Pressable></View>;\n}\n';
    for (const start of ["'abc'", 'START']) {
      expect(failure(withText(start))).toContain(
        'AOT: field "store.text" doesn\'t hold a list, so its length can\'t be set',
      );
    }
  });
});

describe("a method's argument that reads a field", () => {
  const store =
    'class Store {\n' +
    '  total = 0;\n' +
    '  last = 0;\n' +
    '  add(value: number) {\n' +
    '    this.total += value;\n' +
    '    this.last = value;\n' +
    '  }\n' +
    '}\n' +
    'const store = new Store();\n';
  const appWith = (handler: string) =>
    HEAD +
    store +
    'export function App() {\n' +
    '  const [shown, setShown] = useState(0);\n' +
    `  return <View><Pressable onPress={() => { ${handler} }}><Text>+</Text></Pressable>` +
    '<Text>{shown}{store.total}{store.last}</Text></View>;\n}\n';

  it('is read once, before the method changes the field', () => {
    expect(programOf(appWith('store.add(store.total + 1);'))).toEqual(
      programOf(appWith('const value = store.total + 1; store.add(value);')),
    );
  });

  it('is read once when the method gives a value', () => {
    const giving = (handler: string) =>
      appWith(handler).replace(
        '    this.last = value;\n  }\n',
        '    this.last = value;\n    return this.last;\n  }\n',
      );
    expect(programOf(giving('setShown(store.add(store.total + 1));'))).toEqual(
      programOf(
        giving('const value = store.total + 1; setShown(store.add(value));'),
      ),
    );
  });

  it('is left as it is when it reads no field', () => {
    expect(programOf(appWith('store.add(shown + 1);'))).not.toEqual(
      programOf(appWith('const value = shown + 1; store.add(value);')),
    );
  });
});
