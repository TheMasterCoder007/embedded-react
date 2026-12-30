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

import {checkNumber} from './check.mts';
import {NODE_TYPES, OPACITY_OPAQUE} from '../style-map.mts';
import {
  aotError,
  checkEngineString,
  constantText,
  currentLoc,
  currentUses,
  withLoc,
} from './diagnostics.mts';
import {buildValueOf, foldBoot} from './boot.mts';
import {evalStaticOrThrow, evalStatic, foldScope} from './static-eval.mts';
import {lowerExpr} from './expressions.mts';
import {recordFontUse} from './fonts.mts';
import {isFn} from './collect.mts';
import {
  attrExpr,
  collectStyleAssigns,
  lowerNodeText,
  collectTextSpans,
} from './style-text.mts';
import {
  at,
  checkAttributes,
  checkNoChildren,
  elementSpec,
  EVENT_TYPES,
  withoutPlatformNoOps,
} from './elements/props.mts';
import {lowerHandler} from './handlers.mts';
import {emitPanResponder, panSpreadTarget} from './pan-responder.mts';
import {
  describeElement,
  emitComponent,
  emitChildren,
  emitProvider,
} from './control-flow.mts';
import {providedContextOf} from './contexts.mts';
import {emitSvg} from './svg.mts';
import {emitDial} from './elements/dial.mts';
import {emitSwitch} from './elements/switch.mts';
import {emitTextInput} from './elements/text-input.mts';
import {emitActivityIndicator} from './elements/activity-indicator.mts';
import {emitModal} from './elements/modal.mts';
import {emitFlatList} from './elements/flat-list.mts';
import {emitButton} from './elements/button.mts';
import {emitImageBackground} from './elements/image-background.mts';
import {emitSectionList} from './elements/section-list.mts';
import {resolveImageAttrs} from './elements/image.mts';
import type * as t from '@babel/types';
import type {AotError} from './diagnostics.mts';
import type {Out} from './out.mts';
import {lowerFocusProps} from './elements/focus.mts';
import type {AnimBind} from './style-text.mts';
import type {IrBranch, IrElement, IrNode, IrShow, IrWire} from './ir/nodes.mts';
import type {IrPressFade} from './ir/functions.mts';
import type {
  DynAssign,
  EmitOptions,
  EngineName,
  Env,
  PanResponderRecord,
  Scope,
  StateTable,
  StaticAssign,
} from './types.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// <TouchableOpacity> press feedback (see touchablePressFades).
const TOUCHABLE_ACTIVE_OPACITY = 0.2; // RN's default
const TOUCHABLE_RESTORE_MS = 250; // RN's fade-back; the dim itself lands with no ramp

/** The press events a disabled <Pressable> or <TouchableOpacity> drops — RN presses none of them and dims for none. */
const PRESS_EVENTS = new Set([
  'onPress',
  'onLongPress',
  'onPressIn',
  'onPressOut',
]);

/** The `ellipsizeMode`s the engine draws. */
const ELLIPSIZE_MODES: Record<string, EngineName> = {
  tail: 'ER_TEXT_ELLIPSIZE_TAIL',
  clip: 'ER_TEXT_ELLIPSIZE_CLIP',
};

/** The most lines a <Text> may keep: the engine counts them in a byte. */
const MAX_NUMBER_OF_LINES = 255;

/** The longest long press, in ms: the engine keeps it in 16 bits. */
const MAX_LONG_PRESS_MS = 65535;

/** The widest interval a ScrollView snaps to, in pixels: as far as content can scroll. */
const MAX_SNAP_INTERVAL = 32767;

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Resolves a JSX tag to a name, mapping `Animated.View/Text/Image` to their host element.
 *
 * @param openingElement  The element's opening tag.
 *
 * @returns The tag name.
 */
function resolveTag(openingElement: t.JSXOpeningElement): string {
  const nameNode = openingElement.name;
  if (nameNode.type === 'JSXIdentifier') return nameNode.name;

  if (
    nameNode.type === 'JSXMemberExpression' &&
    (nameNode.object as t.JSXIdentifier).name === 'Animated'
  ) {
    return nameNode.property.name; // Animated.View → View
  }

  throw new Error('AOT: unsupported JSX tag expression');
}

/**
 * The node refs `ref={myRef}` stores the element's handle in (a node ref from useRef), marked used.
 *
 * @param openingElement  The element's opening tag.
 * @param environment  The expression environment.
 *
 * @returns The refs' slots.
 */
