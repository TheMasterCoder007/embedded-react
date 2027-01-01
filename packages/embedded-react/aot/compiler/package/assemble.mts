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
 * A package's file assembly: the program section from the IR, the container around it, and the
 * resource report the build prints.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {
  SECTION_ASSETS_REFERENCE,
  SECTION_ASSET_PACK,
  SECTION_DEBUG,
  SECTION_PROGRAM,
  assetsReferenceOf,
  emitPackageContainer,
} from '../../../assets/emit-container.mts';
import {lowerApp} from '../lower.mts';
import {
  forgetLayout,
  linkedLayout,
  placeOfLine,
  relocateError,
} from '../link.mts';
import {FLAG_DEBUG, Resource, Table} from './format.mts';
import {lowerPackage} from './lower.mts';
import {panelNeeds} from './needs.mts';
import {writeDebugFile} from './debug-file.mts';
import {entryRuns} from './worst-case.mts';
import {writeDebug, writeProgram} from './writer.mts';
import type {SourceLayout} from '../link.mts';
import type {ResolvedOptions} from '../options.mts';
import type {IrBootAssumption} from '../ir/boot.mts';
import type {AssetImport, FontUse} from '../types.mts';
import type {PanelNeeds} from './needs.mts';
import type {EntryRun} from './worst-case.mts';
import type {Program, ProgramPanel, TableSize} from './writer.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** One panel's program, and the images and fonts it shows. */
export interface PanelProgram {
  program: Program;
  images: AssetImport[];
  fonts: FontUse[];
  /** What the compile assumed of its panel, which is the layout's check. */
  assumptions: IrBootAssumption[];
  /** The app's files, and where each one's lines are among the program's. */
  files: SourceLayout;
}

/** What one package compile produces before the assets are baked. */
export interface PackageResult {
  /** The program section. */
  program: Uint8Array;
  buildId: number;
  /** The debug section, left out of a release package. */
  debug: Uint8Array;
  /** app.erdbg, written beside the package in every build: the debug section's lines, the states and the nodes. */
  debugFile: string;
  /** A release build: the debug flag clear, and no debug section in the package. */
  release: boolean;
  panels: ProgramPanel[];
  /** What each panel's layout needs of the firmware, in the panels' order. */
  needs: PanelNeeds[];
  /** Each panel's entry points with their worst cases, each line in the file it names. */
  runs: FileRun[][];
  /** Each table's size in the program section. */
  tables: TableSize[];
  /** The image imports the package's asset pack has to hold. */
  images: AssetImport[];
  /** The fonts its text is drawn in, over every panel; the pack holds the imported ones at their sizes. */
  fonts: FontUse[];
}

/** An entry point, and the file its line is in. */
export interface FileRun extends EntryRun {
  /** The file's path from the entry's folder. */
  file: string;
}

