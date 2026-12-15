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

// Async functions that finish without waiting.

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

const BUS =
  'type Handler = (value: number) => Promise<void>;\n' +
  'class Bus {\n' +
  '  handlers: Handler[] = [];\n' +
  '  watcher: Handler | null = null;\n' +
  '  sent = 0;\n' +
  '  subscribe(handler: Handler) {\n' +
  '    this.handlers.push(handler);\n' +
  '  }\n' +
  '  async publish(value: number): Promise<void> {\n' +
  '    this.sent += 1;\n' +
  '    for (const handler of this.handlers) {\n' +
  '      await handler(value);\n' +
  '    }\n' +
  '  }\n' +
  '  async count(): Promise<number> {\n' +
  '    return this.sent;\n' +
  '  }\n' +
  '}\n' +
  'const bus = new Bus();\n';

/** An app with a `shown` state, one button running `handler`, and `before` at module level. */
const appOf = (handler: string, hooks = '', before = '') =>
  `${HEAD}${BUS}${before}export function App() {\n` +
  '  const [shown, setShown] = useState(0);\n' +
  `${hooks}\n` +
  `  return <View><Pressable onPress={${handler}}><Text>x</Text></Pressable>` +
  '<Text>{shown}{bus.sent}</Text></View>;\n}\n';

const programOf = (source: string) =>
  compilePackage(source, 'app', OPTIONS).program;

/** The source with every `async` and `await` taken out. */
const plain = (source: string) => source.replace(/\b(async|await) /g, '');

