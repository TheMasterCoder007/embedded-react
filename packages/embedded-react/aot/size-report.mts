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
 * The size report a build prints: what an app needs of each firmware limit, the flags that fit it with nothing
 * spare, and how that compares with the limits a firmware build wrote to a file.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {BUILTIN_DEFAULT_SIZES, BUILTIN_SIZES} from '../assets/bake-font.mts';
import {runCheck} from './compiler/package/checks.mts';
import {DEFAULT_EVENT_BUDGET} from './compiler/package/worst-case.mts';
import type {PackageResult} from './compiler/package/assemble.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** An imported font, and the sizes a package holds it at. */
export interface PackedFont {
  family: string;
  sizes: readonly number[];
}

/** What one layout needs of the firmware. */
export interface LayoutNeeds {
  width: number;
  height: number;
  /** Bytes of the firmware's arena, ErbConfig::arena_bytes. */
  arenaBytes: number;
  /** Fonts the package registers, one for each size of each imported family: ErbConfig::fonts. */
  fontCount: number;
  /** The least each flag can be for the layout to load. A flag the layout asks nothing of is left out. */
  flags: Record<string, number>;
}

/** app.needs.json: what a Flow B app needs of the firmware, for a firmware build to check. */
export interface AppNeeds {
  version: 1;
  flow: 'B';
  /** The package's build id, as eight hex digits. */
  build: string;
  /** The sizes the app draws the built-in font at, each built by its ERUI_FONT_INTER_<size> flag. */
  builtinFontSizes: number[];
  layouts: LayoutNeeds[];
}

/** A firmware's limits by name: its flags, and what its ErbConfig gives the runtime. */
export type Limits = Record<string, number>;

/** A limit beside what a layout needs of it. */
export interface LimitUse {
  name: string;
  needs: number;
  has: number;
}

