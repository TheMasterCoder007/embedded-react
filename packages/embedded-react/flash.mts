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

// flash — writes a Flow B package, or on a board that runs Flow A a Flow A container, into one of its two package
// slots.
//
// A slot holds a header in an erase sector of its own, then the package. The firmware
// (runtime/erb_package_slots.c) runs the valid slot with the newest sequence and falls back to the other, so a
// new package always goes in the slot that isn't the newest, with the next sequence. `flash` reads the board's
// headers and writes the package, then the header, so its own write cut short never leaves the newest sequence on
// a partial package. `pack` writes the image to a file instead, for a factory line or a drag-and-drop UF2, which
// can't promise that order, so `flash` also checks the newest slot's package before it writes over the other.

import {spawnSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  SECTION_ASSETS_REFERENCE,
  SECTION_VENDOR_BYTECODE,
  crc32,
} from './assets/emit-container.mts';

export const SLOT_HEADER_BYTES = 4096; // bytes before the package: one erase sector
const SLOT_HEADER_PAGE_BYTES = 256; // the part of it that is written
// Why boot gave up on a slot's package, in its header sector's second page: magic "ERBR", the text's length with
// its NUL, a CRC-32 of the text, then the text. The next package written there erases it.
const REJECTION_AT = SLOT_HEADER_PAGE_BYTES;
const REJECTION_MAGIC = 0x52425245;
const REJECTION_LENGTH_AT = 4;
const REJECTION_CRC_AT = 8;
const REJECTION_TEXT_AT = 12;
const SEQUENCE_MAX = 0xffffffff;
const ERASED_BYTE = 0xff;
const SLOT_MAGIC = 0x53425245; // "ERBS", little-endian
const SLOT_MAGIC_AT = 0;
const SLOT_SEQUENCE_AT = 4;
const SLOT_PACKAGE_LENGTH_AT = 8;
const SLOT_HEADER_CHECKED_BYTES = 12;
const SLOT_HEADER_CRC_BYTES = 4;
const SLOT_NAMES = ['a', 'b'];

const CONTAINER_MAGIC = 'ERCF';
const CONTAINER_MAGIC_BYTES = 4;
const CONTAINER_CRC_AT = 8;
const CONTAINER_CRC_END = 12;
const CONTAINER_TAG_AT = 12;
const CONTAINER_TAG_LENGTH_BYTES = 2;
const CONTAINER_SECTION_COUNT_BYTES = 4;
const CONTAINER_SECTION_HEADER_BYTES = 8;
/** Enough of a package's first bytes for its tag, which names a QuickJS release or "erb". */
const TAG_READ_BYTES = 64;
const PACKAGE_TAG = 'erb';

const ESP_PARTITION_TABLE_AT = 0x8000;
const ESP_PARTITION_TABLE_BYTES = 0xc00;
const ESP_PARTITION_ENTRY_BYTES = 32;
const ESP_PARTITION_MAGIC = 0x50aa;
const ESP_PARTITION_OFFSET_AT = 4;
const ESP_PARTITION_SIZE_AT = 8;
const ESP_PARTITION_LABEL_AT = 12;
const ESP_PARTITION_LABEL_BYTES = 16;
const ESP_SLOT_LABELS = ['erb_a', 'erb_b'];

const ESP_CONNECT_TRIES = 3;
const ESP_CONNECT_WAIT_MS = 1500;
/** What esptool prints when it has no board to talk to: no port, a port that wouldn't open, or no answer on it. */
const ESP_NO_BOARD =
  /could not connect|failed to connect|could not open|no serial port|serial exception|ClearCommError/i;
/**
 * What esptool prints once it has a board, before it reads or writes. A link that drops after this prints what a
 * missing board does, with a slot perhaps part written.
 */
const ESP_CONNECTED =
  /Connected to |Chip is |Chip type|Uploading stub|Running stub|Stub (?:flasher )?running/i;
const TOOL_NOT_FOUND = 'TOOL_NOT_FOUND';

const PICO_REBOOT_TIMEOUT_MS = 10000;
const PICO_READY_TRIES = 40;
const PICO_READY_WAIT_MS = 250;

