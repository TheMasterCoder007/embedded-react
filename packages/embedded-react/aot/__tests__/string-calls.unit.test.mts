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

// A string's length, trims, case, searches and the number it reads as. What they give is checked in both flows by
// the string-calls frames, and instruction by instruction in runtime/tests/erb_vm_test.c.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useState} from 'react';\n" +
  "import {Pressable, Text, TextInput, View} from 'embedded-react';\n";

const STATES =
  "  const [name, setName] = useState('ada');\n" +
  "  const [text, setText] = useState('');\n" +
  '  const [count, setCount] = useState(0);\n' +
  '  const [value, setValue] = useState(0.5);\n' +
  '  const [ok, setOk] = useState(false);\n' +
  "  const [items, setItems] = useState([{title: 'a'}]);\n";

/** An app whose App returns `jsx`, with `module` before it and `hooks` after its states. */
const appOf = (jsx: string, module = '', hooks = '') =>
  `${HEAD}${module}\nexport function App() {\n${STATES}${hooks}\n  return ${jsx};\n}\n`;

const programOf = (source: string) =>
  Buffer.from(compilePackage(source, 'app', SCREEN).program).toString('hex');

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

/** What compiling an app gives: its program, or the first line of its refusal. */
function outcomeOf(source: string): string {
  try {
    return programOf(source);
  } catch (error) {
    return (error as Error).message.split('\n')[0];
  }
}

/** Each call that gives a number or a boolean: what it compiles to, written on the string `$`. */
const VALUE_CALLS: [call: string, opcode: string, printed: boolean][] = [
  ['$.length', 'SLEN', true],
  ["$.startsWith('a')", 'SSTART', false],
  ["$.endsWith('a')", 'SEND', false],
  ["$.indexOf('a')", 'SFIND', true],
  ['Number($)', 'SNUM', true],
  ['parseInt($, 10)', 'SNUM', true],
  ['parseFloat($)', 'SNUM', true],
];

/** Each call that gives text. */
const TEXT_CALLS: [call: string, opcode: string][] = [
  ['$.trim()', 'FMTTRIM'],
  ['$.trimStart()', 'FMTTRIM'],
  ['$.trimEnd()', 'FMTTRIM'],
  ['$.toLowerCase()', 'FMTLOWER'],
];

/** Where a string a call reads can come from, as an app around the call's value `{E}` printed in a Text. */
const RENDER_SOURCES: [
  source: string,
  string: string,
  app: (shown: string) => string,
][] = [
  [
    'a state',
    'name',
    shown =>
      appOf(
        `<Pressable onPress={() => setName(name + 'b')}><Text>${shown}</Text></Pressable>`,
      ),
  ],
  [
    'a prop',
    'label',
    shown =>
      appOf(
        "<Pressable onPress={() => setName(name + 'b')}><Row label={name} /></Pressable>",
        `function Row({label}: {label: string}) { return <Text>${shown}</Text>; }\n`,
      ),
  ],
  [
    "a list item's field",
    'item.title',
    shown =>
      appOf(
        "<Pressable onPress={() => setItems([...items, {title: 'b'}])}>" +
          `{items.map(item => <Text key={item.title}>${shown}</Text>)}</Pressable>`,
      ),
  ],
];

/** Where a string a handler reads can come from, as an app around the handler's statement. */
const HANDLER_SOURCES: [
  source: string,
  string: string,
  app: (statement: string) => string,
][] = [
  [
    'a state',
    'name',
    statement =>
      appOf(
        `<Pressable onPress={() => { ${statement} }}><Text>{name}{text}{count}{value}{ok ? 'y' : 'n'}</Text></Pressable>`,
      ),
  ],
  [
    'a local built in the handler',
    'cut',
    statement =>
      appOf(
        `<Pressable onPress={() => { const cut = name.slice(1); ${statement} }}>` +
          "<Text>{name}{text}{count}{value}{ok ? 'y' : 'n'}</Text></Pressable>",
      ),
  ],
  [
    'what a TextInput hands its handler',
    'next',
    statement =>
      appOf(
        `<View><TextInput value={text} onChangeText={next => { ${statement} }} />` +
          "<Text>{name}{count}{value}{ok ? 'y' : 'n'}</Text></View>",
      ),
  ],
  [
    "a helper's parameter",
    'given',
    statement =>
      appOf(
        "<Pressable onPress={() => read(name)}><Text>{name}{text}{count}{value}{ok ? 'y' : 'n'}</Text></Pressable>",
        '',
        `  const read = (given: string) => { ${statement} };`,
      ),
  ],
];

