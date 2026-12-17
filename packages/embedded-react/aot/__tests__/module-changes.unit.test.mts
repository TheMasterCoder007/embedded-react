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

// Module code that changes a class instance as the app loads. A package doesn't run it, so each way to write one is
// refused, and module code that changes nothing compiles to the same program as the app without it.

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD = `import {createContext, memo, useEffect, useState} from 'react';
import {AppRegistry, Keyboard, Pressable, screen, StyleSheet, Text, View} from 'embedded-react';
`;

const SERVICE = `
class Bus {
  handlers: (() => void)[] = [];
  named = new Map<string, () => void>();
  subscribe(handler: () => void) { this.handlers.push(handler); }
  name(handler: () => void) { this.named.set('a', handler); }
  publish() { this.handlers.forEach(handler => handler()); this.named.get('a')?.(); }
}
class Service {
  static made = 0;
  bus = new Bus();
  mode = 'light';
  count = 1;
  pos = {x: 1, y: 2};
  items = [1, 2];
  fixed = 4;
  set(mode: string) { this.mode = mode; }
  deep() { this.set('dark'); }
  next() { this.count += 1; return this.count; }
  getMode() { return this.mode; }
  log() { console.log('here'); }
  get half() { return this.count / 2; }
  set level(level: number) { this.count = level; }
  later() { setTimeout(() => this.set('dark'), 10); }
  touch() { this.pos = {x: 2, y: 3}; this.items.push(4); Service.made = 2; }
}
export const service = new Service();
`;

const APP = `
export function App() {
  const [mode, setMode] = useState(service.getMode());
  return (
    <View>
      <Pressable onPress={() => { service.set('dark'); service.next(); service.touch(); setMode(service.mode); }}>
        <Text>go</Text>
      </Pressable>
      <Text>{mode}{service.count}{service.fixed}{service.pos.x}{service.items.length}</Text>
    </View>
  );
}
`;

const sourceWith = (code: string): string => `${HEAD}${SERVICE}${code}${APP}`;

const programOf = (code: string): string =>
  Buffer.from(
    compilePackage(sourceWith(code), 'app', OPTIONS).program,
  ).toString('hex');

const errorOf = (compile: () => unknown): AotError => {
  try {
    compile();
  } catch (error) {
    return error as AotError;
  }
  throw new Error('it compiled');
};

const refusalOf = (code: string): AotError =>
  errorOf(() => compilePackage(sourceWith(code), 'app', OPTIONS));

const changed = (field: string): string =>
  `"${field}" is changed at module level`;
const called = (call: string): string =>
  `${call}(…) changes an instance at module level`;

