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

// A panel whose mount effect closes the part inside it, built in the same update. The part's own mount effect still
// runs, then its cleanup, as React runs them.

import {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

interface PartProps {
  onRan: () => void;
  onCleaned: () => void;
  onTick: () => void;
}

function Part({onRan, onCleaned, onTick}: PartProps) {
  useEffect(() => {
    onRan();
    const id = setInterval(() => onTick(), 50);
    return () => {
      clearInterval(id);
      onCleaned();
    };
  }, []);

  return <Text style={styles.text}>part</Text>;
}

function Panel({onRan, onCleaned, onTick}: PartProps) {
  const [shown, setShown] = useState(true);

  useEffect(() => {
    setShown(false);
  }, []);

  return (
    <View>
      <Text style={styles.text}>panel, part {shown ? 'shown' : 'closed'}</Text>
      {shown && <Part onRan={onRan} onCleaned={onCleaned} onTick={onTick} />}
    </View>
  );
}

export function App() {
  const [open, setOpen] = useState(false);
  const [ran, setRan] = useState(0);
  const [cleaned, setCleaned] = useState(0);
  const [ticks, setTicks] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable style={styles.button} onPress={() => setOpen(!open)}>
          <Text style={styles.buttonText}>panel</Text>
        </Pressable>
        <Text style={styles.text}>
          ran {ran}, cleaned {cleaned}, ticks {ticks}
        </Text>
      </View>
      {open && (
        <Panel
          onRan={() => setRan(value => value + 1)}
          onCleaned={() => setCleaned(value => value + 1)}
          onTick={() => setTicks(value => value + 1)}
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
});
