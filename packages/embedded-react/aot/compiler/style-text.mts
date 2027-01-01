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

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {attemptLowering, check} from './check.mts';
import {shapeOf} from './typing.mts';
import {
  BootReadError,
  bootEnvOf,
  bootSlotOf,
  foldBoot,
  isBoot,
} from './boot.mts';
import {
  lowerStyle,
  isStyleKey,
  STYLE_KEYS,
  FONT_FAMILY_KEY,
  DYN_FIELDS,
  OPACITY_OPAQUE,
  parseColorValue,
  angleDegrees,
  lowerTransformEntry,
  RADIANS_TO_DEGREES,
  TRANSFORM_FIELDS,
  TRANSFORM_KEYS,
} from '../style-map.mts';
import {parseColor} from '../../src/embedded-react/svg-ops.mts';
import {aotError, checkEngineString} from './diagnostics.mts';
import {
  at,
  checkAnimatedStyleKey,
  checkAttributes,
  checkStyleKey,
  inlineFragments,
  TEXT_SPAN,
} from './elements/props.mts';
import {
  RuntimeLeaf,
  evalStatic,
  foldScope,
  holdsRuntime,
  rethrowFoldLimit,
  withUndefined,
} from './static-eval.mts';
import {
  asWritten,
  builtValueOf,
  choiceIn,
  writtenOf,
} from './picked-values.mts';
import {
  foldRuntime,
  jsxChildText,
  lowerExpr,
  lowerText,
  knownTest,
  stringLookupIn,
} from './expressions.mts';
import {
  ANIMATED_COLOR_KEYS,
  ANIMATED_STYLE_PROPS,
  ANIMATED_TRANSFORM_PROPS,
  parseInterp,
} from './animations.mts';
import type * as t from '@babel/types';
import type {BootValue} from './boot.mts';
import type {Interpolation} from './animations.mts';
import type {AotError} from './diagnostics.mts';
import type {IrFontFamily, IrPropValue} from './ir/nodes.mts';
import type {IrText, IrTextPart} from './ir/text.mts';
import type {ElementSpec} from './elements/props.mts';
import type {
  DynAssign,
  EngineName,
  Env,
  PropConstant,
  Scope,
  StaticAssign,
} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** An animated value bound to a node property on the engine's native driver, optionally through a mapping. */
export interface AnimBind {
  /** The animated value's handle. */
  slotName: string;
  /** The ER_PROP_* it drives. */
  prop: string;
  interpolation?: Interpolation;
}

/** What a style writes to an ERProps field: a constant, or a state-driven value. */
type FieldWrite = {constant: PropConstant} | {value: IrPropValue};

/** An element's merged style: constant field writes, state-driven ones, animated-value binds and its font. */
export interface StyleAssigns {
  staticAssigns: StaticAssign[];
  dynamicAssigns: DynAssign[];
  binds: AnimBind[];
  /** The last `fontFamily` written, or null for the built-in font. */
  fontFamily: IrFontFamily | null;
}

/** One inline segment of a multi-span <Text>: its text, and the constant for each ERTextSpan field. */
export interface TextSpan {
  text: string;
  color: PropConstant;
  font_size: PropConstant;
  font_weight: PropConstant;
  font_style: PropConstant;
  text_decoration: PropConstant;
  letter_spacing: PropConstant;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** Pixel style keys state cannot drive but a value worked out at boot still sets, with their ERProps fields. */
const BOOT_PIXEL_FIELDS: Record<string, string> = {
  left: 'left',
  top: 'top',
  right: 'right',
  bottom: 'bottom',
  flexBasis: 'flex_basis',
};

/** A span's weight, style or decoration that takes its parent's. */
const SPAN_INHERIT = 0xff;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A JSX attribute's value as an expression: a bare `name` is `true`, `name="x"` the string, `name={expr}` the
 * expression.
 *
 * @param attribute  The attribute.
 *
 * @returns Its value.
 */
export function attrExpr(
  attribute: t.JSXAttribute,
): t.Expression | t.JSXEmptyExpression {
  const attributeValue = attribute.value;
  if (!attributeValue) return {type: 'BooleanLiteral', value: true};
  if (attributeValue.type === 'StringLiteral') return attributeValue;
  if (attributeValue.type === 'JSXExpressionContainer')
    return attributeValue.expression;

  return attributeValue;
}

/**
 * A static ARGB8888 value from a CSS color string or number.
 *
 * @param value  The color.
 *
 * @returns Its value.
 */
export const argbValue = (value: unknown): number =>
  parseColor(String(value)) >>> 0;

/**
 * Refuses an animated binding whose values do not fit the key: a color key takes only an interpolation onto
 * colors, and every other key only numbers.
 *
 * @param key  The style or transform key.
 * @param interpolation  The binding's interpolation, or undefined for the value itself.
 * @param node  The node to pin an error to.
 */
function checkAnimatedColor(
  key: string,
  interpolation: Interpolation | undefined,
  node: t.Node,
): void {
  if (ANIMATED_COLOR_KEYS.has(key) && !interpolation?.colors) {
    throw at(
      aotError(
        `AOT: an animated "${key}" needs colors`,
        "bind value.interpolate({inputRange: [0, 1], outputRange: ['#000', '#fff']}) rather than a number.",
      ),
      node,
    );
  }
  if (!ANIMATED_COLOR_KEYS.has(key) && interpolation?.colors) {
    throw at(
      aotError(
        `AOT: an animated "${key}" takes numbers, not colors`,
        'an outputRange of colors drives backgroundColor or color.',
      ),
      node,
    );
  }
}

/**
 * Lowers a dynamic (state-referencing) color expression to an ARGB value: a color, or a ternary of them.
 *
 * @param node  The color expression.
 * @param environment  The expression environment.
 *
 * @returns The value.
 */
export function lowerColorValue(node: t.Node, environment: Env): IrPropValue {
  if (node.type === 'StringLiteral') {
    return {kind: 'constant', value: parseColorValue(node.value)};
  }

  if (node.type === 'ConditionalExpression') {
    const known = knownTest(
      node.test,
      foldScope(environment, environment.constants ?? {}),
    );
    if (known !== null) {
      const picked = known ? node.consequent : node.alternate;
      return lowerColorValue(picked, environment);
    }
    return {
      kind: 'select',
      test: lowerExpr(node.test, environment),
      whenTrue: lowerColorValue(node.consequent, environment),
      whenFalse: lowerColorValue(node.alternate, environment),
    };
  }

  // A name or a field takes what it was given: a theme's color, a prop, a memo.
  const written = writtenOf(node, environment);
  if (written) return lowerColorValue(written.node, written.environment);

  // A const worked out at boot picks its color at boot, from its own expression.
  const bootAlias = bootAliasOf(node, environment);
  if (bootAlias) {
    const picked = tryLowering(() =>
      lowerColorValue(bootAlias.node, bootAlias.environment),
    );
    if (picked) return picked;
  }

  // A statically resolvable color (a const string, or a theme token like `theme.card`) folds to a literal.
  try {
    const color = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
    );
    if (typeof color === 'string') {
      return {kind: 'constant', value: parseColorValue(color)};
    }
  } catch {
    /* not static — fall through to the error below */
  }

