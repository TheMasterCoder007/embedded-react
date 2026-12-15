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

// Values worked out from state in render with plain consts: a number, a label and a flag read in text, a style, an
// `&&`, a handler and an effect, a line of text built from them, and a child that works one out from its prop.

import {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

function Triple({value}: {value: number}) {
  const triple = value * 3;
  const odd = value % 2 === 1;

  return (
    <Text style={[styles.text, {color: odd ? '#f0c040' : '#f0f0f0'}]}>
      triple {triple}
    </Text>
  );
}

export function App() {
  const [count, setCount] = useState(0);
  const [saved, setSaved] = useState(0);
  const [peak, setPeak] = useState(0);
  const doubled = count * 2;
  const label = count > 3 ? 'high' : 'low';
  const isBig = count > 3;
  const line = 'count ' + count + ' is ' + label;

  useEffect(() => {
    if (isBig) {
      setPeak(doubled);
    }
  }, [doubled, isBig]);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={() => setCount(count + 1)}>
          <Text style={styles.buttonText}>+1</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => setSaved(doubled)}>
          <Text style={styles.buttonText}>save</Text>
        </Pressable>
        <Text style={styles.text}>doubled {doubled}</Text>
      </View>
      <View style={styles.bar}>
        <View
          style={{
            width: isBig ? 120 : 40,
            height: 12,
            backgroundColor: isBig ? '#c04030' : '#30a060',
          }}
        />
        <Text style={styles.text}>{label}</Text>
      </View>
      <View style={styles.bar}>
        {isBig && <Text style={styles.text}>big</Text>}
        <Text style={styles.text}>saved {saved}</Text>
        <Text style={styles.text}>peak {peak}</Text>
      </View>
      <Text style={styles.text}>{line}</Text>
      <Triple value={count} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 8, gap: 4},
  bar: {flexDirection: 'row', gap: 4, height: 24, alignItems: 'center'},
  button: {
    width: 48,
    height: 24,
    borderRadius: 4,
    backgroundColor: '#3060c0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {fontSize: 10, color: '#ffffff'},
  text: {fontSize: 10, color: '#f0f0f0'},
});