const UF2_BLOCK_BYTES = 512;
const UF2_PAYLOAD_BYTES = 256;
const UF2_MAGIC_START_0 = 0x0a324655;
const UF2_MAGIC_START_1 = 0x9e5d5157;
const UF2_MAGIC_END = 0x0ab16f30;
const UF2_FLAG_FAMILY = 0x2000;
const UF2_FAMILY_RP2040 = 0xe48bff56;
const UF2_MAGIC_START_1_AT = 4;
const UF2_FLAGS_AT = 8;
const UF2_ADDRESS_AT = 12;
const UF2_PAYLOAD_SIZE_AT = 16;
const UF2_BLOCK_NUMBER_AT = 20;
const UF2_BLOCK_COUNT_AT = 24;
const UF2_FAMILY_AT = 28;
const UF2_PAYLOAD_AT = 32;
const UF2_MAGIC_END_AT = 508;

/** Where a slot sits in flash, and how much it holds. */
export interface Slot {
  address: number;
  bytes: number;
}

export type Board = (
  | {
      tool: 'esptool';
      chip: string;
      /** Where its slots are, for `pack`. `flash` reads them from the board's partition table. */
      slots?: Slot[];
      /** How esptool resets the board after a command, when its default reset won't do. */
      resetAfter?: string;
    }
  | {tool: 'picotool'; slots: Slot[]}
) & {
  /** Its example also builds a Flow A firmware, which boots a Flow A container from the same slots. */
  flowA?: boolean;
};

/** What a tool's run came to, as spawnSync reports it. */
export interface ToolResult {
  status: number | null;
  stdout?: string | null;
  stderr?: string | null;
  error?: NodeJS.ErrnoException;
}

export type RunTool = (
  command: string,
  args: string[],
  inherit: boolean,
  timeoutMs?: number,
) => ToolResult;

interface ToolOptions {
  run: RunTool;
  /** How to get the tool, for when it isn't found. */
  install: string;
  inherit?: boolean;
  /** Prints what the tool printed once it has ended well. A failure's output is in the error. */
  echo?: boolean;
  timeoutMs?: number;
}

/** How a board's flash is read and written. */
interface FlashAccess {
  begin(): void;
  read(address: number, bytes: number, file: string): void;
  slots(scratchDir: string): Slot[];
  write(address: number, file: string): void;
  finish(): void;
}

/**
 * Where each board example keeps its slots. An ESP32 board's `flash` reads them from the partition table on the
 * board instead, so this is what `pack` prints for it. Keep it in step with the example's partitions.csv or
 * CMakeLists.txt: flash.unit.test.mts checks that it is.
 */
export const BOARDS: Record<string, Board> = {
  'esp32-2432s028r': {
    tool: 'esptool',
    chip: 'esp32',
    slots: [
      {address: 0x180000, bytes: 0x140000},
      {address: 0x2c0000, bytes: 0x140000},
    ],
  },
  'esp32-s3': {
    tool: 'esptool',
    chip: 'esp32s3',
    slots: [
      {address: 0x310000, bytes: 0x678000},
      {address: 0x988000, bytes: 0x678000},
    ],
    flowA: true,
  },
  'esp32-p4': {
    tool: 'esptool',
    chip: 'esp32p4',
    // esptool's default reset can leave the chip's boot ROM crashed until the next watchdog reset or power cycle.
    resetAfter: 'watchdog-reset',
    slots: [
      {address: 0x410000, bytes: 0xdf0000},
      {address: 0x1200000, bytes: 0xdf0000},
    ],
  },
  'rp2040-touch-lcd-1.69': {
    tool: 'picotool',
    slots: [
      {address: 0x10100000, bytes: 0x80000},
      {address: 0x10180000, bytes: 0x80000},
    ],
  },
};

const hex = (value: number) => `0x${value.toString(16)}`;

/** Where an RP2040 maps its flash. */
const PICO_FLASH_BASE = 0x10000000;

/**
 * Two slots as the firmware lays them out; throws when they can't hold packages.
 *
 * @param where  What gave them, for an error.
 * @param pico   They are an RP2040's, whose addresses are memory addresses.
 */