  // `COLORS[mode]`: a color for each string the state holds.
  const lookup = stringLookupIn(node, environment);
  if (lookup) return lowerColorValue(lookup, environment);

  throw new Error(
    'AOT: a dynamic color must be a color string literal or a ternary of them',
  );
}

/**
 * Sets a color prop: a constant, or a value state drives.
 *
 * @param field  The ERProps field.
 * @param node  The color expression.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 * @param assigns  The element's constant and state-driven writes, which take it.
 */
export function assignColor(
  field: string,
  node: t.Node,
  scope: Scope,
  environment: Env,
  assigns: Pick<StyleAssigns, 'staticAssigns' | 'dynamicAssigns'>,
): void {
  let color: unknown;
  try {
    color = evalStatic(node, scope);
  } catch {
    assigns.dynamicAssigns.push({
      field,
      value: lowerColorValue(node, environment),
    });
    return;
  }
  assigns.staticAssigns.push({field, value: parseColorValue(String(color))});
}

/**
 * Sets a color field from an entry of a folded object, which can be a value worked out at run time.
 *
 * @param field  The ERProps field.
 * @param entry  The entry.
 * @param location  What to blame for an error.
 * @param environment  The expression environment.
 * @param assigns  The assigns it joins.
 */
export function assignColorEntry(
  field: string,
  entry: unknown,
  location: t.Node,
  environment: Env,
  assigns: Pick<StyleAssigns, 'staticAssigns' | 'dynamicAssigns'>,
): void {
  if (!holdsRuntime(entry) && !isBoot(entry)) {
    assigns.staticAssigns.push({field, value: parseColorValue(String(entry))});
    return;
  }
  const written = asWritten(entry, environment, location.loc);
  assigns.dynamicAssigns.push({
    field,
    value: lowerColorValue(written.node, written.environment),
  });
}

/**
 * Lowers a dynamic enum-style expression (e.g. `flexDirection: row ? 'row' : 'column'`) to its ER_* constant
 * (or a ternary of them), looking values up in the style key's enum `table`.
 *
 * @param node  The enum expression.
 * @param table  The RN value → ER_* constant table.
 * @param environment  The expression environment.
 *
 * @returns The value.
 */
export function lowerEnumValue(
  node: t.Node,
  table: Record<string, EngineName>,
  environment: Env,
): IrPropValue {
  if (node.type === 'StringLiteral') {
    const enumConstant = Object.hasOwn(table, node.value)
      ? table[node.value]
      : undefined;
    if (!enumConstant) {
      throw aotError(
        `AOT: unsupported enum value "${node.value}"`,
        `one of: ${Object.keys(table).join(', ')}`,
      );
    }

    return {kind: 'constant', value: enumConstant};
  }
  if (node.type === 'ConditionalExpression') {
    const known = knownTest(
      node.test,
      foldScope(environment, environment.constants ?? {}),
    );
    if (known !== null) {
      const picked = known ? node.consequent : node.alternate;
      return lowerEnumValue(picked, table, environment);
    }
    return {
      kind: 'select',
      test: lowerExpr(node.test, environment),
      whenTrue: lowerEnumValue(node.consequent, table, environment),
      whenFalse: lowerEnumValue(node.alternate, table, environment),
    };
  }

  // A name or a field takes what it was given: a theme's value, a prop, a memo.
  const written = writtenOf(node, environment);
  if (written) return lowerEnumValue(written.node, table, written.environment);

  // A const worked out at boot picks its value at boot, from its own expression.
  const bootAlias = bootAliasOf(node, environment);
  if (bootAlias) {
    const picked = tryLowering(() =>
      lowerEnumValue(bootAlias.node, table, bootAlias.environment),
    );
    if (picked) return picked;
  }

  // A statically resolvable enum (a const string) folds to its constant.
  try {
    const enumValue = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
    );
    if (typeof enumValue === 'string' && Object.hasOwn(table, enumValue)) {
      return {kind: 'constant', value: table[enumValue]};
    }
  } catch {
    /* not static — fall through */
  }

  throw aotError(
    'AOT: a state-driven enum style must be a string literal or a ternary of them',
    "e.g. flexDirection: wide ? 'row' : 'column'",
  );
}

/**
 * A static `fontFamily` value as a font: a family's name, or '' for the built-in font.
 *
 * @param value  The folded value.
 *
 * @returns The font; null for the built-in one.
 */
function staticFontFamily(value: unknown): IrFontFamily | null {
  if (typeof value !== 'string') {
    throw aotError(
      'AOT: style "fontFamily" must be a font\'s family name',
      "import the font file and use its name: import Manrope from './Manrope.ttf' → fontFamily: Manrope.",
    );
  }

  checkEngineString(value, 'ER_FONT_FAMILY_MAX', `font family "${value}"`);
  return value === '' ? null : {kind: 'static', name: value};
}

/**
 * Lowers a state-driven `fontFamily`: a string, such as a ternary of imported fonts.
 *
 * @param valueNode  The value expression.
 * @param environment  The expression environment.
 *
 * @returns The font.
 */
function dynamicFontFamily(valueNode: t.Node, environment: Env): IrFontFamily {
  const value = lowerExpr(valueNode, environment);
  if (shapeOf(value) !== 'string') {
    throw at(
      aotError(
        'AOT: a state-driven "fontFamily" must be a string',
        'pick between imported fonts: fontFamily: big ? ManropeLight : ManropeMedium.',
      ),
      valueNode,
    );
  }

  return {kind: 'value', value};
}

/**
 * A state-driven angle rewritten as a number of degrees: `${turn}deg`, `turn + 'deg'`, an angle string, or a
 * ternary of them. Anything else is left as it is, for a number of degrees.
 *
 * @param node  The angle expression.
 * @param environment  The expression environment.
 *
 * @returns The expression in degrees.
 */
