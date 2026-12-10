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
import {compilePackage, packPackage} from '../compile.mts';
import {
  SECTION_ASSETS_REFERENCE,
  SECTION_ASSET_PACK,
  SECTION_PROGRAM,
  crc32,
  emitPackageContainer,
} from '../../assets/emit-container.mts';

const SCREEN = {screen: {width: 240, height: 240}};

const SOURCE =
  "import {Text, View} from 'embedded-react';\n" +
  'export function App() {\n' +
  '  return <View><Text>hello</Text></View>;\n' +
  '}\n';

const assetPack = Uint8Array.from({length: 1021}, (_, index) => index & 0xff);

/** Each section of a container: its type, where its data starts, and the data. */
function sectionsOf(container: Uint8Array) {
  const bytes = Buffer.from(container);
  let offset = 12;
  offset += 2 + bytes.readUInt16LE(offset);
  const count = bytes.readUInt32LE(offset);
  offset += 4;
  const sections = [];
  for (let index = 0; index < count; index++) {
    const type = bytes.readUInt32LE(offset);
    const length = bytes.readUInt32LE(offset + 4);
    sections.push({
      type,
      offset: offset + 8,
      data: bytes.subarray(offset + 8, offset + 8 + length),
    });
    offset += 8 + length;
  }
  return sections;
}

describe('a package without its assets', () => {
  const result = compilePackage(SOURCE, 'App.jsx', SCREEN);
  const whole = packPackage(result, assetPack);
  const without = packPackage(result, assetPack, {withoutAssets: true});

  it('names the pack in the pack’s place', () => {
    const sections = sectionsOf(without.bytes);
    expect(sections.some(section => section.type === SECTION_ASSET_PACK)).toBe(
      false,
    );
    const reference = sections.find(
      section => section.type === SECTION_ASSETS_REFERENCE,
    )!;
    expect(reference.data.length).toBe(8);
    expect(reference.data.readUInt32LE(0)).toBe(crc32(assetPack));
    expect(reference.data.readUInt32LE(4)).toBe(assetPack.length);
    expect(reference.offset % 4).toBe(0);
  });

  it('keeps the program as it is, word-aligned', () => {
    const programOf = (container: Uint8Array) =>
      sectionsOf(container).find(section => section.type === SECTION_PROGRAM)!;
    expect(programOf(without.bytes).data).toEqual(programOf(whole.bytes).data);
    expect(programOf(without.bytes).offset % 4).toBe(0);
    expect(without.bytes.length).toBeLessThan(
      whole.bytes.length - assetPack.length + 64,
    );
  });

  it('is the whole package when the app has no assets', () => {
    expect(packPackage(result, undefined, {withoutAssets: true}).bytes).toEqual(
      packPackage(result).bytes,
    );
  });

  it('refuses a pack and a reference to one', () => {
    expect(() =>
      emitPackageContainer({
        program: result.program,
        assetPack,
        assetsReference: {crc: 1, bytes: 2},
      }),
    ).toThrow(/not both/);
  });
});
