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

// nullable-states.mts — states that can hold null: a value, and a hidden slot saying whether it is there.

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {types} from '@babel/core';
import {aotError} from './diagnostics.mts';
import {isObjectTree} from './records.mts';
import {evalStatic, rethrowFoldLimit} from './static-eval.mts';
import {returnedValues} from './updaters.mts';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {Scope} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A value's type as the app's TypeScript writes it: a kind, or an object of them. */
export type ValueType =
  'string' | 'number' | 'boolean' | {[key: string]: ValueType};

/** What a state's TypeScript type says, read before the types are stripped. */
export interface DeclaredType {
  /** What it holds besides null, or null when the type says nothing the compile can use. */
  type: ValueType | null;
  /** The nullish values the type lets it hold. */
  nullish: Nullish[];
}

/** Which nullish values a state is started or set with. */
export type Nullish = 'null' | 'undefined';

/** How a state that can hold null starts. */
export interface NullableStart {
  /** What it starts as: its value, or a stand-in of its kind (0, '', false or an object of those). */
  value: unknown;
  /** It starts with a value. */
  present: boolean;
  /** The nullish values it is started or set with. */
  nullish: Set<Nullish>;
  /** The keys of number fields that hold fractions ('' for the state itself). */
  fractions: Set<string>;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// Keys that never hold child AST nodes.
const SKIP_KEYS = new Set([
  'loc',
  'start',
  'end',
  'range',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The name a key is written with, or null for one worked out.
 *
 * @param key  The key.
 *
 * @returns The name.
 */
function keyName(key: t.Node): string | null {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'StringLiteral') return key.value;
  if (key.type === 'NumericLiteral') return String(key.value);
  return null;
}

/**
 * The type a TypeScript type node names, with null and undefined left out: a kind, an object of kinds, or null
 * when it is something else. A name is looked up among the program's interfaces and type aliases.
 *
 * @param node  The type.
 * @param declarations  The program's interfaces and type aliases, by name.
 * @param seen  The names being looked up, so a type that names itself stops.
 *
 * @returns The type.
 */
function valueTypeOf(
  node: t.Node | null | undefined,
  declarations: Map<string, t.Node>,
  seen: Set<string> = new Set(),
): ValueType | null {
  if (!node) return null;
  switch (node.type) {
    case 'TSStringKeyword':
      return 'string';
    case 'TSNumberKeyword':
      return 'number';
    case 'TSBooleanKeyword':
      return 'boolean';
    case 'TSLiteralType': {
      const literal = node.literal;
      if (
        literal.type === 'StringLiteral' ||
        literal.type === 'TemplateLiteral'
      ) {
        return 'string';
      }
      if (literal.type === 'NumericLiteral') return 'number';
      if (literal.type === 'BooleanLiteral') return 'boolean';
      return null;
    }
    case 'TSParenthesizedType':
      return valueTypeOf(node.typeAnnotation, declarations, seen);
    case 'TSUnionType': {
      const kinds = node.types
        .filter(
          type =>
            type.type !== 'TSNullKeyword' && type.type !== 'TSUndefinedKeyword',
        )
        .map(type => valueTypeOf(type, declarations, seen));
      const [first] = kinds;
      if (!first || kinds.some(kind => kind === null)) return null;
      if (typeof first === 'string') {
        return kinds.every(kind => kind === first) ? first : null;
      }
      return kinds.length === 1 ? first : null;
    }
    case 'TSTypeLiteral':
    case 'TSInterfaceBody': {
      const members = node.type === 'TSTypeLiteral' ? node.members : node.body;
      const fields: {[key: string]: ValueType} = {};
      for (const member of members) {
        if (member.type !== 'TSPropertySignature' || member.optional) {
          return null;
        }
        const key = member.computed ? null : keyName(member.key);
        const type = valueTypeOf(
          member.typeAnnotation?.typeAnnotation,
          declarations,
          seen,
        );
        if (
          key === null ||
          type === null ||
          nullishOfType(
            member.typeAnnotation?.typeAnnotation,
            declarations,
            seen,
          ).size
        ) {
          return null;
        }
        fields[key] = type;
      }
      return Object.keys(fields).length ? fields : null;
    }
    case 'TSTypeReference': {
      if (node.typeName.type !== 'Identifier' || node.typeParameters) {
        return null;
      }
      const name = node.typeName.name;
      const declaration = declarations.get(name);
      if (!declaration || seen.has(name)) return null;
      seen.add(name);
      try {
        return declaration.type === 'TSInterfaceDeclaration'
          ? declaration.extends?.length || declaration.typeParameters
            ? null
            : valueTypeOf(declaration.body, declarations, seen)
          : declaration.type === 'TSTypeAliasDeclaration' &&
              !declaration.typeParameters
            ? valueTypeOf(declaration.typeAnnotation, declarations, seen)
            : null;
      } finally {
        seen.delete(name);
      }
    }
    default:
      return null;
  }
}

/**
 * The nullish values a type lets a value hold, through unions, parentheses and the program's type aliases.
 *
 * @param node  The type.
 * @param declarations  The program's interfaces and type aliases, by name.
 * @param seen  The names being looked up, so a type that names itself stops.
 *
 * @returns The nullish values.
 */
function nullishOfType(
  node: t.Node | null | undefined,
  declarations: Map<string, t.Node>,
  seen: Set<string> = new Set(),
): Set<Nullish> {
  const nullish = new Set<Nullish>();
  const visit = (type: t.Node | null | undefined): void => {
    if (!type) return;
    if (type.type === 'TSNullKeyword') nullish.add('null');
    else if (type.type === 'TSUndefinedKeyword') nullish.add('undefined');
    else if (type.type === 'TSUnionType') type.types.forEach(visit);
    else if (type.type === 'TSParenthesizedType') visit(type.typeAnnotation);
    else if (
      type.type === 'TSTypeReference' &&
      type.typeName.type === 'Identifier' &&
      !type.typeParameters
    ) {
      const name = type.typeName.name;
      const declaration = declarations.get(name);
      if (
        declaration?.type !== 'TSTypeAliasDeclaration' ||
        declaration.typeParameters ||
        seen.has(name)
      ) {
        return;
      }
      seen.add(name);
      visit(declaration.typeAnnotation);
      seen.delete(name);
    }
  };
  visit(node);
  return nullish;
}

/**
 * Notes on each `useState<T>(…)`, each typed class field and each function's return type the type it holds, before
 * the types are stripped, so a state that starts as null can take its kind from it.
 *
 * @param program  The program, still typed.
 */
export function readValueTypes(program: t.Program): void {
  const declarations = new Map<string, t.Node>();
  const note = (node: t.Node, type: t.Node | null | undefined) => {
    if (!type) return;
    const declared: DeclaredType = {
      type: valueTypeOf(type, declarations),
      nullish: [...nullishOfType(type, declarations)].sort(),
    };
    node.extra = {...node.extra, valueType: declared};
  };
  const walk = (node: unknown, collect: boolean): void => {
    if (Array.isArray(node)) {
      node.forEach(each => walk(each, collect));
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const astNode = node as t.Node;
    if (collect) {
      if (
        (astNode.type === 'TSInterfaceDeclaration' ||
          astNode.type === 'TSTypeAliasDeclaration') &&
        !declarations.has(astNode.id.name)
      ) {
        declarations.set(astNode.id.name, astNode);
      }
    } else if (
      astNode.type === 'CallExpression' &&
      astNode.typeParameters?.params.length === 1
    ) {
      note(astNode, astNode.typeParameters.params[0]);
    } else if (
      (astNode.type === 'ClassProperty' ||
        astNode.type === 'ClassPrivateProperty') &&
      astNode.typeAnnotation?.type === 'TSTypeAnnotation'
    ) {
      note(astNode, astNode.typeAnnotation.typeAnnotation);
    } else if (
      (astNode.type === 'FunctionDeclaration' ||
        astNode.type === 'FunctionExpression' ||
        astNode.type === 'ArrowFunctionExpression') &&
      astNode.returnType?.type === 'TSTypeAnnotation'
    ) {
      // A reducer's state takes the type it returns.
      note(astNode, astNode.returnType.typeAnnotation);
    }
    for (const [key, child] of Object.entries(astNode)) {
      if (!SKIP_KEYS.has(key)) walk(child, collect);
    }
  };
  walk(program, true);
  walk(program, false);
}

/**
 * The type noted on a node by readValueTypes.
 *
 * @param node  A `useState` call, or a class field.
 *
 * @returns The type, or undefined when none was written.
 */
export const declaredTypeOf = (
  node: t.Node | null | undefined,
): DeclaredType | undefined =>
  (node?.extra as {valueType?: DeclaredType} | undefined)?.valueType;

/**
 * Which nullish value an expression is, as written or folded.
 *
 * @param node  The expression.
 * @param scope  Compile-time constants in reach.
 *
 * @returns 'null', 'undefined', or null when it is neither.
 */
export function nullishOf(node: t.Node, scope: Scope): Nullish | null {
  if (node.type === 'NullLiteral') return 'null';
  if (node.type === 'Identifier' && node.name === 'undefined') {
    return 'undefined';
  }
  if (
    node.type === 'UnaryExpression' &&
    node.operator === 'void' &&
    node.argument.type === 'NumericLiteral'
  ) {
    return 'undefined';
  }
  try {
    const value = evalStatic(node, scope, 'strict');
    return value === null ? 'null' : value === undefined ? 'undefined' : null;
  } catch (error) {
    rethrowFoldLimit(error);
  }
  return null;
}

/**
 * The values an expression gives a state: itself, each side of a ternary, or what an updater (or a reducer) returns.
 *
 * @param node  The expression.
 *
 * @returns The values.
 */
export function valueLeaves(node: t.Node): t.Node[] {
  if (node.type === 'ConditionalExpression') {
    return [...valueLeaves(node.consequent), ...valueLeaves(node.alternate)];
  }
  if (
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration'
  ) {
    const values =
      node.body.type === 'BlockStatement'
        ? returnedValues(node.body)
        : [node.body];
    return values.flatMap(valueLeaves);
  }
  return [node];
}

/**
 * The values a setter is given anywhere under a node (see valueLeaves).
 *
 * @param root  Where it is called.
 * @param setter  The setter's name.
 *
 * @returns The values.
 */
export function writtenLeaves(root: t.Node, setter: string): t.Node[] {
  const leaves: t.Node[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const astNode = node as t.Node;
    // A function, block or loop that names its own binding the setter's name calls that, not the setter.
    if (astNode !== root && rebinds(astNode, setter)) return;
    if (
      astNode.type === 'CallExpression' &&
      astNode.callee.type === 'Identifier' &&
      astNode.callee.name === setter &&
      astNode.arguments[0] &&
      astNode.arguments[0].type !== 'SpreadElement' &&
      astNode.arguments[0].type !== 'ArgumentPlaceholder'
    ) {
      leaves.push(...valueLeaves(astNode.arguments[0]));
    }
    for (const [key, child] of Object.entries(astNode)) {
      if (!SKIP_KEYS.has(key)) walk(child);
    }
  };
  walk(root);
  return leaves;
}

/**
 * `left ?? fallback`, where the left side is a choice that can be missing, as a choice of fallbacks: a ternary or
 * `&&`/`||` becomes a ternary with the fallback on each side, and `(a ?? b) ?? fallback` becomes
 * `a ?? (b ?? fallback)`.
 *
 * @param node  The `??`.
 * @param canBeMissing  Whether a value can be null or undefined.
 *
 * @returns The rewritten expression, or null when the left side is no such choice.
 */
export function splitFallback(
  node: t.LogicalExpression,
  canBeMissing: (value: t.Node) => boolean,
): t.Expression | null {
  const {left} = node;
  if (
    (left.type !== 'ConditionalExpression' &&
      left.type !== 'LogicalExpression') ||
    !canBeMissing(left)
  ) {
    return null;
  }
  const orFallback = (side: t.Expression): t.LogicalExpression => ({
    ...node,
    left: side,
  });
  if (left.type === 'ConditionalExpression') {
    return {
      ...left,
      consequent: orFallback(left.consequent),
      alternate: orFallback(left.alternate),
    };
  }
  if (left.operator === '??') return {...left, right: orFallback(left.right)};
  // `&&` gives its left side when that is falsy, `||` when it is truthy.
  const kept = orFallback(left.left);
  const other = orFallback(left.right);
  return {
    type: 'ConditionalExpression',
    test: left.left,
    consequent: left.operator === '&&' ? other : kept,
    alternate: left.operator === '&&' ? kept : other,
    loc: left.loc,
    start: left.start,
    end: left.end,
    leadingComments: null,
    innerComments: null,
    trailingComments: null,
  } as t.ConditionalExpression;
}

/**
 * Whether a node binds a name of its own for everything inside it: a function's parameter, a declaration in a block,
 * a loop's variable or a caught error.
 *
 * @param node  The node.
 * @param name  The name.
 *
 * @returns Whether it does.
 */
function rebinds(node: t.Node, name: string): boolean {
  const binds = (binding: t.Node | null | undefined) =>
    !!binding && name in types.getBindingIdentifiers(binding);
  if (types.isFunction(node)) return node.params.some(binds);
  if (node.type === 'CatchClause') return binds(node.param);
  if (
    node.type === 'ForStatement' ||
    node.type === 'ForInStatement' ||
    node.type === 'ForOfStatement'
  ) {
    const declaration = node.type === 'ForStatement' ? node.init : node.left;
    return declaration?.type === 'VariableDeclaration' && binds(declaration);
  }
  if (node.type === 'BlockStatement' || node.type === 'Program') {
    return node.body.some(
      statement =>
        ((statement.type === 'VariableDeclaration' ||
          statement.type === 'FunctionDeclaration' ||
          statement.type === 'ClassDeclaration') &&
          binds(statement)) ||
        ((statement.type === 'ExportNamedDeclaration' ||
          statement.type === 'ExportDefaultDeclaration') &&
          binds(statement.declaration)),
    );
  }
  return false;
}

/**
 * The kind of a constant: a value's kind, an object of them, or null for anything else.
 *
 * @param value  The constant.
 *
 * @returns Its type.
 */
function constantType(value: unknown): ValueType | null {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number')
    return Number.isFinite(value) ? 'number' : null;
  if (!isObjectTree(value)) return null;
  const fields: {[key: string]: ValueType} = {};
  for (const [key, field] of Object.entries(value)) {
    const type = constantType(field);
    if (type === null) return null;
    fields[key] = type;
  }
  return Object.keys(fields).length ? fields : null;
}

/**
 * The type a value written for a state has, when it can be told from what is written: a constant, or an object
 * written out whose fields are constants.
 *
 * @param node  The value.
 * @param scope  Compile-time constants in reach.
 *
 * @returns Its type, or null.
 */
function writtenType(node: t.Node, scope: Scope): ValueType | null {
  try {
    return constantType(evalStatic(node, scope, 'strict'));
  } catch (error) {
    rethrowFoldLimit(error);
  }
  if (node.type !== 'ObjectExpression') return null;
  const fields: {[key: string]: ValueType} = {};
  for (const property of node.properties) {
    if (property.type !== 'ObjectProperty' || property.computed) return null;
    const key = keyName(property.key);
    const type = writtenType(property.value, scope);
    if (key === null || type === null) return null;
    fields[key] = type;
  }
  return Object.keys(fields).length ? fields : null;
}

/**
 * Whether two types are the same.
 *
 * @param first  One type.
 * @param other  Another.
 *
 * @returns Whether they are.
 */
function sameType(first: ValueType, other: ValueType): boolean {
  if (typeof first === 'string' || typeof other === 'string') {
    return first === other;
  }
  const keys = Object.keys(first);
  return (
    keys.length === Object.keys(other).length &&
    keys.every(key => key in other && sameType(first[key], other[key]))
  );
}

/**
 * A type's words, for errors.
 *
 * @param type  The type.
 *
 * @returns The words.
 */
const typeWords = (type: ValueType): string =>
  typeof type === 'string' ? `a ${type}` : 'an object';

/**
 * The stand-in a state of a type starts as while it holds null: 0, '', false, or an object of those.
 *
 * @param type  The type.
 *
 * @returns The stand-in.
 */
function standInOf(type: ValueType): unknown {
  if (type === 'string') return '';
  if (type === 'number') return 0;
  if (type === 'boolean') return false;
  return Object.fromEntries(
    Object.entries(type).map(([key, field]) => [key, standInOf(field)]),
  );
}

/**
 * The keys of the number fields a written value gives a fraction: '' for the value itself, a dotted path for a
 * field of an object.
 *
 * @param node  The value.
 * @param scope  Compile-time constants in reach.
 * @param path  The path to it.
 * @param found  The keys found.
 */
function collectFractions(
  node: t.Node,
  scope: Scope,
  path: string[],
  found: Set<string>,
): void {
  if (node.type === 'ObjectExpression') {
    for (const property of node.properties) {
      if (property.type !== 'ObjectProperty' || property.computed) continue;
      const key = keyName(property.key);
      if (key !== null) {
        collectFractions(property.value, scope, [...path, key], found);
      }
    }
    return;
  }
  const written =
    node.type === 'NumericLiteral' &&
    /[.eE]/.test(String(node.extra?.raw ?? ''));
  let value: unknown;
  try {
    value = evalStatic(node, scope, 'strict');
  } catch (error) {
    rethrowFoldLimit(error);
  }
  if (written || (typeof value === 'number' && !Number.isInteger(value))) {
    found.add(path.join('.'));
  }
}

/**
 * How a state starts when it can hold null: one that starts as null or undefined, or is set to one. Its kind comes
 * from its TypeScript type, or else from the constants it is set to. One that never holds null is none.
 *
 * @param name  The state's name.
 * @param initialValue  Its folded initial value.
 * @param declared  Its type, when one is written.
 * @param call  The `useState` call, for errors.
 * @param leaves  The values it is set to.
 * @param scope  Compile-time constants in reach.
 *
 * @returns How it starts, or null when it never holds null.
 */
export function nullableStartOf(
  name: string,
  initialValue: unknown,
  declared: DeclaredType | undefined,
  call: t.Node,
  leaves: t.Node[],
  scope: Scope,
): NullableStart | null {
  const located = (error: AotError, node: t.Node): AotError => {
    if (node.loc) error.aotLoc = node.loc.start;
    return error;
  };

  // Which nullish values it takes, and what it is set to besides.
  const nullish = new Set<Nullish>();
  const values: t.Node[] = [];
  for (const leaf of leaves) {
    const kind = nullishOf(leaf, scope);
    if (kind) {
      nullish.add(kind);
    } else {
      values.push(leaf);
    }
  }
  const startsNull = initialValue === null || initialValue === undefined;
  if (startsNull) nullish.add(initialValue === null ? 'null' : 'undefined');
  // A type that lets it hold null keeps the slot, for a write the compile meets elsewhere.
  for (const kind of declared?.nullish ?? []) nullish.add(kind);
  if (!nullish.size) return null;
  const fractions = new Set<string>();
  values.forEach(value => collectFractions(value, scope, [], fractions));
  if (!startsNull) {
    return {value: initialValue, present: true, nullish, fractions};
  }

  // A list keeps its rows in a pool, which can't be null.
  const list = values.find(value => {
    try {
      return Array.isArray(evalStatic(value, scope, 'strict'));
    } catch (error) {
      rethrowFoldLimit(error);
      return value.type === 'ArrayExpression';
    }
  });
  if (list) {
    throw located(
      aotError(
        `AOT: list state "${name}" starts as null`,
        'start it as an empty list, useState<Item[]>([]), and test its length.',
      ),
      list,
    );
  }

  // Its kind: the type written for it, or the constants it is set to.
  let type = declared?.type ?? null;
  if (!type) {
    let first: {type: ValueType; node: t.Node} | null = null;
    for (const value of values) {
      const written = writtenType(value, scope);
      if (!written) continue;
      if (first && !sameType(first.type, written)) {
        throw located(
          aotError(
            `AOT: state "${name}" is set to ${typeWords(first.type)} in one place and ${typeWords(written)} in another`,
            'a state that starts as null holds one kind of value besides null.',
          ),
          value,
        );
      }
      first ??= {type: written, node: value};
    }
    type = first?.type ?? null;
  }
  if (!type) {
    const [unknown] = values;
    throw located(
      unknown
        ? aotError(
            `AOT: can't tell what state "${name}" holds besides null`,
            `give it a type, useState<string | null>(null), or set it to a constant somewhere.`,
          )
        : aotError(
            `AOT: state "${name}" is only ever ${[...nullish].join(' or ')}`,
            'a state that starts as null needs a value of some kind somewhere, which gives it its kind.',
          ),
      unknown ?? call,
    );
  }

  return {value: standInOf(type), present: false, nullish, fractions};
}
