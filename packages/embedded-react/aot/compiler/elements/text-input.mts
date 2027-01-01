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
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {
  BUILT_IN_KEYBOARD_TYPES,
  RETURN_KEY_TYPES,
  SUBMIT_BEHAVIORS,
  keyboardTypeNumber,
} from '../../../src/keyboard-types.mts';
import {
  aotError,
  currentLoc,
  currentUses,
  checkEngineString,
  constantText,
} from '../diagnostics.mts';
import {evalStatic} from '../static-eval.mts';
import {lowerExpr, lowerText} from '../expressions.mts';
import {isFn} from '../collect.mts';
import {assignColor, attrExpr, collectStyleAssigns} from '../style-text.mts';
import {recordFontUse} from '../fonts.mts';
import {lowerValueHandler} from '../handlers.mts';
import {
  checkInterpolations,
  lowerEventHandler,
  lowerRefBinds,
} from '../nodes.mts';
import {elementSpec, FOCUS_PROPS} from './props.mts';
import {lowerFocusProps} from './focus.mts';
import {STRING} from '../ir/types.mts';
import type * as t from '@babel/types';
import type {Out} from '../out.mts';
import type {Env, Scope, StateTable} from '../types.mts';
import type {IrNode} from '../ir/nodes.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The <TextInput> events that carry no value, and the engine event each one is. */
const INPUT_EVENTS: Record<string, string> = {
  onSubmitEditing: 'ER_EVENT_SUBMIT_EDITING',
  onFocus: 'ER_EVENT_FOCUS',
  onBlur: 'ER_EVENT_BLUR',
};

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A `keyboardType` as the engine's number for it: a built-in layout, or one setKeyboardConfig's `layouts` names.
 *
 * @param node  The prop's value.
 * @param scope  Compile-time constants in reach.
 * @param output  Everything emitted so far.
 *
 * @returns The number.
 */
function lowerKeyboardType(node: t.Node, scope: Scope, output: Out): number {
  let name: unknown;
  try {
    name = evalStatic(node, scope);
  } catch {
    throw aotError(
      'AOT: <TextInput keyboardType> must be a constant',
      'e.g. keyboardType="numeric". To switch layouts, render one input or the other.',
    );
  }

  const keyboardType = keyboardTypeNumber(String(name), output.keyboardLayouts);
  if (keyboardType === undefined) {
    const known = [
      ...Object.keys(BUILT_IN_KEYBOARD_TYPES),
      ...output.keyboardLayouts,
    ];
    throw aotError(
      `AOT: no keyboard layout is named "${String(name)}"`,
      `use one of ${known.join(', ')}, or name it in setKeyboardConfig's \`layouts\`.`,
    );
  }

  return keyboardType;
}

/** The most a `maxLength` holds: the engine keeps it in 16 bits. */
const MAX_LENGTH_LIMIT = 0xffff;

/**
 * A `maxLength` as the engine takes it: a character count, 0 for no limit.
 *
 * @param node  The prop's value.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The count.
 */
function lowerMaxLength(node: t.Node, scope: Scope): number {
  let maxLength: unknown;
  try {
    maxLength = evalStatic(node, scope);
  } catch {
    throw aotError(
      'AOT: <TextInput maxLength> must be a constant',
      'e.g. maxLength={8}.',
    );
  }

  if (
    typeof maxLength !== 'number' ||
    !Number.isInteger(maxLength) ||
    maxLength < 0 ||
    maxLength > MAX_LENGTH_LIMIT
  ) {
    throw aotError(
      `AOT: <TextInput maxLength> must be a whole number from 0 to ${MAX_LENGTH_LIMIT}`,
      'e.g. maxLength={8}.',
    );
  }

  return maxLength;
}

/**
 * A `returnKeyType` as the engine's number for it.
 *
 * @param node  The prop's value.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The number.
 */
