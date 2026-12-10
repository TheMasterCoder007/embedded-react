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

// Runtime e2e for an animation the engine can't start: its completion callback still fires, with
// finished false, and the bridge gives back the completion slot it took for it.
import {Animated, Easing} from 'embedded-react';
import {check, report} from './harness.ts';
import type {Outcome} from './harness.ts';

// --- a start that fails calls back with finished false ------------------------------------
const noSuchValue = 0x7fff0000;
let failedCallbacks = 0;
let unfinishedCallbacks = 0;
const failedStarts = 200; // more than the completion pool holds
for (let attempt = 0; attempt < failedStarts; attempt++) {
  NativeUI.animValueAnimate(noSuchValue, 1, {duration: 100}, finished => {
    failedCallbacks++;
    if (finished === false) {
      unfinishedCallbacks++;
    }
  });
}
check(
  failedCallbacks === failedStarts,
  `every failed start called back (got ${failedCallbacks} of ${failedStarts})`,
);
check(
  unfinishedCallbacks === failedStarts,
  `every failed start called back with finished false (got ${unfinishedCallbacks})`,
);

// --- the completion pool is still free for an animation that runs --------------------------
const value = new Animated.Value(0);
let result = null as Outcome;
Animated.timing(value, {
  toValue: 1,
  duration: 100,
  easing: Easing.linear,
}).start(outcome => (result = outcome));
NativeUI.tick(110);
check(
  result !== null && result.finished === true,
  'an animation after the failed starts still calls back when it ends',
);

report('anim-start-failure');
