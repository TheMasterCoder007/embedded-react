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
 * Classes: a `class` declared at module level, and each instance made there with `new`. Every instance's class is
 * known, so the classes are compiled away before anything is lowered. A constructor is worked out here, which
 * leaves each field with a starting value. A field nothing sets becomes a module const; one that is set becomes a
 * slot, kept like a state's but never re-rendering. Each method an instance is asked for becomes a helper of its
 * own, with `this` replaced by that instance's fields.
 *
 * An instance named on its own is a value the compile folds, so it passes through props and contexts. A component
 * is inlined where it is rendered, which is where the instance each of its names holds is known: its reads, writes
 * and calls of that instance are replaced there, in a copy of the component.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {traverse, types} from '@babel/core';
import {aotError, locateError} from './diagnostics.mts';
import {
  FIELD_SEPARATOR,
  fieldDisplay,
  LET_CLASS,
  LET_FIELD,
  memberDisplay,
  OBJECT_CLASS,
} from './field-names.mts';
import {collectState, isFn} from './collect.mts';
import {isContainer} from './boot.mts';
import {
  evalStatic,
  hasBinding,
  InstanceValue,
  withUndefined,
} from './static-eval.mts';
import {itemSamplesOf} from './list-field-items.mts';
import {findModuleChange, MAP_CHANGES} from './module-changes.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {Caps, FunctionNode, Scope, StateTable} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The array methods that change the array they are called on. */
export const LIST_CHANGES = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
]);

/** The hooks whose last argument lists what they depend on. */
const DEPENDENCY_HOOKS = new Set([
  'useEffect',
  'useLayoutEffect',
  'useMemo',
  'useCallback',
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A method, getter or setter as the class declares it. */
type MethodNode = t.ClassMethod | t.ClassPrivateMethod;

/** A field as the class declares it. */
interface FieldDeclaration {
  name: string;
  value: t.Expression | null;
  node: t.Node;
}

/** The members of a class's instances, or of the class itself (its statics). */
interface Members {
  fields: FieldDeclaration[];
  methods: Map<string, MethodNode>;
  getters: Map<string, MethodNode>;
  setters: Map<string, MethodNode>;
}

/** A class declared at module level. */
interface ClassRecord {
  name: string;
  node: t.ClassDeclaration;
  parent: ClassRecord | null;
  own: Members;
  statics: Members;
  constructorNode: t.ClassMethod | null;
  /** The class itself, which holds its static fields. */
  staticInstance: Instance;
}

/** What a field holds once its instance is constructed. */
type FieldValue =
  | {kind: 'slot'; initial: t.Expression; node: t.Node}
  | {kind: 'instance'; instance: Instance}
  | {kind: 'function'; functionNode: FunctionNode}
  | {kind: 'unset'; node: t.Node};

/** An instance made at module level, or a class's statics. */
interface Instance {
  /** How the app reaches it: `counter`, `service.bus`, or the class's name for its statics. */
  display: string;
  classRecord: ClassRecord;
  isStatic: boolean;
  fields: Map<string, FieldValue>;
}

/** A value a constructor works with. */
type Value =
  | {kind: 'instance'; instance: Instance}
  | {kind: 'function'; functionNode: FunctionNode}
  | {kind: 'expression'; node: t.Expression};

/** The names a constructor's statements read. */
interface ConstructorScope {
  self: Instance;
  names: Map<string, Value>;
}

/** What a member of an instance is. */
type Target =
  | {kind: 'instance'; instance: Instance}
  | {kind: 'slot'; holder: Instance; name: string}
  | {
      kind: 'method';
      holder: Instance;
      name: string;
      owner: ClassRecord | null;
      functionNode: MethodNode | FunctionNode;
    }
  | {
      kind: 'accessor';
      holder: Instance;
      name: string;
      owner: ClassRecord;
      getter: MethodNode | undefined;
      setter: MethodNode | undefined;
    };

/** Finds the instance an expression names outright: a module const, a class, or `this`. */
type BaseOf = (node: t.Node, scope: NodePath['scope']) => Instance | null;

/** A helper waiting to have its `this` replaced. */
interface PendingHelper {
  declaration: t.VariableDeclaration;
  functionNode: FunctionNode;
  holder: Instance;
  owner: ClassRecord | null;
}

/** What is left of an app's classes for the compile to bind. */
export interface LoweredClasses {
  /** A `const [field, setter] = useState(initial)` for each field that is set. */
  states: t.BlockStatement;
  /** The fields nothing sets, each now a module const. */
  constants: {key: string; node: t.Node}[];
  /** Each instance the app names on its own, as the value its name folds to. */
  instances: Scope;
  /** Replaces a component's uses of the instances its names hold (see ResolveInstances). */
  resolve: ResolveInstances;
  /** The fields that hold callbacks: an array of them, a Map of arrays, or one that starts as null. */
  stores: CallbackField[];
  /** The fields that start as `[]`, which hold callbacks or values by what they are given. */
  emptyLists: {key: string; node: t.Node}[];
}

/** A field that holds callbacks stored to be called later. */
export interface CallbackField {
  /** The name the field is kept under. */
  key: string;
  kind: 'array' | 'map' | 'one';
  node: t.Node;
}

/**
 * Replaces each read, write and call a component makes of an instance one of its names holds.
 *
 * @param functionNode  The component.
 * @param names  The names it binds from its props and from contexts.
 * @param constants  What each name folds to where the component is rendered.
 * @param marks  Nodes marked before lowering, whose copies are marked too.
 *
 * @returns The component, or a copy of it with the uses replaced.
 */
export type ResolveInstances = (
  functionNode: FunctionNode,
  names: Iterable<string>,
  constants: Scope,
  marks: WeakSet<t.Node>,
) => FunctionNode;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables
 ---------------------------------------------------------------------------------------------------------------------*/

/** The helpers made from methods, each with the method's name as the app writes it. */
let methodNames = new Map<string, string>();

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An error pinned to a node.
 *
 * @param message  What is refused.
 * @param hint  How to write it instead.
 * @param node  The node.
 *
 * @returns The error.
 */
function refusal(
  message: string,
  hint: string,
  node: t.Node | null | undefined,
): AotError {
  const error = aotError(message, hint);
  locateError(error, node?.loc?.start);
  return error;
}

/**
 * Whether a parameter is TypeScript's `this` annotation, which takes no argument.
 *
 * @param parameter  The parameter.
 *
 * @returns True when it is.
 */
const isThisParameter = (parameter: t.Node): boolean =>
  parameter.type === 'Identifier' && parameter.name === 'this';

/**
 * Whether a function's body reads its own `this`.
 *
 * @param node  The body, or a node in it.
 *
 * @returns True when it does.
 */
function readsThis(node: t.Node): boolean {
  if (node.type === 'ThisExpression') return true;
  // A nested function or class has a `this` of its own; an arrow shares this one.
  if (
    node.type === 'FunctionExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'ObjectMethod' ||
    types.isClass(node)
  ) {
    return false;
  }
  return (types.VISITOR_KEYS[node.type] ?? []).some(key => {
    const child = (node as unknown as Record<string, unknown>)[key];
    const children = Array.isArray(child) ? child : [child];
    return children.some(
      each =>
        each !== null && typeof each === 'object' && readsThis(each as t.Node),
    );
  });
}

/**
 * Whether a folded value is an instance, or holds one at any depth.
 *
 * @param value  The value.
 *
 * @returns Whether it does.
 */
const holdsInstance = (value: unknown): boolean =>
  value instanceof InstanceValue ||
  (isContainer(value) && Object.values(value).some(holdsInstance));

/**
 * An expression with the wrappers that leave its value alone taken off.
 *
 * @param node  The expression.
 *
 * @returns The expression inside.
 */
function unwrapped(node: t.Node): t.Node {
  let inner = node;
  while (
    inner.type === 'ParenthesizedExpression' ||
    inner.type === 'TSAsExpression' ||
    inner.type === 'TSSatisfiesExpression' ||
    inner.type === 'TSNonNullExpression'
  ) {
    inner = inner.expression;
  }
  return inner;
}

/**
 * The value an object literal gives a key.
 *
 * @param object  The object.
 * @param name  The key.
 *
 * @returns The value's expression, or null.
 */
function propertyOf(object: t.ObjectExpression, name: string): t.Node | null {
  for (const property of object.properties) {
    if (
      property.type === 'ObjectProperty' &&
      nameOfKey(property.key, property.computed) === name
    ) {
      return property.value;
    }
  }
  return null;
}

/**
 * A deep copy of a node, with each copy of a marked node marked too.
 *
 * @param node  The node.
 * @param marks  The marked nodes.
 *
 * @returns The copy.
 */
function cloneMarked<T extends t.Node>(node: T, marks: WeakSet<t.Node>): T {
  const copy = types.cloneNode(node, true);
  const carry = (from: unknown, to: unknown): void => {
    if (!from || typeof from !== 'object' || !to) return;
    if (Array.isArray(from)) {
      from.forEach((each, index) => carry(each, (to as unknown[])[index]));
      return;
    }
    const fromNode = from as t.Node;
    if (typeof fromNode.type !== 'string') return;
    if (marks.has(fromNode)) marks.add(to as t.Node);
    for (const key of types.VISITOR_KEYS[fromNode.type] ?? []) {
      carry(
        (fromNode as unknown as Record<string, unknown>)[key],
        (to as Record<string, unknown>)[key],
      );
    }
  };
  carry(node, copy);
  return copy;
}

/**
 * The name an instance folds from where the compiler names it, which no JS name can be or hide.
 *
 * @param instance  The instance.
 *
 * @returns The name.
 */
const valueKey = (instance: {display: string}): string =>
  `${instance.display}${FIELD_SEPARATOR}`;

/**
 * The name a field of an instance is kept under.
 *
 * @param holder  The instance.
 * @param name  The field.
 *
 * @returns The name.
 */
const fieldKey = (holder: Instance, name: string): string =>
  `${holder.display}${FIELD_SEPARATOR}${name}`;

/**
 * A field's name as the app writes it.
 *
 * @param key  The name it is kept under.
 *
 * @returns `counter.count`.
 */
const displayOf = fieldDisplay;

/**
 * The method a helper was made from, as the app writes it.
 *
 * @param helperName  The helper's name.
 *
 * @returns `counter.next`, or undefined for a plain helper.
 */
export const methodOf = (helperName: string): string | undefined =>
  methodNames.get(helperName);

/**
 * Whether a statement's expression sets a field or calls a method, which a body working out a value may do.
 *
 * @param expression  The expression.
 *
 * @returns Whether it does.
 */
export const isFieldEffect = (expression: t.Node): boolean =>
  Boolean(expression.extra?.fieldWrite || expression.extra?.methodCall);

/**
 * Whether an expression sets a field.
 *
 * @param expression  The expression.
 *
 * @returns Whether it does.
 */
export const isFieldWrite = (expression: t.Node): boolean =>
  Boolean(expression.extra?.fieldWrite);

/**
 * Whether statements set a field or call a method as a statement, not counting a function inside them.
 *
 * @param statements  The statements.
 *
 * @returns Whether they do.
 */
export function changesFields(
  statements: (t.Statement | null | undefined)[],
): boolean {
  return statements.some(statement => {
    switch (statement?.type) {
      case 'ExpressionStatement':
        return isFieldEffect(statement.expression);
      case 'BlockStatement':
        return changesFields(statement.body);
      case 'IfStatement':
        return changesFields([statement.consequent, statement.alternate]);
      case 'SwitchStatement':
        return statement.cases.some(({consequent}) =>
          changesFields(consequent),
        );
      case 'ForStatement':
      case 'ForOfStatement':
        return changesFields([statement.body]);
      default:
        return false;
    }
  });
}

/**
 * An identifier, which may hold a name JS could not.
 *
 * @param name  The name.
 * @param from  The node it stands for, whose place it takes in errors.
 *
 * @returns The identifier.
 */
const identifier = (name: string, from?: t.Node): t.Identifier =>
  ({type: 'Identifier', name, loc: from?.loc}) as t.Identifier;

/**
 * The `useState` a field that is set is kept in.
 *
 * @param key  The name the field is kept under.
 * @param initial  What it starts as.
 * @param node  Where it is declared.
 *
 * @returns `const [key, key=] = useState(initial)`.
 */
const slotDeclaration = (
  key: string,
  initial: t.Expression,
  node: t.Node,
): t.VariableDeclaration =>
  ({
    type: 'VariableDeclaration',
    kind: 'const',
    declarations: [
      {
        type: 'VariableDeclarator',
        id: {
          type: 'ArrayPattern',
          elements: [identifier(key), identifier(`${key}=`)],
        },
        init: {
          type: 'CallExpression',
          callee: identifier('useState'),
          arguments: [initial],
          loc: node.loc,
          // The type the field is declared with, which a field that starts as null takes its kind from.
          extra: node.extra,
        },
      },
    ],
    loc: node.loc,
  }) as t.VariableDeclaration;

/**
 * The name a member is declared or read by: a private one keeps its `#`.
 *
 * @param key  The key.
 * @param computed  Whether it is written in brackets.
 *
 * @returns The name, or null for one worked out at run time.
 */
function nameOfKey(key: t.Node, computed: boolean): string | null {
  if (key.type === 'PrivateName') return `#${key.id.name}`;
  if (!computed && key.type === 'Identifier') return key.name;
  if (key.type === 'StringLiteral') return key.value;
  return null;
}

/**
 * Reads a class's members.
 *
 * @param node  The class.
 *
 * @returns The class, its parent not yet found.
 */
function classRecordOf(node: t.ClassDeclaration): ClassRecord {
  const name = node.id!.name;
  const membersOf = (): Members => ({
    fields: [],
    methods: new Map(),
    getters: new Map(),
    setters: new Map(),
  });
  const record: ClassRecord = {
    name,
    node,
    parent: null,
    own: membersOf(),
    statics: membersOf(),
    constructorNode: null,
    staticInstance: null as unknown as Instance,
  };
  record.staticInstance = {
    display: name,
    classRecord: record,
    isStatic: true,
    fields: new Map(),
  };

  for (const member of node.body.body) {
    if (
      member.type === 'TSDeclareMethod' ||
      member.type === 'TSIndexSignature'
    ) {
      continue;
    }
    if (
      member.type !== 'ClassProperty' &&
      member.type !== 'ClassPrivateProperty' &&
      member.type !== 'ClassMethod' &&
      member.type !== 'ClassPrivateMethod'
    ) {
      throw refusal(
        `AOT: class ${name} holds something other than a field or a method`,
        'a class takes fields, methods, getters, setters and a constructor. Static blocks and accessors ' +
          'declared with `accessor` are not lowered.',
        member,
      );
    }
    const memberName = nameOfKey(
      member.key,
      'computed' in member && Boolean(member.computed),
    );
    if (memberName === null) {
      throw refusal(
        `AOT: class ${name} has a member with a computed name`,
        'name each field and method outright, so the compiler knows the class has it.',
        member,
      );
    }
    // Fields are kept under names built from these, so a member can't have one.
    if (
      !name.startsWith(LET_CLASS) &&
      (memberName === LET_FIELD || memberName.includes(FIELD_SEPARATOR))
    ) {
      throw refusal(
        `AOT: a member can't be named "${memberName}"`,
        `the compiler keeps fields under names it builds with "${FIELD_SEPARATOR}" and "${LET_FIELD}". Rename ` +
          'the member.',
        member,
      );
    }
    const members = member.static ? record.statics : record.own;
    if (
      member.type === 'ClassProperty' ||
      member.type === 'ClassPrivateProperty'
    ) {
      // A TypeScript `declare` field makes none.
      if ('declare' in member && member.declare) continue;
      members.fields.push({
        name: memberName,
        value: member.value ?? null,
        node: member,
      });
      continue;
    }
    if (member.kind === 'constructor') {
      record.constructorNode = member as t.ClassMethod;
    } else if (member.kind === 'get') {
      members.getters.set(memberName, member);
    } else if (member.kind === 'set') {
      members.setters.set(memberName, member);
    } else {
      members.methods.set(memberName, member);
    }
  }
  return record;
}

/**
 * Refuses a class anywhere in a module that declares none at its top level.
 *
 * @param node  The module, or a node in it.
 */
function refuseNestedClasses(node: unknown): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach(refuseNestedClasses);
    return;
  }
  const {type} = node as {type?: unknown};
  if (type === 'ClassDeclaration' || type === 'ClassExpression') {
    throw nestedClass(node as t.Node);
  }
  for (const [key, child] of Object.entries(node)) {
    if (key !== 'loc' && key !== 'extra') refuseNestedClasses(child);
  }
}

