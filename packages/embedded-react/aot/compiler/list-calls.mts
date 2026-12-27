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
 * The list calls that give back one value: `some`, `every`, `findIndex`, `find` and `reduce`. Each is written out as
 * the loop it stands for, in a function of no parameters but the reduce's starting value, and worked out as any
 * value a loop works out is (see worked-values.mts). A function written in the call is run in the loop's body, its
 * parameters the loop's own names; a function of the app is called there.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {isFn} from './collect.mts';
import {aotError} from './diagnostics.mts';
import {calledFunctionOf, exits} from './helper-values.mts';
import type * as t from '@babel/types';
import type {Env, FunctionNode} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** A list call that gives back one value. A `find` is the item at the index its `findIndex` gives. */
export type ListCallMethod = 'some' | 'every' | 'findIndex' | 'find' | 'reduce';

/** A list call written out as a loop: the function that runs it, and the call to that function. */
export interface ListCallLoop {
  /** The name the function is known by, which says the method (see listCallMethodOf). */
  name: string;
  helper: FunctionNode & {body: t.BlockStatement};
  call: t.CallExpression;
}

/** What the loop's body does with the value the call's function gives for an item. */
type Given = (value: t.Expression) => t.Statement[];

/*----------------------------------------------------------------------------------------------------------------------
 - Variables
 ---------------------------------------------------------------------------------------------------------------------*/

const METHODS = new Set<string>([
  'some',
  'every',
  'findIndex',
  'find',
  'reduce',
]);

/** Each call's loop, so every read of one call works out one value. */
const loops = new WeakMap<t.CallExpression, ListCallLoop>();

/** Each `find` as the `findIndex` it is read through. */
const findIndexes = new WeakMap<t.CallExpression, t.CallExpression>();

/** Numbers the loops, so one inside another is not taken for the same function calling itself. */
let count = 0;

/** The loop's own names, which no name in the app can be. */
const ITEM = 'item of the list';
const INDEX = 'index in the list';
const RESULT = 'value so far';
const START = 'starting value';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The list call a node is, if it is one that gives back one value.
 *
 * @param node  The node.
 *
 * @returns The method and the list's expression, or null.
 */
export function listCallOf(
  node: t.Node,
): {method: ListCallMethod; list: t.Expression} | null {
  if (
    node.type !== 'CallExpression' ||
    node.callee.type !== 'MemberExpression' ||
    node.callee.computed ||
    node.callee.property.type !== 'Identifier' ||
    !METHODS.has(node.callee.property.name)
  ) {
    return null;
  }
  return {
    method: node.callee.property.name as ListCallMethod,
    list: node.callee.object,
  };
}

/**
 * A `find` as the `findIndex` that gives where its item is, or -1.
 *
 * @param node  The `find` call.
 *
 * @returns The `findIndex` call, the same one each time.
 */
export function findIndexOf(node: t.CallExpression): t.CallExpression {
  let call = findIndexes.get(node);
  if (!call) {
    const callee = node.callee as t.MemberExpression;
    call = {
      ...node,
      callee: {
        ...callee,
        property: {...(callee.property as t.Identifier), name: 'findIndex'},
      },
    };
    findIndexes.set(node, call);
  }
  return call;
}

/**
 * The method a loop's function was written for, from the name it is known by.
 *
 * @param name  The name.
 *
 * @returns The method, or null when the name is not a list call's.
 */
export const listCallMethodOf = (name: string): string | null =>
  /^list\.(\w+)#\d+$/.exec(name)?.[1] ?? null;

/**
 * An error located at a node.
 *
 * @param node  The node.
 * @param message  The message.
 * @param hint  The hint.
 *
 * @returns The error.
 */
function errorAt(node: t.Node, message: string, hint?: string): Error {
  const error = aotError(message, hint);
  if (node.loc) error.aotLoc = node.loc.start;
  return error;
}

/**
 * Whether an expression reads a name.
 *
 * @param node  The expression.
 * @param name  The name.
 *
 * @returns Whether it does.
 */
function readsName(node: unknown, name: string): boolean {
  if (!node || typeof node !== 'object') return false;
  if (Array.isArray(node)) return node.some(entry => readsName(entry, name));
  const {type} = node as t.Node;
  if (typeof type !== 'string') return false;
  if (type === 'Identifier') return (node as t.Identifier).name === name;
  return Object.entries(node).some(
    ([key, value]) =>
      key !== 'loc' &&
      key !== 'leadingComments' &&
      key !== 'trailingComments' &&
      readsName(value, name),
  );
}

