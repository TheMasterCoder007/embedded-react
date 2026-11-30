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
import {PassThrough} from 'node:stream';
import {readMessages, writeMessage, type Message} from '../debug-adapter.mts';
import {bridgeGdb, LOG_MARK, parseRecord, quoted} from '../gdb-mi.mts';

type Body = Record<string, any>;

const FRAME =
  'frame={addr="0x10043854",func="erb_load",args=[],file="runtime/erb_runtime.c",fullname="/work/runtime/erb_runtime.c",line="2057",arch="armv6s-m"}';

/** A stand-in for `gdb -i=mi3`: it answers each command from a script and records what it was sent. */
class FakeMi {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly commands: string[] = [];
  /** What a command prints, by what it starts with: the line that starts with `^` is its result. */
  readonly answers: [string, string[]][] = [];

  constructor() {
    let buffered = '';
    this.stdin.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      const lines = buffered.split('\n');
      buffered = lines.pop()!;
      for (const line of lines) {
        const [, token, command] = /^(\d+)(.*)$/.exec(line) ?? [];
        if (token === undefined) {
          this.commands.push(line);
          continue;
        }
        this.commands.push(command);
        const answer = this.answers.find(([start]) =>
          command.startsWith(start),
        )?.[1] ?? ['^done'];
        this.print(
          ...answer.map(printed =>
            printed.startsWith('^') ? token + printed : printed,
          ),
          '(gdb) ',
        );
      }
    });
  }

  print(...lines: string[]): void {
    this.stdout.write(lines.map(line => `${line}\n`).join(''));
  }

  answer(start: string, ...lines: string[]): void {
    this.answers.unshift([start, lines]);
  }
}

/** The debug adapter's end of the bridge. */
class Session {
  readonly gdb = new FakeMi();
  /** Each response and event, in the order it came. */
  readonly got: Message[] = [];
  private readonly bridge = bridgeGdb(this.gdb.stdin, this.gdb.stdout);
  private readonly responses = new Map<number, (response: Message) => void>();
  private readonly eventWaiters: {name: string; take(event: Message): void}[] =
    [];
  private seq = 1;

  constructor() {
    readMessages(this.bridge.stdout, message => {
      this.got.push(message);
      if (message.type === 'response') {
        this.responses.get(message.request_seq)?.(message);
        return;
      }
      const waiter = this.eventWaiters.findIndex(
        candidate => candidate.name === message.event,
      );
      if (waiter >= 0) {
        this.eventWaiters.splice(waiter, 1)[0].take(message);
      }
    });
  }

  request(command: string, args?: Body): Promise<Message> {
    return new Promise(resolve => {
      const seq = this.seq++;
      this.responses.set(seq, resolve);
      writeMessage(this.bridge.stdin, {
        seq,
        type: 'request',
        command,
        arguments: args,
      });
    });
  }

  nextEvent(name: string): Promise<Message> {
    return new Promise(take => this.eventWaiters.push({name, take}));
  }

  events(name: string): Message[] {
    return this.got.filter(message => message.event === name);
  }

  /** Attaches to a board, which is left halted. */
  async attach(): Promise<void> {
    await this.request('initialize');
    const attached = this.request('attach', {target: 'localhost:3333'});
    await this.request('configurationDone');
    expect((await attached).success).toBe(true);
    this.gdb.commands.length = 0;
  }

  /** Stops the board at a breakpoint. */
  async stop(): Promise<Message> {
    const stopped = this.nextEvent('stopped');
    this.gdb.print(
      `*stopped,reason="breakpoint-hit",disp="keep",bkptno="2",${FRAME},thread-id="1",stopped-threads="all"`,
    );
    return stopped;
  }
}

