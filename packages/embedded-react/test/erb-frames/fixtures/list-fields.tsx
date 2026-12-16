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

// A todo store keeps its todos and a history in class fields, and tells its listeners when either changes. The
// todos start with one item and the history empty; the listeners are callbacks in a field that starts empty too. An
// add gives the new count.

import {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

type Listener = () => void;

const TITLES = ['eggs', 'bread', 'tea'];

class TodoStore {
  todos = [{id: 1, title: 'milk', done: false}];
  history: string[] = [];
  listeners: Listener[] = [];
  nextId = 2;

  subscribe(listener: Listener) {
    this.listeners.push(listener);
  }

  changed() {
    for (const listener of this.listeners) {
      listener();
    }
  }

  add(title: string) {
    this.todos.push({id: this.nextId, title, done: false});
    this.nextId += 1;
    this.history.push('add ' + title);
    this.changed();
    return this.todos.length;
  }

  toggle(index: number) {
    this.todos[index].done = !this.todos[index].done;
    this.history.push(this.todos[index].done ? 'done' : 'undone');
    this.changed();
  }

  remove(index: number) {
    this.todos.splice(index, 1);
    this.history.push('remove');
    this.changed();
  }

  clearDone() {
    this.todos = this.todos.filter(todo => !todo.done);
    this.history.length = 0;
    this.changed();
  }
}

const store = new TodoStore();

export function App() {
  const [version, setVersion] = useState(0);
  const [count, setCount] = useState(0);

  useEffect(() => {
    store.subscribe(() => setVersion(previous => previous + 1));
  }, []);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => setCount(store.add(TITLES[store.nextId % 3]))}>
          <Text style={styles.buttonText}>add</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => store.clearDone()}>
          <Text style={styles.buttonText}>clear</Text>
        </Pressable>
        <Text style={styles.text}>
          todos {store.todos.length} v{version} n{count}
        </Text>
      </View>
      {store.todos.map((todo, index) => (
        <View key={todo.id} style={styles.bar}>
          <Pressable style={styles.button} onPress={() => store.toggle(index)}>
            <Text style={styles.buttonText}>{todo.title}</Text>
          </Pressable>
          <Pressable style={styles.button} onPress={() => store.remove(index)}>
            <Text style={styles.buttonText}>x</Text>
          </Pressable>
          <Text style={styles.text}>{todo.done ? 'done' : 'open'}</Text>
        </View>
      ))}
      {store.history.map((line, index) => (
        <Text key={index} style={styles.text}>
          {line}
        </Text>
      ))}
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
