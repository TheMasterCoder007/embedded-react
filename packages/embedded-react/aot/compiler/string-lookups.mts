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
 * A constant object read by a string state, `LABELS[mode]`: when the state only ever holds a few constant strings,
 * each a key of the object, the read is a choice between the object's values, `mode === 'heat' ? … : …`.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {types} from '@babel/core';
import {aotError} from './diagnostics.mts';
import {
  evalStatic,
  holdsRuntime,
  rethrowFoldLimit,
  withoutNames,
} from './static-eval.mts';
import {returnedValues} from './updaters.mts';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {ScalarState, Scope} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The names a node binds for everything inside it: a function's parameters, a block's declarations, a loop's
 * variable or a caught error.
 *
 * @param node  The node.
 *
 * @returns The names.
 */
function bindingsOf(node: t.Node): string[] {
  const names = (binding: t.Node | null | undefined): string[] =>
    binding ? Object.keys(types.getBindingIdentifiers(binding)) : [];
  const declared = (statements: t.Statement[]): string[] =>
    statements.flatMap(statement =>
      statement.type === 'VariableDeclaration' ||
      statement.type === 'FunctionDeclaration' ||
      statement.type === 'ClassDeclaration'
        ? names(statement)
        : statement.type === 'ExportNamedDeclaration' ||
            statement.type === 'ExportDefaultDeclaration'
          ? names(statement.declaration)
          : [],
    );
  if (types.isFunction(node)) {
    return [
      ...node.params.flatMap(names),
      ...(node.type === 'FunctionExpression' ? names(node.id) : []),
    ];
  }
  if (node.type === 'CatchClause') return names(node.param);
  if (node.type === 'ForStatement') {
    return node.init?.type === 'VariableDeclaration' ? names(node.init) : [];
  }
  if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
    return node.left.type === 'VariableDeclaration' ? names(node.left) : [];
  }
  if (node.type === 'BlockStatement' || node.type === 'Program') {
    return declared(node.body);
  }
  if (node.type === 'SwitchStatement') {
    return declared(node.cases.flatMap(each => each.consequent));
  }
  return [];
}

/**
 * The strings a state can hold, when it only ever holds constant ones: what it starts as and every value its setter
 * is given, or a reducer returns. A setter passed on, or a value worked out at run time, leaves it open.
 *
 * @param name  The state's name.
 * @param initial  What it starts as.
 * @param root  Where its setter is called.
 * @param setter  The setter's name.
 * @param declared  The setter's own binding, which is no use of it.
 * @param scope  Compile-time constants in reach.
 * @param reducer  Its reducer, when it is a useReducer.
 *
 * @returns The strings, the initial one first, or null when it can hold others.
 */
export function heldStringsOf(
  name: string,
  initial: unknown,
  root: t.Node,
  setter: string | undefined,
  declared: t.Node | null,
  scope: Scope,
  reducer?: t.Node,
): string[] | null {
  if (typeof initial !== 'string') return null;
  const held = [initial];

  // Every value a written expression can give: each side of a choice, each return of an updater.
  const valuesOf = (node: t.Node, reach: Scope, own: Set<string>): boolean => {
    if (node.type === 'ConditionalExpression') {
      return (
        valuesOf(node.consequent, reach, own) &&
        valuesOf(node.alternate, reach, own)
      );
    }
    if (
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'FunctionExpression' ||
      node.type === 'FunctionDeclaration'
    ) {
      // An updater's or a reducer's first parameter is what the state holds.
      const parameters = bindingsOf(node);
      const first = node.params[0];
      const inside = new Set(
        [...own].filter(each => !parameters.includes(each)),
      );
      if (first?.type === 'Identifier') inside.add(first.name);
      const values =
        node.body.type === 'BlockStatement'
          ? returnedValues(node.body)
          : [node.body];
      // A name the body binds again is no longer the state.
      for (const each of [...inside]) {
        if (bindsInside(node.body, each)) inside.delete(each);
      }
      return values.every(value =>
        valuesOf(value, withoutNames(reach, parameters), inside),
      );
    }
    if (node.type === 'Identifier' && own.has(node.name)) return true;
    let value: unknown;
    try {
      value = evalStatic(node, reach, 'strict');
    } catch (error) {
      rethrowFoldLimit(error);
      return false;
    }
    if (typeof value !== 'string') return false;
    if (!held.includes(value)) held.push(value);
    return true;
  };

  if (reducer) {
    return valuesOf(reducer, scope, new Set()) ? held : null;
  }
  if (!setter) return held;

  // Each call of the setter, under the names each node binds; any other use of it passes it on.
  let open = false;
  const walk = (
    node: t.Node | null | undefined,
    reach: Scope,
    own: Set<string>,
  ): void => {
    if (!node || open) return;
    let inner = reach;
    let innerOwn = own;
    if (node !== root) {
      const bound = bindingsOf(node);
      if (bound.includes(setter)) return;
      if (bound.length) {
        inner = withoutNames(reach, bound);
        innerOwn = new Set([...own].filter(each => !bound.includes(each)));
      }
    }
    if (node.type === 'Identifier') {
      if (node.name === setter && node !== declared) open = true;
      return;
    }
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === setter
    ) {
      const [argument] = node.arguments;
      if (
        !argument ||
        argument.type === 'SpreadElement' ||
        argument.type === 'ArgumentPlaceholder' ||
        !valuesOf(argument, inner, innerOwn)
      ) {
        open = true;
        return;
      }
      node.arguments.forEach(each => walk(each, inner, innerOwn));
      return;
    }
    for (const key of types.VISITOR_KEYS[node.type] ?? []) {
      // A name read as a field, or written as a key, is no use of the setter.
      if (
        key === 'property' &&
        (node.type === 'MemberExpression' ||
          node.type === 'OptionalMemberExpression') &&
        !node.computed
      ) {
        continue;
      }
      if (
        key === 'key' &&
        'computed' in node &&
        !node.computed &&
        !(node.type === 'ObjectProperty' && node.shorthand)
      ) {
        continue;
      }
      const child = (node as unknown as Record<string, unknown>)[key];
      if (Array.isArray(child)) {
        for (const each of child) walk(each as t.Node | null, inner, innerOwn);
      } else if (child && typeof child === 'object') {
        walk(child as t.Node, inner, innerOwn);
      }
    }
  };
  walk(root, scope, new Set([name]));
  return open ? null : held;
}

