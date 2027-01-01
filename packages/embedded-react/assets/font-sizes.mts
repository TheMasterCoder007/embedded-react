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

// Build-time font-size discovery and coverage check. The engine has no runtime rasterizer: a font is
// baked at fixed pixel sizes and er_font_registry_get() (engine/font/font_registry.c) snaps anything
// else to the nearest baked size, ties going to the larger. So the bake has to know every size the
// app's text uses, and a size it missed is a silent visual bug.
//
// Discovery folds constants, which is what makes a token-driven type scale work:
//   const TYPE = {body: 14, title: 22};   <Text style={{fontSize: TYPE.title}}>
// A literal-only scan bakes nothing for that app and every size collapses onto one. Folding covers
// module-level constants, objects (including spreads), arrays, arithmetic, and both arms of a
// responsive ternary — a `screen.width`-driven scale can't be resolved to one branch at build time,
// so both branches are baked and either panel renders correctly.
//
// What folding can't see is a size that only exists at runtime: a prop, state, a computed key. Those
// are reported rather than guessed at, because the runtime result is a silent snap, not an error.
import {parse} from '@babel/parser';
import type {ParserOptions} from '@babel/parser';
import type {
  File,
  Identifier,
  MemberExpression,
  Node,
  ObjectProperty,
  VariableDeclarator,
} from '@babel/types';
import {BUILTIN_DEFAULT_SIZES, BUILTIN_SIZES} from './bake-font.mts';
import {FONT_SIZE_MAX} from './font-limits.mts';
import type {Locate} from './bundle-positions.mts';
import {BUILTIN_FAMILY} from './glyph-coverage.mts';

/** A `fontSize` expression that could not be resolved at build time, and how often it appears. */
export interface DynamicSize {
  expr: string;
  count: number;
}

/** A `fontSize` past the largest the engine draws. */
export interface OversizedSize {
  size: number;
  expr: string;
  /** Where it is, as `src/App.tsx:12:5`; null when that isn't known. */
  position: string | null;
}

/** The sizes an app's text renders at. */
export interface FontSizeUsage {
  /** Ascending, de-duplicated. */
  sizes: number[];
  /** The sizes of text that sets no fontFamily, so drawn in the built-in font. Ascending. A <TextInput> that
   *  names no size is here at the engine's default, which `sizes` leaves out. */
  defaultFamilySizes: number[];
  dynamic: DynamicSize[];
  /** In source order. Each renders at FONT_SIZE_MAX, which `sizes` has for it. */
  oversized: OversizedSize[];
}

/** A font, as far as the size check reads one: a bakeFont() result, or the job that produced it. */
export interface SizedFont {
  family: string;
  sizes?: readonly (number | {pixelSize: number})[];
}

/** A size the app uses that a family is not baked at. */
export interface SizeGap {
  size: number;
  family: string;
  /** The baked size that renders instead. */
  snapsTo: number;
  baked: number[];
}

/** A family baked at more sizes than the firmware holds of one. */
export interface CrowdedFamily {
  family: string;
  sizes: number[];
}

/** An object or array whose properties are candidate lists. */
interface Scale {
  properties: Map<string, FoldedValue[]>;
}

type FoldedValue = number | Scale;

/** What a style sets of the text it is on. */
interface TextStyleReading {
  setsFamily: boolean;
  /** The sizes it can set. */
  sizes: number[];
  /** Whether it always sets one, so an earlier style's size never shows. */
  alwaysSized: boolean;
}

/** The names a program binds to a constant, and the names a scale is handed down under. */
interface FoldScope {
  environment: Map<string, FoldedValue[]>;
  bindings: Map<string, Node[]>;
  /** What each name declared once, and never written to again, is set to. */
  initializers: Map<string, Node>;
  resolving: Set<string>;
}

/** The imported font families each engine profile holds, and the sizes of each (engine/include/er_pools.h). */
export const PROFILE_FONT_LIMITS = {
  MCU: {families: 8, sizes: 16},
  MCU_PSRAM: {families: 16, sizes: 64},
  DESKTOP: {families: 32, sizes: 128},
};

/** A folded value below this isn't a size. */
const MIN_PX = 1;

/** The range er_text_measure()/er_text_draw() clamp a requested size into before resolving a font. */
const RENDER_MIN_PX = 8;
const RENDER_MAX_PX = FONT_SIZE_MAX;

// A responsive scale multiplies out (two ternary arms times two more, …). Both limits keep a
// pathological expression from turning discovery into a combinatorial walk; the cost of clipping is
// an under-bake that the "could not be read" report below already covers.
const MAX_CANDIDATES = 12;
const MAX_DEPTH = 16;

// Whole-word `fontSize: <number>` — the pre-folding scan, kept as the fallback for a source the
// parser chokes on (a future syntax, a mangled bundle). Strictly weaker, never silently preferred.
const LITERAL_SIZE = /\bfontSize\s*:\s*(\d+(?:\.\d+)?)/g;

// Unresolved fontSize expressions are reported up to this many characters.
const SNIPPET_MAX_LENGTH = 48;

const PARSER_OPTIONS: ParserOptions = {
  sourceType: 'unambiguous', // an IIFE bundle is a script; an app entry is a module
  errorRecovery: true,
  // Same pair the AOT parser uses: the TS plugin is harmless on plain JS/JSX and lets a .tsx app
  // through unchanged.
  plugins: ['jsx', 'typescript'],
};

/*--- AST walking --------------------------------------------------------------------------------*/