describe('a string call that gives a value', () => {
  const cases = VALUE_CALLS.flatMap(([call, opcode, printed]) =>
    RENDER_SOURCES.map(([source, string, app]) => {
      const written = call.replaceAll('$', string);
      const shown = printed ? `{${written}}` : `{${written} ? 'y' : 'n'}`;
      return [`${call} of ${source}, in render`, app(shown), opcode] as const;
    }),
  );
  const handled = VALUE_CALLS.flatMap(([call, opcode, printed]) =>
    HANDLER_SOURCES.map(([source, string, app]) => {
      const written = call.replaceAll('$', string);
      const setter = !printed
        ? 'setOk'
        : opcode === 'SNUM'
          ? 'setValue'
          : 'setCount';
      return [
        `${call} of ${source}, in a handler`,
        app(`${setter}(${written});`),
        opcode,
      ] as const;
    }),
  );

  // A list's row is built once per row it can hold, so its call is there as often.
  it.each([...cases, ...handled])('%s', (_title, source, opcode) => {
    expect(opCounts(source)[opcode]).toBeGreaterThanOrEqual(1);
  });
});

describe('a string call that gives text', () => {
  const cases = TEXT_CALLS.flatMap(([call, opcode]) => [
    ...RENDER_SOURCES.map(
      ([source, string, app]) =>
        [
          `${call} of ${source}, in render`,
          app(`{${call.replaceAll('$', string)}}`),
          opcode,
        ] as const,
    ),
    ...HANDLER_SOURCES.map(
      ([source, string, app]) =>
        [
          `${call} of ${source}, in a handler`,
          app(`setText(${call.replaceAll('$', string)});`),
          opcode,
        ] as const,
    ),
    ...HANDLER_SOURCES.map(
      ([source, string, app]) =>
        [
          `${call} of ${source}, kept in a local`,
          app(
            `const kept = ${call.replaceAll('$', string)}; setCount(kept.length);`,
          ),
          opcode,
        ] as const,
    ),
  ]);

  it.each(cases)('%s', (_title, source, opcode) => {
    expect(opCounts(source)[opcode]).toBeGreaterThanOrEqual(1);
  });

  it('trims the ends each call names', () => {
    const trimOf = (call: string) => {
      const bytes = compilePackage(
        appOf(
          `<Pressable onPress={() => setName(name + 'b')}><Text>{name.${call}()}</Text></Pressable>`,
        ),
        'app',
        SCREEN,
      ).program;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      for (let at = 0; at + 4 <= bytes.length; at += 4) {
        const word = view.getUint32(at, true);
        if (OP_NAMES[word & 0xff] === 'FMTTRIM' && word >>> 16 === 0) {
          return (word >>> 8) & 0xff;
        }
      }
      return 0;
    };
    expect(trimOf('trimStart')).toBe(1);
    expect(trimOf('trimEnd')).toBe(2);
    expect(trimOf('trim')).toBe(3);
  });

  it('applies the calls to a piece in the order they are written', () => {
    const shown = (calls: string) =>
      appOf(
        `<Pressable onPress={() => setName(name + 'b')}><Text>{name${calls}}</Text></Pressable>`,
      );
    const counts = opCounts(
      shown(".trim().slice(0, 2).toLowerCase().padStart(4, '*')"),
    );
    expect(counts.FMTTRIM).toBe(1);
    expect(counts.FMTSLICE).toBe(1);
    expect(counts.FMTLOWER).toBe(1);
    expect(counts.FMTPAD).toBe(1);
    expect(programOf(shown('.trim().toLowerCase()'))).not.toBe(
      programOf(shown('.toLowerCase().trim()')),
    );
  });

  it('prints a number with toString as String does', () => {
    const shown = (written: string) =>
      appOf(
        `<Pressable onPress={() => { setCount(count + 1); setValue(value + 1); }}><Text>${written}</Text></Pressable>`,
      );
    expect(programOf(shown('{count.toString()}|{value.toString()}'))).toBe(
      programOf(shown('{String(count)}|{String(value)}')),
    );
    expect(programOf(shown("{name.length.toString() + '!'}"))).toBe(
      programOf(shown("{String(name.length) + '!'}")),
    );
  });

  it('leaves a whole number as it is under toLowerCase', () => {
    const shown = (written: string) =>
      appOf(
        `<Pressable onPress={() => setCount(count + 1)}><Text>${written}</Text></Pressable>`,
      );
    expect(opCounts(shown('{String(count).toLowerCase()}')).FMTLOWER).toBe(
      undefined,
    );
  });
});

