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
import type {CompileOptions} from '../compiler/options.mts';

// Where a press landed: what compiles and what the compiler refuses. That the handler sees the point Flow A's does
// is the frame tests' job (erb-frames, press-location).

const OPTIONS: CompileOptions = {
  filename: 'App.tsx',
  screen: {width: 240, height: 320},
};

/** An app whose body is `body`, with `elements` under its root, and `above` before the component. */
const appOf = (elements: string, body = '', above = '') =>
  "import {useCallback, useState} from 'react';\n" +
  "import {Pressable, ScrollView, Text, View} from 'embedded-react';\n" +
  `${above}\n` +
  'export function App() {\n' +
  '  const [at, setAt] = useState(0);\n' +
  `  ${body}\n` +
  '  return (\n' +
  '    <View>\n' +
  '      <Text>{at}</Text>\n' +
  `      ${elements}\n` +
  '    </View>\n' +
  '  );\n' +
  '}\n';

const compile = (source: string) => compilePackage(source, 'app', OPTIONS);

/** The message a compile fails with. */
const failure = (source: string) => {
  try {
    compile(source);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it compiled');
};

const PRESS_EVENTS = ['onPress', 'onPressIn', 'onPressOut', 'onLongPress'];
const FIELDS = ['locationX', 'locationY', 'pageX', 'pageY'];
const REFUSED = /only a press event carries where the press landed/;

describe('where a press landed, in a package', () => {
  it.each(
    PRESS_EVENTS.flatMap(event => FIELDS.map(field => [event, field] as const)),
  )('%s reads nativeEvent.%s', (event, field) => {
    compile(
      appOf(
        `<Pressable ${event}={event => setAt(event.nativeEvent.${field})} />`,
      ),
    );
  });

  it('reads each field from its own place', () => {
    const programOf = (read: string) =>
      compile(appOf(`<Pressable onPress={event => setAt(${read})} />`)).program;
    const programs = FIELDS.map(field =>
      programOf(`event.nativeEvent.${field}`),
    );
    expect(new Set(programs.map(program => program.join())).size).toBe(4);
    // The point on the screen is the one a touch handler reads.
    expect(programOf('event.nativeEvent.pageX')).toEqual(programOf('event.x'));
    expect(programOf('event.nativeEvent.pageY')).toEqual(programOf('event.y'));
  });

  it.each([
    ['in math', 'event => setAt(event.nativeEvent.locationX / 240)'],
    [
      'through a constant',
      'event => { const x = event.nativeEvent.locationX; setAt(x * 2); }',
    ],
    [
      'in a test',
      'event => { if (event.nativeEvent.locationY > 20) setAt(1); }',
    ],
    ['under another name', 'press => setAt(press.nativeEvent.pageY)'],
  ])('reads it %s', (_name, handler) => {
    compile(appOf(`<Pressable onPress={${handler}} />`));
  });

  it('reads it in a useCallback, a callback prop and a list row', () => {
    compile(
      appOf(
        '<Pressable onPress={tapped} />',
        'const tapped = useCallback(event => setAt(event.nativeEvent.locationX), []);',
      ),
    );
    const bar =
      'function Bar({onSeek}) {\n' +
      '  return <Pressable onPress={event => onSeek(event.nativeEvent.locationX)} />;\n' +
      '}\n';
    compile(appOf('<Bar onSeek={x => setAt(x)} />', '', bar));
    const passed =
      'function Bar({onPress}) {\n' +
      '  return <Pressable onPress={onPress} />;\n' +
      '}\n';
    compile(
      appOf(
        '<Bar onPress={event => setAt(event.nativeEvent.locationY)} />',
        '',
        passed,
      ),
    );
    compile(
      appOf(
        '{rows.map(row => <Pressable key={row.id} onPress={event => setAt(event.nativeEvent.locationX + row.id)} />)}',
        'const [rows, setRows] = useState([{id: 1}]);',
      ),
    );
  });

  it('lets a press and a touch share a useCallback that reads the screen point', () => {
    compile(
      appOf(
        '<Pressable onPress={moved} /><View onTouchEnd={moved} />',
        'const moved = useCallback(event => setAt(event.x), []);',
      ),
    );
  });

  it.each([
    ['onTouchStart', 'View'],
    ['onTouchMove', 'View'],
    ['onTouchEnd', 'View'],
    ['onLayout', 'View'],
    ['onScroll', 'ScrollView'],
  ])('refuses it in %s', (event, tag) => {
    for (const field of FIELDS) {
      expect(
        failure(
          appOf(
            `<${tag} ${event}={event => setAt(event.nativeEvent.${field})} />`,
          ),
        ),
      ).toMatch(REFUSED);
    }
  });

  it('refuses it where a useCallback is also a touch handler', () => {
    const body =
      'const tapped = useCallback(event => setAt(event.nativeEvent.locationX), []);';
    expect(
      failure(
        appOf(
          '<Pressable onPress={tapped} /><View onTouchEnd={tapped} />',
          body,
        ),
      ),
    ).toMatch(REFUSED);
    expect(
      failure(
        appOf(
          '<View onTouchEnd={tapped} /><Pressable onPress={tapped} />',
          body,
        ),
      ),
    ).toMatch(REFUSED);
  });

  it('refuses a field a press does not carry, and one read off the event itself', () => {
    expect(
      failure(
        appOf(
          '<Pressable onPress={event => setAt(event.nativeEvent.timestamp)} />',
        ),
      ),
    ).toMatch(/unsupported member expression/);
    expect(
      failure(appOf('<Pressable onPress={event => setAt(event.locationX)} />')),
    ).toMatch(/unsupported member expression/);
  });

  it('refuses it off a name that is not the event', () => {
    expect(
      failure(
        appOf('<Pressable onPress={() => setAt(event.nativeEvent.pageX)} />'),
      ),
    ).toMatch(/unsupported member expression|not defined|unknown/);
  });
});
