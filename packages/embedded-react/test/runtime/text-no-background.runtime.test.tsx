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

// The harness keeps its framebuffer between commits, like the S3 panel. Where no opaque view covers a
// change, the engine blanks it to black first, so text that changes over a screen with no background
// draws the same pixels as over an opaque black root.
import {createRoot} from '../../src/renderer.mts';
import {Text, View} from 'embedded-react';
import {check, report} from './harness.ts';

const root = createRoot({width: screen.width, height: screen.height});
const AREA_WIDTH = 160;
const AREA_HEIGHT = 24;

/** Renders the label at the top left and returns the pixels around it. */
function paint(label: string, backgroundColor?: string): number[] {
  root.render(
    <View style={{flex: 1, backgroundColor}}>
      <Text>{label}</Text>
    </View>,
  );
  NativeUI.commit();
  const pixels: number[] = [];
  for (let row = 0; row < AREA_HEIGHT; row++)
    for (let column = 0; column < AREA_WIDTH; column++)
      pixels.push(__pixel(column, row) >>> 0);
  return pixels;
}

/** Counts the pixels that differ between two captures. */
function differing(first: number[], second: number[]): number {
  let count = 0;
  for (let index = 0; index < first.length; index++)
    if (first[index] !== second[index]) count++;
  return count;
}

const expected = paint('count 7', '#000000');

paint('count 18');
const changed = paint('count 7');
check(
  differing(changed, expected) === 0,
  'a shorter label over no background matches it over a black root',
);

paint('count 88');
const longer = paint('count 888');
check(
  differing(longer, paint('count 888', '#000000')) === 0,
  'a longer label over no background matches it over a black root',
);

check(
  expected.some(pixel => pixel !== expected[0]),
  'the label draws something to compare',
);

report('text-no-background');
