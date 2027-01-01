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
 * What one layout needs of the firmware, by the flag that sets each limit: the engine's pools a package names in
 * its needs, and the runtime's limits the verifier holds a program to.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {OP} from './bytecode.mts';
import {Resource} from './format.mts';
import type {Program, ProgramFunction, ProgramTemplate} from './writer.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** What one layout needs of the firmware. */
export interface PanelNeeds {
  width: number;
  height: number;
  /** Bytes of the firmware's arena, ErbConfig::arena_bytes. */
  arenaBytes: number;
  /** The least each flag can be for the layout to load. A flag the layout asks nothing of is left out. */
  flags: Record<string, number>;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The engine flag that sizes each resource a package names. A package's fonts are counted from its asset pack. */
const RESOURCE_FLAGS: Record<number, string> = {
  [Resource.vectorNodes]: 'ERUI_MAX_VECTOR_NODES',
  [Resource.animationValues]: 'ERUI_MAX_ANIMATION_VALUES',
  [Resource.animations]: 'ERUI_MAX_ANIMATIONS',
  [Resource.animationGroups]: 'ERUI_MAX_ANIMATION_GROUPS',
  [Resource.images]: 'ERUI_MAX_IMAGE_REGISTRY',
  [Resource.valueBindings]: 'ERUI_MAX_VALUE_BINDINGS',
  [Resource.textInputs]: 'ERUI_MAX_TEXT_INPUTS',
  [Resource.opacityDepth]: 'ERUI_MAX_OPACITY_DEPTH',
  [Resource.transformWidth]: 'ERUI_TRANSFORM_WIDTH',
  [Resource.transformHeight]: 'ERUI_TRANSFORM_HEIGHT',
  [Resource.vectorTape]: 'ERUI_MAX_VECTOR_TAPE',
  [Resource.vectorPaints]: 'ERUI_MAX_VECTOR_PAINTS',
  [Resource.vectorGradients]: 'ERUI_MAX_VECTOR_GRADIENTS',
};

/** Each opcode's length in words, by its number. */
const OP_WORDS = new Map(
  Object.values(OP).map(opcode => [opcode.code, opcode.words]),
);

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The loops in a function, which the verifier keeps one record each for.
 *
 * @param programFunction  The function.
 *
 * @returns The count.
 */
function loopsOf(programFunction: ProgramFunction): number {
  let loops = 0;
  for (
    let at = 0;
    at < programFunction.code.length;
    at += OP_WORDS.get(programFunction.code[at] & 0xff)!
  ) {
    loops += (programFunction.code[at] & 0xff) === OP.LOOP.code ? 1 : 0;
  }
  return loops;
}

/**
 * How deeply a template nests, counted as the verifier walks it: one level for each node with children that is
 * open at once.
 *
 * @param template  The template, its nodes in pre-order.
 *
 * @returns The depth.
 */
function depthOf(template: ProgramTemplate): number {
  const owed: number[] = [];
  let deepest = 0;
  template.nodes.forEach((node, index) => {
    if (index > 0 && owed.length) {
      owed[owed.length - 1]--;
    }
    if (node.children) {
      owed.push(node.children);
      deepest = Math.max(deepest, owed.length);
    }
    while (owed.length && owed.at(-1) === 0) {
      owed.pop();
    }
  });
  return deepest;
}

/**
 * What a layout's program needs of the firmware.
 *
 * @param program  The layout's program, with the package's image count in its needs.
 *
 * @returns Its needs.
 */
export function panelNeeds(program: Program): PanelNeeds {
  const [panel] = program.panels;
  const keyboard = program.keyboard;
  const keys = keyboard
    ? [...keyboard.layers, ...keyboard.layouts.flat()].flat(2).length
    : 0;
  const amounts: [string, number][] = [
    ['ERUI_MAX_NODES', panel.nodeCount],
    ...program.needs
      .filter(need => RESOURCE_FLAGS[need.resource])
      .map((need): [string, number] => [
        RESOURCE_FLAGS[need.resource],
        need.amount,
      ]),
    ['ERB_MAX_FUNCTIONS', program.functions.length],
    [
      'ERB_MAX_FUNCTION_WORDS',
      Math.max(0, ...program.functions.map(({code}) => code.length)),
    ],
    ['ERB_MAX_LOOPS', Math.max(0, ...program.functions.map(loopsOf))],
    ['ERB_MAX_IMPORTS', program.imports.length],
    ['ERB_MAX_NATIVE_EVENTS', program.nativeEvents.length],
    ['ERB_MAX_KEYBOARD_KEYS', keys],
    ['ERB_MAX_TEMPLATE_DEPTH', Math.max(0, ...program.templates.map(depthOf))],
  ];
  return {
    width: panel.width,
    height: panel.height,
    arenaBytes: panel.arenaBytes,
    flags: Object.fromEntries(amounts.filter(([, amount]) => amount > 0)),
  };
}