/**
 * The refusal of a class that isn't declared at module level.
 *
 * @param node  The class.
 *
 * @returns The error.
 */
const nestedClass = (node: t.Node): AotError =>
  refusal(
    'AOT: a class must be declared at module level',
    'move the class to the top of a file. A class made inside a function or as a value is not lowered.',
    node,
  );

/**
 * What kind of callback store a field's starting value makes it, if any.
 *
 * @param initial  The starting value.
 * @param isCalled  Something calls the field as a function.
 *
 * @returns The kind, or null for a field that holds a value.
 */
function callbackStoreOf(
  initial: t.Expression,
  isCalled: boolean,
): CallbackField['kind'] | null {
  const value = unwrapped(initial);
  if (value.type === 'ArrayExpression' && !value.elements.length) {
    return 'array';
  }
  if (
    value.type === 'NewExpression' &&
    value.callee.type === 'Identifier' &&
    value.callee.name === 'Map' &&
    !value.arguments.length
  ) {
    return 'map';
  }
  const isEmpty =
    value.type === 'NullLiteral' ||
    (value.type === 'Identifier' && value.name === 'undefined');
  return isEmpty && isCalled ? 'one' : null;
}

/**
 * The members called through `this`: `this.onChange(value)`, `this.onChange?.(value)`.
 *
 * @param node  The node to search.
 * @param names  Takes the names.
 *
 * @returns The names.
 */
function namesCalledOnThis(node: unknown, names: Set<string>): Set<string> {
  if (!node || typeof node !== 'object') return names;
  if (Array.isArray(node)) {
    node.forEach(each => namesCalledOnThis(each, names));
    return names;
  }
  const astNode = node as t.Node;
  if (typeof astNode.type !== 'string') return names;
  if (
    astNode.type === 'CallExpression' ||
    astNode.type === 'OptionalCallExpression'
  ) {
    const callee = unwrapped(astNode.callee);
    if (
      (callee.type === 'MemberExpression' ||
        callee.type === 'OptionalMemberExpression') &&
      unwrapped(callee.object).type === 'ThisExpression'
    ) {
      const name = nameOfKey(callee.property, callee.computed);
      if (name !== null) names.add(name);
    }
  }
  for (const [key, child] of Object.entries(astNode)) {
    if (key !== 'loc' && key !== 'extra') namesCalledOnThis(child, names);
  }
  return names;
}

/**
 * Whether a member changes the instance it is called on, itself or through another member.
 *
 * @param name  The member's name.
 * @param membersNamed  The functions any class has under a name.
 * @param visited  The names looked at so far.
 *
 * @returns Whether one does.
 */
function changesThis(
  name: string,
  membersNamed: (name: string) => t.Node[],
  visited = new Set<string>(),
): boolean {
  if (visited.has(name)) return false;
  visited.add(name);
  const isOnThis = (node: t.Node): boolean => {
    const inner = unwrapped(node);
    return inner.type === 'MemberExpression' ||
      inner.type === 'OptionalMemberExpression'
      ? isOnThis(inner.object)
      : inner.type === 'ThisExpression';
  };
  let isChange = false;
  for (const member of membersNamed(name)) {
    types.traverseFast(member, node => {
      if (node.type === 'AssignmentExpression') {
        isChange ||= isOnThis(node.left);
      } else if (node.type === 'UpdateExpression') {
        isChange ||= isOnThis(node.argument);
      } else if (
        node.type === 'CallExpression' ||
        node.type === 'OptionalCallExpression'
      ) {
        const callee = unwrapped(node.callee);
        if (
          (callee.type !== 'MemberExpression' &&
            callee.type !== 'OptionalMemberExpression') ||
          !isOnThis(callee)
        ) {
          return;
        }
        const called = nameOfKey(callee.property, callee.computed);
        isChange ||=
          called !== null &&
          (LIST_CHANGES.has(called) ||
            MAP_CHANGES.has(called) ||
            changesThis(called, membersNamed, visited));
      }
    });
  }
  return isChange;
}

/**
 * The refusal of a class used above its declaration.
 *
 * @param classRecord  The class.
 * @param node  Where it is used.
 *
 * @returns The error.
 */
const usedEarly = (classRecord: ClassRecord, node: t.Node): AotError =>
  refusal(
    `AOT: class ${classRecord.name} is used before it is declared`,
    `a class has no value until its declaration runs. Move class ${classRecord.name} above this line.`,
    node,
  );

/**
 * Compiles an app's classes away. Each instance made at module level leaves its fields: consts where nothing sets
 * them, and slots for the compile to collect where something does. Each method called becomes a helper.
 *
 * @param ast  The parsed module, rewritten in place.
 *
 * @returns The fields left to bind.
 */
