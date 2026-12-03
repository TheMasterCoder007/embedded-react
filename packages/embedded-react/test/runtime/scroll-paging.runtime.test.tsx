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

// Runtime e2e: a `horizontal pagingEnabled` ScrollView settles a released drag on a page, reports the
// rest once through onMomentumScrollEnd, and eases to an animated scrollTo.
//
// Touches come from the runner's __touch(phase, x, y[, finger]): 0 down / 1 move / 2 up / 3 cancel.
import {createRoot} from '../../src/renderer.mts';
import {View, ScrollView, scrollTo} from 'embedded-react';
import type {NodeHandle} from 'embedded-react';
import {NativeUI} from '../../src/native-ui.mts';
import {check, report} from './harness.ts';

const PAGE = 200;

let pager: NodeHandle | null = null;
const ended: number[] = [];
let scrolls = 0;

const root = createRoot({width: screen.width, height: screen.height});
root.render(
  <ScrollView
    ref={(handle: NodeHandle | null) => (pager = handle)}
    horizontal
    pagingEnabled
    style={{width: PAGE, height: 200}}
    onScroll={() => scrolls++}
    onMomentumScrollEnd={event => ended.push(event.scrollX)}>
    {[0, 1, 2].map(pageIndex => (
      <View key={pageIndex} style={{width: PAGE, height: 200}} />
    ))}
  </ScrollView>,
);

/** Drags the content left by `distance` px over `frames` 16 ms frames, then lifts. */
function drag(distance: number, frames: number): void {
  __touch(0, 150, 100);
  for (let frame = 1; frame <= frames; frame++) {
    NativeUI.tick(16);
    __touch(1, 150 - Math.round((distance * frame) / frames), 100);
  }
  __touch(2, 150 - distance, 100);
}

/** Runs 16 ms frames for `milliseconds`. */
function run(milliseconds: number): void {
  for (let elapsed = 0; elapsed < milliseconds; elapsed += 16) {
    NativeUI.tick(16);
  }
}

const start = scrollTo(pager);
check(
  start?.maxX === 2 * PAGE && start.maxY === 0,
  `horizontal lays the pages out in a row (${JSON.stringify(start)})`,
);

drag(60, 30);
check(ended.length === 0, 'nothing has come to rest at the release');
run(160);
const settling = scrollTo(pager)?.x ?? -1;
check(
  settling > 0 && settling < 60,
  `a short drag eases back (at ${settling})`,
);
run(400);
check(scrollTo(pager)?.x === 0, 'a short drag returns to its page');
check(
  ended.length === 1 && ended[0] === 0,
  `onMomentumScrollEnd fired once at 0 (got ${JSON.stringify(ended)})`,
);

drag(130, 60);
run(400);
check(scrollTo(pager)?.x === PAGE, 'a long drag settles on the next page');
check(
  ended.length === 2 && ended[1] === PAGE,
  `and reports it once (got ${JSON.stringify(ended)})`,
);

drag(40, 2);
run(400);
check(scrollTo(pager)?.x === 2 * PAGE, 'a flick turns the page');
check(ended.length === 3 && ended[2] === 2 * PAGE, 'and reports it once');

const before = scrolls;
const from = scrollTo(pager, {x: 0, animated: true});
check(
  from?.x === 2 * PAGE && scrolls === before,
  'an animated scrollTo starts from where the content is',
);
run(144);
const easing = scrollTo(pager)?.x ?? -1;
check(easing > 0 && easing < 2 * PAGE, `and eases there (at ${easing})`);
run(400);
check(scrollTo(pager)?.x === 0, 'it arrives');
check(
  ended.length === 4 && ended[3] === 0,
  `onMomentumScrollEnd fires after it (got ${JSON.stringify(ended)})`,
);

scrollTo(pager, {x: PAGE});
run(400);
check(
  scrollTo(pager)?.x === PAGE && ended.length === 4,
  'a plain scrollTo jumps and reports no rest',
);

report('scroll-paging');
