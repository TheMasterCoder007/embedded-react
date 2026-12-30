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
import {Table} from '../compiler/package/format.mts';
import {OP} from '../compiler/package/bytecode.mts';
import type {CompileOptions} from '../compiler/options.mts';

// Focus in a package: the props, and the FOCUS and BLUR that focus() and blur() lower to. What the focus does on
// screen is the frame tests' job (erb-frames, focus).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

interface AppParts {
  /** What is imported from embedded-react besides the components. */
  imports?: string;
  /** Statements at the top of the component. */
  locals?: string;
  /** The body of the second button's onPress. */
  handler?: string;
  /** Attributes of the first button. */
  attributes?: string;
}

/** An app of two buttons: the first has the ref `save`, the second runs `handler`. */
const appOf = ({
  imports = 'blur, focus',
  locals = '',
  handler = '',
  attributes = '',
}: AppParts) =>
  "import {useRef, useState} from 'react';\n" +
  `import {Pressable, Text, View, ${imports}} from 'embedded-react';\n` +
  'export function App() {\n' +
  '  const [count, setCount] = useState(0);\n' +
  '  const save = useRef(null);\n' +
  `  ${locals}\n` +
  '  return (\n' +
  '    <View>\n' +
  `      <Pressable ref={save} onPress={() => setCount(count + 1)} ${attributes}><Text>{count}</Text></Pressable>\n` +
  `      <Pressable onPress={() => { ${handler} }}><Text>go</Text></Pressable>\n` +
  '    </View>\n' +
  '  );\n' +
  '}\n';

const compile = (parts: AppParts) =>
  compilePackage(appOf(parts), 'app', OPTIONS);

