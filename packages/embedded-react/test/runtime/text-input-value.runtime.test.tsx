// Runtime e2e: a TextInput's value is its text. Typing changes a controlled input only when onChangeText sets
// the value, and a defaultValue is only where an uncontrolled input starts.
import {useState} from 'react';
import {createRoot} from '../../src/renderer.mts';
import {View, TextInput, Keyboard, setKeyboardConfig} from 'embedded-react';
import {check, report} from './harness.ts';

const ROW_HEIGHT = 30;
const INPUT_WIDTH = 200;
const INPUT_HEIGHT = 30;

// One row: a character, then the done key.
setKeyboardConfig({
  rowHeight: ROW_HEIGHT,
  slideDuration: 0,
  layers: [
    [
      [
        {char: 'x', span: 10},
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
let setShown: (text: string | undefined) => void = () => {};
let setTick: (tick: number) => void = () => {};

function App() {
  const [shown, updateShown] = useState<string | undefined>(undefined);
  const [accepted, setAccepted] = useState('ab');
  const [tick, updateTick] = useState(0);
  setShown = updateShown;
  setTick = updateTick;
  const field = {width: INPUT_WIDTH, height: INPUT_HEIGHT, color: 'white'};
  return (
    <View
      style={{
        width: screen.width,
        height: screen.height,
        backgroundColor: 'black',
      }}>
      <TextInput style={field} value={shown} />
      <TextInput
        style={field}
        value={accepted}
        onChangeText={text => {
          typed.accepted = text;
          setAccepted(text);
        }}
      />
      <TextInput
        style={field}
        value="ab"
        onChangeText={text => {
          typed.refused = text;
        }}
      />
      <TextInput
        style={[field, {opacity: tick ? 0.9 : 1}]}
        defaultValue="ab"
        onChangeText={text => {
          typed.started = text;
        }}
      />
    </View>
  );
}

const root = createRoot({width: screen.width, height: screen.height});
root.render(<App />);

/** How many pixels of an input's row are lit. */
function lit(row: number): number {
  NativeUI.commit();
  let count = 0;
  for (let y = row * INPUT_HEIGHT; y < (row + 1) * INPUT_HEIGHT; y += 1) {
    for (let x = 0; x < INPUT_WIDTH; x += 1) {
      if ((__pixel(x, y) & 0xffffff) !== 0) count += 1;
    }
  }
  return count;
}

check(lit(0) === 0, 'an input with no value is empty');
setShown('MMMM');
const four = lit(0);
check(four > 0, `a value is drawn (${four})`);
setShown('M');
const one = lit(0);
check(one > 0 && one < four, `a shorter value replaces it (${one})`);
setShown('');
check(lit(0) === 0, 'an empty value clears the input');
check(lit(3) > 0, 'a defaultValue is drawn');

const KEY_Y = screen.height - ROW_HEIGHT / 2;
const CHARACTER_X = screen.width / 4;
const rowY = (row: number) => row * INPUT_HEIGHT + INPUT_HEIGHT / 2;

tap(50, rowY(1));
if (Keyboard.isVisible()) {
  tap(CHARACTER_X, KEY_Y);
  tap(CHARACTER_X, KEY_Y);
  check(
    typed.accepted === 'abxx',
    `a value the handler sets takes what is typed (${typed.accepted})`,
  );

  tap(50, rowY(2));
  const before = lit(2);
  tap(CHARACTER_X, KEY_Y);
  tap(CHARACTER_X, KEY_Y);
  check(
    typed.refused === 'abx',
    `a value the handler leaves keeps its text (${typed.refused})`,
  );
  check(lit(2) === before, 'and the input shows it unchanged');

  tap(50, rowY(3));
  tap(CHARACTER_X, KEY_Y);
  setTick(1);
  NativeUI.commit();
  tap(CHARACTER_X, KEY_Y);
  check(
    typed.started === 'abxx',
    `a defaultValue is not put back by a later render (${typed.started})`,
  );
} else {
  console.log('  on-screen keyboard: off');
}

report('text-input-value');
