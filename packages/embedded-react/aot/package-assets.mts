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

/*
 * Bakes a compiled app's assets into its package's asset pack: the images it shows, and each imported font at
 * the sizes its text is drawn at. Checks the app's text against what was baked.
 */

import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {bakeFont} from '../assets/bake-font.mts';
import {bakeImages} from '../assets/bake-image.mts';
import {emitAssetPack} from '../assets/emit-pack.mts';
import {resolveBuiltinSizes, resolveFontJobs} from '../assets/font-config.mts';
import {analyzeFontSizes, warnFontSizes} from '../assets/font-sizes.mts';
import {
  BUILTIN_FAMILY,
  textCodepoints,
  warnMissingGlyphs,
} from '../assets/glyph-coverage.mts';
import type {FontJob} from '../assets/bake-font.mts';
import type {Locate} from '../assets/bundle-positions.mts';
import type {ImageJob} from '../assets/bake-image.mts';
import type {AssetsConfig} from '../assets/font-config.mts';
import type {PackageResult} from './compiler/package/assemble.mts';
import type {Limits} from './size-report.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A package's baked assets. */
export interface PackageAssets {
  /** The asset pack, or nothing when the app has no assets. */
  assetPack: Uint8Array | undefined;
  imageJobs: ImageJob[];
  fontJobs: FontJob[];
  /** The sizes the app's text is drawn at in the built-in font. */
  builtinSizes: number[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Bakes the images and fonts a compiled app reaches. Throws when a file is missing.
 *
 * @param result  The compiled app.
 * @param source  The app's source, which the glyph check reads.
 * @param appDirectory  The directory the app's imports are relative to.
 * @param assetsConfig  The app's assets.config.js.
 * @param locate  Names the file and line a position in `source` stands for.
 * @param limits  The firmware's limits, when the build has them. The caller checks the fonts against them
 *   (compareNeeds), so a limit they state is not warned about here.
 *
 * @returns The pack, and what went into it.
 */
export function bakePackageAssets(
  result: PackageResult,
  source: string,
  appDirectory: string,
  assetsConfig: AssetsConfig = {},
  locate?: Locate,
  limits: Limits | null = null,
): PackageAssets {
  const imageJobs: ImageJob[] = result.images.map(image => ({
    name: image.name,
    path: resolve(appDirectory, image.importPath),
    format: assetsConfig.images?.[image.name]?.format,
  }));
  for (const job of imageJobs) {
    if (!existsSync(job.path)) {
      throw new Error(
        `AOT: <Image> asset "${job.name}" not found at ${job.path}`,
      );
    }
  }

  // A family with a size the compiler can't know takes every size the source names too.
  const used = analyzeFontSizes(source, locate);
  const usedBy = new Map<string, number[]>();
  const textGlyphs = textCodepoints(source, {jsx: true});
  const fontJobs: FontJob[] = [];
  for (const font of result.fonts) {
    const sizes = font.openSizes
      ? [...new Set([...font.sizes, ...used.sizes])].sort(
          (left, right) => left - right,
        )
      : font.sizes;
    if (font.family === '') {
      usedBy.set(BUILTIN_FAMILY, sizes);
    }
    if (font.importPath === null) continue;

    const path = resolve(appDirectory, font.importPath);
    if (!existsSync(path)) {
      throw new Error(`AOT: font "${font.family}" not found at ${path}`);
    }

    const [job] = resolveFontJobs(
      new Map([[font.family, path]]),
      assetsConfig.fonts,
      sizes,
      textGlyphs,
    );
    usedBy.set(font.family, sizes);
    fontJobs.push(job);
  }

  const bakedFonts = fontJobs.map(job => bakeFont(job));
  warnMissingGlyphs({
    source,
    jsx: true,
    fonts: bakedFonts,
    withBuiltin: usedBy.has(BUILTIN_FAMILY),
  });
  warnFontSizes({
    used: {...used, sizes: []},
    fonts: bakedFonts,
    usedBy,
    builtinSizes: resolveBuiltinSizes(assetsConfig),
    maxSizes: limits?.ERUI_MAX_FONT_SIZES === undefined ? undefined : Infinity,
    maxFamilies:
      limits?.ERUI_MAX_FONT_FAMILIES === undefined ? undefined : Infinity,
  });

  return {
    assetPack:
      imageJobs.length || bakedFonts.length
        ? emitAssetPack({
            images: bakeImages(imageJobs),
            fonts: bakedFonts,
          })
        : undefined,
    imageJobs,
    fontJobs,
    builtinSizes: usedBy.get(BUILTIN_FAMILY) ?? [],
  };
}
