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

// What the app's module code changes in a class instance as it loads, outside any component. A package starts with
// each field as it is constructed and runs no module code, so such a change is refused, not dropped.

import {types} from '@babel/core';
import {isFn} from './collect.mts';
import type * as t from '@babel/types';
import type {FunctionNode} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** An app's module code once its classes are compiled away. */
export interface ModuleCode {
  program: t.Program;
  /** The helpers the methods called so far became. */
  helpers: t.Statement[];
  /** The instances' module names. */
  instanceNames: Set<string>;
  /** Joins an instance and its field in a name. */
  separator: string;
  /** Whether a class has a field or a setter of a name. */
  isSettable: (name: string) => boolean;
  /** Whether a class has a method of a name that changes its instance. */
  isChanging: (name: string) => boolean;
}

/** A change found in code that runs as the app loads. */
export interface ModuleChange {
  /** The name the field is kept under, or null when the instance was reached by another name. */
  field: string | null;
  /** The field or the call, as the app writes it. */
  written: string;
  isCall: boolean;
  /** Where the module code makes it. */
  node: t.Node;
}

/** A function, and the names its body reads where it is declared. */
interface Declared {
  functionNode: t.Function;
  locals: LocalNames;
}

/** What the names of the blocks and functions around a place hold: a function, or null for any other value. */
interface LocalNames extends ReadonlyMap<string, Declared | null> {}

/** Where a walk is. */
interface Place {
  locals: LocalNames;
  /** Whether an instance is named nearby, so a local name may hold it. */
  namesInstance: boolean;
  /** The module code a function followed was called from. */
  calledFrom: t.Node | null;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The methods that change a Map. */
export const MAP_CHANGES = new Set(['set', 'delete', 'clear']);

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/** The nodes directly inside a node. */
function childrenOf(node: t.Node): t.Node[] {
  return (types.VISITOR_KEYS[node.type] ?? [])
    .flatMap(key => (node as unknown as Record<string, unknown>)[key])
    .filter((child): child is t.Node => Boolean(child));
}

/** An expression without the parentheses, casts and `!` around it. */
function bare(node: t.Node): t.Node {
  return node.type === 'ParenthesizedExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSTypeAssertion'
    ? bare(node.expression)
    : node;
}

const isMember = (
  node: t.Node,
): node is t.MemberExpression | t.OptionalMemberExpression =>
  node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';

/** The name a member is read by, or null for one worked out as the app runs. */
function memberName(
  node: t.MemberExpression | t.OptionalMemberExpression,
): string | null {
  if (node.property.type === 'StringLiteral') return node.property.value;
  return !node.computed && node.property.type === 'Identifier'
    ? node.property.name
    : null;
}

/** The name an expression starts at: `service` in `service.pos.x`. */
function rootName(node: t.Node): string | null {
  const inner = bare(node);
  if (isMember(inner)) return rootName(inner.object);
  return inner.type === 'Identifier' ? inner.name : null;
}

/** An expression as the app writes it, as far as it is made of names. */
function writtenAs(node: t.Node): string {
  const inner = bare(node);
  if (isMember(inner)) {
    const name = memberName(inner);
    return `${writtenAs(inner.object)}${name === null ? '[…]' : `.${name}`}`;
  }
  return inner.type === 'Identifier' ? inner.name : '(…)';
}

/** Each name a list of statements declares, with the function it holds. */
function declaredIn(
  statements: t.Statement[],
): [string, FunctionNode | null][] {
  return statements.flatMap((statement): [string, FunctionNode | null][] => {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type === 'FunctionDeclaration') {
      return declaration.id ? [[declaration.id.name, declaration]] : [];
    }
    if (declaration?.type !== 'VariableDeclaration') return [];
    return declaration.declarations.flatMap(({id, init}) =>
      Object.keys(types.getBindingIdentifiers(id)).map(
        (name): [string, FunctionNode | null] => {
          const value = init && bare(init);
          return [name, id.type === 'Identifier' && isFn(value) ? value : null];
        },
      ),
    );
  });
}

/**
 * Finds the first change an app's module code makes to an instance as it loads: in a statement, in a constant's
 * starting value, or in a function either calls.
 *
 * @param code  The module code.
 *
 * @returns The change, or null.
 */
