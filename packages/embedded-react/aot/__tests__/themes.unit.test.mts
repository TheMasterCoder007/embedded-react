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
import {lowerApp} from '../compiler/lower.mts';
import {resolveOptions} from '../compiler/options.mts';
import {nodesOf} from '../compiler/ir/nodes.mts';

// A choice by state between constant objects or styles, split into a choice per key.

const SCREEN = {screen: {width: 240, height: 320}};

const HEAD =
  "import {createContext, useCallback, useContext, useMemo, useState} from 'react';\n" +
  "import {Dial, Modal, Pressable, StyleSheet, Switch, Text, TextInput, View} from 'embedded-react';\n";

const PALETTES =
  "const DARK = {surface: '#131517', text: '#ffffff', gap: 8, same: 4, accents: {cool: '#0000ff', heat: '#ff0000'}};\n" +
  "const LIGHT = {surface: '#ffffff', text: '#101010', gap: 12, same: 4, accents: {cool: '#0000aa', heat: '#aa0000'}};\n";

const SHEETS =
  "const dark = StyleSheet.create({screen: {flex: 1, backgroundColor: '#131517', padding: 4}, " +
  "label: {color: '#fff', fontWeight: 'bold', fontSize: 12}});\n" +
  "const light = StyleSheet.create({screen: {flex: 1, backgroundColor: '#ffffff', padding: 8}, " +
  "label: {color: '#000', fontWeight: 'normal', fontSize: 14}});\n";

const STATE = '  const [isDark, setDark] = useState(true);\n';

/** An app module with `before` at module level, and `body` after the theme state as the App's body. */
const appOf = (before: string, body: string) =>
  `${HEAD}${before}\nexport function App() {\n${STATE}${body}\n}`;

const compile = (source: string) => compilePackage(source, 'app', SCREEN);

/** Every node's type, props and font, without where in the source each came from. */
const propsOf = (source: string) =>
  JSON.parse(
    JSON.stringify(
      nodesOf(lowerApp(source, resolveOptions(SCREEN)).root).map(
        ({type, constantProps, stateProps, fontFamily}) => ({
          type,
          constantProps,
          stateProps,
          fontFamily,
        }),
      ),
      (key, value) =>
        key === 'initialAt' || key === 'location' ? undefined : value,
    ),
  );

/** Expects an app to compile to the same program as one whose ternaries are written out. */
const expectSame = (themed: string, written: string) =>
  expect(Buffer.from(compile(themed).program).toString('hex')).toBe(
    Buffer.from(compile(written).program).toString('hex'),
  );

const WRITTEN_CARD =
  "  return <View style={{backgroundColor: isDark ? '#131517' : '#ffffff', padding: isDark ? 8 : 12, margin: 4}}>" +
  "<Text style={{color: isDark ? '#0000ff' : '#0000aa'}}>a</Text></View>;";

const THEMED_STYLE =
  '{{backgroundColor: theme.surface, padding: theme.gap, margin: theme.same}}';

const CARD =
  `<View style=${THEMED_STYLE}>` +
  '<Text style={{color: theme.accents.cool}}>a</Text></View>';

