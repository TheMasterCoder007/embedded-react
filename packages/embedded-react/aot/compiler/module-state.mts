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
 * Module-level state written without a class: a `let` that is set, and an object literal with methods. Both have a
 * known count and layout, as a class instance has, so each is rewritten here as one and the classes pass compiles
 * it away with the rest.
 *
 * `let hits = 0;` becomes an instance with one field, and each `hits` a read or a write of that field. A `let`
 * no function sets is left alone: it is a constant already.
 *
 * `const counter = {value: 0, bump() { … }};` becomes an instance of a class with those members.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {traverse, types} from '@babel/core';
import {aotError, locateError} from './diagnostics.mts';
import {LET_CLASS, LET_FIELD, OBJECT_CLASS} from './field-names.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** Why module code can't set a `let`. */
const MODULE_CODE =
  "a package doesn't run module code when the app starts, so the change would be lost. ";

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An error at a node.
 *
 * @param message  What is refused.
 * @param hint  How to write it instead.
 * @param node  The node.
 *
 * @returns The error.
 */
function refusal(message: string, hint: string, node: t.Node): AotError {
  const error = aotError(message, hint);
  locateError(error, node.loc?.start);
  return error;
}

/**
 * An expression with its parentheses taken off.
 *
 * @param node  The expression.
 *
 * @returns The expression inside.
 */
function unwrapped(node: t.Node): t.Node {
  let inner = node;
  while (inner.type === 'ParenthesizedExpression') inner = inner.expression;
  return inner;
}

/**
 * Whether a node is a function written as a value.
 *
 * @param node  The node.
 *
 * @returns Whether it is.
 */
const isFunctionValue = (
  node: t.Node,
): node is t.ArrowFunctionExpression | t.FunctionExpression =>
  node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression';

/**
 * Whether a node holds a node of one of some types, at any depth.
 *
 * @param node  The node.
 * @param found  Whether a node is one looked for.
 * @param stops  Whether a node's children are left out.
 *
 * @returns Whether it does.
 */
function holds(
  node: t.Node,
  found: (each: t.Node) => boolean,
  stops: (each: t.Node) => boolean = () => false,
): boolean {
  if (found(node)) return true;
  if (stops(node)) return false;
  return (types.VISITOR_KEYS[node.type] ?? []).some(key => {
    const child = (node as unknown as Record<string, unknown>)[key];
    const children = Array.isArray(child) ? child : [child];
    return children.some(
      each =>
        each !== null &&
        typeof each === 'object' &&
        holds(each as t.Node, found, stops),
    );
  });
}

/** Whether a node has a `this` of its own, which an arrow function doesn't. */
const hasOwnThis = (node: t.Node): boolean =>
  node.type === 'FunctionExpression' ||
  node.type === 'FunctionDeclaration' ||
  node.type === 'ObjectMethod' ||
  types.isClass(node);

/**
 * The functions an object literal holds as members.
 *
 * @param object  The object.
 *
 * @returns Each method, and each function a key is given.
 */
const functionMembersOf = (object: t.ObjectExpression): t.Node[] =>
  object.properties.flatMap((property): t.Node[] => {
    if (property.type === 'ObjectMethod') return [property];
    if (property.type !== 'ObjectProperty') return [];
    const value = unwrapped(property.value);
    return isFunctionValue(value) ? [value] : [];
  });

/**
 * Whether an object literal is state with methods: it has a function member, and none draws elements. An object of
 * functions that return elements is a table of screens.
 *
 * @param node  A const's starting value.
 *
 * @returns Whether it is.
 */
function isObjectWithMethods(node: t.Node): node is t.ObjectExpression {
  if (node.type !== 'ObjectExpression') return false;
  const members = functionMembersOf(node);
  return (
    members.length > 0 &&
    !members.some(member =>
      holds(
        member,
        each => each.type === 'JSXElement' || each.type === 'JSXFragment',
      ),
    )
  );
}

