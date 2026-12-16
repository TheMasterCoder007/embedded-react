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

// Enums from a file of their own: a state and a class field start from one, and a label, a colour, a width and a
// style are looked up by the mode, in the app, a child and a handler, and by the field. Row 1: next mode, off, next
// fan speed, next field mode; row 2: save the bar's width.

import {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';
import {Fan, Flag, Mode} from './enums/mode';

const LABELS = {
  [Mode.Heat]: 'Heating',
  [Mode.Cool]: 'Cooling',
  [Mode.Off]: 'Off',
};
const COLORS: Record<Mode, string> = {
  heat: '#e05030',
  cool: '#3090e0',
  off: '#808080',
};
const WIDTHS = {heat: 160, cool: 100, off: 40};
const BADGES = {
  heat: {color: '#ffd040', fontSize: 14},
  cool: {color: '#a0e0ff', fontSize: 12},
  off: {color: '#c0c0c0', fontSize: 10},
};

class Thermostat {
  private mode: Mode;

  constructor() {
    this.mode = Mode.Cool;
  }

  next() {
    this.mode = this.mode === Mode.Cool ? Mode.Off : Mode.Cool;
  }

  get current() {
    return this.mode;
  }
}

const thermostat = new Thermostat();

function Swatch({mode}: {mode: Mode}) {
  return (
    <View style={[styles.swatch, {backgroundColor: COLORS[mode]}]}>
      <Text style={styles.text}>{LABELS[mode]}</Text>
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
  const [mode, setMode] = useState(Mode.Heat);
  const [fan, setFan] = useState<Fan>(Fan.Low);
  const [saved, setSaved] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Button
          label="next"
          onPress={() =>
            setMode(previous =>
              previous === Mode.Heat
                ? Mode.Cool
                : previous === Mode.Cool
                  ? Mode.Off
                  : Mode.Heat,
            )
          }
        />
        <Button label="off" onPress={() => setMode(Mode.Off)} />
        <Button
          label="fan"
          onPress={() =>
            setFan(
              fan === Fan.Low ? Fan.Mid : fan === Fan.Mid ? Fan.High : Fan.Low,
            )
          }
        />
        <Button label="field" onPress={() => thermostat.next()} />
      </View>
      <View style={styles.bar}>
        <Button label="save" onPress={() => setSaved(WIDTHS[mode])} />
      </View>
      <Text style={[styles.text, {color: COLORS[mode]}]}>{LABELS[mode]}</Text>
      <View
        style={[
          styles.meter,
          {width: WIDTHS[mode], backgroundColor: COLORS[mode]},
        ]}
      />
      <Text style={BADGES[mode]}>badge {mode}</Text>
      <Text style={styles.text}>
        {mode === Mode.Off ? 'idle' : 'running'} at {WIDTHS[mode] / 2}
      </Text>
      <Text style={styles.text}>
        fan {fan}, high {Fan.High}
      </Text>
      <Text style={styles.text}>
        flags {Flag.Both}, {Flag[Flag.Sound]}
      </Text>
      <Text style={[styles.text, {color: COLORS[thermostat.current]}]}>
        field {LABELS[thermostat.current]}
      </Text>
      <Text style={styles.text}>saved {saved}</Text>
      <View style={styles.bar}>
        <Swatch mode={mode} />
        <Swatch mode={Mode.Off} />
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
  meter: {height: 8, borderRadius: 4},
  swatch: {
    width: 72,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
