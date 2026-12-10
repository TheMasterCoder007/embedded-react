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

import {parseColor} from '../../src/embedded-react/svg-ops.mts';
import {aotError, checkEngineString, withLoc} from './diagnostics.mts';
import {KEY_ICONS} from './ir/keyboard.mts';
import {evalStatic} from './static-eval.mts';
import type * as t from '@babel/types';
import type {
  IrKeyboard,
  IrKeyboardKey,
  IrKeyboardLayout,
  IrKeyIcon,
} from './ir/keyboard.mts';
import type {Scope} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A keyboard-config color as ARGB; null when the config leaves it out (the engine's default).
 *
 * @param color  The color, if the config gives one.
 *
 * @returns The color, or null.
 */
const kbdColor = (color: unknown): number | null =>
  color == null ? null : parseColor(String(color)) >>> 0;

/**
 * A keyboard-config size, rounded; null when the config leaves it out (the engine's default).
 *
 * @param size  The size, if the config gives one.
 *
 * @returns The size, or null.
 */
const kbdSize = (size: unknown): number | null =>
  size == null ? null : Math.round(Number(size));

/**
 * Lowers one JS keyboard key object. A key marked `highlight` (e.g., shift) is drawn highlighted while its own
 * layer is showing. Shapes: { char } (types it), { char:' ', span } (space), { label, layer } (switch),
 * { label, backspace }, { label, done }, { label, cursorLeft }, { label, cursorRight }; optional span / highlight,
 * its own color / labelColor, and an icon in place of the label. A layer key marked `oneShot` switches for one
 * character.
 *
 * @param key  The key's config object.
 * @param layerIndex  The index of the layer the key is on.
 *
 * @returns The key.
 */
function lowerKey(
  key: Record<string, unknown> | null | undefined,
  layerIndex: number,
): IrKeyboardKey {
  if (key == null || typeof key !== 'object') {
    throw aotError(
      'AOT: each setKeyboardConfig key must be an object',
      'e.g. { char: "q" } or { label: "shift", layer: 1, highlight: true }',
    );
  }

  // Work out the key's kind from the one action field it carries, with that kind's default label.
  let kind: IrKeyboardKey['kind'];
  let label;
  let text: string | null = null;
  let layer = 0;
  if (key.backspace) {
    kind = 'backspace';
    label = key.label ?? '<';
  } else if (key.done) {
    kind = 'done';
    label = key.label ?? 'OK';
  } else if (key.cursorLeft) {
    kind = 'cursorLeft';
    label = key.label ?? '<-';
  } else if (key.cursorRight) {
    kind = 'cursorRight';
    label = key.label ?? '->';
  } else if (key.layer != null) {
    kind = 'layer';
    label = key.label ?? '';
    layer = Math.round(Number(key.layer));
  } else if (key.char != null) {
    kind = 'char';
    text = String(key.char);
    label = key.label ?? (String(key.char) === ' ' ? '' : String(key.char)); // a space bar shows no label
  } else {
    throw aotError(
      'AOT: a setKeyboardConfig key needs one of char / layer / backspace / done / cursorLeft / cursorRight',
    );
  }

  const icon = key.icon == null ? null : (String(key.icon) as IrKeyIcon);
  if (icon !== null && !KEY_ICONS.includes(icon)) {
    throw aotError(
      `AOT: no setKeyboardConfig key icon is named "${icon}"`,
      `use one of ${KEY_ICONS.join(', ')}.`,
    );
  }

  // Span defaults to one grid column.
  return {
    kind,
    label: label === '' ? null : String(label),
    text,
    layer,
    span: key.span != null ? Math.round(Number(key.span)) : 1,
    highlightLayer: key.highlight ? layerIndex : null,
    oneShot: kind === 'layer' && Boolean(key.oneShot),
    fillColor: kbdColor(key.color),
    labelColor: kbdColor(key.labelColor),
    icon,
  };
}

/**
 * The config's `fontFamily` as a family's name; null for the built-in font.
 *
 * @param fontFamily  The value, if the config gives one.
 *
 * @returns The name, or null.
 */
function kbdFontFamily(fontFamily: unknown): string | null {
  if (fontFamily == null || fontFamily === '') {
    return null;
  }

  if (typeof fontFamily !== 'string') {
    throw aotError(
      "AOT: setKeyboardConfig `fontFamily` must be a font's family name",
      "import the font file and use its name: import Manrope from './Manrope.ttf' → fontFamily: Manrope.",
    );
  }

  checkEngineString(
    fontFamily,
    'ER_FONT_FAMILY_MAX',
    `font family "${fontFamily}"`,
  );
  return fontFamily;
}

/**
 * Lowers one layout: its layers, each rows of keys.
 *
 * @param layers  The layout's `layers` array.
 * @param what  The array's name in the config, for errors.
 *
 * @returns The layers.
 */
function lowerLayers(layers: unknown[], what: string): IrKeyboardKey[][][] {
  if (!layers.length) {
    throw aotError(
      `AOT: setKeyboardConfig \`${what}\` needs at least one layer`,
      what === 'layers' ? 'omit `layers` to keep the built-in QWERTY.' : '',
    );
  }

  const lowered = layers.map((layer, layerIndex) => {
    if (!Array.isArray(layer)) {
      throw aotError(
        `AOT: setKeyboardConfig \`${what}[i]\` must be an array of rows`,
      );
    }

    if (!layer.length) {
      throw aotError(
        `AOT: setKeyboardConfig \`${what}[${layerIndex}]\` needs at least one row`,
      );
    }

    return layer.map(row => {
      if (!Array.isArray(row) || !row.length) {
        throw aotError(
          'AOT: each keyboard row must be a non-empty array of keys',
        );
      }

      return row.map(key => lowerKey(key, layerIndex));
    });
  });

  // A layer key switching to a layer that isn't there would leave the keyboard with no keys.
  const layerCount = lowered.length;
  for (const key of lowered.flat(2)) {
    if (
      key.kind === 'layer' &&
      !(Number.isInteger(key.layer) && key.layer >= 0 && key.layer < layerCount)
    ) {
      throw aotError(
        `AOT: a setKeyboardConfig layer key switches to layer ${key.layer}, but there are only ${layerCount}`,
        `use a layer from 0 to ${layerCount - 1}.`,
      );
    }
  }
  return lowered;
}

/**
 * Lowers the argument of a `setKeyboardConfig(...)` call, its AOT errors located at it.
 *
 * @param configArg  The call's config argument.
 * @param scope  The module's constants, an imported font's family among them.
 *
 * @returns The config.
 */
const lowerConfig = withLoc(
  (configArgument: t.Node, scope: Scope): IrKeyboard => {
    // Fold the config object at compile time.
    let config;
    try {
      config = evalStatic(configArgument, scope) as
        Record<string, unknown> | null | undefined;
    } catch {
      throw aotError(
        'AOT: setKeyboardConfig(...) needs a statically-foldable config object',
        'pass an object literal of colors/sizes (+ optional `layers` and `layouts`) — no state or runtime values.',
      );
    }

    if (config == null || typeof config !== 'object') {
      throw aotError('AOT: setKeyboardConfig(...) needs a config object');
    }

    // Lower the layout when the app gives one; an empty table holds nothing.
    const layers = Array.isArray(config.layers)
      ? lowerLayers(config.layers, 'layers')
      : null;

    // The named layouts, in the config's order: an input's keyboardType counts along them.
    const layouts: IrKeyboardLayout[] = [];
    if (config.layouts != null) {
      if (typeof config.layouts !== 'object' || Array.isArray(config.layouts)) {
        throw aotError(
          'AOT: setKeyboardConfig `layouts` must be an object of layouts by name',
          'e.g. layouts: { hex: [[[{ char: "a" }, { done: true }]]] }',
        );
      }
      for (const [name, layoutLayers] of Object.entries(config.layouts)) {
        if (!Array.isArray(layoutLayers)) {
          throw aotError(
            `AOT: setKeyboardConfig \`layouts.${name}\` must be an array of layers`,
          );
        }
        layouts.push({
          name,
          layers: lowerLayers(layoutLayers, `layouts.${name}`),
        });
      }
    }

    return {
      layers,
      layouts,
      gridColumns: kbdSize(config.gridColumns),
      rowHeight: kbdSize(config.rowHeight),
      keyGap: kbdSize(config.keyGap),
      keyRadius: kbdSize(config.keyRadius),
      fontSize: kbdSize(config.fontSize),
      fontFamily: kbdFontFamily(config.fontFamily),
      keyRepeatDelay: kbdSize(config.keyRepeatDelay),
      keyRepeatInterval: kbdSize(config.keyRepeatInterval),
      slideDuration: kbdSize(config.slideDuration),
      panelColor: kbdColor(config.panelColor),
      keyColor: kbdColor(config.keyColor),
      keyActiveColor: kbdColor(config.keyActiveColor),
      keyPressedColor: kbdColor(config.keyPressedColor),
      labelColor: kbdColor(config.labelColor),
    };
  },
);

/**
 * Lowers a module-level `setKeyboardConfig({...})`, which customizes the on-screen keyboard (colors/sizes, and
 * optionally a full layout) from the app with no engine edit. The config must be statically foldable; omit
 * `layers` to keep the built-in QWERTY.
 *
 * @param program  The parsed module.
 * @param scope  The module's constants.
 *
 * @returns The config, or null when the module has none.
 */
export function lowerKeyboardConfig(
  program: t.Program,
  scope: Scope = {},
): IrKeyboard | null {
  // Find the first top-level setKeyboardConfig(...) call; without one, the built-in keyboard stays as is.
  let configArgument: t.Node | null = null;
  for (const statement of program.body) {
    if (
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'CallExpression' &&
      statement.expression.callee.type === 'Identifier' &&
      statement.expression.callee.name === 'setKeyboardConfig'
    ) {
      configArgument = statement.expression.arguments[0];
      break;
    }
  }

  return configArgument ? lowerConfig(configArgument, scope) : null;
}
