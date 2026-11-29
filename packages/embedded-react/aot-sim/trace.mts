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

// What each event did, from the ring the runtime keeps it in (ErbDebugTrace in erb_debug.h): the handler that ran,
// each state it set with the old and new value, each update pass and the nodes it changed, and each effect. The
// simulator reads it from its own memory and the debug adapter from a board's; gdb/erb.py prints it the same way.

import {
  DebugError,
  NO_FUNCTION,
  buildHex,
  readTyped,
  show,
  stateLabels,
  statementLine,
  statements,
} from './values.mts';
import type {Line} from './values.mts';
import type {
  DebugFile,
  DebugPanel,
  DebugState,
} from '../aot/compiler/package/debug-file.mts';

const HEADER_BYTES = 24;
const WRITING_AT = 4;
const ENTRIES_AT = 20;
const ENTRY_BYTES = 32;
const VALUE_BYTES = 8;

const KIND_EVENT = 1;
const KIND_PASS = 2;
const KIND_EFFECT = 3;
const KIND_STATE = 4;
const KIND_NODE = 5;
const KIND_FAULT = 6;
const KIND_SUBSCRIBER = 7;

const CAUSE_HANDLER = 0;
const CAUSE_UPDATE = 1;
const CAUSE_INPUT = 2;
const CAUSE_LOAD = 3;

const DETAIL_COUNT = 0x01;
const DETAIL_CUT_BEFORE = 0x02;
const DETAIL_CUT_AFTER = 0x04;
const NO_ROW = 0xffff;
const UPDATE_LOOP = 28;

const CHANGES = ['changed', 'built', 'removed', 'redrawn'];
/** The most units a repeat folds together: an update pass and the effects it queued. */
const MOST_PERIOD = 8;
/** A block is folded when it runs this many times in a row. */
const LEAST_REPEATS = 3;

/** One entry of the ring. */
export interface TraceEntry {
  kind: number;
  detail: number;
  function: number;
  offset: number;
  subject: number;
  row: number;
  extra: number;
  before: Uint8Array;
  after: Uint8Array;
}

/** What a read of the ring found. */
export interface TraceRead {
  /** The package the entries are of, and its layout. */
  buildId: number;
  panel: number;
  entries: TraceEntry[];
  /** Entries since the load that the ring no longer holds. */
  dropped: number;
}

/** A read the reader asks for: it is answered with the bytes. */
export type TraceMemoryRead = [address: number, length: number];

/** A thing an event did, as the trace shows it. */
export interface TraceItem {
  kind:
    | 'event'
    | 'handler'
    | 'pass'
    | 'effect'
    | 'state'
    | 'node'
    | 'fault'
    | 'repeat'
    | 'note';
  /** What it says: `onPress`, `count 3 -> 4`, `update pass 1`, `text changed`. */
  text: string;
  /** The source line it was done at, by the file's index in the debug file's files. */
  line?: Line;
  children?: TraceItem[];
}

/**
 * Reads the ring. It yields each read of memory it needs and takes the bytes, so the simulator answers from its
 * memory and the adapter from a board's.
 *
 * @param trace  Where the runtime's ErbDebugTrace is.
 *
 * @returns The entries it holds, oldest first.
 */
export function* readTrace(
  trace: number,
): Generator<TraceMemoryRead, TraceRead, Uint8Array> {
  const header = yield [trace, HEADER_BYTES];
  const view = new DataView(header.buffer, header.byteOffset, HEADER_BYTES);
  const written = view.getUint32(0, true);
  const capacity = view.getUint32(8, true);
  const buildId = view.getUint32(12, true);
  const panel = view.getUint16(16, true);
  const entryBytes = view.getUint16(18, true);
  const entries = view.getUint32(ENTRIES_AT, true);
  if (capacity === 0 || entryBytes !== ENTRY_BYTES) {
    throw new DebugError(
      `the trace's entries are ${entryBytes} bytes, but this debugger reads ${ENTRY_BYTES}`,
    );
  }
  const data = yield [entries, capacity * ENTRY_BYTES];
  // An entry the runtime started while the ring was read, or before a halt, overwrote those before it.
  const again = yield [trace + WRITING_AT, 4];
  const writing = new DataView(again.buffer, again.byteOffset, 4).getUint32(
    0,
    true,
  );
  const first = Math.max(0, written - capacity, writing - capacity);
  const found: TraceEntry[] = [];
  const read = new DataView(data.buffer, data.byteOffset, data.byteLength);
  for (let number = first; number < written; number++) {
    const at = (number % capacity) * ENTRY_BYTES;
    found.push({
      kind: read.getUint8(at),
      detail: read.getUint8(at + 1),
      function: read.getUint16(at + 2, true),
      offset: read.getUint32(at + 4, true),
      subject: read.getUint16(at + 8, true),
      row: read.getUint16(at + 10, true),
      extra: read.getUint32(at + 12, true),
      before: data.slice(at + 16, at + 16 + VALUE_BYTES),
      after: data.slice(at + 24, at + 24 + VALUE_BYTES),
    });
  }
  return {buildId, panel, entries: found, dropped: first};
}

