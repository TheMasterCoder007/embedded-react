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
import type {AotError} from '../compiler/diagnostics.mts';

// A change to the contents of a constant object or array after it is declared. A package takes the constant as it is
// written where it is declared, so a change made as the app loads or as a component renders is refused, for each way
// to write one, and a change to something that is not a constant compiles as it did.

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD = `import {memo, useEffect, useMemo, useRef, useState} from 'react';
import {AppRegistry, Pressable, screen, StyleSheet, Text, View} from 'embedded-react';
`;

/** A constant the app shows: how it is declared, a value to put in it, and an app that reads it. */
interface Shown {
  declare: string;
  value: string;
  /** The app, with code at the top of its body. */
  app: (body: string) => string;
}

const TEXT: Shown = {
  declare: "const T = {home: 'Home', about: 'About'};",
  value: "'Start'",
  app: body =>
    `export function App() { ${body} return <View><Text>{T.home}</Text></View>; }`,
};

const STYLE: Shown = {
  declare:
    'const T = {home: {width: 10, height: 10}, about: {width: 20, height: 20}};',
  value: '{width: 50, height: 50}',
  app: body =>
    `export function App() { ${body} return <View style={T.home} />; }`,
};

const STYLE_SHEET: Shown = {
  ...STYLE,
  declare:
    'const T = StyleSheet.create({home: {width: 10, height: 10}, about: {width: 20, height: 20}});',
};

const TABLE: Shown = {
  declare: `function Home() { return <Text>home</Text>; }
function About() { return <Text>about</Text>; }
const T = {home: Home, about: About};`,
  value: 'About',
  app: body => `export function App() {
  ${body}
  const [tab, setTab] = useState<'home' | 'about'>('home');
  const Screen = T[tab];
  return <View><Pressable onPress={() => setTab('about')}><Text>go</Text></Pressable><Screen /></View>;
}`,
};

const SHOWN = {
  text: TEXT,
  style: STYLE,
  'style sheet': STYLE_SHEET,
  'component table': TABLE,
};

/** Each way to write a change to `T.home`, with what the message names. */
const WRITES: [string, string][] = [
  ['T.home = V;', 'T.home'],
  ["T['home'] = V;", 'T.home'],
  ['(T as any).home = V;', 'T.home'],
  ["for (const key of ['home']) T[key] = V;", 'T[…]'],
  ['[T.home] = [V];', 'T.home'],
  ['delete T.home;', 'T.home'],
  ['Object.assign(T, {home: V});', 'Object.assign(T, …)'],
  ['if (screen.width > 100) T.home = V;', 'T.home'],
  ['if (screen.width > 100) { T.home = V; }', 'T.home'],
  ['const other = T; other.home = V;', 'other.home'],
  ['const other: any = T; other.home = V;', 'other.home'],
];

const END = "\nAppRegistry.registerComponent('app', () => App);\n";

const compile = (source: string): Uint8Array =>
  compilePackage(`${HEAD}${source}${END}`, 'app', OPTIONS).program;

const programOf = (source: string): string =>
  Buffer.from(compile(source)).toString('hex');

const errorOf = (source: string): AotError => {
  try {
    compile(source);
  } catch (error) {
    return error as AotError;
  }
  throw new Error('it compiled');
};

const refused = (written: string, name = 'T'): string =>
  `AOT: "${written}" changes the constant "${name}" after it is declared`;

const cases = Object.entries(SHOWN).flatMap(([kind, shown]) =>
  WRITES.map(([write, written]): [string, string, string, Shown] => [
    kind,
    write,
    written,
    shown,
  ]),
);

describe('a change to a constant the app shows', () => {
  it.each(cases)(
    'is refused at module level: %s, %s',
    (_kind, write, written, shown) => {
      const code = write.replaceAll('V', shown.value);
      const error = errorOf(`${shown.declare}\n${code}\n${shown.app('')}`);
      expect(error.message).toContain(refused(written));
    },
  );

  it.each(cases)(
    "is refused in a component's body: %s, %s",
    (_kind, write, written, shown) => {
      const code = write.replaceAll('V', shown.value);
      const error = errorOf(`${shown.declare}\n${shown.app(code)}`);
      expect(error.message).toContain(refused(written));
    },
  );

  it.each(Object.entries(SHOWN))(
    'compiles when nothing changes it: %s',
    (_kind, shown) => {
      expect(() => compile(`${shown.declare}\n${shown.app('')}`)).not.toThrow();
    },
  );

  it('says where the change is and what to write', () => {
    const error = errorOf(
      `${TEXT.declare}\n\nT.home = 'Start';\n${TEXT.app('')}`,
    );
    expect(error.message).toContain('App.tsx:5:1');
    expect(error.message).toContain(
      'a package takes a constant as it is written where it is declared, so the change would be lost. ' +
        'Put the value where "T" is declared, or keep a value that changes in state.',
    );
  });
});