const failure = (source: string): string => {
  try {
    compilePackage(source, 'app', OPTIONS);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

const SUBSCRIBE =
  'useEffect(() => { const show = async (value: number) => { setShown(value); }; bus.subscribe(show); }, []);';

const SUBSCRIBE_AWAITING =
  'useEffect(() => { const show = async (value: number) => { await bus.count(); setShown(value); }; ' +
  'bus.subscribe(show); }, []);';

describe('an async function that waits on nothing', () => {
  it.each([
    ['a handler', appOf('async () => { setShown(1); }')],
    [
      'an awaited helper that gives a value',
      appOf(
        'async () => { const next = await bump(shown); setShown(next); }',
        '',
        'async function bump(value: number): Promise<number> { return value + 1; }\n',
      ),
    ],
    [
      'an awaited helper that sets state',
      appOf(
        'async () => { await save(2); }',
        'const save = async (value: number): Promise<void> => { setShown(value); };',
      ),
    ],
    [
      'an awaited method and a result',
      appOf(
        'async () => { await bus.publish(3); setShown(await bus.count()); }',
        SUBSCRIBE,
      ),
    ],
    [
      'a method that is not awaited, as the last thing a handler does',
      appOf('() => { setShown(1); bus.publish(3); }', SUBSCRIBE_AWAITING),
    ],
    [
      'a method that is not awaited, as what a handler returns',
      appOf('() => bus.publish(3)', SUBSCRIBE_AWAITING),
    ],
    [
      'a method behind void',
      appOf('() => { void bus.publish(3); }', SUBSCRIBE_AWAITING),
    ],
  ])('compiles %s as the same code without async', (_name, source) => {
    expect(plain(source)).not.toBe(source);
    expect(programOf(source)).toEqual(programOf(plain(source)));
  });
});

describe('an await is refused', () => {
  it('on a Promise that wraps a timer', () => {
    const message = failure(
      appOf(
        'async () => { await new Promise(done => setTimeout(done, 100)); setShown(1); }',
      ),
    );
    expect(message).toContain('AOT: await on a Promise would wait');
    expect(message).toContain('a package cannot wait');
  });

  it('on a call that is not to the app', () => {
    expect(
      failure(appOf('async () => { await fetch("/x"); setShown(1); }')),
    ).toContain('AOT: await on "fetch" would wait');
  });

  it('on a value', () => {
    expect(
      failure(appOf('async () => { await shown; setShown(1); }')),
    ).toContain(
      "AOT: await on something that is not a call to one of the app's functions",
    );
  });

  it('when a helper makes a Promise', () => {
    expect(
      failure(
        appOf(
          'async () => { await sleep(100); setShown(1); }',
          '',
          'const sleep = (time: number) => new Promise(done => setTimeout(done, time));\n',
        ),
      ),
    ).toContain('AOT: a Promise is used, and a package cannot wait for one');
  });
});

describe('an async call that is not awaited is refused', () => {
  it('when its result is used', () => {
    expect(
      failure(appOf('() => { const count = bus.count(); setShown(count); }')),
    ).toContain(
      'AOT: "bus.count" is async, and its result is used without await',
    );
  });

  it('when its result comes back through a function that returns it', () => {
    expect(
      failure(
        appOf(
          '() => { const count = forward(); setShown(count); }',
          '',
          'function forward() { return bus.count(); }\n',
        ),
      ),
    ).toContain(
      'AOT: "forward" returns an async call, and its result is used without await',
    );
  });

  it('when a method of the same name in another class is async', () => {
    expect(
      failure(
        appOf(
          '() => setShown(1)',
          '',
          'class Plain { count() { return 1; } }\nclass Holder { plain = new Plain(); read() { const count = this.plain.count(); return count; } }\n',
        ),
      ),
    ).toContain(
      'AOT: "this.plain.count" can be an async method, and its result is used without await',
    );
  });

  it('when it awaits and more follows the call', () => {
    expect(
      failure(
        appOf('() => { bus.publish(3); setShown(1); }', SUBSCRIBE_AWAITING),
      ),
    ).toContain('AOT: "bus.publish" is async and is not awaited');
  });

  it('when a function that leaves it running is followed by more', () => {
    const message = failure(
      appOf(
        'async () => { await notify(); setShown(1); }',
        SUBSCRIBE_AWAITING,
        'function notify() { bus.publish(3); }\n',
      ),
    );
    expect(message).toContain(
      'AOT: "notify" starts async work it does not wait for, and more follows this call',
    );
  });

  it('when a stored callback that awaits is called in a loop', () => {
    expect(
      failure(
        appOf(
          '() => bus.send(3)',
          SUBSCRIBE_AWAITING,
          'class Sender extends Bus { send(value: number) { for (const handler of this.handlers) { handler(value); } } }\n',
        ).replace('new Bus()', 'new Sender()'),
      ),
    ).toContain(
      'AOT: "handler" can call an async function that awaits, and is not awaited',
    );
  });

  it('when a function that awaits is passed to forEach', () => {
    expect(
      failure(
        appOf(
          '() => bus.send(3)',
          '',
          'class Sender extends Bus { send(value: number) { [1, 2].forEach(async each => { await this.publish(each); }); } }\n',
        ).replace('new Bus()', 'new Sender()'),
      ),
    ).toContain('AOT: a function that awaits is passed to "forEach"');
  });

  it('when an async function is passed to a method that reads its result', () => {
    expect(
      failure(
        appOf(
          '() => setShown([1, 2, 3].filter(async each => each > shown).length)',
        ),
      ),
    ).toContain('AOT: an async function is passed to "filter"');
  });

  it('but not when a function that awaits is pushed onto a callback array', () => {
    const source = appOf(
      'async () => { await bus.publish(3); }',
      'useEffect(() => { const show = async (value: number) => { await bus.count(); setShown(value); }; ' +
        'bus.handlers.push(show); }, []);',
    );
    expect(programOf(source)).toEqual(programOf(plain(source)));
  });

  it('when a function that awaits is passed to forEach and a class has a forEach of its own', () => {
    expect(
      failure(
        appOf(
          '() => bus.send(3)',
          '',
          'class Each { forEach(value: number) { return value; } }\n' +
            'class Sender extends Bus { send(value: number) { this.handlers.forEach(async each => { await each(value); }); } }\n',
        ).replace('new Bus()', 'new Sender()'),
      ),
    ).toContain('AOT: a function that awaits is passed to "forEach"');
  });
});

it('names the guide when a handler holds a statement it cannot', () => {
  const message = failure(appOf('() => { shown.toFixed(1); }'));
  expect(message).toContain('AOT: a handler cannot hold this statement');
  expect(message).toContain('under "Handlers"');
});