/** How one layout compares with a firmware's limits. */
export interface Comparison {
  layout: LayoutNeeds;
  tooSmall: LimitUse[];
  oversized: LimitUse[];
  /** Limits the app uses that the firmware's limits leave out. */
  notChecked: string[];
  /** What the firmware can't be held to. */
  notes: string[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The limit names that aren't flags: what ErbConfig gives the runtime. */
const ARENA_BYTES = 'ARENA_BYTES';
const FONT_COUNT = 'FONT_COUNT';

/** Every limit a layout is held to, in the order the report lists them, and what each one counts. */
const LIMITS: readonly {name: string; counts: string}[] = [
  {name: ARENA_BYTES, counts: 'bytes of ErbConfig::arena'},
  {name: 'ERUI_MAX_NODES', counts: 'nodes'},
  {name: 'ERUI_MAX_TEXT_INPUTS', counts: '<TextInput> nodes'},
  {name: 'ERUI_MAX_IMAGE_REGISTRY', counts: 'images'},
  {name: 'ERUI_MAX_FONT_FAMILIES', counts: 'imported font families'},
  {name: 'ERUI_MAX_FONT_SIZES', counts: 'sizes of one imported family'},
  {name: FONT_COUNT, counts: 'fonts in ErbConfig::fonts'},
  {name: 'ERUI_MAX_ANIMATION_VALUES', counts: 'animated values'},
  {name: 'ERUI_MAX_ANIMATIONS', counts: 'animations running at once'},
  {name: 'ERUI_MAX_ANIMATION_GROUPS', counts: 'animation groups'},
  {
    name: 'ERUI_MAX_VALUE_BINDINGS',
    counts: 'properties one animated value drives',
  },
  {name: 'ERUI_MAX_OPACITY_DEPTH', counts: 'fades one inside another'},
  {name: 'ERUI_TRANSFORM_WIDTH', counts: 'widest rotated or scaled node'},
  {name: 'ERUI_TRANSFORM_HEIGHT', counts: 'tallest rotated or scaled node'},
  {name: 'ERUI_MAX_VECTOR_NODES', counts: '<Svg> nodes'},
  {name: 'ERUI_MAX_VECTOR_PAINTS', counts: 'shapes in one <Svg>'},
  {name: 'ERUI_MAX_VECTOR_TAPE', counts: 'values in one <Svg>'},
  {name: 'ERUI_MAX_VECTOR_GRADIENTS', counts: 'gradients in one <Svg>'},
  {name: 'ERB_MAX_FUNCTIONS', counts: 'functions'},
  {name: 'ERB_MAX_FUNCTION_WORDS', counts: 'words in the longest function'},
  {name: 'ERB_MAX_LOOPS', counts: 'loops in one function'},
  {name: 'ERB_MAX_IMPORTS', counts: 'native methods'},
  {name: 'ERB_MAX_NATIVE_EVENTS', counts: 'native events'},
  {name: 'ERB_MAX_KEYBOARD_KEYS', counts: 'keyboard keys'},
  {name: 'ERB_MAX_TEMPLATE_DEPTH', counts: 'nodes one inside another'},
];

/** What a limits file may hold besides the limits above. */
const SCREEN_WIDTH = 'SCREEN_WIDTH';
const SCREEN_HEIGHT = 'SCREEN_HEIGHT';
/** The instructions one run may execute. Nothing is refused over it: the firmware stops a run that passes it. */
const EVENT_BUDGET = 'ERB_EVENT_BUDGET';
const TRANSFORMS_FULL = 'ERUI_TRANSFORMS_FULL';
const RENDER_WORKERS = 'ERUI_RENDER_WORKERS';
const builtinFlag = (size: number | string): string =>
  `ERUI_FONT_INTER_${size}`;
/** Every name a limits file may hold. */
export const LIMIT_NAMES: ReadonlySet<string> = new Set([
  ...LIMITS.map(limit => limit.name),
  SCREEN_WIDTH,
  SCREEN_HEIGHT,
  TRANSFORMS_FULL,
  RENDER_WORKERS,
  EVENT_BUDGET,
  ...BUILTIN_SIZES.map(builtinFlag),
]);

/** The engine counts a tape's values in 16 bits, whatever the flag says. */
const MAX_TAPE = 65535;

/** How wide a list of flags or limits runs before it wraps. */
const LINE_WIDTH = 100;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

const sizeOf = (layout: {width: number; height: number}): string =>
  `${layout.width}x${layout.height}`;

/**
 * What a layout needs of one limit.
 *
 * @param layout  The layout.
 * @param name  The limit.
 *
 * @returns The amount, 0 when it asks nothing of it.
 */
function needOf(layout: LayoutNeeds, name: string): number {
  if (name === ARENA_BYTES) return layout.arenaBytes;
  if (name === FONT_COUNT) return layout.fontCount;
  return layout.flags[name] ?? 0;
}

/**
 * The built-in sizes among the sizes an app draws the built-in font at. Text at any other size draws at the
 * nearest one the firmware has.
 *
 * @param sizes  The sizes the app's text names.
 *
 * @returns The sizes with a flag, ascending.
 */
function builtinSizesOf(sizes: readonly number[]): number[] {
  return [...new Set(sizes)]
    .filter(size => BUILTIN_SIZES.includes(size))
    .sort((left, right) => left - right);
}

/**
 * What a compiled Flow B app needs of the firmware.
 *
 * @param result  The compiled app.
 * @param fonts  The imported fonts its asset pack holds.
 * @param builtinFontSizes  The sizes it draws the built-in font at.
 *
 * @returns Its needs, one layout for each panel.
 */
export function appNeeds(
  result: PackageResult,
  fonts: readonly PackedFont[],
  builtinFontSizes: readonly number[],
): AppNeeds {
  const fontCount = fonts.reduce((count, font) => count + font.sizes.length, 0);
  const fontFlags: Record<string, number> = fonts.length
    ? {
        ERUI_MAX_FONT_FAMILIES: fonts.length,
        ERUI_MAX_FONT_SIZES: Math.max(...fonts.map(font => font.sizes.length)),
      }
    : {};
  return {
    version: 1,
    flow: 'B',
    build: (result.buildId >>> 0).toString(16).padStart(8, '0'),
    builtinFontSizes: builtinSizesOf(builtinFontSizes),
    layouts: result.needs.map(panel => ({
      width: panel.width,
      height: panel.height,
      arenaBytes: panel.arenaBytes,
      fontCount,
      flags: {...panel.flags, ...fontFlags},
    })),
  };
}

/**
 * The flags that fit a layout with nothing spare, as a CMake configure takes them.
 *
 * @param layout  The layout.
 * @param builtinFontSizes  The sizes the app draws the built-in font at.
 *
 * @returns Each flag as `-D<FLAG>=<value>`.
 */
export function fitFlags(
  layout: LayoutNeeds,
  builtinFontSizes: readonly number[],
): string[] {
  const flags = LIMITS.filter(limit => layout.flags[limit.name]).map(
    limit => `-D${limit.name}=${layout.flags[limit.name]}`,
  );
  // The transform source is only built into a firmware that can rotate and scale.
  if (layout.flags.ERUI_TRANSFORM_WIDTH || layout.flags.ERUI_TRANSFORM_HEIGHT) {
    flags.push('-DERUI_TRANSFORMS=FULL');
  }
  for (const size of builtinFontSizes) {
    if (!BUILTIN_DEFAULT_SIZES.includes(size)) {
      flags.push(`-D${builtinFlag(size)}=1`);
    }
  }
  return flags;
}

/**
 * Words wrapped into lines.
 *
 * @param words  The words.
 * @param indent  What the first line starts with.
 * @param hanging  What each later line starts with. Defaults to `indent`.
 *
 * @returns The lines.
 */
function wrapped(
  words: string[],
  indent: string,
  hanging: string = indent,
): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const start = lines.length ? hanging : indent;
    if (line && start.length + line.length + 1 + word.length > LINE_WIDTH) {
      lines.push(start + line);
      line = '';
    }
    line += line ? ` ${word}` : word;
  }
  return line ? [...lines, (lines.length ? hanging : indent) + line] : lines;
}

