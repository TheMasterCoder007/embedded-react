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
 * A component read from a constant table, `const Page = SCREENS[page];` then `<Page />`. Each such element becomes one
 * branch per entry, `page === 'home' ? <Home /> : page === 'about' ? <About /> : null`, before any other pass looks
 * at what the app renders.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {traverse, types} from '@babel/core';
import {aotError} from './diagnostics.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What `const Page = SCREENS[page] ?? Missing` picks from. */
interface Lookup {
  key: t.Expression;
  entries: Entry[];
  /** What shows for a key the table doesn't have, or null for nothing. */
  fallback: t.Identifier | null;
  /** Where the table is, whose names its entries read. */
  table: NodePath;
}

/** One component of a table, and the key it is under. */
interface Entry {
  key: t.Expression;
  component: t.Identifier;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * An error located at a node.
 *
 * @param node  Where it is.
 * @param message  The message.
 * @param hint  How to fix it.
 *
 * @returns The error.
 */
function refusal(node: t.Node, message: string, hint: string): AotError {
  const error = aotError(message, hint);
  if (node.loc) error.aotLoc = node.loc.start;
  return error;
}

/**
 * The entry's component.
 *
 * @param value  What the table holds.
 * @param table  The table.
 *
 * @returns Its name.
 */
function componentIn(
  value: t.Node | null | undefined,
  table: t.Node,
): t.Identifier {
  if (value?.type === 'Identifier' && /^[A-Z]/.test(value.name)) return value;
  throw refusal(
    value ?? table,
    'AOT: each entry of a table of components must name one',
    'write the component as a function of its own and name it in the table: {home: HomeScreen}.',
  );
}

/**
 * A table's components, with the key each is read by.
 *
 * @param table  The object or array.
 *
 * @returns The entries. A key written twice keeps its last.
 */
function entriesOf(table: t.ObjectExpression | t.ArrayExpression): Entry[] {
  if (table.type === 'ArrayExpression') {
    return table.elements.map((element, index) => ({
      key: types.numericLiteral(index),
      component: componentIn(element, table),
    }));
  }

  const entries: Entry[] = [];
  for (const property of table.properties) {
    if (property.type !== 'ObjectProperty') {
      throw refusal(
        property,
        'AOT: a table of components must list each of its entries',
        'write every entry as `key: Component`, with no spread or method.',
      );
    }
    const key =
      property.key.type === 'Identifier' && !property.computed
        ? types.stringLiteral(property.key.name)
        : (property.key as t.Expression);
    const entry = {key, component: componentIn(property.value, table)};
    const written = entries.findIndex(each =>
      types.isNodesEquivalent(each.key, key),
    );
    if (written < 0) entries.push(entry);
    else entries[written] = entry;
  }
  return entries;
}

/**
 * The table lookup a name is bound to.
 *
 * @param init  What the name is bound to.
 *
 * @returns The lookup, or null when it is something else.
 */
function lookupOf(init: NodePath): Lookup | null {
  const {node} = init;
  if (
    node.type === 'LogicalExpression' &&
    node.operator !== '&&' &&
    node.right.type === 'Identifier'
  ) {
    const lookup = lookupOf(init.get('left') as NodePath);
    return lookup && !lookup.fallback
      ? {...lookup, fallback: node.right}
      : null;
  }
  if (
    node.type !== 'MemberExpression' ||
    !node.computed ||
    node.object.type !== 'Identifier'
  ) {
    return null;
  }

  const binding = init.scope.getBinding(node.object.name);
  if (!binding?.constant || !binding.path.isVariableDeclarator()) return null;
  const table = binding.path.node.init;
  return table?.type === 'ObjectExpression' || table?.type === 'ArrayExpression'
    ? {
        key: node.property as t.Expression,
        entries: entriesOf(table),
        fallback: null,
        table: binding.path,
      }
    : null;
}

/**
 * Refuses an element where a name the lookup reads means something else, such as under a row that binds it again.
 *
 * @param read  What is read there.
 * @param from  Where it was written.
 * @param element  The element.
 * @param removed  The name the lookup was bound to, which goes with it.
 */
function checkSameNames(
  read: t.Node,
  from: NodePath,
  element: NodePath,
  removed: object,
): void {
  const names: string[] = [];
  const fields = new Set<t.Node>();
  types.traverseFast(read, node => {
    if (node.type === 'MemberExpression' && !node.computed) {
      fields.add(node.property);
    }
    if (node.type === 'Identifier' && !fields.has(node)) names.push(node.name);
  });
  for (const name of names) {
    let here = element.scope.getBinding(name);
    if (here === removed) here = here!.scope.parent.getBinding(name);
    if (here === from.scope.getBinding(name)) continue;
    throw refusal(
      element.node,
      `AOT: "${name}" names something else here, so the table's component can't be read`,
      'rename the closer one.',
    );
  }
}

/**
 * How deep a path is.
 *
 * @param path  The path.
 *
 * @returns Its depth.
 */
const depthOf = (path: NodePath): number => path.getAncestry().length;

/**
 * Writes each element of a component read from a constant table as one branch per entry.
 *
 * @param ast  The app.
 */
export function expandComponentTables(ast: t.File): void {
  traverse.cache.clear();
  traverse(ast, {
    VariableDeclarator(path) {
      const {id} = path.node;
      const init = path.get('init') as NodePath;
      if (id.type !== 'Identifier' || !/^[A-Z]/.test(id.name) || !init.node) {
        return;
      }
      const binding = path.scope.getBinding(id.name);
      if (!binding?.constant || binding.path !== path) return;
      const elements = binding.referencePaths.filter(
        reference =>
          reference.isJSXIdentifier() &&
          reference.parentPath?.isJSXOpeningElement(),
      );
      const lookup = elements.length ? lookupOf(init) : null;
      if (!lookup) return;
      const stray = binding.referencePaths.find(
        reference =>
          reference.isIdentifier() ||
          (reference.isJSXIdentifier() &&
            !reference.parentPath?.isJSXOpeningElement() &&
            !reference.parentPath?.isJSXClosingElement()),
      );
      if (stray) {
        throw refusal(
          stray.node,
          `AOT: "${id.name}" is a component read from a table, which can only be used as an element`,
          `write it as <${id.name} />, and test the key it is read by.`,
        );
      }

      // The innermost first, so one inside another is written out before its parent is copied.
      const uses = elements
        .map(reference => reference.parentPath!.parentPath as NodePath)
        .sort((left, right) => depthOf(right) - depthOf(left));
      for (const use of uses) {
        checkSameNames(lookup.key, path, use, binding);
        if (lookup.fallback) {
          checkSameNames(lookup.fallback, path, use, binding);
        }
        for (const {key, component} of lookup.entries) {
          checkSameNames(key, lookup.table, use, binding);
          checkSameNames(component, lookup.table, use, binding);
        }

        const element = use.node as t.JSXElement;
        const named = (component: t.Identifier): t.JSXElement => {
          const copy = types.cloneNode(element);
          copy.openingElement.name = {
            ...types.jsxIdentifier(component.name),
            loc: element.openingElement.name.loc,
          };
          if (copy.closingElement) {
            copy.closingElement.name = types.jsxIdentifier(component.name);
          }
          return copy;
        };
        const chain = lookup.entries.reduceRight<t.Expression>(
          (otherwise, {key, component}) => {
            const test = types.binaryExpression(
              '===',
              types.cloneNode(lookup.key),
              types.cloneNode(key),
            );
            test.loc = lookup.key.loc;
            const choice = types.conditionalExpression(
              test,
              named(component),
              otherwise,
            );
            choice.loc = element.loc;
            return choice;
          },
          lookup.fallback ? named(lookup.fallback) : types.nullLiteral(),
        );
        const {parentPath} = use;
        use.replaceWith(
          parentPath?.isJSXElement() ||
            parentPath?.isJSXFragment() ||
            parentPath?.isJSXAttribute()
            ? types.jsxExpressionContainer(chain)
            : chain,
        );
      }
      path.remove();
    },
  });
  traverse.cache.clear();
}
