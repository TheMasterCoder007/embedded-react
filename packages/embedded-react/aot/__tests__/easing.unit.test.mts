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

import {describe, it, expect} from 'vitest';
import {parse} from '@babel/parser';
import {compilePackage} from '../compile.mts';
import {lowerStmts} from '../compiler/handlers.mts';
import {Out} from '../compiler/out.mts';
import {Easing} from '../../src/embedded-react/Easing.mts';

// A timing's `easing` lowers to the engine curve it names, and an easing with no curve fails the build.

/** The engine curve each Easing token stands for. */
const TOKEN_CURVES: Record<string, string> = {
  linear: 'ER_EASE_LINEAR',
  ease: 'ER_EASE_EASE',
  easeIn: 'ER_EASE_EASE_IN',
  easeOut: 'ER_EASE_EASE_OUT',
  easeInOut: 'ER_EASE_EASE_IN_OUT',
  quadIn: 'ER_EASE_QUAD_IN',
  quadOut: 'ER_EASE_QUAD_OUT',
  quadInOut: 'ER_EASE_QUAD_IN_OUT',
  cubicIn: 'ER_EASE_CUBIC_IN',
  cubicOut: 'ER_EASE_CUBIC_OUT',
  cubicInOut: 'ER_EASE_CUBIC_IN_OUT',
  bounceOut: 'ER_EASE_BOUNCE_OUT',
  elasticOut: 'ER_EASE_ELASTIC_OUT',
};

/** Easings with no engine curve, and the name the error gives each. */
const UNKNOWN_EASINGS: [string, string][] = [
  ['Easing.elasticIn', 'Easing.elasticIn'],
  ['Easing.toString', 'Easing.toString'],
  ["'elasticIn'", "'elasticIn'"],
  ["'quad'", "'quad'"],
  ['Easing.quad', 'Easing.quad'],
  ['Easing.cubic', 'Easing.cubic'],
  ['Easing.bounce', 'Easing.bounce'],
  ['Easing.elastic', 'Easing.elastic'],
  ['Easing.elastic(2)', 'Easing.elastic(…)'],
  ['Easing.in(Easing.quad)', 'Easing.in(Easing.quad)'],
  ['Easing.out(Easing.cubic)', 'Easing.out(Easing.cubic)'],
  ['Easing.inOut(Easing.cubic)', 'Easing.inOut(Easing.cubic)'],
  ['Easing.out(Easing.easeIn)', 'Easing.out(Easing.easeIn)'],
  ['Easing.back(1.5)', 'Easing.back(…)'],
  ['Easing.bezier(0.2, 0, 0)', 'Easing.bezier(…, …, …)'],
  ['curve', 'curve'],
  ['Easing[key]', 'Easing[key]'],
  ['Curves.ease', 'Curves.ease'],
  ['theme.curves[0]', 'theme.curves[…]'],
  ['progress => progress * progress', '"easing" is not'],
];

/** The curve of a timing started with `easing` as its easing. */
function curveOf(easing: string | null) {
  const config = easing === null ? '' : `, easing: ${easing}`;
  const statements = parse(
    `Animated.timing(a, {toValue: 1${config}}).start();`,
    {sourceType: 'module'},
  ).program.body;
  const environment = {
    state: new Map(),
    locals: new Map(),
    constants: {},
    refs: new Map(),
    animations: new Map([['a', {slotName: 'anim_a', initial: 0}]]),
    math64: undefined,
    caps: {listCap: 8, listStrCap: 48, maxTextSpans: 4},
    stores: [],
  };
  const context = {stateChanged: false, output: new Out(new Map(), null)};
  const lowered: any[] = lowerStmts(
    statements,
    environment as any,
    {byName: new Map(), bySetter: new Map()} as any,
    context as any,
  );
  expect(lowered).toHaveLength(1);
  return lowered[0].animations[0].curve;
}

describe('animation IR: easing', () => {
  it('has a curve for every token Easing exports', () => {
    const tokens = Object.keys(Easing).filter(name => name !== 'bezier');
    expect(Object.keys(TOKEN_CURVES).sort()).toEqual(tokens.sort());
  });

  it.each(Object.entries(TOKEN_CURVES))('Easing.%s is %s', (token, curve) => {
    expect(curveOf(`Easing.${token}`)).toMatchObject({
      easing: curve,
      bezier: null,
    });
    expect(curveOf(`Easing['${token}']`).easing).toBe(curve);
    expect(curveOf(`'${token}'`).easing).toBe(curve);
  });

  it('keeps bezier control points', () => {
    expect(curveOf('Easing.bezier(0.2, 0, 0, 1)')).toMatchObject({
      easing: 'ER_EASE_BEZIER',
      bezier: [0.2, 0, 0, 1],
    });
  });

  it('eases in and out when no easing is given', () => {
    expect(curveOf(null).easing).toBe('ER_EASE_EASE_IN_OUT');
  });

  it.each(UNKNOWN_EASINGS)('refuses %s by name', (easing, name) => {
    expect(() => curveOf(easing)).toThrow(name);
    expect(() => curveOf(easing)).toThrow('is not an easing the engine has');
  });

  it('hints at every token by its full name', () => {
    let hint = '';
    try {
      curveOf('Easing.elasticIn');
    } catch (error) {
      hint = (error as {aotHint?: string}).aotHint ?? '';
    }
    for (const token of Object.keys(TOKEN_CURVES)) {
      expect(hint).toMatch(new RegExp(`Easing\\.${token}\\b`));
    }
  });

  it('fails the build at the easing', () => {
    const source = `
import {Pressable, Text, Animated, Easing, useAnimatedValue} from 'embedded-react';
export function App() {
  const fade = useAnimatedValue(0);
  return (
    <Pressable
      onPress={() =>
        Animated.timing(fade, {toValue: 1, easing: Easing.elasticIn}).start()
      }>
      <Text>go</Text>
    </Pressable>
  );
}`;
    expect(() =>
      compilePackage(source, 'app', {screen: {width: 240, height: 320}}),
    ).toThrow(/Easing\.elasticIn is not an easing the engine has[\s\S]*:8:/);
  });
});
