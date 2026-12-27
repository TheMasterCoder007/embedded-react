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
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {withAlertBase} from './alerts.mts';
import {aotError} from './diagnostics.mts';
import {methodOf} from './classes.mts';
import {isFn, moduleFunctions} from './collect.mts';
import {
  listValueOf,
  lowerLocal,
  lowerSource,
  wholeItemOf,
} from './expressions.mts';
import {isObjectTree, objectTreeOf} from './records.mts';
import {evalStatic, foldScope, hasBinding} from './static-eval.mts';
import {functionValueOf} from './stored-callbacks.mts';
import {switchAsIf} from './switch-cases.mts';
import {narrowOn, narrowed} from './tagged-records.mts';
import {runsAsStatements, workedValueOf} from './worked-values.mts';
import {nullishOf} from './nullable-states.mts';
import type * as t from '@babel/types';
import type {IrSource} from './ir/source.mts';
import type {Env, FunctionNode, Scope, StateTable} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The statements a branch runs.
 *
 * @param node  The branch.
 *
 * @returns The statements.
 */
export const statementsOf = (node: t.Statement): t.Statement[] =>
  node.type === 'BlockStatement' ? node.body : [node];

/**
 * The statements a helper's body runs. An expression body returns its value.
 *
 * @param helper  The helper.
 *
 * @returns The statements.
 */
const bodyOf = ({body}: FunctionNode): t.Statement[] =>
  body.type === 'BlockStatement'
    ? body.body
    : [{type: 'ReturnStatement', argument: body, loc: body.loc}];

/**
 * Whether statements always end in a `return`, so nothing after them runs. A switch does when each case and
 * its default do.
 *
 * @param statements  The statements.
 * @param inLoop  In a loop's body, where a `break` or `continue` leaves too.
 *
 * @returns Whether they do.
 */
export function exits(statements: t.Statement[], inLoop = false): boolean {
  const last = statements.at(-1);
  if (!last) return false;
  if (last.type === 'ReturnStatement') return true;
  if (
    inLoop &&
    (last.type === 'BreakStatement' || last.type === 'ContinueStatement') &&
    !last.label
  ) {
    return true;
  }
  if (last.type === 'BlockStatement') return exits(last.body, inLoop);
  if (last.type === 'SwitchStatement') return exits([switchAsIf(last)], inLoop);
  return (
    last.type === 'IfStatement' &&
    last.alternate !== null &&
    last.alternate !== undefined &&
    exits(statementsOf(last.consequent), inLoop) &&
    exits(statementsOf(last.alternate), inLoop)
  );
}

/**
 * What a value-giving body is, for messages: a helper used as a value, or a block-bodied memo.
 *
 * @param name  The helper's name.
 *
 * @returns The phrase.
 */
function valueGiver(name: string): string {
  const memo = /^useMemo\((.*)\)$/.exec(name);
  return memo
    ? `the useMemo for "${memo[1]}" works out a value`
    : `helper "${name}" is used as a value`;
}

/** A function a call names, and where it was written when that is not where it is called. */
export interface CalledFunction {
  name: string;
  helper: FunctionNode;
  /** A function the component was passed, or one written in a handler: its body reads the names around it there. */
  home?: FunctionHome;
}

/** Where a function was written: its environment and state table. */
export interface FunctionHome {
  environment: Env;
  state: StateTable;
}

/**
 * Whether a name hides any function of that name from further out: a local, a state, a constant, or a prop or
 * context value the component is given that holds no function, unless a function of that name is written closer in.
 *
 * @param name  The name.
 * @param environment  The expression environment.
 *
 * @returns True when it hides one.
 */
export function hidesFunction(name: string, environment: Env): boolean {
  if (environment.locals.has(name) || environment.state.has(name)) return true;
  if (
    environment.functionProps?.has(name) ||
    environment.functions?.has(name)
  ) {
    return false;
  }
  return (
    Boolean(environment.passed?.has(name)) ||
    hasBinding(environment.constants ?? {}, name)
  );
}

/**
 * The names a function written at module level reads: the module's own win over the caller's of the same name, and
 * any other is the caller's.
 *
 * @param environment  The environment it is called in.
 * @param ofModule  The module's functions, by name.
 *
 * @returns The environment.
 */