export function checkSlots(
  slots: unknown,
  where: string,
  pico = false,
): Slot[] {
  if (!Array.isArray(slots) || slots.length !== SLOT_NAMES.length) {
    throw new Error(`${where}: a board has two slots, a and b.`);
  }
  for (const slot of slots) {
    const {address, bytes} = slot ?? {};
    if (
      !Number.isInteger(address) ||
      !Number.isInteger(bytes) ||
      address < 0 ||
      address % SLOT_HEADER_BYTES !== 0
    ) {
      throw new Error(
        `${where}: a slot's address is a multiple of ${SLOT_HEADER_BYTES}, the flash's erase sector.`,
      );
    }
    if (bytes <= SLOT_HEADER_BYTES || bytes % SLOT_HEADER_BYTES !== 0) {
      throw new Error(
        `${where}: a slot's size is a multiple of ${SLOT_HEADER_BYTES}, and more than its ${SLOT_HEADER_BYTES} B header.`,
      );
    }
    if (pico && address < PICO_FLASH_BASE) {
      throw new Error(
        `${where}: an RP2040's slot addresses are memory addresses, from ${hex(PICO_FLASH_BASE)} where its flash starts. Add that to ${hex(address)}.`,
      );
    }
  }
  const [first, second] = slots as Slot[];
  if (
    first.address < second.address + second.bytes &&
    second.address < first.address + first.bytes
  ) {
    throw new Error(`${where}: slots a and b overlap.`);
  }
  return [
    {address: first.address, bytes: first.bytes},
    {address: second.address, bytes: second.bytes},
  ];
}

/**
 * The board for a --board value; throws naming the ones there are.
 *
 * @param boards  The boards to look in: the built-in ones, with a project's own when it has some.
 */
export function boardByName(
  name: string | undefined,
  boards: Record<string, Board> = BOARDS,
): Board {
  const board = name ? boards[name] : undefined;
  if (!board) {
    throw new Error(
      `${name ? `Unknown board "${name}"` : 'No board given'}: pass --board with one of ${Object.keys(boards).join(', ')}, or describe yours with --chip.`,
    );
  }
  return board;
}

/** A container's tag and the types of its sections. Throws when the bytes aren't a container or don't hold together. */
function readContainer(bytes: Buffer): {tag: string; sectionTypes: number[]} {
  if (
    bytes.length < CONTAINER_TAG_AT + CONTAINER_TAG_LENGTH_BYTES ||
    bytes.toString('latin1', 0, CONTAINER_MAGIC_BYTES) !== CONTAINER_MAGIC
  ) {
    throw new Error('Not a package: no ERCF container in this file.');
  }
  if (
    bytes.readUInt32LE(CONTAINER_CRC_AT) !==
    crc32(bytes.subarray(CONTAINER_CRC_END))
  ) {
    throw new Error('This package is corrupt: its CRC does not match.');
  }
  const corrupt = new Error(
    'This package is corrupt: its sections run past its end.',
  );
  const tagStart = CONTAINER_TAG_AT + CONTAINER_TAG_LENGTH_BYTES;
  const tagEnd = tagStart + bytes.readUInt16LE(CONTAINER_TAG_AT);
  if (tagEnd + CONTAINER_SECTION_COUNT_BYTES > bytes.length) throw corrupt;
  const sectionCount = bytes.readUInt32LE(tagEnd);
  const sectionTypes: number[] = [];
  let offset = tagEnd + CONTAINER_SECTION_COUNT_BYTES;
  for (let sectionIndex = 0; sectionIndex < sectionCount; sectionIndex++) {
    if (offset + CONTAINER_SECTION_HEADER_BYTES > bytes.length) throw corrupt;
    sectionTypes.push(bytes.readUInt32LE(offset));
    offset += CONTAINER_SECTION_HEADER_BYTES + bytes.readUInt32LE(offset + 4);
  }
  if (offset > bytes.length) throw corrupt;
  return {tag: bytes.toString('latin1', tagStart, tagEnd), sectionTypes};
}

/** A container's tag, from its first bytes alone, or null when they don't start a container. */
function containerTag(bytes: Buffer): string | null {
  const tagStart = CONTAINER_TAG_AT + CONTAINER_TAG_LENGTH_BYTES;
  if (
    bytes.length < tagStart ||
    bytes.toString('latin1', 0, CONTAINER_MAGIC_BYTES) !== CONTAINER_MAGIC
  ) {
    return null;
  }
  const tagEnd = tagStart + bytes.readUInt16LE(CONTAINER_TAG_AT);
  return tagEnd <= bytes.length
    ? bytes.toString('latin1', tagStart, tagEnd)
    : null;
}

/**
 * Checks the bytes are a whole package, so a stale file never reaches a slot. A Flow A container needs its framework
 * section, as code saves run on the framework a slot holds. With @p board, a Flow A container is refused unless the
 * board runs Flow A.
 */
export function checkPackage(bytes: Buffer, board?: Board): void {
  const {tag, sectionTypes} = readContainer(bytes);
  if (tag === PACKAGE_TAG) return;
  if (board && !board.flowA) {
    throw new Error(
      `This is a Flow A container (built for ${tag}), and this board runs Flow B packages. Build one with: embedded-react build --aot`,
    );
  }
  if (!sectionTypes.includes(SECTION_VENDOR_BYTECODE)) {
    throw new Error(
      'This Flow A container has no framework section, so a package slot cannot start it. Build one with: embedded-react build',
    );
  }
}

