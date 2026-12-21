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

import EventBus, {Events} from '../../infrastructure/events/event-bus';
import {ThemeMode} from './settings.types';
import {Saved} from './settings.data';
import {ScreenBrightness} from 'example-device';
import type {Int} from 'embedded-react';

/*----------------------------------------------------------------------------------------------------------------------
 - Service Class
 ---------------------------------------------------------------------------------------------------------------------*/
export class SettingsService {
  private eventBus: EventBus;

  constructor(eventBus: EventBus) {
    this.eventBus = eventBus;
  }

  /*--------------------------------------------------------------------------------------------------------------------
   - Methods: Theme
   -------------------------------------------------------------------------------------------------------------------*/

  getThemeMode(): ThemeMode {
    return Saved.theme;
  }

  async setThemeMode(themeMode: ThemeMode): Promise<void> {
    Saved.theme = themeMode;
    await this.eventBus.publish(Events.ThemeChanged, themeMode);
  }

  /*--------------------------------------------------------------------------------------------------------------------
   - Methods: Screen Brightness
   -------------------------------------------------------------------------------------------------------------------*/

  private brightnessIsValid(level: Int): boolean {
    return level >= 0 && level <= 100;
  }

  getBrightness(): Int {
    return Saved.brightness;
  }

  async changeBrightness(level: Int): Promise<void> {
    if (ScreenBrightness.available) {
      ScreenBrightness.setBrightness(level);
      await this.eventBus.publish(Events.ScreenBrightnessChanged, level);
    }
  }

  async saveBrightness(level: Int): Promise<void> {
    if (!this.brightnessIsValid(level)) {
      return;
    }

    await this.changeBrightness(level);
    Saved.brightness = level;
  }

  applyBrightness(): void {
    if (ScreenBrightness.available) {
      ScreenBrightness.setBrightness(Saved.brightness);
    }
  }
}
