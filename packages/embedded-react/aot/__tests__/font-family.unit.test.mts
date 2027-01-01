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

import {afterAll, describe, expect, it, vi} from 'vitest';
import {copyFileSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilePackage} from '../compile.mts';
import {bakePackageAssets} from '../package-assets.mts';
import {appNeeds, compareNeeds, limitFailures} from '../size-report.mts';
import type {AssetsConfig} from '../../assets/font-config.mts';

const here = dirname(fileURLToPath(import.meta.url));
const FONTS = resolve(here, '../../../../assets/fonts');

const IMPORTS = `import {useState} from 'react';
import {View, Text, TextInput, StyleSheet, screen} from 'embedded-react';
import Bold from './Inter-Bold.ttf';
import Regular from './Inter-Regular.ttf';
`;

/** An app whose root holds `children`. */
const app = (children: string, before = ''): string => `${IMPORTS}${before}
export function App() {
  const [on, setOn] = useState(false);
  const [size, setSize] = useState(20);
  return <View onPress={() => setSize(size + 1)}>${children}</View>;
}`;

const compile = (children: string, before = '') =>
  compilePackage(app(children, before), 'fonts', {
    screen: {width: 240, height: 320},
  });

/** Whether a program holds a string. */
const holds = (program: Uint8Array, text: string): boolean =>
  Buffer.from(program).includes(Buffer.from(text, 'utf8'));