export function lowerRefBinds(
  openingElement: t.JSXOpeningElement,
  environment: Env,
): string[] {
  const refs: string[] = [];
  for (const attribute of openingElement.attributes) {
    if (
      attribute.type !== 'JSXAttribute' ||
      (attribute.name as t.JSXIdentifier).name !== 'ref'
    ) {
      continue;
    }

    const refExpression =
      attribute.value?.type === 'JSXExpressionContainer'
        ? attribute.value.expression
        : null;
    if (
      refExpression?.type === 'Identifier' &&
      environment.refs?.get(refExpression.name)?.kind === 'node'
    ) {
      const nodeRef = environment.refs.get(refExpression.name)!;
      nodeRef.used = true;
      refs.push(nodeRef.slotName);
    } else {
      throw new Error(
        'AOT: ref={…} must reference a node ref declared with useRef()',
      );
    }
  }

  return refs;
}

/**
 * A JSX element's named attribute, or undefined.
 *
 * @param openingElement  The element's opening tag.
 * @param name  The attribute's name.
 *
 * @returns The attribute, if the element has it.
 */
function namedAttr(
  openingElement: t.JSXOpeningElement,
  name: string,
): t.JSXAttribute | undefined {
  return openingElement.attributes.find(
    (attribute): attribute is t.JSXAttribute =>
      attribute.type === 'JSXAttribute' &&
      attribute.name &&
      attribute.name.name === name,
  );
}

/**
 * Lowers a `<ScrollView>`'s own props: `horizontal` lays its content out in a row, and `pagingEnabled` and
 * `snapToInterval` settle a released drag on a snap point.
 *
 * @param openingElement  The ScrollView's opening tag.
 * @param staticAssigns  The node's constant props, added to.
 * @param dynamicAssigns  The node's state-driven props, added to.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 */
function lowerScrollProps(
  openingElement: t.JSXOpeningElement,
  staticAssigns: StaticAssign[],
  dynamicAssigns: DynAssign[],
  scope: Scope,
  environment: Env,
): void {
  const horizontal = namedAttr(openingElement, 'horizontal');
  if (horizontal) {
    let isHorizontal = true; // bare `horizontal` === true
    if (horizontal.value != null) {
      try {
        isHorizontal = Boolean(evalStatic(attrExpr(horizontal), scope));
      } catch {
        throw aotError(
          'AOT: <ScrollView horizontal> must fold to a boolean',
          'write `horizontal` or `horizontal={false}`, or a module-level constant: the layout is fixed at build time.',
        );
      }
    }
    if (isHorizontal) {
      // The row replaces whatever direction the style gave.
      for (const assigns of [staticAssigns, dynamicAssigns]) {
        for (let index = assigns.length - 1; index >= 0; index--) {
          if (assigns[index].field === 'flex_direction') {
            assigns.splice(index, 1);
          }
        }
      }
      staticAssigns.push({field: 'flex_direction', value: 'ER_FLEX_ROW'});
    }
  }

  const paging = namedAttr(openingElement, 'pagingEnabled');
  if (paging) {
    const expression = paging.value == null ? null : attrExpr(paging);
    if (expression == null) {
      staticAssigns.push({field: 'paging_enabled', value: 1});
    } else {
      try {
        staticAssigns.push({
          field: 'paging_enabled',
          value: evalStatic(expression, scope) ? 1 : 0,
        });
      } catch {
        dynamicAssigns.push({
          field: 'paging_enabled',
          value: {
            kind: 'flag',
            test: lowerExpr(expression, environment),
            truthiness: 'value',
            negate: false,
            whenTrue: 1,
          },
        });
      }
    }
  }

  const interval = namedAttr(openingElement, 'snapToInterval');
  if (interval) {
    if (interval.value == null) {
      throw aotError(
        'AOT: <ScrollView snapToInterval> takes a number of pixels',
        'e.g. snapToInterval={160}.',
      );
    }
    const expression = attrExpr(interval);
    let pixels;
    try {
      pixels = Number(evalStatic(expression, scope));
    } catch {
      dynamicAssigns.push({
        field: 'snap_to_interval',
        value: {kind: 'dimension', value: lowerExpr(expression, environment)},
      });
      return;
    }
    staticAssigns.push({
      field: 'snap_to_interval',
      value: Number.isFinite(pixels)
        ? Math.min(MAX_SNAP_INTERVAL, Math.max(0, Math.round(pixels)))
        : 0,
    });
  }
}

/**
 * True for `<Pressable disabled>` / `<TouchableOpacity disabled={SOME_CONST}>`. Must fold: `disabled`
 * decides what the build EMITS — the press handlers and any dim binding — so there is nothing left to
 * decide at runtime.
 *
 * @param element  The <Pressable> or <TouchableOpacity>.
 * @param tag  Its tag, for the error.
 * @param scope  Compile-time constants in reach.
 *
 * @returns Whether it is disabled.
 */
