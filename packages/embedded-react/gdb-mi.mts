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

// gdb-mi — a GDB driven through GDB/MI, for the debug adapter.
//
// GDB's own adapter (`gdb -i dap`) runs on a thread, so a GDB built without threading can't start it. GDB/MI needs
// none. This stands where that adapter does: it takes the requests the debug adapter sends GDB and answers them
// from MI commands, and turns MI's records into the events GDB's adapter sends. The debug adapter talks to it as
// it talks to `gdb -i dap`.
//
// What it answers is what a session uses: breakpoints on C lines and functions, the call stack, a frame's locals
// and registers, values that open, set and evaluate, the step buttons, pause, threads, and GDB's console. It has
// no disassembly, no memory view and no log message on a C line.

import {PassThrough, type Readable, type Writable} from 'node:stream';

/** A protocol message, as debug-adapter.mts has it. */
interface Message {
  seq: number;
  type: 'request' | 'response' | 'event';
  [field: string]: any;
}

type Results = Record<string, any>;

/** One line of GDB/MI's output. */
export type MiRecord =
  | {kind: 'result'; token: number | null; state: string; results: Results}
  | {kind: 'async'; mark: '*' | '=' | '+'; name: string; results: Results}
  | {kind: 'stream'; mark: '~' | '@' | '&'; text: string}
  | {kind: 'prompt'}
  /** A line that isn't MI's: what a program GDB runs printed. */
  | {kind: 'other'; text: string};

/** Starts a line the script's log prints, so it is told from what GDB prints at a stop. */
export const LOG_MARK = '@erb-log ';

const PAUSE_TIMEOUT_MS = 5000;

/** What the bridge can do, as an `initialize` response. */
const CAPABILITIES = {
  supportsConfigurationDoneRequest: true,
  supportsFunctionBreakpoints: true,
  supportsConditionalBreakpoints: true,
  supportsHitConditionalBreakpoints: true,
  supportsEvaluateForHovers: true,
  supportsSetVariable: true,
  supportsSteppingGranularity: true,
  supportsTerminateRequest: true,
  supportTerminateDebuggee: true,
};

/** MI's reasons for a stop that end the program. */
const EXIT_REASONS = ['exited', 'exited-normally', 'exited-signalled'];

/** A stop's reason, by MI's. */
const STOP_REASONS: Record<string, string> = {
  'breakpoint-hit': 'breakpoint',
  'watchpoint-trigger': 'data breakpoint',
  'read-watchpoint-trigger': 'data breakpoint',
  'access-watchpoint-trigger': 'data breakpoint',
  'watchpoint-scope': 'data breakpoint',
  'end-stepping-range': 'step',
  'function-finished': 'step',
  'location-reached': 'step',
  'signal-received': 'signal',
};

/**
 * Bytes as GDB wrote them, read as text.
 *
 * @param bytes  The bytes, one to a character.
 *
 * @returns The text.
 */
const decoded = (bytes: string): string =>
  Buffer.from(bytes, 'latin1').toString('utf8');

/** Reads the values of one MI line. */
class LineReader {
  private at: number;
  private readonly line: string;

  constructor(line: string, at: number) {
    this.line = line;
    this.at = at;
  }

  private peek(): string {
    return this.line[this.at] ?? '';
  }

  /** A quoted string, with its escapes read. GDB writes a byte it can't print as an octal escape. */
  string(): string {
    let bytes = '';
    this.at++;
    while (this.at < this.line.length && this.peek() !== '"') {
      let character = this.line[this.at++];
      if (character === '\\') {
        const octal = /^[0-7]{1,3}/.exec(this.line.slice(this.at));
        if (octal) {
          character = String.fromCharCode(parseInt(octal[0], 8) & 0xff);
          this.at += octal[0].length;
        } else {
          const escaped = this.line[this.at++] ?? '';
          const known: Record<string, string> = {
            n: '\n',
            t: '\t',
            r: '\r',
            e: '\x1b',
            a: '\x07',
            b: '\b',
            f: '\f',
            v: '\v',
          };
          character = known[escaped] ?? escaped;
        }
      }
      bytes += character;
    }
    this.at++;
    return decoded(bytes);
  }

  private value(): any {
    if (this.peek() === '"') {
      return this.string();
    }
    if (this.peek() === '{') {
      this.at++;
      const tuple = this.results('}');
      this.closed('}');
      return tuple;
    }
    if (this.peek() === '[') {
      this.at++;
      const list: any[] = [];
      while (this.at < this.line.length && this.peek() !== ']') {
        // A list holds values, or results whose names say nothing: `frame={...},frame={...}`.
        const name = /^[\w-]+=/.exec(this.line.slice(this.at));
        if (name) {
          this.at += name[0].length;
        }
        list.push(this.value());
        if (this.peek() === ',') {
          this.at++;
        }
      }
      this.closed(']');
      return list;
    }
    throw new Error(`not a value at ${this.at}`);
  }

