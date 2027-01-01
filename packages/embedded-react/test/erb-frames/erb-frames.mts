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

// erb-frames.mts — Flow B packages tested against golden images (`npm run erb:frames [filter]`).
//
// Each scenario is compiled to a package. tools/erb-frames builds a headless host around the Flow B runtime, which
// runs the scenario's taps through the engine and the software backend, and its last frame must match the scenario's
// golden image in golden/, as `npm run erb:frames:record [filter]` last recorded it. A scenario marked `flowA` is also
// bundled for Flow A, which the host runs on QuickJS, and that frame must match the same golden image. Both take the
// app's imported fonts. One marked
// `mocks` is bundled again on its native modules' mocks, as the simulators run it, and must match too. Each channel
// may be off by one: an image is recorded on one machine and checked on others, whose float rounding differs. Each
// package's resource report is printed as it is built.
//
// The apps are in fixtures/: small ones that each exercise a feature and never change, so a frame that differs means
// the compiler, runtime or engine changed. A new feature gets a new app. The demos stay out of this, since they change.
//
// Frames that differ are written as PNGs (frame, golden and a diff) under the build folder.
//
// Needs CMake and a C compiler; no display.

import {spawnSync} from 'node:child_process';
import type {SpawnSyncReturns} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {PNG} from 'pngjs';

import {loadAppFile, loadDependencyFile} from '../../aot/app-file-loader.mts';

import {
  compilePackage,
  packPackage,
  readApp,
  resourceReport,
} from '../../aot/compile.mts';
import {bakeAssetPackBytes} from '../../assets/index.mts';
import {resolveFontJobs} from '../../assets/font-config.mts';
import {analyzeFontSizes} from '../../assets/font-sizes.mts';
import type {FontJob} from '../../assets/bake-font.mts';
import type {PackageResult} from '../../aot/compiler/package/assemble.mts';
import type {Screen} from '../../aot/compiler/options.mts';

/** A panel size, in pixels. */
type Size = [width: number, height: number];

