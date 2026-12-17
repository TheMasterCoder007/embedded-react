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
import {LIST_CHANGES} from './classes.mts';
import {
  bare,
  childrenOf,
  HeldValues,
  INSTANCE,
  isMember,
  memberName,
  withThis,
} from './held-values.mts';
import type * as t from '@babel/types';
import type {HeldFunction, HeldValue, LocalNames} from './held-values.mts';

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
  /** Whether an instance has a field of a name that holds another instance. */
  holdsInstance: (name: string) => boolean;
  /** Whether a class has a method of a name that changes its instance. */
  isChanging: (name: string) => boolean;
  /** The methods, or the getters, any class has under a name, its instances' functions included. */
  membersNamed: (name: string, kind: 'method' | 'get') => t.Function[];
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

/** Where a walk is. */
interface Place {
  locals: LocalNames;
  /** The module code a function followed was called from. */
  calledFrom: t.Node | null;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The methods that change a Map. */
export const MAP_CHANGES = new Set(['set', 'delete', 'clear']);

/** The timers and array methods that call what they are given. */
const CALLING_NAMES = new Set([
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
  'forEach',
  'map',
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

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
    const isNamed = name !== null && inner.property.type !== 'NumericLiteral';
    return `${writtenAs(inner.object)}${isNamed ? `.${name}` : '[…]'}`;
  }
  return inner.type === 'Identifier' ? inner.name : '(…)';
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
  const values = new HeldValues(
    [...code.program.body, ...code.helpers],
    name => instanceNames.has(name) || name.endsWith(separator),
    code.holdsInstance,
  );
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

  // Each function followed, with how much was known of what names hold by then.
  const followed = new Map<t.Function, number>();

  const follow = (held: HeldFunction, from: t.Node): ModuleChange | null => {
    const {functionNode} = held;
    if (followed.get(functionNode) === values.learned) return null;
    followed.set(functionNode, values.learned);
    const inside: Place = {
      locals: values.namesInFunction(held),
      calledFrom: from,
    };
    for (const child of [...functionNode.params, functionNode.body]) {
      const change = changeIn(child, inside);
      if (change) return change;
    }
    return null;
  };

  /** The methods or getters a member may be, of an instance reached by a name that isn't its own. */
  const membersHeld = (
    node: t.MemberExpression | t.OptionalMemberExpression,
    place: Place,
    kind: 'method' | 'get',
  ): HeldFunction[] => {
    const name = memberName(node);
    return name !== null && values.mayBeInstance(node.object, place.locals)
      ? code.membersNamed(name, kind).map(functionNode => ({
          functionNode,
          locals: withThis(values.moduleNames, INSTANCE),
        }))
      : [];
  };

  /** The first change any of some functions makes. */
  const followAll = (
    held: HeldFunction[],
    from: t.Node,
  ): ModuleChange | null => {
    for (const each of held) {
      const change = follow(each, from);
      if (change) return change;
    }
    return null;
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
    // `held.service = null` replaces what an object holds, not the instance.
    if (written.type === 'Identifier' && written.name.endsWith(separator)) {
      return null;
    }
    const isField = rootName(written)?.includes(separator);
    if (isField) return changeOf(written, node, place);
    for (let reached: t.Node = written; isMember(reached);) {
      const name = memberName(reached);
      if (
        name !== null &&
        code.isSettable(name) &&
        values.mayBeInstance(reached.object, place.locals)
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

    const {locals} = place;
    const from = place.calledFrom ?? node;
    values.putByCall(node, locals);
    const root = rootName(callee);
    const isRender = root !== null && renderNames.has(root);
    const valuesAt =
      (given: t.Node[]) =>
      (index: number, isRest: boolean): {node: t.Node; value: HeldValue}[] => {
        // Past a spread, an argument's place isn't known.
        const spread = given.findIndex(each => each.type === 'SpreadElement');
        const nodes =
          spread >= 0 && index >= spread
            ? given.slice(spread)
            : given.slice(index, isRest ? undefined : index + 1);
        return nodes.map(each => ({
          node: each,
          value:
            each.type === 'SpreadElement'
              ? {
                  kind: 'member',
                  of: {kind: 'written', node: each.argument, locals},
                  name: null,
                }
              : {kind: 'written', node: each, locals},
        }));
      };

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
          values.mayBeInstance(first, place.locals)
          ? changeOf(first, node, place)
          : null;
      }
      // `service?.items.push(3)`.
      const object = bare(callee.object);
      if (
        name !== null &&
        (LIST_CHANGES.has(name) || MAP_CHANGES.has(name)) &&
        isMember(object) &&
        code.isSettable(memberName(object) ?? '') &&
        values.mayBeInstance(object.object, locals)
      ) {
        return changeOf(object, node, place);
      }
      if (
        name !== null &&
        code.isChanging(name) &&
        values.mayBeInstance(callee.object, place.locals)
      ) {
        return changeOf(callee, node, place, true);
      }
      // It may still change another instance.
      const members = membersHeld(callee, place, 'method');
      if (members.length) {
        for (const held of members) {
          values.give(held, valuesAt(node.arguments));
        }
        return followAll(members, from);
      }
    }

    // `setUp()`, or `setUp.call(null)`.
    const called = values.functionsOf(callee, locals, true);
    if (called.length) {
      for (const held of called) values.give(held, valuesAt(node.arguments));
      return followAll(called, from);
    }
    const method = isMember(callee) ? memberName(callee) : null;
    if (isMember(callee) && (method === 'call' || method === 'apply')) {
      const given: t.Node[] = node.arguments.slice(1);
      const passed =
        method === 'call' || !given.length
          ? given
          : [types.spreadElement(given[0] as t.Expression)];
      const held = values.functionsOf(callee.object, locals, true);
      for (const each of held) values.give(each, valuesAt(passed));
      if (held.length) return followAll(held, from);
    }
    if (isRender) return null;

    // Any other call may run the functions it is given, with the items of what it is called on.
    const isCalling = CALLING_NAMES.has(
      method ?? (callee.type === 'Identifier' ? callee.name : ''),
    );
    for (const argument of node.arguments) {
      const held = values.functionsOf(argument, locals, isCalling);
      if (isMember(callee)) {
        const items: HeldValue = {
          kind: 'member',
          of: {kind: 'written', node: callee.object, locals},
          name: null,
        };
        for (const each of held) {
          values.give(each, () => [{node: callee.object, value: items}]);
        }
      }
      const change = followAll(held, from);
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
        locals: values.namesInside(node, outer.locals),
      };
    } else if (
      node.type === 'ForOfStatement' ||
      node.type === 'ForInStatement'
    ) {
      if (node.left.type === 'VariableDeclaration') {
        place = {
          ...outer,
          locals: values.namesInside(node, outer.locals),
        };
      } else {
        values.assign(
          node.left,
          {
            kind: 'member',
            of: {kind: 'written', node: node.right, locals: place.locals},
            name: node.type === 'ForOfStatement' ? null : '',
          },
          node,
          place.locals,
        );
        const change = writeTo(node.left, node, place);
        if (change) return change;
      }
    }

    for (const child of childrenOf(node)) {
      const change = changeIn(child, place);
      if (change) return change;
    }
    const from = place.calledFrom ?? node;
    switch (node.type) {
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        return (
          followAll(values.accessorsOf(node, place.locals, 'get'), from) ??
          followAll(membersHeld(node, place, 'get'), from)
        );
      case 'TaggedTemplateExpression':
        return followAll(
          values.functionsOf(node.tag, place.locals, true),
          from,
        );
      case 'AssignmentExpression':
        values.assign(
          node.left,
          {kind: 'written', node: node.right, locals: place.locals},
          node,
          place.locals,
        );
        if (isMember(node.left)) {
          const setters = values.accessorsOf(node.left, place.locals, 'set');
          for (const setter of setters) {
            values.give(setter, () => [
              {
                node: node.right,
                value: {
                  kind: 'written',
                  node: node.right,
                  locals: place.locals,
                },
              },
            ]);
          }
          const change = followAll(setters, from);
          if (change) return change;
        }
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

  // A timer may run once everything below it has, so the module is read again while there is more to learn.
  for (let learned = -1; learned !== values.learned;) {
    learned = values.learned;
    for (const statement of code.program.body) {
      const change = changeIn(statement, {
        locals: values.moduleNames,
        calledFrom: null,
      });
      if (change) return change;
    }
  }
  return null;
}