const identifier = (name: string, at?: t.Node): t.Identifier => ({
  type: 'Identifier',
  name,
  loc: at?.loc,
});

const returns = (argument: t.Expression, at: t.Node): t.ReturnStatement => ({
  type: 'ReturnStatement',
  argument,
  loc: at.loc,
});

const boolean = (value: boolean, at: t.Node): t.BooleanLiteral => ({
  type: 'BooleanLiteral',
  value,
  loc: at.loc,
});

const block = (body: t.Statement[], at: t.Node): t.BlockStatement => ({
  type: 'BlockStatement',
  body,
  directives: [],
  loc: at.loc,
});

const moveOn = (at: t.Node): t.ContinueStatement => ({
  type: 'ContinueStatement',
  label: null,
  loc: at.loc,
});

/**
 * A statement of the call's function as the loop's body runs it: each `return` gives its value to the loop and goes
 * on to the next item.
 *
 * @param statement  The statement.
 * @param method  The call's method, for errors.
 * @param given  What the loop does with a value.
 *
 * @returns The statement.
 */
function inLoop(
  statement: t.Statement,
  method: ListCallMethod,
  given: Given,
): t.Statement {
  const each = (inner: t.Statement): t.Statement =>
    inLoop(inner, method, given);
  switch (statement.type) {
    case 'ReturnStatement':
      // A bare `return` gives undefined: no match for a test, and nothing a reduce can keep.
      if (!statement.argument) {
        if (method === 'reduce') {
          throw errorAt(
            statement,
            "AOT: each `return` in a reduce's function must give the value so far",
            'return the value to carry on with, e.g. return sum;',
          );
        }
        return moveOn(statement);
      }
      return block(
        [...given(statement.argument), moveOn(statement)],
        statement,
      );
    case 'BlockStatement':
      return {...statement, body: statement.body.map(each)};
    case 'IfStatement':
      return {
        ...statement,
        consequent: each(statement.consequent),
        alternate: statement.alternate ? each(statement.alternate) : null,
      };
    case 'SwitchStatement':
      return {
        ...statement,
        cases: statement.cases.map(switchCase => ({
          ...switchCase,
          consequent: switchCase.consequent.map(each),
        })),
      };
    case 'ForStatement':
    case 'ForOfStatement':
    case 'ForInStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'LabeledStatement':
      // A `return` in a loop of the function's own would only leave that loop here.
      each(statement.body);
      if (returnsIn(statement.body)) {
        throw errorAt(
          statement,
          `AOT: the function given to .${method} returns from inside a loop of its own`,
          'work the loop out into a `let` and return after it, or move the body into a function of the app: ' +
            `items.${method}(isMatch).`,
        );
      }
      return statement;
    default:
      return statement;
  }
}

/**
 * Whether a statement holds a `return`, not counting a function inside it.
 *
 * @param statement  The statement.
 *
 * @returns Whether it does.
 */
function returnsIn(statement: t.Statement | null | undefined): boolean {
  switch (statement?.type) {
    case 'ReturnStatement':
      return true;
    case 'BlockStatement':
      return statement.body.some(returnsIn);
    case 'IfStatement':
      return returnsIn(statement.consequent) || returnsIn(statement.alternate);
    case 'SwitchStatement':
      return statement.cases.some(({consequent}) => consequent.some(returnsIn));
    case 'ForStatement':
    case 'ForOfStatement':
    case 'ForInStatement':
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'LabeledStatement':
      return returnsIn(statement.body);
    default:
      return false;
  }
}

/**
 * The loop's item and index names and its body, for the function a call is given: one written in the call runs in
 * the body under its own parameters' names, and a function of the app is called with the item and the index.
 *
 * @param node  The call.
 * @param method  Its method.
 * @param environment  The expression environment.
 * @param given  What the loop does with the value the function gives.
 *
 * @returns The item's pattern, the index's name when the loop needs one, and the body.
 */