/** One app run through scripted taps, ending on a frame that has a golden image. */
interface Scenario {
  name: string;
  file: string;
  screen: Size;
  /** The sizes the package keeps layouts for; by default, `screen`. */
  panels?: Size[];
  /** Build with no sizes named. */
  everySize?: boolean;
  listCap?: number;
  /** Taps, drags and holds (`x,y`, `x,y>x2,y2`, `x,y>x2,y2/steps`, `x,y_`), waits (`~ms`), resizes (`@WxH`), wall clock sets (`!clock`), restarts that keep what is stored (`!restart`) and the start of the damage count (`#`), of the vector cache's counts (`%`) and of the layout pass count (`^`), in order. */
  taps?: string;
  /** The most pixels the app may repaint from the `#` in its taps to its final frame. */
  damage?: number;
  /** The most drawings the vector cache may build from the `%` in its taps to its final frame. */
  vectorBuilds?: number;
  /** The fewest drawings it must replay from there. */
  vectorReplays?: number;
  /** The layout passes the app must run from the `^` in its taps to its final frame. */
  layouts?: number;
  /** The size the taps leave the app at, when they resize it. */
  resized?: Size;
  /** The scenario whose golden image the frame must match, when it isn't its own. */
  sameAs?: string;
  settle?: number;
  release?: boolean;
  /** Also run the app as a Flow A bundle, whose frame must match the same golden image. */
  flowA?: boolean;
  /** Also run the Flow A bundle on its native modules' mocks, as the simulators do. */
  mocks?: boolean;
  /** The message the app must stop with; its frame is then the error screen. */
  fault?: string;
  /** Run on a firmware without the storage module that saved data is kept in. */
  noStorage?: boolean;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const HOST_DIR = join(ROOT, 'tools/erb-frames');
const BUILD_DIR = process.env.ERB_FRAMES_BUILD_DIR || join(HOST_DIR, 'build');
const OUT_DIR = join(BUILD_DIR, 'out');
const GOLDEN_DIR = join(HERE, 'golden');
const LIBRARY = resolve(HERE, '../../src/embedded-react/index.js');
// How far a channel may be from the golden image: what a machine's float rounding moves it by.
const GOLDEN_TOLERANCE = 1;
const EXE_SUFFIX = process.platform === 'win32' ? '.exe' : '';
// The panel most scenarios run at.
const PORTRAIT: Size = [240, 320];
// A panel large text fits.
const LARGE: Size = [1024, 600];
// Opaque black, what a golden pixel's color is ORed into, since a PNG here keeps no alpha.
const OPAQUE_BLACK = 0xff000000;
// Magenta, marking a differing pixel in a diff frame.
const DIFF_MARK = 0xffff00ff;

const fixture = (name: string): string => join(HERE, 'fixtures', `${name}.tsx`);
// `everySize` builds the package with no sizes named, as `embedded-react build --aot` does, and runs that one package
// at each size.
const everySize = (name: string, file: string, sizes: Size[]): Scenario[] =>
  sizes.map(screen => ({
    name: `${name}-${screen.join('x')}`,
    file,
    screen,
    everySize: true,
  }));

// `taps` is "x,y x,y ..."; "x,y>x2,y2" is a drag (of 8 moves, or of N with "/N" after it), "x,y_" is a press that is never released, "!next", "!previous", "!up", "!down", "!left" and "!right" move the focus as a key would and "!press" activates it, "~N" runs the app for N ms, "#" starts the count of repainted pixels that `damage` limits, "^" starts the count of layout passes that `layouts` gives, and "@WxH" gives the running app a new screen size. `settle` is how many ms the host runs after the last tap before it
// takes the frame (500 when it is left out), so a scenario can sample an animation as it runs. `release` builds the
// package for release, without its debug table.
const SCENARIOS: Scenario[] = [
  ...everySize('responsive', fixture('responsive'), [
    [240, 320],
    [320, 240],
    [500, 300],
    [333, 333],
    [641, 211],
  ]),
  {name: 'layout', file: fixture('layout'), screen: PORTRAIT},
  {name: 'text', file: fixture('text'), screen: PORTRAIT},
  // Glyphs wider and taller than 255 px, then the press: a digit more in one text, other digits in both.
  {
    name: 'large-text',
    file: fixture('large-text'),
    screen: LARGE,
    flowA: true,
  },
  {
    name: 'large-text-pressed',
    file: fixture('large-text'),
    screen: LARGE,
    taps: '500,300',
    flowA: true,
  },
  {name: 'strings', file: fixture('strings'), screen: PORTRAIT},
  // + twice to 22.5, then - to 22.25: halves that toFixed rounds up, in text, a local and the list.
  {
    name: 'strings-taps',
    file: fixture('strings'),
    screen: PORTRAIT,
    taps: '112,177 112,177 40,177',
  },
  // Focusing the TextInput brings up the engine's keyboard, with no app code involved.
  {
    name: 'text-focused',
    file: fixture('text'),
    screen: PORTRAIT,
    taps: '120,240',
  },
  {name: 'style', file: fixture('style'), screen: PORTRAIT},
  {name: 'gradient', file: fixture('gradient'), screen: PORTRAIT, flowA: true},
  {name: 'shadow', file: fixture('shadow'), screen: PORTRAIT, flowA: true},
  // The button, whose shadow follows state.
  {
    name: 'shadow-raised',
    file: fixture('shadow'),
    screen: PORTRAIT,
    taps: '120,255',
    flowA: true,
  },
  {name: 'prop-layout', file: fixture('prop-layout'), screen: PORTRAIT},
  // The first button changes how the card and the dial look: nothing can move, so no layout runs.
  {
    name: 'prop-layout-look',
    file: fixture('prop-layout'),
    screen: PORTRAIT,
    taps: '^ 40,28',
    layouts: 0,
    flowA: true,
  },
  // The second gives the one-line label of a set width new text: its box stays.
  {
    name: 'prop-layout-fixed-text',
    file: fixture('prop-layout'),
    screen: PORTRAIT,
    taps: '^ 110,28 110,28',
    layouts: 0,
    flowA: true,
  },
  // The third gives the other label longer text: it grows, and the marker beside it moves.
  {
    name: 'prop-layout-loose-text',
    file: fixture('prop-layout'),
    screen: PORTRAIT,
    taps: '^ 180,28',
    layouts: 1,
    flowA: true,
  },
  {name: 'spans', file: fixture('spans'), screen: PORTRAIT},
  {name: 'ref', file: fixture('ref'), screen: PORTRAIT},
  {name: 'inputs', file: fixture('inputs'), screen: PORTRAIT},
  // The switch, then "hi" typed on the engine's keyboard.
  {
    name: 'inputs-typed',
    file: fixture('inputs'),
    screen: PORTRAIT,
    taps: '36,103 120,30 ~250 140,247 177,217',
  },
  {name: 'counter', file: fixture('counter'), screen: PORTRAIT},
  // Four presses of +, one of -, then the toggle.
  {
    name: 'counter-taps',
    file: fixture('counter'),
    screen: PORTRAIT,
    taps: '122,142 122,142 122,142 122,142 43,142 200,142',
  },
  {
    name: 'counter-taps-release',
    file: fixture('counter'),
    screen: PORTRAIT,
    taps: '122,142 122,142 122,142 122,142 43,142 200,142',
    release: true,
  },
  // The toggle twice: back off, with the interned mood set to its other value.
  {
    name: 'counter-mood',
    file: fixture('counter'),
    screen: PORTRAIT,
    taps: '200,142 200,142',
  },
  {name: 'branches', file: fixture('branches'), screen: PORTRAIT, listCap: 6},
  // + twice builds the home screen's badge, then the screen's own bump.
  {
    name: 'branches-home',
    file: fixture('branches'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '38,56 38,56 44,128',
  },
  // Two adds while the list isn't built, the list screen, then one more add.
  {
    name: 'branches-list',
    file: fixture('branches'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '104,56 104,56 104,22 104,56',
  },
  // + once, the third screen, then dark three times.
  {
    name: 'branches-more',
    file: fixture('branches'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '38,56 170,22 170,56 170,56 170,56',
  },
  // + twice, the list with an add, then home again: built anew, with its badge and none of the list.
  {
    name: 'branches-back',
    file: fixture('branches'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '38,56 38,56 104,22 104,56 38,22',
  },
  // The mount effect's interval ticks through the frames the host settles for.
  {name: 'timers', file: fixture('timers'), screen: PORTRAIT},
  // Two timeouts, then an interval started and cleared before the last frame.
  {
    name: 'timers-taps',
    file: fixture('timers'),
    screen: PORTRAIT,
    taps: '45,30 120,30 195,30',
  },
  // A tap's interval left running, and a timeout started again over its own.
  {
    name: 'timers-running',
    file: fixture('timers'),
    screen: PORTRAIT,
    taps: '120,30 45,30 45,30',
  },
  {name: 'effects', file: fixture('effects'), screen: PORTRAIT},
  // + twice, then the mode: the mode effect's write shows at once.
  {
    name: 'effects-taps',
    file: fixture('effects'),
    screen: PORTRAIT,
    taps: '45,30 45,30 120,30',
  },
  // Taps on nothing until the mount's timeout has fired, then the mode: its effect's write shows with no event
  // after it.
  {
    name: 'effects-stale',
    file: fixture('effects'),
    screen: PORTRAIT,
    taps: '200,300 200,300 200,300 120,30',
  },
  // The mode, then +: each effect's write shows at once, and the + effect's timeout its echo.
  {
    name: 'effects-mode',
    file: fixture('effects'),
    screen: PORTRAIT,
    taps: '120,30 45,30',
  },
  {name: 'lists', file: fixture('lists'), screen: PORTRAIT},
  // Two adds, a press on the new last row, then the dots twice (two dots each).
  {
    name: 'lists-adds',
    file: fixture('lists'),
    screen: PORTRAIT,
    taps: '28,20 28,20 20,108 28,148 28,148',
  },
  // Drop, a row's press, keep, add, a row's press, then cut to none and add again.
  {
    name: 'lists-removes',
    file: fixture('lists'),
    screen: PORTRAIT,
    taps: '72,20 20,76 116,20 28,20 20,60 160,20 28,20',
  },
  // Presses on two rows, cut by a negative end, clear, the dots (now where the first row was), then adds and a drop.
  {
    name: 'lists-clear',
    file: fixture('lists'),
    screen: PORTRAIT,
    taps: '20,92 20,76 160,20 204,20 20,60 28,20 28,20 72,20',
  },
  {name: 'adjacent-lists', file: fixture('adjacent-lists'), screen: PORTRAIT},
  // A task, a size, then the branch off and on again.
  {
    name: 'adjacent-lists-taps',
    file: fixture('adjacent-lists'),
    screen: PORTRAIT,
    taps: '28,20 72,20 116,20 116,20',
  },
  // The conditional and the branch off.
  {
    name: 'adjacent-lists-hidden',
    file: fixture('adjacent-lists'),
    screen: PORTRAIT,
    taps: '116,20',
  },
  {name: 'list-items', file: fixture('list-items'), screen: PORTRAIT},
  // Copy, next, add, more, next twice (past the end), copy.
  {
    name: 'list-items-taps',
    file: fixture('list-items'),
    screen: PORTRAIT,
    taps: '84,20 32,20 136,20 188,20 32,20 32,20 84,20',
  },
  {name: 'list-edits', file: fixture('list-edits'), screen: PORTRAIT},
  // Next, bump row 1, flip every row, swap row 1, double every other count, then presses on rows 0 and 2.
  {
    name: 'list-edits-updates',
    file: fixture('list-edits'),
    screen: PORTRAIT,
    taps: '32,20 32,47 84,47 136,47 188,47 98,87 98,127',
  },
  // Next twice, drop row 2, skip count 2, cut the last, row 1's x, next twice (past the end), drop (nothing), flip.
  {
    name: 'list-edits-removes',
    file: fixture('list-edits'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,20 188,20 136,20 202,107 32,20 32,20 84,20 84,47',
  },
  {
    name: 'list-order',
    file: fixture('list-order'),
    screen: PORTRAIT,
    listCap: 6,
  },
  // Counts high first, then tasks by n, which keeps cook before Read.
  {
    name: 'list-order-sorts',
    file: fixture('list-order'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '136,48 136,20',
  },
  // Odd counts, done tasks first and the rest by n, highest first, then clean out the done ones.
  {
    name: 'list-order-filters',
    file: fixture('list-order'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,48 84,48 84,20',
  },
  // Tasks by title, with < and >.
  {
    name: 'list-order-abc',
    file: fixture('list-order'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,20',
  },
  // Min up to 3, flip wash in the first column and Read in the second, then add twice (the second is dropped).
  {
    name: 'list-order-render',
    file: fixture('list-order'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,20 32,20 32,20 44,101 120,101 32,48 32,48',
  },
  // Buttons: row 1 more, sep, limit; row 2 keep, last. A list holds 5 pieces.
  {
    name: 'list-split',
    file: fixture('list-split'),
    screen: PORTRAIT,
    listCap: 5,
  },
  // Three more pieces, past the cap; then keep them, and the last.
  {
    name: 'list-split-more',
    file: fixture('list-split'),
    screen: PORTRAIT,
    listCap: 5,
    taps: '32,20 32,20 32,20 32,48 84,48',
  },
  // Split at "e", up to 2 pieces, and keep them; then at each character, with no limit.
  {
    name: 'list-split-sep',
    file: fixture('list-split'),
    screen: PORTRAIT,
    listCap: 5,
    taps: '84,20 136,20 32,48 84,20 136,20 136,20',
  },
  // Buttons: row 1 right, down, swap, flip; row 2 grow, reset and two counters.
  {name: 'records', file: fixture('records'), screen: PORTRAIT},
  // Right twice, down, swap, flip, grow.
  {
    name: 'records-moves',
    file: fixture('records'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,20 136,20 188,20 32,48',
  },
  // Grow, reset all of it, reset the position; the first counter twice and the second once.
  {
    name: 'records-reset',
    file: fixture('records'),
    screen: PORTRAIT,
    taps: '32,48 84,48 84,48 136,48 136,48 188,48',
  },
  // Buttons: row 1 start, step, skip, check; row 2 reset and two lights.
  {name: 'tagged', file: fixture('tagged'), screen: PORTRAIT},
  // Start, step, check, step: busy at 50, checked at 25; the first light twice.
  {
    name: 'tagged-busy',
    file: fixture('tagged'),
    screen: PORTRAIT,
    taps: '32,20 84,20 188,20 84,20 84,48 84,48',
  },
  // Start, step, check, step twice to done, check again to fail; the second light round to off and on once more.
  {
    name: 'tagged-done',
    file: fixture('tagged'),
    screen: PORTRAIT,
    taps: '32,20 84,20 188,20 84,20 84,20 188,20 136,48 136,48 136,48 136,48 136,48',
  },
  // Start, skip, then skip again, which keeps the shape.
  {
    name: 'tagged-skip',
    file: fixture('tagged'),
    screen: PORTRAIT,
    taps: '32,20 136,20 136,20',
  },
  // Start, step, reset, then a step that does nothing while idle.
  {
    name: 'tagged-reset',
    file: fixture('tagged'),
    screen: PORTRAIT,
    taps: '32,20 84,20 32,48 84,20',
  },
  // Buttons: add, drop, fold, mode.
  {name: 'logic', file: fixture('logic'), screen: PORTRAIT},
  // Add five times: full at three, and the taps still counted after the helper returns early.
  {
    name: 'logic-add',
    file: fixture('logic'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 32,20 32,20',
  },
  // Drop at zero returns early; add twice and drop once.
  {
    name: 'logic-drop',
    file: fixture('logic'),
    screen: PORTRAIT,
    taps: '84,20 32,20 32,20 84,20',
  },
  // Add three times, then fold: case 3 falls through to case 2.
  {
    name: 'logic-fold',
    file: fixture('logic'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 136,20',
  },
  // Mode three times: off, then run at 1, 2 and 3.
  {
    name: 'logic-mode',
    file: fixture('logic'),
    screen: PORTRAIT,
    taps: '188,20 188,20 188,20',
  },
  // Mode four times: run at 3 returns early with a jam.
  {
    name: 'logic-jam',
    file: fixture('logic'),
    screen: PORTRAIT,
    taps: '188,20 188,20 188,20 188,20',
  },
  // Buttons: row 1 add, sum, odd, drop; row 2 word, avg, split, rev.
  {name: 'loops', file: fixture('loops'), screen: PORTRAIT, listCap: 6},
  // The sum fills the effect's bars, which stop at 12; odd skips even values.
  {
    name: 'loops-sum',
    file: fixture('loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '84,20 136,20 84,48',
  },
  // Two adds take ids from the largest; odd breaks at its second.
  {
    name: 'loops-add',
    file: fixture('loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,20 32,20 84,20 136,20',
  },
  // Drop takes out the first value over 5; rev lists ids from the last, and the helper finds no value over 4. The
  // sum's effect draws its bars with no event after it.
  {
    name: 'loops-drop',
    file: fixture('loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,20 188,48 84,20',
  },
  {
    name: 'loops-word',
    file: fixture('loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,48 136,48',
  },
  {
    name: 'loops-rev',
    file: fixture('loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,48',
  },
  // Buttons: row 1 step, walk, job, grow; row 2 twice, jump.
  {name: 'blocks', file: fixture('blocks'), screen: PORTRAIT},
  // 2 % 3 matches no case, so the memo goes on past the switch.
  {
    name: 'blocks-step',
    file: fixture('blocks'),
    screen: PORTRAIT,
    taps: '32,20 32,20',
  },
  // Each updater starts from what the one before set: 0 → 1 → 2, then 2 → 3 → 6.
  {
    name: 'blocks-twice',
    file: fixture('blocks'),
    screen: PORTRAIT,
    taps: '32,48 32,48',
  },
  // The loop adds 1, 2, 3 to 6, then returns 9 early from 6.
  {
    name: 'blocks-jump',
    file: fixture('blocks'),
    screen: PORTRAIT,
    taps: '84,48 84,48',
  },
  // Walk wraps x into y; the job's narrowed fields step to 50.
  {
    name: 'blocks-walk',
    file: fixture('blocks'),
    screen: PORTRAIT,
    taps: '84,20 84,20 84,20 84,20 136,20 136,20 136,20',
  },
  {
    name: 'blocks-grow',
    file: fixture('blocks'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,20 188,20',
  },
  // The third grow's loop passes 12 and returns an empty list.
  {
    name: 'blocks-empty',
    file: fixture('blocks'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,20 188,20 188,20',
  },
  // Buttons: row 1 inc, add, reset, pick; row 2 step, down, start, tick; row 3 push, drop, clear, mode.
  {name: 'reducer', file: fixture('reducer'), screen: PORTRAIT},
  // 1, 2, then add 3 to 5. Pick at step 3 dispatches inc, then at step 4 adds 4.
  {
    name: 'reducer-count',
    file: fixture('reducer'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,20 188,20 188,20',
  },
  {
    name: 'reducer-reset',
    file: fixture('reducer'),
    screen: PORTRAIT,
    taps: '32,20 84,20 136,20 32,20',
  },
  // Steps of 2 wrap at 6 into y, then down; the job starts and ticks twice to 50.
  {
    name: 'reducer-walk',
    file: fixture('reducer'),
    screen: PORTRAIT,
    taps: '32,48 32,48 32,48 84,48 136,48 188,48 188,48',
  },
  // A tick while idle keeps it idle; then start and three ticks to 75.
  {
    name: 'reducer-job',
    file: fixture('reducer'),
    screen: PORTRAIT,
    taps: '188,48 136,48 188,48 188,48 188,48',
  },
  {
    name: 'reducer-list',
    file: fixture('reducer'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,76 32,76 84,76 188,76',
  },
  {
    name: 'reducer-clear',
    file: fixture('reducer'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '136,76 32,76 32,76 188,76 188,76',
  },
  // An app split across files: a card and a badge from files of their own, on a hook from a third.
  {name: 'split-files', file: fixture('split-files'), screen: PORTRAIT},
  // The card, twice: the hook's count goes to 2, and the badge shows it times the hook file's step.
  {
    name: 'split-files-pressed',
    file: fixture('split-files'),
    screen: PORTRAIT,
    taps: '30,20 30,20',
  },
  // Buttons: row 1 a, b, reset a, flip; row 2 left, right, and two instances of a component with a counter each.
  {name: 'custom-hooks', file: fixture('custom-hooks'), screen: PORTRAIT},
  // a to 3 (doubled 6 by the hook's effect), b by 5 to 10.
  {
    name: 'custom-hooks-counts',
    file: fixture('custom-hooks'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,20',
  },
  {
    name: 'custom-hooks-reset',
    file: fixture('custom-hooks'),
    screen: PORTRAIT,
    taps: '32,20 32,20 136,20 188,20',
  },
  // Left 1 and right 120 sum to 121; x counts 1 and y 2, apart.
  {
    name: 'custom-hooks-pair',
    file: fixture('custom-hooks'),
    screen: PORTRAIT,
    taps: '32,48 84,48 84,48 136,48 188,48 188,48',
  },
  // Buttons: dark, two bumps under a counter provider, and one with none, which reads the default.
  // Buttons: row 1 next, quiet, move, home; row 2 start, and a component that reads a getter.
  {name: 'classes', file: fixture('classes'), screen: PORTRAIT, flowA: true},
  // next twice: the count goes up by the constructor's step, to 4, and the mount effect's publish shows.
  {
    name: 'classes-next',
    file: fixture('classes'),
    screen: PORTRAIT,
    taps: '32,20 32,20',
    flowA: true,
  },
  // quiet twice sets the field and renders nothing, so the screen is as it started.
  {
    name: 'classes-quiet',
    file: fixture('classes'),
    screen: PORTRAIT,
    taps: '84,20 84,20',
    sameAs: 'classes',
    flowA: true,
  },
  // Then the component's button: the count is 6, three calls in.
  {
    name: 'classes-quiet-read',
    file: fixture('classes'),
    screen: PORTRAIT,
    taps: '84,20 84,20 84,48',
    flowA: true,
  },
  // move three times: x by 6 each, y down 1 each, on, three publishes after the mount's, and the meter at 25.
  {
    name: 'classes-move',
    file: fixture('classes'),
    screen: PORTRAIT,
    taps: '136,20 136,20 136,20',
    flowA: true,
  },
  // home renders nothing; start sets the count through the setter and shows 50 more than the calls before its own.
  {
    name: 'classes-home',
    file: fixture('classes'),
    screen: PORTRAIT,
    taps: '136,20 188,20 32,48',
    flowA: true,
  },
  // Rows: a panel under a provider given `main`, one under a provider given `side`, one under none (the default,
  // `main`), then draw. Each panel has its service's toggle and a button that raises its level.
  {
    name: 'class-props',
    file: fixture('class-props'),
    screen: PORTRAIT,
    flowA: true,
  },
  // main toggled three times and side once, through the bus they share; draw shows it in every row.
  {
    name: 'class-props-toggle',
    file: fixture('class-props'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 32,48 32,104',
    flowA: true,
  },
  // The first and third rows raise main's level through its setter, to 5; the second raises side's twice.
  {
    name: 'class-props-level',
    file: fixture('class-props'),
    screen: PORTRAIT,
    taps: '84,20 84,48 84,48 84,76 32,104',
    flowA: true,
  },
  // An event bus: publish and draw, then a provider's step, then tick, tock and a switch for them, then a watcher.
  {
    name: 'callbacks',
    file: fixture('callbacks'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Three publishes at step 1, then two at step 2: the step's effect unsubscribed the old callback, so the total is 7.
  {
    name: 'callbacks-publish',
    file: fixture('callbacks'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 32,48 32,20 32,20 84,20',
    flowA: true,
  },
  // tick and tock heard, both ignored while off, then tick heard again: tock also calls the tick callback.
  {
    name: 'callbacks-topics',
    file: fixture('callbacks'),
    screen: PORTRAIT,
    taps: '32,76 84,76 136,76 32,76 84,76 136,76 32,76',
    flowA: true,
  },
  // A publish nothing watches, two the watcher sees, and one after it is cleared: seen stays at 3 of 4 sent.
  {
    name: 'callbacks-watch',
    file: fixture('callbacks'),
    screen: PORTRAIT,
    taps: '32,20 32,104 32,20 32,20 84,104 32,20 84,20',
    flowA: true,
  },
  // Functions a component is given: a panel, chips in a list, context bumps, a forwarded adder and an effect.
  {
    name: 'callback-props',
    file: fixture('callback-props'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The panel shuts and opens again (done 2), then chip 2 is picked.
  {
    name: 'callback-props-panel',
    file: fixture('callback-props'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,48',
    flowA: true,
  },
  // +1 and +5 twice through the context (count 11), then two adds of 7 (added 14, echo 140).
  {
    name: 'callback-props-context',
    file: fixture('callback-props'),
    screen: PORTRAIT,
    taps: '32,76 84,76 84,76 32,104 32,104',
    flowA: true,
  },
  // A todo store in class fields: one todo to start, an empty history, and a listener that renders again.
  {
    name: 'list-fields',
    file: fixture('list-fields'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Two adds (tea, eggs), then tea done and milk done and undone: five history lines.
  {
    name: 'list-fields-add',
    file: fixture('list-fields'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,76 32,48 32,48',
    flowA: true,
  },
  // Two adds, milk done, a clear (tea and eggs left, history cleared), then tea removed.
  {
    name: 'list-fields-remove',
    file: fixture('list-fields'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,48 84,20 84,48',
    flowA: true,
  },
  // Buttons: row 1 hit, quiet, bump, reset; row 2 flip, far, later, and a component given the object as a prop.
  {
    name: 'module-state',
    file: fixture('module-state'),
    screen: PORTRAIT,
    flowA: true,
  },
  // quiet twice sets the `let` and renders nothing, so the screen is as it started.
  {
    name: 'module-state-quiet',
    file: fixture('module-state'),
    screen: PORTRAIT,
    taps: '84,20 84,20',
    sameAs: 'module-state',
    flowA: true,
  },
  // Then hit: 3 hits, and the mount effect's 7 shows.
  {
    name: 'module-state-hit',
    file: fixture('module-state'),
    screen: PORTRAIT,
    taps: '84,20 84,20 32,20',
    flowA: true,
  },
  // bump twice, the component's bump, then flip through a helper: the counter at 9, armed.
  {
    name: 'module-state-bump',
    file: fixture('module-state'),
    screen: PORTRAIT,
    taps: '136,20 136,20 188,48 32,48',
    flowA: true,
  },
  // bump, reset through the arrow function, flip twice: the counter back at 0, safe.
  {
    name: 'module-state-reset',
    file: fixture('module-state'),
    screen: PORTRAIT,
    taps: '136,20 188,20 32,48 32,48',
    flowA: true,
  },
  // far twice sets the other file's `let` and object; later sets a `let` from a timer.
  {
    name: 'module-state-far',
    file: fixture('module-state'),
    screen: PORTRAIT,
    taps: '84,48 84,48 136,48 ~250',
    flowA: true,
  },
  // Setters that read their value twice. Buttons: flip, add, next, for an object and then a class instance.
  {
    name: 'setter-arguments',
    file: fixture('setter-arguments'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The object flipped on, then the instance: each setter sees true both times, so last is 1.
  {
    name: 'setter-arguments-flip',
    file: fixture('setter-arguments'),
    screen: PORTRAIT,
    taps: '32,20 32,48',
    flowA: true,
  },
  // 2 added twice to the object and once to the instance: last is twice the total.
  {
    name: 'setter-arguments-add',
    file: fixture('setter-arguments'),
    screen: PORTRAIT,
    taps: '84,20 84,20 84,48',
    flowA: true,
  },
  // The total set from a method that counts its calls: one step a press.
  {
    name: 'setter-arguments-next',
    file: fixture('setter-arguments'),
    screen: PORTRAIT,
    taps: '136,20 136,48 136,48',
    flowA: true,
  },
  // States that start from a settings service's fields, getter and methods, as a prop, through a context and directly.
  {
    name: 'state-from-instance',
    file: fixture('state-from-instance'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The theme toggled in both, the service louder twice with the copies left at what they started as, a room added.
  {
    name: 'state-from-instance-changed',
    file: fixture('state-from-instance'),
    screen: PORTRAIT,
    taps: '32,20 84,20 84,20 32,132',
    flowA: true,
  },
  // Then each copied from the service again.
  {
    name: 'state-from-instance-copied',
    file: fixture('state-from-instance'),
    screen: PORTRAIT,
    taps: '32,20 84,20 84,20 32,132 136,20',
    flowA: true,
  },
  // A picked id, an error, a user and a class field that start as null, read every way while null.
  {
    name: 'null-states',
    file: fixture('null-states'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Each set: picked 2, an error, Ann logged in and a year older, and the field stored once.
  {
    name: 'null-states-set',
    file: fixture('null-states'),
    screen: PORTRAIT,
    taps: '84,20 188,20 32,48 84,48 188,48',
    flowA: true,
  },
  // Picked 0, which is not null; the error set and cleared, a login and a logout, and the field stored twice.
  {
    name: 'null-states-zero',
    file: fixture('null-states'),
    screen: PORTRAIT,
    taps: '32,20 188,20 188,20 32,48 136,48 188,48 188,48',
    flowA: true,
  },
  // Each cleared again: 2 unpicked, 0 picked and picked again, and Ann logged in, older and logged out.
  {
    name: 'null-states-cleared',
    file: fixture('null-states'),
    screen: PORTRAIT,
    taps: '84,20 136,20 32,20 32,20 32,48 84,48 136,48',
    sameAs: 'null-states',
    flowA: true,
  },
  // A reducer's state set to 4 and a picked 5 set by a child.
  {
    name: 'null-states-more',
    file: fixture('null-states'),
    screen: PORTRAIT,
    taps: '32,76 136,76',
    flowA: true,
  },
  // Then both cleared, by a dispatch and by the child.
  {
    name: 'null-states-more-cleared',
    file: fixture('null-states'),
    screen: PORTRAIT,
    taps: '32,76 136,76 84,76 188,76',
    sameAs: 'null-states',
    flowA: true,
  },
  // A number and an object that start as null, read each way from each place they reach, while null.
  {
    name: 'null-state-reads',
    file: fixture('null-state-reads'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Then set to 0 (and an object whose age is 0), which is not null.
  {
    name: 'null-state-reads-zero',
    file: fixture('null-state-reads'),
    screen: PORTRAIT,
    taps: '84,20',
    flowA: true,
  },
  // Then to 2.
  {
    name: 'null-state-reads-two',
    file: fixture('null-state-reads'),
    screen: PORTRAIT,
    taps: '84,20 136,20',
    flowA: true,
  },
  // Then back to null.
  {
    name: 'null-state-reads-cleared',
    file: fixture('null-state-reads'),
    screen: PORTRAIT,
    taps: '84,20 136,20 32,20',
    sameAs: 'null-state-reads',
    flowA: true,
  },
  // Enums from a file of their own: heating, a fan at 1, the field cooling, and each lookup by the mode.
  {name: 'enums', file: fixture('enums'), screen: PORTRAIT, flowA: true},
  // The field's next, which renders nothing, then next mode: cooling, and the field off.
  {
    name: 'enums-next',
    file: fixture('enums'),
    screen: PORTRAIT,
    taps: '188,20 32,20',
    flowA: true,
  },
  // Off, the fan to 4 and the width saved: off, saved 40.
  {
    name: 'enums-off',
    file: fixture('enums'),
    screen: PORTRAIT,
    taps: '84,20 136,20 136,20 32,48',
    flowA: true,
  },
  // Round the modes to heating again, saved 160, the fan back to 1 and the field off and back to cooling.
  {
    name: 'enums-round',
    file: fixture('enums'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 32,48 136,20 136,20 136,20 188,20 188,20',
    flowA: true,
  },
  // Three screens picked by early returns, a `switch` and a table: home with its notice loud, the counter at 2,
  // settings, and home again after all three.
  {
    name: 'screens-return',
    file: fixture('screens-return'),
    screen: PORTRAIT,
    taps: '32,48 32,48',
    flowA: true,
  },
  {
    name: 'screens-return-counter',
    file: fixture('screens-return'),
    screen: PORTRAIT,
    taps: '84,20 32,48 32,48',
    flowA: true,
  },
  {
    name: 'screens-return-settings',
    file: fixture('screens-return'),
    screen: PORTRAIT,
    taps: '84,20 136,20',
    flowA: true,
  },
  {
    name: 'screens-return-home',
    file: fixture('screens-return'),
    screen: PORTRAIT,
    taps: '84,20 136,20 32,20',
    flowA: true,
  },
  {
    name: 'screens-switch',
    file: fixture('screens-switch'),
    screen: PORTRAIT,
    taps: '32,48 32,48',
    flowA: true,
  },
  {
    name: 'screens-switch-counter',
    file: fixture('screens-switch'),
    screen: PORTRAIT,
    taps: '84,20 32,48 32,48',
    sameAs: 'screens-return-counter',
    flowA: true,
  },
  {
    name: 'screens-switch-settings',
    file: fixture('screens-switch'),
    screen: PORTRAIT,
    taps: '84,20 136,20',
    sameAs: 'screens-return-settings',
    flowA: true,
  },
  {
    name: 'screens-switch-home',
    file: fixture('screens-switch'),
    screen: PORTRAIT,
    taps: '84,20 136,20 32,20',
    flowA: true,
  },
  {
    name: 'screens-table',
    file: fixture('screens-table'),
    screen: PORTRAIT,
    taps: '32,48 32,48',
    flowA: true,
  },
  {
    name: 'screens-table-counter',
    file: fixture('screens-table'),
    screen: PORTRAIT,
    taps: '84,20 32,48 32,48',
    flowA: true,
  },
  {
    name: 'screens-table-settings',
    file: fixture('screens-table'),
    screen: PORTRAIT,
    taps: '84,20 136,20',
    flowA: true,
  },
  {
    name: 'screens-table-home',
    file: fixture('screens-table'),
    screen: PORTRAIT,
    taps: '84,20 136,20 32,20',
    flowA: true,
  },
  // Back to a counter left at 1: a screen that is gone starts again, so it counts from 0.
  {
    name: 'screens-return-kept',
    file: fixture('screens-return'),
    screen: PORTRAIT,
    taps: '84,20 32,48 136,20 84,20',
    flowA: true,
  },
  // A panel open at load: its mount effects ran once, and its interval ticked twice, where it stops counting.
  {
    name: 'remount',
    file: fixture('remount'),
    screen: PORTRAIT,
    taps: '~250',
    flowA: true,
  },
  // Counted twice with its detail open and tapped: press 2, large, three marks, and the timeout fired.
  {
    name: 'remount-used',
    file: fixture('remount'),
    screen: PORTRAIT,
    taps: '32,48 32,48 84,48 136,48 32,132 ~350',
    flowA: true,
  },
  // Then closed: its cleanup ran, and nothing of it is left.
  {
    name: 'remount-closed',
    file: fixture('remount'),
    screen: PORTRAIT,
    taps: '32,48 32,48 84,48 136,48 32,132 32,20 ~500',
    flowA: true,
  },
  // And opened again: count 0, none, small, one mark, no detail, a new interval, and the old timeout never fires.
  {
    name: 'remount-again',
    file: fixture('remount'),
    screen: PORTRAIT,
    taps: '32,48 32,48 84,48 136,48 32,132 32,20 ~100 32,20 ~250',
    flowA: true,
  },
  // A detail closed and opened inside the panel starts again alone: taps 0, shown twice, the panel's count kept.
  {
    name: 'remount-detail',
    file: fixture('remount'),
    screen: PORTRAIT,
    taps: '32,48 84,48 32,132 32,132 84,48 84,48',
    flowA: true,
  },
  // Five large pages, each in a function of its own: the first page, counted once.
  {
    name: 'pages',
    file: fixture('pages'),
    screen: PORTRAIT,
    taps: '78,20',
    flowA: true,
  },
  // The third page, counted three times, with its note.
  {
    name: 'pages-third',
    file: fixture('pages'),
    screen: PORTRAIT,
    taps: '26,20 26,20 78,20 78,20 78,20',
    flowA: true,
  },
  // The popup over the second page, and a count both show.
  {
    name: 'pages-popup',
    file: fixture('pages'),
    screen: PORTRAIT,
    taps: '26,20 130,20 78,20 78,20',
    flowA: true,
  },
  // Every page shown in turn and the popup opened and closed leaves the first page as it was.
  {
    name: 'pages-around',
    file: fixture('pages'),
    screen: PORTRAIT,
    taps: '26,20 26,20 26,20 26,20 26,20 130,20 78,20 130,20',
    sameAs: 'pages',
    flowA: true,
  },
  // A picker between two screens, with a frame's children under it.
  {
    name: 'remount-picks',
    file: fixture('remount-picks'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Kept once, slid, and tapped in the frame: kept 1, moves 1 with the box across, taps 1.
  {
    name: 'remount-picks-used',
    file: fixture('remount-picks'),
    screen: PORTRAIT,
    taps: '32,48 32,76 32,104 ~300',
    flowA: true,
  },
  // Swapped to the wide screen and halved, then back: the picker keeps its count, and the slider starts again.
  {
    name: 'remount-picks-swapped',
    file: fixture('remount-picks'),
    screen: PORTRAIT,
    taps: '32,48 32,76 ~300 84,20 32,76 84,20',
    flowA: true,
  },
  // The wide screen halved, left and come back to: it starts from half the screen's width again.
  {
    name: 'remount-picks-sized',
    file: fixture('remount-picks'),
    screen: PORTRAIT,
    taps: '84,20 32,76 32,76 84,20 84,20',
    flowA: true,
  },
  // The picker off and on again: its own count starts again too.
  {
    name: 'remount-picks-off',
    file: fixture('remount-picks'),
    screen: PORTRAIT,
    taps: '32,48 32,76 ~300 32,20 32,20',
    flowA: true,
  },
  // The frame closed and opened: the children it was given start again.
  {
    name: 'remount-picks-frame',
    file: fixture('remount-picks'),
    screen: PORTRAIT,
    taps: '32,104 32,104 136,20 136,20',
    flowA: true,
  },
  // A part its panel's mount effect closes in the update that built both: its effect ran, then its cleanup.
  {
    name: 'remount-late',
    file: fixture('remount-late'),
    screen: PORTRAIT,
    taps: '32,20 ~300',
    flowA: true,
  },
  // The same with nothing cleared: the interval the part started late is stopped, so no ticks.
  {
    name: 'remount-late-timer',
    file: fixture('remount-late-timer'),
    screen: PORTRAIT,
    taps: '32,20 ~300',
  },
  // The part shown again after that slides and ticks, to the 3 it counts to.
  {
    name: 'remount-late-timer-again',
    file: fixture('remount-late-timer'),
    screen: PORTRAIT,
    taps: '32,20 ~300 32,48 ~500',
  },
  // Plain consts worked out from state, read in text, a style, an `&&`, a handler, an effect and a child.
  {
    name: 'render-constants',
    file: fixture('render-constants'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Three presses and a save: doubled 6, low, saved 6, and the child's triple 9 in yellow.
  {
    name: 'render-constants-odd',
    file: fixture('render-constants'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 84,20',
    flowA: true,
  },
  // Then one more: doubled 8, high on a wide red bar, big, saved still 6, peak 8 from the effect, triple 12.
  {
    name: 'render-constants-big',
    file: fixture('render-constants'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 84,20 32,20',
    flowA: true,
  },
  // An event bus with async handlers: theme, then the service's count of changes and the bus's count of sends.
  {name: 'async', file: fixture('async'), screen: PORTRAIT, flowA: true},
  // Two theme changes and one more: dark, 3 changes, 3 sent.
  {
    name: 'async-theme',
    file: fixture('async'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20',
    flowA: true,
  },
  // Awaited publishes add 2 and 20 twice; one not awaited adds 200; a void toggle reads sent before it sends.
  {
    name: 'async-count',
    file: fixture('async'),
    screen: PORTRAIT,
    taps: '32,48 32,48 84,48 136,48 136,48',
    flowA: true,
  },
  {
    name: 'context-dark',
    file: fixture('context'),
    screen: PORTRAIT,
    taps: '32,20',
  },
  // Both provided bumps count to 2; the default one stays at 0.
  {
    name: 'context-count',
    file: fixture('context'),
    screen: PORTRAIT,
    taps: '84,20 136,20 188,20',
  },
  // Palettes and style sheets picked by state: dark first, then light.
  {name: 'themes', file: fixture('themes'), screen: PORTRAIT, flowA: true},
  {
    name: 'themes-light',
    file: fixture('themes'),
    screen: PORTRAIT,
    taps: '50,26',
    flowA: true,
  },
  // Light with the switch on, and back to dark.
  {
    name: 'themes-back',
    file: fixture('themes'),
    screen: PORTRAIT,
    taps: '50,26 30,190 50,26',
    flowA: true,
  },
  // Style array entries a condition switches on: the second row selected.
  {
    name: 'style-entries',
    file: fixture('style-entries'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The fourth row picked, and the button held down.
  {
    name: 'style-entries-pressed',
    file: fixture('style-entries'),
    screen: PORTRAIT,
    taps: '120,160 120,208_',
    flowA: true,
  },
  // One press sent, then the button disabled, where a press sends nothing.
  {
    name: 'style-entries-disabled',
    file: fixture('style-entries'),
    screen: PORTRAIT,
    taps: '120,208 120,260 120,208',
    flowA: true,
  },
  // String calls on a name: its length, trims, case, searches and the numbers it reads as.
  {
    name: 'string-calls',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The name with spaces around a number and a unit, then read in the handler: parseInt and parseFloat stop at it.
  {
    name: 'string-calls-unit',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    taps: '64,94 176,94',
    flowA: true,
  },
  // A number with an exponent and spaces around it, which all three read.
  {
    name: 'string-calls-exponent',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    taps: '64,94 64,94 176,94',
    flowA: true,
  },
  // A 0x number, which only Number reads.
  {
    name: 'string-calls-hex',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    taps: '64,94 64,94 64,94 176,94',
    flowA: true,
  },
  // Capitals and small letters with spaces around them, none of it a number.
  {
    name: 'string-calls-case',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    taps: '64,94 64,94 64,94 64,94 176,94',
    flowA: true,
  },
  // A space the handler trims away, then "12.x1": not a number, and a sixth character is refused.
  {
    name: 'string-calls-typed',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,275 72,275 120,275 168,275 216,275 72,275 120,275',
    settle: 750,
    flowA: true,
  },
  // "12.2" typed, read as a number.
  {
    name: 'string-calls-amount',
    file: fixture('string-calls'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,275 72,275 120,275 168,275 120,275',
    settle: 750,
    flowA: true,
  },
  // List calls that give one value, on a cart of three items with the second picked.
  {
    name: 'list-calls',
    file: fixture('list-calls'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The picked item marked done, so every item is, then the handler's own calls.
  {
    name: 'list-calls-all',
    file: fixture('list-calls'),
    screen: PORTRAIT,
    taps: '92,27 204,27',
    flowA: true,
  },
  // An id no item has: find gives nothing and findIndex -1, in render and in the handler.
  {
    name: 'list-calls-none',
    file: fixture('list-calls'),
    screen: PORTRAIT,
    taps: '36,27 36,27 204,27',
    flowA: true,
  },
  // The picked item dropped, then the first one picked and dropped too.
  {
    name: 'list-calls-dropped',
    file: fixture('list-calls'),
    screen: PORTRAIT,
    taps: '148,27 204,27 36,27 36,27 36,27 148,27',
    flowA: true,
  },
  // Buttons: count, add a row, and a disabled one; a picture with text over it; a section of state rows and a fixed one.
  {name: 'wrappers', file: fixture('wrappers'), screen: PORTRAIT, listCap: 6},
  // count twice, add two rows, then the disabled button, which leaves the count at 2.
  {
    name: 'wrappers-taps',
    file: fixture('wrappers'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '33,20 33,20 84,20 84,20 127,20',
  },
  // Buttons: row 1 add, drop, limit, best; row 2 a tally of 2s, a tally of 5s.
  {
    name: 'value-loops',
    file: fixture('value-loops'),
    screen: PORTRAIT,
    listCap: 6,
  },
  // Three rows added after the top id, 4:4 5:9 6:3; the evens line breaks after two.
  {
    name: 'value-loops-add',
    file: fixture('value-loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,20 32,20 32,20',
  },
  // Two rows added, then the limit stepped to 8: only 5:9 is over it.
  {
    name: 'value-loops-limit',
    file: fixture('value-loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,20 32,20 136,20 136,20',
  },
  // The biggest value, 6, then the first id over 3, 2.
  {
    name: 'value-loops-best',
    file: fixture('value-loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '188,20',
  },
  // Every row dropped: each memo's loop runs no times.
  {
    name: 'value-loops-drop',
    file: fixture('value-loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '84,20 84,20 84,20',
  },
  // Each tally counts its own taps, up to 4: three 2s, then one 5.
  {
    name: 'value-loops-tally',
    file: fixture('value-loops'),
    screen: PORTRAIT,
    listCap: 6,
    taps: '32,48 32,48 32,48 84,48',
  },
  // Buttons: next, read. The mount effect flips the probe's false to on, and the timer adds 10 to the ticks.
  {
    name: 'native-calls',
    file: fixture('native-calls'),
    screen: PORTRAIT,
    flowA: true,
    mocks: true,
  },
  // Three nexts: total 1+2+3, half of 3, odd. Then read: on flips off, and kept is the stored 1.5 * 3.
  {
    name: 'native-calls-taps',
    file: fixture('native-calls'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 84,20',
    flowA: true,
    mocks: true,
  },
  // Buttons: start, show, add, read. Nothing is posted yet but idle, which nothing subscribes to.
  {
    name: 'native-events',
    file: fixture('native-events'),
    screen: PORTRAIT,
    listCap: 4,
    flowA: true,
    mocks: true,
  },
  // Four starts: the App hears each (last 4, half 2, even, 4 posts refused from inside start). The child hears the
  // two while shown (+1 each), and its inner part the first, which closes it (+100). Each row adds 10 times its value
  // while the list holds it: 10, 111, 31, 30. read shows 182.
  {
    name: 'native-events-taps',
    file: fixture('native-events'),
    screen: PORTRAIT,
    listCap: 4,
    taps: '32,20 84,20 32,20 136,20 32,20 84,20 32,20 188,20',
    flowA: true,
    mocks: true,
  },
  // Buttons: greet, shift, tell. Nothing has been greeted or heard yet, and the stamp is past an Int's range.
  {
    name: 'native-strings',
    file: fixture('native-strings'),
    screen: PORTRAIT,
    flowA: true,
    mocks: true,
  },
  // Two greets: "hi bob 1", and the length of "hi hi bob 1". A shift adds 3000 to the stamp. tell posts named next
  // frame, with "probe-2" and 5000000002.
  {
    name: 'native-strings-taps',
    file: fixture('native-strings'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,20 136,20',
    flowA: true,
    mocks: true,
  },
  // Buttons: move, swap, fix, tell. Nothing has moved, been fixed or been heard yet.
  {
    name: 'native-records',
    file: fixture('native-records'),
    screen: PORTRAIT,
    flowA: true,
    mocks: true,
  },
  // Two moves: 6,12. A swap moves 12,6 by 1: 13,8. fix(13): "fix-13" #13 at 6000000013, odd, at 6.5 and -3.25. tell
  // posts located next frame, with fix(8) and the point 8,16.
  {
    name: 'native-records-taps',
    file: fixture('native-records'),
    screen: PORTRAIT,
    taps: '32,20 32,20 84,20 136,20 188,20',
    flowA: true,
    mocks: true,
  },
  // The probe is there and the radio isn't, in every pass: the radio's page is left out and its event never comes.
  {
    name: 'native-optional',
    file: fixture('native-optional'),
    screen: PORTRAIT,
    flowA: true,
    mocks: true,
  },
  // Two adds through the probe: total 10. The radio's add is skipped.
  {
    name: 'native-optional-taps',
    file: fixture('native-optional'),
    screen: PORTRAIT,
    taps: '32,20 32,20',
    flowA: true,
    mocks: true,
  },
  // Saved data, with nothing stored yet: every field is its default.
  {
    name: 'saved-data',
    file: fixture('saved-data'),
    screen: PORTRAIT,
    flowA: true,
    mocks: true,
  },
  // Buttons: dim, warm, name, unit, clear. Each field is written, twice for the temperature.
  {
    name: 'saved-data-writes',
    file: fixture('saved-data'),
    screen: PORTRAIT,
    taps: '28,20 72,20 72,20 116,20 160,20',
    flowA: true,
    mocks: true,
  },
  // The same writes, then a restart: the fields load what was stored, and the states start from them.
  {
    name: 'saved-data-restart',
    file: fixture('saved-data'),
    screen: PORTRAIT,
    taps: '28,20 72,20 72,20 116,20 160,20 !restart',
    flowA: true,
  },
  // Written, cleared, then restarted: nothing is stored, so every field is its default again.
  {
    name: 'saved-data-cleared',
    file: fixture('saved-data'),
    screen: PORTRAIT,
    taps: '28,20 72,20 116,20 160,20 204,20 !restart',
    sameAs: 'saved-data',
    flowA: true,
  },
  // A firmware without the storage module: the app loads, and a write changes the field until the restart.
  {
    name: 'saved-data-no-storage',
    file: fixture('saved-data'),
    screen: PORTRAIT,
    taps: '28,20 72,20 116,20 160,20 !restart',
    sameAs: 'saved-data',
    noStorage: true,
    flowA: true,
  },
  // Buttons: next, start, from the probe-device package. Nothing is done yet, and no pass has the radio.
  {
    name: 'native-package',
    file: fixture('native-package'),
    screen: PORTRAIT,
    flowA: true,
    mocks: true,
  },
  // Three nexts: total 1+2+3. start posts done next frame with 6 and half of it.
  {
    name: 'native-package-taps',
    file: fixture('native-package'),
    screen: PORTRAIT,
    taps: '32,20 32,20 32,20 84,20',
    flowA: true,
    mocks: true,
  },
  // Buttons: row 1 fade, spring, sequence, counted loop, stop; row 2 join, wait, stagger, decay, sleep; row 3 a
  // sequence that ends on a delay, an endless chain, an empty sequence, a join stopped at once, a looped sequence.
  {name: 'animations', file: fixture('animations'), screen: PORTRAIT},
  {
    name: 'anim-fade',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '28,23',
    settle: 200,
  },
  // The second fade cancels the first, whose completion runs as not finished; the third starts from the second's.
  {
    name: 'anim-fade-again',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '28,23 28,23',
    settle: 600,
  },
  {
    name: 'anim-spring',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '74,23',
    settle: 150,
  },
  {
    name: 'anim-seq',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '120,23',
    settle: 250,
  },
  {
    name: 'anim-seq-done',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '120,23',
    settle: 700,
  },
  {
    name: 'anim-loop',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '166,23',
    settle: 220,
  },
  {
    name: 'anim-loop-done',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '166,23',
    settle: 600,
  },
  // A fade and a sequence, both stopped mid-way.
  {
    name: 'anim-stop',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '28,23 120,23 212,23',
    settle: 600,
  },
  {
    name: 'anim-join',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '28,59',
    settle: 500,
  },
  {
    name: 'anim-join-done',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '28,59',
    settle: 900,
  },
  // The wait's timing, then the stagger cuts it: its completion runs as not finished, so says nothing.
  {
    name: 'anim-wait',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '74,59',
    settle: 300,
  },
  {
    name: 'anim-wait-done',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '74,59',
    settle: 600,
  },
  {
    name: 'anim-stagger',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '120,59',
    settle: 150,
  },
  {
    name: 'anim-decay',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '166,59',
    settle: 200,
  },
  {
    name: 'anim-sleep',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '212,59',
    settle: 400,
  },
  {
    name: 'anim-held',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '28,95',
    settle: 500,
  },
  // The endless chain, an empty sequence's completion at once, and a join stopped as it starts.
  {
    name: 'anim-ever',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '74,95 120,95 166,95',
    settle: 400,
  },
  {
    name: 'anim-twice',
    file: fixture('animations'),
    screen: PORTRAIT,
    taps: '212,95',
    settle: 420,
  },
  // Buttons: a parallel, a timing that cuts it, a stagger, a timing that cuts it, a parallel beside a longer delay;
  // row 2 a parallel with no completion.
  // The parallel mid-way, its completion still to run. Flow A starts a tick later, so only frames at rest match it.
  {
    name: 'anim-group',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '28,23',
    settle: 300,
  },
  {
    name: 'anim-group-done',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '28,23',
    settle: 600,
    flowA: true,
  },
  // Cutting the parallel's fade stops its slide too.
  {
    name: 'anim-group-cut',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '28,23 74,23',
    settle: 600,
  },
  // The same without a completion.
  {
    name: 'anim-group-bare-cut',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '28,59 74,23',
    settle: 600,
  },
  {
    name: 'anim-group-stagger',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '120,23',
    settle: 600,
    flowA: true,
  },
  // Cutting the stagger's first animation lets the other two run on.
  {
    name: 'anim-group-poke',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '120,23 166,23',
    settle: 600,
    flowA: true,
  },
  // Both timings done, the delay beside them still running; then its completion.
  {
    name: 'anim-group-wait',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '212,23',
    settle: 250,
    flowA: true,
  },
  {
    name: 'anim-group-wait-done',
    file: fixture('animation-groups'),
    screen: PORTRAIT,
    taps: '212,23',
    settle: 600,
    flowA: true,
  },
  // Buttons: a stagger of a two-step sequence and a timing, a timing that cuts the sequence's first step, the stagger
  // with no completion, two sequences side by side, a sequence that ends on a delay.
  {
    name: 'anim-nested',
    file: fixture('animation-nested-sequences'),
    screen: PORTRAIT,
    taps: '28,23',
    settle: 700,
    flowA: true,
  },
  // Cutting the sequence's first step: its second never starts, and the stagger's timing runs on.
  {
    name: 'anim-nested-poke',
    file: fixture('animation-nested-sequences'),
    screen: PORTRAIT,
    taps: '28,23 74,23',
    settle: 700,
    flowA: true,
  },
  // Started again mid-way: the run before is stopped, and this one runs to its end.
  {
    name: 'anim-nested-again',
    file: fixture('animation-nested-sequences'),
    screen: PORTRAIT,
    taps: '28,23 28,23 28,23',
    settle: 700,
    flowA: true,
  },
  // The same without a completion.
  {
    name: 'anim-nested-bare-poke',
    file: fixture('animation-nested-sequences'),
    screen: PORTRAIT,
    taps: '120,23 74,23',
    settle: 700,
    flowA: true,
  },
  // The other sequence runs both its steps.
  {
    name: 'anim-nested-two-poke',
    file: fixture('animation-nested-sequences'),
    screen: PORTRAIT,
    taps: '166,23 74,23',
    settle: 700,
    flowA: true,
  },
  // A spring, then a timing of the same value, then a delay the completion waits on.
  {
    name: 'anim-nested-wait-done',
    file: fixture('animation-nested-sequences'),
    screen: PORTRAIT,
    taps: '212,23',
    settle: 3000,
    flowA: true,
  },
  {name: 'interpolate', file: fixture('interpolate'), screen: PORTRAIT},
  {
    name: 'interpolate-spin',
    file: fixture('interpolate'),
    screen: PORTRAIT,
    settle: 250,
  },
  // A press of each <TouchableOpacity>, the frame taken while the second fades back.
  {
    name: 'interpolate-press',
    file: fixture('interpolate'),
    screen: PORTRAIT,
    taps: '80,174 80,218',
    settle: 60,
  },
  {
    name: 'interpolate-pressed',
    file: fixture('interpolate'),
    screen: PORTRAIT,
    taps: '80,174 80,174',
    settle: 500,
  },
  {
    name: 'transform',
    file: fixture('transform'),
    screen: PORTRAIT,
    flowA: true,
  },
  // Turn twice, with the slide run to its end, then the size.
  {
    name: 'transform-turned',
    file: fixture('transform'),
    screen: PORTRAIT,
    taps: '52,248 52,248 160,248',
    flowA: true,
  },
  {name: 'drag', file: fixture('drag'), screen: PORTRAIT},
  // A tap on the knob: a grant and a release with no travel.
  {name: 'drag-tap', file: fixture('drag'), screen: PORTRAIT, taps: '50,86'},
  // The knob dragged right, then back from where it landed.
  {
    name: 'drag-knob',
    file: fixture('drag'),
    screen: PORTRAIT,
    taps: '50,86>130,96 130,86>70,80',
  },
  // The pad, claimed once the finger is past its slop, so its travel starts from there.
  {
    name: 'drag-pad',
    file: fixture('drag'),
    screen: PORTRAIT,
    taps: '40,154>200,150',
  },
  // The second row dragged, then the third: each move names its own row.
  {
    name: 'drag-rows',
    file: fixture('drag-rows'),
    screen: PORTRAIT,
    taps: '60,74>120,84 60,120>90,120',
  },
  {name: 'svg', file: fixture('svg'), screen: PORTRAIT},
  // The arc twice, then the toggle (a wider stroke and the gradient) and the mode (a stop's and a stroke's color).
  {
    name: 'svg-state',
    file: fixture('svg'),
    screen: PORTRAIT,
    taps: '50,120 50,120 33,195 91,195',
  },
  // updateVector three times with a hint in ints, then twice with one in floats.
  {
    name: 'svg-update',
    file: fixture('svg'),
    screen: PORTRAIT,
    taps: '149,195 149,195 149,195 207,195 207,195',
  },
  // Two rows added, then the toggle redraws every row. Four rows keep the drawings within the host's vector nodes.
  {
    name: 'svg-rows',
    file: fixture('svg-rows'),
    screen: PORTRAIT,
    listCap: 4,
    taps: '33,23 33,23 91,23',
  },
  // A drawing in a list part way through a scroll: built once, then replayed as it moves.
  {
    name: 'svg-scroll',
    file: fixture('svg-scroll'),
    screen: PORTRAIT,
    taps: '% 120,150>120,125/20',
    settle: 32,
    vectorBuilds: 1,
    vectorReplays: 15,
    flowA: true,
  },
  // A drawing on a page part way through its slide.
  {
    name: 'svg-slide',
    file: fixture('svg-scroll'),
    screen: PORTRAIT,
    taps: '% 200,250>120,250/20',
    settle: 64,
    vectorBuilds: 1,
    vectorReplays: 15,
    flowA: true,
  },
  // The app's own keyboard, brought up by focusing the input.
  {
    name: 'keyboard',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30',
  },
  // Part way through the slide in. Each frame repaints the strip in view.
  {
    name: 'keyboard-slide-in',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '# 120,30',
    settle: 64,
    damage: 88000,
    flowA: true,
  },
  // "a", then done: part way through the slide out.
  {
    name: 'keyboard-slide-out',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,245 # 120,305',
    settle: 64,
    damage: 95000,
    flowA: true,
  },
  // The shift layer: the space bar is the same on both layers, and is left alone. The whole strip is 21,600 pixels.
  {
    name: 'keyboard-layer-switch',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30 ~250 # 24,275',
    settle: 64,
    damage: 17000,
    flowA: true,
  },
  // An input the keyboard would cover: part way in, the scene has shifted part of the way.
  {
    name: 'keyboard-slide-shift',
    file: fixture('keyboard-slide'),
    screen: PORTRAIT,
    taps: '120,246',
    settle: 64,
    flowA: true,
  },
  // And typed in once it is up.
  {
    name: 'keyboard-slide-shifted',
    file: fixture('keyboard-slide'),
    screen: PORTRAIT,
    taps: '120,246 ~250 30,215',
    flowA: true,
  },
  // No slide: the key tapped straight after the input types.
  {
    name: 'keyboard-no-slide',
    file: fixture('keyboard-no-slide'),
    screen: PORTRAIT,
    taps: '120,30 30,215',
    flowA: true,
  },
  // "ab", the shift layer (its key lit), "C", a backspace, "E" and a space.
  {
    name: 'keyboard-typed',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,245 72,245 24,275 120,245 216,275 216,245 120,275',
  },
  // "a" typed and let go, then a finger held on "b": that key alone draws pressed.
  {
    name: 'keyboard-pressed',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,245 72,245_',
    flowA: true,
  },
  // A finger held on "a": typed once, then four repeats.
  {
    name: 'keyboard-repeat',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,245_',
    settle: 950,
    flowA: true,
  },
  // A one-shot shift, "A", and the first layer again for "b".
  {
    name: 'keyboard-one-shot',
    file: fixture('keyboard-one-shot'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,275 24,245 72,245',
    flowA: true,
  },
  // Then done, which puts the keyboard away.
  {
    name: 'keyboard-done',
    file: fixture('keyboard'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,245 72,245 120,305',
  },
  // "abcde", a tap between "b" and "c", "e", left twice, "d", right and a backspace: "adecde", the cursor after "ad".
  // The settle time ends the scenario while the cursor shows.
  {
    name: 'keyboard-cursor',
    file: fixture('keyboard-cursor'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,245 72,245 120,245 168,245 216,245 40,30 216,245 24,275 24,275 168,245 72,275 216,275',
    settle: 750,
    flowA: true,
  },
  // "ab" typed, the handler locked, then two more keys it does not take up. A press outside takes the focus, so
  // the input is tapped again first.
  {
    name: 'input-value-refused',
    file: fixture('input-value'),
    screen: PORTRAIT,
    taps: '120,30 ~250 60,275 180,275 60,76 120,30 ~250 60,275 180,275',
    settle: 750,
    flowA: true,
  },
  // "ab" typed, the value cleared from code, then a "b".
  {
    name: 'input-value-cleared',
    file: fixture('input-value'),
    screen: PORTRAIT,
    taps: '120,30 ~250 60,275 180,275 180,76 120,30 ~250 180,275',
    settle: 750,
    flowA: true,
  },
  // An "a" typed after the starting text, which the update that follows does not put back.
  {
    name: 'input-value-default',
    file: fixture('input-value'),
    screen: PORTRAIT,
    taps: '120,122 ~250 60,275 60,76',
    settle: 750,
    flowA: true,
  },
  {
    name: 'keyboard-look',
    file: fixture('keyboard-look'),
    screen: PORTRAIT,
    taps: '120,30',
  },
  // Keys with their own colors, and icons in place of labels. "qt", then a backspace: "q".
  {
    name: 'keyboard-key-look',
    file: fixture('keyboard-key-look'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,235 216,235 216,269',
    flowA: true,
  },
  // Its shift key, an icon, lit on the layer it switches to: "qA".
  {
    name: 'keyboard-key-look-shift',
    file: fixture('keyboard-key-look'),
    screen: PORTRAIT,
    taps: '120,30 ~250 24,235 24,269 72,269',
    flowA: true,
  },
  // The second input brings up the engine's number pad: "120".
  {
    name: 'keyboard-layouts-numeric',
    file: fixture('keyboard-layouts'),
    screen: PORTRAIT,
    taps: '120,76 ~250 30,215 90,215 90,305',
    flowA: true,
  },
  // Then the third, whose named layout is two rows: the strip shrinks. "c", its second layer, "E".
  {
    name: 'keyboard-layouts-named',
    file: fixture('keyboard-layouts'),
    screen: PORTRAIT,
    taps: '120,76 ~250 30,215 90,215 90,305 120,122 90,275 228,275 162,275',
    flowA: true,
  },
  // Then the first, which names no layout: the app's default one. "yz".
  {
    name: 'keyboard-layouts-default',
    file: fixture('keyboard-layouts'),
    screen: PORTRAIT,
    taps: '120,76 ~250 30,215 90,215 90,305 120,122 90,275 228,275 162,275 120,30 180,245 60,275',
    flowA: true,
  },
  // The built-in keyboard for an input with no return key type: the done key reads "OK".
  {
    name: 'keyboard-return-key-own',
    file: fixture('keyboard-return-key'),
    screen: PORTRAIT,
    taps: '120,30 ~250',
    flowA: true,
  },
  // Then the second input: the key reads "next". It takes three of "qwer".
  {
    name: 'keyboard-return-key-next',
    file: fixture('keyboard-return-key'),
    screen: PORTRAIT,
    taps: '120,30 ~250 120,76 12,218 36,218 60,218 84,218',
    flowA: true,
  },
  // Then the third: the key reads "search".
  {
    name: 'keyboard-return-key-search',
    file: fixture('keyboard-return-key'),
    screen: PORTRAIT,
    taps: '120,30 ~250 120,76 12,218 36,218 60,218 84,218 120,122',
    flowA: true,
  },
  // A multiline input: "qwe rty uio pqw" wraps, the done key adds a line break, then "er". The input has grown to
  // three lines and the done key shows a return arrow.
  {
    name: 'keyboard-multiline-break',
    file: fixture('keyboard-multiline'),
    screen: PORTRAIT,
    taps: '60,24 ~250 12,218 36,218 60,218 120,305 84,218 108,218 132,218 120,305 156,218 180,218 204,218 120,305 228,218 12,218 36,218 216,305 60,218 84,218',
    settle: 250,
    flowA: true,
  },
  // Then three backspaces, back across the line break, and "t": two lines again.
  {
    name: 'keyboard-multiline-joined',
    file: fixture('keyboard-multiline'),
    screen: PORTRAIT,
    taps: '60,24 ~250 12,218 36,218 60,218 120,305 84,218 108,218 132,218 120,305 156,218 180,218 204,218 120,305 228,218 12,218 36,218 216,305 60,218 84,218 222,276 222,276 222,276 108,218',
    settle: 250,
    flowA: true,
  },
  // The input two lines tall: "q", "w", "e" and "r" on a line each. It shows the last two, its bar at the bottom.
  {
    name: 'keyboard-multiline-scroll',
    file: fixture('keyboard-multiline'),
    screen: PORTRAIT,
    taps: '60,72 ~250 12,218 216,305 36,218 216,305 60,218 216,305 84,218',
    settle: 250,
    flowA: true,
  },
  // Then a finger dragged down it: the lines above come back into sight.
  {
    name: 'keyboard-multiline-dragged',
    file: fixture('keyboard-multiline'),
    screen: PORTRAIT,
    taps: '60,72 ~250 12,218 216,305 36,218 216,305 60,218 216,305 84,218 60,60>60,88',
    settle: 250,
    flowA: true,
  },
  // One package with named panels, at each of them.
  {
    name: 'responsive-panels-portrait',
    file: fixture('responsive'),
    screen: PORTRAIT,
    panels: [
      [240, 320],
      [320, 240],
    ],
  },
  {
    name: 'responsive-panels-landscape',
    file: fixture('responsive'),
    screen: [320, 240],
    panels: [
      [240, 320],
      [320, 240],
    ],
  },
  {name: 'dial', file: fixture('dial'), screen: PORTRAIT},
  // A tap on the first dial's track, then one on each end of the range's.
  {
    name: 'dial-taps',
    file: fixture('dial'),
    screen: PORTRAIT,
    taps: '14,62 226,62',
  },
  // Stacked dials whose clear tracks leave the ones under them showing.
  {
    name: 'dial-clear-track',
    file: fixture('dial-clear-track'),
    screen: PORTRAIT,
    flowA: true,
  },
  {name: 'modal', file: fixture('modal'), screen: PORTRAIT},
  // The default dim, then the modal whose backdrop is transparent.
  {
    name: 'modal-backdrop',
    file: fixture('modal-backdrop'),
    screen: PORTRAIT,
    flowA: true,
  },
  {
    name: 'modal-backdrop-none',
    file: fixture('modal-backdrop'),
    screen: PORTRAIT,
    taps: '120,160',
    flowA: true,
  },
  {
    name: 'modal-open',
    file: fixture('modal'),
    screen: PORTRAIT,
    taps: '120,32',
  },
  {
    name: 'modal-closed',
    file: fixture('modal'),
    screen: PORTRAIT,
    taps: '120,32 120,175',
  },
  // Buttons: reset, note (cancelable), child; then a row per item. Each raises an alert.
  {name: 'alert', file: fixture('alert'), screen: PORTRAIT, flowA: true},
  // reset opens its alert
  {
    name: 'alert-open',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '40,32',
    flowA: true,
  },
  // then Reset, which closes it and zeroes the count
  {
    name: 'alert-reset',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '40,32 187,184',
    flowA: true,
  },
  // or Cancel, which closes it and is noted
  {
    name: 'alert-cancel',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '40,32 133,184',
    flowA: true,
  },
  // note, then a tap on its sheet, which leaves it up
  {
    name: 'alert-note',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '110,32 60,140',
    flowA: true,
  },
  // or a tap outside, which dismisses it
  {
    name: 'alert-dismissed',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '110,32 120,300',
    flowA: true,
  },
  // child, then Yes, which counts in the child and raises a second alert
  {
    name: 'alert-child-done',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '175,32 191,184',
    flowA: true,
  },
  // the second row, then Remove
  {
    name: 'alert-row-removed',
    file: fixture('alert'),
    screen: PORTRAIT,
    taps: '120,156 180,174',
    flowA: true,
  },
  // Chips wrapping, a row that wraps by state, and one wrapping in reverse.
  {name: 'wrap', file: fixture('wrap'), screen: PORTRAIT, flowA: true},
  // the first button, which stops the middle row wrapping
  {
    name: 'wrap-off',
    file: fixture('wrap'),
    screen: PORTRAIT,
    taps: '36,32',
    flowA: true,
  },
  // ask, whose alert's three buttons take a line each
  {
    name: 'wrap-alert',
    file: fixture('wrap'),
    screen: PORTRAIT,
    taps: '100,32',
    flowA: true,
  },
  // Text aligned each way, a centred paragraph and a Button's label.
  {
    name: 'text-align',
    file: fixture('text-align'),
    screen: PORTRAIT,
    flowA: true,
  },
  // move, which sends the last line to the right
  {
    name: 'text-align-moved',
    file: fixture('text-align'),
    screen: PORTRAIT,
    taps: '36,32',
    flowA: true,
  },
  // A spinner's angle moves with the clock, so two frames apart differ.
  {name: 'activity', file: fixture('activity'), screen: PORTRAIT},
  {
    name: 'activity-later',
    file: fixture('activity'),
    screen: PORTRAIT,
    settle: 180,
  },
  {
    name: 'activity-stopped',
    file: fixture('activity'),
    screen: PORTRAIT,
    taps: '120,80',
  },
  {name: 'scroll', file: fixture('scroll'), screen: PORTRAIT},
  {
    name: 'scroll-dragged',
    file: fixture('scroll'),
    screen: PORTRAIT,
    taps: '120,200>120,80',
    settle: 1000,
  },
  {
    name: 'scroll-pick',
    file: fixture('scroll'),
    screen: PORTRAIT,
    taps: '120,120',
  },
  // down, then read: the scroll moved the list, and the read shows where.
  {
    name: 'scroll-to-down',
    file: fixture('scroll-to'),
    screen: PORTRAIT,
    taps: '32,48 132,48',
    flowA: true,
  },
  // end: the offset clamps to the range, which the text shows.
  {
    name: 'scroll-to-end',
    file: fixture('scroll-to'),
    screen: PORTRAIT,
    taps: '82,48',
    flowA: true,
  },
  // end, then up twice: each scroll is worked out from a read.
  {
    name: 'scroll-to-up',
    file: fixture('scroll-to'),
    screen: PORTRAIT,
    taps: '82,48 182,48 182,48',
    flowA: true,
  },
  // The input, then "h": the keyboard is up and onFocus has run.
  {
    name: 'keyboard-dismiss-typing',
    file: fixture('keyboard-dismiss'),
    screen: PORTRAIT,
    taps: '120,30 ~250 140,247',
    flowA: true,
  },
  // then "i", whose onChangeText dismisses the keyboard: it hides, and onBlur runs.
  {
    name: 'keyboard-dismiss',
    file: fixture('keyboard-dismiss'),
    screen: PORTRAIT,
    taps: '120,30 ~250 140,247 177,217',
    flowA: true,
  },
  // The button that asks for the focus has it, with no ring until a key moves it.
  {name: 'focus-start', file: fixture('focus'), screen: PORTRAIT, flowA: true},
  // Next shows the ring, next moves to the switch, and a press flips it.
  {
    name: 'focus-switch',
    file: fixture('focus'),
    screen: PORTRAIT,
    taps: '!next !next !press',
    flowA: true,
  },
  // On the dial a press starts editing, three turns raise it, and a press leaves.
  {
    name: 'focus-dial',
    file: fixture('focus'),
    screen: PORTRAIT,
    taps: '!next !next !next !press !next !next !next !press',
    flowA: true,
  },
  // Still editing: the ring is drawn twice as wide, and a turn back lowers the dial.
  {
    name: 'focus-dial-editing',
    file: fixture('focus'),
    screen: PORTRAIT,
    taps: '!next !next !next !press !previous',
    flowA: true,
  },
  // Previous wraps to Drop, left is Back, whose press gives the focus to Save from code.
  {
    name: 'focus-call',
    file: fixture('focus'),
    screen: PORTRAIT,
    taps: '!next !previous !left !press',
    flowA: true,
  },
  // Drop draws no ring, and its press drops the focus: nothing has it, and Save's onBlur ran once.
  {
    name: 'focus-blur',
    file: fixture('focus'),
    screen: PORTRAIT,
    taps: '!next !previous !press',
    flowA: true,
  },
  // A touch takes the ring away and the focus with it.
  {
    name: 'focus-touched',
    file: fixture('focus'),
    screen: PORTRAIT,
    taps: '!next !next 200,300',
    flowA: true,
  },
  // A press runs forty focus() pairs in a loop: Right has the focus, and each handler ran at most once.
  {
    name: 'focus-loop',
    file: fixture('focus-loop'),
    screen: PORTRAIT,
    taps: '!next !press',
  },
  // A scrollTo fires onScroll: the text and the indicator follow, and the header hides.
  {
    name: 'scroll-events-jump',
    file: fixture('scroll-events'),
    screen: PORTRAIT,
    taps: '30,80',
    flowA: true,
  },
  // A drag fires it on every step. Each drag runs past the end, where both flows stop.
  {
    name: 'scroll-events-dragged',
    file: fixture('scroll-events'),
    screen: PORTRAIT,
    taps: '50,255>50,0',
    settle: 1000,
    flowA: true,
  },
  // The second list's handler is a useCallback.
  {
    name: 'scroll-events-strip',
    file: fixture('scroll-events'),
    screen: PORTRAIT,
    taps: '168,255>168,0',
    settle: 1000,
    flowA: true,
  },
  // A tap on the bar fills it to the tap, and reports the point on the bar and on the screen.
  {
    name: 'press-location',
    file: fixture('press-location'),
    screen: PORTRAIT,
    taps: '128,50',
    flowA: true,
  },
  // The pad is under a scrolled list and moved by a transform: the press goes in at one point and out at another.
  {
    name: 'press-location-pad',
    file: fixture('press-location'),
    screen: PORTRAIT,
    taps: '20,250>20,220/60 ~600 70,215>150,215',
    flowA: true,
  },
  // A press held on the pad reports where it is held.
  {
    name: 'press-location-held',
    file: fixture('press-location'),
    screen: PORTRAIT,
    taps: '100,240_ ~700',
    flowA: true,
  },
  // A Date's parts in the host's time zone, five and a half hours ahead: a fixed time, and the year at boot.
  {
    name: 'date-parts',
    file: fixture('date-parts'),
    screen: PORTRAIT,
    flowA: true,
  },
  // The clock read in a handler, and its minute shown.
  {
    name: 'date-parts-now',
    file: fixture('date-parts'),
    screen: PORTRAIT,
    taps: '42,28',
    flowA: true,
  },
  // 25 hours added twice: the weekday and the date move on.
  {
    name: 'date-parts-later',
    file: fixture('date-parts'),
    screen: PORTRAIT,
    taps: '118,28 118,28',
    flowA: true,
  },
  // A dice rolled five times, each roll from 1 to 6.
  {
    name: 'date-parts-rolls',
    file: fixture('date-parts'),
    screen: PORTRAIT,
    taps: '194,28 194,28 194,28 194,28 194,28',
    flowA: true,
  },
  {
    name: 'scroll-paging',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    flowA: true,
  },
  // A slow drag of under half a page goes back, and the rest is reported once.
  {
    name: 'scroll-paging-short',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    taps: '200,100>150,100/30',
    flowA: true,
  },
  // A slow drag past half a page settles on the next one.
  {
    name: 'scroll-paging-long',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    taps: '200,100>60,100/40',
    flowA: true,
  },
  // A flick as short as the short drag turns the page too.
  {
    name: 'scroll-paging-flick',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    taps: '200,100>150,100',
    sameAs: 'scroll-paging-long',
    flowA: true,
  },
  // Part way through the settle: both flows ease alike.
  {
    name: 'scroll-paging-easing',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    taps: '200,100>150,100',
    settle: 96,
    flowA: true,
  },
  // The last dot: an animated scrollTo eases two pages and reports its rest.
  {
    name: 'scroll-paging-dot',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    taps: '156,176',
    flowA: true,
  },
  // The strip snaps to its interval: a flick stops on the next card.
  {
    name: 'scroll-paging-strip',
    file: fixture('scroll-paging'),
    screen: PORTRAIT,
    taps: '200,236>160,236',
    flowA: true,
  },
  {name: 'flat-list', file: fixture('flat-list'), screen: PORTRAIT},
  // A row added, then a press on it.
  {
    name: 'flat-list-taps',
    file: fixture('flat-list'),
    screen: PORTRAIT,
    taps: '120,26 120,132',
  },
  {name: 'image', file: fixture('image'), screen: PORTRAIT},
  {
    name: 'image-swap',
    file: fixture('image'),
    screen: PORTRAIT,
    taps: '144,80',
  },
  {name: 'controls', file: fixture('controls'), screen: PORTRAIT},
  {
    name: 'controls-switch',
    file: fixture('controls'),
    screen: PORTRAIT,
    taps: '32,48',
  },
  {
    name: 'controls-focus',
    file: fixture('controls'),
    screen: PORTRAIT,
    taps: '120,84',
  },
  // Focus, then the keyboard's OK.
  {
    name: 'controls-submit',
    file: fixture('controls'),
    screen: PORTRAIT,
    taps: '120,84 ~250 215,307',
  },
  {name: 'events', file: fixture('events'), screen: PORTRAIT},
  // A press held still past delayLongPress, then a drag across the touch box.
  {
    name: 'events-long',
    file: fixture('events'),
    screen: PORTRAIT,
    taps: '120,28>120,28 120,120>180,120',
  },
  // Both disabled presses, then the toggle hides the dot.
  {
    name: 'events-disabled',
    file: fixture('events'),
    screen: PORTRAIT,
    taps: '60,74 180,74 120,212',
  },
  {name: 'sizes', file: fixture('sizes'), screen: PORTRAIT},
  {name: 'svg-paint', file: fixture('svg-paint'), screen: PORTRAIT},
  {name: 'svg-source', file: fixture('svg-source'), screen: PORTRAIT},
  // Text baked to outlines: inline, which Flow A draws the same, and from a .svg file.
  {name: 'svg-text', file: fixture('svg-text'), screen: PORTRAIT, flowA: true},
  {
    name: 'svg-text-source',
    file: fixture('svg-text-source'),
    screen: PORTRAIT,
  },
  // Clips and masks: inline, which Flow A draws the same, and from a .svg file.
  {name: 'svg-mask', file: fixture('svg-mask'), screen: PORTRAIT, flowA: true},
  {
    name: 'svg-mask-source',
    file: fixture('svg-mask-source'),
    screen: PORTRAIT,
  },
  // Dashed strokes, which Flow A draws the same: at rest, and after the button moved both offsets.
  {name: 'svg-dash', file: fixture('svg-dash'), screen: PORTRAIT, flowA: true},
  {
    name: 'svg-dash-moved',
    file: fixture('svg-dash'),
    screen: PORTRAIT,
    taps: '40,250',
    flowA: true,
  },
  {
    name: 'svg-dash-source',
    file: fixture('svg-dash-source'),
    screen: PORTRAIT,
  },
  // Polygons, polylines, gradients by reference and opacity: inline, which Flow A draws the same, and from a .svg file.
  {
    name: 'svg-elements',
    file: fixture('svg-elements'),
    screen: PORTRAIT,
    flowA: true,
  },
  {
    name: 'svg-elements-source',
    file: fixture('svg-elements-source'),
    screen: PORTRAIT,
  },
  // A .svg file's symbols, patterns and embedded image.
  {
    name: 'svg-sampler-source',
    file: fixture('svg-sampler-source'),
    screen: PORTRAIT,
  },
  // A .svg file's patterns: cut, turned, skewed, faded, sized by the shape's box, and left to overflow.
  {
    name: 'svg-pattern-source',
    file: fixture('svg-pattern-source'),
    screen: PORTRAIT,
  },
  // Fine patterns over large shapes, each one repeated tile.
  {
    name: 'svg-pattern-grid-source',
    file: fixture('svg-pattern-grid-source'),
    screen: PORTRAIT,
  },
  // A .svg file's filters, drawn as images under or in place of its shapes.
  {
    name: 'svg-filter-source',
    file: fixture('svg-filter-source'),
    screen: PORTRAIT,
  },
  {name: 'hooks', file: fixture('hooks'), screen: PORTRAIT},
  {
    name: 'hooks-taps',
    file: fixture('hooks'),
    screen: PORTRAIT,
    taps: '120,82 120,82 120,122',
  },
  // Buttons: count, show. Two counts and the branch shown, on a screen that starts wide and one that starts tall.
  {
    name: 'resize-wide',
    file: fixture('resize'),
    screen: [320, 240],
    everySize: true,
    taps: '32,20 32,20 84,20',
  },
  {
    name: 'resize-tall',
    file: fixture('resize'),
    screen: PORTRAIT,
    everySize: true,
    taps: '32,20 32,20 84,20',
  },
  // The same taps on the tall screen, which then turns wide: the frame is the one the wide screen started with.
  {
    name: 'resize-turned',
    file: fixture('resize'),
    screen: PORTRAIT,
    everySize: true,
    taps: '32,20 32,20 84,20 @320x240',
    resized: [320, 240],
    sameAs: 'resize-wide',
    flowA: true,
  },
  // A turn in the middle of the taps and one back: the branch is built while the screen is wide.
  {
    name: 'resize-turned-back',
    file: fixture('resize'),
    screen: PORTRAIT,
    everySize: true,
    taps: '32,20 @320x240 32,20 84,20 @240x320',
    resized: PORTRAIT,
    sameAs: 'resize-tall',
    flowA: true,
  },
  // Buttons: add, show. Rows, a branch of rows, props set once, a drawing and effects that count their runs.
  {
    name: 'clock',
    file: fixture('clock'),
    screen: PORTRAIT,
    listCap: 4,
    taps: '32,20 84,20',
  },
  // The wall clock set after the load, after a tap and with the branch built: the frame is the same.
  {
    name: 'clock-set',
    file: fixture('clock'),
    screen: PORTRAIT,
    listCap: 4,
    taps: '!clock 32,20 !clock 84,20 !clock',
    sameAs: 'clock',
    flowA: true,
  },
  // The tap starts an update that never settles: the error screen names the effect that ran last.
  {
    name: 'update-loop',
    file: fixture('update-loop'),
    screen: PORTRAIT,
    taps: '32,20',
    fault: 'update loop at update-loop.tsx:18',
  },
  // The interval's handler runs past the instruction budget: the error screen names the loop.
  {
    name: 'timer-budget',
    file: fixture('timer-budget'),
    screen: PORTRAIT,
    settle: 600,
    fault: 'instruction budget exceeded at timer-budget.tsx:13',
  },
];

/** Runs a command, throwing with its output when it fails. */
function run(command: string, args: string[]): SpawnSyncReturns<string> {
  const result = spawnSync(command, args, {encoding: 'utf8'});
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} failed:\n${result.stdout || ''}${result.stderr || ''}`,
    );
  }
  return result;
}

/** Writes an ARGB8888 frame as a PNG, which drops its alpha. */
function writePng(
  path: string,
  pixels: Uint32Array,
  [width, height]: Size,
): void {
  const png = new PNG({width, height});
  for (let index = 0; index < width * height; index++) {
    const argb = pixels[index];
    png.data[index * 4] = (argb >>> 16) & 0xff;
    png.data[index * 4 + 1] = (argb >>> 8) & 0xff;
    png.data[index * 4 + 2] = argb & 0xff;
    png.data[index * 4 + 3] = 0xff;
  }
  writeFileSync(path, PNG.sync.write(png));
}

/** Reads the host's frame. */
const readFrame = (path: string): Uint32Array => {
  const bytes = readFileSync(path);
  return new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
};

/** Reads a golden image as an ARGB8888 frame, or null when it is missing or isn't @p width by @p height. */
function readGolden(path: string, [width, height]: Size): Uint32Array | null {
  if (!existsSync(path)) {
    return null;
  }
  const png = PNG.sync.read(readFileSync(path));
  if (png.width !== width || png.height !== height) {
    return null;
  }
  const frame = new Uint32Array(width * height);
  for (let index = 0; index < frame.length; index++) {
    frame[index] =
      (OPAQUE_BLACK |
        (png.data[index * 4] << 16) |
        (png.data[index * 4 + 1] << 8) |
        png.data[index * 4 + 2]) >>>
      0;
  }
  return frame;
}

/**
 * Compares two frames, ignoring alpha, which a PNG doesn't keep.
 *
 * @returns How many pixels differ by more than GOLDEN_TOLERANCE, and a frame marking them.
 */
function diffFrames(
  left: Uint32Array,
  right: Uint32Array,
): {differing: number; marks: Uint32Array} {
  const channelOff = (
    expected: number,
    actual: number,
    shift: number,
  ): boolean =>
    Math.abs(((expected >>> shift) & 0xff) - ((actual >>> shift) & 0xff)) >
    GOLDEN_TOLERANCE;
  const marks = new Uint32Array(left.length);
  let differing = 0;
  for (let index = 0; index < left.length; index++) {
    if (
      channelOff(left[index], right[index], 16) ||
      channelOff(left[index], right[index], 8) ||
      channelOff(left[index], right[index], 0)
    ) {
      differing++;
      marks[index] = DIFF_MARK;
    }
  }
  return {differing, marks};
}

/** A compiled scenario's imported fonts, each at the sizes its text is drawn at. */
const fontJobs = (packaged: PackageResult, directory: string): FontJob[] =>
  packaged.fonts.flatMap(({family, importPath, sizes}) =>
    importPath === null
      ? []
      : [{family, path: resolve(directory, importPath), sizes}],
  );

/**
 * Compiles a scenario to a package.
 *
 * @returns The package's path and its resource report.
 */
async function compileScenario(
  scenario: Scenario,
): Promise<{packagePath: string; report: string[]}> {
  const sourceDirectory = dirname(scenario.file);
  const app = await readApp(scenario.file);
  const size = ([width, height]: Size): Screen => ({width, height});
  const packaged = compilePackage(app.source, scenario.name, {
    ...app.options,
    listCap: scenario.listCap,
    screens: scenario.everySize
      ? undefined
      : (scenario.panels ?? [scenario.screen]).map(size),
    screen: scenario.everySize ? undefined : size(scenario.screen),
    release: scenario.release,
  });
  const images = packaged.images.map(image => ({
    name: image.name,
    path: resolve(sourceDirectory, image.importPath),
  }));
  const fonts = fontJobs(packaged, sourceDirectory);
  const file = packPackage(
    packaged,
    images.length || fonts.length
      ? bakeAssetPackBytes({images, fonts})
      : undefined,
  );
  const packagePath = join(BUILD_DIR, `${scenario.name}.erpkg`);
  writeFileSync(packagePath, file.bytes);
  return {packagePath, report: resourceReport(packaged, file)};
}

/**
 * Bundles a scenario's app for Flow A, as the CLI does: its native modules get their signatures from the interface.
 *
 * @param mocks  Run the native modules on their mocks, as the simulators do.
 *
 * @returns The bundle's path.
 */
async function bundleScenario(
  scenario: Scenario,
  mocks = false,
): Promise<string> {
  const bundlePath = join(
    BUILD_DIR,
    `${scenario.name}${mocks ? '.mocks' : ''}.js`,
  );
  const fixtures = dirname(scenario.file);
  const fonts = new Map<string, string>();
  await build({
    stdin: {
      contents:
        "import {AppRegistry} from 'embedded-react';\n" +
        `import {App} from './${basename(scenario.file)}';\n` +
        `AppRegistry.registerComponent('${scenario.name}', () => App);\n`,
      resolveDir: fixtures,
      loader: 'tsx',
    },
    bundle: true,
    format: 'iife',
    outfile: bundlePath,
    platform: 'neutral',
    target: 'es2020',
    jsx: 'automatic',
    alias: {'embedded-react': LIBRARY},
    define: {'process.env.NODE_ENV': '"production"'},
    logLevel: 'silent',
    plugins: [
      {
        name: 'app-files',
        setup(pluginBuild) {
          pluginBuild.onLoad({filter: /\.ttf$/}, args => {
            const family = basename(args.path, '.ttf');
            fonts.set(family, args.path);
            return {
              contents: `module.exports = ${JSON.stringify(family)};`,
              loader: 'js',
            };
          });
          // As the CLI does: the fixture package in fixtures/node_modules is a dependency.
          pluginBuild.onLoad({filter: /\.tsx?$/}, args =>
            args.path.startsWith(fixtures) &&
            !args.path.includes(`${sep}node_modules${sep}`)
              ? loadAppFile(args.path, undefined, {mocks})
              : loadDependencyFile(args.path, {mocks}),
          );
        },
      },
    ],
  });
  // The host loads the pack beside the bundle.
  const packPath = `${bundlePath}.pack`;
  rmSync(packPath, {force: true});
  if (fonts.size) {
    const {sizes} = analyzeFontSizes(readFileSync(bundlePath, 'utf8'));
    writeFileSync(
      packPath,
      bakeAssetPackBytes({fonts: resolveFontJobs(fonts, {}, sizes)}),
    );
  }
  return bundlePath;
}

/** The built host's path; a multi-config generator puts it under the build type. */
function host(): string {
  const direct = join(BUILD_DIR, `erb-frames${EXE_SUFFIX}`);
  return existsSync(direct)
    ? direct
    : join(BUILD_DIR, 'Release', `erb-frames${EXE_SUFFIX}`);
}

/**
 * Runs the host and compares its frame with the golden image. With `record`, the frame becomes the golden image
 * instead.
 *
 * @returns null when they match, or what differs.
 */
function compareScenario(
  scenario: Scenario,
  appPath: string,
  outputName: string,
  record: boolean,
): string | null {
  const [width, height] = scenario.screen;
  const framePath = join(OUT_DIR, `${outputName}.raw`);
  const hostArgs = [
    framePath,
    String(width),
    String(height),
    appPath,
    scenario.taps || '',
    String(scenario.settle ?? 500),
    ...(scenario.noStorage ? ['no-storage'] : []),
  ];
  if (scenario.fault === undefined) {
    const {stdout} = run(host(), hostArgs);
    if (scenario.damage !== undefined) {
      const damage = Number(/^damage (\d+)$/m.exec(stdout)?.[1] ?? NaN);
      if (!(damage <= scenario.damage)) {
        return `repainted ${damage} pixels, over the ${scenario.damage} allowed`;
      }
    }
    if (
      scenario.vectorBuilds !== undefined ||
      scenario.vectorReplays !== undefined
    ) {
      const counts = /^vector (\d+) built, (\d+) replayed$/m.exec(stdout);
      const built = Number(counts?.[1] ?? NaN);
      const replayed = Number(counts?.[2] ?? NaN);
      if (!(built <= (scenario.vectorBuilds ?? Infinity))) {
        return `built ${built} drawings, over the ${scenario.vectorBuilds} allowed`;
      }
      if (!(replayed >= (scenario.vectorReplays ?? 0))) {
        return `replayed ${replayed} drawings, under the ${scenario.vectorReplays} expected`;
      }
    }
    if (scenario.layouts !== undefined) {
      const layouts = Number(/^layout (\d+)$/m.exec(stdout)?.[1] ?? NaN);
      if (layouts !== scenario.layouts) {
        return `ran ${layouts} layout passes, not the ${scenario.layouts} expected`;
      }
    }
  } else {
    const stopped = spawnSync(host(), hostArgs, {encoding: 'utf8'});
    // The runtime's own log line, as a board prints it, then the host's.
    const expected = `ERB: ERB: fault: ${scenario.fault}\nthe app stopped: ${scenario.fault}\n`;
    if (stopped.status !== 1 || stopped.stderr !== expected) {
      return `expected "${expected.trim()}", got exit ${stopped.status}: ${stopped.stderr.trim()}`;
    }
  }

  const frame = readFrame(framePath);
  const frameSize = scenario.resized ?? scenario.screen;
  const goldenName = scenario.sameAs ?? scenario.name;
  const goldenPath = join(GOLDEN_DIR, `${goldenName}.png`);
  if (record && !scenario.sameAs) {
    mkdirSync(GOLDEN_DIR, {recursive: true});
    writePng(goldenPath, frame, frameSize);
    return null;
  }
  const outputs = join(OUT_DIR, outputName);
  const golden = readGolden(goldenPath, frameSize);
  if (!golden) {
    writePng(`${outputs}.frame.png`, frame, frameSize);
    return `no ${frameSize.join('x')} golden image at ${goldenPath}; record it with npm run erb:frames:record ${goldenName}`;
  }
  const {differing, marks} = diffFrames(golden, frame);
  if (differing) {
    writePng(`${outputs}.golden.png`, golden, frameSize);
    writePng(`${outputs}.frame.png`, frame, frameSize);
    writePng(`${outputs}.diff.png`, marks, frameSize);
    return `${differing} of ${frame.length} pixels differ from the golden image; see ${outputs}.{golden,frame,diff}.png`;
  }
  return null;
}

const args = process.argv.slice(2);
const record = args.includes('--record');
const filter = args.find(argument => !argument.startsWith('--'));
const scenarios = filter
  ? SCENARIOS.filter(scenario => scenario.name.includes(filter))
  : SCENARIOS;
if (!scenarios.length) {
  console.error(
    `No scenarios match "${filter}". Known: ${SCENARIOS.map(scenario => scenario.name).join(', ')}`,
  );
  process.exit(2);
}

rmSync(OUT_DIR, {recursive: true, force: true});
mkdirSync(OUT_DIR, {recursive: true});
run('cmake', ['-S', HOST_DIR, '-B', BUILD_DIR, '-DCMAKE_BUILD_TYPE=Release']);
run('cmake', ['--build', BUILD_DIR, '-j']);

let failed = 0;
let checked = 0;
/**
 * Runs one check and reports it.
 *
 * @param label  What is checked.
 * @param check  Runs it, returning what differs or null.
 */
async function report(
  label: string,
  check: () => Promise<string | null>,
): Promise<void> {
  checked++;
  try {
    const problem = await check();
    if (problem) {
      failed++;
      console.log(`✗ ${label}: ${problem}`);
    } else {
      console.log(`✓ ${label}`);
    }
  } catch (error) {
    failed++;
    console.log(
      `✗ ${label}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

for (const scenario of scenarios) {
  const panels =
    scenario.panels && scenario.panels.length > 1
      ? ` of ${scenario.panels.length} panels`
      : '';
  const label = `${scenario.name} @ ${scenario.screen.join('x')}${panels}${scenario.release ? ' release' : ''}${scenario.taps ? ` taps[${scenario.taps}]` : ''}${scenario.settle !== undefined ? ` +${scenario.settle}ms` : ''}`;
  let resources: string[] = [];
  await report(label, async () => {
    const {packagePath, report: packageReport} =
      await compileScenario(scenario);
    resources = packageReport;
    return compareScenario(scenario, packagePath, scenario.name, record);
  });
  console.log(resources.join('\n'));
  if (scenario.flowA) {
    // Flow A checks against the golden image Flow B records.
    await report(`${label} Flow A`, async () =>
      compareScenario(
        scenario,
        await bundleScenario(scenario),
        `${scenario.name}.flow-a`,
        false,
      ),
    );
  }
  if (scenario.mocks) {
    await report(`${label} Flow A on mocks`, async () =>
      compareScenario(
        scenario,
        await bundleScenario(scenario, true),
        `${scenario.name}.mocks`,
        false,
      ),
    );
  }
}

console.log(`\n${checked - failed} matched, ${failed} failed`);
process.exit(failed ? 1 : 0);
