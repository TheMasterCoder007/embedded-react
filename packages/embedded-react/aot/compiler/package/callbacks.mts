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

import {parameterOf, setOf} from '../stored-callbacks.mts';
import type {CallbackSet, StoredCallback} from '../types.mts';
import type {RegisterType} from './bytecode.mts';

/*----------------------------------------------------------------------------------------------------------------------
 - Classes
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The program's callback sets: the stored callbacks each function slot, row field and register can name. A value
 * is a callback's place in its set.
 *
 * @class CallbackPlan
 */
export class CallbackPlan {
  private readonly sets: CallbackSet[] = [];
  /** Each callback's function, once the functions are numbered. */
  readonly functions = new Map<StoredCallback, number>();

  /**
   * A set's index in the callbacks table.
   *
   * @param set  The set, or one merged into it.
   *
   * @returns The index.
   */
  set(set: CallbackSet): number {
    const root = setOf(set);
    const known = this.sets.indexOf(root);
    return known < 0 ? this.sets.push(root) - 1 : known;
  }

  /**
   * A callback's place in its set.
   *
   * @param callback  The callback.
   *
   * @returns The place.
   */
  member(callback: StoredCallback): number {
    return setOf(callback.set).callbacks.indexOf(callback);
  }

  /**
   * The registers a set's callbacks are entered with: one for each value its calls pass.
   *
   * @param set  The set.
   *
   * @returns Their types.
   */
  parameters(set: CallbackSet): RegisterType[] {
    const root = setOf(set);
    return (root.calls[0] ?? []).map((_, position) => {
      const held = parameterOf(root, position);
      return held.slotKind === 'string'
        ? 'string'
        : held.slotKind === 'float'
          ? 'float'
          : held.isBoolean
            ? 'bool'
            : 'int';
    });
  }

  /**
   * The callbacks of the set at an index.
   *
   * @param index  The set's index.
   *
   * @returns The callbacks.
   */
  callbacks(index: number): StoredCallback[] {
    return this.sets[index].callbacks;
  }

  /**
   * The callbacks table: each set's functions.
   *
   * @returns The table.
   */
  table(): number[][] {
    return this.sets.map(set =>
      set.callbacks.map(callback => this.functions.get(callback)!),
    );
  }
}
