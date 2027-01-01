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

// Build-time image baker: PNG → premultiplied ARGB8888 (the default) or RGB565, the two formats
// the engine's image registry references by pointer (er_image_load / er_image_load_rgb565).
// Pure JS (pngjs) — no native deps, no Python. The engine scales at render time, so bake at
// whatever source resolution you want to ship.
import fs from 'node:fs';
import {PNG} from 'pngjs';

/** A baked image's pixel format. */
export type ImageFormat = 'argb8888' | 'rgb565';

/** An image to bake. */
export interface ImageJob {
  /** Path to the source image. */
  path: string;
  /** Asset name an <Image source>/imageName looks up. */
  name: string;
  format?: ImageFormat;
}

/** A baked image: premultiplied ARGB8888 words, or RGB565. */
export interface BakedImage {
  name: string;
  width: number;
  height: number;
  format: ImageFormat;
  pixels: Uint32Array | Uint16Array;
}

const RGBA_BYTES = 4;
const CHANNEL_MAX = 255;
const CHANNEL_ROUND = 127;
const RGB565_RED_BLUE_MAX = 31;
const RGB565_GREEN_MAX = 63;

/**
 * Decodes an image and returns its baked pixels.
 *
 * The default format is premultiplied ARGB8888 (row-major, 0xAARRGGBB). Pass format 'rgb565' to bake
 * 16-bit RGB565 instead — half the flash and half the source-read bandwidth on every repaint,
 * meant for opaque full-screen backgrounds. RGB565 has no alpha channel, so a source image with
 * any non-opaque pixel is rejected with an error rather than silently dropping its transparency.
 */
export function bakeImage({
  path,
  name,
  format = 'argb8888',
}: ImageJob): BakedImage {
  if (!/\.png$/i.test(path)) {
    throw new Error(
      `image "${path}": only PNG is supported by the baker (convert to PNG, or extend bake-image.mts)`,
    );
  }
  if (format !== 'argb8888' && format !== 'rgb565') {
    throw new Error(
      `image "${name}": unknown format "${format}" (expected "argb8888" or "rgb565")`,
    );
  }
  const png = PNG.sync.read(fs.readFileSync(path));
  const {width, height, data} = png; // data = RGBA, 8-bit, row-major

  if (format === 'rgb565') {
    const pixels = new Uint16Array(width * height);
    for (let pixel = 0; pixel < width * height; pixel++) {
      const red = data[pixel * RGBA_BYTES];
      const green = data[pixel * RGBA_BYTES + 1];
      const blue = data[pixel * RGBA_BYTES + 2];
      const alpha = data[pixel * RGBA_BYTES + 3];
      if (alpha !== CHANNEL_MAX) {
        const x = pixel % width;
        const y = (pixel - x) / width;
        throw new Error(
          `image "${name}": rgb565 requires a fully opaque source, but pixel (${x},${y}) has alpha ${alpha} — ` +
            `flatten the art onto its background, or keep the default argb8888 format`,
        );
      }
      // Round-to-nearest 8→5/6/5 bit reduction (the engine bit-replicates back on expand).
      const red5 = Math.round((red * RGB565_RED_BLUE_MAX) / CHANNEL_MAX);
      const green6 = Math.round((green * RGB565_GREEN_MAX) / CHANNEL_MAX);
      const blue5 = Math.round((blue * RGB565_RED_BLUE_MAX) / CHANNEL_MAX);
      pixels[pixel] = ((red5 << 11) | (green6 << 5) | blue5) & 0xffff;
    }
    return {name, width, height, format, pixels};
  }

  const pixels = new Uint32Array(width * height);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const red = data[pixel * RGBA_BYTES];
    const green = data[pixel * RGBA_BYTES + 1];
    const blue = data[pixel * RGBA_BYTES + 2];
    const alpha = data[pixel * RGBA_BYTES + 3];
    // Premultiply the color channels by alpha (round-to-nearest) — the engine's image format.
    const premultipliedRed = Math.floor(
      (red * alpha + CHANNEL_ROUND) / CHANNEL_MAX,
    );
    const premultipliedGreen = Math.floor(
      (green * alpha + CHANNEL_ROUND) / CHANNEL_MAX,
    );
    const premultipliedBlue = Math.floor(
      (blue * alpha + CHANNEL_ROUND) / CHANNEL_MAX,
    );
    pixels[pixel] =
      ((alpha << 24) |
        (premultipliedRed << 16) |
        (premultipliedGreen << 8) |
        premultipliedBlue) >>>
      0;
  }
  return {name, width, height, format, pixels};
}

const ALPHA_SHIFT = 24;

/** An image's name as a key of assets.config.js, quoted when it is not an identifier. */
const configKey = (name: string) =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name);

let lastOpaqueWarning: string | null = null; // dev loops re-bake on every save

/**
 * Bakes every image, and warns about the opaque ones left at the default format: a 16-bit panel
 * draws them slower than an RGB565 bake. Setting either format in assets.config.js silences it.
 * An unchanged warning is not repeated.
 */
export function bakeImages(
  jobs: ImageJob[],
  log: (text: string) => void = console.warn,
): BakedImage[] {
  const bakedImages = jobs.map(job => bakeImage(job));
  const opaqueByDefault = bakedImages.filter(
    (baked, index) =>
      jobs[index].format === undefined &&
      (baked.pixels as Uint32Array).every(
        pixel => pixel >>> ALPHA_SHIFT === CHANNEL_MAX,
      ),
  );
  const text =
    opaqueByDefault.length === 0
      ? null
      : `embedded-react: ${opaqueByDefault.length} image(s) have no transparent pixels and are baked as ` +
        `ARGB8888, which a 16-bit panel draws slower than RGB565:\n` +
        opaqueByDefault
          .map(baked => `  - ${baked.name} (${baked.width}x${baked.height})`)
          .join('\n') +
        `\nFor a 16-bit panel, set this in assets.config.js, or format: 'argb8888' to keep full colour:\n` +
        `  images: {\n` +
        opaqueByDefault
          .map(baked => `    ${configKey(baked.name)}: {format: 'rgb565'},`)
          .join('\n') +
        `\n  }`;
  if (text && text !== lastOpaqueWarning) log(text);
  lastOpaqueWarning = text;
  return bakedImages;
}
