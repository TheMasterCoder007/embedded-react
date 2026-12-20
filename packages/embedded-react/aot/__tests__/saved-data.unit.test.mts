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

import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, it, expect} from 'vitest';
import {compilePackage} from '../compile.mts';
import {lowerApp} from '../compiler/lower.mts';
import {nativeHeaders} from '../compiler/native-header.mts';
import {signatureOf} from '../compiler/native-modules.mts';
import {resolveOptions} from '../compiler/options.mts';
import {
  addSavedDataTypes,
  savedInterfaceIn,
  storageModule,
  STORAGE_SOURCE,
} from '../compiler/saved-data.mts';

// Saved data: one savedData() declaration, whose fields boot loads from the firmware's storage module and whose
// writes are stored. What a board keeps through a power cycle is test/erb-frames' job (saved-data.tsx).

const RUNTIME = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../runtime',
);

const OPTIONS = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useRef, useState} from 'react';\n" +
  "import {Pressable, Text, View, savedData, clearSavedData} from 'embedded-react';\n" +
  "import type {Int} from 'embedded-react';\n";

const INTERFACE =
  'interface AppData { brightness: Int; setTemp: number; vesselName: string; isFahrenheit: boolean; }\n';

const DEFAULTS =
  "{brightness: 80, setTemp: 21.5, vesselName: 'Boat', isFahrenheit: false}";

const DATA = `${INTERFACE}export const Saved = savedData<AppData>(${DEFAULTS});\n`;

type Files = Record<string, string>;

/** An app that shows a state, with a button that runs a handler. */
const appOf = (before: string, handler: string, hooks = '', jsx = '') =>
  `${HEAD}${before}export function App() {\n` +
  `  const [shown, setShown] = useState(0);\n${hooks}\n` +
  `  return <View><Pressable onPress={() => {${handler}}}><Text>x</Text></Pressable>${jsx}` +
  `<Text>{shown}</Text></View>;\n}\n`;

const lower = (source: string, sourceFiles: Files = {}) =>
  lowerApp(source, resolveOptions({...OPTIONS, sourceFiles}));

const compiles = (source: string, sourceFiles: Files = {}) =>
  expect(() =>
    compilePackage(source, 'app', {...OPTIONS, sourceFiles}),
  ).not.toThrow();

