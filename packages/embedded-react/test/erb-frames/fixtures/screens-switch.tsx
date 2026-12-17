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

// Three screens picked by a component whose body is a `switch` on a prop, two cases sharing one and the rest falling
// to the default. The App returns that component, so it picks what the App shows.

import {useState} from 'react';
import {Counter, Home, Settings} from './screens/parts';
import type {Page, ScreenProps} from './screens/parts';

function Screen({page, visits, onGo}: ScreenProps & {page: Page | 'start'}) {
  switch (page) {
    case 'start':
    case 'home':
      return <Home visits={visits} onGo={onGo} />;
    case 'counter': {
      return <Counter visits={visits} onGo={onGo} />;
    }
    default:
      return <Settings visits={visits} onGo={onGo} />;
  }
}

export function App() {
  const [page, setPage] = useState<Page | 'start'>('start');
  const [visits, setVisits] = useState(1);
  return (
    <Screen
      page={page}
      visits={visits}
      onGo={next => {
        setPage(next);
        setVisits(visits + 1);
      }}
    />
  );
}
