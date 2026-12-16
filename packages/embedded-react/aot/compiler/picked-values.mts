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
 * A choice by state between objects known at build time, `dark ? DARK : LIGHT`, split into a choice per key: one
 * object whose fields are constants where both agree, and a ternary of the two values where they don't. A theme held
 * in a const, a prop, a context or a hook's result is then read by key as any object built in render is.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {aotError} from './diagnostics.mts';
import {isBoot, isContainer} from './boot.mts';
import {
  RefusedValue,
  RuntimeLeaf,
  evalStatic,
  foldScope,
  hasBinding,
  rethrowFoldLimit,
  setBinding,
  testable,
} from './static-eval.mts';
import {foldRuntime, lowerLocal, memberKey} from './expressions.mts';
import {narrowOn, narrowed, narrowedScope} from './tagged-records.mts';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {Env, Local, Scope, WrittenValue} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** What a refused choice should look like. */
const PICK_HINT =
  'the compiler splits a choice between two objects into one per key, so both must be constant objects with the ' +
  'same keys: const theme = dark ? DARK : LIGHT.';

/** The name a value is bound to so it can be lowered as an expression, which no name in the app can be. */
const VALUE_NAME = 'picked value';

/** The expression each local was lowered from, kept apart from the local since lowering walks and copies locals. */
const writtenLocals = new WeakMap<Local, WrittenValue>();

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Remembers the expression a local stands for.
 *
 * @param local  The local.
 * @param written  The expression, or the local this one is a copy of.
 */
export function keepWritten(local: Local, written: WrittenValue | Local): void {
  const value = 'environment' in written ? written : writtenLocals.get(written);
  if (value) {
    writtenLocals.set(local, value);
  }
}

/**
 * The expression a name or a member stands for, where it reads a value worked out at run time: what a const, a prop,
 * a context or a field of an object built in render was given.
 *
 * @param node  The name or member.
 * @param environment  The expression environment.
 *
 * @returns The expression, or null when there is none.
 */
export function writtenOf(node: t.Node, environment: Env): WrittenValue | null {
  if (node.type === 'Identifier') {
    const local = environment.locals.get(node.name);
    if (local) return writtenLocals.get(local) ?? null;
    const value = hasBinding(environment.constants, node.name)
      ? environment.constants[node.name]
      : undefined;
    return writtenValue(value);
  }
  if (node.type !== 'MemberExpression') return null;
  const value = runtimeFieldOf(node, environment);
  return writtenValue(value) ?? pickedMember(node, environment);
}

/**
 * The expression a folded value stands for.
 *
 * @param value  The value.
 *
 * @returns The expression, or null when it isn't a RuntimeLeaf written as one.
 */
function writtenValue(value: unknown): WrittenValue | null {
  if (value instanceof RefusedValue) throw value.error();
  if (!(value instanceof RuntimeLeaf)) return null;
  return value.written ?? writtenLocals.get(value.local) ?? null;
}

/**
 * A folded value as an expression, for a lowering that takes one.
 *
 * @param value  The value.
 * @param environment  The expression environment.
 * @param location  Where it is, for errors.
 *
 * @returns The expression.
 */
export function asWritten(
  value: unknown,
  environment: Env,
  location?: t.Node['loc'],
): WrittenValue {
  const constants = copyScope(environment.constants);
  setBinding(constants, VALUE_NAME, value);
  return {
    node: {type: 'Identifier', name: VALUE_NAME, loc: location} as t.Identifier,
    environment: {...environment, constants},
  };
}

/** A choice by state some part of a folded value makes: its test, and the whole value on each side. */
export interface Choice {
  test: t.Expression;
  /** The environment the test is read in. */
  environment: Env;
  whenTrue: unknown;
  whenFalse: unknown;
}

/**
 * The first choice by state in a folded value, with the value as each side of the test has it.
 *
 * @param value  The value.
 *
 * @returns The choice, or null when the value makes none.
 */