describe('fontFamily', () => {
  it('sets the family of a Text and lists the sizes it is drawn at', () => {
    const result = compile(
      `<Text style={{fontFamily: Bold, fontSize: 64}}>21.5</Text>
       <Text style={{fontFamily: Bold, fontSize: 72}}>22</Text>
       <Text style={{fontSize: 20}}>plain</Text>`,
    );
    expect(holds(result.program, 'Inter-Bold')).toBe(true);
    expect(result.fonts).toEqual([
      {
        family: 'Inter-Bold',
        importPath: './Inter-Bold.ttf',
        sizes: [64, 72],
        openSizes: false,
      },
      {family: '', importPath: null, sizes: [20], openSizes: false},
    ]);
  });

  it('leaves out an imported font no text is drawn in', () => {
    const {fonts, program} = compile(
      `<Text style={{fontSize: 20}}>plain</Text>`,
    );
    expect(fonts.map(font => font.family)).toEqual(['']);
    expect(holds(program, 'Inter-Bold')).toBe(false);
  });

  it('takes a family from a StyleSheet, with a later style winning', () => {
    const result = compile(
      `<Text style={[styles.figure, {fontFamily: Regular}]}>21.5</Text>`,
      `const styles = StyleSheet.create({figure: {fontFamily: Bold, fontSize: 48}});`,
    );
    expect(result.fonts).toEqual([
      {
        family: 'Inter-Regular',
        importPath: './Inter-Regular.ttf',
        sizes: [48],
        openSizes: false,
      },
    ]);
  });

  it("lists the keyboard's label font at its label size", () => {
    const config = (look: string): string =>
      `import {setKeyboardConfig} from 'embedded-react';\nsetKeyboardConfig({${look}});`;
    const sized = compile('', config('fontFamily: Bold, fontSize: 20'));
    expect(holds(sized.program, 'Inter-Bold')).toBe(true);
    expect(sized.fonts).toEqual([
      {
        family: 'Inter-Bold',
        importPath: './Inter-Bold.ttf',
        sizes: [20],
        openSizes: false,
      },
    ]);
    expect(compile('', config('fontFamily: Regular')).fonts[0].sizes).toEqual([
      16,
    ]);
    expect(compile('', config('fontSize: 20')).fonts).toEqual([]);
  });

  it("bakes the keyboard's font at the size the engine draws its labels at", () => {
    const sizes = (fontSize: number): number[] =>
      compile(
        '',
        `import {setKeyboardConfig} from 'embedded-react';
         setKeyboardConfig({fontFamily: Bold, fontSize: ${fontSize}});`,
      ).fonts[0].sizes;
    expect(sizes(300)).toEqual([300]);
    expect(sizes(600)).toEqual([500]);
    expect(sizes(0)).toEqual([16]);
    expect(sizes(-1)).toEqual([16]);
  });

  it('adds the sizes of spans and the size of a TextInput', () => {
    const result = compile(
      `<Text style={{fontFamily: Bold, fontSize: 24}}>a<Text style={{fontSize: 32}}>b</Text></Text>
       <TextInput style={{fontFamily: Bold}} />`,
    );
    expect(result.fonts[0].sizes).toEqual([16, 24, 32]);
  });

  it('lists the size the engine draws a Text at when its style names none', () => {
    const result = compile(
      `<Text style={{fontFamily: Bold}}>a</Text>
       <Text>plain</Text>`,
    );
    expect(result.fonts).toEqual([
      {
        family: 'Inter-Bold',
        importPath: './Inter-Bold.ttf',
        sizes: [8],
        openSizes: false,
      },
      {family: '', importPath: null, sizes: [], openSizes: false},
    ]);
  });

  it('bakes every imported font for a family state picks', () => {
    const result = compile(
      `<Text style={{fontFamily: on ? Bold : Regular, fontSize: 24}}>a</Text>`,
    );
    expect(
      result.fonts.map(font => [font.family, font.sizes, font.openSizes]),
    ).toEqual([
      ['Inter-Bold', [24], false],
      ['Inter-Regular', [24], false],
    ]);
  });

  // Each fontSize, and the sizes it picks between; null for one the build can't know.
  const SCALES = `const TYPE = screen.width >= 800 ? {big: 64, small: 20}
    : screen.width >= 400 ? {big: 48, small: 15} : {big: 32, small: 12};
  const ratio = screen.width >= 800 ? 1.5 : 1;
  const unused = {huge: 200};`;
  it.each<[string, number[] | null]>([
    ['screen.width > 300 ? 40 : 30', [30, 40]],
    ['TYPE.big', [32, 48, 64]],
    ['14 * (screen.width >= 800 ? 2 : 1)', [14, 28]],
    ['Math.round(15 * ratio)', [15, 23]],
    ['15 * ratio', [15, 23]],
    ['Math.max(16, TYPE.small)', [16, 20]],
    ['TYPE.small + 2', [14, 17, 22]],
    ['on ? 24 : 32', [24, 32]],
    ['on ? TYPE.big : TYPE.small', [12, 15, 20, 32, 48, 64]],
    ['screen.width > 300 ? 600 : 4', [8, 500]],
    ['screen.width > 300 ? 24 : 0', [8, 24]],
    ['Math.round(screen.width / 10)', null],
    ['size', null],
    ['on ? 24 : size', null],
  ])('bakes fontSize: %s at the sizes it can pick', (fontSize, sizes) => {
    const text = `<Text style={{fontFamily: Bold, fontSize: ${fontSize}}}>a</Text>`;
    const {fonts} = compile(text, SCALES);
    expect(fonts.map(font => [font.sizes, font.openSizes])).toEqual([
      [sizes ?? [], sizes === null],
    ]);
  });

  it("keeps each family to its own text's sizes when the screen picks them", () => {
    const {fonts} = compile(
      `<Text style={{fontFamily: Bold, fontSize: TYPE.big}}>a</Text>
       <Text style={{fontSize: TYPE.small}}>b</Text>
       <TextInput style={{fontFamily: Regular, fontSize: on ? 18 : 0}} />`,
      SCALES,
    );
    expect(fonts.map(font => [font.family, font.sizes])).toEqual([
      ['Inter-Bold', [32, 48, 64]],
      ['', [12, 15, 20]],
      ['Inter-Regular', [16, 18]],
    ]);
  });

  it('bakes every imported font at the sizes picked for a family state picks', () => {
    const {fonts} = compile(
      `<Text style={{fontFamily: on ? Bold : Regular, fontSize: TYPE.big}}>a</Text>`,
      SCALES,
    );
    expect(
      fonts.map(font => [font.family, font.sizes, font.openSizes]),
    ).toEqual([
      ['Inter-Bold', [32, 48, 64], false],
      ['Inter-Regular', [32, 48, 64], false],
    ]);
  });

  it('leaves the sizes open when state holds the size', () => {
    const result = compile(
      `<Text style={{fontFamily: Bold, fontSize: size}}>a</Text>`,
    );
    expect(result.fonts).toEqual([
      {
        family: 'Inter-Bold',
        importPath: './Inter-Bold.ttf',
        sizes: [],
        openSizes: true,
      },
    ]);
  });

  it('keeps a family the app names without importing', () => {
    const result = compile(
      `<Text style={{fontFamily: 'Firmware', fontSize: 24}}>a</Text>`,
    );
    expect(result.fonts).toEqual([
      {family: 'Firmware', importPath: null, sizes: [24], openSizes: false},
    ]);
  });

  it('is refused on a View', () => {
    expect(() => compile(`<View style={{fontFamily: Bold}} />`)).toThrow(
      /style "fontFamily" has no effect on <View>/,
    );
  });

  it('is refused when it is no string, or longer than the engine holds', () => {
    expect(() => compile(`<Text style={{fontFamily: 12}}>a</Text>`)).toThrow(
      /"fontFamily" must be a font's family name/,
    );
    expect(() =>
      compile(`<Text style={{fontFamily: '${'x'.repeat(32)}'}}>a</Text>`),
    ).toThrow(/is 32 bytes, but the engine holds 31/);
  });

  it('refuses two font files of one name', () => {
    expect(() =>
      compilePackage(
        `${IMPORTS}import Other from './other/Inter-Bold.ttf';\nexport function App() { return <View />; }`,
      ),
    ).toThrow(/two fonts are named "Inter-Bold"/);
  });
});

