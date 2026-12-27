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

// The list calls that give one value: some, every, findIndex, find and reduce. Each is the loop it stands for, so a
// call must compile to the program its loop written out by hand does. What they give is checked in both flows by the
// list-calls frames.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useMemo, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n" +
  'const PRICES = [{id: 1, price: 3, done: true}, {id: 2, price: 4, done: false}];\n';

const STATES =
  "  const [items, setItems] = useState([{id: 1, title: 'a', price: 2, done: false}]);\n" +
  '  const [id, setId] = useState(1);\n' +
  '  const [n, setN] = useState(0);\n' +
  '  const [ok, setOk] = useState(false);\n' +
  "  const [word, setWord] = useState('');\n";

/** An app whose App runs `hooks` after its states and returns `jsx`, with `module` before it. */
const appOf = (hooks: string, jsx: string, module = '') =>
  `${HEAD}${module}\nexport function App() {\n${STATES}${hooks}\n  return ${jsx};\n}\n`;

/** What compiling an app gives: its program, or the first line of its refusal. */
function outcomeOf(source: string): string {
  try {
    return Buffer.from(compilePackage(source, 'app', SCREEN).program).toString(
      'hex',
    );
  } catch (error) {
    return (error as Error).message.split('\n')[0];
  }
}

/** An app's program, which it must have. */
function programOf(source: string): string {
  const outcome = outcomeOf(source);
  expect(outcome).toMatch(/^[0-9a-f]+$/);
  return outcome;
}

/** Each call on the list `$`, the loop it stands for as a memo's body, and how its value `v` is shown. */
const CALLS: [method: string, call: string, loop: string, shown: string][] = [
  [
    'some',
    '$.some(item => item.done)',
    'for (const item of $) { if (item.done) return true; } return false;',
    "{v ? 'y' : 'n'}",
  ],
  [
    'every',
    '$.every(item => item.done)',
    'for (const item of $) { if (!item.done) return false; } return true;',
    "{v ? 'y' : 'n'}",
  ],
  [
    'findIndex',
    '$.findIndex(item => item.id === id)',
    'for (const [at, item] of $.entries()) { if (item.id === id) return at; } return -1;',
    '{v}',
  ],
  [
    'reduce',
    '$.reduce((sum, item) => sum + item.price, 0)',
    'let sum = 0; for (const item of $) { sum = sum + item.price; } return sum;',
    '{v}',
  ],
];

/** Each list a call can go over. */
const LISTS: [source: string, list: string][] = [
  ['a list state', 'items'],
  ['a constant array', 'PRICES'],
  ['a filtered list', 'items.filter(each => each.price > 1)'],
  ['a sorted list', 'items.toSorted((a, b) => a.price - b.price)'],
];

/** Each place a call's value can be worked out, as an app around the call `{E}` on `items`. */
const PLACES: [place: string, app: (call: string, shown: string) => string][] =
  [
    [
      'a const in render',
      (call, shown) => appOf(`const v = ${call};`, `<Text>${shown}</Text>`),
    ],
    [
      'a useMemo',
      (call, shown) =>
        appOf(
          `const v = useMemo(() => ${call}, [items, id]);`,
          `<Text>${shown}</Text>`,
        ),
    ],
    [
      "a useMemo's block",
      (call, shown) =>
        appOf(
          `const v = useMemo(() => { const got = ${call}; return got; }, [items, id]);`,
          `<Text>${shown}</Text>`,
        ),
    ],
    [
      'a function of the app',
      (call, shown) =>
        appOf(
          'const v = worked(items, id);',
          `<Text>${shown}</Text>`,
          `function worked(items, id) { return ${call}; }\n`,
        ),
    ],
    [
      'a handler',
      call =>
        appOf(
          '',
          `<Pressable onPress={() => { const v = ${call}; setWord(String(v)); }}><Text>{word}</Text></Pressable>`,
        ),
    ],
    [
      'an effect',
      call =>
        appOf(
          `useEffect(() => { const v = ${call}; setWord(String(v)); }, [id]);`,
          '<Text>{word}</Text>',
        ),
    ],
    [
      'a setter argument',
      call =>
        appOf(
          '',
          `<Pressable onPress={() => setWord(String(${call}))}><Text>{word}</Text></Pressable>`,
        ),
    ],
    [
      'a condition',
      call =>
        appOf(
          '',
          `<View>{${call} ? <Text>yes</Text> : <Text>no</Text>}</View>`,
        ),
    ],
    ['a style', call => appOf('', `<View style={{width: ${call} ? 8 : 4}} />`)],
  ];

