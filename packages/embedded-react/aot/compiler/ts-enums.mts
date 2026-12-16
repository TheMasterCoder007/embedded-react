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
 * TypeScript enums, as the constant objects TypeScript makes of them: `enum Mode {Heat, Cool}` is
 * `const Mode = {Heat: 0, Cool: 1, 0: 'Heat', 1: 'Cool'}`. Done right after a file is parsed, so an enum is a
 * constant wherever one is accepted and is exported and imported like any other.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {aotError} from './diagnostics.mts';
import {evalStatic, rethrowFoldLimit, setBinding} from './static-eval.mts';
import type {AotError} from './diagnostics.mts';
import type * as t from '@babel/types';
import type {Scope} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** The enums in reach where an enum is declared, and those declared in its own block. */
interface EnumScope {
  enums: Scope;
  declared: Set<string>;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// Keys that never hold child nodes.
const SKIPPED_KEYS = new Set([
  'loc',
  'start',
  'end',
  'extra',
  'leadingComments',
  'trailingComments',
  'innerComments',
]);

// Nodes whose enums are their own, as their `const`s are.
const SCOPES = new Set([
  'Program',
  'BlockStatement',
  'StaticBlock',
  'SwitchStatement',
]);

// A name a member can be read by without quotes.
const IDENTIFIER_NAME = /^[A-Za-z_$][\w$]*$/;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An error pointed at a node.
 *
 * @param node  Where it is.
 * @param message  The message.
 * @param hint  How to fix it.
 *
 * @returns The error.
 */
function errorAt(node: t.Node, message: string, hint: string): AotError {
  const error = aotError(message, hint);
  if (node.loc) error.aotLoc = node.loc.start;
  return error;
}

/**
 * A member's name.
 *
 * @param member  The member.
 *
 * @returns Its name.
 */
const memberName = (member: t.TSEnumMember): string =>
  member.id.type === 'Identifier' ? member.id.name : member.id.value;

/**
 * Where a new node sits: where the node it stands for was.
 *
 * @param node  That node.
 *
 * @returns Its position fields.
 */
const placeOf = (node: t.Node) => ({
  loc: node.loc,
  start: node.start,
  end: node.end,
});

/**
 * A literal for a member's value.
 *
 * @param value  The value.
 * @param at  The member.
 *
 * @returns The literal.
 */
function literalOf(value: number | string, at: t.Node): t.Expression {
  if (typeof value === 'string') {
    return {type: 'StringLiteral', value, ...placeOf(at)} as t.StringLiteral;
  }
  const literal = {
    type: 'NumericLiteral',
    value: Math.abs(value),
    ...placeOf(at),
  } as t.NumericLiteral;
  return value < 0 || Object.is(value, -0)
    ? ({
        type: 'UnaryExpression',
        operator: '-',
        prefix: true,
        argument: literal,
        ...placeOf(at),
      } as t.UnaryExpression)
    : literal;
}

/**
 * A key for an object property.
 *
 * @param name  The key.
 * @param at  The member.
 *
 * @returns The key node.
 */
const keyOf = (name: string, at: t.Node): t.Identifier | t.StringLiteral =>
  IDENTIFIER_NAME.test(name)
    ? ({type: 'Identifier', name, ...placeOf(at)} as t.Identifier)
    : ({type: 'StringLiteral', value: name, ...placeOf(at)} as t.StringLiteral);

/**
 * Works out an enum's members, as TypeScript does: a member without a value is one more than the member before it,
 * and a value can read the members before it and the enums declared before it.
 *
 * @param declaration  The enum.
 * @param enums  The enums declared before it.
 *
 * @returns Its members' values, in order.
 */
function membersOf(
  declaration: t.TSEnumDeclaration,
  enums: Scope,
): Map<string, number | string> {
  const enumName = declaration.id.name;
  const values = new Map<string, number | string>();
  const object: Record<string, number | string> = {};
  const scope = Object.create(enums) as Scope;
  setBinding(scope, enumName, object);
  let previous: number | string | undefined;
  // Babel keeps the members on `body` since 8, and on the declaration before.
  const members =
    (declaration as unknown as {body?: {members: t.TSEnumMember[]}}).body
      ?.members ?? declaration.members;
  for (const member of members) {
    const name = memberName(member);
    let value: unknown;
    if (member.initializer) {
      try {
        value = evalStatic(member.initializer, scope, 'strict');
      } catch (error) {
        rethrowFoldLimit(error);
        throw errorAt(
          member.initializer,
          `AOT: enum member ${enumName}.${name} isn't a value the compiler can work out`,
          'give it a number or a string, or work it out from numbers, strings and the members before it.',
        );
      }
    } else if (typeof previous === 'string') {
      throw errorAt(
        member,
        `AOT: enum member ${enumName}.${name} needs a value`,
        'a member after a string member is given its own value.',
      );
    } else {
      value = previous === undefined ? 0 : previous + 1;
    }
    if (
      (typeof value !== 'number' || !Number.isFinite(value)) &&
      typeof value !== 'string'
    ) {
      throw errorAt(
        member.initializer ?? member,
        `AOT: enum member ${enumName}.${name} must be a finite number or a string`,
        `it works out to ${String(value)}.`,
      );
    }
    values.set(name, value);
    object[name] = value;
    if (IDENTIFIER_NAME.test(name)) setBinding(scope, name, value);
    previous = value;
  }
  return values;
}

/**
 * The constant an enum is: its members by name, and a numeric member's name by its value.
 *
 * @param declaration  The enum.
 * @param values  Its members' values.
 *
 * @returns The `const` declaration.
 */
function constantOf(
  declaration: t.TSEnumDeclaration,
  values: Map<string, number | string>,
): t.VariableDeclaration {
  const properties: t.ObjectProperty[] = [];
  const property = (
    key: t.Identifier | t.StringLiteral,
    value: t.Expression,
    at: t.Node,
  ) =>
    properties.push({
      type: 'ObjectProperty',
      key,
      value,
      computed: false,
      shorthand: false,
      ...placeOf(at),
    } as t.ObjectProperty);
  const members =
    (declaration as unknown as {body?: {members: t.TSEnumMember[]}}).body
      ?.members ?? declaration.members;
  members.forEach(member => {
    const name = memberName(member);
    const value = values.get(name)!;
    property(keyOf(name, member), literalOf(value, member), member);
    if (typeof value === 'number') {
      property(keyOf(String(value), member), literalOf(name, member), member);
    }
  });
  const object = {
    type: 'ObjectExpression',
    properties,
    ...placeOf(declaration),
  } as t.ObjectExpression;
  return {
    type: 'VariableDeclaration',
    kind: 'const',
    declarations: [
      {
        type: 'VariableDeclarator',
        id: {...declaration.id},
        init: object,
        ...placeOf(declaration),
      } as t.VariableDeclarator,
    ],
    ...placeOf(declaration),
  } as t.VariableDeclaration;
}

/**
 * Rewrites a file's enums, in place, as constant objects. A `declare enum` has no value at run time and is dropped.
 *
 * @param ast  The parsed file.
 */
export function lowerEnums(ast: t.File): void {
  // The constant for an enum, or null for one that is only declared.
  const lowered = (
    declaration: t.TSEnumDeclaration,
    scope: EnumScope,
  ): t.VariableDeclaration | null => {
    if (declaration.declare) return null;
    const name = declaration.id.name;
    if (scope.declared.has(name)) {
      throw errorAt(
        declaration,
        `AOT: enum ${name} is declared more than once`,
        'declare all its members in one enum.',
      );
    }
    scope.declared.add(name);
    const values = membersOf(declaration, scope.enums);
    setBinding(scope.enums, name, Object.fromEntries(values));
    return constantOf(declaration, values);
  };

  // A walk over every key of every node, so a node here is a plain record of child values.
  const visit = (node: any, outer: EnumScope): void => {
    if (!node || typeof node.type !== 'string') return;
    // A block's enums are its own, as a `const` is.
    const scope = SCOPES.has(node.type)
      ? {
          enums: Object.create(outer.enums) as Scope,
          declared: new Set<string>(),
        }
      : outer;
    for (const key of Object.keys(node)) {
      if (SKIPPED_KEYS.has(key)) continue;
      const value = node[key];
      if (Array.isArray(value)) {
        const kept = [];
        for (const item of value) {
          if (item?.type === 'TSEnumDeclaration') {
            const constant = lowered(item, scope);
            if (constant) kept.push(constant);
            continue;
          }
          // `export declare enum Mode {…}` goes with its export.
          if (
            item?.type === 'ExportNamedDeclaration' &&
            item.declaration?.type === 'TSEnumDeclaration' &&
            item.declaration.declare
          ) {
            continue;
          }
          visit(item, scope);
          kept.push(item);
        }
        node[key] = kept;
      } else if (value?.type === 'TSEnumDeclaration') {
        // `export enum Mode {…}`.
        node[key] = lowered(value, scope);
      } else if (value && typeof value.type === 'string') {
        visit(value, scope);
      }
    }
  };
  visit(ast, {enums: Object.create(null) as Scope, declared: new Set()});
}
