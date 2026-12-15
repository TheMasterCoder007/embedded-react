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

// Palettes. Values the design writes as rgba() are pre-mixed to SOLID hex wherever they land on a View
// background or Text color — the engine ignores alpha on a View fill. Alpha survives on borders and on
// vector paints, so `line` / `tick` (both strokes or borders) keep theirs.
//
// `cores` is the dial's centre disc, the surface tinted towards each accent as components/dial.jsx mixes it.
// Flow B picks between the two palettes key by key, so both must have the same keys.
export const THEMES = {
  dark: {
    background: '#0a0b0c',
    surface: '#131517',
    foreground: '#f2f3f4',
    dim: '#7d7e7f',
    secondary: '#afafb0',
    line: '#ffffff1a',
    tick: '#26282a', // SOLID: see the stroke note in components/dial.jsx
    trackBackground: '#26282a',
    barFill: '#969899',
    rainText: '#5B9BD5',
    scrim: '#000000',
    accents: {
      cool: '#4FA9F5',
      heat: '#F2A64B',
      auto: '#46C4A8',
      off: '#8A8F94',
    },
    tints: {cool: '#1a2732', heat: '#2e261d', auto: '#192a28', off: '#212426'},
    cores: {cool: '#1b2a36', heat: '#32291e', auto: '#1a2e2b', off: '#242629'},
  },
  light: {
    background: '#eeeeec',
    surface: '#ffffff',
    foreground: '#101112',
    dim: '#8a8a8a',
    secondary: '#525252',
    line: '#0000001c',
    tick: '#ededed', // SOLID: see the stroke note in components/dial.jsx
    trackBackground: '#ededed',
    barFill: '#737475',
    rainText: '#2C6698',
    scrim: '#141618',
    accents: {
      cool: '#1D7FD6',
      heat: '#C87C1B',
      auto: '#0E9C7E',
      off: '#767B80',
    },
    tints: {cool: '#edf5fc', heat: '#fbf5ed', auto: '#ecf7f5', off: '#f4f4f5'},
    cores: {cool: '#dfedf9', heat: '#f7eddf', auto: '#ddf1ed', off: '#eceded'},
  },
};
