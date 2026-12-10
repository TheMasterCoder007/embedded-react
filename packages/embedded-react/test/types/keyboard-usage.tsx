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

// A type-level fixture, compiled by `npm run typecheck`: Keyboard used the way an app uses it.
import {
  Keyboard,
  TextInput,
  setKeyboardConfig,
} from '../../src/embedded-react/index';
import type {KeyboardEvent} from '../../src/embedded-react/index';

const heights: number[] = [];

export function watchKeyboard() {
  const subscription = Keyboard.addListener(
    'keyboardDidShow',
    (event: KeyboardEvent) => heights.push(event.endCoordinates.height),
  );
  Keyboard.addListener('keyboardDidHide', () => heights.push(0));
  subscription.remove();
  Keyboard.removeAllListeners('keyboardDidHide');

  Keyboard.dismiss();
  const visible: boolean = Keyboard.isVisible();
  const top: number | undefined = Keyboard.metrics()?.screenY;

  // @ts-expect-error not a keyboard event
  Keyboard.addListener('keyboardDidChangeFrame', () => {});
  // @ts-expect-error dismiss takes nothing
  Keyboard.dismiss(true);

  return visible ? top : undefined;
}

// Layouts by name, and inputs that pick one.
setKeyboardConfig({
  layers: [[[{char: 'a'}]]],
  layouts: {hex: [[[{char: 'f'}, {done: true}]]]},
});
// @ts-expect-error layouts go by name
setKeyboardConfig({layouts: [[[[{char: 'f'}]]]]});

// A key's own colors and icon, and the label font.
setKeyboardConfig({
  fontFamily: 'Inter-Bold',
  layers: [
    [
      [
        {char: 'a', color: '#333', labelColor: 'white'},
        {backspace: true, icon: 'backspace'},
        // @ts-expect-error one of the engine's icons
        {done: true, icon: 'tick'},
      ],
    ],
  ],
});

// A shift that lasts one character.
setKeyboardConfig({
  layers: [[[{label: 'shift', layer: 1, oneShot: true}]], [[{char: 'A'}]]],
});

// No slide.
setKeyboardConfig({slideDuration: 0});

export const inputs = [
  <TextInput keyboardType="numeric" />,
  <TextInput keyboardType="hex" />,
  // @ts-expect-error a layout's name
  <TextInput keyboardType={2} />,
  <TextInput maxLength={8} returnKeyType="next" />,
  // @ts-expect-error a number of characters
  <TextInput maxLength="8" />,
  // @ts-expect-error one of the engine's labels
  <TextInput returnKeyType="route" />,
  <TextInput multiline submitBehavior="blurAndSubmit" />,
  // @ts-expect-error one of the engine's behaviors
  <TextInput multiline submitBehavior="send" />,
];
