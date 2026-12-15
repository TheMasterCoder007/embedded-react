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

// list-order.mts — `filter` and `sort` on a list. In a setter they change its rows in place; in render they make a
// list of the source's row numbers, which the update rebuilds.

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {shapeOf, walkedEntries, walkedKind} from './typing.mts';
import {aotError} from './diagnostics.mts';
import type {AotError} from './diagnostics.mts';
import {bindConst, declaredNames, isFn, memoHelperName} from './collect.mts';
import {patternNames} from './updaters.mts';
import {holdsFunction} from './helper-values.mts';
import {
  bindBuiltValue,
  buildsText,
  constantListOf,
  fieldType,
  lowerExprWide,
  lowerLocal,
} from './expressions.mts';
import {builtValueOf, unknownPick} from './picked-values.mts';
import {splitListOf} from './list-split.mts';
import {
  evalStatic,
  foldScope,
  hasBinding,
  RefusedValue,
  rethrowFoldLimit,
  setBinding,
} from './static-eval.mts';
import {INT} from './ir/types.mts';
import {nextRebuild} from './worked-values.mts';
import type * as t from '@babel/types';
import type {IrExpr} from './ir/expressions.mts';
import type {IrStmt} from './ir/statements.mts';
import type {Env, ListState, Local, OrderStep} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A function a list method is given, inline: its parameters and the value it returns. */
export interface ItemCallback {
  itemName?: string;
  indexName?: string;
  body: t.Expression;
}

/** A chain of filters and sorts on a list: `items.filter(…).toSorted(…)`. */
export interface ListChain {
  /** What the first step is called on. */
  base: t.Expression;
  steps: OrderStep[];
}

