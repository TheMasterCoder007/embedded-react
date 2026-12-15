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

// Callbacks stored in a class field and called later.

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

const BUS =
  'type Handler = (value: number) => void;\n' +
  'class Bus {\n' +
  '  handlers: Handler[] = [];\n' +
  '  topics = new Map<string, Handler[]>();\n' +
  '  watcher: Handler | null = null;\n' +
  '  subscribe(handler: Handler) {\n' +
  '    this.handlers.push(handler);\n' +
  '  }\n' +
  '  unsubscribe(handler: Handler) {\n' +
  '    const index = this.handlers.indexOf(handler);\n' +
  '    if (index >= 0) this.handlers.splice(index, 1);\n' +
  '  }\n' +
  '  publish(value: number) {\n' +
  '    for (const handler of this.handlers) handler(value);\n' +
  '    this.watcher?.(value);\n' +
  '  }\n' +
  '  on(topic: string, handler: Handler) {\n' +
  '    this.topics.set(topic, [...(this.topics.get(topic) ?? []), handler]);\n' +
  '  }\n' +
  '  emit(topic: string, value: number) {\n' +
  '    (this.topics.get(topic) ?? []).forEach(handler => handler(value));\n' +
  '  }\n' +
  '}\n' +
  'const bus = new Bus();\n';

const SHOW = 'const show = (value: number) => setShown(value);';

/** An app with a `shown` state, a `rows` list, a button for each handler, and more JSX after them. */
const appOf = (handlers: string[], hooks = '', jsx = '', before = '') =>
  `${HEAD}${BUS}${before}export function App() {\n` +
  '  const [shown, setShown] = useState(0);\n' +
  `  const [rows, setRows] = useState([{id: 1}, {id: 2}]);\n${hooks}\n  return <View>` +
  handlers
    .map(
      handler =>
        `<Pressable onPress={event => {${handler}}}><Text>x</Text></Pressable>`,
    )
    .join('') +
  `${jsx}<Text>{shown}{rows.length}</Text></View>;\n}\n`;

const lower = (source: string) => lowerApp(source, resolveOptions(OPTIONS));

const handlersOf = (source: string) =>
  lower(source).output.handlers.flatMap(handler =>
    handler.kind === 'callback' ? [handler.callback] : [],
  );

/** Each statement's kind, with what is under an if, a loop or a block. */
const shape = (statements: IrStmt[]): unknown[] =>
  statements.flatMap((statement): unknown[] => {
    switch (statement.kind) {
      case 'if':
        return [{if: shape(statement.consequent)}];
      case 'loop':
        return [{loop: shape(statement.body)}];
      case 'block':
        return shape(statement.body);
      case 'debugName':
        return [];
      default:
        return [statement.kind];
    }
  });

const debugFileOf = (source: string) =>
  JSON.parse(compilePackage(source, 'app', OPTIONS).debugFile) as {
    panels: {
      states: {
        name: string;
        type: string;
        cap?: number;
        values?: string[];
        fields?: {type: string; values?: string[]}[];
      }[];
    }[];
  };

const statesOf = (source: string) => debugFileOf(source).panels[0].states;

