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

// Unit tests for the ERCF config-container emitter (emit-container.mts). These lock down the on-disk
// format and — crucially — that the JS CRC-32 matches the C reader's er_crc32() (runtime/er_container.c), so
// a container packed here verifies on a device instead of being rejected as corrupt.
import {describe, it, expect} from 'vitest';
import {
  emitContainer,
  crc32,
  SECTION_PAD,
  SECTION_BYTECODE,
  SECTION_ASSET_PACK,
  SECTION_VENDOR_BYTECODE,
  SECTION_SIGNATURE,
  attachSignature,
  emitPackageContainer,
  signaturePayload,
} from '../emit-container.mts';

const MAGIC_BYTES = 4;

/** Re-reads a little-endian ERCF container into a structured object (mirrors the C loader's walk). */
function parseContainer(bytes) {
  let offset = 0;
  const u16 = () => {
    const value = bytes.readUInt16LE(offset);
    offset += 2;
    return value;
  };
  const u32 = () => {
    const value = bytes.readUInt32LE(offset);
    offset += 4;
    return value;
  };
  const magic = bytes.toString('ascii', 0, MAGIC_BYTES);
  offset = MAGIC_BYTES;
  const formatVersion = u32();
  const storedCrc = u32();
  const tagLength = u16();
  const qjsTag = bytes.toString('utf8', offset, offset + tagLength);
  offset += tagLength;
  const sectionCount = u32();
  const sections = [];
  for (let index = 0; index < sectionCount; index++) {
    const type = u32();
    const length = u32();
    const data = bytes.subarray(offset, offset + length);
    sections.push({type, data, dataOffset: offset});
    offset += length;
  }
  return {magic, formatVersion, storedCrc, qjsTag, sections, end: offset};
}

/** The sections a loader acts on: all but the type-0 padding. */
const realSections = parsed =>
  parsed.sections.filter(section => section.type !== SECTION_PAD);

describe('crc32', () => {
  it('matches the canonical CRC-32/IEEE check value (so it matches the C loader)', () => {
    // "123456789" → 0xCBF43926 is the standard check vector for CRC-32/IEEE (poly 0xEDB88320, init
    // 0xFFFFFFFF, xorout 0xFFFFFFFF) — the exact variant er_crc32() computes.
    expect(crc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926);
  });

  it('returns the empty-input identity', () => {
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });
});

describe('emitContainer', () => {
  const bytecode = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);
  const assetPack = Buffer.from('ERPK fake pack bytes', 'ascii');

  it('emits a well-formed container with assets (pack first, bytecode last)', () => {
    const container = emitContainer({bytecode, assetPack, qjsTag: 'v0.15.0'});
    const parsed = parseContainer(container);
    expect(parsed.magic).toBe('ERCF');
    expect(parsed.formatVersion).toBe(1);
    expect(parsed.qjsTag).toBe('v0.15.0');
    expect(parsed.end).toBe(container.length); // consumed every byte — no trailing slop
    const real = realSections(parsed);
    expect(real.map(section => section.type)).toEqual([
      SECTION_ASSET_PACK,
      SECTION_BYTECODE,
    ]);
    expect(Buffer.compare(real[0].data, assetPack)).toBe(0);
    expect(Buffer.compare(real[1].data, bytecode)).toBe(0);
  });

  it('4-aligns the asset pack relative to the container, whatever precedes it', () => {
    // The pack's in-place pixel alignment only holds at absolute addresses if the pack itself starts
    // on a word boundary within the container (a 4n+3 pack start put every RGB565 image at an odd
    // flash address — rejected at registration, image silently absent). Sweep tag lengths and vendor
    // sizes so every preceding-byte parity is exercised.
    for (const qjsTag of ['v', 'v0', 'v0.15', 'v0.15.0', 'v0.15.0-rc1']) {
      for (let vlen = 0; vlen <= 5; vlen++) {
        const vendorBytecode = vlen ? Buffer.alloc(vlen, 0xab) : undefined;
        const container = emitContainer({
          bytecode,
          vendorBytecode,
          assetPack,
          qjsTag,
        });
        const parsed = parseContainer(container);
        const pack = parsed.sections.find(
          section => section.type === SECTION_ASSET_PACK,
        );
        expect(pack.dataOffset % 4).toBe(0);
        expect(Buffer.compare(pack.data, assetPack)).toBe(0);
        // Padding, when present, is zero-filled, precedes the pack, and is at most 3 bytes.
        for (const pad of parsed.sections.filter(
          section => section.type === SECTION_PAD,
        )) {
          expect(pad.data.length).toBeLessThan(4);
          expect(pad.data.every(byte => byte === 0)).toBe(true);
        }
        // The loader-visible sections are unchanged by padding.
        expect(realSections(parsed).map(section => section.type)).toEqual(
          vlen
            ? [SECTION_VENDOR_BYTECODE, SECTION_ASSET_PACK, SECTION_BYTECODE]
            : [SECTION_ASSET_PACK, SECTION_BYTECODE],
        );
      }
    }
  });

  it('emits no padding section when there is nothing to align', () => {
    // No asset pack → nothing has an alignment requirement → byte-identical to the old emitter.
    const container = emitContainer({bytecode, qjsTag: 'v0.15.0'});
    const parsed = parseContainer(container);
    expect(parsed.sections.map(section => section.type)).toEqual([
      SECTION_BYTECODE,
    ]);
  });

  it('stores a CRC over the bytes after the crc field, and it verifies', () => {
    const container = emitContainer({bytecode, assetPack, qjsTag: 'v0.15.0'});
    const parsed = parseContainer(container);
    expect(parsed.storedCrc).toBe(crc32(container.subarray(12)));
  });

  it('flipping any body byte breaks the CRC (integrity check)', () => {
    const container = emitContainer({bytecode, assetPack, qjsTag: 'v0.15.0'});
    const tampered = Buffer.from(container);
    tampered[tampered.length - 1] ^= 0xff;
    const parsed = parseContainer(tampered);
    expect(parsed.storedCrc).not.toBe(crc32(tampered.subarray(12)));
  });

  it('omits the asset section when there are no assets', () => {
    const container = emitContainer({bytecode, qjsTag: 'v0.15.0'});
    const parsed = parseContainer(container);
    expect(realSections(parsed).map(section => section.type)).toEqual([
      SECTION_BYTECODE,
    ]);
  });

  it('rejects missing bytecode or tag', () => {
    expect(() => emitContainer({qjsTag: 'v0.15.0'})).toThrow();
    expect(() => emitContainer({bytecode})).toThrow();
  });
});