/**
 * An identifier made here, placed where the code it stands for is.
 *
 * @param name  Its name.
 * @param from  The node it stands for.
 *
 * @returns The identifier.
 */
const identifier = (name: string, from: t.Node): t.Identifier => ({
  ...types.identifier('made'),
  name,
  loc: from.loc,
});

/**
 * A class declaration with no parent.
 *
 * @param name  Its name, which no JS name can be or hide.
 * @param members  Its fields and methods.
 * @param from  The code it is made from.
 *
 * @returns The declaration.
 */
const classOf = (
  name: string,
  members: t.ClassBody['body'],
  from: t.Node,
): t.ClassDeclaration => ({
  ...types.classDeclaration(
    types.identifier('made'),
    null,
    types.classBody(members),
  ),
  id: identifier(name, from),
  loc: from.loc,
});

/**
 * An instance of a class made here.
 *
 * @param className  The class.
 * @param from  The code it stands for.
 *
 * @returns `new Class()`.
 */
const instanceOf = (className: string, from: t.Node): t.NewExpression => ({
  ...types.newExpression(types.identifier('made'), []),
  callee: identifier(className, from),
  loc: from.loc,
});

/**
 * The class an object literal with methods is an instance of. An object with methods that one of its keys holds
 * becomes an instance of a class of its own.
 *
 * @param object  The object.
 * @param display  What the app reaches it by: `counter`, or `app.counter` for one held by a key.
 * @param classes  Takes each class made, an inner object's before its holder's.
 *
 * @returns The class's name.
 */
function classOfObject(
  object: t.ObjectExpression,
  display: string,
  classes: t.ClassDeclaration[],
): string {
  const className = `${OBJECT_CLASS}${display}`;
  let members: t.ClassBody['body'] = [];
  // A key written again replaces the one before it, as in JS; a getter and a setter share a name.
  const kinds = new Map<t.Node, {name: string; kind: string}>();
  const add = (member: t.ClassBody['body'][number], name: string): void => {
    const kind =
      member.type === 'ClassMethod' && member.kind !== 'method'
        ? member.kind
        : 'value';
    members = members.filter(earlier => {
      const before = kinds.get(earlier)!;
      return (
        before.name !== name ||
        (kind !== 'value' && before.kind !== 'value' && before.kind !== kind)
      );
    });
    kinds.set(member, {name, kind});
    members.push(member);
  };
  const replaced = replacedMembersOf(object);
  for (const property of object.properties) {
    if (replaced.has(property)) continue;
    if (property.type === 'SpreadElement') {
      throw refusal(
        `AOT: object "${display}" has methods and a spread`,
        'an object with methods is compiled as a class instance, which needs each member written out. Write ' +
          'the spread keys here, or keep the methods in an object of their own.',
        property,
      );
    }
    const {key} = property;
    if (
      property.computed ||
      (key.type !== 'Identifier' && key.type !== 'StringLiteral')
    ) {
      throw refusal(
        `AOT: object "${display}" has methods and a member with a computed name`,
        'an object with methods is compiled as a class instance, whose members are known by name. Write the ' +
          'name out.',
        key,
      );
    }
    const name = key.type === 'Identifier' ? key.name : key.value;
    // `__proto__: value` sets the object's prototype; a method or a short `{__proto__}` is a member like any other.
    if (
      name === '__proto__' &&
      property.type === 'ObjectProperty' &&
      !property.shorthand
    ) {
      throw refusal(
        `AOT: object "${display}" sets its prototype with __proto__`,
        'an object with methods is compiled as a class instance, which has no prototype to set. Write the ' +
          'members it would inherit in the object.',
        property,
      );
    }

    if (property.type === 'ObjectMethod') {
      add(
        {
          ...types.classMethod(
            property.kind,
            key,
            property.params as t.ClassMethod['params'],
            property.body,
          ),
          generator: property.generator,
          async: property.async,
          loc: property.loc,
        },
        name,
      );
      continue;
    }

    const value = unwrapped(property.value);
    if (value.type === 'FunctionExpression') {
      const ownName = value.id?.name;
      if (
        ownName &&
        holds(
          value.body,
          each => each.type === 'Identifier' && each.name === ownName,
        )
      ) {
        throw refusal(
          `AOT: function "${ownName}" in object "${display}" reads its own name`,
          `a member is compiled as a method, which has no name of its own inside. Call it through the object: ` +
            `this.${name}().`,
          value,
        );
      }
      // Its `this` is the object, as a method's is.
      add(
        {
          ...types.classMethod('method', key, value.params, value.body),
          generator: value.generator,
          async: value.async,
          loc: property.loc,
        },
        name,
      );
      continue;
    }
    if (
      value.type === 'ArrowFunctionExpression' &&
      holds(value, each => each.type === 'ThisExpression', hasOwnThis)
    ) {
      throw refusal(
        `AOT: "${display}.${name}" is an arrow function that reads \`this\``,
        `an arrow function has no \`this\` of its own, so it isn't the object. Read ${display} by its name, ` +
          `or write a method: ${name}() { … }.`,
        value,
      );
    }
    // A nested object is named by the path to it, which a dot in a key would make another's.
    if (isObjectWithMethods(value) && name.includes('.')) {
      throw refusal(
        `AOT: object "${display}" holds an object with methods under "${name}"`,
        "an object with methods is named by the path to it, so the key that holds it can't have a dot. " +
          'Rename the key.',
        property,
      );
    }
    const held = isObjectWithMethods(value)
      ? instanceOf(classOfObject(value, `${display}.${name}`, classes), value)
      : (property.value as t.Expression);
    add({...types.classProperty(key, held), loc: property.loc}, name);
  }
  classes.push(classOf(className, members, object));
  return className;
}