// Keys that hold position/comment bookkeeping rather than child nodes. Skipping them is purely a
// speed matter (they carry no `type`), but on a 300 KB bundle it is most of the walk.
const NON_NODE_KEYS = new Set([
  'loc',
  'start',
  'end',
  'range',
  'extra',
  'comments',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

/** Depth-first visit of every AST node under `node`, in source order. */
function walk(node: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const fields = node as Record<string, unknown>;
  if (typeof fields.type !== 'string') return;
  visit(node as Node);
  for (const key of Object.keys(fields)) {
    if (NON_NODE_KEYS.has(key)) continue;
    const child = fields[key];
    if (child && typeof child === 'object') walk(child, visit);
  }
}

/** Static name of a non-computed property key, or null when the key isn't a fixed string. */
function keyName(node: ObjectProperty): string | null {
  if (node.computed) return null;
  const key = node.key;
  if (!key) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'StringLiteral') return key.value;
  if (key.type === 'NumericLiteral') return String(key.value);
  return null;
}

/*--- Constant folding ---------------------------------------------------------------------------*/

// A folded value is either a number or a Scale: an object/array whose properties are themselves
// candidate lists, so `TYPE.title` is a lookup and a ternary is a union.
const scale = (properties: Map<string, FoldedValue[]>): Scale => ({properties});
const isScale = (value: FoldedValue): value is Scale =>
  value !== null &&
  typeof value === 'object' &&
  value.properties instanceof Map;

/** Trims a candidate list to the fan-out budget, dropping duplicates first. */
const cap = <Value,>(values: Value[]): Value[] =>
  values.length > MAX_CANDIDATES
    ? [...new Set(values)].slice(0, MAX_CANDIDATES)
    : values;

/** The numbers in a candidate list (a Scale is not a size). */
const numbers = (values: FoldedValue[]): number[] =>
  values.filter(value => typeof value === 'number');

const ARITHMETIC: Record<string, (left: number, right: number) => number> = {
  '+': (left, right) => left + right,
  '-': (left, right) => left - right,
  '*': (left, right) => left * right,
  '/': (left, right) => left / right,
  '%': (left, right) => left % right,
  '**': (left, right) => left ** right,
};

// Rounding is how a ratio-based scale lands on whole pixels (Math.round(base * 1.25)); min/max is
// how it gets clamped. Anything else on Math is left unresolved rather than guessed.
const MATH_FUNCTIONS: Record<string, (...values: number[]) => number> = {
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
};

/**
 * Statically evaluates an expression to the values it can take.
 *
 * @param node   Expression AST node.
 * @param scope  Fold scope from buildScope().
 * @param depth  Recursion guard.
 * @returns Candidate values (numbers and/or Scales); empty when nothing can be resolved.
 */
function evaluate(
  node: Node | null | undefined,
  scope: FoldScope,
  depth = 0,
): FoldedValue[] {
  if (!node || depth > MAX_DEPTH) return [];
  const evaluateChild = (child: Node | null | undefined) =>
    evaluate(child, scope, depth + 1);

  switch (node.type) {
    case 'NumericLiteral':
      return [node.value];

    case 'Identifier':
      return lookup(node.name, scope, depth);

    // A parenthesized expression, a TS cast, a `!` assertion: transparent for our purposes.
    case 'ParenthesizedExpression':
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'TSTypeAssertion':
    case 'TypeCastExpression':
      return evaluateChild(node.expression);

    case 'UnaryExpression': {
      if (node.operator !== '-' && node.operator !== '+') return [];
      const sign = node.operator === '-' ? -1 : 1;
      return numbers(evaluateChild(node.argument)).map(value => sign * value);
    }

    case 'BinaryExpression': {
      const operation = ARITHMETIC[node.operator];
      if (!operation) return [];
      const left = numbers(evaluateChild(node.left));
      const right = numbers(evaluateChild(node.right));
      const results: number[] = [];
      for (const leftValue of left)
        for (const rightValue of right)
          results.push(operation(leftValue, rightValue));
      return cap(results);
    }

    // Both arms: which one a responsive app takes depends on the panel it boots on, and the same
    // bundle runs on all of them.
    case 'ConditionalExpression':
      return cap([
        ...evaluateChild(node.consequent),
        ...evaluateChild(node.alternate),
      ]);

    // `a ?? b` / `a || b` are the same shape of choice; `&&` can only ever yield its right arm.
    case 'LogicalExpression':
      return node.operator === '&&'
        ? evaluateChild(node.right)
        : cap([...evaluateChild(node.left), ...evaluateChild(node.right)]);

    case 'ObjectExpression': {
      const properties = new Map<string, FoldedValue[]>();
      for (const property of node.properties) {
        if (property.type === 'SpreadElement') {
          for (const base of evaluateChild(property.argument).filter(isScale))
            for (const [key, values] of base.properties)
              properties.set(key, values);
          continue;
        }
        if (property.type !== 'ObjectProperty') continue; // a method is never a size
        const name = keyName(property);
        if (name === null) continue;
        const values = evaluateChild(property.value);
        if (values.length) properties.set(name, values);
      }
      return [scale(properties)];
    }

    case 'ArrayExpression': {
      const properties = new Map<string, FoldedValue[]>();
      node.elements.forEach((element, index) => {
        if (!element || element.type === 'SpreadElement') return;
        const values = evaluateChild(element);
        if (values.length) properties.set(String(index), values);
      });
      return [scale(properties)];
    }

    case 'MemberExpression': {
      const objects = evaluateChild(node.object).filter(isScale);
      if (!objects.length) return [];
      const key = memberKey(node, scope, depth);
      const results: FoldedValue[] = [];
      for (const object of objects) {
        // An unresolvable key (`TYPE[variant]`) still narrows things to one scale, and every entry
        // in it is something the app can reach — take the lot rather than nothing.
        if (key === null) {
          for (const values of object.properties.values())
            results.push(...values);
        } else {
          results.push(...(object.properties.get(key) ?? []));
        }
      }
      return cap(results);
    }

    case 'CallExpression': {
      const {callee} = node;
      if (
        callee?.type !== 'MemberExpression' ||
        callee.computed ||
        callee.object?.type !== 'Identifier' ||
        callee.object.name !== 'Math' ||
        callee.property?.type !== 'Identifier'
      )
        return [];
      const mathFunction = MATH_FUNCTIONS[callee.property.name];
      if (!mathFunction) return [];
      // Every argument must resolve, or the result isn't the one the app computes.
      const argumentValues = node.arguments.map(argument =>
        numbers(evaluateChild(argument)),
      );
      if (
        !argumentValues.length ||
        argumentValues.some(candidates => !candidates.length)
      )
        return [];
      return cap(
        combine(argumentValues).map(values => mathFunction(...values)),
      );
    }

    default:
      return [];
  }
}

/** Cartesian product of per-argument candidate lists, clipped to the fan-out budget. */
function combine(lists: number[][]): number[][] {
  let rows: number[][] = [[]];
  for (const list of lists) {
    const next: number[][] = [];
    for (const row of rows)
      for (const value of list) {
        if (next.length >= MAX_CANDIDATES) break;
        next.push([...row, value]);
      }
    rows = next;
  }
  return rows;
}

/** Property name a member expression reads, resolving a computed key when it folds to a constant. */
function memberKey(
  node: MemberExpression,
  scope: FoldScope,
  depth: number,
): string | null {
  if (!node.computed)
    return node.property.type === 'Identifier' ? node.property.name : null;
  if (node.property.type === 'StringLiteral') return node.property.value;
  if (node.property.type === 'NumericLiteral')
    return String(node.property.value);
  const folded = numbers(evaluate(node.property, scope, depth + 1));
  return folded.length === 1 ? String(folded[0]) : null;
}

/**
 * Resolves a name to its candidate values, memoizing the answer (including "nothing").
 *
 * Constants come first. A name with no constant behind it may still be a scale that was handed
 * down — see buildScope() — and that is resolved on demand, so the bindings of the thousands of
 * names a bundle contains are only ever evaluated for the handful a fontSize actually reads.
 */
function lookup(name: string, scope: FoldScope, depth: number): FoldedValue[] {
  const known = scope.environment.get(name);
  if (known !== undefined) return known; // a memoized "nothing" is an answer, not a miss
  const bound = scope.bindings.get(name);
  if (!bound || scope.resolving.has(name)) return [];

  scope.resolving.add(name);
  const values = cap(
    bound.flatMap(node => evaluate(node, scope, depth + 1)).filter(isScale),
  );
  scope.resolving.delete(name);
  scope.environment.set(name, values);
  return values;
}

/**
 * Builds the fold scope for one program: the names it binds to a constant, and the names a scale is
 * handed down under.
 *
 * Binding a name once is the whole scoping model for constants — no scope tracking, so a name
 * declared twice (a module constant shadowed by a local, say) is left out rather than resolved to
 * the wrong one. Bundles rename colliding identifiers, so in practice this only skips genuine reuse.
 *
 * The handed-down half is what makes a scale work in a component that did not declare it:
 * `<Dial sz={SZ}>` (or `jsx(Dial, {sz: SZ})` once a bundler has lowered it) against a `sz.big`
 * inside. Only a name passed a *named* value binds — `{sz: SZ}`, not an inline literal — which keeps
 * this to the "pass the scale down" pattern it is for. A name passed different scales in different
 * places resolves to all of them, which over-bakes at worst; declared names always win.
 *
 * @param ast  Parsed program.
 */
function buildScope(ast: File): FoldScope {
  const declarations: VariableDeclarator[] = [];
  const counts = new Map<string, number>();
  const bindings = new Map<string, Node[]>();
  const written = new Set<string>();
  const bind = (name: string, node: Node) => {
    if (node.type !== 'Identifier' && node.type !== 'MemberExpression') return;
    const list = bindings.get(name);
    if (list) list.push(node);
    else bindings.set(name, [node]);
  };

  walk(ast.program, node => {
    if (node.type === 'VariableDeclarator') {
      if (node.id?.type === 'Identifier' && node.init) {
        declarations.push(node);
        counts.set(node.id.name, (counts.get(node.id.name) ?? 0) + 1);
      }
      return;
    }
    if (node.type === 'AssignmentExpression') {
      let target: Node = node.left;
      while (target.type === 'MemberExpression') target = target.object;
      if (target.type === 'Identifier') written.add(target.name);
      return;
    }
    if (
      node.type === 'JSXAttribute' &&
      node.name?.type === 'JSXIdentifier' &&
      node.value?.type === 'JSXExpressionContainer'
    ) {
      bind(node.name.name, node.value.expression);
      return;
    }
    if (node.type === 'ObjectProperty') {
      const name = keyName(node);
      if (name !== null) bind(name, node.value);
    }
  });

  // Constants fold first, against no bindings at all: lookup() memoizes what it resolves, and a
  // binding consulted mid-fold could cache an answer taken from a half-built environment. Two passes,
  // so a scale that reads a constant declared below it still folds; a third would only help a chain
  // that deep, which no type scale is.
  const scope: FoldScope = {
    environment: new Map(),
    bindings: new Map(),
    initializers: new Map(),
    resolving: new Set(),
  };
  for (const declaration of declarations) {
    const name = (declaration.id as Identifier).name;
    if (counts.get(name) === 1 && !written.has(name))
      scope.initializers.set(name, declaration.init!);
  }
  for (let pass = 0; pass < 2; pass++) {
    for (const declaration of declarations) {
      const name = (declaration.id as Identifier).name;
      if (counts.get(name)! > 1) continue;
      const values = evaluate(declaration.init, scope);
      if (values.length) scope.environment.set(name, values);
    }
  }
  // A declared name resolves to its declaration or to nothing; it never falls through to a binding.
  for (const name of counts.keys()) bindings.delete(name);
  scope.bindings = bindings;
  return scope;
}

/*--- Text in the default family -----------------------------------------------------------------*/

// Which text draws in the built-in font, for an app that imports fonts too. Only an element whose whole
// style can be read counts: a style from a prop may name a family, and guessing would warn about apps that
// are fine.

const JSX_CALL = /^(?:jsx|jsxs|jsxDEV|createElement)\d*$/;
const TEXT_TAGS = new Set(['Text', 'TextInput']);
/** The size the engine draws a <TextInput> at when its style names none. */
const INPUT_FONT_SIZE = 16;
const NO_STYLE: TextStyleReading = {
  setsFamily: false,
  sizes: [],
  alwaysSized: false,
};

/** The last name of `name`, `object.name` or a bundler's `(0, object.name)`. */
function calledName(node: Node): string | null {
  if (node.type === 'SequenceExpression')
    return calledName(node.expressions.at(-1)!);
  if (node.type === 'Identifier') return node.name;
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier'
  )
    return node.property.name;
  return null;
}