describe('a change to a number or an array in a constant', () => {
  const app = (body: string, read: string): string =>
    `export function App() { ${body} return <View><Text>{${read}}</Text></View>; }`;

  it.each([
    ['T.count++;', 'T.count'],
    ['--T.count;', 'T.count'],
    ['T.count += 2;', 'T.count'],
    ['T.size.width = 4;', 'T.size.width'],
    ['T.size.width++;', 'T.size.width'],
    ['const {size} = T; size.width = 4;', 'size.width'],
    ['Object.assign(T.size, {width: 4});', 'Object.assign(T.size, …)'],
  ])('is refused: %s', (write, written) => {
    const declare = 'const T = {count: 1, size: {width: 2}};';
    const read = 'T.count + T.size.width';
    expect(errorOf(`${declare}\n${write}\n${app('', read)}`).message).toContain(
      refused(written),
    );
    expect(errorOf(`${declare}\n${app(write, read)}`).message).toContain(
      refused(written),
    );
  });

  it.each([
    ["T.push('c');", 'T.push(…)'],
    ['T.pop();', 'T.pop(…)'],
    ['T.shift();', 'T.shift(…)'],
    ["T.unshift('c');", 'T.unshift(…)'],
    ['T.splice(0, 1);', 'T.splice(…)'],
    ['T.sort();', 'T.sort(…)'],
    ['T.reverse();', 'T.reverse(…)'],
    ["T.fill('c');", 'T.fill(…)'],
    ['T.copyWithin(0, 1);', 'T.copyWithin(…)'],
    ["T[0] = 'c';", 'T[…]'],
    ['T.length = 0;', 'T.length'],
    ["const other = T; other.push('c');", 'other.push(…)'],
    ["T?.push('c');", 'T.push(…)'],
  ])('is refused: %s', (write, written) => {
    const declare = "const T = ['a', 'b'];";
    const read = 'T[0]';
    expect(errorOf(`${declare}\n${write}\n${app('', read)}`).message).toContain(
      refused(written),
    );
    expect(errorOf(`${declare}\n${app(write, read)}`).message).toContain(
      refused(written),
    );
  });

  it.each([
    ['for (const row of T) row.name = V;', 'row.name'],
    ['T.forEach(row => { row.name = V; });', 'row.name'],
    ['T[0].name = V;', 'T[…].name'],
  ])('is refused in a row: %s', (write, written) => {
    const declare = "const T = [{name: 'a'}, {name: 'b'}];";
    const code = write.replaceAll('V', "'c'");
    expect(
      errorOf(`${declare}\n${code}\n${app('', 'T[0].name')}`).message,
    ).toContain(refused(written));
  });
});