export function choiceIn(value: unknown): Choice | null {
  const found = firstChoice(value);
  if (!found) return null;
  const {node, environment} = found;

  // Every entry of one `dark ? DARK : LIGHT` shares its test, so they all take the same side.
  const sideOf = (part: unknown, side: 'consequent' | 'alternate'): unknown => {
    const choice = firstChoice(part);
    if (!choice) return part;
    if (part instanceof RuntimeLeaf) {
      return choice.node.test === node.test
        ? foldRuntime(choice.node[side], choice.environment)
        : part;
    }
    return Array.isArray(part)
      ? part.map(entry => sideOf(entry, side))
      : Object.fromEntries(
          Object.entries(part as object).map(([key, entry]) => [
            key,
            sideOf(entry, side),
          ]),
        );
  };
  return {
    test: node.test,
    environment,
    whenTrue: sideOf(value, 'consequent'),
    whenFalse: sideOf(value, 'alternate'),
  };
}

/**
 * The first ternary among a folded value's run-time parts.
 *
 * @param value  The value.
 *
 * @returns The ternary and its environment, or null.
 */
function firstChoice(
  value: unknown,
): {node: t.ConditionalExpression; environment: Env} | null {
  if (value instanceof RuntimeLeaf) {
    const written = writtenValue(value);
    return written?.node.type === 'ConditionalExpression'
      ? {node: written.node, environment: written.environment}
      : null;
  }
  if (!isContainer(value)) return null;
  for (const entry of Object.values(value)) {
    const choice = firstChoice(entry);
    if (choice) return choice;
  }
  return null;
}

/**
 * The value a member reads of an array or object built in render, when it isn't a constant.
 *
 * @param node  The member.
 * @param environment  The expression environment.
 *
 * @returns The value, or undefined when the object doesn't fold or has no such field.
 */
export function runtimeFieldOf(
  node: t.MemberExpression,
  environment: Env,
): unknown {
  const key = memberKey(node);
  const scope = foldScope(environment, environment.constants ?? {});
  try {
    const container = evalStatic(node.object, scope, 'boot');
    const index = key ?? evalStatic(node.property, scope);
    return typeof container === 'object' && container !== null
      ? (container as Record<string, unknown>)[index as string]
      : undefined;
  } catch (error) {
    rethrowFoldLimit(error);
  }

  // A name bound to a choice that can't be split says why at the first read of it.
  let root: t.Node = node.object;
  while (root.type === 'MemberExpression') root = root.object;
  return root.type === 'Identifier' &&
    hasBinding(scope, root.name) &&
    scope[root.name] instanceof RefusedValue
    ? scope[root.name]
    : undefined;
}

/**
 * A member of a choice written in place, `(dark ? DARK : LIGHT).surface`, as the value it reads.
 *
 * @param node  The member.
 * @param environment  The expression environment.
 *
 * @returns The value, or null when the member is of anything else.
 */
export function pickedMember(
  node: t.MemberExpression,
  environment: Env,
): WrittenValue | null {
  let root: t.Node = node.object;
  while (root.type === 'MemberExpression') root = root.object;
  if (root.type !== 'ConditionalExpression') return null;

  const scope = foldScope(environment, environment.constants ?? {});
  const container = builtValueOf(node.object, environment, scope);
  const key = memberKey(node) ?? String(evalStatic(node.property, scope));
  return container && Object.hasOwn(container, key)
    ? asWritten(
        (container as Record<string, unknown>)[key],
        environment,
        node.loc,
      )
    : null;
}

/**
 * The array or object an expression gives, its run-time values kept as RuntimeLeafs: one written out, a constant, or a
 * choice by state between two.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 * @param scope  The constants it folds against.
 *
 * @returns The array or object, or null when the expression gives neither.
 */