function angleExpression(node: t.Expression, environment: Env): t.Expression {
  const number = (value: number): t.Expression =>
    ({type: 'NumericLiteral', value}) as t.Expression;
  // An amount in a unit, in degrees; null for a unit that is not an angle's.
  const inUnit = (
    amount: t.Expression,
    unit: string | null | undefined,
  ): t.Expression | null => {
    if (unit?.trim() === 'deg') return amount;
    if (unit?.trim() !== 'rad') return null;
    return {
      type: 'BinaryExpression',
      operator: '*',
      left: amount,
      right: number(RADIANS_TO_DEGREES),
    } as t.Expression;
  };

  if (node.type === 'ConditionalExpression') {
    return {
      ...node,
      consequent: angleExpression(node.consequent, environment),
      alternate: angleExpression(node.alternate, environment),
    };
  }

  if (
    node.type === 'TemplateLiteral' &&
    node.expressions.length === 1 &&
    node.quasis[0].value.cooked === ''
  ) {
    const degrees = inUnit(
      node.expressions[0] as t.Expression,
      node.quasis[1].value.cooked,
    );
    if (degrees) return degrees;
  }

  if (
    node.type === 'BinaryExpression' &&
    node.operator === '+' &&
    node.right.type === 'StringLiteral' &&
    node.left.type !== 'PrivateName'
  ) {
    const degrees = inUnit(node.left, node.right.value);
    if (degrees) return degrees;
  }

  // An angle string, written out or held in a const.
  try {
    const angle = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
    );
    if (typeof angle === 'string') return number(angleDegrees(angle));
  } catch {
    /* not static: a number of degrees */
  }

  return node;
}

/**
 * The diagnostic for a style key the AOT has no lowering for, static or dynamic.
 *
 * @param key  The style key.
 *
 * @returns The error, for the caller to throw.
 */
const unknownStyleKey = (key: string): AotError =>
  aotError(
    `AOT: style "${key}" is not supported by the AOT (no ERProps lowering)`,
    `Flow A may accept it; Flow B lowers these: ${STYLE_KEYS.join(', ')}.`,
  );

/**
 * Lowers one STATIC style key/value, telling the two failures apart: a key the AOT has no lowering for
 * at all, and a known key whose value it rejects. Neither is reported as a state-driven value.
 *
 * @param key  The style key.
 * @param value  Its folded value.
 *
 * @returns The ERProps writes; none for an undefined or null value.
 */
function lowerStyleChecked(key: string, value: unknown): StaticAssign[] {
  // A null or undefined value is a no-op, as in Flow A, so the key is judged only when there is a value to lower.
  if (value === undefined || value === null) return [];

  if (!isStyleKey(key)) {
    throw unknownStyleKey(key);
  }

  try {
    return lowerStyle({[key]: value});
  } catch (error) {
    // style-map's own value errors already name the key in some cases — don't say it twice.
    const message = String((error as Error).message);
    const reason = message.startsWith(`${key}: `)
      ? message.slice(key.length + 2)
      : message;
    throw aotError(`AOT: unsupported value for style "${key}": ${reason}`);
  }
}

/**
 * Lowers one dynamic inline-style value to ERProps field assignment(s).
 *
 * @param key  The style key.
 * @param valueNode  Its state-driven value.
 * @param environment  The expression environment.
 *
 * @returns The ERProps writes.
 */
function lowerDynamicStyleValue(
  key: string,
  valueNode: t.Node,
  environment: Env,
): DynAssign[] {
  // Own properties only, so a key like `toString` cannot resolve to Object.prototype and emit `p.undefined`.
  const dynamicField = Object.hasOwn(DYN_FIELDS, key)
    ? DYN_FIELDS[key]
    : undefined;
  // Report an unknown key as such; advising "make it static" would only lead to the unknown-key error next.
  if (!dynamicField && !isStyleKey(key)) {
    throw unknownStyleKey(key);
  }

  if (!dynamicField) {
    throw aotError(
      `AOT: a state-driven value for style "${key}" is not supported (static only)`,
      `state-driven styles supported: colors, opacity, sizes/margins/padding, and the ` +
        `enums (flexDirection, flexWrap, alignItems, alignSelf, justifyContent, position, ` +
        `display, textAlign). Make "${key}" static, or drive the change another way.`,
    );
  }

  // Colors and enums lower to a constant or a choice of constants.
  if (dynamicField.kind === 'color') {
    return [
      {
        field: dynamicField.field,
        value: lowerColorValue(valueNode, environment),
      },
    ];
  }

  if (dynamicField.kind === 'enum') {
    return [
      {
        field: dynamicField.field,
        value: lowerEnumValue(valueNode, dynamicField.table, environment),
      },
    ];
  }

  // Opacity and every size are numbers.
  const valueExpression = lowerExpr(valueNode, environment);
  if (shapeOf(valueExpression) === 'string') {
    const error = aotError(
      `AOT: style "${key}" needs a number, but the value is a string`,
      "JS would coerce the string; the AOT doesn't. Keep the state numeric — useState(10), not useState('10').",
    );
    if (valueNode.loc) {
      error.aotLoc = valueNode.loc.start;
    }

    throw error;
  }
  if (dynamicField.kind === 'opacity') {
    return [
      {
        field: dynamicField.field,
        value: {kind: 'opacity', value: valueExpression},
      },
    ];
  }

  // A byte field takes a float with its fraction dropped, where a dimension would round it.
  if (dynamicField.kind === 'byte') {
    return [
      {
        field: dynamicField.field,
        value: {kind: 'float', value: valueExpression},
      },
    ];
  }

  return [
    {
      field: dynamicField.field,
      value: {kind: 'dimension', value: valueExpression},
    },
  ];
}

/**
 * The expression and environment of a value worked out at boot that `node` reads as a whole (a const, or an
 * entry of one), for a lowering that picks between literals.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The value's own expression and the environment it lowers in, or null.
 */
function bootAliasOf(
  node: t.Node,
  environment: Env,
): {node: t.Expression; environment: Env} | null {
  let value: unknown;
  try {
    value = evalStatic(
      node,
      foldScope(environment, environment.constants ?? {}),
      'boot',
    );
  } catch {
    return null;
  }

  if (!isBoot(value) || !value.node || value.node === node) return null;
  const bootEnvironment = bootEnvOf(value);
  return bootEnvironment && {node: value.node, environment: bootEnvironment};
}

/**
 * A style entry worked out at boot, as the runtime write of its field: a size or an opacity. Null for a value
 * boot cannot work out, one that is no number, or a key that takes no runtime number, which then fold.
 *
 * @param key  The style key.
 * @param value  The entry.
 *
 * @returns The write, or null.
 */
export function bootStyleAssign(
  key: string,
  value: BootValue,
): DynAssign | null {
  const dynamicField = Object.hasOwn(DYN_FIELDS, key)
    ? DYN_FIELDS[key]
    : undefined;
  const pixelField = Object.hasOwn(BOOT_PIXEL_FIELDS, key)
    ? BOOT_PIXEL_FIELDS[key]
    : undefined;
  // A color or an enum lowers its own expression (a ternary of literals) against the names it reads.
  if (dynamicField?.kind === 'color' || dynamicField?.kind === 'enum') {
    const environment = bootEnvOf(value);
    const valueNode = value.node;
    if (!environment || !valueNode) return null;
    const propValue = tryLowering(() =>
      dynamicField.kind === 'enum'
        ? lowerEnumValue(valueNode, dynamicField.table, environment)
        : lowerColorValue(valueNode, environment),
    );
    return propValue && {field: dynamicField.field, value: propValue};
  }

  const isNumeric =
    pixelField ||
    dynamicField?.kind === 'opacity' ||
    dynamicField?.kind === 'byte' ||
    dynamicField?.kind === 'num';
  if (!isNumeric) return null;
  value.name ??= key;

  const slot = bootSlotOf(value);
  if (!slot || (slot.type.kind !== 'int' && slot.type.kind !== 'float')) {
    return null;
  }

  return {
    field: pixelField ?? dynamicField!.field,
    value: {
      kind:
        dynamicField?.kind === 'opacity'
          ? 'opacity'
          : dynamicField?.kind === 'byte'
            ? 'float'
            : 'dimension',
      value: {kind: 'boot', slot, type: slot.type},
    },
  };
}

