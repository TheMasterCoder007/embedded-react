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

// debug-live — what the debug adapter reads from a board while it runs: the lines the app logged and its state.
//
// GDB can't read a running board, so the bytes come another way. OpenOCD reads memory through the probe while the
// core runs, on the chips whose debug port allows it, and answers a second client on its Tcl port: TclLink asks it
// there. Where that can't be done, the adapter reads through GDB at a stop, or halts the board for the read when the
// configuration lets it. BoardLive turns the bytes into lines and state with what the simulator's debugger reads
// its own memory with.

import {readFileSync, statSync} from 'node:fs';
import {connect, type Socket} from 'node:net';
import {readDebugFile} from './aot/compiler/package/debug-file.mts';
import type {DebugFile} from './aot/compiler/package/debug-file.mts';
import {drainLog, liveState, loggedAt} from './aot-sim/live.mts';
import type {Drained, LiveValue} from './aot-sim/live.mts';
import {App, RUNTIME_BYTES, Runtime, Target} from './aot-sim/values.mts';
import type {Parts} from './aot-sim/values.mts';

/** Ends a command and a response on OpenOCD's Tcl port. */
const TCL_END = 0x1a;
const TCL_CONNECT_MS = 1000;
const TCL_ANSWER_MS = 2000;
const WORD_BYTES = 4;
/** The most words one command reads. */
const TCL_MOST_WORDS = 1024;
/** Memory is fetched in pieces this long, so values that sit together come in one read. */
const PIECE_BYTES = 64;
/** The most fetches one answer may take, for a pointer that leads nowhere. */
const MOST_FETCHES = 64;

/** Reads some of the board's memory. */
export type ReadMemory = (
  address: number,
  length: number,
) => Promise<Uint8Array>;

/** A line for the debug console. */
export interface LiveLine {
  text: string;
  /** The runtime reported it: the app didn't log it. */
  report: boolean;
  /** Where it was logged, by the file's index in the debug file's files. */
  file?: number;
  line?: number;
}

/** What the app logged since the last read, and its state. The simulator answers its `live` request with the same. */
export interface LiveAnswer {
  lines: LiveLine[];
  /** Where the next read of the log starts, or null when the firmware keeps no lines. */
  position: number | null;
  lost?: boolean;
  /** The state when it was asked for: null when no app runs. */
  states?: LiveValue[] | null;
}

/** A connection to OpenOCD's Tcl port. */
export class TclLink {
  private readonly socket: Socket;
  private received: number[] = [];
  private waiting: {
    resolve(answer: string): void;
    reject(error: Error): void;
  } | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  private constructor(socket: Socket) {
    this.socket = socket;
    socket.on('data', chunk => {
      for (const byte of chunk) {
        if (byte !== TCL_END) {
          this.received.push(byte);
          continue;
        }
        const answer = Buffer.from(this.received).toString('utf8');
        this.received = [];
        const waiter = this.waiting;
        this.waiting = null;
        waiter?.resolve(answer);
      }
    });
    const ended = () => {
      this.closed = true;
      this.waiting?.reject(new Error("OpenOCD's Tcl port closed"));
      this.waiting = null;
    };
    socket.on('close', ended);
    socket.on('error', ended);
  }

