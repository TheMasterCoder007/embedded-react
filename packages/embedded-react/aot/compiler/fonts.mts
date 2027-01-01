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
 * The fonts an app draws its text in, and the sizes each is drawn at. The engine has no rasterizer, so the build
 * bakes each imported font at exactly these sizes.
 */

import {FONT_SIZE_MAX} from '../../assets/font-limits.mts';
import {pickedNumbers} from './picked-numbers.mts';
import type {IrKeyboard} from './ir/keyboard.mts';
import type {IrNode, IrPropValue} from './ir/nodes.mts';
import type {Out} from './out.mts';
import type {FontUse} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What lowering has recorded of the sizes text is drawn at in one font family. */
export interface FontSizes {
  sizes: Set<number>;
  /** Sizes worked out at boot or from state, and the size drawn where one comes to 0. */
  values: {value: IrPropValue; unsized: number}[];
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The size the engine draws a <TextInput> at when its style names none. */
const INPUT_FONT_SIZE = 16;

/** The size the engine draws a keyboard label at when the config names none. */
const KEYBOARD_FONT_SIZE = 16;

/** The smallest size the engine draws text at; FONT_SIZE_MAX is the largest. */
const MIN_FONT_SIZE = 8;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Records the sizes a <Text> or a <TextInput> is drawn at, under its font family.
 *
 * @param node  The text's node.
 * @param output  Everything emitted so far.
 */
export function recordFontUse(node: IrNode, output: Out): void {
  // A family state picks could be any imported one.
  const use =
    node.fontFamily?.kind === 'value'
      ? output.anyFontSizes
      : fontSizesOf(output, node.fontFamily?.name ?? '');

  // A <Text> that names no size asks the engine for the smallest there is: an imported font is baked at it, and
  // the built-in font, which has its own sizes, adds none.
  const unsized =
    node.type === 'ER_NODE_TEXT_INPUT'
      ? INPUT_FONT_SIZE
      : node.fontFamily
        ? MIN_FONT_SIZE
        : 0;
  const driven = node.stateProps.find(prop => prop.field === 'font_size');
  if (driven) {
    use.values.push({value: driven.value, unsized});
  } else {
    addSize(
      use.sizes,
      node.constantProps.find(prop => prop.field === 'font_size')?.value ||
        unsized,
    );
  }
  // A span with no size of its own takes its text's.
  node.spans?.forEach(span => addSize(use.sizes, span.font_size));
}

/**
 * Adds a size as the engine draws it, if it is one.
 *
 * @param sizes  The sizes to add to.
 * @param size  The size.
 */
function addSize(sizes: Set<number>, size: unknown): void {
  if (typeof size === 'number' && size > 0) {
    sizes.add(Math.min(FONT_SIZE_MAX, Math.max(MIN_FONT_SIZE, size)));
  }
}

/**
 * The sizes a runtime `fontSize` picks between.
 *
 * @param value  The value.
 *
 * @returns The sizes in whole pixels, or null when the build can't know them.
 */
function pickedSizes(value: IrPropValue): number[] | null {
  return value.kind === 'dimension'
    ? (pickedNumbers(value.value)?.map(Math.round) ?? null)
    : null;
}

/**
 * Records the size the on-screen keyboard draws its labels at, under the config's font family.
 *
 * @param keyboard  The keyboard config.
 * @param output  Everything emitted so far.
 */
export function recordKeyboardFontUse(keyboard: IrKeyboard, output: Out): void {
  if (keyboard.fontFamily === null) {
    return;
  }

  // The engine reads 0 as its default.
  const size = Math.max(keyboard.fontSize || 0, 0) || KEYBOARD_FONT_SIZE;
  addSize(fontSizesOf(output, keyboard.fontFamily).sizes, size);
}

/**
 * The fonts an app's text is drawn in, each with its sizes: the built-in font, the imported fonts it reaches, and
 * any family it names without importing. Call it once the typing pass has run.
 *
 * @param output  Everything the app emitted.
 * @param fontFamilies  The imported fonts: family name → source-relative path.
 *
 * @returns The fonts.
 */
export function fontUses(
  output: Out,
  fontFamilies: Map<string, string>,
): FontUse[] {
  const {anyFontSizes} = output;
  if (anyFontSizes.sizes.size > 0 || anyFontSizes.values.length > 0) {
    for (const family of fontFamilies.keys()) {
      const use = fontSizesOf(output, family);
      anyFontSizes.sizes.forEach(size => use.sizes.add(size));
      use.values.push(...anyFontSizes.values);
    }
  }

  return [...output.fontSizes].map(([family, use]) => {
    const sizes = new Set(use.sizes);
    let openSizes = false;
    for (const {value, unsized} of use.values) {
      const picked = pickedSizes(value);
      picked?.forEach(size => addSize(sizes, size || unsized));
      openSizes ||= !picked;
    }

    return {
      family,
      importPath: fontFamilies.get(family) ?? null,
      sizes: [...sizes].sort((left, right) => left - right),
      openSizes,
    };
  });
}

/**
 * The sizes recorded for a family, made on first use.
 *
 * @param output  Everything emitted so far.
 * @param family  The family's name; '' is the built-in font.
 *
 * @returns The family's sizes.
 */
function fontSizesOf(output: Out, family: string): FontSizes {
  let use = output.fontSizes.get(family);
  if (!use) {
    use = {sizes: new Set(), values: []};
    output.fontSizes.set(family, use);
  }

  return use;
}