export function lowerClasses(ast: t.File): LoweredClasses {
  methodNames = new Map();
  const program = ast.program;
  const lowered: LoweredClasses = {
    states: {type: 'BlockStatement', body: [], directives: []},
    constants: [],
    instances: {},
    resolve: functionNode => functionNode,
    stores: [],
    emptyLists: [],
  };

  const declarationOf = (statement: t.Statement): t.Node | null | undefined =>
    statement.type === 'ExportNamedDeclaration' ||
    statement.type === 'ExportDefaultDeclaration'
      ? statement.declaration
      : statement;

  /** What a field starts as, a module constant followed to its value. */
  const startOf = (initial: t.Node, depth = 0): t.Node => {
    const start = unwrapped(initial);
    if (start.type !== 'Identifier' || depth > 8) return start;
    for (const statement of program.body) {
      const declaration = declarationOf(statement);
      if (declaration?.type !== 'VariableDeclaration') continue;
      if (declaration.kind !== 'const') continue;
      for (const {id, init} of declaration.declarations) {
        if (id.type === 'Identifier' && id.name === start.name && init) {
          return startOf(init, depth + 1);
        }
      }
    }
    return start;
  };

  // The classes, by name and by declaration.
  const classesByName = new Map<string, ClassRecord>();
  const classesByNode = new Map<t.Node, ClassRecord>();
  // Where each class is declared, by its statement's place in the module.
  const declaredAt = new Map<ClassRecord, number>();
  program.body.forEach((statement, place) => {
    const declaration = declarationOf(statement);
    if (declaration?.type !== 'ClassDeclaration' || !declaration.id) return;
    const record = classRecordOf(declaration);
    classesByName.set(record.name, record);
    classesByNode.set(declaration, record);
    declaredAt.set(record, place);
  });
  if (!classesByName.size) {
    refuseNestedClasses(program);
    return lowered;
  }

  for (const record of classesByName.values()) {
    const {superClass} = record.node;
    if (!superClass) continue;
    const parent =
      superClass.type === 'Identifier'
        ? classesByName.get(superClass.name)
        : undefined;
    if (!parent) {
      throw refusal(
        `AOT: class ${record.name} extends a class the app doesn't declare`,
        'a class can only extend another class declared at module level in the app.',
        superClass,
      );
    }
    // A class that extends itself reads its own name before it has a value.
    if (declaredAt.get(parent)! >= declaredAt.get(record)!) {
      throw usedEarly(parent, superClass);
    }
    record.parent = parent;
  }

  // A `#name` belongs to the class that declares it, and a field is kept by its name alone.
  for (const record of classesByName.values()) {
    const privateNames = (each: ClassRecord): string[] =>
      [each.own, each.statics]
        .flatMap(members => [
          ...members.fields.map(field => field.name),
          ...members.methods.keys(),
          ...members.getters.keys(),
          ...members.setters.keys(),
        ])
        .filter(name => name.startsWith('#'));
    const own = privateNames(record);
    for (let parent = record.parent; parent; parent = parent.parent) {
      const shared = privateNames(parent).find(name => own.includes(name));
      if (!shared) continue;
      throw refusal(
        `AOT: ${record.name} and ${parent.name} both declare "${shared}"`,
        `a private name is kept once for an instance. Rename it in ${record.name} or in ${parent.name}.`,
        record.node,
      );
    }
  }

  // The statement being worked out, by its place in the module.
  let place = 0;
  // The classes whose instances are being constructed, outermost first.
  const constructing: ClassRecord[] = [];
  const instances: Instance[] = [];
  const instancesByName = new Map<string, Instance>();
  const instancesByNode = new Map<t.Node, Instance>();
  const displays = new Set<string>(classesByName.keys());

  // The instances the app names on their own, with the instances their fields hold.
  const escaped = new Set<Instance>();
  const escape = (instance: Instance): void => {
    if (escaped.has(instance)) return;
    escaped.add(instance);
    for (const field of instance.fields.values()) {
      if (field.kind === 'instance') escape(field.instance);
    }
  };

  // Every name a member is set through, outside a constructor's own statements. An instance passed on is used
  // where its component is inlined, after its fields are settled, so a field with one of these names is a slot.
  // A name set straight on `this` is a field of that class's instances; any other may be any instance's.
  const writtenNames = new Set<string>();
  const writtenOnThis = new Map<string, Set<ClassRecord>>();
  const collectWrittenNames = (
    node: unknown,
    within: ClassRecord | null,
  ): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(each => collectWrittenNames(each, within));
      return;
    }
    const astNode = node as t.Node;
    if (typeof astNode.type !== 'string') return;
    const inside = classesByNode.get(astNode) ?? within;
    if (astNode.type === 'ClassMethod' && astNode.kind === 'constructor') {
      for (const statement of astNode.body.body) {
        collectWrittenNames(
          statement.type === 'ExpressionStatement' &&
            statement.expression.type === 'AssignmentExpression'
            ? statement.expression.right
            : statement,
          inside,
        );
      }
      return;
    }
    const changed =
      (astNode.type === 'CallExpression' ||
        astNode.type === 'OptionalCallExpression') &&
      (astNode.callee.type === 'MemberExpression' ||
        astNode.callee.type === 'OptionalMemberExpression') &&
      LIST_CHANGES.has(
        nameOfKey(astNode.callee.property, astNode.callee.computed) ?? '',
      )
        ? astNode.callee.object
        : null;
    const written =
      astNode.type === 'AssignmentExpression'
        ? astNode.left
        : astNode.type === 'UpdateExpression'
          ? astNode.argument
          : changed;
    for (
      let reached = written && unwrapped(written);
      reached?.type === 'MemberExpression';
      reached = unwrapped(reached.object)
    ) {
      const name = nameOfKey(reached.property, reached.computed);
      if (name === null) continue;
      if (inside && unwrapped(reached.object).type === 'ThisExpression') {
        if (!writtenOnThis.has(name)) writtenOnThis.set(name, new Set());
        writtenOnThis.get(name)!.add(inside);
      } else {
        writtenNames.add(name);
      }
    }
    for (const [key, child] of Object.entries(astNode)) {
      if (key !== 'loc' && key !== 'extra') collectWrittenNames(child, inside);
    }
  };
  collectWrittenNames(program.body, null);
  // A field is called as a function when its own class, or one above or below it, calls it through `this`.
  const calledIn = new Map<ClassRecord, Set<string>>();
  for (const classRecord of classesByName.values()) {
    calledIn.set(classRecord, namesCalledOnThis(classRecord.node, new Set()));
  }
  const extendsClass = (from: ClassRecord, target: ClassRecord): boolean => {
    for (let each: ClassRecord | null = from; each; each = each.parent) {
      if (each === target) return true;
    }
    return false;
  };
  const isCalledField = (owner: ClassRecord, name: string): boolean =>
    [...calledIn].some(
      ([classRecord, names]) =>
        names.has(name) &&
        (extendsClass(classRecord, owner) || extendsClass(owner, classRecord)),
    );

  /**
   * Whether a field of an instance passed on may be set where this pass doesn't see.
   *
   * @param instance  The instance.
   * @param name  The field.
   *
   * @returns Whether it may.
   */
  const mayBeSet = (instance: Instance, name: string): boolean => {
    if (!escaped.has(instance)) return false;
    if (writtenNames.has(name)) return true;
    const setters = writtenOnThis.get(name);
    for (let record = instance.classRecord; setters && record;) {
      if (setters.has(record)) return true;
      if (!record.parent) break;
      record = record.parent;
    }
    return false;
  };

  /**
   * The member of an instance a name reaches, from a class of its chain up.
   *
   * @param holder  The instance.
   * @param name  The member's name.
   * @param from  The class to start at.
   * @param at  Where it is read, for errors.
   *
   * @returns The member.
   */
  const memberFrom = (
    holder: Instance,
    name: string,
    from: ClassRecord | null,
    at: t.Node,
  ): Target => {
    for (let record = from; record; record = record.parent) {
      if (holder.isStatic) {
        const inherited = record.staticInstance.fields.get(name);
        if (inherited) return fieldTarget(record.staticInstance, name, at);
      }
      const members = holder.isStatic ? record.statics : record.own;
      const method = members.methods.get(name);
      if (method) {
        return {
          kind: 'method',
          holder,
          name,
          owner: record,
          functionNode: method,
        };
      }
      const getter = members.getters.get(name);
      const setter = members.setters.get(name);
      if (getter || setter) {
        return {kind: 'accessor', holder, name, owner: record, getter, setter};
      }
    }
    throw refusal(
      `AOT: "${holder.display}.${name}" is not a field or a method of ${holder.classRecord.name}`,
      'a class has only the fields and methods it declares or sets in its constructor.',
      at,
    );
  };

  /**
   * What a field an instance holds is.
   *
   * @param holder  The instance.
   * @param name  The field's name.
   * @param at  Where it is read, for errors.
   *
   * @returns The field.
   */
  const fieldTarget = (holder: Instance, name: string, at: t.Node): Target => {
    const field = holder.fields.get(name)!;
    if (field.kind === 'instance') {
      return {kind: 'instance', instance: field.instance};
    }
    if (field.kind === 'function') {
      return {
        kind: 'method',
        holder,
        name,
        owner: null,
        functionNode: field.functionNode,
      };
    }
    if (field.kind === 'unset') {
      throw refusal(
        `AOT: "${memberDisplay(holder.display, name)}" is read before it has a value`,
        'give the field a starting value where it is declared.',
        at,
      );
    }
    return {kind: 'slot', holder, name};
  };

  /**
   * The member of an instance a name reaches.
   *
   * @param holder  The instance.
   * @param name  The member's name.
   * @param at  Where it is read, for errors.
   *
   * @returns The member.
   */
  const memberOf = (holder: Instance, name: string, at: t.Node): Target =>
    holder.fields.has(name)
      ? fieldTarget(holder, name, at)
      : memberFrom(holder, name, holder.classRecord, at);

  /**
   * What a field holds so far, while constructors run. A class's statics include the ones it inherits.
   *
   * @param holder  The instance, or a class's statics.
   * @param name  The field's name.
   *
   * @returns The field, or undefined.
   */
  const constructedField = (
    holder: Instance,
    name: string,
  ): FieldValue | undefined => {
    const own = holder.fields.get(name);
    if (own || !holder.isStatic) return own;
    for (
      let parent = holder.classRecord.parent;
      parent;
      parent = parent.parent
    ) {
      const inherited = parent.staticInstance.fields.get(name);
      if (inherited) return inherited;
    }
    return undefined;
  };

  /**
   * The instance an expression in a constructor names, if it names one.
   *
   * @param node  The expression.
   * @param scope  The constructor's names.
   *
   * @returns The instance, or null.
   */
  const constructedBase = (
    node: t.Node,
    scope: ConstructorScope,
  ): Instance | null => {
    if (node.type === 'ThisExpression') return scope.self;
    if (node.type === 'Identifier') {
      const bound = scope.names.get(node.name);
      if (bound) return bound.kind === 'instance' ? bound.instance : null;
      return (
        instancesByName.get(node.name) ??
        classesByName.get(node.name)?.staticInstance ??
        null
      );
    }
    if (node.type !== 'MemberExpression') return null;
    const holder = constructedBase(node.object, scope);
    const name = nameOfKey(node.property, node.computed);
    if (!holder || name === null) return null;
    const field = constructedField(holder, name);
    return field?.kind === 'instance' ? field.instance : null;
  };

  /**
   * What reading a member of an instance gives while a constructor runs: the field's value so far.
   *
   * @param node  The member expression.
   * @param scope  The constructor's names.
   *
   * @returns The value, or null when the expression reads no instance.
   */
  const constructedMember = (
    node: t.MemberExpression,
    scope: ConstructorScope,
  ): Value | null => {
    const holder = constructedBase(node.object, scope);
    const name = nameOfKey(node.property, node.computed);
    if (!holder || name === null) return null;
    const field = constructedField(holder, name);
    if (!field) {
      throw refusal(
        `AOT: a constructor can only read fields, and "${memberDisplay(holder.display, name)}" isn't one yet`,
        'a constructor is worked out at build time: read a field set before this line, a parameter or a ' +
          'constant. Call methods and getters from a method.',
        node,
      );
    }
    if (field.kind === 'unset') {
      throw refusal(
        `AOT: "${memberDisplay(holder.display, name)}" is read before it has a value`,
        'give the field a starting value where it is declared.',
        node,
      );
    }
    if (field.kind === 'slot') {
      return {kind: 'expression', node: types.cloneNode(field.initial, true)};
    }
    return field;
  };

  /**
   * An expression in a constructor with each parameter, local and field it reads replaced by that one's value.
   *
   * @param node  The expression.
   * @param scope  The constructor's names.
   *
   * @returns The expression, which reads module names only.
   */
  const substituted = (node: t.Node, scope: ConstructorScope): t.Node => {
    const asExpression = (value: Value, at: t.Node): t.Expression => {
      if (value.kind !== 'expression') {
        throw refusal(
          'AOT: a constructor can only store an instance or a function in a field of its own',
          'write it straight into a field: this.bus = bus.',
          at,
        );
      }
      return types.cloneNode(value.node, true);
    };
    if (node.type === 'Identifier') {
      const bound = scope.names.get(node.name);
      return bound ? asExpression(bound, node) : node;
    }
    if (node.type === 'ThisExpression') {
      throw refusal(
        'AOT: a constructor can only use `this` to reach a field',
        'write this.field. A constructor is worked out at build time, so it can only set fields.',
        node,
      );
    }
    if (node.type === 'NewExpression' && newClassOf(node)) {
      throw refusal(
        'AOT: an instance made in a constructor must go straight into a field',
        'write this.bus = new Bus(), or pass the instance in.',
        node,
      );
    }
    if (node.type === 'MemberExpression') {
      const member = constructedMember(node, scope);
      if (member) return asExpression(member, node);
      return {
        ...node,
        object: substituted(node.object, scope),
        property: node.computed
          ? substituted(node.property, scope)
          : node.property,
      } as t.MemberExpression;
    }
    if (node.type === 'ObjectProperty') {
      return {
        ...node,
        shorthand: false,
        key: node.computed ? substituted(node.key, scope) : node.key,
        value: substituted(node.value, scope),
      } as t.ObjectProperty;
    }
    if (isFn(node)) return node;
    const copy = {...node} as unknown as Record<string, unknown>;
    for (const [key, child] of Object.entries(copy)) {
      if (key === 'loc' || key === 'extra') continue;
      if (Array.isArray(child)) {
        copy[key] = child.map(element =>
          element && typeof element.type === 'string'
            ? substituted(element, scope)
            : element,
        );
      } else if (
        child &&
        typeof (child as {type?: unknown}).type === 'string'
      ) {
        copy[key] = substituted(child as t.Node, scope);
      }
    }
    return copy as unknown as t.Node;
  };

  /**
   * The class a `new` makes an instance of, when the app declares it.
   *
   * @param node  The `new`.
   *
   * @returns The class, or undefined.
   */
  const newClassOf = (node: t.NewExpression): ClassRecord | undefined =>
    node.callee.type === 'Identifier'
      ? classesByName.get(node.callee.name)
      : undefined;

  /**
   * Works out an expression a constructor stores or passes on.
   *
   * @param node  The expression.
   * @param scope  The constructor's names.
   * @param display  What an instance it makes is reached by.
   *
   * @returns Its value.
   */
  const evaluated = (
    node: t.Expression,
    scope: ConstructorScope,
    display: string,
  ): Value => {
    if (node.type === 'ParenthesizedExpression') {
      return evaluated(node.expression, scope, display);
    }
    if (isFn(node)) return {kind: 'function', functionNode: node};
    if (node.type === 'NewExpression') {
      const classRecord = newClassOf(node);
      if (classRecord && scope.names.has(classRecord.name)) {
        throw refusal(
          `AOT: new ${classRecord.name}(…) in a constructor names a parameter or a const, not the class`,
          `the constructor has a "${classRecord.name}" of its own, which hides the class. Rename it.`,
          node,
        );
      }
      if (classRecord) {
        return {
          kind: 'instance',
          instance: instantiate(classRecord, node, scope, display),
        };
      }
    }
    if (node.type === 'Identifier' && scope.names.has(node.name)) {
      return scope.names.get(node.name)!;
    }
    const instance = constructedBase(node, scope);
    if (instance) return {kind: 'instance', instance};
    return {kind: 'expression', node: substituted(node, scope) as t.Expression};
  };

  /**
   * Stores a value in a field of the instance being constructed.
   *
   * @param holder  The instance.
   * @param name  The field.
   * @param value  The value.
   * @param node  Where it is set.
   */
  const setField = (
    holder: Instance,
    name: string,
    value: Value,
    node: t.Node,
  ): void => {
    holder.fields.set(
      name,
      value.kind === 'expression'
        ? {kind: 'slot', initial: value.node, node}
        : value,
    );
  };

  /**
   * Makes an instance, running its class's field initializers and constructor.
   *
   * @param classRecord  The class.
   * @param node  The `new`.
   * @param scope  The names its arguments read.
   * @param wanted  What it is reached by.
   *
   * @returns The instance.
   */
  const instantiate = (
    classRecord: ClassRecord,
    node: t.NewExpression,
    scope: ConstructorScope | null,
    wanted: string,
  ): Instance => {
    if (declaredAt.get(classRecord)! > place) {
      throw usedEarly(classRecord, node);
    }
    let display = wanted;
    for (let count = 2; displays.has(display); count++) {
      display = `${wanted}#${count}`;
    }
    displays.add(display);
    const instance: Instance = {
      display,
      classRecord,
      isStatic: false,
      fields: new Map(),
    };
    instances.push(instance);
    const outer = scope ?? {self: instance, names: new Map()};
    const constructorArguments = node.arguments.map((argument, index) => {
      if (argument.type === 'SpreadElement') {
        throw refusal(
          `AOT: new ${classRecord.name}(…) can't take a spread`,
          'pass each argument on its own.',
          argument,
        );
      }
      return evaluated(
        argument as t.Expression,
        outer,
        `${display}.argument${index + 1}`,
      );
    });
    if (constructing.includes(classRecord)) {
      throw refusal(
        `AOT: class ${classRecord.name} makes an instance of itself while it is constructed`,
        `each new ${classRecord.name}(…) would make another without end. Make the inner instance at module ` +
          'level and pass it to the constructor.',
        node,
      );
    }
    constructing.push(classRecord);
    construct(instance, classRecord, constructorArguments, node);
    constructing.pop();
    for (const [name, field] of instance.fields) {
      if (field.kind === 'unset') {
        throw refusal(
          `AOT: field "${name}" of ${classRecord.name} has no starting value`,
          `a field's slot is typed from what it starts as. Give it a value where it is declared, ${name} = 0, ` +
            'or in the constructor.',
          field.node,
        );
      }
    }
    return instance;
  };

  /**
   * Runs one class's part of a construction: its parent's first, then its own field initializers and constructor.
   *
   * @param instance  The instance being constructed.
   * @param classRecord  The class.
   * @param constructorArguments  What its constructor is given.
   * @param at  The `new`, for errors.
   */
  const construct = (
    instance: Instance,
    classRecord: ClassRecord,
    constructorArguments: Value[],
    at: t.Node,
  ): void => {
    const names = new Map<string, Value>();
    const scope: ConstructorScope = {self: instance, names};
    const initializeFields = (): void => {
      for (const field of classRecord.own.fields) {
        if (field.value) {
          setField(
            instance,
            field.name,
            evaluated(
              field.value,
              {self: instance, names: new Map()},
              `${instance.display}.${field.name}`,
            ),
            field.node,
          );
        } else if (!instance.fields.has(field.name)) {
          instance.fields.set(field.name, {kind: 'unset', node: field.node});
        }
      }
    };

    const constructorNode = classRecord.constructorNode;
    if (!constructorNode) {
      if (classRecord.parent) {
        construct(instance, classRecord.parent, constructorArguments, at);
      }
      initializeFields();
      return;
    }

    // TypeScript's `constructor(private bus: Bus)` sets a field of the parameter's name.
    const parameterFields: {name: string; node: t.Node}[] = [];
    constructorNode.params.forEach((parameter, index) => {
      let pattern: t.Node = parameter;
      const isField = pattern.type === 'TSParameterProperty';
      if (pattern.type === 'TSParameterProperty') pattern = pattern.parameter;
      const fallback =
        pattern.type === 'AssignmentPattern' ? pattern.right : null;
      if (pattern.type === 'AssignmentPattern') pattern = pattern.left;
      if (pattern.type !== 'Identifier') {
        throw refusal(
          `AOT: the constructor of ${classRecord.name} must take plain parameters`,
          'name each parameter: constructor(start, step) { … }.',
          parameter,
        );
      }
      // An argument of `undefined` takes the default, as one left out does.
      const passed = constructorArguments[index];
      const isUndefined =
        passed?.kind === 'expression' &&
        ((passed.node.type === 'Identifier' &&
          passed.node.name === 'undefined') ||
          (passed.node.type === 'UnaryExpression' &&
            passed.node.operator === 'void'));
      const given = fallback && isUndefined ? undefined : passed;
      if (!given && !fallback) {
        throw refusal(
          `AOT: new ${classRecord.name}(…) must be passed "${pattern.name}"`,
          'pass a value for each parameter that has no default.',
          at,
        );
      }
      names.set(
        pattern.name,
        given ??
          evaluated(fallback!, scope, `${instance.display}.${pattern.name}`),
      );
      if (isField) parameterFields.push({name: pattern.name, node: parameter});
    });

    let isInitialized = false;
    const initialize = (): void => {
      isInitialized = true;
      initializeFields();
      for (const {name, node} of parameterFields) {
        setField(instance, name, names.get(name)!, node);
      }
    };
    if (!classRecord.parent) initialize();

    for (const statement of constructorNode.body.body) {
      const fail = (): AotError =>
        refusal(
          `AOT: the constructor of ${classRecord.name} can only set fields`,
          'a constructor is worked out at build time: write this.field = value from constants, its ' +
            'parameters and other instances. Do anything else in a method, called from an effect.',
          statement,
        );

      if (statement.type === 'VariableDeclaration') {
        for (const declarator of statement.declarations) {
          if (declarator.id.type !== 'Identifier' || !declarator.init) {
            throw fail();
          }
          names.set(
            declarator.id.name,
            evaluated(
              declarator.init,
              scope,
              `${instance.display}.${declarator.id.name}`,
            ),
          );
        }
        continue;
      }
      if (statement.type !== 'ExpressionStatement') throw fail();
      const {expression} = statement;

      if (
        expression.type === 'CallExpression' &&
        expression.callee.type === 'Super'
      ) {
        if (isInitialized || !classRecord.parent) {
          throw refusal(
            `AOT: the constructor of ${classRecord.name} calls super(…) ${classRecord.parent ? 'twice' : 'with no class to extend'}`,
            'a constructor calls super(…) once, and only in a class that extends another.',
            statement,
          );
        }
        construct(
          instance,
          classRecord.parent!,
          expression.arguments.map((argument, index) => {
            if (argument.type === 'SpreadElement') {
              throw refusal(
                `AOT: super(…) in ${classRecord.name} can't take a spread`,
                'pass each argument on its own.',
                argument,
              );
            }
            return evaluated(
              argument as t.Expression,
              scope,
              `${instance.display}.argument${index + 1}`,
            );
          }),
          at,
        );
        initialize();
        continue;
      }

      if (
        expression.type !== 'AssignmentExpression' ||
        expression.left.type !== 'MemberExpression' ||
        expression.left.object.type !== 'ThisExpression' ||
        !isInitialized
      ) {
        throw fail();
      }
      const name = nameOfKey(
        expression.left.property,
        expression.left.computed,
      );
      if (name === null) throw fail();
      const display = `${instance.display}.${name}`;
      for (
        let owner: ClassRecord | null = instance.classRecord;
        owner;
        owner = owner.parent
      ) {
        if (!owner.own.setters.has(name) && !owner.own.getters.has(name)) {
          continue;
        }
        throw refusal(
          `AOT: the constructor of ${classRecord.name} sets "${name}", which is a getter or a setter`,
          'a constructor is worked out at build time, so it runs no setter. Set the field the setter keeps.',
          statement,
        );
      }
      if (expression.operator === '=') {
        setField(
          instance,
          name,
          evaluated(expression.right, scope, display),
          statement,
        );
        continue;
      }
      const operator = expression.operator.slice(0, -1);
      const isLogical =
        operator === '&&' || operator === '||' || operator === '??';
      setField(
        instance,
        name,
        evaluated(
          {
            type: isLogical ? 'LogicalExpression' : 'BinaryExpression',
            operator,
            left: expression.left,
            right: expression.right,
            loc: expression.loc,
          } as t.Expression,
          scope,
          display,
        ),
        statement,
      );
    }
    if (!isInitialized) {
      throw refusal(
        `AOT: the constructor of ${classRecord.name} never calls super(…)`,
        `${classRecord.name} extends ${classRecord.parent!.name}, so its constructor must call super(…) before it sets a field.`,
        constructorNode,
      );
    }
  };

  // Each class's statics and each instance, in the order the module makes them.
  const staticsMade = new Map<ClassRecord, Instance[]>();
  const instanceStatements = new Map<t.Statement, Instance[]>();
  for (const [statementPlace, statement] of program.body.entries()) {
    place = statementPlace;
    const declaration = declarationOf(statement);

    const record = declaration && classesByNode.get(declaration);
    if (record) {
      const self = record.staticInstance;
      const from = instances.length;
      instances.push(self);
      for (const field of record.statics.fields) {
        if (!field.value) {
          throw refusal(
            `AOT: static field "${field.name}" of ${record.name} has no starting value`,
            `a field's slot is typed from what it starts as: static ${field.name} = 0.`,
            field.node,
          );
        }
        setField(
          self,
          field.name,
          evaluated(
            field.value,
            {self, names: new Map()},
            `${record.name}.${field.name}`,
          ),
          field.node,
        );
      }
      // With the instances its static fields make.
      staticsMade.set(record, instances.slice(from));
      continue;
    }

    if (declaration?.type !== 'VariableDeclaration') continue;
    for (const declarator of declaration.declarations) {
      const classRecord =
        declarator.init?.type === 'NewExpression'
          ? newClassOf(declarator.init)
          : undefined;
      if (!classRecord) continue;
      if (
        declaration.kind !== 'const' ||
        declarator.id.type !== 'Identifier' ||
        declaration.declarations.length !== 1
      ) {
        throw refusal(
          `AOT: an instance of ${classRecord.name} must be a const of its own`,
          `write const name = new ${classRecord.name}(…); at module level.`,
          declarator,
        );
      }
      const from = instances.length;
      const instance = instantiate(
        classRecord,
        declarator.init as t.NewExpression,
        null,
        declarator.id.name,
      );
      instancesByName.set(declarator.id.name, instance);
      instancesByNode.set(declarator, instance);
      instanceStatements.set(statement, instances.slice(from));
    }
  }

  const writtenKeys = new Set<string>();
  // The fields kept as slots, once the fields are settled.
  let slotKeys: Set<string> | null = null;
  const helpers = new Map<string, PendingHelper>();
  const pending: PendingHelper[] = [];
  let temporaries = 0;

  /**
   * The helper a method of an instance is compiled as, made the first time it is asked for.
   *
   * @param target  The method.
   * @param role  Whether it is called, read as a getter or set as a setter.
   * @param functionNode  The method.
   *
   * @returns The helper's name.
   */
  const helperFor = (
    target: {holder: Instance; name: string; owner: ClassRecord | null},
    role: 'method' | 'get' | 'set',
    functionNode: MethodNode | FunctionNode,
  ): string => {
    const {holder, name, owner} = target;
    // An overridden method reached through `super` is a helper of its own.
    const resolved = holder.fields.has(name)
      ? null
      : memberFrom(holder, name, holder.classRecord, functionNode);
    const isOverridden =
      owner !== null &&
      resolved !== null &&
      'owner' in resolved &&
      resolved.owner !== owner;
    const display = `${holder.display}.${name}`;
    const helperName =
      display +
      (isOverridden ? `@${owner.name}` : '') +
      (role === 'set' ? '=' : '');
    if (helpers.has(helperName)) return helperName;

    const what =
      role === 'get' ? 'getter' : role === 'set' ? 'setter' : 'method';
    if (functionNode.generator) {
      throw refusal(
        `AOT: ${what} "${display}" is a generator`,
        'a method must run to its end without waiting.',
        functionNode,
      );
    }
    const copy = types.cloneNode(functionNode, true);
    copy.params = copy.params.filter(parameter => !isThisParameter(parameter));
    const helperFunction: FunctionNode =
      copy.type === 'ClassMethod' || copy.type === 'ClassPrivateMethod'
        ? ({
            type: 'FunctionExpression',
            id: null,
            params: copy.params,
            body: copy.body,
            async: false,
            generator: false,
            loc: copy.loc,
          } as t.FunctionExpression)
        : copy;
    const helper: PendingHelper = {
      declaration: {
        type: 'VariableDeclaration',
        kind: 'const',
        declarations: [
          {
            type: 'VariableDeclarator',
            id: identifier(helperName),
            init: helperFunction,
          } as t.VariableDeclarator,
        ],
        loc: functionNode.loc,
      } as t.VariableDeclaration,
      functionNode: helperFunction,
      holder,
      owner,
    };
    helpers.set(helperName, helper);
    methodNames.set(helperName, display);
    pending.push(helper);
    return helperName;
  };

  /**
   * A call to a helper made from a method.
   *
   * @param helperName  The helper.
   * @param callArguments  Its arguments.
   * @param from  The node it stands for.
   *
   * @returns The call.
   */
  const helperCall = (
    helperName: string,
    callArguments: t.Expression[],
    from: t.Node,
  ): t.CallExpression =>
    ({
      type: 'CallExpression',
      callee: identifier(helperName, from),
      arguments: callArguments,
      loc: from.loc,
      extra: {methodCall: true},
    }) as t.CallExpression;

  /**
   * The visitors that replace each read, write and call of an instance's members.
   *
   * @param baseOf  Finds the instance an expression names outright.
   * @param superOf  The instance and class `super` is read in, in a method.
   *
   * @returns The visitors.
   */
  const memberVisitors = (
    baseOf: BaseOf,
    superOf: {holder: Instance; owner: ClassRecord | null} | null,
  ) => {
    const targetOf = (
      node: t.Node,
      scope: NodePath['scope'],
    ): Target | null => {
      const base = baseOf(node, scope);
      if (base) return {kind: 'instance', instance: base};
      if (node.type !== 'MemberExpression') return null;
      const name = nameOfKey(node.property, node.computed);
      if (node.object.type === 'Super') {
        if (!superOf?.owner?.parent || name === null) return null;
        return memberFrom(superOf.holder, name, superOf.owner.parent, node);
      }
      const holder = targetOf(node.object, scope);
      if (holder?.kind !== 'instance') return null;
      if (name === null) {
        throw refusal(
          `AOT: a member of "${holder.instance.display}" is read by a computed name`,
          'name the field or method outright.',
          node,
        );
      }
      return memberOf(holder.instance, name, node);
    };

    /** The value a getter gives, or a refusal where the member has none. */
    const getterCall = (
      target: Target & {kind: 'accessor'},
      node: t.Node,
    ): t.CallExpression => {
      if (!target.getter) {
        throw refusal(
          `AOT: "${target.holder.display}.${target.name}" has a setter but no getter`,
          'add a getter to read it.',
          node,
        );
      }
      return helperCall(helperFor(target, 'get', target.getter), [], node);
    };

    /** Replaces an assignment or update, which must be a statement of its own or a `return`'s value. */
    const replaceWrite = (
      path: NodePath<t.AssignmentExpression | t.UpdateExpression>,
      writeOf: (value: t.Expression) => t.CallExpression,
      value: t.Expression,
      readOf: () => t.Expression,
      what: string,
      isAccessor: boolean,
    ): void => {
      const {node, parentPath} = path;
      if (
        parentPath.isExpressionStatement() ||
        (parentPath.isArrowFunctionExpression() && path.key === 'body')
      ) {
        path.replaceWith(writeOf(value));
        return;
      }
      if (!parentPath.isReturnStatement()) {
        throw refusal(
          `AOT: "${what}" must be set in a statement of its own`,
          'set the field on one line and read it on the next.',
          node,
        );
      }
      // `return this.id++` gives the value from before it, and `return ++this.id` the one after.
      const isPostfix = node.type === 'UpdateExpression' && !node.prefix;
      const kept = identifier(`${what}@before#${temporaries++}`, node);
      const keep = (init: t.Expression): t.VariableDeclaration =>
        ({
          type: 'VariableDeclaration',
          kind: 'const',
          declarations: [{type: 'VariableDeclarator', id: kept, init}],
          loc: node.loc,
        }) as t.VariableDeclaration;
      const run = (write: t.CallExpression): t.ExpressionStatement =>
        ({
          type: 'ExpressionStatement',
          expression: write,
          loc: node.loc,
        }) as t.ExpressionStatement;
      const give = (argument: t.Expression): t.ReturnStatement =>
        ({
          type: 'ReturnStatement',
          argument,
          loc: parentPath.node.loc,
        }) as t.ReturnStatement;
      let statements: t.Statement[];
      if (isPostfix) {
        statements = [keep(readOf()), run(writeOf(value)), give(kept)];
      } else if (isAccessor) {
        // A setter may keep another value, and the assignment still gives the one it was handed.
        statements = [
          keep(value),
          run(writeOf(types.cloneNode(kept))),
          give(types.cloneNode(kept)),
        ];
      } else {
        statements = [run(writeOf(value)), give(readOf())];
      }
      // The assignment's own parts are not visited again.
      path.skip();
      if (parentPath.listKey) {
        parentPath.replaceWithMultiple(statements);
      } else {
        parentPath.replaceWith({
          type: 'BlockStatement',
          body: statements,
          directives: [],
        } as t.BlockStatement);
      }
    };

    const visitWrite = (
      path: NodePath<t.AssignmentExpression | t.UpdateExpression>,
    ): void => {
      const {node} = path;
      const written =
        node.type === 'AssignmentExpression' ? node.left : node.argument;

      // The field written, and the path into it when it holds an object. In a list, the path is into the item
      // at an index: `this.todos[n].done`.
      let reached: t.Node = written;
      const objectPath: string[] = [];
      let itemIndex: t.Expression | null = null;
      let target = targetOf(reached, path.scope);
      while (!target && reached.type === 'MemberExpression') {
        const name = nameOfKey(reached.property, reached.computed);
        if (name === null) {
          if (itemIndex || reached.property.type === 'PrivateName') return;
          itemIndex = reached.property as t.Expression;
        } else if (itemIndex) {
          return;
        } else {
          objectPath.unshift(name);
        }
        reached = reached.object;
        target = targetOf(reached, path.scope);
      }
      if (!target || baseOf(reached, path.scope)) return;
      if (target.kind === 'instance' || target.kind === 'method') {
        const replaced =
          target.kind === 'instance'
            ? target.instance.display
            : memberDisplay(target.holder.display, target.name);
        throw refusal(
          `AOT: "${replaced}" can't be replaced`,
          target.kind === 'instance'
            ? 'a field that holds an instance keeps the one it is constructed with.'
            : 'a method is fixed when the class is compiled.',
          node,
        );
      }

      const field = target;
      const what = memberDisplay(field.holder.display, field.name);
      // Setting an inherited static through a subclass would give the subclass a field of its own.
      const through =
        reached.type === 'MemberExpression' && reached.object.type !== 'Super'
          ? targetOf(reached.object, path.scope)
          : null;
      if (
        field.kind === 'slot' &&
        through?.kind === 'instance' &&
        through.instance.isStatic &&
        through.instance !== field.holder
      ) {
        throw refusal(
          `AOT: static field "${what}" is set through ${through.instance.display}`,
          `${through.instance.display} inherits the field, and setting it there would make a second one. Set ${what}.`,
          node,
        );
      }
      if (itemIndex && field.kind !== 'slot') {
        throw refusal(
          `AOT: "${what}" is a getter, so an item of what it gives can't be set`,
          'set the field the getter reads.',
          node,
        );
      }
      // What the field holds now, down the path.
      const itemOf = (list: t.Expression): t.Expression =>
        ({
          type: 'MemberExpression',
          object: list,
          property: types.cloneNode(itemIndex!, true),
          computed: true,
          loc: written.loc,
        }) as t.MemberExpression;
      const readOf = (): t.Expression => {
        const whole: t.Expression =
          field.kind === 'slot'
            ? identifier(fieldKey(field.holder, field.name), reached)
            : getterCall(field, reached);
        const root = itemIndex ? itemOf(whole) : whole;
        return objectPath.reduce<t.Expression>(
          (object, name) =>
            ({
              type: 'MemberExpression',
              object,
              property: identifier(name),
              computed: false,
              loc: written.loc,
            }) as t.MemberExpression,
          root,
        );
      };

      // The value written: `x += e` is `x + e`, and `x++` is `x + 1`.
      let value: t.Expression;
      if (node.type === 'UpdateExpression') {
        value = {
          type: 'BinaryExpression',
          operator: node.operator === '++' ? '+' : '-',
          left: readOf(),
          right: {type: 'NumericLiteral', value: 1},
          loc: node.loc,
        } as t.BinaryExpression;
      } else if (node.operator === '=') {
        value = node.right;
      } else {
        const operator = node.operator.slice(0, -1);
        const isLogical =
          operator === '&&' || operator === '||' || operator === '??';
        value = {
          type: isLogical ? 'LogicalExpression' : 'BinaryExpression',
          operator,
          left: readOf(),
          right: node.right,
          loc: node.loc,
        } as t.Expression;
      }

      // A write into an object field sets the object, with the rest of it kept.
      const rootRead = (): t.Expression =>
        identifier(fieldKey(field.holder, field.name), reached);
      const setAt = (
        object: t.Expression,
        names: string[],
        given: t.Expression,
      ): t.Expression =>
        names.length === 0
          ? given
          : ({
              type: 'ObjectExpression',
              properties: [
                {type: 'SpreadElement', argument: object},
                {
                  type: 'ObjectProperty',
                  key: identifier(names[0]),
                  computed: false,
                  shorthand: false,
                  value: setAt(
                    {
                      type: 'MemberExpression',
                      object: types.cloneNode(object, true),
                      property: identifier(names[0]),
                      computed: false,
                    } as t.MemberExpression,
                    names.slice(1),
                    given,
                  ),
                },
              ],
              loc: node.loc,
            } as t.ObjectExpression);

      if (field.kind === 'accessor') {
        if (!field.setter) {
          throw refusal(
            `AOT: "${what}" has a getter but no setter`,
            'add a setter, or set the field the getter reads.',
            node,
          );
        }
        if (objectPath.length) {
          throw refusal(
            `AOT: "${what}" is a getter, so a field of what it gives can't be set`,
            'set the field the getter reads.',
            node,
          );
        }
        const setterName = helperFor(field, 'set', field.setter);
        replaceWrite(
          path,
          given => helperCall(setterName, [given], node),
          value,
          readOf,
          what,
          true,
        );
        return;
      }

      const key = fieldKey(field.holder, field.name);
      const list = (): t.Expression => identifier(key, reached);
      const call = (
        method: string,
        callArguments: t.Expression[],
      ): t.CallExpression =>
        ({
          type: 'CallExpression',
          callee: {
            type: 'MemberExpression',
            object: list(),
            property: identifier(method),
            computed: false,
          },
          arguments: callArguments,
          loc: node.loc,
        }) as t.CallExpression;
      // A list takes its new value whole: the item at n replaced, or the list cut to its new length.
      const starting = field.holder.fields.get(field.name);
      const startsAs =
        starting?.kind === 'slot' ? startOf(starting.initial) : null;
      const isLength =
        !itemIndex &&
        objectPath.length === 1 &&
        objectPath[0] === 'length' &&
        startsAs !== null &&
        startsAs.type !== 'ObjectExpression';
      if (itemIndex && startsAs?.type !== 'ArrayExpression') {
        throw refusal(
          `AOT: field "${what}" doesn't hold a list, so it can't be set by a computed key`,
          'set an item by index in a field that starts as an array, or a field of an object by its name.',
          node,
        );
      }
      if (isLength && startsAs?.type !== 'ArrayExpression') {
        throw refusal(
          `AOT: field "${what}" doesn't hold a list, so its length can't be set`,
          'set the length of a field that starts as an array.',
          node,
        );
      }
      const newValue = (given: t.Expression): t.Expression => {
        if (itemIndex) {
          return call('with', [
            types.cloneNode(itemIndex, true),
            setAt(itemOf(list()), objectPath, given),
          ]);
        }
        if (isLength) {
          return given.type === 'NumericLiteral' && given.value === 0
            ? ({type: 'ArrayExpression', elements: []} as t.ArrayExpression)
            : call('slice', [{type: 'NumericLiteral', value: 0}, given]);
        }
        return setAt(rootRead(), objectPath, given);
      };
      if (slotKeys && !slotKeys.has(key)) {
        throw refusal(
          `AOT: field "${what}" is set here, but nothing was seen to set it when the classes were compiled`,
          'set the field by its name: write the instance, a dot, then the field, with no casts between.',
          node,
        );
      }
      writtenKeys.add(key);
      replaceWrite(
        path,
        given =>
          ({
            type: 'CallExpression',
            callee: identifier(`${key}=`, node),
            arguments: [newValue(given)],
            loc: node.loc,
            extra: {fieldWrite: true},
          }) as t.CallExpression,
        value,
        readOf,
        what,
        false,
      );
    };

    return {
      AssignmentExpression: visitWrite,
      UpdateExpression: visitWrite,
      // Which instance a name holds never changes, so a hook doesn't depend on it: `useEffect(…, [service])`.
      CallExpression(path: NodePath<t.CallExpression>): void {
        const {callee} = path.node;
        // `this.todos.push(todo)` sets the field.
        if (
          callee.type === 'MemberExpression' &&
          LIST_CHANGES.has(nameOfKey(callee.property, callee.computed) ?? '')
        ) {
          const changed = targetOf(callee.object, path.scope);
          if (changed?.kind === 'slot') {
            const {parentPath} = path;
            if (
              !parentPath.isExpressionStatement() &&
              !(parentPath.isArrowFunctionExpression() && path.key === 'body')
            ) {
              const what = memberDisplay(changed.holder.display, changed.name);
              throw refusal(
                `AOT: ${what}.${nameOfKey(callee.property, callee.computed)}(…) changes the list, so it must be a ` +
                  'statement of its own',
                `call it on its own line, then read what you need: ${what}.length, say.`,
                path.node,
              );
            }
            writtenKeys.add(fieldKey(changed.holder, changed.name));
            path.node.extra = {...path.node.extra, fieldWrite: true};
          }
        }
        const hook =
          callee.type === 'Identifier'
            ? callee.name
            : callee.type === 'MemberExpression' &&
                callee.object.type === 'Identifier' &&
                callee.object.name === 'React'
              ? nameOfKey(callee.property, callee.computed)
              : null;
        const dependencies = path.node.arguments.at(-1);
        if (
          hook === null ||
          !DEPENDENCY_HOOKS.has(hook) ||
          path.node.arguments.length < 2 ||
          dependencies?.type !== 'ArrayExpression'
        ) {
          return;
        }
        dependencies.elements = dependencies.elements.filter(
          element =>
            !element ||
            element.type === 'SpreadElement' ||
            targetOf(element, path.scope)?.kind !== 'instance',
        );
      },
      // `const {count, bus} = counter` reads each field by its name.
      VariableDeclarator(path: NodePath<t.VariableDeclarator>): void {
        const {id, init} = path.node;
        if (id.type !== 'ObjectPattern' || !init) return;
        const target = targetOf(init, path.scope);
        if (target?.kind !== 'instance') return;
        const {scope} = path;
        path.replaceWithMultiple(
          id.properties.map(property => {
            const name =
              property.type === 'ObjectProperty'
                ? nameOfKey(property.key, property.computed)
                : null;
            if (property.type !== 'ObjectProperty' || name === null) {
              throw refusal(
                `AOT: instance "${target.instance.display}" can only be destructured by its fields' names`,
                'name each field: const {count, step} = counter.',
                property,
              );
            }
            if (property.value.type === 'AssignmentPattern') {
              throw refusal(
                `AOT: field "${name}" of instance "${target.instance.display}" can't take a default when destructured`,
                `a field always has a value, so drop the default: const {${name}} = ….`,
                property.value,
              );
            }
            return types.variableDeclarator(
              property.value as t.LVal,
              {
                type: 'MemberExpression',
                object: types.cloneNode(init, true),
                property: identifier(name, property.key),
                computed: false,
                loc: property.loc,
              } as t.MemberExpression,
            );
          }),
        );
        // The names are bound by the new declarations.
        scope.crawl();
      },
      MemberExpression(path: NodePath<t.MemberExpression>): void {
        const {node, parentPath} = path;
        const target = targetOf(node, path.scope);
        if (!target) return;
        if (target.kind === 'slot') {
          path.replaceWith(
            identifier(fieldKey(target.holder, target.name), node),
          );
          return;
        }
        if (target.kind === 'accessor') {
          path.replaceWith(getterCall(target, node));
          return;
        }
        if (target.kind === 'method') {
          const isCalled =
            parentPath.isCallExpression() && parentPath.node.callee === node;
          const display = `${target.holder.display}.${target.name}`;
          // A function kept in a field has its `this` already; a method read as a value would lose it.
          if (!isCalled && target.owner) {
            throw refusal(
              `AOT: method "${display}" is passed without being called`,
              `a method read on its own loses its \`this\`. Pass a function that calls it: () => ${display}().`,
              node,
            );
          }
          if (
            !isCalled &&
            target.functionNode.type === 'FunctionExpression' &&
            readsThis(target.functionNode.body)
          ) {
            throw refusal(
              `AOT: function "${display}" is passed without being called`,
              `a function read on its own loses its \`this\`. Write the field as an arrow: ${target.name} = () => { … }.`,
              node,
            );
          }
          const helperName = helperFor(target, 'method', target.functionNode);
          if (isCalled) {
            path.replaceWith(identifier(helperName, node));
            parentPath.node.extra = {
              ...parentPath.node.extra,
              methodCall: true,
            };
            return;
          }
          // Read as a value, it is a function that calls it.
          const parameters = target.functionNode.params
            .filter(parameter => !isThisParameter(parameter))
            .map((_, index) => identifier(`argument${index + 1}`, node));
          path.replaceWith({
            type: 'ArrowFunctionExpression',
            params: parameters,
            body: helperCall(
              helperName,
              parameters.map(parameter => identifier(parameter.name, node)),
              node,
            ),
            async: false,
            expression: true,
            loc: node.loc,
          } as t.ArrowFunctionExpression);
          return;
        }
        // An instance a field or an object holds, named on its own, is a value.
        escape(target.instance);
        path.replaceWith(identifier(valueKey(target.instance), node));
      },
    };
  };

  /**
   * What a module-level name holds, when that is an instance or an object written out that may hold one.
   *
   * @param node  The expression.
   * @param scope  Where it is read.
   *
   * @returns The instance, the object, or null.
   */
  const moduleValueOf = (
    node: t.Node,
    scope: NodePath['scope'],
  ): Instance | t.ObjectExpression | null => {
    const inner = unwrapped(node);
    if (inner.type === 'ObjectExpression') return inner;
    if (inner.type === 'MemberExpression') {
      const object = moduleValueOf(inner.object, scope);
      const name = nameOfKey(inner.property, inner.computed);
      if (!object || !('type' in object) || name === null) return null;
      const value = propertyOf(object, name);
      return value && moduleValueOf(value, scope.getProgramParent());
    }
    if (inner.type !== 'Identifier') return null;
    const binding = scope.getBinding(inner.name);
    const bound = binding?.path.node;
    if (!binding || !bound) return null;
    const named =
      instancesByNode.get(bound) ?? classesByNode.get(bound)?.staticInstance;
    if (named) return named;
    if (
      binding.kind !== 'const' ||
      binding.scope.block.type !== 'Program' ||
      bound.type !== 'VariableDeclarator' ||
      bound.id.type !== 'Identifier' ||
      !bound.init
    ) {
      return null;
    }
    return moduleValueOf(bound.init, binding.scope);
  };

  // Every use of an instance by its name, in the app and in the classes' own methods.
  const moduleVisitors = memberVisitors((node, scope) => {
    if (node.type === 'ObjectExpression') return null;
    const value = moduleValueOf(node, scope);
    return value && !('type' in value) ? value : null;
  }, null);
  traverse.cache.clear();
  traverse(ast, {
    Class(path) {
      if (classesByNode.has(path.node)) return;
      throw nestedClass(path.node);
    },
    // A constructor and the fields' starting values are worked out above.
    ClassProperty(path) {
      if (!isFn(path.node.value)) path.skip();
    },
    ClassPrivateProperty(path) {
      if (!isFn(path.node.value)) path.skip();
    },
    ClassMethod(path) {
      if (path.node.kind === 'constructor') path.skip();
    },
    NewExpression(path) {
      const {callee} = path.node;
      if (callee.type !== 'Identifier') return;
      const bound = path.scope.getBinding(callee.name)?.path.node;
      const classRecord = bound && classesByNode.get(bound);
      if (!classRecord) return;
      throw refusal(
        `AOT: new ${classRecord.name}(…) must be at module level`,
        `an instance made while the app runs would need a heap. Make it once, const name = new ` +
          `${classRecord.name}(…); at the top of a file, and use it from there.`,
        path.node,
      );
    },
    Identifier(path) {
      if (!path.isReferencedIdentifier()) return;
      const bound = path.scope.getBinding(path.node.name)?.path.node;
      const instance = bound && instancesByNode.get(bound);
      if (path.parentPath.isExportSpecifier()) return;
      const classRecord = bound && classesByNode.get(bound);
      if (
        classRecord &&
        path.key !== 'superClass' &&
        !path.findParent(parent => parent.isTypeScript())
      ) {
        throw refusal(
          `AOT: class ${classRecord.name} is used as a value`,
          `a class is compiled away. Make an instance at module level, new ${classRecord.name}(…), extend it, ` +
            'or read one of its static fields.',
          path.node,
        );
      }
      // Named on its own, it is a value: the compile folds which instance it is.
      if (instance) escape(instance);
    },
    ...moduleVisitors,
    VariableDeclarator(path) {
      if (instancesByNode.has(path.node)) {
        path.skip();
        return;
      }
      moduleVisitors.VariableDeclarator(path);
    },
  });

  /**
   * Replaces `this` in each helper asked for, which may ask for more.
   *
   * @returns The helpers' declarations.
   */
  const madeHelpers = (): t.Statement[] => {
    const made: t.Statement[] = [];
    for (let next = pending.shift(); next; next = pending.shift()) {
      const {declaration, functionNode, holder, owner} = next;
      made.push(declaration);
      traverse.cache.clear();
      traverse(types.file(types.program([declaration])), {
        Function(path) {
          if (path.node !== functionNode && !path.isArrowFunctionExpression()) {
            path.skip();
          }
        },
        ThisExpression(path) {
          throw refusal(
            'AOT: `this` can only be used to reach a field or a method',
            "write this.field or this.method(). A method can't pass its own instance on.",
            path.node,
          );
        },
        ...memberVisitors(
          node => (node.type === 'ThisExpression' ? holder : null),
          {holder, owner},
        ),
      });
    }
    traverse.cache.clear();
    return made;
  };
  const made = madeHelpers();

  // Module code the package never runs may not change a field.
  const membersNamed = (name: string): t.Node[] =>
    [...classesByName.values()]
      .flatMap(record => [record.own, record.statics])
      .flatMap(members => [
        members.methods.get(name),
        members.setters.get(name),
        members.fields.find(field => field.name === name && isFn(field.value))
          ?.value,
      ])
      .filter(member => member != null);
  const change = findModuleChange({
    program,
    helpers: made,
    instanceNames: new Set([
      ...instancesByName.keys(),
      ...classesByName.keys(),
    ]),
    separator: FIELD_SEPARATOR,
    isSettable: name =>
      instances.some(instance => instance.fields.has(name)) ||
      [...classesByName.values()].some(
        record =>
          record.own.setters.has(name) || record.statics.setters.has(name),
      ),
    holdsInstance: name =>
      instances.some(
        instance => instance.fields.get(name)?.kind === 'instance',
      ),
    isChanging: name => changesThis(name, membersNamed),
    membersNamed: (name, kind) =>
      kind === 'get'
        ? [...classesByName.values()].flatMap(record =>
            [record.own, record.statics].flatMap(
              members => members.getters.get(name) ?? [],
            ),
          )
        : [
            ...[...classesByName.values()].flatMap(record =>
              [record.own, record.statics].flatMap(
                members => members.methods.get(name) ?? [],
              ),
            ),
            ...instances.flatMap(instance => {
              const field = instance.fields.get(name);
              return field?.kind === 'function' ? [field.functionNode] : [];
            }),
          ],
  });
  if (change) {
    const isStore = instances.some(instance =>
      [...instance.fields].some(
        ([name, field]) =>
          fieldKey(instance, name) === change.field &&
          field.kind === 'slot' &&
          callbackStoreOf(
            field.initial,
            isCalledField(instance.classRecord, name),
          ) !== null,
      ),
    );
    // An object literal with methods has no class to name.
    const written = displayOf(change.written);
    const isObjectChange = instances.some(
      instance =>
        instance.classRecord.name.startsWith(OBJECT_CLASS) &&
        written.startsWith(`${instance.display}.`),
    );
    throw refusal(
      change.isCall
        ? `AOT: ${change.written} changes an instance at module level`
        : `AOT: "${displayOf(change.written).replace(/\.$/, '')}" is changed at module level`,
      "a package doesn't run module code when the app starts, so the change would be lost. " +
        (isStore
          ? 'Add the callback in an effect.'
          : change.field?.endsWith(`${FIELD_SEPARATOR}${LET_FIELD}`)
            ? 'Give the `let` its value where it is declared, or set it in an effect.'
            : isObjectChange
              ? 'Give the member its value where the object is written, or set it in an effect.'
              : 'Give the field its value in the class or through its constructor, or set it in an effect.'),
      change.node,
    );
  }

  // The classes and the instances are gone. A field nothing sets is a const where its instance was made.
  const settled = new Set<string>();
  const constantsOf = (made: Instance[]): t.Statement[] =>
    made.flatMap(instance =>
      [...instance.fields].flatMap(([name, field]): t.Statement[] => {
        if (field.kind !== 'slot') return [];
        const key = fieldKey(instance, name);
        // An empty array or Map, or a null that is called, holds callbacks.
        const stores = callbackStoreOf(
          field.initial,
          isCalledField(instance.classRecord, name),
        );
        if (stores === 'array') {
          settled.add(key);
          lowered.emptyLists.push({key, node: field.node});
          return [];
        }
        if (stores) {
          settled.add(key);
          lowered.stores.push({key, kind: stores, node: field.node});
          return [];
        }
        if (writtenKeys.has(key) || mayBeSet(instance, name)) {
          settled.add(key);
          lowered.states.body.push(
            slotDeclaration(key, field.initial, field.node),
          );
          return [];
        }
        lowered.constants.push({key, node: field.node});
        return [
          {
            type: 'VariableDeclaration',
            kind: 'const',
            declarations: [
              {
                type: 'VariableDeclarator',
                id: identifier(key),
                init: field.initial,
              },
            ],
            loc: field.node.loc,
          } as t.VariableDeclaration,
        ];
      }),
    );

  program.body = program.body.flatMap(statement => {
    const declaration = declarationOf(statement);
    const classRecord = declaration && classesByNode.get(declaration);
    if (classRecord) return constantsOf(staticsMade.get(classRecord)!);
    const madeHere = instanceStatements.get(statement);
    return madeHere ? constantsOf(madeHere) : [statement];
  });
  program.body.push(...made);
  slotKeys = settled;

  // An instance named on its own folds to itself, by the name it is reached by.
  const instancesByDisplay = new Map<string, Instance>();
  for (const instance of escaped) {
    instancesByDisplay.set(instance.display, instance);
    lowered.instances[valueKey(instance)] = new InstanceValue(instance.display);
  }
  for (const [name, instance] of instancesByName) {
    if (escaped.has(instance)) {
      lowered.instances[name] = lowered.instances[valueKey(instance)];
    }
  }

  lowered.resolve = (functionNode, names, constants, marks) => {
    // With no instance named on its own, none reaches a component but by its module name, replaced above.
    if (!escaped.size) return functionNode;
    const held = new Set(
      [...names].filter(
        name => hasBinding(constants, name) && holdsInstance(constants[name]),
      ),
    );
    const copy = cloneMarked(functionNode, marks);

    /** What a name the component binds, or a member of one, folds to. */
    const valueOf = (node: t.Node, scope: NodePath['scope']): unknown => {
      const inner = unwrapped(node);
      if (inner.type === 'MemberExpression') {
        const object = valueOf(inner.object, scope);
        const name = nameOfKey(inner.property, inner.computed);
        if (name === null) return undefined;
        // An instance a field of another holds.
        if (object instanceof InstanceValue) {
          const field = instancesByDisplay
            .get(object.display)
            ?.fields.get(name);
          return field?.kind === 'instance'
            ? lowered.instances[valueKey(field.instance)]
            : undefined;
        }
        return isContainer(object) && Object.hasOwn(object, name)
          ? (object as Record<string, unknown>)[name]
          : undefined;
      }
      if (inner.type !== 'Identifier') return undefined;
      const binding = scope.getBinding(inner.name);
      // A module's name.
      if (!binding) {
        return hasBinding(constants, inner.name)
          ? constants[inner.name]
          : undefined;
      }
      if (binding.scope.block === copy && held.has(inner.name)) {
        return constants[inner.name];
      }

      // A const made from one: `const service = props.service`, or a destructure of it.
      const bound = binding.path.node;
      if (
        binding.kind !== 'const' ||
        bound?.type !== 'VariableDeclarator' ||
        !bound.init
      ) {
        return undefined;
      }
      if (bound.id.type === 'Identifier') {
        return valueOf(bound.init, binding.path.scope);
      }
      if (bound.id.type !== 'ObjectPattern') return undefined;
      for (const property of bound.id.properties) {
        if (property.type !== 'ObjectProperty') continue;
        const target =
          property.value.type === 'AssignmentPattern'
            ? property.value.left
            : property.value;
        if (target.type !== 'Identifier' || target.name !== inner.name) {
          continue;
        }
        const object = valueOf(bound.init, binding.path.scope);
        const key = nameOfKey(property.key, property.computed);
        return isContainer(object) && key !== null && Object.hasOwn(object, key)
          ? (object as Record<string, unknown>)[key]
          : undefined;
      }
      return undefined;
    };

    /** `service?.field` with the `?.` taken off wherever what it guards is an instance, which is always there. */
    const unguarded = (
      node: t.Expression,
      scope: NodePath['scope'],
    ): {node: t.Expression; isPlain: boolean} => {
      if (node.type === 'OptionalMemberExpression') {
        const object = unguarded(node.object, scope);
        const isPlain =
          object.isPlain &&
          (!node.optional ||
            valueOf(object.node, scope) instanceof InstanceValue);
        return {
          node: {
            ...node,
            type: isPlain ? 'MemberExpression' : node.type,
            object: object.node,
          } as t.Expression,
          isPlain,
        };
      }
      if (node.type === 'OptionalCallExpression') {
        const callee = unguarded(node.callee, scope);
        const isPlain = callee.isPlain && !node.optional;
        return {
          node: {
            ...node,
            type: isPlain ? 'CallExpression' : node.type,
            callee: callee.node,
          } as t.Expression,
          isPlain,
        };
      }
      return {node, isPlain: true};
    };
    const visitGuarded = (
      path: NodePath<t.OptionalMemberExpression | t.OptionalCallExpression>,
    ): void => {
      const {node, isPlain} = unguarded(path.node, path.scope);
      if (isPlain) path.replaceWith(node);
    };

    /** Whether a name is a const made in a handler or a block from an instance, which nothing is left to hold. */
    const isInnerAlias = (name: string, scope: NodePath['scope']): boolean => {
      const binding = scope.getBinding(name);
      return (
        binding !== undefined &&
        binding.scope.block !== copy &&
        binding.kind === 'const' &&
        binding.path.node?.type === 'VariableDeclarator' &&
        binding.path.node.id.type === 'Identifier' &&
        valueOf(binding.path.node.id, scope) instanceof InstanceValue
      );
    };

    const statement: t.Statement =
      copy.type === 'FunctionDeclaration'
        ? copy
        : types.variableDeclaration('const', [
            types.variableDeclarator(types.identifier('component'), copy),
          ]);
    const visitors = memberVisitors((node, scope) => {
      const value = valueOf(node, scope);
      return value instanceof InstanceValue
        ? (instancesByDisplay.get(value.display) ?? null)
        : null;
    }, null);
    const aliases: NodePath[] = [];
    traverse.cache.clear();
    traverse(types.file(types.program([statement])), {
      ...visitors,
      OptionalMemberExpression: visitGuarded,
      OptionalCallExpression: visitGuarded,
      VariableDeclarator(path) {
        const {id} = path.node;
        if (id.type === 'Identifier' && isInnerAlias(id.name, path.scope)) {
          aliases.push(path);
          path.skip();
          return;
        }
        visitors.VariableDeclarator(path);
      },
      Identifier(path) {
        if (
          path.isReferencedIdentifier() &&
          isInnerAlias(path.node.name, path.scope)
        ) {
          const value = valueOf(path.node, path.scope) as InstanceValue;
          path.replaceWith(identifier(valueKey(value), path.node));
        }
      },
    });
    // Each use of such a const is replaced by now.
    for (const alias of aliases) alias.remove();
    program.body.push(...madeHelpers());
    return copy;
  };

  return lowered;
}