/**
 * What `flash` keeps beside a package it wrote: the board, its port when one was named, and the package's CRC, so
 * `flash --changed` writes nothing when they are the same. It names the kind of board, not the one on the desk:
 * a second board of the same kind on the same port looks flashed, and the debug adapter's check of the build
 * catches that.
 */
export function flashStamp(
  boardName: string,
  packageBytes: Buffer,
  port?: string,
): string {
  checkPackage(packageBytes);
  const crc = packageBytes.readUInt32LE(CONTAINER_CRC_AT);
  return `${boardName}${port ? ` ${port}` : ''} ${crc.toString(16).padStart(8, '0')}\n`;
}

/** Where `flash` keeps a package's stamp: beside the package. */
export const flashStampPath = (packagePath: string): string =>
  `${packagePath}.flashed`;

/**
 * What a slot holds, for a package of the flow @p flowB names: a whole package, a code-only save that runs on what the
 * other slot holds, the other flow's package, or a package a write cut short.
 */
function slotPackageKind(
  bytes: Buffer,
  flowB: boolean,
): 'whole' | 'code-only' | 'other-flow' | 'partial' {
  let container: ReturnType<typeof readContainer>;
  try {
    container = readContainer(bytes);
  } catch {
    return 'partial';
  }
  const {tag, sectionTypes} = container;
  if ((tag === PACKAGE_TAG) !== flowB) return 'other-flow';
  // A save names the assets in the other slot, and in Flow A it also runs on that slot's framework.
  return sectionTypes.includes(SECTION_ASSETS_REFERENCE) ||
    (tag !== PACKAGE_TAG && !sectionTypes.includes(SECTION_VENDOR_BYTECODE))
    ? 'code-only'
    : 'whole';
}

/** A slot's header page. */
export function slotHeader(packageLength: number, sequence: number): Buffer {
  const header = Buffer.alloc(SLOT_HEADER_PAGE_BYTES, ERASED_BYTE);
  header.writeUInt32LE(SLOT_MAGIC, SLOT_MAGIC_AT);
  header.writeUInt32LE(sequence, SLOT_SEQUENCE_AT);
  header.writeUInt32LE(packageLength, SLOT_PACKAGE_LENGTH_AT);
  header.writeUInt32LE(
    crc32(header.subarray(0, SLOT_HEADER_CHECKED_BYTES)),
    SLOT_HEADER_CHECKED_BYTES,
  );
  return header;
}

/**
 * A slot's header sector: the header page, then erased flash. picotool keeps what a sector held past a shorter
 * write, so the whole sector is written, and no rejection record outlives the package it was about.
 */
export function slotHeaderSector(
  packageLength: number,
  sequence: number,
): Buffer {
  const sector = Buffer.alloc(SLOT_HEADER_BYTES, ERASED_BYTE);
  slotHeader(packageLength, sequence).copy(sector);
  return sector;
}

/** A slot's whole image: the header in its sector, then the package. */
export function slotImage(packageBytes: Buffer, sequence: number): Buffer {
  return Buffer.concat([
    slotHeaderSector(packageBytes.length, sequence),
    packageBytes,
  ]);
}

/** What a slot's first bytes say: its sequence and package length, or null when it has no valid header. */
export function readSlotHeader(
  bytes: Buffer,
  slotBytes: number,
): {sequence: number; packageBytes: number} | null {
  if (
    bytes.length < SLOT_HEADER_CHECKED_BYTES + SLOT_HEADER_CRC_BYTES ||
    bytes.readUInt32LE(SLOT_MAGIC_AT) !== SLOT_MAGIC ||
    bytes.readUInt32LE(SLOT_HEADER_CHECKED_BYTES) !==
      crc32(bytes.subarray(0, SLOT_HEADER_CHECKED_BYTES))
  ) {
    return null;
  }
  const packageBytes = bytes.readUInt32LE(SLOT_PACKAGE_LENGTH_AT);
  if (packageBytes === 0 || packageBytes > slotBytes - SLOT_HEADER_BYTES) {
    return null;
  }
  return {sequence: bytes.readUInt32LE(SLOT_SEQUENCE_AT), packageBytes};
}

