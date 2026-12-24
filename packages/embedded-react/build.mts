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

// Bundles a demo (React app + reconciler + host config) into a single classic (IIFE) script that
// QuickJS can run with a plain JS_Eval, and bakes the images/fonts the demo imports into a generated
// C translation unit (dist/assets.generated.c) exposing er_register_assets(). Globals the bundle
// expects at runtime (NativeUI, screen, console, timer shims) are provided by the C host (e.g.,
// examples/linux/main_js.c); the example firmware compiles the generated assets and calls
// er_register_assets() at boot.
//
// Demos live in the top-level demos/ folder, one folder per demo. Pick one with:
//   npm run build                 # default demo (thermostat)
//   npm run build -- marine-dash  # a specific demo by folder name
// Outputs are always dist/app.bundle.js + dist/assets.generated.{c,h} — the single "active" app the
// example hosts pick up.
import {build} from 'esbuild';
import type {Plugin} from 'esbuild';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {dirname, resolve, basename} from 'node:path';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {bakeAssets} from './assets/index.mts';
import {resolveBuiltinSizes, resolveFontJobs} from './assets/font-config.mts';
import {textCodepoints} from './assets/glyph-coverage.mts';
import type {AssetsConfig} from './assets/font-config.mts';
import {POSITION_MAP, readBundleLocator} from './assets/bundle-positions.mts';
import {analyzeFontSizes} from './assets/font-sizes.mts';
import {imageAssetName, registerSvgVectorLoader} from './assets/svg-loader.mts';
import {loadAppFile, loadDependencyFile} from './aot/app-file-loader.mts';
import {demoFile} from './aot/demo-file.mts';

const here = dirname(fileURLToPath(import.meta.url)); // packages/embedded-react
const repoRoot = resolve(here, '../..');
const demosDir = resolve(repoRoot, 'demos');
const libEntry = resolve(here, 'src/embedded-react/index.js');
const nodeModules = resolve(here, 'node_modules');
const distDir = resolve(here, 'dist');

const DEFAULT_DEMO = 'thermostat';
const demo = process.argv[2] || process.env.DEMO || DEFAULT_DEMO;
const demoDir = resolve(demosDir, demo);
const entry = demoFile(demoDir, 'index');

if (!existsSync(entry)) {
  const available = existsSync(demosDir)
    ? readdirSync(demosDir, {withFileTypes: true})
        .filter(entry => entry.isDirectory())
        .map(entry => entry.name)
    : [];
  console.error(`Demo "${demo}" not found (expected ${entry}).`);
  console.error(`Available demos: ${available.join(', ') || '(none)'}`);
  process.exit(1);
}

// Asset discovery is import-driven: an `import x from './x.png'` (image) or `import F from './F.ttf'`
// (font) is intercepted here. The import resolves to the asset's NAME (its file basename) — the
// string an <Image source>/imageName looks up, or the family a fontFamily uses — and the path is
// recorded, so it gets baked below. Only what the app imports is baked.
const images = new Map<string, string>(); // name -> path
const fonts = new Map<string, string>(); // family -> path
const assetPlugin: Plugin = {
  name: 'embedded-react-assets',
  setup(pluginBuild) {
    // The demo's own files give its native modules their signatures, and so do a package's.
    pluginBuild.onLoad({filter: /\.(jsx?|tsx?)$/}, args =>
      args.path.startsWith(demoDir)
        ? loadAppFile(args.path)
        : loadDependencyFile(args.path),
    );
    pluginBuild.onLoad({filter: /\.(png|jpe?g|webp|gif|bmp)$/i}, args => {
      const name = imageAssetName(args.path);
      images.set(name, args.path);
      return {
        contents: `module.exports = ${JSON.stringify(name)};`,
        loader: 'js',
      };
    });
    pluginBuild.onLoad({filter: /\.(ttf|otf)$/i}, args => {
      const family = basename(args.path).replace(/\.[^.]+$/, '');
      fonts.set(family, args.path);
      return {
        contents: `module.exports = ${JSON.stringify(family)};`,
        loader: 'js',
      };
    });
    registerSvgVectorLoader(pluginBuild, (name, svgPath) =>
      images.set(name, svgPath),
    );
  },
};

const bundlePath = resolve(distDir, 'app.bundle.js');
await build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  outfile: bundlePath,
  platform: 'neutral',
  target: 'es2020',
  jsx: 'automatic',
  // Demos live outside the embedded-react package, so the package self-reference doesn't resolve for
  // them: map the bare `embedded-react` import to the library source and let the demo's bare deps
  // (react, react-reconciler) resolve from this package's node_modules. (The library's own internal
  // imports still resolve relatively / from node_modules as before.)
  // Pin React to THIS package's copy: a demo/consumer project may carry its own node_modules
  // (e.g., after `npm install` for device-dev deps), and esbuild resolving `react` from there while
  // the library resolves its copy from here yields two React instances — the hook dispatcher is
  // null and every component throws. One copy, always.
  alias: {
    'embedded-react': libEntry,
    react: resolve(nodeModules, 'react'),
    'react-reconciler': resolve(nodeModules, 'react-reconciler'),
    scheduler: resolve(nodeModules, 'scheduler'),
  },
  nodePaths: [nodeModules],
  plugins: [assetPlugin],
  // Production React: smaller and avoids dev-only warning machinery that needs more shims.
  define: {'process.env.NODE_ENV': '"production"'},
  legalComments: 'none',
  logLevel: 'info',
  ...POSITION_MAP,
});

console.log(`Bundled demo "${demo}" -> dist/app.bundle.js`);

// --- Bake imported assets ---------------------------------------------------------------------
// Fonts are pre-rasterized at fixed sizes (the engine has no runtime rasterizer), so bake exactly the
// fontSize values the bundle uses — constants and token scales folded, not just literals. A size that
// only exists at runtime can't be discovered; the bake reports those rather than snapping silently.
const bundleSource = readFileSync(bundlePath, 'utf8');
const usedSizes = analyzeFontSizes(bundleSource, readBundleLocator(bundlePath));

// Optional per-demo overrides: demos/<demo>/assets.config.js
//   export default { fonts: { 'Family': { sizes: [..], bpp: 4, glyphs: 'ascii'|'common'|[cps],
//                                         extraGlyphs: '°±' } } }
let config: AssetsConfig = {};
const configPath = resolve(demoDir, 'assets.config.js');
if (existsSync(configPath)) {
  config = (await import(pathToFileURL(configPath).href)).default || {};
}
const fontConfig = config.fonts || {};
const builtinSizes = resolveBuiltinSizes(config);
const imageConfig = config.images || {};

const fontJobs = resolveFontJobs(
  fonts,
  fontConfig,
  usedSizes.sizes,
  textCodepoints(bundleSource),
);
const imageJobs = [...images.entries()].map(([name, path]) => ({
  path,
  name,
  format: imageConfig[name]?.format,
}));

const summary = bakeAssets({
  images: imageJobs,
  fonts: fontJobs,
  outDir: distDir,
  source: bundleSource,
  usedSizes,
  builtinSizes,
});
const fontDescription = fontJobs.length
  ? fontJobs
      .map(font => `${font.family}@[${font.sizes.join(',')}]x${font.bpp}bpp`)
      .join(', ')
  : 'none';
console.log(
  `Baked ${summary.images} image(s), ${summary.fonts} font size(s) -> dist/assets.generated.c\n` +
    `  fonts: ${fontDescription}`,
);