/** The rows a filter or sort visits. */
interface StepRows {
  /** The item at a position. */
  itemAt(position: Local): Local;
  /** What the code calls the list, for errors. */
  listName: string;
  /** The list the items are rows of. */
  source: ListState;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** One int field: a row number. */
const ROW_NUMBERS = {
  fields: [{key: '', path: [], kind: 'int' as const}],
  plain: true,
};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

let visits = 0;

/**
 * A local a filter or sort reads a row's index through. Each has a name no JS name can clash with.
 *
 * @returns The local.
 */
const visitLocal = (): Local => ({
  slotKind: 'int',
  name: `#visit${visits++}`,
  visit: true,
});

/**
 * The inline function a list method is given.
 *
 * @param node  The argument.
 * @param what  The call, for errors: `items.map`.
 *
 * @returns Its parameters and what it returns.
 */
export function itemCallback(
  node: t.Node | undefined,
  what: string,
): ItemCallback {
  if (!isFn(node)) {
    throw aotError(
      `AOT: ${what} needs an inline function`,
      `write the function in the call: ${what}((item, i) => …).`,
    );
  }
  const names = node.params.map(parameter => {
    if (parameter.type !== 'Identifier') {
      throw aotError(
        `AOT: ${what}'s function must name its parameters`,
        'name the item and its index, e.g. (item, i) => …, and read fields as item.done.',
      );
    }
    return parameter.name;
  });
  let {body} = node;
  if (body.type === 'BlockStatement') {
    const [statement] = body.body;
    if (
      body.body.length !== 1 ||
      statement.type !== 'ReturnStatement' ||
      !statement.argument
    ) {
      throw aotError(
        `AOT: ${what}'s function must return a single expression`,
        'return one value, e.g. (item, i) => (i === n ? {...item, done: true} : item).',
      );
    }
    body = statement.argument;
  }
  return {itemName: names[0], indexName: names[1], body};
}

/**
 * The method a call makes on an object: `x.filter(…)` gives `filter`.
 *
 * @param node  The expression.
 *
 * @returns The method and what it is called on, or null when it is no such call.
 */
function methodCall(
  node: t.Node,
): {method: string; object: t.Expression; call: t.CallExpression} | null {
  if (
    node.type !== 'CallExpression' ||
    node.callee.type !== 'MemberExpression' ||
    node.callee.computed ||
    node.callee.property.type !== 'Identifier'
  ) {
    return null;
  }
  return {
    method: node.callee.property.name,
    object: node.callee.object,
    call: node,
  };
}

/**
 * The list a `sort` sorts a copy of: `[...items]`, `items.slice()`, or the result of a filter or sort, which is a
 * copy already. `items.sort(…)` would sort the list itself.
 *
 * @param node  What `sort` is called on.
 *
 * @returns The list it copies, the node itself for a result that is a copy, or null when it is no copy.
 */
function copied(node: t.Expression): t.Expression | null {
  if (
    node.type === 'ArrayExpression' &&
    node.elements.length === 1 &&
    node.elements[0]?.type === 'SpreadElement'
  ) {
    return node.elements[0].argument;
  }
  const call = methodCall(node);
  if (
    call?.method === 'slice' &&
    (call.call.arguments.length === 0 ||
      (call.call.arguments.length === 1 &&
        call.call.arguments[0].type === 'NumericLiteral' &&
        call.call.arguments[0].value === 0))
  ) {
    return call.object;
  }
  if (
    call &&
    (call.method === 'filter' ||
      call.method === 'toSorted' ||
      call.method === 'sort')
  ) {
    return node;
  }
  return null;
}

/**
 * Reads a chain of filters and sorts: `items.filter(…)`, `items.toSorted(…)`, `[...items].sort(…)` and those
 * one after another.
 *
 * @param node  The expression.
 *
 * @returns The chain, or null when the expression is none.
 */
export function listChainOf(node: t.Node): ListChain | null {
  const steps: OrderStep[] = [];
  let current = node as t.Expression;
  for (;;) {
    const call = methodCall(current);
    if (!call) break;
    const [callback] = call.call.arguments;
    if (call.call.arguments.length > 1 || callback?.type === 'SpreadElement') {
      break;
    }
    if (call.method === 'filter' || call.method === 'toSorted') {
      steps.unshift({
        kind: call.method === 'filter' ? 'filter' : 'sort',
        callback,
        what: `.${call.method}`,
      });
      current = call.object;
      continue;
    }
    if (call.method !== 'sort') break;
    const list = copied(call.object);
    if (!list) {
      throw aotError(
        'AOT: sort() sorts the list itself, which would change state in place',
        'sort a copy: [...items].sort((a, b) => a.n - b.n), or items.toSorted((a, b) => a.n - b.n).',
      );
    }
    steps.unshift({kind: 'sort', callback, what: '.sort'});
    current = list;
  }
  if (!steps.length) return null;
  const name =
    current.type === 'Identifier' ? current.name : steps[0].what.slice(1);
  steps.forEach(step => {
    step.what = `${name}${step.what}`;
  });
  return {base: current, steps};
}

/**
 * An environment where a function's parameters name what a step binds them to.
 *
 * @param environment  The environment around the call.
 * @param bindings  Each parameter's name, if it has one, and its local.
 *
 * @returns The environment.
 */
function boundEnvironment(
  environment: Env,
  bindings: [string | undefined, Local][],
): Env {
  const locals = new Map(environment.locals);
  let {state} = environment;
  for (const [name, local] of bindings) {
    if (!name) continue;
    locals.set(name, local);
    if (state.has(name)) {
      state = new Map(state);
      state.delete(name);
    }
  }
  return {...environment, locals, state};
}

/**
 * What a filter's function keeps a row for: `item => !item.done`, `(item, i) => i < 3`.
 *
 * @param step  The filter.
 * @param rows  The rows it visits.
 * @param position  The row's index.
 *
 * @returns The test.
 */
function filterTest(step: OrderStep, rows: StepRows, position: Local): IrExpr {
  const {itemName, indexName, body} = itemCallback(step.callback, step.what);
  return lowerExprWide(
    body,
    boundEnvironment(step.environment!, [
      [itemName, rows.itemAt(position)],
      [indexName, position],
    ]),
  );
}

/**
 * A compare function's result with each `x || y` written `x ? x : y`, which gives the number JS does: a tie broken
 * by another field, `a.done - b.done || a.n - b.n`.
 *
 * @param node  The result.
 *
 * @returns It, rewritten.
 */
function keepsNumber(node: t.Expression): t.Expression {
  if (node.type !== 'LogicalExpression' || node.operator !== '||') {
    return node;
  }
  const left = keepsNumber(node.left);
  return {
    type: 'ConditionalExpression',
    test: left,
    consequent: left,
    alternate: keepsNumber(node.right),
    loc: node.loc,
  } as t.ConditionalExpression;
}

/**
 * What a sort's compare function gives two rows: above zero when the first goes after the second. With no function,
 * a list of strings sorts by UTF-16 code unit, as JS does; JS sorts any other list by its text, which a package doesn't.
 *
 * @param step  The sort.
 * @param rows  The rows it visits.
 * @param first  The first row's index.
 * @param second  The second row's index.
 *
 * @returns The order.
 */
function sortOrder(
  step: OrderStep,
  rows: StepRows,
  first: Local,
  second: Local,
): IrExpr {
  const {struct} = rows.source;
  if (!step.callback) {
    const [field] = struct.fields;
    if (!struct.plain || field.kind !== 'string') {
      throw aotError(
        `AOT: ${step.what}() needs a compare function`,
        'without one JS sorts by text, which a package does only for a list of strings. Pass one: ' +
          `${step.what}((a, b) => a.n - b.n).`,
      );
    }
    const read = (position: Local): IrExpr => ({
      kind: 'itemField',
      item: rows.itemAt(position),
      field,
      type: fieldType(field),
    });
    return {
      kind: 'stringOrder',
      left: read(first),
      right: read(second),
      type: INT,
    };
  }
  const callback = step.callback;
  if (!isFn(callback) || callback.params.length !== 2) {
    throw aotError(
      `AOT: ${step.what} needs an inline compare function of two items`,
      `write it in the call: ${step.what}((a, b) => a.n - b.n).`,
    );
  }
  const {itemName, indexName, body} = itemCallback(callback, step.what);
  const order = lowerExprWide(
    keepsNumber(body),
    boundEnvironment(step.environment!, [
      [itemName, rows.itemAt(first)],
      [indexName, rows.itemAt(second)],
    ]),
  );
  if (shapeOf(order) !== 'number' && shapeOf(order) !== 'bool') {
    throw aotError(
      `AOT: ${step.what}'s compare function must give a number`,
      'give a negative number when a goes first, a positive one when b does, and 0 to keep their order: ' +
        '(a, b) => a.n - b.n, or a.name.localeCompare(b.name).',
    );
  }
  return order;
}

/**
 * The statements that filter and sort a list's rows in place, one step after another.
 *
 * @param list  The list whose rows they change.
 * @param steps  The steps.
 * @param rows  The rows they visit.
 *
 * @returns The statements.
 */
export function orderStatements(
  list: ListState,
  steps: OrderStep[],
  rows: StepRows,
): IrStmt[] {
  return steps.map(step => {
    if (step.kind === 'filter') {
      const position = visitLocal();
      return {
        kind: 'filterItems',
        list,
        position,
        keep: filterTest(step, rows, position),
      };
    }
    const first = visitLocal();
    const second = visitLocal();
    return {
      kind: 'sortItems',
      list,
      first,
      second,
      order: sortOrder(step, rows, first, second),
    };
  });
}

/**
 * The tests and compare functions of a rebuild.
 *
 * @param statements  The rebuild.
 *
 * @returns What they work out.
 */
const testsOf = (statements: IrStmt[]): IrExpr[] =>
  statements.flatMap(statement =>
    statement.kind === 'fillOrder'
      ? statement.keep
        ? [statement.keep]
        : []
      : statement.kind === 'filterItems'
        ? [statement.keep]
        : statement.kind === 'sortItems'
          ? [statement.order]
          : [],
  );

/** What the walk of a test skips: where a value came from, and the lists an item reads, checked when they were made. */
const UNWALKED_KEYS = new Set([
  'source',
  'location',
  'list',
  'through',
  'struct',
]);

/** What a handler reads that the update, which rebuilds the list later, can't read as the handler did. */
const HANDLER_READS: Record<string, string> = {
  event: 'its event',
  gesture: 'its gesture',
  layout: 'its layout',
  ref: 'a ref',
  clock: 'the clock',
};

/**
 * Refuses a test that reads what the update can't work out as the code that made the list sees it: a handler's
 * locals, and in a handler, effect or timer its event, a ref or the clock too.
 *
 * @param tests  The tests.
 * @param what  The call, for errors.
 * @param environment  Where the list is made.
 */
function checkReads(tests: IrExpr[], what: string, environment: Env): void {
  const refuse = (read: string): never => {
    throw aotError(
      `AOT: ${what} in a handler, effect or timer can't read ${read}`,
      'a filtered or sorted list is worked out with the render, from state and props. Filter in the setter ' +
        'instead, or read the value into state first.',
    );
  };
  const seen = new Set<object>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach(walk);
      return;
    }
    const node = value as {local?: Local};
    const kind = walkedKind(value) as string | undefined;
    if (kind === 'local' && node.local) {
      const {local} = node;
      if (!local.list && !local.visit && !local.expression) {
        refuse("the handler's locals");
      }
    }
    if (environment.outsideRender && kind && kind in HANDLER_READS) {
      refuse(HANDLER_READS[kind]);
    }
    for (const [key, child] of walkedEntries(value)) {
      if (!UNWALKED_KEYS.has(key)) walk(child);
    }
  };
  tests.forEach(walk);
}

