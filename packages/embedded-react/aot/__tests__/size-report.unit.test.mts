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

import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {compilePackage} from '../compile.mts';
import {
  LIMIT_NAMES,
  appNeeds,
  compareNeeds,
  comparisonReport,
  fitFlagsReport,
  fitFlags,
  limitFailures,
  needsReport,
  parseLimits,
} from '../size-report.mts';
import type {AppNeeds, Limits} from '../size-report.mts';

// What an app needs of each firmware limit, and how that compares with a firmware's limits file.

const repository = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../..',
);
const SCREEN = {screen: {width: 240, height: 320}};

const IMPORTS = `import {useState} from 'react';
import logo from './logo.png';
import {Image, Pressable, Svg, Rect, Circle, Text, TextInput, View, useAnimatedValue} from 'embedded-react';
`;

/** An app whose root holds the children, with a state and an animated value in reach. */
const appOf = (children: string, handler = 'setOn(!on);'): string => `${IMPORTS}
export function App() {
  const [on, setOn] = useState(false);
  const [total, setTotal] = useState(0);
  const spin = useAnimatedValue(0);
  return (
    <View>
      <Pressable onPress={() => { ${handler} }} />
${children}
    </View>
  );
}`;

/** An app with a layout for narrow panels and one for wide. */
const BREAKPOINT = `import {Text, View, useWindowDimensions} from 'embedded-react';
export function App() {
  const {width} = useWindowDimensions();
  return <View>{width > 400 ? <Text>wide</Text> : <View><Text>narrow</Text></View>}</View>;
}`;

/** A compiled app's needs. */
const needsOf = (
  children: string,
  options: object = SCREEN,
  handler?: string,
): AppNeeds =>
  appNeeds(compilePackage(appOf(children, handler), 'app', options), [], []);

/** The flags of an app's only layout. */
const flagsOf = (children: string, handler?: string): Record<string, number> =>
  needsOf(children, SCREEN, handler).layouts[0].flags;

/** Needs with one layout, for the comparisons. */
const needs = (flags: Record<string, number>, rest: object = {}): AppNeeds => ({
  version: 1,
  flow: 'B',
  build: '00000000',
  builtinFontSizes: [],
  layouts: [
    {width: 240, height: 320, arenaBytes: 1000, fontCount: 0, flags, ...rest},
  ],
});

describe("a layout's needs", () => {
  it('has the arena, the nodes and the functions of the smallest app', () => {
    const result = compilePackage(appOf(''), 'app', SCREEN);
    const [layout] = appNeeds(result, [], []).layouts;
    expect(layout).toMatchObject({width: 240, height: 320, fontCount: 0});
    expect(layout.arenaBytes).toBe(result.panels[0].arenaBytes);
    expect(layout.flags.ERUI_MAX_NODES).toBe(result.panels[0].nodeCount);
    expect(layout.flags.ERB_MAX_FUNCTIONS).toBeGreaterThan(0);
    expect(layout.flags.ERB_MAX_FUNCTION_WORDS).toBeGreaterThan(0);
  });

  it('leaves out what the app asks nothing of', () => {
    expect(Object.keys(flagsOf('')).sort()).toEqual([
      'ERB_MAX_FUNCTIONS',
      'ERB_MAX_FUNCTION_WORDS',
      'ERB_MAX_TEMPLATE_DEPTH',
      // The app's one animated value, and the animation that runs it.
      'ERUI_MAX_ANIMATIONS',
      'ERUI_MAX_ANIMATION_VALUES',
      'ERUI_MAX_NODES',
    ]);
  });

  it('names each pool by its flag', () => {
    const flags = flagsOf(`      <Image source={logo} />
      <TextInput />
      <View style={{opacity: 0.5}}><View style={{opacity: spin}} /></View>
      <View style={{width: 120, height: 80, transform: [{rotate: '30deg'}]}} />
      <Svg width={40} height={40}><Rect width={10} height={10} fill="red" /><Circle cx={5} cy={5} r={4} fill="blue" /></Svg>`);
    expect(flags).toMatchObject({
      ERUI_MAX_IMAGE_REGISTRY: 1,
      ERUI_MAX_TEXT_INPUTS: 1,
      ERUI_MAX_OPACITY_DEPTH: 2,
      ERUI_TRANSFORM_WIDTH: 120,
      ERUI_TRANSFORM_HEIGHT: 80,
      ERUI_MAX_VECTOR_NODES: 1,
      ERUI_MAX_VECTOR_PAINTS: 2,
      ERUI_MAX_ANIMATION_VALUES: 1,
      ERUI_MAX_ANIMATIONS: 1,
      ERUI_MAX_VALUE_BINDINGS: 1,
    });
    expect(flags.ERUI_MAX_VECTOR_TAPE).toBeGreaterThan(0);
  });

  it('counts how deeply the tree nests, as the verifier walks it', () => {
    const flat = flagsOf('      <View /><View />').ERB_MAX_TEMPLATE_DEPTH;
    const nested = flagsOf(
      '      <View><View><View><Text>a</Text></View></View></View>',
    );
    expect(nested.ERB_MAX_TEMPLATE_DEPTH).toBe(flat + 3);
  });

  it('counts the loops of the function with the most', () => {
    expect(flagsOf('').ERB_MAX_LOOPS).toBeUndefined();
    const flags = flagsOf(
      '',
      'let sum = 0; for (let index = 0; index < 4; index++) { for (let inner = 0; inner < 2; inner++) { sum += inner; } } setTotal(sum);',
    );
    expect(flags.ERB_MAX_LOOPS).toBe(2);
  });

  it('counts imported fonts by family and size, for every layout', () => {
    const result = compilePackage(appOf(''), 'app', {
      screens: [{width: 240, height: 320}],
    });
    const fonts = [
      {family: 'Bold', sizes: [20, 24, 48]},
      {family: 'Regular', sizes: [12]},
    ];
    const [layout] = appNeeds(result, fonts, [8, 15, 16, 16]).layouts;
    expect(layout.fontCount).toBe(4);
    expect(layout.flags).toMatchObject({
      ERUI_MAX_FONT_FAMILIES: 2,
      ERUI_MAX_FONT_SIZES: 3,
    });
    // 15 px has no flag: it draws at the nearest size the firmware has.
    expect(appNeeds(result, fonts, [8, 15, 16, 16]).builtinFontSizes).toEqual([
      8, 16,
    ]);
  });
});

