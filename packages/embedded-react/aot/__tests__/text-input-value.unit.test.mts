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
import {constantText} from '../compiler/diagnostics.mts';
import type {CompileOptions} from '../compiler/options.mts';

// A <TextInput value> and defaultValue: the text each lowers to, and which of them is only a starting text.
// That the engine undoes an edit the value does not take up is its own tests' job (test_components).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

/** An app with `inputs` as its TextInputs. */
const appOf = (inputs: string) =>
  "import {useState} from 'react';\n" +
  "import {TextInput, View} from 'embedded-react';\n" +
  'const NONE = undefined;\n' +
  'export function App() {\n' +
  "  const [name, setName] = useState('ab');\n" +
  `  return <View>${inputs}</View>;\n` +
  '}\n';

/** Each TextInput in an app's IR. */
const inputsOf = (inputs: string) =>
  nodesOf(lowerApp(appOf(inputs), resolveOptions(OPTIONS)).root).filter(
    node => node.type === 'ER_NODE_TEXT_INPUT',
  );

/** Whether each input's text is only its starting text. */
const startsOf = (inputs: string) =>
  inputsOf(inputs).map(
    node =>
      node.constantProps.find(assign => assign.field === 'text_is_default')
        ?.value,
  );

describe('a TextInput value in a package', () => {
  it("is the input's text, the empty one included", () => {
    const [none, constant, empty] = inputsOf(
      '<TextInput /><TextInput value="cd" /><TextInput value="" />',
    );
    expect(none.text).toBeNull();
    expect(constantText(constant.text!)).toBe('cd');
    expect(constantText(empty.text!)).toBe('');
  });

  it('follows state', () => {
    const [input] = inputsOf(
      '<TextInput value={name} onChangeText={text => setName(text)} />',
    );
    expect(constantText(input.text!)).toBeNull();
  });

  it('is no value when it is null or undefined', () => {
    const inputs =
      '<TextInput value={undefined} /><TextInput value={null} /><TextInput value={NONE} />' +
      '<TextInput value={undefined} defaultValue="cd" /><TextInput defaultValue={null} />';
    expect(
      inputsOf(inputs).map(node => node.text && constantText(node.text)),
    ).toEqual([null, null, null, 'cd', null]);
    expect(startsOf(inputs)).toEqual([
      undefined,
      undefined,
      undefined,
      1,
      undefined,
    ]);
  });

  it('is not a starting text', () => {
    expect(
      startsOf('<TextInput value="cd" /><TextInput value={name} />'),
    ).toEqual([undefined, undefined]);
  });
});

describe('a TextInput defaultValue in a package', () => {
  it('is the text the input starts with', () => {
    const [input] = inputsOf('<TextInput defaultValue="cd" />');
    expect(constantText(input.text!)).toBe('cd');
    expect(startsOf('<TextInput defaultValue="cd" />')).toEqual([1]);
  });

  it('gives way to a value, whichever is written first', () => {
    const inputs =
      '<TextInput defaultValue="cd" value="ef" /><TextInput value="ef" defaultValue="cd" />';
    expect(inputsOf(inputs).map(node => constantText(node.text!))).toEqual([
      'ef',
      'ef',
    ]);
    expect(startsOf(inputs)).toEqual([undefined, undefined]);
  });
});