function lowerReturnKeyType(node: t.Node, scope: Scope): number {
  let name: unknown;
  try {
    name = evalStatic(node, scope);
  } catch {
    throw aotError(
      'AOT: <TextInput returnKeyType> must be a constant',
      'e.g. returnKeyType="next". To switch labels, render one input or the other.',
    );
  }

  if (!Object.hasOwn(RETURN_KEY_TYPES, String(name))) {
    throw aotError(
      `AOT: <TextInput returnKeyType="${String(name)}"> is not supported`,
      `use one of ${Object.keys(RETURN_KEY_TYPES).join(', ')}.`,
    );
  }

  return RETURN_KEY_TYPES[String(name)];
}

/**
 * A `submitBehavior` as the engine's number for it.
 *
 * @param node  The prop's value.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The number.
 */
function lowerSubmitBehavior(node: t.Node, scope: Scope): number {
  let name: unknown;
  try {
    name = evalStatic(node, scope);
  } catch {
    throw aotError(
      'AOT: <TextInput submitBehavior> must be a constant',
      'e.g. submitBehavior="submit".',
    );
  }

  if (!Object.hasOwn(SUBMIT_BEHAVIORS, String(name))) {
    throw aotError(
      `AOT: <TextInput submitBehavior="${String(name)}"> is not supported`,
      `use one of ${Object.keys(SUBMIT_BEHAVIORS).join(', ')}.`,
    );
  }

  return SUBMIT_BEHAVIORS[String(name)];
}

/** The props that are on or off, by the engine field each sets. */
const FLAG_FIELDS: Record<string, string> = {
  editable: 'editable',
  secureTextEntry: 'secure_text_entry',
  multiline: 'multiline',
};

/**
 * <TextInput value={text} onChangeText={(t) => setText(t)} placeholder="…" placeholderTextColor=… style=… />
 * → ER_NODE_TEXT_INPUT. The engine autofocuses on tap (hit_test) and edits its own buffer, firing
 * ER_EVENT_CHANGE_TEXT with the new text — bound to the handler's param via `data->changed_text` (a string).
 * `value` is the input's text (er_node_set_props → er_text_input_set_text; state → dynamic, re-synced in the
 * update). The input is then controlled: the engine undoes a typed edit unless the handler's update sets the
 * value. `defaultValue` is the text an input with no value starts with (text_is_default).
 *
 * @param element  The <TextInput>.
 * @param scope  Compile-time constants in reach.
 * @param output  Everything emitted so far.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 *
 * @returns The node's variable.
 */
