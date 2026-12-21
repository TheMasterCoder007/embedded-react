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

// What the app changes in a constant object or array after it is declared, in code that runs as the app loads or as
// a component renders. A package takes a constant as it is written where it is declared, so such a change to a
// constant the app's components read is refused, not dropped. A change in a handler or an effect is refused where the
// handler is lowered, and module code may still fill an object no component reads.

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {traverse} from '@babel/core';
import {LIST_CHANGES} from './classes.mts';
import {aotError, locateError} from './diagnostics.mts';
import {bare, isMember, memberName} from './held-values.mts';
import type {NodePath, Visitor} from '@babel/core';
import type * as t from '@babel/types';

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** What a scope knows of a name. */
type Binding = NonNullable<ReturnType<NodePath['scope']['getBinding']>>;

type CallPath = NodePath<t.CallExpression | t.OptionalCallExpression>;

/** A constant: the name it is declared with. */
interface Constant {
  name: string;
  binding: Binding;
  /** The object or array written out that an expression gives, where it is known. */
  value?: NodePath;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The array methods that call the function they are given as they run, with where it takes the array's items. */
const ITEM_PARAMETERS = new Map<string, number[]>([
  ['forEach', [0]],
  ['map', [0]],
  ['flatMap', [0]],
  ['filter', [0]],
  ['find', [0]],
  ['findLast', [0]],
  ['findIndex', [0]],
  ['findLastIndex', [0]],
  ['some', [0]],
  ['every', [0]],
  ['reduce', [1]],
  ['reduceRight', [1]],
  ['sort', [0, 1]],
  ['toSorted', [0, 1]],
]);

/** The hooks that call the function they are given as the component renders. */
const RENDER_HOOKS = new Set(['useMemo', 'useState']);

/** The calls that give back the object they are given, or one made from it as it is written. */
const KEEPING_CALLS = new Set(['StyleSheet.create', 'Object.freeze']);

/** A component's name, or a hook's. */
const RENDERED_NAME = /^(?:[A-Z]|use[A-Z])/;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/** A path without the parentheses, casts and `!` around its expression. */
function barePath(path: NodePath): NodePath {
  let inner = path;
  while (inner.node && bare(inner.node) !== inner.node) {
    inner = inner.get('expression') as NodePath;
  }
  return inner;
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

/** A callee as the app writes it where it is two names, `Object.assign`, or null. */
function calleeName(callee: t.Node): string | null {
  const inner = bare(callee);
  if (!isMember(inner)) return null;
  const object = bare(inner.object);
  const name = memberName(inner);
  return object.type === 'Identifier' && name !== null
    ? `${object.name}.${name}`
    : null;
}

/** The name a call is made by: `useMemo` in `React.useMemo(…)`. */
function calledName(callee: t.Node): string | null {
  const inner = bare(callee);
  if (isMember(inner)) return memberName(inner);
  return inner.type === 'Identifier' ? inner.name : null;
}

/** The function a path is, under the parentheses and casts around it, or null. */
function functionAt(path: NodePath | undefined): NodePath<t.Function> | null {
  if (!path?.node) return null;
  const inner = barePath(path);
  return inner.isFunction() ? inner : null;
}

/** The members a write's target sets: itself, or each one a pattern names. */
function targetsOf(path: NodePath): NodePath[] {
  const target = barePath(path);
  if (target.isArrayPattern()) {
    return target
      .get('elements')
      .flatMap(element => (element.node ? targetsOf(element as NodePath) : []));
  }
  if (target.isObjectPattern()) {
    return target
      .get('properties')
      .flatMap(property =>
        targetsOf(
          property.isObjectProperty()
            ? (property.get('value') as NodePath)
            : property,
        ),
      );
  }
  if (target.isRestElement()) return targetsOf(target.get('argument'));
  if (target.isAssignmentPattern()) return targetsOf(target.get('left'));
  return [target];
}

/** The declaration a module-level statement makes, under its `export`. */
function declarationOf(statement: NodePath): NodePath {
  return statement.isExportNamedDeclaration() ||
    statement.isExportDefaultDeclaration()
    ? (statement.get('declaration') as NodePath)
    : statement;
}

/** The functions a module declares that run as the app renders: its components and hooks. */
function renderedBy(program: NodePath<t.Program>): NodePath<t.Function>[] {
  // `export default memo(() => …)`, and `const Row = memo(forwardRef(() => …))`.
  const wrapped = (value: NodePath): NodePath<t.Function>[] => {
    const direct = functionAt(value);
    if (direct) return [direct];
    const inner = barePath(value);
    return inner.isCallExpression()
      ? inner.get('arguments').flatMap(argument => wrapped(argument))
      : [];
  };
  return program.get('body').flatMap(statement => {
    const declaration = declarationOf(statement);
    if (!declaration.node) return [];
    if (declaration.isFunctionDeclaration()) {
      const name = declaration.node.id?.name;
      return name === undefined || RENDERED_NAME.test(name)
        ? [declaration]
        : [];
    }
    if (declaration.isVariableDeclaration()) {
      return declaration.get('declarations').flatMap(declarator => {
        const {id} = declarator.node;
        return id.type === 'Identifier' && RENDERED_NAME.test(id.name)
          ? wrapped(declarator.get('init') as NodePath)
          : [];
      });
    }
    return statement.isExportDefaultDeclaration() ? wrapped(declaration) : [];
  });
}

/**
 * The module-level names the app's components read: each one a component or a hook names, in its body or in a handler
 * written there, and each one the declaration of such a name reads in turn.
 *
 * @param program  The module.
 *
 * @returns What a scope knows of each name.
 */
function readBindings(program: NodePath<t.Program>): Set<Binding> {
  const rendered = new Set<t.Node>(renderedBy(program).map(each => each.node));
  const read = new Set<Binding>();
  /** The names each name's declaration reads. */
  const readBy = new Map<Binding, Binding[]>();

  for (const binding of Object.values(program.scope.bindings)) {
    for (const reference of binding.referencePaths) {
      if (reference.findParent(parent => rendered.has(parent.node))) {
        read.add(binding);
        continue;
      }
      // Outside a component, the module's function or variable whose declaration reads it.
      const top = reference.findParent(parent =>
        Boolean(parent.parentPath?.isProgram()),
      );
      const declaration = top && declarationOf(top);
      const declared = declaration?.isFunctionDeclaration()
        ? declaration
        : reference.findParent(
            parent =>
              parent.isVariableDeclarator() &&
              parent.parentPath === declaration,
          );
      if (!declared) continue;
      for (const name of Object.keys(declared.getBindingIdentifiers())) {
        const owner = program.scope.getOwnBinding(name);
        if (owner) readBy.set(owner, [...(readBy.get(owner) ?? []), binding]);
      }
    }
  }
  for (const each of read) {
    for (const inner of readBy.get(each) ?? []) read.add(inner);
  }
  return read;
}

/**
 * The module-level names the app's components read, for a pass that runs once some are compiled away.
 *
 * @param ast  The parsed app.
 *
 * @returns The names.
 */
export function namesComponentsRead(ast: t.File): Set<string> {
  const names = new Set<string>();
  traverse.cache.clear();
  try {
    traverse(ast, {
      Program(program) {
        for (const binding of readBindings(program)) {
          names.add(binding.identifier.name);
        }
        program.stop();
      },
    });
  } finally {
    traverse.cache.clear();
  }
  return names;
}

/**
 * Refuses a change to the contents of a constant object or array that the app makes as it loads or as a component
 * renders: an assignment to a member, `++` or `--`, `delete`, `Object.assign` or an array method that changes the
 * array, on the constant or on another name for it, in module code, in a component's or a hook's body, or in a
 * function either calls. A module-level constant counts when a component reads it, and a local one when a component
 * or what it calls declares it.
 *
 * @param ast  The parsed app, its class instances and module state already compiled away.
 * @param readNames  The module-level names the components read, found before any was compiled away.
 *
 * @throws An AotError at the first such change.
 */
export function refuseConstantChanges(
  ast: t.File,
  readNames: ReadonlySet<string>,
): void {
  /** The constant each parameter holds in the call being followed. */
  const given = new Map<Binding, Constant>();
  /** The functions module code or a component puts in a constant after it is declared, by the member's name. */
  const put = new Map<Binding, Map<string, NodePath<t.Function>>>();
  /** The module-level names the components read. */
  let read: ReadonlySet<Binding> = new Set();
  /** Whether the code being read runs as a component renders. */
  let isRendering = false;
  /** Each function followed, with the constants its parameters had. */
  const followed = new Map<t.Node, Set<string>>();
  /** The names being worked out, so one declared from itself ends. */
  const resolving = new Set<Binding>();

  /** The constant an expression is, or is part of, by the name it is declared with, or null. */
  const constantOf = (path: NodePath | undefined): Constant | null => {
    if (!path?.node) return null;
    const inner = barePath(path);
    if (inner.isMemberExpression() || inner.isOptionalMemberExpression()) {
      const object = constantOf(inner.get('object') as NodePath);
      return object && memberOf(object, memberName(inner.node));
    }
    if (!inner.isIdentifier()) return null;
    const binding = inner.scope.getBinding(inner.node.name);
    if (!binding) return null;
    const known = given.get(binding);
    if (known !== undefined) return known;
    const declarator = binding.path;
    // A name that is set again holds state, or what the last write gave it.
    if (!declarator.isVariableDeclarator() || binding.constantViolations.length)
      return null;
    if (resolving.has(binding)) return null;
    resolving.add(binding);
    try {
      const loop = declarator.parentPath.parentPath;
      if (loop?.isForOfStatement() && loop.node.left === declarator.parent) {
        const list = constantOf(loop.get('right'));
        return list && itemOf(list);
      }
      return valueConstant(declarator.get('init') as NodePath, binding);
    } finally {
      resolving.delete(binding);
    }
  };

  /** What a constant written out has under a name: the value, or the method. */
  const writtenMember = (
    {value}: Constant,
    name: string | null,
  ): NodePath | undefined => {
    if (name === null || !value) return undefined;
    let written: NodePath | undefined;
    if (value.isArrayExpression()) {
      const elements = value.get('elements');
      const spread = elements.findIndex(each => each.isSpreadElement());
      const place = Number(name);
      if (Number.isInteger(place) && (spread < 0 || place < spread)) {
        written = elements[place] as NodePath | undefined;
      }
    } else if (value.isObjectExpression()) {
      // The last property of the name is the one the object keeps.
      for (const property of value.get('properties')) {
        if (!property.isObjectProperty() && !property.isObjectMethod()) {
          continue;
        }
        const {key, computed} = property.node;
        const keyName =
          key.type === 'StringLiteral' || key.type === 'NumericLiteral'
            ? String(key.value)
            : !computed && key.type === 'Identifier'
              ? key.name
              : null;
        if (keyName !== name) continue;
        written = property.isObjectProperty()
          ? (property.get('value') as NodePath)
          : property;
      }
    }
    return written;
  };

  /** Whether a change to a constant would be lost: a component reads it, or declares it. */
  const isShown = ({name, binding}: Constant): boolean =>
    binding.scope.path.isProgram()
      ? read.has(binding) || readNames.has(name)
      : isRendering;

  /** An item of a constant array: a part of it, or another constant an item is written as, one the app shows first. */
  const itemOf = (list: Constant): Constant => {
    const part: Constant = {name: list.name, binding: list.binding};
    if (!list.value?.isArrayExpression()) return part;
    const items = list.value
      .get('elements')
      .map((_, place) => memberOf(list, String(place)));
    return items.find(isShown) ?? items[0] ?? part;
  };

  /** A member of a constant: a part of it, or another constant the member is written as. */
  const memberOf = (object: Constant, name: string | null): Constant => {
    const part: Constant = {name: object.name, binding: object.binding};
    const written = writtenMember(object, name);
    if (!written?.node) return part;
    const inner = barePath(written);
    if (inner.isObjectExpression() || inner.isArrayExpression()) {
      return {...part, value: inner};
    }
    return constantOf(inner) ?? part;
  };

  /** The constant a name declared with a value holds: its own, or the one the value is part of. */
  const valueConstant = (path: NodePath, binding: Binding): Constant | null => {
    if (!path.node) return null;
    const value = barePath(path);
    const own: Constant = {name: binding.identifier.name, binding};
    if (value.isObjectExpression() || value.isArrayExpression()) {
      return {...own, value};
    }
    if (value.isCallExpression()) {
      if (!KEEPING_CALLS.has(calleeName(value.node.callee) ?? '')) return null;
      const [kept] = value.get('arguments');
      return {...own, value: kept?.node ? barePath(kept) : undefined};
    }
    if (value.isConditionalExpression()) {
      return (
        valueConstant(value.get('consequent'), binding) ??
        valueConstant(value.get('alternate'), binding)
      );
    }
    if (value.isLogicalExpression()) {
      return (
        valueConstant(value.get('left'), binding) ??
        valueConstant(value.get('right'), binding)
      );
    }
    return constantOf(value);
  };

  /** Refuses a change to a constant whose contents the app shows, and so would lose. */
  const refuse = (written: string, constant: Constant, at: NodePath): void => {
    const {name} = constant;
    if (!isShown(constant)) return;
    const error = aotError(
      `AOT: "${written}" changes the constant "${name}" after it is declared`,
      'a package takes a constant as it is written where it is declared, so the change would be lost. ' +
        `Put the value where "${name}" is declared, or keep a value that changes in state.`,
    );
    locateError(error, at.node.loc?.start);
    throw error;
  };

  /** Refuses a write to a member of a constant. */
  const checkWrite = (target: NodePath, at: NodePath): void => {
    for (const each of targetsOf(target)) {
      if (!each.isMemberExpression() && !each.isOptionalMemberExpression()) {
        continue;
      }
      const constant = constantOf(each.get('object') as NodePath);
      if (constant) refuse(writtenAs(each.node), constant, at);
    }
  };

  /** Keeps the function an assignment puts in a constant no component reads, for the calls made through it. */
  const keepPut = (path: NodePath<t.AssignmentExpression>): void => {
    const target = barePath(path.get('left'));
    const value = functionAt(path.get('right'));
    if (!value || path.node.operator !== '=') return;
    if (!target.isMemberExpression() && !target.isOptionalMemberExpression()) {
      return;
    }
    const constant = constantOf(target.get('object') as NodePath);
    const name = memberName(target.node);
    if (!constant || name === null) return;
    const members = put.get(constant.binding) ?? new Map();
    put.set(constant.binding, members);
    members.set(name, value);
  };

  /** What a scope knows of each name a parameter binds. */
  const boundBy = (parameter: NodePath | undefined): Binding[] =>
    parameter?.node
      ? Object.values(parameter.getBindingIdentifiers()).flatMap(
          identifier => parameter.scope.getBinding(identifier.name) ?? [],
        )
      : [];

  /** Gives the names a parameter binds a constant to hold, or none. */
  const giveParameter = (
    parameter: NodePath | undefined,
    constant: Constant | null,
  ): void => {
    for (const binding of boundBy(parameter)) {
      if (constant) given.set(binding, constant);
      else given.delete(binding);
    }
  };

  /** Whether a function runs where it is written: one called at once, or given to a call that runs it. */
  const runsInPlace = (path: NodePath<t.Function>): boolean => {
    let inner: NodePath = path;
    while (inner.parentPath && bare(inner.parent) !== inner.parent) {
      inner = inner.parentPath;
    }
    const call = inner.parentPath;
    if (!call?.isCallExpression() && !call?.isOptionalCallExpression()) {
      return false;
    }
    if (call.node.callee === inner.node) return true;
    const name = calledName(call.node.callee) ?? '';
    return (
      RENDER_HOOKS.has(name) ||
      (ITEM_PARAMETERS.has(name) && isMember(bare(call.node.callee)))
    );
  };

  /** The function of the app an expression names: one a name is declared as, or one a constant holds under a name. */
  const functionOf = (path: NodePath): NodePath<t.Function> | null => {
    const callee = barePath(path);
    if (callee.isMemberExpression() || callee.isOptionalMemberExpression()) {
      const object = constantOf(callee.get('object') as NodePath);
      const name = memberName(callee.node);
      if (!object || name === null) return null;
      return (
        put.get(object.binding)?.get(name) ??
        functionAt(writtenMember(object, name))
      );
    }
    if (!callee.isIdentifier()) return null;
    const binding = callee.scope.getBinding(callee.node.name);
    if (!binding || binding.constantViolations.length) return null;
    const declared = binding.path;
    if (declared.isFunctionDeclaration()) return declared;
    return declared.isVariableDeclarator()
      ? functionAt(declared.get('init') as NodePath)
      : null;
  };

  /** Reads a function that is called, its parameters holding the constants the call gives them, by their place. */
  const follow = (
    called: NodePath<t.Function>,
    constants: (Constant | null | undefined)[],
  ): void => {
    const parameters = called.get('params');
    const key = [
      isRendering,
      ...Array.from(constants, each => each?.name),
    ].join('\n');
    const seen = followed.get(called.node) ?? new Set();
    followed.set(called.node, seen);
    if (seen.has(key)) return;
    seen.add(key);

    // Another call may be in the middle of the same function, so what its parameters held is put back.
    const before = parameters.flatMap(parameter =>
      boundBy(parameter).map(binding => [binding, given.get(binding)] as const),
    );
    parameters.forEach((parameter, place) =>
      giveParameter(parameter, constants[place] ?? null),
    );
    try {
      called.traverse(visitor);
    } finally {
      for (const [binding, constant] of before) {
        if (constant) given.set(binding, constant);
        else given.delete(binding);
      }
    }
  };

  /** Refuses a call that changes a constant, and reads the functions it runs. */
  const checkCall = (call: CallPath): void => {
    const callee = bare(call.node.callee);
    const [first] = call.get('arguments');
    if (calleeName(callee) === 'Object.assign') {
      const constant = constantOf(first);
      if (constant && first?.node) {
        refuse(`Object.assign(${writtenAs(first.node)}, …)`, constant, call);
      }
      return;
    }
    const calleePath = barePath(call.get('callee') as NodePath);
    const method = isMember(callee) ? (memberName(callee) ?? '') : null;
    if (method !== null) {
      const constant = constantOf(calleePath.get('object') as NodePath);
      if (constant && LIST_CHANGES.has(method)) {
        refuse(`${writtenAs(callee)}(…)`, constant, call);
      }
      // A function an array method calls takes the array's items: one written in place is read where it is, and
      // one passed by its name is followed.
      const places = ITEM_PARAMETERS.get(method);
      const written = functionAt(first);
      const named = places && first?.node && !written && functionOf(first);
      const item = constant && itemOf(constant);
      const items: (Constant | null)[] = [];
      for (const place of places ?? []) {
        giveParameter(written?.get('params')[place], item);
        items[place] = item;
      }
      if (named) follow(named, items);
    } else if (
      RENDER_HOOKS.has(calledName(callee) ?? '') &&
      first?.node &&
      !functionAt(first)
    ) {
      // `useMemo(build, [])` runs a function passed by its name as the component renders.
      const named = functionOf(first);
      if (named) follow(named, []);
    }
    const called = functionOf(calleePath);
    if (called) {
      follow(
        called,
        call.get('arguments').map(argument => constantOf(argument as NodePath)),
      );
    }
  };

  const visitor: Visitor = {
    Function(path) {
      if (!runsInPlace(path)) path.skip();
    },
    Class(path) {
      path.skip();
    },
    AssignmentExpression(path) {
      checkWrite(path.get('left'), path);
      keepPut(path);
    },
    UpdateExpression(path) {
      checkWrite(path.get('argument'), path);
    },
    UnaryExpression(path) {
      if (path.node.operator === 'delete') {
        checkWrite(path.get('argument'), path);
      }
    },
    ForXStatement(path) {
      const left = path.get('left');
      if (!left.isVariableDeclaration()) checkWrite(left, path);
    },
    CallExpression: checkCall,
    OptionalCallExpression: checkCall,
  };

  traverse.cache.clear();
  try {
    traverse(ast, {
      Program(program) {
        read = readBindings(program);
        program.traverse(visitor);
        isRendering = true;
        for (const rendered of renderedBy(program)) rendered.traverse(visitor);
        program.stop();
      },
    });
  } finally {
    traverse.cache.clear();
  }
}
