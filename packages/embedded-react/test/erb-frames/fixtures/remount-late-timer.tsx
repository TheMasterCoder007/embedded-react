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

// As remount-late, with an interval and an animation the part starts and nothing clears. Flow B stops both with the
// part, where React leaves the interval running, so this one is Flow B's alone.

import {useEffect, useState} from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
  useAnimatedValue,
} from 'embedded-react';

function Part({onTick}: {onTick: () => void}) {
  const slide = useAnimatedValue(0);

  useEffect(() => {
    setInterval(() => onTick(), 50);
    Animated.timing(slide, {
      toValue: 100,
      duration: 400,
      useNativeDriver: true,
    }).start();
  }, []);

  return (
    <Animated.View style={[styles.box, {transform: [{translateX: slide}]}]} />
  );
}

function Panel({onTick}: {onTick: () => void}) {
  const [shown, setShown] = useState(true);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    setShown(false);
  }, []);

  return (
    <View>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            setShown(!shown);
            setAgain(again + 1);
          }}>
          <Text style={styles.buttonText}>part</Text>
        </Pressable>
        <Text style={styles.text}>
          part {shown ? 'shown' : 'closed'}, again {again}
        </Text>
      </View>
      {shown && <Part onTick={onTick} />}
    </View>
  );
}

export function App() {
  const [open, setOpen] = useState(false);
  const [ticks, setTicks] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={() => setOpen(!open)}>
          <Text style={styles.buttonText}>panel</Text>
        </Pressable>
        <Text style={styles.text}>ticks {ticks}</Text>
      </View>
      {open && (
        <Panel
          onTick={() => setTicks(value => (value < 3 ? value + 1 : value))}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#101820', padding: 8, gap: 4},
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
  box: {width: 24, height: 24, backgroundColor: '#c06030'},
});
