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

// Build-time font baker: TrueType/OpenType → the engine's ERBitmapFont glyph data, at the exact pixel
// sizes the app uses. Pure JS (opentype.js + the local rasterizer) — no native deps, no Python.
//
// The output is consumed zero-copy by er_font_register() (the ERBitmapFont is a flash-resident const),
// so there is no runtime rasterizer and no font pool. glyph-encoding.mts packs the coverage to the
// requested bits-per-pixel, as runs where that is smaller.
import fs from 'node:fs';
import opentype from 'opentype.js';
import {FONT_SIZE_MAX} from './font-limits.mts';
import {encodeGlyph, GLYPH_RAW} from './glyph-encoding.mts';
import type {EncodedGlyph} from './glyph-encoding.mts';
import {rasterize} from './rasterize.mts';

/** Codepoints as a config spells them: a number, the characters themselves, or a list of either. */
export type GlyphSpec = number | string | readonly (number | string)[];

/** A font to bake. */
export interface FontJob {
  /** Path to the .ttf/.otf file. */
  path: string;
  /** Family name to register under (used by fontFamily lookups). */
  family: string;
  /** Pixel sizes to bake. */
  sizes: readonly number[];
  /** Bits per pixel (default 4). */
  bpp?: number;
  /** Glyph coverage beyond ASCII: 'ascii', a named set, or explicit codepoints (default 'ascii'). */
  glyphs?: string | readonly (number | string)[];
  /** Per-app additions on top of `glyphs`. */
  extraGlyphs?: GlyphSpec;
  /** Codepoints the app's own text uses, found by the build's scan. */
  textGlyphs?: readonly number[];
}

/** One glyph, as the engine's ERGlyphInfo. */
export interface GlyphInfo {
  bitmapOffset: number;
  width: number;
  height: number;
  xOffset: number;
  yOffset: number;
  advance: number;
  /** GLYPH_RAW or GLYPH_RLE. */
  encoding: number;
}

/** A glyph outside the dense range. */
export interface ExtraGlyph {
  codepoint: number;
  info: GlyphInfo;
}

/** A font at one pixel size, as the engine's ERBitmapFont. */
export interface BakedFontSize {
  pixelSize: number;
  lineHeight: number;
  baseline: number;
  /** The dense range's first and last codepoints. */
  first: number;
  last: number;
  bpp: number;
  dense: GlyphInfo[];
  extras: ExtraGlyph[];
  bitmap: Uint8Array;
}

/** A baked font, ready for the emitters. */
export interface BakedFont {
  family: string;
  path: string;
  sizes: BakedFontSize[];
}

/** Default dense glyph range: printable ASCII (0x20..0x7E). */
export const ASCII_FIRST = 0x20;
export const ASCII_LAST = 0x7e;

const SPACE_CODEPOINT = 0x20;
const MAX_CODEPOINT = 0x10ffff;
/** A size's extras count is a u16 in the pack and in ERBitmapFont. */
const MAX_EXTRAS = 0xffff;
const SUPPORTED_BPP = [1, 2, 4, 8];
const DEFAULT_BPP = 4;
const BITS_PER_BYTE = 8;
const SUPERSAMPLE = 4;
const SUPERSAMPLE_8BPP = 8;
const MIN_CURVE_STEPS = 6;
const PIXELS_PER_CURVE_STEP = 3;

