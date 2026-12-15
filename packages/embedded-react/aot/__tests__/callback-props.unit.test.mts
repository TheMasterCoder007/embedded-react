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

// Functions a component is given as props or through a context, and ones written in a handler, called there.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {createContext, useCallback, useContext, useEffect, useMemo, useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

/** An app with `before` at module level, the states `done` and `dark`, and `jsx` in its View. */
const appOf = (before: string, jsx: string, hooks = '') =>
  `${HEAD}${before}\nexport function App() {\n` +
  '  const [done, setDone] = useState(0);\n' +
  `  const [dark, setDark] = useState(false);\n${hooks}\n` +
  `  return <View>${jsx}<Text>{done}{dark ? 'd' : 'l'}</Text></View>;\n}\n`;

/** A component that calls `onDone` with `call` from its press. */
const caller = (call: string, name = 'C') =>
  `function ${name}({onDone}: any) { return <Pressable onPress={() => { ${call} }}><Text>x</Text></Pressable>; }`;

const lower = (source: string) => lowerApp(source, resolveOptions(SCREEN));

/** Each handler's statements, with the states they set. */
const handlersOf = (source: string): unknown[][] =>
  lower(source).output.handlers.flatMap(handler =>
    handler.kind === 'callback' ? [sets(handler.callback.body)] : [],
  );

const sets = (statements: IrStmt[]): unknown[] =>
  statements.flatMap((statement): unknown[] => {
    switch (statement.kind) {
      case 'setState':
        return [statement.state.name];
      case 'if':
        return [{if: sets(statement.consequent)}];
      case 'loop':
        return [{loop: sets(statement.body)}];
      case 'block':
        return sets(statement.body);
      default:
        return [];
    }
  });