function moduleEnvironment(
  environment: Env,
  ofModule: Map<string, FunctionNode>,
): Env {
  const module = environment.moduleConstants ?? {};
  const helpers = new Map(environment.helpers);
  const callbacks = new Map(environment.callbacks);
  const locals = new Map(environment.locals);
  const state = new Map(environment.state);
  const functions = new Map(environment.functions);
  const functionProps = new Map(environment.functionProps);
  const passed = new Map(environment.passed);
  const constants: Scope = {...environment.constants};
  for (const name of new Set([...Object.keys(module), ...ofModule.keys()])) {
    callbacks.delete(name);
    const written = ofModule.get(name);
    if (written) helpers.set(name, written);
    else helpers.delete(name);
    locals.delete(name);
    state.delete(name);
    functions.delete(name);
    functionProps.delete(name);
    passed.delete(name);
    if (hasBinding(module, name)) constants[name] = module[name];
    else delete constants[name];
  }
  return {
    ...environment,
    helpers,
    callbacks,
    constants,
    locals,
    state,
    functions,
    functionProps,
    passed,
  };
}

/**
 * Whether an object's property holds a function: a method, one written in place, or a name for one.
 *
 * @param property  The property.
 * @param environment  The expression environment where the object is written.
 *
 * @returns True when it holds one.
 */
export function holdsFunction(
  property: t.ObjectExpression['properties'][number],
  environment: Env,
): boolean {
  if (property.type === 'ObjectMethod') return true;
  if (property.type === 'SpreadElement') return false;
  const held = property.value;
  if (isFn(held)) return true;
  return (
    held.type === 'Identifier' &&
    !hidesFunction(held.name, environment) &&
    Boolean(
      environment.functions?.has(held.name) ||
      environment.functionProps?.has(held.name) ||
      environment.callbacks?.has(held.name) ||
      environment.helpers?.has(held.name),
    )
  );
}

/**
 * The function a name calls, if the compiler can follow it: one written in a handler, a function prop or context
 * value, a plain function or a useCallback. See hidesFunction for the names that hide one.
 *
 * @param name  The name called.
 * @param environment  The expression environment.
 *
 * @returns The function, or null.
 */
export function calledFunctionOf(
  name: string,
  environment: Env,
): CalledFunction | null {
  if (hidesFunction(name, environment)) return null;
  const written = environment.functions?.get(name);
  if (written) return {name, helper: written.node, home: written};

  const passed = environment.functionProps?.get(name);
  if (passed) {
    if (!environment.outsideRender || environment.workedInRender) {
      throw aotError(
        `AOT: function "${name}" is called in render`,
        'a function a component is passed, as a prop or through a context, can be called from a handler, an ' +
          'effect or a timer. Work the value out in the component that passes the function, and pass the value.',
      );
    }
    return {name, helper: passed.node, home: passed};
  }

  const helper =
    environment.helpers?.get(name) ?? environment.callbacks?.get(name);
  return helper ? {name, helper} : null;
}

/**
 * The function a call names, if it is one the compiler can follow (see calledFunctionOf).
 *
 * @param node  The call.
 * @param environment  The expression environment.
 *
 * @returns The function, or null.
 */
export function helperOf(
  node: t.Node,
  environment: Env,
): CalledFunction | null {
  if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') {
    return null;
  }
  return calledFunctionOf(node.callee.name, environment);
}

/** Each function compiled where it is called, by its node, so a recursive one is found whatever name calls it. */
const functionKeys = new WeakMap<FunctionNode, string>();
let functionCount = 0;

/**
 * The name a function is known by while its body is inlined.
 *
 * @param helper  The function.
 *
 * @returns The key.
 */
function functionKey(helper: FunctionNode): string {
  let key = functionKeys.get(helper);
  if (!key) {
    key = `function#${functionCount++}`;
    functionKeys.set(helper, key);
  }
  return key;
}

/**
 * The environment a helper's body is inlined in: each parameter bound to what the call passes. A constant is
 * bound as a constant, so it folds; an object as the object; anything else as a local holding the value. A helper
 * already being inlined further up is recursive, and refused. A function written elsewhere runs in the
 * environment it was written in, and the call's arguments are worked out where it is called.
 *
 * @param name  The helper's name.
 * @param helper  The helper.
 * @param callArguments  The call's arguments.
 * @param environment  The caller's environment.
 * @param componentState  The caller's state table, for a function written in an argument.
 * @param home  Where the function was written, when that is not where it is called.
 *
 * @returns The body's environment.
 */