describe('where a change to a constant is written', () => {
  const declare = "const T = {home: 'Home', about: 'About'};";
  const app = TEXT.app('');

  it.each([
    // A function the module calls as the app loads.
    ["function setUp() { T.home = 'Start'; }\nsetUp();", 'T.home'],
    ["const setUp = () => { T.home = 'Start'; };\nsetUp();", 'T.home'],
    [
      "function patch(given: any) { given.home = 'Start'; }\npatch(T);",
      'given.home',
    ],
    ["(() => { T.home = 'Start'; })();", 'T.home'],
    ["['Start'].forEach(value => { T.home = value; });", 'T.home'],
    // A name declared from the constant, or one that reads it.
    ["const labels = {all: T};\nlabels.all.home = 'Start';", 'labels.all.home'],
    ["let other = T;\nother.home = 'Start';", 'other.home'],
  ])('is refused at module level: %s', (code, written) => {
    expect(errorOf(`${declare}\n${code}\n${app}`).message).toContain(
      refused(written),
    );
  });

  it.each([
    // A function called before with a constant no component reads.
    "const hidden = {home: 'h'};\nfunction patch(given: any) { given.home = 'Start'; }\npatch(hidden);\npatch(T);",
    "const hidden = {home: 'h'};\nfunction patch(given: any) { given.home = 'Start'; }\npatch(T);\npatch(hidden);",
  ])('is refused in a function called more than once: %s', code => {
    expect(errorOf(`${declare}\n${code}\n${app}`).message).toContain(
      refused('given.home'),
    );
  });

  it.each([
    // A function an object holds, written there or put in it later.
    "const actions = {run: () => { T.home = 'Start'; }};\nactions.run();",
    "const actions = {run() { T.home = 'Start'; }};\nactions.run();",
    "const actions: any = {};\nactions.run = () => { T.home = 'Start'; };\nactions.run();",
    "const actions: any = {};\nactions.run = () => { T.home = 'Start'; };\nconst same = actions;\nsame.run?.();",
  ])('is refused in a function an object holds: %s', code => {
    expect(errorOf(`${declare}\n${code}\n${app}`).message).toContain(
      refused('T.home'),
    );
  });

  it.each([
    // A function passed by its name to a call that runs it.
    ["function change() { T.home = 'Start'; }\n[1].forEach(change);", 'T.home'],
    ["const change = () => { T.home = 'Start'; };\n[1].map(change);", 'T.home'],
    [
      "const actions = {change: () => { T.home = 'Start'; }};\n[1].forEach(actions.change);",
      'T.home',
    ],
    [
      "const ROWS = [T];\nfunction patch(row: any) { row.home = 'Start'; }\nROWS.forEach(patch);",
      'row.home',
    ],
    [
      "const ROWS = [T];\nfunction patch(sum: number, row: any) { row.home = 'Start'; return sum; }\nROWS.reduce(patch, 0);",
      'row.home',
    ],
  ])('is refused in a function passed by name: %s', (code, written) => {
    expect(errorOf(`${declare}\n${code}\n${app}`).message).toContain(
      refused(written),
    );
  });

  it.each([
    'for (const row of ROWS) row.home = V;',
    'ROWS.forEach(row => { row.home = V; });',
    'ROWS[1].home = V;',
  ])('is refused in a row that is another constant: %s', write => {
    const code = `const ROWS = [{home: 'a'}, T];\n${write.replaceAll('V', "'Start'")}`;
    expect(errorOf(`${declare}\n${code}\n${app}`).message).toContain(
      'changes the constant "T" after it is declared',
    );
  });

  it('is refused in a function a hook is passed by name', () => {
    const source = `${declare}
function build() { T.home = 'Start'; return 1; }
export function App() {
  const n = useMemo(build, []);
  return <View><Text>{T.home}{n}</Text></View>;
}`;
    expect(errorOf(source).message).toContain(refused('T.home'));
  });

  it('is refused in a function of an object a component calls', () => {
    const source = `${declare}
export function App() {
  const actions = {run: () => { T.home = 'Start'; }};
  actions.run();
  return <View><Text>{T.home}</Text></View>;
}`;
    expect(errorOf(source).message).toContain(refused('T.home'));
  });

  it.each([
    "const B = T;\nconst C = B;\nT.home = 'Start';",
    "const B = T;\nconst C = B;\nconst D = C;\nT.home = 'Start';",
    "const B = {all: T};\nfunction read() { return B.all; }\nconst C = read();\nT.home = 'Start';",
  ])('is refused when a component reads it through several names: %s', code => {
    const last = code.includes('const D') ? 'D' : 'C';
    const source = `${declare}\n${code}
export function App() { return <View><Text>{${last}.home}</Text></View>; }`;
    expect(errorOf(source).message).toContain(refused('T.home'));
  });

  it('is refused when a component reads the constant through another', () => {
    const source = `${declare}\nT.home = 'Start';\nconst TITLE = T.home;
export function App() { return <View><Text>{TITLE}</Text></View>; }`;
    expect(errorOf(source).message).toContain(refused('T.home'));
  });

  it('is refused in a child component, a memo and a hook', () => {
    const child = `${declare}
function Title() { T.home = 'Start'; return <Text>{T.home}</Text>; }
export function App() { return <View><Title /></View>; }`;
    expect(errorOf(child).message).toContain(refused('T.home'));

    const wrapped = `${declare}
const Title = memo(() => { T.home = 'Start'; return <Text>{T.home}</Text>; });
export function App() { return <View><Title /></View>; }`;
    expect(errorOf(wrapped).message).toContain(refused('T.home'));

    const hook = `${declare}
function useTitle() { T.home = 'Start'; const [n] = useState(0); return n; }
export function App() { const n = useTitle(); return <View><Text>{T.home}{n}</Text></View>; }`;
    expect(errorOf(hook).message).toContain(refused('T.home'));

    const worked = `${declare}
export function App() {
  const n = useMemo(() => { T.home = 'Start'; return 1; }, []);
  return <View><Text>{T.home}{n}</Text></View>;
}`;
    expect(errorOf(worked).message).toContain(refused('T.home'));
  });

  it("is refused for a constant a component's body declares", () => {
    const object = `export function App() {
  const labels = {home: 'Home'};
  labels.home = 'Start';
  return <View><Text>{labels.home}</Text></View>;
}`;
    expect(errorOf(object).message).toContain(refused('labels.home', 'labels'));

    const list = `export function App() {
  const names = ['a'];
  names.push('b');
  return <View><Text>{names.length}</Text></View>;
}`;
    expect(errorOf(list).message).toContain(refused('names.push(…)', 'names'));
  });

  it.each([
    `export function App() {
  const [n, setN] = useState(0);
  return <View><Pressable onPress={() => { T.home = 'Start'; setN(n + 1); }}><Text>{T.home}{n}</Text></Pressable></View>;
}`,
    `export function App() {
  const [n, setN] = useState(0);
  useEffect(() => { T.home = 'Start'; setN(1); }, []);
  return <View><Text>{T.home}{n}</Text></View>;
}`,
    `function change() { T.home = 'Start'; }
export function App() {
  const [n, setN] = useState(0);
  return <View><Pressable onPress={() => { change(); setN(n + 1); }}><Text>{T.home}{n}</Text></Pressable></View>;
}`,
  ])('is refused in a handler, an effect and a helper as it was', source => {
    expect(errorOf(`${declare}\n${source}`).message).toContain(
      'AOT: a handler can only assign a `let`, a field or `ref.current`',
    );
  });
});