describe('a list call that gives one value', () => {
  for (const [method, call, loop, shown] of CALLS) {
    for (const [source, list] of LISTS) {
      it(`${method} over ${source} is the loop written out`, () => {
        const text = `<Text>${shown}</Text>`;
        const called = appOf(`const v = ${call.replace('$', list)};`, text);
        const looped = appOf(
          `const v = useMemo(() => { ${loop.replace('$', list)} }, [items, id]);`,
          text,
        );
        expect(programOf(called)).toBe(programOf(looped));
      });
    }

    for (const [place, app] of PLACES) {
      it(`${method} compiles in ${place}`, () => {
        programOf(app(call.replace('$', 'items'), shown));
      });
    }

    it(`${method} over a list a component is passed is the loop written out`, () => {
      const row = (body: string) =>
        appOf(
          '',
          '<Row list={items} id={id} />',
          `function Row({list, id}) { ${body} return <Text>${shown}</Text>; }\n`,
        );
      expect(programOf(row(`const v = ${call.replace('$', 'list')};`))).toBe(
        programOf(
          row(
            `const v = useMemo(() => { ${loop.replace('$', 'list')} }, [list, id]);`,
          ),
        ),
      );
    });
  }

  it('reduce works out a string, a boolean and a fraction', () => {
    programOf(
      appOf(
        "const v = items.reduce((text, item) => text + item.title + ' ', '');",
        '<Text>{v}</Text>',
      ),
    );
    programOf(
      appOf(
        'const v = items.reduce((all, item) => all && item.done, true);',
        "<Text>{v ? 'y' : 'n'}</Text>",
      ),
    );
    programOf(
      appOf(
        'const v = items.reduce((sum, item) => sum + item.price / 2, 0);',
        '<Text>{v}</Text>',
      ),
    );
  });

  it('reads a list of plain values', () => {
    const plain = (hooks: string) =>
      appOf(
        `const [values] = useState([1, 2, 3]);\n${hooks}`,
        '<Text>{v}</Text>',
      );
    expect(
      programOf(
        plain('const v = values.reduce((sum, each) => sum + each, 0);'),
      ),
    ).toBe(
      programOf(
        plain(
          'const v = useMemo(() => { let sum = 0; for (const each of values) { sum = sum + each; } return sum; }, [values]);',
        ),
      ),
    );
    programOf(
      appOf(
        'const [values] = useState([1, 2, 3]);\nconst v = values.find(each => each > n);',
        '<Text>{v ?? 0}</Text>',
      ),
    );
  });

  it('works out a call inside another', () => {
    programOf(
      appOf(
        'const v = items.some(item => PRICES.some(price => price.id === item.id));',
        "<Text>{v ? 'y' : 'n'}</Text>",
      ),
    );
    programOf(
      appOf(
        'const v = items.reduce((sum, item) => sum + PRICES.findIndex(price => price.id === item.id), 0);',
        '<Text>{v}</Text>',
      ),
    );
  });
});

/** Each way to write the function a test call is given, all of them the same test. */
const TESTS: [form: string, callback: string][] = [
  ['an arrow', 'item => item.done && item.price > n'],
  ['a function', 'function (item) { return item.done && item.price > n; }'],
  ['an arrow with a block', 'item => { return item.done && item.price > n; }'],
  ['an item taken apart', '({done, price}) => done && price > n'],
];

