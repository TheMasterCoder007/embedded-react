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
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  crc32,
  emitContainer,
  emitPackageContainer,
} from '../assets/emit-container.mts';
import {
  projectBoard,
  projectBoardConfigs,
  resolveBoard,
  slotsFromPartitionsCsv,
} from '../boards.mts';
import {
  BOARDS,
  SLOT_HEADER_BYTES,
  boardByName,
  checkPackage,
  flashSlot,
  flashStamp,
  packSlot,
  pickSlot,
  readSlotRejection,
  readSlotSequence,
  slotHeader,
  slotImage,
  slotsFromPartitionTable,
  uf2,
} from '../flash.mts';

const examples = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../examples',
);

// A program section's contents don't matter here: only the container around it is read.
const packageBytes = () =>
  Buffer.from(emitPackageContainer({program: Buffer.alloc(32, 0x5a)}).bytes);

const SLOT_BYTES = 0x10000;

/** The same 16 bytes as runtime/tests/erb_package_slots_test.c, so the writer and the reader can't drift apart. */
const GOLDEN_HEADER = Buffer.from([
  0x45, 0x52, 0x42, 0x53, 0x07, 0x00, 0x00, 0x00, 0x34, 0x12, 0x00, 0x00, 0xb5,
  0xd9, 0x79, 0x48,
]);

/** The flash a whole package leaves at a slot: its header page and its package. */
const installed = (address, sequence) => ({
  [address]: slotHeader(packageBytes().length, sequence),
  [address + SLOT_HEADER_BYTES]: packageBytes(),
});

/**
 * A slot's first two pages after boot gave up on its package, as runtime/erb_package_slots.c leaves them: the header
 * page programmed to zeros, then magic "ERBR", the reason's length with its NUL, its CRC-32, and the reason.
 */
function rejectedPages(reason) {
  const pages = Buffer.alloc(0x200, ERASED_BYTE);
  pages.fill(0, 0, 0x100);
  const text = Buffer.from(`${reason}\0`, 'utf8');
  pages.writeUInt32LE(0x52425245, 0x100);
  pages.writeUInt32LE(text.length, 0x104);
  pages.writeUInt32LE(crc32(text), 0x108);
  text.copy(pages, 0x10c);
  return pages;
}

/** The bytes `pack` writes for slot a of the RP2040 example. */
function packSlotToTemp() {
  const outputDirectory = mkdtempSync(join(tmpdir(), 'er-pack-'));
  try {
    const packed = packSlot({
      packageBytes: packageBytes(),
      board: BOARDS['rp2040-touch-lcd-1.69'],
      boardName: 'rp2040-touch-lcd-1.69',
      outDir: outputDirectory,
    });
    return readFileSync(packed.file);
  } finally {
    rmSync(outputDirectory, {recursive: true, force: true});
  }
}

// An ESP-IDF partition table, as the erb slots are laid out in partitions.csv.
const PARTITION_TABLE_BYTES = 0xc00;
const PARTITION_ENTRY_BYTES = 32;
const PARTITION_MAGIC = 0x50aa;
const PARTITION_TYPE_DATA = 1;
const PARTITION_SUBTYPE_ERB = 0x41;
const ERASED_BYTE = 0xff;

/** A partition table with the given (label, address, bytes) entries, closed by an erased entry. */
function partitionTable(entries) {
  const table = Buffer.alloc(PARTITION_TABLE_BYTES, ERASED_BYTE);
  entries.forEach(([label, address, bytes], index) => {
    const entryOffset = index * PARTITION_ENTRY_BYTES;
    table.writeUInt16LE(PARTITION_MAGIC, entryOffset);
    table.writeUInt8(PARTITION_TYPE_DATA, entryOffset + 2);
    table.writeUInt8(PARTITION_SUBTYPE_ERB, entryOffset + 3);
    table.writeUInt32LE(address, entryOffset + 4);
    table.writeUInt32LE(bytes, entryOffset + 8);
    table.fill(0, entryOffset + 12, entryOffset + 28);
    table.write(label, entryOffset + 12, 'latin1');
    table.writeUInt32LE(0, entryOffset + 28);
  });
  return table;
}

/**
 * A board's flash behind a fake esptool or picotool: reads hand back what the map holds, and writes are recorded.
 */
function fakeBoard(flash) {
  const writes = [];
  const calls = [];
  const run = (command, args) => {
    calls.push([command, ...args]);
    const read = args.indexOf('read_flash');
    if (read >= 0) {
      const [address, , file] = args.slice(read + 1);
      writeFileSync(
        file,
        flash[Number(address)] ?? Buffer.alloc(0x100, ERASED_BYTE),
      );
    }
    if (args[0] === 'save') {
      writeFileSync(
        args[4],
        flash[Number(args[2])] ?? Buffer.alloc(0x100, ERASED_BYTE),
      );
    }
    const write = args.indexOf('write_flash');
    if (write >= 0) {
      writes.push({
        address: Number(args[write + 1]),
        image: readFileSync(args[write + 2]),
      });
    }
    if (args[0] === 'load') {
      writes.push({address: Number(args[5]), image: readFileSync(args[1])});
    }
    return {status: 0, stdout: '', stderr: ''};
  };
  return {run, writes, calls};
}

describe('slot images', () => {
  it('writes the header the firmware reads', () => {
    const image = slotImage(Buffer.alloc(0x1234, 0xab), 7);
    expect(image.subarray(0, 16)).toEqual(GOLDEN_HEADER);
    expect(image.length).toBe(SLOT_HEADER_BYTES + 0x1234);
    expect(
      image.subarray(16, SLOT_HEADER_BYTES).every(byte => byte === ERASED_BYTE),
    ).toBe(true);
    expect(image[SLOT_HEADER_BYTES]).toBe(0xab);
  });

  it('reads a sequence back, and only from a valid header', () => {
    const image = slotImage(Buffer.alloc(16), 42);
    expect(readSlotSequence(image, SLOT_BYTES)).toBe(42);
    expect(
      readSlotSequence(Buffer.alloc(256, ERASED_BYTE), SLOT_BYTES),
    ).toBeNull();
    expect(readSlotSequence(Buffer.alloc(256, 0), SLOT_BYTES)).toBeNull();
    const damaged = Buffer.from(image);
    damaged[4] ^= 1;
    expect(readSlotSequence(damaged, SLOT_BYTES)).toBeNull();
    const big = slotImage(Buffer.alloc(SLOT_BYTES), 1);
    expect(readSlotSequence(big, SLOT_BYTES)).toBeNull();
  });
});