// Named extra-symbol sets selectable from assets.config.js (glyphs: 'common' | 'minimal' | ...).
const SYMBOLS_MINIMAL = [
  0x00b0, 0x00b1, 0x00b5, 0x00d7, 0x00f7, 0x2013, 0x2014, 0x2022, 0x2026,
  0x2190, 0x2191, 0x2192, 0x2193, 0x2713, 0x2717,
];
const SYMBOLS_COMMON = [
  0x00a2, 0x00a3, 0x00a5, 0x00a7, 0x00a9, 0x00ae, 0x00b0, 0x00b1, 0x00b5,
  0x00d7, 0x00f7, 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2020,
  0x2021, 0x2022, 0x2026, 0x2030, 0x20ac, 0x2122, 0x2190, 0x2191, 0x2192,
  0x2193, 0x2194, 0x21b5, 0x2202, 0x2206, 0x221a, 0x221e, 0x2211, 0x2212,
  0x2248, 0x2260, 0x2264, 0x2265, 0x25a0, 0x25cf, 0x25c6, 0x2605, 0x2606,
  0x2713, 0x2717,
];
const SYMBOLS_GREEK: number[] = [];
for (let codepoint = 0x0391; codepoint <= 0x03a9; codepoint++)
  if (codepoint !== 0x03a2) SYMBOLS_GREEK.push(codepoint); // uppercase (skip gap)
for (let codepoint = 0x03b1; codepoint <= 0x03c9; codepoint++)
  SYMBOLS_GREEK.push(codepoint); // lowercase
const SYMBOL_SETS: Record<string, number[]> = {
  none: [],
  minimal: SYMBOLS_MINIMAL,
  common: SYMBOLS_COMMON,
  greek: SYMBOLS_GREEK,
  'common-greek': [...new Set([...SYMBOLS_COMMON, ...SYMBOLS_GREEK])].sort(
    (left, right) => left - right,
  ),
};

// The engine's built-in font (engine/font/font_data.c) covers printable ASCII plus these. It is its
// own list, not an alias of a named set: build-builtin-font.mts bakes from it and the coverage check
// reports against it, so the two can never drift — while the named sets stay free to evolve.
// Changing it changes the engine's fallback font; re-run `npm run build:builtin-font` if you do.
export const BUILTIN_EXTRAS = Object.freeze([
  0x00a2, 0x00a3, 0x00a5, 0x00a7, 0x00a9, 0x00ae, 0x00b0, 0x00b1, 0x00b5,
  0x00d7, 0x00f7, 0x2013, 0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2020,
  0x2021, 0x2022, 0x2026, 0x2030, 0x20ac, 0x2122, 0x2190, 0x2191, 0x2192,
  0x2193, 0x2194, 0x21b5, 0x2202, 0x2206, 0x2211, 0x2212, 0x221a, 0x221e,
  0x2248, 0x2260, 0x2264, 0x2265, 0x25a0, 0x25c6, 0x25cf, 0x2605, 0x2606,
  0x2713, 0x2717,
]);

/**
 * Pixel sizes the engine's built-in font is baked at (engine/font/font_data.c). Each is in the firmware
 * only when its ERUI_FONT_INTER_<size> flag is on. Like BUILTIN_EXTRAS this is the single source of truth:
 * re-run `npm run build:builtin-font` after changing it, and match the list in engine/CMakeLists.txt.
 */
export const BUILTIN_SIZES: readonly number[] = Object.freeze([
  8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 38, 40, 42, 44, 46,
  48,
]);

/** The built-in sizes a firmware has when its build sets none of the flags. */
export const BUILTIN_DEFAULT_SIZES: readonly number[] = Object.freeze([16]);

/**
 * Normalizes one codepoint list: numbers are codepoints, a string contributes every character in
 * it — so `'°±'` and `[0x00b0, 0x00b1]` mean the same thing.
 *
 * @param field  Config field name, for error messages.
 * @returns Codepoints, unsorted and possibly duplicated.
 */
function toCodepoints(
  spec: GlyphSpec | null | undefined,
  field: string,
): number[] {
  if (spec === undefined || spec === null) return [];
  const codepoints: number[] = [];
  for (const item of Array.isArray(spec) ? spec : [spec]) {
    if (typeof item === 'string') {
      for (const character of item) codepoints.push(character.codePointAt(0)!);
    } else if (
      typeof item === 'number' &&
      Number.isInteger(item) &&
      item >= 0 &&
      item <= MAX_CODEPOINT
    ) {
      codepoints.push(item);
    } else {
      throw new Error(
        `${field}: expected a codepoint number or a string of characters, got ${JSON.stringify(item)}`,
      );
    }
  }
  return codepoints;
}