function pressableIsDisabled(
  element: t.JSXElement,
  tag: string,
  scope: Scope,
): boolean {
  const attribute = namedAttr(element.openingElement, 'disabled');
  if (!attribute) return false;

  return !!evalStaticOrThrow(
    attrExpr(attribute),
    scope,
    `AOT: <${tag} disabled> must be a compile-time constant`,
    'a disabled one still renders — it lowers to a plain <Pressable>, children, layout ' +
      'and style intact — but its press handlers are not emitted at all, so the ' +
      'AOT has to know at build time. To gate on state, leave it enabled and return early ' +
      'in the handler (`onPress={() => { if (!ready) return; … }}`).',
  );
}

/**
 * A <Text>'s truncation: `numberOfLines` must fold to a whole number of lines the engine's byte holds, and
 * `ellipsizeMode` to a mode the engine draws.
 *
 * @param openingElement  The <Text>'s opening tag.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The ERProps writes.
 */
function lowerTextTruncation(
  openingElement: t.JSXOpeningElement,
  scope: Scope,
): StaticAssign[] {
  const assigns: StaticAssign[] = [];
  const linesAttribute = namedAttr(openingElement, 'numberOfLines');
  if (linesAttribute) {
    const lines = foldAttr(
      linesAttribute,
      scope,
      'AOT: <Text numberOfLines> must be a compile-time constant',
    );
    if (
      typeof lines !== 'number' ||
      !Number.isInteger(lines) ||
      lines < 0 ||
      lines > MAX_NUMBER_OF_LINES
    ) {
      throw at(
        aotError(
          `AOT: <Text numberOfLines> must be a whole number from 0 to ${MAX_NUMBER_OF_LINES} (got ${String(lines)})`,
          '0 does not truncate; any other value is the most lines the text wraps to.',
        ),
        linesAttribute,
      );
    }

    assigns.push({field: 'number_of_lines', value: lines});
  }

  const modeAttribute = namedAttr(openingElement, 'ellipsizeMode');
  if (modeAttribute) {
    const mode = foldAttr(
      modeAttribute,
      scope,
      'AOT: <Text ellipsizeMode> must be a compile-time constant',
    );
    if (!Object.hasOwn(ELLIPSIZE_MODES, mode as string)) {
      throw at(
        aotError(
          `AOT: <Text ellipsizeMode> "${String(mode)}" is not drawn by the engine`,
          "use 'tail' or 'clip'.",
        ),
        modeAttribute,
      );
    }

    assigns.push({
      field: 'ellipsize_mode',
      value: ELLIPSIZE_MODES[mode as string],
    });
  }

  return assigns;
}

/**
 * An attribute's value, which must fold; the error is pinned to the attribute.
 *
 * @param attribute  The attribute.
 * @param scope  Compile-time constants in reach.
 * @param message  The error when it does not fold.
 *
 * @returns The folded value.
 */
function foldAttr(
  attribute: t.JSXAttribute,
  scope: Scope,
  message: string,
): unknown {
  try {
    return evalStaticOrThrow(attrExpr(attribute), scope, message);
  } catch (error) {
    throw at(error as AotError, attribute);
  }
}

/**
 * A folded `activeOpacity` as a number in 0..1. Everything else is an error HERE, where the source line
 * is still in reach: it would otherwise reach floatConstant and land in the package as a value that
 * is not a number, or quietly means something the app never asked for — a bare
 * `activeOpacity` is `true`, so 1, which is not dim at all; `{false}` is an invisible one.
 *
 * @param value  The folded value.
 * @param attribute  The attribute, for the error's location.
 *
 * @returns The opacity.
 */
function opacityLiteralOrThrow(
  value: unknown,
  attribute: t.JSXAttribute,
): number {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    // JSON.stringify turns NaN into the STRING "null", which reads as a different mistake entirely.
    const shown =
      typeof value === 'number'
        ? String(value)
        : (JSON.stringify(value) ?? String(value));
    const error = aotError(
      `AOT: <TouchableOpacity activeOpacity> must be a number between 0 and 1 (got ${shown})`,
      'it is the opacity the node dims to while held — 0 is invisible, 1 is no dim at all. RN defaults it to 0.2.',
    );
    if (attribute.loc) {
      error.aotLoc = attribute.loc.start;
    }

    throw error;
  }

  return value;
}

