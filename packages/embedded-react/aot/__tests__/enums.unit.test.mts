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

import {describe, it, expect} from 'vitest';
import {parse} from '@babel/parser';
import {compilePackage} from '../compile.mts';
import {lowerEnums} from '../compiler/ts-enums.mts';
import {evalStatic} from '../compiler/static-eval.mts';
import type * as t from '@babel/types';

// TypeScript enums, as the constant objects TypeScript makes of them. What an app built on them shows is checked in
// both flows by the enums frames.

const TSX = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useState} from 'react';\n" +
  "import {Pressable, Text, View} from 'embedded-react';\n";

/**
 * The constant each of a file's enums is.
 *
 * @param source  The file.
 *
 * @returns The constants, by name.
 */
const enumsOf = (source: string): Record<string, unknown> => {
  const ast = parse(source, {sourceType: 'module', plugins: ['typescript']});
  lowerEnums(ast);
  const found: Record<string, unknown> = {};
  for (const statement of ast.program.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration'
        ? statement.declaration
        : statement;
    if (declaration?.type !== 'VariableDeclaration') continue;
    const [declarator] = declaration.declarations;
    found[(declarator.id as t.Identifier).name] = evalStatic(
      declarator.init!,
      {},
    );
  }
  return found;
};

/** The message lowering a file's enums fails with. */
const enumFailure = (source: string): string => {
  try {
    lowerEnums(parse(source, {sourceType: 'module', plugins: ['typescript']}));
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('the enums lowered');
};

/** The package an app compiles to. */
const programOf = (
  source: string,
  sourceFiles: Record<string, string> = {},
): Buffer =>
  Buffer.from(
    compilePackage(HEAD + source, 'app', {...TSX, sourceFiles}).program,
  );

/** An app that starts a state from `start`, sets it to `next` and shows it. */
const stateApp = (before: string, start: string, next: string) =>
  before +
  'export function App() {\n' +
  `  const [mode, setMode] = useState(${start});\n` +
  `  return <View><Pressable onPress={() => setMode(${next})}><Text>p</Text></Pressable><Text>{mode}</Text></View>;\n` +
  '}\n';

describe('an enum', () => {
  it.each([
    [
      'numbers counted from 0',
      'enum E { A, B, C }',
      {A: 0, B: 1, C: 2, 0: 'A', 1: 'B', 2: 'C'},
    ],
    [
      'numbers counted on from a value',
      'enum E { A = 5, B, C = -1, D }',
      {A: 5, B: 6, C: -1, D: 0, 5: 'A', 6: 'B', '-1': 'C', 0: 'D'},
    ],
    ['strings', "enum E { A = 'a', B = 'b' }", {A: 'a', B: 'b'}],
    [
      'members worked out from the ones before',
      'enum E { A = 1 << 0, B = 1 << 1, AB = A | B, C = E.AB * 2, N = ~0, H = 0x10 >> 1 }',
      {
        A: 1,
        B: 2,
        AB: 3,
        C: 6,
        N: -1,
        H: 8,
        1: 'A',
        2: 'B',
        3: 'AB',
        6: 'C',
        '-1': 'N',
        8: 'H',
      },
    ],
    [
      'strings worked out',
      "enum E { A = 'a', B = A + 'b', C = `c` }",
      {A: 'a', B: 'ab', C: 'c'},
    ],
    [
      'quoted names',
      "enum E { 'a-b' = 1, 'c d' }",
      {'a-b': 1, 'c d': 2, 1: 'a-b', 2: 'c d'},
    ],
    ['a const enum', 'const enum E { A = 2, B }', {A: 2, B: 3, 2: 'A', 3: 'B'}],
    ['one exported', 'export enum E { A }', {A: 0, 0: 'A'}],
  ])('is a constant object: %s', (_name, source, expected) => {
    expect(enumsOf(source).E).toEqual(expected);
  });

  it('reads an enum declared before it', () => {
    expect(
      enumsOf("enum F { X = 'x' }\nenum E { A = F.X, B = A + '!' }").E,
    ).toEqual({A: 'x', B: 'x!'});
  });

  it('is scoped to the block it is declared in', () => {
    expect(() =>
      lowerEnums(
        parse(
          'enum E { A = 1 }\n' +
            'function f() { enum E { B = 2 } }\n' +
            'function g() { enum E { C = 3 } enum I { D = E.C + 1 } }\n' +
            'function h() { enum I { D = E.A + 1 } }\n',
          {sourceType: 'module', plugins: ['typescript']},
        ),
      ),
    ).not.toThrow();
    expect(
      enumFailure('function f() { enum L { X = 5 } }\nenum T { Y = L.X }'),
    ).toContain("enum member T.Y isn't a value the compiler can work out");
  });

  it('is declared again in another component', () => {
    expect(() =>
      programOf(
        'enum E { A = 1 }\n' +
          'function Child() { enum E { B = 2 } const [n, setN] = useState(E.B); return <Text>{n}</Text>; }\n' +
          'function Other() { enum E { B = 3 } return <Text>{E.B}</Text>; }\n' +
          'export function App() { const [m, setM] = useState(E.A); return <View><Text>{m}</Text><Child /><Other /></View>; }\n',
      ),
    ).not.toThrow();
  });

  it('is dropped when only declared, with its export', () => {
    const ast = parse(
      'declare enum E { A }\nexport declare enum F { B }\nexport const G = 1;',
      {sourceType: 'module', plugins: ['typescript']},
    );
    lowerEnums(ast);
    expect(ast.program.body).toHaveLength(1);
    expect(ast.program.body[0]).toMatchObject({
      type: 'ExportNamedDeclaration',
      declaration: {type: 'VariableDeclaration'},
    });
  });

  it.each([
    [
      'set from a function call',
      'enum Mode { Heat = pick(), Cool }',
      "enum member Mode.Heat isn't a value the compiler can work out",
    ],
    [
      'set from a later member',
      'enum Mode { Heat = Cool, Cool = 1 }',
      "enum member Mode.Heat isn't a value the compiler can work out",
    ],
    [
      'with no value after a string',
      "enum Mode { Heat = 'heat', Cool }",
      'enum member Mode.Cool needs a value',
    ],
    [
      'not a number or a string',
      'enum Mode { Heat = 1 / 0 }',
      'enum member Mode.Heat must be a finite number or a string',
    ],
    [
      'declared twice',
      'enum Mode { Heat }\nenum Mode { Cool = 1 }',
      'enum Mode is declared more than once',
    ],
  ])('refuses a member %s', (_name, source, message) => {
    expect(enumFailure(source)).toContain(message);
  });

  it.each([
    [
      'numeric',
      'enum Mode { Heat, Cool }',
      '{Heat: 0, Cool: 1, 0: "Heat", 1: "Cool"} as const',
    ],
    [
      'string',
      "enum Mode { Heat = 'heat', Cool = 'cool' }",
      "{Heat: 'heat', Cool: 'cool'} as const",
    ],
    [
      'const',
      'const enum Mode { Heat = 3, Cool }',
      '{Heat: 3, Cool: 4, 3: "Heat", 4: "Cool"} as const',
    ],
  ])(
    'compiles a %s enum to the same package as its object',
    (_name, declaration, object) => {
      const start = programOf(
        stateApp(`${declaration}\n`, 'Mode.Heat', 'Mode.Cool'),
      );
      expect(start).toEqual(
        programOf(
          stateApp(`const Mode = ${object};\n`, 'Mode.Heat', 'Mode.Cool'),
        ),
      );
    },
  );

  it('starts a class field', () => {
    expect(() =>
      programOf(
        "enum ThemeMode { light = 'light', dark = 'dark' }\n" +
          'export class SettingsService {\n' +
          '  private themeMode: ThemeMode;\n' +
          '  constructor() { this.themeMode = ThemeMode.light; }\n' +
          '  toggle() { this.themeMode = this.themeMode === ThemeMode.light ? ThemeMode.dark : ThemeMode.light; }\n' +
          '  get mode() { return this.themeMode; }\n' +
          '}\n' +
          'const settingsService = new SettingsService();\n' +
          'export function App() {\n' +
          '  return <Pressable onPress={() => settingsService.toggle()}><Text>{settingsService.mode}</Text></Pressable>;\n' +
          '}\n',
      ),
    ).not.toThrow();
  });

  it('is a value across files: exported, imported and passed on', () => {
    const app = stateApp(
      "import {Mode} from './index';\n",
      'Mode.Heat',
      'Mode.Cool',
    );
    const files = {
      'index.ts': "export {Mode} from './mode';\n",
      'mode.ts':
        "export enum Mode { Heat = 'heat', Cool = 'cool' }\n" +
        'export interface Settings { mode: Mode }\n',
    };
    expect(programOf(app, files)).toEqual(
      programOf(
        stateApp(
          "const Mode = {Heat: 'heat', Cool: 'cool'} as const;\n",
          'Mode.Heat',
          'Mode.Cool',
        ),
      ),
    );
  });

  it('is declared in a function', () => {
    expect(() =>
      programOf(
        'export function App() {\n' +
          '  enum Step { One = 1, Two }\n' +
          '  const [step, setStep] = useState(Step.One);\n' +
          '  return <Pressable onPress={() => setStep(Step.Two)}><Text>{step}</Text></Pressable>;\n' +
          '}\n',
      ),
    ).not.toThrow();
  });
});