/**
 * The members of an object literal that a later one of the same name replaces. A getter and a setter of one name
 * are both kept.
 *
 * @param object  The object literal.
 *
 * @returns The replaced members.
 */
function replacedMembersOf(
  object: t.ObjectExpression,
): Set<t.ObjectExpression['properties'][number]> {
  const replaced = new Set<t.ObjectExpression['properties'][number]>();
  const latest = new Map<string, {member: t.Node; kind: string}[]>();
  for (const property of object.properties) {
    if (property.type === 'SpreadElement' || property.computed) continue;
    const {key} = property;
    if (key.type !== 'Identifier' && key.type !== 'StringLiteral') continue;
    const name = key.type === 'Identifier' ? key.name : key.value;
    // `__proto__: value` sets the prototype, which a member of that name neither replaces nor is replaced by.
    if (
      name === '__proto__' &&
      property.type === 'ObjectProperty' &&
      !property.shorthand
    ) {
      continue;
    }
    const kind =
      property.type === 'ObjectMethod' && property.kind !== 'method'
        ? property.kind
        : 'value';
    const kept = (latest.get(name) ?? []).filter(earlier => {
      const isPair =
        kind !== 'value' && earlier.kind !== 'value' && earlier.kind !== kind;
      if (!isPair) replaced.add(earlier.member as t.ObjectProperty);
      return isPair;
    });
    latest.set(name, [...kept, {member: property, kind}]);
  }
  return replaced;
}

/**
 * Whether a function's own statements run while a component renders: a component, or a custom hook.
 *
 * @param path  The function.
 *
 * @returns Whether they do.
 */
function rendersWhenRun(path: NodePath<t.Function>): boolean {
  // Written at module level, on its own or wrapped: `function App() {}`, `const Card = memo(() => {})`.
  if (path.getFunctionParent()) return false;
  const declarator = path.findParent(parent => parent.isVariableDeclarator());
  const id = path.isFunctionDeclaration()
    ? path.node.id
    : (path.isFunctionExpression() && path.node.id) ||
      (declarator?.node as t.VariableDeclarator | undefined)?.id;
  if (id?.type === 'Identifier' && /^use[A-Z0-9]/.test(id.name)) return true;
  return holds(
    path.node,
    each => each.type === 'JSXElement' || each.type === 'JSXFragment',
  );
}