/**
 * Lowers a style value worked out at boot: as a state-driven one, or, for an inset or flexBasis, which state
 * cannot drive, as the pixel size it is.
 *
 * @param key  The style key.
 * @param valueNode  The value expression.
 * @param environment  The expression environment.
 *
 * @returns The runtime writes.
 */
function lowerBootStyleValue(
  key: string,
  valueNode: t.Node,
  environment: Env,
): DynAssign[] {
  if (!Object.hasOwn(BOOT_PIXEL_FIELDS, key)) {
    return lowerDynamicStyleValue(key, valueNode, environment);
  }

  const value = lowerExpr(valueNode, environment);
  if (shapeOf(value) !== 'number') {
    throw new Error(`AOT: style "${key}" needs a number`);
  }

  return [{field: BOOT_PIXEL_FIELDS[key], value: {kind: 'dimension', value}}];
}

/**
 * Runs a lowering whose failure picks a fallback.
 *
 * @param attempt  The lowering.
 *
 * @returns What it returns, or null when it throws.
 */
function tryLowering<Result>(attempt: () => Result): Result | null {
  try {
    return attemptLowering(attempt);
  } catch {
    return null;
  }
}

/**
 * Whether a style already writes `field`, counting its percentage twin: `width: '50%'` lowers to
 * `width_percent`, and the author has still set the width. Used by the components that fall back to a
 * built-in size or inset when the style leaves one out — without the twin they inject a pixel default
 * ALONGSIDE the percentage, and the engine prefers the pixel value for a size.
 *
 * @param staticAssigns  Static field writes from collectStyleAssigns().
 * @param dynamicAssigns  State-driven field writes from collectStyleAssigns().
 * @param field  ERProps field to look for.
 *
 * @returns Whether either list writes the field or its `_percent` twin.
 */
export const styleWrites = (
  staticAssigns: {field: string}[],
  dynamicAssigns: {field: string}[],
  field: string,
): boolean =>
  [field, `${field}_percent`].some(
    fieldName =>
      staticAssigns.some(assign => assign.field === fieldName) ||
      dynamicAssigns.some(assign => assign.field === fieldName),
  );

/**
 * Whether two writes set a field to the same thing.
 *
 * @param left  One.
 * @param right  The other.
 *
 * @returns Whether they do.
 */
const isSameWrite = (left: FieldWrite, right: FieldWrite): boolean =>
  left === right ||
  ('constant' in left &&
    'constant' in right &&
    Object.is(left.constant, right.constant));

/**
 * One side of a choice between two writes of a field.
 *
 * @param write  The side.
 * @param other  The other side.
 * @param environment  The expression environment.
 *
 * @returns The value.
 */
function choiceValue(
  write: FieldWrite,
  other: FieldWrite,
  environment: Env,
): IrPropValue {
  if ('value' in write) return write.value;
  // A constant opacity is scaled to a byte already, so one beside a state-driven opacity is scaled back.
  if (
    'value' in other &&
    other.value.kind === 'opacity' &&
    typeof write.constant === 'number'
  ) {
    const opacity = {
      type: 'NumericLiteral',
      value: write.constant / OPACITY_OPAQUE,
    } as t.NumericLiteral;
    return {kind: 'opacity', value: lowerExpr(opacity, environment)};
  }
  return {kind: 'constant', value: write.constant};
}

/**
 * The style key an ERProps field is set by, for an error.
 *
 * @param field  The field.
 *
 * @returns The key.
 */