/** The message a compile fails with. */
const failure = (parts: AppParts) => {
  try {
    compile(parts);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it compiled');
};

/**
 * The FOCUS instructions of a program, and the A operand of each BLUR.
 *
 * @param bytes  The program section.
 *
 * @returns The counts.
 */
function focusOps(bytes: Uint8Array): {focuses: number; blurs: number[]} {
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
  const words = Object.values(OP);
  const found = {focuses: 0, blurs: [] as number[]};
  for (let at = 0; at < code.length / 4;) {
    const word = u32(code.offset + at * 4);
    const opcode = word & 0xff;
    if (opcode === OP.FOCUS.code) found.focuses++;
    if (opcode === OP.BLUR.code) found.blurs.push((word >> 8) & 0xff);
    at += words.find(candidate => candidate.code === opcode)!.words;
  }
  return found;
}

const opsOf = (parts: AppParts) => focusOps(compile(parts).program);

describe('focus() and blur() in a package', () => {
  it('lowers focus(ref.current) to a FOCUS', () => {
    expect(opsOf({handler: 'focus(save.current);'})).toEqual({
      focuses: 1,
      blurs: [],
    });
  });

  it('lowers blur() to a BLUR that drops any focus', () => {
    expect(opsOf({handler: 'blur();'})).toEqual({focuses: 0, blurs: [1]});
  });

  it('runs among other statements, and under a condition', () => {
    expect(
      opsOf({
        handler:
          'setCount(count + 1); if (count > 2) { focus(save.current); } else { blur(); }',
      }),
    ).toEqual({focuses: 1, blurs: [1]});
  });

  it('compiles beside onFocus and onBlur, whose events wait for the handler to end', () => {
    expect(
      opsOf({
        handler: 'focus(save.current);',
        attributes: 'onFocus={() => setCount(10)} onBlur={() => setCount(20)}',
      }).focuses,
    ).toBe(1);
  });

  // What the name stands for × how it is used: the import is followed, and anything that hides it is left alone.
  const NAMES: {
    title: string;
    parts: AppParts;
    expected: {focuses: number; blurs: number[]} | RegExp;
  }[] = [
    {
      title: 'the import',
      parts: {handler: 'focus(save.current); blur();'},
      expected: {focuses: 1, blurs: [1]},
    },
    {
      title: 'the import by another name',
      parts: {
        imports: 'blur as drop, focus as give',
        handler: 'give(save.current); drop();',
      },
      expected: {focuses: 1, blurs: [1]},
    },
    {
      title: 'a helper of the same name, with no import',
      parts: {
        imports: 'StyleSheet',
        locals: 'const focus = (value) => value + 1;',
        handler: 'setCount(focus(count));',
      },
      expected: {focuses: 0, blurs: []},
    },
    {
      title: 'a state that hides the import',
      parts: {
        locals: 'const [focus, setFocus] = useState(0);',
        handler: 'setFocus(focus + 1);',
      },
      expected: {focuses: 0, blurs: []},
    },
    {
      title: 'a handler local that hides the import',
      parts: {handler: 'const blur = count + 1; setCount(blur);'},
      expected: {focuses: 0, blurs: []},
    },
    {
      title: 'a handler parameter that hides the import',
      parts: {
        attributes:
          'onLayout={focus => setCount(focus.nativeEvent.layout.width)}',
      },
      expected: {focuses: 0, blurs: []},
    },
    {
      title: 'the import passed around',
      parts: {handler: 'const give = focus; setCount(1);'},
      expected: /focus can only be called/,
    },
    {
      title: 'the import as a handler',
      parts: {attributes: 'onLongPress={blur}'},
      expected: /blur can only be called/,
    },
  ];
  it.each(NAMES)('$title', ({parts, expected}) => {
    if (expected instanceof RegExp) {
      expect(failure(parts)).toMatch(expected);
    } else {
      expect(opsOf(parts)).toEqual(expected);
    }
  });

  it('refuses anything but the .current of a node ref', () => {
    const refused = /focus\(\) takes the `\.current` of a node ref/;
    expect(failure({handler: 'focus(count);'})).toMatch(refused);
    expect(failure({handler: 'focus();'})).toMatch(refused);
    expect(failure({handler: 'focus(save.current, true);'})).toMatch(refused);
  });

  it('refuses an argument to blur()', () => {
    expect(failure({handler: 'blur(save.current);'})).toMatch(
      /blur\(\) takes no arguments/,
    );
  });

  it('refuses a ref on a node a conditional builds', () => {
    const source = appOf({handler: 'focus(save.current);'})
      .replace('<Pressable ref={save}', '{count < 3 && <Pressable ref={save}')
      .replace(
        '<Text>{count}</Text></Pressable>',
        '<Text>{count}</Text></Pressable>}',
      );
    expect(() => compilePackage(source, 'app', OPTIONS)).toThrow(
      /focus\(\) focuses a node a conditional builds and destroys/,
    );
  });
});

describe('focus props in a package', () => {
  /** The props table's size for an app whose first button has `attributes`. */
  const compiles = (attributes: string) => compile({attributes}).program.length;

  it('takes focusable, focusRing and autoFocus on a Pressable', () => {
    const plain = compiles('');
    expect(compiles('focusable={false}')).toBeGreaterThan(plain);
    expect(compiles('focusRing={false}')).toBeGreaterThan(plain);
    expect(compiles('autoFocus')).toBeGreaterThan(plain);
  });

  it('leaves out the values that are the default', () => {
    const plain = compiles('');
    expect(compiles('focusRing')).toBe(plain);
    expect(compiles('autoFocus={false}')).toBe(plain);
    expect(compiles('focusable={undefined}')).toBe(plain);
  });

  it('takes a focusable and a focusRing that follow state', () => {
    expect(() =>
      compile({attributes: 'focusable={count > 1} focusRing={count < 5}'}),
    ).not.toThrow();
  });

  it('refuses an autoFocus that follows state', () => {
    expect(failure({attributes: 'autoFocus={count > 1}'})).toMatch(
      /autoFocus> must fold to a boolean/,
    );
  });

  it('takes them on every element that can hold the focus', () => {
    const source =
      "import {useState} from 'react';\n" +
      "import {Button, Dial, ScrollView, Switch, Text, TextInput, TouchableOpacity, View} from 'embedded-react';\n" +
      'export function App() {\n' +
      '  const [count, setCount] = useState(0);\n' +
      '  const [on, setOn] = useState(false);\n' +
      '  return (\n' +
      '    <View focusable onFocus={() => setCount(1)}>\n' +
      '      <Button title="Save" autoFocus onPress={() => setCount(2)} onBlur={() => setCount(3)} />\n' +
      '      <TouchableOpacity focusRing={false} onPress={() => setCount(4)}><Text>{count}</Text></TouchableOpacity>\n' +
      '      <Switch value={on} onValueChange={value => setOn(value)} focusable={false} onFocus={() => setCount(5)} />\n' +
      '      <Dial value={count} adjustable onChange={value => setCount(value)} focusRing={false} onBlur={() => setCount(6)} />\n' +
      '      <ScrollView focusable style={{height: 40}}><Text>rows</Text></ScrollView>\n' +
      '      <TextInput focusable={on} onFocus={() => setCount(7)} />\n' +
      '    </View>\n' +
      '  );\n' +
      '}\n';
    expect(() => compilePackage(source, 'app', OPTIONS)).not.toThrow();
  });
});
