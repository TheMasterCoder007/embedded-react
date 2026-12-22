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

import {mkdirSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

import {compilePackage, packPackage, readApp} from '../../aot/compile.mts';
import {bakeAssetPackBytes} from '../../assets/index.mts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../../..');
const FIXTURES = join(HERE, '../erb-frames/fixtures');
const OUT_DIR = join(ROOT, 'tools/erb-fuzz/corpus/seeds');

// As erb-frames.mts compiles it to fit the engine's default vector nodes.
const LIST_CAPS: Record<string, number> = {'svg-rows': 4};

// The size a seed's imported fonts are baked at: large enough to be stored as runs, small enough to keep.
const FONT_SIZE = 48;

/** One package to compile into the corpus. */
interface Seed {
  name: string;
  file: string;
  listCap?: number;
  release?: boolean;
}

const fixtures: Seed[] = readdirSync(FIXTURES)
  .filter(file => file.endsWith('.tsx') && !file.endsWith('.d.ts'))
  .map(file => basename(file, '.tsx'))
  .map(name => ({
    name,
    file: join(FIXTURES, `${name}.tsx`),
    listCap: LIST_CAPS[name],
  }));

const SEEDS: Seed[] = [
  ...fixtures,
  // A package with no debug table takes another path through the loader and the error screen.
  {
    name: 'counter-release',
    file: join(FIXTURES, 'counter.tsx'),
    release: true,
  },
  {
    name: 'watch-face',
    file: join(ROOT, 'demos/watch-face/App.tsx'),
  },
  {
    name: 'thermostat',
    file: join(ROOT, 'demos/thermostat/App.jsx'),
  },
];

/** Compiles one seed to its package's bytes. */
async function compileSeed(seed: Seed): Promise<Uint8Array> {
  const sourceDirectory = dirname(seed.file);
  const app = await readApp(seed.file);
  const packaged = compilePackage(app.source, seed.name, {
    ...app.options,
    listCap: seed.listCap,
    release: seed.release,
  });
  const images = packaged.images.map(image => ({
    name: image.name,
    path: resolve(sourceDirectory, image.importPath),
  }));
  // A family with no file is the firmware's own.
  const fonts = packaged.fonts.flatMap(({family, importPath}) =>
    importPath
      ? [
          {
            family,
            path: resolve(sourceDirectory, importPath),
            sizes: [FONT_SIZE],
          },
        ]
      : [],
  );
  const assets =
    images.length || fonts.length
      ? bakeAssetPackBytes({images, fonts})
      : undefined;
  return packPackage(packaged, assets).bytes;
}

rmSync(OUT_DIR, {recursive: true, force: true});
mkdirSync(OUT_DIR, {recursive: true});
for (const seed of SEEDS) {
  const bytes = await compileSeed(seed);
  writeFileSync(join(OUT_DIR, `${seed.name}.erpkg`), bytes);
  console.log(`${seed.name}: ${bytes.length} B`);
}
