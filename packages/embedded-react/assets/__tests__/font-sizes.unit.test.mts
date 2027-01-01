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

// Unit tests for build-time font-size discovery: which fontSize values fold to a bakeable size
// (a literal, a token scale, a responsive ternary, a scale handed down as a prop), which are
// honestly reported as unreadable, and what the coverage check says about the sizes that are.
import {describe, it, expect, vi} from 'vitest';
import {readFileSync} from 'node:fs';
import {BUILTIN_DEFAULT_SIZES, BUILTIN_SIZES} from '../bake-font.mts';
import {resolveBuiltinSizes} from '../font-config.mts';
import {BUILTIN_FAMILY} from '../glyph-coverage.mts';
import {
  analyzeFontSizes,
  findSizeGaps,
  fontSizeSignature,
  formatFontSizeReport,
  pickBakedSize,
  PROFILE_FONT_LIMITS,
  warnFontSizes,
} from '../font-sizes.mts';

const sizes = source => analyzeFontSizes(source).sizes;
const dynamic = source =>
  analyzeFontSizes(source).dynamic.map(dynamicSize => dynamicSize.expr);

describe('analyzeFontSizes — literals', () => {
  it('finds literal sizes and rounds fractional ones', () => {
    expect(sizes(`const s = {fontSize: 14};`)).toEqual([14]);
    expect(sizes(`const s = {fontSize: 14.6};`)).toEqual([15]);
    expect(sizes(`const s = {'fontSize': 18};`)).toEqual([18]);
  });

  it('sorts and de-duplicates', () => {
    expect(
      sizes(
        `const a = {fontSize: 24}, b = {fontSize: 10}, c = {fontSize: 24};`,
      ),
    ).toEqual([10, 24]);
  });

  it('reads a shorthand property', () => {
    expect(sizes(`const fontSize = 21; const s = {fontSize};`)).toEqual([21]);
  });

  it('ignores a fontSize in a comment or a string', () => {
    expect(sizes(`// fontSize: 13\nconst s = {fontSize: 20};`)).toEqual([20]);
    expect(
      sizes(`const doc = 'fontSize: 13'; const s = {fontSize: 20};`),
    ).toEqual([20]);
  });

  it('ignores a value that resolves but cannot be baked', () => {
    // Zero and negative are authoring slips: neither is a size, nor a discovery failure worth reporting.
    const analysis = analyzeFontSizes(
      `const a = {fontSize: 0}, b = {fontSize: -4};`,
    );
    expect(analysis.sizes).toEqual([]);
    expect(analysis.dynamic).toEqual([]);
  });
});

describe('analyzeFontSizes — token scales', () => {
  it('folds a scale object, however it is spelled', () => {
    expect(
      sizes(`const T = {body: 14, title: 22}; const s = {fontSize: T.title};`),
    ).toEqual([22]);
    expect(
      sizes(`const T = {'x-large': 33}; const s = {fontSize: T['x-large']};`),
    ).toEqual([33]);
    expect(
      sizes(`const T = {text: {lg: 27}}; const s = {fontSize: T.text.lg};`),
    ).toEqual([27]);
    expect(
      sizes(`const T = [11, 13, 17]; const s = {fontSize: T[2]};`),
    ).toEqual([17]);
  });

  it('folds a spread onto a base scale', () => {
    const source = `const BASE = {sm: 11}; const T = {...BASE, lg: 29};
                 const a = {fontSize: T.sm}; const b = {fontSize: T.lg};`;
    expect(sizes(source)).toEqual([11, 29]);
  });

  it('folds a ratio scale through arithmetic and Math', () => {
    expect(sizes(`const B = 12; const s = {fontSize: B * 2};`)).toEqual([24]);
    expect(
      sizes(`const B = 12; const s = {fontSize: Math.round(B * 1.5)};`),
    ).toEqual([18]);
    expect(
      sizes(`const B = 12; const s = {fontSize: Math.max(B, 20)};`),
    ).toEqual([20]);
  });

  it('resolves a constant declared after the scale that reads it', () => {
    expect(
      sizes(
        `const T = {lg: BASE * 2}; const BASE = 13; const s = {fontSize: T.lg};`,
      ),
    ).toEqual([26]);
  });

  it('bakes both arms of a responsive ternary', () => {
    // Which arm a `screen.width`-driven scale takes is a runtime fact, and one bundle runs on any
    // panel — so both sizes have to exist.
    const source = `const W = screen.width; const T = W > 400 ? {t: 30} : {t: 18};
                 const s = {fontSize: T.t};`;
    expect(sizes(source)).toEqual([18, 30]);
  });

  it('bakes the whole scale when the key is picked at runtime', () => {
    expect(
      sizes(`const T = {a: 13, b: 19}; const s = {fontSize: T[variant]};`),
    ).toEqual([13, 19]);
  });
});

