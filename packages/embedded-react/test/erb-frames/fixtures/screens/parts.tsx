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

// The screens the screens-* fixtures move between. Row 1 goes to home, counter or settings; row 2 is the screen's own:
// a notice that renders nothing until it is asked for, or a count.
// Settings is only as tall as what it holds.

import {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

export type Page = 'home' | 'counter' | 'settings';

export interface ScreenProps {
  visits: number;
  onGo: (page: Page) => void;
}

export function Button({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Pressable style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Nav({onGo}: {onGo: (page: Page) => void}) {
  return (
    <View style={styles.bar}>
      <Button label="home" onPress={() => onGo('home')} />
      <Button label="counter" onPress={() => onGo('counter')} />
      <Button label="settings" onPress={() => onGo('settings')} />
    </View>
  );
}

function Notice({level}: {level: number}) {
  if (level === 0) return null;
  const doubled = level * 2;
  if (level > 1) {
    return <Text style={styles.loud}>loud {doubled}</Text>;
  }
  return <Text style={styles.text}>notice {doubled}</Text>;
}

export function Home({visits, onGo}: ScreenProps) {
  const [level, setLevel] = useState(0);
  return (
    <View style={[styles.screen, {backgroundColor: '#182030'}]}>
      <Nav onGo={onGo} />
      <View style={styles.bar}>
        <Button label="notice" onPress={() => setLevel((level + 1) % 3)} />
      </View>
      <Text style={styles.text}>above</Text>
      <Notice level={level} />
      <Text style={styles.text}>home, visits {visits}</Text>
    </View>
  );
}

export function Counter({visits, onGo}: ScreenProps) {
  const [count, setCount] = useState(0);
  return (
    <View style={[styles.screen, {backgroundColor: '#203818'}]}>
      <Nav onGo={onGo} />
      <View style={styles.bar}>
        <Button label="count" onPress={() => setCount(count + 1)} />
      </View>
      <Text style={styles.text}>count {count}</Text>
      <Text style={styles.text}>counter, visits {visits}</Text>
    </View>
  );
}

export function Settings({visits, onGo}: ScreenProps) {
  return (
    <View style={styles.short}>
      <Nav onGo={onGo} />
      <Text style={styles.text}>settings, visits {visits}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {flex: 1, padding: 8, gap: 4},
  short: {backgroundColor: '#402038', padding: 8, gap: 4},
  bar: {flexDirection: 'row', gap: 4, height: 24},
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
  loud: {fontSize: 14, color: '#ffd040'},
});
