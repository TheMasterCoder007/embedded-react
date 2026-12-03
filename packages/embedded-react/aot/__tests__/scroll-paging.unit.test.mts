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
import {lowerApp} from '../compiler/lower.mts';
import {resolveOptions} from '../compiler/options.mts';
import {nodesOf} from '../compiler/ir/nodes.mts';
import {Table} from '../compiler/package/format.mts';
import {OP} from '../compiler/package/bytecode.mts';
import type {CompileOptions} from '../compiler/options.mts';

// A ScrollView's paging props, its onMomentumScrollEnd and an animated scrollTo: what each lowers to, and what the
// compiler refuses. That the content settles as Flow A's does is the frame tests' job (erb-frames, scroll-paging).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

/** An app with `pager` as the element the ref is on, and `handler` as a button's onPress body. */
const appOf = (pager: string, handler = '') =>
  "import {useRef, useState} from 'react';\n" +
  "import {Pressable, ScrollView, Text, View, scrollTo} from 'embedded-react';\n" +
  'const HORIZONTAL = true;\n' +
  'export function App() {\n' +
  '  const pager = useRef(null);\n' +
  '  const [page, setPage] = useState(0);\n' +
  '  const [snaps, setSnaps] = useState(true);\n' +
  '  return (\n' +
  '    <View>\n' +
  `      <Pressable onPress={() => { ${handler} }}><Text>{page}</Text></Pressable>\n` +
  `      ${pager}\n` +
  '    </View>\n' +
  '  );\n' +
  '}\n';

const compile = (source: string) => compilePackage(source, 'app', OPTIONS);

/** The message a compile fails with. */
const failure = (source: string) => {
  try {
    compile(source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it compiled');
};

/** The ScrollView node of an app's IR. */
const pagerOf = (pager: string) => {
  const nodes = nodesOf(
    lowerApp(appOf(pager), resolveOptions(OPTIONS)).root,
  ).filter(node => node.type === 'ER_NODE_SCROLL_VIEW');
  expect(nodes).toHaveLength(1);
  return nodes[0];
};

const OP_NAMES = Object.fromEntries(
  Object.entries(OP).map(([name, {code}]) => [code, name]),
);

/**
 * The scroll instructions a program has, in code order.
 *
 * @param bytes  The program section.
 *
 * @returns Each SCROLL, SCROLLE and SCROLLAT.
 */
function scrollsOf(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const directory = 24 + u16(18) * 16 + u16(20) * 8;
  let code = {offset: 0, length: 0};
  for (let index = 0; index < u16(22); index++) {
    const entry = directory + index * 12;
    if (u16(entry) === Table.code) {
      code = {offset: u32(entry + 4), length: u32(entry + 8)};
    }
  }
  const scrolls: string[] = [];
  for (let at = 0; at < code.length / 4;) {
    const name = OP_NAMES[u32(code.offset + at * 4) & 0xff];
    if (name.startsWith('SCROLL')) scrolls.push(name);
    at += OP[name as keyof typeof OP].words;
  }
  return scrolls;
}

describe('a paging ScrollView in a package', () => {
  it('lays a horizontal one out in a row, over the direction its style gave', () => {
    for (const pager of [
      '<ScrollView horizontal />',
      '<ScrollView horizontal={HORIZONTAL} />',
      "<ScrollView horizontal style={{flexDirection: 'column'}} />",
    ]) {
      const directions = pagerOf(pager).constantProps.filter(
        prop => prop.field === 'flex_direction',
      );
      expect(directions).toEqual([
        {field: 'flex_direction', value: 'ER_FLEX_ROW'},
      ]);
    }
    expect(
      pagerOf('<ScrollView horizontal={false} />').constantProps,
    ).not.toContainEqual({field: 'flex_direction', value: 'ER_FLEX_ROW'});
  });

  it('bakes pagingEnabled and snapToInterval into the props', () => {
    const {constantProps} = pagerOf(
      '<ScrollView pagingEnabled snapToInterval={80.4} />',
    );
    expect(constantProps).toContainEqual({field: 'paging_enabled', value: 1});
    expect(constantProps).toContainEqual({
      field: 'snap_to_interval',
      value: 80,
    });
  });

  it('caps a constant interval and drops one that is not finite', () => {
    expect(
      pagerOf('<ScrollView snapToInterval={100000} />').constantProps,
    ).toContainEqual({field: 'snap_to_interval', value: 32767});
    expect(
      pagerOf('<ScrollView snapToInterval={1 / 0} />').constantProps,
    ).toContainEqual({field: 'snap_to_interval', value: 0});
  });

  it('drives either from state', () => {
    const {stateProps} = pagerOf(
      '<ScrollView pagingEnabled={snaps} snapToInterval={page * 40} />',
    );
    expect(stateProps.map(prop => prop.field).sort()).toEqual([
      'paging_enabled',
      'snap_to_interval',
    ]);
    compile(
      appOf('<ScrollView pagingEnabled={snaps} snapToInterval={page * 40} />'),
    );
  });

  it('reads the offset in an onMomentumScrollEnd handler', () => {
    compile(
      appOf(
        '<ScrollView horizontal pagingEnabled onMomentumScrollEnd={event => setPage(event.scrollX / 240)} />',
      ),
    );
    expect(
      failure(
        appOf('<ScrollView onMomentumScrollEnd={event => setPage(event.x)} />'),
      ),
    ).toMatch(/a scroll event carries no touch, so it has no "x"/);
  });

  it('eases with an animated scrollTo', () => {
    const pager = '<ScrollView ref={pager} horizontal pagingEnabled />';
    const eased = compile(
      appOf(pager, 'scrollTo(pager.current, {x: 240, animated: true});'),
    );
    expect(scrollsOf(eased.program)).toEqual(['SCROLLE']);
    const jumped = compile(
      appOf(pager, 'scrollTo(pager.current, {x: 240, animated: false});'),
    );
    expect(scrollsOf(jumped.program)).toEqual(['SCROLL']);
  });

  it('refuses an animated that is not written out', () => {
    expect(
      failure(
        appOf(
          '<ScrollView ref={pager} />',
          'scrollTo(pager.current, {x: 240, animated: snaps});',
        ),
      ),
    ).toMatch(/takes animated as true or false, written out/);
  });

  it('refuses a horizontal that state drives', () => {
    expect(failure(appOf('<ScrollView horizontal={snaps} />'))).toMatch(
      /<ScrollView horizontal> must fold to a boolean/,
    );
  });

  it('refuses the snap props the engine has no setting for', () => {
    for (const prop of [
      'snapToOffsets={[0, 100]}',
      'snapToAlignment="center"',
      'decelerationRate="fast"',
    ]) {
      expect(failure(appOf(`<ScrollView ${prop} />`))).toMatch(
        /snaps with pagingEnabled or snapToInterval only/,
      );
    }
  });

  it('refuses the paging props on a node that does not scroll', () => {
    expect(failure(appOf('<View pagingEnabled />'))).toMatch(
      /prop "pagingEnabled" is not supported/,
    );
    expect(
      failure(appOf('<View onMomentumScrollEnd={() => setPage(1)} />')),
    ).toMatch(/prop "onMomentumScrollEnd" is not supported/);
  });
});