describe('parseRecord', () => {
  it('reads a result with tuples and lists', () => {
    expect(
      parseRecord(
        '12^done,bkpt={number="1",addr="<PENDING>",locations=[{number="1.1"}]},stack=[frame={level="0"},frame={level="1"}],empty=[]',
      ),
    ).toEqual({
      kind: 'result',
      token: 12,
      state: 'done',
      results: {
        bkpt: {number: '1', addr: '<PENDING>', locations: [{number: '1.1'}]},
        stack: [{level: '0'}, {level: '1'}],
        empty: [],
      },
    });
  });

  it("reads a string's escapes, and the bytes GDB writes in octal as text", () => {
    expect(parseRecord('~"@erb caf\\303\\251 \\"q\\" a\\tb\\\\c\\n"')).toEqual({
      kind: 'stream',
      mark: '~',
      text: '@erb café "q" a\tb\\c\n',
    });
  });

  it('reads the records GDB sends by itself, and takes any other line as output', () => {
    expect(parseRecord('*running,thread-id="all"')).toEqual({
      kind: 'async',
      mark: '*',
      name: 'running',
      results: {'thread-id': 'all'},
    });
    expect(parseRecord('=thread-group-added,id="i1"')).toMatchObject({
      mark: '=',
      name: 'thread-group-added',
    });
    expect(parseRecord('(gdb) ')).toEqual({kind: 'prompt'});
    expect(parseRecord('frame 3 written')).toEqual({
      kind: 'other',
      text: 'frame 3 written',
    });
    expect(parseRecord('^done,broken={')).toMatchObject({kind: 'other'});
  });
});

describe('quoted', () => {
  it('escapes what an MI argument can not hold as it is', () => {
    expect(quoted('source C:\\dir\\erb.py')).toBe(
      '"source C:\\\\dir\\\\erb.py"',
    );
    expect(quoted('print "a"')).toBe('"print \\"a\\""');
  });
});