describe('analyzeFontSizes — scales handed to a component', () => {
  const scale = `const SZ = {big: 44, small: 13};`;
  const reader = `const Dial = ({sz}) => ({fontSize: sz.big});`;

  it('follows a scale passed as a JSX prop', () => {
    expect(
      sizes(`${scale} ${reader} const A = () => <Dial sz={SZ}/>;`),
    ).toEqual([44]);
  });

  it('follows it after a bundler has lowered the JSX to a props object', () => {
    expect(sizes(`${scale} ${reader} jsx(Dial, {sz: SZ});`)).toEqual([44]);
  });

  it('unions the scales passed under one prop name', () => {
    const source = `const A = {t: 15}; const B = {t: 31};
                 jsx(X, {s: A}); jsx(Y, {s: B}); const f = () => ({fontSize: s.t});`;
    expect(sizes(source)).toEqual([15, 31]);
  });

  it('does not bind an inline literal — that scale is local to its own component', () => {
    const source = `jsx(Dial, {sz: {big: 44}}); ${reader}`;
    expect(sizes(source)).toEqual([]);
    expect(dynamic(source)).toEqual(['sz.big']);
  });

  it('lets a declared name win over anything passed under the same name', () => {
    const source = `const sz = {big: 13}; const SZ = {big: 44};
                 jsx(D, {sz: SZ}); const f = () => ({fontSize: sz.big});`;
    expect(sizes(source)).toEqual([13]);
  });

  it('survives a prop that is passed itself', () => {
    expect(
      sizes(`jsx(D, {sz: sz}); const f = () => ({fontSize: sz.big});`),
    ).toEqual([]);
  });
});

describe('analyzeFontSizes — what it cannot see', () => {
  it('reports a size that only exists at runtime, with its occurrence count', () => {
    const source = `const f = p => [{fontSize: p.size}, {fontSize: p.size}, {fontSize: n + 1}];`;
    expect(analyzeFontSizes(source).dynamic).toEqual([
      {expr: 'p.size', count: 2},
      {expr: 'n + 1', count: 1},
    ]);
  });

  it('leaves a name bound twice unresolved rather than picking one', () => {
    const source = `const n = 10; function f() { const n = 40; return {fontSize: n}; }`;
    expect(sizes(source)).toEqual([]);
    expect(dynamic(source)).toEqual(['n']);
  });

  it('reads JSX and TypeScript sources', () => {
    expect(
      sizes(
        `const T = {h1: 26}; export const A = () => <Text style={{fontSize: T.h1}}/>;`,
      ),
    ).toEqual([26]);
    expect(
      sizes(`const T: Record<string, number> = {h1: 26};
             export const A = () => <Text style={{fontSize: T.h1 as number}}/>;`),
    ).toEqual([26]);
  });

  it('falls back to a literal scan when the source will not parse', () => {
    expect(sizes(`const s = {fontSize: 14}; @@@ not js @@@`)).toEqual([14]);
  });

  it('handles an empty source', () => {
    expect(analyzeFontSizes('')).toEqual({
      sizes: [],
      defaultFamilySizes: [],
      dynamic: [],
      oversized: [],
    });
  });
});