/**
 * Lowers <TouchableOpacity>'s press feedback: a Pressable node plus one synthetic animated value bound to its
 * opacity. Press-in snaps it to activeOpacity, press-out fades it back to whatever the style asks for. Flow A
 * builds the same thing out of hooks (TouchableOpacity.mts); here the feedback runs on the engine's native
 * driver with no JS on the device at all. Returns the value's bind, and the two fades for the event loop to
 * fold into its press handlers.
 *
 * @param element  The <TouchableOpacity>.
 * @param nodeId  The node's variable.
 * @param staticAssigns  The style's constant writes.
 * @param dynamicAssigns  The style's state-driven writes.
 * @param binds  The style's animated-value binds.
 * @param output  Everything emitted so far.
 * @param scope  Compile-time constants in reach.
 *
 * @returns The opacity bind, and the fade to run on onPressIn and the one to run on onPressOut.
 */
function touchablePressFades(
  element: t.JSXElement,
  nodeId: string,
  staticAssigns: StaticAssign[],
  dynamicAssigns: DynAssign[],
  binds: AnimBind[],
  output: Out,
  scope: Scope,
): {bind: AnimBind; fades: Record<string, IrPressFade>} {
  // The press feedback owns the node's opacity, so the style may not animate it or drive it from state.
  const hasAnimatedOpacity = binds.some(
    bind => bind.prop === 'ER_PROP_OPACITY',
  );
  if (
    hasAnimatedOpacity ||
    dynamicAssigns.some(assign => assign.field === 'opacity')
  ) {
    throw aotError(
      `AOT: <TouchableOpacity> cannot take ${hasAnimatedOpacity ? 'an Animated' : 'a state-driven'} opacity`,
      "the press feedback owns this node's opacity — a second writer does not blend with " +
        'it, it races it. To animate opacity yourself, use <Pressable>: the dim is just ' +
        'onPressIn/onPressOut driving an Animated.Value (see TouchableOpacity.js for the ' +
        'whole of it).',
    );
  }

  // lowerStyle scaled static opacity to 0–255 (the resting value); a NaN one is refused later.
  const opacityAssign = staticAssigns.find(
    assign => assign.field === 'opacity',
  );
  const restingRaw = opacityAssign
    ? Number(opacityAssign.value) / OPACITY_OPAQUE
    : 1;
  const restingOpacity = Number.isFinite(restingRaw) ? restingRaw : 1;

  // The dim target: a folded activeOpacity, or RN's default.
  const activeAttribute = namedAttr(element.openingElement, 'activeOpacity');
  const activeOpacity = activeAttribute
    ? opacityLiteralOrThrow(
        evalStaticOrThrow(
          attrExpr(activeAttribute),
          scope,
          'AOT: <TouchableOpacity activeOpacity> must be a compile-time constant',
          'the dim target is baked into the handler, so it cannot come from state.',
        ),
        activeAttribute,
      )
    : TOUCHABLE_ACTIVE_OPACITY;

  // Bind a fresh animated value, starting at rest, to the node's opacity.
  const slotName = `anim_press_${nodeId}`;
  checkNumber(restingOpacity);
  output.childAnimations.push({slotName, initial: restingOpacity});

  // Each fade is one timing animation of that value.
  return {
    bind: {slotName, prop: 'ER_PROP_OPACITY'},
    fades: {
      onPressIn: {value: slotName, opacity: activeOpacity, durationMs: 0},
      onPressOut: {
        value: slotName,
        opacity: restingOpacity,
        durationMs: TOUCHABLE_RESTORE_MS,
      },
    },
  };
}

/**
 * Shows a typed element only while the state-driven conditional it was built under picks it, as the host-node
 * path does through `display`. The engine derives a Modal's display from `modal_visible`, so a Modal's
 * condition gates that flag instead.
 *
 * @param node  The element's node.
 * @param show  When it shows.
 */
function applyShow(node: IrNode, show: IrShow): void {
  if (node.type !== 'ER_NODE_MODAL') {
    node.stateProps.push({field: 'display', value: {kind: 'shown', show}});
    return;
  }

  const constantAt = node.constantProps.findIndex(
    assign => assign.field === 'modal_visible',
  );
  if (constantAt >= 0) {
    const [visible] = node.constantProps.splice(constantAt, 1);
    node.stateProps.push({
      field: 'modal_visible',
      value: {
        kind: 'whileShown',
        show,
        value: {kind: 'constant', value: visible.value},
      },
    });
    return;
  }

  const visible = node.stateProps.find(
    assign => assign.field === 'modal_visible',
  )!;
  visible.value = {kind: 'whileShown', show, value: visible.value};
}

/**
 * Lowers an event prop's function to a handler: a useCallback compiles once per instance and is shared, a
 * callback prop compiles in its caller's environment, and an inline function compiles where it is.
 *
 * @param attribute  The event prop.
 * @param output  Everything emitted so far.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 *
 * @returns The handler's name.
 */
