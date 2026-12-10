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

// A <TextInput multiline> and submitBehavior: what they lower to, and what the compiler refuses. That the engine
// wraps the text and adds line breaks is its own tests' job, and the frame tests' (erb-frames, keyboard-multiline).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

/** An app with `inputs` as its TextInputs. */
const appOf = (inputs: string) =>
  "import {useState} from 'react';\n" +
  "import {TextInput, View} from 'embedded-react';\n" +
  "const BEHAVIOR = 'submit';\n" +
  'export function App() {\n' +
  '  const [count, setCount] = useState(2);\n' +
  `  return <View>${inputs}</View>;\n` +
  '}\n';

/** A constant field of each TextInput in an app's IR, undefined where it sets none. */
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

describe('a TextInput multiline in a package', () => {
  it('is on or off, and leaves an input with none alone', () => {
    expect(
      fieldsOf(
        '<TextInput /><TextInput multiline /><TextInput multiline={false} />',
        'multiline',
      ),
    ).toEqual([undefined, 1, 0]);
  });

  it('follows state', () => {
    const [input] = nodesOf(
      lowerApp(
        appOf('<TextInput multiline={count > 1} />'),
        resolveOptions(OPTIONS),
      ).root,
    ).filter(node => node.type === 'ER_NODE_TEXT_INPUT');
    expect(input.stateProps.map(assign => assign.field)).toContain('multiline');
  });
});

describe('a TextInput submitBehavior in a package', () => {
  it("is the engine's number for the behavior", () => {
    expect(
      fieldsOf(
        ['submit', 'blurAndSubmit', 'newline']
          .map(name => `<TextInput submitBehavior="${name}" />`)
          .join('') + '<TextInput submitBehavior={BEHAVIOR} /><TextInput />',
        'submit_behavior',
      ),
    ).toEqual([1, 2, 3, 1, undefined]);
  });

  it("refuses a behavior the engine doesn't have, and one state picks", () => {
    expect(failure('<TextInput submitBehavior="send" />')).toContain(
      'AOT: <TextInput submitBehavior="send"> is not supported',
    );
    expect(
      failure("<TextInput submitBehavior={count ? 'submit' : 'newline'} />"),
    ).toContain('AOT: <TextInput submitBehavior> must be a constant');
  });
});