export function findModuleChange(code: ModuleCode): ModuleChange | null {
  const {separator, instanceNames} = code;
  const moduleNames = new Map([
    ...declaredIn(code.program.body),
    ...declaredIn(code.helpers),
  ]);
  // React calls the functions it is given as the app renders, and AppRegistry starts the app.
  const renderNames = new Set(['AppRegistry']);
  for (const statement of code.program.body) {
    if (
      statement.type !== 'ImportDeclaration' ||
      statement.source.value !== 'react'
    ) {
      continue;
    }
    for (const {local} of statement.specifiers) renderNames.add(local.name);
  }

  // The module names that hold an instance in some way, as `const services = [service]` does.
  const holding = new Set(instanceNames);
  const objects = new Map<string, t.ObjectExpression>();
  const namesInstance = (node: t.Node): boolean =>
    (node.type === 'Identifier' &&
      (holding.has(node.name) || node.name.endsWith(separator))) ||
    childrenOf(node).some(namesInstance);
  for (const statement of code.program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const {id, init} of declaration.declarations) {
      if (!init) continue;
      const value = bare(init);
      if (id.type === 'Identifier' && value.type === 'ObjectExpression') {
        objects.set(id.name, value);
      }
      if (isFn(value) || !namesInstance(value)) continue;
      for (const name of Object.keys(types.getBindingIdentifiers(id))) {
        holding.add(name);
      }
    }
  }

  /** The names a block adds to those around it. */
  const withNames = (
    around: LocalNames,
    statements: t.Statement[],
  ): LocalNames => {
    const locals = new Map(around);
    for (const [name, functionNode] of declaredIn(statements)) {
      locals.set(name, functionNode && {functionNode, locals});
    }
    return locals;
  };

  // Each function followed, and whether an instance was named nearby: only then may its parameters hold one.
  const followed = new Map<t.Function, boolean>();

  const follow = (
    {functionNode, locals}: Declared,
    place: Place,
    from: t.Node,
  ): ModuleChange | null => {
    const isNamed = place.namesInstance || namesInstance(functionNode.body);
    const seen = followed.get(functionNode);
    if (seen !== undefined && (seen || !isNamed)) return null;
    followed.set(functionNode, isNamed);
    const parameters = functionNode.params.flatMap(parameter =>
      Object.keys(types.getBindingIdentifiers(parameter)),
    );
    const inside: Place = {
      locals: new Map([
        ...locals,
        ...parameters.map((name): [string, null] => [name, null]),
      ]),
      namesInstance: isNamed,
      calledFrom: from,
    };
    return changeIn(functionNode.body, inside);
  };

  /** The function a name holds where it is read. */
  const functionNamed = (node: t.Node, {locals}: Place): Declared | null => {
    const inModule = (functionNode: t.Function): Declared => ({
      functionNode,
      locals: new Map(),
    });
    if (isFn(node)) return {functionNode: node, locals};
    // `actions.start()`, of an object written out in a const.
    if (
      isMember(node) &&
      node.object.type === 'Identifier' &&
      !locals.has(node.object.name)
    ) {
      const name = memberName(node);
      const property = objects
        .get(node.object.name)
        ?.properties.find(
          each =>
            each.type !== 'SpreadElement' &&
            !each.computed &&
            each.key.type === 'Identifier' &&
            each.key.name === name,
        );
      if (property?.type === 'ObjectMethod') return inModule(property);
      return property?.type === 'ObjectProperty' && isFn(property.value)
        ? inModule(property.value)
        : null;
    }

    if (node.type !== 'Identifier') return null;
    if (locals.has(node.name)) return locals.get(node.name) ?? null;
    const functionNode = moduleNames.get(node.name);
    return functionNode ? inModule(functionNode) : null;
  };

  /** Whether an expression may be an instance reached by a name that isn't its own. */
  const mayHoldInstance = (node: t.Node, place: Place): boolean => {
    const root = rootName(node);
    if (root === null) return place.namesInstance;
    if (place.locals.has(root)) return place.namesInstance;
    return holding.has(root) || root.endsWith(separator);
  };

  const changeOf = (
    written: t.Node,
    node: t.Node,
    place: Place,
    isCall = false,
  ): ModuleChange => {
    const root = rootName(written);
    return {
      field: root?.includes(separator) ? root : null,
      written: writtenAs(written) + (isCall ? '(…)' : ''),
      isCall,
      node: place.calledFrom ?? node,
    };
  };

  /** The change a write to an expression makes: to a field, or to a member of what may be an instance. */
  const writeTo = (
    target: t.Node,
    node: t.Node,
    place: Place,
  ): ModuleChange | null => {
    const written = bare(target);
    if (types.isPattern(written)) {
      for (const child of childrenOf(written)) {
        const change = writeTo(child, node, place);
        if (change) return change;
      }
      return null;
    }
    if (written.type === 'ObjectProperty') {
      return writeTo(written.value, node, place);
    }
    if (written.type === 'RestElement') {
      return writeTo(written.argument, node, place);
    }
    const isField = rootName(written)?.includes(separator);
    if (isField) return changeOf(written, node, place);
    for (let reached: t.Node = written; isMember(reached);) {
      const name = memberName(reached);
      if (
        name !== null &&
        code.isSettable(name) &&
        mayHoldInstance(reached.object, place)
      ) {
        return changeOf(written, node, place);
      }
      reached = bare(reached.object);
    }
    return null;
  };

  /** The change a call makes, itself or in what it calls. */
  const changeByCall = (
    node: t.CallExpression | t.OptionalCallExpression,
    place: Place,
  ): ModuleChange | null => {
    const callee = bare(node.callee);
    if (node.extra?.fieldWrite) {
      return changeOf(
        callee.type === 'Identifier'
          ? types.identifier(callee.name.replace(/=$/, ''))
          : isMember(callee)
            ? callee.object
            : callee,
        node,
        place,
      );
    }

    if (isMember(callee)) {
      const name = memberName(callee);
      const root = rootName(callee.object);
      // `service::named` is a field, and `service.bus::` an instance.
      if (
        name !== null &&
        MAP_CHANGES.has(name) &&
        root?.includes(separator) &&
        !root.endsWith(separator)
      ) {
        return changeOf(callee.object, node, place);
      }
      const [first] = node.arguments;
      if (name === 'assign' && root === 'Object' && first) {
        return rootName(first)?.includes(separator) ||
          mayHoldInstance(first, place)
          ? changeOf(first, node, place)
          : null;
      }
      if (
        name !== null &&
        code.isChanging(name) &&
        mayHoldInstance(callee.object, place)
      ) {
        return changeOf(callee, node, place, true);
      }
    }

    const root = rootName(callee);
    const from = place.calledFrom ?? node;
    const called = functionNamed(callee, place);
    if (called) {
      const change = follow(called, place, from);
      if (change) return change;
    }
    if (root !== null && renderNames.has(root)) return null;
    for (const argument of node.arguments) {
      const given = functionNamed(bare(argument), place);
      const change = given && follow(given, place, from);
      if (change) return change;
    }
    return null;
  };

  const changeIn = (node: t.Node, outer: Place): ModuleChange | null => {
    // A function runs where it is called, and a class's fields are worked out where it is declared.
    if (types.isFunction(node) || types.isClass(node)) return null;

    let place = outer;
    if (node.type === 'BlockStatement') {
      place = {
        ...outer,
        locals: withNames(outer.locals, node.body),
      };
    } else if (
      node.type === 'ForOfStatement' ||
      node.type === 'ForInStatement'
    ) {
      if (node.left.type === 'VariableDeclaration') {
        place = {
          ...outer,
          locals: withNames(outer.locals, [node.left]),
        };
      } else {
        const change = writeTo(node.left, node, place);
        if (change) return change;
      }
    }

    for (const child of childrenOf(node)) {
      const change = changeIn(child, place);
      if (change) return change;
    }
    switch (node.type) {
      case 'AssignmentExpression':
        return writeTo(node.left, node, place);
      case 'UpdateExpression':
        return writeTo(node.argument, node, place);
      case 'UnaryExpression':
        return node.operator === 'delete'
          ? writeTo(node.argument, node, place)
          : null;
      case 'CallExpression':
      case 'OptionalCallExpression':
        return changeByCall(node, place);
      default:
        return null;
    }
  };

  for (const statement of code.program.body) {
    const change = changeIn(statement, {
      locals: new Map(),
      namesInstance: namesInstance(statement),
      calledFrom: null,
    });
    if (change) return change;
  }
  return null;
}
