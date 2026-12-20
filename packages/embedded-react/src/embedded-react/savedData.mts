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

// savedData — the values an app keeps through a power cycle: `const Saved = savedData<AppData>({brightness: 80})`.
// The app declares its own fields, each with a default, and reads and writes them by name. The firmware only stores
// them, through its `storage` native module: a get, a set and a remove, keyed by the field's name. The module is
// optional, so on a firmware without it the fields hold their defaults and a write only changes the value in memory.
//
// Flow B (AOT): the compiler turns the declaration into a slot for each field, which boot loads from storage, and
// each write into a call that stores it (see aot/compiler/saved-data.mts).
//
// Flow A: the bundler passes each field's type, since the types are gone by then: an Int, a number, a boolean or a
// string. Each field is read from storage here, as the app loads, and a write that changes it is stored at once.
//
// The simulators: the bundler also says so, and the values are kept in the simulator's own store instead, which
// lasts through a hot reload.

import {nativeModule} from './nativeModule.mts';

/** A field's type: an Int, a number, a boolean or a string. */
type TypeCode = 'i' | 'f' | 'b' | 's';

type Value = number | boolean | string;

/** The firmware's storage module. A boolean is stored as an integer. */
interface Storage {
  available: boolean;
  getInt(key: string, fallback: number): number;
  setInt(key: string, value: number): void;
  getFloat(key: string, fallback: number): number;
  setFloat(key: string, value: number): void;
  getString(key: string, fallback: string): string;
  setString(key: string, value: string): void;
  remove(key: string): void;
}

/** What the simulators keep a value as. */
interface Kept {
  type: 'int' | 'float' | 'string';
  value: number | string;
}

declare global {
  /** The simulators' saved values, by key, when the simulator keeps no store of its own. */
  var __erSavedValues: Map<string, string> | undefined;
}

// The storage module's signatures, as the bundler would read them from its interface.
const SIGNATURES = {
  methods: {
    getInt: 'i:si',
    setInt: 'v:si',
    getFloat: 'f:sf',
    setFloat: 'v:sf',
    getString: 's:ss',
    setString: 'v:ss',
    remove: 'v:s',
  },
  events: {},
};

const STORE_PREFIX = 'savedData:';

// The most bytes of UTF-8 a saved string holds.
const MAX_STRING_BYTES = 255;

// A string cut to the bytes a field holds, at a whole character.
function cutToFit(text: string): string {
  let bytes = 0;
  let index = 0;
  while (index < text.length) {
    const codePoint = text.codePointAt(index) as number;
    const size =
      codePoint < 0x80
        ? 1
        : codePoint < 0x800
          ? 2
          : codePoint < 0x10000
            ? 3
            : 4;
    if (bytes + size > MAX_STRING_BYTES) {
      return text.slice(0, index);
    }
    bytes += size;
    index += codePoint > 0xffff ? 2 : 1;
  }
  return text;
}

// What a value becomes in its field: as Flow B's slot keeps it.
const CONVERSIONS: Record<TypeCode, (value: unknown) => Value> = {
  i: value => Math.trunc(Number(value)) | 0,
  f: value => Math.fround(Number(value)),
  b: value => !!value,
  s: value => cutToFit(String(value)),
};

// How to put each saved data back to its defaults.
const CLEARS = new WeakMap<object, () => void>();

