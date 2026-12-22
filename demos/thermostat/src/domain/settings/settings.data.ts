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

import {savedData} from 'embedded-react';
import type {Int} from 'embedded-react';

interface AppData {
  brightness: Int;
  theme: Int;
  isFahrenheit: boolean;
  heatSetpoint: number;
  coolSetpoint: number;
  mode: Int;
}

export const Saved = savedData<AppData>({
  brightness: 80,
  theme: 0,
  isFahrenheit: false,
  heatSetpoint: 20.0,
  coolSetpoint: 24.0,
  mode: 0,
});