describe('analyzeFontSizes — past the limit', () => {
  const locate = (line, column) => `App.tsx:${line}:${column + 1}`;

  it('bakes the limit and says where each one is', () => {
    const source = `const TYPE = {huge: 600, big: 500};
const a = {fontSize: TYPE.big};
const b = {fontSize: TYPE.huge};
const c = {color: 'red', fontSize: wide ? 700.4 : 48};`;
    expect(analyzeFontSizes(source, locate)).toEqual({
      sizes: [48, 500],
      defaultFamilySizes: [],
      dynamic: [],
      oversized: [
        {size: 600, expr: 'TYPE.huge', position: 'App.tsx:3:12'},
        {size: 700, expr: 'wide ? 700.4 : 48', position: 'App.tsx:4:26'},
      ],
    });
  });

  it('finds one in a source that will not parse', () => {
    expect(
      analyzeFontSizes(`@@@ not js @@@\nconst s = {fontSize: 900};`, locate),
    ).toEqual({
      sizes: [500],
      defaultFamilySizes: [],
      dynamic: [],
      oversized: [{size: 900, expr: '900', position: 'App.tsx:2:12'}],
    });
  });

  it('warns with the place, the size and the fix', () => {
    const {oversized} = analyzeFontSizes(
      `const HUGE = 600;\nconst a = [{fontSize: 501}, {fontSize: HUGE}];`,
      locate,
    );
    expect(formatFontSizeReport({oversized})).toBe(
      `embedded-react: 2 font size(s) are past the 500px limit and will render at 500px:
  App.tsx:2:13  fontSize: 501
  App.tsx:2:30  fontSize: HUGE (600px)
  fix: use 500 or less`,
    );
  });
});

describe('fontSizeSignature', () => {
  const signature = source => fontSizeSignature(analyzeFontSizes(source));

  it('changes when a size changes — the whole point, for an app with no imported font', () => {
    // A watch loop keys its re-bake on this. With no font imported there are no baked `sizes` in
    // that key, so without this signature a fontSize edit would skip the re-bake and its check.
    expect(signature(`const s = {fontSize: 14};`)).not.toBe(
      signature(`const s = {fontSize: 16};`),
    );
  });

  it('changes when a size stops being readable, even though the bake would not', () => {
    expect(signature(`const T = {b: 14}; const s = {fontSize: T.b};`)).not.toBe(
      signature(`const T = {b: 14}; const s = {fontSize: p.b};`),
    );
  });

  it('changes when a size goes past the limit, though the bake stays at it', () => {
    expect(signature(`const s = {fontSize: 500};`)).not.toBe(
      signature(`const s = {fontSize: 501};`),
    );
  });

  it('is stable across an edit that touches no size', () => {
    expect(signature(`const s = {fontSize: 14}; const a = 1;`)).toBe(
      signature(`const s = {fontSize: 14}; const b = 2;`),
    );
  });

  it('survives a missing analysis', () => {
    expect(fontSizeSignature(undefined)).toBe(
      fontSizeSignature({sizes: [], dynamic: []}),
    );
  });
});

describe('pickBakedSize', () => {
  const baked = [10, 12, 16, 20, 24, 32, 48];

  it('picks the nearest baked size, ties going to the larger', () => {
    expect(pickBakedSize(baked, 22)).toBe(24); // equidistant from 20 and 24
    expect(pickBakedSize(baked, 14)).toBe(16);
    expect(pickBakedSize(baked, 36)).toBe(32);
  });

  it('applies the clamp the text renderer applies before resolving a font', () => {
    expect(pickBakedSize(baked, 4)).toBe(10); // clamped to 8, then nearest
    expect(pickBakedSize(baked, 200)).toBe(48); // clamped to 96
  });
});