  /**
   * Connects to the port.
   *
   * @param host  The host OpenOCD runs on.
   * @param port  Its Tcl port.
   *
   * @returns The link, or null when nothing listens there.
   */
  static open(host: string, port: number): Promise<TclLink | null> {
    return new Promise(resolve => {
      const socket = connect({host, port});
      const timer = setTimeout(() => {
        socket.destroy();
        resolve(null);
      }, TCL_CONNECT_MS);
      socket.once('connect', () => {
        clearTimeout(timer);
        socket.unref();
        resolve(new TclLink(socket));
      });
      socket.once('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
    });
  }

  get open(): boolean {
    return !this.closed;
  }

  /**
   * Runs a command.
   *
   * @param text  The command.
   *
   * @returns What OpenOCD answered.
   */
  command(text: string): Promise<string> {
    const answer = this.queue.then(
      () =>
        new Promise<string>((resolve, reject) => {
          if (this.closed) {
            reject(new Error("OpenOCD's Tcl port closed"));
            return;
          }
          const timer = setTimeout(() => {
            this.waiting = null;
            // A late answer would be taken for the next command's, so the link ends here.
            this.close();
            reject(new Error('OpenOCD did not answer'));
          }, TCL_ANSWER_MS);
          this.waiting = {
            resolve: found => {
              clearTimeout(timer);
              resolve(found);
            },
            reject: error => {
              clearTimeout(timer);
              reject(error);
            },
          };
          this.socket.write(
            Buffer.concat([Buffer.from(text), Buffer.from([TCL_END])]),
          );
        }),
    );
    this.queue = answer.catch(() => {});
    return answer;
  }

  /**
   * Reads memory, whole words at a time.
   *
   * @param address  Where.
   * @param length  How many bytes.
   *
   * @returns The bytes. It throws what OpenOCD says when it can't read them, as for a core that must halt first.
   */
  async read(address: number, length: number): Promise<Uint8Array> {
    const start = address - (address % WORD_BYTES);
    const words = Math.ceil((address + length - start) / WORD_BYTES);
    const bytes = new Uint8Array(words * WORD_BYTES);
    const view = new DataView(bytes.buffer);
    for (let done = 0; done < words; done += TCL_MOST_WORDS) {
      const count = Math.min(words - done, TCL_MOST_WORDS);
      const from = start + done * WORD_BYTES;
      const answer = (
        await this.command(`read_memory 0x${from.toString(16)} 32 ${count}`)
      ).trim();
      const values = answer.split(/\s+/);
      if (
        values.length !== count ||
        !values.every(value => /^0x[0-9a-f]+$/i.test(value))
      ) {
        throw new Error(answer || 'OpenOCD read nothing');
      }
      values.forEach((value, index) =>
        view.setUint32((done + index) * WORD_BYTES, Number(value), true),
      );
    }
    return bytes.subarray(address - start, address - start + length);
  }

  close(): void {
    this.closed = true;
    this.socket.destroy();
  }
}

/** Says which bytes a read needs that haven't been fetched. */
class Missing extends Error {
  readonly address: number;
  readonly length: number;

  constructor(address: number, length: number) {
    super(`0x${address.toString(16)} has not been read`);
    this.address = address;
    this.length = length;
  }
}

/** The pieces of the board's memory fetched for one answer. */
class Pieces implements Parts {
  readonly host = 'the board';
  private readonly pieces = new Map<number, Uint8Array>();

  /** Starts from pieces that never change. */
  constructor(kept: Map<number, Uint8Array>) {
    for (const [at, piece] of kept) {
      this.pieces.set(at, piece);
    }
  }

  part(address: number, length: number): Uint8Array {
    const first = address - (address % PIECE_BYTES);
    const piece = this.pieces.get(first);
    if (piece && address + length <= first + PIECE_BYTES) {
      return piece.subarray(address - first, address - first + length);
    }
    const bytes = new Uint8Array(length);
    for (let at = first; at < address + length; at += PIECE_BYTES) {
      const found = this.pieces.get(at);
      if (!found) {
        throw new Missing(address, length);
      }
      const from = Math.max(at, address);
      const to = Math.min(at + PIECE_BYTES, address + length);
      bytes.set(found.subarray(from - at, to - at), from - address);
    }
    return bytes;
  }

  has(at: number): boolean {
    return this.pieces.has(at);
  }

  get(at: number): Uint8Array | undefined {
    return this.pieces.get(at);
  }

  set(at: number, piece: Uint8Array): void {
    this.pieces.set(at, piece);
  }

  /** Where each piece starts. */
  starts(): number[] {
    return [...this.pieces.keys()];
  }
}

/** Runs of pieces that sit together, each a start and a length in bytes. */
function runs(starts: number[]): [number, number][] {
  const found: [number, number][] = [];
  for (const start of [...starts].sort((left, right) => left - right)) {
    const last = found[found.length - 1];
    if (last && last[0] + last[1] === start) {
      last[1] += PIECE_BYTES;
    } else {
      found.push([start, PIECE_BYTES]);
    }
  }
  return found;
}

/** Reads a board's log and state. */
export class BoardLive {
  private readonly descriptor: number;
  private readonly debugPath: string;
  private debugFile: DebugFile | null = null;
  private debugFileTime = 0;
  /** The descriptor's pieces: it is a constant of the firmware. */
  private readonly kept = new Map<number, Uint8Array>();
  /** The pieces the last answer read, which the next one fetches before it starts. */
  private plan: number[] = [];

