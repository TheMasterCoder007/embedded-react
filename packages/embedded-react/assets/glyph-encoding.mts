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

// Turns a glyph's coverage into the bytes the engine draws from (engine/include/font_bitmap.h).
//
// A raw glyph is its pixels, packed row by row, each row padded to a whole byte:
//   bpp 1 → 1 bit/px, MSB = leftmost, set when coverage >= 128
//   bpp 2 → 4 px/byte, value = round(cov*3/255)   (decoded as value*85)
//   bpp 4 → 2 px/byte, high nibble = left, value = round(cov*15/255)   (decoded as value*17)
//   bpp 8 → 1 byte/px, raw coverage
//
// A run-length glyph is a u16 offset per row, from the glyph's first byte, then the rows. A row is
// tokens that add up to the glyph's width:
//   00nnnnnn             n+1 empty pixels
//   01nnnnnn             n+1 solid pixels
//   10nnnnnn pixels      n+1 pixels, packed as in a raw row
//   110nnnnn nnnnnnnn    n+1 empty pixels
//   111nnnnn nnnnnnnn    n+1 solid pixels
// Rows are stored in order. A row the same as the one above it has that row's offset and no bytes.

/** How a glyph's bytes are stored: GlyphInfo's encoding (ERUI_GLYPH_RAW, ERUI_GLYPH_RLE). */
export const GLYPH_RAW = 0;
export const GLYPH_RLE = 1;

/** A glyph's bytes and how they are stored. */
export interface EncodedGlyph {
  encoding: number;
  bytes: Uint8Array;
}

/** A stretch of a row: a run of empty or solid pixels, or the partly covered ones between two runs. */
interface Segment {
  kind: 'empty' | 'solid' | 'mixed';
  start: number;
  length: number;
}

const BITS_PER_BYTE = 8;
const COVERAGE_MAX = 255;
const COVERAGE_THRESHOLD_1BPP = 128;

const TOKEN_SOLID = 0x40;
const TOKEN_PIXELS = 0x80;
const TOKEN_LONG_EMPTY = 0xc0;
const TOKEN_LONG_SOLID = 0xe0;
const TOKEN_LENGTH_MAX = 64;
const TOKEN_LONG_LENGTH_MAX = 8192;
// Starting a token takes the engine about as long as drawing this many pixels. Counting them as bytes too keeps
// small text from becoming many tiny tokens, which draw slower.
const TOKEN_COST_PIXELS = 4;
// The most a glyph's runs may take, against its raw bytes, to be worth reading as runs.
const RUNS_MAX_SHARE = 7 / 8;

const ROW_OFFSET_BYTES = 2;
const ROW_OFFSET_MAX = 0xffff;

/** Reduces 8-bit coverage to the levels a font of `bpp` holds. */
function quantize(coverage: Uint8Array, bpp: number): Uint8Array {
  if (bpp === BITS_PER_BYTE) return coverage;
  if (bpp === 1)
    return coverage.map(sample => (sample >= COVERAGE_THRESHOLD_1BPP ? 1 : 0));
  const maxLevel = (1 << bpp) - 1;
  return coverage.map(sample => Math.round((sample * maxLevel) / COVERAGE_MAX));
}

/** Packs levels at `bpp`, the first in the high bits, padded to a whole byte. */
function packLevels(levels: Uint8Array, bpp: number): Uint8Array {
  if (bpp === BITS_PER_BYTE) return levels;
  const pixelsPerByte = BITS_PER_BYTE / bpp;
  const packed = new Uint8Array(Math.ceil(levels.length / pixelsPerByte));
  levels.forEach((level, column) => {
    const slot = column % pixelsPerByte;
    packed[(column / pixelsPerByte) | 0] |=
      level << (BITS_PER_BYTE - bpp - slot * bpp);
  });
  return packed;
}

/** Splits a row into runs of empty and solid pixels, and what lies between them. */
function segmentsOf(row: Uint8Array, maxLevel: number): Segment[] {
  const segments: Segment[] = [];
  row.forEach((level, column) => {
    const kind = level === 0 ? 'empty' : level === maxLevel ? 'solid' : 'mixed';
    const last = segments.at(-1);
    if (last?.kind === kind) last.length++;
    else segments.push({kind, start: column, length: 1});
  });
  return segments;
}

const runBytes = (length: number): number =>
  length > TOKEN_LENGTH_MAX ? 2 : 1;

const pixelBytes = (length: number, bpp: number): number =>
  Math.ceil(length / TOKEN_LENGTH_MAX) +
  Math.ceil((length * bpp) / BITS_PER_BYTE);