describe('the flags that fit', () => {
  it('are the needs as CMake takes them, with the transforms and the built-in sizes they call for', () => {
    const [layout] = needs({
      ERB_MAX_FUNCTIONS: 3,
      ERUI_MAX_NODES: 12,
      ERUI_TRANSFORM_WIDTH: 120,
      ERUI_TRANSFORM_HEIGHT: 80,
    }).layouts;
    expect(fitFlags(layout, [12, 16])).toEqual([
      '-DERUI_MAX_NODES=12',
      '-DERUI_TRANSFORM_WIDTH=120',
      '-DERUI_TRANSFORM_HEIGHT=80',
      '-DERB_MAX_FUNCTIONS=3',
      '-DERUI_TRANSFORMS=FULL',
      '-DERUI_FONT_INTER_12=1',
    ]);
  });

  it('are printed once for layouts that need the same', () => {
    const app = needs({ERUI_MAX_NODES: 12});
    app.layouts.push(
      {...app.layouts[0], width: 320, height: 240},
      {...app.layouts[0], width: 800, height: 480, flags: {ERUI_MAX_NODES: 40}},
    );
    expect(needsReport(app).join('\n')).toMatch(
      /ERUI_MAX_NODES +12 +12 +40 {2}nodes/,
    );
    const report = fitFlagsReport(app).join('\n');
    expect(report).toContain(
      'Flags that fit 240x320, 320x240 with nothing spare (ErbConfig::arena_bytes 1000):',
    );
    expect(report).toContain('Flags that fit 800x480 with nothing spare');
    expect(report).toContain('-DERUI_MAX_NODES=40');
  });
});

describe('a limits file', () => {
  it('is an object of whole numbers by name', () => {
    expect(
      parseLimits('{"ERUI_MAX_NODES": 64, "ARENA_BYTES": 4096}', 'limits.json'),
    ).toEqual({
      ERUI_MAX_NODES: 64,
      ARENA_BYTES: 4096,
    });
  });

  it.each([
    ['text that is not JSON', 'ERUI_MAX_NODES 64', /limits\.json is not JSON/],
    ['a list', '[64]', /must hold one object/],
    [
      'a misspelt name',
      '{"ERUI_MAX_NODE": 64}',
      /ERUI_MAX_NODE is not a limit the build checks/,
    ],
    [
      'a fraction',
      '{"ERUI_MAX_NODES": 6.5}',
      /ERUI_MAX_NODES must be a whole number, got 6\.5/,
    ],
    [
      'a string',
      '{"ERUI_MAX_NODES": "64"}',
      /ERUI_MAX_NODES must be a whole number, got "64"/,
    ],
  ])('refuses %s', (_, text, message) => {
    expect(() => parseLimits(text, 'limits.json')).toThrow(message);
  });
});

