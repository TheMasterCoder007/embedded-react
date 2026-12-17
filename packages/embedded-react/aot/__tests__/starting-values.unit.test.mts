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
import type {AotError} from '../compiler/diagnostics.mts';
import type {ScalarState} from '../compiler/types.mts';

// A state that starts from a class instance: each way a component reaches the instance, with each thing a start can
// read of it. Each compiles as the state started from the value itself, written in its place.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD = `import {createContext, useContext, useReducer, useRef, useState} from 'react';
import {Pressable, screen, Text, View} from 'embedded-react';

type Mode = 'light' | 'dark';
interface Item { id: number; name: string }

class Service {
  mode: Mode = 'light';
  level = 70.0;
  count = 3;
  on = true;
  pos = {x: 1.0, y: 2};
  items: Item[] = [{id: 1, name: 'a'}, {id: 2, name: 'b'}];
  later: Item[] = [];
  picked: string | null = null;
  width = screen.width / 2;

  change(mode: Mode) {
    this.mode = mode;
    this.level = 2;
    this.count += 1;
    this.on = !this.on;
    this.pos = {x: 4, y: 3};
    this.items.push({id: 3, name: 'c'});
    this.later.push({id: 4, name: 'd'});
    this.picked = 'z';
    this.width = 4;
  }

  get half() { return this.level / 2; }
  getMode() { return this.mode; }
  getPos() { return this.pos; }
  getPicked() { return this.picked; }
  label(prefix: string) {
    if (this.mode === 'dark') return prefix + 'D';
    return prefix + this.count;
  }
  pick() {
    switch (this.mode) {
      case 'dark': return 1;
      default: return 2;
    }
  }
  total() {
    let sum = 0;
    for (const item of this.items) {
      if (item.id === 9) continue;
      sum += item.id;
    }
    return sum;
  }
  average() {
    let sum = 0;
    for (let i = 0; i < 4; i++) sum += this.level;
    return sum / 4;
  }
  named(name: string) { return this.items.filter(item => item.name === name).length; }
  pickedName() { return this.picked ?? 'none'; }
  bump() { this.count += 1; return this.count; }
  now() { return Date.now(); }
  again(): number { return this.again(); }
}

const service = new Service();
const holder = {service, kind: 'k'};
class Owner { inner = service; }
const owner = new Owner();
const Plain = createContext(service);
const Boxed = createContext({svc: service, tint: 'red'});
`;

/** How a component reaches the instance: what is before its state, what it names the instance, and how it is used. */
const REACHES: Record<
  string,
  {params?: string; before?: string; name: string; use?: string; also?: string}
> = {
  'the module': {name: 'service'},
  'a const': {before: 'const svc = service;', name: 'svc'},
  'another instance': {name: 'owner.inner'},
  'an object': {name: 'holder.service'},
  'a prop': {params: '{svc}: any', name: 'svc', use: '<C svc={service} />'},
  'a renamed prop': {
    params: '{svc: own}: any',
    name: 'own',
    use: '<C svc={service} />',
  },
  'whole props': {
    params: 'props: any',
    name: 'props.svc',
    use: '<C svc={service} />',
  },
  'an object prop': {
    params: '{box}: any',
    name: 'box.service',
    use: '<C box={holder} />',
  },
  'a prop two deep': {
    params: '{svc}: any',
    name: 'svc',
    use: '<D svc={service} />',
    also: 'function D({svc}: any) { return <C svc={svc} />; }\n',
  },
  'a context': {before: 'const svc = useContext(Plain);', name: 'svc'},
  'a context object': {
    before: 'const {svc} = useContext(Boxed);',
    name: 'svc',
  },
  'a provider': {
    before: 'const {svc} = useContext(Boxed);',
    name: 'svc',
    use: "<Boxed.Provider value={{svc: service, tint: 'blue'}}><C /></Boxed.Provider>",
  },
};

/** What the state starts from, of instance S; the value that is; and how the state is shown. */
const STARTS: Record<string, [start: string, value: string, shown?: string]> = {
  'a string field': ['S.mode', "'light'"],
  'a fraction': ['S.level', '70.0'],
  'a whole number': ['S.count', '3'],
  'a boolean': ['S.on', 'true', "s ? 'y' : 'n'"],
  'an object field': ['S.pos', '{x: 1.0, y: 2}', 's.x'],
  "an object's field": ['S.pos.x', '1.0'],
  'a list field': [
    'S.items',
    "[{id: 1, name: 'a'}, {id: 2, name: 'b'}]",
    's.length',
  ],
  "a list's length": ['S.items.length', '2'],
  "an item's field": ['S.items[1].name', "'b'"],
  'a filtered list': [
    'S.items.filter(item => item.id > 1)',
    "[{id: 2, name: 'b'}]",
    's.length',
  ],
  'a getter': ['S.half', '35.0'],
  'a method': ['S.getMode()', "'light'"],
  'a method giving an object': ['S.getPos()', '{x: 1.0, y: 2}', 's.x'],
  'a method with an argument': ["S.label('n')", "'n3'"],
  'a method with a switch': ['S.pick()', '2'],
  'a method with a loop': ['S.total()', '3'],
  'a method with a loop over fractions': ['S.average()', '70.0'],
  'a method with a filter': ["S.named('b')", '1'],
  'a method with a fallback': ['S.pickedName()', "'none'"],
  arithmetic: ['S.count * 2 + 1', '7'],
  'a choice': ["S.mode === 'dark' ? 1 : 0", '0'],
  text: ['`mode ${S.mode}`', "'mode light'"],
  'an object of them': [
    '{a: S.mode, b: S.level}',
    "{a: 'light', b: 70.0}",
    's.b',
  ],
};

const appFor = (
  reach: (typeof REACHES)[string],
  start: string,
  shown = 's',
): string =>
  `${HEAD}${reach.also ?? ''}
