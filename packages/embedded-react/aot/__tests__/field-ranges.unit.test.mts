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
import {FunctionBuilder, OP} from '../compiler/package/bytecode.mts';
import {PaintField, Table} from '../compiler/package/format.mts';
import {ByteWriter} from '../compiler/package/writer.mts';
import type {CompileOptions} from '../compiler/options.mts';

// Values too big for their field are refused, never wrapped: instruction operands, a package's byte and 16-bit
// fields, and a drawing with more paints than a byte indexes, whose fixed paints keep their places while a paint
// state sets past 255 is refused, as VPAINT takes the index in a byte.

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
  maxVectorTape: 16384,
};

const SHAPE_COUNT = 300;

/** Shape `index`'s own color. */
const colorOf = (index: number): number => 0xff000000 + index;

/**
 * An app with a state-driven <Svg> of SHAPE_COUNT rects, each in its own color but one, whose fill state sets.
 *
 * @param stateDriven  The shape whose fill state sets.
 *
 * @returns The source.
 */
function appOf(stateDriven: number): string {
  const shapes = Array.from({length: SHAPE_COUNT}, (_, index) => {
    const own = `'#${(colorOf(index) & 0xffffff).toString(16).padStart(6, '0')}'`;
    const fill = index === stateDriven ? `on ? '#ff0000' : ${own}` : own;
    return `<Rect x={0} y={0} width={1} height={1} fill={${fill}} />`;
  });
  return (
    "import {useState} from 'react';\n" +
    "import {Pressable, Svg, Rect} from 'embedded-react';\n" +
    'export function App() {\n' +
    '  const [on, setOn] = useState(false);\n' +
    '  return (\n' +
    '    <Pressable onPress={() => setOn(!on)}>\n' +
    '      <Svg width={100} height={100}>\n' +
    `        ${shapes.join('\n        ')}\n` +
    '      </Svg>\n' +
    '    </Pressable>\n' +
    '  );\n' +
    '}\n'
  );
}

const OP_NAMES = Object.fromEntries(
  Object.entries(OP).map(([name, {code}]) => [code, name]),
);

/**
 * A program's tables, by id.
 *
 * @param bytes  The program section.
 *
 * @returns Its view, and each table's place.
 */
function tablesOf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const directory = 24 + u16(18) * 16 + u16(20) * 8;
  const tables = new Map<number, {offset: number; length: number}>();
  for (let index = 0; index < u16(22); index++) {
    const entry = directory + index * 12;
    tables.set(u16(entry), {offset: u32(entry + 4), length: u32(entry + 8)});
  }
  return {u16, u32, tables};
}

/**
 * The fills of a program's only tape, as the paints table holds them.
 *
 * @param bytes  The program section.
 *
 * @returns Each paint's fill.
 */
function fillsOf(bytes: Uint8Array): number[] {
  const {u16, u32, tables} = tablesOf(bytes);
  const {offset} = tables.get(Table.tapes)!;
  expect(u32(offset)).toBe(1);
  const paintsAt = offset + u32(offset + 4);
  const tape = offset + 16;
  const paintFirst = u16(tape + 6);
  const paintCount = u16(tape + 8);
  const paintBytes = 24;
  return Array.from({length: paintCount}, (_, index) =>
    u32(paintsAt + (paintFirst + index) * paintBytes),
  );
}

/**
 * Each VPAINT in a program's code, as its paint and field.
 *
 * @param bytes  The program section.
 *
 * @returns The paint and field of each.
 */
function paintSetsOf(bytes: Uint8Array): {paint: number; field: number}[] {
  const {u32, tables} = tablesOf(bytes);
  const code = tables.get(Table.code)!;
  const sets: {paint: number; field: number}[] = [];
  for (let at = 0; at < code.length / 4;) {
    const word = u32(code.offset + at * 4);
    const name = OP_NAMES[word & 0xff];
    if (name === 'VPAINT') {
      sets.push({paint: (word >>> 16) & 0xff, field: word >>> 24});
    }
    at += OP[name].words;
  }
  return sets;
}