function styleKeyOf(field: string): string {
  if (field.startsWith('transform_origin')) return 'transformOrigin';
  if (field.startsWith('transform_')) return 'transform';
  if (field.startsWith('gradient_')) return 'backgroundImage';
  if (field.startsWith('shadow_offset')) return 'shadowOffset';
  return field
    .replace(/_percent$/, '')
    .replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/**
 * The refusal of a style picked by state where only one side sets a key, and no style before it does.
 *
 * @param field  The key's ERProps field.
 * @param other  What the side without it sets.
 * @param isSwitchedOn  Whether the style is one a condition switches on, with no other side.
 *
 * @returns The error.
 */
function oneSidedStyle(
  field: string,
  other: ReadonlyMap<string, FieldWrite>,
  isSwitchedOn = false,
): AotError {
  const key = styleKeyOf(field);
  const isOtherUnit = [...other.keys()].some(
    otherField =>
      otherField === `${field}_percent` || `${otherField}_percent` === field,
  );
  if (isOtherUnit) {
    return isSwitchedOn
      ? aotError(
          `AOT: a style switched on by a condition sets "${key}" in pixels where the styles before it use a percentage, or the other way round`,
          'use the same unit in both.',
        )
      : aotError(
          `AOT: a style picked by state has "${key}" in pixels on one side and as a percentage on the other`,
          'use the same unit on both sides.',
        );
  }
  if (isSwitchedOn) {
    return aotError(
      `AOT: a style switched on by a condition sets "${key}", which has no value while the style is off`,
      `set "${key}" in a style before this one: ` +
        'style={[styles.row, selected && styles.rowSelected]}.',
    );
  }
  return aotError(
    `AOT: a style picked by state needs the same keys on both sides, but only one sets "${key}"`,
    `set "${key}" on both sides, or in a style before this one: ` +
      'style={[styles.card, dark ? styles.dark : styles.light]}.',
  );
}

/**
 * Whether a style expression is written as no style: null, undefined or false.
 *
 * @param node  The expression.
 *
 * @returns Whether it is.
 */
const isNoStyle = (node: t.Node): boolean =>
  node.type === 'NullLiteral' ||
  (node.type === 'BooleanLiteral' && !node.value) ||
  (node.type === 'Identifier' && node.name === 'undefined');

/**
 * Collects an element's merged style into static field assigns and dynamic (state-driven) field assigns.
 * Inline object values are tried statically first; a value that references state becomes a dynAssign.
 * Later style sources override earlier ones per field (RN merge), kept in `fields` by ERProps field. A key the
 * element's node neither lays out nor draws with is refused.
 *
 * @param openingElement  The element's opening tag.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 * @param spec  The element, for the style keys it takes.
 * @param bootValues  How a value worked out at boot is set: once at build, or taken at the build's panel.
 *
 * @returns The style's constant writes, state-driven writes, and animated-value binds.
 */
export function collectStyleAssigns(
  openingElement: t.JSXOpeningElement,
  scope: Scope,
  environment: Env,
  spec: ElementSpec,
  bootValues: 'boot' | 'fold' = 'boot',
): StyleAssigns {
  // ERProps field → its last write: a constant, or a state-driven value.
  const fields = new Map<string, FieldWrite>();
  const binds: AnimBind[] = []; // animated values bound to node properties (native driver)
  // Undefined until a style names one; null is the built-in font.
  let fontFamily: IrFontFamily | null | undefined;

  // A size in pixels and its percentage twin are one style key, so a later write of either replaces both.
  const setField = (field: string, write: FieldWrite): void => {
    fields.delete(
      field.endsWith('_percent')
        ? field.slice(0, -'_percent'.length)
        : `${field}_percent`,
    );
    fields.set(field, write);
  };

  // The handle of an animated value used directly as a style value, or null.
  const animRef = (node: t.Node | null | undefined): string | null =>
    node?.type === 'Identifier' && environment.animations?.has(node.name)
      ? environment.animations.get(node.name)!.slotName
      : null;
  // `<animValue>.interpolate({ inputRange, outputRange, extrapolate })` → { slotName, interp } for a mapped bind.
  const animInterpRef = (
    node: t.Node | null | undefined,
  ): {slotName: string; interpolation: Interpolation} | null => {
    if (
      node?.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      !node.callee.computed &&
      (node.callee.property as t.Identifier).name === 'interpolate' &&
      node.callee.object.type === 'Identifier' &&
      environment.animations?.has(node.callee.object.name)
    ) {
      return {
        slotName: environment.animations.get(node.callee.object.name)!.slotName,
        interpolation: parseInterp(node.arguments[0], environment),
      };
    }

    return null;
  };

  // A later transform replaces an earlier one whole, as in RN: its fields and its binds.
  const transformBinds = new Set<AnimBind>();
  const clearTransform = (): void => {
    for (const field of TRANSFORM_FIELDS) {
      fields.delete(field);
    }

    for (const bind of transformBinds) {
      binds.splice(binds.indexOf(bind), 1);
    }

    transformBinds.clear();
  };

  // How a constant folds: a value worked out at boot only where nothing is set at runtime.
  const foldMode = bootValues === 'fold' ? 'fold' : 'strict';

  // Lowers a transform array. A constant entry folds, a state-driven one is set in the update, and an animated
  // one binds on the native driver.
  const applyTransform = (
    array: t.ArrayExpression,
    styleProp: t.Node,
  ): void => {
    clearTransform();
    for (const transformEntry of array.elements) {
      if (!transformEntry) continue;

      // An entry that is not written out has to fold whole.
      if (transformEntry.type !== 'ObjectExpression') {
        let entryValue: unknown;
        try {
          entryValue = evalStatic(
            transformEntry,
            withUndefined(scope),
            foldMode,
          );
        } catch {
          throw at(
            aotError(
              'AOT: a transform entry must be written out, or be a constant',
              'put the changing value inside the entry: transform: [{rotate: `${turn}deg`}].',
            ),
            transformEntry,
          );
        }

        checkStyleKey(spec, 'transform', styleProp);
        for (const assign of lowerStyleChecked('transform', [entryValue])) {
          setField(assign.field, {constant: assign.value});
        }
        continue;
      }

      for (const transformProp of transformEntry.properties) {
        if (transformProp.type !== 'ObjectProperty' || transformProp.computed) {
          throw at(
            aotError(
              'AOT: a transform entry takes plain keys only',
              "write each one out: transform: [{rotate: '45deg'}, {scale: 2}].",
            ),
            transformProp,
          );
        }

        const transformKey =
          (transformProp.key as t.Identifier).name ??
          (transformProp.key as t.StringLiteral).value;
        const direct = animRef(transformProp.value);
        const mapped = direct ? null : animInterpRef(transformProp.value);
        if (direct || mapped) {
          // An animated entry the engine has no property for is refused, not skipped.
          if (!Object.hasOwn(ANIMATED_TRANSFORM_PROPS, transformKey)) {
            throw at(
              aotError(
                `AOT: transform "${transformKey}" cannot be animated in Flow B`,
                `animated transforms: ${Object.keys(ANIMATED_TRANSFORM_PROPS).join(', ')}.`,
              ),
              transformProp,
            );
          }

          checkAnimatedStyleKey(spec, 'transform', styleProp);
          checkAnimatedColor(
            transformKey,
            mapped?.interpolation,
            transformProp,
          );
          for (const animationProp of ANIMATED_TRANSFORM_PROPS[transformKey]) {
            const bind: AnimBind = mapped
              ? {
                  slotName: mapped.slotName,
                  prop: animationProp,
                  interpolation: mapped.interpolation,
                }
              : {slotName: direct!, prop: animationProp};
            binds.push(bind);
            transformBinds.add(bind);
          }
          continue;
        }

        if (!Object.hasOwn(TRANSFORM_KEYS, transformKey)) {
          throw at(
            aotError(
              `AOT: transform "${transformKey}" is not supported`,
              `transforms: ${Object.keys(TRANSFORM_KEYS).join(', ')}.`,
            ),
            transformProp,
          );
        }

        checkStyleKey(spec, 'transform', styleProp);
        let constant: {value: unknown} | null;
        try {
          constant = {
            value: evalStatic(
              transformProp.value,
              withUndefined(scope),
              foldMode,
            ),
          };
        } catch {
          constant = null;
        }

        if (constant) {
          let assigns: StaticAssign[];
          try {
            assigns = lowerTransformEntry(transformKey, constant.value);
          } catch (error) {
            throw at(
              aotError(
                `AOT: unsupported value for transform "${transformKey}": ${(error as Error).message}`,
              ),
              transformProp,
            );
          }

          for (const assign of assigns) {
            setField(assign.field, {constant: assign.value});
          }
          continue;
        }

        // State drives it: a number, with an angle in degrees.
        const {fields: transformFields, angle} = TRANSFORM_KEYS[transformKey];
        const value = lowerExpr(
          angle
            ? angleExpression(transformProp.value as t.Expression, environment)
            : transformProp.value,
          environment,
        );
        if (shapeOf(value) === 'string') {
          throw at(
            aotError(
              `AOT: a state-driven transform "${transformKey}" needs a number`,
              angle
                ? 'give the angle as `${turn}deg`, or as a number of degrees.'
                : 'keep the state numeric.',
            ),
            transformProp,
          );
        }

        for (const field of transformFields) {
          setField(field, {value: {kind: 'float', value}});
        }
      }
    }
  };

  // Applies a style picked by state: each side over the style so far, then a choice for each field they leave apart.
  const applyChoice = (
    test: t.Expression,
    testEnvironment: Env,
    applyTrue: () => void,
    applyFalse: () => void,
    location: t.Node,
    isSwitchedOn = false,
  ): void => {
    const fieldsBefore = new Map(fields);
    const fontBefore = fontFamily;
    const bindsBefore = [...binds];
    const applySide = (apply: () => void) => {
      fields.clear();
      fieldsBefore.forEach((write, field) => fields.set(field, write));
      fontFamily = fontBefore;
      apply();
      if (
        binds.length !== bindsBefore.length ||
        binds.some((bind, index) => bind !== bindsBefore[index])
      ) {
        throw at(
          aotError(
            "AOT: a style picked by state can't set or replace an animated value",
            'put the animated value in a style of its own, after the one state picks.',
          ),
          location,
        );
      }
      return {fields: new Map(fields), fontFamily};
    };
    const whenTrue = applySide(applyTrue);
    const whenFalse = applySide(applyFalse);

    fields.clear();
    for (const field of new Set([
      ...whenTrue.fields.keys(),
      ...whenFalse.fields.keys(),
    ])) {
      const trueWrite = whenTrue.fields.get(field);
      const falseWrite = whenFalse.fields.get(field);
      if (!trueWrite || !falseWrite) {
        const other = trueWrite ? whenFalse.fields : whenTrue.fields;
        throw at(oneSidedStyle(field, other, isSwitchedOn), location);
      }
      fields.set(
        field,
        isSameWrite(trueWrite, falseWrite)
          ? trueWrite
          : {
              value: {
                kind: 'select',
                test: lowerExpr(test, testEnvironment),
                whenTrue: choiceValue(trueWrite, falseWrite, environment),
                whenFalse: choiceValue(falseWrite, trueWrite, environment),
              },
            },
      );
    }

    // A font family is a string, so it takes a ternary of the two names.
    const [trueFont, falseFont] = [whenTrue.fontFamily, whenFalse.fontFamily];
    if (trueFont === falseFont) return;
    if (trueFont === undefined || falseFont === undefined) {
      throw at(oneSidedStyle('font_family', new Map(), isSwitchedOn), location);
    }
    if (trueFont?.kind === 'value' || falseFont?.kind === 'value') {
      throw at(
        aotError(
          "AOT: a style picked by state can't hold a state-driven fontFamily",
          'set the fontFamily in a style of its own, after the one state picks.',
        ),
        location,
      );
    }
    const trueName = trueFont?.name ?? '';
    const falseName = falseFont?.name ?? '';
    fontFamily =
      trueName === falseName
        ? trueFont
        : dynamicFontFamily(
            {
              type: 'ConditionalExpression',
              test,
              consequent: {type: 'StringLiteral', value: trueName},
              alternate: {type: 'StringLiteral', value: falseName},
              loc: location.loc,
            } as t.ConditionalExpression,
            testEnvironment,
          );
  };

  // Applies one key of a style object that folded, which can hold values worked out at run time.
  const applyEntry = (
    styleKey: string,
    entry: unknown,
    expression: t.Node,
  ): void => {
    const choice = choiceIn(entry);
    if (choice) {
      applyChoice(
        choice.test,
        choice.environment,
        () => applyEntry(styleKey, choice.whenTrue, expression),
        () => applyEntry(styleKey, choice.whenFalse, expression),
        expression,
      );
      return;
    }
    if (holdsRuntime(entry)) {
      checkStyleKey(spec, styleKey, expression);
      if (!(entry instanceof RuntimeLeaf)) {
        throw at(
          aotError(
            `AOT: style "${styleKey}" holds a value worked out at run time`,
            'write it in an inline style, where the value is used.',
          ),
          expression,
        );
      }
      const {node, environment: entryEnvironment} =
        entry.written ?? asWritten(entry, environment, expression.loc);
      for (const assign of lowerDynamicStyleValue(
        styleKey,
        node,
        entryEnvironment,
      )) {
        setField(assign.field, {value: assign.value});
      }
      return;
    }

    // An entry worked out at boot is set once at build, if its key takes a runtime value.
    const bootAssign =
      bootValues === 'boot' && isBoot(entry)
        ? bootStyleAssign(styleKey, entry)
        : null;
    if (bootAssign) {
      checkStyleKey(spec, styleKey, expression);
      setField(bootAssign.field, {value: bootAssign.value});
      return;
    }

    const styleValue = foldBoot(entry);
    if (styleValue === undefined || styleValue === null) return;

    checkStyleKey(spec, styleKey, expression);
    if (styleKey === FONT_FAMILY_KEY) {
      fontFamily = staticFontFamily(styleValue);
      return;
    }

    if (styleKey === 'transform') {
      clearTransform();
    }

    for (const assign of lowerStyleChecked(styleKey, styleValue)) {
      setField(assign.field, {constant: assign.value});
    }
  };

  // Lowers one style source (an array, an inline object, a reference, or a choice of them) into `fields` and `binds`.
  const applyStyle = (expression: t.Node): void => {
    // RN ignores an undefined style or style-array entry; so does Flow A's flattenStyle.
    if (expression.type === 'Identifier' && expression.name === 'undefined')
      return;

    // A style array applies its entries in order, so later entries win.
    if (expression.type === 'ArrayExpression') {
      for (const styleEntry of expression.elements) {
        if (styleEntry) {
          applyStyle(styleEntry);
        }
      }

      return;
    }

    // Inline object: bind animated values natively; fold other keys statically or re-apply them in the update.
    if (expression.type === 'ObjectExpression') {
      for (const prop of expression.properties) {
        if (prop.type !== 'ObjectProperty') {
          throw new Error(
            'AOT: spread/method in an inline style object not supported',
          );
        }

        const key = (
          prop.computed
            ? evalStatic(prop.key, scope)
            : ((prop.key as t.Identifier).name ??
              (prop.key as t.StringLiteral).value)
        ) as string;

        // `{transform: undefined}` is a no-op in RN and Flow A.
        if (
          prop.value.type === 'Identifier' &&
          prop.value.name === 'undefined'
        ) {
          continue;
        }

        // Bind an animated value to its prop (opacity / backgroundColor / color), directly or via .interpolate().
        const animationValue = animRef(prop.value);
        if (animationValue && ANIMATED_STYLE_PROPS[key]) {
          checkAnimatedStyleKey(spec, key, prop);
          checkAnimatedColor(key, undefined, prop);
          for (const animationProp of ANIMATED_STYLE_PROPS[key]) {
            binds.push({slotName: animationValue, prop: animationProp});
          }
          continue;
        }

        const animationInterpolation = animInterpRef(prop.value);
        if (animationInterpolation && ANIMATED_STYLE_PROPS[key]) {
          checkAnimatedStyleKey(spec, key, prop);
          checkAnimatedColor(key, animationInterpolation.interpolation, prop);
          for (const animationProp of ANIMATED_STYLE_PROPS[key]) {
            binds.push({
              slotName: animationInterpolation.slotName,
              prop: animationProp,
              interpolation: animationInterpolation.interpolation,
            });
          }

          continue;
        }

        // transform: [{rotate: '45deg'}, {scale: <state>}, {translateX: <anim>}, ...], entry by entry.
        if (key === 'transform' && prop.value.type === 'ArrayExpression') {
          applyTransform(prop.value, prop);
          continue;
        }

        // A font family is a string, so it has no ERProps number to fold to.
        if (key === FONT_FAMILY_KEY) {
          let family: unknown;
          let isStatic = true;
          try {
            family = evalStatic(prop.value, withUndefined(scope), foldMode);
          } catch {
            isStatic = false;
          }

          if (isStatic && (family === undefined || family === null)) continue;
          checkStyleKey(spec, key, prop);
          fontFamily = isStatic
            ? staticFontFamily(family)
            : dynamicFontFamily(prop.value, environment);
          continue;
        }

        // Only a failed fold falls back to the dynamic path, so an unknown key is not misreported as state-driven.
        let staticValue: {value: unknown} | null;
        let readsBoot = false;
        try {
          staticValue = {
            value: evalStatic(prop.value, withUndefined(scope), foldMode),
          };
        } catch (error) {
          staticValue = null; // references state — lower it as a dynamic value
          readsBoot = error instanceof BootReadError;
        }

        // A value worked out at boot is set once at build; a key that takes no runtime value folds it instead.
        if (readsBoot) {
          const bootAssigns = tryLowering(() =>
            lowerBootStyleValue(key, prop.value, environment),
          );
          if (bootAssigns) {
            checkStyleKey(spec, key, prop);
            for (const assign of bootAssigns) {
              setField(assign.field, {value: assign.value});
            }
            continue;
          }

          staticValue = {value: evalStatic(prop.value, withUndefined(scope))};
        }

        // An object whose fields state picks is a constant only in its shape.
        if (staticValue && holdsRuntime(staticValue.value)) {
          applyEntry(key, staticValue.value, prop);
          continue;
        }

        if (staticValue) {
          if (staticValue.value != null) {
            checkStyleKey(spec, key, prop);
            if (key === 'transform') {
              clearTransform();
            }
          }

          for (const assign of lowerStyleChecked(key, staticValue.value)) {
            setField(assign.field, {constant: assign.value});
          }
        } else {
          checkStyleKey(spec, key, prop);
          let assigns: DynAssign[];
          try {
            if (key === 'transform') {
              throw at(
                aotError(
                  'AOT: a state-driven "transform" must be an array written in place',
                  'put the changing value inside an entry: transform: [{rotate: `${turn}deg`}].',
                ),
                prop,
              );
            }
            assigns = lowerDynamicStyleValue(key, prop.value, environment);
          } catch (error) {
            // A key no state-driven value fits still takes a choice by state between two constants.
            const kind = Object.hasOwn(DYN_FIELDS, key)
              ? DYN_FIELDS[key].kind
              : null;
            if (kind === 'color' || kind === 'enum') throw error;
            const picked = tryLowering(() =>
              foldRuntime(prop.value, environment, scope),
            );
            if (!choiceIn(picked)) throw error;
            applyEntry(key, picked, prop);
            continue;
          }
          for (const assign of assigns) {
            setField(assign.field, {value: assign.value});
          }
        }
      }

      return;
    }

    // A style reference; null, undefined or false (`cond && s`) means no style, as in RN.
    let resolved: unknown;
    try {
      resolved = evalStatic(expression, withUndefined(scope), 'boot');
    } catch (error) {
      rethrowFoldLimit(error);
      // `STYLES[mode]`: a style for each string the state holds.
      const lookup = stringLookupIn(expression, environment);
      if (lookup) {
        applyStyle(lookup);
        return;
      }
      // `condition && style` is the style while the condition holds, and no style otherwise.
      const choice =
        expression.type === 'LogicalExpression' && expression.operator === '&&'
          ? {
              test: expression.left,
              consequent: expression.right,
              alternate: {type: 'NullLiteral'} as t.NullLiteral,
            }
          : expression.type === 'ConditionalExpression'
            ? expression
            : null;
      if (choice) {
        const {test, consequent, alternate} = choice;
        const known = knownTest(test, scope);
        if (known !== null) {
          applyStyle(known ? consequent : alternate);
        } else {
          applyChoice(
            test,
            environment,
            () => applyStyle(consequent),
            () => applyStyle(alternate),
            expression,
            isNoStyle(consequent) || isNoStyle(alternate),
          );
        }
        return;
      }
      resolved = builtValueOf(expression, environment, scope);
      if (!resolved) throw error;
    }
    if (isBoot(resolved)) {
      resolved = foldBoot(resolved);
    }

    if (resolved === null || resolved === undefined || resolved === false) {
      return;
    }

    for (const [styleKey, entry] of Object.entries(resolved as object)) {
      applyEntry(styleKey, entry, expression);
    }
  };

  // Apply every style attribute in source order.
  for (const attribute of openingElement.attributes) {
    if (
      attribute.type !== 'JSXAttribute' ||
      (attribute.name as t.JSXIdentifier).name !== 'style'
    ) {
      continue;
    }

    applyStyle(attrExpr(attribute));
  }

  // Split the merged fields into constant writes and state-driven writes.
  const staticAssigns: StaticAssign[] = [];
  const dynamicAssigns: DynAssign[] = [];
  for (const [field, fieldWrite] of fields) {
    if ('value' in fieldWrite) {
      dynamicAssigns.push({field, value: fieldWrite.value});
    } else {
      staticAssigns.push({field, value: fieldWrite.constant});
    }
  }

  return {
    staticAssigns,
    dynamicAssigns,
    binds,
    fontFamily: fontFamily ?? null,
  };
}

/**
 * Lowers a Text node's body. Static interpolations fold into literal text; any that reference state are values
 * set again on every update.
 *
 * @param children  The <Text>'s children.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 *
 * @returns The body.
 */
export function lowerNodeText(
  children: t.JSXElement['children'],
  scope: Scope,
  environment: Env,
): IrText {
  const parts: IrTextPart[] = [];
  for (const child of inlineFragments(children)) {
    if (child.type === 'JSXText') {
      parts.push({kind: 'literal', text: cleanJsxText(child.value)});
    } else if (child.type === 'JSXExpressionContainer') {
      if (child.expression.type === 'JSXEmptyExpression') continue;
      // Constants fold into literal text; anything referencing state is a runtime value.
      parts.push(...lowerText(child.expression, environment, scope).parts);
    } else if (child.type === 'JSXElement') {
      throw new Error(
        'AOT: nested <Text> / element children inside <Text> not yet supported (spans)',
      );
    } else {
      throw unsupportedTextChild(child);
    }
  }

  return {parts};
}

/**
 * The error for a <Text> child that is neither text, a `{…}` value nor a nested <Text>.
 *
 * @param child  The child.
 *
 * @returns The error, for the caller to throw.
 */
const unsupportedTextChild = (child: t.Node): AotError =>
  at(
    aotError(
      `AOT: a ${child.type} cannot be part of a <Text>`,
      'a <Text> holds text, {values} and nested <Text> spans.',
    ),
    child,
  );

/**
 * Normalizes JSX text the way Babel does: trim per-line, drop blank lines, join with single spaces; a
 * same-line leading/trailing space is preserved (so `Hello <b>x</b>` keeps the space before the span).
 *
 * @param value  The JSXText's raw value.
 *
 * @returns The text as React would render it.
 */
export function cleanJsxText(value: string): string {
  // Find the last line with content: it is the only one not followed by a joining space.
  const lines = value.split(/\r\n|\n|\r/);
  let lastContentLine = 0;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    if (/[^ \t]/.test(lines[lineIndex])) {
      lastContentLine = lineIndex;
    }
  }

  // Trim each line where it meets a line break, drop blank lines, and join the rest with single spaces.
  let cleaned = '';
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    let line = lines[lineIndex].replace(/\t/g, ' ');
    if (lineIndex !== 0) {
      line = line.replace(/^ +/, '');
    }

    if (lineIndex !== lines.length - 1) {
      line = line.replace(/ +$/, '');
    }

    if (line) {
      cleaned += lineIndex !== lastContentLine ? line + ' ' : line;
    }
  }

  return cleaned;
}