/** 'Text' or 'TextInput' when an element's type is the library's: bundled in, read from the package, or animated. */
function textTag(node: Node, scope: FoldScope): string | null {
  const known = (name: string | null) =>
    name !== null && TEXT_TAGS.has(name) ? name : null;
  if (node.type === 'StringLiteral') return known(node.value);
  if (node.type === 'Identifier') {
    const initializer = scope.initializers.get(node.name);
    return initializer?.type === 'StringLiteral'
      ? known(initializer.value)
      : null;
  }
  if (node.type !== 'MemberExpression') return null;
  const owner = calledName(node.object);
  return owner !== null && /^(?:Animated|import_embedded_react)\d*$/.test(owner)
    ? known(calledName(node))
    : null;
}

/** The argument of StyleSheet.create() or StyleSheet.flatten(), which both give back the same styles. */
function styleSheetArgument(node: Node): Node | null {
  if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression')
    return null;
  const method = calledName(node.callee);
  const owner = calledName(node.callee.object);
  return (method === 'create' || method === 'flatten') &&
    owner !== null &&
    /^StyleSheet\d*$/.test(owner)
    ? (node.arguments[0] ?? null)
    : null;
}

/** The expression a name, a `styles.title` or a StyleSheet call stands for; null when it can't be read. */
function resolveStyle(
  node: Node,
  scope: FoldScope,
  depth: number,
): Node | null {
  if (depth > MAX_DEPTH) return null;
  if (node.type === 'Identifier') {
    const initializer = scope.initializers.get(node.name);
    return initializer ? resolveStyle(initializer, scope, depth + 1) : null;
  }
  if (node.type === 'CallExpression') {
    const argument = styleSheetArgument(node);
    return argument && resolveStyle(argument, scope, depth + 1);
  }
  if (node.type !== 'MemberExpression') return node;

  const owner = resolveStyle(node.object, scope, depth + 1);
  const key = memberKey(node, scope, depth);
  if (owner?.type !== 'ObjectExpression' || key === null) return null;
  let value: Node | null = null;
  for (const property of owner.properties) {
    if (property.type === 'ObjectProperty' && !property.computed) {
      if (keyName(property) === key) value = property.value;
    } else {
      value = null; // a spread or a computed key may replace it
    }
  }
  return value && resolveStyle(value, scope, depth + 1);
}