export function emitTextInput(
  element: t.JSXElement,
  scope: Scope,
  output: Out,
  environment: Env,
  state: StateTable,
): IrNode {
  // get node id
  const nodeId = `n${output.allocateNodeId()}`;

  // collect style assignments
  const {staticAssigns, dynamicAssigns, binds, fontFamily} =
    collectStyleAssigns(
      element.openingElement,
      scope,
      environment,
      elementSpec('TextInput')!,
    );

  // process element attributes
  let valueNode: t.Node | null = null;
  let defaultNode: t.Node | null = null;
  let onChangeFunction: t.Node | null = null;
  let placeholder: string | null = null;
  const events: t.JSXAttribute[] = [];
  for (const attribute of element.openingElement.attributes) {
    // Ensure all props are explicit named attributes.
    // Spread props cannot be analyzed statically
    if (attribute.type !== 'JSXAttribute') {
      throw aotError('AOT: spread props on <TextInput> are not supported');
    }

    // skip non-props
    const name = (attribute.name as t.JSXIdentifier).name;
    if (name === 'style' || name === 'ref' || name === 'key') continue;
    if (FOCUS_PROPS.includes(name)) continue;

    // process props
    const node = attrExpr(attribute);
    if (name === 'value') {
      valueNode = node;
    } else if (name === 'defaultValue') {
      defaultNode = node;
    } else if (name === 'onChangeText') {
      onChangeFunction = node;
    } else if (name === 'placeholder') {
      placeholder = String(evalStatic(node, scope));
      checkEngineString(
        placeholder,
        'ER_PLACEHOLDER_MAX',
        'a <TextInput> placeholder',
      );
    } else if (name === 'placeholderTextColor') {
      assignColor('placeholder_color', node, scope, environment, {
        staticAssigns,
        dynamicAssigns,
      });
    } else if (name === 'cursorColor') {
      assignColor('cursor_color', node, scope, environment, {
        staticAssigns,
        dynamicAssigns,
      });
    } else if (Object.hasOwn(FLAG_FIELDS, name)) {
      const field = FLAG_FIELDS[name];
      try {
        staticAssigns.push({
          field,
          value: evalStatic(node, scope) ? 1 : 0,
        });
      } catch {
        dynamicAssigns.push({
          field,
          value: {
            kind: 'flag',
            test: lowerExpr(node, environment),
            truthiness: 'value',
            negate: false,
            whenTrue: 1,
          },
        });
      }
    } else if (name === 'keyboardType') {
      staticAssigns.push({
        field: 'keyboard_type',
        value: lowerKeyboardType(node, scope, output),
      });
    } else if (name === 'maxLength') {
      staticAssigns.push({
        field: 'max_length',
        value: lowerMaxLength(node, scope),
      });
    } else if (name === 'returnKeyType') {
      staticAssigns.push({
        field: 'return_key_type',
        value: lowerReturnKeyType(node, scope),
      });
    } else if (name === 'submitBehavior') {
      staticAssigns.push({
        field: 'submit_behavior',
        value: lowerSubmitBehavior(node, scope),
      });
    } else if (Object.hasOwn(INPUT_EVENTS, name)) {
      events.push(attribute);
    } else {
      throw aotError(`AOT: <TextInput> prop "${name}" is not supported`);
    }
  }

  // A null or undefined value is no value, and so is such a defaultValue.
  const isAbsent = (node: t.Node | null) => {
    if (!node) return true;
    try {
      return evalStatic(node, scope) == null;
    } catch {
      return false;
    }
  };
  if (isAbsent(valueNode)) valueNode = null;
  if (isAbsent(defaultNode)) defaultNode = null;

  // A value is the input's text; a defaultValue only where an input with no value starts.
  if (!valueNode && defaultNode) {
    valueNode = defaultNode;
    staticAssigns.push({field: 'text_is_default', value: 1});
  }
  const text = valueNode ? lowerText(valueNode, environment, scope) : null;
  if (text) {
    checkEngineString(constantText(text), 'ER_TEXT_MAX', 'a <TextInput> value');
  }

  lowerFocusProps(
    element.openingElement,
    'TextInput',
    staticAssigns,
    dynamicAssigns,
    scope,
    environment,
  );

  // value → the input's text buffer (er_node_set_props → er_text_input_set_text): static literal, or a
  // state-driven value re-synced each update.
  const node: IrNode = {
    id: nodeId,
    location: currentLoc(),
    uses: currentUses(),
    type: 'ER_NODE_TEXT_INPUT',
    constantProps: staticAssigns,
    stateProps: dynamicAssigns,
    placeholder,
    text,
    image: null,
    fontFamily,
    spans: null,
    children: [],
    wiring: binds.map((bind, index) => ({kind: 'bind', bind, index})),
  };
  recordFontUse(node, output);

  // Compile onChangeText into an ER_EVENT_CHANGE_TEXT handler that receives the edited text.
  if (onChangeFunction) {
    if (!isFn(onChangeFunction)) {
      throw aotError(
        'AOT: onChangeText must be an inline function',
        'onChangeText={(t) => setText(t)}',
      );
    }
    const handlerName = `handler_${output.handlers.length}`;
    output.handlers.push({
      kind: 'callback',
      name: handlerName,
      callback: lowerValueHandler(
        onChangeFunction,
        environment,
        state,
        output,
        'string',
        false,
        {kind: 'event', field: 'changed_text', type: STRING},
      ),
    });
    node.wiring.push({
      kind: 'event',
      event: 'ER_EVENT_CHANGE_TEXT',
      handler: handlerName,
    });
  }

  // Return, focus and blur take no value: plain handlers, wired in source order.
  for (const attribute of events) {
    node.wiring.push({
      kind: 'event',
      event: INPUT_EVENTS[attribute.name.name as string],
      handler: lowerEventHandler(attribute, output, environment, state),
    });
  }

  for (const slot of lowerRefBinds(element.openingElement, environment)) {
    node.wiring.push({kind: 'ref', slot});
  }

  checkInterpolations(node);
  return node;
}