/**
 * The list a chain starts from: a list state or one worked out in render that a name holds, a split, or a constant
 * array.
 * A chain whose functions fold with a constant array folds whole, so it is no list here.
 *
 * @param chain  The chain.
 * @param node  The whole chain.
 * @param environment  The expression environment.
 *
 * @returns The list, or null.
 */
function baseListOf(
  chain: ListChain,
  node: t.Node,
  environment: Env,
): ListState | null {
  const {base} = chain;
  if (base.type === 'Identifier' && environment.state.has(base.name)) {
    const record = environment.state.get(base.name)!;
    return record.kind === 'list' ? record : null;
  }
  const split = splitListOf(base, environment);
  if (split) return split;
  const scope = foldScope(environment, environment.constants ?? {});
  const fold = (part: t.Node): {value: unknown} | null => {
    try {
      return {value: evalStatic(part, scope, 'boot')};
    } catch (error) {
      rethrowFoldLimit(error);
      return null;
    }
  };
  const array = fold(base)?.value;
  if (!Array.isArray(array) || fold(node)) return null;
  return constantListOf(array, base, environment);
}

/**
 * The list a filter or sort chain makes in render: the row numbers of its source that the filters keep, in the
 * order the sorts leave them, rebuilt by the update when what it reads changes. A chain on a list that is one
 * goes on from its steps. A split makes a list of its pieces.
 *
 * @param node  The chain.
 * @param environment  The expression environment.
 *
 * @returns The list, or null when the expression is no such chain.
 */