/**
 * Whether the app can run the code at a path, or read what it works out: it is in a component, a custom hook or a
 * method, in a module-level function one of those names, or in module code that keeps its value.
 *
 * @param path  The code.
 * @param seen  The functions already followed.
 *
 * @returns Whether it can.
 */
function runsInApp(path: NodePath, seen: Set<t.Node>): boolean {
  let outermost: NodePath<t.Function> | null = null;
  for (
    let parent = path.getFunctionParent();
    parent;
    parent = parent.getFunctionParent()
  ) {
    outermost = parent;
  }
  // Module code that keeps a value, such as a `const` or a context's default, hands it to the app.
  if (!outermost) {
    const statement = path.findParent(
      parent => parent.parentPath?.isProgram() ?? false,
    );
    return Boolean(
      statement?.isVariableDeclaration() ||
      statement?.isClassDeclaration() ||
      statement?.isExportDeclaration(),
    );
  }
  if (seen.has(outermost.node)) return false;
  seen.add(outermost.node);
  if (
    outermost.isMethod() ||
    outermost.parentPath.isClassProperty() ||
    outermost.parentPath.isObjectProperty() ||
    rendersWhenRun(outermost)
  ) {
    return true;
  }
  const declarator = outermost.parentPath;
  const id = outermost.isFunctionDeclaration()
    ? outermost.node.id
    : declarator.isVariableDeclarator()
      ? declarator.node.id
      : null;
  if (id?.type !== 'Identifier') return false;
  const named = outermost.scope.getProgramParent().getBinding(id.name);
  return Boolean(
    named?.referencePaths.some(reference => runsInApp(reference, seen)),
  );
}

/**
 * The names an assignment, an update or a loop head sets.
 *
 * @param path  The statement or expression that sets them.
 *
 * @returns Each name's node.
 */
function namesSetBy(path: NodePath): NodePath<t.Identifier>[] {
  const target = path.isAssignmentExpression()
    ? path.get('left')
    : path.isUpdateExpression()
      ? path.get('argument')
      : path.isForXStatement()
        ? path.get('left')
        : null;
  if (!target) return [];
  if (target.isIdentifier()) return [target];
  return Object.values(target.getBindingIdentifierPaths(true)).flat();
}

/**
 * Rewrites the module-level `let`s that are set, and the object literals with methods, as class instances.
 *
 * @param ast  The parsed app, with its other files merged in.
 *
 * @throws An AotError for a `let` that is set but starts with no value, or is set by module code or as a component
 *   renders, and for an object with methods that has a spread, a computed name, an arrow function that reads
 *   `this` or a named function that reads its own name.
 */