export function helperEnvironment(
  name: string,
  helper: FunctionNode,
  callArguments: t.CallExpression['arguments'],
  environment: Env,
  componentState?: StateTable,
  home?: FunctionHome,
): Env {
  const key = home ? functionKey(helper) : name;
  if (environment.inlining?.has(key)) {
    if (home) {
      throw aotError(
        `AOT: function "${name}" calls itself`,
        'each call to a function is compiled in place, so one that calls itself (directly or through another ' +
          'function) never ends. Write the steps out as a loop.',
      );
    }
    const method = methodOf(name);
    if (method) {
      throw aotError(
        `AOT: method "${method}" calls itself`,
        'each call to a method is compiled in place, so one that calls itself (directly or through another ' +
          'method) never ends. Write the steps out as a loop.',
      );
    }
    throw aotError(
      `AOT: helper "${name}" is recursive — can't be inlined`,
      'each call to a helper is compiled in place, so a helper that calls itself (directly ' +
        'or through another helper) never ends. Write the steps out, or precompute the value.',
    );
  }

  // The body reads the names where it was written, and runs where it is called.
  const written: Env = home
    ? withAlertBase({
        ...home.environment,
        outsideRender: environment.outsideRender,
        workedInRender: environment.workedInRender,
        before: environment.before,
        math64: environment.math64,
      })
    : environment;
  // A function written at module level reads the module's names over those of where it was passed or called.
  const ofModule = moduleFunctions.get(helper);
  const base: Env = ofModule ? moduleEnvironment(written, ofModule) : written;
  const locals = new Map(base.locals);
  const state = new Map(base.state);
  const constants = {...base.constants};
  const functions = new Map(base.functions);
  const functionProps = new Map(base.functionProps);
  const passed = new Map(base.passed);
  const scope = foldScope(environment, environment.constants ?? {});
  helper.params.forEach((parameter, index) => {
    if (parameter.type !== 'Identifier') {
      throw aotError(
        `AOT: ${home ? 'function' : 'helper'} "${name}" must take simple (identifier) params to be inlined`,
        'a helper must use plain positional params (e.g. `(a, b) => …`) — destructuring or ' +
          'default params in the signature are not supported.',
      );
    }

    const argument = callArguments[index];
    if (!argument || argument.type === 'SpreadElement') {
      throw aotError(
        `AOT: ${home ? 'function' : 'helper'} "${name}" must be passed each of its params`,
        `pass a value for "${parameter.name}".`,
      );
    }

    // The parameter hides any name it shares with the caller's.
    locals.delete(parameter.name);
    state.delete(parameter.name);
    functions.delete(parameter.name);
    functionProps.delete(parameter.name);
    passed.delete(parameter.name);
    delete constants[parameter.name];
    // A function is passed on as itself, for the helper to store.
    const given = functionValueOf(argument, environment, componentState);
    if (given) {
      functions.set(parameter.name, given);
      return;
    }
    let folded: unknown;
    try {
      folded = evalStatic(argument, scope, 'strict');
    } catch {
      folded = undefined;
    }
    if (['number', 'string', 'boolean'].includes(typeof folded)) {
      constants[parameter.name] = folded;
      return;
    }
    // Null or undefined, for a state that can hold it.
    const nullish = nullishOf(argument, scope);
    if (nullish) {
      constants[parameter.name] = nullish === 'null' ? null : undefined;
      return;
    }

    const object = isObjectTree(folded)
      ? folded
      : objectTreeOf(argument, environment);
    if (object) {
      constants[parameter.name] = object;
      return;
    }

    // A constant array folds where it is read; a list is the list.
    if (Array.isArray(folded)) {
      constants[parameter.name] = folded;
      return;
    }
    const list = listValueOf(argument, environment);
    if (list) {
      state.set(parameter.name, list);
      return;
    }
    // A list's item is passed on as the item, for the helper to read its fields.
    const item = wholeItemOf(argument, environment);
    if (item) {
      locals.set(parameter.name, {...item, name: parameter.name});
      return;
    }

    locals.set(parameter.name, lowerLocal(argument, environment));
  });

  return {
    ...base,
    locals,
    state,
    constants,
    functions,
    functionProps,
    passed,
    inlining: new Set([...(environment.inlining ?? []), key]),
  };
}

/**
 * Binds a helper's `const x = …` as a local holding the value.
 *
 * @param declaration  The declaration.
 * @param name  The helper's name.
 * @param environment  The environment before it.
 *
 * @returns The environment after it.
 */
function bindConst(
  declaration: t.VariableDeclaration,
  name: string,
  environment: Env,
): Env {
  const locals = new Map(environment.locals);
  for (const declarator of declaration.declarations) {
    if (
      declaration.kind !== 'const' ||
      declarator.id.type !== 'Identifier' ||
      !declarator.init
    ) {
      throw aotError(
        `AOT: ${valueGiver(name)}, so its locals must be \`const x = …\``,
        'declare each local once with const and a value.',
      );
    }
    locals.set(
      declarator.id.name,
      lowerLocal(declarator.init, {...environment, locals}),
    );
  }

  return {...environment, locals};
}

/**
 * The value statements give: each `if` a ternary over what each branch gives, and a branch that does not return
 * goes on to the statements after it.
 *
 * @param statements  The statements.
 * @param name  The helper's name.
 * @param bodyEnvironment  The environment they run in.
 * @param fallThrough  The value when they end without a `return`.
 *
 * @returns The value.
 */
