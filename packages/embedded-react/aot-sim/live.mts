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

// What a debug session shows of an app while it runs: the lines it logged, from the ring the runtime keeps them in
// (ErbDebugLog in erb_debug.h), and its state. The simulator reads them from its own memory, and the debug adapter
// from a board's.

import {
  DebugError,
  Fields,
  FieldPlace,
  NO_FUNCTION,
  Place,
  Row,
  Rows,
  Unreadable,
  settled,
  show,
  stateTree,
  statementLine,
  typeName,
} from './values.mts';
import type {App, Found, Line, Value} from './values.mts';
import type {DebugPanel} from '../aot/compiler/package/debug-file.mts';

const LOG_FIELDS_BYTES = 16;
const LOG_FIRST_AT = 4;
const LOG_HEADER_BYTES = 8;
const LOG_REPORT = 0x8000;
/** Rows of a list the live state shows. */
const MOST_LIVE_ROWS = 16;

/** A line the app logged, or a report of the runtime's. */
export interface LoggedLine {
  text: string;
  /** The runtime reported it: the app didn't log it. */
  report: boolean;
  /** The function and instruction that logged it, or NO_FUNCTION. */
  function: number;
  offset: number;
}

/** What a read of the log found. */
export interface Drained {
  lines: LoggedLine[];
  /** Where the next read starts: null before the first. */
  position: number;
  /** Lines were overwritten before they were read. */
  lost: boolean;
}

/** A read the log's reader asks for: it is answered with the bytes. */
export type LogRead = [address: number, length: number];

const decoder = new TextDecoder('utf-8');

/** Whether a count is past another, for counts that wrap. */
const isPast = (count: number, other: number): boolean =>
  ((count - other) | 0) > 0;

/**
 * Reads the lines logged since a position. It yields each read of memory it needs and takes the bytes, so the
 * simulator answers from its memory and the adapter from a board's, a read at a time.
 *
 * @param log  Where the runtime's ErbDebugLog is.
 * @param position  Where the last read ended, or null to take every line the ring holds.
 *
 * @returns The lines, and where the next read starts.
 */
export function* drainLog(
  log: number,
  position: number | null,
): Generator<LogRead, Drained, Uint8Array> {
  const fields = yield [log, LOG_FIELDS_BYTES];
  const view = new DataView(fields.buffer, fields.byteOffset, LOG_FIELDS_BYTES);
  const written = view.getUint32(0, true);
  const first = view.getUint32(LOG_FIRST_AT, true);
  const capacity = view.getUint32(8, true);
  const data = view.getUint32(12, true);
  const lost = position !== null && isPast(first, position);
  const start = position === null || lost ? first : position;
  const count = (written - start) >>> 0;
  if (capacity === 0 || count > capacity) {
    // Not a ring this reads, or one caught between two writes: the next read starts over.
    return {lines: [], position: first, lost};
  }
  if (count === 0) {
    return {lines: [], position: start, lost};
  }
  const from = start % capacity;
  const head = Math.min(count, capacity - from);
  const bytes = new Uint8Array(count);
  bytes.set((yield [data + from, head]).subarray(0, head));
  if (count > head) {
    bytes.set((yield [data, count - head]).subarray(0, count - head), head);
  }
  // The runtime moves `first` before it overwrites a line, so one that passed the start says the bytes may be torn.
  const after = yield [log + LOG_FIRST_AT, 4];
  const firstAfter = new DataView(after.buffer, after.byteOffset, 4).getUint32(
    0,
    true,
  );
  if (isPast(firstAfter, start)) {
    return {lines: [], position: firstAfter, lost: true};
  }
  const lines: LoggedLine[] = [];
  const read = new DataView(bytes.buffer);
  let at = 0;
  while (at + LOG_HEADER_BYTES <= count) {
    const lengthAndFlags = read.getUint16(at + 2, true);
    const length = lengthAndFlags & ~LOG_REPORT;
    if (at + LOG_HEADER_BYTES + length > count) {
      break;
    }
    lines.push({
      text: decoder.decode(
        bytes.subarray(at + LOG_HEADER_BYTES, at + LOG_HEADER_BYTES + length),
      ),
      report: (lengthAndFlags & LOG_REPORT) !== 0,
      function: read.getUint16(at, true),
      offset: read.getUint32(at + 4, true),
    });
    at += LOG_HEADER_BYTES + length;
  }
  return {lines, position: (start + at) >>> 0, lost};
}

/**
 * The source line that logged a line.
 *
 * @param panel  The layout the app runs.
 * @param logged  The line.
 *
 * @returns Its file and line, or null for a line no statement logged.
 */
export function loggedAt(panel: DebugPanel, logged: LoggedLine): Line | null {
  return logged.function === NO_FUNCTION
    ? null
    : statementLine(panel, logged.function, logged.offset).line;
}

/** A value of the app's state, as the Live State view shows it. */
export interface LiveValue {
  name: string;
  value: string;
  type: string;
  /** An object's fields, a row's, or a list's first rows. */
  children?: LiveValue[];
}

function liveValue(name: string, found: Found): LiveValue {
  let value: Value;
  try {
    value = settled(found);
  } catch (error) {
    if (!(error instanceof DebugError)) {
      throw error;
    }
    // A value caught while the app writes it.
    value = new Unreadable(`<${error.message}>`);
  }
  const shown: LiveValue = {
    name,
    value: show(value),
    type: found instanceof Place && found.kind ? found.kind : typeName(value),
  };
  if (value instanceof Fields || value instanceof Row) {
    const members = (value instanceof Row ? value.tree() : value).members;
    shown.children = [...members].map(([member, inner]) =>
      liveValue(member, inner),
    );
  } else if (value instanceof Rows) {
    const rows: (Row | FieldPlace)[] = value.children(0, MOST_LIVE_ROWS);
    shown.children = rows.map((row, number) => liveValue(`[${number}]`, row));
    if (value.count > rows.length) {
      shown.children.push({
        name: '…',
        value: `${value.count - rows.length} more`,
        type: '',
      });
    }
  }
  return shown;
}

/**
 * The app's state as it is now.
 *
 * @param app  The running app.
 *
 * @returns Each state, an object's fields and a list's rows under it.
 */
export function liveState(app: App): LiveValue[] {
  const tree = stateTree(app, () => {});
  return [...tree.members].map(([name, found]) => liveValue(name, found));
}