const failure = (source: string): string => {
  try {
    compilePackage(source, 'app', OPTIONS);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

describe('a callback stored in a class field', () => {
  it('is appended to an array field, found by indexOf and removed by splice', () => {
    const source = appOf(
      ['bus.publish(shown);'],
      `useEffect(() => { ${SHOW} bus.subscribe(show); return () => bus.unsubscribe(show); }, [shown]);`,
    );
    const {output} = lower(source);
    const [effect] = output.dependencyEffects;
    expect(shape(effect.body)).toEqual(['appendItem', 'armCleanup']);
    expect(shape(effect.cleanup!)).toEqual([
      'declareLocal',
      {loop: [{if: ['assignLocal', 'break']}]},
      {if: ['removeItem']},
    ]);
    expect(output.storedCallbacks.map(stored => stored.display)).toEqual([
      'show',
    ]);
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is called through the array in a loop, and through a field only when one is set', () => {
    const [handler] = handlersOf(
      appOf([`${SHOW} bus.subscribe(show); bus.publish(2);`]),
    );
    expect(shape(handler.body)).toEqual([
      'appendItem',
      {loop: ['callStored']},
      {if: ['callStored']},
    ]);
  });

  it('keeps an array as a list of the list cap and a field as one slot, each naming its callbacks', () => {
    const states = statesOf(
      appOf([
        `${SHOW} bus.subscribe(show); bus.watcher = show; bus.publish(1);`,
        'bus.watcher = value => setShown(value + 1); bus.watcher = null;',
      ]),
    );
    const handlers = states.find(state => state.name === 'bus.handlers')!;
    expect(handlers.type).toBe('list');
    expect(handlers.cap).toBe(resolveOptions(OPTIONS).caps.listCap);
    expect(handlers.fields).toEqual([
      expect.objectContaining({
        type: 'function',
        values: ['show', 'a function'],
      }),
    ]);
    const watcher = states.find(state => state.name === 'bus.watcher')!;
    expect(watcher.type).toBe('function');
    // One callback stored in both puts them in one set.
    expect(watcher.values).toEqual(['show', 'a function']);
  });

  it('keeps a list for each constant key of a Map', () => {
    const states = statesOf(
      appOf([
        `${SHOW} bus.on('a', show); bus.on('b', show); bus.emit('a', 1); bus.emit('b', 2);`,
        "bus.topics.delete('a'); bus.topics.clear();",
      ]),
    );
    expect(
      states
        .filter(state => state.name.startsWith('bus.topics'))
        .map(state => state.type),
    ).toEqual(['list', 'list']);
  });

  it('is filtered out of an array by comparing references', () => {
    const [handler] = handlersOf(
      appOf([
        `${SHOW} bus.handlers = bus.handlers.filter(each => each !== show); bus.handlers = [];`,
      ]),
    );
    expect(shape(handler.body)).toContain('clearList');
    expect(() =>
      compilePackage(
        appOf([
          `${SHOW} bus.subscribe(show); bus.handlers = bus.handlers.filter(each => each !== show); bus.publish(1);`,
        ]),
        'app',
        OPTIONS,
      ),
    ).not.toThrow();
  });

  it('stops a forEach at the count it started with', () => {
    const [handler] = handlersOf(
      appOf(['bus.handlers.forEach(each => each(2));']),
    );
    expect(shape(handler.body)).toEqual([
      'declareLocal',
      {loop: ['callStored']},
    ]);
  });

  it("leaves another class's field of the same name as a value", () => {
    const other =
      'class Other {\n' +
      '  watcher: number | null = null;\n' +
      '  set(value: number) { this.watcher = value; }\n' +
      '}\n' +
      'const other = new Other();\n';
    // Bus calls its own `watcher`; Other's is a plain field, refused for its null as any is.
    expect(
      failure(appOf(['other.set(3); bus.publish(1);'], '', '', other)),
    ).toContain('AOT: the starting value of field "other.watcher" is null');
  });

  it('is a callback of its own for each argument a helper gives it to read', () => {
    const helper =
      'const addScaled = (scale: number) => { bus.subscribe(value => setShown(value * scale)); };';
    const stored = (handler: string) =>
      lower(appOf([handler], helper)).output.storedCallbacks.length;
    expect(stored('addScaled(2); addScaled(3); bus.publish(1);')).toBe(2);
    expect(stored('addScaled(2); addScaled(2); bus.publish(1);')).toBe(1);
  });

  it('is one callback in an effect and its cleanup when it reads a prop', () => {
    const child =
      'function Scaled({by}: {by: number}) {\n' +
      '  const [sum, setSum] = useState(0);\n' +
      '  useEffect(() => {\n' +
      '    const add = (value: number) => setSum(previous => previous + value * by);\n' +
      '    bus.subscribe(add);\n' +
      '    return () => bus.unsubscribe(add);\n' +
      '  }, [sum]);\n' +
      '  return <Text>{sum}</Text>;\n' +
      '}\n';
    const {output} = lower(
      appOf(['bus.publish(1);'], '', '<Scaled by={10} />', child),
    );
    expect(output.storedCallbacks.length).toBe(1);
  });

  it('types what the calls pass: a string, a boolean and a number', () => {
    const before =
      'type Sink = (line: string, on: boolean) => void;\n' +
      'class Log {\n' +
      '  sinks: Sink[] = [];\n' +
      '  add(sink: Sink) { this.sinks.push(sink); }\n' +
      '  write(line: string, on: boolean) { for (const sink of this.sinks) sink(line, on); }\n' +
      '}\n' +
      'const log = new Log();\n';
    const source = appOf(
      [
        "const keep = (line: string, on: boolean) => { setName(line); if (on) setShown(1); }; log.add(keep); log.write(name, true); log.write('abc', shown > 1);",
      ],
      "const [name, setName] = useState('a');",
      '<Text>{name}</Text>',
      before,
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('is stored from a timer and an inline function, and called from a timer', () => {
    const source = appOf(
      ['setTimeout(() => bus.publish(2), 100);'],
      'useEffect(() => { bus.subscribe(value => setShown(value)); }, []);',
    );
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });

  it('compiles a callback nothing calls to an empty function', () => {
    const {output} = lower(appOf([`${SHOW} bus.subscribe(show);`]));
    expect(output.storedCallbacks.map(stored => stored.callback!.body)).toEqual(
      [[]],
    );
  });
});

describe('a stored callback is refused', () => {
  it('when it captures a local of the function it is written in', () => {
    expect(
      failure(
        appOf([
          'const twice = shown * 2; const show = (value: number) => setShown(value + twice); bus.subscribe(show);',
        ]),
      ),
    ).toContain(
      'AOT: callback "show" captures "twice", a local of the function it is written in',
    );
  });

  it("when it captures the handler's event", () => {
    expect(
      failure(
        appOf([
          'const show = (value: number) => setShown(value + event.nativeEvent.pageX); bus.subscribe(show);',
        ]),
      ),
    ).toContain('AOT: callback "show" captures "event", the handler\'s event');
  });

  it("when it captures a list row's item", () => {
    expect(
      failure(
        appOf(
          [],
          '',
          '{rows.map(row => <Pressable key={row.id} onPress={() => { const show = (value: number) => setShown(value + row.id); bus.subscribe(show); }}><Text>r</Text></Pressable>)}',
        ),
      ),
    ).toContain('AOT: callback "show" captures "row", a list row\'s item');
  });

  it('when it captures another function written beside it', () => {
    expect(
      failure(
        appOf([
          `${SHOW} const more = (value: number) => bus.subscribe(show); bus.subscribe(more);`,
        ]),
      ),
    ).toContain(
      'AOT: callback "more" captures "show", another function written beside it',
    );
  });

  it('when a function inside it declares the name it captures', () => {
    expect(
      failure(
        appOf([
          'const twice = shown * 2; const show = (value: number) => { const inner = (twice: number) => twice; setShown(value + twice); }; bus.subscribe(show);',
        ]),
      ),
    ).toContain(
      'AOT: callback "show" captures "twice", a local of the function it is written in',
    );
  });

  it("when it captures a helper's argument worked out from an event or a row", () => {
    const helper =
      'const addScaled = (scale: number) => { bus.subscribe(value => setShown(value * scale)); };';
    expect(
      failure(
        appOf(
          [],
          helper,
          '<View onLayout={event => addScaled(event.nativeEvent.layout.width)} />',
        ),
      ),
    ).toContain(
      'captures "scale", a value worked out from the handler\'s event',
    );
    expect(
      failure(
        appOf(
          [],
          helper,
          '{rows.map(row => <Pressable key={row.id} onPress={() => addScaled(row.id)}><Text>r</Text></Pressable>)}',
        ),
      ),
    ).toContain('captures "scale", a value worked out from a list row\'s item');
    // A constant or a state is still there when the callback runs.
    expect(() =>
      compilePackage(
        appOf(['addScaled(2); addScaled(shown); bus.publish(1);'], helper),
        'app',
        OPTIONS,
      ),
    ).not.toThrow();
  });

  it('when a block inside it declares the name it captures', () => {
    expect(
      failure(
        appOf([
          'const twice = shown * 2; const show = (value: number) => { if (value > 1) { const twice = 4; setShown(twice); } setShown(value + twice); }; bus.subscribe(show);',
        ]),
      ),
    ).toContain(
      'AOT: callback "show" captures "twice", a local of the function it is written in',
    );
  });

  it('when an array is searched inside an expression', () => {
    expect(
      failure(
        appOf([
          `${SHOW} if (bus.handlers.indexOf(show) < 0) { bus.subscribe(show); }`,
        ]),
      ),
    ).toContain(
      'AOT: indexOf on a callback array is used inside an expression',
    );
    expect(
      failure(
        appOf([
          `${SHOW} if (!bus.handlers.includes(show)) { bus.subscribe(show); }`,
        ]),
      ),
    ).toContain(
      'AOT: includes on a callback array is used inside an expression',
    );
  });

  it('when it is a generator', () => {
    expect(
      failure(
        appOf([
          'const show = function* (value: number) { setShown(value); }; bus.subscribe(show);',
        ]),
      ),
    ).toContain('AOT: callback "show" is a generator');
  });

  it('when it takes more than its store passes', () => {
    expect(
      failure(
        appOf([
          'const show = (value: number, more: number) => setShown(value + more); bus.subscribe(show); bus.publish(1);',
        ]),
      ),
    ).toContain(
      'AOT: callback "show" takes 2 values, but "bus.handlers" calls its callbacks with 1',
    );
  });

  it('when it can end up calling itself', () => {
    expect(
      failure(
        appOf([
          'const again = (value: number) => bus.publish(value); bus.subscribe(again); bus.publish(1);',
        ]),
      ),
    ).toContain('AOT: callback "again" can end up calling itself');
  });

  it('when it is called where it is written, or used as a value', () => {
    expect(failure(appOf([`${SHOW} show(1);`]))).toContain(
      'AOT: function "show" is called where it is written',
    );
    expect(failure(appOf([`${SHOW} setShown(show);`]))).toContain(
      'AOT: function "show" is used as a value',
    );
  });

  it("when a Map's key isn't known at build time", () => {
    expect(
      failure(
        appOf(
          [`${SHOW} bus.on(name, show);`],
          "const [name, setName] = useState('a');",
        ),
      ),
    ).toContain('AOT: a key of "bus.topics" isn\'t known at build time');
  });

  it('when it is called in render', () => {
    expect(failure(appOf([], '', '<Text>{bus.publish(1)}</Text>'))).toContain(
      'AOT: helper "bus.publish" can\'t call handler',
    );
  });
});