describe('module code that changes an instance', () => {
  it.each([
    // The change itself.
    ["service.mode = 'dark';", changed('service.mode')],
    ["service['mode'] = 'dark';", changed('service.mode')],
    ["(service as any).mode = 'dark';", changed('service.mode')],
    ["[service.mode] = ['dark'];", changed('service.mode')],
    ['service.count++;', changed('service.count')],
    ['service.count += 2;', changed('service.count')],
    ['service.level = 4;', changed('service.count')],
    ['service.fixed = 5;', changed('service.fixed')],
    ['Service.made = 3;', changed('Service.made')],
    ['service.pos.x = 4;', changed('service.pos')],
    ['service.items.push(3);', changed('service.items')],
    ['service.items.reverse();', changed('service.items')],
    ['service.items[0] = 3;', changed('service.items')],
    ['service.items.length = 0;', changed('service.items')],
    ['delete service.mode;', changed('service.mode')],
    ["Object.assign(service, {mode: 'dark'});", changed('service')],
    ['Object.assign(service.pos, {x: 4});', changed('service.pos')],
    // A method that makes it.
    ["service.set('dark');", changed('service.mode')],
    ["service?.set('dark');", called('service.set')],
    ["void service.set('dark');", changed('service.mode')],
    ['service.deep();', changed('service.mode')],
    ['service.later();', changed('service.mode')],
    ['service.bus.subscribe(() => {});', changed('service.bus.handlers')],
    ['service.bus.name(() => {});', changed('service.bus.named')],
    // Where it is written.
    ["if (screen.width > 100) service.set('dark');", changed('service.mode')],
    ["screen.width > 100 && service.set('dark');", changed('service.mode')],
    ["for (const mode of ['a']) service.set(mode);", changed('service.mode')],
    ["try { service.set('dark'); } catch {}", changed('service.mode')],
    ['const first = service.next();', changed('service.count')],
    ['export const first = service.next();', changed('service.count')],
    ['const label = `${service.next()}`;', changed('service.count')],
    ['console.log(service.next());', changed('service.count')],
    // A function the module calls.
    [
      "function setUp() { service.set('dark'); } setUp();",
      changed('service.mode'),
    ],
    [
      "const setUp = () => { service.set('dark'); }; const start = () => setUp(); start();",
      changed('service.mode'),
    ],
    ["(() => { service.set('dark'); })();", changed('service.mode')],
    [
      "async function setUp() { service.set('dark'); } void setUp();",
      changed('service.mode'),
    ],
    [
      "const actions = {start() { service.set('dark'); }}; actions.start();",
      changed('service.mode'),
    ],
    ["setTimeout(() => service.set('dark'), 0);", changed('service.mode')],
    [
      "function setUp() { service.set('dark'); } setTimeout(setUp, 0);",
      changed('service.mode'),
    ],
    ["['a'].forEach(mode => service.set(mode));", changed('service.mode')],
    [
      "Keyboard.addListener('keyboardDidShow', () => service.set('dark'));",
      changed('service.mode'),
    ],
    // Another name for the instance.
    ["const same = service; same.set('dark');", changed('service.mode')],
    [
      "const held = {service}; held.service.mode = 'a';",
      changed('service.mode'),
    ],
    ["let same = service; same.set('dark');", called('same.set')],
    ["for (const each of [service]) each.set('dark');", called('each.set')],
    ["for (const each of [service]) each.mode = 'a';", changed('each.mode')],
    ["[service].forEach(each => each.set('dark'));", called('each.set')],
    [
      'function setUp(given: Service) { given.deep(); } setUp(service);',
      called('given.deep'),
    ],
    // A function called more than once, or that shares a name with its caller's.
    [
      'function setUp(given: any) { given.deep(); } setUp({deep() {}}); setUp(service);',
      called('given.deep'),
    ],
    [
      'function start() { setUp(); } function setUp() { service.deep(); } { const setUp = () => {}; start(); }',
      changed('service.mode'),
    ],
    [
      'function start() { setUp(); } function setUp() { service.deep(); } ' +
        'function run(setUp: () => void) { start(); } run(() => {});',
      changed('service.mode'),
    ],
    [
      'function start() { const inner = () => last(); const last = () => service.deep(); inner(); } start();',
      changed('service.mode'),
    ],
  ])('%s', (code, message) => {
    expect(refusalOf(code).message).toContain(`AOT: ${message}`);
  });

  it('points at the module code, not the method it calls', () => {
    const error = refusalOf('function setUp() { service.deep(); }\nsetUp();\n');
    const line = sourceWith('').split('\n').indexOf('export function App() {');
    expect(error.message).toContain(`at App.tsx:${line + 1}:1`);
    expect(error.message).toContain('setUp();');
  });

  it('says where a value and a callback go instead', () => {
    expect(refusalOf("service.set('dark');").aotHint).toContain(
      'Give the field its value in the class or through its constructor',
    );
    expect(refusalOf('service.bus.subscribe(() => {});').aotHint).toContain(
      'Add the callback in an effect.',
    );
  });

  it('refuses it in an imported file, where it is written', () => {
    const error = errorOf(() =>
      compilePackage(
        `${HEAD}import {service} from './service';\n${APP}`,
        'app',
        {
          ...OPTIONS,
          sourceFiles: {'service.ts': `${SERVICE}service.set('dark');\n`},
        },
      ),
    );
    expect(error.message).toContain(changed('service.mode'));
    expect(error.message).toContain('service.ts');
  });
});

const FUNCTIONS =
  'function change() { service.deep(); } function log() { service.log(); } ';