/** `over` applied after `base`. */
const mergeStyles = (
  base: TextStyleReading,
  over: TextStyleReading,
): TextStyleReading => ({
  setsFamily: base.setsFamily || over.setsFamily,
  sizes: over.alwaysSized ? over.sizes : [...base.sizes, ...over.sizes],
  alwaysSized: base.alwaysSized || over.alwaysSized,
});

/** Either of two styles. */
const eitherStyle = (
  left: TextStyleReading | null,
  right: TextStyleReading | null,
): TextStyleReading | null =>
  left &&
  right && {
    setsFamily: left.setsFamily || right.setsFamily,
    sizes: [...left.sizes, ...right.sizes],
    alwaysSized: left.alwaysSized && right.alwaysSized,
  };

/** Reads a style expression; null when any part of it can't be read. */
function readTextStyle(
  expression: Node,
  scope: FoldScope,
  depth = 0,
): TextStyleReading | null {
  if (depth > MAX_DEPTH) return null;
  if (expression.type === 'Identifier' && expression.name === 'undefined')
    return NO_STYLE;
  const node = resolveStyle(expression, scope, depth);
  if (!node) return null;
  const read = (child: Node) => readTextStyle(child, scope, depth + 1);

  switch (node.type) {
    case 'NullLiteral':
    case 'BooleanLiteral':
      return NO_STYLE;

    case 'UnaryExpression':
      return node.operator === 'void' ? NO_STYLE : null;

    case 'ConditionalExpression':
      return eitherStyle(read(node.consequent), read(node.alternate));

    case 'LogicalExpression':
      return node.operator === '&&'
        ? eitherStyle(NO_STYLE, read(node.right))
        : eitherStyle(read(node.left), read(node.right));

    case 'ArrayExpression': {
      let merged = NO_STYLE;
      for (const element of node.elements) {
        if (!element) continue;
        const entry = element.type === 'SpreadElement' ? null : read(element);
        if (!entry) return null;
        merged = mergeStyles(merged, entry);
      }
      return merged;
    }

    case 'ObjectExpression': {
      let merged = NO_STYLE;
      for (const property of node.properties) {
        if (property.type === 'SpreadElement') {
          const spread = read(property.argument);
          if (!spread) return null;
          merged = mergeStyles(merged, spread);
          continue;
        }
        if (property.type !== 'ObjectProperty') continue;
        const name = keyName(property);
        if (name === null) return null;
        if (name === 'fontFamily') merged = {...merged, setsFamily: true};
        if (name === 'fontSize')
          merged = {
            ...merged,
            sizes: numbers(evaluate(property.value, scope)),
            alwaysSized: true,
          };
      }
      return merged;
    }

    default:
      return null;
  }
}

