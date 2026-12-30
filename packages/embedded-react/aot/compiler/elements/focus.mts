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
 * @file compiler/elements/focus.mts
 * @brief Lowers the focus props a node takes: `focusable`, `focusRing`, `autoFocus`, and its onFocus and onBlur.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {aotError} from '../diagnostics.mts';
import {evalStatic} from '../static-eval.mts';
import {lowerExpr} from '../expressions.mts';
import {attrExpr} from '../style-text.mts';
import type * as t from '@babel/types';
import type {DynAssign, Env, Scope, StaticAssign} from '../types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** er_scene.h's ER_FOCUSABLE_YES and ER_FOCUSABLE_NO. */
const FOCUSABLE_YES = 1;
const FOCUSABLE_NO = 2;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A JSX element's named attribute, or undefined.
 *
 * @param openingElement  The element's opening tag.
 * @param name  The attribute's name.
 *
 * @returns The attribute, if the element has it.
 */
function attributeOf(
  openingElement: t.JSXOpeningElement,
  name: string,
): t.JSXAttribute | undefined {
  return openingElement.attributes.find(
    (attribute): attribute is t.JSXAttribute =>
      attribute.type === 'JSXAttribute' && attribute.name.name === name,
  );
}

/**
 * What an on-or-off attribute folds to, or its expression when state decides it.
 *
 * @param attribute  The attribute. Written bare, it is on.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The value: undefined and null are a prop left out.
 */
function foldedOrExpression(
  attribute: t.JSXAttribute,
  scope: Scope,
): {folded: unknown} | {expression: t.Node} {
  if (attribute.value == null) return {folded: true};
  const expression = attrExpr(attribute);
  try {
    return {folded: evalStatic(expression, scope)};
  } catch {
    return {expression};
  }
}

/**
 * Lowers a node's `focusable`, `focusRing` and `autoFocus`.
 *
 * @param openingElement  The node's opening tag.
 * @param tag  The element's name, for messages.
 * @param staticAssigns  The node's constant props, added to.
 * @param dynamicAssigns  The node's state-driven props, added to.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 * @param disabled  The node is a disabled press target, which takes no focus.
 */
export function lowerFocusProps(
  openingElement: t.JSXOpeningElement,
  tag: string,
  staticAssigns: StaticAssign[],
  dynamicAssigns: DynAssign[],
  scope: Scope,
  environment: Env,
  disabled = false,
): void {
  const focusable = attributeOf(openingElement, 'focusable');
  if (focusable && disabled) {
    staticAssigns.push({field: 'focusable', value: FOCUSABLE_NO});
  } else if (focusable) {
    const value = foldedOrExpression(focusable, scope);
    if ('folded' in value) {
      if (value.folded != null) {
        staticAssigns.push({
          field: 'focusable',
          value: value.folded ? FOCUSABLE_YES : FOCUSABLE_NO,
        });
      }
    } else {
      dynamicAssigns.push({
        field: 'focusable',
        value: {
          kind: 'byte',
          value: {
            kind: 'select',
            test: lowerExpr(value.expression, environment),
            whenTrue: {kind: 'constant', value: FOCUSABLE_YES},
            whenFalse: {kind: 'constant', value: FOCUSABLE_NO},
          },
        },
      });
    }
  }

  const ring = attributeOf(openingElement, 'focusRing');
  if (ring) {
    const value = foldedOrExpression(ring, scope);
    if ('folded' in value) {
      if (value.folded === false) {
        staticAssigns.push({field: 'focus_ring_off', value: 1});
      }
    } else {
      dynamicAssigns.push({
        field: 'focus_ring_off',
        value: {
          kind: 'flag',
          test: lowerExpr(value.expression, environment),
          truthiness: 'value',
          negate: true,
          whenTrue: 1,
        },
      });
    }
  }

  const autoFocus = attributeOf(openingElement, 'autoFocus');
  if (autoFocus) {
    const value = foldedOrExpression(autoFocus, scope);
    if (!('folded' in value)) {
      throw aotError(
        `AOT: <${tag} autoFocus> must fold to a boolean`,
        'it is read once, when the node is built. Write `autoFocus`, or call focus(ref.current) from a handler.',
      );
    }
    if (value.folded) {
      staticAssigns.push({field: 'auto_focus', value: 1});
    }
  }
}
