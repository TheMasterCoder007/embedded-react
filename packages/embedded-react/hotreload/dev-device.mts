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

// dev-device — the on-device hot-reload dev loop (`embedded-react dev --device <port>`).
//
// Watches the project, rebuilds the app on every save, sends it over the serial/USB port as ERHR frames, and prints
// the device's logs that come back. The firmware swaps the new app in live — no reflash, no reboot. State written
// with usePersistentState (or plain useState in this dev mode) survives the reload, like the simulator.
//
// A Flow A save goes as the app's bytecode alone, which the board runs against the framework and assets it holds.
// When the assets changed, the board holds no framework, or the bytecode is too large for its buffer, the whole app
// (framework, app and assets) goes into the board's other package slot instead.
//
// With a compilePackage function it is the Flow B loop (`--device --aot`): each save compiles a package and sends it
// as a PackageTransfer, and the app starts over, since a package's state doesn't carry across yet.

import {relative} from 'node:path';
import {assetsReferenceOf} from '../assets/emit-container.mts';
import {PackageTransfer} from './package-transfer.mts';
import type {
  PackageWithoutAssets,
  TransferOutcome,
} from './package-transfer.mts';
import {
  packApp,
  packVendor,
  emitAppFrame,
  emitBootContainer,
} from './pack-split.mts';
import {SerialUploader, listSerialPorts} from './uploader.mts';
import {watchTree} from './watch-tree.mts';
import {GREEN, RED, tinted} from '../tint.mts';

const BYTES_PER_KB = 1024;
const WATCH_DEBOUNCE_MS = 120;
const LIVENESS_CHECKS = 30;
const LIVENESS_INTERVAL_MS = 100;