/** Why boot gave up on a slot's package, from its header sector's first two pages, or null when it keeps none. */
export function readSlotRejection(bytes: Buffer): string | null {
  const page = bytes.subarray(
    REJECTION_AT,
    REJECTION_AT + SLOT_HEADER_PAGE_BYTES,
  );
  if (
    page.length < REJECTION_TEXT_AT ||
    page.readUInt32LE(0) !== REJECTION_MAGIC
  ) {
    return null;
  }
  const textBytes = page.readUInt32LE(REJECTION_LENGTH_AT);
  const text = page.subarray(REJECTION_TEXT_AT, REJECTION_TEXT_AT + textBytes);
  if (
    textBytes === 0 ||
    text.length !== textBytes ||
    text[textBytes - 1] !== 0 ||
    page.readUInt32LE(REJECTION_CRC_AT) !== crc32(text)
  ) {
    return null;
  }
  return text.subarray(0, textBytes - 1).toString('utf8');
}

/** A slot's sequence from its first bytes, or null when it has no valid header. */
export function readSlotSequence(
  bytes: Buffer,
  slotBytes: number,
): number | null {
  return readSlotHeader(bytes, slotBytes)?.sequence ?? null;
}

/**
 * Picks the slot for a new package from the two slots' sequences (null for none): the one that isn't the
 * newest, with the next sequence. The firmware makes the same choice (erb_package_slots_boot).
 */
export function pickSlot([first, second]: (number | null)[]): {
  slot: number;
  sequence: number;
  lastGood: number | null;
} {
  // A signed difference, so the order survives the sequence wrapping.
  const secondIsNewer =
    second !== null && (first === null || (second - first) << 0 > 0);
  const newest = secondIsNewer ? 1 : 0;
  const newestSequence = secondIsNewer ? second : first;
  if (newestSequence === null) return {slot: 0, sequence: 1, lastGood: null};
  return {
    slot: 1 - newest,
    sequence: (newestSequence + 1) >>> 0,
    lastGood: newest,
  };
}

/**
 * Runs of bytes as UF2 blocks, in the order given, for a drag-and-drop onto an RP2040 in BOOTSEL mode.
 *
 * @param runs  What to write where.
 */
export function uf2(runs: {address: number; bytes: Buffer}[]): Buffer {
  const pages = runs.flatMap(({address, bytes}) =>
    Array.from(
      {length: Math.ceil(bytes.length / UF2_PAYLOAD_BYTES)},
      (_, page) => ({
        address: address + page * UF2_PAYLOAD_BYTES,
        bytes: bytes.subarray(
          page * UF2_PAYLOAD_BYTES,
          (page + 1) * UF2_PAYLOAD_BYTES,
        ),
      }),
    ),
  );
  const blockCount = pages.length;
  const blocks = Buffer.alloc(blockCount * UF2_BLOCK_BYTES);
  for (let block = 0; block < blockCount; block++) {
    const at = block * UF2_BLOCK_BYTES;
    blocks.writeUInt32LE(UF2_MAGIC_START_0, at);
    blocks.writeUInt32LE(UF2_MAGIC_START_1, at + UF2_MAGIC_START_1_AT);
    blocks.writeUInt32LE(UF2_FLAG_FAMILY, at + UF2_FLAGS_AT);
    blocks.writeUInt32LE(pages[block].address, at + UF2_ADDRESS_AT);
    blocks.writeUInt32LE(UF2_PAYLOAD_BYTES, at + UF2_PAYLOAD_SIZE_AT);
    blocks.writeUInt32LE(block, at + UF2_BLOCK_NUMBER_AT);
    blocks.writeUInt32LE(blockCount, at + UF2_BLOCK_COUNT_AT);
    blocks.writeUInt32LE(UF2_FAMILY_RP2040, at + UF2_FAMILY_AT);
    // A short last page is padded as erased flash, since the bootrom programs whole pages.
    blocks.fill(
      ERASED_BYTE,
      at + UF2_PAYLOAD_AT,
      at + UF2_PAYLOAD_AT + UF2_PAYLOAD_BYTES,
    );
    pages[block].bytes.copy(blocks, at + UF2_PAYLOAD_AT);
    blocks.writeUInt32LE(UF2_MAGIC_END, at + UF2_MAGIC_END_AT);
  }
  return blocks;
}

