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

/**
 * @file compiler/async.mts
 * @brief Compiles `async` and `await` away where nothing waits, and refuses them where something would.
 *
 * A package can't keep a function alive across events, so an async function runs to its end as an ordinary call.
 * That is what it does in JS too when every call to it is awaited and nothing it reaches waits on a timer or a
 * native call. A call that JS would leave running beside the code after it is refused.
 */

import {traverse} from '@babel/core';
import {aotError, locateError} from './diagnostics.mts';
import type {AotError} from './diagnostics.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

type CallNode = t.CallExpression | t.OptionalCallExpression;

/**
 * How much of a function is still to run when a call to it returns in JS: nothing, what an `await` on the call
 * waits for, or work that even an `await` leaves behind.
 */
type Level = 0 | 1 | 2;

/** What a call calls. */
type Target =
  /** Functions of the app. `byName` when the receiver's class is not known, so any method of the name may be it. */
  | {kind: 'functions'; nodes: t.Function[]; byName?: boolean}
  /** A function held in a parameter, a local or a field. */
  | {kind: 'value'}
  /** A method the language gives, such as an array's. */
  | {kind: 'builtin'}
  /** Something from outside the app's own files. */
  | {kind: 'outside'};

/** Where a call's result goes. */
type Position = 'tail' | 'statement' | 'return' | 'value';

interface Call {
  path: NodePath<CallNode>;
  owner: t.Function | null;
  target: Target;
  awaited: boolean;
  position: Position;
}

interface FunctionRecord {
  isAsync: boolean;
  hasAwait: boolean;
  /** Whether it is stored or passed, so a call through a value may reach it. */
  isValue: boolean;
  /** Whether a call to it gives a Promise in JS: it is async, or returns a call that does. */
  givesPromise: boolean;
  level: Level;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** Calls that keep the function they are given and call it later with nothing after it. */
const ROOT_CALLS = new Set([
  'useEffect',
  'useLayoutEffect',
  'useCallback',
  'useNativeEvent',
  'setTimeout',
  'setInterval',
  'requestAnimationFrame',
]);

/** Methods of the language's own arrays that call the function they are given. */
const CALLING_METHODS = new Set([
  'forEach',
  'map',
  'flatMap',
  'filter',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'some',
  'every',
  'reduce',
  'reduceRight',
  'sort',
  'toSorted',
]);

const NO_WAIT_HINT =
  'a package cannot wait. An async function compiles when nothing it reaches waits, and then runs to its end as ' +
  'an ordinary call. For a delay, call setTimeout with what comes next.';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An error pinned to a node.
 *
 * @param message  What is refused.
 * @param hint  How to write it instead.
 * @param node  Where it is.
 *
 * @returns The error, for the caller to throw.
 */
function refusal(message: string, hint: string, node: t.Node): AotError {
  const error = aotError(message, hint);
  locateError(error, node.loc?.start);
  return error;
}

/**
 * A callee as the app wrote it, for a message.
 *
 * @param node  The callee.
 *
 * @returns Its text, or "this call" when it is not a plain name.
 */
function textOf(node: t.Node): string {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'ThisExpression') return 'this';
  if (node.type === 'PrivateName') return `#${node.id.name}`;
  if (
    (node.type === 'MemberExpression' ||
      node.type === 'OptionalMemberExpression') &&
    !node.computed
  ) {
    return `${textOf(node.object)}.${textOf(node.property)}`;
  }
  return 'this call';
}

/**
 * The name a member is read by.
 *
 * @param member  The member read.
 *
 * @returns The name, or null when it is computed.
 */
function memberName(
  member: t.MemberExpression | t.OptionalMemberExpression,
): string | null {
  if (member.computed) return null;
  if (member.property.type === 'Identifier') return member.property.name;
  if (member.property.type === 'PrivateName') return member.property.id.name;
  return null;
}

/**
 * The name a method or a property is declared by.
 *
 * @param key  Its key.
 *
 * @returns The name, or null when it has none known here.
 */
function keyName(key: t.Node): string | null {
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'PrivateName') return key.id.name;
  if (key.type === 'StringLiteral') return key.value;
  return null;
}

