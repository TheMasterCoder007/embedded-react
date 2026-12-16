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
 - List fields
 *
 * A class field that holds a list of values is a list state that never renders again. A method changes it in place,
 * `this.todos.push(todo)`, which is the list's setter given the new list: `[...todos, todo]`.
 ---------------------------------------------------------------------------------------------------------------------*/

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {aotError} from './diagnostics.mts';
import {listValueOf} from './expressions.mts';
import {callbacksOf} from './stored-callbacks.mts';
import type * as t from '@babel/types';
import type {Env, ListState} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** What a list field takes, for the errors that refuse anything else. */
const LIST_FIELD_HINT =
  'a field that holds a list takes push(item), pop(), shift(), splice(n, 1) and sort(…), or being set to a new ' +
  'list as a list state is: [...items, item], items.filter(…), items.map(…), items.with(n, item) or [].';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The list field an expression names, if it is one that holds values.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The list, or null.
 */
export function listFieldOf(node: t.Node, environment: Env): ListState | null {
  if (node.type !== 'Identifier') return null;
  const list = listValueOf(node, environment);
  return list?.field && !callbacksOf(list) ? list : null;
}

/**
 * A call to a list method on a node.
 *
 * @param object  What it is called on.
 * @param method  The method.
 * @param callArguments  Its arguments.
 * @param from  The call it stands for, whose place it takes in errors.
 *
 * @returns The call.
 */
const methodCall = (
  object: t.Expression,
  method: string,
  callArguments: t.CallExpression['arguments'],
  from: t.Node,
): t.CallExpression =>
  ({
    type: 'CallExpression',
    callee: {
      type: 'MemberExpression',
      object,
      property: {type: 'Identifier', name: method},
      computed: false,
    },
    arguments: callArguments,
    loc: from.loc,
  }) as t.CallExpression;

/**
 * A number literal, negative ones included.
 *
 * @param value  The number.
 *
 * @returns The expression.
 */
const numberOf = (value: number): t.Expression =>
  (value < 0
    ? {
        type: 'UnaryExpression',
        operator: '-',
        prefix: true,
        argument: {type: 'NumericLiteral', value: -value},
      }
    : {type: 'NumericLiteral', value}) as t.Expression;

/**
 * A list field's method called as a statement, as its setter given the new list: `todos.push(todo)` is
 * `setTodos([...todos, todo])`.
 *
 * @param expression  The statement's expression.
 * @param environment  The expression environment.
 *
 * @returns The setter's call, or null when it is no such call.
 */
export function listFieldChangeOf(
  expression: t.Expression,
  environment: Env,
): t.CallExpression | null {
  if (
    expression.type !== 'CallExpression' ||
    expression.callee.type !== 'MemberExpression' ||
    expression.callee.computed ||
    expression.callee.property.type !== 'Identifier'
  ) {
    return null;
  }
  const list = listFieldOf(expression.callee.object, environment);
  if (!list) return null;
  // The new list is written with the field's own name, which a name bound to it may not be.
  const object: t.Identifier = {
    type: 'Identifier',
    name: list.slotName,
    loc: expression.callee.object.loc,
  } as t.Identifier;
  const method = expression.callee.property.name;
  const callArguments = expression.arguments;
  const setTo = (value: t.Expression): t.CallExpression =>
    ({
      type: 'CallExpression',
      callee: {type: 'Identifier', name: list.setter!},
      arguments: [value],
      loc: expression.loc,
    }) as t.CallExpression;
  const spliced = (start: t.CallExpression['arguments'][number]) =>
    setTo(methodCall(object, 'toSpliced', [start, numberOf(1)], expression));
  const takesNothing = (): void => {
    if (callArguments.length) {
      throw aotError(
        `AOT: ${list.name}.${method}() takes no arguments`,
        LIST_FIELD_HINT,
      );
    }
  };

  switch (method) {
    case 'push':
      if (
        !callArguments.length ||
        callArguments.some(argument => argument.type === 'SpreadElement')
      ) {
        throw aotError(
          `AOT: ${list.name}.push takes the items to add`,
          `write ${list.name}.push(item).`,
        );
      }
      return setTo({
        type: 'ArrayExpression',
        elements: [
          {type: 'SpreadElement', argument: object},
          ...(callArguments as t.Expression[]),
        ],
        loc: expression.loc,
      } as t.ArrayExpression);
    case 'pop':
      takesNothing();
      return spliced(numberOf(-1));
    case 'shift':
      takesNothing();
      return spliced(numberOf(0));
    case 'splice': {
      const [start, count] = callArguments;
      const isOne =
        count?.type === 'NumericLiteral' && count.value === 1 && start;
      if (
        callArguments.length !== 2 ||
        !isOne ||
        start.type === 'SpreadElement'
      ) {
        throw aotError(
          `AOT: only ${list.name}.splice(n, 1) is supported on a list field`,
          'it removes the item at n.',
        );
      }
      return spliced(start);
    }
    case 'sort':
      return setTo(methodCall(object, 'toSorted', callArguments, expression));
    default:
      throw aotError(
        `AOT: unsupported call "${method}" on "${list.name}", which holds a list`,
        LIST_FIELD_HINT,
      );
  }
}