/** The package slots in an ESP32 partition table's bytes, or null when the firmware on the board has none. */
export function slotsFromPartitionTable(table: Buffer): Slot[] | null {
  const slots: (Slot | null)[] = [null, null];
  for (
    let at = 0;
    at + ESP_PARTITION_ENTRY_BYTES <= table.length;
    at += ESP_PARTITION_ENTRY_BYTES
  ) {
    if (table.readUInt16LE(at) !== ESP_PARTITION_MAGIC) break;
    const labelEnd = at + ESP_PARTITION_LABEL_AT + ESP_PARTITION_LABEL_BYTES;
    const label = table
      .toString('latin1', at + ESP_PARTITION_LABEL_AT, labelEnd)
      .replace(/\0.*$/, '');
    const index = ESP_SLOT_LABELS.indexOf(label);
    if (index >= 0) {
      slots[index] = {
        address: table.readUInt32LE(at + ESP_PARTITION_OFFSET_AT),
        bytes: table.readUInt32LE(at + ESP_PARTITION_SIZE_AT),
      };
    }
  }
  return slots.every(Boolean) ? (slots as Slot[]) : null;
}

/** Runs the first of a tool's names that exists; throws with its output when it fails. */
function runTool(
  names: string[],
  args: string[],
  {run, install, inherit = false, echo = false, timeoutMs}: ToolOptions,
): void {
  for (const name of names) {
    const result = run(name, args, inherit, timeoutMs);
    if (result.error?.code === 'ENOENT') continue;
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `${name} ${args.join(' ')} failed:\n${result.stderr ?? ''}${result.stdout ?? ''}`.trimEnd(),
      );
    }
    if (echo) {
      process.stdout.write(result.stdout ?? '');
    }
    return;
  }
  throw Object.assign(new Error(`${names[0]} wasn't found. ${install}`), {
    code: TOOL_NOT_FOUND,
  });
}

const sleepMs = (ms: number) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const defaultRun: RunTool = (command, args, inherit, timeoutMs) =>
  spawnSync(command, args, {
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    timeout: timeoutMs,
  });

const espAccess = ({
  chip,
  resetAfter,
  port,
  run,
  sleep,
}: {
  chip: string;
  resetAfter?: string;
  port?: string;
  run: RunTool;
  sleep: (ms: number) => unknown;
}): FlashAccess => {
  const names = process.env.ESPTOOL
    ? [process.env.ESPTOOL]
    : ['esptool', 'esptool.py'];
  const common = [
    '--chip',
    chip,
    ...(port ? ['--port', port] : []),
    ...(resetAfter ? ['--after', resetAfter] : []),
  ];
  const options = {
    run,
    install: 'Export ESP-IDF first (. $IDF_PATH/export.sh), or set ESPTOOL.',
  };
  // esptool resets the board after each command. On a chip's own USB port the reset takes the port away for a
  // moment, so the command after it, or the first after a firmware flash, can find no board yet. On Windows that is
  // every command after the first. Only a command that never had the board is tried again: it has read and written
  // nothing, where any other failure may have left a slot part written. Its output is read to tell them apart, so a
  // write's shows when it ends, not as it goes: esptool 4 prints its errors on stdout and esptool 5 on stderr.
  const esptool = (args: string[], echo = false) => {
    for (let tries = 1; ; tries++) {
      try {
        return runTool(names, args, {...options, echo});
      } catch (error: any) {
        const printed = String(error.message);
        if (
          tries === ESP_CONNECT_TRIES ||
          !ESP_NO_BOARD.test(printed) ||
          ESP_CONNECTED.test(printed)
        ) {
          throw error;
        }
        sleep(ESP_CONNECT_WAIT_MS);
      }
    }
  };
  // The underscored commands: esptool 4 takes only these, and esptool 5 still does.
  const read = (address: number, bytes: number, file: string) =>
    esptool([...common, 'read_flash', hex(address), hex(bytes), file]);
  return {
    read,
    slots: dir => {
      const file = join(dir, 'partitions.bin');
      read(ESP_PARTITION_TABLE_AT, ESP_PARTITION_TABLE_BYTES, file);
      const slots = slotsFromPartitionTable(readFileSync(file));
      if (!slots) {
        throw new Error(
          "The board's partition table has no erb_a and erb_b partitions. Flash a firmware that has them first.",
        );
      }
      return checkSlots(slots, "The board's partition table");
    },
    write: (address, file) =>
      esptool([...common, 'write_flash', hex(address), file], true),
    begin: () => {},
    finish: () => {}, // esptool resets the board itself after each command
  };
};