/**
 * Whether a call is one that keeps a function to call later, by the name it is called by.
 *
 * @param call  The call.
 *
 * @returns True when it is.
 */
const isRootCall = (call: t.Node | null | undefined): boolean =>
  (call?.type === 'CallExpression' ||
    call?.type === 'OptionalCallExpression') &&
  call.callee.type === 'Identifier' &&
  ROOT_CALLS.has(call.callee.name);

/**
 * Whether an expression in a JSX attribute is on an element the package gives, which calls a handler on its own.
 *
 * @param path  The attribute's expression container.
 *
 * @returns True when it is.
 */
function isHostAttribute(path: NodePath): boolean {
  const element = path.parentPath?.parentPath;
  if (!path.parentPath?.isJSXAttribute() || !element?.isJSXOpeningElement()) {
    return false;
  }
  const {name} = element.node;
  if (name.type !== 'JSXIdentifier') return false;
  const binding = element.scope.getBinding(name.name);
  return binding?.kind === 'module';
}

/**
 * Whether a function, or a name for one, sits where it is only ever called with nothing after it: a handler of an
 * element, or what an effect or a timer is given.
 *
 * @param path  The function or the name.
 *
 * @returns True when it does.
 */
function isRootUse(path: NodePath): boolean {
  const {parentPath} = path;
  if (!parentPath) return false;
  if (parentPath.isJSXExpressionContainer()) return isHostAttribute(parentPath);
  return isRootCall(parentPath.node) && path.key !== 'callee';
}

/**
 * The function a declared name stands for.
 *
 * @param declaration  Where the name is declared.
 *
 * @returns The function, or null when the name holds something else.
 */
function functionOfDeclaration(declaration: t.Node): t.Function | null {
  if (declaration.type === 'FunctionDeclaration') return declaration;
  if (declaration.type !== 'VariableDeclarator' || !declaration.init) {
    return null;
  }
  let {init} = declaration;
  // useCallback gives back the function it is passed.
  if (
    init.type === 'CallExpression' &&
    init.callee.type === 'Identifier' &&
    init.callee.name === 'useCallback' &&
    init.arguments.length > 0
  ) {
    init = init.arguments[0] as t.Expression;
  }
  return init.type === 'ArrowFunctionExpression' ||
    init.type === 'FunctionExpression'
    ? init
    : null;
}

/**
 * Where a call's result goes, read from what is around it.
 *
 * @param path  The call, or the `await` on it.
 *
 * @returns The position.
 */
function positionOf(path: NodePath): Position {
  let current = path;
  // The last part of a `&&`, a `?:` or a comma list is where the whole of it is.
  for (;;) {
    const parent = current.parentPath;
    if (!parent) return 'value';
    const isLast =
      (parent.isLogicalExpression() && current.key === 'right') ||
      (parent.isConditionalExpression() && current.key !== 'test') ||
      (parent.isSequenceExpression() &&
        current.key === parent.node.expressions.length - 1) ||
      (parent.isUnaryExpression({operator: 'void'}) &&
        parent.parentPath.isExpressionStatement()) ||
      parent.isParenthesizedExpression();
    if (!isLast) break;
    current = parent;
  }
  const parent = current.parentPath!;
  if (parent.isReturnStatement()) return 'return';
  if (parent.isArrowFunctionExpression() && current.key === 'body') {
    return 'return';
  }
  if (!parent.isExpressionStatement()) return 'value';

  // A statement is the last thing its function does when nothing follows it or any block it ends.
  let statement: NodePath = parent;
  for (;;) {
    const holder = statement.parentPath!;
    if (holder.isBlockStatement()) {
      const {body} = holder.node;
      if (body[body.length - 1] !== statement.node) return 'statement';
      if (holder.parentPath.isFunction()) return 'tail';
      statement = holder;
      continue;
    }
    if (holder.isIfStatement() && statement.key !== 'test') {
      statement = holder;
      continue;
    }
    return 'statement';
  }
}

