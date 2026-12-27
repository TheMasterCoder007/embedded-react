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
import {compilePackage} from '../compile.mts';

// A style array entry a condition switches on, compiled as a ternary per key against the entries before it.

const SCREEN = {screen: {width: 240, height: 320}};

const HEAD =
  "import {useState} from 'react';\n" +
  "import {StyleSheet, Text, View} from 'embedded-react';\n" +
  'const styles = StyleSheet.create({' +
  "row: {padding: 4, backgroundColor: '#111111', margin: 2}, " +
  "selected: {backgroundColor: '#ff0000'}, " +
  "faded: {backgroundColor: '#333333', margin: 6}, " +
  'wide: {borderWidth: 2}, ' +
  "label: {fontSize: 12, color: '#ffffff'}});\n" +
  'const ALWAYS = true;\nconst NEVER = false;\n';

/** An app whose root View takes `style`. */
const appOf = (style: string) =>
  `${HEAD}export function App() {\n` +
  '  const [on, setOn] = useState(false);\n' +
  '  const [off, setOff] = useState(true);\n' +
  '  const [count, setCount] = useState(0);\n' +
  `  return <View style={${style}}><Text style={styles.label}>a</Text></View>;\n}`;

const programOf = (style: string) =>
  Buffer.from(compilePackage(appOf(style), 'app', SCREEN).program).toString(
    'hex',
  );

/** Expects a style to compile to the same program as one whose ternaries are written out. */
const expectSame = (style: string, written: string) =>
  expect(programOf(style)).toBe(programOf(written));

const ROW = "padding: 4, backgroundColor: '#111111', margin: 2";

describe('a conditional entry in a style array', () => {
  it.each([
    [
      'condition && style',
      '[styles.row, on && styles.selected]',
      `{${ROW}, backgroundColor: on ? '#ff0000' : '#111111'}`,
    ],
    [
      'condition ? style : null',
      '[styles.row, on ? styles.selected : null]',
      `{${ROW}, backgroundColor: on ? '#ff0000' : '#111111'}`,
    ],
    [
      'null ? : style',
      '[styles.row, on ? null : styles.selected]',
      `{${ROW}, backgroundColor: on ? '#111111' : '#ff0000'}`,
    ],
    [
      'a negated condition',
      '[styles.row, !on && styles.selected]',
      `{${ROW}, backgroundColor: !on ? '#ff0000' : '#111111'}`,
    ],
    [
      'a comparison',
      '[styles.row, count > 2 && styles.selected]',
      `{${ROW}, backgroundColor: count > 2 ? '#ff0000' : '#111111'}`,
    ],
    [
      'a number as the condition',
      '[styles.row, count && styles.selected]',
      `{${ROW}, backgroundColor: count ? '#ff0000' : '#111111'}`,
    ],
    [
      'two conditions on one entry',
      '[styles.row, on && off && styles.selected]',
      `{${ROW}, backgroundColor: on && off ? '#ff0000' : '#111111'}`,
    ],
    [
      'an inline object',
      "[styles.row, on && {backgroundColor: '#00ff00'}]",
      `{${ROW}, backgroundColor: on ? '#00ff00' : '#111111'}`,
    ],
    [
      'several keys',
      '[styles.row, on && styles.faded]',
      `{${ROW}, backgroundColor: on ? '#333333' : '#111111', margin: on ? 6 : 2}`,
    ],
    [
      'a later entry over an earlier one',
      '[styles.row, on && styles.selected, off && styles.faded]',
      `{padding: 4, backgroundColor: off ? '#333333' : on ? '#ff0000' : '#111111', margin: off ? 6 : 2}`,
    ],
    [
      'a constant entry after it',
      "[styles.row, on && styles.faded, {backgroundColor: '#0000ff'}]",
      "{padding: 4, backgroundColor: '#0000ff', margin: on ? 6 : 2}",
    ],
    [
      'a key the entry sets to what it had',
      "[styles.row, on && {backgroundColor: '#111111'}]",
      'styles.row',
    ],
    [
      'an array as the entry',
      '[styles.row, on && [styles.selected, styles.faded]]',
      `{${ROW}, backgroundColor: on ? '#333333' : '#111111', margin: on ? 6 : 2}`,
    ],
    [
      'a nested condition',
      '[styles.row, on && (off ? styles.selected : styles.faded)]',
      `{padding: 4, backgroundColor: on ? (off ? '#ff0000' : '#333333') : '#111111', ` +
        'margin: on ? (off ? 2 : 6) : 2}',
    ],
    [
      'a condition known at build, true',
      '[styles.row, ALWAYS && styles.selected]',
      "{padding: 4, backgroundColor: '#ff0000', margin: 2}",
    ],
    [
      'a condition known at build, false',
      '[styles.row, NEVER && styles.selected]',
      'styles.row',
    ],
    [
      'a style of its own, over an earlier style attribute key',
      "[{backgroundColor: '#111111'}, on && styles.selected]",
      "{backgroundColor: on ? '#ff0000' : '#111111'}",
    ],
  ])('%s', (_name, style, written) => {
    expectSame(style, written);
  });

  it.each([
    ['condition && style', '[styles.row, on && styles.wide]'],
    ['condition ? style : null', '[styles.row, on ? styles.wide : null]'],
    ['null ? : style', '[styles.row, on ? undefined : styles.wide]'],
    ['with no array', 'on && styles.wide'],
  ])(
    'refuses a key with no value while the style is off: %s',
    (_name, style) => {
      expect(() => programOf(style)).toThrow(
        'AOT: a style switched on by a condition sets "borderWidth", which has no value while the style is off',
      );
    },
  );

  it.each([
    ['a percentage over pixels', "[{width: 100}, on && {width: '50%'}]"],
    ['pixels over a percentage', "[{width: '50%'}, on && {width: 100}]"],
    ['the inverse form', "[{width: 100}, on ? null : {width: '50%'}]"],
  ])('refuses a key in another unit than before: %s', (_name, style) => {
    expect(() => programOf(style)).toThrow(
      'AOT: a style switched on by a condition sets "width" in pixels where the styles before it use a percentage, or the other way round',
    );
  });

  it('names the style to set the key in', () => {
    expect(() => programOf('[styles.row, on && styles.wide]')).toThrow(
      'set "borderWidth" in a style before this one',
    );
  });

  it('keeps the two-sided wording for a style picked between two', () => {
    expect(() =>
      programOf('[styles.row, on ? styles.wide : styles.selected]'),
    ).toThrow('needs the same keys on both sides');
  });
});