function valueOf(
  statements: t.Statement[],
  name: string,
  bodyEnvironment: Env,
  fallThrough: () => IrSource,
): IrSource {
  let environment = bodyEnvironment;
  for (let index = 0; index < statements.length; index++) {
    let statement = statements[index];
    const rest = statements.slice(index + 1);
    if (statement.type === 'SwitchStatement') statement = switchAsIf(statement);
    switch (statement.type) {
      case 'VariableDeclaration':
        environment = bindConst(statement, name, environment);
        continue;
      case 'ReturnStatement':
        if (!statement.argument) break;
        return lowerSource(statement.argument, environment).source;
      case 'BlockStatement': {
        const after = environment;
        return valueOf(statement.body, name, environment, () =>
          valueOf(rest, name, after, fallThrough),
        );
      }
      case 'IfStatement': {
        // The statements after a branch that returns read what the other branch's test leaves.
        const {whenTrue, whenFalse} = narrowOn(statement.test, environment);
        const consequent = statementsOf(statement.consequent);
        const alternate = statement.alternate
          ? statementsOf(statement.alternate)
          : [];
        const after = exits(consequent)
          ? narrowed(environment, whenFalse)
          : exits(alternate)
            ? narrowed(environment, whenTrue)
            : environment;
        const afterwards = () => valueOf(rest, name, after, fallThrough);
        return {
          kind: 'conditional',
          test: lowerSource(statement.test, environment).source,
          consequent: valueOf(
            consequent,
            name,
            narrowed(environment, whenTrue),
            afterwards,
          ),
          alternate: valueOf(
            alternate,
            name,
            narrowed(environment, whenFalse),
            afterwards,
          ),
          location: statement.test.loc?.start,
        };
      }
    }

    const error = aotError(
      statement.type === 'ReturnStatement'
        ? `AOT: ${valueGiver(name)}, so each \`return\` must give one`
        : `AOT: ${valueGiver(name)}, so it can only declare locals, branch, loop and return`,
      name.startsWith('useMemo(')
        ? 'a memo works out a value without side effects. Set state in a handler or an effect.'
        : 'a helper whose result is used works out a value without side effects. Call one that sets ' +
            'state as a statement of its own.',
    );
    if (statement.loc) error.aotLoc = statement.loc.start;
    throw error;
  }

  return fallThrough();
}

/**
 * A helper call used as a value: the helper's body worked out as one expression, with a ternary for each branch.
 *
 * @param node  The call.
 * @param environment  The expression environment.
 *
 * @returns The value, or null when the call is not to a helper.
 */
export function helperValueOf(node: t.Node, environment: Env): IrSource | null {
  const called = helperOf(node, environment);
  if (!called) return null;
  const {name, helper, home} = called;
  if (runsAsStatements(helper)) {
    return workedValueOf(
      node as t.CallExpression,
      name,
      helper as FunctionNode & {body: t.BlockStatement},
      environment,
      home,
    );
  }
  return valueOf(
    bodyOf(helper),
    name,
    helperEnvironment(
      name,
      helper,
      (node as t.CallExpression).arguments,
      environment,
      undefined,
      home,
    ),
    () => {
      throw aotError(
        `AOT: ${valueGiver(name)}, but can end without returning one`,
        `return a value at the end of the ${name.startsWith('useMemo(') ? 'memo' : 'helper'}, and from each branch ` +
          'that ends it.',
      );
    },
  );
}

/**
 * The expression a helper call returns when the helper returns it on its only path, after any consts, and the
 * environment it is read in. Text a helper builds lowers through this.
 *
 * @param node  The call.
 * @param environment  The expression environment.
 *
 * @returns The expression and its environment, or null when the call is not to such a helper.
 */
export function returnedExpression(
  node: t.Node,
  environment: Env,
): {node: t.Expression; environment: Env} | null {
  const called = helperOf(node, environment);
  if (!called) return null;
  const statements = bodyOf(called.helper);
  const last = statements.at(-1);
  if (
    last?.type !== 'ReturnStatement' ||
    !last.argument ||
    statements
      .slice(0, -1)
      .some(statement => statement.type !== 'VariableDeclaration')
  ) {
    return null;
  }

  let bodyEnvironment = helperEnvironment(
    called.name,
    called.helper,
    (node as t.CallExpression).arguments,
    environment,
    undefined,
    called.home,
  );
  for (const statement of statements.slice(0, -1)) {
    bodyEnvironment = bindConst(
      statement as t.VariableDeclaration,
      called.name,
      bodyEnvironment,
    );
  }

  return {node: last.argument, environment: bodyEnvironment};
}