describe('a number read from text', () => {
  const pressed = (statement: string) =>
    appOf(
      `<Pressable onPress={() => { ${statement} }}><Text>{value}{count}{ok ? 'y' : 'n'}</Text></Pressable>`,
    );

  it('is tested with Number.isNaN by comparing it with itself', () => {
    const tested = opCounts(
      pressed('const read = Number(name); setOk(Number.isNaN(read));'),
    );
    const compared = opCounts(
      pressed('const read = Number(name); setOk(read === 1.5);'),
    );
    expect(tested.SNUM).toBe(1);
    expect(tested.FEQ).toBe(compared.FEQ);
    expect(tested.NOT).toBe((compared.NOT ?? 0) + 1);
  });

  it('is never NaN as a whole number', () => {
    const counts = opCounts(pressed('setOk(Number.isNaN(count));'));
    expect(counts.FEQ).toBe(undefined);
  });

  it('is the number itself when Number is given one', () => {
    expect(programOf(pressed('setValue(Number(count) + 0.5);'))).toBe(
      programOf(pressed('setValue(count + 0.5);')),
    );
  });

  it('is kept in a let that a test can replace', () => {
    const counts = opCounts(
      pressed(
        'let read = parseFloat(name); if (Number.isNaN(read)) read = 0; setValue(read * 2);',
      ),
    );
    expect(counts.SNUM).toBe(1);
  });
});

describe('a string call on a constant', () => {
  // Each folds to what JS gives, so the app is the one with the result written out.
  it.each([
    "'  a b '.trim()",
    "' a '.trimStart()",
    "' a '.trimEnd()",
    "'AbC Def'.toLowerCase()",
    "'abc'.length",
    "'abc'.indexOf('c')",
    "'abc'.indexOf('z')",
    "String('abc'.startsWith('ab'))",
    "String('abc'.endsWith('ab'))",
    '(12).toString()',
    '(1.5).toString()',
    "'x'.toString()",
    "Number('12.5')",
    "Number(' 7 ')",
    "Number('0x1F')",
    "parseInt('12px', 10)",
    "parseFloat('1.5rem')",
    'Number(3)',
    "String(Number.isNaN(Number('x')))",
    "String(Number.isNaN(parseInt('7', 10)))",
  ])('%s', expression => {
    const result = new Function(`return ${expression};`)() as string | number;
    const shown = (written: string) => appOf(`<Text>{${written}}</Text>`);
    expect(programOf(shown(expression))).toBe(
      programOf(shown(JSON.stringify(result))),
    );
    // And through a module constant.
    expect(
      programOf(
        appOf('<Text>{FOLDED}</Text>', `const FOLDED = ${expression};\n`),
      ),
    ).toBe(programOf(shown(JSON.stringify(result))));
  });

  it('runs no instruction for it', () => {
    const counts = opCounts(
      appOf(
        "<Text>{' a '.trim()}{'A'.toLowerCase()}{'abc'.length}{Number('2')}{'abc'.indexOf('b')}</Text>",
      ),
    );
    for (const opcode of ['FMTTRIM', 'FMTLOWER', 'SLEN', 'SNUM', 'SFIND']) {
      expect(counts[opcode]).toBe(undefined);
    }
  });
});

