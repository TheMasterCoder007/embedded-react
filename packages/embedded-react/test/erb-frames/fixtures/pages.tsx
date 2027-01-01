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

// Five full pages, one shown at a time, each a grid of cells that state colours, with a note inside each that
// comes and goes, and a popup over any of them. Together the pages hold more update code than one function takes.

import {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

const ROWS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const COLUMNS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const MARKS = [0, 1, 2, 3, 4, 5, 6, 7];

function Button({label, onPress}: {label: string; onPress: () => void}) {
  return (
    <Pressable style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

interface PageProps {
  name: string;
  count: number;
  step: number;
  lit: string;
}

function Page({name, count, step, lit}: PageProps) {
  return (
    <View style={styles.page}>
      <Text style={styles.text}>
        {name} {count}
      </Text>
      {ROWS.map(row => (
        <View key={row} style={styles.row}>
          {COLUMNS.map(column => (
            <View
              key={column}
              style={[
                styles.cell,
                {
                  backgroundColor:
                    (row * 12 + column + count * step) % 7 < 3 ? lit : '#223',
                  opacity: (row + column + count) % 2 === 0 ? 1 : 0.6,
                },
              ]}
            />
          ))}
        </View>
      ))}
      {count % 2 === 1 && <Text style={styles.text}>odd on {name}</Text>}
    </View>
  );
}

export function App() {
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(0);
  const [popup, setPopup] = useState(false);

  return (
    <View style={styles.app}>
      <View style={styles.bar}>
        <Button label="page" onPress={() => setPage((page + 1) % 5)} />
        <Button label="count" onPress={() => setCount(count + 1)} />
        <Button label="popup" onPress={() => setPopup(!popup)} />
      </View>
      {page === 0 ? (
        <Page name="one" count={count} step={1} lit="#e33" />
      ) : page === 1 ? (
        <Page name="two" count={count} step={2} lit="#3c3" />
      ) : page === 2 ? (
        <Page name="three" count={count} step={3} lit="#36e" />
      ) : page === 3 ? (
        <Page name="four" count={count} step={4} lit="#ec3" />
      ) : (
        <Page name="five" count={count} step={5} lit="#c3e" />
      )}
      {popup && (
        <View style={styles.popup}>
          <Text style={styles.text}>popup {count}</Text>
          <View style={styles.row}>
            {MARKS.map(mark => (
              <View
                key={mark}
                style={[
                  styles.cell,
                  {backgroundColor: mark < count ? '#fff' : '#445'},
                ]}
              />
            ))}
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  app: {flex: 1, backgroundColor: '#112'},
  bar: {flexDirection: 'row', height: 40},
  button: {
    width: 48,
    height: 36,
    margin: 2,
    backgroundColor: '#335',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {color: '#fff', fontSize: 12},
  page: {flex: 1, padding: 6},
  row: {flexDirection: 'row'},
  cell: {width: 17, height: 17, margin: 1},
  text: {color: '#fff', fontSize: 14, height: 20},
  popup: {
    position: 'absolute',
    left: 30,
    top: 120,
    width: 180,
    height: 60,
    padding: 6,
    backgroundColor: '#000',
  },
});