export function builtValueOf(
  node: t.Node,
  environment: Env,
  scope: Scope = environment.constants ?? {},
): object | null {
  if (node.type === 'ArrayExpression' || node.type === 'ObjectExpression') {
    return foldRuntime(node, environment, scope) as object;
  }
  try {
    const value = evalStatic(node, scope, 'boot');
    return isContainer(value) ? value : null;
  } catch (error) {
    rethrowFoldLimit(error);
  }

  if (node.type === 'MemberExpression') {
    const object = builtValueOf(node.object, environment, scope);
    const key = memberKey(node);
    const value =
      object && key !== null && Object.hasOwn(object, key)
        ? (object as Record<string, unknown>)[key]
        : null;
    return isContainer(value) ? value : null;
  }
  return node.type === 'ConditionalExpression'
    ? pickedValueOf(node, environment, scope)
    : null;
}

/**
 * A choice between two arrays or objects, as one whose entries each pick.
 *
 * @param node  The choice.
 * @param environment  The expression environment.
 * @param scope  The constants it folds against.
 *
 * @returns The array or object, or null when neither side is one.
 */
function pickedValueOf(
  node: t.ConditionalExpression,
  environment: Env,
  scope: Scope,
): object | null {
  // A test known at build time leaves one side.
  try {
    const test = testable(evalStatic(node.test, scope, 'boot'));
    if (!isBoot(test)) {
      return builtValueOf(
        test ? node.consequent : node.alternate,
        environment,
        scope,
      );
    }
  } catch (error) {
    rethrowFoldLimit(error);
  }

  const narrowing = narrowOn(node.test, environment);
  const [whenTrue, whenFalse] = (
    [
      [node.consequent, narrowing.whenTrue],
      [node.alternate, narrowing.whenFalse],
    ] as const
  ).map(([side, bindings]) =>
    builtValueOf(
      side,
      narrowed(environment, bindings),
      narrowedScope(scope, bindings),
    ),
  );
  if (!whenTrue && !whenFalse) return null;
  if (!whenTrue || !whenFalse) {
    const unknown = unknownPick(node, environment);
    if (unknown) throw pickError(unknown.message, node);
    throw pickError(
      'AOT: a choice by state between an object and something else is not supported',
      whenTrue ? node.alternate : node.consequent,
    );
  }

  // Every entry's ternary reads its two values by name, in one environment of their own.
  const constants = copyScope(environment.constants);
  const choiceEnvironment: Env = {...environment, constants};
  let entryCount = 0;
  const pick = (consequent: unknown, alternate: unknown): RuntimeLeaf => {
    const entry = entryCount++;
    const bind = (side: string, value: unknown, at: t.Node): t.Identifier => {
      const name = `${VALUE_NAME} ${entry} ${side}`;
      setBinding(constants, name, value);
      return {type: 'Identifier', name, loc: at.loc} as t.Identifier;
    };
    const written: WrittenValue = {
      node: {
        ...node,
        consequent: bind('true', consequent, node.consequent),
        alternate: bind('false', alternate, node.alternate),
      },
      environment: choiceEnvironment,
    };
    return new RuntimeLeaf(
      () => lowerLocal(written.node, written.environment),
      written,
    );
  };

  return mergeSides(whenTrue, whenFalse, '', node, pick) as object;
}

/**
 * Merges the two sides of a choice, entry by entry.
 *
 * @param whenTrue  The value when the test holds.
 * @param whenFalse  The value when it doesn't.
 * @param path  The path to the values, for errors.
 * @param node  The choice, for errors.
 * @param pick  Makes the choice between two values that differ.
 *
 * @returns The merged value; `whenTrue` itself when the two are the same throughout.
 */