describe('signing', () => {
  const SECTION_HEADER_BYTES = 8;
  const signature = Buffer.from('a signature, by any scheme', 'ascii');
  const containers = {
    'a Flow A container': emitContainer({
      bytecode: Buffer.from([1, 2, 3, 4, 5]),
      qjsTag: 'v0.15.0',
    }),
    'a Flow B package': emitPackageContainer({
      program: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]),
      debug: Buffer.from([9, 9, 9]),
    }).bytes,
  };

  /** What the firmware's hook is given: the bytes from the tag to the signature section's header. */
  const signedBytes = container => {
    const last = parseContainer(container).sections.at(-1);
    return container.subarray(12, last.dataOffset - SECTION_HEADER_BYTES);
  };

  for (const [name, container] of Object.entries(containers)) {
    it(`signs ${name} over the bytes the firmware checks`, () => {
      const signed = attachSignature(container, signature);
      const parsed = parseContainer(signed);
      expect(parsed.end).toBe(signed.length);
      expect(parsed.storedCrc).toBe(crc32(signed.subarray(12)));
      const last = parsed.sections.at(-1);
      expect(last.type).toBe(SECTION_SIGNATURE);
      expect(Buffer.compare(last.data, signature)).toBe(0);
      expect(last.dataOffset % 4).toBe(0);
      expect(
        Buffer.compare(signedBytes(signed), signaturePayload(container)),
      ).toBe(0);
      // The sections before it are the container's own, where they were.
      expect(
        realSections(parsed)
          .slice(0, -1)
          .map(section => [section.type, section.dataOffset]),
      ).toEqual(
        realSections(parseContainer(container)).map(section => [
          section.type,
          section.dataOffset,
        ]),
      );
    });

    it(`signs ${name} again in place of the signature it has`, () => {
      const signed = attachSignature(container, signature);
      const other = Buffer.from('another', 'ascii');
      expect(
        Buffer.compare(signaturePayload(signed), signaturePayload(container)),
      ).toBe(0);
      expect(
        Buffer.compare(
          attachSignature(signed, other),
          attachSignature(container, other),
        ),
      ).toBe(0);
    });
  }

  it('refuses what is not a container, and an empty signature', () => {
    const container = containers['a Flow B package'];
    expect(() => signaturePayload(Buffer.from('nope'))).toThrow();
    expect(() => signaturePayload(container.subarray(0, 40))).toThrow();
    expect(() => attachSignature(container, Buffer.alloc(0))).toThrow();
  });
});
