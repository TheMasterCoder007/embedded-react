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

// savedData in Flow A, over a faked firmware and in the simulators. Whether a bundle keeps its fields through a
// restart on the real bridge is test/erb-frames' job (saved-data.tsx).
import {afterEach, describe, expect, it} from 'vitest';
import {
  clearSavedData,
  endSavedDataDeclarations,
  savedData,
} from '../savedData.mts';

const DEFAULTS = {
  brightness: 80,
  setTemp: 21.5,
  vesselName: 'Boat',
  isFahrenheit: false,
};

const TYPES = {
  brightness: 'i',
  setTemp: 'f',
  vesselName: 's',
  isFahrenheit: 'b',
} as const;

const METHODS = [
  'storage.getInt@1:i:si',
  'storage.setInt@1:v:si',
  'storage.getFloat@1:f:sf',
  'storage.setFloat@1:v:sf',
  'storage.getString@1:s:ss',
  'storage.setString@1:v:ss',
  'storage.remove@1:v:s',
];

type Stored = number | string;

/** A firmware with the storage module, which keeps what it is given and records each call. */
function firmware(kept = new Map<string, Stored>()) {
  const calls: string[] = [];
  globalThis.__erNative = {
    find: (name: string, version: number, signature: string) =>
      METHODS.indexOf(`${name}@${version}:${signature}`),
    findEvent: () => -1,
    call: (index: number, key: string, value?: Stored) => {
      const method = METHODS[index].split('@')[0].slice('storage.'.length);
      calls.push(`${method}(${key})`);
      if (method === 'remove') {
        kept.delete(key);
        return undefined;
      }
      if (method.startsWith('set')) {
        kept.set(key, value as Stored);
        return undefined;
      }
      const stored = kept.get(key);
      const wanted = method === 'getString' ? 'string' : 'number';
      return typeof stored === wanted ? stored : value;
    },
  } as never;
  return {calls, kept};
}

afterEach(() => {
  delete globalThis.__erNative;
  delete globalThis.__erPersist;
  delete globalThis.__erSavedValues;
  endSavedDataDeclarations();
});