  /**
   * @param descriptor  Where the runtime's descriptor (erb_debug) is.
   * @param debugPath  The app's debug file.
   */
  constructor(descriptor: number, debugPath: string) {
    this.descriptor = descriptor;
    this.debugPath = debugPath;
  }

  /** The debug file, read again when a build has written a new one. */
  private file(): DebugFile {
    const time = statSync(this.debugPath).mtimeMs;
    if (this.debugFile === null || time !== this.debugFileTime) {
      this.debugFile = readDebugFile(readFileSync(this.debugPath, 'utf8'));
      this.debugFileTime = time;
    }
    return this.debugFile;
  }

  private async fetch(
    pieces: Pieces,
    read: ReadMemory,
    starts: number[],
  ): Promise<void> {
    for (const [start, length] of runs(
      starts.filter(start => !pieces.has(start)),
    )) {
      const bytes = await read(start, length);
      for (let at = 0; at < length; at += PIECE_BYTES) {
        pieces.set(start + at, bytes.slice(at, at + PIECE_BYTES));
      }
    }
  }

  /** Does work that reads the pieces, fetching what it finds missing and starting it again. */
  private async reading<T>(
    pieces: Pieces,
    read: ReadMemory,
    work: () => T,
  ): Promise<T> {
    for (let fetches = 0; ; fetches++) {
      try {
        return work();
      } catch (error) {
        if (!(error instanceof Missing) || fetches >= MOST_FETCHES) {
          throw error;
        }
        const starts: number[] = [];
        const first = error.address - (error.address % PIECE_BYTES);
        for (
          let at = first;
          at < error.address + error.length;
          at += PIECE_BYTES
        ) {
          starts.push(at);
        }
        await this.fetch(pieces, read, starts);
      }
    }
  }

  /**
   * Reads what the app logged since a position, and its state.
   *
   * @param read  Reads the board's memory.
   * @param position  Where the last read of the log ended, or null for the first.
   * @param state  Whether to read the state.
   *
   * @returns The lines and the state. It throws when the memory can't be read.
   */
  async poll(
    read: ReadMemory,
    position: number | null,
    state: boolean,
  ): Promise<LiveAnswer> {
    const pieces = new Pieces(this.kept);
    await this.fetch(pieces, read, this.plan);
    const target = new Target(pieces);
    const runtime = await this.reading(
      pieces,
      read,
      () => new Runtime(target, this.descriptor),
    );
    for (
      let at = this.descriptor - (this.descriptor % PIECE_BYTES);
      at < this.descriptor + RUNTIME_BYTES;
      at += PIECE_BYTES
    ) {
      const piece = pieces.get(at);
      if (piece) {
        this.kept.set(at, piece);
      }
    }

    const answer: LiveAnswer = {lines: [], position: null};
    let logged: Drained | null = null;
    if (runtime.log) {
      // Each of the log's reads is a new one, in the order the ring is safe to read in.
      const reader = drainLog(runtime.log, position);
      let step = reader.next();
      while (!step.done) {
        step = reader.next(await read(...step.value));
      }
      logged = step.value;
      answer.position = logged.position;
      answer.lost = logged.lost;
    }

    let app: App | null = null;
    try {
      app = await this.reading(
        pieces,
        read,
        () => new App(runtime, this.file()),
      );
    } catch (error) {
      if (error instanceof Missing) {
        throw error;
      }
      // No app runs, or it is another build than the debug file's: its lines show without their places.
    }
    const panel = app?.panel;
    answer.lines = (logged?.lines ?? []).map(line => ({
      text: line.text,
      report: line.report,
      ...(panel ? loggedAt(panel, line) : null),
    }));
    if (state) {
      const running = app;
      answer.states = running
        ? await this.reading(pieces, read, () => liveState(running))
        : null;
    }
    this.plan = pieces.starts().filter(start => !this.kept.has(start));
    return answer;
  }
}