function C(${reach.params ?? ''}) {
  ${reach.before ?? ''}
  const [s, setS] = useState(${start});
  return <Text>{${shown}}</Text>;
}
export function App() {
  const [drawn, setDrawn] = useState(0);
  return (
    <View>
      <Pressable onPress={() => { service.change('dark'); setDrawn(drawn + 1); }}><Text>{drawn}</Text></Pressable>
      ${reach.use ?? '<C />'}
    </View>
  );
}
`;

const programOf = (source: string) =>
  compilePackage(source, 'app', SCREEN).program;

/** The states of the component the app renders once, by name. */
const statesOf = (source: string) =>
  new Map(
    lowerApp(source, resolveOptions(SCREEN)).state.map(state => [
      state.slotName,
      state,
    ]),
  );

/** The message and hint a compile fails with. */
const failure = (source: string): AotError => {
  try {
    compilePackage(source, 'app', SCREEN);
  } catch (error) {
    return error as AotError;
  }
  throw new Error('it compiled');
};

describe('a state that starts from a class instance', () => {
  for (const [reachName, reach] of Object.entries(REACHES)) {
    describe(`reached through ${reachName}`, () => {
      it.each(Object.entries(STARTS))(
        'starts from %s',
        (_, [start, value, shown]) => {
          expect(
            programOf(
              appFor(reach, start.replaceAll('S.', `${reach.name}.`), shown),
            ),
          ).toEqual(programOf(appFor(reach, value, shown)));
        },
      );
    });
  }

  const start = (
    value: string,
    before = '',
    rest: Partial<(typeof REACHES)[string]> = {},
  ) => appFor({name: 'service', before, ...rest}, value);

  it('starts null with the kind the field holds', () => {
    for (const read of ['service.picked', 'service.getPicked()']) {
      const states = statesOf(
        appFor(REACHES['the module'], read, "s ?? 'none'"),
      );
      expect(states.get('c0_s')).toMatchObject({
        slotKind: 'string',
        initial: '',
      });
      expect(states.get('c0_s?')).toMatchObject({isBoolean: true, initial: 0});
    }
  });

  it('starts empty with the rows the field holds', () => {
    const list = statesOf(
      appFor(REACHES['the module'], 'service.later', 's.length'),
    ).get('c0_s');
    expect(list).toMatchObject({kind: 'list', items: []});
    expect(
      list?.kind === 'list' &&
        list.struct.fields.map(({key, kind}) => [key, kind]),
    ).toEqual([
      ['id', 'int'],
      ['name', 'string'],
    ]);
  });

  it.each([
    'screen.width > 400 ? "wide" : "narrow"',
    'panel.pick()',
    'panel.pickByIf()',
    'panel.pickBySwitch()',
    'pickByIf()',
  ])(
    'starts as each panel has it when a branch reads the screen: %s',
    value => {
      const source = `import {useState} from 'react';