export function derivedListOf(
  node: t.Node,
  environment: Env,
): ListState | null {
  const split = splitListOf(node, environment);
  if (split) return split;
  const chain = listChainOf(node);
  if (!chain) return null;
  const base = baseListOf(chain, node, environment);
  if (!base) return null;
  if (base.handlerSplit) {
    throw aotError(
      `AOT: ${chain.steps[0].what} can't filter or sort a handler's split`,
      'a filtered or sorted list is worked out with the render, after the handler. Split and filter it in ' +
        'render instead: const kept = line.split(",").filter(…).',
    );
  }
  if (environment.inListRow) {
    throw aotError(
      `AOT: ${chain.steps[0].what} inside a list row isn't supported`,
      'filter or sort the list once, outside the rows: const visible = items.filter(…).',
    );
  }

  const lists = environment.derivedLists;
  if (!lists) {
    throw new Error('AOT internal: no table for filtered and sorted lists');
  }
  // Each instance of a component reads its own props, so it gets a list of its own.
  const key = `${environment.callbackPrefix ?? ''}${base.slotName}`;
  const known = lists.get(node)?.get(key);
  if (known) return known;

  // A list filtered or sorted already holds rows of its source; a split holds its own.
  const source = base.derived?.source ?? base;
  const steps = [
    ...(base.derived?.steps ?? []),
    ...chain.steps.map(step => ({...step, environment})),
  ];
  const count = [...lists.values()].reduce((sum, map) => sum + map.size, 0);
  const list: ListState = {
    kind: 'list',
    name: steps.at(-1)!.what,
    slotName: `o${count}_${source.name}`,
    setter: undefined,
    instancePrefix: environment.callbackPrefix,
    struct: ROW_NUMBERS,
    items: [],
    capacity: source.capacity,
    initialAt: node.loc?.start,
  };

  // The first filter fills the list with the rows it keeps; the steps after it change those in place.
  const listName = source.name;
  const fill = visitLocal();
  const [first, ...rest] = steps;
  const sourceRows: StepRows = {
    itemAt: position =>
      ({
        name: `${listName}[]`,
        struct: source.struct,
        list: source,
        index: {kind: 'local', local: position, type: INT},
      }) as Local,
    listName,
    source,
  };
  const orderRows: StepRows = {
    ...sourceRows,
    itemAt: position => ({
      ...sourceRows.itemAt(position),
      through: list,
    }),
  };
  const filtersFirst = first.kind === 'filter';
  const rebuild: IrStmt[] = [
    {
      kind: 'fillOrder',
      list,
      row: fill,
      keep: filtersFirst ? filterTest(first, sourceRows, fill) : null,
    },
    ...orderStatements(list, filtersFirst ? rest : steps, orderRows),
  ];
  const tests = testsOf(rebuild);
  checkReads(tests, chain.steps[0].what, environment);
  list.derived = {source, steps, rebuild, tests, order: nextRebuild()};

  if (!lists.has(node)) lists.set(node, new Map());
  lists.get(node)!.set(key, list);
  return list;
}

