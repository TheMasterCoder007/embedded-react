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
 - List field items
 *
 * What a class field that starts as `[]` is given: callbacks, which make it a callback store, or values, whose kinds
 * make the rows of a list. Each item added is read where it is written, a method's parameter from what each call of
 * the method passes.
 ---------------------------------------------------------------------------------------------------------------------*/

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {traverse, types} from '@babel/core';
import {evalStatic} from './static-eval.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';
import type {Scope} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** How many calls deep a parameter is followed to what is passed. */
const MAX_DEPTH = 6;

/** The calls whose result is a string. */
const STRING_METHODS = new Set([
  'toFixed',
  'toString',
  'toUpperCase',
  'toLowerCase',
  'trim',
  'padStart',
  'padEnd',
  'slice',
  'substring',
  'repeat',
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What one item added to a list could be. */
export type ItemSample =
  | {kind: 'function'; node: t.Node}
  | {kind: 'value'; value: unknown; node: t.Node}
  | {kind: 'unknown'; node: t.Node};

/** An expression and where it is, for its names. */
interface Placed {
  node: t.Node;
  path: NodePath;
}

/** The program's calls, by what they call. */
interface Calls {
  /** Calls of a helper by its name: `store.add(title)`. */
  byHelper: Map<string, Placed[][]>;
  /** Calls of a method by its own name, on an instance that can't be followed: one from a context. */
  byMethod: Map<string, Placed[][]>;
}

/** A call of a method on something other than a module instance: `props.store.add(title)`. */
interface MemberCall {
  method: string;
  receiver: t.Expression;
  path: NodePath<t.CallExpression>;
  row: Placed[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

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
 * Whether a number sample is a fraction.
 *
 * @param value  The sample.
 *
 * @returns Whether it is.
 */
const isFraction = (value: unknown): boolean =>
  typeof value === 'number' && !Number.isInteger(value);

/**
 * Reads the items each field in a set is given across a program.
 *
 * @param program  The module, its classes compiled away.
 * @param keys  The fields' names, as the module now has them: `store::todos`.
 * @param scope  The module's compile-time scope.
 * @param starting  Each field's starting value, by name, for an item that reads another field.
 * @param methodOf  The method a helper was made from: `store.add`.
 * @param instanceNames  The module's instances that are named on their own, as a prop is given one.
 *
 * @returns Each field's samples.
 */
export function itemSamplesOf(
  program: t.Program,
  keys: Set<string>,
  scope: Scope,
  starting: Map<string, t.Expression>,
  methodOf: (helperName: string) => string | undefined,
  instanceNames: Set<string>,
): Map<string, ItemSample[]> {
  const added = new Map<string, Placed[]>([...keys].map(key => [key, []]));
  const calls: Calls = {byHelper: new Map(), byMethod: new Map()};
  const helperNames = new Set<string>();
  const memberCalls: MemberCall[] = [];
  const elements = new Map<string, NodePath<t.JSXOpeningElement>[]>();
  for (const statement of program.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declarator of statement.declarations) {
      if (
        declarator.id.type === 'Identifier' &&
        methodOf(declarator.id.name) !== undefined
      ) {
        helperNames.add(declarator.id.name);
      }
    }
  }
  const record = (
    map: Map<string, Placed[][]>,
    name: string,
    row: Placed[],
  ) => {
    if (!map.has(name)) map.set(name, []);
    map.get(name)!.push(row);
  };

  traverse.cache.clear();
  traverse(types.file(program), {
    CallExpression(path) {
      const {callee} = path.node;
      const argumentsOf = (): Placed[] =>
        path.node.arguments.map(argument => ({node: argument, path}));
      if (callee.type === 'Identifier') {
        // `store::todos=([...store::todos, todo])`: what the field is set to.
        const setterOf = callee.name.endsWith('=')
          ? callee.name.slice(0, -1)
          : null;
        if (setterOf && added.has(setterOf)) {
          added
            .get(setterOf)!
            .push(...newItemsOf(path.node.arguments[0], setterOf, path));
          return;
        }
        if (helperNames.has(callee.name)) {
          record(calls.byHelper, callee.name, argumentsOf());
        }
        return;
      }
      if (callee.type !== 'MemberExpression' || callee.computed) return;
      if (callee.property.type !== 'Identifier') return;
      const method = callee.property.name;
      // `store::todos.push(todo)`.
      if (
        callee.object.type === 'Identifier' &&
        added.has(callee.object.name) &&
        (method === 'push' || method === 'unshift')
      ) {
        added
          .get(callee.object.name)!
          .push(
            ...path.node.arguments
              .filter(argument => argument.type !== 'SpreadElement')
              .map(argument => ({node: argument, path})),
          );
        return;
      }
      memberCalls.push({
        method,
        receiver: callee.object,
        path,
        row: argumentsOf(),
      });
    },
    JSXOpeningElement(path) {
      const {name} = path.node;
      if (name.type !== 'JSXIdentifier') return;
      if (!elements.has(name.name)) elements.set(name.name, []);
      elements.get(name.name)!.push(path);
    },
  });

  // A call on a component's prop is a call on each instance the component is given.
  for (const {method, receiver, path, row} of memberCalls) {
    const instances = instancesOf(receiver, path, instanceNames, elements, 0);
    if (!instances) {
      record(calls.byMethod, method, row);
      continue;
    }
    for (const instance of instances) {
      record(calls.byHelper, `${instance}.${method}`, row);
    }
  }
  traverse.cache.clear();

  const reader = {scope, starting, calls, methodOf};
  return new Map(
    [...added].map(([key, items]) => [
      key,
      items.flatMap(item => samplesOf(item.node, item.path, reader, 0)),
    ]),
  );
}

/**
 * The module instances a method's receiver could be: a module constant, or a component's prop followed to what each
 * place the component is used passes.
 *
 * @param receiver  What the method is called on.
 * @param path  Where it is.
 * @param instanceNames  The module's instances that are named on their own.
 * @param elements  The program's JSX elements, by name.
 * @param depth  How many props have been followed to reach it.
 *
 * @returns The instances' names, none when it is not an instance, or null when it can't be followed.
 */
function instancesOf(
  receiver: t.Node,
  path: NodePath,
  instanceNames: Set<string>,
  elements: Map<string, NodePath<t.JSXOpeningElement>[]>,
  depth: number,
): Set<string> | null {
  if (depth >= MAX_DEPTH) return null;
  const node = unwrapped(receiver);
  let propName: string | null = null;
  let parameter: NodePath | null = null;
  if (node.type === 'Identifier') {
    const binding = path.scope.getBinding(node.name);
    if (!binding) {
      return new Set(instanceNames.has(node.name) ? [node.name] : []);
    }
    const declared = binding.path;
    if (binding.kind === 'param') {
      // `function Child({store})`.
      if (!declared.isObjectPattern()) return null;
      const property = declared.node.properties.find(
        entry =>
          entry.type === 'ObjectProperty' &&
          entry.value.type === 'Identifier' &&
          entry.value.name === node.name,
      ) as t.ObjectProperty | undefined;
      if (!property || property.computed) return null;
      if (property.key.type !== 'Identifier') return null;
      propName = property.key.name;
      parameter = declared;
    } else if (declared.isVariableDeclarator()) {
      const {id, init} = declared.node;
      if (!init || id.type !== 'Identifier') return null;
      const value = unwrapped(init);
      if (value.type === 'Identifier' || value.type === 'MemberExpression') {
        return instancesOf(value, declared, instanceNames, elements, depth + 1);
      }
      return value.type === 'CallExpression' ? null : new Set();
    } else {
      return null;
    }
  } else if (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.property.type === 'Identifier' &&
    node.object.type === 'Identifier'
  ) {
    // `props.store`.
    const binding = path.scope.getBinding(node.object.name);
    if (binding?.kind !== 'param' || !binding.path.isIdentifier()) return null;
    propName = node.property.name;
    parameter = binding.path;
  } else {
    return null;
  }

  const component = parameter.parentPath;
  if (!component?.isFunction()) return null;
  if (component.node.params[0] !== parameter.node) return null;
  const componentName = component.isFunctionDeclaration()
    ? component.node.id?.name
    : component.parentPath?.isVariableDeclarator() &&
        component.parentPath.node.id.type === 'Identifier'
      ? component.parentPath.node.id.name
      : undefined;
  const uses = componentName ? elements.get(componentName) : undefined;
  if (!uses?.length) return null;
  const instances = new Set<string>();
  for (const use of uses) {
    const attribute = use.node.attributes.find(
      entry =>
        entry.type === 'JSXSpreadAttribute' ||
        (entry.name.type === 'JSXIdentifier' && entry.name.name === propName),
    );
    if (!attribute || attribute.type === 'JSXSpreadAttribute') return null;
    const given = attribute.value;
    if (
      given?.type !== 'JSXExpressionContainer' ||
      given.expression.type === 'JSXEmptyExpression'
    ) {
      continue;
    }
    const found = instancesOf(
      given.expression,
      use,
      instanceNames,
      elements,
      depth + 1,
    );
    if (!found) return null;
    for (const instance of found) instances.add(instance);
  }
  return instances;
}

/**
 * The items a list's new value adds: those after `...list` in `[...list, item]`, or the one `with(n, item)` puts in.
 *
 * @param value  The new value.
 * @param key  The list's name.
 * @param path  Where it is.
 *
 * @returns The items.
 */
function newItemsOf(
  value: t.Node | undefined,
  key: string,
  path: NodePath,
): Placed[] {
  const node = value && unwrapped(value);
  // `store::todos.with(n, todo)`: an item replaced.
  if (
    node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === key &&
    node.callee.property.type === 'Identifier' &&
    node.callee.property.name === 'with' &&
    node.arguments[1]
  ) {
    return [{node: node.arguments[1], path}];
  }
  if (node?.type !== 'ArrayExpression') return [];
  return node.elements.flatMap(element => {
    if (!element) return [];
    if (element.type === 'SpreadElement') return [];
    return [{node: element, path}];
  });
}

/** What samplesOf reads names with. */
interface Reader {
  scope: Scope;
  starting: Map<string, t.Expression>;
  calls: Calls;
  methodOf: (helperName: string) => string | undefined;
}

/**
 * What an expression could be.
 *
 * @param expression  The expression.
 * @param path  Where it is, for its names.
 * @param reader  What names are read with.
 * @param depth  How many calls have been followed to reach it.
 *
 * @returns The samples: one, or one for each call that passes a parameter.
 */
function samplesOf(
  expression: t.Node,
  path: NodePath,
  reader: Reader,
  depth: number,
): ItemSample[] {
  const node = unwrapped(expression);
  const unknown: ItemSample[] = [{kind: 'unknown', node}];
  const value = (sample: unknown): ItemSample[] => [
    {kind: 'value', value: sample, node},
  ];
  const each = (part: t.Node) => samplesOf(part, path, reader, depth);
  /** The value a part could be, or null when any of what it could be is not a value. */
  const valueOf = (part: t.Node): {value: unknown} | null => {
    const samples = each(part);
    if (!samples.length) return null;
    if (samples.some(sample => sample.kind !== 'value')) return null;
    return {value: (samples[0] as {value: unknown}).value};
  };

  switch (node.type) {
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return [{kind: 'function', node}];
    case 'StringLiteral':
    case 'TemplateLiteral':
      return value('');
    case 'NumericLiteral':
      return value(node.value);
    case 'BooleanLiteral':
      return value(node.value);
    case 'NullLiteral':
      return value(null);
    case 'Identifier':
      return identifierSamples(node, path, reader, depth);
    case 'ObjectExpression': {
      const object: Record<string, unknown> = {};
      // An object is a value, but one with a field that can't be told can't be held.
      const unknownFields: ItemSample[] = [];
      for (const property of node.properties) {
        // An object spread from another item sets what it already has.
        if (property.type !== 'ObjectProperty' || property.computed) return [];
        const key =
          property.key.type === 'Identifier'
            ? property.key.name
            : property.key.type === 'StringLiteral'
              ? property.key.value
              : null;
        if (key === null) return [];
        const samples = each(property.value);
        if (!samples.length) return [];
        if (samples.some(sample => sample.kind === 'function')) {
          return [samples.find(sample => sample.kind === 'function')!];
        }
        const unknownField = samples.find(sample => sample.kind === 'unknown');
        if (unknownField) unknownFields.push(unknownField);
        const known = samples.find(sample => sample.kind === 'value');
        object[key] = known ? known.value : null;
      }
      return [...value(object), ...unknownFields];
    }
    case 'UnaryExpression':
      if (node.operator === '!') return value(false);
      if (node.operator === 'typeof') return value('');
      if (node.operator === '-' || node.operator === '+') {
        // A number keeps its kind; anything else gives a number whose kind can't be told.
        const operand = valueOf(node.argument);
        if (operand && typeof operand.value === 'number') {
          return value(operand.value);
        }
        if (operand && typeof operand.value === 'boolean') return value(0);
        return [...value(0), ...unknown];
      }
      return unknown;
    case 'BinaryExpression': {
      if (
        [
          '==',
          '===',
          '!=',
          '!==',
          '<',
          '<=',
          '>',
          '>=',
          'in',
          'instanceof',
        ].includes(node.operator)
      ) {
        return value(false);
      }
      const left = valueOf(node.left);
      const right = valueOf(node.right);
      if (node.operator === '+') {
        if (
          typeof left?.value === 'string' ||
          typeof right?.value === 'string'
        ) {
          return value('');
        }
      }
      // Arithmetic gives a number, but one whose kind can't be told when an operand can't be.
      if (!left || !right) return [...value(0), ...unknown];
      if (node.operator === '/') return value(0.5);
      return value(isFraction(left.value) || isFraction(right.value) ? 0.5 : 0);
    }
    case 'LogicalExpression':
    case 'ConditionalExpression': {
      const parts =
        node.type === 'LogicalExpression'
          ? [node.left, node.right]
          : [node.consequent, node.alternate];
      // A null branch leaves the item out; any other branch is what the item could be.
      const samples = parts.flatMap(each);
      const kept = samples.filter(
        sample => sample.kind !== 'value' || sample.value !== null,
      );
      return kept.length ? kept : samples;
    }
    case 'MemberExpression': {
      if (!node.computed && node.property.type === 'Identifier') {
        if (node.property.name === 'length') return value(0);
      }
      return folded(node, path, reader) ?? unknown;
    }
    case 'CallExpression': {
      const {callee} = node;
      if (callee.type === 'Identifier') {
        if (callee.name === 'String') return value('');
        if (callee.name === 'Number' || callee.name === 'parseFloat') {
          return value(0.5);
        }
        if (callee.name === 'parseInt') return value(0);
        if (callee.name === 'Boolean') return value(false);
      }
      if (
        callee.type === 'MemberExpression' &&
        !callee.computed &&
        callee.property.type === 'Identifier'
      ) {
        if (STRING_METHODS.has(callee.property.name)) return value('');
        if (
          callee.object.type === 'Identifier' &&
          callee.object.name === 'Math' &&
          !path.scope.hasBinding('Math')
        ) {
          return ['floor', 'ceil', 'round', 'trunc', 'sign'].includes(
            callee.property.name,
          )
            ? value(0)
            : value(0.5);
        }
      }
      return unknown;
    }
    default:
      return unknown;
  }
}

/**
 * A member of a module constant, folded: `Colors.red`, `Kind.Done`.
 *
 * @param node  The member.
 * @param path  Where it is.
 * @param reader  What names are read with.
 *
 * @returns Its sample, or null when it doesn't fold.
 */
function folded(
  node: t.Node,
  path: NodePath,
  reader: Reader,
): ItemSample[] | null {
  let root = node;
  while (root.type === 'MemberExpression') root = root.object;
  if (root.type !== 'Identifier') return null;
  const binding = path.scope.getBinding(root.name);
  if (binding && binding.scope.block.type !== 'Program') return null;
  try {
    const result = evalStatic(node, reader.scope);
    if (typeof result === 'function' || result === undefined) return null;
    return [{kind: 'value', value: result, node}];
  } catch {
    return null;
  }
}

/**
 * What a name could hold.
 *
 * @param node  The name.
 * @param path  Where it is.
 * @param reader  What names are read with.
 * @param depth  How many calls have been followed to reach it.
 *
 * @returns The samples.
 */
function identifierSamples(
  node: t.Identifier,
  path: NodePath,
  reader: Reader,
  depth: number,
): ItemSample[] {
  const unknown: ItemSample[] = [{kind: 'unknown', node}];
  // Another field, read through `this`: what it starts as.
  const starting = reader.starting.get(node.name);
  if (starting) {
    return samplesOf(starting, path, reader, depth);
  }
  const binding = path.scope.getBinding(node.name);
  if (!binding) {
    return node.name === 'undefined'
      ? [{kind: 'value', value: null, node}]
      : unknown;
  }
  const declared = binding.path;
  if (binding.kind === 'hoisted' && declared.isFunctionDeclaration()) {
    return [{kind: 'function', node}];
  }
  if (binding.kind === 'param') {
    return parameterSamples(node, binding.path, reader, depth);
  }
  if (!declared.isVariableDeclarator()) return unknown;
  const {id, init} = declared.node;
  if (!init) return unknown;
  if (id.type === 'Identifier') {
    return samplesOf(init, declared, reader, depth);
  }
  // `const [title] = useState('')`: what the state starts as.
  const call = unwrapped(init);
  if (
    id.type === 'ArrayPattern' &&
    id.elements[0]?.type === 'Identifier' &&
    id.elements[0].name === node.name &&
    call.type === 'CallExpression' &&
    call.callee.type === 'Identifier' &&
    call.callee.name === 'useState' &&
    call.arguments[0]
  ) {
    const initial = call.arguments[0];
    return isFunctionNode(initial)
      ? unknown
      : samplesOf(initial, declared, reader, depth);
  }
  return unknown;
}

/**
 * Whether a node is a function written in place.
 *
 * @param node  The node.
 *
 * @returns Whether it is.
 */
const isFunctionNode = (node: t.Node): boolean =>
  node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression';

/**
 * What a parameter could hold: what each call of its method passes. A parameter of anything else can't be told.
 *
 * @param node  The parameter's use.
 * @param parameterPath  The parameter.
 * @param reader  What names are read with.
 * @param depth  How many calls have been followed to reach it.
 *
 * @returns The samples.
 */
function parameterSamples(
  node: t.Identifier,
  parameterPath: NodePath,
  reader: Reader,
  depth: number,
): ItemSample[] {
  const unknown: ItemSample[] = [{kind: 'unknown', node}];
  const functionPath = parameterPath.parentPath;
  if (!functionPath?.isFunction() || depth >= MAX_DEPTH) return unknown;
  const index = (functionPath.node.params as t.Node[]).indexOf(
    parameterPath.node,
  );
  const declarator = functionPath.parentPath;
  if (
    index < 0 ||
    !declarator?.isVariableDeclarator() ||
    declarator.node.id.type !== 'Identifier'
  ) {
    return unknown;
  }
  const helperName = declarator.node.id.name;
  const method = reader.methodOf(helperName)?.split('.').at(-1);
  if (method === undefined) return unknown;
  const calls = [
    ...(reader.calls.byHelper.get(helperName) ?? []),
    ...(reader.calls.byMethod.get(method) ?? []),
  ];
  const samples = calls.flatMap(row => {
    const passed = row[index];
    if (!passed) return [];
    return samplesOf(passed.node, passed.path, reader, depth + 1);
  });
  return samples.length ? samples : unknown;
}