/** A finished package. */
export interface PackageFile {
  bytes: Uint8Array;
  /** Each section's type and size. */
  sections: {type: number; bytes: number}[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

const SECTION_NAMES: Record<number, string> = {
  [SECTION_ASSET_PACK]: 'assets',
  [SECTION_ASSETS_REFERENCE]: 'assets reference',
  [SECTION_PROGRAM]: 'program',
  [SECTION_DEBUG]: 'debug',
};

const TABLE_NAMES = Object.fromEntries(
  Object.entries(Table).map(([name, id]) => [id, name]),
);

/** The words app.erpkg.c puts on each line. */
const WORDS_PER_LINE = 8;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Compiles a Flow B app's source to one panel's program. Pure; compilePackage
 * (compile.mts) is the public entry around it.
 *
 * @param source  The App.jsx/App.tsx source text.
 * @param options  compilePackage's options, resolved (see resolveOptions), with the panel as the screen.
 *
 * @returns The panel's program, and its images.
 */
export function compilePanel(
  source: string,
  options: ResolvedOptions,
): PanelProgram {
  forgetLayout();
  try {
    const app = lowerApp(source, options);
    return {
      program: lowerPackage(app, options),
      images: app.images,
      fonts: app.fonts,
      assumptions: app.boot.assumptions,
      files: linkedLayout()!,
    };
  } catch (error) {
    // An error in a file the entry imports names that file, and its line there.
    relocateError(error, linkedLayout());
    throw error;
  }
}

/**
 * Writes the program section for every panel, its debug section, and the debug file. The asset pack holds each image and font any
 * panel shows, so each panel needs room to register all of them.
 *
 * @param panels  Each panel's program, in the order the package lists them.
 * @param release  Build for release: the debug flag clear.
 *
 * @returns The program section, and what the package holds.
 */
export function assemblePackage(
  panels: PanelProgram[],
  release = false,
): PackageResult {
  const images = [
    ...new Map(
      panels.flatMap(panel => panel.images).map(image => [image.name, image]),
    ).values(),
  ];
  // A family is drawn at every size any panel draws it at.
  const fonts = new Map<string, FontUse>();
  for (const font of panels.flatMap(panel => panel.fonts)) {
    const merged = fonts.get(font.family);
    fonts.set(font.family, {
      ...font,
      sizes: [...new Set([...(merged?.sizes ?? []), ...font.sizes])].sort(
        (left, right) => left - right,
      ),
      openSizes: font.openSizes || (merged?.openSizes ?? false),
    });
  }
  const programs = panels.map(({program}) => ({
    ...program,
    flags: release ? program.flags & ~FLAG_DEBUG : program.flags,
    needs: program.needs.map(need =>
      need.resource === Resource.images
        ? {...need, amount: images.length}
        : need,
    ),
  }));
  const written = writeProgram(programs);
  return {
    program: written.bytes,
    buildId: written.buildId,
    debug: writeDebug(programs, written.buildId, panels[0].files),
    debugFile: writeDebugFile(programs, written.buildId, panels[0].files),
    release,
    panels: programs.map(program => program.panels[0]),
    needs: programs.map(panelNeeds),
    runs: panels.map(({program, files}) =>
      entryRuns(program).map(run => {
        const place = placeOfLine(files, run.line);
        return {...run, file: files.files[place.file].path, line: place.line};
      }),
    ),
    tables: written.tables,
    images,
    fonts: [...fonts.values()],
  };
}

/**
 * Puts a program section, its asset pack and, unless it is a release build, its debug section in a container.
 *
 * @param result  The compiled program.
 * @param assetPack  The baked asset pack, or nothing when the app has no assets.
 * @param options.withoutAssets  Leave the pack out and name it, for a firmware that keeps the same one.
 *
 * @returns The package.
 */
export function packPackage(
  result: PackageResult,
  assetPack?: Uint8Array,
  {withoutAssets = false}: {withoutAssets?: boolean} = {},
): PackageFile {
  const byReference = withoutAssets && !!assetPack?.length;
  const {bytes, sections} = emitPackageContainer({
    program: result.program,
    assetPack: byReference ? undefined : assetPack,
    assetsReference: byReference ? assetsReferenceOf(assetPack!) : undefined,
    debug: result.release ? undefined : result.debug,
  });
  return {
    bytes,
    sections: sections.map(section => ({
      type: section.type,
      bytes: section.bytes,
    })),
  };
}

/**
 * The resource report: what each layout needs of the firmware's RAM and nodes, named by a size that picks it, and
 * the flash each section takes.
 *
 * @param result  The compiled program.
 * @param file  The finished package.
 *
 * @returns The report's lines.
 */
export function resourceReport(
  result: PackageResult,
  file: PackageFile,
): string[] {
  const panels = result.panels.map(
    panel =>
      `  layout ${panel.width}x${panel.height}: arena ${panel.arenaBytes} B, ${panel.nodeCount} nodes`,
  );
  const sections = file.sections.map(
    section =>
      `${SECTION_NAMES[section.type] ?? `section ${section.type}`} ${section.bytes} B`,
  );
  // A table stored once per panel lists each copy's size.
  const tables = result.tables
    .filter(table => table.bytes.some(bytes => bytes > 0))
    .map(table => `${TABLE_NAMES[table.id]} ${table.bytes.join('+')}`);
  return [
    ...panels,
    `  flash: ${file.bytes.length} B (${sections.join(', ')})`,
    `  program tables (B): ${tables.join(', ')}`,
  ];
}

/**
 * A package as a C array, for a board with no spare partition to link into its firmware: a const array of words, so it
 * is 4-aligned with any compiler, and its length in bytes.
 *
 * @param bytes  The package.
 *
 * @returns app.erpkg.c's text.
 */
export function bakePackage(bytes: Uint8Array): string {
  const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
  padded.set(bytes);
  const view = new DataView(padded.buffer);
  const words = Array.from(
    {length: padded.length / 4},
    (_, index) =>
      `0x${view
        .getUint32(index * 4, true)
        .toString(16)
        .padStart(8, '0')}u`,
  );
  const lines: string[] = [];
  for (let index = 0; index < words.length; index += WORDS_PER_LINE) {
    lines.push(`    ${words.slice(index, index + WORDS_PER_LINE).join(', ')},`);
  }
  return [
    '/* Generated by `embedded-react build --aot --bake`. Do not edit. */',
    '',
    '/*',
    ' * A Flow B package, linked into the firmware. Load it with',
    ' *   extern const uint32_t app_erpkg[];',
    ' *   extern const size_t app_erpkg_bytes;',
    ' *   erb_load(app_erpkg, app_erpkg_bytes, &config, &error);',
    ' */',
    '',
    '#include <stddef.h>',
    '#include <stdint.h>',
    '',
    `const uint32_t app_erpkg[${words.length}] = {`,
    ...lines,
    '};',
    '',
    `const size_t app_erpkg_bytes = ${bytes.length}u;`,
    '',
  ].join('\n');
}