/**
 * The item a row of a list names: a row of its own, or for a filtered or sorted list, the source row it holds.
 *
 * @param list  The list.
 * @param item  Where the row is: `row` or `index`, `guarded`, and its name.
 *
 * @returns The item.
 */
export function rowItemOf(list: ListState, item: Local): Local {
  return list.derived?.source
    ? {
        ...item,
        struct: list.derived.source.struct,
        list: list.derived.source,
        through: list,
      }
    : {...item, struct: list.struct, list};
}

/**
 * Binds what a component's body works out in render, in the order the body has it, so each can read the ones before
 * it: its memos, the lists it filters, sorts or splits by name, and the arrays and objects it builds.
 *
 * @param body  The component's body.
 * @param memos  Its useMemo bindings.
 * @param environment  Its expression environment, which takes the bindings.
 */
export function bindRenderValues(
  body: t.BlockStatement | t.Expression,
  memos: Map<string, t.Expression>,
  environment: Env,
): void {
  if (body.type !== 'BlockStatement') return;
  for (const statement of body.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declarator of statement.declarations) {
      const {id} = declarator;
      let {init} = declarator;
      if (!init) continue;
      let memo = id.type === 'Identifier' ? memos.get(id.name) : undefined;
      if (memo && returnsHeldObject((id as t.Identifier).name, environment)) {
        throw aotError(
          `AOT: the useMemo "${(id as t.Identifier).name}" returns an object that holds a function from a block`,
          'write the function in the component and return the object at once: ' +
            'useMemo(() => ({count, bump}), [count]).',
        );
      }

      // An object that holds a function is kept as written for a provider, and its other fields bound. One spread
      // into another is written out there first, so the function isn't lost.
      let built = memo ?? (statement.kind === 'const' ? init : undefined);
      if (built?.type === 'ObjectExpression') {
        built = withHeldSpreads(built, environment);
        if (memo) memo = built;
        else init = built;
      }
      let held: t.ObjectExpression | undefined;
      const keepHeld = () => {
        if (!held || id.type !== 'Identifier') return;
        const reads = new Map(
          [...namesReadIn(held)].map(read => [
            read,
            bindingOf(read, environment),
          ]),
        );
        environment.heldObjects = new Map(environment.heldObjects).set(
          id.name,
          {node: held, bound: (environment.constants ?? {})[id.name], reads},
        );
      };
      if (
        id.type === 'Identifier' &&
        built?.type === 'ObjectExpression' &&
        built.properties.some(property => holdsFunction(property, environment))
      ) {
        held = built;
        const fields: t.ObjectExpression = {
          ...built,
          properties: built.properties.filter(
            property => !holdsFunction(property, environment),
          ),
        };
        if (memo) memo = fields;
        else init = fields;
      }

      if (memo) {
        bindMemo((id as t.Identifier).name, memo, environment);
        keepHeld();
        continue;
      }
      if (statement.kind !== 'const') continue;
      const method = methodCall(init)?.method;
      if (
        id.type === 'Identifier' &&
        (method === 'filter' ||
          method === 'toSorted' ||
          method === 'sort' ||
          method === 'split')
      ) {
        bindDerivedList(id.name, init, environment);
      } else {
        bindBuiltValue({...declarator, init}, environment);
        keepHeld();
        if (id.type === 'Identifier') {
          bindRenderConst(id.name, init, environment);
        }
      }
    }
  }
}

