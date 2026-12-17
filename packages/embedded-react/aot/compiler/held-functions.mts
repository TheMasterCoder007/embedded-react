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

// Which functions an expression may hold, worked out from how the app is written. An object or array written out gives
// the member read from it; where that can't be told, every function it could be counts.

import {types} from '@babel/core';
import {isFn} from './collect.mts';
import type * as t from '@babel/types';

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** A function, and the names around it where it is written. */
export interface HeldFunction {
  functionNode: t.Function;
  locals: LocalNames;
}

/** An expression, and the names around it. */
interface WrittenValue {
  kind: 'written';
  node: t.Node;
  locals: LocalNames;
}

/** A member of a value, by its name, or any of them when the name isn't known. */
interface MemberValue {
  kind: 'member';
  of: HeldValue;
  name: string | null;
}

/** A value only known to be made from others, such as what `Object.values(actions)` gives. */
interface MixedValue {
  kind: 'mixed';
  from: HeldValue[];
}

/** What the calls followed so far gave a parameter. */
interface GivenValue {
  kind: 'given';
  parameter: t.Node;
}

export type HeldValue = WrittenValue | MemberValue | MixedValue | GivenValue;

/** What each name of the blocks and functions around a place may hold. A name that holds anything else has none. */
export type LocalNames = ReadonlyMap<string, HeldValue[]>;

/** What a value comes down to. */
type Resolved =
  | {kind: 'function'; held: HeldFunction}
  | {
      kind: 'container';
      node: t.ObjectExpression | t.ArrayExpression;
      locals: LocalNames;
    }
  | MixedValue;

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The methods that put what they are given into the object they are called on. */
const ADDING_METHODS = new Set(['push', 'unshift', 'splice', 'set', 'add']);

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/** The nodes directly inside a node. */
export function childrenOf(node: t.Node): t.Node[] {
  return (types.VISITOR_KEYS[node.type] ?? [])
    .flatMap(key => (node as unknown as Record<string, unknown>)[key])
    .filter((child): child is t.Node => Boolean(child));
}

/** An expression without the parentheses, casts and `!` around it. */
export function bare(node: t.Node): t.Node {
  return node.type === 'ParenthesizedExpression' ||
    node.type === 'TSAsExpression' ||
    node.type === 'TSSatisfiesExpression' ||
    node.type === 'TSNonNullExpression' ||
    node.type === 'TSTypeAssertion'
    ? bare(node.expression)
    : node;
}

export const isMember = (
  node: t.Node,
): node is t.MemberExpression | t.OptionalMemberExpression =>
  node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';

/** The name a key gives, or null for one worked out as the app runs. */
function keyName(key: t.Node, computed: boolean): string | null {
  if (key.type === 'StringLiteral') return key.value;
  if (key.type === 'NumericLiteral') return String(key.value);
  return !computed && key.type === 'Identifier' ? key.name : null;
}

/** The name a member is read by, or null for one worked out as the app runs. */
export const memberName = (
  node: t.MemberExpression | t.OptionalMemberExpression,
): string | null => keyName(node.property, node.computed);

const written = (node: t.Node, locals: LocalNames): WrittenValue => ({
  kind: 'written',
  node,
  locals,
});

/** Each name a pattern binds, with what it takes from the values given to it. */
function boundBy(
  pattern: t.Node,
  values: HeldValue[],
  locals: LocalNames,
): [string, HeldValue[]][] {
  const membersOf = (name: string | null): HeldValue[] =>
    values.map(of => ({kind: 'member', of, name}));
  switch (pattern.type) {
    case 'Identifier':
      return [[pattern.name, values]];
    case 'AssignmentPattern':
      return boundBy(
        pattern.left,
        [...values, written(pattern.right, locals)],
        locals,
      );
    case 'RestElement':
      return boundBy(pattern.argument, values, locals);
    case 'TSParameterProperty':
      return boundBy(pattern.parameter, values, locals);
    case 'ObjectPattern':
      return pattern.properties.flatMap(property =>
        property.type === 'RestElement'
          ? boundBy(property, values, locals)
          : boundBy(
              property.value,
              membersOf(keyName(property.key, property.computed)),
              locals,
            ),
      );
    case 'ArrayPattern':
      return pattern.elements.flatMap((element, index) => {
        if (!element) return [];
        return element.type === 'RestElement'
          ? boundBy(
              types.arrayPattern([element.argument as t.PatternLike]),
              membersOf(null),
              locals,
            )
          : boundBy(element, membersOf(String(index)), locals);
      });
    default:
      return [];
  }
}