/**
 * The size report: what each layout needs of every limit.
 *
 * @param needs  The app's needs.
 *
 * @returns The report's lines.
 */
export function needsReport(needs: AppNeeds): string[] {
  const {layouts} = needs;
  const rows = LIMITS.filter(limit =>
    layouts.some(layout => needOf(layout, limit.name) > 0),
  ).map(limit => ({
    label: limit.name === ARENA_BYTES ? 'arena' : limit.name,
    amounts: layouts.map(layout => String(needOf(layout, limit.name))),
    counts: limit.counts,
  }));
  const labelWidth = Math.max(...rows.map(row => row.label.length));
  const columnWidths = layouts.map((layout, index) =>
    Math.max(
      sizeOf(layout).length,
      ...rows.map(row => row.amounts[index].length),
    ),
  );
  const columns = (cells: string[]): string =>
    cells.map((cell, index) => cell.padStart(columnWidths[index])).join('  ');
  const extraSizes = needs.builtinFontSizes.filter(
    size => !BUILTIN_DEFAULT_SIZES.includes(size),
  );
  return [
    'What the app needs of the firmware, by layout:',
    `  ${''.padEnd(labelWidth)}  ${columns(layouts.map(sizeOf))}`,
    ...rows.map(
      row =>
        `  ${row.label.padEnd(labelWidth)}  ${columns(row.amounts)}  ${row.counts}`,
    ),
    ...(extraSizes.length
      ? [
          `  built-in font at ${extraSizes.join(', ')} px: ${builtinFlag('<size>')}=1 for each`,
        ]
      : []),
  ];
}

/**
 * The flags that fit each layout with nothing spare, ready to paste into a CMake configure. Layouts that need the
 * same share one set.
 *
 * @param needs  The app's needs.
 *
 * @returns The lines.
 */
export function fitFlagsReport(needs: AppNeeds): string[] {
  const fits = new Map<string, {sizes: string[]; layout: LayoutNeeds}>();
  for (const layout of needs.layouts) {
    const flags = fitFlags(layout, needs.builtinFontSizes).join(' ');
    const key = `${layout.arenaBytes} ${layout.fontCount} ${flags}`;
    const fit = fits.get(key) ?? {sizes: [], layout};
    fit.sizes.push(sizeOf(layout));
    fits.set(key, fit);
  }
  return [...fits.values()].flatMap(({sizes, layout}) => {
    const config = [
      `ErbConfig::arena_bytes ${layout.arenaBytes}`,
      ...(layout.fontCount
        ? [`ErbConfig::fonts ${layout.fontCount} fonts`]
        : []),
    ];
    return [
      `Flags that fit ${sizes.join(', ')} with nothing spare (${config.join(', ')}):`,
      ...wrapped(fitFlags(layout, needs.builtinFontSizes), '  '),
    ];
  });
}

/**
 * Reads the limits a firmware build wrote: a JSON object of whole numbers by name.
 *
 * @param text  The file's text.
 * @param path  The file, as an error names it.
 *
 * @returns The limits.
 */