const picoAccess = ({
  board,
  run,
  sleep,
}: {
  board: Board;
  run: RunTool;
  sleep: (ms: number) => unknown;
}): FlashAccess => {
  const names = process.env.PICOTOOL ? [process.env.PICOTOOL] : ['picotool'];
  const options = {
    run,
    install:
      "Install one with USB support, such as Homebrew's, or set PICOTOOL. The copy a Pico SDK build fetches has none.",
  };
  // libusb on macOS can deadlock as the board detaches, leaving picotool stuck after the reboot worked. What comes
  // next shows whether it did, so a reboot that outlives the timeout isn't a failure.
  const reboot = (args: string[]) => {
    try {
      runTool(names, args, {...options, timeoutMs: PICO_REBOOT_TIMEOUT_MS});
    } catch (error: any) {
      if (error.code !== 'ETIMEDOUT') throw error;
    }
  };
  return {
    // The board stays in BOOTSEL for the whole write: a command straight after a -f one finds it still rebooting.
    // -f takes a running board there through its USB serial, and a board already there stays.
    begin: () => {
      reboot(['reboot', '-u', '-f']);
      for (let tries = 1; ; tries++) {
        try {
          runTool(names, ['info'], {
            ...options,
            timeoutMs: PICO_REBOOT_TIMEOUT_MS,
          });
          return;
        } catch (error) {
          if (tries === PICO_READY_TRIES) throw error;
          sleep(PICO_READY_WAIT_MS);
        }
      }
    },
    // Addresses are memory addresses for both commands: load's -o defaults to 0x10000000, the start of flash.
    read: (address, bytes, file) =>
      runTool(
        names,
        ['save', '-r', hex(address), hex(address + bytes), file, '-t', 'bin'],
        options,
      ),
    slots: () => board.slots!,
    write: (address, file) =>
      runTool(names, ['load', file, '-t', 'bin', '-o', hex(address)], {
        ...options,
        inherit: true,
      }),
    finish: () => reboot(['reboot']),
  };
};

/**
 * Writes a package's slot image to a file, for a line or a drag-and-drop. Nothing here knows what the board holds,
 * so it is for an empty board, or a slot and sequence you already know.
 */
export function packSlot({
  packageBytes,
  board,
  boardName,
  slotName = 'a',
  sequence = 1,
  outDir,
}: {
  packageBytes: Buffer;
  board: Board;
  boardName?: string;
  slotName?: string;
  sequence?: number;
  outDir: string;
}): {file: string; address: number; sequence: number; slot: string} {
  const slot = SLOT_NAMES.indexOf(slotName);
  if (slot < 0) throw new Error(`--slot takes a or b, got: ${slotName}`);
  // 0 is valid: it is what comes after the sequence wraps.
  if (!Number.isInteger(sequence) || sequence < 0 || sequence > SEQUENCE_MAX) {
    throw new Error(
      `--sequence takes a whole number from 0 to ${SEQUENCE_MAX}, got: ${sequence}`,
    );
  }
  checkPackage(packageBytes, board);
  if (!board.slots) {
    throw new Error(
      `pack has no board to read ${boardName}'s slots from. Give them with --partitions <partitions.csv>, or --slot-a, --slot-b and --slot-bytes, or in boards.config.js.`,
    );
  }
  const {address, bytes} = board.slots[slot];
  const image = slotImage(packageBytes, sequence);
  if (image.length > bytes) {
    throw new Error(
      `The package takes ${image.length} B with its header, and ${boardName}'s slots hold ${bytes} B.`,
    );
  }
  const isUf2 = board.tool === 'picotool';
  const file = join(outDir, `app.slot-${slotName}.${isUf2 ? 'uf2' : 'bin'}`);
  writeFileSync(
    file,
    isUf2
      ? uf2([
          {address: address + SLOT_HEADER_BYTES, bytes: packageBytes},
          // The rest of the header sector erased, then the header page last.
          {
            address: address + SLOT_HEADER_PAGE_BYTES,
            bytes: Buffer.alloc(
              SLOT_HEADER_BYTES - SLOT_HEADER_PAGE_BYTES,
              ERASED_BYTE,
            ),
          },
          {address, bytes: slotHeader(packageBytes.length, sequence)},
        ])
      : image,
  );
  return {file, address, sequence, slot: slotName};
}

/**
 * Writes a package to a board: reads its slots, and writes the one that isn't the newest.
 */