/**
 * Resolves a glyph-coverage spec into a sorted list of extra (sparse) codepoints.
 *
 * `glyphs` picks the baseline: 'ascii' (none), a named set, or an explicit list. `extraGlyphs` adds
 * the per-app characters no named set can cover, as codepoints or as the characters themselves.
 * `textGlyphs` adds the characters the build found in the app's text.
 *
 * @param glyphs       'ascii', a named set, or explicit codepoints.
 * @param extraGlyphs  Per-app additions, on top of `glyphs`.
 * @param textGlyphs   Codepoints the app's text uses.
 * @returns Sorted extra codepoints outside the dense ASCII range.
 */
export function resolveExtras(
  glyphs: FontJob['glyphs'],
  extraGlyphs?: GlyphSpec,
  textGlyphs: readonly number[] = [],
): number[] {
  let codepoints: number[];
  if (!glyphs || glyphs === 'ascii') codepoints = [];
  else if (typeof glyphs === 'string') {
    if (!SYMBOL_SETS[glyphs])
      throw new Error(
        `unknown glyph set "${glyphs}" (use 'ascii', one of [${Object.keys(SYMBOL_SETS).join(', ')}], or a list of codepoints/characters)`,
      );
    codepoints = SYMBOL_SETS[glyphs].slice();
  } else codepoints = toCodepoints(glyphs, 'glyphs');

  // A bare set name here is almost certainly meant for `glyphs` — as characters it would be a
  // silent no-op (all ASCII), so say so instead of baking nothing.
  if (typeof extraGlyphs === 'string' && SYMBOL_SETS[extraGlyphs])
    throw new Error(
      `extraGlyphs: "${extraGlyphs}" is a named glyph set — put it in \`glyphs\` (extraGlyphs takes the characters themselves)`,
    );
  codepoints.push(...toCodepoints(extraGlyphs, 'extraGlyphs'));
  for (const codepoint of textGlyphs) codepoints.push(codepoint);

  return [...new Set(codepoints)]
    .filter(codepoint => codepoint < ASCII_FIRST || codepoint > ASCII_LAST)
    .sort((left, right) => left - right);
}

/**
 * Opens a font file and returns a predicate for "does this file have a glyph for this codepoint?".
 * The coverage check uses it to tell a missing bake ("add it to extraGlyphs") apart from a font that
 * simply cannot draw the character ("pick a different font").
 *
 * @param path  Path to the .ttf/.otf file.
 * @returns Always true if the file can't be read, so a probe failure never
 *          turns into a misleading claim about the font.
 */
export function loadGlyphProbe(path: string): (codepoint: number) => boolean {
  try {
    const font = opentype.parse(fs.readFileSync(path).buffer);
    return codepoint =>
      font.charToGlyphIndex(String.fromCodePoint(codepoint)) !== 0;
  } catch {
    return () => true;
  }
}

/**
 * Rasterizes a single codepoint into a glyph record + appended bitmap bytes.
 *
 * @returns null when the font has no glyph for the codepoint.
 */
function bakeGlyph(
  font: opentype.Font,
  codepoint: number,
  pixelSize: number,
  baseline: number,
  scale: number,
  bpp: number,
): {glyph: GlyphInfo; bytes: Uint8Array} | null {
  if (
    font.charToGlyphIndex(String.fromCodePoint(codepoint)) === 0 &&
    codepoint !== SPACE_CODEPOINT
  )
    return null;
  const glyph = font.charToGlyph(String.fromCodePoint(codepoint));
  const advance = Math.round(glyph.advanceWidth! * scale);
  const supersample = bpp === BITS_PER_BYTE ? SUPERSAMPLE_8BPP : SUPERSAMPLE;
  const steps = Math.max(
    MIN_CURVE_STEPS,
    Math.ceil(pixelSize / PIXELS_PER_CURVE_STEP),
  );
  const raster = rasterize(glyph.getPath(0, baseline, pixelSize), {
    ss: supersample,
    steps,
  });

  const encoded: EncodedGlyph =
    raster.width > 0 && raster.height > 0
      ? encodeGlyph(raster.coverage, raster.width, raster.height, bpp)
      : {encoding: GLYPH_RAW, bytes: new Uint8Array(0)};
  const glyphRecord: GlyphInfo = {
    bitmapOffset: 0, // filled in by the caller once the running offset is known
    width: raster.width,
    height: raster.height,
    xOffset: raster.xOffset,
    yOffset: raster.yOffset,
    advance,
    encoding: encoded.encoding,
  };
  return {glyph: glyphRecord, bytes: encoded.bytes};
}

