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

// Build-time glyph scan and coverage check. Every bake path (build, pack, sim, hot reload, AOT) scans
// the app source for the characters its text uses and bakes them into each imported font. A character
// a font still has no glyph for is silently substituted with '?' by the engine (er_font_glyph() in
// engine/font/font_bitmap.c), so the check warns about it with what fixes it.
//
// The check is source-driven: it reads string and template literals (plus JSX element text, for the
// unbundled `.jsx` the AOT flow compiles). Non-ASCII from a runtime source — a fetched string,
// String.fromCharCode — can't be seen here. Comments are skipped: an em dash in prose is not text.
import {parse, parseExpression} from '@babel/parser';
import {
  ASCII_FIRST,
  ASCII_LAST,
  BUILTIN_EXTRAS,
  loadGlyphProbe,
} from './bake-font.mts';

/** A font, as far as the coverage check reads one: a bakeFont() result, or the built-in font's stand-in. */
export interface CoverageFont {
  family: string;
  /** The font file; absent for the built-in font. */
  path?: string;
  sizes?: {first: number; last: number; extras: {codepoint: number}[]}[];
}

/** A character the app renders that a font in the bake has no glyph for. */
export interface MissingGlyph {
  codepoint: number;
  char: string;
  /** A short excerpt of the text it was found in. */
  sample: string;
  /** Families whose bake lacks it. */
  missingFrom: string[];
  /** Those of `missingFrom` whose file has no glyph for it at all, so baking it there can't help. */
  noGlyphIn: string[];
}

export interface ScanOptions {
  /** Also read JSX element text. Set it for unbundled `.jsx`: a bundler has already turned element text into
   *  string literals, and on bundled output the extra pass would only misread `a > b` comparisons. */
  jsx?: boolean;
}

export interface CoverageCheck extends ScanOptions {
  /** App/bundle JS to scan for rendered text. */
  source: string;
  /** bakeFont() results; empty means built-in font only. */
  fonts?: CoverageFont[];
  /** Check the built-in font beside the imported ones, for an app that draws with both. */
  withBuiltin?: boolean;
}

/** Name used for the engine's fallback font in warnings (it has no family of its own). */
export const BUILTIN_FAMILY = 'the built-in font';

const MAX_CODEPOINT = 0x10ffff;
const CODEPOINT_HEX_DIGITS = 4;
const EXCERPT_CONTEXT = 12; // characters shown either side of the one found

// Comments first so an apostrophe inside one can't open a bogus string; then the three literal
// forms. Bundled output is machine-generated, so the simple form is enough (a regex literal
// containing a lone quote is the only realistic misread, and it costs at most a stray sample).
const LITERALS =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\[\s\S])*'|"(?:[^"\\\n]|\\[\s\S])*"|`(?:[^`\\]|\\[\s\S])*`/g;

const SIMPLE_ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  v: '\v',
};

/** Resolves the \u{...}, \uXXXX, \xNN and simple escapes a bundler emits back to characters. */
function decodeEscapes(body: string): string {
  return body.replace(
    /\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|\\([\s\S])/g,
    (
      _match: string,
      braced: string | undefined,
      unicode: string | undefined,
      hex: string | undefined,
      other: string,
    ) => {
      if (braced !== undefined) {
        const codepoint = parseInt(braced, 16);
        return codepoint <= MAX_CODEPOINT
          ? String.fromCodePoint(codepoint)
          : '';
      }
      if (unicode !== undefined)
        return String.fromCharCode(parseInt(unicode, 16));
      if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
      return SIMPLE_ESCAPES[other] ?? other; // \\ \' \" \` and friends: the character itself
    },
  );
}

/** Invisible/formatting characters that are never baked and never render — not worth warning about. */
function ignorable(codepoint: number): boolean {
  return (
    (codepoint >= 0x7f && codepoint <= 0x9f) || // DEL + C1 controls
    (codepoint >= 0x200b && codepoint <= 0x200f) || // zero-width + bidi marks
    (codepoint >= 0x2028 && codepoint <= 0x202e) || // line/paragraph separators + bidi overrides
    (codepoint >= 0xfe00 && codepoint <= 0xfe0f) || // variation selectors
    codepoint === 0xfeff // BOM
  );
}

// Text between two tags in unbundled JSX: `<Text>24° out</Text>`. Braces are excluded so an
// expression child stays out of it — its own literals are already covered by LITERALS.
const JSX_TEXT = />([^<>{}]+)</g;

// A character reference in JSX text or a JSX attribute string: `&#x6F22;`, `&#28450;`, `&deg;`.
const JSX_REFERENCE = /&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/g;

const jsxReferences = new Map<string, string>();

/** Resolves JSX character references the way the compiler's parser does, so both read the same text. */
function decodeJsxReferences(text: string): string {
  return text.replace(JSX_REFERENCE, reference => {
    let decoded = jsxReferences.get(reference);
    if (decoded === undefined) {
      decoded = reference;
      try {
        const element = parseExpression(`<a>${reference}</a>`, {
          plugins: ['jsx'],
        });
        const child =
          element.type === 'JSXElement' ? element.children[0] : undefined;
        if (child?.type === 'JSXText') decoded = child.value;
      } catch {
        // Not a reference the parser knows: the text as written.
      }
      jsxReferences.set(reference, decoded);
    }
    return decoded;
  });
}

