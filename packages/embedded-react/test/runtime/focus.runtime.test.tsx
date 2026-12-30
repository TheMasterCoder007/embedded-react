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

// Runtime e2e: focus navigation without a touchscreen. The firmware's focus keys move the focus through
// the pressables, a Switch and a Dial; activating presses, toggles or edits; `focus()` and `blur()` move it
// from code; a disabled Pressable is passed over.
import {useRef} from 'react';
import {createRoot} from '../../src/renderer.mts';
import {
  View,
  Pressable,
  Button,
  Switch,
  Dial,
  ScrollView,
  focus,
  blur,
} from 'embedded-react';
import {check, report} from './harness.ts';

const NEXT = 0;
const PREVIOUS = 1;

const log: string[] = [];
let firstHandle: number | null = null;

const expectLog = (expected: string[], message: string) => {
  check(
    JSON.stringify(log) === JSON.stringify(expected),
    `${message} (${log.join(', ')})`,
  );
  log.length = 0;
};

const App = () => {
  const first = useRef<number | null>(null);
  return (
    <View style={{width: screen.width, height: screen.height}}>
      <Pressable
        ref={handle => {
          first.current = handle;
          firstHandle = handle;
        }}
        style={{width: 80, height: 30}}
        onPress={() => log.push('press first')}
        onFocus={() => log.push('focus first')}
        onBlur={() => log.push('blur first')}
      />
      <Pressable
        disabled
        style={{width: 80, height: 30}}
        onPress={() => log.push('press disabled')}
        onFocus={() => log.push('focus disabled')}
      />
      <Button
        title="Go"
        autoFocus
        onPress={() => log.push('press button')}
        onFocus={() => log.push('focus button')}
        onBlur={() => log.push('blur button')}
      />
      <Switch
        onValueChange={value => log.push(`switch ${value}`)}
        onFocus={() => log.push('focus switch')}
        onBlur={() => log.push('blur switch')}
      />
      <Dial
        style={{width: 80, height: 80}}
        adjustable
        min={0}
        max={10}
        value={5}
        onChange={value => log.push(`dial ${value}`)}
        onFocus={() => log.push('focus dial')}
        onBlur={() => log.push('blur dial')}
      />
      <ScrollView
        focusable
        focusRing={false}
        style={{width: 80, height: 40}}
        onFocus={() => log.push('focus list')}
        onBlur={() => log.push('blur list')}>
        <View style={{width: 80, height: 200}} />
      </ScrollView>
      <ScrollView style={{width: 80, height: 20}}>
        <View style={{width: 80, height: 200}} />
      </ScrollView>
    </View>
  );
};

const root = createRoot({width: screen.width, height: screen.height});
root.render(<App />);

expectLog(['focus button'], 'autoFocus takes the focus at mount');

check(__focusMove(NEXT), 'the first key shows the ring');
expectLog([], 'and moves nothing');
check(__focusActivate(), 'activate runs');
expectLog(['press button'], 'activate presses the focused button');

__focusMove(NEXT);
expectLog(['blur button', 'focus switch'], 'next goes to the switch');
__focusActivate();
expectLog(['switch true'], 'activate flips the switch');

__focusMove(NEXT);
expectLog(['blur switch', 'focus dial'], 'next goes to the dial');
__focusActivate();
__focusMove(NEXT);
__focusMove(PREVIOUS);
__focusMove(PREVIOUS);
expectLog(['dial 6', 'dial 5', 'dial 4'], 'an edited dial takes the moves');
__focusActivate();

__focusMove(NEXT);
expectLog(
  ['blur dial', 'focus list'],
  'a focusable ScrollView takes the focus',
);
__focusMove(NEXT);
expectLog(
  ['blur list', 'focus first'],
  'the plain ScrollView is passed over, back to the first',
);
__focusMove(PREVIOUS);
expectLog(['blur first', 'focus list'], 'previous goes back');
__focusMove(PREVIOUS);
__focusMove(PREVIOUS);
__focusMove(PREVIOUS);
__focusMove(PREVIOUS);
expectLog(
  [
    'blur list',
    'focus dial',
    'blur dial',
    'focus switch',
    'blur switch',
    'focus button',
    'blur button',
    'focus first',
  ],
  'the disabled Pressable is passed over',
);

blur();
expectLog(['blur first'], 'blur() takes the focus');
focus(firstHandle);
expectLog(['focus first'], 'focus() gives it');
__focusActivate();
expectLog(['press first'], 'and the node is pressed');

// A touch takes the focus away.
__touch(0, screen.width - 1, screen.height - 1);
__touch(2, screen.width - 1, screen.height - 1);
expectLog(['blur first'], 'a touch takes the focus');

report('focus');
