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

// A picker that keeps its own count while it swaps the two screens it picks between, each of which starts again; all
// three start again once the picker itself has gone. One screen slides a box, the other starts from the screen's
// width, and a frame shows the children it is given only while it is open.

import {useState} from 'react';
import type {ReactNode} from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
  useAnimatedValue,
  useWindowDimensions,
} from 'embedded-react';

function Button({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Pressable style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Slider() {
  const [moves, setMoves] = useState(0);
  const slide = useAnimatedValue(0);

  return (
    <View style={styles.bar}>
      <Button
        label="slide"
        onPress={() => {
          setMoves(moves + 1);
          Animated.timing(slide, {toValue: 60, duration: 100}).start();
        }}
      />
      <Text style={styles.text}>moves {moves}</Text>
      <View style={[styles.box, {transform: [{translateX: slide}]}]} />
    </View>
  );
}

function Sized() {
  const {width} = useWindowDimensions();
  const [size, setSize] = useState(width / 2);

  return (
    <View style={styles.bar}>
      <Button label="halve" onPress={() => setSize(size / 2)} />
      <Text style={styles.text}>size {size}</Text>
    </View>
  );
}

function Picker({wide}: {wide: boolean}) {
  const [kept, setKept] = useState(0);

  if (wide) {
    return (
      <View style={styles.group}>
        <View style={styles.bar}>
          <Button label="keep" onPress={() => setKept(kept + 1)} />
          <Text style={styles.text}>wide, kept {kept}</Text>
        </View>
        <Sized />
      </View>
    );
  }
  return (
    <View style={styles.group}>
      <View style={styles.bar}>
        <Button label="keep" onPress={() => setKept(kept + 1)} />
        <Text style={styles.text}>narrow, kept {kept}</Text>
      </View>
      <Slider />
    </View>
  );
}

function Frame({open, children}: {open: boolean; children: ReactNode}) {
  return (
    <View style={styles.group}>
      {open && <View style={styles.group}>{children}</View>}
    </View>
  );
}

function Inner() {
  const [taps, setTaps] = useState(0);

  return (
    <View style={styles.bar}>
      <Button label="tap" onPress={() => setTaps(taps + 1)} />
      <Text style={styles.text}>taps {taps}</Text>
    </View>
  );
}

export function App() {
  const [on, setOn] = useState(true);
  const [wide, setWide] = useState(false);
  const [open, setOpen] = useState(true);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Button label="on" onPress={() => setOn(!on)} />
        <Button label="wide" onPress={() => setWide(!wide)} />
        <Button label="frame" onPress={() => setOpen(!open)} />
      </View>
      {on ? <Picker wide={wide} /> : <Text style={styles.text}>off</Text>}
      <Frame open={open}>
        <Inner />
      </Frame>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#101820', padding: 8, gap: 4},
  group: {gap: 4},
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
  box: {width: 12, height: 12, backgroundColor: '#f0c040'},
});
