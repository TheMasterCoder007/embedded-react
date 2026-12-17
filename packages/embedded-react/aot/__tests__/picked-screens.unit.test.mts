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
import {parseExpression} from '@babel/parser';
import {compilePackage} from '../compile.mts';
import {isComponent} from '../compiler/component-returns.mts';
import type {FunctionNode} from '../compiler/types.mts';

// Screens picked by an early return, a `switch` and a constant table. Each compiles to the program the conditional it
// stands for does. What the forms show is checked in both flows by the screens frames.

const TSX = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {createContext, useContext, useEffect, useState} from 'react';\n" +
  "import {Alert, Pressable, Text, View} from 'embedded-react';\n" +
  'const Wide = createContext(1);\n' +
  'function Home({go}: any) { return <View><Pressable onPress={go}><Text>home</Text></Pressable></View>; }\n' +
  'function About({go}: any) {\n' +
  '  const [count, setCount] = useState(0);\n' +
  '  return <View><Pressable onPress={() => setCount(count + 1)}><Text>about {count}</Text></Pressable>' +
  '<Pressable onPress={go}><Text>go</Text></Pressable></View>;\n' +
  '}\n' +
  'function Help({go}: any) { return <Pressable onPress={go}><Text>help</Text></Pressable>; }\n';

const program = (source: string): string =>
  Buffer.from(compilePackage(HEAD + source, 'app', TSX).program).toString(
    'hex',
  );

/** The message a compile fails with, or null when it passes. */
const failure = (source: string): string | null => {
  try {
    compilePackage(HEAD + source, 'app', TSX);
  } catch (error) {
    return (error as Error).message;
  }
  return null;
};