describe('the GDB/MI bridge', () => {
  it('has GDB read commands while the board runs', async () => {
    const session = new Session();
    const response = await session.request('initialize');
    expect(response.body.supportsFunctionBreakpoints).toBe(true);
    expect(session.gdb.commands).toContain('-gdb-set mi-async on');
    expect(session.gdb.commands).toContain('-enable-frame-filters');
  });

  it("runs a console command and answers what it printed, without the log's lines", async () => {
    const session = new Session();
    session.gdb.answer(
      '-interpreter-exec console "erb dap',
      `~"${LOG_MARK}press 1\\n${LOG_MARK}press 2"`,
      '~"\\n"',
      '~"@erb {\\"files\\": "',
      '~"[\\"App.tsx\\"]}\\n"',
      '~"no line end"',
      '^done',
    );
    const response = await session.request('evaluate', {
      expression: 'erb dap e30=',
      context: 'repl',
    });
    expect(response.body.result).toBe(
      '@erb {"files": ["App.tsx"]}\nno line end',
    );
    expect(session.events('output').map(event => event.body.output)).toEqual([
      'press 1\n',
      'press 2\n',
    ]);
  });

  it("fails a console command with GDB's message", async () => {
    const session = new Session();
    session.gdb.answer(
      '-interpreter-exec console "nosuch"',
      '&"Undefined command: \\"nosuch\\".\\n"',
      '^error,msg="Undefined command: \\"nosuch\\"."',
    );
    const response = await session.request('evaluate', {
      expression: 'nosuch',
      context: 'repl',
    });
    expect(response.success).toBe(false);
    expect(response.message).toBe('Undefined command: "nosuch".');
  });

  it('attaches once the editor has sent its breakpoints, and tells the stop as the attach', async () => {
    const session = new Session();
    session.gdb.answer(
      '-target-select',
      '=thread-created,id="1",group-id="i1"',
      `*stopped,${FRAME},thread-id="1",stopped-threads="all"`,
      '^connected',
    );
    session.gdb.answer(
      '-thread-info',
      '^done,threads=[{id="2",target-id="Thread 2"}],current-thread-id="2"',
    );
    await session.request('initialize');
    const attached = session.request('attach', {
      program: '/work/my firmware.elf',
      target: 'localhost:3333',
    });
    await session.request('setFunctionBreakpoints', {
      breakpoints: [{name: 'erb_load'}],
    });
    expect(session.gdb.commands.join('\n')).not.toContain('-target-select');
    await session.request('configurationDone');
    expect((await attached).success).toBe(true);
    expect(session.gdb.commands).toContain(
      '-file-exec-and-symbols "/work/my firmware.elf"',
    );
    expect(session.gdb.commands).toContain(
      '-target-select remote localhost:3333',
    );
    expect(session.events('stopped').map(event => event.body)).toEqual([
      {reason: 'attach', threadId: 2, allThreadsStopped: true},
    ]);
  });

  it('launches a program with its arguments', async () => {
    const session = new Session();
    session.gdb.answer('-exec-run', '^running', '*running,thread-id="all"');
    await session.request('initialize');
    const launched = session.request('launch', {
      program: '/work/host',
      args: ['frame.raw', '122,142 122,142', "it's"],
    });
    await session.request('configurationDone');
    expect((await launched).success).toBe(true);
    expect(session.gdb.commands).toContain(
      "-exec-arguments frame.raw '122,142 122,142' 'it'\\''s'",
    );
    expect(session.events('continued')).toEqual([]);
  });

  it('sets breakpoints on C lines, and keeps the ones that stay', async () => {
    const session = new Session();
    await session.attach();
    session.gdb.answer(
      '-break-insert',
      '^done,bkpt={number="3",type="breakpoint",addr="0x10043854",file="runtime/erb_runtime.c",fullname="/work/runtime/erb_runtime.c",line="2058",times="0"}',
    );
    session.gdb.answer(
      '-break-insert -f --source "/work/other.c"',
      '^done,bkpt={number="4",type="breakpoint",addr="<PENDING>",pending="-source /work/other.c -line 9",times="0"}',
    );
    session.gdb.answer(
      '-break-info 3',
      '^done,BreakpointTable={nr_rows="1",body=[bkpt={number="3",addr="0x10043854",fullname="/work/runtime/erb_runtime.c",line="2058"}]}',
    );
    const source = {path: '/work/runtime/erb_runtime.c'};
    const set = await session.request('setBreakpoints', {
      source,
      breakpoints: [
        {line: 2057, condition: 'bytes > 4', hitCondition: '2'},
        {line: 2060, logMessage: 'loaded'},
      ],
    });
    expect(session.gdb.commands).toEqual([
      '-break-insert -f -c "bytes > 4" -i 2 --source "/work/runtime/erb_runtime.c" --line 2057',
    ]);
    expect(set.body.breakpoints[0]).toMatchObject({
      id: 3,
      verified: true,
      line: 2058,
      source: {name: 'erb_runtime.c', path: '/work/runtime/erb_runtime.c'},
    });
    expect(set.body.breakpoints[1].verified).toBe(false);
    expect(set.body.breakpoints[1].message).toMatch(/takes no log message/);

    const pending = await session.request('setBreakpoints', {
      source: {path: '/work/other.c'},
      breakpoints: [{line: 9}],
    });
    expect(pending.body.breakpoints).toMatchObject([{id: 4, verified: false}]);

    session.gdb.commands.length = 0;
    const kept = await session.request('setBreakpoints', {
      source,
      breakpoints: [{line: 2057, condition: 'bytes > 4', hitCondition: '2'}],
    });
    expect(session.gdb.commands).toEqual(['-break-info 3']);
    expect(kept.body.breakpoints[0].id).toBe(3);

    session.gdb.commands.length = 0;
    await session.request('setBreakpoints', {source, breakpoints: []});
    expect(session.gdb.commands).toEqual(['-break-delete 3']);
  });

  it("tells a breakpoint GDB places later, and not the script's own", async () => {
    const session = new Session();
    await session.attach();
    const changed = session.nextEvent('breakpoint');
    session.gdb.print(
      '=breakpoint-modified,bkpt={number="-5",addr="0x10000000",times="1"}',
      '=breakpoint-modified,bkpt={number="4",addr="0x10000400",fullname="/work/other.c",line="9",times="0"}',
    );
    expect((await changed).body).toMatchObject({
      reason: 'changed',
      breakpoint: {id: 4, verified: true, line: 9},
    });
    expect(session.events('breakpoint')).toHaveLength(1);
  });

  it('answers a resume before the stop it runs to, with no event of its own', async () => {
    const session = new Session();
    await session.attach();
    session.gdb.answer(
      '-exec-next',
      '^running',
      '*running,thread-id="all"',
      '~"2058\\t  code();\\n"',
      `*stopped,reason="end-stepping-range",${FRAME},thread-id="1",stopped-threads="all"`,
    );
    const stopped = session.nextEvent('stopped');
    await session.request('next', {threadId: 1});
    expect((await stopped).body).toEqual({
      reason: 'step',
      threadId: 1,
      allThreadsStopped: true,
    });
    expect(session.gdb.commands).toEqual(['-exec-next --thread 1']);
    expect(session.got.slice(-2).map(message => message.type)).toEqual([
      'response',
      'event',
    ]);
    expect(session.events('continued')).toEqual([]);
    expect(session.events('output')).toEqual([]);
  });

  it('tells a resume typed in the console, and a stop at a breakpoint with its number', async () => {
    const session = new Session();
    await session.attach();
    session.gdb.answer(
      '-interpreter-exec console "continue"',
      '^running',
      '*running,thread-id="all"',
    );
    const continued = session.nextEvent('continued');
    await session.request('evaluate', {
      expression: 'continue',
      context: 'repl',
    });
    expect((await continued).body.allThreadsContinued).toBe(true);
    expect((await session.stop()).body).toEqual({
      reason: 'breakpoint',
      threadId: 1,
      allThreadsStopped: true,
      hitBreakpointIds: [2],
    });
  });

  it('tells the stop a pause made as a pause, and any other signal by its name', async () => {
    const session = new Session();
    await session.attach();
    const signal =
      '*stopped,reason="signal-received",signal-name="SIGINT",signal-meaning="Interrupt",thread-id="1",stopped-threads="all"';
    session.gdb.answer('-exec-interrupt', '^done', signal);
    const paused = session.nextEvent('stopped');
    await session.request('pause', {threadId: 1});
    expect((await paused).body.reason).toBe('pause');
    const stopped = session.nextEvent('stopped');
    session.gdb.print(signal.replace('SIGINT', 'SIGSEGV'));
    expect((await stopped).body).toMatchObject({
      reason: 'signal',
      text: 'SIGSEGV',
    });
  });

  it("asks which thread a stop at the script's breakpoint is on, as GDB says nothing of it", async () => {
    const session = new Session();
    await session.attach();
    session.gdb.answer(
      '-thread-list-ids',
      '^done,thread-ids={thread-id="3",thread-id="1"},current-thread-id="3",number-of-threads="2"',
    );
    const stopped = session.nextEvent('stopped');
    session.gdb.print('~"[Switching to Thread 1070501748]\\n"', '*stopped');
    expect((await stopped).body).toEqual({
      reason: 'breakpoint',
      allThreadsStopped: true,
      threadId: 3,
    });
  });

  it("answers the call stack, a frame's locals and registers, and what a value holds", async () => {
    const session = new Session();
    await session.attach();
    const stopped = await session.stop();
    session.gdb.answer(
      '-stack-list-frames',
      `^done,stack=[frame={level="0",addr="0x10043854",func="erb_load",file="runtime/erb_runtime.c",fullname="/work/runtime/erb_runtime.c",line="2057"},frame={level="1",addr="0x100173f0",func="erb_vm_run [App.tsx:32  onPress]"}]`,
    );
    session.gdb.answer(
      '-stack-list-variables',
      '^done,variables=[{name="bytes",arg="1"},{name="config"},{name="bytes"}]',
    );
    session.gdb.answer(
      '-var-create --thread 1 --frame 0 - * "bytes"',
      '^done,name="var1",numchild="0",value="12",type="size_t",has_more="0"',
    );
    session.gdb.answer(
      '-var-create --thread 1 --frame 0 - * "config"',
      '^done,name="var2",numchild="2",value="{...}",type="ErbConfig",has_more="0"',
    );
    session.gdb.answer(
      '-var-list-children',
      '^done,numchild="2",children=[child={name="var2.arena",exp="arena",numchild="0",value="0x0",type="void *"},child={name="var2.count",exp="count",numchild="0",value="3",type="int"}],has_more="0"',
    );
    session.gdb.answer(
      '-data-list-register-names',
      '^done,register-names=["r0","","pc"]',
    );
    session.gdb.answer(
      '-data-list-register-values',
      '^done,register-values=[{number="0",value="0x1"},{number="2",value="0x10043854"}]',
    );
    session.gdb.answer('-var-assign', '^done,value="4"');

    const stack = await session.request('stackTrace', {
      threadId: stopped.body.threadId,
    });
    expect(stack.body.totalFrames).toBe(2);
    expect(stack.body.stackFrames[0]).toMatchObject({
      name: 'erb_load',
      line: 2057,
      source: {name: 'erb_runtime.c', path: '/work/runtime/erb_runtime.c'},
    });
    expect(stack.body.stackFrames[1].name).toBe(
      'erb_vm_run [App.tsx:32  onPress]',
    );
    const again = await session.request('stackTrace', {threadId: 1});
    expect(again.body.stackFrames[0].id).toBe(stack.body.stackFrames[0].id);

    const scopes = await session.request('scopes', {
      frameId: stack.body.stackFrames[0].id,
    });
    const [locals, registers] = scopes.body.scopes;
    expect([locals.name, registers.name]).toEqual(['Locals', 'Registers']);
    const listed = await session.request('variables', {
      variablesReference: locals.variablesReference,
    });
    expect(listed.body.variables).toMatchObject([
      {name: 'bytes', value: '12', type: 'size_t', variablesReference: 0},
      {name: 'config', value: '{...}', type: 'ErbConfig'},
    ]);
    const fields = await session.request('variables', {
      variablesReference: listed.body.variables[1].variablesReference,
    });
    expect(
      fields.body.variables.map(
        (field: Body) => `${field.name}=${field.value}`,
      ),
    ).toEqual(['arena=0x0', 'count=3']);
    const set = await session.request('setVariable', {
      variablesReference: listed.body.variables[1].variablesReference,
      name: 'count',
      value: '4',
    });
    expect(set.body.value).toBe('4');
    expect(session.gdb.commands.at(-1)).toBe('-var-assign "var2.count" "4"');
    const values = await session.request('variables', {
      variablesReference: registers.variablesReference,
    });
    expect(values.body.variables).toMatchObject([
      {name: 'r0', value: '0x1'},
      {name: 'pc', value: '0x10043854'},
    ]);

    // GDB drops the values of a stop at the next one.
    session.gdb.commands.length = 0;
    await session.stop();
    expect(session.gdb.commands).toEqual([
      '-var-delete var1',
      '-var-delete var2',
    ]);
    const stale = await session.request('scopes', {
      frameId: stack.body.stackFrames[0].id,
    });
    expect(stale.success).toBe(false);
  });

  it('evaluates an expression in a frame, and says what is wrong with one', async () => {
    const session = new Session();
    await session.attach();
    await session.stop();
    session.gdb.answer(
      '-stack-list-frames',
      '^done,stack=[frame={level="0",func="erb_load"}]',
    );
    session.gdb.answer(
      '-var-create --thread 1 --frame 0 - * "bytes + 1"',
      '^done,name="var1",numchild="0",value="13",type="unsigned int"',
    );
    session.gdb.answer(
      '-var-create --thread 1 --frame 0 - * "nosuch"',
      '^error,msg="-var-create: unable to create variable object"',
    );
    session.gdb.answer(
      '-data-evaluate-expression',
      '^error,msg="No symbol \\"nosuch\\" in current context."',
    );
    const stack = await session.request('stackTrace', {threadId: 1});
    const frameId = stack.body.stackFrames[0].id;
    const value = await session.request('evaluate', {
      expression: 'bytes + 1',
      frameId,
      context: 'hover',
    });
    expect(value.body).toMatchObject({result: '13', type: 'unsigned int'});
    const wrong = await session.request('evaluate', {
      expression: 'nosuch',
      frameId,
      context: 'watch',
    });
    expect(wrong.message).toBe('No symbol "nosuch" in current context.');
    await session.request('evaluate', {
      expression: 'erb print count',
      frameId,
      context: 'repl',
    });
    expect(session.gdb.commands.at(-1)).toBe(
      '-interpreter-exec --thread 1 --frame 0 console "erb print count"',
    );
  });

  it('halts a running board to leave it, without a stop for the editor, and ends GDB', async () => {
    const session = new Session();
    await session.attach();
    session.gdb.answer(
      '-exec-continue',
      '^running',
      '*running,thread-id="all"',
    );
    session.gdb.answer(
      '-exec-interrupt',
      '^done',
      '*stopped,reason="signal-received",signal-name="SIGINT",thread-id="1",stopped-threads="all"',
    );
    await session.request('continue', {threadId: 1});
    session.gdb.commands.length = 0;
    const response = await session.request('disconnect', {
      terminateDebuggee: false,
    });
    expect(response.success).toBe(true);
    await new Promise(resolve => setImmediate(resolve));
    expect(session.gdb.commands).toEqual([
      '-exec-interrupt',
      '-interpreter-exec console "detach"',
      '-gdb-exit',
    ]);
    expect(session.events('stopped')).toHaveLength(1);
  });

  it('tells the end of a program GDB ran, and what it printed', async () => {
    const session = new Session();
    await session.request('initialize');
    const terminated = session.nextEvent('terminated');
    session.gdb.print(
      'frame written',
      '*stopped,reason="exited",exit-code="03"',
    );
    await terminated;
    expect(session.events('output')[0].body).toEqual({
      category: 'stdout',
      output: 'frame written\n',
    });
    expect(session.events('exited')[0].body).toEqual({exitCode: 3});
  });

  it('refuses what it has no command for, by name', async () => {
    const session = new Session();
    const response = await session.request('disassemble', {});
    expect(response.success).toBe(false);
    expect(response.message).toMatch(/has no disassemble/);
  });
});
