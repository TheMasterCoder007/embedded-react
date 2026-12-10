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

// A <TextInput keyboardType> as the number the engine knows it by (ER_KEYBOARD_TYPE_* in er_scene.h): the
// built-in layouts, then the layouts setKeyboardConfig registered, in the order it gave them. Both flows
// number them here. A returnKeyType and a submitBehavior are numbered here too.

/** The engine's built-in layouts. */
export const BUILT_IN_KEYBOARD_TYPES: Record<string, number> = {
  default: 0,
  numeric: 1,
};

/** The number of the app's first layout; the rest follow. */
const FIRST_LAYOUT_TYPE = 2;

/**
 * The engine's number for a keyboard type. A layout the app registered under a built-in's name stands in for it.
 *
 * @param keyboardType  The type's name.
 * @param layoutNames  The names of the app's layouts, in order.
 *
 * @returns The number, or undefined when nothing has that name.
 */
export function keyboardTypeNumber(
  keyboardType: string,
  layoutNames: readonly string[],
): number | undefined {
  const layoutIndex = layoutNames.indexOf(keyboardType);
  if (layoutIndex >= 0) return FIRST_LAYOUT_TYPE + layoutIndex;
  return Object.hasOwn(BUILT_IN_KEYBOARD_TYPES, keyboardType)
    ? BUILT_IN_KEYBOARD_TYPES[keyboardType]
    : undefined;
}

// Flow A: the layouts the last setKeyboardConfig registered.
let registeredLayoutNames: readonly string[] = [];
const warnedTypes = new Set<string>();

/** Records the names of the layouts setKeyboardConfig registered, in order. */
export function setKeyboardLayoutNames(layoutNames: readonly string[]): void {
  registeredLayoutNames = layoutNames;
}

/**
 * The engine's number for a `keyboardType` prop. A name nothing has gets the default layout and one warning.
 */
export function resolveKeyboardType(keyboardType: unknown): number {
  const name = String(keyboardType);
  const number = keyboardTypeNumber(name, registeredLayoutNames);
  if (number !== undefined) return number;
  if (!warnedTypes.has(name)) {
    warnedTypes.add(name);
    console.warn(
      `embedded-react: no keyboard layout named "${name}" — <TextInput> shows the default one. ` +
        'Register it with setKeyboardConfig({layouts}) before the first render.',
    );
  }
  return BUILT_IN_KEYBOARD_TYPES.default;
}

/** A `<TextInput returnKeyType>` as the engine's number for it (ER_RETURN_KEY_* in er_scene.h). */
export const RETURN_KEY_TYPES: Record<string, number> = {
  default: 0,
  done: 1,
  go: 2,
  next: 3,
  search: 4,
  send: 5,
};

const warnedReturnKeyTypes = new Set<string>();

/**
 * The engine's number for a `returnKeyType` prop. A type the engine doesn't have keeps the key's own label and
 * gets one warning.
 */
export function resolveReturnKeyType(returnKeyType: unknown): number {
  const name = String(returnKeyType);
  if (Object.hasOwn(RETURN_KEY_TYPES, name)) return RETURN_KEY_TYPES[name];
  if (!warnedReturnKeyTypes.has(name)) {
    warnedReturnKeyTypes.add(name);
    console.warn(
      `embedded-react: <TextInput returnKeyType="${name}"> is not supported. ` +
        `Use one of ${Object.keys(RETURN_KEY_TYPES).join(', ')}.`,
    );
  }
  return RETURN_KEY_TYPES.default;
}

/** A `<TextInput submitBehavior>` as the engine's number for it (ER_SUBMIT_BEHAVIOR_* in er_scene.h). */
export const SUBMIT_BEHAVIORS: Record<string, number> = {
  submit: 1,
  blurAndSubmit: 2,
  newline: 3,
};

const warnedSubmitBehaviors = new Set<string>();

/**
 * The engine's number for a `submitBehavior` prop. One the engine doesn't have leaves the input its default
 * and gets one warning.
 */
export function resolveSubmitBehavior(submitBehavior: unknown): number {
  const name = String(submitBehavior);
  if (Object.hasOwn(SUBMIT_BEHAVIORS, name)) return SUBMIT_BEHAVIORS[name];
  if (!warnedSubmitBehaviors.has(name)) {
    warnedSubmitBehaviors.add(name);
    console.warn(
      `embedded-react: <TextInput submitBehavior="${name}"> is not supported. ` +
        `Use one of ${Object.keys(SUBMIT_BEHAVIORS).join(', ')}.`,
    );
  }
  return 0;
}
