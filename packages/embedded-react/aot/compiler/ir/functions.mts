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

import type {MountScope, SlotKind} from '../types.mts';
import type {
  IrCompletion,
  IrCompletionWait,
  IrStartChain,
} from './animations.mts';
import type {IrExpr, NativeImport, NativeType} from './expressions.mts';
import type {IrPanEvent, IrPanResponder} from './pan-responder.mts';
import type {IrCallback, IrStmt} from './statements.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Implementation
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The name of the slot that says an effect's cleanup is due.
 *
 * @param effectId  The effect's number.
 *
 * @returns The slot's name.
 */
export const armedFlag = (effectId: number): string =>
  `effect${effectId}_armed`;

/*----------------------------------------------------------------------------------------------------------------------
 - Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** A <TouchableOpacity> fade: one timing animation of the node's opacity value. */
export interface IrPressFade {
  /** The animated value's handle. */
  value: string;
  opacity: number;
  durationMs: number;
}

/** An event handler: a function with the engine's event callback signature. */
export type IrHandler =
  | {kind: 'callback'; name: string; callback: IrCallback}
  /** A press fade, then the app's own handler for the event, if it has one. */
  | {kind: 'pressFade'; name: string; fade: IrPressFade; then: string | null}
  | {kind: 'panEvent'; pan: IrPanResponder; event: IrPanEvent};

/** A setInterval / setTimeout callback. Its slot is reserved before the body lowers, which may add timers. */
export interface IrTimerFunction {
  name: string;
  callback: IrCallback | null;
  /** The branch its component is built with: its timers stop when the branch is destroyed. */
  scope?: MountScope | null;
}

/** A native event an app subscribes to, as the firmware registers it. */
export interface NativeEvent {
  /** `module.event`. */
  name: string;
  version: number;
  /** 'v', ':', then the values it is posted with, as a native method's signature lists its parameters. */
  signature: string;
  /** The values one by one, a record's fields in order, as the cells hold them. */
  params: NativeType[];
  /** The optional module it is part of, or null when the firmware must have it. */
  module: number | null;
}

/** An optional native module: every method and event of its interface, which together say whether it is there. */
export interface IrOptionalModule {
  name: string;
  methods: NativeImport[];
  events: NativeEvent[];
}

/**
 * A useNativeEvent's handler, entered with the event's values. It does nothing unless `mounted` holds: the
 * conditions its component is built under, and its list row being in use.
 */
export interface IrNativeEventHandler {
  name: string;
  event: NativeEvent;
  /** The locals the handler reads its values through, in order. */
  values: string[];
  /** The names the app gives its values, for the debug file: a record's field as `name.field`, or null for none. */
  valueNames: (string | null)[];
  /** Whether its component is mounted, or null when it always is. */
  mounted: IrExpr | null;
  callback: IrCallback;
}

/** An animation's on_complete callbacks, in the order the app declares them. */
export type IrAnimationCallback =
  | {kind: 'completion'; completion: IrCompletion}
  /** Starts the completion's wait once the last animation has finished. */
  | {kind: 'completionWait'; completion: IrCompletion; wait: IrCompletionWait}
  /** A chain's step callbacks, and the repeat of a loop. */
  | {kind: 'chain'; chain: IrStartChain};

/**
 * A dep-driven useEffect, `effect_<id>()`: it runs at mount, then again from the update whenever a dep
 * changed against the copy kept from the last run.
 */
export interface IrDepEffect {
  id: number;
  dependencies: IrExpr[];
  body: IrStmt[];
  /** It ends in a `return () => …`, so each run first runs the last run's cleanup, if that run reached it. */
  hasCleanup: boolean;
  /** The cleanup, `effect_<id>_cleanup()`, once lowered. */
  cleanup: IrStmt[] | null;
  /** The branch its component is built with: it runs only while the branch is built. */
  scope?: MountScope | null;
}

/** A function an effect runs in, in the order the effects lower. */
export type IrEffectFunction =
  | {kind: 'effect'; effect: IrDepEffect}
  | {kind: 'cleanup'; effect: IrDepEffect}
  /** A mount-once effect with an early `return`, which needs a function of its own. */
  | {kind: 'mount'; name: string; body: IrStmt[]};

/**
 * What the build runs, once, after the first update. One of a component in a branch runs each time the branch is
 * built instead.
 */
export type IrMountEffect = {scope?: MountScope | null} & (
  | {kind: 'inline'; callback: IrCallback}
  | {kind: 'call'; name: string; updatesState: boolean}
  /** Runs a dep-driven effect and keeps a copy of each dep. */
  | {kind: 'depEffect'; effect: IrDepEffect}
);

/** A variable that effects and animation chains keep between calls. */
export type IrStaticDecl =
  /** An effect local its cleanup reads after the run. */
  | {kind: 'local'; name: string; slotKind: SlotKind}
  /** Whether an effect's last run reached its cleanup. */
  | {kind: 'armed'; effect: IrDepEffect}
  /** The copy of each dep an effect keeps from its last run. */
  | {kind: 'deps'; effect: IrDepEffect}
  /** A looping chain's pass counter and start value. */
  | {kind: 'chain'; chain: IrStartChain};