/** A string's first bytes, with ... when the runtime cut it. */
function textOf(bytes: Uint8Array, cut: boolean): string {
  const end = bytes.indexOf(0);
  const text = new TextDecoder('utf-8').decode(
    bytes.subarray(0, end >= 0 ? end : bytes.length),
  );
  return JSON.stringify(text).slice(0, -1) + (cut ? '..."' : '"');
}

/** A value of a state or a row's field as the trace shows it. */
function valueText(
  type: string,
  bytes: Uint8Array,
  cut: boolean,
  values?: string[],
): string {
  if (type === 'string') {
    return textOf(bytes, cut);
  }
  const padded = new Uint8Array(VALUE_BYTES);
  padded.set(bytes);
  return show(readTyped(type, padded, 0, undefined, values));
}

/** What a state entry says, or null for a slot that is no state of the app's. */
function stateText(
  panel: DebugPanel,
  labels: Map<string, string>,
  entry: TraceEntry,
): string | null {
  const state: DebugState | undefined = panel.states.find(
    candidate => candidate.slot === entry.subject,
  );
  if (!state || state.hidden) {
    return null;
  }
  const label = labels.get(state.storage) ?? state.storage;
  const cutBefore = (entry.detail & DETAIL_CUT_BEFORE) !== 0;
  const cutAfter = (entry.detail & DETAIL_CUT_AFTER) !== 0;
  if (entry.detail & DETAIL_COUNT) {
    const rows = (bytes: Uint8Array) => {
      const count = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(
        0,
        true,
      );
      return `${count} ${count === 1 ? 'row' : 'rows'}`;
    };
    return `${label} ${rows(entry.before)} -> ${rows(entry.after)}`;
  }
  if (entry.row !== NO_ROW) {
    const field = state.fields?.[entry.extra];
    if (!field) {
      return `${label}[${entry.row}] changed`;
    }
    const values = (field as {values?: string[]}).values;
    return `${label}[${entry.row}].${field.name} ${valueText(field.type, entry.before, cutBefore, values)} -> ${valueText(field.type, entry.after, cutAfter, values)}`;
  }
  return `${label} ${valueText(state.type, entry.before, cutBefore, state.values)} -> ${valueText(state.type, entry.after, cutAfter, state.values)}`;
}

/** The line of an instruction, or of a function's first statement. */
function lineAt(
  panel: DebugPanel,
  functionIndex: number,
  offset: number | null,
): Line | undefined {
  if (functionIndex === NO_FUNCTION) {
    return undefined;
  }
  if (offset === null) {
    return statements(panel, functionIndex)[0]?.line;
  }
  return statementLine(panel, functionIndex, offset).line ?? undefined;
}

function functionName(panel: DebugPanel, functionIndex: number): string {
  return panel.functions[functionIndex]?.name || `function ${functionIndex}`;
}

/**
 * What a unit is for folding: its kind and texts, with the values left out when `loose`, so a loop's passes match.
 */
function shape(item: TraceItem, loose: boolean): string {
  const text =
    loose && item.kind === 'state'
      ? item.text.replace(/ .*$/, '')
      : loose && item.kind === 'pass'
        ? 'pass'
        : item.text;
  const line = item.line ? `${item.line.file}:${item.line.line}` : '';
  return `${item.kind}|${text}|${line}|${(item.children ?? []).map(child => shape(child, loose)).join(',')}`;
}