/** Encodes one row at the least cost: each run is a token of its own, or part of the pixels around it. */
function encodeRow(row: Uint8Array, bpp: number): number[] {
  const segments = segmentsOf(row, (1 << bpp) - 1);
  const tokenCost = (TOKEN_COST_PIXELS * bpp) / BITS_PER_BYTE;
  // cost[count] is the least the first `count` segments cost; the last token starts at from[count].
  const cost = [0];
  const from = [0];
  const isRun = [false];
  for (let count = 1; count <= segments.length; count++) {
    const segment = segments[count - 1];
    cost[count] = Infinity;
    if (segment.kind !== 'mixed') {
      cost[count] = cost[count - 1] + runBytes(segment.length) + tokenCost;
      from[count] = count - 1;
      isRun[count] = true;
    }
    let pixels = 0;
    for (let first = count - 1; first >= 0; first--) {
      pixels += segments[first].length;
      const pixelCost = pixelBytes(pixels, bpp) + tokenCost;
      if (pixelCost >= cost[count]) break;
      if (cost[first] + pixelCost < cost[count]) {
        cost[count] = cost[first] + pixelCost;
        from[count] = first;
        isRun[count] = false;
      }
    }
  }

  const tokens: number[][] = [];
  for (let count = segments.length; count > 0; count = from[count]) {
    const {kind, start} = segments[from[count]];
    const last = segments[count - 1];
    const length = last.start + last.length - start;
    if (!isRun[count]) {
      const token: number[] = [];
      for (let done = 0; done < length; done += TOKEN_LENGTH_MAX) {
        const taken = Math.min(length - done, TOKEN_LENGTH_MAX);
        const pixels = row.subarray(start + done, start + done + taken);
        token.push(TOKEN_PIXELS | (taken - 1), ...packLevels(pixels, bpp));
      }
      tokens.push(token);
    } else if (length <= TOKEN_LENGTH_MAX) {
      tokens.push([(kind === 'solid' ? TOKEN_SOLID : 0) | (length - 1)]);
    } else {
      const control = kind === 'solid' ? TOKEN_LONG_SOLID : TOKEN_LONG_EMPTY;
      tokens.push([control | ((length - 1) >> 8), (length - 1) & 0xff]);
    }
  }
  return tokens.reverse().flat();
}

/** Encodes a glyph's rows as runs, or null when a row lies past what a row offset can reach. */
function encodeRuns(
  levels: Uint8Array,
  width: number,
  height: number,
  bpp: number,
): Uint8Array | null {
  if (width > TOKEN_LONG_LENGTH_MAX) return null;
  const offsets: number[] = [];
  const rows: number[] = [];
  const tableBytes = height * ROW_OFFSET_BYTES;
  let previous: Uint8Array | null = null;
  for (let row = 0; row < height; row++) {
    const rowLevels = levels.subarray(row * width, (row + 1) * width);
    if (previous && Buffer.compare(previous, rowLevels) === 0) {
      offsets.push(offsets[row - 1]);
      continue;
    }
    previous = rowLevels;
    const offset = tableBytes + rows.length;
    if (offset > ROW_OFFSET_MAX) return null;
    offsets.push(offset);
    rows.push(...encodeRow(rowLevels, bpp));
  }
  return Uint8Array.from([
    ...offsets.flatMap(offset => [offset & 0xff, offset >> 8]),
    ...rows,
  ]);
}

/**
 * Encodes a glyph as runs, or raw when runs would save too little.
 *
 * @param coverage  Row-major coverage, 0 to 255, width*height bytes.
 * @param width     Glyph width in pixels.
 * @param height    Glyph height in pixels.
 * @param bpp       Bits per pixel (1, 2, 4, or 8).
 */
export function encodeGlyph(
  coverage: Uint8Array,
  width: number,
  height: number,
  bpp: number,
): EncodedGlyph {
  const levels = quantize(coverage, bpp);
  const rowBytes = Math.ceil((width * bpp) / BITS_PER_BYTE);
  const raw = new Uint8Array(rowBytes * height);
  for (let row = 0; row < height; row++)
    raw.set(
      packLevels(levels.subarray(row * width, (row + 1) * width), bpp),
      row * rowBytes,
    );
  const runs = encodeRuns(levels, width, height, bpp);
  return runs && runs.length <= raw.length * RUNS_MAX_SHARE
    ? {encoding: GLYPH_RLE, bytes: runs}
    : {encoding: GLYPH_RAW, bytes: raw};
}