describe('a rejected slot', () => {
  it('reads why boot gave up on its package', () => {
    expect(readSlotRejection(rejectedPages('the app stopped: boom'))).toBe(
      'the app stopped: boom',
    );
  });

  it('reads nothing from erased flash, a header alone, or a damaged reason', () => {
    expect(readSlotRejection(Buffer.alloc(0x200, ERASED_BYTE))).toBeNull();
    expect(readSlotRejection(slotHeader(0x1234, 7))).toBeNull();
    const damaged = rejectedPages('the app stopped: boom');
    damaged[0x10c] ^= 1;
    expect(readSlotRejection(damaged)).toBeNull();
  });
});

describe('picking a slot', () => {
  it('starts in the first slot', () => {
    expect(pickSlot([null, null])).toEqual({
      slot: 0,
      sequence: 1,
      lastGood: null,
    });
  });

  it('writes over the older slot, and never the newest', () => {
    expect(pickSlot([5, null])).toEqual({slot: 1, sequence: 6, lastGood: 0});
    expect(pickSlot([null, 5])).toEqual({slot: 0, sequence: 6, lastGood: 1});
    expect(pickSlot([5, 6])).toEqual({slot: 0, sequence: 7, lastGood: 1});
    expect(pickSlot([6, 5])).toEqual({slot: 1, sequence: 7, lastGood: 0});
  });

  it('keeps the order past the sequence wrapping, as the firmware does', () => {
    expect(pickSlot([0xffffffff, 1])).toEqual({
      slot: 0,
      sequence: 2,
      lastGood: 1,
    });
    expect(pickSlot([0xffffffff, null])).toEqual({
      slot: 1,
      sequence: 0,
      lastGood: 0,
    });
  });
});

describe('checking a package', () => {
  it('takes a Flow B package', () => {
    expect(() => checkPackage(packageBytes())).not.toThrow();
  });

  it('takes a Flow A container for a board that runs Flow A', () => {
    const flowA = Buffer.from(
      emitContainer({
        bytecode: Buffer.alloc(8),
        vendorBytecode: Buffer.alloc(8),
        qjsTag: 'v0.15.0',
      }),
    );
    expect(() => checkPackage(flowA, BOARDS['esp32-s3'])).not.toThrow();
    expect(() => checkPackage(flowA, BOARDS['esp32-2432s028r'])).toThrow(
      /Flow A container \(built for v0\.15\.0\), and this board runs Flow B/,
    );
  });

  it('refuses a Flow A container without its framework section', () => {
    const appOnly = Buffer.from(
      emitContainer({bytecode: Buffer.alloc(8), qjsTag: 'v0.15.0'}),
    );
    expect(() => checkPackage(appOnly, BOARDS['esp32-s3'])).toThrow(
      /no framework section/,
    );
  });

  it('refuses sections that run past the end, with a CRC that matches', () => {
    const bytes = packageBytes();
    const tagEnd = 14 + bytes.readUInt16LE(12);
    bytes.writeUInt32LE(99, tagEnd);
    bytes.writeUInt32LE(crc32(bytes.subarray(12)), 8);
    expect(() => checkPackage(bytes)).toThrow(/sections run past its end/);
    const tagOnly = Buffer.from(bytes.subarray(0, tagEnd));
    tagOnly.writeUInt32LE(crc32(tagOnly.subarray(12)), 8);
    expect(() => checkPackage(tagOnly)).toThrow(/sections run past its end/);
  });

  it('refuses anything else', () => {
    expect(() => checkPackage(Buffer.from('not a package'))).toThrow(
      /Not a package/,
    );
    const corrupt = packageBytes();
    corrupt[corrupt.length - 1] ^= 1;
    expect(() => checkPackage(corrupt)).toThrow(/corrupt/);
  });
});

describe('UF2', () => {
  it('writes whole pages from the address up, with the RP2040 family', () => {
    const file = uf2([{address: 0x10100000, bytes: Buffer.alloc(300, 0xcd)}]);
    expect(file.length).toBe(1024);
    expect(file.readUInt32LE(0)).toBe(0x0a324655);
    expect(file.readUInt32LE(4)).toBe(0x9e5d5157);
    expect(file.readUInt32LE(12)).toBe(0x10100000);
    expect(file.readUInt32LE(16)).toBe(256);
    expect(file.readUInt32LE(24)).toBe(2);
    expect(file.readUInt32LE(28)).toBe(0xe48bff56);
    expect(file.readUInt32LE(508)).toBe(0x0ab16f30);
    expect(file.readUInt32LE(512 + 12)).toBe(0x10100100);
    expect(file.readUInt32LE(512 + 20)).toBe(1);
    expect(file[512 + 32 + 43]).toBe(0xcd);
    expect(file[512 + 32 + 44]).toBe(ERASED_BYTE); // the rest of the last page stays erased
  });
});

describe('the UF2 of a slot', () => {
  it('holds the header last, at the start of the slot', () => {
    const packed = packSlotToTemp();
    const blocks = packed.length / 512;
    expect(packed.readUInt32LE(12)).toBe(0x10100000 + SLOT_HEADER_BYTES);
    const last = (blocks - 1) * 512;
    expect(packed.readUInt32LE(last + 12)).toBe(0x10100000);
    expect(packed.readUInt32LE(last + 20)).toBe(blocks - 1);
    expect(
      readSlotSequence(packed.subarray(last + 32, last + 288), 0x80000),
    ).toBe(1);
    // The rest of the header sector is erased by a block of its own, before the header's.
    const addresses = Array.from({length: blocks}, (_, block) =>
      packed.readUInt32LE(block * 512 + 12),
    );
    for (let at = 0x100; at < SLOT_HEADER_BYTES; at += 0x100) {
      expect(addresses.indexOf(0x10100000 + at)).toBeGreaterThan(0);
      expect(addresses.indexOf(0x10100000 + at)).toBeLessThan(blocks - 1);
    }
  });
});

