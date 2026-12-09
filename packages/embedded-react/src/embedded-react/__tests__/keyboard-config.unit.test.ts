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

// setKeyboardConfig over a mocked NativeUI: the named layouts go to the bridge in order, and inputs find them
// by name.
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {buildProps as BuildProps} from '../../props.mts';
import type {setKeyboardConfig as SetKeyboardConfig} from '../index';

let configs: unknown[];
let setKeyboardConfig: typeof SetKeyboardConfig;
let buildProps: typeof BuildProps;

beforeEach(async () => {
  configs = [];
  (globalThis as Record<string, unknown>).NativeUI = {
    setKeyboardConfig: (config: unknown) => configs.push(config),
  };
  vi.resetModules();
  ({setKeyboardConfig} = await import('../imperative.mts'));
  ({buildProps} = await import('../../props.mts'));
});

const typeOf = (keyboardType: string) =>
  buildProps('TextInput', {style: {}, keyboardType}).keyboardType;

describe('setKeyboardConfig', () => {
  it('hands the bridge the named layouts in order, and numbers them for inputs', () => {
    const pin = [[[{char: '1'}]]];
    const hex = [[[{char: 'f'}]]];
    setKeyboardConfig({keyGap: 3, layouts: {pin, hex}});
    expect(configs).toEqual([{keyGap: 3, layouts: [pin, hex]}]);
    expect(['pin', 'hex', 'numeric'].map(typeOf)).toEqual([2, 3, 1]);
  });

  it('forgets the layouts when the config has none', () => {
    setKeyboardConfig({layouts: {pin: [[[{char: '1'}]]]}});
    setKeyboardConfig({keyGap: 3});
    setKeyboardConfig();
    expect(configs.slice(1)).toEqual([{keyGap: 3, layouts: []}, null]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(typeOf('pin')).toBe(0);
    warn.mockRestore();
  });
});