/**
 * Bakes one font into per-size ERBitmapFont data.
 *
 * @returns Baked data ready for the emitters. Extras the font file has no glyph for are silently absent
 *          from each size's `extras`.
 */
export function bakeFont({
  path,
  family,
  sizes,
  bpp = DEFAULT_BPP,
  glyphs = 'ascii',
  extraGlyphs,
  textGlyphs,
}: FontJob): BakedFont {
  if (!SUPPORTED_BPP.includes(bpp))
    throw new Error(`bpp must be 1, 2, 4, or 8 (got ${bpp})`);
  const oversized = sizes.find(size => size > FONT_SIZE_MAX);
  if (oversized !== undefined)
    throw new Error(
      `font "${family}" can't be baked at ${oversized}px: the largest font size is ${FONT_SIZE_MAX}px`,
    );
  const font = opentype.parse(fs.readFileSync(path).buffer);
  const extraCodepoints = resolveExtras(glyphs, extraGlyphs, textGlyphs).filter(
    codepoint => font.charToGlyphIndex(String.fromCodePoint(codepoint)) !== 0,
  );
  if (extraCodepoints.length > MAX_EXTRAS)
    throw new Error(
      `font "${family}" can't bake ${extraCodepoints.length} glyphs beyond ASCII: a font holds ${MAX_EXTRAS}`,
    );

  const bakedSizes: BakedFontSize[] = [];
  for (const pixelSize of sizes) {
    const scale = pixelSize / font.unitsPerEm;
    const baseline = Math.round(font.ascender * scale);
    const lineHeight = baseline + Math.round(-font.descender * scale);

    const bitmaps: Uint8Array[] = [];
    let bitmapLength = 0;
    /** Adds a glyph's bytes to the bitmap and points the glyph at them. */
    const append = (glyph: GlyphInfo, bytes: Uint8Array): GlyphInfo => {
      glyph.bitmapOffset = bytes.length > 0 ? bitmapLength : 0;
      bitmaps.push(bytes);
      bitmapLength += bytes.length;
      return glyph;
    };
    const dense: GlyphInfo[] = [];
    for (let codepoint = ASCII_FIRST; codepoint <= ASCII_LAST; codepoint++) {
      const bakedGlyph = bakeGlyph(
        font,
        codepoint,
        pixelSize,
        baseline,
        scale,
        bpp,
      ) || {
        glyph: {
          bitmapOffset: 0,
          width: 0,
          height: 0,
          xOffset: 0,
          yOffset: 0,
          advance: Math.round(pixelSize / 2),
          encoding: GLYPH_RAW,
        },
        bytes: new Uint8Array(0),
      };
      dense.push(append(bakedGlyph.glyph, bakedGlyph.bytes));
    }

    const extras: ExtraGlyph[] = [];
    for (const codepoint of extraCodepoints) {
      const bakedGlyph = bakeGlyph(
        font,
        codepoint,
        pixelSize,
        baseline,
        scale,
        bpp,
      );
      if (!bakedGlyph) continue;
      extras.push({
        codepoint,
        info: append(bakedGlyph.glyph, bakedGlyph.bytes),
      });
    }

    bakedSizes.push({
      pixelSize,
      lineHeight,
      baseline,
      first: ASCII_FIRST,
      last: ASCII_LAST,
      bpp,
      dense,
      extras,
      bitmap: Buffer.concat(bitmaps),
    });
  }
  return {family, path, sizes: bakedSizes};
}
