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

// ERCF — the embedded-react config container: one self-describing blob holding an app's compiled
// QuickJS bytecode plus its asset pack, with a version stamp and an integrity CRC. This is the
// universal "a config" unit the device-agnostic loader (er_runtime_load_container, in the bridge)
// verifies and runs — on the desktop demo, an ESP32-S3 partition, or an STM32H7 config region.
//
// Two CRCs are NOT the same thing: this internal CRC32 is embedded-react's own integrity check
// (catches a corrupt/partially-written config). A bootloader's transfer/flash CRC (e.g. SREC_CAT on
// the STM32H7) is a separate, project-specific step layered on top of this .erpkg by the firmware's
// upload toolchain.
//
// Little-endian (matches the LE hosts: x86 desktop, ESP32-S3, STM32H7). Format:
//
//   magic "ERCF" (4 bytes)
//   format_version u32 = 1
//   crc32          u32   — CRC-32/IEEE over every byte AFTER this field (offset 12 to end)
//   qjs_tag        u16 len + bytes   — QuickJS release the bytecode targets (loader rejects mismatch)
//   section_count  u32
//   sections[section_count]: type u32, len u32, bytes
//     type 0 = alignment padding (zero bytes — carries no payload, skipped by loaders)
//     type 7 = a signature over every byte from the tag to this section's header; last, and optional
//              (signaturePayload and attachSignature, below)
//     type 1 = QuickJS bytecode (the app — run last)
//     type 2 = ERPK asset pack (registered before the app mounts)
//     type 3 = QuickJS vendor bytecode (react + reconciler + lib — run FIRST, before the app). Optional;
//              present only for the vendor/app split used by incremental hot reload. A container with no
//              type-3 section is a plain monolithic app, loaded exactly as before (backwards-compatible).
//
// Alignment contract: the engine reads asset pixels IN PLACE from wherever the container sits (e.g.
// memory-mapped flash), and the pack's internal pixel padding is computed relative to the pack's own
// first byte. Those pads only mean anything at the absolute addresses the engine reads if the pack
// itself starts on a 4-byte boundary — so the emitter inserts a type-0 padding section before the
// asset pack whenever needed to 4-align the pack's first byte RELATIVE TO THE CONTAINER, and the host
// must place the container at a 4-byte-aligned base address (linker scripts typically give 16; malloc
// guarantees it). A loader refuses a container with a section type it doesn't know.

/** A section's type and its bytes. */
type Section = [type: number, data: Uint8Array];

/** Where a section's data starts in a container. */
export interface PlacedSection {
  type: number;
  offset: number;
  bytes: number;
}

// QuickJS release the bytecode targets. Must match the pin in bridges/quickjs/CMakeLists.txt and
// ER_QUICKJS_TAG in er_runtime.c: the device loader rejects a mismatch.
export const QUICKJS_TAG = 'v0.15.0';

const FORMAT_VERSION = 1;

const HEADER_BYTES = 12; // magic + format_version + crc32
const TAG_LENGTH_BYTES = 2;
const SECTION_COUNT_BYTES = 4;
const SECTION_HEADER_BYTES = 8; // type + len
const SECTION_ALIGNMENT = 4;

const CRC32_POLYNOMIAL = 0xedb88320;
const CRC32_INVERT = 0xffffffff;
const BITS_PER_BYTE = 8;

export const SECTION_PAD = 0;
export const SECTION_BYTECODE = 1;
export const SECTION_ASSET_PACK = 2;
export const SECTION_VENDOR_BYTECODE = 3;

/**
 * CRC-32/IEEE (zlib polynomial 0xEDB88320), computed without a lookup table to match er_crc32() in
 * runtime/er_container.c byte-for-byte — the one checksum of the whole delivery pipeline (this
 * container, the hot-reload transport frame that carries it, and the device's verification of both).
 * hotreload/protocol.mts imports this rather than keeping its own.
 *
 * @param data  Bytes to checksum.
 * @returns The CRC as an unsigned 32-bit integer.
 */
