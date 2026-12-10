// Runtime e2e: a TextInput's maxLength stops typing at that many characters, and its returnKeyType relabels the
// keyboard's done key while it has the focus.
import {createRoot} from '../../src/renderer.mts';
import {View, TextInput, Keyboard, setKeyboardConfig} from 'embedded-react';
import {check, report} from './harness.ts';

const ROW_HEIGHT = 30;

// One row: a two-byte character, then the done key.
setKeyboardConfig({
  rowHeight: ROW_HEIGHT,
  slideDuration: 0,
  layers: [
    [
      [
        {char: 'é', span: 10},
        {done: true, label: 'OK', span: 10},
      ],
    ],
  ],
});

function tap(x: number, y: number) {
  __touch(0, x, y);
  __touch(2, x, y);
}

const typed: Record<string, string> = {};
let submits = 0;

const root = createRoot({width: screen.width, height: screen.height});
root.render(
  <View
    style={{
      width: screen.width,
      height: screen.height,
      backgroundColor: 'black',
    }}>
    <TextInput
      style={{width: 100, height: 30}}
      maxLength={2}
      onChangeText={text => {
        typed.limited = text;
      }}
    />
    <TextInput
      style={{width: 100, height: 30}}
      returnKeyType="send"
      onChangeText={text => {
        typed.free = text;
      }}
      onSubmitEditing={() => {
        submits++;
      }}
    />
    <TextInput
      style={{width: 100, height: 30}}
      maxLength={2 ** 32 + 2}
      onChangeText={text => {
        typed.huge = text;
      }}
    />
  </View>,
);

const KEY_Y = screen.height - ROW_HEIGHT / 2;
const CHARACTER_X = screen.width / 4;
const DONE_X = (screen.width * 3) / 4;

/** The done key as it is on screen: its pixels, joined. */
function doneKey(): string {
  NativeUI.commit();
  const pixels: number[] = [];
  for (let y = screen.height - ROW_HEIGHT; y < screen.height; y += 1) {
    for (let x = screen.width / 2; x < screen.width; x += 1) {
      pixels.push(__pixel(x, y));
    }
  }
  return pixels.join(',');
}

tap(50, 15);
if (Keyboard.isVisible()) {
  const ownLabel = doneKey();
  for (let press = 0; press < 3; press++) tap(CHARACTER_X, KEY_Y);
  check(
    typed.limited === 'éé',
    `typing stops at maxLength characters (${typed.limited})`,
  );

  tap(50, 45);
  const sendLabel = doneKey();
  check(sendLabel !== ownLabel, 'a returnKeyType relabels the done key');
  for (let press = 0; press < 3; press++) tap(CHARACTER_X, KEY_Y);
  check(
    typed.free === 'ééé',
    `an input with no maxLength takes them all (${typed.free})`,
  );

  tap(50, 15);
  check(
    doneKey() === ownLabel,
    'an input with no returnKeyType gives the key its own label back',
  );

  // A count past 32 bits is capped, not wrapped to a small one.
  tap(50, 75);
  for (let press = 0; press < 3; press++) tap(CHARACTER_X, KEY_Y);
  check(
    typed.huge === 'ééé',
    `a maxLength past 32 bits is not a small limit (${typed.huge})`,
  );

  tap(50, 45);
  tap(DONE_X, KEY_Y);
  check(submits === 1, `the relabelled key still submits (${submits})`);
} else {
  console.log('  on-screen keyboard: off');
}

report('text-input-limits');
