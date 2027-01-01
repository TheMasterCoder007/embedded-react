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

// What the Flow A dev loop reads from the board's log lines.

import {describe, it, expect} from 'vitest';
import {awaitPushReply, parsePushReply, refusesLoad} from '../dev-device.mts';
import type {PushOutcome} from '../dev-device.mts';

const FRAME_BYTES = 3_400_000;

describe('parsePushReply', () => {
  it('reads a load', () => {
    expect(
      parsePushReply(
        'I (5120) er-hotreload: hot reload: ok (1234 bytes; 2600 KB PSRAM free; 40 nodes)',
        FRAME_BYTES,
      ),
    ).toBe('ok');
  });

  it('tells a pack the board does not hold from other refusals', () => {
    expect(
      parsePushReply(
        "hot reload: built against an asset pack this firmware doesn't keep (1234 bytes)",
        FRAME_BYTES,
      ),
    ).toBe('otherassets');
    expect(
      parsePushReply('hot reload: app load failed (1234 bytes)', FRAME_BYTES),
    ).toBe('rejected');
  });

  it('tells a board with no framework from other refusals', () => {
    expect(
      parsePushReply(
        'hot reload: needs the framework, which no container has loaded (1234 bytes)',
        FRAME_BYTES,
      ),
    ).toBe('novendor');
  });

  it('tells a board whose whole app failed to start from other refusals', () => {
    expect(
      parsePushReply(
        'hot reload: needs the whole app, as the last one failed to start (1234 bytes)',
        FRAME_BYTES,
      ),
    ).toBe('failedapp');
  });

  it('reads an overflow of the frame in flight as too large', () => {
    expect(
      parsePushReply(
        `W (900) er-hotreload: dropped frame: payload exceeds buffer (${FRAME_BYTES} bytes, buffer 524288)`,
        FRAME_BYTES,
      ),
    ).toBe('toolarge');
  });

  it('takes an overflow of another length for a drop', () => {
    expect(
      parsePushReply(
        'dropped frame: payload exceeds buffer (4294967295 bytes, buffer 524288)',
        FRAME_BYTES,
      ),
    ).toBe('dropped');
    expect(
      parsePushReply('dropped frame: transport CRC mismatch', FRAME_BYTES),
    ).toBe('dropped');
  });

  it('ignores other logs', () => {
    expect(
      parsePushReply('I (100) er-hotreload: rx 256 KB', FRAME_BYTES),
    ).toBeNull();
  });
});

describe('awaitPushReply', () => {
  const later = () => {
    let finish = () => {};
    const sending = new Promise<void>(resolve => (finish = resolve));
    return {sending, finish};
  };

  it('waits for the frame to finish going out before the whole app', async () => {
    const {sending, finish} = later();
    let settled = false;
    const reply = awaitPushReply(
      sending,
      Promise.resolve<PushOutcome>('toolarge'),
    ).then(outcome => {
      settled = true;
      return outcome;
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    finish();
    expect(await reply).toBe('toolarge');
  });

  it('returns other replies without waiting', async () => {
    const {sending} = later();
    expect(
      await awaitPushReply(sending, Promise.resolve<PushOutcome>('timeout')),
    ).toBe('timeout');
  });
});

describe('refusesLoad', () => {
  const ASKS_FOR_WHOLE_APP = [
    "hot reload: built against an asset pack this firmware doesn't keep (1234 bytes)",
    'hot reload: needs the framework, which no container has loaded (1234 bytes)',
    'hot reload: needs the whole app, as the last one failed to start (1234 bytes)',
  ];

  it('takes a failed load as final for a code save and a package', () => {
    const line = 'hot reload: app load failed (1234 bytes)';
    expect(refusesLoad(line, false)).toBe(true);
    expect(refusesLoad(line, true)).toBe(true);
  });

  it('takes a request for the whole app as final only for a package', () => {
    for (const line of ASKS_FOR_WHOLE_APP) {
      expect(refusesLoad(line, false)).toBe(false);
      expect(refusesLoad(line, true)).toBe(true);
    }
  });

  it('leaves a load, a dropped frame and a log line alone', () => {
    for (const line of [
      'hot reload: ok (1234 bytes)',
      'dropped frame: bad crc',
      'I (5120) js: React mounted at 800x480',
    ]) {
      expect(refusesLoad(line, false)).toBe(false);
      expect(refusesLoad(line, true)).toBe(false);
    }
  });
});