describe('the partition table', () => {
  it('finds the slots', () => {
    const table = partitionTable([
      ['nvs', 0x9000, 0x6000],
      ['erb_b', 0x2c0000, 0x140000],
      ['erb_a', 0x180000, 0x140000],
    ]);
    expect(slotsFromPartitionTable(table)).toEqual([
      {address: 0x180000, bytes: 0x140000},
      {address: 0x2c0000, bytes: 0x140000},
    ]);
  });

  it('says when the firmware on the board has none', () => {
    expect(
      slotsFromPartitionTable(partitionTable([['config', 0x310000, 0x200000]])),
    ).toBeNull();
  });
});

describe('flashing', () => {
  const espSlots = [
    ['erb_a', 0x180000, 0x140000],
    ['erb_b', 0x2c0000, 0x140000],
  ];

  it('writes the first package to the first slot', () => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      port: '/dev/cu.test',
      run: board.run,
    });
    expect(written).toEqual({
      address: 0x180000,
      sequence: 1,
      slot: 'a',
      lastGood: null,
    });
    expect(board.writes).toHaveLength(2);
    expect(board.writes[0].address).toBe(0x180000 + SLOT_HEADER_BYTES);
    expect(board.writes[0].image).toEqual(packageBytes());
    expect(board.writes[1].address).toBe(0x180000);
    expect(readSlotSequence(board.writes[1].image, 0x140000)).toBe(1);
    // The whole header sector, erased past the header, so no rejection record is left behind.
    expect(board.writes[1].image).toHaveLength(SLOT_HEADER_BYTES);
    expect(
      board.writes[1].image.subarray(0x100).every(byte => byte === 0xff),
    ).toBe(true);
    expect(board.calls[0]).toEqual(
      expect.arrayContaining(['--chip', 'esp32', '--port', '/dev/cu.test']),
    );
  });

  it.each([
    ['esp32-p4', true],
    ['esp32-s3', false],
  ])('ends every command on the %s with a watchdog reset: %s', (name, does) => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS[name],
      port: '/dev/cu.test',
      run: board.run,
    });
    expect(board.writes).toHaveLength(2);
    for (const call of board.calls) {
      const after = call.indexOf('--after');
      expect(after >= 0 && call[after + 1] === 'watchdog-reset').toBe(does);
    }
  });

  it('never leaves the newest sequence on a partial package', () => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    const run = (command, args, inherit) => {
      if (args.includes('write_flash') && board.writes.length === 1) {
        return {status: 1, stderr: 'the cable came out', stdout: ''};
      }
      return board.run(command, args, inherit);
    };
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-2432s028r'],
        run,
      }),
    ).toThrow(/the cable came out/);
    // The package landed and the header didn't, so the slot still reads as it did.
    expect(board.writes).toHaveLength(1);
    expect(board.writes[0].address).toBe(0x180000 + SLOT_HEADER_BYTES);
  });

  it('leaves the last good package alone', () => {
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      ...installed(0x180000, 9),
      ...installed(0x2c0000, 8),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
    });
    expect(written).toEqual({
      address: 0x2c0000,
      sequence: 10,
      slot: 'b',
      lastGood: 'a',
    });
  });

  it('says why the package it writes over did not load', () => {
    const logged = [];
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      ...installed(0x180000, 9),
      0x2c0000: rejectedPages('stale node handle in function 1 at 7'),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written).toEqual({
      address: 0x2c0000,
      sequence: 10,
      slot: 'b',
      lastGood: 'a',
    });
    expect(logged).toContain(
      "The package last written to slot b didn't load: stale node handle in function 1 at 7",
    );
  });

  it('says why when the header of the package it writes over would not clear', () => {
    const logged = [];
    const kept = rejectedPages('the app stopped: boom');
    slotHeader(packageBytes().length, 8).copy(kept);
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      ...installed(0x180000, 9),
      0x2c0000: kept,
      [0x2c0000 + SLOT_HEADER_BYTES]: packageBytes(),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written.slot).toBe('b');
    expect(logged).toContain(
      "The package last written to slot b didn't load: the app stopped: boom",
    );
  });

  it('writes over a newest slot left with part of a package', () => {
    const truncated = packageBytes().subarray(0, 40);
    const logged = [];
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      ...installed(0x180000, 8),
      0x2c0000: slotHeader(packageBytes().length, 9),
      [0x2c0000 + SLOT_HEADER_BYTES]: truncated,
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written).toEqual({
      address: 0x2c0000,
      sequence: 10,
      slot: 'b',
      lastGood: 'a',
    });
    expect(board.writes.map(write => write.address)).not.toContain(0x180000);
    expect(logged[0]).toMatch(/Slot b holds a partial package/);
  });

  it('writes over a newest code-only save, keeping the assets it runs on', () => {
    const codeOnly = Buffer.from(
      emitPackageContainer({
        program: Buffer.alloc(32, 0x5a),
        assetsReference: {crc: 0x12345678, bytes: 4096},
      }).bytes,
    );
    const logged = [];
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      ...installed(0x180000, 8),
      0x2c0000: slotHeader(codeOnly.length, 9),
      [0x2c0000 + SLOT_HEADER_BYTES]: codeOnly,
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written).toEqual({
      address: 0x2c0000,
      sequence: 10,
      slot: 'b',
      lastGood: 'a',
    });
    expect(board.writes.map(write => write.address)).not.toContain(0x180000);
    expect(logged[0]).toMatch(
      /Slot b holds a code-only save that runs on the other slot/,
    );
  });

  it('does the same for a Flow A code-only save', () => {
    const qjsTag = 'v0.15.0';
    const wholeApp = Buffer.from(
      emitContainer({
        bytecode: Buffer.alloc(8),
        vendorBytecode: Buffer.alloc(8),
        assetPack: Buffer.alloc(16, 1),
        qjsTag,
      }),
    );
    const codeOnly = Buffer.from(
      emitContainer({
        bytecode: Buffer.alloc(8),
        assetsReference: {crc: 0x12345678, bytes: 16},
        qjsTag,
      }),
    );
    const s3Slots = [
      ['erb_a', 0x310000, 0x500000],
      ['erb_b', 0x810000, 0x500000],
    ];
    const board = fakeBoard({
      0x8000: partitionTable(s3Slots),
      0x310000: slotHeader(codeOnly.length, 5),
      [0x310000 + SLOT_HEADER_BYTES]: codeOnly,
      0x810000: slotHeader(wholeApp.length, 4),
      [0x810000 + SLOT_HEADER_BYTES]: wholeApp,
    });
    const written = flashSlot({
      packageBytes: wholeApp,
      board: BOARDS['esp32-s3'],
      run: board.run,
    });
    expect(written).toEqual({
      address: 0x310000,
      sequence: 6,
      slot: 'a',
      lastGood: 'b',
    });
  });

  it('and for a Flow A code-only save of an app with no assets', () => {
    const qjsTag = 'v0.15.0';
    const wholeApp = Buffer.from(
      emitContainer({
        bytecode: Buffer.alloc(8),
        vendorBytecode: Buffer.alloc(8),
        qjsTag,
      }),
    );
    const codeOnly = Buffer.from(
      emitContainer({bytecode: Buffer.alloc(8, 1), qjsTag}),
    );
    const logged = [];
    const board = fakeBoard({
      0x8000: partitionTable([
        ['erb_a', 0x310000, 0x500000],
        ['erb_b', 0x810000, 0x500000],
      ]),
      0x310000: slotHeader(wholeApp.length, 4),
      [0x310000 + SLOT_HEADER_BYTES]: wholeApp,
      0x810000: slotHeader(codeOnly.length, 5),
      [0x810000 + SLOT_HEADER_BYTES]: codeOnly,
    });
    const written = flashSlot({
      packageBytes: wholeApp,
      board: BOARDS['esp32-s3'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written).toEqual({
      address: 0x810000,
      sequence: 6,
      slot: 'b',
      lastGood: 'a',
    });
    expect(logged[0]).toMatch(/Slot b holds a code-only save/);
  });

  it("writes over the other flow's newest package, keeping this flow's app", () => {
    const qjsTag = 'v0.15.0';
    const flowA = Buffer.from(
      emitContainer({
        bytecode: Buffer.alloc(8),
        vendorBytecode: Buffer.alloc(8),
        qjsTag,
      }),
    );
    const logged = [];
    const board = fakeBoard({
      0x8000: partitionTable([
        ['erb_a', 0x310000, 0x500000],
        ['erb_b', 0x810000, 0x500000],
      ]),
      0x310000: slotHeader(flowA.length, 4),
      [0x310000 + SLOT_HEADER_BYTES]: flowA,
      0x810000: slotHeader(packageBytes().length, 5),
      [0x810000 + SLOT_HEADER_BYTES]: packageBytes(),
    });
    const written = flashSlot({
      packageBytes: flowA,
      board: BOARDS['esp32-s3'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written).toEqual({
      address: 0x810000,
      sequence: 6,
      slot: 'b',
      lastGood: 'a',
    });
    expect(logged[0]).toMatch(/Slot b holds the other flow's package/);
  });

  it("names no last good package when both slots hold the other flow's", () => {
    const flowA = Buffer.from(
      emitContainer({
        bytecode: Buffer.alloc(8),
        vendorBytecode: Buffer.alloc(8),
        qjsTag: 'v0.15.0',
      }),
    );
    const board = fakeBoard({
      0x8000: partitionTable([
        ['erb_a', 0x310000, 0x500000],
        ['erb_b', 0x810000, 0x500000],
      ]),
      0x310000: slotHeader(flowA.length, 4),
      [0x310000 + SLOT_HEADER_BYTES]: flowA,
      0x810000: slotHeader(flowA.length, 5),
      [0x810000 + SLOT_HEADER_BYTES]: flowA,
    });
    expect(
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: board.run,
      }),
    ).toEqual({address: 0x810000, sequence: 6, slot: 'b', lastGood: null});
  });

  it('writes over a newest app that failed to start in a hot reload', () => {
    const failedPages = rejectedPages('app load failed');
    slotHeader(packageBytes().length, 9).copy(failedPages);
    const logged = [];
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      ...installed(0x180000, 8),
      0x2c0000: failedPages,
      [0x2c0000 + SLOT_HEADER_BYTES]: packageBytes(),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
      log: line => logged.push(line),
    });
    expect(written).toEqual({
      address: 0x2c0000,
      sequence: 10,
      slot: 'b',
      lastGood: 'a',
    });
    expect(logged[0]).toMatch(/Slot b holds an app that failed to start/);
  });

  it('writes over it with no last good package to name, when the other slot is empty', () => {
    const board = fakeBoard({
      0x8000: partitionTable(espSlots),
      0x180000: slotHeader(packageBytes().length, 4),
      [0x180000 + SLOT_HEADER_BYTES]: Buffer.alloc(64, ERASED_BYTE),
    });
    expect(
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-2432s028r'],
        run: board.run,
      }),
    ).toEqual({address: 0x180000, sequence: 5, slot: 'a', lastGood: null});
  });

  it("uses the board's own partition table over the example's", () => {
    const board = fakeBoard({
      0x8000: partitionTable([
        ['erb_a', 0x200000, 0x100000],
        ['erb_b', 0x300000, 0x100000],
      ]),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: board.run,
    });
    expect(written.address).toBe(0x200000);
  });

  it('refuses a board with no slots, and a package too big for one', () => {
    const noSlots = fakeBoard({
      0x8000: partitionTable([['config', 0x310000, 0x200000]]),
    });
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: noSlots.run,
      }),
    ).toThrow(/Flash a firmware that has them first/);
    expect(noSlots.writes).toHaveLength(0);

    const small = fakeBoard({
      0x8000: partitionTable([
        ['erb_a', 0x200000, 0x2000],
        ['erb_b', 0x300000, 0x2000],
      ]),
    });
    const bigPackage = Buffer.from(
      emitPackageContainer({program: Buffer.alloc(0x2000, 0x5a)}).bytes,
    );
    expect(() =>
      flashSlot({
        packageBytes: bigPackage,
        board: BOARDS['esp32-s3'],
        run: small.run,
      }),
    ).toThrow(/slots hold 8192 B/);
    expect(small.writes).toHaveLength(0);
  });

  it('flashes an RP2040 through picotool, and reboots it', () => {
    const board = fakeBoard({
      ...installed(0x10100000, 3),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['rp2040-touch-lcd-1.69'],
      run: board.run,
    });
    expect(written).toEqual({
      address: 0x10180000,
      sequence: 4,
      slot: 'b',
      lastGood: 'a',
    });
    // Into BOOTSEL once, then every command without -f, and out once.
    expect(board.calls[0]).toEqual(['picotool', 'reboot', '-u', '-f']);
    expect(board.calls[1]).toEqual(['picotool', 'info']);
    expect(board.calls[2].slice(0, 4)).toEqual([
      'picotool',
      'save',
      '-r',
      '0x10100000',
    ]);
    expect(board.calls.slice(1).some(call => call.includes('-f'))).toBe(false);
    // Memory addresses, as picotool's load -o takes them: the package, then the header.
    expect(board.writes.map(write => write.address)).toEqual([
      0x10180000 + SLOT_HEADER_BYTES,
      0x10180000,
    ]);
    expect(board.calls.at(-1)).toEqual(['picotool', 'reboot']);
  });

  it('waits for an RP2040 to come back in BOOTSEL', () => {
    const board = fakeBoard({});
    let notReady = 2;
    const run = (command, args, inherit) => {
      if (args[0] === 'info' && notReady-- > 0) {
        return {status: 249, stderr: 'No accessible devices', stdout: ''};
      }
      return board.run(command, args, inherit);
    };
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['rp2040-touch-lcd-1.69'],
      run,
      sleep: () => {},
    });
    expect(written.slot).toBe('a');
    expect(notReady).toBe(-1);
  });

  it('carries on when picotool hangs after a reboot that worked', () => {
    const board = fakeBoard({});
    const timeouts = [];
    const run = (command, args, inherit, timeoutMs) => {
      if (args[0] === 'reboot') {
        timeouts.push(timeoutMs);
        board.calls.push([command, ...args]);
        return {status: null, error: {code: 'ETIMEDOUT'}};
      }
      return board.run(command, args, inherit);
    };
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['rp2040-touch-lcd-1.69'],
      run,
    });
    expect(written.slot).toBe('a');
    expect(board.writes).toHaveLength(2);
    expect(timeouts).toEqual([10000, 10000]);
  });

  it('reports a board that never comes back in BOOTSEL', () => {
    const run = (command, args) =>
      args[0] === 'info'
        ? {status: 249, stderr: 'No accessible devices', stdout: ''}
        : {status: 0, stderr: '', stdout: ''};
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['rp2040-touch-lcd-1.69'],
        run,
        sleep: () => {},
      }),
    ).toThrow(/No accessible devices/);
  });

  it('brings an RP2040 back out of BOOTSEL when a step fails', () => {
    const board = fakeBoard({});
    let reboots = 0;
    const run = (command, args, inherit) => {
      if (args[0] === 'load') {
        return {status: 1, stderr: 'the cable came out', stdout: ''};
      }
      if (args.join(' ') === 'reboot') {
        reboots++;
        return {status: 1, stderr: 'no device', stdout: ''};
      }
      return board.run(command, args, inherit);
    };
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['rp2040-touch-lcd-1.69'],
        run,
      }),
    ).toThrow(/the cable came out/);
    expect(reboots).toBe(1);
  });

  it('says how to get a tool that is missing, and shows a failing one', () => {
    const missing = () => ({error: {code: 'ENOENT'}});
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: missing,
      }),
    ).toThrow(/esptool wasn't found.*export\.sh/);
    const failing = () => ({status: 2, stderr: 'no serial port', stdout: ''});
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: failing,
        sleep: () => {},
      }),
    ).toThrow(/no serial port/);
  });

  it('tries again when the board is still coming back from a reset', () => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    let calls = 0;
    const waits = [];
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-2432s028r'],
      run: (...args) =>
        ++calls === 1
          ? {status: 2, stderr: 'no serial port', stdout: ''}
          : board.run(...args),
      sleep: ms => waits.push(ms),
    });
    expect(written.slot).toBe('a');
    expect(waits).toHaveLength(1);
  });

  it('tries again after each reset, as a native USB port on Windows needs', () => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    // Each command after one that worked finds the port gone once.
    let reset = false;
    let ran = 0;
    const waits = [];
    const written = flashSlot({
      packageBytes: packageBytes(),
      board: BOARDS['esp32-s3'],
      run: (...args) => {
        if (reset) {
          reset = false;
          return {status: 2, stderr: 'ClearCommError failed', stdout: ''};
        }
        reset = true;
        ran++;
        return board.run(...args);
      },
      sleep: ms => waits.push(ms),
    });
    expect(written.slot).toBe('a');
    expect(waits).toHaveLength(ran - 1);
  });

  it('does not write again after a failure that is not a missing board', () => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    let writes = 0;
    const waits = [];
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: (command, args, ...rest) => {
          if (args.includes('write_flash')) {
            writes++;
            // esptool 4 prints its errors on stdout.
            return {
              status: 2,
              stderr: '',
              stdout:
                'Writing at 0x00711000... (50 %)\nA fatal error occurred: Failed to write compressed data to flash after seq 3\n',
            };
          }
          return board.run(command, args, ...rest);
        },
        sleep: ms => waits.push(ms),
      }),
    ).toThrow(/Failed to write compressed data/);
    expect(writes).toBe(1);
    expect(waits).toHaveLength(0);
  });

  it('does not write again when the link drops after esptool had the board', () => {
    const board = fakeBoard({0x8000: partitionTable(espSlots)});
    let writes = 0;
    const waits = [];
    expect(() =>
      flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: (command, args, ...rest) => {
          if (args.includes('write_flash')) {
            writes++;
            return {
              status: 1,
              stdout:
                'Connecting...\nConnected to ESP32-S3 on COM5:\nUploading stub flasher...\nWriting at 0x00711000 [====>   ] 20.0%\n',
              stderr:
                "A serial exception error occurred: ClearCommError failed (PermissionError(13, 'The device does not recognize the command.', None, 22))\n",
            };
          }
          return board.run(command, args, ...rest);
        },
        sleep: ms => waits.push(ms),
      }),
    ).toThrow(/serial exception/);
    expect(writes).toBe(1);
    expect(waits).toHaveLength(0);
  });

  it('tries a write again when esptool found no board, on stdout or stderr', () => {
    for (const where of ['stdout', 'stderr']) {
      const board = fakeBoard({0x8000: partitionTable(espSlots)});
      let failed = false;
      const waits = [];
      const written = flashSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        run: (command, args, ...rest) => {
          if (args.includes('write_flash') && !failed) {
            failed = true;
            return {
              status: 2,
              stdout: '',
              stderr: '',
              [where]:
                'A fatal error occurred: Could not connect to an Espressif device on any of the 1 available serial ports.\n',
            };
          }
          return board.run(command, args, ...rest);
        },
        sleep: ms => waits.push(ms),
      });
      expect(written.slot).toBe('a');
      expect(waits).toHaveLength(1);
    }
  });
});