/** Functions of the app a call can name. */
const NAMED =
  'const isDone = item => item.done;\n' +
  'function isOpen(item) { if (item.price > 3) return false; return !item.done; }\n' +
  'const late = (item, index) => index > 0 && item.done;\n' +
  'const add = (sum, item) => sum + item.price;\n' +
  'const addLate = (sum, item, index) => (index > 0 ? sum + item.price : sum);\n';

describe('the function a list call is given', () => {
  for (const method of ['some', 'every', 'findIndex', 'find']) {
    for (const [form, callback] of TESTS) {
      it(`${method} takes ${form}`, () => {
        programOf(
          appOf(
            `const v = items.${method}(${callback});`,
            '<Text>{String(!!v)}</Text>',
          ),
        );
      });
    }
  }

  it('branches and returns in a block', () => {
    programOf(
      appOf(
        'const v = items.some(item => { if (item.price > 3) { return false; } const half = item.price / 2; return half > n; });',
        "<Text>{v ? 'y' : 'n'}</Text>",
      ),
    );
    programOf(
      appOf(
        'const v = items.reduce((sum, item) => { if (item.done) return sum; return sum + item.price; }, 0);',
        '<Text>{v}</Text>',
      ),
    );
    // A test that ends without a `return` gives undefined: no match.
    programOf(
      appOf(
        'const v = items.findIndex(item => { if (item.done) return true; });',
        '<Text>{v}</Text>',
      ),
    );
  });

  it('reads the index', () => {
    expect(
      programOf(
        appOf(
          'const v = items.some((item, index) => index > n && item.done);',
          "<Text>{v ? 'y' : 'n'}</Text>",
        ),
      ),
    ).toBe(
      programOf(
        appOf(
          'const v = useMemo(() => { for (const [index, item] of items.entries()) { if (index > n && item.done) return true; } return false; }, [items, n]);',
          "<Text>{v ? 'y' : 'n'}</Text>",
        ),
      ),
    );
    programOf(
      appOf(
        'const v = items.reduce((sum, item, index) => sum + item.price * index, 0);',
        '<Text>{v}</Text>',
      ),
    );
    programOf(
      appOf(
        'const v = items.findIndex((item, index) => index > n && item.done);',
        '<Text>{v}</Text>',
      ),
    );
  });

  it('can be a function of the app, by name', () => {
    const named = (call: string) =>
      programOf(appOf(`const v = ${call};`, '<Text>{String(v)}</Text>', NAMED));
    expect(named('items.some(isDone)')).toBe(
      named('items.some(item => item.done)'),
    );
    named('items.every(isOpen)');
    named('items.findIndex(late)');
    named('items.reduce(add, 0)');
    named('items.reduce(addLate, 0)');
    named('items.find(isDone)?.price');
    programOf(
      appOf(
        '',
        '<Pressable onPress={() => { const isDear = item => item.price > n; setOk(items.some(isDear)); }}><Text>x</Text></Pressable>',
      ),
    );
  });

  it('is passed a list item by a function of the app', () => {
    programOf(
      appOf(
        '',
        "<View>{items.map(item => <Text key={item.id}>{isDone(item) ? 'y' : 'n'}</Text>)}</View>",
        NAMED,
      ),
    );
    programOf(
      appOf(
        'const v = isOpen(items[n]);',
        "<Text>{v ? 'y' : 'n'}</Text>",
        NAMED,
      ),
    );
  });
});

