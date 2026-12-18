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

// States that start from a class instance: a theme provider that starts from its settings service, reached as a prop, a
// panel that copies the service's fields through a context, a list and a null. Each state keeps its own value after the
// service changes, until it is set.

import {createContext, useContext, useState} from 'react';
import type {ReactNode} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

type Mode = 'light' | 'dark';

interface Room {
  id: number;
  name: string;
}

class EventBus {
  sent = 0;

  publish() {
    this.sent += 1;
  }
}

class SettingsService {
  #mode: Mode = 'dark';
  volume = 5.0;
  size = {wide: 48, high: 8.0};
  rooms: Room[] = [
    {id: 1, name: 'hall'},
    {id: 2, name: 'attic'},
    {id: 3, name: 'den'},
  ];
  picked: string | null = null;

  constructor(readonly bus: EventBus) {}

  getThemeMode() {
    return this.#mode;
  }

  setThemeMode(mode: Mode) {
    this.#mode = mode;
    this.bus.publish();
  }

  get loudness() {
    if (this.volume > 7) return 'loud';
    return this.volume > 3 ? 'mid' : 'low';
  }

  idTotal() {
    let total = 0;
    for (const room of this.rooms) {
      total += room.id;
    }
    return total;
  }

  louder() {
    this.volume += 1.5;
    this.size = {wide: 96, high: 12.5};
    this.picked = 'hall';
    this.rooms = [...this.rooms, {id: 4, name: 'loft'}];
  }
}

const settingsService = new SettingsService(new EventBus());

const ThemeContext = createContext({
  themeMode: 'light' as Mode,
  toggle: () => {},
  service: settingsService,
});

function ThemeProvider({
  settingsService: service,
  children,
}: {
  settingsService: SettingsService;
  children: ReactNode;
}) {
  const [themeMode, setThemeMode] = useState(service.getThemeMode());
  const toggle = () => {
    const next = themeMode === 'dark' ? 'light' : 'dark';
    service.setThemeMode(next);
    setThemeMode(next);
  };

  return (
    <ThemeContext.Provider value={{themeMode, toggle, service}}>
      {children}
    </ThemeContext.Provider>
  );
}

function Panel() {
  const {themeMode, toggle, service} = useContext(ThemeContext);
  const [volume, setVolume] = useState(service.volume);
  const [half] = useState(service.volume / 2);
  const [loudness, setLoudness] = useState(service.loudness);
  const [size, setSize] = useState(service.size);
  const [total, setTotal] = useState(service.idTotal());
  const [picked, setPicked] = useState(service.picked);
  const [drawn, setDrawn] = useState(0);

  return (
    <View
      style={[
        styles.panel,
        {backgroundColor: themeMode === 'dark' ? '#182030' : '#506080'},
      ]}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={toggle}>
          <Text style={styles.buttonText}>theme</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            service.louder();
            setDrawn(drawn + 1);
          }}>
          <Text style={styles.buttonText}>louder</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            setVolume(service.volume);
            setLoudness(service.loudness);
            setSize(service.size);
            setTotal(service.idTotal());
            setPicked(service.picked);
          }}>
          <Text style={styles.buttonText}>copy</Text>
        </Pressable>
      </View>
      <Text style={styles.text}>
        theme {themeMode}, service {service.getThemeMode()} {service.bus.sent}
      </Text>
      <Text style={styles.text}>
        volume {volume} of {service.volume}, half {half}
      </Text>
      <Text style={styles.text}>
        {loudness}, ids {total}, picked {picked ?? 'none'}, drawn {drawn}
      </Text>
      <View style={[styles.level, {width: size.wide, height: size.high}]} />
    </View>
  );
}

function Rooms({first}: {first: number}) {
  const [rooms, setRooms] = useState(settingsService.rooms);
  const [later] = useState(settingsService.rooms.filter(room => room.id > 1));
  const [shown, setShown] = useState(first);

  return (
    <View style={styles.rooms}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            setRooms([...rooms, {id: 9, name: 'own'}]);
            setShown(shown + 0.5);
          }}>
          <Text style={styles.buttonText}>room</Text>
        </Pressable>
        <Text style={styles.text}>
          {shown} later {later.length} of {settingsService.rooms.length}
        </Text>
      </View>
      {rooms.map(room => (
        <Text key={room.id} style={styles.text}>
          {room.name}
        </Text>
      ))}
    </View>
  );
}

export function App() {
  return (
    <View style={styles.root}>
      <ThemeProvider settingsService={settingsService}>
        <Panel />
      </ThemeProvider>
      <Rooms first={settingsService.volume * 2} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#101010'},
  panel: {padding: 8, gap: 4, height: 112},
  rooms: {padding: 8, gap: 4},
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
  level: {backgroundColor: '#60e080'},
});