export function lowerEventHandler(
  attribute: t.JSXAttribute,
  output: Out,
  environment: Env,
  state: StateTable,
): string {
  const handlerExpression = attrExpr(attribute);
  const eventName = (attribute.name as t.JSXIdentifier).name;
  // The events whose data only their own handler reads.
  const carries =
    eventName === 'onLayout'
      ? 'layout'
      : eventName === 'onScroll'
        ? 'scroll'
        : eventName === 'onMomentumScrollEnd'
          ? 'rest'
          : PRESS_EVENTS.has(eventName)
            ? 'press'
            : null;
  const carried = {
    layout: carries === 'layout',
    scroll: carries === 'scroll' || carries === 'rest',
    press: carries === 'press',
  };
  if (
    handlerExpression.type === 'Identifier' &&
    environment.callbacks?.has(handlerExpression.name)
  ) {
    // A useCallback compiles to one shared handler, namespaced by cbPrefix so each child instance gets its own.
    // Its onLayout, onScroll or press use gets a handler of its own, since only that event carries the layout rect,
    // the offset or where the press is. The key's `layout:` and the name's `layout_callback_` can't come from an identifier, so they never
    // meet another callback.
    const callbackKey = `${environment.callbackPrefix ?? ''}${handlerExpression.name}`;
    const emittedKey = carries ? `${carries}:${callbackKey}` : callbackKey;
    let handlerName = output.emittedCallbacks.get(emittedKey);
    if (!handlerName) {
      handlerName = `${carries ? `${carries}_callback_` : 'callback_'}${callbackKey}`;
      output.emittedCallbacks.set(emittedKey, handlerName);
      output.handlers.push({
        kind: 'callback',
        name: handlerName,
        callback: lowerHandler(
          environment.callbacks.get(handlerExpression.name)!,
          {...environment, ...carried},
          state,
          output,
        ),
      });
    }

    return handlerName;
  }

  const handlerName = `handler_${output.handlers.length}`;
  if (
    handlerExpression.type === 'Identifier' &&
    environment.functionProps?.has(handlerExpression.name)
  ) {
    // Inline a callback prop's function, compiled in the caller's env/state so its setters and locals resolve.
    const callbackProp = environment.functionProps.get(handlerExpression.name)!;
    output.handlers.push({
      kind: 'callback',
      name: handlerName,
      callback: lowerHandler(
        callbackProp.node,
        {...callbackProp.environment, ...carried},
        callbackProp.state,
        output,
      ),
    });
  } else if (isFn(handlerExpression)) {
    output.handlers.push({
      kind: 'callback',
      name: handlerName,
      callback: lowerHandler(
        handlerExpression,
        {...environment, ...carried},
        state,
        output,
      ),
    });
  } else {
    throw aotError(
      `AOT: ${(attribute.name as t.JSXIdentifier).name} must be an inline function, a useCallback, or a callback prop`,
      `pass an inline arrow (onPress={() => setX(…)}), a useCallback identifier, or a ` +
        `function prop received by this component.`,
    );
  }

  return handlerName;
}

/**
 * Lowers one JSX element (see emitBranch and emitNode, the located entry points): dispatches the typed
 * elements (Svg, Switch, Dial, TextInput, ActivityIndicator, Modal), the wrappers (FlatList, SectionList,
 * Button, ImageBackground) and function components to their emitters, and builds a generic host node (View / Text / Pressable / TouchableOpacity / Image /
 * ScrollView) itself: style, text, events, refs, and children.
 *
 * @param element  The element.
 * @param scope  Compile-time constants in reach.
 * @param output  Everything emitted so far.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param options  How the element is placed.
 *
 * @returns What the element lowered to: its node, or what a component picks as the app runs.
 */