/**
 * Whether anything under a node binds a name again.
 *
 * @param node  The node.
 * @param name  The name.
 *
 * @returns Whether it does.
 */
function bindsInside(node: t.Node, name: string): boolean {
  if (bindingsOf(node).includes(name)) return true;
  for (const key of types.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    const children = Array.isArray(child) ? child : [child];
    for (const each of children) {
      if (
        each &&
        typeof each === 'object' &&
        bindsInside(each as t.Node, name)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * How an object is written, for a message.
 *
 * @param node  The object.
 *
 * @returns Its name, or a stand-in.
 */
function nameOf(node: t.Node): string {
  if (node.type === 'Identifier') return node.name;
  if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier'
  ) {
    return `${nameOf(node.object)}.${node.property.name}`;
  }
  return 'the object';
}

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
 * Whether a folded value is a plain object of constants, which a string can read.
 *
 * @param value  The value.
 *
 * @returns Whether it is.
 */
export function isConstantObject(
  value: unknown,
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    !holdsRuntime(value)
  );
}

/**
 * `object[key]` read by a string state as a choice between the object's values: `key === 'a' ? object.a : …`.
 *
 * @param node  The read.
 * @param object  The object it folds to.
 * @param state  The string state it is read by, or null for a string that is no state.
 *
 * @returns The choice.
 */
export function stringLookupOf(
  node: t.MemberExpression | t.OptionalMemberExpression,
  object: Record<string, unknown>,
  state: ScalarState | null,
): t.Expression {
  const objectName = nameOf(node.object);
  const keys = state?.heldStrings;
  if (!keys) {
    throw errorAt(
      node.property,
      `AOT: ${objectName} is read by a string the compiler can't narrow to its keys`,
      state?.field
        ? `set field "${state.name}" only to constants that are keys of ${objectName}.`
        : state
          ? `set "${state.name}" only to constants that are keys of ${objectName}, and don't pass its setter on.`
          : `read ${objectName} by a string state set only to its keys, or by a constant.`,
    );
  }
  const missing = keys.find(key => !Object.hasOwn(object, key));
  if (missing !== undefined) {
    throw errorAt(
      node.property,
      `AOT: ${state!.field ? 'field' : 'state'} "${state!.name}" can hold "${missing}", which ${objectName} has no key for`,
      `give ${objectName} a "${missing}" key, or don't set "${state!.name}" to "${missing}".`,
    );
  }

  // The read of one key, where the lookup was.
  const place = {loc: node.loc, start: node.start, end: node.end};
  const literal = (key: string) =>
    ({type: 'StringLiteral', value: key, ...place}) as t.StringLiteral;
  const read = (key: string) =>
    ({
      type: 'MemberExpression',
      object: node.object,
      property: literal(key),
      computed: true,
      ...place,
    }) as t.MemberExpression;
  return keys.slice(0, -1).reduceRight<t.Expression>(
    (otherwise, key) =>
      ({
        type: 'ConditionalExpression',
        test: {
          type: 'BinaryExpression',
          operator: '===',
          left: node.property,
          right: literal(key),
          ...place,
        },
        consequent: read(key),
        alternate: otherwise,
        ...place,
      }) as t.ConditionalExpression,
    read(keys.at(-1)!),
  );
}