/** Each way the item a find gives is read, as JSX around the item `f`, and the same read of `items[at]`. */
const FIND_READS: [read: string, found: string, indexed: string][] = [
  ['with ?.', '<Text>{f?.title}</Text>', '<Text>{items[at]?.title}</Text>'],
  [
    'with ?. and ??',
    "<Text>{f?.title ?? 'none'}</Text>",
    "<Text>{items[at]?.title ?? 'none'}</Text>",
  ],
  [
    'in a test',
    "<Text>{f ? f.title : 'none'}</Text>",
    "<Text>{items[at] ? items[at].title : 'none'}</Text>",
  ],
  [
    'in a negated test',
    "<Text>{!f ? 'none' : f.title}</Text>",
    "<Text>{!items[at] ? 'none' : items[at].title}</Text>",
  ],
  [
    'under &&',
    '<View>{f && <Text>{f.title}</Text>}</View>',
    '<View>{items[at] && <Text>{items[at].title}</Text>}</View>',
  ],
  [
    'in a style',
    '<View style={{width: f?.price ?? 4}} />',
    '<View style={{width: items[at]?.price ?? 4}} />',
  ],
  [
    'as a prop',
    '<View>{f && <Row item={f} />}</View>',
    '<View>{items[at] && <Row item={items[at]} />}</View>',
  ],
];

const ROW = 'function Row({item}) { return <Text>{item.title}</Text>; }\n';

const AT =
  'const at = useMemo(() => { for (const [i, item] of items.entries()) { if (item.id === id) return i; } return -1; }, [items, id]);';

describe('the item a find gives', () => {
  for (const [read, found, indexed] of FIND_READS) {
    it(`is the item at its findIndex, read ${read}`, () => {
      const viaIndex = programOf(appOf(AT, indexed, ROW));
      expect(
        programOf(
          appOf('const f = items.find(item => item.id === id);', found, ROW),
        ),
      ).toBe(viaIndex);
      expect(
        programOf(
          appOf(
            'const f = useMemo(() => items.find(item => item.id === id), [items, id]);',
            found,
            ROW,
          ),
        ),
      ).toBe(viaIndex);
    });
  }

  it('is read in place', () => {
    expect(
      programOf(
        appOf('', '<Text>{items.find(item => item.id === id)?.title}</Text>'),
      ),
    ).toBe(programOf(appOf(AT, '<Text>{items[at]?.title}</Text>')));
  });

  it('is kept in a const of a handler, an effect and a function', () => {
    programOf(
      appOf(
        '',
        '<Pressable onPress={() => { const f = items.find(item => item.id === id); if (f) { setWord(f.title); } }}><Text>{word}</Text></Pressable>',
      ),
    );
    programOf(
      appOf(
        '',
        '<Pressable onPress={() => { const f = items.find(item => item.id === id); if (!f) return; setN(f.price); }}><Text>{n}</Text></Pressable>',
      ),
    );
    programOf(
      appOf(
        "useEffect(() => { const f = items.find(item => item.id === id); setWord(f?.title ?? 'none'); }, [id]);",
        '<Text>{word}</Text>',
      ),
    );
    programOf(
      appOf(
        'const v = priceOf(id);',
        '<Text>{v}</Text>',
        'const priceOf = id => { const price = PRICES.find(each => each.id === id); return price ? price.price : 0; };\n',
      ),
    );
    programOf(
      appOf(
        'const v = useMemo(() => { const f = items.find(item => item.id === id); if (f) return f.price; return 0; }, [items, id]);',
        '<Text>{v}</Text>',
      ),
    );
  });

  it('comes from a filtered list, a sorted list and a constant array', () => {
    for (const list of [
      'items.filter(each => each.done)',
      'items.toSorted((a, b) => a.price - b.price)',
      'PRICES',
    ]) {
      programOf(
        appOf(
          `const f = ${list}.find(item => item.id === id);`,
          '<Text>{f?.price}</Text>',
        ),
      );
    }
  });
});

/** Each name around a call that the call's function can give a parameter: a state, a const, a prop, the list. */
const SHADOWED = ['n', 'id', 'items', 'PRICES', 'shown', 'limit', 'v', 'Row'];