describe('what a component returns', () => {
  const HOME = '<Home go={go} />';
  const ABOUT = '<About go={go} />';
  const HELP = '<Help go={go} />';

  /** A component's body, and the conditional it runs as. */
  const FORMS: [string, string, string][] = [
    [
      'an early return',
      `if (page === 'home') { return ${HOME}; } return ${ABOUT};`,
      `page === 'home' ? ${HOME} : ${ABOUT}`,
    ],
    [
      'several early returns',
      `if (page === 'home') return ${HOME}; if (page === 'about') return ${ABOUT}; return ${HELP};`,
      `page === 'home' ? ${HOME} : page === 'about' ? ${ABOUT} : ${HELP}`,
    ],
    [
      'an else if chain',
      `if (page === 'home') return ${HOME}; else if (page === 'about') { return ${ABOUT}; } else return ${HELP};`,
      `page === 'home' ? ${HOME} : page === 'about' ? ${ABOUT} : ${HELP}`,
    ],
    [
      'an early return of nothing',
      `if (page === 'help') return null; return ${HOME};`,
      `page === 'help' ? null : ${HOME}`,
    ],
    [
      'an `if` with no return after it',
      `if (page === 'home') return ${HOME}; return null;`,
      `page === 'home' && ${HOME}`,
    ],
    [
      'an `if` in an `if` that runs on',
      `if (page !== 'help') { if (page === 'about') return ${ABOUT}; } return ${HOME};`,
      `page !== 'help' && page === 'about' ? ${ABOUT} : ${HOME}`,
    ],
    [
      'both sides running on',
      `if (page !== 'help') { if (page === 'about') return ${ABOUT}; } else { if (page === 'help') return ${HELP}; } ` +
        `return ${HOME};`,
      `page !== 'help' && page === 'about' ? ${ABOUT} : !(page !== 'help') && page === 'help' ? ${HELP} : ${HOME}`,
    ],
    [
      'an early return before a const',
      `if (page === 'home') return ${HOME}; const isHelp = page === 'help'; return isHelp ? ${HELP} : ${ABOUT};`,
      `page === 'home' ? ${HOME} : page === 'help' ? ${HELP} : ${ABOUT}`,
    ],
    [
      'a test that folds around one that does not',
      `if (2 > 1) { if (page === 'home') return ${HOME}; } return ${ABOUT};`,
      `page === 'home' ? ${HOME} : ${ABOUT}`,
    ],
    [
      'a returned ternary',
      `return page === 'home' ? ${HOME} : ${ABOUT};`,
      `page === 'home' ? ${HOME} : ${ABOUT}`,
    ],
    [
      'a switch',
      `switch (page) { case 'home': return ${HOME}; case 'about': return ${ABOUT}; default: return ${HELP}; }`,
      `page === 'home' ? ${HOME} : page === 'about' ? ${ABOUT} : ${HELP}`,
    ],
    [
      'a switch with shared cases and blocks',
      `switch (page) { case 'home': case 'start': { return ${HOME}; } default: return ${ABOUT}; }`,
      `page === 'home' || page === 'start' ? ${HOME} : ${ABOUT}`,
    ],
    [
      'a switch before a return',
      `switch (page) { case 'home': return ${HOME}; case 'x': break; case 'about': return ${ABOUT}; } return ${HELP};`,
      `page === 'home' ? ${HOME} : page === 'about' ? ${ABOUT} : ${HELP}`,
    ],
    [
      'a switch in an early return',
      `if (page !== 'help') { switch (page) { case 'home': return ${HOME}; default: return ${ABOUT}; } } return ${HELP};`,
      `page !== 'help' ? (page === 'home' ? ${HOME} : ${ABOUT}) : ${HELP}`,
    ],
  ];

  const APP_STATE =
    "const [page, setPage] = useState('home'); const go = () => setPage(page === 'home' ? 'about' : page === 'about' ? " +
    "'help' : page === 'help' ? 'x' : 'start');";

  for (const [name, body, conditional] of FORMS) {
    it(`${name} is its conditional, where the component is used`, () => {
      const used = (rendered: string) =>
        `export function App() { ${APP_STATE} return <View>${rendered}<Text>foot</Text></View>; }`;
      expect(
        program(
          `function Screen({page, go}: any) { ${body} }\n` +
            used('<Screen page={page} go={go} />'),
        ),
      ).toBe(program(used(`{${conditional}}`)));
    });

    it(`${name} is its conditional, as the App`, () => {
      const direct = program(`export function App() { ${APP_STATE} ${body} }`);
      const returned = `${APP_STATE} return (${conditional});`;
      expect(direct).toBe(program(`export function App() { ${returned} }`));
      // Through a component and a provider, which add no node.
      expect(
        program(
          `function Screen({page, go}: any) { ${body} }\n` +
            `export function App() { ${APP_STATE} return <Wide.Provider value={2}>` +
            '<Screen page={page} go={go} /></Wide.Provider>; }',
        ),
      ).toBe(direct);
    });
  }

  it('builds one branch for a prop that is a constant', () => {
    expect(
      program(
        `function Screen({page, go}: any) { switch (page) { case 'home': return ${HOME}; default: return ${ABOUT}; } }\n` +
          `export function App() { ${APP_STATE} return <View><Screen page="home" go={go} /></View>; }`,
      ),
    ).toBe(
      program(
        `export function App() { ${APP_STATE} return <View>${HOME}</View>; }`,
      ),
    );
  });

  it('switches on a value worked out from state', () => {
    const app = (body: string) =>
      `export function App() { const [count, setCount] = useState(0); const go = () => setCount(count + 1); ${body} }`;
    expect(
      program(
        app(
          `switch (count % 2) { case 0: return ${HOME}; default: return ${ABOUT}; }`,
        ),
      ),
    ).toBe(program(app(`return count % 2 === 0 ? ${HOME} : ${ABOUT};`)));
  });

  it('raises an alert over an App that picks its screens', () => {
    expect(
      failure(
        "export function App() { const [page, setPage] = useState('home');\n" +
          "if (page === 'home') return <Home go={() => Alert.alert('Leave?', '', [{text: 'ok', onPress: () => setPage('x')}])} />;\n" +
          "return <Help go={() => setPage('home')} />; }",
      ),
    ).toBeNull();
  });

  it('picks inside a list row, under the node the row is', () => {
    const list = (row: string) =>
      'function Mark({on}: any) { if (on) return <Text>yes</Text>; return <Text>no</Text>; }\n' +
      'export function App() { const [items, setItems] = useState([{on: true}]);\n' +
      `return <View>{items.map((item, index) => ${row})}` +
      '<Pressable onPress={() => setItems([...items, {on: false}])}><Text>add</Text></Pressable></View>; }';
    expect(
      failure(list('<View key={index}><Mark on={item.on} /></View>')),
    ).toBeNull();
    expect(failure(list('<Mark key={index} on={item.on} />'))).toMatch(
      /<Mark> picks what it returns as the app runs, where one element is wanted/,
    );
    expect(
      failure(
        list(
          '{ if (item.on) return <Text>yes</Text>; return <Text>no</Text>; }',
        ),
      ),
    ).toMatch(/a list row must return one element/);
  });

  const body = (after: string) =>
    failure(`export function App() { ${APP_STATE} ${after} }`);

  it.each([
    ['useState', 'const [late, setLate] = useState(0);'],
    ['useEffect', 'useEffect(() => { setPage("x"); }, []);'],
    ['useContext', 'const late = useContext(Wide);'],
    ['a custom hook', 'const late = useLate();'],
  ])('refuses %s after an early return', (_, hook) => {
    const custom = 'function useLate() { return 1; }\n';
    for (const early of [
      `if (page === 'home') return ${HOME};`,
      `switch (page) { case 'home': return ${HOME}; }`,
    ]) {
      const message = failure(
        `${custom}export function App() { ${APP_STATE}\n${early}\n${hook}\nreturn ${ABOUT}; }`,
      );
      expect(message).toMatch(/a hook cannot be called after an early return/);
      // At the hook: the line after the early return.
      const line = (HEAD + custom).split('\n').length + 2;
      expect(message).toContain(`App.tsx:${line}:`);
    }
  });

  it('keeps a hook after a return decided at build time, and before one picked by state', () => {
    expect(
      body(
        `if (screen.width < 100) return ${HELP}; const [late, setLate] = useState(0); return ${ABOUT};`,
      ),
    ).toBeNull();
    expect(
      body(
        `useEffect(() => { setPage('x'); }, []); if (page === 'home') return ${HOME}; return ${ABOUT};`,
      ),
    ).toBeNull();
  });

  it.each([
    ['in a block', `{ if (page === 'home') return ${HOME}; }`],
    [
      'in a test that folds',
      `if (2 > 1) { if (page === 'home') return ${HOME}; }`,
    ],
    [
      'in the else of a test that folds',
      `if (1 > 2) {} else if (page === 'home') return ${HOME};`,
    ],
    [
      'in a case of a switch that folds',
      `switch (2) { case 2: if (page === 'home') return ${HOME}; }`,
    ],
    [
      'in a later case of a switch',
      `switch (page) { case 'x': break; case 'home': return ${HOME}; }`,
    ],
  ])('refuses a hook after an early return %s', (_, early) => {
    const message = /a hook cannot be called after an early return/;
    expect(
      body(`${early} useEffect(() => { setPage('x'); }, []); return ${ABOUT};`),
    ).toMatch(message);
    expect(
      body(`${early} const [late] = useState(0); return ${ABOUT};`),
    ).toMatch(message);
  });

  it.each([
    ['a function', 'function Empty() { return null; }', ''],
    ['an arrow', 'const Empty = () => null;', ''],
    ['one of undefined', 'function Empty() { return undefined; }', ''],
    [
      'one with two returns',
      'function Empty({on}: any) { if (on) return null; return null; }',
      "{page === 'home' ? null : null}",
    ],
  ])(
    'shows nothing for a component that only returns null, as %s',
    (_, empty, shown) => {
      const app = (child: string) =>
        "export function App() { const [page, setPage] = useState('home'); " +
        `const go = () => setPage('about'); return <View>${child}${HOME}</View>; }`;
      expect(
        program(`${empty}\n${app("<Empty on={page === 'home'} />")}`),
      ).toBe(program(app(shown)));
    },
  );

  it.each([
    ['Empty', '() => null', true],
    ['Empty', '() => { if (a) return null; }', false],
    ['Empty', '() => { a(); }', false],
    ['Empty', '() => 3', false],
    ['empty', '() => null', false],
    ['empty', '() => <View />', true],
  ])('reads %s, %s, as a component: %s', (name, source, expected) => {
    const parsed = parseExpression(source, {plugins: ['jsx']});
    expect(isComponent(name, parsed as FunctionNode)).toBe(expected);
  });

  it('refuses what a picked branch cannot run', () => {
    expect(
      body(
        `if (page === 'home') { const [a] = useState(1); return ${HOME}; } return ${ABOUT};`,
      ),
    ).toMatch(/a hook cannot be called under an `if` or a `switch`/);
    expect(
      body(
        `if (page === 'home') { const a = page; return ${HOME}; } return ${ABOUT};`,
      ),
    ).toMatch(/a branch picked by state can only return an element/);
    expect(body(`if (page === 'home') { go(); } return ${ABOUT};`)).toMatch(
      /a branch picked by state can only return an element/,
    );
    expect(body(`if (page === 'home') {} return ${ABOUT};`)).toMatch(
      /must return an element, or have a compile-time-constant test/,
    );
    expect(
      body(`if (page === 'home') return 'text'; return ${ABOUT};`),
    ).toMatch(/must return a single JSX element \(got StringLiteral\)/);
  });
});

