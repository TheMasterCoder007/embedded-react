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

// The trace decoder over a ring written as the runtime writes it (ErbDebugTrace in erb_debug.h).

import {spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {
  readTrace,
  traceAnswer,
  traceItems,
  traceText,
} from '../aot-sim/trace.mts';
import type {TraceItem, TraceRead} from '../aot-sim/trace.mts';
import type {DebugFile} from '../aot/compiler/package/debug-file.mts';

const BUILD = 0x1234abcd;
const TRACE = 0x100;
const ENTRIES = 0x200;
const NONE = 0xffff;

const EVENT = 1;
const PASS = 2;
const EFFECT = 3;
const STATE = 4;
const NODE = 5;
const FAULT = 6;
const SUBSCRIBER = 7;
const HANDLER = 0;
const INPUT = 2;
const LOAD = 3;
const COUNT = 0x01;
const CUT_AFTER = 0x04;
const UPDATE_LOOP = 28;

const UPDATE_FUNCTION = 0;
const PRESS_FUNCTION = 1;
const EFFECT_FUNCTION = 2;

const file: DebugFile = {
  format: 3,
  buildId: BUILD,
  files: ['App.tsx'],
  nodeTypes: ['ER_NODE_VIEW', 'ER_NODE_TEXT'],
  panels: [
    {
      width: 240,
      height: 320,
      arenaBytes: 1024,
      regions: {},
      functions: [
        {
          name: 'the update',
          lines: [
            {offset: 0, line: 30, column: 5},
            {offset: 6, line: 34, column: 7},
          ],
          locals: [],
        },
        {
          name: 'onPress',
          lines: [
            {offset: 0, line: 18, column: 5},
            {offset: 3, line: 19, column: 7},
          ],
          locals: [],
        },
        {
          name: 'effect 1',
          lines: [{offset: 0, line: 12, column: 3}],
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
          offset: 16,
        },
        {
          name: 'label',
          storage: 'label',
          hidden: false,
          slot: 1,
          type: 'string',
          offset: 32,
          cap: 31,
        },
        {
          name: 'items',
          storage: 'items',
          hidden: false,
          slot: 2,
          type: 'list',
          offset: 64,
          fields: [{name: 'done', type: 'bool', offset: 0}],
        },
        {
          name: 'worked',
          storage: 'worked',
          hidden: true,
          slot: 3,
          type: 'int',
          offset: 128,
        },
      ],
      templates: [],
    },
  ],
} as unknown as DebugFile;

interface Entry {
  kind: number;
  detail?: number;
  function?: number;
  offset?: number;
  subject?: number;
  row?: number;
  extra?: number;
  before?: number | string;
  after?: number | string;
}

const value = (written: number | string | undefined): Uint8Array => {
  const bytes = new Uint8Array(8);
  if (typeof written === 'string') {
    bytes.set(Buffer.from(written).subarray(0, 8));
  } else if (written !== undefined) {
    new DataView(bytes.buffer).setInt32(0, written, true);
  }
  return bytes;
};

/** A ring of `capacity` entries the runtime has written `entries` to, in a memory to read it from. */
function ring(
  entries: Entry[],
  capacity: number,
  midWrite = false,
): Uint8Array {
  const memory = new Uint8Array(ENTRIES + capacity * 32);
  const view = new DataView(memory.buffer);
  view.setUint32(TRACE, entries.length, true);
  // Halted while the runtime wrote the next entry.
  view.setUint32(TRACE + 4, entries.length + (midWrite ? 1 : 0), true);
  view.setUint32(TRACE + 8, capacity, true);
  view.setUint32(TRACE + 12, BUILD, true);
  view.setUint16(TRACE + 16, 0, true);
  view.setUint16(TRACE + 18, 32, true);
  view.setUint32(TRACE + 20, ENTRIES, true);
  entries.forEach((entry, number) => {
    const at = ENTRIES + (number % capacity) * 32;
    memory.fill(0, at, at + 32);
    view.setUint8(at, entry.kind);
    view.setUint8(at + 1, entry.detail ?? 0);
    view.setUint16(at + 2, entry.function ?? NONE, true);
    view.setUint32(at + 4, entry.offset ?? 0, true);
    view.setUint16(at + 8, entry.subject ?? 0, true);
    view.setUint16(at + 10, entry.row ?? NONE, true);
    view.setUint32(at + 12, entry.extra ?? 0, true);
    memory.set(value(entry.before), at + 16);
    memory.set(value(entry.after), at + 24);
  });
  return memory;
}

function read(memory: Uint8Array): TraceRead {
  const reader = readTrace(TRACE);
  let step = reader.next();
  while (!step.done) {
    const [address, length] = step.value;
    step = reader.next(memory.slice(address, address + length));
  }
  return step.value;
}

const items = (entries: Entry[], capacity = 64): TraceItem[] =>
  traceItems(file, read(ring(entries, capacity)), status =>
    status === UPDATE_LOOP ? 'update loop' : `status ${status}`,
  );

const text = (found: TraceItem[]): string =>
  traceText(found, line => `${file.files[line.file]}:${line.line}`).join('\n');

const press: Entry[] = [
  {kind: EVENT, function: PRESS_FUNCTION, subject: HANDLER},
  {
    kind: STATE,
    function: PRESS_FUNCTION,
    offset: 4,
    subject: 0,
    before: 3,
    after: 4,
  },
  {
    kind: STATE,
    function: PRESS_FUNCTION,
    offset: 5,
    subject: 1,
    before: 'Heat',
    after: 'Cool',
  },
  {kind: PASS, function: UPDATE_FUNCTION, subject: 1},
  {kind: STATE, function: UPDATE_FUNCTION, offset: 2, subject: 3},
  {
    kind: NODE,
    function: UPDATE_FUNCTION,
    offset: 7,
    subject: 12,
    detail: 1,
    row: 0,
  },
  {
    kind: NODE,
    function: UPDATE_FUNCTION,
    offset: 2,
    subject: 9,
    detail: 0,
    row: 1,
  },
];

/** Whether python3 runs here, for the tests of gdb/erb.py. */
const hasPython = spawnSync('python3', ['--version']).status === 0;

// A stand-in for GDB's module: memory is read from the ring, and nothing else is there.
const DRIVER = `
import json, sys, types
gdb = types.ModuleType("gdb")
class GdbError(Exception): pass
class error(RuntimeError): pass
class MemoryError_(RuntimeError): pass
gdb.GdbError, gdb.error, gdb.MemoryError = GdbError, error, MemoryError_
class Command:
    def __init__(self, *args): pass
gdb.Command = Command
class Breakpoint: pass
gdb.Breakpoint = Breakpoint
for name in ["COMMAND_DATA", "COMMAND_STATUS", "COMMAND_BREAKPOINTS", "COMMAND_RUNNING", "COMMAND_STACK",
             "COMMAND_SUPPORT", "COMMAND_FILES", "COMPLETE_NONE", "COMPLETE_FILENAME", "WP_WRITE", "WP_ACCESS",
             "BP_WATCHPOINT", "BP_BREAKPOINT"]:
    setattr(gdb, name, 0)
class Registry:
    def connect(self, listener): pass
gdb.events = types.SimpleNamespace(stop=Registry(), cont=Registry(), new_objfile=Registry())
gdb.frame_filters = {}
class Void:
    def pointer(self): return types.SimpleNamespace(sizeof=4)
gdb.lookup_type = lambda name: Void()
gdb.execute = lambda command, to_string=False: "The target endianness is set automatically (currently little endian)"
def parse_and_eval(text): raise error("no symbol")
gdb.parse_and_eval = parse_and_eval
given = json.load(open(sys.argv[2]))
memory = bytes.fromhex(given["memory"])
class Inferior:
    def read_memory(self, address, length): return memory[address : address + length]
gdb.selected_inferior = lambda: Inferior()
sys.modules["gdb"] = gdb
namespace = {"__name__": "erb"}
exec(compile(open(sys.argv[1]).read(), sys.argv[1], "exec"), namespace)
namespace["debug_file"] = given["debugFile"]
reasons = {${UPDATE_LOOP}: "update loop"}
runtime = types.SimpleNamespace(trace=given["trace"], reason=lambda status: reasons.get(status, "status %d" % status))
print(json.dumps(namespace["trace_answer"](namespace["trace_items"](runtime, given.get("last")))))
`;

/**
 * What gdb/erb.py answers for a ring, under the stand-in.
 *
 * @param memory  The memory with the ring at TRACE.
 * @param last  The last events to take, as `erb trace N` does.
 *
 * @returns Its answer, as the adapter takes it.
 */
function scriptAnswer(memory: Uint8Array, last?: number): unknown {
  const folder = mkdtempSync(join(tmpdir(), 'erb-trace-'));
  writeFileSync(
    join(folder, 'input.json'),
    JSON.stringify({
      memory: Buffer.from(memory).toString('hex'),
      debugFile: file,
      trace: TRACE,
      last,
    }),
  );
  writeFileSync(join(folder, 'driver.py'), DRIVER);
  const run = spawnSync(
    'python3',
    [
      join(folder, 'driver.py'),
      fileURLToPath(new URL('../gdb/erb.py', import.meta.url)),
      join(folder, 'input.json'),
    ],
    {encoding: 'utf8'},
  );
  expect(run.stderr).toBe('');
  return JSON.parse(run.stdout);
}

describe('the update trace', () => {
  it('reads from the handler through the states it set to the nodes that changed, each with its line', () => {
    expect(text(items(press))).toBe(
      [
        'onPress  (App.tsx:18)',
        '  count 3 -> 4  (App.tsx:19)',
        '  label "Heat" -> "Cool"  (App.tsx:19)',
        '  update pass 1',
        '    text changed  (App.tsx:34)',
        '    view built  (App.tsx:30)',
      ].join('\n'),
    );
  });

  it("shows a list's rows, a row's field, a string cut short and the firmware's input", () => {
    const found = items([
      {kind: EVENT, subject: LOAD},
      {kind: EVENT, subject: INPUT, extra: 0},
      {kind: STATE, subject: 0, before: 4, after: 40},
      {
        kind: STATE,
        function: PRESS_FUNCTION,
        offset: 3,
        subject: 2,
        detail: COUNT,
        before: 1,
        after: 2,
      },
      {
        kind: STATE,
        function: PRESS_FUNCTION,
        offset: 3,
        subject: 2,
        row: 1,
        extra: 0,
        before: 0,
        after: 1,
      },
      {
        kind: STATE,
        function: PRESS_FUNCTION,
        offset: 3,
        subject: 1,
        detail: CUT_AFTER,
        before: 'none yet',
        after: 'a long label',
      },
    ]);
    expect(text(found)).toBe(
      [
        'load',
        'an input the firmware set',
        '  count 4 -> 40',
        '  items 1 row -> 2 rows  (App.tsx:19)',
        '  items[1].done false -> true  (App.tsx:19)',
        '  label "none yet" -> "a long l..."  (App.tsx:19)',
      ].join('\n'),
    );
  });

  it('keeps the entries the ring still holds once it has wrapped', () => {
    const entries = [...press, ...press];
    const found = read(ring(entries, 10));
    expect(found.entries).toHaveLength(10);
    expect(found.dropped).toBe(entries.length - 10);
    // A board halted while the runtime wrote the next entry has the oldest half overwritten.
    expect(read(ring(entries, 10, true)).entries).toHaveLength(9);
    expect(text(items(entries, 10)).split('\n')[0]).toBe(
      'an earlier event, whose start the ring no longer holds',
    );
  });

  it('folds an update loop to the effect and the state that keep each other going', () => {
    const loop: Entry[] = [{kind: EVENT, function: PRESS_FUNCTION}];
    for (let pass = 1; pass <= 50; pass++) {
      loop.push(
        {kind: PASS, function: UPDATE_FUNCTION, subject: pass},
        {kind: EFFECT, function: EFFECT_FUNCTION},
        {
          kind: STATE,
          function: EFFECT_FUNCTION,
          offset: 3,
          subject: 0,
          before: pass,
          after: pass + 1,
        },
      );
    }
    loop.push({
      kind: FAULT,
      function: EFFECT_FUNCTION,
      offset: 3,
      subject: UPDATE_LOOP,
    });
    expect(text(items(loop, 256))).toBe(
      [
        'onPress  (App.tsx:18)',
        '  update pass 1',
        '  effect 1  (App.tsx:12)',
        '    count 1 -> 2  (App.tsx:12)',
        '  the same again 49 times',
        '  fault: update loop  (App.tsx:12)',
        '  a loop: effect 1 sets count, which the update reads, and the update runs it again  (App.tsx:12)',
      ].join('\n'),
    );
  });

  it('folds an event that runs again and again', () => {
    const tick: Entry[] = [
      {kind: EVENT, function: PRESS_FUNCTION},
      {kind: PASS, function: UPDATE_FUNCTION, subject: 1},
    ];
    expect(text(items([...tick, ...tick, ...tick, ...tick]))).toBe(
      [
        'onPress  (App.tsx:18)',
        '  update pass 1',
        'the same again 3 times',
      ].join('\n'),
    );
  });

  it('shows each press of a button that counts, and folds the presses that do the same', () => {
    const presses: Entry[] = [];
    for (let count = 0; count < 3; count++) {
      presses.push(
        {kind: EVENT, function: PRESS_FUNCTION, subject: HANDLER},
        {
          kind: STATE,
          function: PRESS_FUNCTION,
          offset: 4,
          subject: 0,
          before: count,
          after: count + 1,
        },
      );
    }
    expect(text(items(presses))).toBe(
      [
        'onPress  (App.tsx:18)',
        '  count 0 -> 1  (App.tsx:19)',
        'onPress  (App.tsx:18)',
        '  count 1 -> 2  (App.tsx:19)',
        'onPress  (App.tsx:18)',
        '  count 2 -> 3  (App.tsx:19)',
      ].join('\n'),
    );
  });

  it("shows another component's handler of the same native event inside the event", () => {
    expect(
      text(
        items([
          {kind: EVENT, function: PRESS_FUNCTION, subject: HANDLER},
          {
            kind: STATE,
            function: PRESS_FUNCTION,
            offset: 4,
            subject: 0,
            before: 1,
            after: 2,
          },
          {kind: SUBSCRIBER, function: EFFECT_FUNCTION},
          {
            kind: STATE,
            function: EFFECT_FUNCTION,
            offset: 3,
            subject: 0,
            before: 2,
            after: 3,
          },
          {kind: PASS, function: UPDATE_FUNCTION, subject: 1},
        ]),
      ),
    ).toBe(
      [
        'onPress  (App.tsx:18)',
        '  count 1 -> 2  (App.tsx:19)',
        '  effect 1  (App.tsx:12)',
        '    count 2 -> 3  (App.tsx:12)',
        '  update pass 1',
      ].join('\n'),
    );
  });

  it('refuses a trace of another build', () => {
    const memory = ring(press, 8);
    new DataView(memory.buffer).setUint32(TRACE + 12, 7, true);
    expect(() => traceItems(file, read(memory), () => '')).toThrow(
      /build 00000007, but the debug file is build 1234abcd/,
    );
  });

  it('is read by gdb/erb.py as the simulator reads it', () => {
    if (!hasPython) {
      return;
    }
    const loop: Entry[] = [
      {kind: EVENT, subject: LOAD},
      ...press,
      {kind: SUBSCRIBER, function: EFFECT_FUNCTION},
    ];
    for (let pass = 1; pass <= 6; pass++) {
      loop.push(
        {kind: PASS, function: UPDATE_FUNCTION, subject: pass},
        {kind: EFFECT, function: EFFECT_FUNCTION},
        {
          kind: STATE,
          function: EFFECT_FUNCTION,
          offset: 3,
          subject: 0,
          before: pass,
          after: pass + 1,
        },
      );
    }
    loop.push({
      kind: FAULT,
      function: EFFECT_FUNCTION,
      offset: 3,
      subject: UPDATE_LOOP,
    });
    const memory = ring(loop, 64);
    const reason = (status: number) =>
      status === UPDATE_LOOP ? 'update loop' : `status ${status}`;
    const expected = traceAnswer(traceItems(file, read(memory), reason));

    expect(scriptAnswer(memory)).toEqual(expected);
  });

  it("gives gdb/erb.py's last events whole, not the fold's repeat", () => {
    if (!hasPython) {
      return;
    }
    const tick: Entry[] = [
      {kind: EVENT, function: PRESS_FUNCTION},
      {kind: PASS, function: UPDATE_FUNCTION, subject: 1},
    ];
    expect(
      scriptAnswer(ring([...tick, ...tick, ...tick, ...tick], 64), 1),
    ).toEqual([
      {
        kind: 'event',
        text: 'onPress',
        file: 0,
        line: 18,
        children: [{kind: 'pass', text: 'update pass 1'}],
      },
    ]);
  });
});
