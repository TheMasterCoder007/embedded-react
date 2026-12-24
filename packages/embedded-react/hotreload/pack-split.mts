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

// pack-split — build the vendor/app SPLIT of a Flow A app, for incremental hot reload.
//
// The monolithic packer (pack-app.mts) inlines react + react-reconciler + the embedded-react library
// together with the user's source into one ~1 MB bytecode blob. But the framework half never changes
// when you edit your app, so re-shipping and re-parsing it on every save is pure waste. pack-split cuts
// the bundle along the one seam that matters:
//
//   • vendor chunk — react, react/jsx-runtime, and the embedded-react library. Built once. It registers
//     those modules in `globalThis.__er_modules` and installs a `globalThis.require(id)` shim that the
//     app chunk resolves its imports through. ~94% of the bytecode, and stable across edits.
//   • app chunk — the user's own source, with react / react/jsx-runtime / embedded-react marked EXTERNAL
//     so esbuild emits `require(...)` calls instead of inlining them. ~6% of the bytecode; the only thing
//     that changes on a save.
//
// The flashed boot container carries BOTH (vendor section + app section); the device runs vendor first,
// then the app. A hot-reload frame carries only the app chunk — the device keeps the resident vendor and
// swaps just the app (a "soft reset"). Old monolithic containers still boot unchanged (emit-container's
// vendor section is optional), so this is backwards-compatible, and production behavior is identical.

import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {basename, dirname, resolve, relative} from 'node:path';
import {existsSync, statSync} from 'node:fs';
import type {BuildOptions, Plugin} from 'esbuild';
import type {Locate} from '../assets/bundle-positions.mts';
import type {AssetsReference} from '../assets/emit-container.mts';
import type {AssetsConfig} from '../assets/font-config.mts';

const require = createRequire(import.meta.url);
const loadEsbuild = (): typeof import('esbuild') => require('esbuild');

/** Asset name → file path, as the bundle's imports found them. */
type AssetPaths = Map<string, string>;

export interface PackVendorOptions {
  /** embedded-react library entry (aliased as 'embedded-react'). */
  libSrc: string;
  /** esbuild nodePaths (package + project node_modules). */
  nodePaths: string[];
  /** Dir holding the prebuilt sim wasm (used to compile bytecode). */
  simDir: string;
  /** Drop the source text and debug tables from the bytecode. */
  strip?: boolean;
}

export interface PackAppOptions extends PackVendorOptions {
  /** App entry (index.jsx/tsx). */
  entry: string;
  /** Project cwd (for assets.config.js + persist scoping). */
  projectRoot: string;
  /** Apply the useState→persist transform (dev hot reload preserves state). */
  persist?: boolean;
}

// QuickJS release the bytecode container targets — MUST match cli.mts's QJS_TAG, pack-app.mts, and the
// device loader.
const QJS_TAG = 'v0.15.0';

// The shared deps the app chunk resolve through the vendor registry instead of inlining.
export const VENDOR_EXTERNALS = [
  'react',
  'react/jsx-runtime',
  'embedded-react',
];

const esbuildCommon = (nodePaths: string[]) =>
  ({
    bundle: true,
    format: 'iife',
    platform: 'neutral',
    target: 'es2020',
    jsx: 'automatic',
    nodePaths,
    define: {'process.env.NODE_ENV': '"production"'},
    legalComments: 'none',
    logLevel: 'silent',
    write: false,
  }) satisfies BuildOptions;

/**
 * The vendor chunk's synthetic entry source: import the shared deps, register them in a runtime module
 * registry, and install the `require()` shim the app chunk resolves through. esbuild's `__require` helper
 * (emitted for the app chunk's external imports) finds this global `require` at runtime.
 */
function vendorEntrySource(): string {
  return `import * as React from 'react';
import * as JsxRuntime from 'react/jsx-runtime';
import * as EmbeddedReact from 'embedded-react';
const reg = (globalThis.__er_modules = globalThis.__er_modules || {});
reg['react'] = React;
reg['react/jsx-runtime'] = JsxRuntime;
reg['embedded-react'] = EmbeddedReact;
globalThis.require = function (id) {
  const m = reg[id];
  if (!m) throw new Error('embedded-react: module not in vendor registry: ' + id);
  return m;
};
`;
}

/**
 * Bundle the vendor chunk (react + reconciler + embedded-react lib) to a self-contained IIFE source.
 *
 * @returns The bundled JS source.
 */
export async function bundleVendorSource({
  libSrc,
  nodePaths,
}: Pick<PackVendorOptions, 'libSrc' | 'nodePaths'>): Promise<string> {
  const esbuild = loadEsbuild();
  const result = await esbuild.build({
    ...esbuildCommon(nodePaths),
    stdin: {
      contents: vendorEntrySource(),
      resolveDir: dirname(libSrc),
      sourcefile: 'vendor-entry.js',
      loader: 'js',
    },
    alias: {'embedded-react': libSrc},
  });
  return result.outputFiles[0].text;
}