const failure = (source: string): string => {
  try {
    compilePackage(source, 'app', SCREEN);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

describe('a function prop called from a handler', () => {
  it("compiles as the caller's function, after the component's own statements", () => {
    const source = appOf(
      'function C({onDone}: any) { const [open, setOpen] = useState(true); ' +
        'return <Pressable onPress={() => { setOpen(!open); onDone(); }}><Text>{open}</Text></Pressable>; }',
      '<C onDone={() => setDone(done + 1)} />',
    );
    expect(handlersOf(source)).toEqual([['open', 'done']]);
  });

  it('passes its arguments, worked out where it is called', () => {
    const source = appOf(
      caller('onDone(4);'),
      '<C onDone={(n: number) => { if (n > 3) { setDone(n); return; } setDark(true); }} />',
    );
    expect(handlersOf(source)).toEqual([[{if: ['done']}, 'dark']]);
  });

  it('follows a function passed down through components', () => {
    const source = appOf(
      caller('onDone(3);', 'Inner') +
        '\nfunction Mid({onDone}: any) { return <Inner onDone={onDone} />; }' +
        '\nfunction Outer({onDone}: any) { return <Mid onDone={(n: number) => { setDark(true); onDone(n + 1); }} />; }',
      '<Outer onDone={(n: number) => setDone(done + n)} />',
    );
    expect(handlersOf(source)).toEqual([['dark', 'done']]);
  });

  it('hides a module-level function of the same name when passed on', () => {
    const source = appOf(
      'const onDone = () => {};\n' +
        caller('onDone();', 'Inner') +
        '\nfunction Mid({onDone}: any) { return <Inner onDone={onDone} />; }',
      '<Mid onDone={() => setDone(1)} />',
    );
    expect(handlersOf(source)).toEqual([['done']]);
  });

  it("reads the module's names when written at module level", () => {
    const valueSet = (jsx: string) => {
      const source = appOf(
        'const step = 2;\nconst stepped = () => setDone(step);\n' +
          caller('onDone();'),
        jsx,
        '  const [step] = useState(9);',
      );
      const handler = lower(source).output.handlers[0];
      return JSON.stringify(handler).includes('"name":"step"');
    };
    expect(valueSet('<C onDone={stepped} />')).toBe(false);
    expect(
      valueSet(
        '<Pressable onPress={() => stepped()}><Text>x</Text></Pressable>',
      ),
    ).toBe(false);

    // A module function calls the module's function of a name, not the component's.
    for (const jsx of [
      '<C onDone={relay} />',
      '<Pressable onPress={() => relay()}><Text>x</Text></Pressable>',
    ]) {
      expect(
        handlersOf(
          appOf(
            'const finish = () => setDone(1);\nconst relay = () => finish();\n' +
              caller('onDone();'),
            jsx,
            '  const finish = () => setDark(true);',
          ),
        ),
      ).toEqual([['done']]);
    }
  });

  it('takes a function named like an Object.prototype member', () => {
    for (const name of ['toString', 'constructor', 'valueOf']) {
      expect(
        handlersOf(
          appOf(
            caller('onDone();'),
            `<C onDone={${name}} />`,
            `  const ${name} = () => setDone(1);`,
          ),
        ),
      ).toEqual([['done']]);
    }
  });

  it('takes a plain function the caller writes', () => {
    const source = appOf(
      caller('onDone();'),
      '<C onDone={finish} />',
      '  const finish = () => setDone(1);',
    );
    expect(handlersOf(source)).toEqual([['done']]);
  });

  it('is called from a loop, a useCallback, a timer and an effect', () => {
    expect(
      handlersOf(
        appOf(
          caller('for (let i = 0; i < 3; i++) onDone(i);'),
          '<C onDone={(i: number) => setDone(i)} />',
        ),
      ),
    ).toEqual([[{loop: ['done']}]]);
    expect(
      handlersOf(
        appOf(
          'function C({onDone}: any) { const go = useCallback(() => { onDone(); }, [onDone]); ' +
            'return <Pressable onPress={go}><Text>x</Text></Pressable>; }',
          '<C onDone={() => setDone(7)} />',
        ),
      ),
    ).toEqual([['done']]);
    expect(() =>
      lower(
        appOf(
          caller('setTimeout(() => onDone(), 100);'),
          '<C onDone={() => setDone(1)} />',
        ),
      ),
    ).not.toThrow();
    const {output} = lower(
      appOf(
        'function E({value, onChange}: any) { useEffect(() => { onChange(value * 2); }, [value, onChange]); ' +
          'return <Text>{value}</Text>; }',
        '<E value={done} onChange={(v: number) => setDark(v > 4)} />',
      ),
    );
    // The function in the dependency list is left out.
    expect(output.dependencyEffects).toHaveLength(1);
    expect(output.dependencyEffects[0].dependencies).toHaveLength(1);
    expect(sets(output.dependencyEffects[0].body)).toEqual(['dark']);

    // So is one the component is given none of.
    const omitted = lower(
      appOf(
        'function E({value, onChange}: any) { useEffect(() => { onChange?.(value); }, [value, onChange]); ' +
          'return <Text>{value}</Text>; }',
        '<E value={done} />',
      ),
    ).output;
    expect(omitted.dependencyEffects[0].dependencies).toHaveLength(1);
    expect(omitted.dependencyEffects[0].body).toEqual([]);
  });

  it('is skipped by an optional call or a test when the component is given none', () => {
    expect(
      handlersOf(
        appOf(caller('onDone?.();'), '<C onDone={() => setDone(1)} /><C />'),
      ),
    ).toEqual([['done'], []]);
    expect(
      handlersOf(
        appOf(
          caller('if (onDone) onDone();'),
          '<C onDone={() => setDone(1)} /><C />',
        ),
      ),
    ).toEqual([[{if: ['done']}], [{if: []}]]);
    expect(
      handlersOf(
        appOf(
          caller('if (!onDone) { setDark(true); return; } onDone();'),
          '<C onDone={() => setDone(1)} /><C />',
        ),
      ),
    ).toEqual([[{if: []}, 'done'], [{if: ['dark']}]]);
  });

  it('hides a module-level function of the same name when the component is given none', () => {
    const MODULE = 'const onDone = () => console.log("module");\n';
    expect(
      handlersOf(
        appOf(
          MODULE + caller('onDone?.(); if (onDone) { onDone(); }'),
          '<C />',
        ),
      ),
    ).toEqual([[{if: []}]]);
    expect(
      handlersOf(
        appOf(
          MODULE +
            caller('onDone?.();', 'Inner') +
            '\nfunction Mid({onDone}: any) { return <Inner onDone={onDone} />; }',
          '<Mid />',
        ),
      ),
    ).toEqual([[]]);
    expect(failure(appOf(MODULE + caller('onDone();'), '<C />'))).toContain(
      'AOT: prop "onDone" of <C> is called, but holds no function',
    );
  });

  it('is hidden by a parameter or a function written in the handler', () => {
    expect(
      handlersOf(
        appOf(
          'function C({onDone}: any) { const run = (onDone: any) => { onDone(); }; ' +
            'return <Pressable onPress={() => run(() => setDone(1))}><Text>x</Text></Pressable>; }',
          '<C />',
        ),
      ),
    ).toEqual([['done']]);
    expect(
      handlersOf(
        appOf(caller('const onDone = () => setDark(true); onDone();'), '<C />'),
      ),
    ).toEqual([['dark']]);
  });

  it('is refused when the function it holds calls itself', () => {
    expect(
      failure(
        appOf(
          caller('onDone();'),
          '<C onDone={finish} />',
          '  const finish = () => { setDone(1); finish(); };',
        ),
      ),
    ).toContain('AOT: helper "finish" is recursive');
  });

  it('is not found behind a parameter given a value', () => {
    expect(
      failure(
        appOf(
          'function C({onDone}: any) { return <Pressable onPress={() => onDone(0)}><Text>x</Text></Pressable>; }',
          '<C onDone={(finish: any) => finish()} />',
          '  const finish = () => setDone(1);',
        ),
      ),
    ).toContain('AOT: "finish" is not a known state setter');
  });

  it('gives a value to an expression', () => {
    const source = appOf(
      'function C({format}: any) { const [v, setV] = useState(0); ' +
        'return <Pressable onPress={() => setV(format(v))}><Text>{v}</Text></Pressable>; }',
      '<C format={(n: number) => n + done} />',
    );
    expect(handlersOf(source)).toEqual([['v']]);
  });
});

describe('a function from a context', () => {
  const CONTEXT =
    'const Counter = createContext<{count: number; bump?: (by: number) => void}>({count: 0});\n' +
    'function B() { const {bump} = useContext(Counter); ' +
    'return <Pressable onPress={() => bump(2)}><Text>+</Text></Pressable>; }';

  it('compiles as the provider gives it, written in place or by name', () => {
    expect(
      handlersOf(
        appOf(
          CONTEXT,
          '<Counter.Provider value={{count: done, bump: (by: number) => setDone(done + by)}}><B /></Counter.Provider>',
        ),
      ),
    ).toEqual([['done']]);
    expect(
      handlersOf(
        appOf(
          CONTEXT,
          '<Counter.Provider value={{count: done, bump}}><B /></Counter.Provider>',
          '  const bump = (by: number) => setDone(done + by);',
        ),
      ),
    ).toEqual([['done']]);
  });

  it('compiles from an object the provider builds by name, with useMemo or without', () => {
    for (const build of [
      '  const counter = {count: done, bump: (by: number) => setDone(done + by)};',
      '  const bump = (by: number) => setDone(done + by);\n' +
        '  const counter = useMemo(() => ({count: done, bump}), [done]);',
    ]) {
      expect(
        handlersOf(
          appOf(
            CONTEXT,
            '<Counter.Provider value={counter}><B /><Text>{counter.count}</Text></Counter.Provider>',
            build,
          ),
        ),
      ).toEqual([['done']]);
    }
  });

  it('keeps the functions of that object when it is spread into another', () => {
    for (const [build, value] of [
      ['  const value = {...counter, extra: 1};', 'value'],
      ['', '{...counter}'],
      ['  const value = {bump: () => setDark(true), ...counter};', 'value'],
    ]) {
      expect(
        handlersOf(
          appOf(
            CONTEXT,
            `<Counter.Provider value={${value}}><B /></Counter.Provider>`,
            '  const counter = {count: done, bump: (by: number) => setDone(done + by)};\n' +
              build,
          ),
        ),
      ).toEqual([['done']]);
    }
  });

  it('takes the last of two properties of a key written in one object', () => {
    const last =
      'bump: () => setDark(true), count: done, bump: (by: number) => setDone(done + by)';
    for (const [build, value] of [
      [`  const value = {${last}};`, 'value'],
      [`  const value = useMemo(() => ({${last}}), [done]);`, 'value'],
      ['', `{${last}}`],
    ]) {
      expect(
        handlersOf(
          appOf(
            CONTEXT,
            `<Counter.Provider value={${value}}><B /></Counter.Provider>`,
            build,
          ),
        ),
      ).toEqual([['done']]);
    }
    expect(
      failure(
        appOf(
          CONTEXT,
          '<Counter.Provider value={value}><B /></Counter.Provider>',
          '  const value = {bump: (by: number) => setDone(done + by), count: done, bump: 0};',
        ),
      ),
    ).toContain(
      '"bump" from context "Counter" is called, but holds no function',
    );
  });

  it('takes the last of two properties of a key when one is spread', () => {
    expect(
      handlersOf(
        appOf(
          CONTEXT,
          '<Counter.Provider value={value}><B /></Counter.Provider>',
          '  const counter = {count: done, bump: (by: number) => setDone(done + by)};\n' +
            '  const value = {...counter, bump: () => setDark(true)};',
        ),
      ),
    ).toEqual([['dark']]);
  });

  it('is refused from a useMemo that builds the object in a block', () => {
    expect(
      failure(
        appOf(
          CONTEXT,
          '<Counter.Provider value={counter}><B /></Counter.Provider>',
          '  const counter = useMemo(() => { const bump = (by: number) => setDone(done + by); ' +
            'return {count: done, bump}; }, [done]);',
        ),
      ),
    ).toContain(
      'AOT: the useMemo "counter" returns an object that holds a function from a block',
    );
  });

  it('is not taken from that object where a list row has its name', () => {
    expect(
      handlersOf(
        appOf(
          CONTEXT.replace('bump(2)', 'bump?.(2)') +
            '\nconst ROWS = [{count: 7}];',
          '<Counter.Provider value={counter}><B /></Counter.Provider>' +
            '{ROWS.map(counter => <Counter.Provider key={counter.count} value={counter}><B /></Counter.Provider>)}',
          '  const counter = {count: done, bump: (by: number) => setDone(done + by)};',
        ),
      ),
    ).toEqual([['done'], []]);
  });

  it('is refused where a list row names something that object reads', () => {
    for (const [build, row] of [
      [
        '  const bump = (by: number) => setDone(done + by);\n  const counter = {count: done, bump};',
        'bump',
      ],
      [
        '  const counter = {count: done, bump: (by: number) => setDone(done + by)};',
        'done',
      ],
    ]) {
      expect(
        failure(
          appOf(
            CONTEXT,
            `{[7, 8].map(${row} => <Counter.Provider key={${row}} value={counter}><B /></Counter.Provider>)}`,
            build,
          ),
        ),
      ).toContain(
        `AOT: the object "counter" reads "${row}", which names something else where "counter" is used`,
      );
    }
  });

  it('takes the last of two keys in the default value', () => {
    expect(
      failure(
        appOf(
          'const Counter = createContext<any>({bump: () => {}, bump: 0});\n' +
            'function B() { const {bump} = useContext(Counter); ' +
            'return <Pressable onPress={() => bump?.()}><Text>+</Text></Pressable>; }',
          '<B />',
        ),
      ),
    ).toContain(
      '"bump" from context "Counter" is called, but holds no function',
    );
  });

  it('is refused by name when the provider gives none', () => {
    expect(failure(appOf(CONTEXT, '<B />'))).toContain(
      'AOT: "bump" from context "Counter" is called, but holds no function',
    );
  });

  it('is refused when the whole value is read', () => {
    expect(
      failure(
        appOf(
          'const Counter = createContext({bump: () => {}});\n' +
            'function B() { const counter = useContext(Counter); ' +
            'return <Pressable onPress={() => counter.bump()}><Text>+</Text></Pressable>; }',
          '<Counter.Provider value={{bump: () => setDone(1)}}><B /></Counter.Provider>',
        ),
      ),
    ).toContain(
      'AOT: the value of context "Counter" holds the function "bump", so it must be destructured',
    );
    expect(
      failure(
        appOf(
          'const Counter = createContext({bump: () => {}});\n' +
            'function B() { const counter = useContext(Counter); ' +
            'return <Pressable onPress={() => counter.bump()}><Text>+</Text></Pressable>; }',
          "<Counter.Provider value={{['bump']: () => setDone(1)}}><B /></Counter.Provider>",
        ),
      ),
    ).toContain(
      'AOT: the value of context "Counter" holds the function "bump", so it must be destructured',
    );
    expect(
      failure(
        appOf(
          'const Counter = createContext({bump: () => {}});\n' +
            'function B() { const counter = useContext(Counter); ' +
            'return <Pressable onPress={() => counter.bump()}><Text>+</Text></Pressable>; }',
          '<Counter.Provider value={counter}><B /></Counter.Provider>',
          '  const counter = {bump: () => setDone(1)};',
        ),
      ),
    ).toContain(
      'AOT: the value of context "Counter" holds the function "bump", so it must be destructured',
    );
  });
});

describe('a function written in a handler', () => {
  it('compiles as its body where it is called, as a statement or a value', () => {
    expect(
      handlersOf(
        appOf(
          '',
          '<Pressable onPress={() => { const twice = (v: number) => v * 2; setDone(twice(done)); }}><Text>x</Text></Pressable>',
        ),
      ),
    ).toEqual([['done']]);
    expect(
      handlersOf(
        appOf(
          '',
          '<Pressable onPress={() => { const reset = () => { setDone(0); setDark(false); }; reset(); }}><Text>x</Text></Pressable>',
        ),
      ),
    ).toEqual([['done', 'dark']]);
  });

  it('is refused when it calls itself', () => {
    expect(
      failure(
        appOf(
          '',
          '<Pressable onPress={() => { const f = (n: number) => { if (n > 0) f(n - 1); }; f(2); }}><Text>x</Text></Pressable>',
        ),
      ),
    ).toContain('AOT: function "f" calls itself');
  });
});

describe('a function prop is refused', () => {
  it('when the component is given none, or a value', () => {
    expect(failure(appOf(caller('onDone();'), '<C />'))).toContain(
      'AOT: prop "onDone" of <C> is called, but holds no function',
    );
    expect(failure(appOf(caller('onDone();'), '<C onDone={5} />'))).toContain(
      'AOT: prop "onDone" of <C> is called, but holds no function the compiler can follow',
    );
  });

  it('when it is picked while the app runs', () => {
    expect(
      failure(
        appOf(
          caller('onDone();'),
          '<C onDone={dark ? () => setDone(1) : () => setDone(2)} />',
        ),
      ),
    ).toContain('AOT: prop "onDone" is a function picked while the app runs');
  });

  it('when it is called in render', () => {
    expect(
      failure(
        appOf(
          'function C({label}: any) { return <Text>{label(3)}</Text>; }',
          '<C label={(n: number) => n * 2} />',
        ),
      ),
    ).toContain('AOT: function "label" is called in render');
  });

  it('when a component calls one it was not given', () => {
    expect(
      failure(
        appOf(
          'function Inner() { return <Pressable onPress={() => onDone()}><Text>x</Text></Pressable>; }\n' +
            'function C({onDone}: any) { return <Inner />; }',
          '<C onDone={() => setDone(1)} />',
        ),
      ),
    ).toContain('AOT: "onDone" is not a known state setter');
  });
});
