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

// Regenerates the engine's built-in font (engine/font/font_data.c) from assets/fonts/Inter-Regular.ttf
// using the same JS bakers as app assets — this is the single source of truth for the built-in font
// (there is no Python step). font_registry.c falls back to er_font_inter_sizes[] for any text without a
// matching custom family.
//
//   cd packages/embedded-react && npm run build:builtin-font
//
// Regenerating changes glyph metrics slightly vs a prior rasterizer, so re-run the engine text tests
// (test_text, yoga_parity) and re-flash to eyeball on-device after changing it.
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFileSync} from 'node:fs';
import {
  bakeFont,
  BUILTIN_DEFAULT_SIZES,
  BUILTIN_EXTRAS,
  BUILTIN_SIZES,
} from './bake-font.mts';
import {emitBuiltinFont} from './emit-c.mts';

const here = dirname(fileURLToPath(import.meta.url)); // packages/embedded-react/assets
const repoRoot = resolve(here, '../../..');
const FONT_PATH = resolve(repoRoot, 'assets/fonts/Inter-Regular.ttf');
const OUTPUT_PATH = resolve(repoRoot, 'engine/font/font_data.c');
const BITS_PER_PIXEL = 4;

// The built-in covers printable ASCII plus a fixed set of common symbols (degrees, arrows, math,
// punctuation, etc.) the UI components rely on — kept stable across regenerations. The set lives in
// bake-font.mts as BUILTIN_EXTRAS — with BUILTIN_SIZES alongside it — so the build-time coverage
// checks report against what is actually baked here.
const SIZES = BUILTIN_SIZES;

const font = bakeFont({
  path: FONT_PATH,
  family: 'Inter',
  sizes: [...SIZES],
  bpp: BITS_PER_PIXEL,
  glyphs: BUILTIN_EXTRAS,
});
writeFileSync(
  OUTPUT_PATH,
  emitBuiltinFont({
    font,
    symbol: 'inter',
    sourceName: 'Inter-Regular.ttf',
    defaultSizes: BUILTIN_DEFAULT_SIZES,
  }),
);

const bitmapBytes = font.sizes.reduce(
  (total, size) => total + size.bitmap.length,
  0,
);
console.log(
  `Regenerated ${OUTPUT_PATH}\n  ${SIZES.length} sizes [${SIZES.join(',')}], bpp ${BITS_PER_PIXEL}, ${font.sizes[0].extras.length} extra glyphs, ${bitmapBytes} bitmap bytes`,
);