/** Finds what each call in the app calls. */
class Calls {
  /** Every method and function-valued property of the app, by name. */
  private readonly members = new Map<string, t.Function[]>();
  /** The names of class fields, which can hold a stored callback. */
  private readonly fields = new Set<string>();
  private readonly classes = new Map<string, t.Class>();

  /**
   * @param ast  The parsed app.
   */
  constructor(ast: t.File) {
    const add = (name: string | null, node: t.Function) => {
      if (name === null) return;
      this.members.set(name, [...(this.members.get(name) ?? []), node]);
    };
    traverse(ast, {
      Class: path => {
        if (path.node.id) this.classes.set(path.node.id.name, path.node);
      },
      'ClassMethod|ClassPrivateMethod|ObjectMethod': path => {
        const node = path.node as
          t.ClassMethod | t.ClassPrivateMethod | t.ObjectMethod;
        if (node.kind === 'method') add(keyName(node.key), node);
      },
      'ClassProperty|ClassPrivateProperty|ObjectProperty': path => {
        const node = path.node as
          t.ClassProperty | t.ClassPrivateProperty | t.ObjectProperty;
        const {value} = node;
        const name = keyName(node.key);
        if (
          value?.type === 'ArrowFunctionExpression' ||
          value?.type === 'FunctionExpression'
        ) {
          add(name, value);
        } else if (name !== null && node.type !== 'ObjectProperty') {
          this.fields.add(name);
        }
      },
    });
  }

  /**
   * The methods of one name a class and the classes it extends declare.
   *
   * @param classNode  The class.
   * @param name  The method's name.
   *
   * @returns The methods; none when the name is not one of the chain's methods.
   */
  private methodsOf(classNode: t.Class, name: string): t.Function[] {
    const found: t.Function[] = [];
    const seen = new Set<t.Class>();
    let current: t.Class | undefined = classNode;
    while (current && !seen.has(current)) {
      seen.add(current);
      for (const member of current.body.body) {
        if (
          (member.type === 'ClassMethod' ||
            member.type === 'ClassPrivateMethod') &&
          member.kind === 'method' &&
          keyName(member.key) === name
        ) {
          found.push(member);
        }
        if (
          (member.type === 'ClassProperty' ||
            member.type === 'ClassPrivateProperty') &&
          keyName(member.key) === name &&
          (member.value?.type === 'ArrowFunctionExpression' ||
            member.value?.type === 'FunctionExpression')
        ) {
          found.push(member.value);
        }
      }
      const parent: t.Node | null | undefined = current.superClass;
      current =
        parent?.type === 'Identifier'
          ? this.classes.get(parent.name)
          : undefined;
    }
    return found;
  }

  /**
   * The methods of one name `this` can reach in a class: its own, those it inherits, and those of the classes that
   * extend it.
   *
   * @param classNode  The class `this` is written in.
   * @param name  The method's name.
   *
   * @returns The methods.
   */
  private methodsAround(classNode: t.Class, name: string): t.Function[] {
    const found = new Set(this.methodsOf(classNode, name));
    for (const other of this.classes.values()) {
      const seen = new Set<t.Class>();
      let current: t.Class | undefined = other;
      while (current && !seen.has(current) && current !== classNode) {
        seen.add(current);
        const parent: t.Node | null | undefined = current.superClass;
        current =
          parent?.type === 'Identifier'
            ? this.classes.get(parent.name)
            : undefined;
      }
      if (current !== classNode || other === classNode) continue;
      for (const method of this.methodsOf(other, name)) found.add(method);
    }
    return [...found];
  }

