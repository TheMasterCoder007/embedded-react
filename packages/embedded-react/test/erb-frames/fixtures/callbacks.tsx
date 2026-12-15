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

// Callbacks stored and called later: an event bus keeps its subscribers in an array, a Map of them by topic and one
// watcher in a field. A provider subscribes from an effect with a cleanup, and its callback sets the provider's state.

import {createContext, useContext, useEffect, useState} from 'react';
import type {ReactNode} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

type Handler = (value: number) => void;
type Topic = 'tick' | 'tock';

class EventBus {
  handlers: Handler[] = [];
  topics = new Map<Topic, Handler[]>();
  watcher: Handler | null = null;
  sent = 0;

  subscribe(handler: Handler) {
    this.handlers.push(handler);
  }

  unsubscribe(handler: Handler) {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) {
      this.handlers.splice(index, 1);
    }
  }

  publish(value: number) {
    this.sent += 1;
    for (const handler of this.handlers) {
      handler(value);
    }
    this.watcher?.(this.sent);
  }

  on(topic: Topic, handler: Handler) {
    this.topics.set(topic, [...(this.topics.get(topic) ?? []), handler]);
  }

  off(topic: Topic, handler: Handler) {
    this.topics.set(
      topic,
      (this.topics.get(topic) ?? []).filter(each => each !== handler),
    );
  }

  emit(topic: Topic, value: number) {
    (this.topics.get(topic) ?? []).forEach(handler => handler(value));
  }
}

const bus = new EventBus();

const TotalContext = createContext({total: 0, step: 1});

function TotalProvider({children}: {children: ReactNode}) {
  const [total, setTotal] = useState(0);
  const [step, setStep] = useState(1);

  // A new step unsubscribes the old callback and subscribes the new one, so each publish still adds once.
  useEffect(() => {
    const add = (value: number) =>
      setTotal(previous => previous + value * step);
    bus.subscribe(add);
    return () => bus.unsubscribe(add);
  }, [step]);

  return (
    <TotalContext.Provider value={{total, step}}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={() => setStep(step + 1)}>
          <Text style={styles.buttonText}>step</Text>
        </Pressable>
        {children}
      </View>
    </TotalContext.Provider>
  );
}

function Totals() {
  const {total, step} = useContext(TotalContext);

  return (
    <Text style={styles.text}>
      total {total} step {step}
    </Text>
  );
}

function Topics() {
  const [ticks, setTicks] = useState(0);
  const [tocks, setTocks] = useState(0);
  const [heard, setHeard] = useState(true);

  useEffect(() => {
    const tick = (value: number) => setTicks(previous => previous + value);
    const tock = (value: number) => setTocks(previous => previous + value);
    if (heard) {
      bus.on('tick', tick);
      bus.on('tock', tock);
      bus.on('tock', tick);
    }
    return () => {
      bus.off('tick', tick);
      bus.off('tock', tock);
      bus.off('tock', tick);
    };
  }, [heard]);

  return (
    <View style={styles.bar}>
      <Pressable style={styles.button} onPress={() => bus.emit('tick', 1)}>
        <Text style={styles.buttonText}>tick</Text>
      </Pressable>
      <Pressable style={styles.button} onPress={() => bus.emit('tock', 10)}>
        <Text style={styles.buttonText}>tock</Text>
      </Pressable>
      <Pressable style={styles.button} onPress={() => setHeard(!heard)}>
        <Text style={styles.buttonText}>{heard ? 'off' : 'on'}</Text>
      </Pressable>
      <Text style={styles.text}>
        ticks {ticks} tocks {tocks}
      </Text>
    </View>
  );
}

function Watcher() {
  const [seen, setSeen] = useState(0);

  return (
    <View style={styles.bar}>
      <Pressable
        style={styles.button}
        onPress={() => {
          const watch = (count: number) => setSeen(count);
          bus.watcher = watch;
        }}>
        <Text style={styles.buttonText}>watch</Text>
      </Pressable>
      <Pressable
        style={styles.button}
        onPress={() => {
          bus.watcher = null;
        }}>
        <Text style={styles.buttonText}>stop</Text>
      </Pressable>
      <Text style={styles.text}>seen {seen}</Text>
    </View>
  );
}

export function App() {
  const [renders, setRenders] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={() => bus.publish(1)}>
          <Text style={styles.buttonText}>publish</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => setRenders(renders + 1)}>
          <Text style={styles.buttonText}>draw</Text>
        </Pressable>
        <Text style={styles.text}>
          sent {bus.sent} renders {renders}
        </Text>
      </View>
      <TotalProvider>
        <Totals />
      </TotalProvider>
      <Topics />
      <Watcher />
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