function emitBranchImpl(
  element: t.JSXElement,
  scope: Scope,
  output: Out,
  environment: Env,
  state: StateTable,
  options: EmitOptions = {},
): IrBranch {
  // A context's provider stands for the one element it wraps.
  const context = providedContextOf(element, environment);
  if (context) {
    return emitProvider(
      element,
      context,
      scope,
      output,
      environment,
      state,
      options,
    );
  }

  // Refuse any prop the element does not declare, whatever its value, then drop the no-ops and the props that
  // fold to undefined before dispatch.
  // A component in this file wins over a built-in that is no host node, as its binding would in JS.
  const tag = resolveTag(element.openingElement);
  const localComponent = !NODE_TYPES[tag] && output.components.has(tag);
  const spec = localComponent ? undefined : elementSpec(tag);
  if (spec) {
    checkAttributes(spec, element.openingElement);
    if (spec.children === 'none') {
      checkNoChildren(spec, element.children);
    }

    element = withoutPlatformNoOps(spec, element);
  }

  element = omitUndefinedAttrs(element, scope, environment);

  const typed = (node: IrNode): IrElement => {
    if (options.show) {
      applyShow(node, options.show);
    }

    return {kind: 'node', id: node.id, node};
  };
  if (localComponent) {
    return emitComponent(element, scope, output, environment, state, options);
  }
  if (tag === 'Svg') {
    return typed(emitSvg(element, scope, output, environment, state, options));
  }
  if (tag === 'Switch') {
    return typed(emitSwitch(element, scope, output, environment, state));
  }
  if (tag === 'Dial')
    return typed(emitDial(element, scope, output, environment, state));
  if (tag === 'TextInput') {
    return typed(emitTextInput(element, scope, output, environment, state));
  }
  if (tag === 'ActivityIndicator') {
    return typed(emitActivityIndicator(element, scope, output, environment));
  }
  if (tag === 'Modal') {
    return typed(emitModal(element, scope, output, environment, state));
  }
  if (tag === 'FlatList') {
    return emitFlatList(element, scope, output, environment, state, options);
  }
  if (tag === 'SectionList') {
    return emitSectionList(element, scope, output, environment, state, options);
  }
  if (tag === 'Button') {
    return emitButton(element, scope, output, environment, state, options);
  }
  if (tag === 'ImageBackground') {
    return emitImageBackground(
      element,
      scope,
      output,
      environment,
      state,
      options,
    );
  }

  // Anything else must be a host node.
  const nodeType = NODE_TYPES[tag];
  if (!nodeType) {
    throw aotError(
      `AOT: unknown element <${tag}> (not a built-in or a component of the app)`,
      `<${tag}> must be a built-in (View / Text / Pressable / TouchableOpacity / Image / ` +
        `ScrollView / Svg + shapes / Animated.*) or a function component in this file or ` +
        `one of the app's own files it imports. Check the import and the spelling.`,
    );
  }

  // A disabled <Pressable> / <TouchableOpacity> has no press handlers or dim; the engine has no disabled flag.
  const isPressDisabled =
    (tag === 'Pressable' || tag === 'TouchableOpacity') &&
    pressableIsDisabled(element, tag, scope);

  // Reject spreads, which the loops below would silently drop, except {...pan.panHandlers}.
  const panSpreads: PanResponderRecord[] = [];
  for (const spread of element.openingElement.attributes) {
    if (spread.type !== 'JSXSpreadAttribute') continue;

    let panResponder;
    try {
      panResponder = panSpreadTarget(spread.argument, environment);
    } catch (error) {
      if (spread.loc && !(error as AotError).aotLoc) {
        (error as AotError).aotLoc = spread.loc.start;
      }
      throw error;
    }

    if (panResponder) {
      panSpreads.push(panResponder);
      continue;
    }

    const spreadError = aotError(
      `AOT: a spread {...} on <${tag}> is not supported`,
      `list each prop explicitly (e.g. style={…} onPress={…}). The only spread a host ` +
        `element understands is a PanResponder's ({...pan.panHandlers}); otherwise spread ` +
        `props are supported on a function component instance whose spread object folds to a ` +
        `compile-time constant.`,
    );
    if (spread.loc) {
      spreadError.aotLoc = spread.loc.start;
    }

    throw spreadError;
  }

  // Allocate the node and collect its style, text content, and image attributes.
  const nodeId = `n${output.allocateNodeId()}`;
  const {staticAssigns, dynamicAssigns, binds, fontFamily} =
    collectStyleAssigns(element.openingElement, scope, environment, spec!);
  if (tag === 'Text') {
    staticAssigns.push(...lowerTextTruncation(element.openingElement, scope));
  }

  // A <Text> with a nested <Text> becomes inline SPANS; otherwise a single (possibly dynamic) string.
  const spans =
    tag === 'Text'
      ? collectTextSpans(element.children, scope, environment)
      : null;
  const text =
    tag === 'Text' && !spans
      ? lowerNodeText(element.children, scope, environment)
      : null;
  // An <Image>'s resize/tint are static, so fold them into staticAssigns for both the static and dynamic paths.
  const image =
    tag === 'Image' ? resolveImageAttrs(element, environment, output) : null;
  checkEngineString(
    image?.imageName ?? null,
    'ER_IMAGE_NAME_MAX',
    `image name "${image?.imageName}"`,
  );
  if (image?.resizeMode) {
    staticAssigns.push({field: 'resize_mode', value: image.resizeMode});
  }
  if (image?.tintColor) {
    staticAssigns.push({field: 'tint_color', value: image.tintColor});
  }

  // `visible` is `display` as in Flow A (style `display` wins); not in collectStyleAssigns, which <Modal> shares.
  const visibleAttribute = element.openingElement.attributes.find(
    (attribute): attribute is t.JSXAttribute =>
      attribute.type === 'JSXAttribute' &&
      attribute.name &&
      attribute.name.name === 'visible',
  );
  if (
    visibleAttribute &&
    !staticAssigns.some(assign => assign.field === 'display') &&
    !dynamicAssigns.some(assign => assign.field === 'display')
  ) {
    const expression =
      visibleAttribute.value == null ? null : attrExpr(visibleAttribute); // bare `visible` === true
    if (expression == null) {
      staticAssigns.push({field: 'display', value: 'ER_DISPLAY_FLEX'});
    } else {
      try {
        staticAssigns.push({
          field: 'display',
          value: evalStatic(expression, scope)
            ? 'ER_DISPLAY_FLEX'
            : 'ER_DISPLAY_NONE',
        });
      } catch {
        dynamicAssigns.push({
          field: 'display',
          value: {kind: 'visible', value: lowerExpr(expression, environment)},
        });
      }
    }
  }

  // delayLongPress must fold since it is baked into props; 0 becomes 1 ms because 0 means "default" to the engine.
  const delayAttribute = namedAttr(element.openingElement, 'delayLongPress');
  if (delayAttribute) {
    const delayError = aotError(
      `AOT: <${tag} delayLongPress> must fold to a number`,
      'pass a literal or a module-level constant in milliseconds, e.g. delayLongPress={800}.',
    );
    if (delayAttribute.value == null) {
      throw delayError;
    }

    let delayMs;
    try {
      delayMs = Number(evalStatic(attrExpr(delayAttribute), scope));
    } catch {
      throw delayError;
    }

    if (!Number.isFinite(delayMs)) {
      throw delayError;
    }

    staticAssigns.push({
      field: 'long_press_ms',
      value: Math.min(MAX_LONG_PRESS_MS, Math.max(1, Math.round(delayMs))),
    });
  }

  if (tag === 'ScrollView') {
    lowerScrollProps(
      element.openingElement,
      staticAssigns,
      dynamicAssigns,
      scope,
      environment,
    );
  }

  lowerFocusProps(
    element.openingElement,
    tag,
    staticAssigns,
    dynamicAssigns,
    scope,
    environment,
    isPressDisabled,
  );

  // A state-driven conditional flips `display` in the update; pushed last to beat the element's visible/display.
  if (options.show) {
    dynamicAssigns.push({
      field: 'display',
      value: {kind: 'shown', show: options.show},
    });
  }

  // <TouchableOpacity>'s own opacity binding, on top of any the style asked for.
  const press =
    tag === 'TouchableOpacity' && !isPressDisabled
      ? touchablePressFades(
          element,
          nodeId,
          staticAssigns,
          dynamicAssigns,
          binds,
          output,
          scope,
        )
      : null;

  // A host node wires its binds (the press feedback's last), then its refs, events and PanResponders.
  const wiring: IrWire[] = binds.map((bind, index) => ({
    kind: 'bind',
    bind,
    index,
  }));
  if (press) {
    wiring.push({kind: 'bind', bind: press.bind, index: binds.length});
  }
  for (const slot of lowerRefBinds(element.openingElement, environment)) {
    wiring.push({kind: 'ref', slot});
  }

  const node: IrNode = {
    id: nodeId,
    location: currentLoc(),
    uses: currentUses(),
    type: nodeType,
    constantProps: staticAssigns,
    stateProps: dynamicAssigns,
    placeholder: null,
    text,
    image:
      image?.imageNameDynamic != null
        ? {kind: 'value', value: image.imageNameDynamic}
        : image?.imageName != null
          ? {kind: 'static', name: image.imageName}
          : null,
    fontFamily,
    spans,
    wiring,
    children: [],
  };
  if (tag === 'Text') {
    recordFontUse(node, output);
  }

  // Compile each event prop into a handler; a disabled one drops its press events.
  const fadesWired = new Set<string>();
  for (const attribute of element.openingElement.attributes) {
    if (attribute.type !== 'JSXAttribute') continue;

    const eventType = EVENT_TYPES[(attribute.name as t.JSXIdentifier).name];
    if (!eventType) continue;

    if (
      isPressDisabled &&
      PRESS_EVENTS.has((attribute.name as t.JSXIdentifier).name)
    ) {
      continue;
    }

    let handlerName = lowerEventHandler(attribute, output, environment, state);

    // Wrap the app's press-in/out with the fade; prepending would dim every other element sharing a useCallback.
    const pressFade = press?.fades[(attribute.name as t.JSXIdentifier).name];
    if (pressFade) {
      const wrapperName = `handler_${output.handlers.length}`;
      output.handlers.push({
        kind: 'pressFade',
        name: wrapperName,
        fade: pressFade,
        then: handlerName,
      });
      handlerName = wrapperName;
      fadesWired.add((attribute.name as t.JSXIdentifier).name);
    }

    wiring.push({kind: 'event', event: eventType, handler: handlerName});
  }

  // Whichever end of the press the app did not handle itself is the fade on its own.
  if (press) {
    for (const eventName of ['onPressIn', 'onPressOut']) {
      if (fadesWired.has(eventName)) continue;
      const fadeHandlerName = `handler_${output.handlers.length}`;
      output.handlers.push({
        kind: 'pressFade',
        name: fadeHandlerName,
        fade: press.fades[eventName],
        then: null,
      });
      wiring.push({
        kind: 'event',
        event: EVENT_TYPES[eventName],
        handler: fadeHandlerName,
      });
    }
  }

  // A PanResponder is lowered on the first node that spreads it.
  for (const panResponder of panSpreads) {
    wiring.push({
      kind: 'responder',
      pan: emitPanResponder(panResponder, output, environment, state),
    });
  }

  checkInterpolations(node);

  // A <Text>'s children are its text, already consumed above.
  if (tag !== 'Text') {
    node.children = emitChildren(
      element.children,
      scope,
      output,
      environment,
      state,
    );
  }

  return {kind: 'node', id: nodeId, node};
}

