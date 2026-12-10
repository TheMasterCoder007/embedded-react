// Runtime e2e: a TextInput's keyboardType picks its on-screen keyboard layout: the default one, the built-in
// number pad or one setKeyboardConfig named. The keyboard shows again when a focus move changes its height.
import {createRoot} from '../../src/renderer.mts';
import {View, TextInput, Keyboard, setKeyboardConfig} from 'embedded-react';
import {check, report} from './harness.ts';

const ROW_HEIGHT = 30;

setKeyboardConfig({
  rowHeight: ROW_HEIGHT,
  slideDuration: 0,
  layers: [[[{char: 'a', span: 20}], [{done: true, span: 20}]]],
  layouts: {pin: [[[{char: '7', span: 20}]]]},
});

function tap(x: number, y: number) {
  __touch(0, x, y);
  __touch(2, x, y);
}

const typed: Record<string, string> = {};
const shows: number[] = [];
Keyboard.addListener('keyboardDidShow', event =>
  shows.push(event.endCoordinates.height),
);

const root = createRoot({width: screen.width, height: screen.height});
const input = (name: string, keyboardType?: string) => (
  <TextInput
    style={{width: 100, height: 30}}
    keyboardType={keyboardType}
    onChangeText={text => {
      typed[name] = text;
    }}
  />
);
root.render(
  <View style={{width: screen.width, height: screen.height}}>
    {input('default')}
    {input('numeric', 'numeric')}
    {input('pin', 'pin')}
    {input('unknown', 'no-such-layout')}
  </View>,
);

/** Focuses the input in row `row`, then taps its keyboard's top row: the pad's "3", or the one key of the others. */
function typeOn(row: number, rowCount: number, message: string) {
  tap(50, row * 30 + 15);
  const height = Keyboard.metrics()?.height;
  check(
    height === rowCount * ROW_HEIGHT,
    `${message}: ${rowCount} rows (${height})`,
  );
  tap((screen.width * 5) / 8, screen.height - rowCount * ROW_HEIGHT + 15);
}

tap(50, 15);
if (Keyboard.isVisible()) {
  typeOn(0, 2, "the config's layers");
  typeOn(1, 4, 'the number pad');
  typeOn(2, 1, 'a named layout');
  typeOn(3, 2, 'a name nothing has falls back to the default');
  check(
    typed.default === 'a' &&
      typed.numeric === '3' &&
      typed.pin === '7' &&
      typed.unknown === 'a',
    `each layout types its own key (${JSON.stringify(typed)})`,
  );
  check(
    JSON.stringify(shows) ===
      JSON.stringify([2, 4, 1, 2].map(rows => rows * ROW_HEIGHT)),
    `the keyboard shows again at each new height (${shows.join(', ')})`,
  );
} else {
  console.log('  on-screen keyboard: off');
}

report('keyboard-type');
