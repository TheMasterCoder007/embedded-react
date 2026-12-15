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

// Functions a component is given, called from its handlers and effects: a panel that sets its own state and then
// reports back, chips in a list that report their id, buttons that call a function from a context, a function passed
// down through two components, and an effect that calls one when its value changes.

import {createContext, useContext, useEffect, useMemo, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

const CountContext = createContext<{
  count: number;
  bump?: (by: number) => void;
}>({count: 0});

function Panel({onDone}: {onDone: () => void}) {
  const [open, setOpen] = useState(true);

  return (
    <Pressable
      style={styles.button}
      onPress={() => {
        setOpen(!open);
        onDone();
      }}>
      <Text style={styles.buttonText}>{open ? 'open' : 'shut'}</Text>
    </Pressable>
  );
}

function Chip({id, onPick}: {id: number; onPick: (id: number) => void}) {
  return (
    <Pressable style={styles.button} onPress={() => onPick(id)}>
      <Text style={styles.buttonText}>chip {id}</Text>
    </Pressable>
  );
}

function Bumper({by}: {by: number}) {
  const {bump} = useContext(CountContext);

  return (
    <Pressable style={styles.button} onPress={() => bump?.(by)}>
      <Text style={styles.buttonText}>+{by}</Text>
    </Pressable>
  );
}

// Adds 6, worked out by a function written in the handler.
function Adder({onAdd}: {onAdd?: (value: number) => void}) {
  return (
    <Pressable
      style={styles.button}
      onPress={() => {
        const twice = (value: number) => value * 2;
        if (onAdd) {
          onAdd(twice(3));
        }
      }}>
      <Text style={styles.buttonText}>add</Text>
    </Pressable>
  );
}

// Passes a function of its own down, which calls the one it was given with one more.
function Outer({onAdd}: {onAdd: (value: number) => void}) {
  return <Adder onAdd={value => onAdd(value + 1)} />;
}

function Echo({
  value,
  onChange,
}: {
  value: number;
  onChange: (value: number) => void;
}) {
  useEffect(() => {
    onChange(value * 10);
  }, [value, onChange]);

  return <Text style={styles.text}>added {value}</Text>;
}

export function App() {
  const [done, setDone] = useState(0);
  const [rows] = useState([{id: 1}, {id: 2}, {id: 3}]);
  const [picked, setPicked] = useState(0);
  const [count, setCount] = useState(0);
  const [added, setAdded] = useState(0);
  const [echo, setEcho] = useState(0);
  const bump = (by: number) => setCount(count + by);
  const counter = useMemo(() => ({count, bump}), [count]);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Panel onDone={() => setDone(done + 1)} />
        <Text style={styles.text}>done {done}</Text>
      </View>
      <View style={styles.bar}>
        {rows.map(row => (
          <Chip key={row.id} id={row.id} onPick={id => setPicked(id)} />
        ))}
        <Text style={styles.text}>picked {picked}</Text>
      </View>
      <CountContext.Provider value={counter}>
        <View style={styles.bar}>
          <Bumper by={1} />
          <Bumper by={5} />
          <Text style={styles.text}>count {count}</Text>
        </View>
      </CountContext.Provider>
      <View style={styles.bar}>
        <Outer onAdd={value => setAdded(added + value)} />
        <Echo value={added} onChange={value => setEcho(value)} />
        <Text style={styles.text}>echo {echo}</Text>
      </View>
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
