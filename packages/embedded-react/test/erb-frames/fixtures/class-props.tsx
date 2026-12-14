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

// Class instances passed on: a provider takes a service as a prop and shares it through a context, the same panel is
// rendered under two providers and under none, and an instance reaches a component as a prop, as a field of another
// instance and as a field of an object.

import {createContext, useContext, useState} from 'react';
import type {ReactNode} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

class Bus {
  sent = 0;
  last = 'none';

  publish(topic: string) {
    this.sent += 1;
    this.last = topic;
  }
}

class ThemeService {
  dark = false;
  #level = 1;

  constructor(
    readonly name: string,
    readonly bus: Bus,
  ) {}

  get level() {
    return this.#level;
  }

  set level(value: number) {
    this.#level = value;
  }

  get mode() {
    return this.dark ? 'dark' : 'light';
  }

  toggle() {
    this.dark = !this.dark;
    this.bus.publish(this.name);
    return this.bus.sent;
  }
}

const bus = new Bus();
const main = new ThemeService('main', bus);
const side = new ThemeService('side', bus);
const services = {theme: side, bus};

const ThemeContext = createContext({theme: main, tint: '#606060'});
const useTheme = () => useContext(ThemeContext);

function ThemeProvider({
  themeService,
  tint,
  children,
}: {
  themeService: ThemeService;
  tint: string;
  children: ReactNode;
}) {
  return (
    <ThemeContext.Provider value={{theme: themeService, tint}}>
      {children}
    </ThemeContext.Provider>
  );
}

function Panel() {
  const {theme, tint} = useTheme();
  const [shown, setShown] = useState(0);

  return (
    <View style={styles.bar}>
      <Pressable
        style={[styles.button, {backgroundColor: tint}]}
        onPress={() => setShown(theme.toggle())}>
        <Text style={styles.buttonText}>{theme.name}</Text>
      </Pressable>
      <Pressable
        style={styles.button}
        onPress={() => {
          theme.level += 2;
          setShown(shown + 1);
        }}>
        <Text style={styles.buttonText}>level</Text>
      </Pressable>
      <Text style={[styles.text, {color: theme.dark ? '#60e080' : '#f0f0f0'}]}>
        {theme.mode} {theme.level} shown {shown}
      </Text>
    </View>
  );
}

function BusLine(props: {bus: Bus}) {
  return (
    <Text style={styles.text}>
      bus {props.bus.sent} {props.bus.last}
    </Text>
  );
}

function Tag({service}: {service: ThemeService}) {
  const tagged = service;

  return (
    <View style={styles.bar}>
      <Text style={styles.text}>{tagged.name}</Text>
      <BusLine bus={service.bus} />
    </View>
  );
}

export function App() {
  const [renders, setRenders] = useState(0);

  return (
    <View style={styles.root}>
      <ThemeProvider themeService={main} tint="#3060c0">
        <Panel />
      </ThemeProvider>
      <ThemeProvider themeService={services.theme} tint="#c06030">
        <Panel />
      </ThemeProvider>
      <Panel />
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => setRenders(renders + 1)}>
          <Text style={styles.buttonText}>draw</Text>
        </Pressable>
        <Tag service={side} />
      </View>
      <BusLine bus={services.bus} />
      <Text style={styles.text}>renders {renders}</Text>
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
