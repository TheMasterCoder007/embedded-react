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

// A panel that closes and opens again starts over: its state, ref and list, its mount effects, an interval its
// cleanup clears and a timeout nothing clears. A detail inside it does the same on its own.

import {useEffect, useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

function Button({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Pressable style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

function Detail({onShown}: {onShown: () => void}) {
  const [taps, setTaps] = useState(0);

  useEffect(() => {
    onShown();
  }, []);

  return (
    <View style={styles.bar}>
      <Button label="tap" onPress={() => setTaps(taps + 1)} />
      <Text style={styles.text}>taps {taps}</Text>
    </View>
  );
}

interface PanelProps {
  onOpen: () => void;
  onClose: () => void;
  onShown: () => void;
}

function Panel({onOpen, onClose, onShown}: PanelProps) {
  const [count, setCount] = useState(0);
  const [label, setLabel] = useState('none');
  const [size, setSize] = useState('small');
  const [ticks, setTicks] = useState(0);
  const [late, setLate] = useState(0);
  const [detail, setDetail] = useState(false);
  const [marks, setMarks] = useState([{id: 1}]);
  const presses = useRef(0);

  useEffect(() => {
    onOpen();
  }, []);

  useEffect(() => {
    const id = setInterval(
      () => setTicks(value => (value < 2 ? value + 1 : value)),
      100,
    );
    return () => {
      clearInterval(id);
      onClose();
    };
  }, []);

  useEffect(() => {
    setSize(count > 1 ? 'large' : 'small');
  }, [count]);

  return (
    <View style={styles.panel}>
      <View style={styles.bar}>
        <Button
          label="count"
          onPress={() => {
            presses.current += 1;
            setCount(count + 1);
            setLabel('press ' + presses.current);
            setMarks([...marks, {id: marks.length + 1}]);
          }}
        />
        <Button label="detail" onPress={() => setDetail(!detail)} />
        <Button
          label="later"
          onPress={() => {
            setTimeout(() => setLate(1), 300);
          }}
        />
      </View>
      <Text style={styles.text}>
        count {count}, {label}, {size}
      </Text>
      <Text style={styles.text}>
        ticks {ticks}, late {late}
      </Text>
      <View style={styles.bar}>
        {marks.map(mark => (
          <Text key={mark.id} style={styles.text}>
            m{mark.id}
          </Text>
        ))}
      </View>
      {detail && <Detail onShown={onShown} />}
    </View>
  );
}

export function App() {
  const [open, setOpen] = useState(true);
  const [opens, setOpens] = useState(0);
  const [closes, setCloses] = useState(0);
  const [shown, setShown] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Button label="panel" onPress={() => setOpen(!open)} />
        <Text style={styles.text}>
          opens {opens}, closes {closes}, shown {shown}
        </Text>
      </View>
      {open && (
        <Panel
          onOpen={() => setOpens(value => value + 1)}
          onClose={() => setCloses(value => value + 1)}
          onShown={() => setShown(value => value + 1)}
        />
      )}
      <Text style={styles.text}>below</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#101820', padding: 8, gap: 4},
  panel: {backgroundColor: '#203040', gap: 4},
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
