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

// The enums the enums fixture imports: a string enum, a const enum worked out from its own members and flags.

export enum Mode {
  Heat = 'heat',
  Cool = 'cool',
  Off = 'off',
}

export const enum Fan {
  Low = 1,
  Mid,
  High = Mid * 2,
}

export enum Flag {
  None = 0,
  Light = 1 << 0,
  Sound = 1 << 1,
  Both = Light | Sound,
}
