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

import {describe, expect, it} from 'vitest';
import {compilePackage} from '../compile.mts';
import {OP} from '../compiler/package/bytecode.mts';
import {Table} from '../compiler/package/format.mts';

// Math.random() and the Date getters. What they give is checked in both flows by the date-parts frames, and
// instruction by instruction in runtime/tests/erb_vm_test.c.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

const STATES =
  '  const [at, setAt] = useState(0);\n' +
  '  const [count, setCount] = useState(0);\n' +
  '  const [value, setValue] = useState(0.5);\n' +
  "  const [name, setName] = useState('ada');\n";

/** An app whose App returns `jsx`, with `module` before it and `hooks` after its states. */
const appOf = (jsx: string, module = '', hooks = '') =>
  `${HEAD}${module}\nexport function App() {\n${STATES}${hooks}\n  return ${jsx};\n}\n`;

const OP_NAMES = Object.fromEntries(
  Object.entries(OP).map(([name, {code}]) => [code, name]),
);

/**
 * How often each instruction appears in a program.
 *
 * @param source  The app.
 *
 * @returns The counts, by name.
 */
function opCounts(source: string): Record<string, number> {
  const bytes = compilePackage(source, 'app', SCREEN).program;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const directory = 24 + u16(18) * 16 + u16(20) * 8;
  let code = {offset: 0, length: 0};
  for (let index = 0; index < u16(22); index++) {
    const entry = directory + index * 12;
    if (u16(entry) === Table.code) {
      code = {offset: u32(entry + 4), length: u32(entry + 8)};
    }
  }
  const counts: Record<string, number> = {};
  for (let at = 0; at < code.length / 4;) {
    const name = OP_NAMES[u32(code.offset + at * 4) & 0xff];
    counts[name] = (counts[name] ?? 0) + 1;
    at += OP[name as keyof typeof OP].words;
  }
  return counts;
}

/** The first line of what compiling an app is refused with, or 'compiles'. */
function refusalOf(source: string): string {
  try {
    compilePackage(source, 'app', SCREEN);
    return 'compiles';
  } catch (error) {
    return (error as Error).message.split('\n')[0];
  }
}

const GETTERS = [
  'getHours',
  'getMinutes',
  'getSeconds',
  'getDay',
  'getDate',
  'getMonth',
  'getFullYear',
];

/** Where a value is used outside render, as an app around the value `$` stored in the int state `count`. */
const OUTSIDE_RENDER: [where: string, app: (value: string) => string][] = [
  [
    'a handler',
    value =>
      appOf(
        `<Pressable onPress={() => setCount(${value})}><Text>{count}</Text></Pressable>`,
      ),
  ],
  [
    'an effect',
    value =>
      appOf(
        '<Text>{count}</Text>',
        '',
        `  useEffect(() => {\n    setCount(${value});\n  }, []);`,
      ),
  ],
  [
    'a timer',
    value =>
      appOf(
        '<Text>{count}</Text>',
        '',
        `  useEffect(() => {\n    const id = setInterval(() => setCount(${value}), 500);\n` +
          '    return () => clearInterval(id);\n  }, []);',
      ),
  ],
];