/**
 * The object built in render that holds a function, as written, that a name stands for where it is read: none where
 * the name is bound to something else, such as a list row.
 *
 * @param name  The name.
 * @param environment  The expression environment where it is read.
 *
 * @returns The object, or undefined.
 */
export function heldObjectNamed(
  name: string,
  environment: Env,
): t.ObjectExpression | undefined {
  const held = environment.heldObjects?.get(name);
  if (
    !held ||
    environment.locals.has(name) ||
    environment.state.has(name) ||
    (environment.constants ?? {})[name] !== held.bound
  ) {
    return undefined;
  }
  for (const [read, binding] of held.reads) {
    const here = bindingOf(read, environment);
    if (here.some((bound, index) => bound !== binding[index])) {
      throw aotError(
        `AOT: the object "${name}" reads "${read}", which names something else where "${name}" is used`,
        `rename one of the two "${read}"s.`,
      );
    }
  }
  return held.node;
}

const UNBOUND = Symbol('unbound');

/**
 * What a name is bound to in an environment, from each table that can bind it.
 *
 * @param name  The name.
 * @param environment  The expression environment.
 *
 * @returns The bindings.
 */
function bindingOf(name: string, environment: Env): unknown[] {
  const constants = environment.constants ?? {};
  return [
    environment.locals.get(name),
    environment.state.get(name),
    environment.functions?.get(name),
    environment.functionProps?.get(name),
    environment.passed?.get(name),
    environment.helpers.get(name),
    environment.callbacks.get(name),
    hasBinding(constants, name) ? constants[name] : UNBOUND,
  ];
}

/**
 * The names an expression reads from where it is written: not those its own functions bind.
 *
 * @param root  The expression.
 *
 * @returns The names.
 */
