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
import {OP} from '../compiler/package/bytecode.mts';
import {Resource, Table, ValueType} from '../compiler/package/format.mts';

// The engine reads a text where it is: a constant one in the package, one the update builds in a buffer of its
// own in the arena.

const SCREEN = {screen: {width: 240, height: 320}};

// Program layout: the header, then the panel records, the need records and the table directory.
const HEADER_BYTES = 24;
const PANEL_COUNT_AT = 18;
const NEED_COUNT_AT = 20;
const TABLE_COUNT_AT = 22;
const PANEL_RECORD_BYTES = 16;
const NEED_RECORD_BYTES = 8;
const DIRECTORY_ENTRY_BYTES = 12;
const SLOT_RECORD_BYTES = 16;
const SLOT_CAP_AT = 12;

const IMPORTS = `import {useState} from 'react';
import {Pressable, Text, TextInput, View} from 'embedded-react';
`;

/** An app around a component body and the children of its root. */
const appOf = (body: string, children: string): string =>
  `${IMPORTS}export function App() {\n${body}\n  return <View>${children}</View>;\n}`;

const COUNTER = '  const [count, setCount] = useState(0);';
const PRESS = '<Pressable onPress={() => setCount(count + 1)} />';

/** A compiled program's needs, string slots and instructions. */
function programOf(source: string, options: object = SCREEN) {
  const {program} = compilePackage(source, 'app', options);
  const view = new DataView(program.buffer, program.byteOffset, program.length);
  const u16 = (offset: number): number => view.getUint16(offset, true);
  const u32 = (offset: number): number => view.getUint32(offset, true);
  const needsAt = HEADER_BYTES + u16(PANEL_COUNT_AT) * PANEL_RECORD_BYTES;
  const directory = needsAt + u16(NEED_COUNT_AT) * NEED_RECORD_BYTES;
  const tables = new Map<number, {offset: number; length: number}>();
  for (let index = 0; index < u16(TABLE_COUNT_AT); index++) {
    const entryOffset = directory + index * DIRECTORY_ENTRY_BYTES;
    tables.set(u16(entryOffset), {
      offset: u32(entryOffset + 4),
      length: u32(entryOffset + 8),
    });
  }

  const needs = new Map<number, number>();
  for (let index = 0; index < u16(NEED_COUNT_AT); index++) {
    const needOffset = needsAt + index * NEED_RECORD_BYTES;
    needs.set(u16(needOffset), u32(needOffset + 4));
  }

  const slots = tables.get(Table.slots)!;
  const slotCount = slots.length / SLOT_RECORD_BYTES;
  const slotAt = (index: number): number =>
    slots.offset + index * SLOT_RECORD_BYTES;
  const stringCaps = Array.from({length: slotCount}, (_, index) => index)
    .filter(index => (u16(slotAt(index)) & 0xff) === ValueType.string)
    .map(index => ({index, cap: u16(slotAt(index) + SLOT_CAP_AT)}));

  const names = Object.fromEntries(
    Object.entries(OP).map(([name, {code}]) => [code, name]),
  );
  const code = tables.get(Table.code)!;
  const ops: {name: string; a: number; bx: number}[] = [];
  for (let word = 0; word < code.length / 4;) {
    const first = u32(code.offset + word * 4);
    const name = names[first & 0xff];
    ops.push({name, a: (first >>> 8) & 0xff, bx: first >>> 16});
    word += OP[name].words;
  }
  const named = (name: string) => ops.filter(op => op.name === name);

  return {program, needs, stringCaps, named};
}

describe('text buffers', () => {
  it('keeps a constant text in the package, with no buffer', () => {
    const {stringCaps, named, program} = programOf(
      appOf('', '<Text>Hello there</Text>'),
    );
    expect(stringCaps).toEqual([]);
    expect(named('FMTTEXT')).toEqual([]);
    expect(Buffer.from(program).includes(Buffer.from('Hello there'))).toBe(
      true,
    );
  });

  it('takes a constant text longer than the engine once held', () => {
    const long = 'word '.repeat(80);
    const {stringCaps} = programOf(appOf('', `<Text>${long}</Text>`));
    expect(stringCaps).toEqual([]);
  });

  it('builds a text the update sets in a buffer sized to the most it can hold', () => {
    const {stringCaps, named} = programOf(
      appOf(COUNTER, `${PRESS}<Text>Count: {count}</Text>`),
    );
    // 'Count: ' and an int's 11 characters.
    expect(stringCaps).toEqual([expect.objectContaining({cap: 18})]);
    expect(named('FMTTEXT')).toEqual([
      expect.objectContaining({bx: stringCaps[0].index}),
    ]);
  });

  it('gives each text its own buffer', () => {
    const {stringCaps, named} = programOf(
      appOf(
        COUNTER,
        `${PRESS}<Text>{count}</Text><Text>{count > 2 ? 'many' : 'few'} of {count}</Text>`,
      ),
    );
    expect(stringCaps.map(slot => slot.cap)).toEqual([11, 19]);
    expect(named('FMTTEXT').map(op => op.bx)).toEqual(
      stringCaps.map(slot => slot.index),
    );
  });

  it('gives the text of each list row its own buffer', () => {
    const {stringCaps, named} = programOf(
      appOf(
        "  const [items, setItems] = useState([{label: 'one'}, {label: 'two'}]);",
        `<Pressable onPress={() => setItems(items.slice(0, 1))} />
         {items.map((item, index) => <Text key={index}>{index}: {item.label}</Text>)}`,
      ),
      {...SCREEN, listCap: 3},
    );
    const buffers = new Set(named('FMTTEXT').map(op => op.bx));
    expect(buffers.size).toBe(3);
    for (const buffer of buffers) {
      expect(stringCaps.map(slot => slot.index)).toContain(buffer);
    }
  });

  it("points a span's text into the package", () => {
    const {stringCaps, named} = programOf(
      appOf(
        '',
        "<Text>plain <Text style={{fontWeight: 'bold'}}>bold</Text></Text>",
      ),
    );
    expect(stringCaps).toEqual([]);
    expect(named('SPANTEXT').map(op => op.a)).toEqual([0, 1]);
    expect(named('SPANS')).toEqual([expect.objectContaining({a: 2})]);
  });

  it('names the text inputs it needs, the largest branch of a conditional counting', () => {
    expect(
      programOf(appOf('', '<Text>none</Text>')).needs.has(Resource.textInputs),
    ).toBe(false);
    const {needs} = programOf(
      appOf(
        COUNTER,
        `${PRESS}<TextInput />{count > 2 ? <View><TextInput /><TextInput /></View> : <TextInput />}`,
      ),
    );
    expect(needs.get(Resource.textInputs)).toBe(3);
  });
});
