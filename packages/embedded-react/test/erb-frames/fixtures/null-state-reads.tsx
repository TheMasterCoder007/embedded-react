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

// A number and an object that start as null, read every way from every place they reach: the state, a const, a
// prop, a child's own state, a class field and an effect, plus names that hide them, and copied into other states
// through a ternary, `&&`, `||` and `??`; a boolean that starts as null, a number with no initial value and one
// that starts from the screen. An updater reads the object as just set. Each row prints one letter per use, so a
// frame that differs from Flow A's names the place and the use.

import {useEffect, useState} from 'react';
import {Dimensions, Pressable, StyleSheet, Text, View} from 'embedded-react';

const screen = Dimensions.get('window');

interface User {
  name: string;
  age: number;
}

class Store {
  picked: number | null = null;
  user: User | null = null;

  keep(picked: number | null, user: User | null) {
    this.picked = picked;
    this.user = user;
  }
}

const store = new Store();

function NumberUses({label, x}: {label: string; x: number | null}) {
  return (
    <Text style={styles.text}>
      {label} {x === null ? 'N' : 'v'}
      {x == null ? 'N' : 'v'}
      {x ? 'T' : 'F'}
      {x === 0 ? 'Z' : 'z'}
      {x !== 2 ? 'D' : 'd'} {x ?? 7} [{x}] {'' + x}
    </Text>
  );
}

function UserUses({label, u}: {label: string; u: User | null}) {
  return (
    <Text style={styles.text}>
      {label} {u ? 'Y' : 'n'}
      {!u ? '!' : '.'}
      {u === null ? 'N' : 'v'}
      {u?.age === 0 ? 'Z' : 'z'} {u?.age ?? 7} {`${u?.age}`} {u ? u.name : '-'}
    </Text>
  );
}

function OwnState({x}: {x: number | null}) {
  const [own, setOwn] = useState<number | null>(null);
  useEffect(() => {
    setOwn(x);
  }, [x]);
  return <NumberUses label="own" x={own} />;
}

export function App() {
  const [picked, setPicked] = useState<number | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [line, setLine] = useState('');
  const [hidden, setHidden] = useState('');
  const [copyA, setCopyA] = useState<number | null>(5);
  const [copyB, setCopyB] = useState<number | null>(5);
  const [copyC, setCopyC] = useState<number | null>(5);
  const [copyD, setCopyD] = useState<number | null>(5);
  const [copyE, setCopyE] = useState<number | null>(5);
  const [flag, setFlag] = useState<boolean | null>(null);
  const [later, setLater] = useState<number | null>();
  const [wide, setWide] = useState<number | null>(screen.width / 2);
  const alias = picked;

  useEffect(() => {
    const p = picked;
    setLine(
      (p === null ? 'N' : 'v') +
        (p ? 'T' : 'F') +
        (p === 0 ? 'Z' : 'z') +
        ' ' +
        (p ?? 7) +
        ' ' +
        p,
    );
    setCopyA(picked === 2 ? 9 : picked);
    setCopyB(picked && 1);
    setCopyC(picked || null);
    setCopyD((picked === 2 ? 4 : null) ?? picked);
    setCopyE((picked && 1) ?? 2);
    {
      const picked: number = 4;
      setHidden(
        (picked ? 'T' : 'F') + (picked === 0 ? 'Z' : 'z') + ' ' + picked,
      );
    }
  }, [picked]);

  const pick = (value: number | null) => {
    setPicked(value);
    setFlag(value === null ? null : value > 0);
    setLater(value ?? undefined);
    setWide(value === 2 ? null : screen.width / 2);
    setUser(value === null ? null : {name: value ? 'Bo' : 'Al', age: value});
    setUser(previous => previous && {...previous, age: previous.age + 1});
    store.keep(value, value === null ? null : {name: 'St', age: value});
  };

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={() => pick(null)}>
          <Text style={styles.buttonText}>null</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => pick(0)}>
          <Text style={styles.buttonText}>0</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => pick(2)}>
          <Text style={styles.buttonText}>2</Text>
        </Pressable>
      </View>
      <Text style={styles.text}>
        state {picked === null ? 'N' : 'v'}
        {picked == null ? 'N' : 'v'}
        {picked ? 'T' : 'F'}
        {picked === 0 ? 'Z' : 'z'}
        {picked !== 2 ? 'D' : 'd'} {picked ?? 7} [{picked}] {'' + picked}
      </Text>
      <Text style={styles.text}>
        alias {alias === null ? 'N' : 'v'}
        {alias ? 'T' : 'F'}
        {alias === 0 ? 'Z' : 'z'} {alias ?? 7} [{alias}] {'' + alias}
      </Text>
      <NumberUses label="prop" x={picked} />
      <OwnState x={picked} />
      <NumberUses label="field" x={store.picked} />
      <Text style={styles.text}>
        join {'j ' + (picked ?? 'none')} {(picked ?? 0) + 1}{' '}
        {'' + (picked ?? '')}.
      </Text>
      <Text style={styles.text}>effect {line}</Text>
      <Text style={styles.text}>hidden {hidden}</Text>
      <Text style={styles.text}>
        copy {copyA ?? 'n'} {copyB ?? 'n'} {copyC ?? 'n'} {copyD ?? 'n'}{' '}
        {copyE ?? 'n'}
      </Text>
      <Text style={styles.text}>
        or {(picked && 1) ?? 2} {(picked || null) ?? 6} {picked ?? copyE ?? 3}{' '}
        flag {flag ?? 0}.{flag ?? 'f'} {'w ' + (flag ?? 'n')}
      </Text>
      <Text style={styles.text}>
        both [{picked ?? copyC}] [{'q ' + (picked ?? copyC)}] [
        {flag ? picked : copyC}] later {later ?? 'u'}
        {later == null ? 'E' : 'v'} wide {wide ?? 'n'}
      </Text>
      {[5].map(picked => (
        <Text key={picked} style={styles.text}>
          map {picked === null ? 'N' : 'v'}
          {picked ? 'T' : 'F'} {picked ?? 7}
        </Text>
      ))}
      <UserUses label="user" u={user} />
      <UserUses label="field" u={store.user} />
      <Text style={styles.text}>
        state {user ? 'Y' : 'n'}
        {user === null ? 'N' : 'v'}
        {user?.age === 0 ? 'Z' : 'z'} {user?.age ?? 7} {`${user?.age}`}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 8, gap: 3},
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