/**
 * Concatenates a (span) <Text>'s static text content (literal + folded {expr}); a nested element throws.
 *
 * @param children  The span's children.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The span's text.
 */
function staticTextContent(
  children: t.JSXElement['children'],
  scope: Scope,
): string {
  let text = '';
  for (const child of inlineFragments(children)) {
    if (child.type === 'JSXText') {
      text += cleanJsxText(child.value);
    } else if (
      child.type === 'JSXExpressionContainer' &&
      child.expression.type !== 'JSXEmptyExpression'
    ) {
      const value = evalStatic(child.expression, scope); // throws if it references state
      text += jsxChildText(value);
    } else if (child.type === 'JSXElement') {
      throw aotError(
        'AOT: a nested <Text> span may not itself contain another <Text> (one level of spans only)',
      );
    } else if (child.type === 'JSXSpreadChild') {
      throw unsupportedTextChild(child);
    }
  }

  return text;
}

/**
 * If a <Text>'s children include a nested <Text>, returns inline SPANS [{text, color, font_size,
 * font_weight, font_style, text_decoration, letter_spacing}] (constants; inherit sentinels for unset).
 * Returns null when there's no nested <Text> (caller uses the single-string buildText path). Static only —
 * a dynamic {…} segment or a state-driven span style throws.
 *
 * @param children  The <Text>'s children.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 *
 * @returns The spans, or null when the <Text> has no nested <Text>.
 */
