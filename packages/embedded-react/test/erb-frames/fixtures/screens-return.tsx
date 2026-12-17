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

// Three screens picked by early returns in the App, the last after a const worked out from state. A test inside
// another runs on to what follows when it doesn't hold.

import {useState} from 'react';
import {Counter, Home, Settings} from './screens/parts';
import type {Page} from './screens/parts';

export function App() {
  const [page, setPage] = useState<Page>('home');
  const [visits, setVisits] = useState(1);
  const go = (next: Page) => {
    setPage(next);
    setVisits(visits + 1);
  };

  if (page !== 'settings') {
    if (page === 'counter') {
      return <Counter visits={visits} onGo={go} />;
    }
  }
  if (page === 'settings') {
    return <Settings visits={visits} onGo={go} />;
  }

  const shown = visits * 100;
  return <Home visits={shown} onGo={go} />;
}