/**
 * Collects the slots of the fields an app sets, and checks each field nothing sets folded to a constant. A slot is
 * a state's in all but one way: setting it doesn't render again.
 *
 * @param lowered  What lowerClasses left.
 * @param scope  The module's compile-time scope, which takes each object field's reads.
 * @param caps  The compile's caps.
 * @param program  The module.
 *
 * @returns The fields' slots, by name and by setter.
 */
export function collectFields(
  lowered: LoweredClasses,
  scope: Scope,
  caps: Caps,
  program: t.Program,
): StateTable {
  for (const {key, node} of lowered.constants) {
    if (hasBinding(scope, key)) continue;
    throw refusal(
      key.endsWith(`${FIELD_SEPARATOR}${LET_FIELD}`)
        ? `AOT: the starting value of \`let ${displayOf(key)}\` must be a compile-time constant`
        : `AOT: the starting value of field "${displayOf(key)}" must be a compile-time constant`,
      key.endsWith(`${FIELD_SEPARATOR}${LET_FIELD}`)
        ? 'start a `let` that is set from a literal, or from a constant that is one.'
        : 'start a field from a literal, a constant or a constructor argument that is one.',
      node,
    );
  }

  // A list that starts from a constant array starts from its items.
  const starting = new Map<string, t.Expression>();
  for (const statement of lowered.states.body) {
    const {id, init} = (statement as t.VariableDeclaration).declarations[0];
    if (id.type !== 'ArrayPattern' || id.elements[0]?.type !== 'Identifier') {
      continue;
    }
    if (init?.type !== 'CallExpression') continue;
    const initial = init.arguments[0] as t.Expression;
    starting.set(id.elements[0].name, initial);
    if (unwrapped(initial).type === 'ArrayExpression') continue;
    let folded: unknown;
    try {
      folded = evalStatic(initial, scope);
    } catch {
      continue;
    }
    if (Array.isArray(folded)) {
      init.arguments[0] = {...types.valueToNode(folded), loc: initial.loc};
    }
  }

  // A field that starts as [] holds what it is given: callbacks, or values, whose kinds give its rows.
  const startsEmpty = new Set<string>();
  const samples = itemSamplesOf(
    program,
    new Set(lowered.emptyLists.map(({key}) => key)),
    scope,
    starting,
    methodOf,
    new Set(Object.keys(lowered.instances)),
  );
  for (const {key, node} of lowered.emptyLists) {
    const given = samples.get(key) ?? [];
    const callback = given.find(sample => sample.kind === 'function');
    const values = given.flatMap(sample =>
      sample.kind === 'value' ? [sample.value] : [],
    );
    if (callback && values.length) {
      throw refusal(
        `AOT: field "${displayOf(key)}" is given both callbacks and values`,
        'a field that starts as [] holds callbacks or values, not both. Keep each in a field of its own.',
        given.find(sample => sample.kind === 'value')!.node,
      );
    }
    if (!values.length) {
      lowered.stores.push({key, kind: 'array', node});
      continue;
    }
    const unknown = given.find(sample => sample.kind === 'unknown');
    if (unknown) {
      throw refusal(
        `AOT: can't tell what an item added to field "${displayOf(key)}" holds`,
        'the items added to a list that starts as [] give it its fields. Add an object of literals, states, ' +
          'constants and method arguments given those, or start the list with an item.',
        unknown.node,
      );
    }
    const distinct = [
      ...new Map(values.map(value => [JSON.stringify(value), value])).values(),
    ];
    lowered.states.body.push(
      slotDeclaration(
        key,
        {...types.valueToNode(distinct), loc: node.loc} as t.Expression,
        node,
      ),
    );
    startsEmpty.add(key);
  }

  let table: StateTable;
  try {
    table = collectState(lowered.states, scope, caps, '', program, program);
  } catch (error) {
    // collectState words its errors for a useState.
    const aot = error as AotError;
    if (typeof aot.message === 'string' && aot.message.startsWith('AOT:')) {
      const isLet = aot.message.includes(`${FIELD_SEPARATOR}${LET_FIELD}"`);
      aot.message = displayOf(aot.message)
        .replace('the initial value of state', 'the starting value of field')
        .replace(/\bstate "/, 'field "');
      if (isLet)
        aot.message = aot.message.replace(/field "([^"]*)"/, '`let $1`');
      aot.aotHint = `start a ${isLet ? '`let` that is set' : 'field'} from a number, a string, a boolean or an object of those, worked out from constants.`;
    }
    throw error;
  }

  // Its rows were worked out from what is added; it starts with none.
  for (const key of startsEmpty) {
    const record = table.byName.get(key);
    if (record?.kind === 'list') record.items = [];
  }
  // A state can start from a field, so what each starts as is kept.
  table.starting = new Map();
  for (const statement of lowered.states.body) {
    const {id, init} = (statement as t.VariableDeclaration).declarations[0];
    const key = ((id as t.ArrayPattern).elements[0] as t.Identifier).name;
    table.starting.set(
      key,
      startsEmpty.has(key)
        ? []
        : evalStatic(
            (init as t.CallExpression).arguments[0],
            withUndefined(scope),
            'boot',
          ),
    );
  }
  for (const record of [...table.byName.values(), ...table.bySetter.values()]) {
    record.field = true;
    record.name = displayOf(record.name);
  }
  return table;
}
