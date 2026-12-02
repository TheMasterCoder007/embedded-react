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

// The lib half of the incremental "soft" reload: when only the app chunk is re-evaluated into a resident
// context, re-registering a (new) root component must reuse the existing root — React reconciles old→new
// in place rather than leaking a fresh root each reload — and usePersistentState must survive, because the
// __erPersist store lives in the context, not the app chunk. Mirrors what the device does when it swaps
// just the app section and keeps the vendor resident.

import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';

let setRootCount;
let persistStore;

function installMocks() {
  let lastHandle = 0;
  setRootCount = 0;
  persistStore = new Map();
  globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  globalThis.screen = {width: 480, height: 320};
  globalThis.__erPersist = {
    get: key => persistStore.get(key),
    set: (key, value) => persistStore.set(key, value),
  };
  globalThis.NativeUI = {
    createNode: type => ({id: ++lastHandle, type, props: {}, children: []}),
    setProps: (node, props) => {
      node.props = props;
    },
    setRoot: () => {
      setRootCount++;
    },
    appendChild: (parent, child) => parent.children.push(child),
    insertBefore: (parent, child, before) => {
      const index = parent.children.indexOf(before);
      parent.children.splice(
        index < 0 ? parent.children.length : index,
        0,
        child,
      );
    },
    removeChild: (parent, child) => {
      const index = parent.children.indexOf(child);
      if (index >= 0) parent.children.splice(index, 1);
    },
    destroyNode: () => {},
    setEvent: () => {},
    setTextSpans: () => {},
    setVectorOps: () => {},
    commit: () => {},
    now: () => 0,
    maxVectorOps: 4096,
    maxVectorPaints: 1024,
    maxVectorGrads: 256,
  };
}

describe('AppRegistry soft reload (resident root + persisted state)', () => {
  beforeEach(() => {
    vi.resetModules(); // fresh AppRegistry/renderer/reconciler module state per test
    installMocks();
  });
  afterEach(() => {
    delete globalThis.NativeUI;
    delete globalThis.screen;
    delete globalThis.__erPersist;
    delete globalThis.__erAppRegistered;
  });

  it('marks the registration for the host to check', async () => {
    const {createElement} = (await import('react')).default;
    const {AppRegistry} = await import('../AppRegistry.mts');
    expect(globalThis.__erAppRegistered).toBeUndefined();
    AppRegistry.registerComponent('demo', () => () => createElement('View'));
    expect(globalThis.__erAppRegistered).toBe(true);
  });

  it('reuses the root and preserves usePersistentState across an app-chunk reload', async () => {
    const {createElement} = (await import('react')).default;
    const {AppRegistry} = await import('../AppRegistry.mts');
    const {usePersistentState} = await import('../usePersistentState.mts');

    let seen = null;
    let setN = null;

    // "App v1" — the running app.
    function AppV1() {
      const [count, setCount] = usePersistentState('counter', 0);
      setN = setCount;
      seen = {version: 'v1', n: count};
      return createElement('View', {});
    }
    AppRegistry.registerComponent('demo', () => AppV1);
    expect(seen).toEqual({version: 'v1', n: 0});
    expect(setRootCount).toBe(1); // root created once

    // User interacts: bump the persisted value (writes through to the __erPersist store).
    setN(1);
    expect(JSON.parse(persistStore.get('counter'))).toBe(1);

    // "Edit + save" — only the app chunk re-evaluates; AppRegistry is resident, so re-register a NEW
    // component. This is the soft reload.
    function AppV2() {
      const [count] = usePersistentState('counter', 0);
      seen = {version: 'v2', n: count};
      return createElement('View', {});
    }
    AppRegistry.registerComponent('demo', () => AppV2);

    // New code ran (v2), persisted state survived (n === 1), and the root was NOT recreated.
    expect(seen).toEqual({version: 'v2', n: 1});
    expect(setRootCount).toBe(1);
  });
});