function loopBody(
  node: t.CallExpression,
  method: ListCallMethod,
  environment: Env,
  given: Given,
): {item: t.LVal; index: t.Identifier | null; body: t.Statement[]} {
  const takesResult = method === 'reduce';
  const callback = node.arguments[0];
  const example = takesResult
    ? 'items.reduce((sum, item) => sum + item.price, 0)'
    : `items.${method}(item => item.done)`;
  if (!callback || callback.type === 'SpreadElement') {
    throw errorAt(
      node,
      `AOT: .${method} needs a function`,
      `give it one: ${example}.`,
    );
  }

  if (isFn(callback)) {
    if (callback.async || callback.generator) {
      throw errorAt(
        callback,
        `AOT: the function given to .${method} can't be async or a generator`,
        `it is run for each item in turn, and its value used at once: ${example}.`,
      );
    }
    const params = takesResult ? callback.params.slice(1) : callback.params;
    const [item, index, ...more] = params;
    if (more.length) {
      throw errorAt(
        more[0],
        `AOT: the function given to .${method} takes the list as a parameter`,
        'read the list by its own name instead.',
      );
    }
    if (item && item.type !== 'Identifier' && item.type !== 'ObjectPattern') {
      throw errorAt(
        item,
        `AOT: the item of .${method}'s function must be a name or {field, …}`,
        `name the item, then read its fields: ${example}.`,
      );
    }
    if (index && index.type !== 'Identifier') {
      throw errorAt(
        index,
        `AOT: the index of .${method}'s function must be a name`,
        'name it: (item, index) => ….',
      );
    }
    const body =
      callback.body.type === 'BlockStatement'
        ? callback.body.body.map(statement => inLoop(statement, method, given))
        : given(callback.body);
    if (
      takesResult &&
      callback.body.type === 'BlockStatement' &&
      !exits(callback.body.body)
    ) {
      throw errorAt(
        callback.body,
        "AOT: a reduce's function can end without returning the value so far",
        'return the value to carry on with at its end, and from each branch that ends it.',
      );
    }
    return {
      item: (item as t.LVal | undefined) ?? identifier(ITEM, callback),
      index: (index as t.Identifier | undefined) ?? null,
      body,
    };
  }

  // A function of the app, called for each item.
  const called =
    callback.type === 'Identifier'
      ? calledFunctionOf(callback.name, environment)
      : null;
  if (!called) {
    throw errorAt(
      callback,
      `AOT: .${method} needs a function written in the call, or a function of the app by name`,
      `write it in place, ${example}, or name a function declared in the app.`,
    );
  }
  const passed = [
    ...(takesResult ? [identifier(RESULT, callback)] : []),
    identifier(ITEM, callback),
    identifier(INDEX, callback),
  ];
  if (called.helper.params.length > passed.length) {
    throw errorAt(
      callback,
      `AOT: function "${called.name}" takes the list .${method} goes over as a parameter`,
      'read the list by its own name in the function instead.',
    );
  }
  const takesIndex = called.helper.params.length === passed.length;
  return {
    item: identifier(ITEM, callback),
    index: takesIndex ? identifier(INDEX, callback) : null,
    body: given({
      type: 'CallExpression',
      callee: callback as t.Identifier,
      arguments: passed.slice(0, called.helper.params.length),
      loc: callback.loc,
    }),
  };
}

/**
 * A list call written out as the loop it stands for.
 *
 * @param node  The call.
 * @param environment  The expression environment.
 *
 * @returns The loop's function and the call to it.
 */