/**
 * Folds a block of items that runs again and again: it is shown once, then how many more times it ran.
 *
 * @param items  The items, in order.
 * @param loose  Whether blocks match whatever values they set, as a loop's passes do. Events match only when they
 *               set the same values, so each press of a button that counts shows.
 * @param repeated  Called with each block that was folded.
 *
 * @returns The items with the repeats folded.
 */
function fold(
  items: TraceItem[],
  loose: boolean,
  repeated: (block: TraceItem[]) => unknown = () => {},
): TraceItem[] {
  const shapes = items.map(item => shape(item, loose));
  const folded: TraceItem[] = [];
  let at = 0;
  while (at < items.length) {
    let best: {period: number; repeats: number} | null = null;
    for (
      let period = 1;
      period <= MOST_PERIOD && at + period * LEAST_REPEATS <= items.length;
      period++
    ) {
      let repeats = 1;
      while (
        at + (repeats + 1) * period <= items.length &&
        shapes
          .slice(at + repeats * period, at + (repeats + 1) * period)
          .every((found, index) => found === shapes[at + index])
      ) {
        repeats++;
      }
      if (
        repeats >= LEAST_REPEATS &&
        (!best || repeats * period > best.repeats * best.period)
      ) {
        best = {period, repeats};
      }
    }
    if (!best) {
      folded.push(items[at]);
      at++;
      continue;
    }
    const block = items.slice(at, at + best.period);
    folded.push(...block);
    const more = best.repeats - 1;
    folded.push({
      kind: 'repeat',
      text: `the same again ${more} ${more === 1 ? 'time' : 'times'}`,
    });
    repeated(block);
    at += best.period * best.repeats;
  }
  return folded;
}

