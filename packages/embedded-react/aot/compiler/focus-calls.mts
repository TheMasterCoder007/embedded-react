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
 * @file compiler/focus-calls.mts
 * @brief Finds each `focus(ref.current)` and `blur()`, by the package's own exports, and lowers them.
 */

import {traverse} from '@babel/core';
import {aotError} from './diagnostics.mts';
import type {NodePath} from '@babel/core';
import type * as t from '@babel/types';
import type {IrBlurFocus, IrFocus} from './ir/statements.mts';
import type {Env} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The package focus and blur are imported from. */
const PACKAGE = 'embedded-react';

/** What a `focus(…)` is rewritten to call. Not a name JS allows, so no binding of the app's is one. */
export const FOCUS_CALL = '#focus';

/** What a `blur()` is rewritten to call. */
export const BLUR_CALL = '#blur';

const CALLS: Record<string, string> = {focus: FOCUS_CALL, blur: BLUR_CALL};

const HINT =
  'call it as focus(button.current), where button is a useRef() on the node to focus, and blur() to drop ' +
  'the focus.';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The package export a name stands for where it is read, when that is focus or blur. A local, a prop or a state of
 * that name hides the import.
 *
 * @param path  Where the name is read.
 *
 * @returns 'focus', 'blur' or null.
 */
function focusExport(path: NodePath<t.Identifier>): string | null {
  const binding = path.scope.getBinding(path.node.name);
  const specifier = binding?.path.node;
  const declaration = binding?.path.parent;
  if (
    specifier?.type !== 'ImportSpecifier' ||
    declaration?.type !== 'ImportDeclaration' ||
    declaration.source.value !== PACKAGE
  ) {
    return null;
  }
  const {imported} = specifier;
  const exported =
    imported.type === 'Identifier' ? imported.name : imported.value;
  return Object.hasOwn(CALLS, exported) ? exported : null;
}

/**
 * Rewrites every `focus(…)` and `blur()` to a call of FOCUS_CALL or BLUR_CALL, by whatever name they are imported.
 *
 * @param ast  The parsed file, rewritten in place.
 *
 * @throws An AotError for a focus or blur that is not called.
 */
export function rewriteFocusCalls(ast: t.File): void {
  traverse.cache.clear();
  traverse(ast, {
    Identifier(path) {
      if (!path.isReferencedIdentifier()) return;
      const exported = focusExport(path);
      if (!exported) return;
      const call = path.parent;
      if (call.type !== 'CallExpression' || call.callee !== path.node) {
        const error = aotError(`AOT: ${exported} can only be called`, HINT);
        if (path.node.loc) error.aotLoc = path.node.loc.start;
        throw error;
      }
      call.callee = {
        type: 'Identifier',
        name: CALLS[exported],
        loc: path.node.loc,
      } as t.Identifier;
      path.skip();
    },
  });
  traverse.cache.clear();
}

/**
 * Whether an expression is a call of one of the rewritten names.
 *
 * @param node  The expression.
 * @param name  FOCUS_CALL or BLUR_CALL.
 *
 * @returns True when it is.
 */
export function isFocusCall(
  node: t.Node | null | undefined,
  name: string,
): boolean {
  return (
    node?.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === name
  );
}

/**
 * Lowers a `focus(ref.current)` call.
 *
 * @param call  The call.
 * @param environment  The expression environment.
 *
 * @returns The statement.
 */
export function lowerFocus(call: t.CallExpression, environment: Env): IrFocus {
  const [handle, ...rest] = call.arguments;
  const ref =
    handle?.type === 'MemberExpression' &&
    !handle.computed &&
    handle.object.type === 'Identifier' &&
    handle.property.type === 'Identifier' &&
    handle.property.name === 'current'
      ? environment.refs?.get(handle.object.name)
      : null;
  if (ref?.kind !== 'node' || rest.length) {
    throw aotError('AOT: focus() takes the `.current` of a node ref', HINT);
  }
  ref.used = true;
  return {kind: 'focus', node: ref.slotName};
}

/**
 * Lowers a `blur()` call.
 *
 * @param call  The call.
 *
 * @returns The statement.
 */
export function lowerBlur(call: t.CallExpression): IrBlurFocus {
  if (call.arguments.length) {
    throw aotError('AOT: blur() takes no arguments', HINT);
  }
  return {kind: 'blurFocus'};
}
