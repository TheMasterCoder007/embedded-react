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

// package-transfer — sends a Flow B package, or a whole Flow A app, to a board, as ERHR frames, one at a time.
//
// The device writes each chunk straight into its staging slot, and flash stalls the chip while it does. So this sends
// one frame and waits for the reply, which keeps a UART with no flow control from losing bytes. The device's side is
// runtime/erb_package_reload.c, whose header lists the replies.

import {
  MSG_PACKAGE_BEGIN,
  MSG_PACKAGE_CHUNK,
  encodeFrame,
} from './protocol.mts';

const CHUNK_OFFSET_BYTES = 4;
const BEGIN_RESEND_MS = 1000; // a board that is resetting, or holding a boot error on screen, misses a begin
const BEGIN_TIMEOUT_MS = 15000;
const CHUNK_TIMEOUT_MS = 2000;
const CHUNK_RESENDS = 5;
const LOAD_TIMEOUT_MS = 15000; // checking a large package from flash takes a slow board a few seconds

/** The asset pack a board keeps. */
export interface KeptAssets {
  crc: number;
  bytes: number;
}

export type TransferReply =
  | {kind: 'ready'; value: number; assets?: KeptAssets}
  | {kind: 'got'; value: number}
  | {kind: 'dropped' | 'ok' | 'rejected'};

/** A package with its asset pack left out, and the pack it was built against. */
export interface PackageWithoutAssets {
  data: Buffer;
  assets: KeptAssets;
}

export type TransferOutcome = 'ok' | 'rejected' | 'dropped' | 'timeout';

const READY_LINE = /erb reload: ready (\d+)(?: assets ([0-9a-f]{8}) (\d+))?/;
const GOT_LINE = /erb reload: got (\d+)/;

/** What a line from the device says, or null when it is only a log. */
export function parseReply(line: string): TransferReply | null {
  const readyMatch = READY_LINE.exec(line);
  if (readyMatch) {
    const assets = readyMatch[2]
      ? {crc: parseInt(readyMatch[2], 16), bytes: Number(readyMatch[3])}
      : undefined;
    return {kind: 'ready', value: Number(readyMatch[1]), assets};
  }
  const gotMatch = GOT_LINE.exec(line);
  if (gotMatch) return {kind: 'got', value: Number(gotMatch[1])};
  if (/dropped frame/i.test(line)) return {kind: 'dropped'};
  if (/hot reload:\s*ok\b/i.test(line)) return {kind: 'ok'};
  if (/hot reload:/i.test(line)) return {kind: 'rejected'};
  return null;
}

/** The frame that starts a package. */
export function beginFrame(packageBytes: number): Buffer {
  const payload = Buffer.alloc(CHUNK_OFFSET_BYTES);
  payload.writeUInt32LE(packageBytes, 0);
  return encodeFrame(payload, {type: MSG_PACKAGE_BEGIN});
}

/** The frame for the bytes of @p packageData at @p offset. */
export function chunkFrame(
  packageData: Buffer,
  offset: number,
  chunkBytes: number,
): Buffer {
  const chunk = packageData.subarray(offset, offset + chunkBytes);
  const payload = Buffer.alloc(CHUNK_OFFSET_BYTES + chunk.length);
  payload.writeUInt32LE(offset, 0);
  chunk.copy(payload, CHUNK_OFFSET_BYTES);
  return encodeFrame(payload, {type: MSG_PACKAGE_CHUNK});
}

export class PackageTransfer {
  write: (frame: Buffer) => Promise<unknown>;
  beginResendMs: number;
  chunkTimeoutMs: number;
  chunkResends: number;
  loadTimeoutMs: number;
  /** The bytes the last send() chose to send: the package, or the one without its assets. */
  sentBytes: number;
  /** Whether that was the package without its assets. */
  sentWithoutAssets: boolean;
  _replies: TransferReply[];
  _wake: (() => void) | null;

  /**
   * @param options.write  Writes a frame to the device.
   */
  constructor({
    write,
    beginResendMs = BEGIN_RESEND_MS,
    chunkTimeoutMs = CHUNK_TIMEOUT_MS,
    chunkResends = CHUNK_RESENDS,
    loadTimeoutMs = LOAD_TIMEOUT_MS,
  }: {
    write: (frame: Buffer) => Promise<unknown>;
    beginResendMs?: number;
    chunkTimeoutMs?: number;
    chunkResends?: number;
    loadTimeoutMs?: number;
  }) {
    this.write = write;
    this.beginResendMs = beginResendMs;
    this.chunkTimeoutMs = chunkTimeoutMs;
    this.chunkResends = chunkResends;
    this.loadTimeoutMs = loadTimeoutMs;
    this.sentBytes = 0;
    this.sentWithoutAssets = false;
    this._replies = [];
    this._wake = null;
  }