// The simulators' storage: the simulator's own store, which lasts through a hot reload, or a map when it has none.
function simulatedStorage(): Omit<Storage, 'available'> {
  const read = (key: string): Kept | null => {
    const persisted = globalThis.__erPersist;
    const text = persisted
      ? persisted.get(STORE_PREFIX + key)
      : globalThis.__erSavedValues?.get(key);
    if (!text) {
      return null;
    }
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  };
  const write = (key: string, kept: Kept | null): void => {
    // The simulator's store has no remove, so a removed value is kept as nothing.
    const text = kept ? JSON.stringify(kept) : '';
    const persisted = globalThis.__erPersist;
    if (persisted) {
      persisted.set(STORE_PREFIX + key, text);
      return;
    }
    globalThis.__erSavedValues ??= new Map();
    globalThis.__erSavedValues.set(key, text);
  };
  const get = (type: Kept['type'], key: string, fallback: Value): Value => {
    const kept = read(key);
    return kept && kept.type === type ? kept.value : fallback;
  };
  return {
    getInt: (key, fallback) => get('int', key, fallback) as number,
    setInt: (key, value) => write(key, {type: 'int', value}),
    getFloat: (key, fallback) => get('float', key, fallback) as number,
    setFloat: (key, value) => write(key, {type: 'float', value}),
    getString: (key, fallback) => get('string', key, fallback) as string,
    setString: (key, value) => write(key, {type: 'string', value}),
    remove: key => write(key, null),
  };
}

// The value storage holds for a field, or its default.
function loaded(
  storage: Storage,
  key: string,
  type: TypeCode,
  initial: Value,
): Value {
  switch (type) {
    case 'i':
      return storage.getInt(key, initial as number);
    case 'f':
      return storage.getFloat(key, initial as number);
    case 'b':
      return storage.getInt(key, initial ? 1 : 0) !== 0;
    case 's':
      return storage.getString(key, initial as string);
  }
}

function store(storage: Storage, key: string, type: TypeCode, value: Value) {
  switch (type) {
    case 'i':
      storage.setInt(key, value as number);
      break;
    case 'f':
      storage.setFloat(key, value as number);
      break;
    case 'b':
      storage.setInt(key, value ? 1 : 0);
      break;
    case 's':
      storage.setString(key, value as string);
      break;
  }
}

// The file the app's saved data is declared in, while the app loads.
let declaredIn: string | undefined;

// The app has loaded: the next savedData() is a reload's, which may have moved the declaration.
export function endSavedDataDeclarations(): void {
  declaredIn = undefined;
}

// `defaults` gives each field its value until one is stored. The bundler passes `types`, `simulated` in the
// simulators, and the file the call is in.
export function savedData<T extends object>(
  defaults: T,
  types?: Record<string, TypeCode>,
  simulated?: boolean,
  file?: string,
): T {
  if (!types) {
    throw new Error(
      'savedData() has no field types; build the app with the embedded-react CLI, which reads its interface',
    );
  }
  // Two declarations would read and write the same keys. The bundler refuses two in one file.
  if (file !== undefined) {
    if (declaredIn !== undefined && declaredIn !== file) {
      throw new Error(
        `an app declares its saved data once, but savedData() is called in ${declaredIn} and in ${file}; ` +
          'keep every saved field in one savedData() call',
      );
    }
    declaredIn = file;
  }
  const storage: Storage = nativeModule.optional(
    'storage',
    1,
    SIGNATURES,
    simulated ? simulatedStorage() : undefined,
  ) as any;
  const data = {} as T;
  const values = new Map<string, Value>();
  const initials = new Map<string, Value>();
  for (const key of Object.keys(types)) {
    const type = types[key];
    const initial = CONVERSIONS[type]((defaults as any)[key]);
    initials.set(key, initial);
    values.set(
      key,
      storage.available ? loaded(storage, key, type, initial) : initial,
    );
    Object.defineProperty(data, key, {
      enumerable: true,
      get: () => values.get(key),
      set: (value: unknown) => {
        const next = CONVERSIONS[type](value);
        // Storing what is already there would wear the flash for nothing.
        if (next === values.get(key)) {
          return;
        }
        values.set(key, next);
        if (storage.available) {
          store(storage, key, type, next);
        }
      },
    });
  }
  CLEARS.set(data, () => {
    for (const [key, initial] of initials) {
      values.set(key, initial);
    }
    if (storage.available) {
      for (const key of initials.keys()) {
        storage.remove(key);
      }
    }
  });
  return data;
}

// Removes every field of the saved data from storage, and puts each back to its default.
export function clearSavedData(data: object): void {
  const clear = CLEARS.get(data);
  if (!clear) {
    throw new Error(
      'clearSavedData() takes saved data, as savedData() returns it',
    );
  }
  clear();
}