export function lowerModuleState(ast: t.File): void {
  traverse.cache.clear();
  let program: NodePath<t.Program> | null = null;
  traverse(ast, {
    Program(path) {
      program = path;
      path.stop();
    },
  });
  const programPath = program as NodePath<t.Program> | null;
  if (!programPath) return;
  let hasChanged = false;

  const body = programPath.node.body.flatMap((statement): t.Statement[] => {
    const isExported =
      statement.type === 'ExportNamedDeclaration' && !statement.source;
    const declaration = isExported ? statement.declaration : statement;
    if (declaration?.type !== 'VariableDeclaration') return [statement];

    /** A declaration of one name, exported when its statement is. */
    const declared = (
      declarator: t.VariableDeclarator,
      kind: t.VariableDeclaration['kind'],
    ): t.Statement => {
      const single: t.VariableDeclaration = {
        ...types.variableDeclaration(kind, [declarator]),
        loc: declaration.loc,
      };
      return isExported
        ? {...types.exportNamedDeclaration(single), loc: statement.loc}
        : single;
    };

    const statements: t.Statement[] = [];
    let isRewritten = false;
    for (const declarator of declaration.declarations) {
      const {id} = declarator;
      const initial = declarator.init ? unwrapped(declarator.init) : null;

      if (
        declaration.kind === 'const' &&
        id.type === 'Identifier' &&
        initial &&
        isObjectWithMethods(initial)
      ) {
        const classes: t.ClassDeclaration[] = [];
        const className = classOfObject(initial, id.name, classes);
        statements.push(
          ...classes,
          declared(
            {...declarator, init: instanceOf(className, initial)},
            'const',
          ),
        );
        isRewritten = true;
        continue;
      }

      const binding =
        declaration.kind === 'let' && id.type === 'Identifier'
          ? programPath.scope.getBinding(id.name)
          : undefined;
      // One only module code sets never changes while the app runs.
      const setLater = binding?.constantViolations.filter(violation =>
        violation.getFunctionParent(),
      );
      if (!binding || !setLater?.length) {
        // The app's functions would read the value it was declared with.
        const setByModule = binding?.constantViolations[0];
        const readLater = binding?.referencePaths.some(reference =>
          runsInApp(reference, new Set()),
        );
        if (binding && setByModule && readLater) {
          throw refusal(
            `AOT: "${binding.identifier.name}" is set at module level`,
            `${MODULE_CODE}Give the \`let\` its value where it is declared.`,
            setByModule.node,
          );
        }
        statements.push(declared(declarator, declaration.kind));
        continue;
      }
      const name = (id as t.Identifier).name;

      for (const violation of binding.constantViolations) {
        if (setLater.includes(violation)) continue;
        throw refusal(
          `AOT: "${name}" is set at module level`,
          `${MODULE_CODE}Give the \`let\` its value where it is declared, or set it in an effect.`,
          violation.node,
        );
      }
      const whileRendering = setLater.find(violation =>
        rendersWhenRun(violation.getFunctionParent()!),
      );
      if (whileRendering) {
        throw refusal(
          `AOT: "${name}" is set while a component renders`,
          'a component is drawn from its states, so code that runs as it renders is not kept. Set the `let` in ' +
            'a handler or an effect.',
          whileRendering.node,
        );
      }
      if (initial && isFunctionValue(initial)) {
        throw refusal(
          `AOT: \`let ${name}\` holds a function and is set`,
          'which function a name holds is fixed when the app is compiled. Keep a number or a string in the ' +
            '`let`, and pick what to run by it.',
          declarator,
        );
      }
      if (!declarator.init) {
        throw refusal(
          `AOT: \`let ${name}\` is set but starts with no value`,
          `a \`let\` that is set is kept in a slot, typed from what it starts as: let ${name} = 0.`,
          declarator,
        );
      }

      // Each read and write of the name is one of its instance's field.
      const field = (from: t.Identifier): t.MemberExpression => ({
        ...types.memberExpression(from, identifier(LET_FIELD, from)),
        loc: from.loc,
      });
      const uses = [
        ...binding.referencePaths,
        ...binding.constantViolations.flatMap(namesSetBy),
      ];
      for (const use of new Set(uses)) {
        if (!use.isIdentifier() || use.node.name !== name) continue;
        const {parentPath} = use;
        if (parentPath?.isExportSpecifier()) continue;
        if (
          parentPath?.isObjectProperty() &&
          parentPath.node.shorthand &&
          use.key === 'value'
        ) {
          parentPath.node.shorthand = false;
          parentPath.node.key = types.cloneNode(parentPath.node.key);
        }
        use.replaceWith(field(use.node));
      }

      const className = `${LET_CLASS}${name}`;
      statements.push(
        classOf(
          className,
          [
            {
              ...types.classProperty(
                identifier(LET_FIELD, id),
                declarator.init,
              ),
              loc: declarator.loc,
            },
          ],
          declarator,
        ),
        declared({...declarator, init: instanceOf(className, id)}, 'const'),
      );
      isRewritten = true;
    }
    if (!isRewritten) return [statement];
    hasChanged = true;
    return statements;
  });

  if (!hasChanged) return;
  programPath.node.body = body;
  traverse.cache.clear();
}