/**
 * Finds the quoted strings that are JSX attribute values, which take character references where a
 * JavaScript string does not.
 *
 * @returns Where each one starts in `source`. Empty when the source does not parse.
 */
function jsxAttributeStrings(source: string): Set<number> {
  const starts = new Set<number>();
  if (!JSX_REFERENCE.test(source)) return starts;
  JSX_REFERENCE.lastIndex = 0;
  let program: unknown;
  try {
    program = parse(source, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: true,
    }).program;
  } catch {
    return starts;
  }
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.type !== 'string') return;
    if (record.type === 'JSXAttribute') {
      const value = record.value as {type?: string; start?: number} | null;
      if (value?.type === 'StringLiteral' && typeof value.start === 'number')
        starts.add(value.start);
    }
    for (const key in record)
      if (key !== 'loc' && key !== 'leadingComments') visit(record[key]);
  };
  visit(program);
  return starts;
}

/**
 * Collects every non-ASCII character that appears in the app's rendered text.
 *
 * @param source  JS source (a bundle, a chunk, or a single component file).
 * @returns Codepoint → a short excerpt of the text it was found in.
 */
export function scanTextCodepoints(
  source: string,
  {jsx = false}: ScanOptions = {},
): Map<number, string> {
  const found = new Map<number, string>();
  const collect = (text: string) => {
    let offset = 0;
    for (const character of text) {
      const codepoint = character.codePointAt(0)!;
      if (
        codepoint > ASCII_LAST &&
        !ignorable(codepoint) &&
        !found.has(codepoint)
      )
        found.set(codepoint, excerpt(text, offset, character.length));
      offset += character.length;
    }
  };

  // Blank each token out as it is read, so the JSX pass below sees neither strings (already
  // collected) nor comments (never rendered) — only real element text.
  const attributeStrings = jsx ? jsxAttributeStrings(source) : new Set();
  const bare = source.replace(LITERALS, (token, offset: number) => {
    if (token[0] !== '/') {
      const text = decodeEscapes(token.slice(1, -1));
      collect(attributeStrings.has(offset) ? decodeJsxReferences(text) : text);
    }
    return ' '.repeat(token.length);
  });
  if (jsx)
    for (const match of bare.matchAll(JSX_TEXT))
      collect(decodeJsxReferences(match[1]));
  return found;
}

/**
 * The non-ASCII characters a source renders, which every imported font is baked with.
 *
 * @param source  JS source to scan.
 * @param opts    Passed through to scanTextCodepoints (e.g. `{jsx: true}`).
 * @returns Sorted codepoints.
 */
export function textCodepoints(source: string, opts?: ScanOptions): number[] {
  return [...scanTextCodepoints(source, opts).keys()].sort(
    (left, right) => left - right,
  );
}

/**
 * Compact signature of the non-ASCII characters a source renders. Watch loops fold this into their
 * "did the asset inputs change?" key so new text is re-baked, not just new fonts.
 *
 * @param source  JS source to scan.
 * @param opts    Passed through to scanTextCodepoints (e.g. `{jsx: true}`).
 * @returns Sorted codepoints, comma-joined.
 */
export function textSignature(source: string, opts?: ScanOptions): string {
  return textCodepoints(source, opts).join(',');
}

/** A one-line, printable window of `text` around the character at `at` (a UTF-16 index). */
function excerpt(text: string, at: number, length: number): string {
  const start = Math.max(0, at - EXCERPT_CONTEXT);
  const end = Math.min(text.length, at + length + EXCERPT_CONTEXT);
  const body = text
    .slice(start, end)
    .replace(/[\n\r\t]/g, ' ')
    .replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, '') // a pair split by the window
    .trim();
  return `${start > 0 ? '…' : ''}${body}${end < text.length ? '…' : ''}`;
}

/** The set of codepoints a baked font can render: the dense ASCII range plus its baked extras. */
function coverageOf(baked: CoverageFont): Set<number> {
  const size = baked.sizes?.[0];
  const covered = new Set<number>();
  const first = size ? size.first : ASCII_FIRST;
  const last = size ? size.last : ASCII_LAST;
  for (let codepoint = first; codepoint <= last; codepoint++)
    covered.add(codepoint);
  for (const extra of size?.extras ?? []) covered.add(extra.codepoint);
  return covered;
}

/** The engine's fallback font, shaped like a bakeFont() result so both go through one code path. */
function builtinFont(): CoverageFont {
  return {
    family: BUILTIN_FAMILY,
    sizes: [
      {
        first: ASCII_FIRST,
        last: ASCII_LAST,
        extras: BUILTIN_EXTRAS.map(codepoint => ({codepoint})),
      },
    ],
  };
}