  private closed(close: string): void {
    if (this.peek() !== close) {
      throw new Error(`no ${close} at ${this.at}`);
    }
    this.at++;
  }

  /**
   * The results up to a closing character, or to the line's end.
   *
   * @param close  The character that ends them.
   *
   * @returns Each result's value, by its name.
   */
  results(close = ''): Results {
    const results: Results = {};
    while (this.at < this.line.length && this.peek() !== close) {
      const name = /^[\w-]+=/.exec(this.line.slice(this.at));
      if (!name) {
        throw new Error(`not a result at ${this.at}`);
      }
      this.at += name[0].length;
      results[name[0].slice(0, -1)] = this.value();
      if (this.peek() === ',') {
        this.at++;
      }
    }
    return results;
  }
}

/**
 * Reads one line of GDB/MI's output.
 *
 * @param line  The line, each byte a character, without its end.
 *
 * @returns The record.
 */
export function parseRecord(line: string): MiRecord {
  if (/^\(gdb\) ?$/.test(line)) {
    return {kind: 'prompt'};
  }
  const start = /^(\d*)([\^*=+~@&])/.exec(line);
  if (!start) {
    return {kind: 'other', text: decoded(line)};
  }
  const mark = start[2];
  const rest = start[0].length;
  try {
    if (mark === '~' || mark === '@' || mark === '&') {
      if (line[rest] !== '"') {
        return {kind: 'other', text: decoded(line)};
      }
      return {kind: 'stream', mark, text: new LineReader(line, rest).string()};
    }
    const comma = line.indexOf(',', rest);
    const name = line.slice(rest, comma < 0 ? undefined : comma);
    if (!/^[\w-]+$/.test(name)) {
      return {kind: 'other', text: decoded(line)};
    }
    const results = comma < 0 ? {} : new LineReader(line, comma + 1).results();
    return mark === '^'
      ? {
          kind: 'result',
          token: start[1] ? Number(start[1]) : null,
          state: name,
          results,
        }
      : {kind: 'async', mark: mark as '*' | '=' | '+', name, results};
  } catch {
    return {kind: 'other', text: decoded(line)};
  }
}

/**
 * Text as an MI command takes one argument.
 *
 * @param text  The text.
 *
 * @returns It in quotes, with its quotes, backslashes and line ends escaped.
 */
export function quoted(text: string): string {
  return `"${text.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n')}"`;
}

/**
 * An argument as the shell that starts a program takes it.
 *
 * @param argument  The argument.
 *
 * @returns It in single quotes when it needs them.
 */
function shellQuoted(argument: string): string {
  return /^[\w@%+=:,./-]+$/.test(argument)
    ? argument
    : `'${argument.replace(/'/g, "'\\''")}'`;
}

/** A command GDB hasn't answered yet. */
interface Sent {
  token: number;
  /** What it printed to GDB's console so far, for a command that is read for it. */
  printed: string | null;
  resolve(results: Results & {printed: string}): void;
  reject(error: Error): void;
}

/** What a variables reference opens. */
type Opened =
  | {kind: 'locals' | 'registers'; thread: number; level: number}
  | {kind: 'children'; object: string};

/** GDB behind GDB/MI, answering the debug adapter's requests. */
export class MiBridge {
  private readonly gdbInput: Writable;
  private readonly output: Writable;
  private seq = 1;
  private token = 1;
  /** The commands GDB hasn't answered, oldest first. It answers them in order. */
  private readonly sent: Sent[] = [];
  /** GDB's lines, handled one after another. */
  private lines: Promise<void> = Promise.resolve();
  private ended = false;
  /** The start of a console line GDB hasn't ended yet. */
  private partial = '';

  private running = false;
  /** A request resumed the program, so the editor knows of it. */
  private asked = false;
  /** A pause was asked for, so the next stop is it. */
  private pausing = false;
  /** While GDB connects, the stop it reports is told as the attach's own. */
  private attaching = false;
  private exited = false;
  /** The session is ending. */
  private leaving = false;
  private thread = 1;
  /** Called at the next stop. */
  private stopWaiters: (() => void)[] = [];
  /** The launch or attach that waits for `configurationDone`. */
  private start: (() => void) | null = null;
  private configured = false;

