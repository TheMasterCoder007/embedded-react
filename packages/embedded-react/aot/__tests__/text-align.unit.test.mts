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
import {nodesOf} from '../compiler/ir/nodes.mts';
import {lowerStyle} from '../style-map.mts';

// textAlign: the constant it lowers to, and a value state picks. How aligned text is drawn is erb:frames' job
// (the text-align fixture).

const SCREEN = {screen: {width: 240, height: 320}};

/** An app that is one element with a style. */
const appOf = (style: string, tag = 'Text') =>
  "import {useState} from 'react';\n" +
  "import {Text, View} from 'embedded-react';\n" +
  'export function App() {\n' +
  '  const [ended, setEnded] = useState(false);\n' +
  `  return <${tag} style={${style}}>${tag === 'Text' ? 'hi' : ''}</${tag}>;\n` +
  '}\n';

/** The message a compile fails with. */
const failure = (source: string) => {
  try {
    compilePackage(source, 'App.jsx', SCREEN);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('it compiled');
};

describe('textAlign', () => {
  it('lowers each value to its engine constant', () => {
    expect(
      ['auto', 'left', 'center', 'right'].map(textAlign =>
        lowerStyle({textAlign}),
      ),
    ).toEqual([
      [{field: 'text_align', value: 'ER_TEXT_ALIGN_LEFT'}],
      [{field: 'text_align', value: 'ER_TEXT_ALIGN_LEFT'}],
      [{field: 'text_align', value: 'ER_TEXT_ALIGN_CENTER'}],
      [{field: 'text_align', value: 'ER_TEXT_ALIGN_RIGHT'}],
    ]);
  });

  it('is a constant prop when it is constant, and a state prop when state picks it', () => {
    const [constant] = nodesOf(
      lowerApp(appOf("{textAlign: 'center'}"), resolveOptions(SCREEN)).root,
    );
    expect(constant.constantProps).toContainEqual({
      field: 'text_align',
      value: 'ER_TEXT_ALIGN_CENTER',
    });

    const [driven] = nodesOf(
      lowerApp(
        appOf("{textAlign: ended ? 'right' : 'left'}"),
        resolveOptions(SCREEN),
      ).root,
    );
    expect(driven.stateProps.map(prop => prop.field)).toEqual(['text_align']);
  });

  it('compiles to a package', () => {
    expect(() =>
      compilePackage(
        appOf("{textAlign: ended ? 'right' : 'center'}"),
        'App.jsx',
        SCREEN,
      ),
    ).not.toThrow();
  });

  it('refuses justify, constant or picked by state', () => {
    expect(failure(appOf("{textAlign: 'justify'}"))).toContain('textAlign');
    expect(failure(appOf("{textAlign: ended ? 'justify' : 'left'}"))).toContain(
      'justify',
    );
  });

  it('refuses it on a View', () => {
    expect(failure(appOf("{textAlign: 'center'}", 'View'))).toContain(
      'textAlign',
    );
  });
});