describe('savedData', () => {
  it('starts each field at its default, and reads what the firmware keeps', () => {
    firmware(
      new Map<string, Stored>([
        ['brightness', 45],
        ['isFahrenheit', 1],
      ]),
    );
    const saved = savedData(DEFAULTS, TYPES);
    expect({...saved}).toEqual({
      brightness: 45,
      setTemp: 21.5,
      vesselName: 'Boat',
      isFahrenheit: true,
    });
  });

  it('stores a write at once, under the field name, and skips one that changes nothing', () => {
    const {calls, kept} = firmware();
    const saved = savedData(DEFAULTS, TYPES);
    calls.length = 0;
    saved.brightness = 45;
    saved.brightness = 45;
    saved.setTemp = 22;
    saved.vesselName = 'Ship';
    saved.isFahrenheit = true;
    saved.vesselName = 'Ship';
    expect(calls).toEqual([
      'setInt(brightness)',
      'setFloat(setTemp)',
      'setString(vesselName)',
      'setInt(isFahrenheit)',
    ]);
    expect(Object.fromEntries(kept)).toEqual({
      brightness: 45,
      setTemp: 22,
      vesselName: 'Ship',
      isFahrenheit: 1,
    });
  });

  it('keeps a value as its type does', () => {
    firmware();
    const saved = savedData(DEFAULTS, TYPES);
    saved.brightness = 12.9;
    saved.setTemp = 0.1;
    expect(saved.brightness).toBe(12);
    expect(saved.setTemp).toBe(Math.fround(0.1));
  });

  it('cuts a string to 255 bytes, at a whole character', () => {
    const {kept} = firmware();
    const saved = savedData(DEFAULTS, TYPES);
    saved.vesselName = 'x'.repeat(300);
    expect(saved.vesselName).toBe('x'.repeat(255));
    expect(kept.get('vesselName')).toBe('x'.repeat(255));
    // é is two bytes, so 127 of them fit after one x, and a 128th doesn't.
    saved.vesselName = 'x' + 'é'.repeat(200);
    expect(saved.vesselName).toBe('x' + 'é'.repeat(127));
    // An emoji is four bytes and two UTF-16 units, and is kept or dropped whole.
    saved.vesselName = 'xxx' + '😀'.repeat(100);
    expect(saved.vesselName).toBe('xxx' + '😀'.repeat(63));
    const long = savedData({name: 'y'.repeat(400)}, {name: 's'});
    expect(long.name).toBe('y'.repeat(255));
  });

  it('reads a field stored as another type as its default', () => {
    firmware(new Map<string, Stored>([['vesselName', 7]]));
    expect(savedData(DEFAULTS, TYPES).vesselName).toBe('Boat');
  });

  it('removes every field on clearSavedData, and puts back the defaults', () => {
    const {calls, kept} = firmware();
    const saved = savedData(DEFAULTS, TYPES);
    saved.brightness = 45;
    saved.vesselName = 'Ship';
    calls.length = 0;
    clearSavedData(saved);
    expect(calls).toEqual([
      'remove(brightness)',
      'remove(setTemp)',
      'remove(vesselName)',
      'remove(isFahrenheit)',
    ]);
    expect(kept.size).toBe(0);
    expect({...saved}).toEqual(DEFAULTS);
    expect(() => clearSavedData({})).toThrow('takes saved data');
  });

  it('runs on its defaults on a firmware without the storage module', () => {
    globalThis.__erNative = {
      find: () => -1,
      findEvent: () => -1,
      call: () => {
        throw new Error('nothing to call');
      },
    } as never;
    const saved = savedData(DEFAULTS, TYPES);
    expect({...saved}).toEqual(DEFAULTS);
    saved.brightness = 45;
    expect(saved.brightness).toBe(45);
    clearSavedData(saved);
    expect(saved.brightness).toBe(80);
  });

  it('keeps its values in the simulators through a reload', () => {
    const first = savedData(DEFAULTS, TYPES, true);
    first.brightness = 45;
    first.isFahrenheit = true;
    first.vesselName = 'Ship';
    const reloaded = savedData(DEFAULTS, TYPES, true);
    expect({...reloaded}).toEqual({
      brightness: 45,
      setTemp: 21.5,
      vesselName: 'Ship',
      isFahrenheit: true,
    });
    clearSavedData(reloaded);
    expect({...savedData(DEFAULTS, TYPES, true)}).toEqual(DEFAULTS);
  });

  it("uses the simulator's own store when it has one", () => {
    const store = new Map<string, string>();
    globalThis.__erPersist = {
      get: (key: string) => store.get(key),
      set: (key: string, value: string) => void store.set(key, value),
    } as never;
    savedData(DEFAULTS, TYPES, true).brightness = 45;
    expect([...store.keys()]).toEqual(['savedData:brightness']);
    expect(savedData(DEFAULTS, TYPES, true).brightness).toBe(45);
  });

  it('refuses a second declaration in another file', () => {
    firmware();
    savedData(DEFAULTS, TYPES, false, 'src/data.ts');
    expect(() =>
      savedData({count: 1}, {count: 'i'}, false, 'src/more.ts'),
    ).toThrow('savedData() is called in src/data.ts and in src/more.ts');
  });

  it('takes the same declaration again when the app loads again', () => {
    firmware();
    savedData(DEFAULTS, TYPES, false, 'src/data.ts');
    // A reload that failed before the app registered runs the same file again.
    expect(() =>
      savedData(DEFAULTS, TYPES, false, 'src/data.ts'),
    ).not.toThrow();
    // Once the app has registered, a reload may have moved the declaration.
    endSavedDataDeclarations();
    expect(() =>
      savedData(DEFAULTS, TYPES, false, 'src/moved.ts'),
    ).not.toThrow();
  });

  it('reads an Int field that was a boolean, and a boolean that was an Int', () => {
    firmware(
      new Map<string, Stored>([
        ['brightness', 1],
        ['isFahrenheit', 45],
      ]),
    );
    const saved = savedData(DEFAULTS, TYPES);
    expect(saved.brightness).toBe(1);
    expect(saved.isFahrenheit).toBe(true);
  });

  it('needs the types the bundler passes', () => {
    expect(() => savedData(DEFAULTS)).toThrow('has no field types');
  });
});