export function collectTextSpans(
  children: t.JSXElement['children'],
  scope: Scope,
  environment: Env,
): TextSpan[] | null {
  // Without a nested <Text>, the caller uses the single-string buildText path.
  children = inlineFragments(children);
  if (
    !children.some(
      child =>
        child.type === 'JSXElement' &&
        (child.openingElement.name as t.JSXIdentifier).name === 'Text',
    )
  ) {
    return null;
  }

  // Inherit sentinels (see ERTextSpan doc): color 0, font_size 0, weight/style/decoration 0xFF, spacing AUTO.
  const inheritSpan = (text: string): TextSpan => ({
    text,
    color: 0,
    font_size: 0,
    font_weight: SPAN_INHERIT,
    font_style: SPAN_INHERIT,
    text_decoration: SPAN_INHERIT,
    letter_spacing: 'ER_LAYOUT_AUTO',
  });

  // The engine draws a text's spans from one fixed buffer, a share of it each.
  const spanText = (text: string): string => {
    checkEngineString(text, 'ER_SPAN_TEXT_MAX', 'a <Text> span');
    return text;
  };

  // One span per child: text and static {…} values inherit the parent's style; a nested <Text> carries its own.
  const spans = [];
  for (const child of children) {
    if (child.type === 'JSXText') {
      const text = cleanJsxText(child.value);
      if (text) {
        spans.push(inheritSpan(spanText(text)));
      }
    } else if (child.type === 'JSXExpressionContainer') {
      if (child.expression.type === 'JSXEmptyExpression') continue;

      let value;
      try {
        value = evalStatic(child.expression, scope);
      } catch {
        throw aotError(
          'AOT: a dynamic {…} segment inside a multi-span <Text> is not supported',
          'spans must be static; keep dynamic text in its own single <Text> (no nested <Text> siblings).',
        );
      }

      // React draws nothing for null, undefined, or a boolean child.
      if (value !== undefined && value !== null && typeof value !== 'boolean') {
        spans.push(inheritSpan(spanText(String(value))));
      }
    } else if (
      child.type === 'JSXElement' &&
      (child.openingElement.name as t.JSXIdentifier).name === 'Text'
    ) {
      checkAttributes(TEXT_SPAN, child.openingElement);
      // A span is a static table, so a value worked out at boot is taken at the build's panel instead.
      const {staticAssigns, dynamicAssigns} = collectStyleAssigns(
        child.openingElement,
        scope,
        environment,
        TEXT_SPAN,
        'fold',
      );
      if (dynamicAssigns.length) {
        throw aotError(
          'AOT: a state-driven style on a nested <Text> span is not supported',
          'give the span <Text> a static style.',
        );
      }

      // Each span field is the nested <Text>'s own static style value, or the inherit sentinel.
      const spanStyle = (
        fieldName: string,
        fallback: PropConstant,
      ): PropConstant =>
        staticAssigns.find(assign => assign.field === fieldName)?.value ??
        fallback;
      spans.push({
        text: spanText(staticTextContent(child.children, scope)),
        color: spanStyle('color', 0),
        font_size: spanStyle('font_size', 0),
        font_weight: spanStyle('font_weight', SPAN_INHERIT),
        font_style: spanStyle('font_style', SPAN_INHERIT),
        text_decoration: spanStyle('text_decoration', SPAN_INHERIT),
        letter_spacing: spanStyle('letter_spacing', 'ER_LAYOUT_AUTO'),
      });
    } else {
      throw aotError(
        'AOT: unsupported child inside a multi-span <Text>',
        'a <Text> with a nested <Text> may contain text, {static expressions}, and nested <Text> only.',
      );
    }
  }

  // The engine renders at most ER_TEXT_MAX_SPANS segments; the check pass refuses to silently drop the rest.
  check({
    kind: 'textSpans',
    count: spans.length,
    max: environment.caps.maxTextSpans,
  });

  return spans;
}