/**
 * Build an asset-discovering esbuild plugin shared with the monolithic packer's behavior: image/font/svg
 * imports become bare string names (the bytes live in the ERPK pack). The app's own source gives its native modules
 * their signatures and, when persist is on, gets the useState→persist transform so state survives a live reload.
 */
function makeAssetPlugin({
  images,
  fonts,
  persist,
  projectRoot,
}: {
  images: AssetPaths;
  fonts: AssetPaths;
  persist: boolean;
  projectRoot: string;
}): Plugin {
  const assetName = (filePath: string) =>
    basename(filePath).replace(/\.[^.]+$/, '');
  return {
    name: 'embedded-react-assets',
    async setup(build) {
      const {imageAssetName, registerSvgVectorLoader} =
        await import('../assets/svg-loader.mts');
      const {shouldPersist, transformPersist} =
        await import('../persist-transform.mts');
      const {loadAppFile, loadDependencyFile} =
        await import('../aot/app-file-loader.mts');
      const normalizedProjectRoot = projectRoot.replace(/\\/g, '/');
      build.onLoad({filter: /\.(jsx?|tsx?)$/}, async args => {
        if (!shouldPersist(args.path, normalizedProjectRoot)) {
          return loadDependencyFile(args.path);
        }
        try {
          return await loadAppFile(
            args.path,
            persist
              ? (source: string) =>
                  transformPersist(
                    source,
                    relative(projectRoot, args.path).replace(/\\/g, '/'),
                  )
              : undefined,
          );
        } catch (error: any) {
          return {errors: [{text: `persist transform: ${error.message}`}]};
        }
      });
      build.onLoad({filter: /\.(png|jpe?g|webp|gif|bmp)$/i}, args => {
        const name = imageAssetName(args.path);
        images.set(name, args.path);
        return {
          contents: `module.exports = ${JSON.stringify(name)};`,
          loader: 'js',
        };
      });
      build.onLoad({filter: /\.(ttf|otf)$/i}, args => {
        const family = assetName(args.path);
        fonts.set(family, args.path);
        return {
          contents: `module.exports = ${JSON.stringify(family)};`,
          loader: 'js',
        };
      });
      registerSvgVectorLoader(build, (name, pngPath) =>
        images.set(name, pngPath),
      );
    },
  };
}

/**
 * Bundle the app chunk: the user's entry with the shared deps marked external (resolved at runtime through
 * the vendor registry). Returns the bundled source plus the discovered image/font maps for baking.
 */
export async function bundleAppSource({
  entry,
  projectRoot,
  nodePaths,
  persist = false,
}: Pick<
  PackAppOptions,
  'entry' | 'projectRoot' | 'nodePaths' | 'persist'
>): Promise<{
  source: string;
  images: AssetPaths;
  fonts: AssetPaths;
  /** Names the app's own file and line a position in the source came from. */
  locate: Locate;
}> {
  const {POSITION_MAP, bundleLocator} =
    await import('../assets/bundle-positions.mts');
  const esbuild = loadEsbuild();
  const images: AssetPaths = new Map();
  const fonts: AssetPaths = new Map();

  const result = await esbuild.build({
    ...esbuildCommon(nodePaths),
    entryPoints: [entry],
    external: VENDOR_EXTERNALS,
    plugins: [makeAssetPlugin({images, fonts, persist, projectRoot})],
    outfile: resolve(projectRoot, 'app.bundle.js'), // nothing is written; the map's paths are relative to it
    ...POSITION_MAP,
  });
  const output = (suffix: string) =>
    result.outputFiles.find(file => file.path.endsWith(suffix))!.text;
  return {
    source: output('.js'),
    images,
    fonts,
    locate: bundleLocator(output('.map'), projectRoot),
  };
}