/** Says which effects of a block that loops set which states. */
function loopNote(block: TraceItem[]): TraceItem | null {
  const effect = block.find(
    item =>
      item.kind === 'effect' &&
      item.children?.some(child => child.kind === 'state'),
  );
  if (!effect) {
    return null;
  }
  const names = [
    ...new Set(
      effect
        .children!.filter(child => child.kind === 'state')
        .map(child => child.text.replace(/[ [].*$/, '')),
    ),
  ];
  return {
    kind: 'note',
    text: `a loop: ${effect.text} sets ${names.join(', ')}, which the update reads, and the update runs it again`,
    line: effect.line,
  };
}

/**
 * What each event did, oldest first, as the trace shows it.
 *
 * @param file  The app's debug file.
 * @param read  The ring's entries.
 * @param reason  An ErbStatus's reason, for a fault.
 *
 * @returns The events, each with what it did under it.
 */
export function traceItems(
  file: DebugFile,
  read: TraceRead,
  reason: (status: number) => string,
): TraceItem[] {
  if (read.buildId !== file.buildId >>> 0) {
    throw new DebugError(
      `the trace is of build ${buildHex(read.buildId)}, but the debug file is build ${buildHex(file.buildId)}`,
    );
  }
  const panel = file.panels[read.panel];
  if (!panel) {
    throw new DebugError(
      `the trace is of layout ${read.panel}, but the debug file has ${file.panels.length}`,
    );
  }
  const labels = stateLabels(panel);
  const nodeType = (number: number) =>
    (file.nodeTypes?.[number] || `type ${number}`)
      .replace(/^ER_NODE_/, '')
      .toLowerCase();

  const events: TraceItem[] = [];
  /** The events that ended in an update loop. */
  const looped = new Set<TraceItem>();
  // The event the entries are of, and what a state or a node goes under: the event, its pass or its effect.
  const at: {event: TraceItem | null; under: TraceItem | null} = {
    event: null,
    under: null,
  };
  const start = (item: TraceItem): TraceItem => {
    events.push(item);
    at.event = item;
    at.under = item;
    return item;
  };
  // Entries before the first event the ring holds are of one whose start was overwritten.
  const current = (): TraceItem =>
    at.event ??
    start({
      kind: 'event',
      text: 'an earlier event, whose start the ring no longer holds',
      children: [],
    });
  const add = (item: TraceItem, into: TraceItem | null): void => {
    (into ?? current()).children!.push(item);
  };

  for (const entry of read.entries) {
    switch (entry.kind) {
      case KIND_EVENT: {
        const text =
          entry.subject === CAUSE_HANDLER
            ? functionName(panel, entry.function)
            : entry.subject === CAUSE_INPUT
              ? 'an input the firmware set'
              : entry.subject === CAUSE_LOAD
                ? 'load'
                : entry.subject === CAUSE_UPDATE
                  ? 'update'
                  : `event ${entry.subject}`;
        start({
          kind: 'event',
          text,
          line:
            entry.subject === CAUSE_HANDLER
              ? lineAt(panel, entry.function, null)
              : undefined,
          children: [],
        });
        break;
      }
      case KIND_PASS:
      case KIND_EFFECT:
      case KIND_SUBSCRIBER: {
        const item: TraceItem =
          entry.kind === KIND_PASS
            ? {kind: 'pass', text: `update pass ${entry.subject}`, children: []}
            : entry.kind === KIND_SUBSCRIBER
              ? {
                  // Another component's handler of the same native event.
                  kind: 'handler',
                  text: functionName(panel, entry.function),
                  line: lineAt(panel, entry.function, null),
                  children: [],
                }
              : {
                  kind: 'effect',
                  // The compiler names it: `effect 2`, `mount effect 1`.
                  text: functionName(panel, entry.function),
                  line: lineAt(panel, entry.function, null),
                  children: [],
                };
        add(item, current());
        at.under = item;
        break;
      }
      case KIND_STATE: {
        const text = stateText(panel, labels, entry);
        if (text !== null) {
          add(
            {
              kind: 'state',
              text,
              line: lineAt(panel, entry.function, entry.offset),
            },
            at.under,
          );
        }
        break;
      }
      case KIND_NODE:
        add(
          {
            kind: 'node',
            text: `${nodeType(entry.detail)} ${CHANGES[entry.row] ?? 'changed'}`,
            line: lineAt(panel, entry.function, entry.offset),
          },
          at.under,
        );
        break;
      case KIND_FAULT: {
        const event = current();
        add(
          {
            kind: 'fault',
            text: `fault: ${reason(entry.subject)}`,
            line: lineAt(panel, entry.function, entry.offset),
          },
          event,
        );
        if (entry.subject === UPDATE_LOOP) {
          looped.add(event);
        }
        break;
      }
    }
  }

  for (const found of events) {
    const blocks: TraceItem[][] = [];
    found.children = fold(found.children!, true, block => blocks.push(block));
    const loop = blocks.map(loopNote).find(note => note !== null);
    for (const child of found.children) {
      if (child.children && !child.children.length) {
        delete child.children;
      }
    }
    if (loop && looped.has(found)) {
      found.children.push(loop);
    }
    if (!found.children.length) {
      delete found.children;
    }
  }
  return fold(events, false);
}

/**
 * The trace as text, an item a line and each one's children indented under it.
 *
 * @param items  The items.
 * @param shown  How a line is shown: `App.tsx:41`.
 *
 * @returns The lines.
 */
export function traceText(
  items: TraceItem[],
  shown: (line: Line) => string,
): string[] {
  const lines: string[] = [];
  const walk = (list: TraceItem[], depth: number) => {
    for (const item of list) {
      lines.push(
        `${'  '.repeat(depth)}${item.text}${item.line ? `  (${shown(item.line)})` : ''}`,
      );
      walk(item.children ?? [], depth + 1);
    }
  };
  walk(items, 0);
  return lines;
}

/** An item as the debug adapter takes it, from the simulator and from gdb/erb.py alike. */
export interface AnsweredItem {
  kind: TraceItem['kind'];
  text: string;
  /** Its line: the file by its index in the debug file's files. */
  file?: number;
  line?: number;
  children?: AnsweredItem[];
}

/**
 * The trace as the debug adapter takes it.
 *
 * @param items  The items.
 *
 * @returns Them with each line as its file's index and its line.
 */
export function traceAnswer(items: TraceItem[]): AnsweredItem[] {
  return items.map(item => ({
    kind: item.kind,
    text: item.text,
    ...(item.line ? {file: item.line.file, line: item.line.line} : {}),
    ...(item.children?.length ? {children: traceAnswer(item.children)} : {}),
  }));
}