function namesReadIn(root: t.Node): Set<string> {
  const names = new Set<string>();
  const skipped = new Set([
    'loc',
    'start',
    'end',
    'extra',
    'leadingComments',
    'trailingComments',
    'innerComments',
    'typeAnnotation',
    'returnType',
    'typeParameters',
    'typeArguments',
    'label',
  ]);
  const visit = (node: t.Node, bound: Set<string>): void => {
    switch (node.type) {
      case 'Identifier':
        if (!bound.has(node.name)) names.add(node.name);
        return;
      case 'MemberExpression':
      case 'OptionalMemberExpression':
        visit(node.object, bound);
        if (node.computed) visit(node.property, bound);
        return;
      case 'ObjectProperty':
        if (node.computed) visit(node.key, bound);
        visit(node.value, bound);
        return;
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
      case 'FunctionDeclaration':
      case 'ObjectMethod': {
        if (node.type === 'ObjectMethod' && node.computed) {
          visit(node.key, bound);
        }
        const inner = new Set(bound);
        for (const parameter of node.params) {
          for (const parameterName of patternNames(parameter)) {
            inner.add(parameterName);
          }
        }
        if ('id' in node && node.id) inner.add(node.id.name);
        if (node.body.type === 'BlockStatement') {
          for (const declared of declaredNames(node.body.body)) {
            inner.add(declared);
          }
        }
        visit(node.body, inner);
        return;
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (skipped.has(key)) continue;
      for (const child of Array.isArray(value) ? value : [value]) {
        if (child && typeof child === 'object' && 'type' in child) {
          visit(child as t.Node, bound);
        }
      }
    }
  };
  visit(root, new Set());
  return names;
}

/**
 * An object with each spread of an object that holds a function written out in its place, and only the last
 * property of each key kept.
 *
 * @param object  The object.
 * @param environment  The expression environment where it is written.
 *
 * @returns The object, or the same one when it spreads none.
 */
export function withHeldSpreads(
  object: t.ObjectExpression,
  environment: Env,
): t.ObjectExpression {
  const properties = object.properties.flatMap(property => {
    const held =
      property.type === 'SpreadElement' &&
      property.argument.type === 'Identifier'
        ? heldObjectNamed(property.argument.name, environment)
        : undefined;
    return held ? held.properties : [property];
  });
  const kept = lastKeysOnly(properties);
  return kept.length === object.properties.length &&
    kept.every((property, index) => property === object.properties[index])
    ? object
    : {...object, properties: kept};
}

/**
 * An object's properties with only the last of each key kept, as in JavaScript.
 *
 * @param properties  The properties.
 *
 * @returns The properties kept.
 */
export function lastKeysOnly(
  properties: t.ObjectExpression['properties'],
): t.ObjectExpression['properties'] {
  const keyOf = (property: t.ObjectExpression['properties'][number]) =>
    property.type === 'SpreadElement'
      ? null
      : property.key.type === 'StringLiteral'
        ? property.key.value
        : property.key.type === 'Identifier' && !property.computed
          ? property.key.name
          : null;
  const lastAt = new Map<string, number>();
  properties.forEach((property, index) => {
    const key = keyOf(property);
    if (key !== null) lastAt.set(key, index);
  });
  return properties.filter((property, index) => {
    const key = keyOf(property);
    return key === null || lastAt.get(key) === index;
  });
}

/**
 * Whether a useMemo with a block body returns an object that holds a function.
 *
 * @param name  The memo's name.
 * @param environment  The component's expression environment.
 *
 * @returns True when it does.
 */
function returnsHeldObject(name: string, environment: Env): boolean {
  const body = environment.helpers?.get(memoHelperName(name))?.body;
  if (body?.type !== 'BlockStatement') return false;
  const written = new Set<string>();
  for (const statement of body.body) {
    if (statement.type === 'FunctionDeclaration' && statement.id) {
      written.add(statement.id.name);
    }
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declarator of statement.declarations) {
      if (declarator.id.type === 'Identifier' && isFn(declarator.init)) {
        written.add(declarator.id.name);
      }
    }
  }
  return body.body.some(
    statement =>
      statement.type === 'ReturnStatement' &&
      statement.argument?.type === 'ObjectExpression' &&
      statement.argument.properties.some(
        property =>
          holdsFunction(property, environment) ||
          (property.type === 'ObjectProperty' &&
            property.value.type === 'Identifier' &&
            written.has(property.value.name)),
      ),
  );
}

/**
 * Folds a memo, or inlines its expression at each use: no cache is needed, since the update re-applies what reads a
 * changed state.
 *
 * @param name  The memo's name.
 * @param expression  Its expression.
 * @param environment  The component's environment, which takes the binding.
 */
function bindMemo(
  name: string,
  expression: t.Expression,
  environment: Env,
): void {
  const scope = environment.constants;
  try {
    setBinding(
      scope,
      name,
      bindConst(name, evalStatic(expression, scope, 'boot')),
    );
    return;
  } catch (error) {
    rethrowFoldLimit(error);
  }

  if (bindDerivedList(name, expression, environment)) return;
  const built = builtValueOf(expression, environment);
  if (built) {
    setBinding(scope, name, built);
    return;
  }
  const unknown = unknownPick(expression, environment);
  if (unknown) throw unknown.error();
  environment.locals.set(name, lowerLocal(expression, environment));
  delete scope[name]; // a runtime binding beats a module const of its name in every fold
}

