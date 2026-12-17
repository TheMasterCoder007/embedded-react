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

// Three screens read from a constant table by a state, above a footer that stays.

import {useState} from 'react';
import {StyleSheet, Text, View} from 'embedded-react';
import {Counter, Home, Settings} from './screens/parts';
import type {Page} from './screens/parts';

const SCREENS = {home: Home, counter: Counter, settings: Settings};

export function App() {
  const [page, setPage] = useState<Page>('home');
  const [visits, setVisits] = useState(1);
  const Screen = SCREENS[page];

  return (
    <View style={styles.root}>
      <Screen
        visits={visits}
        onGo={next => {
          setPage(next);
          setVisits(visits + 1);
        }}
      />
      <Text style={styles.footer}>on {page}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#101010'},
  footer: {fontSize: 12, color: '#ffd040', padding: 4},
});