export function parseLimits(text: string, path: string): Limits {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error: any) {
    throw new Error(`${path} is not JSON: ${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(
      `${path} must hold one object of limits by name, such as {"ERUI_MAX_NODES": 64}`,
    );
  }
  const limits: Limits = {};
  for (const [name, value] of Object.entries(parsed)) {
    if (!LIMIT_NAMES.has(name)) {
      throw new Error(
        `${path}: ${name} is not a limit the build checks. It checks ${LIMITS.map(limit => limit.name).join(', ')}`,
      );
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new Error(
        `${path}: ${name} must be a whole number, got ${JSON.stringify(value)}`,
      );
    }
    limits[name] = value;
  }
  return limits;
}

/**
 * What a firmware has of one limit, as the runtime works it out at load.
 *
 * @param limits  The firmware's limits.
 * @param name  The limit.
 *
 * @returns The amount, or undefined when the limits don't say or the firmware holds an app to none.
 */
function limitOf(limits: Limits, name: string): number | undefined {
  const value = limits[name];
  if (value === undefined) return undefined;
  switch (name) {
    // Each render worker has its own share of the scratch strips.
    case 'ERUI_MAX_OPACITY_DEPTH':
      return Math.floor(value / (limits[RENDER_WORKERS] || 1));
    // A firmware that can't rotate or scale draws the node as it lies, whatever its size.
    case 'ERUI_TRANSFORM_WIDTH':
    case 'ERUI_TRANSFORM_HEIGHT':
      return limits[TRANSFORMS_FULL] === 0 ? undefined : value;
    case 'ERUI_MAX_VECTOR_TAPE':
      return Math.min(value, MAX_TAPE);
    default:
      return value;
  }
}

/**
 * Compares an app's needs with a firmware's limits. Limits that name the firmware's screen are compared with the
 * layout that screen picks alone, since that is the one the firmware loads.
 *
 * @param needs  The app's needs.
 * @param limits  The firmware's limits.
 * @param result  The compiled app, whose checks pick a screen's layout.
 *
 * @returns Each layout's comparison. None when the screen picks no layout.
 */
export function compareNeeds(
  needs: AppNeeds,
  limits: Limits,
  result: PackageResult,
): Comparison[] {
  const width = limits[SCREEN_WIDTH];
  const height = limits[SCREEN_HEIGHT];
  let layouts = needs.layouts;
  if (width !== undefined && height !== undefined) {
    const picked = result.panels.findIndex(panel =>
      runCheck(panel.check, width, height),
    );
    layouts = picked < 0 ? [] : [needs.layouts[picked]];
  }
  return layouts.map(layout => {
    const comparison: Comparison = {
      layout,
      tooSmall: [],
      oversized: [],
      notChecked: [],
      notes: [],
    };
    const missing = comparison.notChecked;
    for (const {name} of LIMITS) {
      const amount = needOf(layout, name);
      const has = limitOf(limits, name);
      if (has === undefined) {
        if (amount > 0 && limits[name] === undefined) missing.push(name);
      } else if (amount > has) {
        comparison.tooSmall.push({name, needs: amount, has});
      } else if (amount < has) {
        comparison.oversized.push({name, needs: amount, has});
      }
    }
    if (
      limits[TRANSFORMS_FULL] === 0 &&
      (layout.flags.ERUI_TRANSFORM_WIDTH || layout.flags.ERUI_TRANSFORM_HEIGHT)
    ) {
      comparison.notes.push(
        'the app rotates or scales a node, which this firmware draws unturned: it is built without ERUI_TRANSFORMS=FULL',
      );
    }
    const unbuilt = needs.builtinFontSizes.filter(
      size => limits[builtinFlag(size)] === 0,
    );
    if (unbuilt.length) {
      comparison.notes.push(
        `the built-in font is not built at ${unbuilt.join(', ')} px, so that text draws at the nearest size: ` +
          `set ${unbuilt.map(size => `${builtinFlag(size)}=1`).join(' ')}`,
      );
    }
    return comparison;
  });
}

/**
 * A comparison as the build prints it. Limits the app asks nothing of are counted, not listed.
 *
 * @param comparisons  Each layout's comparison, with the limits `against` never states taken off `notChecked`.
 * @param against  What the app was compared with, such as the limits file's name.
 *
 * @returns The lines.
 */
export function comparisonReport(
  comparisons: Comparison[],
  against: string,
): string[] {
  const uses = (
    label: string,
    limits: LimitUse[],
    more: string[],
  ): string[] => {
    const items = [
      ...limits.map(
        limit => `${limit.name} ${limit.has} (needs ${limit.needs})`,
      ),
      ...more,
    ];
    return wrapped(
      items.map(
        (item, index) =>
          `${index ? '' : `${label}: `}${item}${index < items.length - 1 ? ',' : ''}`,
      ),
      '    ',
      '      ',
    );
  };
  return [
    `Against ${against}:`,
    ...comparisons.flatMap(comparison => {
      const used = comparison.oversized.filter(limit => limit.needs > 0);
      const unused = comparison.oversized.length - used.length;
      return [
        `  ${sizeOf(comparison.layout)} ${comparison.tooSmall.length ? 'does not fit' : 'fits'}`,
        ...uses('too small', comparison.tooSmall, []),
        ...uses(
          'oversized',
          used,
          unused
            ? [`${used.length ? 'and ' : ''}${unused} the app doesn't use`]
            : [],
        ),
        ...comparison.notes.map(note => `    ${note}`),
        ...(comparison.notChecked.length
          ? [`    not checked: ${comparison.notChecked.join(', ')}`]
          : []),
      ];
    }),
  ];
}