/** Follows the functions an app's names and expressions hold. */
export class HeldFunctions {
  readonly #moduleNames: LocalNames;
  /** The names of each block, loop and function already read. */
  readonly #namesIn = new Map<t.Node, LocalNames>();
  /** What each parameter was given, over every call followed so far. */
  readonly #given = new Map<t.Node, Map<t.Node, HeldValue>>();
  /** The expressions being worked out, so one that reads itself ends. */
  readonly #resolving = new Set<t.Node>();
  #givenCount = 0;

  constructor(moduleStatements: t.Statement[]) {
    this.#moduleNames = this.#namesOf(moduleStatements, new Map());
  }

  /** How many values the parameters were given so far. A function may do more once this grows. */
  get givenCount(): number {
    return this.#givenCount;
  }

  /**
   * The names seen inside a block or a `for…of` or `for…in` loop.
   *
   * @param node  The block or loop.
   * @param around  The names around it.
   *
   * @returns The names.
   */
  namesInside(
    node: t.BlockStatement | t.ForOfStatement | t.ForInStatement,
    around: LocalNames,
  ): LocalNames {
    const known = this.#namesIn.get(node);
    if (known) return known;
    let names = around;
    if (node.type === 'BlockStatement') {
      names = this.#namesOf(node.body, around);
    } else if (node.left.type === 'VariableDeclaration') {
      const items: HeldValue[] =
        node.type === 'ForOfStatement'
          ? [{kind: 'member', of: written(node.right, around), name: null}]
          : [];
      names = new Map([
        ...around,
        ...boundBy(node.left.declarations[0].id, items, around),
      ]);
    }
    this.#namesIn.set(node, names);
    return names;
  }

  /**
   * The names seen inside a function, its parameters holding what every call followed gave them.
   *
   * @param held  The function.
   *
   * @returns The names.
   */
  namesInFunction({functionNode, locals}: HeldFunction): LocalNames {
    const known = this.#namesIn.get(functionNode);
    if (known) return known;
    const names = new Map(locals);
    this.#namesIn.set(functionNode, names);
    for (const parameter of functionNode.params) {
      const given: HeldValue = {kind: 'given', parameter};
      // A rest parameter is a list of what it was given.
      const value: HeldValue =
        parameter.type === 'RestElement'
          ? {kind: 'mixed', from: [given]}
          : given;
      for (const [name, values] of boundBy(parameter, [value], names)) {
        names.set(name, values);
      }
    }
    return names;
  }

  /**
   * Records what a call gives a function's parameters.
   *
   * @param held  The function.
   * @param valuesAt  What the parameter at a place may be given, or for a rest parameter everything from there on.
   */
  give(
    {functionNode}: HeldFunction,
    valuesAt: (
      place: number,
      isRest: boolean,
    ) => {node: t.Node; value: HeldValue}[],
  ): void {
    functionNode.params.forEach((parameter, place) => {
      const known = this.#given.get(parameter) ?? new Map();
      this.#given.set(parameter, known);
      for (const {node, value} of valuesAt(
        place,
        parameter.type === 'RestElement',
      )) {
        if (known.has(node)) continue;
        known.set(node, value);
        this.#givenCount += 1;
      }
    });
  }

  /**
   * The functions an expression is, or may be.
   *
   * @param node  The expression.
   * @param locals  The names around it.
   * @param isCalled  Whether it is called, so one only known to be among others counts.
   *
   * @returns The functions.
   */
  functionsOf(
    node: t.Node,
    locals: LocalNames,
    isCalled: boolean,
  ): HeldFunction[] {
    const found = new Map<t.Function, HeldFunction>();
    for (const each of this.#resolved(written(node, locals))) {
      if (each.kind === 'function')
        found.set(each.held.functionNode, each.held);
      if (each.kind !== 'mixed' || !isCalled) continue;
      for (const held of each.from.flatMap(from => this.#functionsIn(from))) {
        found.set(held.functionNode, held);
      }
    }
    return [...found.values()];
  }

  /**
   * The getter or setter of an object written out that reading or setting a member runs.
   *
   * @param node  The member.
   * @param locals  The names around it.
   * @param kind  Whether it is read or set.
   *
   * @returns The getters or setters.
   */
  accessorsOf(
    node: t.MemberExpression | t.OptionalMemberExpression,
    locals: LocalNames,
    kind: 'get' | 'set',
  ): HeldFunction[] {
    const name = memberName(node);
    return this.#resolved(written(node.object, locals)).flatMap(object =>
      object.kind === 'container' && object.node.type === 'ObjectExpression'
        ? object.node.properties.flatMap(property =>
            property.type === 'ObjectMethod' &&
            property.kind === kind &&
            (name === null || keyName(property.key, property.computed) === name)
              ? [{functionNode: property, locals: object.locals}]
              : [],
          )
        : [],
    );
  }