describe('bakePackageAssets', () => {
  /** A pack's image and font counts, from its header. */
  const counts = (pack: Uint8Array): {images: number; fonts: number} => {
    const view = new DataView(pack.buffer, pack.byteOffset, pack.byteLength);
    return {images: view.getUint32(8, true), fonts: view.getUint32(12, true)};
  };

  it('bakes each imported font at the sizes its text is drawn at', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = app(
      `<Text style={{fontFamily: Bold, fontSize: 64}}>21.5</Text>
       <Text style={{fontFamily: Regular, fontSize: 20}}>plain</Text>
       <Text style={{fontSize: 20}}>built in</Text>`,
    );
    const result = compilePackage(source, 'fonts');
    const {assetPack, fontJobs} = bakePackageAssets(result, source, FONTS, {
      builtinFont: {sizes: [16, 20]},
    });
    expect(fontJobs.map(job => [job.family, job.sizes]).sort()).toEqual([
      ['Inter-Bold', [64]],
      ['Inter-Regular', [20]],
    ]);
    expect(counts(assetPack!)).toEqual({images: 0, fonts: 2});
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('takes the sizes assets.config.js pins, and warns of a size they leave out', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = app(
      `<Text style={{fontFamily: Bold, fontSize: 64}}>21.5</Text>`,
    );
    const {fontJobs} = bakePackageAssets(
      compilePackage(source, 'fonts'),
      source,
      FONTS,
      {fonts: {'Inter-Bold': {sizes: [48]}}},
    );
    expect(fontJobs[0].sizes).toEqual([48]);
    expect(warn.mock.calls.flat().join('\n')).toContain(
      '64px → renders at 48px in Inter-Bold',
    );
    warn.mockRestore();
  });

  it('checks a built-in size against the built-in font only', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = app(
      `<Text style={{fontFamily: Bold, fontSize: 64}}>21.5</Text>
       <Text style={{fontSize: 14}}>built in</Text>`,
    );
    bakePackageAssets(compilePackage(source, 'fonts'), source, FONTS);
    const text = warn.mock.calls.flat().join('\n');
    expect(text).toContain('14px → renders at 16px in the built-in font');
    expect(text).not.toContain('in Inter-Bold');
    warn.mockRestore();
  });

  it('checks a built-in size against the ones assets.config.js says the firmware has', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = app(`<Text style={{fontSize: 24}}>built in</Text>`);
    const bake = (config: AssetsConfig) =>
      bakePackageAssets(compilePackage(source, 'fonts'), source, FONTS, config);
    bake({builtinFont: {sizes: [16, 24]}});
    expect(warn).not.toHaveBeenCalled();
    bake({});
    expect(warn.mock.calls.flat().join('\n')).toContain('ERUI_FONT_INTER_24=1');
    warn.mockRestore();
  });

  it('bakes a family whose size state holds at every size the source names', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const source = app(
      `<Text style={{fontFamily: Bold, fontSize: size}}>a</Text>
       <Text style={{fontFamily: Regular, fontSize: on ? 24 : 32}}>b</Text>`,
    );
    const {fontJobs} = bakePackageAssets(
      compilePackage(source, 'fonts'),
      source,
      FONTS,
    );
    expect(fontJobs[0].sizes).toEqual([24, 32]);
    warn.mockRestore();
  });

  describe('with more sizes of one font than a firmware holds by default', () => {
    // Four scales of five styles, one of them drawn in the built-in font: 18 sizes of the imported one.
    const source = app(
      `<Text style={{fontFamily: Bold, fontSize: TYPE.hero}}>1</Text>
       <Text style={{fontFamily: Bold, fontSize: TYPE.title}}>2</Text>
       <Text style={{fontFamily: Bold, fontSize: TYPE.body}}>3</Text>
       <Text style={{fontFamily: Bold, fontSize: TYPE.label}}>4</Text>
       <Text style={{fontFamily: Bold, fontSize: on ? 90 : 92}}>5</Text>
       <Text style={{fontSize: TYPE.note}}>6</Text>`,
      `const TYPE = screen.width >= 1000 ? {hero: 130, title: 60, body: 31, label: 25, note: 20}
        : screen.width >= 700 ? {hero: 110, title: 50, body: 29, label: 23, note: 16}
        : screen.width >= 400 ? {hero: 80, title: 40, body: 27, label: 21, note: 12}
        : {hero: 70, title: 35, body: 19, label: 15, note: 10};`,
    );
    const SIZES = [
      15, 19, 21, 23, 25, 27, 29, 31, 35, 40, 50, 60, 70, 80, 90, 92, 110, 130,
    ];
    const config: AssetsConfig = {builtinFont: {sizes: [10, 12, 16, 20]}};
    const result = compilePackage(source, 'fonts');

    /** Bakes the app, and returns what it bakes, what the build warns and how it compares with the limits. */
    const bake = (limits: Record<string, number> | null) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const {fontJobs, builtinSizes, assetPack} = bakePackageAssets(
        result,
        source,
        FONTS,
        config,
        undefined,
        limits,
      );
      const warning = warn.mock.calls.flat().join('\n');
      warn.mockRestore();
      const needs = appNeeds(result, fontJobs, builtinSizes);
      return {
        fontJobs,
        builtinSizes,
        assetPack,
        warning,
        failures: limits
          ? limitFailures(needs, limits, compareNeeds(needs, limits, result))
          : [],
      };
    };

    it('builds, and names the flags to raise', () => {
      const {fontJobs, builtinSizes, assetPack, warning} = bake(null);
      expect(fontJobs.map(job => job.sizes)).toEqual([SIZES]);
      expect(builtinSizes).toEqual([10, 12, 16, 20]);
      expect(counts(assetPack!).fonts).toBe(18);
      expect(warning).toContain(`Inter-Bold at 18 sizes: ${SIZES.join(', ')}`);
      expect(warning).toContain('ERUI_MAX_FONT_SIZES=18');
      expect(warning).toContain('ER_BOARD_FONT_COUNT=18');
      expect(warning).not.toContain('not baked');
    });

    it("takes the limit from the firmware's limits", () => {
      const fits = bake({ERUI_MAX_FONT_SIZES: 32, FONT_COUNT: 32});
      expect(fits.warning).toBe('');
      expect(fits.failures).toEqual([]);

      const refused = bake({ERUI_MAX_FONT_SIZES: 16, FONT_COUNT: 16});
      expect(refused.warning).toBe('');
      expect(refused.failures.map(line => line.split(':')[0])).toEqual([
        'ERUI_MAX_FONT_SIZES',
        'FONT_COUNT',
      ]);
    });

    it('warns when the limits leave the size limit out', () => {
      expect(bake({ERUI_MAX_NODES: 4096}).warning).toContain(
        'ERUI_MAX_FONT_SIZES=18',
      );
    });
  });

  describe('with more font families than a firmware holds by default', () => {
    const FAMILIES = Array.from({length: 9}, (_, index) => `Face${index + 1}`);
    const directory = mkdtempSync(join(tmpdir(), 'font-families-'));
    for (const family of FAMILIES) {
      copyFileSync(
        join(FONTS, 'Inter-Regular.ttf'),
        join(directory, `${family}.ttf`),
      );
    }
    afterAll(() => rmSync(directory, {recursive: true}));

    const source = app(
      FAMILIES.map(
        family =>
          `<Text style={{fontFamily: ${family}, fontSize: on ? 12 : 14}}>a</Text>`,
      ).join('\n'),
      FAMILIES.map(family => `import ${family} from './${family}.ttf';\n`).join(
        '',
      ),
    );
    const result = compilePackage(source, 'fonts');

    /** Bakes the app, and returns what it bakes, what the build warns and the limits it is past. */
    const bake = (limits: Record<string, number> | null) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const {fontJobs, builtinSizes, assetPack} = bakePackageAssets(
        result,
        source,
        directory,
        {},
        undefined,
        limits,
      );
      const warning = warn.mock.calls.flat().join('\n');
      warn.mockRestore();
      const needs = appNeeds(result, fontJobs, builtinSizes);
      const failures = limits
        ? limitFailures(needs, limits, compareNeeds(needs, limits, result))
        : [];
      return {fontJobs, assetPack, warning, failures};
    };

    it('builds, and names the flags to raise', () => {
      const {fontJobs, assetPack, warning} = bake(null);
      expect(fontJobs.map(job => job.family)).toEqual(FAMILIES);
      expect(counts(assetPack!).fonts).toBe(18);
      expect(warning).toContain(`9 families: ${FAMILIES.join(', ')}`);
      expect(warning).toContain('ERUI_MAX_FONT_FAMILIES=9');
      expect(warning).toContain('ER_BOARD_FONT_COUNT=18');
      expect(warning).not.toContain('ERUI_MAX_FONT_SIZES');
    });

    it("takes the limit from the firmware's limits", () => {
      const fits = bake({ERUI_MAX_FONT_FAMILIES: 9, FONT_COUNT: 18});
      expect(fits.warning).toBe('');
      expect(fits.failures).toEqual([]);

      const refused = bake({ERUI_MAX_FONT_FAMILIES: 8, FONT_COUNT: 18});
      expect(refused.warning).toBe('');
      expect(refused.failures.map(line => line.split(':')[0])).toEqual([
        'ERUI_MAX_FONT_FAMILIES',
      ]);
    });

    it('warns when the limits leave the family limit out', () => {
      expect(bake({ERUI_MAX_FONT_SIZES: 16}).warning).toContain(
        'ERUI_MAX_FONT_FAMILIES=9',
      );
    });
  });

  it('stops on a font file that is not there', () => {
    const source = app(`<Text style={{fontFamily: Bold}}>a</Text>`);
    expect(() =>
      bakePackageAssets(compilePackage(source, 'fonts'), source, here),
    ).toThrow(/font "Inter-Bold" not found at/);
  });

  it('makes no pack for an app with no assets', () => {
    const source = app(`<Text>a</Text>`);
    expect(
      bakePackageAssets(compilePackage(source, 'fonts'), source, FONTS)
        .assetPack,
    ).toBeUndefined();
  });
});