// Ways to hold a function. FUNCTION stands for the one held, and the second part reads it back.
const HOLDS: [string, string][] = [
  ['', 'FUNCTION'],
  ['const run = FUNCTION;', 'run'],
  ['const first = FUNCTION; const run = first;', 'run'],
  ['let run: any; run = FUNCTION;', 'run'],
  ['const run = FUNCTION as () => void;', 'run'],
  ['const {run} = {run: FUNCTION};', 'run'],
  ['const actions = {run: FUNCTION, other: log};', 'actions.run'],
  ["const actions = {'run': FUNCTION};", "actions['run']"],
  ['const actions = {run: FUNCTION}; const {run: go} = actions;', 'go'],
  ['const actions = {run: FUNCTION}; const same = actions;', 'same.run'],
  ['const actions = {deep: {run: FUNCTION}};', 'actions.deep.run'],
  ['const actions = {...{run: FUNCTION}};', 'actions.run'],
  ['const actions: any = {}; actions.run = FUNCTION;', 'actions.run'],
  ['const actions = {get run() { return FUNCTION; }};', 'actions.run'],
  ['const all = [log, FUNCTION];', 'all[1]'],
  ['const [run] = [FUNCTION];', 'run'],
  ['const all: any[] = []; all.push(FUNCTION);', 'all[0]'],
  ['', '(screen.width > 1 ? FUNCTION : log)'],
  ['const run = null ?? FUNCTION;', 'run'],
  ['const run = FUNCTION.bind(null);', 'run'],
  ['const run = () => FUNCTION();', 'run'],
  ['function make() { return FUNCTION; }', 'make()'],
  ['const make = (given: any) => () => given();', 'make(FUNCTION)'],
  ["const byName = new Map([['run', FUNCTION]]);", "byName.get('run')!"],
];

// Ways to run one as the app loads. HELD stands for how it is read.
const RUNS = [
  'HELD();',
  'HELD?.();',
  'HELD.call(null);',
  'setTimeout(HELD, 0);',
  '[1].forEach(HELD);',
  '[HELD].forEach(each => each());',
  'for (const each of [HELD]) each();',
  'function start(given: any) { given(); } start(HELD);',
  'function start(given: any) { const inner = () => given(); inner(); } start(log); start(HELD);',
  'function start({run}: any) { run(); } start({run: HELD});',
  'function start(given: any = HELD) { given(); } start();',
  'function start(...given: any[]) { given[0](); } start(HELD);',
  'function start() { const inner = HELD; inner(); } start();',
];

describe('a function held some other way', () => {
  const cases = HOLDS.flatMap(([hold, held]) =>
    RUNS.map((run): [string, string] => [hold, run.replace('HELD', held)]),
  );
  const codeOf = ([hold, run]: [string, string], name: string): string =>
    `${FUNCTIONS}${hold} ${run}`.replaceAll('FUNCTION', name);

  it.each(cases)(
    'is refused when it changes an instance: %s %s',
    (hold, run) => {
      expect(refusalOf(codeOf([hold, run], 'change')).message).toContain(
        changed('service.mode'),
      );
    },
  );

  const plain = programOf('');
  it.each(cases)('compiles when it changes none: %s %s', (hold, run) => {
    expect(programOf(codeOf([hold, run], 'log'))).toBe(plain);
  });

  it.each([
    'const actions = {run: change, stop: log}; actions.stop();',
    'const actions = {run: change, stop: log}; const {stop} = actions; stop();',
    'const all = [change, log]; all[1]();',
    'console.log([change].length, {change});',
    'const run = change; { const run = log; run(); }',
    'function start(change: any) { change(); } start(log);',
    'const run = change; const Card = memo(() => { useEffect(run, []); return <View />; });',
    'const on = {press: change}; const button = <Pressable onPress={on.press} />;',
    // Names that read themselves.
    'const first: any = () => second(); const second: any = () => first(); first();',
    'function grow(given: any) { grow([given]); } grow(log);',
    'function start(given: any) { start(() => given()); } start(log);',
  ])('compiles when the one run is another: %s', code => {
    expect(programOf(FUNCTIONS + code)).toBe(plain);
  });
});

