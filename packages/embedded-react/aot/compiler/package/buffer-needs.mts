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
 * What an app needs of the engine's pixel buffers, worked out from its tree: how deep its translucent groups nest,
 * and the largest node that rotates or scales through the transform source. The firmware checks them at load.
 *
 * A node counts when it could fade or turn at any time, since a state or an animated value can make it do so
 * later. A size counts only when the style fixes it; one that layout works out is left to the engine.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Imports
 ---------------------------------------------------------------------------------------------------------------------*/

import {branchElements} from '../ir/nodes.mts';
import type {SourcePosition} from '../diagnostics.mts';
import type {IrElement, IrNode} from '../ir/nodes.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** The engine's opacity for fully opaque. */
const OPAQUE = 255;

/** The node types the engine fades as a group, through a scratch strip. A Text or an Image fades as it is drawn. */
const GROUP_TYPES = new Set([
  'ER_NODE_VIEW',
  'ER_NODE_SCROLL_VIEW',
  'ER_NODE_PRESSABLE',
  'ER_NODE_MODAL',
  'ER_NODE_TEXT_INPUT',
]);

/** The transform fields that turn or scale a node in the plane, and the value each rests at. */
const FLAT_TRANSFORM_FIELDS = new Map([
  ['transform_scale_x', 1],
  ['transform_scale_y', 1],
  ['transform_rotate_z', 0],
]);

/** The transform fields that turn a node out of the plane. */
const DEEP_TRANSFORM_FIELDS = [
  'transform_rotate_x',
  'transform_rotate_y',
  'transform_perspective',
];

/** The fields that let flex layout size a node past its width or height. */
const FLEX_FIELDS = [
  'flex_grow',
  'flex_shrink',
  'flex_basis',
  'flex_basis_percent',
];

/** The animated props that turn or scale a node. */
const TRANSFORM_PROPS = new Set([
  'ER_PROP_SCALE_X',
  'ER_PROP_SCALE_Y',
  'ER_PROP_ROTATE_Z',
]);

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** An amount the app needs, and the element that needs the most. */
export interface BufferNeed {
  amount: number;
  source: SourcePosition | undefined;
}

