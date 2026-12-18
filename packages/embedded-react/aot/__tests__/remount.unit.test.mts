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
import {compilePackage} from '../compile.mts';
import {lowerApp} from '../compiler/lower.mts';
import {resolveOptions} from '../compiler/options.mts';
import {OP} from '../compiler/package/bytecode.mts';
import {Table} from '../compiler/package/format.mts';
import type {MountScope} from '../compiler/types.mts';

// What a component in a branch owns belongs to the branch, which starts it again each time it is built. What that
// shows is checked in both flows by the remount frames.

const SCREEN = {filename: 'App.tsx', screen: {width: 240, height: 320}};

const HEAD =
  "import {useEffect, useRef, useState} from 'react';\n" +
  "import {Pressable, Text, View, useAnimatedValue} from 'embedded-react';\n";

/** A panel with a state, a ref and an animated value, `hooks` after them and `jsx` beside its text. */
const panel = (hooks = '', jsx = '') =>
  'function Panel({onDone}: any) {\n' +
  '  const [count, setCount] = useState(0);\n' +
  '  const seen = useRef(0);\n' +
  '  const fade = useAnimatedValue(1);\n' +
  `${hooks}\n` +
  '  return <View style={{opacity: fade}}>' +
  '<Pressable onPress={() => { seen.current += 1; setCount(count + seen.current); }}><Text>{count}</Text></Pressable>' +
  `${jsx}</View>;\n}\n`;

/** An app with the state `open`, `hooks` in the App and `jsx` in its View. */
const appOf = (components: string, jsx: string, hooks = '') =>
  `${HEAD}${components}export function App() {\n` +
  '  const [open, setOpen] = useState(true);\n' +
  `  const [items, setItems] = useState([{id: 1}]);\n${hooks}\n` +
  '  return <View><Pressable onPress={() => setOpen(!open)}><Text>{items.length}</Text></Pressable>' +
  `${jsx}</View>;\n}\n`;

const lower = (source: string) => lowerApp(source, resolveOptions(SCREEN));

/** How deep a scope sits: 1 for a branch at the top, 0 for none. */
const depth = (scope: MountScope | null | undefined): number =>
  scope ? 1 + depth(scope.parent) : 0;

const OP_NAMES = Object.fromEntries(
  Object.entries(OP).map(([name, {code}]) => [code, name]),
);

/**
 * How often each instruction appears in a program.
 *
 * @param source  The app.
 *
 * @returns The counts, by name.
 */
function opCounts(source: string): Record<string, number> {
  const bytes = compilePackage(source, 'app', SCREEN).program;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  const directory = 24 + u16(18) * 16 + u16(20) * 8;
  let code = {offset: 0, length: 0};
  for (let index = 0; index < u16(22); index++) {
    const entry = directory + index * 12;
    if (u16(entry) === Table.code) {
      code = {offset: u32(entry + 4), length: u32(entry + 8)};
    }
  }
  const counts: Record<string, number> = {};
  for (let at = 0; at < code.length / 4;) {
    const name = OP_NAMES[u32(code.offset + at * 4) & 0xff];
    counts[name] = (counts[name] ?? 0) + 1;
    at += OP[name as keyof typeof OP].words;
  }
  return counts;
}

describe('what a branch owns', () => {
  it('is the state, refs and animated values of the components in it', () => {
    const {root} = lower(appOf(panel(), '{open && <Panel />}'));
    const [conditional] = root.node.children.flatMap(child =>
      child.kind === 'conditional' ? [child] : [],
    );
    const {whenTrue, whenFalse} = conditional.scopes!;
    expect(whenTrue.states.map(state => state.name)).toEqual(['count']);
    expect(whenTrue.refs).toHaveLength(1);
    expect(whenTrue.animations).toHaveLength(1);
    expect(whenTrue.parent).toBeNull();
    expect(whenFalse.states).toEqual([]);
  });

  it('is nothing for a component outside every branch', () => {
    const {output} = lower(
      appOf(
        panel(
          '  useEffect(() => { setCount(1); return () => onDone(); }, []);',
        ),
        '<Panel onDone={() => setOpen(false)} />',
      ),
    );
    // A mount-once effect there never ends, so its cleanup is left out.
    expect(output.mountEffects.map(effect => effect.kind)).toEqual(['inline']);
    expect(output.mountEffects[0].scope).toBeUndefined();
  });

  it('is a branch inside it, apart', () => {
    const inner =
      'function Inner() { const [taps, setTaps] = useState(0);' +
      ' return <Pressable onPress={() => setTaps(taps + 1)}><Text>{taps}</Text></Pressable>; }\n';
    const {root, output} = lower(
      appOf(
        inner + panel('', '{count > 1 && <Inner />}'),
        '{open && <Panel />}',
      ),
    );
    const outer = root.node.children.flatMap(child =>
      child.kind === 'conditional' ? [child] : [],
    )[0].scopes!.whenTrue;
    // The inner branch's state is its own, to start again while the outer one stays.
    expect(outer.states.map(state => state.name)).toEqual(['count']);
    expect(output.childStateRecords.map(state => state.name)).toEqual([
      'count',
      'taps',
    ]);
  });

  it('is none in a list row, whose branches are toggled', () => {
    const {output} = lower(
      appOf(
        panel('  useEffect(() => { setCount(2); }, []);'),
        '{items.map(item => <View key={item.id}>{open && <Panel />}</View>)}',
      ),
    );
    expect(output.mountEffects.every(effect => !effect.scope)).toBe(true);
  });
});