describe('a choice by state between constant objects', () => {
  const written = appOf('', WRITTEN_CARD);

  it.each([
    [
      'a const',
      PALETTES,
      `  const theme = isDark ? DARK : LIGHT;\n  return ${CARD};`,
    ],
    [
      'a prop',
      `${PALETTES}const Card = ({theme}) => ${CARD};\n`,
      '  return <Card theme={isDark ? DARK : LIGHT}/>;',
    ],
    [
      'a context',
      `${PALETTES}const Theme = createContext(LIGHT);\n` +
        `function Card() { const theme = useContext(Theme); return ${CARD}; }\n`,
      '  return <Theme.Provider value={isDark ? DARK : LIGHT}><Card/></Theme.Provider>;',
    ],
    [
      'a field of a memoized context value',
      `${PALETTES}const Theme = createContext({theme: LIGHT, isDark: false});\n` +
        'const useTheme = () => useContext(Theme);\n' +
        `function Card() { const {theme} = useTheme(); return ${CARD}; }\n`,
      '  const value = useMemo(() => ({theme: isDark ? DARK : LIGHT, isDark}), [isDark]);\n' +
        '  return <Theme.Provider value={value}><Card/></Theme.Provider>;',
    ],
    [
      "a hook's result",
      `${PALETTES}const useColors = dark => (dark ? DARK : LIGHT);\n`,
      `  const theme = useColors(isDark);\n  return ${CARD};`,
    ],
    [
      'a hook returning an object of ternaries',
      'function useColors(dark) {\n' +
        "  return {surface: dark ? '#131517' : '#ffffff', gap: dark ? 8 : 12, same: 4, " +
        "accents: {cool: dark ? '#0000ff' : '#0000aa'}};\n}\n",
      `  const theme = useColors(isDark);\n  return ${CARD};`,
    ],
    [
      'a destructured const',
      PALETTES,
      '  const {surface, gap, same, accents} = isDark ? DARK : LIGHT;\n' +
        `  return ${CARD.replace(/theme\./g, '')};`,
    ],
    [
      'palettes spread from a shared one',
      "const BASE = {same: 4, gap: 12, accents: {cool: '#0000aa'}};\n" +
        "const DARK = {...BASE, surface: '#131517', gap: 8, accents: {cool: '#0000ff'}};\n" +
        "const LIGHT = {...BASE, surface: '#ffffff'};\n",
      `  const theme = isDark ? DARK : LIGHT;\n  return ${CARD};`,
    ],
  ])('lowers %s as a choice per key', (_, before, body) => {
    expectSame(appOf(before, body), written);
  });

  it('switches from a provider component that holds the theme', () => {
    const source =
      `${HEAD}${PALETTES}const Theme = createContext({theme: LIGHT, toggle: () => {}});\n` +
      `function ThemeProvider({children}) {\n${STATE}` +
      '  const toggle = useCallback(() => setDark(!isDark), [isDark]);\n' +
      '  return <Theme.Provider value={{theme: isDark ? DARK : LIGHT, toggle}}>{children}</Theme.Provider>;\n}\n' +
      'function Card() {\n  const {theme, toggle} = useContext(Theme);\n' +
      '  return <Pressable onPress={toggle} style={{backgroundColor: theme.surface}}/>;\n}\n' +
      'export function App() {\n  return <ThemeProvider><Card/></ThemeProvider>;\n}';
    expect(JSON.stringify(propsOf(source))).toContain('"select"');
    expect(() => compile(source)).not.toThrow();
  });

  it('settles a test on an optional prop left out', () => {
    expectSame(
      appOf(
        `${PALETTES}const Box = ({theme, strong}) => ` +
          '<View style={{backgroundColor: strong ? theme.text : theme.surface, padding: strong ? 2 : theme.gap}}/>;\n',
        '  return <Box theme={isDark ? DARK : LIGHT}/>;',
      ),
      appOf(
        '',
        "  return <View style={{backgroundColor: isDark ? '#131517' : '#ffffff', padding: isDark ? 8 : 12}}/>;",
      ),
    );
  });

  it('keeps a key both sides agree on a constant', () => {
    const [view] = propsOf(
      appOf(
        PALETTES,
        '  const theme = isDark ? DARK : LIGHT;\n  return <View style={{margin: theme.same}}/>;',
      ),
    );
    expect(view.constantProps).toEqual([{field: 'margin', value: 4}]);
    expect(view.stateProps).toEqual([]);
  });

  it('reads a key of a choice written in place', () => {
    expectSame(
      appOf(
        PALETTES,
        '  return <View style={{padding: (isDark ? DARK : LIGHT).gap}}/>;',
      ),
      appOf('', '  return <View style={{padding: isDark ? 8 : 12}}/>;'),
    );
  });

  it('reads a key by a constant, as a mapped row does', () => {
    expectSame(
      appOf(
        `${PALETTES}const MODES = ['cool', 'heat'];\n`,
        '  const theme = isDark ? DARK : LIGHT;\n' +
          '  return <View>{MODES.map(mode => <View key={mode} style={{backgroundColor: theme.accents[mode]}}/>)}</View>;',
      ),
      appOf(
        '',
        "  return <View><View style={{backgroundColor: isDark ? '#0000ff' : '#0000aa'}}/>" +
          "<View style={{backgroundColor: isDark ? '#ff0000' : '#aa0000'}}/></View>;",
      ),
    );
  });

  it('sets the color props of the built-in components', () => {
    const source = appOf(
      "const DARK = {tint: '#000001', dial: {type: 'conic', stops: [{color: '#000002'}, {color: '#000003'}]}};\n" +
        "const LIGHT = {tint: '#ff0001', dial: {type: 'conic', stops: [{color: '#ff0002'}, {color: '#ff0003'}]}};\n",
      "  const [on, setOn] = useState(false);\n  const [name, setName] = useState('');\n" +
        '  const theme = isDark ? DARK : LIGHT;\n  return <View>' +
        '<TextInput value={name} onChangeText={text => setName(text)} placeholderTextColor={theme.tint} cursorColor={theme.tint}/>' +
        "<Switch value={on} onValueChange={next => setOn(next)} thumbColor={theme.tint} trackColor={{false: theme.tint, true: '#00ff00'}}/>" +
        '<Dial value={1} indicatorGradient={theme.dial}/>' +
        '<Modal visible={on} backdropColor={theme.tint}><View/></Modal></View>;',
    );
    const fields = propsOf(source).flatMap(
      (node: {stateProps: {field: string}[]}) =>
        node.stateProps.map(({field}) => field),
    );
    for (const field of [
      'placeholder_color',
      'cursor_color',
      'thumb_color',
      'track_color_false',
      'gradient_stops[0].color',
      'gradient_stops[1].color',
      'backdrop_color',
    ]) {
      expect(fields).toContain(field);
    }
    expect(fields).not.toContain('track_color_true');
    expect(() => compile(source)).not.toThrow();
  });

  it.each([
    [
      'different keys',
      "const DARK = {surface: '#000', text: '#fff'};\nconst LIGHT = {surface: '#fff'};\n",
      'isDark ? DARK : LIGHT',
      /needs the same keys on both sides, but only one has "text"/,
    ],
    [
      'different nested keys',
      "const DARK = {surface: '#000', accents: {cool: '#00f'}};\nconst LIGHT = {surface: '#fff', accents: {heat: '#f00'}};\n",
      'isDark ? DARK : LIGHT',
      /only one has "accents\.cool"/,
    ],
    [
      'an object on one side of a key',
      "const DARK = {surface: {top: '#000'}};\nconst LIGHT = {surface: '#fff'};\n",
      'isDark ? DARK : LIGHT',
      /"surface" is an object on one side only/,
    ],
    [
      'arrays of different lengths',
      "const DARK = {surface: ['#000', '#111']};\nconst LIGHT = {surface: ['#fff']};\n",
      'isDark ? DARK : LIGHT',
      /same length on both sides \("surface"\)/,
    ],
    [
      'an object and null',
      PALETTES,
      'isDark ? DARK : null',
      /between an object and something else/,
    ],
    [
      'an object that is not a constant',
      `${PALETTES}const makeTheme = () => ({...DARK});\nconst MADE = makeTheme();\n`,
      'isDark ? DARK : MADE',
      /"MADE" is not a constant the compiler can work out/,
    ],
  ])('refuses %s', (_, before, choice, message) => {
    expect(() =>
      compile(
        appOf(
          before,
          `  const theme = ${choice};\n  return <View style={{backgroundColor: theme.surface}}/>;`,
        ),
      ),
    ).toThrow(message);
  });
});

