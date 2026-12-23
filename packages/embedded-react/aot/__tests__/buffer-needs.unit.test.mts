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

import {describe, expect, it} from 'vitest';
import {compilePackage} from '../compile.mts';
import {Resource} from '../compiler/package/format.mts';

// A package states what it needs of the engine's pixel buffers and vector limits, and where each comes from.

const SCREEN = {screen: {width: 240, height: 320}};

// Program layout: the header, then the panel records and the need records.
const HEADER_BYTES = 24;
const PANEL_COUNT_AT = 18;
const NEED_COUNT_AT = 20;
const PANEL_RECORD_BYTES = 16;
const NEED_RECORD_BYTES = 8;

// Debug table layout: the header, then the entries.
const DEBUG_HEADER_BYTES = 20;
const DEBUG_ENTRY_COUNT_AT = 4;
const DEBUG_ENTRY_BYTES = 16;
const NO_FUNCTION = 0xffff;

const IMPORTS = `import {useState} from 'react';
import logo from './logo.png';
import {ActivityIndicator, Image, Pressable, Svg, Rect, Circle, Text, TextInput, TouchableOpacity, View, useAnimatedValue} from 'embedded-react';
`;

/** An <Image>'s source. */
const LOGO = 'source={logo}';

/** An app whose root holds the children, with a state and an animated value in reach. */
const appOf = (children: string): string => `${IMPORTS}
export function App() {
  const [on, setOn] = useState(false);
  const [turn, setTurn] = useState(0);
  const spin = useAnimatedValue(0);
  return (
    <View>
      <Pressable onPress={() => { setOn(!on); setTurn(turn + 10); }} />
${children}
    </View>
  );
}`;

/** A compiled app's needs by resource, and the line the debug table gives each. */
function needsOf(children: string, options: object = SCREEN) {
  const {program, debug} = compilePackage(appOf(children), 'app', options);
  const view = new DataView(program.buffer, program.byteOffset, program.length);
  const needsAt =
    HEADER_BYTES + view.getUint16(PANEL_COUNT_AT, true) * PANEL_RECORD_BYTES;
  const needs = new Map<number, number>();
  for (let index = 0; index < view.getUint16(NEED_COUNT_AT, true); index++) {
    const at = needsAt + index * NEED_RECORD_BYTES;
    needs.set(view.getUint16(at, true), view.getUint32(at + 4, true));
  }
  const table = new DataView(debug.buffer, debug.byteOffset, debug.length);
  const lines = new Map<number, number>();
  for (
    let index = 0;
    index < table.getUint32(DEBUG_ENTRY_COUNT_AT, true);
    index++
  ) {
    const at = DEBUG_HEADER_BYTES + index * DEBUG_ENTRY_BYTES;
    if (table.getUint16(at, true) === NO_FUNCTION) {
      lines.set(table.getUint32(at + 4, true), table.getUint32(at + 12, true));
    }
  }
  return {needs, lines};
}

/** The 1-based line of the first source line holding a text. */
const lineOf = (children: string, text: string): number =>
  appOf(children)
    .split('\n')
    .findIndex(line => line.includes(text)) + 1;

describe('opacity depth', () => {
  it('is left out of an app with no translucent group', () => {
    const {needs} = needsOf(
      `<View style={{opacity: 1}}><Text style={{opacity: 0.5}}>a</Text><Image ${LOGO} style={{opacity: 0.5}} /></View>`,
    );
    expect(needs.has(Resource.opacityDepth)).toBe(false);
  });

  it.each([
    ['a constant opacity', '<View style={{opacity: 0.5}} />'],
    ['an opacity state drives', '<View style={{opacity: on ? 1 : 0.2}} />'],
    ['an animated opacity', '<View style={{opacity: spin}} />'],
    ['a TouchableOpacity', '<TouchableOpacity onPress={() => setOn(true)} />'],
    ['a TextInput', '<TextInput style={{opacity: 0.5}} />'],
  ])('counts %s as one group', (_, children) => {
    expect(needsOf(children).needs.get(Resource.opacityDepth)).toBe(1);
  });

  it('is the deepest nesting, through opaque nodes, components, conditionals and list rows', () => {
    const children = `      <View style={{opacity: 0.9}}><View style={{opacity: 0.9}} /></View>
      <View style={{opacity: 0.5}}>
        <View>
          {on ? <View style={{opacity: 0.5}}>
            <TouchableOpacity onPress={() => setOn(false)} />
          </View> : <View />}
        </View>
      </View>`;
    const {needs, lines} = needsOf(children);
    expect(needs.get(Resource.opacityDepth)).toBe(3);
    expect(lines.get(Resource.opacityDepth)).toBe(
      lineOf(children, '<TouchableOpacity onPress={() => setOn(false)}'),
    );
  });
});

