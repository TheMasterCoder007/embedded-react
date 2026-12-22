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

// Finds where a line of an esbuild bundle came from, so a build warning can name the app's own file and line.
import {readFileSync} from 'node:fs';
import {SourceMap} from 'node:module';
import {dirname, relative, resolve} from 'node:path';

/**
 * Names the place a position in some source stands for, as `src/App.tsx:12:5`. Lines count from 1 and columns
 * from 0, as Babel's do. Null when it isn't known.
 */
export type Locate = (line: number, column: number) => string | null;

/** The esbuild options that write the map a locator reads. The bundle itself is unchanged by them. */
export const POSITION_MAP = {
  sourcemap: 'external',
  sourcesContent: false,
} as const;

/** A place in a file, as an editor reads it: relative to the current directory, line and column from 1. */
export const formatPosition = (
  path: string,
  line: number,
  column: number,
): string =>
  `${relative(process.cwd(), path).replace(/\\/g, '/')}:${line}:${column + 1}`;

/**
 * A locator for a bundle, from its source map.
 *
 * @param map        The map's JSON.
 * @param directory  The directory the map's paths are relative to.
 * @returns The locator.
 */
export function bundleLocator(map: string, directory: string): Locate {
  const sourceMap = new SourceMap(JSON.parse(map));
  return (line, column) => {
    const entry = sourceMap.findEntry(line - 1, column);
    return 'originalSource' in entry && entry.originalSource
      ? formatPosition(
          resolve(directory, entry.originalSource),
          entry.originalLine + 1,
          entry.originalColumn,
        )
      : null;
  };
}

/** The map esbuild writes beside a bundle. */
export const positionMapPath = (bundlePath: string): string =>
  `${bundlePath}.map`;

/**
 * A locator for a bundle esbuild wrote with POSITION_MAP.
 *
 * @param bundlePath  The bundle.
 * @returns The locator.
 */
export const readBundleLocator = (bundlePath: string): Locate =>
  bundleLocator(
    readFileSync(positionMapPath(bundlePath), 'utf8'),
    dirname(bundlePath),
  );