describe('analyzeFontSizes — text in the default family', () => {
  // What a bundler leaves of an app, with the library bundled in and with it external.
  const bundled = `
    var Text = "Text";
    var TextInput = "TextInput";
    var Animated = {Text: createAnimatedComponent("Text")};
    var TYPE = {big: 48};
    var FONT = {fontFamily: "Inter"};
    var styles = StyleSheet.create({
      named: {fontFamily: "Inter", fontSize: 40},
      plain: {fontSize: TYPE.big},
      small: {fontSize: 12},
    });
    var spread = {...FONT, title: {fontSize: 30}, ...others};
    var changed = {title: {fontSize: 32}};
    changed.title = named;
  `;
  const text = (props: string, type = 'Text') =>
    `(0, import_jsx_runtime.jsx)(${type}, {${props}})`;
  const defaultSizes = (element: string) =>
    analyzeFontSizes(`${bundled}\nvar element = ${element};`)
      .defaultFamilySizes;

  it.each([
    ['an inline style', text('style: {fontSize: 20}'), [20]],
    ['a stylesheet entry', text('style: styles.plain'), [48]],
    ['a style array', text('style: [styles.plain, {color: "red"}]'), [48]],
    [
      'the last size of an array',
      text('style: [styles.plain, styles.small]'),
      [12],
    ],
    ['a spread style', text('style: {...styles.plain, color: "red"}'), [48]],
    ['either arm', text('style: big ? styles.plain : styles.small'), [12, 48]],
    [
      'a style added by a condition',
      text('style: [styles.small, big && styles.plain]'),
      [12, 48],
    ],
    ['a fractional size', text('style: {fontSize: 20.4}'), [20]],
    [
      'the external library',
      text('style: styles.plain', 'import_embedded_react.Text'),
      [48],
    ],
    ['animated text', text('style: styles.plain', 'Animated.Text'), [48]],
    ['a text input', text('style: styles.plain', 'TextInput'), [48]],
    ['createElement', `React.createElement(Text, {style: styles.plain})`, [48]],
    [
      'text nested in unstyled text',
      text(`children: ${text('style: styles.plain')}`),
      [48],
    ],
  ])('counts %s', (_name, element, expected) => {
    expect(defaultSizes(element)).toEqual(expected);
  });

  it.each([
    ['a style that names a family', text('style: styles.named')],
    [
      'a family earlier in an array',
      text('style: [styles.named, styles.plain]'),
    ],
    ['a family later in an array', text('style: [styles.plain, FONT]')],
    ['a family spread in', text('style: {...FONT, fontSize: 20}')],
    ['a family in one arm', text('style: big ? styles.named : styles.plain')],
    ['a style from a prop', text('style: [styles.plain, style]')],
    ['a style from a call', text('style: useStyles().plain')],
    ['a computed entry', text('style: styles[variant]')],
    ['props spread over the style', text('style: styles.plain, ...rest')],
    ['an entry a spread may replace', text('style: spread.title')],
    ['a stylesheet written to later', text('style: changed.title')],
    ['another component', text('style: styles.plain', 'Label')],
    ["an app's own Text", text('style: styles.plain', 'ui.Text')],
    [
      'text nested in named text',
      text(`style: styles.named, children: ${text('style: styles.plain')}`),
    ],
    [
      'text nested in text that may be named',
      text(`style, children: ${text('style: styles.plain')}`),
    ],
  ])('leaves out %s', (_name, element) => {
    expect(defaultSizes(element)).toEqual([]);
  });

  it('counts a text input with no size at the size the engine draws it', () => {
    expect(defaultSizes(text('value', 'TextInput'))).toEqual([16]);
    expect(
      defaultSizes(text('style: big && styles.plain', 'TextInput')),
    ).toEqual([16, 48]);
    expect(defaultSizes(text('style: FONT', 'TextInput'))).toEqual([]);
    expect(defaultSizes(text('style: {fontSize: size}', 'TextInput'))).toEqual(
      [],
    );
  });

  it('leaves out text with no size, which takes the smallest there is', () => {
    expect(defaultSizes(text('children: "a"'))).toEqual([]);
  });

  it('re-checks when only the family changes', () => {
    const signature = (style: string) =>
      fontSizeSignature(
        analyzeFontSizes(`${bundled}\n${text(`style: ${style}`)}`),
      );
    expect(signature('{fontSize: 48}')).not.toBe(
      signature('{fontSize: 48, fontFamily: "Inter"}'),
    );
  });
});