// Ways to hold an instance, and how it is read back.
const INSTANCE_HOLDS: [string, string][] = [
  ['', 'service'],
  ['let held: any; held = service;', 'held'],
  ['let held: any = null; held ??= service;', 'held'],
  ['const all: any[] = []; all.push(service);', 'all[0]'],
  ['const all: any[] = []; all[0] = service;', 'all[0]'],
  ['const all: any[] = []; all.unshift(service); const [held] = all;', 'held'],
  ['const all: any[] = []; const same = all; same.push(service);', 'all[0]'],
  [
    'const all: any[] = []; function add(each: any) { all.push(each); } add(service);',
    'all[0]',
  ],
  [
    'const all: any[] = []; function add(list: any) { list.push(service); } add(all);',
    'all[0]',
  ],
  ['const actions: any = {}; actions.held = service;', 'actions.held'],
  [
    'const actions: any = {deep: {}}; actions.deep.held = service;',
    'actions.deep.held',
  ],
  [
    'const actions: any = {}; Object.assign(actions, {held: service});',
    'actions.held',
  ],
  ['const {deep: {held}} = {deep: {held: service}};', 'held'],
  [
    "const byName = new Map<string, any>(); byName.set('a', service);",
    "byName.get('a')",
  ],
  ['function find() { return service; }', 'find()'],
  ['const all = [1].map(() => service);', 'all[0]'],
  ['const held: any = screen.width > 1 ? service : null;', 'held'],
];

const INSTANCE_CHANGES = [
  "HELD.set('dark');",
  "HELD?.set('dark');",
  "HELD.mode = 'dark';",
  'HELD.pos.x = 4;',
  'HELD.items.push(3);',
  "[HELD].forEach((each: any) => each.set('dark'));",
  "setTimeout(() => HELD.set('dark'), 0);",
];

describe('an instance held some other way', () => {
  const casesOf = (runs: string[]): [string, string][] =>
    INSTANCE_HOLDS.flatMap(([hold, held]) =>
      runs.map((run): [string, string] => [hold, run.replace('HELD', held)]),
    );

  it.each(casesOf(INSTANCE_CHANGES))('is not changed: %s %s', (hold, run) => {
    expect(refusalOf(`${hold} ${run}`).message).toContain('at module level');
  });

  it.each(
    casesOf(['console.log(HELD.getMode());', 'console.log(HELD.count);']),
  )('is read: %s %s', (hold, run) => {
    expect(() =>
      compilePackage(sourceWith(`${hold} ${run}`), 'app', OPTIONS),
    ).not.toThrow();
  });

  it('is found by a timer that runs after it is stored', () => {
    const code =
      "let held: any; setTimeout(() => held.set('dark'), 0); held = service;";
    expect(refusalOf(code).message).toContain('at module level');
  });

  it.each([
    "const cache = new Map<string, any>(); cache.set('a', service); cache.set('b', 1);",
    'const held: any = {service, mode: 1}; held.mode = 2;',
    'const held: any = {service}; held.service = null;',
    'const all: any[] = []; all.push(service); all.length = 0;',
    'const ring: any = {service}; ring.self = ring; console.log(ring.self.self.service.getMode());',
    "const copies = [service].map(each => ({mode: each.mode})); copies[0].mode = 'dark';",
    "const held = {mode: 'a', go() { this.mode = 'b'; }}; console.log(service.mode); held.go();",
  ])('leaves what holds it alone: %s', code => {
    expect(() =>
      compilePackage(sourceWith(code), 'app', OPTIONS),
    ).not.toThrow();
  });
});

// Methods that change another instance than their own. The panel is an instance of each class.
const PANELS: [string, string][] = [
  ['class Panel { run() { change(); } }', ''],
  ["class Panel { run() { service.set('dark'); } }", ''],
  [
    "class Panel { run() { const inner = () => { service.mode = 'a'; }; inner(); } }",
    '',
  ],
  ['class Panel { run() { this.next(); } next() { change(); } }', ''],
  ["class Panel { run = () => service.set('dark'); }", ''],
  [
    'class Panel { constructor(readonly inner: Service) {} run() { this.inner.deep(); } }',
    'service',
  ],
  [
    'class Panel { constructor(readonly done: () => void) {} run() { this.done(); } }',
    '() => service.deep()',
  ],
  ['class Base { run() { change(); } } class Panel extends Base {}', ''],
];