describe('comparing with limits', () => {
  const result = compilePackage(BREAKPOINT, 'app', {
    screens: [
      {width: 240, height: 320},
      {width: 800, height: 480},
    ],
  });
  const compare = (app: AppNeeds, limits: Limits) =>
    compareNeeds(app, limits, result);

  it('says which limits are too small and which are oversized', () => {
    const app = needs({
      ERUI_MAX_NODES: 48,
      ERB_MAX_FUNCTIONS: 16,
      ERUI_MAX_IMAGE_REGISTRY: 5,
    });
    const limits = {
      ERUI_MAX_NODES: 32,
      ERB_MAX_FUNCTIONS: 16,
      ERUI_MAX_VECTOR_NODES: 2,
      ARENA_BYTES: 4096,
    };
    const [comparison] = compare(app, limits);
    expect(comparison.tooSmall).toEqual([
      {name: 'ERUI_MAX_NODES', needs: 48, has: 32},
    ]);
    expect(comparison.oversized).toEqual([
      {name: 'ARENA_BYTES', needs: 1000, has: 4096},
      {name: 'ERUI_MAX_VECTOR_NODES', needs: 0, has: 2},
    ]);
    expect(comparison.notChecked).toEqual(['ERUI_MAX_IMAGE_REGISTRY']);
    expect(limitFailures(app, limits, [comparison])).toEqual([
      'ERUI_MAX_NODES: the firmware has 32; 240x320 needs 48',
    ]);
    expect(comparisonReport([comparison], 'limits.json')).toEqual([
      'Against limits.json:',
      '  240x320 does not fit',
      '    too small: ERUI_MAX_NODES 32 (needs 48)',
      "    oversized: ARENA_BYTES 4096 (needs 1000), and 1 the app doesn't use",
      '    not checked: ERUI_MAX_IMAGE_REGISTRY',
    ]);
  });

  it('says a layout fits when nothing is too small', () => {
    const app = needs({ERUI_MAX_NODES: 32});
    const comparisons = compare(app, {ERUI_MAX_NODES: 32, ARENA_BYTES: 1000});
    expect(limitFailures(app, {}, comparisons)).toEqual([]);
    expect(comparisonReport(comparisons, 'limits.json')).toEqual([
      'Against limits.json:',
      '  240x320 fits',
    ]);
  });

  it('holds a firmware that cannot rotate or scale to no transform size', () => {
    const app = needs({ERUI_TRANSFORM_WIDTH: 120, ERUI_TRANSFORM_HEIGHT: 80});
    const limits = {ERUI_TRANSFORM_WIDTH: 8, ERUI_TRANSFORM_HEIGHT: 8};
    expect(compare(app, limits)[0].tooSmall.map(limit => limit.name)).toEqual([
      'ERUI_TRANSFORM_WIDTH',
      'ERUI_TRANSFORM_HEIGHT',
    ]);
    const [unturned] = compare(app, {...limits, ERUI_TRANSFORMS_FULL: 0});
    expect(unturned.tooSmall).toEqual([]);
    expect(unturned.notes[0]).toMatch(/built without ERUI_TRANSFORMS=FULL/);
  });

  it('shares the scratch strips between the render workers', () => {
    const app = needs({ERUI_MAX_OPACITY_DEPTH: 2});
    expect(compare(app, {ERUI_MAX_OPACITY_DEPTH: 2})[0].tooSmall).toEqual([]);
    expect(
      compare(app, {ERUI_MAX_OPACITY_DEPTH: 2, ERUI_RENDER_WORKERS: 2})[0]
        .tooSmall,
    ).toEqual([{name: 'ERUI_MAX_OPACITY_DEPTH', needs: 2, has: 1}]);
  });

  it('notes a built-in font size the firmware does not build', () => {
    const app = {...needs({}), builtinFontSizes: [16, 24]};
    const [comparison] = compare(app, {
      ERUI_FONT_INTER_16: 1,
      ERUI_FONT_INTER_24: 0,
    });
    expect(comparison.tooSmall).toEqual([]);
    expect(comparison.notes[0]).toMatch(
      /not built at 24 px.*ERUI_FONT_INTER_24=1/,
    );
  });

  it("compares only the layout the firmware's screen picks", () => {
    const app = appNeeds(result, [], []);
    expect(compare(app, {}).map(comparison => comparison.layout.width)).toEqual(
      [240, 800],
    );
    const picked = compare(app, {SCREEN_WIDTH: 800, SCREEN_HEIGHT: 480});
    expect(picked.map(comparison => comparison.layout.width)).toEqual([800]);
  });

  it('fails when the screen picks no layout', () => {
    const narrow = compilePackage(BREAKPOINT, 'app', {
      screens: [{width: 240, height: 320}],
    });
    const app = appNeeds(narrow, [], []);
    const limits = {SCREEN_WIDTH: 800, SCREEN_HEIGHT: 480};
    const comparisons = compareNeeds(app, limits, narrow);
    expect(comparisons).toEqual([]);
    expect(limitFailures(app, limits, comparisons)).toEqual([
      "the package has no layout for the firmware's 800x480 panel. It has 240x320",
    ]);
  });
});

describe('the limit names', () => {
  it('has every flag the firmware writes to its limits file, and no other', () => {
    const template = readFileSync(
      resolve(repository, 'runtime/erb_limits.def'),
      'utf8',
    );
    const written = [...template.matchAll(/^ER_LIMIT\((\w+)\)$/gm)].map(
      match => match[1],
    );
    const fromArguments = [
      'ARENA_BYTES',
      'FONT_COUNT',
      'SCREEN_WIDTH',
      'SCREEN_HEIGHT',
    ];
    expect([...written, ...fromArguments].sort()).toEqual(
      [...LIMIT_NAMES].sort(),
    );
  });
});
