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

// Date.now() in the lite profile (no Date intrinsic): it runs on the engine clock, a host can anchor it
// to real time, and it and performance.now() keep counting past the engine clock's 32-bit wrap. A Date made
// from now or from milliseconds reads its parts in the host's time zone.
import {check, report} from './harness.ts';

// --- Date.now exists and advances with the engine clock ----------------------------------------
check(
  typeof Date.now === 'function',
  'Date.now exists without the Date intrinsic',
);
const dateStart = Date.now();
const performanceStart = performance.now();
NativeUI.tick(250);
check(
  Date.now() - dateStart === 250,
  `Date.now advances with the engine clock (${Date.now() - dateStart})`,
);
check(
  performance.now() - performanceStart === 250,
  'performance.now advances with it',
);
check(Number.isInteger(Date.now()), 'Date.now is whole milliseconds');
check(
  NativeUI.now() === performance.now(),
  'NativeUI.now and performance.now read the same clock',
);

// --- a callback that reads it runs to completion -----------------------------------------------
let stamped = null;
setTimeout(() => {
  stamped = Date.now();
}, 10);
NativeUI.tick(10);
check(stamped === Date.now(), 'Date.now works inside a timer callback');

// --- the rest of Date still needs the intrinsic, and the error says so --------------------------
// The result is used so the bundler cannot drop the call: esbuild treats `new Date()` as pure.
const thrownBy = (make: () => unknown) => {
  try {
    return `no throw (${typeof make()})`;
  } catch (error: any) {
    return String(error && error.message);
  }
};
const viaText = thrownBy(() => new Date('2026-01-01'));
check(
  viaText.includes('ER_JS_INTRINSIC_DATE'),
  `new Date(text) names the intrinsic it needs (${viaText})`,
);
const viaCall = thrownBy(() => Date());
check(viaCall.includes('ER_JS_INTRINSIC_DATE'), `Date() does too (${viaCall})`);
check(!({} instanceof Date), 'instanceof Date is false, not a throw');
check(new Date() instanceof Date, 'and true of a Date');

// --- a Date made from milliseconds reads its parts ----------------------------------------------
const partsOf = (date: Date) =>
  [
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    date.getDay(),
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
  ].join(' ');
// 2023-11-14 22:13:20 UTC, a Tuesday.
check(
  partsOf(new Date(1700000000000)) === '2023 10 14 2 22 13 20',
  `new Date(ms) reads its parts in UTC (${partsOf(new Date(1700000000000))})`,
);
check(
  partsOf(new Date(-1)) === '1969 11 31 3 23 59 59',
  `a time before the epoch (${partsOf(new Date(-1))})`,
);
check(partsOf(new Date(1709208000000)) === '2024 1 29 4 12 0 0', 'a leap day');
check(Number.isNaN(new Date(NaN).getHours()), 'a time that is none reads NaN');
const throwsFor = (receiver: unknown): boolean => {
  try {
    Date.prototype.getHours.call(receiver as Date);
    return false;
  } catch (error) {
    return error instanceof TypeError;
  }
};
check(
  throwsFor({__ms: 0}),
  'a getter refuses an object that only looks like a Date',
);
check(
  throwsFor(Object.create(Date.prototype)),
  'a getter refuses an object that was not made by Date',
);
check(throwsFor(undefined), 'a getter refuses no receiver');
class Stamp extends Date {}
check(
  new Stamp(1700000000000).getHours() === 22,
  'a subclass of Date still reads its parts',
);
__setTimeZone(120);
check(
  partsOf(new Date(1700000000000)) === '2023 10 15 3 0 13 20',
  `the host's time zone moves the parts (${partsOf(new Date(1700000000000))})`,
);
__setTimeZone(-450);
check(
  partsOf(new Date(1700000000000)) === '2023 10 14 2 14 43 20',
  'one behind UTC by a half hour moves the minutes too',
);
__setTimeZone(0);

// --- the host anchors it to wall-clock time ----------------------------------------------------
const perfBefore = performance.now();
__setWallClock(1700000000000);
check(
  Date.now() === 1700000000000,
  `Date.now reads the time the host set (${Date.now()})`,
);
NativeUI.tick(1000);
check(Date.now() === 1700000001000, 'and counts on from it');
check(
  new Date().getFullYear() === 2023 && new Date().getSeconds() === 21,
  'new Date() reads the same clock',
);
check(
  performance.now() - perfBefore === 1000,
  'setting the wall clock does not move performance.now',
);
let rejected = false;
try {
  __setWallClock(Symbol('not a time') as unknown as number);
} catch (error) {
  rejected = error instanceof TypeError;
}
check(rejected, 'a value that cannot become a number throws');
check(Date.now() === 1700000001000, 'and leaves the wall clock alone');

// --- both keep counting past the engine clock's 32-bit wrap (~49.7 days) -----------------------
const dateBeforeWrap = Date.now();
const performanceBeforeWrap = performance.now();
for (let tick = 0; tick < 5; tick++) NativeUI.tick(1000000000); // 5e9 ms in total, past 2^32
check(
  performance.now() - performanceBeforeWrap === 5e9,
  `performance.now does not wrap (${performance.now() - performanceBeforeWrap})`,
);
check(
  Date.now() - dateBeforeWrap === 5e9,
  `Date.now does not wrap (${Date.now() - dateBeforeWrap})`,
);

report('date-now');