describe('a drawing with more paints than a byte indexes', () => {
  it('keeps its fixed paints past 255 in their places, and sets a paint state drives within the first 256', () => {
    const {program} = compilePackage(appOf(1), 'app', OPTIONS);
    const fills = fillsOf(program);
    expect(fills).toHaveLength(SHAPE_COUNT);
    // The state-driven fill is 0 until the update sets it.
    expect(fills[1]).toBe(0);
    for (const index of [0, 255, 256, 280, SHAPE_COUNT - 1]) {
      expect(fills[index]).toBe(colorOf(index));
    }
    expect(paintSetsOf(program)).toEqual([{paint: 1, field: PaintField.fill}]);
  });

  it('refuses a paint state drives past 255, at its <Svg>', () => {
    expect(() => compilePackage(appOf(280), 'app', OPTIONS)).toThrow(
      /shape 281 from state, but state can set the paints of only its first 256 shapes\n  at App\.tsx:7:7\n/,
    );
  });
});

describe('the bytecode builder', () => {
  const builder = () => new FunctionBuilder(0, 'a test');

  it('refuses an operand too big for its field, rather than wrapping it', () => {
    expect(() => builder().abc('VPAINT', 0, 256, 0)).toThrow(
      'AOT internal: a test has VPAINT with B 256, outside 0 to 255',
    );
    expect(() => builder().abc('ADD', 0, 0, -1)).toThrow(/ADD with C -1/);
    expect(() => builder().abx('LOADK', 256, 0)).toThrow(/LOADK with A 256/);
    expect(() => builder().abx('LOADK', 0, 0x10000)).toThrow(
      /LOADK with Bx 65536/,
    );
    expect(() => builder().abx('LOADI', 0, -0x8001)).toThrow(
      /LOADI with Bx -32769/,
    );
    expect(() => builder().abx('LOADI', 0, 1.5)).toThrow(/LOADI with Bx 1.5/);
    // A signed Bx stops at 0x7fff, where an unsigned one goes on to 0xffff.
    expect(() => builder().abx('LOADI', 0, 0x8000)).toThrow(
      'AOT internal: a test has LOADI with Bx 32768, outside -32768 to 32767',
    );
    expect(() => builder().abx('LOOP', 0, 0xffff)).toThrow(
      /LOOP with Bx 65535/,
    );
    expect(() => builder().abx('LOADK', 0, -1)).toThrow(
      'AOT internal: a test has LOADK with Bx -1, outside 0 to 65535',
    );
  });

  it('refuses an extension word past 32 bits, and writes none of its instruction', () => {
    const built = builder();
    expect(() => built.abc('ROWGET', 0, 0, 0, 0x100000000)).toThrow(
      'AOT internal: a test has ROWGET with extension 4294967296, outside -2147483648 to 4294967295',
    );
    expect(() => built.abx('JDIRTY', 0, 0, -0x80000001)).toThrow(
      /JDIRTY with extension -2147483649/,
    );
    expect(() => built.abc('ROWGET', 0, 0, 0, 0.5)).toThrow(
      /ROWGET with extension 0.5/,
    );
    expect(built.position).toBe(0);
  });

  it('takes the largest operand each field holds', () => {
    const built = builder();
    built.abc('VPAINT', 255, 255, 255);
    built.abx('LOADI', 255, -0x8000);
    built.abx('LOADI', 0, 0x7fff);
    built.abx('LOADK', 0, 0xffff);
    built.abc('ROWGET', 0, 0, 0, 0xffffffff);
    built.abx('JDIRTY', 0, 0, -0x80000000);
    const {code} = built.finish();
    expect(code.slice(0, 8)).toEqual([
      (OP.VPAINT.code | 0xffffff00) >>> 0,
      (OP.LOADI.code | 0xff00 | (0x8000 << 16)) >>> 0,
      (OP.LOADI.code | (0x7fff << 16)) >>> 0,
      (OP.LOADK.code | (0xffff << 16)) >>> 0,
      OP.ROWGET.code,
      0xffffffff,
      OP.JDIRTY.code,
      0x80000000,
    ]);
  });
});

describe('the package writer', () => {
  it('refuses a value too big for its field, rather than wrapping it', () => {
    const writer = new ByteWriter();
    expect(() => writer.u8(256)).toThrow(
      'AOT internal: a package field holds 0 to 255, not 256',
    );
    expect(() => writer.u8(-1)).toThrow(/0 to 255, not -1/);
    expect(() => writer.u16(0x10000)).toThrow(/0 to 65535, not 65536/);
    expect(() => writer.u16(-1)).toThrow(/0 to 65535, not -1/);
    expect(() => writer.u16(2.5)).toThrow(/0 to 65535, not 2.5/);
    expect(writer.length).toBe(0);
  });

  it('takes the largest value each field holds', () => {
    const writer = new ByteWriter();
    writer.u8(0xff);
    writer.u16(0xffff);
    expect([...writer.done()]).toEqual([0xff, 0xff, 0xff]);
  });
});