/** The message and hint a compile fails with. */
const failure = (source: string, sourceFiles: Files = {}): string => {
  try {
    compilePackage(source, 'app', {...OPTIONS, sourceFiles});
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the compile passed');
};

/** The fields boot loads from storage, as `name: kind`. */
const loadedFields = (source: string, sourceFiles: Files = {}) =>
  lower(source, sourceFiles)
    .boot.slots.filter(slot => slot.saved)
    .map(slot => `${slot.field.replace(/^saved_/, '')}: ${slot.type.kind}`);

/** Every storage call a lowered app makes, by method, with the key it is given. */
function storageCalls(lowered: unknown, found: string[] = []): string[] {
  if (!lowered || typeof lowered !== 'object') return found;
  if (Array.isArray(lowered)) {
    lowered.forEach(each => storageCalls(each, found));
    return found;
  }
  const record = lowered as Record<string, any>;
  const name = record.call?.import?.name ?? record.import?.name;
  if (typeof name === 'string' && name.startsWith('storage.')) {
    const key = (record.call?.callArguments ?? record.callArguments)?.[0];
    found.push(`${name.slice('storage.'.length)}(${key?.value})`);
  }
  for (const [key, value] of Object.entries(record)) {
    if (key !== 'loc' && key !== 'source') storageCalls(value, found);
  }
  return found;
}

/** The stores and removes the app's handlers make. A get is boot's, which a field a handler reads carries along. */
const handlerCalls = (source: string, sourceFiles: Files = {}) => [
  ...new Set(
    storageCalls(lower(source, sourceFiles).output.handlers).filter(
      call => !call.startsWith('get'),
    ),
  ),
];

describe('saved data', () => {
  describe('the declaration', () => {
    it("loads each field of the issue's example at boot, by its type", () => {
      const source = appOf(DATA, 'setShown(Saved.brightness);');
      expect(loadedFields(source)).toEqual(['brightness: int']);
      const all = appOf(
        DATA,
        'Saved.brightness = 1; Saved.setTemp = 2.5; Saved.isFahrenheit = true; clearSavedData(Saved);',
        '',
        '<Text>{Saved.vesselName}</Text>',
      );
      expect(loadedFields(all)).toEqual([
        'brightness: int',
        'setTemp: float',
        'vesselName: string',
        'isFahrenheit: bool',
      ]);
      compiles(all);
    });

    it('reads its types from the defaults when it names no interface', () => {
      const source = appOf(
        "const Saved = savedData({count: 3, ratio: 1.5, whole: 2.0, on: true, name: ''});\n",
        'Saved.count += 1; Saved.ratio = 2; Saved.whole = 3; Saved.on = !Saved.on; clearSavedData(Saved);',
      );
      expect(loadedFields(source)).toEqual([
        'count: int',
        'ratio: float',
        'whole: float',
        'on: bool',
        'name: string',
      ]);
    });

    it('takes an object type written in place, and a type alias', () => {
      for (const declaration of [
        'const Saved = savedData<{level: Int; gain: number}>({level: 1, gain: 2});\n',
        'type Kept = {level: Int; gain: number};\nconst Saved = savedData<Kept>({level: 1, gain: 2});\n',
      ]) {
        const source = appOf(
          declaration,
          'Saved.level = 2; Saved.gain = 3; setShown(Saved.level);',
        );
        expect(loadedFields(source)).toEqual(['level: int', 'gain: float']);
      }
    });

    it('reads an interface and a declaration in an imported file', () => {
      const files = {
        'data.ts':
          "import {savedData} from 'embedded-react';\nimport type {Int} from 'embedded-react';\n" +
          DATA,
        'types.ts':
          "import type {Int} from 'embedded-react';\nexport interface Kept { level: Int; }\n",
      };
      const imported = appOf(
        "import {Saved} from './data';\n",
        'Saved.brightness = 3; setShown(Saved.brightness);',
      );
      expect(loadedFields(imported, files)).toEqual(['brightness: int']);
      compiles(imported, files);

      const typed = appOf(
        "import type {Kept} from './types';\nconst Saved = savedData<Kept>({level: 4});\n",
        'Saved.level = 3; setShown(Saved.level);',
      );
      expect(loadedFields(typed, files)).toEqual(['level: int']);
      compiles(typed, files);
    });

    it('needs no storage call for a field the app never uses', () => {
      const source = appOf(DATA, 'setShown(1);');
      expect(loadedFields(source)).toEqual([]);
    });
  });

  describe('a write', () => {
    it('stores the field under its name, with the setter of its type', () => {
      const calls = (handler: string) => handlerCalls(appOf(DATA, handler));
      expect(calls('Saved.brightness = shown;')).toEqual([
        'setInt(brightness)',
      ]);
      expect(calls('Saved.setTemp = shown / 2;')).toEqual([
        'setFloat(setTemp)',
      ]);
      expect(calls("Saved.vesselName = 'Ship';")).toEqual([
        'setString(vesselName)',
      ]);
      expect(calls('Saved.isFahrenheit = !Saved.isFahrenheit;')).toEqual([
        'setInt(isFahrenheit)',
      ]);
    });

    it('stores a compound assignment and an update', () => {
      const calls = (handler: string) => handlerCalls(appOf(DATA, handler));
      expect(calls('Saved.brightness += 5;')).toEqual(['setInt(brightness)']);
      expect(calls('Saved.brightness++;')).toEqual(['setInt(brightness)']);
    });

    it('removes every field on clearSavedData', () => {
      const source = appOf(DATA, 'clearSavedData(Saved);');
      expect(handlerCalls(source)).toEqual([
        'remove(brightness)',
        'remove(setTemp)',
        'remove(vesselName)',
        'remove(isFahrenheit)',
      ]);
    });
  });

  describe('a start', () => {
    it('sets a useState that starts from a field when its component is built', () => {
      const source =
        HEAD +
        DATA +
        'export function App() {\n' +
        '  const [level, setLevel] = useState(Saved.brightness * 2);\n' +
        '  const [name] = useState(() => Saved.vesselName);\n' +
        '  const kept = useRef(Saved.brightness);\n' +
        '  return <Pressable onPress={() => { kept.current += 1; setLevel(kept.current); }}>' +
        '<Text>{level}{name}</Text></Pressable>;\n}\n';
      const lowered = lower(source);
      // The states hold the defaults, which the build can know.
      const starts = Object.fromEntries(
        lowered.state.flatMap(state =>
          state.kind === 'scalar' ? [[state.name, state.initial]] : [],
        ),
      );
      expect(starts.level).toBe(160);
      expect(starts.name).toBe('Boat');
      expect(lowered.output.mountEffects).toHaveLength(3);
      compiles(source);
    });
  });

  describe('a state without a setter', () => {
    it('is given a setter name nothing in reach has', () => {
      const source =
        HEAD +
        DATA +
        'const set$level = 1;\n' +
        'export function App() {\n' +
        '  const set$level$ = 2;\n' +
        '  const [level] = useState(Saved.brightness);\n' +
        '  const [other] = useState(Saved.brightness + set$level + set$level$);\n' +
        '  return <View><Text>{level}{other}</Text></View>;\n}\n';
      const lowered = lower(source);
      expect(lowered.output.mountEffects).toHaveLength(2);
      compiles(source);
    });
  });

  // Every way the saved data can be named, hidden and used.
  describe('by source, shadow and use', () => {
    const SOURCES: Record<
      string,
      {before: string; name: string; files: Files}
    > = {
      'declared in the file': {before: DATA, name: 'Saved', files: {}},
      'imported from a file': {
        before: "import {Saved} from './data';\n",
        name: 'Saved',
        files: {
          'data.ts':
            "import {savedData} from 'embedded-react';\nimport type {Int} from 'embedded-react';\n" +
            DATA,
        },
      },
      'imported under another name': {
        before: "import {Saved as Kept} from './data';\n",
        name: 'Kept',
        files: {
          'data.ts':
            "import {savedData} from 'embedded-react';\nimport type {Int} from 'embedded-react';\n" +
            DATA,
        },
      },
    };

    /** Each use: its handler, hooks and JSX, and the storage calls its handler makes. */
    const USES: Record<
      string,
      (name: string) => {
        handler: string;
        hooks?: string;
        jsx?: string;
        calls: string[];
      }
    > = {
      'read in a handler': name => ({
        handler: `setShown(${name}.brightness);`,
        calls: [],
      }),
      'read in the render': name => ({
        handler: 'setShown(1);',
        jsx: `<Text>{${name}.brightness}</Text>`,
        calls: [],
      }),
      'set in a handler': name => ({
        handler: `${name}.brightness = shown;`,
        calls: ['setInt(brightness)'],
      }),
      'set in an effect': name => ({
        handler: 'setShown(shown + 1);',
        hooks: `  useEffect(() => { ${name}.brightness = shown; }, [shown]);`,
        calls: [],
      }),
      'set in a module function': name => ({
        handler: 'dim(); setShown(1);',
        calls: ['setInt(brightness)'],
      }),
      'starts a state': name => ({
        handler: 'setLevel(level + 1);',
        hooks: `  const [level, setLevel] = useState(${name}.brightness);`,
        jsx: '<Text>{level}</Text>',
        calls: [],
      }),
      cleared: name => ({
        handler: `clearSavedData(${name});`,
        calls: [
          'remove(brightness)',
          'remove(setTemp)',
          'remove(vesselName)',
          'remove(isFahrenheit)',
        ],
      }),
    };

    for (const [sourceName, {before, name, files}] of Object.entries(SOURCES)) {
      for (const [useName, use] of Object.entries(USES)) {
        it(`${sourceName}, ${useName}`, () => {
          const {handler, hooks, jsx, calls} = use(name);
          const source = appOf(
            `${before}function dim() { ${name}.brightness = 10; }\n`,
            handler,
            hooks,
            jsx,
          );
          expect(handlerCalls(source, files)).toEqual(calls);
          compiles(source, files);
        });

        it(`${sourceName}, ${useName}, hidden by a local of its name`, () => {
          // The handler's own object takes the name, so nothing in it is saved.
          const {hooks, jsx} = use(name);
          const source = appOf(
            `${before}function dim() { ${name}.brightness = 10; }\n`,
            `const ${name} = {brightness: 5}; setShown(${name}.brightness);`,
            hooks,
            jsx,
          );
          expect(handlerCalls(source, files)).toEqual([]);
          compiles(source, files);
        });
      }

      it(`${sourceName}, hidden by a parameter of its name`, () => {
        const source = appOf(
          `${before}function twice(${name}: {brightness: number}) { return ${name}.brightness * 2; }\n`,
          'setShown(twice({brightness: 4}));',
        );
        expect(handlerCalls(source, files)).toEqual([]);
        expect(loadedFields(source, files)).toEqual([]);
        compiles(source, files);
      });
    }
  });

  describe('refused', () => {
    const declared = (declaration: string) =>
      failure(appOf(declaration, 'setShown(1);'));

    it.each([
      ['let Saved = savedData({count: 1});\n', 'must be bound to a const'],
      [
        'const Saved = savedData({count: 1});\nconst Other = savedData({more: 1});\n',
        'declares its saved data once',
      ],
      ['const Saved = savedData();\n', 'takes one object of defaults'],
      ['const Saved = savedData({});\n', 'is given no fields'],
      ['const Saved = savedData({list: [1, 2]});\n', "isn't a literal"],
      ['const Saved = savedData({count: 1 + 2});\n', "isn't a literal"],
      [
        'const Saved = savedData({aVeryLongFieldName: 1});\n',
        'a name of 18 characters, but a key holds 15',
      ],
      [
        "const Saved = savedData({'my-field': 1});\n",
        "a name storage can't use as a key",
      ],
      [
        'const Saved = savedData<{count: Int}>({count: 1.5});\n',
        'is an Int, but its default is a number',
      ],
      [
        "const Saved = savedData<{count: Int}>({count: 'one'});\n",
        'is an Int, but its default is a string',
      ],
      [
        'const Saved = savedData<{name: string}>({name: 1});\n',
        'is a string, but its default is an Int',
      ],
      [
        'const Saved = savedData<{count: Int}>({count: 3000000000});\n',
        'past what an Int holds',
      ],
      [
        'const Saved = savedData<{count: Int; other: Int}>({count: 1});\n',
        'the saved field other has no default',
      ],
      [
        'const Saved = savedData<{count: Int}>({count: 1, other: 2});\n',
        'the interface has no such field',
      ],
      ['const Saved = savedData<{count?: Int}>({count: 1});\n', 'is optional'],
      [
        'const Saved = savedData<{list: Int[]}>({list: 1});\n',
        "has a type that can't be saved",
      ],
      [
        'const Saved = savedData<{inner: {count: Int}}>({inner: 1});\n',
        "has a type that can't be saved",
      ],
      [
        'const Saved = savedData<Missing>({count: 1});\n',
        "can't find the interface Missing",
      ],
      [
        `const Saved = savedData({name: '${'x'.repeat(256)}'});\n`,
        'longer than the 255 bytes',
      ],
      [
        "interface Storage { read(): Int; }\nconst Mine = nativeModule<Storage>('storage', 1);\n" +
          'const Saved = savedData({count: 1});\n',
        'a native module named "storage"',
      ],
    ])('%s', (declaration, message) => {
      expect(
        declared(
          declaration.includes('nativeModule')
            ? "import {nativeModule} from 'embedded-react';\n" + declaration
            : declaration,
        ),
      ).toContain(message);
    });

    it('a call outside a module-level const', () => {
      const source = appOf(
        '',
        'const kept = savedData({count: 1}); setShown(1);',
      );
      expect(failure(source)).toContain('outside a module-level const');
    });

    it('a field used at module level, before boot loads it', () => {
      for (const use of [
        'const DOUBLE = Saved.brightness * 2;\n',
        'let level = Saved.brightness;\n',
        'Saved.brightness = 5;\n',
      ]) {
        expect(failure(appOf(DATA + use, 'setShown(1);'))).toContain(
          'the saved field brightness is used at module level',
        );
      }
    });

    it("an app name that is the storage module's own", () => {
      for (const use of [
        'const __erStorage = 1;\n',
        'function __erStorage() { return 1; }\n',
        'function twice(__erStorage: number) { return __erStorage * 2; }\n',
      ]) {
        expect(
          failure(appOf(DATA + use, 'setShown(Saved.brightness);')),
        ).toContain(
          'the name __erStorage is the one saved data reads the storage module by',
        );
      }
      // An app without saved data keeps the name.
      expect(() =>
        compilePackage(
          appOf('const __erStorage = 1;\n', 'setShown(__erStorage);'),
          'app',
          OPTIONS,
        ),
      ).not.toThrow();
    });

    it('clearSavedData() without the saved data', () => {
      expect(failure(appOf(DATA, 'clearSavedData();'))).toContain(
        'clearSavedData() takes the saved data',
      );
      expect(failure(appOf('', 'clearSavedData(1);'))).toContain(
        'the app declares no saved data',
      );
    });
  });

  describe('the storage module', () => {
    it("is the firmware's header", () => {
      const [header, ...others] = nativeHeaders(STORAGE_SOURCE);
      expect(others).toEqual([]);
      expect(header.file).toBe('storage_module.h');
      // Stale? Write nativeHeaders(STORAGE_SOURCE)[0].text to runtime/storage_module.h.
      expect(header.text).toBe(
        readFileSync(join(RUNTIME, header.file), 'utf8').replace(/\r\n/g, '\n'),
      );
    });

    it("has the signatures Flow A's savedData() looks up", () => {
      const runtime = readFileSync(
        join(
          RUNTIME,
          '../packages/embedded-react/src/embedded-react/savedData.mts',
        ),
        'utf8',
      );
      const module = storageModule();
      expect(module.name).toBe('storage');
      expect(module.optional).not.toBeNull();
      for (const member of module.members) {
        if (member.kind !== 'method') continue;
        expect(runtime).toContain(`${member.name}: '${signatureOf(member)}'`);
      }
    });
  });

  describe('in Flow A', () => {
    it("gives savedData() each field's type", () => {
      const typed = addSavedDataTypes(
        `${HEAD}${INTERFACE}export const Saved = savedData<AppData>(${DEFAULTS});\n`,
      );
      expect(typed).toContain(
        `savedData<AppData>(${DEFAULTS}, {"brightness":"i","setTemp":"f","vesselName":"s","isFahrenheit":"b"}, false, "");`,
      );
    });

    it('says so in the simulators, and names the file', () => {
      const typed = addSavedDataTypes(
        'const Saved = savedData({count: 1});\n',
        () => null,
        true,
        'src/data.ts',
      );
      expect(typed).toBe(
        'const Saved = savedData({count: 1}, {"count":"i"}, true, "src/data.ts");\n',
      );
    });

    it('leaves a file without a declaration as it is', () => {
      const source =
        'const savedData = 1;\nexport const twice = savedData * 2;\n';
      expect(addSavedDataTypes(source)).toBe(source);
    });

    it('reads an interface the file imports', () => {
      const typed = addSavedDataTypes(
        "import type {Kept} from './types';\nconst Saved = savedData<Kept>({level: 1});\n",
        name =>
          savedInterfaceIn('export interface Kept { level: number; }\n', name),
      );
      expect(typed).toContain('{"level":"f"}');
    });

    it('refuses what Flow B refuses', () => {
      expect(() =>
        addSavedDataTypes('const Saved = savedData({list: []});\n'),
      ).toThrow("isn't a literal");
      expect(() =>
        addSavedDataTypes(
          'function App() { const kept = savedData({count: 1}); }\n',
        ),
      ).toThrow('outside a module-level const');
      expect(() =>
        addSavedDataTypes(
          'const Saved = savedData({count: 1});\nconst Other = savedData({more: 1});\n',
        ),
      ).toThrow('declares its saved data once');
    });
  });
});