describe('findSizeGaps', () => {
  it('checks against the built-in font when the app imports none', () => {
    const {gaps} = findSizeGaps({sizes: [14, 16]});
    expect(gaps).toEqual([
      {
        size: 14,
        family: BUILTIN_FAMILY,
        snapsTo: 16,
        baked: [...BUILTIN_DEFAULT_SIZES],
      },
    ]);
  });

  it('checks against the built-in sizes the firmware has', () => {
    const found = findSizeGaps({sizes: [14, 24], builtinSizes: [16, 24]});
    expect(found.gaps).toEqual([
      {size: 14, family: BUILTIN_FAMILY, snapsTo: 16, baked: [16, 24]},
    ]);
    // The per-family limit is for registered fonts.
    expect(findSizeGaps({sizes: [48], builtinSizes: BUILTIN_SIZES})).toEqual({
      gaps: [],
      crowded: [],
    });
  });

  it('checks against each imported font, taking jobs or baked results', () => {
    const {gaps} = findSizeGaps({
      sizes: [12, 30],
      fonts: [
        {family: 'Inter', sizes: [12, 24]}, // a bakeFont() job
        {family: 'Mono', sizes: [{pixelSize: 30}]}, // a bakeFont() result
      ],
    });
    expect(gaps).toEqual([
      {size: 12, family: 'Mono', snapsTo: 30, baked: [30]},
      {size: 30, family: 'Inter', snapsTo: 24, baked: [12, 24]},
    ]);
  });

  it('reports a family baked at more sizes than a firmware holds', () => {
    const baked = Array.from({length: 18}, (_, index) => index + 8); // 8..25
    const fonts = [
      {family: 'Inter', sizes: baked},
      {family: 'Small', sizes: [12, 24]},
    ];
    const found = findSizeGaps({sizes: [12, 24], fonts});
    expect(found).toEqual({
      gaps: [],
      crowded: [{family: 'Inter', sizes: baked}],
    });
    expect(findSizeGaps({sizes: [12], fonts, maxSizes: 18}).crowded).toEqual(
      [],
    );
    const text = formatFontSizeReport({...found, fonts});
    expect(text).toContain(`Inter at 18 sizes: ${baked.join(', ')}`);
    expect(text).toContain(
      'if your firmware holds fewer than 18, build it with ERUI_MAX_FONT_SIZES=18',
    );
    expect(text).toContain('ER_BOARD_FONT_COUNT=20');
    expect(text).toContain('fonts: {Inter: {sizes: [...]}}');
  });

  it('checks each family against the sizes it draws when told them', () => {
    const {gaps} = findSizeGaps({
      fonts: [{family: 'Inter', sizes: [64]}],
      usedBy: new Map([
        ['Inter', [64, 72]],
        [BUILTIN_FAMILY, [14, 16]],
      ]),
    });
    expect(gaps).toEqual([
      {
        size: 14,
        family: BUILTIN_FAMILY,
        snapsTo: 16,
        baked: [...BUILTIN_DEFAULT_SIZES],
      },
      {size: 72, family: 'Inter', snapsTo: 64, baked: [64]},
    ]);
  });

  it("checks a text input's own size when the app imports no font", () => {
    const {gaps} = findSizeGaps({
      sizes: [24],
      defaultFamilySizes: [16, 24],
      builtinSizes: [24],
    });
    expect(gaps).toEqual([
      {size: 16, family: BUILTIN_FAMILY, snapsTo: 24, baked: [24]},
    ]);
  });

  it('checks the built-in font beside imported ones for text in the default family', () => {
    const {gaps} = findSizeGaps({
      sizes: [20, 48],
      defaultFamilySizes: [48],
      fonts: [{family: 'Inter', sizes: [20, 48]}],
      builtinSizes: [16, 24],
    });
    expect(gaps).toEqual([
      {size: 48, family: BUILTIN_FAMILY, snapsTo: 24, baked: [16, 24]},
    ]);
  });

  it('leaves the built-in font out when no text is drawn in it', () => {
    expect(
      findSizeGaps({
        fonts: [{family: 'Inter', sizes: [64]}],
        usedBy: new Map([['Inter', [64]]]),
      }).gaps,
    ).toEqual([]);
  });

  it('says nothing when every used size is baked', () => {
    expect(
      findSizeGaps({
        sizes: [12, 24],
        fonts: [{family: 'Inter', sizes: [12, 24]}],
      }),
    ).toEqual({
      gaps: [],
      crowded: [],
    });
  });
});

