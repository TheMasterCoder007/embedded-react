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

import {resolve} from 'node:path';
import opentype from 'opentype.js';
import {readFileSync} from 'node:fs';
import {describe, it, expect} from 'vitest';
import {
  encodeGlyph,
  GLYPH_RAW,
  GLYPH_RLE,
  type EncodedGlyph,
} from '../glyph-encoding.mts';
import {rasterize} from '../rasterize.mts';

const INTER = resolve(
  import.meta.dirname,
  '../../../../assets/fonts/Inter-Regular.ttf',
);
const SUPPORTED_BPP = [1, 2, 4, 8];

/** Reads `count` packed levels. */
function unpack(bytes: Uint8Array, bpp: number, count: number): number[] {
  return Array.from({length: count}, (_, pixel) => {
    const bit = pixel * bpp;
    return (bytes[bit >> 3] >> (8 - bpp - (bit % 8))) & ((1 << bpp) - 1);
  });
}

/** Reads a glyph back to levels, row by row, as the engine does. */
function decode(
  {encoding, bytes}: EncodedGlyph,
  width: number,
  height: number,
  bpp: number,
): number[][] {
  const rowBytes = Math.ceil((width * bpp) / 8);
  return Array.from({length: height}, (_, row) => {
    if (encoding === GLYPH_RAW)
      return unpack(bytes.subarray(row * rowBytes), bpp, width);
    let at = bytes[row * 2] | (bytes[row * 2 + 1] << 8);
    const levels: number[] = [];
    while (levels.length < width) {
      const control = bytes[at++];
      const length = (control & 0x3f) + 1;
      const solid = (1 << bpp) - 1;
      if (control >= 0xc0) {
        const run = (((control & 0x1f) << 8) | bytes[at++]) + 1;
        levels.push(...Array(run).fill(control & 0x20 ? solid : 0));
      } else if (control >= 0x80) {
        levels.push(...unpack(bytes.subarray(at), bpp, length));
        at += Math.ceil((length * bpp) / 8);
      } else {
        levels.push(...Array(length).fill(control & 0x40 ? solid : 0));
      }
    }
    return levels;
  });
}

/** The levels 8-bit coverage is stored as, row by row. */
function levelsOf(
  coverage: Uint8Array,
  width: number,
  height: number,
  bpp: number,
): number[][] {
  return Array.from({length: height}, (_, row) =>
    Array.from(coverage.subarray(row * width, (row + 1) * width), sample =>
      bpp === 1
        ? Number(sample >= 128)
        : Math.round((sample * ((1 << bpp) - 1)) / 255),
    ),
  );
}

describe('encodeGlyph', () => {
  it('reads back to the same pixels at every size and bpp', () => {
    const font = opentype.parse(readFileSync(INTER).buffer);
    for (const pixelSize of [12, 48, 200])
      for (const character of 'AgW@%8_|.')
        for (const bpp of SUPPORTED_BPP) {
          const {width, height, coverage} = rasterize(
            font.charToGlyph(character).getPath(0, pixelSize, pixelSize),
          );
          const encoded = encodeGlyph(coverage, width, height, bpp);
          expect(
            decode(encoded, width, height, bpp),
            `${character} at ${pixelSize}px, ${bpp} bpp`,
          ).toEqual(levelsOf(coverage, width, height, bpp));
        }
  });

  it('stores a row like the one above it once, and a long run in two bytes', () => {
    const width = 300;
    const height = 200;
    const solid = new Uint8Array(width * height).fill(255);
    const {encoding, bytes} = encodeGlyph(solid, width, height, 4);
    expect(encoding).toBe(GLYPH_RLE);
    expect(bytes.length).toBe(height * 2 + 2);
  });

  it('stores a glyph raw when runs take as many bytes', () => {
    const noise = Uint8Array.from(
      {length: 64 * 8},
      (_, pixel) => 50 + ((pixel * 37) % 150),
    );
    const {encoding, bytes} = encodeGlyph(noise, 64, 8, 4);
    expect(encoding).toBe(GLYPH_RAW);
    expect(bytes.length).toBe((64 * 8) / 2);
  });
});
