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

// Async functions that finish without waiting: an event bus whose publish awaits each async handler, a service that
// awaits the bus, and handlers that await both, read a result, or leave the call as the last thing they do.

import {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

type Handler = (value: number) => Promise<void>;
type Topic = 'theme' | 'count';

class EventBus {
  topics = new Map<Topic, Handler[]>();
  sent = 0;

  on(topic: Topic, handler: Handler) {
    this.topics.set(topic, [...(this.topics.get(topic) ?? []), handler]);
  }

  off(topic: Topic, handler: Handler) {
    this.topics.set(
      topic,
      (this.topics.get(topic) ?? []).filter(each => each !== handler),
    );
  }

  async publish(topic: Topic, value: number): Promise<void> {
    this.sent += 1;
    for (const handler of this.topics.get(topic) ?? []) {
      await handler(value);
    }
  }
}

const bus = new EventBus();

class ThemeService {
  dark = false;
  changes = 0;

  async toggle(): Promise<void> {
    this.dark = !this.dark;
    await bus.publish('theme', this.dark ? 1 : 0);
    this.changes += 1;
  }

  async changed(): Promise<number> {
    return this.changes;
  }
}

const theme = new ThemeService();

async function doubled(value: number): Promise<number> {
  return value * 2;
}

export function App() {
  const [dark, setDark] = useState(false);
  const [changes, setChanges] = useState(0);
  const [count, setCount] = useState(0);
  const [sent, setSent] = useState(0);

  useEffect(() => {
    const onTheme = async (value: number) => {
      setDark(value === 1);
    };
    const onCount = async (value: number) => {
      const twice = await doubled(value);
      setCount(previous => previous + twice);
    };
    bus.on('theme', onTheme);
    bus.on('count', onCount);
    return () => {
      bus.off('theme', onTheme);
      bus.off('count', onCount);
    };
  }, []);

  return (
    <View
      style={[styles.root, {backgroundColor: dark ? '#182030' : '#e8ecf4'}]}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={async () => {
            await theme.toggle();
            setChanges(await theme.changed());
            setSent(bus.sent);
          }}>
          <Text style={styles.buttonText}>theme</Text>
        </Pressable>
        <Text style={styles.text}>
          {dark ? 'dark' : 'light'} changes {changes}
        </Text>
      </View>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={async () => {
            await bus.publish('count', 1);
            await bus.publish('count', 10);
            setSent(bus.sent);
          }}>
          <Text style={styles.buttonText}>count</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => bus.publish('count', 100)}>
          <Text style={styles.buttonText}>later</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            setSent(bus.sent);
            void theme.toggle();
          }}>
          <Text style={styles.buttonText}>void</Text>
        </Pressable>
      </View>
      <Text style={styles.text}>
        count {count} sent {sent}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, padding: 8, gap: 4},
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
  text: {fontSize: 10, color: '#808890'},
});