export function listCallLoopOf(
  node: t.CallExpression,
  environment: Env,
): ListCallLoop {
  const known = loops.get(node);
  if (known) return known;

  const {method, list} = listCallOf(node)!;
  const takesResult = method === 'reduce';
  const findsIndex = method === 'findIndex';
  const callback = node.arguments[0];
  const start = node.arguments[1];
  if (node.arguments.length > (takesResult ? 2 : 1)) {
    throw errorAt(
      node.arguments[takesResult ? 2 : 1],
      `AOT: .${method} takes ${takesResult ? 'a function and a starting value' : 'one function'}`,
      'a `this` for the function is not supported.',
    );
  }

  // A reduce keeps its value under the name its function gives it, which the function's body reads.
  let result = identifier(RESULT, node);
  if (takesResult) {
    if (!start || start.type === 'SpreadElement') {
      throw errorAt(
        node,
        'AOT: .reduce needs a starting value',
        'without one JS starts from the first item, and throws on an empty list. Pass it: ' +
          'items.reduce((sum, item) => sum + item.price, 0).',
      );
    }
    if (start.type === 'ArrayExpression' || start.type === 'ObjectExpression') {
      throw errorAt(
        start,
        'AOT: .reduce to an array or an object is not supported',
        'a reduce works out a number, a boolean or a string. Keep a list in state and change it with its setter.',
      );
    }
    if (callback && isFn(callback)) {
      const [named] = callback.params;
      if (named && named.type !== 'Identifier') {
        throw errorAt(
          named,
          "AOT: the value so far of a reduce's function must be a name",
          'name it: (sum, item) => sum + item.price.',
        );
      }
      if (named) {
        result = named;
        if (readsName(list, named.name)) {
          throw errorAt(
            named,
            `AOT: a reduce's function names its value so far "${named.name}", as the list it goes over`,
            'give the value another name: (sum, item) => ….',
          );
        }
      }
    }
  }

  // The loop counts its items under the name the function gives the index, or its own.
  const named =
    callback && isFn(callback) ? callback.params[takesResult ? 2 : 1] : null;
  const indexName = named?.type === 'Identifier' ? named.name : INDEX;

  const given: Given = value => {
    switch (method) {
      case 'reduce':
        return [
          {
            type: 'ExpressionStatement',
            expression: {
              type: 'AssignmentExpression',
              operator: '=',
              left: result,
              right: value,
              loc: value.loc,
            },
            loc: value.loc,
          },
        ];
      case 'every':
        return [
          {
            type: 'IfStatement',
            test: {
              type: 'UnaryExpression',
              operator: '!',
              prefix: true,
              argument: value,
              loc: value.loc,
            },
            consequent: returns(boolean(false, value), value),
            alternate: null,
            loc: value.loc,
          },
        ];
      default:
        return [
          {
            type: 'IfStatement',
            test: value,
            consequent: returns(
              findsIndex ? identifier(indexName, value) : boolean(true, value),
              value,
            ),
            alternate: null,
            loc: value.loc,
          },
        ];
    }
  };

  const parts = loopBody(node, method, environment, given);
  const index = parts.index ?? (findsIndex ? identifier(INDEX, node) : null);
  const loop: t.ForOfStatement = {
    type: 'ForOfStatement',
    await: false,
    left: {
      type: 'VariableDeclaration',
      kind: 'const',
      declarations: [
        {
          type: 'VariableDeclarator',
          id: index
            ? {type: 'ArrayPattern', elements: [index, parts.item as t.Pattern]}
            : parts.item,
          init: null,
        },
      ],
      loc: node.loc,
    } as t.VariableDeclaration,
    right: index
      ? {
          type: 'CallExpression',
          callee: {
            type: 'MemberExpression',
            object: list,
            property: identifier('entries'),
            computed: false,
            loc: list.loc,
          },
          arguments: [],
          loc: list.loc,
        }
      : list,
    body: block(parts.body, node),
    start: node.start,
    loc: node.loc,
  };

  const last: t.Expression = takesResult
    ? result
    : findsIndex
      ? {
          type: 'UnaryExpression',
          operator: '-',
          prefix: true,
          argument: {type: 'NumericLiteral', value: 1},
          loc: node.loc,
        }
      : boolean(method === 'every', node);
  const helper: t.ArrowFunctionExpression & {body: t.BlockStatement} = {
    type: 'ArrowFunctionExpression',
    params: takesResult ? [identifier(START, node)] : [],
    async: false,
    expression: false,
    generator: false,
    body: block(
      [
        ...(takesResult
          ? [
              {
                type: 'VariableDeclaration',
                kind: 'let',
                declarations: [
                  {
                    type: 'VariableDeclarator',
                    id: result,
                    init: identifier(START, node),
                    loc: node.loc,
                  },
                ],
                loc: node.loc,
              } as t.VariableDeclaration,
            ]
          : []),
        loop,
        returns(last, node),
      ],
      node,
    ),
    loc: node.loc,
  };
  const made: ListCallLoop = {
    name: `list.${method}#${count++}`,
    helper,
    call: {
      type: 'CallExpression',
      callee: identifier(`.${method}`, node),
      arguments: takesResult ? [start as t.Expression] : [],
      loc: node.loc,
    },
  };
  loops.set(node, made);
  return made;
}