import {screen, Text, View} from 'embedded-react';
class Panel {
  width = screen.width;
  pick() { return this.width > 400 ? 'wide' : 'narrow'; }
  pickByIf() { if (this.width > 400) return 'wide'; return 'narrow'; }
  pickBySwitch() { switch (this.width > 400) { case true: return 'wide'; default: return 'narrow'; } }
}
const panel = new Panel();
function pickByIf() { if (screen.width > 400) return 'wide'; return 'narrow'; }
export function App() {
  const [size, setSize] = useState(${value});
  return <View><Text onPress={() => setSize('none')}>{size}</Text></View>;
}`;
      const small = {width: 240, height: 320};
      const large = {width: 800, height: 480};
      const startOn = (screen: typeof small): unknown => {
        const app = lowerApp(source, resolveOptions({...SCREEN, screen}));
        return (app.state[0] as ScalarState).initial;
      };
      expect(startOn(small)).toBe('narrow');
      expect(startOn(large)).toBe('wide');

      // The package has a layout for each, picked by a check on the panel's width.
      const {panels} = compilePackage(source, 'app', {
        filename: 'App.tsx',
        screens: [small, large],
      });
      expect(panels.map(panel => panel.width)).toEqual([240, 800]);
      expect(panels.every(panel => panel.check.reads.width)).toBe(true);
    },
  );

  it('starts from a field worked out from the screen at boot', () => {
    expect(statesOf(start('service.width')).get('c0_s')).toMatchObject({
      slotKind: 'float',
      bootInitial: {type: {kind: 'float'}},
    });
  });

  it('starts from a const, a prop or a function that reads a field', () => {
    const level = {slotKind: 'float', initial: 35};
    expect(
      statesOf(start('first', 'const first = service.level / 2;')).get('c0_s'),
    ).toMatchObject(level);
    expect(
      statesOf(
        start('first', '', {
          params: '{first}: any',
          use: '<C first={service.level / 2} />',
        }),
      ).get('c0_s'),
    ).toMatchObject(level);
    expect(
      statesOf(start('half()', 'const half = () => service.level / 2;')).get(
        'c0_s',
      ),
    ).toMatchObject(level);
  });

  it('starts a reducer from a field', () => {
    const source = (value: string) =>
      start(
        "''",
        `const [mode, dispatch] = useReducer((state: string, action: Mode) => action, ${value});`,
      );
    expect(programOf(source('service.getMode()'))).toEqual(
      programOf(source("'light'")),
    );
  });

  it('starts from a constant array', () => {
    const source = appFor({name: ''}, 'ITEMS', 's.length').replace(
      'const holder',
      'const ITEMS = [1, 2];\nconst holder',
    );
    expect(statesOf(source).get('c0_s')).toMatchObject({
      kind: 'list',
      items: [1, 2],
    });
  });

  it('reads the closest binding of a name', () => {
    // A const of the component, a prop, and a method's parameter, each named as something further out.
    expect(
      statesOf(start('service', 'const service = 4;')).get('c0_s'),
    ).toMatchObject({initial: 4});
    expect(
      statesOf(
        start('holder', '', {
          params: '{holder}: any',
          use: '<C holder={service.count} />',
        }),
      ).get('c0_s'),
    ).toMatchObject({initial: 3});
    expect(
      statesOf(
        start("service.label('p')").replace(
          'const holder',
          "const prefix = 'module';\nconst holder",
        ),
      ).get('c0_s'),
    ).toMatchObject({initial: 'p3'});
    // A method reads the module's names, not its caller's.
    expect(
      statesOf(
        start('service.scaled()', 'const SCALE = 100;').replace(
          'class Service {',
          'const SCALE = 2;\nclass Service {\n  scaled() { return this.count * SCALE; }',
        ),
      ).get('c0_s'),
    ).toMatchObject({initial: 6});
  });

  it.each([
    ['other', 'const [other, setOther] = useState(1);', 'state "other"'],
    [
      'other + service.count',
      'const [other, setOther] = useState(1);',
      'state "other"',
    ],
    ['other', 'const [other, setOther] = useState({a: 1});', 'state "other"'],
    ['other.a', 'const [other, setOther] = useState({a: 1});', 'state "other"'],
    ['ref.current', 'const ref = useRef(0);', 'ref "ref"'],
    [
      'twice',
      'const [other, setOther] = useState(1); const twice = other * 2;',
      '"twice", which reads state "other"',
    ],
    ['Date.now()', '', 'Date.now()'],
    ['Math.random()', '', 'Math.random()'],
    ['service.now()', '', '"service.now", which reads Date.now()'],
    ['service.bump()', '', '"service.bump", which sets field "service.count"'],
    ['service.again()', '', '"service.again", which calls itself'],
    ['service', '', 'instance "service"'],
  ])('refuses %s after %s', (value, before, named) => {
    const error = failure(start(value, before));
    expect(error.message).toContain(
      `AOT: state "s" can't start from ${named}\n`,
    );
    expect(error.aotHint).toContain(
      "worked out from constants, the app's own functions and class instances' fields",
    );
    expect(error.aotLoc).toBeTruthy();
  });

  it('refuses a prop that reads state, by both names', () => {
    const source = start('first', '', {
      params: '{first}: any',
      use: '<C first={drawn + 1} />',
    });
    expect(failure(source).message).toContain(
      'AOT: state "s" can\'t start from prop "first" of <C>, which reads state "drawn"',
    );
  });

  it('refuses a method whose loop never ends', () => {
    const source = start('service.spin()').replace(
      'class Service {',
      'class Service {\n  spin() { let n = 0; while (true) { n++; } return n; }',
    );
    expect(failure(source).message).toContain(
      '"service.spin", which loops for too long',
    );
  });
});
