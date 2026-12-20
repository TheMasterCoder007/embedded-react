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
import type {ScalarState} from '../compiler/types.mts';

// Module-level state outside a class: a `let` that is set, and an object literal with methods.

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {memo, useEffect, useState} from 'react';\n" +
  "import {Pressable, StyleSheet, Text, View} from 'embedded-react';\n";

type Files = Record<string, string>;

/** An app with a `shown` state, a button for each handler, and more JSX after them. */
const appOf = (before: string, handlers: string[], jsx = '', hooks = '') =>
  `${HEAD}${before}export function App() {\n` +
  `  const [shown, setShown] = useState(0);\n${hooks}\n  return <View>` +
  handlers
    .map(
      handler =>
        `<Pressable onPress={() => {${handler}}}><Text>x</Text></Pressable>`,
    )
    .join('') +
  `${jsx}<Text>{shown}</Text></View>;\n}\n`;

const lower = (source: string, sourceFiles: Files = {}) =>
  lowerApp(source, resolveOptions({...OPTIONS, sourceFiles}));

const handlersOf = (source: string, sourceFiles: Files = {}) =>
  lower(source, sourceFiles).output.handlers.flatMap(handler =>
    handler.kind === 'callback' ? [handler.callback] : [],
  );

/** The fields a lowered function reads or sets, by the names the app writes. */
function fieldsIn(lowered: unknown, found = new Set<string>()): Set<string> {
  if (!lowered || typeof lowered !== 'object') return found;
  if (Array.isArray(lowered)) {
    lowered.forEach(each => fieldsIn(each, found));
    return found;
  }
  const record = lowered as Record<string, unknown>;
  if (record.field === true && typeof record.name === 'string') {
    found.add(record.name);
    return found;
  }
  for (const [key, value] of Object.entries(record)) {
    if (key !== 'loc' && key !== 'source') fieldsIn(value, found);
  }
  return found;
}

/** The app's field slots, as `name: kind`. */
const fieldSlots = (source: string, sourceFiles: Files = {}) =>
  lower(source, sourceFiles)
    .state.filter((state): state is ScalarState => state.kind === 'scalar')
    .flatMap(slot =>
      slot.field
        ? [`${slot.name}: ${slot.isBoolean ? 'bool' : slot.slotKind}`]
        : [],
    );

const programOf = (source: string, sourceFiles: Files = {}) =>
  Buffer.from(
    compilePackage(source, 'app', {...OPTIONS, sourceFiles}).program,
  ).toString('hex');

