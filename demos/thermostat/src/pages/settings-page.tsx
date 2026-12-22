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

import {Pressable, StyleSheet, Text} from 'embedded-react';
import {useTheme} from '../providers/theme-provider';
import {ThemeMode} from '../domain/settings/settings.types';
import {PageBase} from './page-base';
import {useEffect} from 'react';
import type {SettingsService} from '../domain/settings/settings.service';
import {BrightnessSlider} from '../components/brightness-slider';
import EventBus from '../infrastructure/events/event-bus';

/*----------------------------------------------------------------------------------------------------------------------
 - Component: Settings Page
 ---------------------------------------------------------------------------------------------------------------------*/

interface SettingsPageProps {
  eventBus: EventBus;
  settingsService: SettingsService;
}

/**
 * @brief The settings page
 *
 * @param eventBus - Global event bus
 * @param settingsService - Settings service
 * @returns The settings page
 */
export function SettingsPage({eventBus, settingsService}: SettingsPageProps) {
  const {themeMode, setThemeMode} = useTheme();

  useEffect(() => {
    settingsService.applyBrightness();
  }, []);

  return (
    <PageBase style={styles.page}>
      <Pressable
        style={styles.button}
        onPress={() => {
          setThemeMode(
            themeMode === ThemeMode.dark ? ThemeMode.light : ThemeMode.dark,
          );
        }}>
        <Text style={{color: 'white', fontSize: 24}}>Toggle Theme</Text>
      </Pressable>
      <BrightnessSlider eventBus={eventBus} settingsService={settingsService} />
    </PageBase>
  );
}

/*----------------------------------------------------------------------------------------------------------------------
 - Style Sheets
 ---------------------------------------------------------------------------------------------------------------------*/

const styles = StyleSheet.create({
  page: {
    backgroundColor: '#4fbf08',
    gap: 20,
  },
  button: {
    width: 200,
    height: 75,
    borderRadius: 10,
    backgroundColor: 'orange',
    justifyContent: 'center',
    alignItems: 'center',
  },
});