  /**
   * What a call calls.
   *
   * @param path  The call.
   *
   * @returns Its target.
   */
  targetOf(path: NodePath<CallNode>): Target {
    let callee = path.get('callee') as NodePath;
    while (
      callee.isParenthesizedExpression() ||
      callee.isTSNonNullExpression()
    ) {
      callee = callee.get('expression') as NodePath;
    }
    if (callee.isFunction()) return {kind: 'functions', nodes: [callee.node]};

    if (callee.isIdentifier()) {
      const binding = callee.scope.getBinding(callee.node.name);
      if (!binding || binding.kind === 'module') return {kind: 'outside'};
      const declaration = binding.path.node;
      const declared = binding.constant
        ? functionOfDeclaration(declaration)
        : null;
      if (declared) return {kind: 'functions', nodes: [declared]};
      // What a hook gives, such as a state setter, is not a function of the app's.
      const isFromHook =
        declaration.type === 'VariableDeclarator' &&
        declaration.init?.type === 'CallExpression' &&
        declaration.init.callee.type === 'Identifier' &&
        /^use[A-Z]/.test(declaration.init.callee.name);
      return isFromHook ? {kind: 'outside'} : {kind: 'value'};
    }

    if (!callee.isMemberExpression() && !callee.isOptionalMemberExpression()) {
      return {kind: 'value'};
    }
    const name = memberName(callee.node);
    let root: t.Node = callee.node.object;
    let depth = 1;
    while (
      root.type === 'MemberExpression' ||
      root.type === 'OptionalMemberExpression'
    ) {
      root = root.object;
      depth += 1;
    }
    // `this.next()` is a method of the class it is written in, or of one that extends it.
    if (root.type === 'ThisExpression' && depth === 1 && name !== null) {
      const owner = callee.findParent(parent => parent.isClass());
      const methods = owner
        ? this.methodsAround(owner.node as t.Class, name)
        : [];
      if (methods.length > 0) return {kind: 'functions', nodes: methods};
    }
    if (root.type === 'Identifier') {
      const binding = callee.scope.getBinding(root.name);
      if (!binding || binding.kind === 'module') return {kind: 'outside'};
      // `const bus = new Bus()` names the class whose method this is.
      const declaration = binding.path.node;
      const made =
        depth === 1 &&
        binding.constant &&
        declaration.type === 'VariableDeclarator' &&
        declaration.init?.type === 'NewExpression' &&
        declaration.init.callee.type === 'Identifier'
          ? this.classes.get(declaration.init.callee.name)
          : undefined;
      if (made && name !== null) {
        const methods = this.methodsOf(made, name);
        if (methods.length > 0) return {kind: 'functions', nodes: methods};
      }
    }
    if (name === null) return {kind: 'value'};
    const named = this.members.get(name);
    if (named) return {kind: 'functions', nodes: named, byName: true};
    return this.fields.has(name) ? {kind: 'value'} : {kind: 'builtin'};
  }
}

/**
 * Compiles the app's `async` functions and `await`s away, in place: each function loses its `async` and each `await`
 * becomes the call it is on.
 *
 * @param ast  The parsed app, with its other files merged in.
 *
 * @throws An AotError for an `await` that would wait, a Promise, or a call JS would leave running beside the code
 *   after it.
 */