/** Each call with a parameter named `$`, which reads nothing else by that name. */
const SHADOWING: [what: string, call: string][] = [
  ["some's item", 'items.some($ => $.done)'],
  ["every's item", 'items.every($ => $.done)'],
  ["findIndex's item", 'items.findIndex($ => $.done)'],
  ["findIndex's index", 'items.findIndex((item, $) => $ > 0 && item.done)'],
  ["find's item", 'items.find($ => $.done)?.price'],
  ["reduce's value", 'items.reduce(($, item) => $ + item.price, 0)'],
  ["reduce's item", 'items.reduce((sum, $) => sum + $.price, 0)'],
  ["reduce's index", 'items.reduce((sum, item, $) => sum + $, 0)'],
  [
    "a block's local",
    'items.some(item => { const $ = item.price; return $ > 1; })',
  ],
];

/** Where the call is written, among the names it can hide: `shown` is a render const and `limit` a prop. */
const SHADOW_PLACES: [place: string, app: (call: string) => string][] = [
  [
    'render',
    call =>
      appOf(
        '',
        '<Row limit={n} />',
        `function Row({limit}) {\n${STATES}  const shown = n + limit;\n  const v = ${call};\n` +
          '  return <Text>{String(v)}{shown}{limit}{id}{PRICES.length}</Text>;\n}\n',
      ),
  ],
  [
    'a handler',
    call =>
      appOf(
        '',
        '<Row limit={n} />',
        `function Row({limit}) {\n${STATES}  const shown = n + limit;\n` +
          `  return <Pressable onPress={() => { const v = ${call}; setWord(String(v) + shown + limit + id); }}>` +
          '<Text>{word}{PRICES.length}</Text></Pressable>;\n}\n',
      ),
  ],
];

describe("a name a list call's function hides", () => {
  for (const [place, app] of SHADOW_PLACES) {
    for (const [what, call] of SHADOWING) {
      it(`${what} can share any name around it, in ${place}`, () => {
        const fresh = programOf(app(call.replaceAll('$', 'fresh')));
        for (const name of SHADOWED) {
          // A reduce's value named as its list is refused (below).
          if (name === 'items' && what === "reduce's value") continue;
          expect([name, outcomeOf(app(call.replaceAll('$', name)))]).toEqual([
            name,
            fresh,
          ]);
        }
      });
    }
  }

  it("reads a starting value named as the reduce's own value", () => {
    expect(
      programOf(
        appOf(
          'const v = items.reduce((n, item) => n + item.price, n);',
          '<Text>{v}</Text>',
        ),
      ),
    ).toBe(
      programOf(
        appOf(
          'const v = items.reduce((sum, item) => sum + item.price, n);',
          '<Text>{v}</Text>',
        ),
      ),
    );
  });
});

describe("a reduce's value named as something in its list's expression", () => {
  const reduced = (list: string, name: string) =>
    appOf(
      `const [boxes] = useState([{sum: 1, price: 2, done: true}]);\n  const v = ${list}.reduce((${name}, item) => ${name} + item.price, 0);`,
      '<Text>{v}</Text>',
    );

  it("can share a name with a parameter of the list's own function", () => {
    for (const list of [
      'items.filter(sum => sum.done)',
      'items.toSorted((sum, other) => sum.price - other.price)',
      'items.filter((item, sum) => sum > 0)',
    ]) {
      expect([list, outcomeOf(reduced(list, 'sum'))]).toEqual([
        list,
        programOf(reduced(list, 'fresh')),
      ]);
    }
  });

  it('can share a name with a field the list reads', () => {
    expect(outcomeOf(reduced('boxes.filter(box => box.sum > 0)', 'sum'))).toBe(
      programOf(reduced('boxes.filter(box => box.sum > 0)', 'fresh')),
    );
  });

  it('is refused when the list reads that name from around it', () => {
    expect(
      outcomeOf(reduced('items.filter(item => item.price > n)', 'n')),
    ).toMatch(/names its value so far "n", as the list it goes over/);
  });
});