describe('transform size', () => {
  const sized = (style: string, tag = 'View', rest = ''): string =>
    `      <${tag} ${rest} style={{width: 120, height: 80, ${style}}} />`;

  it.each([
    ['a rotation', "transform: [{rotate: '30deg'}]"],
    ['a scale', 'transform: [{scale: 2}]'],
    ['a rotation state drives', 'transform: [{rotate: `${turn}deg`}]'],
    ['an animated scale', 'transform: [{scaleX: spin}]'],
    ['a turn out of the plane', "transform: [{rotateX: '30deg'}]"],
  ])('states the size of a node with %s', (_, style) => {
    const {needs, lines} = needsOf(sized(style));
    expect(needs.get(Resource.transformWidth)).toBe(120);
    expect(needs.get(Resource.transformHeight)).toBe(80);
    expect(lines.get(Resource.transformWidth)).toBe(
      lineOf(sized(style), 'width: 120'),
    );
  });

  it.each([
    ['a translate', sized('transform: [{translateX: 30}]')],
    ['a scale of 1', sized('transform: [{scale: 1}]')],
    ['no transform', sized('opacity: 1')],
    ['an <Svg>', sized("transform: [{rotate: '30deg'}]", 'Svg')],
    ['an <Image>', sized("transform: [{rotate: '30deg'}]", 'Image', LOGO)],
    [
      'an <ActivityIndicator>',
      sized("transform: [{rotate: '30deg'}]", 'ActivityIndicator'),
    ],
  ])('leaves out %s', (_, children) => {
    const {needs} = needsOf(children);
    expect(needs.has(Resource.transformWidth)).toBe(false);
    expect(needs.has(Resource.transformHeight)).toBe(false);
  });

  it.each([
    ['with rounded corners', '', 'borderRadius: 8, '],
    ['that tiles', 'resizeMode="repeat" ', ''],
  ])('counts an <Image> %s', (_, prop, style) => {
    const {needs} = needsOf(
      sized(
        `${style}transform: [{rotate: '30deg'}]`,
        'Image',
        `${prop}${LOGO}`,
      ),
    );
    expect(needs.get(Resource.transformWidth)).toBe(120);
  });

  it('takes the widest and the tallest, and leaves a size layout works out to the engine', () => {
    const {needs} =
      needsOf(`      <View style={{width: 200, height: 10, transform: [{scale: 2}]}} />
      <View style={{width: 20, height: 150, transform: [{scale: 2}]}} />
      <View style={{flex: 1, transform: [{scale: 2}]}} />
      <View style={{width: '100%', height: on ? 300 : 20, transform: [{scale: 2}]}} />
      <View style={{width: 400, height: 400}} />`);
    expect(needs.get(Resource.transformWidth)).toBe(200);
    expect(needs.get(Resource.transformHeight)).toBe(150);
  });

  it.each([
    ['grows', 'flexGrow: 1'],
    ['shrinks', 'flexShrink: 1'],
    ['has a basis', 'flexBasis: 100'],
    ['has a percent basis', "flexBasis: '50%'"],
    ['has a basis from state', 'flexBasis: on ? 100 : 20'],
  ])('leaves a sized node that %s to the engine', (_, flex) => {
    const {needs} = needsOf(
      `      <View style={{width: 10, height: 10, ${flex}, transform: [{scale: 2}]}} />`,
    );
    expect(needs.has(Resource.transformWidth)).toBe(false);
    expect(needs.has(Resource.transformHeight)).toBe(false);
  });
});

describe('vector limits', () => {
  it('states the longest tape and the most shapes in one drawing', () => {
    const children = `      <Svg width={40} height={40}><Rect x={0} y={0} width={10} height={10} fill="#ff0000" /></Svg>
      <Svg width={40} height={40}>
        <Rect x={0} y={0} width={10} height={10} fill="#ff0000" />
        <Rect x={10} y={0} width={10} height={10} fill="#00ff00" />
        <Circle cx={20} cy={20} r={on ? 5 : 8} fill="#0000ff" />
      </Svg>`;
    const {needs, lines} = needsOf(children);
    const one = needsOf(
      '      <Svg width={40} height={40}><Rect x={0} y={0} width={10} height={10} fill="#ff0000" /></Svg>',
    ).needs;
    expect(needs.get(Resource.vectorPaints)).toBe(3);
    expect(one.get(Resource.vectorPaints)).toBe(1);
    expect(needs.get(Resource.vectorTape)).toBeGreaterThan(
      one.get(Resource.vectorTape)!,
    );
    expect(needs.has(Resource.vectorGradients)).toBe(false);
    expect(lines.get(Resource.vectorTape)).toBe(
      lineOf(children, '<Svg width={40} height={40}>') + 1,
    );
  });

  it('is left out of an app that draws nothing', () => {
    const {needs} = needsOf('<View />');
    expect(needs.has(Resource.vectorTape)).toBe(false);
    expect(needs.has(Resource.vectorPaints)).toBe(false);
  });
});