describe('AOT Math.random()', () => {
  it.each(OUTSIDE_RENDER)('draws a number in %s', (_, app) => {
    const counts = opCounts(app('Math.floor(Math.random() * 6) + 1'));
    expect(counts.RANDOM).toBe(1);
  });

  it('stores a draw in a float state as it is', () => {
    const counts = opCounts(
      appOf(
        '<Pressable onPress={() => setValue(Math.random())}><Text>{value}</Text></Pressable>',
      ),
    );
    expect(counts.RANDOM).toBe(1);
  });

  it('draws again for each call', () => {
    const counts = opCounts(
      appOf(
        '<Pressable onPress={() => setValue(Math.random() + Math.random())}><Text>{value}</Text></Pressable>',
      ),
    );
    expect(counts.RANDOM).toBe(2);
  });

  it.each([
    ['in a text', '<Text>{Math.random()}</Text>', ''],
    ['in a style', '<View style={{opacity: Math.random()}} />', ''],
    [
      'in a render constant',
      '<Text>{roll}</Text>',
      '  const roll = Math.floor(Math.random() * 6);',
    ],
  ])('refuses a draw %s', (_, jsx, hooks) => {
    expect(refusalOf(appOf(jsx, '', hooks))).toMatch(
      /Math\.random\(\) is called in render/,
    );
  });

  it('refuses a state that starts from a draw', () => {
    expect(
      refusalOf(
        `${HEAD}\nexport function App() {\n  const [roll, setRoll] = useState(Math.random());\n` +
          '  return <Text>{roll}</Text>;\n}\n',
      ),
    ).toMatch(/can't start from Math\.random\(\)/);
  });
});

describe('AOT Date getters', () => {
  it.each(GETTERS)('reads %s of a Date made from a state', getter => {
    const counts = opCounts(appOf(`<Text>{new Date(at).${getter}()}</Text>`));
    expect(counts.DATEPART).toBe(1);
    expect(counts.DATENOW).toBeUndefined();
  });

  it.each(GETTERS)('reads %s of now in render', getter => {
    const counts = opCounts(appOf(`<Text>{new Date().${getter}()}</Text>`));
    expect(counts.DATEPART).toBe(1);
    expect(counts.DATENOW).toBe(1);
  });

  it.each(OUTSIDE_RENDER)('reads a part in %s', (_, app) => {
    expect(opCounts(app('new Date().getHours()')).DATEPART).toBe(1);
    expect(opCounts(app('new Date(at).getDay()')).DATEPART).toBe(1);
  });

  it('reads a part of Date.now() and of a time worked out from one', () => {
    expect(
      opCounts(appOf('<Text>{new Date(Date.now()).getHours()}</Text>'))
        .DATEPART,
    ).toBe(1);
    expect(
      opCounts(appOf('<Text>{new Date(at + 3600000).getHours()}</Text>'))
        .DATEPART,
    ).toBe(1);
  });

  it('widens a 32-bit time to 64 bits', () => {
    const counts = opCounts(
      appOf('<Text>{new Date(count * 1000).getSeconds()}</Text>'),
    );
    expect(counts.DATEPART).toBe(1);
  });

  it('uses a part as any whole number', () => {
    const days =
      "const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];";
    expect(
      refusalOf(appOf('<Text>{DAYS[new Date(at).getDay()]}</Text>', days)),
    ).toBe('compiles');
    expect(
      refusalOf(
        appOf(
          "<Text>{String(new Date(at).getMinutes()).padStart(2, '0')}</Text>",
        ),
      ),
    ).toBe('compiles');
    expect(
      refusalOf(
        appOf("<Text>{new Date(at).getHours() < 12 ? 'am' : 'pm'}</Text>"),
      ),
    ).toBe('compiles');
    expect(
      refusalOf(
        appOf('<View style={{width: new Date(at).getSeconds() * 4}} />'),
      ),
    ).toBe('compiles');
  });

  it.each([
    [
      'a float',
      'new Date(value).getHours()',
      /whole milliseconds, not a float/,
    ],
    ['text', 'new Date(name).getHours()', /whole milliseconds, not a string/],
    [
      'a written date',
      "new Date('2026-01-01').getHours()",
      /whole milliseconds, not a string/,
    ],
    [
      'the parts of a date',
      'new Date(2026, 0, 1).getHours()',
      /made from now or from milliseconds/,
    ],
    [
      'a getter with an argument',
      'new Date(at).getHours(1)',
      /unsupported Date method getHours/,
    ],
    ['getTime', 'new Date(at).getTime()', /unsupported Date method getTime/],
    [
      'a formatter',
      'new Date(at).toLocaleTimeString()',
      /unsupported Date method toLocaleTimeString/,
    ],
    ['a UTC getter', 'new Date(at).getUTCHours()', /unsupported Date method/],
    ['a Date as a value', 'new Date(at)', /Date objects/],
  ])('refuses %s', (_, value, pattern) => {
    expect(refusalOf(appOf(`<Text>{${value}}</Text>`))).toMatch(pattern);
  });

  it('refuses a Date kept in a name', () => {
    expect(
      refusalOf(
        appOf(
          '<Pressable onPress={() => {\n    const date = new Date();\n    setCount(date.getHours());\n  }}>' +
            '<Text>{count}</Text></Pressable>',
        ),
      ),
    ).toMatch(/Date objects/);
  });

  it('refuses a state that starts from a part of now', () => {
    expect(
      refusalOf(
        `${HEAD}\nexport function App() {\n  const [hours, setHours] = useState(new Date().getHours());\n` +
          '  return <Text>{hours}</Text>;\n}\n',
      ),
    ).not.toBe('compiles');
  });

  it("treats a `Date` class the app writes as the app's own", () => {
    expect(
      refusalOf(
        `${HEAD}\nclass Date {\n  getHours() {\n    return 5;\n  }\n}\nexport function App() {\n` +
          '  return <Text>{new Date().getHours()}</Text>;\n}\n',
      ),
    ).toMatch(/new Date\(…\) must be at module level/);
  });
});