describe('a string call a package refuses', () => {
  const pressed = (statement: string) =>
    appOf(
      `<Pressable onPress={() => { ${statement} }}><Text>{name}{count}{value}{ok ? 'y' : 'n'}</Text></Pressable>`,
    );

  it.each([
    [
      'the length of a string built in place',
      'setCount(name.trim().length);',
      'AOT: length needs a string kept somewhere, not one built in place',
    ],
    [
      'a number read from a string built in place',
      'setValue(Number(name.trim()));',
      'AOT: Number needs a string kept somewhere, not one built in place',
    ],
    [
      'a search of a string built in place',
      "setOk(name.trim().startsWith('a'));",
      'AOT: startsWith needs a string kept somewhere, not one built in place',
    ],
    [
      'a search for a string built in place',
      'setCount(name.indexOf(text.trim()));',
      'AOT: indexOf needs a string kept somewhere, not one built in place',
    ],
    [
      'a string built in place compared',
      "setOk(name.trim() === '');",
      'AOT: a string built in place is used where only a kept one can be',
    ],
    [
      "startsWith's position",
      "setOk(name.startsWith('a', 1));",
      "AOT: startsWith's position is not supported",
    ],
    [
      "endsWith's length",
      "setOk(name.endsWith('a', 1));",
      "AOT: endsWith's position is not supported",
    ],
    [
      "indexOf's position",
      "setCount(name.indexOf('a', 1));",
      "AOT: indexOf's position is not supported",
    ],
    [
      'a search for a number',
      'setOk(name.startsWith(count));',
      'AOT: startsWith only searches for a string',
    ],
    [
      'a search with nothing to find',
      'setCount(name.indexOf());',
      'AOT: indexOf only searches for a string',
    ],
    [
      'a search of a number',
      "setOk(count.endsWith('a'));",
      'AOT: endsWith is only supported on a string',
    ],
    [
      'the length of a number',
      'setCount(count.length);',
      'AOT: unsupported member expression in a dynamic context',
    ],
    [
      'parseInt with no radix',
      'setValue(parseInt(name));',
      'AOT: parseInt takes a string and the radix 10',
    ],
    [
      'parseInt with another radix',
      'setValue(parseInt(name, 16));',
      'AOT: parseInt takes a string and the radix 10',
    ],
    [
      'parseInt with a radix from state',
      'setValue(parseInt(name, count));',
      'AOT: parseInt takes a string and the radix 10',
    ],
    [
      'parseInt of a number',
      'setValue(parseInt(value, 10));',
      'AOT: parseInt only reads a string',
    ],
    [
      'parseFloat of a number',
      'setValue(parseFloat(value));',
      'AOT: parseFloat only reads a string',
    ],
    [
      'Number of a boolean',
      'setValue(Number(ok));',
      'AOT: Number only reads a string or a number',
    ],
    [
      'Number with two values',
      'setValue(Number(name, 2));',
      'AOT: Number takes one value',
    ],
    [
      'Number with none',
      'setValue(Number());',
      'AOT: Number needs the text to read',
    ],
    [
      'Number.isNaN of a string',
      'setOk(Number.isNaN(name));',
      'AOT: Number.isNaN tests one number',
    ],
    [
      "toString's radix",
      'setName(count.toString(16));',
      "AOT: toString's radix is not supported",
    ],
    [
      'a trim of two values',
      'setName((name + text).trim());',
      'AOT: trim can only trim one value',
    ],
    [
      'a trim of a number',
      'setName(count.trimEnd());',
      'AOT: trimEnd is only supported on a string',
    ],
    [
      'toLowerCase of a boolean',
      'setName(ok.toLowerCase());',
      'AOT: toLowerCase is only supported on a string',
    ],
  ])('%s', (_title, statement, message) => {
    expect(() => compilePackage(pressed(statement), 'app', SCREEN)).toThrow(
      message,
    );
  });

  it.each([
    ["' a '.trim().startsWith('a', 1)", "startsWith's position"],
    ["parseInt('12')", 'parseInt takes a string and the radix 10'],
    ["parseInt('12', 16)", 'parseInt takes a string and the radix 10'],
    ['Number(true)', 'Number only reads a string or a number'],
    ['(12).toString(2)', "toString's radix is not supported"],
  ])('%s on a constant, as at run time', (expression, message) => {
    expect(() =>
      compilePackage(appOf(`<Text>{${expression}}</Text>`), 'app', SCREEN),
    ).toThrow(message);
  });
});