/** Reads the style in an element's props; null when it can't be read, or a spread may replace it. */
function readElementStyle(
  props: Node | undefined,
  scope: FoldScope,
): TextStyleReading | null {
  if (!props || props.type === 'NullLiteral') return NO_STYLE;
  if (props.type !== 'ObjectExpression') return null;
  let style: TextStyleReading | null = NO_STYLE;
  for (const property of props.properties) {
    if (property.type === 'SpreadElement') return null;
    if (property.type === 'ObjectProperty' && keyName(property) === 'style')
      style = readTextStyle(property.value, scope);
  }
  return style;
}

/**
 * The sizes of the text a bundle draws in the built-in font, as far as its styles can be read. A <Text> that
 * names no size adds none: it takes the smallest the font has.
 */
function findDefaultFamilySizes(program: Node, scope: FoldScope): number[] {
  const sizes: number[] = [];
  // `outer` is whether the <Text> around a node draws in the built-in font: text inside another takes its family.
  const visit = (node: unknown, outer: boolean | null): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, outer);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const fields = node as Record<string, unknown>;
    if (typeof fields.type !== 'string') return;
    let inner = outer;
    const call = node as Node;
    if (
      call.type === 'CallExpression' &&
      call.arguments.length &&
      JSX_CALL.test(calledName(call.callee) ?? '')
    ) {
      inner = null;
      const tag = textTag(call.arguments[0], scope);
      if (tag) {
        const style = readElementStyle(call.arguments[1], scope);
        inner = outer ?? (style !== null && !style.setsFamily);
        if (inner && style) {
          sizes.push(...style.sizes);
          if (tag === 'TextInput' && !style.alwaysSized)
            sizes.push(INPUT_FONT_SIZE);
        }
      }
    }
    for (const key of Object.keys(fields)) {
      if (!NON_NODE_KEYS.has(key)) visit(fields[key], inner);
    }
  };
  visit(program, null);
  return sizes;
}

/*--- Discovery ----------------------------------------------------------------------------------*/

/** Rounds a folded value to a pixel size, or null when it isn't one. It may be past FONT_SIZE_MAX. */
function toPixelSize(value: number): number | null {
  const pixelSize = Math.round(value);
  return Number.isFinite(pixelSize) && pixelSize >= MIN_PX ? pixelSize : null;
}

/** One-line, length-capped rendering of the expression behind an unresolved fontSize. */
function snippet(source: string, node: Node): string {
  const raw = source.slice(node.start!, node.end!).replace(/\s+/g, ' ').trim();
  return raw.length > SNIPPET_MAX_LENGTH
    ? `${raw.slice(0, SNIPPET_MAX_LENGTH - 1)}…`
    : raw;
}

/** Literal-only discovery, for a source the parser rejected. */
function scanLiterals(source: string, locate: Locate): FontSizeUsage {
  const sizes = new Set<number>();
  const oversized: OversizedSize[] = [];
  for (const match of source.matchAll(LITERAL_SIZE)) {
    const pixelSize = toPixelSize(Number(match[1]));
    if (pixelSize === null) continue;
    sizes.add(Math.min(pixelSize, FONT_SIZE_MAX));
    if (pixelSize > FONT_SIZE_MAX) {
      const before = source.slice(0, match.index).split('\n');
      oversized.push({
        size: pixelSize,
        expr: match[1],
        position: locate(before.length, before.at(-1)!.length),
      });
    }
  }
  return {
    sizes: [...sizes].sort((left, right) => left - right),
    defaultFamilySizes: [],
    dynamic: [],
    oversized,
  };
}

/**
 * Finds the pixel sizes an app's text renders at, folding constants so a token-driven scale is
 * discovered rather than missed.
 *
 * @param source  JS/JSX/TSX source: a bundle, a chunk, or a single app entry.
 * @param locate  Names the place a position in `source` stands for, for the sizes past the limit.
 * @returns The sizes, plus the `fontSize` expressions that could not be resolved at build time and the sizes
 *          past the limit.
 */
