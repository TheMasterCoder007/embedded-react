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

export type Theme = {
  background: string;
  text: string;
  heatTile: string;
  coolTile: string;
  holdingTile: string;
  sliderBackground: string;
  sliderForeground: string;
};

export const lightThemeColors: Theme = {
  background: '#e8ecec',
  text: '#1d0f07',
  heatTile: '#f58549',
  coolTile: '#7db9e3',
  holdingTile: '#cbd4d5',
  sliderBackground: '#d6dcdd',
  sliderForeground: '#1d0f07',
};

export const darkThemeColors: Theme = {
  background: '#0c1113',
  text: '#fff1e8',
  heatTile: '#f58549',
  coolTile: '#7db9e3',
  holdingTile: '#1e282b',
  sliderBackground: '#263136',
  sliderForeground: '#fff1e8',
};