/**
 * `element` without the attributes whose value folds to `undefined` in this scope — typically a prop a
 * child component was never given. Flow A omits an undefined prop, so every reader has to see it as absent;
 * read as a value, `visible` would hide the node and `placeholder` would print the word "undefined". This
 * is the one place that rule lives: every element reaches its reader through here. A copy is returned only
 * when something is dropped, because the same JSX node is emitted once per scope (each .map row, each
 * component instance) and one scope's answer must not leak into another's.
 *
 * @param element  The element.
 * @param scope  Compile-time constants in reach.
 * @param environment  The expression environment.
 *
 * @returns The element, or a copy of it without those attributes.
 */
function omitUndefinedAttrs(
  element: t.JSXElement,
  scope: Scope,
  environment: Env,
): t.JSXElement {
  const attributes = element.openingElement.attributes;
  // Built lazily: the runtime-aware scope plus the global `undefined`, so `SHOW ? true : undefined` folds too.
  let foldingScope: Scope | null = null;
  const keptAttributes = attributes.filter(attribute => {
    if (
      attribute.type !== 'JSXAttribute' ||
      attribute.value?.type !== 'JSXExpressionContainer'
    ) {
      return true;
    }

    foldingScope ??= Object.assign(
      Object.create(foldScope(environment, scope)),
      {
        undefined,
      },
    );
    try {
      const value = evalStatic(
        attribute.value.expression,
        foldingScope!,
        'boot',
      );
      if (buildValueOf(value) !== undefined) return true;
      foldBoot(value); // undefined on this panel only: omitting it assumes the panel
      return false;
    } catch {
      return true; // not a compile-time value — its reader decides
    }
  });

  return keptAttributes.length === attributes.length
    ? element
    : {
        ...element,
        openingElement: {...element.openingElement, attributes: keptAttributes},
      };
}