/** The message and hint a compile fails with. */
const failure = (source: string, sourceFiles: Files = {}): string => {
  try {
    compilePackage(source, 'app', {...OPTIONS, sourceFiles});
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

const OBJECT_COUNTER =
  'const counter = {\n' +
  '  value: 0,\n' +
  '  bump() {\n' +
  '    this.value += 1;\n' +
  '    return this.value;\n' +
  '  },\n' +
  '};\n';

describe('a module-level let', () => {
  it('is set from a handler and read after it', () => {
    const source = appOf('let hits = 0;\n', ['hits += 1; setShown(hits);']);
    const [handler] = handlersOf(source);
    expect([...fieldsIn(handler.body)]).toEqual(['hits']);
    expect(handler.updatesState).toBe(true);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is kept in a slot typed from what it starts as', () => {
    expect(
      fieldSlots(
        appOf(
          "let hits = 0;\nlet level = 0.5;\nlet armed = false;\nlet label = 'idle';\n",
          ["hits++; level *= 2; armed = !armed; label = 'busy';"],
        ),
      ),
    ).toEqual(['hits: int', 'level: float', 'armed: bool', 'label: string']);
  });

  it("doesn't render again when it is set", () => {
    const source = appOf(
      'let hits = 0;\n',
      ['hits += 1;', 'hits += 1; setShown(hits);'],
      '<Text>{hits}</Text>',
    );
    const [quiet, loud] = handlersOf(source);
    expect(quiet.updatesState).toBe(false);
    expect(loud.updatesState).toBe(true);
  });

  it.each([
    ['an effect', '', 'useEffect(() => { hits = 5; }, []);'],
    [
      'a timer',
      '',
      'useEffect(() => { const id = setInterval(() => { hits += 1; setShown(hits); }, 100); ' +
        'return () => clearInterval(id); }, []);',
    ],
    ['a helper', 'function bump() { hits += 1; return hits; }\n', ''],
  ])('is set from %s', (_, helper, hooks) => {
    const source = appOf(
      `let hits = 0;\n${helper}`,
      [helper ? 'setShown(bump());' : 'setShown(hits);'],
      '<Text>{hits}</Text>',
      hooks,
    );
    expect(fieldSlots(source)).toEqual(['hits: int']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('starts a state', () => {
    const source = appOf(
      'let hits = 4;\n',
      ['hits += 1;'],
      '<Text>{count}</Text>',
      'const [count] = useState(hits);',
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is a constant when nothing sets it', () => {
    const app = (kind: string) =>
      appOf(`${kind} hits = 3;\n`, ['setShown(hits);']);
    expect(fieldSlots(app('let'))).toEqual([]);
    expect(programOf(app('let'))).toBe(programOf(app('const')));
  });

  it.each([
    ['nothing reads it', 'let hits = 0;\nhits = 3;\n', 'setShown(1);'],
    [
      'only module code reads it',
      'let hits = 0;\nhits = 3;\nconsole.log(hits);\n',
      'setShown(1);',
    ],
    [
      'a function module code hands to a timer reads it',
      'let hits = 0;\nhits = 3;\nfunction log() { console.log(hits); }\nsetTimeout(log, 10);\n',
      'setShown(1);',
    ],
    [
      'a function only module code runs reads it',
      'let hits = 0;\nhits = 3;\nfunction log() { console.log(hits); }\nlog();\n',
      'setShown(1);',
    ],
  ])(
    'is left alone when only module code sets it and %s',
    (_, before, press) => {
      const source = appOf(before, [press]);
      expect(fieldSlots(source)).toEqual([]);
    },
  );

  // Module code isn't run, so the app would read the value the `let` was declared with.
  it.each([
    ['set', 'hits = 3;'],
    ['added to', 'hits += 3;'],
    ['counted up', 'hits++;'],
    ['set in a block', 'if (true) { hits = 3; }'],
  ])('is refused when module code has it %s and', (_, change) => {
    const READERS: [string, string][] = [
      ['', 'setShown(hits);'],
      ['function read() { return hits; }\n', 'setShown(read());'],
      ['const read = () => hits;\n', 'setShown(read());'],
      [
        'function inner() { return hits; }\nfunction read() { return inner(); }\n',
        'setShown(read());',
      ],
      [
        'const reader = {read() { return hits; }};\n',
        'setShown(reader.read());',
      ],
    ];
    for (const [reader, press] of READERS) {
      const message = failure(
        appOf(`let hits = 0;\n${change}\n${reader}`, [press]),
      );
      expect(message).toContain('"hits" is set at module level');
    }
    // Module code that keeps the value, or a function that reads it, hands it to the app.
    const KEPT = [
      'const twice = hits * 2;\n',
      'function read() { return hits; }\nconst same = read;\n',
      'function read() { return hits; }\nclass Store { get = read; }\n',
      'function read() { return hits; }\nexport const store = {get: read};\n',
    ];
    for (const kept of KEPT) {
      const message = failure(
        appOf(`let hits = 0;\n${change}\n${kept}`, ['setShown(1);']),
      );
      expect(message).toContain('"hits" is set at module level');
    }
    const shown = failure(
      appOf(`let hits = 0;\n${change}\n`, [], '<Text>{hits}</Text>'),
    );
    expect(shown).toContain('"hits" is set at module level');
  });

  it('keeps each name of one declaration', () => {
    expect(
      fieldSlots(
        appOf('let first = 1, hits = 0, last = 2;\n', [
          'hits += first; setShown(hits + last);',
        ]),
      ),
    ).toEqual(['hits: int']);
  });

  it('is shared with the file it is imported from', () => {
    const files = {
      'store.ts':
        'export let hits = 0;\nexport function bump() { hits += 1; }\n',
    };
    const source = appOf("import {bump, hits} from './store';\n", [
      'bump(); setShown(hits);',
    ]);
    expect(fieldSlots(source, files)).toEqual(['hits: int']);
    expect(() =>
      compilePackage(source, 'app', {...OPTIONS, sourceFiles: files}),
    ).not.toThrow();
  });

  it('is read by its name in an object written short', () => {
    const source = appOf('let hits = 0;\nconst pair = () => ({hits});\n', [
      'hits += 1; setShown(pair().hits);',
    ]);
    // An object from a helper isn't read by a key yet; the short form must not be what stops it.
    expect(failure(source)).toContain('unsupported member expression');
  });

  describe('refused', () => {
    it('with no starting value', () => {
      const message = failure(appOf('let hits;\n', ['hits = 1;']));
      expect(message).toContain('`let hits` is set but starts with no value');
      expect(message).toContain('let hits = 0');
    });

    it('when module code sets it too', () => {
      const message = failure(
        appOf('let hits = 0;\nhits = 2;\n', ['hits += 1;']),
      );
      expect(message).toContain('"hits" is set at module level');
      expect(message).toContain('App.tsx:4:1');
    });

    it('when module code calls a function that sets it', () => {
      const message = failure(
        appOf('let hits = 0;\nfunction reset() { hits = 0; }\nreset();\n', [
          'hits += 1;',
        ]),
      );
      expect(message).toContain('"hits" is changed at module level');
      expect(message).toContain('Give the `let` its value');
    });

    it.each([
      [
        'a component',
        'let renders = 0;\n',
        'renders += 1;',
        '<Text>{renders}</Text>',
      ],
      [
        'a memo component',
        'let renders = 0;\nconst Card = memo(() => { renders += 1; return <Text>{renders}</Text>; });\n',
        '',
        '<Card />',
      ],
      [
        'a memo component written as a function',
        'let renders = 0;\nconst Card = memo(function Card() { renders += 1; return <Text>{renders}</Text>; });\n',
        '',
        '<Card />',
      ],
      [
        'a component that is wrapped later',
        'let renders = 0;\nfunction Inner() { renders += 1; return <Text>{renders}</Text>; }\nconst Card = memo(Inner);\n',
        '',
        '<Card />',
      ],
      [
        'a custom hook written as an arrow function',
        'let renders = 0;\nconst useRenders = () => { renders += 1; return renders; };\n',
        'const count = useRenders();',
        '<Text>{count}</Text>',
      ],
      [
        'a custom hook',
        'let renders = 0;\nfunction useRenders() { renders += 1; return renders; }\n',
        'const count = useRenders();',
        '<Text>{count}</Text>',
      ],
    ])('when %s sets it as it renders', (_, before, hooks, jsx) => {
      const message = failure(appOf(before, ['setShown(1);'], jsx, hooks));
      expect(message).toContain('"renders" is set while a component renders');
    });

    it.each([
      [
        'a memo',
        'const label = useMemo(() => { hits += 1; return shown * 2; }, [shown]);',
        '<Text>{label}</Text>',
      ],
      ['a helper render calls', '', '<Text>{next()}</Text>'],
    ])('when %s sets it as it renders', (_, hooks, jsx) => {
      const message = failure(
        appOf(
          'let hits = 0;\nfunction next() { hits += 1; return hits; }\n',
          ['setShown(1);'],
          jsx,
          hooks,
        ).replace('{memo,', '{memo, useMemo,'),
      );
      expect(message).toContain('`let` "hits" can\'t be set in render');
    });

    it('when it holds a function', () => {
      const message = failure(
        appOf('let onDone = () => {};\n', [
          'onDone = () => { setShown(1); };',
          'onDone();',
        ]),
      );
      expect(message).toContain('`let onDone` holds a function and is set');
    });

    it('when it starts from what the build cannot work out', () => {
      const message = failure(
        appOf('let hits = Date.now();\n', ['hits += 1;']),
      );
      expect(message).toContain(
        'the starting value of `let hits` must be a compile-time constant',
      );
    });
  });
});

// A set `let`, from each place it can be declared, behind each closer binding of the same name, used each way a
// number is: the closest binding always decides.

type Source =
  'let' | 'exported let' | 'let among others' | 'let from another file';
type Closer =
  | 'none'
  | 'handler let'
  | 'handler const'
  | 'component const'
  | 'block let'
  | 'loop variable'
  | 'parameter';
type Use = 'read' | 'test' | 'add' | 'increment' | 'assign';

const SOURCES: Source[] = [
  'let',
  'exported let',
  'let among others',
  'let from another file',
];
const CLOSERS: Closer[] = [
  'none',
  'handler let',
  'handler const',
  'component const',
  'block let',
  'loop variable',
  'parameter',
];
const USES: Record<Use, string> = {
  read: 'setShown(hits);',
  test: 'if (hits > 3) { setShown(1); }',
  add: 'hits += 2;',
  increment: 'hits++;',
  assign: 'hits = 9;',
};

const TOUCH = 'function touch() { hits += 1; }\n';

/** The app for one case, or null when the use doesn't apply to the closer binding. */
function appFor(
  source: Source,
  closer: Closer,
  use: Use,
): {app: string; files: Files} | null {
  const isWrite = use !== 'read' && use !== 'test';
  // A const can't be written, and the compiler refuses a write to a loop's counter or to a parameter.
  const isFixed =
    closer === 'handler const' ||
    closer === 'component const' ||
    closer === 'loop variable' ||
    closer === 'parameter';
  if (isWrite && isFixed) return null;
  const statement = USES[use];
  const files: Files = {};
  let before = '';
  switch (source) {
    case 'let':
      before = `let hits = 0;\n${TOUCH}`;
      break;
    case 'exported let':
      before = `export let hits = 0;\n${TOUCH}`;
      break;
    case 'let among others':
      before = `let first = 1, hits = 0, last = 2;\n${TOUCH}`;
      break;
    case 'let from another file':
      before = "import {hits, touch} from './store';\n";
      files['store.ts'] = `export let hits = 0;\nexport ${TOUCH}`;
      break;
  }

  let hooks = '';
  let handler = statement;
  switch (closer) {
    case 'none':
      break;
    case 'handler let':
      handler = `let hits = 40; ${statement}`;
      break;
    case 'handler const':
      handler = `const hits = 40; ${statement}`;
      break;
    case 'component const':
      hooks = 'const hits = 40;';
      break;
    case 'block let':
      handler = `{ let hits = 40; ${statement} }`;
      break;
    case 'loop variable':
      handler = `for (let hits = 40; hits < 41; hits++) { ${statement} }`;
      break;
    case 'parameter':
      handler = `const use = (hits: number) => { ${statement} }; use(40);`;
      break;
  }
  // The first handler is the case; the second keeps the `let` set whatever hides it in the first.
  return {app: appOf(before, [handler, 'touch();'], '', hooks), files};
}

describe('a set let behind a closer binding of its name', () => {
  const cases = SOURCES.flatMap(source =>
    CLOSERS.flatMap(closer =>
      (Object.keys(USES) as Use[]).map((use): [Source, Closer, Use] => [
        source,
        closer,
        use,
      ]),
    ),
  ).filter(([source, closer, use]) => appFor(source, closer, use));

  it.each(cases)('%s, %s, %s', (source, closer, use) => {
    const {app, files} = appFor(source, closer, use)!;
    const [handler] = handlersOf(app, files);
    expect([...fieldsIn(handler.body)]).toEqual(
      closer === 'none' ? ['hits'] : [],
    );
    expect(() =>
      compilePackage(app, 'app', {...OPTIONS, sourceFiles: files}),
    ).not.toThrow();
  });
});

describe('a module-level object with methods', () => {
  it('compiles the counter as the class instance it could be written as', () => {
    const handlers = ['setShown(counter.bump());', 'counter.bump();'];
    const asObject = appOf(OBJECT_COUNTER, handlers);
    const asClass = appOf(
      'class Counter {\n  value = 0;\n  bump() {\n    this.value += 1;\n    return this.value;\n  }\n}\n' +
        'const counter = new Counter();\n',
      handlers,
    );
    expect(fieldSlots(asObject)).toEqual(['counter.value: int']);
    expect(programOf(asObject)).toBe(programOf(asClass));
    const [loud, quiet] = handlersOf(asObject);
    expect(loud.updatesState).toBe(true);
    expect(quiet.updatesState).toBe(false);
  });

  it.each([
    ['a method', 'bump() { this.value += this.step; }'],
    ['a function', 'bump: function () { this.value += this.step; }'],
    [
      'an arrow function that names the object',
      'bump: () => { counter.value += counter.step; }',
    ],
  ])('sets a member from %s', (_, member) => {
    const source = appOf(`const counter = {value: 0, step: 2, ${member}};\n`, [
      'counter.bump(); setShown(counter.value);',
    ]);
    const [handler] = handlersOf(source);
    expect([...fieldsIn(handler.body)]).toEqual(['counter.value']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('has getters and setters', () => {
    const source = appOf(
      'const counter = {\n  value: 0,\n  get doubled() { return this.value * 2; },\n' +
        '  set start(value: number) { this.value = value; },\n};\n',
      ['counter.start = 5; setShown(counter.doubled);'],
    );
    const [handler] = handlersOf(source);
    expect([...fieldsIn(handler.body)]).toEqual(['counter.value']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it.each([
    ['a method', 'constructor() { this.value = 5; }'],
    ['a function', 'constructor: function () { this.value = 5; }'],
    ['an arrow function', 'constructor: () => { counter.value = 5; }'],
    ['a method with a string key', "'constructor'() { this.value = 5; }"],
  ])(
    'keeps a member named constructor as %s that runs when called',
    (_, member) => {
      const source = appOf(`const counter = {value: 0, ${member}};\n`, [
        'counter.constructor(); setShown(counter.value);',
        'setShown(counter.value);',
      ]);
      const slot = lower(source).state.find(
        (state): state is ScalarState =>
          state.kind === 'scalar' && state.name === 'counter.value',
      );
      expect(slot?.initial).toBe(0);
      const [calls, reads] = handlersOf(source);
      const sets = (body: unknown) =>
        JSON.stringify(body).includes(
          '"kind":"setState","state":{"name":"counter.value"',
        );
      expect(sets(calls.body)).toBe(true);
      expect(sets(reads.body)).toBe(false);
      expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
    },
  );

  it.each([
    ['a value then a method', 'bump: 0, bump() { this.value += 10; }'],
    [
      'a method then a method',
      'bump() { this.value += 1; }, bump() { this.value += 10; }',
    ],
    [
      'a method then a function',
      'bump() { this.value += 1; }, bump: function () { this.value += 10; }',
    ],
    [
      'a method then an arrow function',
      'bump() { this.value += 1; }, bump: () => { counter.value += 10; }',
    ],
    [
      'a getter then a method',
      'get bump() { return 1; }, bump() { this.value += 10; }',
    ],
  ])('takes the last of a key written as %s', (_, members) => {
    const twice = appOf(`const counter = {value: 0, ${members}};\n`, [
      'counter.bump(); setShown(counter.value);',
    ]);
    const once = appOf(
      'const counter = {value: 0, bump() { this.value += 10; }};\n',
      ['counter.bump(); setShown(counter.value);'],
    );
    expect(programOf(twice)).toBe(programOf(once));
  });

  it('takes the last of a method then a value', () => {
    const source = appOf(
      'const counter = {value: 0, bump() { this.value += 1; }, bump: 3, go() { this.value += this.bump; }};\n',
      ['counter.go(); setShown(counter.bump);'],
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('keeps a getter and a setter of one name, and the last of each', () => {
    const source = appOf(
      'const counter = {\n  value: 0,\n  get level() { return 1; },\n' +
        '  set level(next: number) { this.value = next; },\n  get level() { return this.value * 2; },\n};\n',
      ['counter.level = 5; setShown(counter.level);'],
    );
    const [handler] = handlersOf(source);
    expect([...fieldsIn(handler.body)]).toEqual(['counter.value']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('takes the last value of a key written twice', () => {
    const source = appOf(
      'const counter = {value: 0, value: 1, bump() { this.value += 1; }};\n',
      ['counter.bump();'],
    );
    const slot = lower(source).state.find(
      (state): state is ScalarState =>
        state.kind === 'scalar' && state.name === 'counter.value',
    );
    expect(slot?.initial).toBe(1);
  });

  it('takes a named function that does not read its name', () => {
    const source = appOf(
      'function bump() { return 7; }\n' +
        'const counter = {value: 0, bump: function bump() { this.value += 1; }, ' +
        'seven: function seven() { return bump(); }};\n',
      ['counter.bump(); setShown(counter.seven());'],
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it.each([
    ['a method', '__proto__() { return 1; }'],
    ['a short member', '__proto__'],
  ])('takes a member named __proto__ written as %s', (_, member) => {
    const source = appOf(
      `const __proto__ = 2;\nconst counter = {count: 0, ${member}, bump() { this.count += 1; }};\n`,
      ['counter.bump(); setShown(counter.count);'],
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it.each([
    [
      'another object with methods',
      'child: {one: 0, bump() { this.one += 1; }}, child: {two: 0, grow() { this.two += 2; }}',
      'child: {two: 0, grow() { this.two += 2; }}',
      'app.child.grow(); setShown(app.child.two);',
    ],
    [
      'a plain value',
      'child: {one: 0, bump() { this.one += 1; }}, child: 2',
      'child: 2',
      'setShown(app.child + app.go());',
    ],
    [
      'a plain value, the first one that would be refused',
      'child: {one: 0, bump: () => this}, child: 2',
      'child: 2',
      'setShown(app.child + app.go());',
    ],
  ])(
    'takes the last of a key written twice, an object with methods then %s',
    (_, twice, once, press) => {
      const programOf = (members: string) =>
        compilePackage(
          appOf(`const app = {${members}, go() { return 1; }};\n`, [press]),
          'app',
          OPTIONS,
        ).program;
      expect(programOf(twice)).toEqual(programOf(once));
    },
  );

  it('takes a plain value under a key with a dot', () => {
    const source = appOf(
      "const app = {'a.b': 2, count: 0, bump() { this.count += this['a.b']; }};\n",
      ['app.bump(); setShown(app.count);'],
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is set by its members from outside', () => {
    const source = appOf(OBJECT_COUNTER, [
      'counter.value = 7; setShown(counter.value);',
    ]);
    expect(fieldSlots(source)).toEqual(['counter.value: int']);
  });

  it('folds a member nothing sets to a constant', () => {
    const source = appOf(
      'const counter = {value: 0, step: 2, bump() { this.value += this.step; }};\n',
      ['counter.bump();'],
    );
    expect(fieldSlots(source)).toEqual(['counter.value: int']);
  });

  it('holds another object with methods', () => {
    const source = appOf(
      "const app = {\n  name: 'a',\n  counter: {value: 0, bump() { this.value += 1; }},\n" +
        '  go() { this.counter.bump(); },\n};\n',
      ['app.go(); setShown(app.counter.value);'],
    );
    expect(fieldSlots(source)).toEqual(['app.counter.value: int']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is passed as a prop', () => {
    const source =
      `${HEAD}${OBJECT_COUNTER}` +
      'function Row({store}: {store: typeof counter}) {\n' +
      '  const [seen, setSeen] = useState(0);\n' +
      '  return <Pressable onPress={() => setSeen(store.bump())}><Text>{seen}</Text></Pressable>;\n}\n' +
      'export function App() {\n  return <View><Row store={counter} /></View>;\n}\n';
    expect(fieldSlots(source)).toEqual(['counter.value: int']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('comes from another file', () => {
    const files = {'store.ts': `export ${OBJECT_COUNTER}`};
    const source = appOf("import {counter} from './store';\n", [
      'setShown(counter.bump());',
    ]);
    expect(fieldSlots(source, files)).toEqual(['counter.value: int']);
    expect(() =>
      compilePackage(source, 'app', {...OPTIONS, sourceFiles: files}),
    ).not.toThrow();
  });

  it('with only functions is called like any other', () => {
    const source = appOf(
      'const math = {twice: (value: number) => value * 2, half(value: number) { return value / 2; }};\n',
      ['setShown(math.twice(shown) + math.half(4));'],
    );
    expect(fieldSlots(source)).toEqual([]);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('leaves an object with no function alone', () => {
    const source = appOf(
      "const LABELS = {home: 'Home', about: 'About'};\n",
      ['setShown(1);'],
      '<Text>{LABELS.home}</Text>',
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  describe('refused', () => {
    it('when an arrow function reads this', () => {
      const message = failure(
        appOf(
          'const counter = {value: 0, bump: () => { this.value += 1; }};\n',
          ['counter.bump();'],
        ),
      );
      expect(message).toContain(
        '"counter.bump" is an arrow function that reads `this`',
      );
      expect(message).toContain('Read counter by its name');
    });

    it('when a named function reads its own name', () => {
      const message = failure(
        appOf(
          'const counter = {value: 0, bump: function bump() { this.value += 1; return bump; }};\n',
          ['counter.bump();'],
        ),
      );
      expect(message).toContain(
        'function "bump" in object "counter" reads its own name',
      );
      expect(message).toContain('this.bump()');
    });

    it.each([
      [
        "an object's member named =",
        "const counter = {value: 0, '=': 1, bump() { this.value += 1; }};\n",
        '=',
      ],
      [
        "a class's member named =",
        "class Counter { value = 0; '=' = 1; bump() { this.value += 1; } }\nconst counter = new Counter();\n",
        '=',
      ],
      [
        "an object's member with :: in its name",
        "const counter = {value: 0, 'a::b': 1, bump() { this.value += 1; }};\n",
        'a::b',
      ],
      [
        "a class's member with :: in its name",
        "class Counter { value = 0; 'a::b' = 1; bump() { this.value += 1; } }\nconst counter = new Counter();\n",
        'a::b',
      ],
    ])('with %s', (_, before, name) => {
      const message = failure(appOf(before, ['counter.bump();']));
      expect(message).toContain(`a member can't be named "${name}"`);
    });

    it.each([
      [
        'beside the same path',
        "const app = {'a.b': {one: 0, bump() { this.one += 1; }}, a: {b: {two: 0, grow() { this.two += 2; }}, keep() { return 1; }}, go() { return 1; }};\n",
      ],
      [
        'on its own',
        "const app = {'a.b': {one: 0, bump() { this.one += 1; }}, go() { return 1; }};\n",
      ],
    ])(
      'with an object with methods under a key with a dot, %s',
      (_, before) => {
        const message = failure(appOf(before, ["app['a.b'].bump();"]));
        expect(message).toContain(
          'object "app" holds an object with methods under "a.b"',
        );
      },
    );

    it.each([
      ['__proto__: base'],
      ["'__proto__': base"],
      ['__proto__: base, __proto__() { return 1; }'],
      ['__proto__() { return 1; }, __proto__: base'],
    ])('when it sets its prototype with %s', member => {
      const message = failure(
        appOf(
          `const base = {value: 1};\nconst counter = {${member}, count: 0, bump() { this.count += 1; }};\n`,
          ['counter.bump();'],
        ),
      );
      expect(message).toContain(
        'object "counter" sets its prototype with __proto__',
      );
    });

    it('with a spread', () => {
      const message = failure(
        appOf(
          'const base = {value: 0};\nconst counter = {...base, bump() { this.value += 1; }};\n',
          ['counter.bump();'],
        ),
      );
      expect(message).toContain('object "counter" has methods and a spread');
    });

    it('with a computed name', () => {
      const message = failure(
        appOf(
          "const KEY = 'value';\nconst counter = {[KEY]: 0, bump() { this.value += 1; }};\n",
          ['counter.bump();'],
        ),
      );
      expect(message).toContain('a member with a computed name');
    });

    it('when a member is added after it is made', () => {
      const message = failure(appOf(OBJECT_COUNTER, ['counter.extra = 1;']));
      expect(message).toContain(
        '"counter.extra" is not a field or a method of object counter',
      );
    });

    it('when module code changes it', () => {
      const message = failure(
        appOf(`${OBJECT_COUNTER}counter.bump();\n`, ['counter.bump();']),
      );
      expect(message).toContain('"counter.value" is changed at module level');
      expect(message).toContain('where the object is written');
    });
  });
});