/** What an app needs of the pixel buffers; an amount of 0 needs nothing. */
export interface BufferNeeds {
  opacityDepth: BufferNeed;
  transformWidth: BufferNeed;
  transformHeight: BufferNeed;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * A prop's constant, when the style fixes it to a number.
 *
 * @param node  The node.
 * @param field  The ERProps field.
 *
 * @returns The number, or undefined when the field is unset, or state or an animated value drives it.
 */
function fixedNumber(node: IrNode, field: string): number | undefined {
  if (node.stateProps.some(prop => prop.field === field)) {
    return undefined;
  }
  const value = node.constantProps.findLast(
    prop => prop.field === field,
  )?.value;
  return typeof value === 'number' ? value : undefined;
}

/**
 * Whether state or an animated value drives one of a node's props.
 *
 * @param node  The node.
 * @param fields  The ERProps fields.
 * @param props  The animated props.
 *
 * @returns True when one is driven.
 */
const isDriven = (
  node: IrNode,
  fields: Iterable<string>,
  props: Set<string>,
): boolean =>
  [...fields].some(field =>
    node.stateProps.some(prop => prop.field === field),
  ) ||
  node.wiring.some(wire => wire.kind === 'bind' && props.has(wire.bind.prop));

/**
 * Whether a node can fade as a group, which takes a scratch strip while its children are drawn.
 *
 * @param node  The node.
 *
 * @returns True when it can.
 */
function fadesAsGroup(node: IrNode): boolean {
  if (!GROUP_TYPES.has(node.type)) {
    return false;
  }
  const opacity = fixedNumber(node, 'opacity');
  return (
    (opacity !== undefined && opacity < OPAQUE) ||
    isDriven(node, ['opacity'], new Set(['ER_PROP_OPACITY']))
  );
}

/**
 * Whether an <Image> has rounded corners or tiles, which the engine can't sample through a matrix.
 *
 * @param node  The node.
 *
 * @returns True when it has either.
 */
function isRoundedOrTiled(node: IrNode): boolean {
  const isRadius = (field: string): boolean => field.includes('radius');
  return (
    node.stateProps.some(
      prop => isRadius(prop.field) || prop.field === 'resize_mode',
    ) ||
    node.constantProps.some(
      prop =>
        (isRadius(prop.field) && prop.value !== 0) ||
        (prop.field === 'resize_mode' && prop.value === 'ER_RESIZE_REPEAT'),
    )
  );
}

/**
 * Whether a node can turn or scale through the transform source. An <Svg> and most <Image>s draw their own turn
 * in the plane at any size, and an <ActivityIndicator> spins without one.
 *
 * @param node  The node.
 *
 * @returns True when it can.
 */
function turnsThroughSource(node: IrNode): boolean {
  if (node.type === 'ER_NODE_ACTIVITY_INDICATOR') {
    return false;
  }
  const deep = DEEP_TRANSFORM_FIELDS.some(
    field =>
      isDriven(node, [field], new Set()) ||
      (fixedNumber(node, field) ?? 0) !== 0,
  );
  if (deep) {
    return true;
  }
  const flat =
    isDriven(node, FLAT_TRANSFORM_FIELDS.keys(), TRANSFORM_PROPS) ||
    [...FLAT_TRANSFORM_FIELDS].some(([field, rest]) => {
      const value = fixedNumber(node, field) ?? rest;
      // The engine reads a scale of 0 as unset.
      return value !== rest && !(rest === 1 && value === 0);
    });
  const direct =
    node.type === 'ER_NODE_VECTOR' ||
    (node.type === 'ER_NODE_IMAGE' && !isRoundedOrTiled(node));
  return flat && !direct;
}

/**
 * Whether flex layout can size a node on its parent's main axis.
 *
 * @param node  The node.
 *
 * @returns True when the node grows, shrinks or has a basis.
 */
function flexes(node: IrNode): boolean {
  return (
    isDriven(node, FLEX_FIELDS, new Set()) ||
    FLEX_FIELDS.some(field => (fixedNumber(node, field) ?? 0) !== 0)
  );
}

/**
 * A node's width or height, when the style fixes it in pixels.
 *
 * @param node  The node.
 * @param side  Which one.
 *
 * @returns The size, or undefined when layout works it out.
 */
function fixedSize(node: IrNode, side: 'width' | 'height'): number | undefined {
  const sized = side === 'width' ? 'ER_PROP_WIDTH' : 'ER_PROP_HEIGHT';
  const fields = [side, `${side}_percent`, `min_${side}`, `max_${side}`];
  if (flexes(node) || isDriven(node, fields, new Set([sized]))) {
    return undefined;
  }
  const size = fixedNumber(node, side);
  if (size === undefined || fixedNumber(node, `${side}_percent`)) {
    return undefined;
  }
  const least = fixedNumber(node, `min_${side}`) ?? 0;
  const most = fixedNumber(node, `max_${side}`) ?? Infinity;
  return Math.ceil(Math.max(least, Math.min(most, size)));
}

/**
 * What an app's tree needs of the pixel buffers.
 *
 * @param root  The app's root element.
 *
 * @returns The needs.
 */
export function bufferNeeds(root: IrElement): BufferNeeds {
  const needs: BufferNeeds = {
    opacityDepth: {amount: 0, source: undefined},
    transformWidth: {amount: 0, source: undefined},
    transformHeight: {amount: 0, source: undefined},
  };
  const raise = (need: BufferNeed, amount: number, node: IrNode): void => {
    if (amount > need.amount) {
      need.amount = amount;
      need.source = node.location;
    }
  };
  // Every branch of a conditional and every row of a list: the deepest and the largest are what must fit.
  const visit = (element: IrElement, depthAbove: number): void => {
    if (element.kind === 'component') {
      visit(element.root, depthAbove);
      return;
    }
    const {node} = element;
    const depth = depthAbove + (fadesAsGroup(node) ? 1 : 0);
    raise(needs.opacityDepth, depth, node);
    if (turnsThroughSource(node)) {
      raise(needs.transformWidth, fixedSize(node, 'width') ?? 0, node);
      raise(needs.transformHeight, fixedSize(node, 'height') ?? 0, node);
    }
    for (const child of node.children) {
      const elements =
        child.kind === 'element'
          ? [child.element]
          : child.kind === 'pool'
            ? child.rows
            : branchElements(child);
      elements.forEach(each => visit(each, depth));
    }
  };
  visit(root, 0);
  return needs;
}