describe('a change to something that is not a constant the app shows', () => {
  const declare = "const T = {home: 'Home', about: 'About'};";
  const plain = programOf(`${declare}\n${TEXT.app('')}`);

  it.each([
    // An object no component reads.
    'const sizes = {mode: 1}; sizes.mode = 2;',
    "const names: string[] = []; names.push('a');",
    'const actions: any = {}; actions.run = () => {}; actions.run();',
    'function fill(given: any) { given.mode = 2; } fill({mode: 1});',
    "const hidden = {home: 'h'}; function fill(given: any) { given.home = 'x'; } fill(hidden); fill(hidden);",
    'const actions: any = {}; actions.run = () => { actions.done = true; }; actions.run();',
    // A copy of the constant.
    "const copy = {...T}; copy.home = 'Start';",
    'const sorted = Object.keys(T).sort(); sorted.reverse();',
    'const sorted = [...Object.keys(T)].sort();',
    // A function passed by its name that changes only what no component reads.
    "const hidden = [{home: 'h'}]; function fill(row: any) { row.home = 'x'; } hidden.forEach(fill);",
    "function change() { T.home = 'Start'; } setTimeout(change, 10);",
    // A function nothing calls as the app loads.
    "function change() { T.home = 'Start'; }",
    "const change = () => { T.home = 'Start'; };",
    // A name of its own that hides the constant.
    "function setUp() { const T = new Map<string, string>(); T.set('home', 'Start'); } setUp();",
    "function setUp(T: {home: string}) { T.home = 'Start'; } setUp({home: 'Home'});",
  ])('compiles to the same package: %s', code => {
    expect(programOf(`${declare}\n${code}\n${TEXT.app('')}`)).toBe(plain);
  });

  it('compiles a class field and a ref a handler sets', () => {
    const source = `class Counter { count = 1; labels = {home: 'Home'}; add() { this.count += 1; } }
const counter = new Counter();
export function App() {
  const taps = useRef(0);
  const [n, setN] = useState(counter.count);
  return (
    <View>
      <Pressable onPress={() => { taps.current += 1; counter.count = taps.current; counter.add(); setN(counter.count); }}>
        <Text>{n}{counter.labels.home}</Text>
      </Pressable>
    </View>
  );
}`;
    expect(() => compile(source)).not.toThrow();
  });
});