export function lowerAsync(ast: t.File): void {
  traverse.cache.clear();
  const calls = new Calls(ast);
  const records = new Map<t.Function, FunctionRecord>();
  const found: Call[] = [];
  const awaits: NodePath<t.AwaitExpression>[] = [];
  /** A function passed to a method the language gives, with the call it is passed to. */
  const passed: {call: NodePath<CallNode>; node: t.Function}[] = [];

  const recordOf = (node: t.Function): FunctionRecord => {
    const known = records.get(node);
    if (known) return known;
    const record: FunctionRecord = {
      isAsync: node.async === true,
      hasAwait: false,
      isValue: false,
      givesPromise: node.async === true,
      level: 0,
    };
    records.set(node, record);
    return record;
  };
  const ownerOf = (path: NodePath): t.Function | null =>
    path.getFunctionParent()?.node ?? null;

  traverse(ast, {
    Function(path) {
      const record = recordOf(path.node);
      if (
        path.isFunctionDeclaration() ||
        path.isMethod() ||
        path.isClassPrivateMethod()
      ) {
        return;
      }
      const parent = path.parentPath;
      const isNamed =
        parent.isVariableDeclarator() ||
        parent.isClassProperty() ||
        parent.isClassPrivateProperty() ||
        (parent.isCallExpression() &&
          parent.node.callee.type === 'Identifier' &&
          parent.node.callee.name === 'useCallback' &&
          parent.parentPath.isVariableDeclarator());
      const isCalled =
        (parent.isCallExpression() || parent.isOptionalCallExpression()) &&
        path.key === 'callee';
      if (!isNamed && !isCalled && !isRootUse(path)) record.isValue = true;
    },

    // A function's name used anywhere but a call to it, or a handler slot, stores or passes the function.
    Identifier(path) {
      if (!path.isReferencedIdentifier()) return;
      const binding = path.scope.getBinding(path.node.name);
      if (!binding || binding.kind === 'module') {
        if (!binding && path.node.name === 'Promise') {
          throw refusal(
            path.findParent(parent => parent.isAwaitExpression())
              ? 'AOT: await on a Promise would wait'
              : 'AOT: a Promise is used, and a package cannot wait for one',
            NO_WAIT_HINT,
            path.node,
          );
        }
        return;
      }
      const declared = functionOfDeclaration(binding.path.node);
      if (!declared) return;
      const isCalled =
        (path.parentPath.isCallExpression() ||
          path.parentPath.isOptionalCallExpression()) &&
        path.key === 'callee';
      if (!isCalled && !isRootUse(path)) recordOf(declared).isValue = true;
    },

    AwaitExpression(path) {
      const owner = ownerOf(path);
      if (!owner) {
        throw refusal('AOT: await outside a function', NO_WAIT_HINT, path.node);
      }
      recordOf(owner).hasAwait = true;
      awaits.push(path);
    },

    'CallExpression|OptionalCallExpression'(path: NodePath) {
      const call = path as NodePath<CallNode>;
      let outer: NodePath = call;
      while (outer.parentPath?.isParenthesizedExpression()) {
        outer = outer.parentPath;
      }
      const awaited = outer.parentPath?.isAwaitExpression() ?? false;
      const target = calls.targetOf(call);
      found.push({
        path: call,
        owner: ownerOf(call),
        target,
        awaited,
        position: positionOf(awaited ? outer.parentPath! : outer),
      });
      // A method found by name alone may still be an array's own.
      const {callee} = call.node;
      const mayBeBuiltin =
        target.kind === 'builtin' ||
        (target.kind === 'functions' &&
          target.byName === true &&
          (callee.type === 'MemberExpression' ||
            callee.type === 'OptionalMemberExpression') &&
          CALLING_METHODS.has(memberName(callee) ?? ''));
      if (!mayBeBuiltin) return;
      for (const argument of call.get('arguments')) {
        if (argument.isFunction()) {
          passed.push({call, node: argument.node});
        } else if (argument.isIdentifier()) {
          const binding = argument.scope.getBinding(argument.node.name);
          const declared = binding
            ? functionOfDeclaration(binding.path.node)
            : null;
          if (declared) passed.push({call, node: declared});
        }
      }
    },
  });

  // An await must be on a call into the app's own code, where nothing can wait.
  for (const path of awaits) {
    let argument = path.get('argument') as NodePath;
    while (argument.isParenthesizedExpression()) {
      argument = argument.get('expression') as NodePath;
    }
    const call = found.find(each => each.path.node === argument.node);
    if (!call) {
      throw refusal(
        "AOT: await on something that is not a call to one of the app's functions",
        NO_WAIT_HINT,
        path.node,
      );
    }
    if (call.target.kind === 'outside' || call.target.kind === 'builtin') {
      throw refusal(
        `AOT: await on "${textOf(call.path.node.callee)}" would wait`,
        `"${textOf(call.path.node.callee)}" is not one of the app's functions, and ${NO_WAIT_HINT}`,
        path.node,
      );
    }
  }

  // Work out how much each function leaves to run, until nothing changes.
  const levelOf = (target: Target): Level => {
    if (target.kind === 'functions') {
      return Math.max(
        0,
        ...target.nodes.map(node => recordOf(node).level),
      ) as Level;
    }
    if (target.kind !== 'value') return 0;
    let level: Level = 0;
    for (const record of records.values()) {
      if (record.isValue && record.level > level) level = record.level;
    }
    return level;
  };
  const isLast = (call: Call): boolean =>
    call.position === 'tail' || call.position === 'return';
  for (const record of records.values()) {
    if (record.hasAwait) record.level = 1;
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const call of found) {
      if (!call.owner) continue;
      const level = levelOf(call.target);
      if (level === 0 || !isLast(call)) continue;
      // A call that is returned is finished when its caller is; one left as a statement is not.
      const passedOn: Level =
        level === 2 || (!call.awaited && call.position === 'tail') ? 2 : 1;
      const record = recordOf(call.owner);
      if (passedOn > record.level) {
        record.level = passedOn;
        changed = true;
      }
    }
  }

  // A function that returns an async call's result gives a Promise too.
  for (let changed = true; changed;) {
    changed = false;
    for (const call of found) {
      if (!call.owner || call.awaited || call.position !== 'return') continue;
      const record = recordOf(call.owner);
      if (
        !record.givesPromise &&
        call.target.kind === 'functions' &&
        call.target.nodes.some(node => recordOf(node).givesPromise)
      ) {
        record.givesPromise = true;
        changed = true;
      }
    }
  }

  for (const call of found) {
    const {callee} = call.path.node;
    const text = textOf(callee);
    const {target} = call;
    if (
      !call.awaited &&
      call.position === 'value' &&
      target.kind === 'functions' &&
      target.nodes.some(node => recordOf(node).givesPromise)
    ) {
      const what = target.nodes.every(node => recordOf(node).isAsync)
        ? 'is async'
        : target.nodes.every(node => recordOf(node).givesPromise)
          ? 'returns an async call'
          : 'can be an async method';
      throw refusal(
        `AOT: "${text}" ${what}, and its result is used without await`,
        `without await the result is a Promise, which a package does not have. Write \`await ${text}(…)\`.`,
        call.path.node,
      );
    }
    const level = levelOf(target);
    if (level === 0 || isLast(call)) continue;
    if (level === 2) {
      throw refusal(
        `AOT: "${text}" starts async work it does not wait for, and more follows this call`,
        'what follows would run before that work finishes, and a package runs each call to its end. Await ' +
          `every async call inside "${text}", or make this call the last thing its function does.`,
        call.path.node,
      );
    }
    if (!call.awaited) {
      throw refusal(
        target.kind === 'value'
          ? `AOT: "${text}" can call an async function that awaits, and is not awaited`
          : `AOT: "${text}" is async and is not awaited`,
        'what follows would run before it finishes, and a package runs each call to its end. Write ' +
          `\`await ${text}(…)\`, or make the call the last thing its function does.`,
        call.path.node,
      );
    }
  }
  for (const {call, node} of passed) {
    const {callee} = call.node;
    const text =
      (callee.type === 'MemberExpression' ||
      callee.type === 'OptionalMemberExpression'
        ? memberName(callee)
        : null) ?? textOf(callee);
    // A method that only keeps the function, such as push, calls nothing.
    if (!CALLING_METHODS.has(text)) continue;
    const record = recordOf(node);
    if (record.level > 0) {
      throw refusal(
        `AOT: a function that awaits is passed to "${text}"`,
        `"${text}" does not wait for it, so its calls would run side by side. Write a \`for…of\` loop that ` +
          'awaits each call.',
        node,
      );
    }
    // Only forEach ignores what the function gives back.
    if (record.givesPromise && text !== 'forEach') {
      throw refusal(
        `AOT: an async function is passed to "${text}"`,
        `"${text}" reads what the function gives back, and an async function gives a Promise. Write a plain ` +
          'function.',
        node,
      );
    }
  }

  for (const path of awaits) path.replaceWith(path.node.argument);
  // `void save()` marks a call as not awaited on purpose; as a statement it is the call alone.
  for (const call of found) {
    const parent = call.path.parentPath;
    if (
      parent.isUnaryExpression({operator: 'void'}) &&
      parent.parentPath.isExpressionStatement()
    ) {
      parent.replaceWith(call.path.node);
    }
  }
  for (const node of records.keys()) node.async = false;
  traverse.cache.clear();
}