describe("a branch's effects", () => {
  /** [what, the panel's hooks, each mount effect's kind, whether it has a cleanup to run] */
  const EFFECTS: [string, string, string, boolean][] = [
    [
      'a mount effect',
      '  useEffect(() => { setCount(1); }, []);',
      'inline',
      false,
    ],
    [
      'a mount effect that returns early',
      '  useEffect(() => { if (count > 0) return; setCount(1); }, []);',
      'call',
      false,
    ],
    [
      'a mount effect with a cleanup',
      '  useEffect(() => { setCount(1); return () => onDone(); }, []);',
      'depEffect',
      true,
    ],
    [
      'a dep-driven effect',
      '  useEffect(() => { onDone(); }, [count]);',
      'depEffect',
      false,
    ],
    [
      'a dep-driven effect with a cleanup',
      '  useEffect(() => { seen.current = count; return () => onDone(); }, [count]);',
      'depEffect',
      true,
    ],
  ];

  it.each(EFFECTS)('%s runs with its branch', (_, hooks, kind, hasCleanup) => {
    const {output} = lower(
      appOf(panel(hooks), '{open && <Panel onDone={() => setOpen(false)} />}'),
    );
    const [effect] = output.mountEffects;
    expect(output.mountEffects).toHaveLength(1);
    expect(effect.kind).toBe(kind);
    expect(depth(effect.scope)).toBe(1);
    expect(effect.kind === 'depEffect' && effect.effect.hasCleanup).toBe(
      hasCleanup,
    );
  });

  it('a mount effect kept for its cleanup has no deps to check', () => {
    const {output} = lower(
      appOf(
        panel(
          '  useEffect(() => { setCount(1); return () => onDone(); }, []);',
        ),
        '{open && <Panel onDone={() => setOpen(false)} />}',
      ),
    );
    expect(output.dependencyEffects).toEqual([]);
  });

  it("an effect of the App's is not a branch's", () => {
    const {output} = lower(
      appOf(
        panel(),
        '{open && <Panel />}',
        '  useEffect(() => { setItems([]); }, []);',
      ),
    );
    expect(output.mountEffects.map(effect => depth(effect.scope))).toEqual([0]);
  });
});

describe("a branch's timers", () => {
  /** [what, the panel's hooks, the App's JSX, each timer's depth] */
  const TIMERS: [string, string, string, number[]][] = [
    [
      'one an effect starts',
      '  useEffect(() => { setInterval(() => setCount(value => value + 1), 100); }, []);',
      '{open && <Panel />}',
      [1],
    ],
    [
      'one a handler starts',
      '',
      '{open && <Panel />}<Pressable onPress={() => setTimeout(() => setOpen(true), 50)}><Text>t</Text></Pressable>',
      [0],
    ],
    [
      'one the function it is given starts',
      '  useEffect(() => { onDone(); }, []);',
      '{open && <Panel onDone={() => { setTimeout(() => setOpen(false), 50); }} />}',
      [0],
    ],
    [
      'one in each side of a ternary',
      '  useEffect(() => { setTimeout(() => setCount(1), 50); }, []);',
      '{open ? <Panel /> : <View><Panel /></View>}',
      [1, 1],
    ],
  ];

  it.each(TIMERS)('%s', (_, hooks, jsx, depths) => {
    const {output} = lower(appOf(panel(hooks), jsx));
    expect(output.timerFunctions.map(timer => depth(timer.scope))).toEqual(
      depths,
    );
  });

  it("one a handler starts in a branch of the panel's own is the panel's", () => {
    const nested = panel(
      '',
      '{count > 1 && <Pressable onPress={() => setTimeout(() => setCount(0), 50)}><Text>later</Text></Pressable>}',
    );
    const {output} = lower(appOf(nested, '{open && <Panel />}'));
    expect(output.timerFunctions.map(timer => depth(timer.scope))).toEqual([1]);
  });

  it('stop when the branch is destroyed', () => {
    const timed = panel(
      '  useEffect(() => { setInterval(() => setCount(value => value + 1), 100); }, []);',
    );
    expect(opCounts(appOf(timed, '{open && <Panel />}')).TSTOP).toBe(1);
    expect(opCounts(appOf(timed, '<Panel />')).TSTOP).toBeUndefined();
  });
});

describe('a program with no component in a branch', () => {
  it('queues and stops nothing for its branches', () => {
    const counts = opCounts(
      appOf('', '{open && <Text>open</Text>}{items.length > 1 && <View />}'),
    );
    expect(counts.TSTOP).toBeUndefined();
    expect(counts.EFFECT).toBeUndefined();
    expect(counts.AVSET).toBeUndefined();
  });
});