describe('a method that changes another instance', () => {
  const codeOf = (panel: string, given: string, run: string): string =>
    `${FUNCTIONS}${panel} const panel = new Panel(${given}); ${run}`;

  it.each(
    PANELS.flatMap(([panel, given]) =>
      [
        'panel.run();',
        'panel?.run();',
        'let same = panel; same.run();',
        'for (const each of [panel]) each.run();',
      ].map((run): [string, string, string] => [panel, given, run]),
    ),
  )('is refused however it is reached: %s (%s) %s', (panel, given, run) => {
    expect(refusalOf(codeOf(panel, given, run)).message).toContain(
      'at module level',
    );
  });

  it('is refused in a getter', () => {
    const panel = 'class Panel { get size() { change(); return 1; } }';
    expect(
      refusalOf(codeOf(panel, '', 'console.log(panel?.size);')).message,
    ).toContain(changed('service.mode'));
  });

  it.each([
    // A stored callback is empty as the app loads, since adding one there is refused.
    [
      'class Panel { done: (() => void) | null = null; on(done: () => void) { this.done = done; } run() { this.done?.(); } }',
      '',
    ],
    [
      'class Panel { all: (() => void)[] = []; on(done: () => void) { this.all.push(done); } run() { this.all.forEach(done => done()); } }',
      '',
    ],
    ['class Panel { run() { log(); return service.mode; } }', ''],
    [
      'class Panel { constructor(readonly inner: Service) {} run() { return this.inner.mode; } }',
      'service',
    ],
    [
      "class Panel { constructor(readonly done: () => void) {} run() { return 'a'; } }",
      '() => service.deep()',
    ],
    [
      'class Panel { count = 1; run(): number { return this.other(); } other(): number { return this.count; } }',
      '',
    ],
  ])('compiles when it changes none: %s (%s)', (panel, given) => {
    const runs = [
      'panel.run();',
      'panel?.run();',
      'for (const each of [panel]) each.run();',
    ];
    for (const run of runs) {
      expect(() =>
        compilePackage(sourceWith(codeOf(panel, given, run)), 'app', OPTIONS),
      ).not.toThrow();
    }
  });
});

describe('module code that changes no instance', () => {
  const plain = programOf('');

  it.each([
    'service.getMode();',
    'service.log();',
    'service.mode;',
    'service.bus.publish();',
    'const mode = service.getMode();',
    'console.log(service.half, service.getMode());',
    'setTimeout(() => console.log(service.getMode()), 5);',
    'for (const each of [service]) console.log(each.getMode());',
    "AppRegistry.registerComponent('app', () => App);",
    // A function nothing calls as the app loads.
    "const change = () => service.set('dark');",
    "const actions = {start() { service.set('dark'); }};",
    "const Context = createContext({start: () => service.set('dark')});",
    "const Card = memo(() => { useEffect(() => { service.set('a'); }, []); return <View />; });",
    "const button = <Pressable onPress={() => service.set('dark')} />;",
    // Something else with a member of the same name.
    "const cache = new Map<string, number>(); cache.set('a', service.count);",
    'const sizes = {mode: 1}; sizes.mode = 2;',
    "function set() { service.set('a'); } function run(set: () => void) { set(); } run(() => {});",
    // A function called more than once, with nothing that holds an instance.
    'function setUp(given: any) { given.deep(); } setUp({deep() {}}); setUp(new Map());',
    'function setUp(n: number) { if (n > 0) setUp(n - 1); } setUp(1); setUp(2);',
    'function start() { const setUp = () => {}; setUp(); } function setUp() { service.deep(); } start();',
  ])('%s', code => {
    expect(programOf(code)).toBe(plain);
  });
});