export function crc32(data: Uint8Array): number {
  let crc = CRC32_INVERT;
  for (let index = 0; index < data.length; index++) {
    crc ^= data[index];
    for (let bit = 0; bit < BITS_PER_BYTE; bit++) {
      crc = (crc >>> 1) ^ (CRC32_POLYNOMIAL & -(crc & 1));
    }
  }
  return (crc ^ CRC32_INVERT) >>> 0;
}

/** Accumulates little-endian binary chunks (mirrors emit-pack.mts's Writer). */
class Writer {
  chunks: Buffer[] = [];
  u16(value: number): void {
    const buffer = Buffer.alloc(2);
    buffer.writeUInt16LE(value & 0xffff, 0);
    this.chunks.push(buffer);
  }
  u32(value: number): void {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32LE(value >>> 0, 0);
    this.chunks.push(buffer);
  }
  str(text: string): void {
    const buffer = Buffer.from(text, 'utf8');
    this.u16(buffer.length);
    this.chunks.push(buffer);
  }
  bytes(data: Uint8Array): void {
    this.chunks.push(Buffer.from(data));
  }
  done(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

/**
 * Serializes a compiled app + assets into an ERCF container.
 *
 * @returns The container bytes.
 */
export function emitContainer({
  bytecode,
  vendorBytecode,
  assetPack,
  assetsReference,
  qjsTag,
}: {
  /** QuickJS bytecode blob (.qbc) for the app. */
  bytecode: Uint8Array;
  /** QuickJS bytecode for the vendor chunk (react + reconciler + lib). When present, the loader runs it BEFORE
   *  the app (it installs the module registry the app require()s). Omit for a monolithic app. */
  vendorBytecode?: Uint8Array | null;
  /** ERPK asset pack bytes; omitted/empty → no asset section. */
  assetPack?: Uint8Array | null;
  /** In the pack's place, for a hot reload: the pack the runtime already holds. */
  assetsReference?: AssetsReference | null;
  /** QuickJS release tag the bytecode targets (e.g. "v0.15.0"). */
  qjsTag: string;
}): Buffer {
  if (!bytecode || !bytecode.length)
    throw new Error('emitContainer: bytecode is required');
  if (!qjsTag) throw new Error('emitContainer: qjsTag is required');
  if (assetsReference && assetPack && assetPack.length)
    throw new Error(
      'emitContainer: an asset pack or a reference to one, not both',
    );

  // Build the body (everything after the crc32 field) first, then prepend magic+version+crc.
  const body = new Writer();
  body.str(qjsTag);
  const sections: Section[] = [];
  // Order matters: vendor runs first (registers modules), assets register, then the app runs last.
  if (vendorBytecode && vendorBytecode.length)
    sections.push([SECTION_VENDOR_BYTECODE, vendorBytecode]);
  if (assetPack && assetPack.length)
    sections.push([SECTION_ASSET_PACK, assetPack]);
  if (assetsReference) sections.push(assetsReferenceSection(assetsReference));
  sections.push([SECTION_BYTECODE, bytecode]);

  // 4-align the asset pack's first byte relative to the container (see the alignment contract above)
  // by inserting a type-0 padding section ahead of it when the layout calls for one. Walk the layout
  // once to place pads, then write — section_count must already include them.
  const paddedSections: Section[] = [];
  let offset =
    HEADER_BYTES +
    TAG_LENGTH_BYTES +
    Buffer.byteLength(qjsTag, 'utf8') +
    SECTION_COUNT_BYTES;
  for (const [type, data] of sections) {
    if (type === SECTION_ASSET_PACK) {
      // Counts this section's own type+len header.
      const padding =
        (SECTION_ALIGNMENT -
          ((offset + SECTION_HEADER_BYTES) % SECTION_ALIGNMENT)) %
        SECTION_ALIGNMENT;
      if (padding) {
        paddedSections.push([SECTION_PAD, Buffer.alloc(padding)]);
        offset += SECTION_HEADER_BYTES + padding;
      }
    }
    paddedSections.push([type, data]);
    offset += SECTION_HEADER_BYTES + data.length;
  }

  body.u32(paddedSections.length);
  for (const [type, data] of paddedSections) {
    body.u32(type);
    body.u32(data.length);
    body.bytes(data);
  }
  const bodyBytes = body.done();

  const header = new Writer();
  header.bytes(Buffer.from('ERCF', 'ascii'));
  header.u32(FORMAT_VERSION);
  header.u32(crc32(bodyBytes));
  return Buffer.concat([header.done(), bodyBytes]);
}

export const SECTION_PROGRAM = 4;
export const SECTION_DEBUG = 5;
export const SECTION_ASSETS_REFERENCE = 6;
export const SECTION_SIGNATURE = 7;

const ASSETS_REFERENCE_BYTES = 8; // crc32 + bytes

/** The asset pack a package was built against, for one sent without it. */
export interface AssetsReference {
  /** The pack's CRC-32. */
  crc: number;
  /** Its length. */
  bytes: number;
}

/** The reference that names @p assetPack. */
export function assetsReferenceOf(assetPack: Uint8Array): AssetsReference {
  return {crc: crc32(assetPack), bytes: assetPack.length};
}

/** The section that names @p reference in a pack's place. */
function assetsReferenceSection(reference: AssetsReference): Section {
  const data = Buffer.alloc(ASSETS_REFERENCE_BYTES);
  data.writeUInt32LE(reference.crc >>> 0, 0);
  data.writeUInt32LE(reference.bytes, 4);
  return [SECTION_ASSETS_REFERENCE, data];
}

/**
 * Serializes a Flow B package into an ERCF container tagged `erb`: the asset pack, the program, then the debug
 * table. Every section starts 4-aligned in the container, since the runtime reads each in place. With an assets
 * reference in the pack's place, the firmware supplies the pack.
 *
 * @returns The container, and where each non-padding section's data starts in it.
 */
export function emitPackageContainer({
  program,
  assetPack,
  assetsReference,
  debug,
}: {
  /** The program section (aot/compiler/package/writer.mts). */
  program: Uint8Array;
  /** ERPK asset pack bytes; omitted/empty → no asset section. */
  assetPack?: Uint8Array | null;
  /** In the pack's place: the pack the firmware must keep. */
  assetsReference?: AssetsReference | null;
  /** The debug section; omitted for a release build. */
  debug?: Uint8Array | null;
}): {bytes: Buffer; sections: PlacedSection[]} {
  if (!program || !program.length)
    throw new Error('emitPackageContainer: program is required');
  if (assetsReference && assetPack && assetPack.length)
    throw new Error(
      'emitPackageContainer: an asset pack or a reference to one, not both',
    );

  const tag = 'erb';
  const sections: Section[] = [];
  if (assetPack && assetPack.length)
    sections.push([SECTION_ASSET_PACK, assetPack]);
  if (assetsReference) sections.push(assetsReferenceSection(assetsReference));
  sections.push([SECTION_PROGRAM, program]);
  if (debug && debug.length) sections.push([SECTION_DEBUG, debug]);

  const paddedSections: Section[] = [];
  const placed: PlacedSection[] = [];
  let offset =
    HEADER_BYTES +
    TAG_LENGTH_BYTES +
    Buffer.byteLength(tag, 'utf8') +
    SECTION_COUNT_BYTES;
  for (const [type, data] of sections) {
    if ((offset + SECTION_HEADER_BYTES) % SECTION_ALIGNMENT) {
      // A padding section has its own 8-byte header, so its data has to cover what is left after it.
      const padding =
        (SECTION_ALIGNMENT -
          ((offset + 2 * SECTION_HEADER_BYTES) % SECTION_ALIGNMENT)) %
        SECTION_ALIGNMENT;
      paddedSections.push([SECTION_PAD, Buffer.alloc(padding)]);
      offset += SECTION_HEADER_BYTES + padding;
    }
    placed.push({
      type,
      offset: offset + SECTION_HEADER_BYTES,
      bytes: data.length,
    });
    paddedSections.push([type, data]);
    offset += SECTION_HEADER_BYTES + data.length;
  }

  const body = new Writer();
  body.str(tag);
  body.u32(paddedSections.length);
  for (const [type, data] of paddedSections) {
    body.u32(type);
    body.u32(data.length);
    body.bytes(data);
  }
  const bodyBytes = body.done();

  const header = new Writer();
  header.bytes(Buffer.from('ERCF', 'ascii'));
  header.u32(FORMAT_VERSION);
  header.u32(crc32(bodyBytes));
  return {bytes: Buffer.concat([header.done(), bodyBytes]), sections: placed};
}

/**
 * A container's body with no signature section, and how many sections that leaves.
 *
 * @throws When the bytes aren't a container, or its signature section isn't the last.
 */
function unsignedBody(container: Uint8Array): {
  body: Buffer;
  sectionCountOffset: number;
  sectionCount: number;
} {
  const bytes = Buffer.from(container);
  if (
    bytes.length < HEADER_BYTES + TAG_LENGTH_BYTES + SECTION_COUNT_BYTES ||
    bytes.toString('ascii', 0, 4) !== 'ERCF' ||
    bytes.readUInt32LE(4) !== FORMAT_VERSION
  )
    throw new Error('not an ERCF container');
  const sectionCountOffset =
    HEADER_BYTES + TAG_LENGTH_BYTES + bytes.readUInt16LE(HEADER_BYTES);
  if (sectionCountOffset + SECTION_COUNT_BYTES > bytes.length)
    throw new Error('not an ERCF container');
  const sectionCount = bytes.readUInt32LE(sectionCountOffset);
  let offset = sectionCountOffset + SECTION_COUNT_BYTES;
  for (let index = 0; index < sectionCount; index++) {
    if (offset + SECTION_HEADER_BYTES > bytes.length)
      throw new Error('a section past the end of the container');
    const type = bytes.readUInt32LE(offset);
    const sectionEnd =
      offset + SECTION_HEADER_BYTES + bytes.readUInt32LE(offset + 4);
    if (sectionEnd > bytes.length)
      throw new Error('a section past the end of the container');
    if (type === SECTION_SIGNATURE) {
      if (index !== sectionCount - 1)
        throw new Error('a signature section that is not the last');
      return {
        body: bytes.subarray(HEADER_BYTES, offset),
        sectionCountOffset: sectionCountOffset - HEADER_BYTES,
        sectionCount: sectionCount - 1,
      };
    }
    offset = sectionEnd;
  }
  return {
    body: bytes.subarray(HEADER_BYTES, offset),
    sectionCountOffset: sectionCountOffset - HEADER_BYTES,
    sectionCount,
  };
}

/**
 * The bytes a container's signature covers: what the firmware's verify hook is given as the signed bytes once
 * attachSignature has added the signature. A signature the container already has is left out.
 *
 * @returns The bytes to sign.
 */
export function signaturePayload(container: Uint8Array): Buffer {
  const {body, sectionCountOffset, sectionCount} = unsignedBody(container);
  // The signature's bytes start 4-aligned in the container, behind a padding section when they wouldn't.
  const end = HEADER_BYTES + body.length;
  const padded = (end + SECTION_HEADER_BYTES) % SECTION_ALIGNMENT !== 0;
  const padding = padded
    ? (SECTION_ALIGNMENT -
        ((end + 2 * SECTION_HEADER_BYTES) % SECTION_ALIGNMENT)) %
      SECTION_ALIGNMENT
    : 0;
  const payload = Buffer.concat([
    body,
    padded ? Buffer.alloc(SECTION_HEADER_BYTES + padding) : Buffer.alloc(0),
  ]);
  if (padded) payload.writeUInt32LE(padding, body.length + 4);
  payload.writeUInt32LE(sectionCount + (padded ? 2 : 1), sectionCountOffset);
  return payload;
}

/**
 * Adds a signature section to a container, in place of any it has. The signature is over signaturePayload()'s
 * bytes, by whatever scheme the firmware's verify hook checks.
 *
 * @returns The signed container.
 */
export function attachSignature(
  container: Uint8Array,
  signature: Uint8Array,
): Buffer {
  if (!signature.length) throw new Error('attachSignature: an empty signature');
  const section = new Writer();
  section.u32(SECTION_SIGNATURE);
  section.u32(signature.length);
  section.bytes(signature);
  const bodyBytes = Buffer.concat([
    signaturePayload(container),
    section.done(),
  ]);
  const header = new Writer();
  header.bytes(Buffer.from('ERCF', 'ascii'));
  header.u32(FORMAT_VERSION);
  header.u32(crc32(bodyBytes));
  return Buffer.concat([header.done(), bodyBytes]);
}