/** Each call that is refused, and what its refusal says. */
const REFUSALS: [what: string, app: string, message: RegExp][] = [
  [
    'a reduce with no starting value',
    appOf(
      'const v = items.reduce((sum, item) => sum + item.price);',
      '<Text>{v}</Text>',
    ),
    /\.reduce needs a starting value/,
  ],
  [
    'a reduce to an array',
    appOf(
      'const v = items.reduce((all, item) => [...all, item.id], []);',
      '<Text>{v.length}</Text>',
    ),
    /\.reduce to an array or an object is not supported/,
  ],
  [
    'a reduce to an object',
    appOf(
      'const v = items.reduce((all, item) => ({...all, last: item.id}), {});',
      '<Text>{v.last}</Text>',
    ),
    /\.reduce to an array or an object is not supported/,
  ],
  [
    "a reduce's value named as its list",
    appOf(
      'const v = items.reduce((items, item) => items + item.price, 0);',
      '<Text>{v}</Text>',
    ),
    /names its value so far "items", as the list it goes over/,
  ],
  [
    "a reduce's function that can end without a value",
    appOf(
      'const v = items.reduce((sum, item) => { if (item.done) return sum + 1; }, 0);',
      '<Text>{v}</Text>',
    ),
    /can end without returning the value so far/,
  ],
  [
    'a function that takes the list',
    appOf(
      'const v = items.some((item, index, all) => all.length > index);',
      "<Text>{v ? 'y' : 'n'}</Text>",
    ),
    /takes the list as a parameter/,
  ],
  [
    'an async function',
    appOf(
      '',
      '<Pressable onPress={() => setOk(items.some(async item => item.done))}><Text>x</Text></Pressable>',
    ),
    /async/,
  ],
  [
    'a value that is no function',
    appOf('const v = items.some(ok);', "<Text>{v ? 'y' : 'n'}</Text>"),
    /needs a function written in the call, or a function of the app by name/,
  ],
  [
    'a return from a loop inside the function',
    appOf(
      'const v = items.some(item => { for (const price of PRICES) { if (price.id === item.id) return true; } return false; });',
      "<Text>{v ? 'y' : 'n'}</Text>",
    ),
    /returns from inside a loop of its own/,
  ],
  [
    'a call on a list that map makes',
    appOf(
      'const v = items.map(item => item.price).some(price => price > 2);',
      "<Text>{v ? 'y' : 'n'}</Text>",
    ),
    /\.some is called on something that is not a list/,
  ],
  [
    'a call on a number',
    appOf('const v = n.find(each => each);', '<Text>{v}</Text>'),
    /\.find is called on something that is not a list/,
  ],
  [
    'a call in a list row',
    appOf(
      '',
      "<View>{items.map(item => <Text key={item.id}>{items.some(other => other.id > item.id) ? 'y' : 'n'}</Text>)}</View>",
    ),
    /a list's \.some\(…\) loops, so it can't be used inside a list row/,
  ],
  [
    'a function that sets state',
    appOf(
      '',
      '<Pressable onPress={() => setOk(items.some(item => { setN(item.price); return item.done; }))}><Text>x</Text></Pressable>',
    ),
    /a list's \.some\(…\) can't call setN/,
  ],
  [
    'a found item kept in a let',
    appOf(
      '',
      '<Pressable onPress={() => { let f = items.find(item => item.id === id); if (f) setN(f.price); }}><Text>x</Text></Pressable>',
    ),
    /an item a find gives in a handler, effect or timer must be a const/,
  ],
];

describe('a list call that is refused', () => {
  for (const [what, app, message] of REFUSALS) {
    it(`refuses ${what}`, () => {
      expect(outcomeOf(app)).toMatch(message);
    });
  }
});