describe('a style picked by state', () => {
  const written = appOf(
    '',
    "  return <View style={{flex: 1, backgroundColor: isDark ? '#131517' : '#ffffff', padding: isDark ? 4 : 8}}>" +
      "<Text style={{color: isDark ? '#fff' : '#000', fontWeight: isDark ? 'bold' : 'normal', fontSize: isDark ? 12 : 14}}>a</Text></View>;",
  );

  it.each([
    [
      'between two sheets',
      '  return <View style={isDark ? dark.screen : light.screen}>' +
        '<Text style={isDark ? dark.label : light.label}>a</Text></View>;',
    ],
    [
      'from a sheet held in a const',
      '  const styles = isDark ? dark : light;\n' +
        '  return <View style={styles.screen}><Text style={styles.label}>a</Text></View>;',
    ],
    [
      'in place',
      '  return <View style={(isDark ? dark : light).screen}>' +
        '<Text style={[isDark ? dark.label : light.label]}>a</Text></View>;',
    ],
  ])('lowers a choice %s as a choice per key', (_, body) => {
    const sorted = (source: string) =>
      propsOf(source).map(
        (node: {
          constantProps: {field: string}[];
          stateProps: {field: string}[];
        }) => ({
          constantProps: new Set(
            node.constantProps.map(prop => JSON.stringify(prop)),
          ),
          fields: node.stateProps.map(({field}) => field).sort(),
        }),
      );
    const source = appOf(SHEETS, body);
    expect(sorted(source)).toEqual(sorted(written));
    expect(() => compile(source)).not.toThrow();
  });

  it('takes a key one side leaves out from the style before it', () => {
    const [view] = propsOf(
      appOf(
        'const styles = StyleSheet.create({base: {padding: 3, margin: 2}, on: {padding: 9}, off: {}});\n',
        '  return <View style={[styles.base, isDark ? styles.on : styles.off]}/>;',
      ),
    );
    expect(view.constantProps).toEqual([{field: 'margin', value: 2}]);
    expect(view.stateProps).toMatchObject([
      {
        field: 'padding',
        value: {
          kind: 'select',
          whenTrue: {kind: 'constant', value: 9},
          whenFalse: {kind: 'constant', value: 3},
        },
      },
    ]);
  });

  it('lets a later style win over the one picked', () => {
    const [view] = propsOf(
      appOf(
        SHEETS,
        '  return <View style={[isDark ? dark.screen : light.screen, {padding: 1}]}/>;',
      ),
    );
    expect(view.constantProps).toContainEqual({field: 'padding', value: 1});
    expect(view.stateProps.map(({field}: {field: string}) => field)).toEqual([
      'background_color',
    ]);
  });

  it('picks keys no state-driven value fits', () => {
    const styleOf = (size: number, percent: number) =>
      `{width: '${percent}%', opacity: ${size / 10}, shadowColor: '#000', shadowOffset: {width: ${size}, height: 1}, ` +
      `shadowOpacity: ${size / 20}, shadowRadius: 2, transform: [{translateX: ${size}}, {rotate: '${size}deg'}], ` +
      `backgroundImage: 'linear-gradient(#00000${size}, #ffffff)'}`;
    const source = appOf(
      `const styles = StyleSheet.create({on: ${styleOf(3, 50)}, off: ${styleOf(5, 75)}});\n`,
      '  return <View style={isDark ? styles.on : styles.off}/>;',
    );
    const fields = propsOf(source)[0].stateProps.map(
      ({field}: {field: string}) => field,
    );
    expect(fields).toEqual(
      expect.arrayContaining([
        'width_percent',
        'opacity',
        'shadow_offset_x',
        'shadow_opacity',
        'transform_translate_x',
        'gradient_stops[0].color',
      ]),
    );
    expect(fields).not.toContain('shadow_offset_y');
    expect(() => compile(source)).not.toThrow();
  });

  it('picks a font family', () => {
    const source = appOf(
      "const styles = StyleSheet.create({on: {fontFamily: 'Inter'}, off: {fontFamily: 'Other'}});\n",
      '  return <Text style={isDark ? styles.on : styles.off}>a</Text>;',
    );
    expect(propsOf(source)[0].fontFamily).toMatchObject({kind: 'value'});
    expect(() => compile(source)).not.toThrow();
  });

  it.each([
    [
      'a key only one side sets',
      '{padding: 1}',
      '{padding: 1, marginTop: 3}',
      /needs the same keys on both sides, but only one sets "marginTop"/,
    ],
    [
      'a font family only one side sets',
      "{fontFamily: 'Inter'}",
      '{}',
      /only one sets "fontFamily"/,
    ],
    [
      'a size in two units',
      '{width: 10}',
      "{width: '50%'}",
      /"width" in pixels on one side and as a percentage on the other/,
    ],
  ])('refuses %s', (_, on, off, message) => {
    expect(() =>
      compile(
        appOf(
          `const styles = StyleSheet.create({on: ${on}, off: ${off}});\n`,
          '  return <Text style={isDark ? styles.on : styles.off}>a</Text>;',
        ),
      ),
    ).toThrow(message);
  });

  it('refuses an animated value in a style picked', () => {
    expect(() =>
      compile(
        appOf(
          "import {useAnimatedValue} from 'embedded-react';\n",
          '  const fade = useAnimatedValue(0);\n' +
            '  return <View style={isDark ? {opacity: fade} : {opacity: 1}}/>;',
        ),
      ),
    ).toThrow(/a style picked by state can't set or replace an animated value/);
  });
});