  /** Takes a line from the device. Returns true when it is part of the transfer and not worth showing. */
  onLine(line: string): boolean {
    const reply = parseReply(line);
    if (!reply) return false;
    this._replies.push(reply);
    if (this._wake) this._wake();
    return reply.kind === 'ready' || reply.kind === 'got';
  }

  /** The next reply, or null after @p timeoutMs. */
  async _nextReply(timeoutMs: number): Promise<TransferReply | null> {
    if (!this._replies.length) {
      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, timeoutMs);
        this._wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this._wake = null;
    }
    return this._replies.shift() ?? null;
  }

  /** Starts the package on the device. Returns its chunk size, or the outcome when it never got that far. */
  async _begin(
    packageData: Buffer,
    timeoutMs: number,
  ): Promise<
    | {chunkBytes: number; assets?: KeptAssets}
    | {outcome: 'rejected' | 'timeout'}
  > {
    const deadline = Date.now() + timeoutMs;
    const frame = beginFrame(packageData.length);
    while (Date.now() < deadline) {
      await this.write(frame);
      const waitUntil = Math.min(Date.now() + this.beginResendMs, deadline);
      for (;;) {
        const reply = await this._nextReply(waitUntil - Date.now());
        if (!reply || reply.kind === 'dropped') break; // send it again
        if (reply.kind === 'ready')
          return {chunkBytes: reply.value, assets: reply.assets};
        if (reply.kind === 'rejected') return {outcome: 'rejected'};
      }
    }
    return {outcome: 'timeout'};
  }

  /**
   * Sends one package and waits for the device to load it.
   *
   * With @p withoutAssets it offers that package first, and the device's reply says whether it keeps the asset pack it
   * was built against. A device that doesn't gets the whole package.
   *
   * @param options.beginTimeoutMs  How long a device may take to answer at all.
   * @param options.withoutAssets  The same package with its asset pack left out.
   */
  async send(
    wholePackage: Buffer,
    {
      beginTimeoutMs = BEGIN_TIMEOUT_MS,
      withoutAssets,
    }: {beginTimeoutMs?: number; withoutAssets?: PackageWithoutAssets} = {},
  ): Promise<TransferOutcome> {
    this._replies = [];
    let packageData = withoutAssets ? withoutAssets.data : wholePackage;
    let begun = await this._begin(packageData, beginTimeoutMs);
    if ('outcome' in begun) return begun.outcome;
    if (
      withoutAssets &&
      (begun.assets?.crc !== withoutAssets.assets.crc ||
        begun.assets.bytes !== withoutAssets.assets.bytes)
    ) {
      packageData = wholePackage;
      begun = await this._begin(packageData, beginTimeoutMs);
      if ('outcome' in begun) return begun.outcome;
    }
    this.sentBytes = packageData.length;
    this.sentWithoutAssets = packageData !== wholePackage;
    const {chunkBytes} = begun;

    let offset = 0;
    let resends = 0;
    while (offset < packageData.length) {
      await this.write(chunkFrame(packageData, offset, chunkBytes));
      const reply = await this._awaitChunkReply();
      if (reply === 'ok' || reply === 'rejected') return reply;
      if (reply === null || reply === 'dropped') {
        if (++resends > this.chunkResends) return reply ?? 'timeout';
        continue;
      }
      // Where the device says it has got to, even if that is behind: a repeated begin starts it over.
      if (reply > offset) resends = 0;
      offset = reply;
    }

    for (;;) {
      const reply = await this._nextReply(this.loadTimeoutMs);
      if (!reply) return 'timeout';
      if (reply.kind === 'ok' || reply.kind === 'rejected') return reply.kind;
    }
  }

  /** What the device said about a chunk: its offset, 'ok', 'rejected', 'dropped', or null for nothing. */
  async _awaitChunkReply(): Promise<
    number | 'ok' | 'rejected' | 'dropped' | null
  > {
    const waitUntil = Date.now() + this.chunkTimeoutMs;
    for (;;) {
      const reply = await this._nextReply(waitUntil - Date.now());
      if (!reply) return null;
      if (reply.kind === 'got') return reply.value;
      if (reply.kind !== 'ready') return reply.kind;
    }
  }
}