export function flashSlot({
  packageBytes,
  board,
  port,
  run = defaultRun,
  log = () => {},
  sleep = sleepMs,
}: {
  packageBytes: Buffer;
  board: Board;
  port?: string;
  run?: RunTool;
  log?: (line: string) => void;
  sleep?: (ms: number) => unknown;
}): {address: number; sequence: number; slot: string; lastGood: string | null} {
  checkPackage(packageBytes, board);
  const access =
    board.tool === 'picotool'
      ? picoAccess({board, run, sleep})
      : espAccess({
          chip: board.chip,
          resetAfter: board.resetAfter,
          port,
          run,
          sleep,
        });
  const scratchDir = mkdtempSync(join(tmpdir(), 'er-flash-'));
  let begun = false;
  try {
    access.begin();
    begun = true;
    const slots = access.slots(scratchDir);
    // The header page, and the page after it that says why boot gave up on the slot's package, if it did.
    const headerPages = slots.map((slot, index) => {
      const file = join(scratchDir, `header-${index}.bin`);
      access.read(slot.address, REJECTION_AT + SLOT_HEADER_PAGE_BYTES, file);
      return readFileSync(file);
    });
    const headers = headerPages.map((bytes, index) =>
      readSlotHeader(bytes, slots[index].bytes),
    );
    let {slot, sequence, lastGood} = pickSlot(
      headers.map(header => header?.sequence ?? null),
    );
    // The newest slot is what this write leaves as the fallback, so it has to be a whole package of this flow that
    // started. A write cut short can leave a header over part of a package, and no boot may have cleared it yet. A
    // code-only save runs on what the other slot holds, which this write would replace, so it can't be the fallback
    // either.
    const flowB = readContainer(packageBytes).tag === PACKAGE_TAG;
    /** Whether a slot's package is of the flow being written, from its first bytes. */
    const sameFlow = (index: number): boolean => {
      const file = join(scratchDir, `tag-${index}.bin`);
      access.read(
        slots[index].address + SLOT_HEADER_BYTES,
        Math.min(TAG_READ_BYTES, headers[index]!.packageBytes),
        file,
      );
      const tag = containerTag(readFileSync(file));
      return tag !== null && (tag === PACKAGE_TAG) === flowB;
    };
    if (lastGood !== null) {
      const file = join(scratchDir, 'newest.bin');
      access.read(
        slots[lastGood].address + SLOT_HEADER_BYTES,
        headers[lastGood]!.packageBytes,
        file,
      );
      const kind = slotPackageKind(readFileSync(file), flowB);
      // A hot reload that failed to start keeps a header, and a rejection that says so.
      const failed =
        kind === 'whole' && readSlotRejection(headerPages[lastGood]);
      if (kind !== 'whole' || failed) {
        const holds = {
          whole: 'an app that failed to start',
          partial: 'a partial package',
          'code-only': 'a code-only save that runs on the other slot',
          'other-flow': "the other flow's package",
        }[kind];
        log(`Slot ${SLOT_NAMES[lastGood]} holds ${holds}, so it goes first`);
        const other = 1 - lastGood;
        slot = lastGood;
        // The other flow's package is no fallback for this one.
        lastGood = headers[other] && sameFlow(other) ? other : null;
      }
    }
    // With a header that wouldn't clear too: writing a new package erases it, so it is about this one.
    const rejection = readSlotRejection(headerPages[slot]);
    if (rejection) {
      log(
        `The package last written to slot ${SLOT_NAMES[slot]} didn't load: ${rejection}`,
      );
    }
    const {address, bytes} = slots[slot];
    const slotBytesUsed = SLOT_HEADER_BYTES + packageBytes.length;
    if (slotBytesUsed > bytes) {
      throw new Error(
        `The package takes ${slotBytesUsed} B with its header, and this board's slots hold ${bytes} B.`,
      );
    }
    const packageFile = join(scratchDir, 'package.bin');
    const headerFile = join(scratchDir, 'header.bin');
    writeFileSync(packageFile, packageBytes);
    writeFileSync(headerFile, slotHeaderSector(packageBytes.length, sequence));
    log(
      `Writing slot ${SLOT_NAMES[slot]} at ${hex(address)}, sequence ${sequence} (${slotBytesUsed} B)`,
    );
    // The header last. Until then the slot still has its older sequence, or none, so it stays the one to write
    // over if this is cut short, and the other slot stays the newest.
    access.write(address + SLOT_HEADER_BYTES, packageFile);
    access.write(address, headerFile);
    begun = false;
    access.finish();
    return {
      address,
      sequence,
      slot: SLOT_NAMES[slot],
      lastGood: lastGood === null ? null : SLOT_NAMES[lastGood],
    };
  } catch (error) {
    // Out of BOOTSEL if it can, without hiding what went wrong.
    if (begun) {
      try {
        access.finish();
      } catch {}
    }
    throw error;
  } finally {
    rmSync(scratchDir, {recursive: true, force: true});
  }
}