/**
 * Finds the characters the app renders that some font in the bake has no glyph for.
 *
 * Which fonts are checked follows what the app can actually draw with: with imported fonts, each
 * baked font is checked (text using that family is the whole reason it was imported, and a
 * character the app's own font lacks is exactly the bug worth reporting); with none, the engine's
 * built-in fallback is checked instead.
 *
 * @returns Sorted by codepoint.
 */
export function findMissingGlyphs({
  source,
  fonts = [],
  jsx = false,
  withBuiltin = false,
}: CoverageCheck): MissingGlyph[] {
  const checked =
    fonts.length && !withBuiltin ? fonts : [...fonts, builtinFont()];
  const coverage = checked.map(font => ({
    family: font.family,
    path: font.path,
    covered: coverageOf(font),
  }));
  // Opened lazily and only for a font with a gap: most builds have none and pay nothing.
  const probes = new Map<string, (codepoint: number) => boolean>();
  const hasGlyph = (font: {path?: string}, codepoint: number) => {
    if (!font.path) return true; // the built-in font's coverage is its bake, nothing more to ask
    if (!probes.has(font.path))
      probes.set(font.path, loadGlyphProbe(font.path));
    return probes.get(font.path)!(codepoint);
  };

  const missing: MissingGlyph[] = [];
  for (const [codepoint, sample] of scanTextCodepoints(source, {jsx})) {
    const gaps = coverage.filter(entry => !entry.covered.has(codepoint));
    if (!gaps.length) continue;
    missing.push({
      codepoint,
      char: String.fromCodePoint(codepoint),
      sample,
      missingFrom: gaps.map(gap => gap.family),
      noGlyphIn: gaps
        .filter(gap => !hasGlyph(gap, codepoint))
        .map(gap => gap.family),
    });
  }
  return missing.sort((left, right) => left.codepoint - right.codepoint);
}

const MAX_LISTED = 12;

/**
 * Renders findMissingGlyphs() output as a developer-facing warning, ending with the config change
 * that fixes it.
 *
 * @param missing  Result of findMissingGlyphs().
 * @param fonts    The same bakeFont() results, for the suggested config line.
 * @returns The warning text (empty when nothing is missing).
 */
export function formatMissingGlyphs(
  missing: MissingGlyph[],
  fonts: {family: string}[] = [],
): string {
  if (!missing.length) return '';
  const lines = missing.slice(0, MAX_LISTED).map(glyph => {
    const hex = glyph.codepoint
      .toString(16)
      .toUpperCase()
      .padStart(CODEPOINT_HEX_DIGITS, '0');
    const note = glyph.noGlyphIn.length
      ? ` (the font file itself has no glyph for it — pick a font that covers it)`
      : '';
    return `  U+${hex} '${glyph.char}'  missing from ${glyph.missingFrom.join(', ')}${note}   in "${glyph.sample}"`;
  });
  if (missing.length > MAX_LISTED)
    lines.push(`  … and ${missing.length - MAX_LISTED} more`);

  // One config entry per font, listing only what baking it there would actually fix.
  const perFamily = fonts
    .map(font => {
      const characters = missing
        .filter(
          glyph =>
            glyph.missingFrom.includes(font.family) &&
            !glyph.noGlyphIn.includes(font.family),
        )
        .map(glyph => glyph.char)
        .join('');
      // A family is a file basename, so it often needs quoting to be a valid key ('Inter-Regular').
      const key = /^[A-Za-z_$][\w$]*$/.test(font.family)
        ? font.family
        : JSON.stringify(font.family);
      return characters
        ? `${key}: {extraGlyphs: ${JSON.stringify(characters)}}`
        : null;
    })
    .filter(Boolean);

  const fix = perFamily.length
    ? `  fix: assets.config.js → fonts: {${perFamily.join(', ')}}`
    : fonts.length
      ? `  fix: draw this text with a font that has them`
      : `  fix: the built-in font covers ASCII + common symbols only — import a .ttf/.otf that has the\n` +
        `       rest, and the build bakes them from the app's text`;

  return (
    `embedded-react: ${missing.length} character(s) in the app's text have no baked glyph and will ` +
    `render as '?':\n${lines.join('\n')}\n${fix}`
  );
}

let lastWarning: string | null = null; // dev loops re-bake on every save — don't reprint an unchanged warning

/**
 * Checks glyph coverage and warns. Repeats are suppressed while the warning is unchanged, so a
 * watch/hot-reload loop reports each gap once rather than on every save.
 *
 * @returns The missing-glyph records (empty when coverage is complete).
 */
export function warnMissingGlyphs({
  source,
  fonts = [],
  jsx = false,
  withBuiltin = false,
  log = console.warn,
}: CoverageCheck & {
  /** Sink for the warning. */
  log?: (text: string) => void;
}): MissingGlyph[] {
  const missing = findMissingGlyphs({source, fonts, jsx, withBuiltin});
  const text = formatMissingGlyphs(missing, fonts);
  if (text && text !== lastWarning) log(text);
  lastWarning = text || null;
  return missing;
}