export function analyzeFontSizes(
  source: string,
  locate: Locate = () => null,
): FontSizeUsage {
  if (!source)
    return {sizes: [], defaultFamilySizes: [], dynamic: [], oversized: []};
  let ast;
  try {
    ast = parse(source, PARSER_OPTIONS);
  } catch {
    return scanLiterals(source, locate); // never worse than the literal scan this replaced
  }

  const scope = buildScope(ast);
  const sizes = new Set<number>();
  const dynamic = new Map<string, number>(); // expression text → occurrences
  const oversized: OversizedSize[] = [];
  walk(ast.program, node => {
    if (node.type !== 'ObjectProperty' || keyName(node) !== 'fontSize') return;
    // A value that resolves but isn't a size (0, negative) is an authoring slip, not a discovery failure:
    // leave it out of the bake and out of the report. One past the limit bakes at it, and is reported.
    const resolved = numbers(evaluate(node.value, scope));
    if (resolved.length) {
      for (const value of resolved) {
        const pixelSize = toPixelSize(value);
        if (pixelSize === null) continue;
        sizes.add(Math.min(pixelSize, FONT_SIZE_MAX));
        if (pixelSize > FONT_SIZE_MAX)
          oversized.push({
            size: pixelSize,
            expr: snippet(source, node.value),
            position: locate(node.loc!.start.line, node.loc!.start.column),
          });
      }
      return;
    }
    const expression = snippet(source, node.value);
    dynamic.set(expression, (dynamic.get(expression) ?? 0) + 1);
  });

  const defaultFamilySizes = new Set(
    findDefaultFamilySizes(ast.program, scope)
      .map(toPixelSize)
      .filter(pixelSize => pixelSize !== null)
      .map(pixelSize => Math.min(pixelSize, FONT_SIZE_MAX)),
  );

  return {
    sizes: [...sizes].sort((left, right) => left - right),
    defaultFamilySizes: [...defaultFamilySizes].sort(
      (left, right) => left - right,
    ),
    dynamic: [...dynamic]
      .map(([expression, count]) => ({expr: expression, count}))
      .sort(
        (left, right) =>
          right.count - left.count || left.expr.localeCompare(right.expr),
      ),
    oversized,
  };
}

/**
 * Compact signature of the sizes a source uses. Watch loops fold this into their "did the asset
 * inputs change?" key so a `fontSize` edit re-runs the check below.
 *
 * Without it the check is skipped exactly where it matters most: an app with no imported font has no
 * baked `sizes` in that key at all, so editing a size changes nothing the loop compares and the
 * re-bake never happens. Sizes that resolve and sizes that don't both count — swapping a constant
 * for a runtime value changes what is reported without changing what is baked.
 *
 * @param used  analyzeFontSizes() result.
 * @returns Sizes, those in the default family, unresolved expressions and sizes past the limit, joined.
 */
export function fontSizeSignature(
  used: Partial<FontSizeUsage> | null | undefined,
): string {
  const {
    sizes = [],
    defaultFamilySizes = [],
    dynamic = [],
    oversized = [],
  } = used ?? {};
  return [
    sizes.join(','),
    defaultFamilySizes.join(','),
    dynamic.map(entry => entry.expr).join('\u0000'),
    oversized.map(entry => entry.size).join(','),
  ].join('|');
}

/*--- Coverage check -----------------------------------------------------------------------------*/

/** Pixel sizes a bakeFont() result — or the job that produced it — covers. */
function bakedSizes(font: SizedFont): number[] {
  return (font.sizes ?? [])
    .map(size => (typeof size === 'number' ? size : size?.pixelSize))
    .filter((pixelSize): pixelSize is number => Number.isFinite(pixelSize));
}

/**
 * The size the engine substitutes for an unbaked one: nearest wins, a tie goes to the larger.
 * Mirrors pick_closest() in engine/font/font_registry.c, including the clamp the text renderer
 * applies to the requested size first.
 *
 * @param baked   Sizes the family is baked at (non-empty).
 * @param wanted  The size the app asked for.
 * @returns The size that actually renders.
 */
export function pickBakedSize(
  baked: readonly number[],
  wanted: number,
): number {
  const target = Math.min(Math.max(wanted, RENDER_MIN_PX), RENDER_MAX_PX);
  let best = baked[0];
  for (const size of baked.slice(1)) {
    const difference = Math.abs(target - size);
    const bestDifference = Math.abs(target - best);
    if (
      difference < bestDifference ||
      (difference === bestDifference && size > best)
    )
      best = size;
  }
  return best;
}

/**
 * Finds the used sizes no font in the bake covers.
 *
 * Which fonts are checked follows what the app can draw with, the same way the glyph check does it:
 * each imported font when there are any (they all render the app's text, and a family missing a size
 * is the bug worth reporting), the engine's built-in font when there are none. Beside imported fonts, the
 * built-in one is checked against `defaultFamilySizes`. A build that knows which family draws each size
 * passes `usedBy`, and each font is then checked against its own sizes.
 *
 * @returns `gaps` are sizes that will snap; `crowded` are the families baked at more sizes than `maxSizes`.
 */