describe('a component read from a table', () => {
  const GO = 'const go = () => setPage(KEY(page));';

  /** Each way to write the table, the state's start, and how each entry's key is compared. */
  const TABLES: Record<
    string,
    {before: string; start: string; next: string; read: string; keys: string[]}
  > = {
    'an object': {
      before: 'const SCREENS = {home: Home, about: About};\n',
      start: "'home'",
      next: "page === 'home' ? 'about' : 'home'",
      read: 'SCREENS[page]',
      keys: ["'home'", "'about'"],
    },
    'a typed object with quoted keys': {
      before:
        "const SCREENS: Record<string, any> = {'home': Home, 'about': About} as const;\n",
      start: "'home'",
      next: "page === 'home' ? 'about' : 'home'",
      read: 'SCREENS[page as keyof typeof SCREENS]',
      keys: ["'home'", "'about'"],
    },
    'an object by enum': {
      before:
        "enum Route { Home = 'h', About = 'a' }\n" +
        'const SCREENS = {[Route.Home]: Home, [Route.About]: About};\n',
      start: 'Route.Home',
      next: 'page === Route.Home ? Route.About : Route.Home',
      read: 'SCREENS[page]',
      keys: ['Route.Home', 'Route.About'],
    },
    'an array': {
      before: 'const SCREENS = [Home, About];\n',
      start: '0',
      next: 'page === 0 ? 1 : 0',
      read: 'SCREENS[page]',
      keys: ['0', '1'],
    },
    'a fallback': {
      before: 'const SCREENS = {home: Home, about: About};\n',
      start: "'home'",
      next: "page === 'home' ? 'about' : page === 'about' ? 'x' : 'home'",
      read: 'SCREENS[page] ?? Help',
      keys: ["'home'", "'about'"],
    },
  };

  /** What is named as the constant is, outside the component. */
  const HIDDEN: Record<string, string> = {
    nothing: '',
    'a component of the same name':
      'function Page() { return <Text>wrong</Text>; }\n',
    'a constant of the same name': "const Page = {Home: 'wrong'};\n",
  };

  /** Where the element is. */
  const USES: Record<string, (element: string, isChild: boolean) => string> = {
    'the root': element => `return ${element};`,
    'a child': (element, isChild) =>
      `return <View>${isChild ? `{${element}}` : element}<Text>foot</Text></View>;`,
    'a branch': element => `return <View>{on && ${element}}</View>;`,
    'an early return': element =>
      `if (on) return ${element}; return <Text>off</Text>;`,
  };

  for (const [tableName, table] of Object.entries(TABLES)) {
    for (const [hiddenName, hidden] of Object.entries(HIDDEN)) {
      for (const [useName, use] of Object.entries(USES)) {
        it(`${tableName}, hiding ${hiddenName}, as ${useName}`, () => {
          const app = (name: string, rendered: string) =>
            `${table.before}${hidden}export function App() {\n` +
            `const [page, setPage] = useState(${table.start}); const [on, setOn] = useState(true);\n` +
            `${GO.replace('KEY(page)', table.next)}\n${name}${rendered} }`;
          const fallback = table.read.includes('??')
            ? '<Help go={go} />'
            : 'null';
          const chain =
            `(page === ${table.keys[0]} ? <Home go={go} /> : page === ${table.keys[1]} ` +
            `? <About go={go} /> : ${fallback})`;
          expect(
            program(
              app(
                `const Page = ${table.read};\n`,
                use('<Page go={go} />', false),
              ),
            ),
          ).toBe(program(app('', use(chain, true))));
        });
      }
    }
  }

  const inApp = (body: string, before = '') =>
    failure(
      `const SCREENS = {home: Home, about: About};\n${before}` +
        "export function App() { const [page, setPage] = useState('home'); const go = () => setPage('about');\n" +
        `const Page = SCREENS[page];\n${body} }`,
    );

  it('writes out one used twice, and one inside another', () => {
    const boxes =
      'const Box = ({children}: any) => <View>{children}</View>;\n' +
      'const Row = ({children}: any) => <View>{children}<Text>r</Text></View>;\n' +
      'const FRAMES = {home: Box, about: Row};\n';
    expect(
      inApp(
        'const Frame = FRAMES[page]; return <Frame><Page go={go} /><Page go={go} /><Frame><Text>in</Text></Frame></Frame>;',
        boxes,
      ),
    ).toBeNull();
  });

  it('refuses a key or a component that means something else at the element', () => {
    expect(
      inApp(
        "return <View>{['home'].map(page => <Page key={page} go={go} />)}</View>;",
      ),
    ).toMatch(/"page" names something else here/);
    expect(
      inApp('const Home = 3; return <View><Page go={go} /></View>;'),
    ).toMatch(/"Home" names something else here/);
  });

  it.each([
    ['a constant', "const FIRST = 'home';\n", 'FIRST'],
    [
      'a constant made of another',
      "const A = 'ho';\nconst B = A + 'me';\n",
      'B',
    ],
    ['a field of a constant', "const KEYS = {first: 'home'};\n", 'KEYS.first'],
    ['a template', "const A = 'ho';\n", '`${A}me`'],
  ])('works out a key that is %s', (_, before, key) => {
    const app = (first: string) =>
      `${before}const SCREENS = {${first}: Home, about: About};\n` +
      "export function App() { const [page, setPage] = useState('home'); const go = () => setPage('about');\n" +
      'const Page = SCREENS[page]; return <Page go={go} />; }';
    expect(program(app(`[${key}]`))).toBe(program(app('home')));
  });

  it.each([
    [
      'a class field',
      "class Model { key = 'home'; }\nconst model = new Model();\n",
      'model.key',
    ],
    ['a call', "const first = () => 'home';\n", 'first()'],
    ['the time', '', 'Date.now()'],
    ['a constant of itself', 'const LOOP: any = LOOP;\n', 'LOOP'],
  ])('refuses a key that is %s', (_, before, key) => {
    expect(
      failure(
        `${before}const SCREENS: any = {[${key}]: Home, about: About};\n` +
          "export function App() { const [page, setPage] = useState('home');\n" +
          "const Page = SCREENS[page]; return <Page go={() => setPage('about')} />; }",
      ),
    ).toMatch(
      /a key of a table of components must be a constant string or number/,
    );
  });

  // JavaScript holds every key as text, so `1` and `'1'` read the same entry.
  /** Each way to write the keys of Home and About, and the text of each. */
  const KEYS: Record<string, [string, string, string]> = {
    numbers: ['{1: Home, 2: About}', '1', '2'],
    'quoted numbers': ["{'1': Home, '2': About}", '1', '2'],
    'computed numbers': ['{[ONE]: Home, [ONE + 1]: About}', '1', '2'],
    'an array': ['[Home, About]', '0', '1'],
    'negative numbers': ['{[-1]: Home, [-2]: About}', '-1', '-2'],
    'quoted negative numbers': ["{'-1': Home, '-2': About}", '-1', '-2'],
    fractions: ['{1.5: Home, 2.5: About}', '1.5', '2.5'],
    'a number written twice': ["{1: Help, '1': Home, 2: About}", '1', '2'],
    'a number and a word': ['{1: Home, about: About}', '1', 'about'],
    'numbers no number is written as': [
      "{'01': Home, '1e0': About}",
      '01',
      '1e0',
    ],
  };

  /** Each state a table is read by: its type, its start, and whether it holds text. */
  const STATES: Record<string, [string, string | null, boolean]> = {
    'a number': ['', null, false],
    'a string': ['', null, true],
    'a number or null': ['<number | null>', 'null', false],
    'a string or null': ['<string | null>', 'null', true],
    'a number or undefined': ['<number | undefined>', 'undefined', false],
  };

  for (const [keysName, [table, first, second]] of Object.entries(KEYS)) {
    for (const [stateName, [type, start, isText]] of Object.entries(STATES)) {
      it(`reads ${keysName} by ${stateName}`, () => {
        // A number only matches a key that is how JavaScript writes it, and never equals other text.
        const isNumber = (key: string) => String(Number(key)) === key;
        const written = (key: string) =>
          isText || !isNumber(key) ? `'${key}'` : key;
        const held = (key: string) =>
          isText || isNumber(key) ? written(key) : '1';
        const app = (before: string, body: string) =>
          `const ONE = 1;\n${before}export function App() {\n` +
          `const [page, setPage] = useState${type}(${start ?? held(first)});\n` +
          `const go = () => setPage(${held(second)});\n${body} }`;
        const choice =
          `page === ${written(first)} ? <Home go={go} /> : ` +
          `page === ${written(second)} ? <About go={go} /> : null`;
        const foot =
          '<Pressable onPress={() => go()}><Text>foot</Text></Pressable>';
        expect(
          program(
            app(
              `const SCREENS: any = ${table};\n`,
              `const Page = SCREENS[page]; return <View><Page go={go} />${foot}</View>;`,
            ),
          ),
        ).toBe(program(app('', `return <View>{${choice}}${foot}</View>;`)));
      });
    }
  }

  it('refuses the constant used as a value', () => {
    expect(
      inApp('return <View>{Page ? <Page go={go} /> : null}</View>;'),
    ).toMatch(
      /"Page" is a component read from a table, which can only be used as an element/,
    );
  });

  it.each([
    ['{home: Home, about: () => <Text>x</Text>}', /must name one/],
    ["{home: Home, about: 'About'}", /must name one/],
    ['{...MORE, home: Home}', /must list each of its entries/],
    ['{home: Home, about() { return <Text>x</Text>; }}', /must list each/],
  ])('refuses the table %s', (table, message) => {
    expect(
      failure(
        `const MORE = {about: About};\nconst SCREENS = ${table};\n` +
          "export function App() { const [page, setPage] = useState('home');\n" +
          "const Page = SCREENS[page]; return <Page go={() => setPage('about')} />; }",
      ),
    ).toMatch(message);
  });
});