function mergeSides(
  whenTrue: unknown,
  whenFalse: unknown,
  path: string,
  node: t.ConditionalExpression,
  pick: (consequent: unknown, alternate: unknown) => RuntimeLeaf,
): unknown {
  if (Object.is(whenTrue, whenFalse)) return whenTrue;
  if (!isContainer(whenTrue) && !isContainer(whenFalse)) {
    return pick(whenTrue, whenFalse);
  }
  if (
    !isContainer(whenTrue) ||
    !isContainer(whenFalse) ||
    Array.isArray(whenTrue) !== Array.isArray(whenFalse)
  ) {
    throw pickError(
      `AOT: a choice by state needs the same keys on both sides, but ${path ? `"${path}"` : 'the value'} is an ` +
        `${Array.isArray(whenTrue) || Array.isArray(whenFalse) ? 'array' : 'object'} on one side only`,
      node,
    );
  }

  const trueEntries = whenTrue as Record<string, unknown>;
  const falseEntries = whenFalse as Record<string, unknown>;
  const keys = Object.keys(trueEntries);
  const unmatched =
    keys.find(key => !Object.hasOwn(falseEntries, key)) ??
    Object.keys(falseEntries).find(key => !Object.hasOwn(trueEntries, key));
  if (unmatched !== undefined) {
    throw pickError(
      Array.isArray(whenTrue)
        ? `AOT: a choice by state between arrays needs the same length on both sides${path ? ` ("${path}")` : ''}`
        : `AOT: a choice by state needs the same keys on both sides, but only one has "${path ? `${path}.` : ''}${unmatched}"`,
      node,
    );
  }

  const merged: Record<string, unknown> = Array.isArray(whenTrue)
    ? ([] as unknown as Record<string, unknown>)
    : {};
  for (const key of keys) {
    setBinding(
      merged,
      key,
      mergeSides(
        trueEntries[key],
        falseEntries[key],
        path ? `${path}.${key}` : key,
        node,
        pick,
      ),
    );
  }
  return keys.every(key => Object.is(merged[key], trueEntries[key]))
    ? whenTrue
    : merged;
}

/**
 * Why a choice by state can't be lowered, when a side of it is a name the compiler has no value for: a module object
 * that doesn't fold, say.
 *
 * @param node  The expression.
 * @param environment  The expression environment.
 *
 * @returns The refusal, or null when the names on both sides have values.
 */
export function unknownPick(
  node: t.Node,
  environment: Env,
): RefusedValue | null {
  if (node.type !== 'ConditionalExpression') return null;
  for (const side of [node.consequent, node.alternate]) {
    if (side.type === 'ConditionalExpression') {
      const refused = unknownPick(side, environment);
      if (refused) return refused;
    }
    let root: t.Node = side;
    while (root.type === 'MemberExpression') root = root.object;
    if (root.type === 'Identifier' && !isKnownName(root.name, environment)) {
      return new RefusedValue(
        `AOT: "${root.name}" is not a constant the compiler can work out, so state can't pick it`,
        PICK_HINT,
      );
    }
  }
  return null;
}

/**
 * Whether a name is bound to anything a component can read.
 *
 * @param name  The name.
 * @param environment  The expression environment.
 *
 * @returns Whether it is.
 */
const isKnownName = (name: string, environment: Env): boolean =>
  name === 'undefined' ||
  name === 'Math' ||
  name === environment.event ||
  name === environment.gesture ||
  hasBinding(environment.constants, name) ||
  [
    environment.locals,
    environment.state,
    environment.refs,
    environment.animations,
    environment.callbacks,
    environment.helpers,
    environment.functions,
    environment.functionProps,
    environment.nativeModules,
  ].some(names => names?.has(name));

/**
 * The error for a choice that can't be split.
 *
 * @param message  The message.
 * @param node  Where it is.
 *
 * @returns The error.
 */
function pickError(message: string, node: t.Node): AotError {
  const error = aotError(message, PICK_HINT);
  error.aotLoc = node.loc?.start;
  return error;
}

/**
 * A scope's constants in a scope of their own, so binding in it leaves the first alone.
 *
 * @param scope  The scope.
 *
 * @returns The copy.
 */
function copyScope(scope: Scope): Scope {
  const copy: Scope = {};
  for (const name in scope) {
    setBinding(copy, name, scope[name]);
  }
  return copy;
}
