// Runtime e2e: the keyboard's done key adds a line break to a multiline TextInput, which grows with its lines, and
// submits where a submitBehavior says to.
import {createRoot} from '../../src/renderer.mts';
import {View, TextInput, Keyboard, setKeyboardConfig} from 'embedded-react';
import {check, report} from './harness.ts';

const ROW_HEIGHT = 30;

// One row: a character, then the done key.
setKeyboardConfig({
  rowHeight: ROW_HEIGHT,
  slideDuration: 0,
  layers: [
    [
      [
        {char: 'a', span: 10},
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
let noteHeight = 0;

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
      multiline
      submitBehavior="submit"
      onChangeText={text => {
        typed.submits = text;
      }}
      onSubmitEditing={() => {
        submits++;
      }}
    />
    <TextInput
      style={{width: 100}}
      multiline
      onLayout={event => {
        noteHeight = event.layout.height;
      }}
      onChangeText={text => {
        typed.note = text;
      }}
      onSubmitEditing={() => {
        submits++;
      }}
    />
  </View>,
);

const KEY_Y = screen.height - ROW_HEIGHT / 2;
const CHARACTER_X = screen.width / 4;
const DONE_X = (screen.width * 3) / 4;

NativeUI.commit();
const emptyHeight = noteHeight;
tap(50, 35);
if (Keyboard.isVisible()) {
  tap(CHARACTER_X, KEY_Y);
  tap(DONE_X, KEY_Y);
  tap(CHARACTER_X, KEY_Y);
  check(
    typed.note === 'a\na',
    `the done key adds a line break (${JSON.stringify(typed.note)})`,
  );
  check(submits === 0, `a line break does not submit (${submits})`);
  check(Keyboard.isVisible(), 'a line break keeps the keyboard up');
  NativeUI.commit();
  check(
    emptyHeight > 0 && noteHeight > emptyHeight,
    `the input grows with its lines (${emptyHeight} to ${noteHeight})`,
  );

  tap(50, 15);
  tap(CHARACTER_X, KEY_Y);
  tap(DONE_X, KEY_Y);
  check(
    typed.submits === 'a' && submits === 1,
    `a submit behavior submits and adds no line (${JSON.stringify(typed.submits)}, ${submits})`,
  );
  check(Keyboard.isVisible(), 'a submit behavior keeps the keyboard up');
} else {
  console.log('  on-screen keyboard: off');
}

report('text-input-multiline');