/**
 * Why an app doesn't fit a firmware's limits.
 *
 * @param needs  The app's needs.
 * @param limits  The firmware's limits.
 * @param comparisons  The comparison of the two.
 *
 * @returns One line for each limit that is too small, naming the layouts over it; none when the app fits.
 */
export function limitFailures(
  needs: AppNeeds,
  limits: Limits,
  comparisons: Comparison[],
): string[] {
  if (!comparisons.length) {
    return [
      `the package has no layout for the firmware's ${limits[SCREEN_WIDTH]}x${limits[SCREEN_HEIGHT]} panel. ` +
        `It has ${needs.layouts.map(sizeOf).join(', ')}`,
    ];
  }
  // One line for each limit, with every layout that is over it.
  const over = new Map<string, string[]>();
  for (const comparison of comparisons) {
    for (const limit of comparison.tooSmall) {
      const line = over.get(limit.name) ?? [`the firmware has ${limit.has}`];
      line.push(`${sizeOf(comparison.layout)} needs ${limit.needs}`);
      over.set(limit.name, line);
    }
  }
  return [...over].map(
    ([name, [has, ...layouts]]) => `${name}: ${has}; ${layouts.join(', ')}`,
  );
}

/**
 * The warning for entry points whose worst case passes the firmware's instruction budget. The firmware loads such an
 * app, and stops it when a run does pass the budget.
 *
 * @param result  The compiled app.
 * @param limits  The firmware's limits, when the build has them. With its screen, only the layout it picks is read.
 *
 * @returns The warning's lines; none when every run fits.
 */
export function budgetWarning(
  result: PackageResult,
  limits: Limits | null = null,
): string[] {
  const budget = limits?.[EVENT_BUDGET] ?? DEFAULT_EVENT_BUDGET;
  const width = limits?.[SCREEN_WIDTH];
  const height = limits?.[SCREEN_HEIGHT];
  const picked =
    width === undefined || height === undefined
      ? result.runs
      : result.runs.filter((_, index) =>
          runCheck(result.panels[index].check, width, height),
        );
  // A function is in every layout, so each place is named once, at its most.
  const over = new Map<string, number>();
  for (const run of picked.flat()) {
    if (run.instructions <= budget) continue;
    const place = `${run.name} at ${run.file}:${run.line}`;
    over.set(place, Math.max(over.get(place) ?? 0, run.instructions));
  }
  if (!over.size) return [];
  const source =
    limits?.[EVENT_BUDGET] === undefined ? `${budget} by default` : budget;
  return [
    `Warning: a run can pass the firmware's instruction budget (${EVENT_BUDGET}, ${source}), which stops the app:`,
    ...[...over].map(
      ([place, instructions]) =>
        `  ${place} can run ${instructions} instructions`,
    ),
    `The count takes every loop at its full length. Do less in one run, or raise ${EVENT_BUDGET} in the firmware.`,
  ];
}
