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

import {lowerApp} from '../compiler/lower.mts';
import {resolveOptions} from '../compiler/options.mts';
import {nodesOf} from '../compiler/ir/nodes.mts';
import type {CompileOptions} from '../compiler/options.mts';

// A <TextInput keyboardType>: the engine's number it lowers to, and what the compiler refuses. That the keyboard
// shows each input's layout as Flow A's does is the frame tests' job (erb-frames, keyboard-layouts).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

/** An app with `inputs` as its TextInputs, after a module-level `config` statement. */
const appOf = (inputs: string, config = '') =>
  "import {useState} from 'react';\n" +
  "import {TextInput, View, setKeyboardConfig} from 'embedded-react';\n" +
  "const PAD = 'numeric';\n" +
  `${config}\n` +
  'export function App() {\n' +
  '  const [digits, setDigits] = useState(true);\n' +
  `  return <View>${inputs}</View>;\n` +
  '}\n';

const LAYOUTS =
  "setKeyboardConfig({layouts: {pin: [[[{char: '1'}]]], hex: [[[{char: 'f'}]]]}});";

/** The keyboard type of each TextInput in an app's IR, undefined where it sets none. */
const typesOf = (inputs: string, config = '') =>
  nodesOf(lowerApp(appOf(inputs, config), resolveOptions(OPTIONS)).root)
    .filter(node => node.type === 'ER_NODE_TEXT_INPUT')
    .map(
      node =>
        node.constantProps.find(assign => assign.field === 'keyboard_type')
          ?.value,
    );

/** The message a compile fails with. */
const failure = (inputs: string, config = '') => {
  try {
    lowerApp(appOf(inputs, config), resolveOptions(OPTIONS));
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it compiled');
};

describe('a TextInput keyboardType in a package', () => {
  it('numbers the built-in layouts, and leaves an input with none alone', () => {
    expect(
      typesOf(
        '<TextInput /><TextInput keyboardType="default" /><TextInput keyboardType="numeric" /><TextInput keyboardType={PAD} />',
      ),
    ).toEqual([undefined, 0, 1, 1]);
  });

  it("numbers the config's layouts after them, in its order", () => {
    expect(
      typesOf(
        '<TextInput keyboardType="hex" /><TextInput keyboardType="pin" /><TextInput keyboardType="numeric" />',
        LAYOUTS,
      ),
    ).toEqual([3, 2, 1]);
  });

  it('gives a layout named numeric the place of the built-in pad', () => {
    expect(
      typesOf(
        '<TextInput keyboardType="numeric" />',
        "setKeyboardConfig({layouts: {pin: [[[{char: '1'}]]], numeric: [[[{char: '2'}]]]}});",
      ),
    ).toEqual([3]);
  });

  it('refuses a name nothing has, and a type state picks', () => {
    expect(failure('<TextInput keyboardType="pin" />')).toContain(
      'AOT: no keyboard layout is named "pin"',
    );
    expect(failure('<TextInput keyboardType="hexx" />', LAYOUTS)).toContain(
      'AOT: no keyboard layout is named "hexx"',
    );
    expect(
      failure("<TextInput keyboardType={digits ? 'numeric' : 'default'} />"),
    ).toContain('AOT: <TextInput keyboardType> must be a constant');
  });
});
