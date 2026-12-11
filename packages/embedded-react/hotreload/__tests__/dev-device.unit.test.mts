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
import {parsePushReply} from '../dev-device.mts';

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
