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
import type {IrStmt} from '../compiler/ir/statements.mts';
import type {ScalarState} from '../compiler/types.mts';

// Class instances made at module level.

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, StyleSheet, Text, View} from 'embedded-react';\n";

const COUNTER =
  'class Counter {\n' +
  '  count = 0;\n' +
  '  next() {\n' +
  '    this.count += 1;\n' +
  '    return this.count;\n' +
  '  }\n' +
  '}\n' +
  'const counter = new Counter();\n';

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

const lower = (source: string, sourceFiles: Record<string, string> = {}) =>
  lowerApp(source, resolveOptions({...OPTIONS, sourceFiles}));

const handlersOf = (source: string) =>
  lower(source).output.handlers.flatMap(handler =>
    handler.kind === 'callback' ? [handler.callback] : [],
  );

const shape = (statements: IrStmt[]): unknown[] =>
  statements.flatMap((statement): unknown[] => {
    switch (statement.kind) {
      case 'if':
        return [
          {
            if: shape(statement.consequent),
            ...(statement.alternate ? {else: shape(statement.alternate)} : {}),
          },
        ];
      case 'block':
        return [{block: shape(statement.body)}];
      case 'loop':
        return [{loop: shape(statement.body)}];
      case 'setState':
      case 'setStateText':
        return [`set ${statement.state.name}`];
      case 'keepField':
        return [`keep ${statement.state.name}`];
      case 'debugName':
        return [];
      default:
        return [statement.kind];
    }
  });

/** The app's scalar slots, by name. */
const slotsOf = (source: string, sourceFiles?: Record<string, string>) =>
  new Map(
    lower(source, sourceFiles)
      .state.filter((state): state is ScalarState => state.kind === 'scalar')
      .map(state => [state.name, state]),
  );