const kb = (bytes: number) => `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;

/**
 * A push's terminal status, or 'senderr' when the write itself failed. A Flow A push may also be refused for naming an
 * asset pack the board doesn't hold ('otherassets'), for needing a framework it hasn't loaded ('novendor'), or for
 * landing on a whole app that failed to start ('failedapp'), or dropped for being larger than the board's buffer
 * ('toolarge'). Each of those sends the whole app instead.
 */
export type PushOutcome =
  | TransferOutcome
  | 'senderr'
  | 'otherassets'
  | 'novendor'
  | 'failedapp'
  | 'toolarge';

/** The Flow A outcomes that send the whole app to a package slot. */
const NEEDS_WHOLE_APP: ReadonlySet<PushOutcome> = new Set([
  'otherassets',
  'novendor',
  'failedapp',
  'toolarge',
]);

const OVERFLOW_LINE = /dropped frame: payload exceeds buffer \((\d+) bytes/;

/**
 * What a device line says about the Flow A push in flight, or null when it is only a log.
 *
 * @param frameBytes  The payload length of the frame in flight. A false magic in the log stream can declare any
 *                    length, so only an overflow of this one means the app is too large.
 */
export function parsePushReply(
  line: string,
  frameBytes: number,
): PushOutcome | null {
  const overflow = OVERFLOW_LINE.exec(line);
  if (overflow && Number(overflow[1]) === frameBytes) return 'toolarge';
  if (/dropped frame/i.test(line)) return 'dropped';
  if (/hot reload:\s*ok\b/i.test(line)) return 'ok';
  if (/hot reload:\s*built against an asset pack/i.test(line))
    return 'otherassets';
  if (/hot reload:\s*needs the framework/i.test(line)) return 'novendor';
  if (/hot reload:\s*needs the whole app/i.test(line)) return 'failedapp';
  if (/hot reload:/i.test(line)) return 'rejected';
  return null;
}

/** Prints a load that worked, in green. */
function loaded(text: string): void {
  console.log(tinted(process.stdout, GREEN, text));
}

/** Prints a load that failed, in red. */
function failed(text: string): void {
  console.error(tinted(process.stderr, RED, text));
}

/**
 * Whether a line from the board refuses a load for good. A code save the board answers by asking for the
 * whole app is sent again as one, so only a package has nothing left to try.
 *
 * @param line  The line.
 * @param sendingPackage  Whether a package is being sent, not a code save.
 */
export function refusesLoad(line: string, sendingPackage: boolean): boolean {
  const outcome = parsePushReply(line, -1);
  if (outcome === 'rejected') return true;
  return (
    sendingPackage &&
    (outcome === 'otherassets' ||
      outcome === 'novendor' ||
      outcome === 'failedapp')
  );
}

/** Prints a line from the board, in red when it refuses a load for good. */
function showDeviceLine(line: string, sendingPackage: boolean): void {
  const text = `  ▸ ${line}`;
  const refused = refusesLoad(line, sendingPackage);
  console.log(refused ? tinted(process.stdout, RED, text) : text);
}

/**
 * Waits for the board's reply to a push. The board refuses an oversize frame from its header, while the frame's bytes
 * may still be going out, so a reply that sends the whole app also waits for those: its frames can't land between them.
 *
 * @param sending  The push's write, which never rejects.
 * @param reply    The board's reply.
 */
export async function awaitPushReply(
  sending: Promise<unknown>,
  reply: Promise<PushOutcome>,
): Promise<PushOutcome> {
  const outcome = await reply;
  if (NEEDS_WHOLE_APP.has(outcome)) await sending;
  return outcome;
}

/** A save's package, and the same one without its asset pack when it has one. */
export interface BuiltPackage {
  data: Buffer;
  withoutAssets?: PackageWithoutAssets;
}

/** What the loop needs: the Flow A paths, or compilePackage for Flow B. */
export type DeviceDevOptions = {
  entry: string;
  projectRoot: string;
  /** The serial port's path. */
  device: string;
  label: string;
  /** Also print what is sent and the firmware the board needs. */
  verbose?: boolean;
} & (
  | {
      libSrc: string;
      nodePaths: string[];
      simDir: string;
      compilePackage?: undefined;
    }
  | {
      libSrc?: undefined;
      nodePaths?: undefined;
      simDir?: undefined;
      /** Flow B: builds the package to send. Throws to report a build error. */
      compilePackage: () => Promise<BuiltPackage>;
    }
);

/** Debounce: coalesce a burst of file events (editors often write several) into one rebuild. */
function debounce(callback: () => void, delayMs: number): () => void {
  let timer: NodeJS.Timeout | null = null;
  return () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      callback();
    }, delayMs);
  };
}

/**
 * Run the device hot-reload dev loop until interrupted.
 */
export async function runDeviceDevServer({
  entry,
  projectRoot,
  libSrc,
  nodePaths,
  simDir,
  device,
  label,
  verbose = false,
  compilePackage,
}: DeviceDevOptions): Promise<void> {
  // Each push ends with exactly one terminal line in the device's log stream:
  //   "hot reload: ok (...)"     → loaded and running
  //   "hot reload: <reason>"     → loaded but the container was rejected (an app/runtime error)
  //   "dropped frame: <reason>"  → the upload was corrupt / overran the device's RX buffer (transport), or was larger
  //                                than its buffer (the line then gives both sizes; see parsePushReply)
  // We watch for it to gate the next send (so a second push can't land while the device is still
  // applying — which would overrun its RX buffer and corrupt that frame) and to resend after a drop.
  let settleOutcome: ((outcome: PushOutcome) => void) | null = null;
  let frameBytes = 0; // the payload of the Flow A frame in flight
  // Track whether the board is alive at all (any log line) and whether a hot-reload RECEIVER is actually
  // running (it prints a "hot reload: …" or "dropped frame: …" line per frame). Firmware built WITHOUT
  // ER_BOARD_HOTRELOAD still prints normal logs but never those — that's how we flag a disabled build below.
  let sawAnyLog = false;
  let sawReceiverAck = false;
  let closing = false; // set on Ctrl-C so we don't surface errors from a write canceled by the shutdown
  // Lines go to the transfer while a package is being sent: always in Flow B, for a whole app in Flow A.
  let sendingPackage = Boolean(compilePackage);
  const onDeviceLog = (line: string) => {
    if (closing) return;
    sawAnyLog = true;
    if (/dropped frame/i.test(line) || /(hot|erb) reload:/i.test(line))
      sawReceiverAck = true;
    if (sendingPackage) {
      if (!transfer.onLine(line)) showDeviceLine(line, true);
      return;
    }
    showDeviceLine(line, false);
    if (!settleOutcome) return;
    const outcome = parsePushReply(line, frameBytes);
    if (outcome) settleOutcome(outcome);
  };

  const uploader = new SerialUploader({device, onLog: onDeviceLog});
  const transfer = new PackageTransfer({
    write: frame => uploader.writeFrame(frame),
  });

  try {
    await uploader.open();
  } catch (error: any) {
    failed(`✗ ${error.message}`);
    const ports = await listSerialPorts();
    if (ports.length) {
      console.error('\nAvailable ports:');
      for (const port of ports)
        console.error(
          `  ${port.path}${port.manufacturer ? `  (${port.manufacturer})` : ''}`,
        );
    }
    process.exit(1);
  }

  console.log(`embedded-react on-device hot reload → ${device}`);
  console.log(
    `watching ${relative(projectRoot, entry) || label} — edit & save to push. Ctrl-C to quit.`,
  );
  if (verbose)
    console.log(
      compilePackage
        ? '  sending Flow B packages; the device must be running a Flow B firmware built with ER_BOARD_HOTRELOAD=1.'
        : '  sending each save as code alone, or as the whole app when its assets changed; the device must be running a Flow A firmware built with ER_BOARD_HOTRELOAD=1.',
    );

  const APPLY_TIMEOUT_MS = 15000; // a normal reload settles in ~3-4 s; this only catches a stuck device
  const PROBE_TIMEOUT_MS = 8000; // initial push: shorter, so a hot-reload-disabled board is flagged fast
  // The board erases room for a whole app before it answers, about a second per 256 KB on the S3.
  const WHOLE_APP_BEGIN_TIMEOUT_MS = 60000;
  const MAX_RESENDS = 2;

  /** Resolves with the device's terminal status ('ok' | 'rejected' | 'dropped' | 'timeout') for the
   * push currently in flight. */
  const nextOutcome = (timeoutMs = APPLY_TIMEOUT_MS) =>
    new Promise<PushOutcome>(resolve => {
      let done = false;
      const finish = (outcome: PushOutcome) => {
        if (done) return;
        done = true;
        settleOutcome = null;
        clearTimeout(timer);
        resolve(outcome);
      };
      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      settleOutcome = finish; // armed before the send so the terminal log can't be missed
    });

  /** Send a container and wait for the device to apply it, resending on a transport drop/timeout. */
  const sendAndConfirm = async (
    container: Buffer,
    {
      timeoutMs = APPLY_TIMEOUT_MS,
      maxResends = MAX_RESENDS,
      probe = false,
    } = {},
  ): Promise<PushOutcome> => {
    frameBytes = container.length;
    for (let attempt = 0; ; attempt++) {
      const outcome = nextOutcome(timeoutMs);
      const sending = uploader.send(container).catch(error => {
        if (closing) return;
        if (settleOutcome) settleOutcome('senderr');
        else failed(`✗ send failed: ${error.message}`);
      });
      const result = await awaitPushReply(sending, outcome);
      if (
        result === 'ok' ||
        result === 'rejected' ||
        NEEDS_WHOLE_APP.has(result)
      )
        return result;
      // On the initial probe, a timeout / write stall means nothing is consuming frames — don't spin.
      if (probe && (result === 'timeout' || result === 'senderr'))
        return result;
      if (attempt >= maxResends) {
        failed(
          `✗ reload ${result} after ${attempt + 1} attempts — save again to retry`,
        );
        return result;
      }
      console.log(`↻ ${result}; resending (${attempt + 1}/${maxResends})…`);
    }
  };

  let triedToSend = false; // a first save that doesn't build says nothing about the board

  /** Sends a whole Flow A app into the board's other package slot. */
  const sendWholeApp = async (wholeApp: Buffer): Promise<PushOutcome> => {
    sendingPackage = true;
    try {
      return await transfer
        .send(wholeApp, {beginTimeoutMs: WHOLE_APP_BEGIN_TIMEOUT_MS})
        .catch((error): PushOutcome => {
          if (!closing) failed(`✗ send failed: ${error.message}`);
          return 'senderr';
        });
    } finally {
      sendingPackage = false;
    }
  };

  // The framework changes only with a dependency, so a session builds it once, as `embedded-react build` does.
  let vendorBytecode: Buffer | null = null;

  /** One Flow A cycle: build the app, send its code alone, and the whole app when the board can't take that. */
  const reloadApp = async (
    paths: {libSrc: string; nodePaths: string[]; simDir: string},
    {probe}: {probe: boolean},
  ) => {
    const started = Date.now();
    let app: Awaited<ReturnType<typeof packApp>>;
    let codeOnly: Buffer;
    try {
      app = await packApp({entry, projectRoot, ...paths, persist: true});
      codeOnly = await emitAppFrame({
        appBytecode: app.bytecode,
        assetsReference: app.assetPack && assetsReferenceOf(app.assetPack),
      });
    } catch (error: any) {
      failed(`✗ build failed: ${error.message}`);
      return;
    }
    triedToSend = true;
    let result = await sendAndConfirm(
      codeOnly,
      probe ? {timeoutMs: PROBE_TIMEOUT_MS, probe: true} : {},
    );
    if (result === 'ok') {
      loaded(
        `↻ reloaded app ${kb(codeOnly.length)}${app.assetPack ? ' (assets unchanged, not sent)' : ''} in ${Date.now() - started} ms`,
      );
      return;
    }
    if (!NEEDS_WHOLE_APP.has(result)) return;

    let wholeApp: Buffer;
    try {
      vendorBytecode ??= (await packVendor({...paths, strip: true})).bytecode;
      wholeApp = await emitBootContainer({
        vendorBytecode,
        appBytecode: app.bytecode,
        assetPack: app.assetPack,
      });
    } catch (error: any) {
      failed(`✗ build failed: ${error.message}`);
      return;
    }
    const why =
      result === 'otherassets'
        ? 'its assets changed'
        : result === 'novendor'
          ? 'the board has no app'
          : result === 'failedapp'
            ? 'the last whole app failed to start'
            : 'its code is larger than the board takes in RAM';
    console.log(`  sending the whole app (${kb(wholeApp.length)}): ${why}`);
    result = await sendWholeApp(wholeApp);
    if (result === 'ok') {
      loaded(
        `↻ reloaded app ${kb(wholeApp.length)} (bytecode ${kb(app.bytecodeLen)}` +
          (app.assetsLen ? `, assets ${kb(app.assetsLen)}` : '') +
          `) in ${Date.now() - started} ms`,
      );
    } else if (result !== 'rejected' && result !== 'senderr') {
      failed(`✗ reload ${result} — save again to retry`);
    }
  };

  /** One Flow B cycle: compile a package, send it and report how it went. */
  const reloadPackage = async (
    compilePackage: () => Promise<BuiltPackage>,
    {probe}: {probe: boolean},
  ) => {
    const started = Date.now();
    let built: BuiltPackage;
    try {
      built = await compilePackage();
    } catch (error: any) {
      failed(`✗ build failed: ${error.message}`);
      return;
    }
    triedToSend = true;
    const result = await transfer
      .send(built.data, {
        withoutAssets: built.withoutAssets,
        ...(probe ? {beginTimeoutMs: PROBE_TIMEOUT_MS} : {}),
      })
      .catch((error): PushOutcome => {
        if (!closing) failed(`✗ send failed: ${error.message}`);
        return 'senderr';
      });
    if (result === 'ok') {
      loaded(
        `↻ reloaded package ${kb(transfer.sentBytes)}${transfer.sentWithoutAssets ? ' (assets unchanged, not sent)' : ''} in ${Date.now() - started} ms`,
      );
    } else if (result !== 'rejected' && result !== 'senderr') {
      failed(`✗ reload ${result} — save again to retry`);
    }
  };

  const flowA = compilePackage ? null : {libSrc, nodePaths, simDir};

  // Single-flight: one build→send→apply cycle at a time. A save that lands mid-cycle just re-arms it, so
  // we rebuild and resend the latest source once the current reload settles — pushes never overlap.
  let inFlight = false;
  let queued = false;
  const reloadCycle = async ({probe = false} = {}) => {
    if (inFlight) {
      queued = true;
      return;
    }
    inFlight = true;
    try {
      let firstSend = probe; // the probe timeout applies to the initial push only
      do {
        queued = false;
        if (compilePackage) {
          await reloadPackage(compilePackage, {probe: firstSend});
          firstSend = false;
          continue;
        }
        await reloadApp(flowA!, {probe: firstSend});
        firstSend = false;
      } while (queued);
    } finally {
      inFlight = false;
    }
  };

  // Before flooding the port with a frame, give the board a moment to prove it's alive (one log line is
  // enough). Flooding a firmware that never drains its RX can congest the link, so we sample liveness
  // first — this is also what tells "hot reload disabled" apart from "dead/wrong port" if no ack comes.
  for (let check = 0; check < LIVENESS_CHECKS && !sawAnyLog; check++)
    await new Promise(resolve => setTimeout(resolve, LIVENESS_INTERVAL_MS));

  await reloadCycle({probe: true});
  if (triedToSend && !sawReceiverAck) {
    console.warn('');
    console.warn('⚠ the board never acknowledged the hot-reload frame.');
    if (sawAnyLog) {
      console.warn(
        '  It IS sending logs, so the port is right — but nothing is consuming reload frames.',
      );
      console.warn(
        "  Its firmware likely doesn't have the on-device hot-reload receiver enabled.",
      );
    } else {
      console.warn(
        '  No logs are coming back either — check the USB cable/port, and that the app is running.',
      );
    }
    console.warn('  (still watching — fix it and save again to retry)');
    console.warn('');
  }

  const onChange = debounce(reloadCycle, WATCH_DEBOUNCE_MS);
  const onWatchEvent = (_event: string, file: string | null) => {
    if (!file) return;
    // Ignore churn that can't affect the bundle (build output, deps, VCS, editor temp files).
    if (/(^|\/)(node_modules|dist|\.git)(\/|$)/.test(file)) return;
    if (/\.(erpkg|map)$|~$|\.swp$/.test(file)) return;
    onChange();
  };

  // Recursively watch the project so edits under src/** push too — on every platform, including ones
  // where fs.watch's native {recursive:true} isn't available (older Linux/Node).
  const watcher = watchTree(projectRoot, onWatchEvent);

  const shutdown = async () => {
    closing = true;
    watcher.close();
    await uploader.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