export function findSizeGaps({
  sizes = [],
  defaultFamilySizes = [],
  fonts = [],
  usedBy,
  builtinSizes = BUILTIN_DEFAULT_SIZES,
  maxSizes = PROFILE_FONT_LIMITS.MCU.sizes,
}: {
  /** Sizes the app uses (from analyzeFontSizes). */
  sizes?: number[];
  /** The sizes of its text in no named family (from analyzeFontSizes). */
  defaultFamilySizes?: number[];
  /** bakeFont() results or jobs; empty means built-in font only. */
  fonts?: SizedFont[];
  /** The sizes each family draws, the built-in font's under BUILTIN_FAMILY; replaces the two above. */
  usedBy?: ReadonlyMap<string, readonly number[]>;
  /** The built-in sizes the firmware has (from resolveBuiltinSizes). */
  builtinSizes?: readonly number[];
  /** The sizes of one family the firmware holds. */
  maxSizes?: number;
}): {gaps: SizeGap[]; crowded: CrowdedFamily[]} {
  const checked = fonts.map(font => ({
    family: font.family,
    baked: bakedSizes(font),
    drawn: usedBy ? (usedBy.get(font.family) ?? []) : sizes,
  }));
  checked.push({
    family: BUILTIN_FAMILY,
    baked: [...builtinSizes],
    drawn: usedBy
      ? (usedBy.get(BUILTIN_FAMILY) ?? [])
      : fonts.length
        ? defaultFamilySizes
        : [...new Set([...sizes, ...defaultFamilySizes])],
  });

  const gaps: SizeGap[] = [];
  const crowded: CrowdedFamily[] = [];
  for (const {family, baked, drawn} of checked) {
    if (!baked.length) continue;
    // The built-in font is not registered, so the limit is not for it.
    if (family !== BUILTIN_FAMILY && baked.length > maxSizes)
      crowded.push({family, sizes: baked});
    for (const size of drawn)
      if (!baked.includes(size))
        gaps.push({size, family, snapsTo: pickBakedSize(baked, size), baked});
  }
  return {gaps: gaps.sort((left, right) => left.size - right.size), crowded};
}

const MAX_LISTED = 8;

/** `[a, b, c]` as an assets.config.js `sizes` line would spell it. */
const sizeList = (sizes: Iterable<number>) =>
  `[${[...sizes].sort((left, right) => left - right).join(', ')}]`;

/** A family name as a valid object key (a family is a file basename — `Inter-Regular` needs quotes). */
const configKey = (family: string) =>
  /^[A-Za-z_$][\w$]*$/.test(family) ? family : JSON.stringify(family);

/** What each profile holds of one limit, for a warning. */
const profileLimits = (limit: 'families' | 'sizes') =>
  `By default the MCU profile holds ${PROFILE_FONT_LIMITS.MCU[limit]}, MCU_PSRAM ` +
  `${PROFILE_FONT_LIMITS.MCU_PSRAM[limit]} and DESKTOP ${PROFILE_FONT_LIMITS.DESKTOP[limit]}. ` +
  `A firmware refuses an app with more than it holds.`;

/**
 * Renders the size check as a developer-facing warning, ending with the change that fixes it.
 *
 * @returns The warning text (empty when there is nothing to report).
 */
export function formatFontSizeReport({
  gaps = [],
  crowded = [],
  dynamic = [],
  oversized = [],
  fonts = [],
  maxFamilies = PROFILE_FONT_LIMITS.MCU.families,
}: {
  /** From findSizeGaps(). */
  gaps?: SizeGap[];
  /** From findSizeGaps(). */
  crowded?: CrowdedFamily[];
  /** From analyzeFontSizes(). */
  dynamic?: DynamicSize[];
  /** From analyzeFontSizes(). */
  oversized?: OversizedSize[];
  /** The same fonts, for the suggested config line. */
  fonts?: SizedFont[];
  /** The font families the firmware holds. */
  maxFamilies?: number;
}): string {
  const blocks: string[] = [];
  const fontCount = fonts.reduce(
    (count, font) => count + bakedSizes(font).length,
    0,
  );
  const fontRoom =
    `In Flow B, give ErbConfig::fonts room for ${fontCount} fonts too\n` +
    `       (ER_BOARD_FONT_COUNT=${fontCount} in the board examples).`;

  if (oversized.length) {
    const lines = oversized.slice(0, MAX_LISTED).map(entry => {
      const place = entry.position ? `${entry.position}  ` : '';
      const value = entry.expr === `${entry.size}` ? '' : ` (${entry.size}px)`;
      return `  ${place}fontSize: ${entry.expr}${value}`;
    });
    if (oversized.length > MAX_LISTED)
      lines.push(`  … and ${oversized.length - MAX_LISTED} more`);
    blocks.push(
      `embedded-react: ${oversized.length} font size(s) are past the ${FONT_SIZE_MAX}px limit and will render at ` +
        `${FONT_SIZE_MAX}px:\n${lines.join('\n')}\n  fix: use ${FONT_SIZE_MAX} or less`,
    );
  }

  if (gaps.length) {
    const lines = gaps
      .slice(0, MAX_LISTED)
      .map(
        gap =>
          `  ${gap.size}px → renders at ${gap.snapsTo}px in ${gap.family} (baked: ${gap.baked.join(', ')})`,
      );
    if (gaps.length > MAX_LISTED)
      lines.push(`  … and ${gaps.length - MAX_LISTED} more`);
    blocks.push(
      `embedded-react: ${gaps.length} font size(s) the app uses are not baked and will render on the ` +
        `device at the nearest baked size:\n${lines.join('\n')}\n${gapFix(gaps, fonts)}`,
    );
  }

  if (dynamic.length) {
    const total = dynamic.reduce((sum, entry) => sum + entry.count, 0);
    const lines = dynamic.slice(0, MAX_LISTED).map(entry => {
      const times = entry.count > 1 ? `  (×${entry.count})` : '';
      return `  fontSize: ${entry.expr}${times}`;
    });
    if (dynamic.length > MAX_LISTED)
      lines.push(`  … and ${dynamic.length - MAX_LISTED} more`);
    blocks.push(
      `embedded-react: ${total} fontSize value(s) could not be read at build time, so no size was ` +
        `baked for them (each snaps to the nearest baked size at runtime):\n${lines.join('\n')}\n` +
        `  fix: name the size where it is used, from a module-level constant the bake can fold ` +
        `(const TYPE = {body: 14};\n       fontSize: TYPE.body) — one arriving through a prop or ` +
        `state can't be traced. Or pin the sizes:\n       assets.config.js → ` +
        `fonts: {${fonts.length ? configKey(fonts[0].family) : '<Family>'}: {sizes: [...]}}`,
    );
  }

  if (crowded.length) {
    const lines = crowded.map(
      ({family, sizes}) =>
        `  ${family} at ${sizes.length} sizes: ${sizes.join(', ')}`,
    );
    const most = Math.max(...crowded.map(({sizes}) => sizes.length));
    blocks.push(
      `embedded-react: more sizes of one font than every firmware holds:\n${lines.join('\n')}\n` +
        `  ${profileLimits('sizes')}\n` +
        `  fix: if your firmware holds fewer than ${most}, build it with ERUI_MAX_FONT_SIZES=${most}. ${fontRoom}\n` +
        `       Or pin fewer sizes: assets.config.js → fonts: {${configKey(crowded[0].family)}: {sizes: [...]}}`,
    );
  }

  if (fonts.length > maxFamilies) {
    blocks.push(
      `embedded-react: more imported font families than every firmware holds:\n` +
        `  ${fonts.length} families: ${fonts.map(font => font.family).join(', ')}\n` +
        `  ${profileLimits('families')}\n` +
        `  fix: if your firmware holds fewer than ${fonts.length}, build it with ERUI_MAX_FONT_FAMILIES=${fonts.length}. ${fontRoom}`,
    );
  }

  return blocks.join('\n');
}

