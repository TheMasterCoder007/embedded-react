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

import {AppRegistry} from 'embedded-react';
import {App} from './App';

// Entry point: mount <App/> into a screen-sized root. `npm run dev` runs it in the WASM simulator with hot
// reload; on real hardware the same App.tsx runs via the C engine (Flow A on QuickJS, or Flow B compiled to a package).
AppRegistry.registerComponent('thermostat', () => App);