  private nextId = 1;
  /** Each frame the editor was told of at this stop, by its id. */
  private readonly frames = new Map<number, {thread: number; level: number}>();
  private readonly frameIds = new Map<string, number>();
  private readonly opened = new Map<number, Opened>();
  /** The variable object of each value shown, by its reference and name. */
  private readonly objects = new Map<string, string>();
  /** The variable objects made at this stop, for GDB to drop at the next. */
  private roots: string[] = [];
  private registerNames: string[] | null = null;

  /** Each source file's breakpoints, by what the editor asked for. */
  private readonly sourceBreakpoints = new Map<string, Map<string, number>>();
  private readonly functionBreakpoints = new Map<string, number>();
  /** How many requests are setting breakpoints: GDB's word of each isn't news to the editor. */
  private settingBreakpoints = 0;

  /**
   * @param gdbInput  GDB's stdin.
   * @param gdbOutput  GDB's stdout.
   * @param input  The debug adapter's requests.
   * @param output  The responses and events for it.
   */
  constructor(
    gdbInput: Writable,
    gdbOutput: Readable,
    input: Readable,
    output: Writable,
  ) {
    this.gdbInput = gdbInput;
    this.output = output;
    let buffered = '';
    gdbOutput.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('latin1');
      const lines = buffered.split('\n');
      buffered = lines.pop()!;
      for (const line of lines) {
        this.lines = this.lines
          .then(() => this.onLine(line.replace(/\r$/, '')))
          .catch(() => {});
      }
    });
    let pending = Buffer.alloc(0);
    input.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        const headerEnd = pending.indexOf('\r\n\r\n');
        if (headerEnd < 0) {
          return;
        }
        const length = /content-length: *(\d+)/i.exec(
          pending.subarray(0, headerEnd).toString('ascii'),
        );
        const bodyEnd = headerEnd + 4 + Number(length?.[1] ?? 0);
        if (pending.length < bodyEnd) {
          return;
        }
        const body = pending.subarray(headerEnd + 4, bodyEnd).toString('utf8');
        pending = pending.subarray(bodyEnd);
        if (length) {
          this.onRequest(JSON.parse(body));
        }
      }
    });
    // The debug adapter closes its end to end GDB.
    input.on('end', () => this.exitGdb());
  }

  private exitGdb(): void {
    if (!this.ended && !this.gdbInput.writableEnded) {
      this.gdbInput.end('-gdb-exit\n');
    }
  }

  /** GDB ended: nothing it was asked gets an answer. */
  end(reason: string): void {
    this.ended = true;
    for (const waiting of this.sent.splice(0)) {
      waiting.reject(new Error(reason));
    }
  }

  // --------------------------------------------------------------------------------------------------------------
  // GDB's side
  // --------------------------------------------------------------------------------------------------------------

  /**
   * Sends GDB a command.
   *
   * @param command  The MI command.
   * @param printed  Whether to keep what it prints to GDB's console.
   *
   * @returns Its results, and what it printed.
   * @throws GDB's message, when it fails.
   */
  private mi(
    command: string,
    printed = false,
  ): Promise<Results & {printed: string}> {
    if (this.ended) {
      return Promise.reject(new Error('The debugger is not running.'));
    }
    return new Promise((resolve, reject) => {
      const token = this.token++;
      this.sent.push({token, printed: printed ? '' : null, resolve, reject});
      this.gdbInput.write(`${token}${command}\n`);
    });
  }

  /**
   * Runs a command of GDB's console.
   *
   * @param command  The command.
   * @param frame  The frame it runs in, when it isn't the selected one.
   *
   * @returns What it printed.
   */
  private async console(
    command: string,
    frame?: {thread: number; level: number},
  ): Promise<string> {
    const place =
      frame && !this.running
        ? `--thread ${frame.thread} --frame ${frame.level} `
        : '';
    const done = await this.mi(
      `-interpreter-exec ${place}console ${quoted(command)}`,
      true,
    );
    return done.printed;
  }

  private async onLine(line: string): Promise<void> {
    const record = parseRecord(line);
    switch (record.kind) {
      case 'result': {
        // What the command printed last may have no line end.
        if (this.partial) {
          const rest = this.partial;
          this.partial = '';
          this.onConsoleLine(rest);
        }
        const index = this.sent.findIndex(
          waiting => waiting.token === record.token,
        );
        if (index < 0) {
          return;
        }
        const [waiting] = this.sent.splice(index, 1);
        if (record.state === 'error') {
          waiting.reject(new Error(record.results.msg ?? 'the command failed'));
        } else {
          waiting.resolve({...record.results, printed: waiting.printed ?? ''});
        }
        // What asked gets to answer before the next line, so a step's response comes before its stop.
        await new Promise(resolve => setImmediate(resolve));
        return;
      }
      case 'stream':
        return this.onStream(record.mark, record.text);
      case 'async':
        return this.onAsync(record.mark, record.name, record.results);
      case 'other':
        if (record.text) {
          this.event('output', {
            category: 'stdout',
            output: `${record.text}\n`,
          });
        }
    }
  }

  private onStream(mark: string, text: string): void {
    if (mark === '@') {
      return this.event('output', {category: 'stdout', output: text});
    }
    if (mark === '&') {
      // GDB's errors come with the command that failed, so only its warnings are said.
      if (/^warning: /i.test(text)) {
        this.event('output', {category: 'console', output: text});
      }
      return;
    }
    // GDB writes a line in parts, or several at once.
    this.partial += text;
    const lines = this.partial.split('\n');
    this.partial = lines.pop()!;
    for (const line of lines) {
      this.onConsoleLine(`${line}\n`);
    }
  }

  private onConsoleLine(line: string): void {
    // A logpoint's line can come while a command is read, and isn't the command's.
    if (line.startsWith(LOG_MARK)) {
      return this.event('output', {
        category: 'console',
        output: line.slice(LOG_MARK.length),
      });
    }
    const reading = this.sent[0];
    if (reading && reading.printed !== null) {
      reading.printed += line;
    }
    // The rest is what GDB prints of each stop, which the editor shows itself.
  }

  private onAsync(mark: string, name: string, results: Results): void {
    if (mark === '*' && name === 'stopped') {
      return this.onStopped(results);
    }
    if (mark === '*' && name === 'running') {
      this.resumed();
      // As GDB's adapter does: a resume a request asked for is told in its response alone.
      if (this.asked) {
        this.asked = false;
        return;
      }
      const thread = Number(results['thread-id']);
      return this.event('continued', {
        threadId: Number.isFinite(thread) ? thread : this.thread,
        allThreadsContinued: true,
      });
    }
    if (mark !== '=') {
      return;
    }
    switch (name) {
      case 'thread-created':
      case 'thread-exited':
        return this.event('thread', {
          reason: name === 'thread-created' ? 'started' : 'exited',
          threadId: Number(results.id),
        });
      case 'breakpoint-created':
      case 'breakpoint-modified': {
        const breakpoint = shownBreakpoint(results.bkpt ?? {});
        if (breakpoint.id > 0 && !this.settingBreakpoints) {
          this.event('breakpoint', {
            reason: name === 'breakpoint-created' ? 'new' : 'changed',
            breakpoint,
          });
        }
        return;
      }
      case 'breakpoint-deleted':
        if (Number(results.id) > 0 && !this.settingBreakpoints) {
          this.event('breakpoint', {
            reason: 'removed',
            breakpoint: {id: Number(results.id), verified: false},
          });
        }
    }
  }

  private resumed(): void {
    this.running = true;
    this.frames.clear();
    this.frameIds.clear();
    this.opened.clear();
    this.objects.clear();
  }

  private onStopped(results: Results): void {
    if (this.attaching) {
      return;
    }
    this.resumed();
    this.running = false;
    const reason: string = results.reason ?? '';
    if (EXIT_REASONS.includes(reason)) {
      this.exited = true;
      this.wakeStopWaiters();
      this.event('exited', {
        exitCode: parseInt(results['exit-code'] ?? '0', 8) || 0,
      });
      this.event('terminated');
      return;
    }
    // GDB drops them now that the board is halted: it can't while it runs.
    for (const root of this.roots.splice(0)) {
      this.mi(`-var-delete ${root}`).catch(() => {});
    }
    const body: Record<string, any> = {
      // GDB gives no reason for a stop at a breakpoint of the script's.
      reason: STOP_REASONS[reason] ?? 'breakpoint',
      allThreadsStopped: true,
    };
    if (this.pausing && reason === 'signal-received') {
      body.reason = 'pause';
    } else if (reason === 'signal-received') {
      body.description = results['signal-meaning'] ?? results['signal-name'];
      body.text = results['signal-name'];
    } else if (reason === 'breakpoint-hit') {
      body.hitBreakpointIds = [Number(results.bkptno)];
    }
    this.pausing = false;
    this.asked = false;
    this.wakeStopWaiters();
    const tell = () => {
      body.threadId = this.thread;
      // The halt a session ends with isn't a stop to show.
      if (!this.leaving) {
        this.event('stopped', body);
      }
    };
    const thread = Number(results['thread-id']);
    if (Number.isFinite(thread)) {
      this.thread = thread;
      return tell();
    }
    // It names no thread for such a stop either, so it is asked which one it is on.
    this.mi('-thread-list-ids')
      .then(listed => {
        const current = Number(listed['current-thread-id']);
        if (Number.isFinite(current)) {
          this.thread = current;
        }
      })
      .catch(() => {})
      .then(tell);
  }

  private wakeStopWaiters(): void {
    for (const wake of this.stopWaiters.splice(0)) {
      wake();
    }
  }

  /** Halts a running program, for a command that needs it halted. */
  private async halt(): Promise<void> {
    if (!this.running || this.exited) {
      return;
    }
    const stopped = new Promise<void>(resolve => {
      const timer = setTimeout(resolve, PAUSE_TIMEOUT_MS);
      this.stopWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.pausing = true;
    await this.mi('-exec-interrupt').catch(() => {});
    await stopped;
  }

  // --------------------------------------------------------------------------------------------------------------
  // The debug adapter's side
  // --------------------------------------------------------------------------------------------------------------

  private write(message: Omit<Message, 'seq'>): void {
    const body = JSON.stringify({...message, seq: this.seq++});
    this.output.write(
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
    );
  }

  private event(name: string, body?: Record<string, any>): void {
    this.write({type: 'event', event: name, body});
  }

  private onRequest(request: Message): void {
    const args: Record<string, any> = request.arguments ?? {};
    this.answer(request.command, args).then(
      body =>
        this.write({
          type: 'response',
          request_seq: request.seq,
          command: request.command,
          success: true,
          body,
        }),
      (error: Error) =>
        this.write({
          type: 'response',
          request_seq: request.seq,
          command: request.command,
          success: false,
          message: error.message,
        }),
    );
  }

  private async answer(
    command: string,
    args: Record<string, any>,
  ): Promise<Record<string, any> | undefined> {
    switch (command) {
      case 'initialize':
        // GDB reads commands while the program runs: a pause is one.
        await this.mi('-gdb-set mi-async on');
        await this.mi('-gdb-set confirm off');
        await this.mi('-gdb-set pagination off');
        await this.mi('-gdb-set breakpoint pending on');
        // The script names the app's line on the VM's frame.
        await this.mi('-enable-frame-filters');
        return CAPABILITIES;
      case 'launch':
      case 'attach':
        // As GDB's adapter does: once the editor has sent its breakpoints.
        if (!this.configured) {
          await new Promise<void>(resolve => {
            this.start = resolve;
          });
        }
        return command === 'launch' ? this.launch(args) : this.attach(args);
      case 'configurationDone':
        this.configured = true;
        // After this response is written.
        setImmediate(() => this.start?.());
        return;
      case 'threads':
        return this.threads();
      case 'setBreakpoints':
        return this.setBreakpoints(args);
      case 'setFunctionBreakpoints':
        return this.setFunctionBreakpoints(args);
      case 'setExceptionBreakpoints':
        return {breakpoints: []};
      case 'stackTrace':
        return this.stackTrace(args);
      case 'scopes':
        return this.scopes(args);
      case 'variables':
        return this.variables(args);
      case 'setVariable':
        return this.setVariable(args);
      case 'evaluate':
        return this.evaluate(args);
      case 'continue':
        await this.resume('-exec-continue');
        return {allThreadsContinued: true};
      case 'next':
        return this.step(args, '-exec-next');
      case 'stepIn':
        return this.step(args, '-exec-step');
      case 'stepOut':
        await this.resume(`-exec-finish --thread ${Number(args.threadId)}`);
        return;
      case 'pause':
        this.pausing = true;
        try {
          await this.mi('-exec-interrupt');
        } catch (error) {
          this.pausing = false;
          throw error;
        }
        return;
      case 'terminate':
        await this.leave(true);
        this.event('terminated');
        return;
      case 'disconnect':
        await this.leave(Boolean(args.terminateDebuggee));
        // After this response is written.
        setImmediate(() => this.exitGdb());
        return;
      default:
        throw new Error(
          `This GDB runs without its own debug adapter, so it has no ${command}.`,
        );
    }
  }

  private async attach(
    args: Record<string, any>,
  ): Promise<Record<string, any> | undefined> {
    if (args.program) {
      await this.mi(`-file-exec-and-symbols ${quoted(args.program)}`);
    }
    this.attaching = true;
    try {
      if (args.pid !== undefined) {
        await this.mi(`-target-attach ${Number(args.pid)}`);
      } else if (args.target) {
        await this.mi(`-target-select remote ${args.target}`);
      } else {
        throw new Error("attach requires either 'pid' or 'target'");
      }
    } finally {
      this.attaching = false;
    }
    this.running = false;
    const threads = await this.mi('-thread-info').catch(() => null);
    const current = Number(threads?.['current-thread-id']);
    if (Number.isFinite(current)) {
      this.thread = current;
    }
    this.event('stopped', {
      reason: 'attach',
      threadId: this.thread,
      allThreadsStopped: true,
    });
    return;
  }

  private async launch(
    args: Record<string, any>,
  ): Promise<Record<string, any> | undefined> {
    if (args.cwd) {
      await this.mi(`-environment-cd ${quoted(args.cwd)}`);
    }
    if (args.program) {
      await this.mi(`-file-exec-and-symbols ${quoted(args.program)}`);
    }
    if (args.args?.length) {
      await this.mi(
        `-exec-arguments ${(args.args as string[]).map(shellQuoted).join(' ')}`,
      );
    }
    for (const [name, value] of Object.entries(args.env ?? {})) {
      await this.console(`set environment ${name}=${value}`);
    }
    if (args.stopOnEntry) {
      await this.console('starti');
    } else {
      await this.resume(
        args.stopAtBeginningOfMainSubprogram
          ? '-exec-run --start'
          : '-exec-run',
      );
    }
    return;
  }

  /**
   * Ends the session's hold on the program.
   *
   * @param kill  Whether the program ends too.
   */
  private async leave(kill: boolean): Promise<void> {
    this.leaving = true;
    await this.halt();
    if (this.exited) {
      return;
    }
    await this.console(kill ? 'kill' : 'detach').catch(() => {});
  }

  private async threads(): Promise<Record<string, any>> {
    const listed = await this.mi('-thread-info');
    return {
      threads: (listed.threads ?? []).map((thread: Results) => ({
        id: Number(thread.id),
        name: thread.name ?? thread['target-id'] ?? `Thread ${thread.id}`,
      })),
    };
  }

  // --------------------------------------------------------------------------------------------------------------
  // Breakpoints and stepping
  // --------------------------------------------------------------------------------------------------------------

  /**
   * Makes GDB's breakpoints the ones wanted: the ones it has stay, with their numbers.
   *
   * @param had  The breakpoints it has, by what was asked for.
   * @param wanted  What is asked for now, each with the place `-break-insert` takes.
   *
   * @returns Each one as the editor is told of it.
   */
  private async place(
    had: Map<string, number>,
    wanted: {entry: Record<string, any>; place: string}[],
  ): Promise<Record<string, any>[]> {
    this.settingBreakpoints++;
    try {
      const keys = wanted.map(({entry, place}) =>
        JSON.stringify([
          place,
          entry.condition,
          entry.hitCondition,
          entry.logMessage,
        ]),
      );
      const gone = [...had].filter(([key]) => !keys.includes(key));
      if (gone.length) {
        await this.mi(
          `-break-delete ${gone.map(([, number]) => number).join(' ')}`,
        ).catch(() => {});
        gone.forEach(([key]) => had.delete(key));
      }
      const made: Record<string, any>[] = [];
      for (const [index, {entry, place}] of wanted.entries()) {
        const refused = (message: string) =>
          made.push({verified: false, message});
        if (entry.logMessage) {
          refused(
            "This GDB runs without its own debug adapter, so a C line takes no log message. The app's lines do.",
          );
          continue;
        }
        const hits = entry.hitCondition
          ? Number(String(entry.hitCondition).trim())
          : 0;
        if (!Number.isInteger(hits) || hits < 0) {
          refused('The hit count is a number of hits to pass over.');
          continue;
        }
        const number = had.get(keys[index]);
        try {
          if (number !== undefined) {
            const listed = await this.mi(`-break-info ${number}`);
            made.push(shownBreakpoint(listed.BreakpointTable?.body?.[0] ?? {}));
            continue;
          }
          const inserted = await this.mi(
            `-break-insert -f${entry.condition ? ` -c ${quoted(entry.condition)}` : ''}${
              hits ? ` -i ${hits}` : ''
            } ${place}`,
          );
          const breakpoint = shownBreakpoint(inserted.bkpt ?? {});
          had.set(keys[index], breakpoint.id);
          made.push(breakpoint);
        } catch (error: any) {
          refused(error.message);
        }
      }
      return made;
    } finally {
      this.settingBreakpoints--;
    }
  }

  private async setBreakpoints(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const path = String(args.source?.path ?? '');
    let had = this.sourceBreakpoints.get(path);
    if (!had) {
      had = new Map();
      this.sourceBreakpoints.set(path, had);
    }
    const wanted: Record<string, any>[] =
      args.breakpoints ?? (args.lines ?? []).map((line: number) => ({line}));
    const breakpoints = await this.place(
      had,
      wanted.map(entry => ({
        entry,
        place: `--source ${quoted(path)} --line ${Number(entry.line)}`,
      })),
    );
    return {breakpoints};
  }

  private async setFunctionBreakpoints(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const wanted: Record<string, any>[] = args.breakpoints ?? [];
    const breakpoints = await this.place(
      this.functionBreakpoints,
      wanted.map(entry => ({
        entry,
        place: `--function ${quoted(String(entry.name))}`,
      })),
    );
    return {breakpoints};
  }

  /**
   * Resumes the program for a request.
   *
   * @param command  The MI command that does.
   */
  private async resume(command: string): Promise<void> {
    this.asked = true;
    try {
      await this.mi(command);
    } catch (error) {
      this.asked = false;
      throw error;
    }
    // Before GDB's own word of it, which the next request may come ahead of.
    this.running = true;
  }

  private async step(
    args: Record<string, any>,
    command: string,
  ): Promise<undefined> {
    await this.resume(
      `${command}${args.granularity === 'instruction' ? '-instruction' : ''} --thread ${Number(args.threadId)}`,
    );
    return;
  }

  // --------------------------------------------------------------------------------------------------------------
  // The call stack and variables
  // --------------------------------------------------------------------------------------------------------------

  private async stackTrace(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const thread = Number(args.threadId);
    const start = Number(args.startFrame ?? 0);
    const levels = Number(args.levels ?? 0);
    const listed = await this.mi(
      `-stack-list-frames --thread ${thread}${
        levels ? ` ${start} ${start + levels - 1}` : ''
      }`,
    );
    const frames: Results[] = listed.stack ?? [];
    const stackFrames = frames
      .filter(frame => Number(frame.level) >= start)
      .map(frame => {
        const level = Number(frame.level);
        const key = `${thread}:${level}`;
        let id = this.frameIds.get(key);
        if (id === undefined) {
          id = this.nextId++;
          this.frameIds.set(key, id);
          this.frames.set(id, {thread, level});
        }
        const path: string | undefined = frame.fullname ?? frame.file;
        return {
          id,
          name: frame.func ?? '??',
          line: Number(frame.line ?? 0),
          column: 0,
          instructionPointerReference: frame.addr,
          source: path
            ? {name: path.slice(path.search(/[^\\/]*$/)), path}
            : undefined,
        };
      });
    // With a part of the stack asked for, the editor asks on until a part comes back short.
    return levels ? {stackFrames} : {stackFrames, totalFrames: frames.length};
  }

  private frame(frameId: unknown): {thread: number; level: number} {
    const frame = this.frames.get(Number(frameId));
    if (!frame) {
      throw new Error('That frame is from an earlier stop.');
    }
    return frame;
  }

  private open(what: Opened): number {
    const reference = this.nextId++;
    this.opened.set(reference, what);
    return reference;
  }

  private async scopes(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const frame = this.frame(args.frameId);
    return {
      scopes: [
        {
          name: 'Locals',
          presentationHint: 'locals',
          variablesReference: this.open({kind: 'locals', ...frame}),
          expensive: false,
        },
        {
          name: 'Registers',
          presentationHint: 'registers',
          variablesReference: this.open({kind: 'registers', ...frame}),
          expensive: true,
        },
      ],
    };
  }

  /**
   * A variable object as the editor shows it.
   *
   * @param reference  The reference it is listed under.
   * @param name  The name it shows by.
   * @param made  The object, as GDB answers it.
   *
   * @returns The variable.
   */
  private variable(
    reference: number,
    name: string,
    made: Results,
  ): Record<string, any> {
    this.objects.set(`${reference}:${name}`, made.name);
    const children = Number(made.numchild ?? 0);
    return {
      name,
      value: made.value ?? '',
      type: made.type || undefined,
      variablesReference: children
        ? this.open({kind: 'children', object: made.name})
        : 0,
    };
  }

  private async variables(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const reference = Number(args.variablesReference);
    const opened = this.opened.get(reference);
    if (!opened) {
      throw new Error('That value is from an earlier stop.');
    }
    if (opened.kind === 'children') {
      const listed = await this.mi(
        `-var-list-children --all-values ${quoted(opened.object)}`,
      );
      return {
        variables: ((listed.children ?? []) as Results[]).map(child =>
          this.variable(reference, child.exp ?? child.name, child),
        ),
      };
    }
    const place = `--thread ${opened.thread} --frame ${opened.level}`;
    if (opened.kind === 'registers') {
      this.registerNames ??= (await this.mi('-data-list-register-names'))[
        'register-names'
      ] as string[];
      const names = this.registerNames;
      const listed = await this.mi(`-data-list-register-values ${place} x`);
      return {
        variables: ((listed['register-values'] ?? []) as Results[])
          .filter(register => names[Number(register.number)])
          .map(register => ({
            name: names[Number(register.number)],
            value: register.value ?? '',
            variablesReference: 0,
          })),
      };
    }
    const listed = await this.mi(`-stack-list-variables ${place} --no-values`);
    const variables: Record<string, any>[] = [];
    const seen = new Set<string>();
    for (const local of (listed.variables ?? []) as Results[]) {
      // A name an inner block has again is the inner one.
      if (seen.has(local.name)) {
        continue;
      }
      seen.add(local.name);
      try {
        const made = await this.mi(
          `-var-create ${place} - * ${quoted(local.name)}`,
        );
        this.roots.push(made.name);
        variables.push(this.variable(reference, local.name, made));
      } catch (error: any) {
        variables.push({
          name: local.name,
          value: `<${error.message}>`,
          variablesReference: 0,
        });
      }
    }
    return {variables};
  }

  private async setVariable(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const reference = Number(args.variablesReference);
    const opened = this.opened.get(reference);
    if (!opened) {
      throw new Error('That value is from an earlier stop.');
    }
    if (opened.kind === 'registers') {
      const set = await this.mi(
        `-data-evaluate-expression --thread ${opened.thread} --frame ${opened.level} ${quoted(
          `$${args.name} = ${args.value}`,
        )}`,
      );
      return {value: set.value ?? ''};
    }
    const object = this.objects.get(`${reference}:${args.name}`);
    if (!object) {
      throw new Error(`${args.name} can't be set.`);
    }
    const set = await this.mi(
      `-var-assign ${quoted(object)} ${quoted(String(args.value))}`,
    );
    return {value: set.value ?? ''};
  }

  private async evaluate(
    args: Record<string, any>,
  ): Promise<Record<string, any>> {
    const frame =
      args.frameId === undefined ? undefined : this.frame(args.frameId);
    const expression = String(args.expression);
    if (args.context === 'repl') {
      return {
        result: await this.console(expression, frame),
        variablesReference: 0,
      };
    }
    const place = frame
      ? `--thread ${frame.thread} --frame ${frame.level} `
      : '';
    let made: Results;
    try {
      made = await this.mi(`-var-create ${place}- * ${quoted(expression)}`);
    } catch {
      // This one says what is wrong with the expression.
      const found = await this.mi(
        `-data-evaluate-expression ${place}${quoted(expression)}`,
      );
      return {result: found.value ?? '', variablesReference: 0};
    }
    this.roots.push(made.name);
    const children = Number(made.numchild ?? 0);
    return {
      result: made.value ?? '',
      type: made.type || undefined,
      variablesReference: children
        ? this.open({kind: 'children', object: made.name})
        : 0,
    };
  }
}

/**
 * One of GDB's breakpoints as the editor is told of it.
 *
 * @param breakpoint  The breakpoint, as MI lists it.
 *
 * @returns Its id, whether GDB has placed it, and where.
 */
function shownBreakpoint(breakpoint: Results): Record<string, any> & {
  id: number;
} {
  const path: string | undefined = breakpoint.fullname ?? breakpoint.file;
  return {
    id: Number(breakpoint.number),
    verified: breakpoint.addr !== '<PENDING>' && !('pending' in breakpoint),
    line: breakpoint.line === undefined ? undefined : Number(breakpoint.line),
    source: path
      ? {name: path.slice(path.search(/[^\\/]*$/)), path}
      : undefined,
    instructionReference: /^0x/.test(breakpoint.addr ?? '')
      ? breakpoint.addr
      : undefined,
  };
}

/**
 * Puts the bridge in front of a GDB that runs with `-i=mi3`.
 *
 * @param gdbInput  GDB's stdin.
 * @param gdbOutput  GDB's stdout.
 *
 * @returns The streams the debug adapter writes its requests to and reads the answers from, and the bridge.
 */
export function bridgeGdb(
  gdbInput: Writable,
  gdbOutput: Readable,
): {stdin: Writable; stdout: Readable; bridge: MiBridge} {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  return {
    stdin,
    stdout,
    bridge: new MiBridge(gdbInput, gdbOutput, stdin, stdout),
  };
}
