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

// Every bundler finds the app's own file and line for a position in its bundle, through what its loaders did to the
// file first. The bundle here is the split packer's app chunk, with and without the persist transform.
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {readApp} from '../../aot/app-files.mts';
import {bakePackageAssets} from '../../aot/package-assets.mts';
import {compilePackage} from '../../aot/compile.mts';
import {bundleAppSource} from '../../hotreload/pack-split.mts';
import {buildApp} from '../../sim-server.mts';
import {analyzeFontSizes} from '../font-sizes.mts';

const PACKAGE_DIRECTORY = resolve(import.meta.dirname, '../..');
const NODE_PATHS = [resolve(PACKAGE_DIRECTORY, 'node_modules')];
const SCREEN = {screen: {width: 800, height: 480}};

const FILES: Record<string, string> = {
  'index.jsx': `import {AppRegistry} from 'embedded-react';
import {App} from './App';
AppRegistry.registerComponent('app', () => App);
`,
  'App.tsx': `import {useState} from 'react';
import {Text, View} from 'embedded-react';
import {Readout} from './parts/Readout';

export function App() {
  const [count, setCount] = useState(0);
  return (
    <View onPress={() => setCount(count + 1)}>
      <Readout value={count} />
      <Text style={{color: '#ffffff', fontSize: 501}}>{count}</Text>
    </View>
  );
}
`,
  'parts/Readout.tsx': `import {Text} from 'embedded-react';

const TYPE = {huge: 640};

export function Readout({value}: {value: number}) {
  return <Text style={{fontSize: TYPE.huge}}>{value}</Text>;
}
`,
};

/** The places FILES draws text past the limit, each after the app's folder. */
const PLACES = ['App.tsx:10:39', 'parts/Readout.tsx:6:24'];

describe('positions in a bundle', () => {
  let folder: string;

  beforeEach(() => {
    folder = realpathSync(mkdtempSync(join(tmpdir(), 'er-positions-')));
    mkdirSync(join(folder, 'parts'));
    for (const [path, source] of Object.entries(FILES)) {
      writeFileSync(join(folder, path), source);
    }
  });
  afterEach(() => rmSync(folder, {recursive: true}));

  /** Positions with everything before the app's folder cut off. */
  const inApp = (positions: (string | null)[]): (string | null)[] =>
    positions
      .map(
        position => position?.split(`${folder.split('/').at(-1)}/`)[1] ?? null,
      )
      .sort();

  it.each([false, true])(
    "lead to the app's own lines, persist transform %s",
    async persist => {
      const {source, locate} = await bundleAppSource({
        entry: join(folder, 'index.jsx'),
        projectRoot: folder,
        nodePaths: NODE_PATHS,
        persist,
      });
      const {oversized} = analyzeFontSizes(source, locate);
      expect(source).not.toContain('sourceMappingURL');
      expect(inApp(oversized.map(entry => entry.position))).toEqual(PLACES);
    },
  );

  it('are in the warning an export prints, and the export has no map', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const outDir = join(folder, 'out');
    await buildApp({
      entry: join(folder, 'index.jsx'),
      projectRoot: folder,
      libSrc: resolve(PACKAGE_DIRECTORY, 'src/embedded-react/index.js'),
      nodePaths: NODE_PATHS,
      outDir,
    });
    const text = warn.mock.calls.flat().join('\n');
    warn.mockRestore();
    for (const place of PLACES) expect(text).toContain(place);
    expect(existsSync(join(outDir, 'app.js.map'))).toBe(false);
    expect(readFileSync(join(outDir, 'app.js'), 'utf8')).not.toContain(
      'sourceMappingURL',
    );
  });

  it("are the Flow B app's own lines, in each of its files", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = await readApp(join(folder, 'App.tsx'));
    const result = compilePackage(app.source, 'app', {
      ...app.options,
      ...SCREEN,
    });
    bakePackageAssets(result, app.text, folder, {}, app.locate);
    const text = warn.mock.calls.flat().join('\n');
    warn.mockRestore();
    for (const place of PLACES) expect(text).toContain(place);
    expect(text).toContain('2 font size(s) are past the 500px limit');
  });
});