/** Bake the discovered images/fonts into an ERPK asset pack (or null if there are none). */
async function bakeAssets({
  images,
  fonts,
  source,
  locate,
  projectRoot,
}: {
  images: AssetPaths;
  fonts: AssetPaths;
  source: string;
  locate: Locate;
  projectRoot: string;
}): Promise<Buffer | null> {
  const {bakeImage} = await import('../assets/bake-image.mts');
  const {bakeFont} = await import('../assets/bake-font.mts');
  const {resolveBuiltinSizes, resolveFontJobs} =
    await import('../assets/font-config.mts');
  const {analyzeFontSizes, warnFontSizes} =
    await import('../assets/font-sizes.mts');
  const {textCodepoints, warnMissingGlyphs} =
    await import('../assets/glyph-coverage.mts');
  const {emitAssetPack} = await import('../assets/emit-pack.mts');

  const usedSizes = analyzeFontSizes(source, locate);

  let config: AssetsConfig = {};
  const configPath = resolve(projectRoot, 'assets.config.js');
  if (existsSync(configPath))
    config =
      (
        await import(
          `${pathToFileURL(configPath).href}?t=${statSync(configPath).mtimeMs}`
        )
      ).default || {};
  const fontConfig = config.fonts || {};
  const builtinSizes = resolveBuiltinSizes(config);
  const imageConfig = config.images || {};

  const fontJobs = resolveFontJobs(
    fonts,
    fontConfig,
    usedSizes.sizes,
    textCodepoints(source),
  );
  const imageJobs = [...images.entries()].map(([name, path]) => ({
    path,
    name,
    format: imageConfig[name]?.format,
  }));
  const bakedImages = imageJobs.map(bakeImage);
  const bakedFonts = fontJobs.map(bakeFont);
  warnMissingGlyphs({source, fonts: bakedFonts});
  warnFontSizes({used: usedSizes, fonts: bakedFonts, builtinSizes});
  return bakedImages.length || bakedFonts.length
    ? emitAssetPack({images: bakedImages, fonts: bakedFonts})
    : null;
}

/**
 * Compile the vendor chunk to a QuickJS bytecode blob. Built once per dev session (it changes only when a
 * dependency changes), so the per-edit reload never re-ships it.
 */
export async function packVendor({
  libSrc,
  nodePaths,
  simDir,
  strip = false,
}: PackVendorOptions): Promise<{bytecode: Buffer; bytecodeLen: number}> {
  const {compileToBytecode} = await import('../qjsc-wasm.mts');
  const source = await bundleVendorSource({libSrc, nodePaths});
  const bytecode = await compileToBytecode(source, simDir, {strip});
  return {bytecode, bytecodeLen: bytecode.length};
}

/**
 * Compile the app chunk to a QuickJS bytecode blob and bake its assets. This is the only thing rebuilt on
 * each save — and the only thing a hot-reload frame carries.
 */
export async function packApp({
  entry,
  projectRoot,
  nodePaths,
  simDir,
  persist = false,
  strip = false,
}: PackAppOptions): Promise<{
  bytecode: Buffer;
  assetPack: Buffer | null;
  bytecodeLen: number;
  assetsLen: number;
}> {
  const {compileToBytecode} = await import('../qjsc-wasm.mts');
  const {source, images, fonts, locate} = await bundleAppSource({
    entry,
    projectRoot,
    nodePaths,
    persist,
  });
  const bytecode = await compileToBytecode(source, simDir, {strip});
  const assetPack = await bakeAssets({
    images,
    fonts,
    source,
    locate,
    projectRoot,
  });
  return {
    bytecode,
    assetPack,
    bytecodeLen: bytecode.length,
    assetsLen: assetPack ? assetPack.length : 0,
  };
}

/**
 * Assemble the flashed BOOT container: vendor + app + assets in one ERCF. The device runs vendor first
 * (installs the registry + require shim), registers assets, then runs the app. Used by `embedded-react
 * build` so the same firmware/artifact serves both production and hot reload.
 */
export function emitBootContainer({
  vendorBytecode,
  appBytecode,
  assetPack,
}: {
  vendorBytecode: Uint8Array;
  appBytecode: Uint8Array;
  assetPack?: Uint8Array | null;
}): Promise<Buffer> {
  return emit({bytecode: appBytecode, vendorBytecode, assetPack});
}

/**
 * Assemble a hot-reload APP frame: the app chunk + its assets, NO vendor. The device keeps the resident
 * vendor and swaps just the app (soft reset). This is the ~64 KB that travels on each save. With an assets
 * reference in place of the pack, the device uses the pack it already holds.
 */
export function emitAppFrame({
  appBytecode,
  assetPack,
  assetsReference,
}: {
  appBytecode: Uint8Array;
  assetPack?: Uint8Array | null;
  assetsReference?: AssetsReference | null;
}): Promise<Buffer> {
  return emit({bytecode: appBytecode, assetPack, assetsReference});
}

// emitBootContainer/emitAppFrame are async (emit() dynamically imports the emitter) — callers await them.
async function emit(options: {
  bytecode: Uint8Array;
  vendorBytecode?: Uint8Array;
  assetPack?: Uint8Array | null;
  assetsReference?: AssetsReference | null;
}): Promise<Buffer> {
  const {emitContainer} = await import('../assets/emit-container.mts');
  return emitContainer({...options, qjsTag: QJS_TAG});
}

export {QJS_TAG};
