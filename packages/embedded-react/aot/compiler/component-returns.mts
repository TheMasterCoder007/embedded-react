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
 * What a component returns, as one expression. A body with an early `return` under an `if`, or a `switch` that
 * returns from each case, gives the conditional it runs as: `if (loading) return <Spinner />; return <Home />;` is
 * `loading ? <Spinner /> : <Home />`. A test that folds picks its branch at build time.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {types} from '@babel/core';
import {aotError} from './diagnostics.mts';
import {bootCheckpoint, foldBoot, isBoot} from './boot.mts';
import {mergeBranchElements} from './branch-merge.mts';
import {evalStatic, testable} from './static-eval.mts';
import {switchAsIf} from './switch-cases.mts';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {FunctionNode, Scope} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A `return` and the test it runs under, null when nothing stops it. */
interface GuardedReturn {
  test: t.Expression | null;
  value: t.Expression;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/** Where markHooksAfterReturns keeps the hook an early return would skip. */
const SKIPPED_HOOK = 'skippedHook';

/**
 * An error located at a node.
 *
 * @param node  Where it is.
 * @param message  The message.
 * @param hint  How to fix it.
 *
 * @returns The error.
 */
function refusal(
  node: t.Node | null | undefined,
  message: string,
  hint: string,
): AotError {
  const error = aotError(message, hint);
  if (node?.loc) error.aotLoc = node.loc.start;
  return error;
}

/**
 * The statements a branch runs.
 *
 * @param branch  The branch, or null for none.
 *
 * @returns Its statements.
 */
const statementsOf = (branch: t.Statement | null | undefined): t.Statement[] =>
  !branch ? [] : branch.type === 'BlockStatement' ? branch.body : [branch];

/**
 * The values some statements return, from any branch. A function inside them returns its own.
 *
 * @param statements  The statements.
 *
 * @returns The returned values.
 */
function returnsIn(statements: t.Statement[]): t.Expression[] {
  return statements.flatMap(statement => {
    switch (statement.type) {
      case 'ReturnStatement':
        return [statement.argument ?? types.nullLiteral()];
      case 'BlockStatement':
        return returnsIn(statement.body);
      case 'IfStatement':
        return [
          ...returnsIn([statement.consequent]),
          ...(statement.alternate ? returnsIn([statement.alternate]) : []),
        ];
      case 'SwitchStatement':
        return returnsIn(statement.cases.flatMap(each => each.consequent));
      default:
        return [];
    }
  });
}

/**
 * Whether a returned value is an element, or picks between values one of which is.
 *
 * @param value  The value.
 *
 * @returns Whether it is.
 */
const givesElement = (value: t.Expression): boolean =>
  value.type === 'JSXElement' ||
  (value.type === 'ConditionalExpression' &&
    (givesElement(value.consequent) || givesElement(value.alternate))) ||
  (value.type === 'LogicalExpression' && givesElement(value.right));

/**
 * Whether a returned value is always `null` or `undefined`, which a component renders as nothing.
 *
 * @param value  The value.
 *
 * @returns Whether it is.
 */
const givesNothing = (value: t.Expression): boolean =>
  value.type === 'NullLiteral' ||
  (value.type === 'Identifier' && value.name === 'undefined') ||
  (value.type === 'ConditionalExpression' &&
    givesNothing(value.consequent) &&
    givesNothing(value.alternate));

/**
 * Whether a function is a component rather than a helper: it returns JSX, or is named as a component and only ever
 * returns nothing to render.
 *
 * @param name  The function's name.
 * @param functionNode  The function.
 *
 * @returns Whether it is.
 */
export function isComponent(name: string, functionNode: FunctionNode): boolean {
  const {body} = functionNode;
  const isBlock = body.type === 'BlockStatement';
  const values = isBlock ? returnsIn(body.body) : [body];
  return (
    values.some(givesElement) ||
    (/^[A-Z]/.test(name) &&
      values.every(givesNothing) &&
      (!isBlock || alwaysReturns(body.body)))
  );
}

/**
 * The first hook a statement calls, outside any function in it.
 *
 * @param statement  The statement.
 *
 * @returns The call, or null.
 */
function hookCallIn(statement: t.Node): t.CallExpression | null {
  if (types.isFunction(statement)) return null;
  if (statement.type === 'CallExpression') {
    const {callee} = statement;
    const name =
      callee.type === 'Identifier'
        ? callee.name
        : callee.type === 'MemberExpression' &&
            !callee.computed &&
            callee.property.type === 'Identifier'
          ? callee.property.name
          : '';
    if (/^use([A-Z0-9]|$)/.test(name)) return statement;
  }
  for (const key of types.VISITOR_KEYS[statement.type] ?? []) {
    const child = (statement as unknown as Record<string, unknown>)[key];
    for (const each of Array.isArray(child) ? child : [child]) {
      const found = each && hookCallIn(each as t.Node);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Notes on each early return the first hook after it, before a custom hook's call is replaced by its body. The
 * return is only known to depend on state once its test fails to fold.
 *
 * @param program  The module.
 */
export function markHooksAfterReturns(program: t.Program): void {
  // The last first, so each return knows the hook after it, in its own block or the ones around that.
  const mark = (body: t.Statement[], after: t.Node | null): void => {
    let hook = after;
    for (const statement of body.toReversed()) {
      if (alwaysReturns([statement])) hook = null; // nothing after it is reached
      if (statement.type === 'BlockStatement') {
        mark(statement.body, hook);
      } else if (statement.type === 'IfStatement') {
        mark([statement.consequent], hook);
        if (statement.alternate) mark([statement.alternate], hook);
      } else if (statement.type === 'SwitchStatement') {
        statement.cases.forEach(each => mark(each.consequent, hook));
      }
      if (
        hook &&
        (statement.type === 'IfStatement' ||
          statement.type === 'SwitchStatement') &&
        returnsIn([statement]).length
      ) {
        statement.extra = {...statement.extra, [SKIPPED_HOOK]: hook};
      }
      hook = hookCallIn(statement) ?? hook;
    }
  };
  for (const statement of program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration'
        ? statement.declaration
        : statement;
    const functions =
      declaration?.type === 'VariableDeclaration'
        ? declaration.declarations.map(({init}) =>
            init?.type === 'CallExpression' ? init.arguments[0] : init,
          )
        : [declaration];
    for (const each of functions) {
      if (types.isFunction(each) && each.body.type === 'BlockStatement') {
        mark(each.body.body, null);
      }
    }
  }
}

/**
 * Whether some statements return on every path.
 *
 * @param statements  The statements.
 *
 * @returns Whether they do.
 */
const alwaysReturns = (statements: t.Statement[]): boolean =>
  statements.some(
    statement =>
      statement.type === 'ReturnStatement' ||
      (statement.type === 'BlockStatement' && alwaysReturns(statement.body)) ||
      (statement.type === 'IfStatement' &&
        alwaysReturns([statement.consequent]) &&
        !!statement.alternate &&
        alwaysReturns([statement.alternate])),
  );

/**
 * Statements with each `switch` as the `if` chain it runs as and each block in place, so what is left to follow is
 * `if` and `return`.
 *
 * @param statements  The statements.
 *
 * @returns The statements to follow.
 */
const flattened = (statements: t.Statement[]): t.Statement[] =>
  statements.flatMap((statement): t.Statement[] => {
    if (statement.type === 'BlockStatement') return flattened(statement.body);
    if (statement.type !== 'SwitchStatement') return [statement];
    if (!returnsIn([statement]).length) return [statement];
    const skipped = statement.extra?.[SKIPPED_HOOK];
    const chain = switchAsIf(statement, false);
    if (skipped) {
      for (
        let each: t.Statement | null | undefined = chain;
        each?.type === 'IfStatement';
        each = each.alternate
      ) {
        each.extra = {[SKIPPED_HOOK]: skipped};
      }
    }
    return flattened([chain]);
  });

/**
 * Refuses what a branch picked as the app runs can't hold: only an `if`, a `switch` and a `return` choose an
 * element, and anything else would have to run while rendering.
 *
 * @param branch  The branch.
 */
function checkPickedBranch(branch: t.Statement | null | undefined): void {
  for (const statement of flattened(statementsOf(branch))) {
    if (statement.type === 'IfStatement') {
      checkPickedBranch(statement.consequent);
      checkPickedBranch(statement.alternate);
    } else if (
      statement.type !== 'ReturnStatement' &&
      statement.type !== 'EmptyStatement'
    ) {
      const hook = hookCallIn(statement);
      throw hook
        ? refusal(
            hook,
            'AOT: a hook cannot be called under an `if` or a `switch`',
            "React's rules have every hook called on every render: call it at the top of the component.",
          )
        : refusal(
            statement,
            'AOT: a branch picked by state can only return an element',
            'write what it works out above the `if`, or move the branch into a component of its own.',
          );
    }
  }
}

/** Both tests, or the one there is. */
const both = (left: t.Expression | null, right: t.Expression): t.Expression => {
  if (!left) return right;
  const joined = types.logicalExpression('&&', left, right);
  joined.loc = right.loc;
  return joined;
};

/** The opposite of a test. */
const not = (test: t.Expression): t.Expression => {
  const negated = types.unaryExpression('!', test);
  negated.loc = test.loc;
  return negated;
};

/**
 * What a component body returns: an element, `null`, or a conditional between them. A top-level `if` whose test
 * folds is decided at compile time, so a responsive layout returns the branch for this build's screen. When the
 * test depends on the panel and both outcomes return elements of one shape, they merge into one element whose
 * values boot picks. Any other test is left for the app to pick by as it runs.
 *
 * @param functionBody  The component's body.
 * @param scope  Compile-time constants the tests fold against.
 *
 * @returns What it returns.
 */
export function findReturned(
  functionBody: t.BlockStatement,
  scope: Scope = {},
): t.Expression {
  // A test's value where it folds, or null where the app picks by it as it runs.
  const foldTest = (test: t.Expression): {value: unknown} | null => {
    try {
      return {value: testable(evalStatic(test, scope, 'boot'))};
    } catch {
      return null;
    }
  };

  // What both outcomes of a test that depends on the panel return, merged when they have one shape.
  const mergeOutcomes = (
    test: t.Expression,
    outcome: (holds: boolean) => t.Expression | null,
  ): t.JSXElement | null => {
    const restore = bootCheckpoint();
    try {
      const whenTrue = outcome(true);
      const whenFalse = outcome(false);
      const merged =
        whenTrue?.type === 'JSXElement' && whenFalse?.type === 'JSXElement'
          ? mergeBranchElements(test, whenTrue, whenFalse)
          : null;
      if (merged) return merged;
    } catch {
      /* an outcome that does not compile here is left to the fold, which reports it if it is taken */
    }
    restore();
    return null;
  };

  // What a `return` gives. A ternary that folds is decided as a top-level `if` is.
  const returned = (value: t.Expression): t.Expression => {
    if (value.type === 'ConditionalExpression') {
      const folded = foldTest(value.test);
      if (!folded) {
        return {
          ...value,
          consequent: returned(value.consequent),
          alternate: returned(value.alternate),
        };
      }
      const outcome = (holds: boolean) =>
        returned(holds ? value.consequent : value.alternate);
      if (isBoot(folded.value)) {
        const merged = mergeOutcomes(value.test, outcome);
        if (merged) return merged;
        folded.value = foldBoot(folded.value);
      }
      return outcome(Boolean(folded.value));
    }
    if (value.type === 'LogicalExpression' && value.operator === '&&') {
      return {...value, right: returned(value.right)};
    }
    if (
      value.type === 'JSXElement' ||
      value.type === 'NullLiteral' ||
      (value.type === 'Identifier' && value.name === 'undefined')
    ) {
      return value;
    }
    throw refusal(
      value,
      `AOT: the component must return a single JSX element (got ${value.type})`,
      'return an element, null, or a ternary or `&&` between them.',
    );
  };

  // The returns of a branch that can run on past its end, in order: the first whose test holds is the one taken.
  const guardedReturns = (
    statements: t.Statement[],
    test: t.Expression | null,
  ): GuardedReturn[] => {
    const found: GuardedReturn[] = [];
    for (const statement of flattened(statements)) {
      if (statement.type === 'ReturnStatement') {
        const value = returned(statement.argument ?? types.nullLiteral());
        return [...found, {test, value}];
      }
      if (statement.type !== 'IfStatement') continue;
      const folded = foldTest(statement.test);
      const {consequent, alternate} = statement;
      if (folded) {
        const holds = isBoot(folded.value)
          ? foldBoot(folded.value)
          : folded.value;
        const taken = statementsOf(holds ? consequent : alternate);
        found.push(...guardedReturns(taken, test));
        if (alwaysReturns(flattened(taken))) return found;
        continue;
      }
      found.push(
        ...guardedReturns(statementsOf(consequent), both(test, statement.test)),
        ...guardedReturns(
          statementsOf(alternate),
          both(test, not(statement.test)),
        ),
      );
    }
    return found;
  };

  // An `if` the app picks by as it runs, and what follows it.
  const picked = (statement: t.IfStatement, rest: t.Statement[]) => {
    const {test, consequent, alternate} = statement;
    checkPickedBranch(consequent);
    checkPickedBranch(alternate);
    if (!returnsIn([statement]).length) {
      throw refusal(
        statement,
        'AOT: a top-level `if` in the component must return an element, or have a compile-time-constant test',
        'nothing else can run while rendering.',
      );
    }
    const skipped = statement.extra?.[SKIPPED_HOOK] as t.Node | undefined;
    if (skipped) {
      throw refusal(
        skipped,
        'AOT: a hook cannot be called after an early return',
        "React's rules have every hook called on every render: move it above the `if` or `switch` that returns.",
      );
    }

    const choice = (
      when: t.Expression,
      whenTrue: t.Expression,
      whenFalse: t.Expression,
    ): t.Expression => {
      const chosen = types.conditionalExpression(when, whenTrue, whenFalse);
      chosen.loc = statement.loc;
      return chosen;
    };
    const follow = (branch: t.Statement | null | undefined) =>
      scan([...statementsOf(branch), ...rest]) ?? types.nullLiteral();
    const isWhole = (branch: t.Statement | null | undefined) =>
      alwaysReturns(flattened(statementsOf(branch)));
    if (isWhole(consequent) || isWhole(alternate)) {
      return choice(test, follow(consequent), follow(alternate));
    }

    // Both can run on to what follows, which is built once, after the returns that come first.
    return guardedReturns([statement], null).reduceRight(
      (otherwise: t.Expression, {test: when, value}) =>
        when ? choice(when, value, otherwise) : value,
      scan(rest) ?? types.nullLiteral(),
    );
  };

  // Follows the statements to what they return, or null when they end without a return.
  const scan = (statements: t.Statement[]): t.Expression | null => {
    const flat = flattened(statements);
    for (const [index, statement] of flat.entries()) {
      if (statement.type === 'ReturnStatement') {
        return returned(statement.argument ?? types.nullLiteral());
      }
      if (statement.type !== 'IfStatement') continue;
      const rest = flat.slice(index + 1);
      const folded = foldTest(statement.test);
      if (!folded) return picked(statement, rest);

      // Only the branch it takes is followed, then what comes after when it doesn't return.
      const outcome = (holds: boolean) =>
        scan([
          ...statementsOf(holds ? statement.consequent : statement.alternate),
          ...rest,
        ]);
      if (isBoot(folded.value)) {
        const merged = mergeOutcomes(statement.test, outcome);
        if (merged) return merged;
        folded.value = foldBoot(folded.value);
      }
      return outcome(Boolean(folded.value));
    }
    return null;
  };

  // A component that never returns is an error.
  const value = scan(functionBody.body);
  if (!value) {
    throw new Error('AOT: component has no return statement');
  }
  return value;
}

/**
 * What a function component returns (an arrow's expression body or a block's returns).
 *
 * @param functionNode  The component.
 * @param scope  Compile-time constants its tests fold against.
 *
 * @returns An element, `null`, or a conditional between them.
 */
export const componentReturned = (
  functionNode: FunctionNode,
  scope: Scope = {},
): t.Expression =>
  findReturned(
    functionNode.body.type === 'BlockStatement'
      ? functionNode.body
      : types.blockStatement([types.returnStatement(functionNode.body)]),
    scope,
  );

/**
 * The one element a `.map` callback returns: a row is one element, whatever its item holds.
 *
 * @param functionNode  The callback.
 *
 * @returns The returned element.
 */
export function rowReturnJSX(functionNode: FunctionNode): t.JSXElement {
  const value = componentReturned(functionNode);
  if (value.type === 'JSXElement') return value;
  throw refusal(
    value,
    'AOT: a list row must return one element, whatever its item holds',
    'wrap what it picks in a <View>: <View>{item.done ? <Done /> : <Todo />}</View>.',
  );
}