  /** The names a list of statements declares, with those around them. */
  #namesOf(statements: t.Statement[], around: LocalNames): LocalNames {
    const names = new Map(around);
    const own = new Map<string, HeldValue[]>();
    const declare = (name: string, values: HeldValue[]): void => {
      own.set(name, [...values]);
      names.set(name, own.get(name)!);
    };
    for (const statement of statements) {
      const declaration =
        statement.type === 'ExportNamedDeclaration' ||
        statement.type === 'ExportDefaultDeclaration'
          ? statement.declaration
          : statement;
      if (declaration?.type === 'FunctionDeclaration' && declaration.id) {
        declare(declaration.id.name, [written(declaration, names)]);
      } else if (declaration?.type === 'VariableDeclaration') {
        for (const {id, init} of declaration.declarations) {
          const values = init ? [written(init, names)] : [];
          for (const [name, held] of boundBy(id, values, names)) {
            declare(name, held);
          }
        }
      }
    }

    // What is put in a name after it is declared, or in a member of what it holds.
    const add = (target: t.Node, values: HeldValue[]): void => {
      const inner = bare(target);
      if (isMember(inner)) {
        const object = bare(inner.object);
        if (object.type !== 'Identifier') return;
        const from = values.filter(value => value.kind === 'written');
        const name = memberName(inner);
        own
          .get(object.name)
          ?.push(
            ...(name === null
              ? [{kind: 'mixed' as const, from}]
              : from.map(value =>
                  written(
                    types.objectExpression([
                      types.objectProperty(
                        types.stringLiteral(name),
                        value.node as t.Expression,
                      ),
                    ]),
                    value.locals,
                  ),
                )),
          );
        return;
      }
      for (const [name, held] of boundBy(inner, values, names)) {
        own.get(name)?.push(...held);
      }
    };
    if (!own.size) return names;
    for (const statement of statements) {
      types.traverseFast(statement, node => {
        if (node.type === 'AssignmentExpression') {
          add(node.left, [written(node.right, names)]);
        } else if (
          node.type === 'CallExpression' &&
          isMember(node.callee) &&
          ADDING_METHODS.has(memberName(node.callee) ?? '')
        ) {
          const object = bare(node.callee.object);
          if (object.type !== 'Identifier') return;
          own.get(object.name)?.push({
            kind: 'mixed',
            from: node.arguments.map(argument => written(argument, names)),
          });
        }
      });
    }
    return names;
  }

  /** What a value comes down to, every way it may go. */
  #resolved(value: HeldValue): Resolved[] {
    if (value.kind === 'mixed') return [value];
    if (value.kind === 'given') {
      return [...(this.#given.get(value.parameter)?.values() ?? [])].flatMap(
        each => this.#resolved(each),
      );
    }
    if (value.kind === 'member') {
      return this.#resolved(value.of).flatMap(each =>
        this.#memberOf(each, value.name),
      );
    }
    const node = bare(value.node);
    if (this.#resolving.has(node)) return [];
    this.#resolving.add(node);
    try {
      return this.#resolvedNode(node, value.locals);
    } finally {
      this.#resolving.delete(node);
    }
  }

  #resolvedNode(node: t.Node, locals: LocalNames): Resolved[] {
    const follow = (inner: t.Node): Resolved[] =>
      this.#resolved(written(inner, locals));
    if (isFn(node)) {
      return [{kind: 'function', held: {functionNode: node, locals}}];
    }
    if (isMember(node)) {
      return this.#resolved({
        kind: 'member',
        of: written(node.object, locals),
        name: memberName(node),
      });
    }
    switch (node.type) {
      case 'Identifier':
        return (
          locals.get(node.name) ??
          this.#moduleNames.get(node.name) ??
          []
        ).flatMap(each => this.#resolved(each));
      case 'ObjectExpression':
      case 'ArrayExpression':
        return [{kind: 'container', node, locals}];
      case 'ConditionalExpression':
        return [...follow(node.consequent), ...follow(node.alternate)];
      case 'LogicalExpression':
        return [...follow(node.left), ...follow(node.right)];
      case 'SequenceExpression':
        return follow(node.expressions.at(-1)!);
      case 'AssignmentExpression':
        return follow(node.right);
      case 'AwaitExpression':
        return follow(node.argument);
      case 'NewExpression':
        return [
          {
            kind: 'mixed',
            from: node.arguments.map(argument => written(argument, locals)),
          },
        ];
      case 'CallExpression':
      case 'OptionalCallExpression':
        return this.#resolvedCall(node, locals);
      default:
        return [];
    }
  }

  /** What a call gives: what the function returns, or for one the app doesn't write, any function it was given. */
  #resolvedCall(
    node: t.CallExpression | t.OptionalCallExpression,
    locals: LocalNames,
  ): Resolved[] {
    const callee = bare(node.callee);
    if (isMember(callee) && memberName(callee) === 'bind') {
      const bound = this.#resolved(written(callee.object, locals));
      if (bound.some(each => each.kind === 'function')) return bound;
    }
    const called = this.functionsOf(callee, locals, true);
    if (called.length) {
      return called.flatMap(held =>
        this.#returnedBy(held).flatMap(each => this.#resolved(each)),
      );
    }
    return [
      {
        kind: 'mixed',
        from: [
          ...(isMember(callee) ? [callee.object] : []),
          ...node.arguments,
        ].map(each => written(each, locals)),
      },
    ];
  }

  /** What a function may return. */
  #returnedBy(held: HeldFunction): WrittenValue[] {
    const {body} = held.functionNode;
    const names = this.namesInFunction(held);
    if (body.type !== 'BlockStatement') return [written(body, names)];
    const returned: WrittenValue[] = [];
    const read = (node: t.Node, around: LocalNames): void => {
      if (types.isFunction(node) || types.isClass(node)) return;
      if (node.type === 'ReturnStatement') {
        if (node.argument) returned.push(written(node.argument, around));
        return;
      }
      if (types.isExpression(node)) return;
      const inside =
        node.type === 'BlockStatement' ||
        node.type === 'ForOfStatement' ||
        node.type === 'ForInStatement'
          ? this.namesInside(node, around)
          : around;
      for (const child of childrenOf(node)) read(child, inside);
    };
    read(body, names);
    return returned;
  }

  /** A member of a value, or every one where the name isn't known. */
  #memberOf(object: Resolved, name: string | null): Resolved[] {
    if (object.kind === 'mixed') return [object];
    if (object.kind === 'function') return [];
    const {node, locals} = object;
    const follow = (inner: t.Node): Resolved[] =>
      this.#resolved(written(inner, locals));
    const spread = (inner: t.Node): Resolved[] =>
      follow(inner).flatMap(each => this.#memberOf(each, name));

    if (node.type === 'ArrayExpression') {
      // Past a spread, an item's place isn't known.
      const firstSpread = node.elements.findIndex(
        element => element?.type === 'SpreadElement',
      );
      const place = name === null ? null : Number(name);
      if (place !== null && !Number.isInteger(place)) return [];
      if (place !== null && (firstSpread < 0 || place < firstSpread)) {
        const element = node.elements[place];
        return element ? follow(element) : [];
      }
      return node.elements.flatMap(element => {
        if (!element) return [];
        return element.type === 'SpreadElement'
          ? follow(element.argument).flatMap(each => this.#memberOf(each, null))
          : follow(element);
      });
    }

    // The last property of the name is the one the object keeps.
    const found: Resolved[] = [];
    for (const property of [...node.properties].reverse()) {
      if (property.type === 'SpreadElement') {
        found.push(...spread(property.argument));
        continue;
      }
      const key = keyName(property.key, property.computed);
      if (name !== null && key !== null && key !== name) continue;
      if (property.type === 'ObjectProperty') {
        found.push(...follow(property.value));
      } else if (property.kind === 'method') {
        found.push({kind: 'function', held: {functionNode: property, locals}});
      } else if (property.kind === 'get') {
        found.push(
          ...this.#returnedBy({functionNode: property, locals}).flatMap(each =>
            this.#resolved(each),
          ),
        );
      }
      if (name !== null && key === name) break;
    }
    return found;
  }

  /** Every function a value is, or holds at any depth. */
  #functionsIn(value: HeldValue): HeldFunction[] {
    return this.#resolved(value).flatMap(each => {
      if (each.kind === 'function') return [each.held];
      if (each.kind === 'mixed') {
        return each.from.flatMap(from => this.#functionsIn(from));
      }
      return this.#memberOf(each, null).flatMap(member =>
        member.kind === 'function'
          ? [member.held]
          : member.kind === 'mixed'
            ? member.from.flatMap(from => this.#functionsIn(from))
            : this.#functionsIn(written(member.node, member.locals)),
      );
    });
  }
}