describe('formatFontSizeReport', () => {
  it('is empty when there is nothing to report', () => {
    expect(formatFontSizeReport({})).toBe('');
  });

  it("knows the engine profiles' font limits", () => {
    const pools = readFileSync(
      new URL('../../../../engine/include/er_pools.h', import.meta.url),
      'utf8',
    );
    const values = (flag: string) =>
      [...pools.matchAll(new RegExp(`#define ${flag} (\\d+)`, 'g'))].map(
        ([, value]) => Number(value),
      );
    const profiles = Object.values(PROFILE_FONT_LIMITS);
    expect(values('ERUI_MAX_FONT_FAMILIES')).toEqual(
      profiles.map(profile => profile.families),
    );
    expect(values('ERUI_MAX_FONT_SIZES')).toEqual(
      profiles.map(profile => profile.sizes),
    );
  });

  it('names the flags to raise past the families a firmware holds', () => {
    const fonts = Array.from({length: 9}, (_, index) => ({
      family: `Face${index + 1}`,
      sizes: [12, 16],
    }));
    const text = formatFontSizeReport({fonts});
    expect(text).toContain('9 families: Face1, Face2');
    expect(text).toContain('MCU profile holds 8, MCU_PSRAM 16 and DESKTOP 32');
    expect(text).toContain(
      'if your firmware holds fewer than 9, build it with ERUI_MAX_FONT_FAMILIES=9',
    );
    expect(text).toContain('ER_BOARD_FONT_COUNT=18');
    expect(formatFontSizeReport({fonts: fonts.slice(1)})).toBe('');
    expect(formatFontSizeReport({fonts, maxFamilies: 9})).toBe('');
  });

  it('names the size, what it becomes, and the config line that fixes it', () => {
    const fonts = [{family: 'Inter-Regular', sizes: [12, 16]}];
    const text = formatFontSizeReport({
      ...findSizeGaps({sizes: [29], fonts}),
      fonts,
    });
    expect(text).toContain('29px → renders at 16px in Inter-Regular');
    // A family is a file basename, so the suggested key has to survive being one.
    expect(text).toContain(`fonts: {"Inter-Regular": {sizes: [12, 16, 29]}}`);
  });

  it('names the build flag and the config line for a built-in size', () => {
    const text = formatFontSizeReport(findSizeGaps({sizes: [12, 24]}));
    expect(text).toContain('ERUI_FONT_INTER_12=1, ERUI_FONT_INTER_24=1');
    expect(text).toContain('builtinFont: {sizes: [12, 16, 24]}');
  });

  it('suggests an imported font for a size the built-in font does not come in', () => {
    const text = formatFontSizeReport(findSizeGaps({sizes: [15]}));
    expect(text).toContain('comes in even sizes from 8 to 48');
    expect(text).toContain('fonts: {<Family>: {sizes: [15]}}');
    expect(text).not.toContain('ERUI_FONT_INTER');
  });

  it('lists unreadable sizes with their counts', () => {
    const text = formatFontSizeReport({dynamic: [{expr: 'p.size', count: 3}]});
    expect(text).toContain(
      '3 fontSize value(s) could not be read at build time',
    );
    expect(text).toContain('fontSize: p.size  (×3)');
  });
});

describe('formatFontSizeReport — both kinds of font', () => {
  it('gives a fix for the built-in font and one for the imported font', () => {
    const fonts = [{family: 'Inter', sizes: [64]}];
    const text = formatFontSizeReport({
      ...findSizeGaps({
        fonts,
        usedBy: new Map([
          ['Inter', [72]],
          [BUILTIN_FAMILY, [14]],
        ]),
      }),
      fonts,
    });
    expect(text).toContain('ERUI_FONT_INTER_14=1');
    expect(text).toContain('fonts: {Inter: {sizes: [64, 72]}}');
  });
});

describe('warnFontSizes', () => {
  const used = {sizes: [14], dynamic: []};

  it('warns once and stays quiet while the warning is unchanged', () => {
    const log = vi.fn();
    warnFontSizes({used: {sizes: [30], dynamic: []}, log}); // seed: any prior state is not ours
    log.mockClear();
    warnFontSizes({used, log});
    warnFontSizes({used, log});
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('14px → renders at 16px');
  });

  it('says nothing when coverage is complete, and reports what it found', () => {
    const log = vi.fn();
    const found = warnFontSizes({
      used: {sizes: [16, 24], dynamic: []},
      builtinSizes: [16, 24],
      log,
    });
    expect(log).not.toHaveBeenCalled();
    expect(found).toEqual({gaps: [], crowded: []});
  });
});

describe('resolveBuiltinSizes', () => {
  it('takes the sizes the config lists, or 16 px alone', () => {
    expect(resolveBuiltinSizes({})).toEqual([16]);
    expect(resolveBuiltinSizes({builtinFont: {sizes: [24, 12]}})).toEqual([
      12, 24,
    ]);
  });

  it('refuses a size the built-in font does not come in', () => {
    expect(() => resolveBuiltinSizes({builtinFont: {sizes: [15, 16]}})).toThrow(
      /no size 15/,
    );
  });
});