/** The config (or design) change that closes a set of gaps. */
function gapFix(gaps: SizeGap[], fonts: SizedFont[]): string {
  const fixes: string[] = [];
  const builtinGaps = gaps.filter(gap => gap.family === BUILTIN_FAMILY);
  const [offered, unknown] = [true, false].map(isOffered =>
    builtinGaps
      .map(gap => gap.size)
      .filter(size => BUILTIN_SIZES.includes(size) === isOffered),
  );
  if (offered.length) {
    const flags = offered.map(size => `ERUI_FONT_INTER_${size}=1`).join(', ');
    fixes.push(
      `  fix: build the firmware with ${flags} and list the sizes it has:\n       assets.config.js → ` +
        `builtinFont: {sizes: ${sizeList(new Set([...builtinGaps[0].baked, ...offered]))}}`,
    );
  }
  if (unknown.length) {
    fixes.push(
      `  fix: the built-in font comes in even sizes from ${BUILTIN_SIZES[0]} to ${BUILTIN_SIZES.at(-1)} — use one of ` +
        `those, or import a .ttf/.otf\n       and bake your own (assets.config.js → fonts: ` +
        `{<Family>: {sizes: ${sizeList(new Set(unknown))}}})`,
    );
  }
  const perFamily = fonts
    .map(font => {
      const missing = gaps
        .filter(gap => gap.family === font.family)
        .map(gap => gap.size);
      if (!missing.length) return null;
      const wanted = new Set([...bakedSizes(font), ...missing]);
      return `${configKey(font.family)}: {sizes: ${sizeList(wanted)}}`;
    })
    .filter(Boolean);
  if (perFamily.length) {
    fixes.push(`  fix: assets.config.js → fonts: {${perFamily.join(', ')}}`);
  }
  return fixes.join('\n');
}

let lastWarning: string | null = null; // dev loops re-bake on every save — don't reprint an unchanged warning

/**
 * Checks size coverage and warns. Repeats are suppressed while the warning is unchanged, so a
 * watch/hot-reload loop reports each gap once rather than on every save.
 *
 * @returns What was found (both empty when clean).
 */
export function warnFontSizes({
  used,
  fonts = [],
  usedBy,
  builtinSizes,
  maxSizes,
  maxFamilies,
  log = console.warn,
}: {
  /** analyzeFontSizes() result. */
  used: Partial<FontSizeUsage> | null | undefined;
  /** bakeFont() results or jobs; empty means built-in font only. */
  fonts?: SizedFont[];
  /** The sizes each family draws (see findSizeGaps); replaces the sizes in `used`. */
  usedBy?: ReadonlyMap<string, readonly number[]>;
  /** The built-in sizes the firmware has (see findSizeGaps). */
  builtinSizes?: readonly number[];
  /** The sizes of one family the firmware holds (see findSizeGaps). */
  maxSizes?: number;
  /** The font families the firmware holds. */
  maxFamilies?: number;
  /** Sink for the warning. */
  log?: (text: string) => void;
}): {gaps: SizeGap[]; crowded: CrowdedFamily[]} {
  const {
    sizes = [],
    defaultFamilySizes = [],
    dynamic = [],
    oversized = [],
  } = used ?? {};
  const {gaps, crowded} = findSizeGaps({
    sizes,
    defaultFamilySizes,
    fonts,
    usedBy,
    builtinSizes,
    maxSizes,
  });
  const text = formatFontSizeReport({
    gaps,
    crowded,
    dynamic,
    oversized,
    fonts,
    maxFamilies,
  });
  if (text && text !== lastWarning) log(text);
  lastWarning = text || null;
  return {gaps, crowded};
}