/**
 * Refuses an interpolation table holding a number that isn't finite, at the element that binds it rather than when
 * its build lines are written.
 *
 * @param node  The node.
 */
export function checkInterpolations(node: IrNode): void {
  for (const wire of node.wiring) {
    if (wire.kind !== 'bind' || !wire.bind.interpolation) continue;
    for (const point of [
      ...wire.bind.interpolation.input,
      ...wire.bind.interpolation.output,
    ]) {
      checkNumber(point);
    }
  }
}

/**
 * Lowers one JSX element where one is wanted: a component that picks what it returns by state is refused.
 *
 * @param element  The element.
 * @param scope  Compile-time constants in reach.
 * @param output  Everything emitted so far.
 * @param environment  The expression environment.
 * @param state  The component's state table.
 * @param options  How the element is placed.
 *
 * @returns What the element lowered to.
 */
function emitNodeImpl(
  element: t.JSXElement,
  scope: Scope,
  output: Out,
  environment: Env,
  state: StateTable,
  options: EmitOptions = {},
): IrElement {
  const branch = emitBranchImpl(
    element,
    scope,
    output,
    environment,
    state,
    options,
  );
  if (branch && branch.kind !== 'conditional') return branch;
  throw aotError(
    `AOT: ${describeElement(element)} picks what it returns as the app runs, where one element is wanted`,
    'a list row must be one element: wrap it in a <View>.',
  );
}

/** Lowers one JSX element to its engine node; an AOT error it throws is pinned to the element. */
export const emitNode = withLoc(emitNodeImpl);

/** Lowers one JSX element where a conditional may stand too, as a component that picks what it returns gives. */
export const emitBranch = withLoc(emitBranchImpl);
