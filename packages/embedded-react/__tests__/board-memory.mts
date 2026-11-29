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

// A stand-in for a board that runs a small app, for the tests of what the debug adapter reads while it runs: the
// runtime's descriptor in flash, and in RAM the app's state and the ring of the lines it logged, written as the
// runtime writes them.

import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const FLASH = 0x08000000;
const RAM = 0x20000000;
const REGION_BYTES = 0x1000;
export const DESCRIPTOR = FLASH + 0x100;
const LOADED = RAM;
const BUILD_ID = RAM + 4;
const PANEL = RAM + 8;
const ARENA_POINTER = RAM + 12;
const LOG = RAM + 0x40;
const LOG_DATA = RAM + 0x80;
export const LOG_BYTES = 64;
const ARENA = RAM + 0x400;
const COUNT_AT = 16;
const LABEL_AT = 32;
const LABEL_CAP = 15;
const BUILD = 0x1234abcd;
/** The function that logs, and the line its one statement is on. */
export const LOG_FUNCTION = 1;
export const LOG_LINE = 18;
const LOG_REPORT = 0x8000;

export class Board {
  private readonly flash = new Uint8Array(REGION_BYTES);
  private readonly ram = new Uint8Array(REGION_BYTES);
  /** Each read, as its address and length. */
  readonly reads: [number, number][] = [];
  /** Whether the core runs, for a probe that reads a halted one alone. */
  running = true;

  constructor() {
    const flash = new DataView(this.flash.buffer);
    const at = DESCRIPTOR - FLASH;
    flash.setUint32(at, 0x44425245, true);
    flash.setUint16(at + 4, 5, true);
    flash.setUint32(at + 44, LOADED, true);
    flash.setUint32(at + 56, BUILD_ID, true);
    flash.setUint32(at + 60, PANEL, true);
    flash.setUint32(at + 64, ARENA_POINTER, true);
    flash.setUint32(at + 100, LOG, true);
    this.ram[LOADED - RAM] = 1;
    this.setU32(BUILD_ID, BUILD);
    this.setU32(ARENA_POINTER, ARENA);
    this.setU32(LOG + 8, LOG_BYTES);
    this.setU32(LOG + 12, LOG_DATA);
    this.setCount(0);
    this.setLabel('none yet');
  }

  private u32(address: number): number {
    return new DataView(this.ram.buffer).getUint32(address - RAM, true);
  }

  private setU32(address: number, value: number): void {
    new DataView(this.ram.buffer).setUint32(address - RAM, value, true);
  }

  setCount(count: number): void {
    this.setU32(ARENA + COUNT_AT, count);
  }

  setLabel(label: string): void {
    const bytes = new Uint8Array(LABEL_CAP + 1);
    bytes.set(Buffer.from(label));
    this.ram.set(bytes, ARENA + LABEL_AT - RAM);
  }

  /** Ends the app. */
  unload(): void {
    this.ram[LOADED - RAM] = 0;
  }

  /** Takes the log away, as a firmware that keeps none has it. */
  dropLog(): void {
    new DataView(this.flash.buffer).setUint32(
      DESCRIPTOR - FLASH + 100,
      0,
      true,
    );
  }

  /** Logs a line as the runtime does: the oldest lines make room, the line is written, then it is counted. */
  log(text: string, report = false): void {
    const bytes = Buffer.from(text);
    const written = this.u32(LOG);
    let first = this.u32(LOG + 4);
    const put = (at: number, byte: number) => {
      this.ram[LOG_DATA - RAM + (at % LOG_BYTES)] = byte;
    };
    const get = (at: number) => this.ram[LOG_DATA - RAM + (at % LOG_BYTES)];
    while (written + 8 + bytes.length - first > LOG_BYTES) {
      first += 8 + ((get(first + 2) | (get(first + 3) << 8)) & ~LOG_REPORT);
    }
    this.setU32(LOG + 4, first);
    const header = Buffer.alloc(8);
    header.writeUInt16LE(report ? 0xffff : LOG_FUNCTION, 0);
    header.writeUInt16LE(bytes.length | (report ? LOG_REPORT : 0), 2);
    header.writeUInt32LE(report ? 0 : 3, 4);
    [...header, ...bytes].forEach((byte, index) => put(written + index, byte));
    this.setU32(LOG, written + 8 + bytes.length);
  }

  /** Reads memory, as a probe does. */
  read = async (address: number, length: number): Promise<Uint8Array> => {
    this.reads.push([address, length]);
    const [region, base] =
      address >= RAM ? [this.ram, RAM] : [this.flash, FLASH];
    if (address < base || address + length > base + REGION_BYTES) {
      throw new Error(`no memory at 0x${address.toString(16)}`);
    }
    return region.slice(address - base, address - base + length);
  };

  /**
   * Writes the app's debug file.
   *
   * @returns Its path.
   */
  debugFile(): string {
    const path = join(mkdtempSync(join(tmpdir(), 'erb-live-')), 'app.erdbg');
    writeFileSync(
      path,
      JSON.stringify({
        format: 3,
        buildId: BUILD,
        files: ['App.tsx'],
        nodeTypes: [],
        panels: [
          {
            width: 240,
            height: 320,
            arenaBytes: 1024,
            regions: {},
            functions: [
              {name: 'update', lines: [], locals: []},
              {
                name: 'onPress',
                lines: [{offset: 0, line: LOG_LINE, column: 5}],
                locals: [],
              },
            ],
            states: [
              {
                name: 'count',
                storage: 'count',
                hidden: false,
                slot: 0,
                type: 'int',
                offset: COUNT_AT,
              },
              {
                name: 'label',
                storage: 'label',
                hidden: false,
                slot: 1,
                type: 'string',
                offset: LABEL_AT,
                cap: LABEL_CAP,
              },
            ],
            templates: [],
          },
        ],
      }),
    );
    return path;
  }
}
