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
import {createServer, type Server} from 'node:net';
import {BoardLive, TclLink} from '../debug-live.mts';
import {Board, DESCRIPTOR, LOG_BYTES, LOG_LINE} from './board-memory.mts';

/** A stand-in for OpenOCD's Tcl port, which reads a board. */
function tclServer(board: Board): Promise<{server: Server; port: number}> {
  return new Promise(resolve => {
    const server = createServer(socket => {
      let received = '';
      socket.on('data', async chunk => {
        received += chunk.toString('utf8');
        for (;;) {
          const end = received.indexOf('\x1a');
          if (end < 0) break;
          const command = received.slice(0, end);
          received = received.slice(end + 1);
          const [, address, count] =
            /^read_memory (0x[0-9a-f]+) 32 (\d+)$/.exec(command) ?? [];
          let answer = `invalid command name "${command}"`;
          if (address && !board.running) {
            const bytes = Buffer.from(
              await board.read(Number(address), Number(count) * 4),
            );
            answer = Array.from(
              {length: Number(count)},
              (_, index) => `0x${bytes.readUInt32LE(index * 4).toString(16)}`,
            ).join(' ');
          } else if (address) {
            answer = 'Target not halted\nfailed to read memory';
          }
          socket.write(`${answer}\x1a`);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({server, port: typeof address === 'object' ? address!.port : 0});
    });
  });
}

describe('reading a board while it runs', () => {
  it("reads the lines the app logged, each with its line, and the app's state", async () => {
    const board = new Board();
    const live = new BoardLive(DESCRIPTOR, board.debugFile());
    board.log('bump 1 from 0');
    board.log('text cut short at its cap', true);
    const first = await live.poll(board.read, null, true);
    expect(first.lines).toEqual([
      {text: 'bump 1 from 0', report: false, file: 0, line: LOG_LINE},
      {text: 'text cut short at its cap', report: true},
    ]);
    expect(first.states).toEqual([
      {name: 'count', value: '0', type: 'int'},
      {name: 'label', value: '"none yet"', type: 'string'},
    ]);

    board.setCount(3);
    board.setLabel('last up at 3');
    board.log('bump 1 from 2');
    board.reads.length = 0;
    const second = await live.poll(board.read, first.position, true);
    expect(second.lines.map(line => line.text)).toEqual(['bump 1 from 2']);
    expect(second.states?.map(state => state.value)).toEqual([
      '3',
      '"last up at 3"',
    ]);
    // The descriptor is kept, and what the first read found it needed comes in a read each.
    expect(board.reads.some(([address]) => address === DESCRIPTOR)).toBe(false);
    expect(board.reads.length).toBeLessThanOrEqual(6);
    expect((await live.poll(board.read, second.position, false)).lines).toEqual(
      [],
    );
  });

  it('says when lines were overwritten before they were read, and reads on from the oldest kept', async () => {
    const board = new Board();
    const live = new BoardLive(DESCRIPTOR, board.debugFile());
    board.log('one');
    const first = await live.poll(board.read, null, false);
    for (let number = 0; number < LOG_BYTES / 4; number++) {
      board.log(`line ${number}`);
    }
    const second = await live.poll(board.read, first.position, false);
    expect(second.lost).toBe(true);
    expect(second.lines.at(-1)?.text).toBe(`line ${LOG_BYTES / 4 - 1}`);
    expect(second.lines.length).toBeGreaterThan(1);
    expect(second.lines.every(line => /^line \d+$/.test(line.text))).toBe(true);
  });

  it('drops what it read when the runtime overwrote it meanwhile', async () => {
    const board = new Board();
    const live = new BoardLive(DESCRIPTOR, board.debugFile());
    board.log('one');
    await live.poll(board.read, null, false);
    board.log('two');
    let logged = false;
    const read = async (address: number, length: number) => {
      const bytes = await board.read(address, length);
      // The app logs a ring's worth right after the reader has taken the line.
      if (!logged && length === 'two'.length + 8) {
        logged = true;
        for (let number = 0; number < 8; number++) board.log('later');
      }
      return bytes;
    };
    const torn = await live.poll(read, 'one'.length + 8, false);
    expect(torn).toMatchObject({lines: [], lost: true});
    const after = await live.poll(board.read, torn.position, false);
    expect(after.lines.every(line => line.text === 'later')).toBe(true);
  });

  it('has no state when no app runs, and no log position for a firmware that keeps none', async () => {
    const board = new Board();
    board.log('one');
    board.unload();
    const live = new BoardLive(DESCRIPTOR, board.debugFile());
    const ended = await live.poll(board.read, null, true);
    expect(ended.states).toBeNull();
    expect(ended.lines).toEqual([{text: 'one', report: false}]);

    const bare = new Board();
    bare.dropLog();
    const none = await new BoardLive(DESCRIPTOR, bare.debugFile()).poll(
      bare.read,
      null,
      true,
    );
    expect(none.position).toBeNull();
    expect(none.states?.[0]).toEqual({name: 'count', value: '0', type: 'int'});
  });

  it("reads through OpenOCD's Tcl port, and says what OpenOCD says when it can't", async () => {
    const board = new Board();
    board.running = false;
    const {server, port} = await tclServer(board);
    const tcl = (await TclLink.open('127.0.0.1', port))!;
    const live = new BoardLive(DESCRIPTOR, board.debugFile());
    board.log('bump 1 from 0');
    const read = (address: number, length: number) => tcl.read(address, length);
    const answer = await live.poll(read, null, true);
    expect(answer.lines[0]).toMatchObject({
      text: 'bump 1 from 0',
      line: LOG_LINE,
    });
    expect(answer.states?.[1].value).toBe('"none yet"');
    // A read that starts and ends inside words takes the words whole.
    expect([...(await tcl.read(DESCRIPTOR + 1, 3))]).toEqual([
      0x52, 0x42, 0x44,
    ]);

    board.running = true;
    await expect(live.poll(read, answer.position, true)).rejects.toThrow(
      'Target not halted',
    );
    tcl.close();
    server.close();
    expect(await TclLink.open('127.0.0.1', port)).toBeNull();
  });
});
