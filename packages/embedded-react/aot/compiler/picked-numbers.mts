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
 * The numbers a lowered expression can come to, when it only picks between known ones: a ternary on the panel's size
 * or on state, and arithmetic on such a pick.
 */

import type {FloatMath, IrExpr, WholeHelper} from './ir/expressions.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The most results arithmetic may have. One with more is taken as unknown. */
const MAX_RESULTS = 64;

type Compute = (...operands: number[]) => number;

const ARITHMETIC: Record<'+' | '-' | '*' | '%', Compute> = {
  '+': (left, right) => left + right,
  '-': (left, right) => left - right,
  '*': (left, right) => left * right,
  '%': (left, right) => left % right,
};

const divide: Compute = (left, right) => left / right;

const WHOLE_HELPERS: Record<WholeHelper, Compute> = {
  add: ARITHMETIC['+'],
  sub: ARITHMETIC['-'],
  mul: ARITHMETIC['*'],
  mod: ARITHMETIC['%'],
  neg: operand => -operand,
  abs: Math.abs,
  min: Math.min,
  max: Math.max,
  div: (left, right) => Math.trunc(left / right),
  floordiv: (left, right) => Math.floor(left / right),
  ceildiv: (left, right) => Math.ceil(left / right),
  rounddiv: (left, right) => Math.round(left / right),
};

const floatMath = (mathFunction: FloatMath): Compute =>
  mathFunction === 'mod' ? ARITHMETIC['%'] : Math[mathFunction];

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The numbers an expression can come to. Call it once the typing pass has run.
 *
 * @param expression  The expression.
 *
 * @returns The numbers, or null when it reads something the build can't know.
 */
export function pickedNumbers(expression: IrExpr): number[] | null {
  const numbers = exactNumbers(expression);
  // The board works floats out in 32 bits, which can round the other way.
  return expression.type.kind === 'float'
    ? (numbers?.map(Math.fround) ?? null)
    : numbers;
}

/**
 * pickedNumbers, before a float is cut to 32 bits.
 *
 * @param expression  The expression.
 *
 * @returns The numbers, or null when it reads something the build can't know.
 */
function exactNumbers(expression: IrExpr): number[] | null {
  switch (expression.kind) {
    case 'number':
      return [expression.value];
    case 'boot': {
      const {initializer} = expression.slot;
      return initializer.kind === 'expr'
        ? pickedNumbers(initializer.expression)
        : null;
    }
    case 'local':
      return expression.local.expression
        ? pickedNumbers(expression.local.expression)
        : null;
    case 'conditional':
      return either(expression.consequent, expression.alternate);
    case 'pick':
      return either(expression.left, expression.right);
    case 'toFloat':
    case 'wholeRound':
      return pickedNumbers(expression.operand);
    case 'toInt':
    case 'trunc':
      return worked([expression.operand], Math.trunc);
    case 'unary':
      if (expression.operator === '!') return null;
      return expression.operator === '-'
        ? worked([expression.operand], WHOLE_HELPERS.neg)
        : pickedNumbers(expression.operand);
    case 'arithmetic':
      return worked(
        [expression.left, expression.right],
        ARITHMETIC[expression.operator],
      );
    case 'narrowRemainder':
      return worked([expression.left, expression.right], ARITHMETIC['%']);
    case 'floatDivide':
      return worked([expression.left, expression.right], divide);
    case 'helper':
      return worked(expression.callArguments, WHOLE_HELPERS[expression.helper]);
    case 'floatMath':
      return worked(
        expression.callArguments,
        floatMath(expression.mathFunction),
      );
    default:
      return null;
  }
}

/**
 * The numbers either of two expressions can come to.
 *
 * @param first  One expression.
 * @param second  The other.
 *
 * @returns The numbers, or null when either is unknown.
 */
function either(first: IrExpr, second: IrExpr): number[] | null {
  const firstNumbers = pickedNumbers(first);
  const secondNumbers = firstNumbers && pickedNumbers(second);
  return secondNumbers && [...new Set([...firstNumbers!, ...secondNumbers])];
}

/**
 * What a computation can come to over every number its operands can.
 *
 * @param operands  The operands.
 * @param compute  The computation.
 *
 * @returns The results, or null when an operand is unknown or there are too many.
 */
function worked(operands: IrExpr[], compute: Compute): number[] | null {
  let rows: number[][] = [[]];
  for (const operand of operands) {
    const choices = pickedNumbers(operand);
    if (!choices || rows.length * choices.length > MAX_RESULTS) return null;
    rows = rows.flatMap(row => choices.map(choice => [...row, choice]));
  }

  return [...new Set(rows.map(row => compute(...row)))];
}