describe('packing', () => {
  const inDir = run => {
    const outputDirectory = mkdtempSync(join(tmpdir(), 'er-pack-'));
    try {
      run(outputDirectory);
    } finally {
      rmSync(outputDirectory, {recursive: true, force: true});
    }
  };

  it('writes an ESP32 slot image as a raw file', () =>
    inDir(outputDirectory => {
      const packed = packSlot({
        packageBytes: packageBytes(),
        board: BOARDS['esp32-s3'],
        boardName: 'esp32-s3',
        slotName: 'b',
        sequence: 3,
        outDir: outputDirectory,
      });
      expect(packed.address).toBe(0x988000);
      expect(packed.file.endsWith('app.slot-b.bin')).toBe(true);
      expect(readSlotSequence(readFileSync(packed.file), 0x678000)).toBe(3);
    }));

  it('writes an RP2040 slot image as a UF2, at the slot', () =>
    inDir(outputDirectory => {
      const packed = packSlot({
        packageBytes: packageBytes(),
        board: BOARDS['rp2040-touch-lcd-1.69'],
        boardName: 'rp2040-touch-lcd-1.69',
        outDir: outputDirectory,
      });
      expect(packed.file.endsWith('app.slot-a.uf2')).toBe(true);
      expect(readFileSync(packed.file).readUInt32LE(12)).toBe(
        0x10100000 + SLOT_HEADER_BYTES,
      );
    }));

  it('takes every sequence the header can hold, and no other', () =>
    inDir(outputDirectory => {
      const pack = sequence =>
        packSlot({
          packageBytes: packageBytes(),
          board: BOARDS['esp32-s3'],
          boardName: 'esp32-s3',
          sequence,
          outDir: outputDirectory,
        });
      for (const sequence of [0, 0xffffffff]) {
        const packed = pack(sequence);
        expect(packed.sequence).toBe(sequence);
        expect(readSlotSequence(readFileSync(packed.file), 0x200000)).toBe(
          sequence,
        );
      }
      for (const sequence of [-1, 1.5, 0x100000000, NaN]) {
        expect(() => pack(sequence)).toThrow(/--sequence takes a whole number/);
      }
    }));

  it('refuses a slot that does not exist and a package that does not fit', () =>
    inDir(outputDirectory => {
      const board = BOARDS['esp32-s3'];
      expect(() =>
        packSlot({
          packageBytes: packageBytes(),
          board,
          slotName: 'c',
          outDir: outputDirectory,
        }),
      ).toThrow(/--slot takes a or b/);
      const tiny = {
        ...board,
        slots: [
          {address: 0, bytes: 16},
          {address: 16, bytes: 16},
        ],
      };
      expect(() =>
        packSlot({
          packageBytes: packageBytes(),
          board: tiny,
          boardName: 'tiny',
          outDir: outputDirectory,
        }),
      ).toThrow(/tiny's slots hold 16 B/);
    }));
});

describe('boards', () => {
  it('names the boards there are when one is wrong', () => {
    expect(() => boardByName('nope')).toThrow(/Unknown board "nope".*esp32-s3/);
    expect(() => boardByName(undefined)).toThrow(/No board given/);
  });

  it.each([
    ['esp32-2432s028r', 'esp32/esp32-2432s028r/partitions.csv'],
    ['esp32-s3', 'esp32/esp32-s3a/partitions.csv'],
    ['esp32-s3', 'esp32/esp32-s3b/partitions.csv'],
    ['esp32-p4', 'esp32/esp32-p4/partitions.csv'],
  ])('%s matches %s', (name, csvPath) => {
    const lines = readFileSync(resolve(examples, csvPath), 'utf8').split('\n');
    const slot = label => {
      const [, , , address, bytes] = lines
        .find(line => line.startsWith(label + ','))
        .split(',')
        .map(field => field.trim());
      return {address: Number(address), bytes: Number(bytes)};
    };
    expect(BOARDS[name].slots).toEqual([slot('erb_a'), slot('erb_b')]);
  });

  it('rp2040-touch-lcd-1.69 matches its CMakeLists.txt', () => {
    const cmake = readFileSync(
      resolve(examples, 'rp2040/rp2040-touch-lcd-1.69/CMakeLists.txt'),
      'utf8',
    );
    const value = name =>
      Number(cmake.match(new RegExp(`set\\(${name} (0x[0-9a-f]+)\\)`))[1]);
    const XIP_BASE = 0x10000000;
    expect(BOARDS['rp2040-touch-lcd-1.69'].slots).toEqual([
      {
        address: XIP_BASE + value('ER_PACKAGE_SLOT_A_OFFSET'),
        bytes: value('ER_PACKAGE_SLOT_BYTES'),
      },
      {
        address: XIP_BASE + value('ER_PACKAGE_SLOT_B_OFFSET'),
        bytes: value('ER_PACKAGE_SLOT_BYTES'),
      },
    ]);
  });
});

const PARTITIONS_CSV = `# Name,   Type, SubType, Offset,   Size, Flags
nvs,      data, nvs,     0x9000,   0x6000,
factory,  app,  factory, 0x10000,  2M,     # the firmware
erb_a,    data, 0x41,    0x210000, 512K,
erb_b,    data, 0x41,    0x290000, 0x80000,
`;
const CSV_SLOTS = [
  {address: 0x210000, bytes: 0x80000},
  {address: 0x290000, bytes: 0x80000},
];
const PICO_SLOTS = [
  {address: 0x10200000, bytes: 0x40000},
  {address: 0x10240000, bytes: 0x40000},
];

/** Runs @p body in a project folder holding the given files. */
async function inProject(files, body) {
  const project = mkdtempSync(join(tmpdir(), 'er-boards-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(project, name), text);
    }
    return await body(project);
  } finally {
    rmSync(project, {recursive: true, force: true});
  }
}

describe('a partitions.csv', () => {
  it('gives the slots, past comments and size suffixes', () => {
    expect(slotsFromPartitionsCsv(PARTITIONS_CSV, 'partitions.csv')).toEqual(
      CSV_SLOTS,
    );
  });

  it('refuses a table without both slots, or a slot with no offset', () => {
    expect(() =>
      slotsFromPartitionsCsv('erb_a, data, 0x41, 0x210000, 512K,', 'p.csv'),
    ).toThrow(/p\.csv has no erb_b partition/);
    expect(() =>
      slotsFromPartitionsCsv(
        'erb_a, data, 0x41, , 512K,\nerb_b, data, 0x41, , 512K,',
        'p.csv',
      ),
    ).toThrow(/erb_a has no offset/);
    expect(() =>
      slotsFromPartitionsCsv(
        'erb_a, data, 0x41, here, 512K,\nerb_b, data, 0x41, 0x0, 1M,',
        'p.csv',
      ),
    ).toThrow(/aren't numbers/);
  });
});

describe('a board described by options', () => {
  it('flashes an ESP32 from its chip alone, reading the slots from the board', async () => {
    const {board, name} = await resolveBoard({chip: 'esp32c6'}, tmpdir());
    expect(name).toBe('esp32c6');
    expect(board).toEqual({tool: 'esptool', chip: 'esp32c6'});
    const fake = fakeBoard({
      0x8000: partitionTable([
        ['erb_a', 0x210000, 0x80000],
        ['erb_b', 0x290000, 0x80000],
      ]),
    });
    const written = flashSlot({
      packageBytes: packageBytes(),
      board,
      run: fake.run,
    });
    expect(written).toEqual({
      address: 0x210000,
      sequence: 1,
      slot: 'a',
      lastGood: null,
    });
    expect(fake.calls[0].slice(0, 3)).toEqual(['esptool', '--chip', 'esp32c6']);
  });

  it('refuses slots on the board that overlap or miss a sector', async () => {
    const {board} = await resolveBoard({chip: 'esp32c6'}, tmpdir());
    const flashWith = entries => {
      const fake = fakeBoard({0x8000: partitionTable(entries)});
      expect(() =>
        flashSlot({packageBytes: packageBytes(), board, run: fake.run}),
      ).toThrow(/The board's partition table: /);
      expect(fake.writes).toHaveLength(0);
    };
    flashWith([
      ['erb_a', 0x210000, 0x80000],
      ['erb_b', 0x250000, 0x80000],
    ]);
    flashWith([
      ['erb_a', 0x210100, 0x80000],
      ['erb_b', 0x290000, 0x80000],
    ]);
  });

  it('packs an ESP32 from its partitions.csv', () =>
    inProject({'partitions.csv': PARTITIONS_CSV}, async project => {
      const {board, name} = await resolveBoard(
        {chip: 'esp32s3', partitions: 'partitions.csv', flowA: true},
        project,
      );
      expect(board).toEqual({
        tool: 'esptool',
        chip: 'esp32s3',
        slots: CSV_SLOTS,
        flowA: true,
      });
      const packed = packSlot({
        packageBytes: packageBytes(),
        board,
        boardName: name,
        slotName: 'b',
        outDir: project,
      });
      expect(packed.address).toBe(0x290000);
      expect(readFileSync(packed.file)).toEqual(slotImage(packageBytes(), 1));
    }));

  it('says what pack is missing when an ESP32 has no slots', async () => {
    const {board, name} = await resolveBoard({chip: 'esp32'}, tmpdir());
    expect(() =>
      packSlot({
        packageBytes: packageBytes(),
        board,
        boardName: name,
        outDir: tmpdir(),
      }),
    ).toThrow(/no board to read esp32's slots from.*--partitions/);
  });

  it('flashes and packs an RP2040 from its slot options', () =>
    inProject({}, async project => {
      const {board, name} = await resolveBoard(
        {
          chip: 'rp2040',
          slotA: '0x10200000',
          slotB: '0x10240000',
          slotBytes: '256K',
        },
        project,
      );
      expect(board).toEqual({tool: 'picotool', slots: PICO_SLOTS});
      const fake = fakeBoard({});
      const written = flashSlot({
        packageBytes: packageBytes(),
        board,
        run: fake.run,
      });
      expect(written.address).toBe(0x10200000);
      const packed = packSlot({
        packageBytes: packageBytes(),
        board,
        boardName: name,
        outDir: project,
      });
      expect(packed.file).toMatch(/app\.slot-a\.uf2$/);
      expect(packed.address).toBe(0x10200000);
    }));

  it('resets an ESP32-P4 through its watchdog', async () => {
    const {board} = await resolveBoard({chip: 'esp32p4'}, tmpdir());
    expect(board).toEqual({
      tool: 'esptool',
      chip: 'esp32p4',
      resetAfter: 'watchdog-reset',
    });
  });

  it.each([
    [{board: 'esp32-s3', chip: 'esp32s3'}, /--board names a board, and --chip/],
    [{partitions: 'partitions.csv'}, /--partitions.*add --chip/],
    [{flowA: true}, /--flow-a.*add --chip/],
    [{}, /No board given.*esp32-s3.*--chip/],
    [{chip: 'stm32h7'}, /no tool here flashes the chip "stm32h7"/],
    [{chip: 'rp2040'}, /an RP2040 has no partition table/],
    [
      {chip: 'esp32', partitions: 'p.csv', slotA: '0x1000'},
      /--partitions, or --slot-a/,
    ],
    [{chip: 'esp32', slotA: '0x10000'}, /go together/],
    [
      {chip: 'esp32', slotA: '0x10000', slotB: '0x20000', slotBytes: 'lots'},
      /multiple of 4096/,
    ],
    [
      {chip: 'esp32', slotA: '0x10100', slotB: '0x20000', slotBytes: '0x10000'},
      /address is a multiple of 4096/,
    ],
    [
      {chip: 'esp32', slotA: '0x10000', slotB: '0x20000', slotBytes: '4096'},
      /more than its 4096 B header/,
    ],
    [
      {chip: 'esp32', slotA: '0x10000', slotB: '0x18000', slotBytes: '0x10000'},
      /slots a and b overlap/,
    ],
    [
      {chip: 'rp2040', slotA: '0x100000', slotB: '0x180000', slotBytes: '512K'},
      /memory addresses, from 0x10000000.*0x100000/,
    ],
    [{chip: 'esp32', partitions: 'missing.csv'}, /no partitions file at/],
  ])('refuses %j', async (options, message) => {
    await expect(resolveBoard(options, tmpdir())).rejects.toThrow(message);
  });
});

describe('a board the project declares', () => {
  const CONFIG = `export default {
  'my-panel': {chip: 'esp32s3', partitions: 'partitions.csv', flowA: true},
  'my-bare-esp': {chip: 'esp32c3', resetAfter: 'no-reset'},
  'my-pico': {
    chip: 'rp2040',
    slots: [
      {address: 0x10200000, bytes: 0x40000},
      {address: 0x10240000, bytes: 0x40000},
    ],
  },
};
`;
  const files = {'boards.config.js': CONFIG, 'partitions.csv': PARTITIONS_CSV};

  it('is found by --board, and flashes and packs', () =>
    inProject(files, async project => {
      const {board, name} = await resolveBoard({board: 'my-panel'}, project);
      expect(name).toBe('my-panel');
      expect(board).toEqual({
        tool: 'esptool',
        chip: 'esp32s3',
        slots: CSV_SLOTS,
        flowA: true,
      });
      const fake = fakeBoard({
        0x8000: partitionTable([
          ['erb_a', 0x210000, 0x80000],
          ['erb_b', 0x290000, 0x80000],
        ]),
      });
      const written = flashSlot({
        packageBytes: packageBytes(),
        board,
        run: fake.run,
      });
      expect(written.address).toBe(0x210000);
      const packed = packSlot({
        packageBytes: packageBytes(),
        board,
        boardName: name,
        outDir: project,
      });
      expect(packed.address).toBe(0x210000);

      const pico = await resolveBoard({board: 'my-pico'}, project);
      expect(pico.board).toEqual({tool: 'picotool', slots: PICO_SLOTS});
      expect(
        packSlot({
          packageBytes: packageBytes(),
          board: pico.board,
          boardName: pico.name,
          outDir: project,
        }).address,
      ).toBe(0x10200000);

      const bare = await resolveBoard({board: 'my-bare-esp'}, project);
      expect(bare.board).toEqual({
        tool: 'esptool',
        chip: 'esp32c3',
        resetAfter: 'no-reset',
      });
    }));

  it('sits next to the built-in boards', () =>
    inProject(files, async project => {
      const builtIn = await resolveBoard({board: 'esp32-s3'}, project);
      expect(builtIn.board).toBe(BOARDS['esp32-s3']);
      await expect(resolveBoard({board: 'nope'}, project)).rejects.toThrow(
        /Unknown board "nope".*esp32-s3.*my-panel, my-bare-esp, my-pico/,
      );
    }));

  it.each([
    [[], /export the boards by name/],
    [{'esp32-s3': {chip: 'esp32s3'}}, /esp32-s3: a built-in board has this/],
    [{mine: 'esp32s3'}, /mine: a board is an object/],
    [{mine: {}}, /mine: name its chip/],
    [{mine: {chip: 'esp32', tool: 'esptool'}}, /no "tool" in a board/],
    [
      {mine: {chip: 'esp32', partitions: 'p.csv', slots: CSV_SLOTS}},
      /slots or partitions, not both/,
    ],
    [{mine: {chip: 'esp32', slots: [CSV_SLOTS[0]]}}, /two slots, a and b/],
    [{mine: {chip: 'rp2040'}}, /mine: an RP2040 has no partition table/],
    [{mine: {chip: 'avr'}}, /mine: no tool here flashes the chip "avr"/],
  ])('refuses %j', (config, message) => {
    expect(() => {
      const declared = projectBoardConfigs(config);
      projectBoard('mine', declared.mine, tmpdir());
    }).toThrow(message);
  });

  it('leaves a partitions file alone until a pack of its board needs it', () =>
    inProject(
      {
        'boards.config.js': `export default {
  'no-file': {chip: 'esp32s3', partitions: 'missing.csv'},
  'other': {chip: 'esp32c3'},
};
`,
      },
      async project => {
        const flashed = await resolveBoard({board: 'no-file'}, project, false);
        expect(flashed.board).toEqual({tool: 'esptool', chip: 'esp32s3'});
        const other = await resolveBoard({board: 'other'}, project);
        expect(other.board).toEqual({tool: 'esptool', chip: 'esp32c3'});
        await expect(resolveBoard({board: 'no-file'}, project)).rejects.toThrow(
          /no-file: no partitions file at/,
        );
      },
    ));

  it('loads a CommonJS config', () =>
    inProject(
      {
        'package.json': '{"type": "commonjs"}',
        'boards.config.js': `module.exports = {mine: {chip: 'esp32c3'}};\n`,
      },
      async project => {
        const {board} = await resolveBoard({board: 'mine'}, project);
        expect(board).toEqual({tool: 'esptool', chip: 'esp32c3'});
      },
    ));
});

describe('the stamp of a flash', () => {
  it('is the same for the same package on the same board', () => {
    expect(flashStamp('esp32-s3', packageBytes())).toBe(
      flashStamp('esp32-s3', packageBytes()),
    );
  });

  it('differs for another board, port or package', () => {
    const other = Buffer.from(
      emitPackageContainer({program: Buffer.alloc(32, 0x5b)}).bytes,
    );
    const stamp = flashStamp('esp32-s3', packageBytes());
    expect(flashStamp('esp32-2432s028r', packageBytes())).not.toBe(stamp);
    expect(flashStamp('esp32-s3', other)).not.toBe(stamp);
    expect(flashStamp('esp32-s3', packageBytes(), '/dev/cu.test')).not.toBe(
      stamp,
    );
  });

  it('refuses bytes that are not a package', () => {
    expect(() => flashStamp('esp32-s3', Buffer.from('nothing'))).toThrow(
      'Not a package',
    );
  });
});
