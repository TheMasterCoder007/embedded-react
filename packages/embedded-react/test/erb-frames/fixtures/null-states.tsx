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

// States that start as null: a picked id, an error message and a user, each set and cleared, read in text, tests,
// comparisons, `??`, `?.` and JSX branches. A picked 0 is not null. A class field that starts as null is set the same
// way, and so are a reducer's state and a state a child clears.

import {useReducer, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

interface User {
  name: string;
  age: number;
}

class Session {
  last: string | null = null;
  hits: number | null = null;

  record() {
    this.last = this.last === null ? 'saved' : null;
    this.hits = (this.hits ?? 0) + 1;
  }
}

const session = new Session();

type Action = {type: 'pick'; id: number} | {type: 'clear'};

function reduce(state: number | null, action: Action): number | null {
  if (action.type === 'pick') return action.id;
  return null;
}

function Picker({onPick}: {onPick: (id: number | null) => void}) {
  return (
    <View style={styles.bar}>
      <Button label="child 5" onPress={() => onPick(5)} />
      <Button label="child -" onPress={() => onPick(null)} />
    </View>
  );
}

function Button({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Pressable style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

export function App() {
  const [picked, setPicked] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [tick, setTick] = useState(0);
  const [reduced, dispatch] = useReducer(reduce, null);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Button
          label="pick 0"
          onPress={() => setPicked(previous => (previous === 0 ? null : 0))}
        />
        <Button label="pick 2" onPress={() => setPicked(2)} />
        <Button label="unpick" onPress={() => setPicked(null)} />
        <Button
          label="error"
          onPress={() => setError(error ? null : 'bad pin')}
        />
      </View>
      <View style={styles.bar}>
        <Button label="login" onPress={() => setUser({name: 'Ann', age: 30})} />
        <Button
          label="older"
          onPress={() =>
            setUser(previous =>
              previous ? {...previous, age: previous.age + 1} : null,
            )
          }
        />
        <Button label="logout" onPress={() => setUser(null)} />
        <Button
          label="store"
          onPress={() => {
            session.record();
            setTick(tick + 1);
          }}
        />
      </View>
      <View style={styles.bar}>
        <Button label="r 4" onPress={() => dispatch({type: 'pick', id: 4})} />
        <Button label="r clr" onPress={() => dispatch({type: 'clear'})} />
        <Picker onPick={id => setPicked(id)} />
      </View>
      <Text style={styles.text}>picked {picked}</Text>
      <Text style={styles.text}>
        {picked === null ? 'none' : 'some'} {picked === 0 ? 'zero' : 'not 0'}{' '}
        {picked ? 'truthy' : 'falsy'}
      </Text>
      <Text style={styles.text}>{'id ' + picked}</Text>
      <Text style={styles.text}>
        or {picked ?? -1} {picked ?? 'none'} reduced {reduced ?? 'none'}
      </Text>
      {error && <Text style={styles.error}>{error}</Text>}
      <Text style={styles.text}>status {error ?? 'ok'}</Text>
      <Text style={styles.text}>{user ? user.name : 'none'}</Text>
      <Text style={styles.text}>{user?.name ?? 'nobody'}</Text>
      <Text style={styles.text}>age {`${user?.age}`}</Text>
      {!user && <Text style={styles.text}>logged out</Text>}
      {user ? (
        <Text style={styles.text}>signed in</Text>
      ) : (
        <Text style={styles.text}>signed out</Text>
      )}
      <Text style={styles.text}>
        last {session.last ?? 'never'} hits {session.hits}
      </Text>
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
  error: {fontSize: 10, color: '#f06050'},
});
