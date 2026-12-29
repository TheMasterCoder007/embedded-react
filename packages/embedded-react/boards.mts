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

// The board `flash` and `pack` work on: one of the built-in ones by name, one the project declares in its
// boards.config.js, or one the command line describes with --chip and the slot options.

import {existsSync, readFileSync, statSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {BOARDS, SLOT_HEADER_BYTES, boardByName} from './flash.mts';
import type {Board, Slot} from './flash.mts';

export const BOARDS_CONFIG = 'boards.config.js';

const PICO_CHIP = 'rp2040';
/** Where an RP2040 maps its flash: its slot addresses are memory addresses. */
const PICO_FLASH_BASE = 0x10000000;
const ESP_CHIP = /^esp/;
/** Chips whose boot ROM esptool's default reset can leave crashed. */
const ESP_RESET_AFTER: Record<string, string> = {esp32p4: 'watchdog-reset'};

const SLOT_LABELS = ['erb_a', 'erb_b'];
const CSV_NAME_FIELD = 0;
const CSV_OFFSET_FIELD = 3;
const CSV_SIZE_FIELD = 4;
const SIZE_SUFFIXES: Record<string, number> = {k: 1024, m: 1024 * 1024};

const CONFIG_KEYS = ['chip', 'slots', 'partitions', 'flowA', 'resetAfter'];

/** A board as a project's boards.config.js declares it. */
export interface BoardConfig {
  /** `rp2040`, or an ESP chip as esptool names it, such as `esp32s3`. */
  chip: string;
  /** Slot A, then slot B. An RP2040 needs them; an ESP32 needs them, or `partitions`, only for `pack`. */
  slots?: Slot[];
  /** The firmware's partitions.csv, from the project's folder, in place of `slots`. */
  partitions?: string;
  /** Its firmware runs Flow A, so it takes Flow A containers too. */
  flowA?: boolean;
  /** How esptool resets the board after a command, when its default reset won't do. */
  resetAfter?: string;
}

/** What `flash` and `pack` were given to find their board. */
export interface BoardOptions {
  board?: string;
  chip?: string;
  partitions?: string;
  slotA?: string;
  slotB?: string;
  slotBytes?: string;
  flowA?: boolean;
}

const hex = (value: number) => `0x${value.toString(16)}`;

/** A number as partitions.csv writes one: decimal or hex, with K or M for a size. NaN when it isn't one. */
function parseSize(text: string): number {
  const match = /^(0x[0-9a-f]+|\d+)([km]?)$/i.exec(text.trim());
  if (!match) return NaN;
  return Number(match[1]) * (SIZE_SUFFIXES[match[2].toLowerCase()] ?? 1);
}

/**
 * The package slots a partitions.csv gives its erb_a and erb_b partitions.
 *
 * @param csv   The file's text.
 * @param file  Its name, for an error.
 */
export function slotsFromPartitionsCsv(csv: string, file: string): Slot[] {
  const rows = csv
    .split('\n')
    .map(line => line.replace(/#.*$/, '').trim())
    .filter(Boolean)
    .map(line => line.split(',').map(field => field.trim()));
  return SLOT_LABELS.map(label => {
    const row = rows.find(fields => fields[CSV_NAME_FIELD] === label);
    if (!row) {
      throw new Error(
        `${file} has no ${label} partition. A firmware keeps its packages in erb_a and erb_b.`,
      );
    }
    if (!row[CSV_OFFSET_FIELD]) {
      throw new Error(
        `${file}: ${label} has no offset. Give it one, so its address is known without a build.`,
      );
    }
    const address = parseSize(row[CSV_OFFSET_FIELD]);
    const bytes = parseSize(row[CSV_SIZE_FIELD] ?? '');
    if (Number.isNaN(address) || Number.isNaN(bytes)) {
      throw new Error(`${file}: ${label}'s offset and size aren't numbers.`);
    }
    return {address, bytes};
  });
}

/** Throws when two slots can't hold packages as the firmware lays them out. */
function checkSlots(slots: unknown, chip: string, where: string): Slot[] {
  if (!Array.isArray(slots) || slots.length !== SLOT_LABELS.length) {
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
    if (chip === PICO_CHIP && address < PICO_FLASH_BASE) {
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
 * A board from its chip, which names the tool that flashes it.
 *
 * @param where  What described it, for an error.
 */
function boardFromChip(
  {
    chip,
    slots,
    flowA,
    resetAfter,
  }: {chip: string; slots?: Slot[]; flowA?: boolean; resetAfter?: string},
  where: string,
): Board {
  const checked = slots && checkSlots(slots, chip, where);
  const shared = flowA ? {flowA: true} : {};
  if (chip === PICO_CHIP) {
    if (!checked) {
      throw new Error(
        `${where}: an RP2040 has no partition table to read, so it needs its slots' addresses and size.`,
      );
    }
    return {tool: 'picotool', slots: checked, ...shared};
  }
  if (!ESP_CHIP.test(chip)) {
    throw new Error(
      `${where}: no tool here flashes the chip "${chip}". It takes ${PICO_CHIP}, or an ESP chip as esptool names it, such as esp32s3.`,
    );
  }
  const reset = resetAfter ?? ESP_RESET_AFTER[chip];
  return {
    tool: 'esptool',
    chip,
    ...(checked ? {slots: checked} : {}),
    ...(reset ? {resetAfter: reset} : {}),
    ...shared,
  };
}

/**
 * The boards a project's boards.config.js declares.
 *
 * @param config  The file's default export.
 * @param cwd     The project's folder, which a `partitions` path starts from.
 */
export function projectBoards(
  config: unknown,
  cwd: string,
): Record<string, Board> {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error(
      `${BOARDS_CONFIG}: export the boards by name: export default {'my-board': {chip: 'esp32s3'}}`,
    );
  }
  const boards: Record<string, Board> = {};
  for (const [name, entry] of Object.entries(config)) {
    const where = `${BOARDS_CONFIG} → ${name}`;
    if (BOARDS[name]) {
      throw new Error(
        `${where}: a built-in board has this name. Give yours another.`,
      );
    }
    if (entry === null || typeof entry !== 'object') {
      throw new Error(`${where}: a board is an object with its chip.`);
    }
    const unknownKey = Object.keys(entry).find(
      key => !CONFIG_KEYS.includes(key),
    );
    if (unknownKey) {
      throw new Error(
        `${where}: no "${unknownKey}" in a board. It takes ${CONFIG_KEYS.join(', ')}.`,
      );
    }
    const {chip, slots, partitions, flowA, resetAfter} = entry as BoardConfig;
    if (typeof chip !== 'string' || !chip) {
      throw new Error(`${where}: name its chip, such as chip: 'esp32s3'.`);
    }
    if (slots && partitions) {
      throw new Error(`${where}: give slots or partitions, not both.`);
    }
    boards[name] = boardFromChip(
      {
        chip,
        slots: partitions ? readPartitionsCsv(cwd, partitions, where) : slots,
        flowA,
        resetAfter,
      },
      where,
    );
  }
  return boards;
}

/** The slots in a partitions.csv a board names. */
function readPartitionsCsv(cwd: string, file: string, where: string): Slot[] {
  const path = resolve(cwd, file);
  if (!existsSync(path)) {
    throw new Error(`${where}: no partitions file at ${path}.`);
  }
  return slotsFromPartitionsCsv(readFileSync(path, 'utf8'), file);
}

/** The boards the project in @p cwd declares, or none when it has no boards.config.js. */
export async function loadProjectBoards(
  cwd: string,
): Promise<Record<string, Board>> {
  const path = resolve(cwd, BOARDS_CONFIG);
  if (!existsSync(path)) return {};
  const loaded = await import(
    `${pathToFileURL(path).href}?t=${statSync(path).mtimeMs}`
  );
  return projectBoards(loaded.default, cwd);
}

/**
 * The board a `flash` or `pack` works on, and a name for it.
 *
 * @param cwd  The project's folder.
 */
export async function resolveBoard(
  {board, chip, partitions, slotA, slotB, slotBytes, flowA}: BoardOptions,
  cwd: string,
): Promise<{board: Board; name: string}> {
  const described = Object.entries({
    '--chip': chip,
    '--partitions': partitions,
    '--slot-a': slotA,
    '--slot-b': slotB,
    '--slot-bytes': slotBytes,
    '--flow-a': flowA,
  })
    .filter(([, value]) => value)
    .map(([flag]) => flag);
  if (board !== undefined) {
    if (described.length) {
      throw new Error(
        `--board names a board, and ${described[0]} describes one that has no name. Pass one or the other.`,
      );
    }
    const boards = {...BOARDS, ...(await loadProjectBoards(cwd))};
    return {board: boardByName(board, boards), name: board};
  }
  if (!chip) {
    if (described.length) {
      throw new Error(
        `${described[0]} describes a board with no name, which starts with its chip: add --chip.`,
      );
    }
    boardByName(undefined, {...BOARDS, ...(await loadProjectBoards(cwd))});
  }
  const slotOptions = [slotA, slotB, slotBytes];
  let slots: Slot[] | undefined;
  if (partitions) {
    if (slotOptions.some(Boolean)) {
      throw new Error(
        'Give --partitions, or --slot-a, --slot-b and --slot-bytes, not both.',
      );
    }
    slots = readPartitionsCsv(cwd, partitions, '--partitions');
  } else if (slotOptions.some(Boolean)) {
    if (!slotOptions.every(Boolean)) {
      throw new Error(
        "--slot-a, --slot-b and --slot-bytes go together: the two slots' addresses and the size of each.",
      );
    }
    const [addressA, addressB, bytes] = slotOptions.map(text =>
      parseSize(text!),
    );
    slots = [
      {address: addressA, bytes},
      {address: addressB, bytes},
    ];
  }
  return {
    board: boardFromChip({chip: chip!, slots, flowA}, '--chip'),
    name: chip!,
  };
}