/** The message and hint a compile fails with. */
const failure = (source: string): string => {
  try {
    compilePackage(source, 'app', OPTIONS);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

describe('a class instance made at module level', () => {
  it('compiles the counter: the method runs before the statement that reads it', () => {
    const source = appOf(COUNTER, ['setShown(counter.next());']);
    const [handler] = handlersOf(source);
    expect(shape(handler.body)).toEqual([
      'declareLocal',
      'set counter.count',
      'assignLocal',
      'set shown',
    ]);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('keeps a field in a slot typed from its starting value', () => {
    const slots = slotsOf(
      appOf(
        'class Box {\n' +
          "  count = 0; ratio = 0.5; on = false; name = 'idle'; at = {x: 0, y: 1.5};\n" +
          '  change() {\n' +
          "    this.count++; this.ratio *= 2; this.on = !this.on; this.name = 'busy';\n" +
          '    this.at.x += 1; this.at = {x: 2, y: 2.5};\n' +
          '  }\n}\nconst box = new Box();\n',
        ['box.change();'],
      ),
    );
    const kinds = [...slots].flatMap(([name, slot]) =>
      slot.field ? [`${name}: ${slot.isBoolean ? 'bool' : slot.slotKind}`] : [],
    );
    expect(kinds).toEqual([
      'box.count: int',
      'box.ratio: float',
      'box.on: bool',
      'box.name: string',
      'box.at.x: int',
      'box.at.y: float',
    ]);
  });

  it("doesn't render again when a field is set", () => {
    const source = appOf(
      COUNTER,
      ['counter.next();', 'setShown(counter.next());'],
      '<Text>{counter.count}</Text>',
    );
    const [quiet, loud] = handlersOf(source);
    expect(quiet.updatesState).toBe(false);
    expect(loud.updatesState).toBe(true);
    const slots = slotsOf(source);
    expect(slots.get('counter.count')!.isWatched).toBeFalsy();
    expect(slots.get('shown')!.isWatched).toBe(true);
  });

  it('reads what a field holds now, with no copy kept', () => {
    const [handler] = handlersOf(
      appOf(COUNTER, [
        'counter.count = 5; counter.count += 2; setShown(counter.count);',
      ]),
    );
    expect(shape(handler.body)).toEqual([
      'set counter.count',
      'set counter.count',
      'set shown',
    ]);
  });

  it('folds a field nothing sets to a constant', () => {
    const source = appOf(
      'class Theme {\n' +
        "  accent = '#3060c0';\n" +
        '  gap: number;\n' +
        '  constructor(gap: number, scale = 2) { this.gap = gap * scale; }\n' +
        '}\n' +
        'const GAP = 4;\n' +
        'const theme = new Theme(GAP);\n' +
        'const styles = StyleSheet.create({root: {padding: theme.gap, borderColor: theme.accent}});\n',
      [],
      '<View style={styles.root} />',
    );
    expect([...slotsOf(source).keys()]).toEqual(['shown']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('sets a field inside a loop without an updater', () => {
    const [handler] = handlersOf(
      appOf(
        'class Sum {\n' +
          '  total = 0;\n' +
          '  upTo(count: number) {\n' +
          '    this.total = 0;\n' +
          '    for (let step = 1; step <= 3; step++) { this.total += step * count; }\n' +
          '    return this.total;\n' +
          '  }\n}\nconst sum = new Sum();\n',
        ['setShown(sum.upTo(2));'],
      ),
    );
    expect(shape(handler.body)).toEqual([
      'declareLocal',
      'set sum.total',
      'declareLocal',
      {loop: ['set sum.total']},
      'assignLocal',
      'set shown',
    ]);
  });

  it('gives `return this.id++` the value from before it', () => {
    const [handler] = handlersOf(
      appOf(
        'class Ids { last = 0; take() { return this.last++; } }\nconst ids = new Ids();\n',
        ['setShown(ids.take());'],
      ),
    );
    expect(shape(handler.body)).toEqual([
      'declareLocal',
      'declareLocal',
      'set ids.last',
      'assignLocal',
      'set shown',
    ]);
  });

  it('compiles getters, setters, private fields, statics and a class that extends another', () => {
    const source = appOf(
      'class Shape {\n' +
        '  static moved = 0;\n' +
        '  #sides: number;\n' +
        '  constructor(sides: number) { this.#sides = sides; }\n' +
        "  describe() { return 'sides ' + this.#sides; }\n" +
        '  static count() { return Shape.moved; }\n' +
        '}\n' +
        'class Square extends Shape {\n' +
        '  private size = 1;\n' +
        '  constructor() { super(4); }\n' +
        "  describe() { return 'square, ' + super.describe(); }\n" +
        '  get area() { return this.size * this.size; }\n' +
        '  set side(value: number) { this.size = value; Shape.moved++; }\n' +
        '}\n' +
        'const square = new Square();\n',
      ['square.side = 3; setShown(square.area + Shape.count());'],
      '<Text>{square.describe()}</Text>',
    );
    const [handler] = handlersOf(source);
    expect(shape(handler.body)).toEqual([
      {block: ['set square.size', 'set Shape.moved']},
      'set shown',
    ]);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('reaches an instance kept in a field, passed in or made there', () => {
    const [handler] = handlersOf(
      appOf(
        'class Bus { sent = 0; publish(count: number) { this.sent += count; } }\n' +
          'class Log { lines = 0; add() { this.lines++; } }\n' +
          'class Service {\n' +
          '  log = new Log();\n' +
          '  constructor(private bus: Bus, private step: number) {}\n' +
          '  go() { this.bus.publish(this.step); this.log.add(); }\n' +
          '}\n' +
          'const bus = new Bus();\n' +
          'const service = new Service(bus, 3);\n',
        ['service.go(); setShown(bus.sent + service.log.lines);'],
      ),
    );
    expect(shape(handler.body)).toEqual([
      {block: ['set bus.sent']},
      'set service.log.lines',
      'set shown',
    ]);
  });

  it('calls a function kept in a field, and passes it as a handler', () => {
    const source =
      `${HEAD}class Flag {\n  on = false;\n  flip = () => { this.on = !this.on; };\n}\n` +
      'const flag = new Flag();\n' +
      'export function App() {\n' +
      "  return <Pressable onPress={flag.flip}><Text>{flag.on ? 'on' : 'off'}</Text></Pressable>;\n}\n";
    const [handler] = handlersOf(source);
    expect(shape(handler.body)).toEqual(['set flag.on']);
  });

  it('gives an assignment to a setter the value assigned, not what the getter reads', () => {
    const [handler] = handlersOf(
      appOf(
        'class Gain {\n  kept = 0;\n  get level() { return this.kept; }\n' +
          '  set level(to: number) { this.kept = to * 2; }\n' +
          '  put(to: number) { return (this.level = to); }\n}\nconst gain = new Gain();\n',
        ['setShown(gain.put(3));'],
      ),
    );
    expect(shape(handler.body)).toEqual([
      'declareLocal',
      'declareLocal',
      {block: ['set gain.kept']},
      'assignLocal',
      'set shown',
    ]);
    // The value handed to the setter is kept and returned.
    expect(handler.body[1]).toMatchObject({
      kind: 'declareLocal',
      initializer: {kind: 'number', value: 3},
    });
    expect(handler.body[3]).toMatchObject({
      kind: 'assignLocal',
      value: {kind: 'local', local: {source: {kind: 'number', value: 3}}},
    });
  });

  it('calls a `function` kept in a field with the instance as its `this`', () => {
    const [handler] = handlersOf(
      appOf(
        'class Flag { on = false; flip = function (this: Flag) { this.on = !this.on; }; }\n' +
          'const flag = new Flag();\n',
        ['flag.flip();'],
      ),
    );
    expect(shape(handler.body)).toEqual(['set flag.on']);
  });

  it('reaches an instance a static field makes', () => {
    const source = appOf(
      'class Bus { sent = 0; send() { this.sent++; return this.sent; } }\n' +
        'class Hub { static bus = new Bus(); }\n',
      ['setShown(Hub.bus.send());'],
    );
    expect(slotsOf(source).get('Hub.bus.sent')).toMatchObject({
      slotKind: 'int',
      initial: 0,
    });
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('works out statics and instances in the order the module makes them', () => {
    const source = appOf(
      'class Bus { sent = 0; send() { this.sent++; return this.sent; } }\n' +
        'const bus = new Bus();\n' +
        'class Base { static step = 2; }\n' +
        'class Hub extends Base { static service = bus; static twice = Hub.step * 2; }\n',
      ['setShown(Hub.service.send() + Hub.twice);'],
    );
    expect([...slotsOf(source).keys()]).toEqual(['shown', 'bus.sent']);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('gives a parameter its default when the argument is undefined', () => {
    const slots = slotsOf(
      appOf(
        'class Counter {\n  count = 0;\n  step: number;\n' +
          '  constructor(step = 2) { this.step = step; this.count = step * 10; }\n' +
          '  next() { this.count += this.step; return this.count; }\n}\n' +
          'const counter = new Counter(undefined);\n',
        ['setShown(counter.next());'],
      ),
    );
    expect(slots.get('counter.count')).toMatchObject({initial: 20});
  });

  it('uses an instance from a component, an effect and a timer', () => {
    const source = appOf(
      `${COUNTER}function Row() {\n` +
        '  const [taps, setTaps] = useState(0);\n' +
        '  return <Pressable onPress={() => setTaps(counter.next())}><Text>{taps} {counter.count}</Text></Pressable>;\n' +
        '}\n',
      [],
      '<Row /><Row />',
      '  useEffect(() => {\n' +
        '    const id = setInterval(() => { setShown(counter.next()); }, 100);\n' +
        '    return () => clearInterval(id);\n' +
        '  }, []);',
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
    expect([...slotsOf(source).keys()]).toContain('counter.count');
  });

  it('takes a class and its instance from another file', () => {
    const slots = slotsOf(
      appOf("import {meter} from './Meter';\n", ['meter.add(5);']),
      {
        'Meter.ts':
          'export class Meter {\n  level = 10;\n  add(by: number) { this.level += by; }\n}\n' +
          'export const meter = new Meter();\n',
      },
    );
    expect(slots.get('meter.level')!.initial).toBe(10);
  });

  it('leaves a name that hides an instance alone', () => {
    const [handler] = handlersOf(
      appOf(
        `${COUNTER}function twice(counter: number) { return counter * 2; }\n`,
        ['setShown(twice(counter.next()));'],
      ),
    );
    expect(shape(handler.body).at(-1)).toBe('set shown');
  });
});

describe('a refused class form names its rule', () => {
  it('`new` outside module level', () => {
    for (const handler of [
      'const made = new Counter(); setShown(made.next());',
      'for (let i = 0; i < 2; i++) { const made = new Counter(); }',
    ]) {
      expect(failure(appOf(COUNTER, [handler]))).toContain(
        'AOT: new Counter(…) must be at module level',
      );
    }
    expect(
      failure(appOf(COUNTER, [], '', '  const made = new Counter();')),
    ).toContain('AOT: new Counter(…) must be at module level');
  });

  it('a field whose type changes', () => {
    const box = (field: string, write: string) =>
      appOf(
        `class Box { ${field}; fill() { ${write}; } }\nconst box = new Box();\n`,
        ['box.fill();'],
      );
    expect(failure(box('value = 0', "this.value = 'full'"))).toContain(
      'AOT: field "box.value" holds a number, so it can only be set to numbers',
    );
    expect(failure(box('on = false', 'this.on = 3'))).toContain(
      'AOT: field "box.on" holds a boolean, so it can only be set to booleans',
    );
    expect(failure(box("name = ''", 'this.name = 3'))).toContain(
      'AOT: field "box.name" holds a string, so it can only be set to strings',
    );
  });

  it('a method that calls itself', () => {
    expect(
      failure(
        appOf(
          'class Fact { of(n: number) { if (n <= 1) return 1; return n * this.of(n - 1); } }\n' +
            'const fact = new Fact();\n',
          ['setShown(fact.of(4));'],
        ),
      ),
    ).toContain('AOT: method "fact.of" calls itself');
    expect(
      failure(
        appOf(
          'class Ping { a() { this.b(); } b() { this.a(); } }\nconst ping = new Ping();\n',
          ['ping.a();'],
        ),
      ),
    ).toContain('AOT: method "ping.a" calls itself');
  });

  it('a field set in render', () => {
    expect(
      failure(appOf(COUNTER, [], '<Text>{counter.next()}</Text>')),
    ).toContain('AOT: field "counter.count" can\'t be set in render');
  });

  it('a method read without a call', () => {
    expect(
      failure(
        appOf(
          COUNTER,
          [],
          '<Pressable onPress={counter.next}><Text>x</Text></Pressable>',
        ),
      ),
    ).toContain('AOT: method "counter.next" is passed without being called');
  });

  it('a constructor that calls super(…) twice or not at all', () => {
    const base =
      'class Shape { sides = 0; constructor(sides: number) { this.sides = sides; } }\n';
    expect(
      failure(
        appOf(
          `${base}class Square extends Shape { constructor() { super(4); super(5); } }\n` +
            'const square = new Square();\n',
          ['setShown(square.sides);'],
        ),
      ),
    ).toContain('AOT: the constructor of Square calls super(…) twice');
    expect(
      failure(
        appOf(
          `${base}class Square extends Shape { constructor() {} }\nconst square = new Square();\n`,
          [],
        ),
      ),
    ).toContain('AOT: the constructor of Square never calls super(…)');
  });

  it('an inherited static set through the subclass', () => {
    const classes =
      'class Shape { static made = 0; }\nclass Square extends Shape {}\n';
    expect(
      failure(appOf(classes, ['Square.made++; setShown(Shape.made);'])),
    ).toContain('AOT: static field "Shape.made" is set through Square');
    expect(() =>
      lower(appOf(classes, ['Shape.made++; setShown(Square.made);'])),
    ).not.toThrow();
  });

  it('a `function` field that reads `this`, passed without being called', () => {
    const source = (body: string) =>
      `${HEAD}class Flag {\n  on = false;\n  flip = function (this: Flag) { ${body} };\n}\n` +
      'const flag = new Flag();\n' +
      'export function App() {\n' +
      "  return <Pressable onPress={flag.flip}><Text>{flag.on ? 'on' : 'off'}</Text></Pressable>;\n}\n";
    expect(failure(source('this.on = !this.on;'))).toContain(
      'AOT: function "flag.flip" is passed without being called',
    );
    expect(() => lower(source('console.log(1);'))).not.toThrow();
  });

  it('a class used above its declaration', () => {
    expect(
      failure(
        appOf('const made = new Later();\nclass Later { value = 1; }\n', [
          'setShown(made.value);',
        ]),
      ),
    ).toContain('AOT: class Later is used before it is declared');
    expect(
      failure(
        appOf(
          'class Square extends Shape {}\nclass Shape { sides = 4; }\nconst square = new Square();\n',
          ['setShown(square.sides);'],
        ),
      ),
    ).toContain('AOT: class Shape is used before it is declared');
  });

  it('a private name a class and the one it extends both declare', () => {
    expect(
      failure(
        appOf(
          'class Shape { #size = 1; base() { return this.#size; } }\n' +
            'class Square extends Shape { #size = 10; own() { return this.#size; } }\n' +
            'const square = new Square();\n',
          ['setShown(square.base() + square.own());'],
        ),
      ),
    ).toContain('AOT: Square and Shape both declare "#size"');
  });

  it('a spread passed to super(…)', () => {
    expect(
      failure(
        appOf(
          'const sides = [4];\n' +
            'class Shape { sides = 0; constructor(sides: number) { this.sides = sides; } }\n' +
            'class Square extends Shape { constructor() { super(...sides); } }\n' +
            'const square = new Square();\n',
          ['setShown(square.sides);'],
        ),
      ),
    ).toContain("AOT: super(…) in Square can't take a spread");
  });

  it('a class that makes an instance of itself while it is constructed', () => {
    expect(
      failure(
        appOf(
          'class Link { size = 1; next = new Link(); }\nconst link = new Link();\n',
          ['setShown(link.size);'],
        ),
      ),
    ).toContain(
      'AOT: class Link makes an instance of itself while it is constructed',
    );
    expect(
      failure(
        appOf(
          'class Ping { size = 1; other = new Pong(); }\nclass Pong { other = new Ping(); }\n' +
            'const ping = new Ping();\n',
          ['setShown(ping.size);'],
        ),
      ),
    ).toContain(
      'AOT: class Ping makes an instance of itself while it is constructed',
    );
  });

  it('a class that extends itself', () => {
    expect(
      failure(
        appOf('class Loop extends Loop {}\nconst loop = new Loop();\n', []),
      ),
    ).toContain('AOT: class Loop is used before it is declared');
  });

  it('a constructor that sets a name the class has a setter for', () => {
    expect(
      failure(
        appOf(
          'class Gain {\n  kept = 0;\n  get level() { return this.kept + 100; }\n' +
            '  set level(to: number) { this.kept = to; }\n' +
            '  constructor() { this.level = 1; }\n}\nconst gain = new Gain();\n',
          ['setShown(gain.level);'],
        ),
      ),
    ).toContain(
      'AOT: the constructor of Gain sets "level", which is a getter or a setter',
    );
  });

  it('a class used as a value, or hidden by a name in a constructor', () => {
    const shape = 'class Shape { static made = 3; }\n';
    expect(
      failure(
        appOf(`${shape}const Alias = Shape;\n`, ['setShown(Alias.made);']),
      ),
    ).toContain('AOT: class Shape is used as a value');
    expect(
      failure(
        appOf(`${shape}const pick = (from: unknown) => 1;\n`, [
          'setShown(pick(Shape));',
        ]),
      ),
    ).toContain('AOT: class Shape is used as a value');
    expect(
      failure(
        appOf(
          'class Bus { sent = 0; }\n' +
            'class Hub { bus: Bus; constructor(Bus: number) { this.bus = new Bus(); } }\n' +
            'const hub = new Hub(1);\n',
          ['setShown(hub.bus.sent);'],
        ),
      ),
    ).toContain(
      'AOT: new Bus(…) in a constructor names a parameter or a const, not the class',
    );
  });

  it('an array from a constant that is set', () => {
    expect(
      failure(
        appOf(
          'const initial = [1, 2];\n' +
            'class Log { items = initial; add() { this.items = [...this.items, 3]; } }\n' +
            'const log = new Log();\n',
          ['log.add();'],
        ),
      ),
    ).toContain('AOT: field "log.items" holds an array and is set');
  });

  it('a constructor that does more than set fields', () => {
    expect(
      failure(
        appOf(
          'class Box {\n  value = 0;\n' +
            '  constructor() { for (let i = 0; i < 3; i++) { this.value += i; } }\n}\n' +
            'const box = new Box();\n',
          [],
          '<Text>{box.value}</Text>',
        ),
      ),
    ).toContain('AOT: the constructor of Box can only set fields');
  });

  it('a field with no starting value, or one that is not a constant', () => {
    expect(
      failure(
        appOf(
          'class Box { value: number; }\nconst box = new Box();\n',
          [],
          '<Text>{box.value}</Text>',
        ),
      ),
    ).toContain('AOT: field "value" of Box has no starting value');
    expect(
      failure(
        appOf(
          'class Box { value = Date.now(); bump() { this.value += 1; } }\nconst box = new Box();\n',
          ['box.bump();'],
        ),
      ),
    ).toContain(
      'AOT: the starting value of field "box.value" must be a compile-time constant',
    );
  });

  it('an array that is set, a generator method and a field set inside an expression', () => {
    expect(
      failure(
        appOf(
          'class Box { items = [1, 2]; add() { this.items = [...this.items, 3]; } }\n' +
            'const box = new Box();\n',
          ['box.add();'],
        ),
      ),
    ).toContain('AOT: field "box.items" holds an array and is set');
    expect(
      failure(
        appOf(
          'class Box { value = 0; *load() { this.value = 1; } }\nconst box = new Box();\n',
          ['box.load();'],
        ),
      ),
    ).toContain('AOT: method "box.load" is a generator');
    expect(
      failure(
        appOf(COUNTER, ['const now = (counter.count = 4); setShown(now);']),
      ),
    ).toContain('AOT: "counter.count" must be set in a statement of its own');
  });

  it('a class or an instance that is not a module-level declaration', () => {
    expect(
      failure(appOf('', [], '', '  class Local { value = 0; }')),
    ).toContain('AOT: a class must be declared at module level');
    expect(
      failure(
        appOf(
          'class Box { value = 0; }\nlet box = new Box();\n',
          [],
          '<Text>{box.value}</Text>',
        ),
      ),
    ).toContain('AOT: an instance of Box must be a const of its own');
    expect(failure(appOf(COUNTER, ['counter.reset();']))).toContain(
      'AOT: "counter.reset" is not a field or a method of Counter',
    );
  });
});

// An instance passed as a prop or through a context.

const PASS_HEAD =
  "import {createContext, useContext, useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n" +
  'class Bus { sent = 0; publish() { this.sent += 1; } }\n' +
  'class Service {\n' +
  "  count = 0; label = 'idle'; sizes = [1, 2, 3];\n" +
  '  constructor(readonly bus: Bus) {}\n' +
  '  next() { this.count += 1; this.bus.publish(); return this.count; }\n' +
  '}\n' +
  'const bus = new Bus();\n' +
  'const first = new Service(bus);\n' +
  'const second = new Service(bus);\n' +
  'const Shared = createContext<Service | null>(null);\n';

/** A button that calls next() on the service a component is given as `service`. */
const NEXT =
  '<Pressable onPress={() => service.next()}><Text>{service.count}</Text></Pressable>';

const passed = (components: string, jsx: string) =>
  `${PASS_HEAD}${components}export function App() {\n  return <View>${jsx}</View>;\n}\n`;

describe('a class instance passed on', () => {
  it('reaches a component as a prop, each place it is rendered with its own', () => {
    const source = passed(
      `function Panel({service}: {service: Service}) { return ${NEXT}; }\n`,
      '<Panel service={first} /><Panel service={second} />',
    );
    expect(handlersOf(source).map(handler => shape(handler.body))).toEqual([
      ['set first.count', 'set bus.sent'],
      ['set second.count', 'set bus.sent'],
    ]);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is shared through a context by a provider that takes it as a prop', () => {
    const source = passed(
      'function Provide({service, children}: {service: Service; children: any}) {\n' +
        '  return <Shared.Provider value={service}><View>{children}</View></Shared.Provider>;\n}\n' +
        `function Panel() { const service = useContext(Shared)!; return ${NEXT}; }\n`,
      '<Provide service={first}><Panel /></Provide><Provide service={second}><Panel /></Provide>',
    );
    expect(handlersOf(source).map(handler => shape(handler.body))).toEqual([
      ['set first.count', 'set bus.sent'],
      ['set second.count', 'set bus.sent'],
    ]);
  });

  it('is reached as a field of an object, of the props and of another instance', () => {
    const source = passed(
      'const services = {main: second};\n' +
        'const Both = createContext({service: first, tint: 1});\n' +
        `function Panel() { const {service} = useContext(Both); return ${NEXT}; }\n` +
        'function Whole(props: {held: {main: Service}}) {\n' +
        '  return <Pressable onPress={() => props.held.main.next()}><Text>{props.held.main.bus.sent}</Text></Pressable>;\n}\n' +
        'function Sent({from}: {from: Bus}) { return <Text>{from.sent}</Text>; }\n',
      '<Panel /><Both.Provider value={{service: services.main, tint: 2}}><Panel /></Both.Provider>' +
        '<Whole held={services} /><Sent from={first.bus} />',
    );
    expect(handlersOf(source).map(handler => shape(handler.body))).toEqual([
      ['set first.count', 'set bus.sent'],
      ['set second.count', 'set bus.sent'],
      ['set second.count', 'set bus.sent'],
    ]);
  });

  it('keeps a field in a slot only when something may set it', () => {
    const slots = slotsOf(
      passed(
        'class Other { sizes = 0; grow() { this.sizes += 1; } }\nconst other = new Other();\n' +
          'function Panel({service}: {service: Service}) {\n' +
          "  return <Pressable onPress={() => { service.label = 'busy'; other.grow(); }}>" +
          '<Text>{service.label} {service.sizes.length}</Text></Pressable>;\n}\n',
        '<Panel service={first} />',
      ),
    );
    expect([...slots.keys()].sort()).toEqual([
      'bus.sent',
      'first.count',
      'first.label',
      'other.sizes',
    ]);
  });

  it('is followed through a const, a destructure, `?.`, an effect and its dependencies', () => {
    const source = passed(
      'function Panel({service}: {service: Service}) {\n' +
        '  const [shown, setShown] = useState(0);\n' +
        '  const held = service;\n' +
        '  const {label, bus: itsBus} = service;\n' +
        '  useEffect(() => { service.next(); }, [service]);\n' +
        '  return <Pressable onPress={() => { const local = held; setShown(local?.next() + itsBus.sent); }}>' +
        '<Text>{label} {shown}</Text></Pressable>;\n}\n',
      '<Panel service={second} />',
    );
    const [handler] = handlersOf(source);
    expect(shape(handler.body)).toEqual([
      'declareLocal',
      'set second.count',
      'set bus.sent',
      'assignLocal',
      'set shown',
    ]);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is refused where a test the app works out would pick it', () => {
    const panel =
      'function Panel({service}: {service: Service | false}) { return <Text>x</Text>; }\n' +
      'function Reader() { const service = useContext(Shared)!; return <Text>{service.count}</Text>; }\n';
    const picked = (jsx: string) =>
      failure(
        `${PASS_HEAD}${panel}export function App() {\n  const [on, setOn] = useState(false);\n` +
          `  return <View>${jsx}<Pressable onPress={() => setOn(!on)}><Text>x</Text></Pressable></View>;\n}\n`,
      );
    expect(picked('<Panel service={on ? first : second} />')).toContain(
      'AOT: instance "first" is picked by a test worked out while the app runs',
    );
    expect(picked('<Panel service={on && second} />')).toContain(
      'AOT: instance "second" is picked by a test worked out while the app runs',
    );
    expect(
      picked(
        '<Shared.Provider value={on ? first : second}><Reader /></Shared.Provider>',
      ),
    ).toContain("it can't follow a state");
  });

  it('is refused as a value, and through a name that is not followed', () => {
    expect(
      failure(
        passed(
          'function Panel({service}: {service: Service}) { return <Text>{service}</Text>; }\n',
          '<Panel service={first} />',
        ),
      ),
    ).toContain('AOT: instance "first" can\'t be used as a value here');
    expect(
      failure(
        passed(
          'function read(service: Service) { return service.count; }\n' +
            'function Panel({service}: {service: Service}) { return <Text>{read(service)}</Text>; }\n',
          '<Panel service={first} />',
        ),
      ),
    ).toContain('AOT: instance "first"');
    expect(
      failure(
        passed(
          'function Panel({service}: {service: Service}) {\n' +
            '  return <Pressable onPress={service.next}><Text>x</Text></Pressable>;\n}\n',
          '<Panel service={first} />',
        ),
      ),
    ).toContain('AOT: method "first.next" is passed without being called');
  });

  it('is refused a default for a destructured field', () => {
    expect(
      failure(
        passed(
          'function Panel({service}: {service: Service}) {\n' +
            '  const {count = 5} = service;\n' +
            '  return <Text>{count}</Text>;\n}\n',
          '<Panel service={first} />',
        ),
      ),
    ).toContain(
      'AOT: field "count" of instance "first" can\'t take a default when destructured',
    );
  });
});