// The app's own Number, parseInt or parseFloat is called as any function of its own: the app compiles to what it
// does with the function under another name.
describe("the app's own function named as a number reader", () => {
  const READERS: [name: string, call: (name: string) => string][] = [
    ['Number', name => `${name}(name)`],
    ['parseInt', name => `${name}(name, 10)`],
    ['parseFloat', name => `${name}(name)`],
  ];

  /** The parameters the app's own function takes, as the global of its name is called. */
  const PARAMS: Record<string, string> = {
    Number: 'text: string',
    parseInt: 'text: string, radix: number',
    parseFloat: 'text: string',
  };

  /** Where the app's own binding of the name can be, as the app for a function name and its use. */
  const BINDINGS: [where: string, app: (name: string, use: Use) => string][] = [
    [
      'a module function',
      (name, use) =>
        use(
          `function ${name}(${PARAMS[name] ?? PARAMS.Number}) { return text.length + 1; }\n`,
          '',
        ),
    ],
    [
      'a module arrow',
      (name, use) =>
        use(
          `const ${name} = (${PARAMS[name] ?? PARAMS.Number}) => text.length + 1;\n`,
          '',
        ),
    ],
    [
      "an arrow in the component's body",
      (name, use) =>
        use(
          '',
          `  const ${name} = (${PARAMS[name] ?? PARAMS.Number}) => text.length + 1;`,
        ),
    ],
    [
      'a module function that returns a constant',
      (name, use) =>
        use(
          `function ${name}(${PARAMS[name] ?? PARAMS.Number}) { return 7; }\n`,
          '',
        ),
    ],
  ];

  type Use = (module: string, hooks: string) => string;

  /** How the call is used, as the app for what is written before it. */
  const USES: [how: string, app: (call: string) => Use][] = [
    [
      'in render',
      call => (module, hooks) =>
        appOf(
          `<Pressable onPress={() => setName(name + 'b')}><Text>{${call}}</Text></Pressable>`,
          module,
          hooks,
        ),
    ],
    [
      'in a handler',
      call => (module, hooks) =>
        appOf(
          `<Pressable onPress={() => setValue(${call})}><Text>{value}</Text></Pressable>`,
          module,
          hooks,
        ),
    ],
    [
      'in a handler local',
      call => (module, hooks) =>
        appOf(
          `<Pressable onPress={() => { const read = ${call}; setValue(read + 1); }}><Text>{value}</Text></Pressable>`,
          module,
          hooks,
        ),
    ],
    [
      'in a condition',
      call => (module, hooks) =>
        appOf(
          `<Pressable onPress={() => setName(name + 'b')}><Text>{${call} > 12 ? 'long' : 'short'}</Text></Pressable>`,
          module,
          hooks,
        ),
    ],
  ];

  const cases = READERS.flatMap(([reader, call]) =>
    BINDINGS.flatMap(([where, bound]) =>
      USES.map(
        ([how, use]) =>
          [
            `${reader} as ${where}, called ${how}`,
            bound(reader, use(call(reader))),
            bound('readIt', use(call('readIt'))).replace(
              PARAMS.Number,
              PARAMS[reader],
            ),
            reader,
          ] as const,
      ),
    ),
  );

  it.each(cases)('%s', (_title, shadowed, renamed, reader) => {
    const outcome = outcomeOf(shadowed).replaceAll(reader, 'readIt');
    expect(outcome).toBe(outcomeOf(renamed));
    expect(opCounts(shadowed).SNUM).toBe(undefined);
  });

  it.each(USES)('the global, %s, reads the text', (_how, use) => {
    for (const [reader, call] of READERS) {
      expect(opCounts(use(call(reader))('', '')).SNUM).toBe(1);
    }
  });

  it.each([
    [
      'a module constant',
      (name: string) =>
        appOf(
          `<Pressable onPress={() => setOk(${name}.isNaN(value))}><Text>{ok ? 'y' : 'n'}</Text></Pressable>`,
          `const ${name} = {isNaN: (given: number) => given > 1};\n`,
        ),
    ],
    [
      "a constant in the component's body",
      (name: string) =>
        appOf(
          `<Pressable onPress={() => setOk(${name}.isNaN(value))}><Text>{ok ? 'y' : 'n'}</Text></Pressable>`,
          '',
          `  const ${name} = {isNaN: (given: number) => given > 1};`,
        ),
    ],
  ])("Number.isNaN on the app's own Number, %s", (_where, app) => {
    expect(outcomeOf(app('Number')).replaceAll('Number', 'Checker')).toBe(
      outcomeOf(app('Checker')),
    );
  });

  it.each(READERS)(
    'a state named %s hides the global from a fold',
    (reader, call) => {
      const source =
        `${HEAD}\nexport function App() {\n` +
        `  const [${reader}, setReader] = useState(0);\n` +
        "  const [name, setName] = useState('ada');\n" +
        `  return <Pressable onPress={() => setReader(1)}><Text>{${call(reader).replace('name', "'5'")}}</Text></Pressable>;\n}\n`;
      expect(() => opCounts(source)).toThrow();
    },
  );
});