/**
 * Binds a `const` of a component body worked out from state, props and other such consts: every read of it is its
 * expression, as a memo's is. One that builds text is built where it is shown; one that can't be worked out is
 * refused by name where it is read.
 *
 * @param name  The const's name.
 * @param init  What it is set to.
 * @param environment  The component's environment, which takes the binding.
 */
function bindRenderConst(
  name: string,
  init: t.Expression,
  environment: Env,
): void {
  const scope = environment.constants;
  if (
    hasBinding(scope, name) ||
    environment.locals.has(name) ||
    environment.state.has(name) ||
    environment.helpers.has(name) ||
    environment.callbacks.has(name) ||
    environment.refs?.has(name) ||
    environment.animations?.has(name) ||
    environment.pans?.has(name) ||
    environment.heldObjects?.has(name) ||
    !mayBeWorkedOut(init)
  ) {
    return;
  }
  if (buildsText(init, environment)) {
    setBinding(
      scope,
      name,
      new RefusedValue(
        `AOT: the const "${name}" builds text, which can only be shown`,
        'show it in a <Text>, or set a string state or a <TextInput value> with it.',
        {node: init, environment},
      ),
    );
    return;
  }
  try {
    environment.locals.set(name, lowerLocal(init, environment));
  } catch (error) {
    rethrowFoldLimit(error);
    const reason = (error as Error).message.replace(/^AOT: /, '');
    setBinding(
      scope,
      name,
      new RefusedValue(
        `AOT: the const "${name}" can't be worked out as the app runs: ${reason}`,
        (error as AotError).aotHint ??
          'work it out from state, props and other consts with numbers, booleans and strings.',
      ),
    );
  }
}

/**
 * Whether an expression may be a number, a boolean or a string worked out as the app runs: not a function, an
 * element, a hook, an instance or an array or object, which are bound elsewhere.
 *
 * @param expression  The expression.
 *
 * @returns True when it may be.
 */
function mayBeWorkedOut(expression: t.Expression): boolean {
  let root: t.Node = expression;
  while (
    root.type === 'TSAsExpression' ||
    root.type === 'TSSatisfiesExpression' ||
    root.type === 'TSNonNullExpression' ||
    root.type === 'ParenthesizedExpression' ||
    root.type === 'MemberExpression'
  ) {
    root = root.type === 'MemberExpression' ? root.object : root.expression;
  }
  if (
    isFn(root) ||
    root.type === 'NewExpression' ||
    root.type === 'ObjectExpression' ||
    root.type === 'ArrayExpression' ||
    root.type === 'AwaitExpression' ||
    holdsElement(expression)
  ) {
    return false;
  }
  if (root.type !== 'CallExpression') return true;
  const callee = root.callee;
  const calleeName =
    callee.type === 'Identifier'
      ? callee.name
      : callee.type === 'MemberExpression' &&
          callee.property.type === 'Identifier'
        ? callee.property.name
        : '';
  const owner =
    callee.type === 'MemberExpression' && callee.object.type === 'Identifier'
      ? callee.object.name
      : '';
  return (
    !/^use[A-Z0-9]/.test(calleeName) &&
    owner !== 'Animated' &&
    owner !== 'PanResponder' &&
    owner !== 'StyleSheet'
  );
}

/**
 * Whether an expression holds an element anywhere.
 *
 * @param node  The expression.
 *
 * @returns True when it does.
 */
function holdsElement(node: t.Node): boolean {
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return true;
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'extra' || key.endsWith('Comments')) continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (
        child &&
        typeof child === 'object' &&
        'type' in child &&
        holdsElement(child as t.Node)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Binds a name to the list it filters or sorts in render, which reads then find as a list.
 *
 * @param name  The name.
 * @param expression  What it is bound to.
 * @param environment  The component's environment, whose state table takes it.
 *
 * @returns Whether it named such a list.
 */
export function bindDerivedList(
  name: string,
  expression: t.Expression,
  environment: Env,
): boolean {
  const list = derivedListOf(expression, environment);
  if (!list) return false;
  environment.state = new Map(environment.state).set(name, list);
  delete environment.constants?.[name];
  return true;
}
