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

// A <TextInput maxLength> and returnKeyType: what they lower to, and what the compiler refuses. That the engine
// stops typing and relabels the done key is its own tests' job, and the frame tests' (erb-frames, keyboard-return-key).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

/** An app with `inputs` as its TextInputs. */
const appOf = (inputs: string) =>
  "import {useState} from 'react';\n" +
  "import {TextInput, View} from 'embedded-react';\n" +
  'const PIN_LENGTH = 4;\n' +
  "const LAST = 'done';\n" +
  'export function App() {\n' +
  '  const [count, setCount] = useState(2);\n' +
  `  return <View>${inputs}</View>;\n` +
  '}\n';

/** A field of each TextInput in an app's IR, undefined where it sets none. */
const fieldsOf = (inputs: string, field: string) =>
  nodesOf(lowerApp(appOf(inputs), resolveOptions(OPTIONS)).root)
    .filter(node => node.type === 'ER_NODE_TEXT_INPUT')
    .map(
      node => node.constantProps.find(assign => assign.field === field)?.value,
    );

/** The message a compile fails with. */
const failure = (inputs: string) => {
  try {
    lowerApp(appOf(inputs), resolveOptions(OPTIONS));
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it compiled');
};

describe('a TextInput maxLength in a package', () => {
  it('is the character count, and leaves an input with none alone', () => {
    expect(
      fieldsOf(
        '<TextInput /><TextInput maxLength={8} /><TextInput maxLength={PIN_LENGTH} /><TextInput maxLength={0} />',
        'max_length',
      ),
    ).toEqual([undefined, 8, 4, 0]);
  });

  it('refuses a count that is not a whole number in range, and one state picks', () => {
    for (const maxLength of ['{-1}', '{2.5}', '{65536}', '"8"']) {
      expect(failure(`<TextInput maxLength=${maxLength} />`)).toContain(
        'AOT: <TextInput maxLength> must be a whole number from 0 to 65535',
      );
    }
    expect(failure('<TextInput maxLength={count} />')).toContain(
      'AOT: <TextInput maxLength> must be a constant',
    );
  });
});

describe('a TextInput returnKeyType in a package', () => {
  it("is the engine's number for the label", () => {
    expect(
      fieldsOf(
        ['default', 'done', 'go', 'next', 'search', 'send']
          .map(name => `<TextInput returnKeyType="${name}" />`)
          .join('') + '<TextInput returnKeyType={LAST} /><TextInput />',
        'return_key_type',
      ),
    ).toEqual([0, 1, 2, 3, 4, 5, 1, undefined]);
  });

  it("refuses a label the engine doesn't have, and one state picks", () => {
    expect(failure('<TextInput returnKeyType="route" />')).toContain(
      'AOT: <TextInput returnKeyType="route"> is not supported',
    );
    expect(
      failure("<TextInput returnKeyType={count ? 'next' : 'done'} />"),
    ).toContain('AOT: <TextInput returnKeyType> must be a constant');
  });
});
