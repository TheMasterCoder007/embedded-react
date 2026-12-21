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

import {Pressable, StyleSheet, Text, View} from 'embedded-react';
import {type ReactNode, useEffect} from 'react';
import {useTheme} from '../providers/theme-provider';
import {ThemeMode} from '../domain/settings/settings.types';
import {darkThemeColors, lightThemeColors, type Theme} from '../styles/colors';
import type {SettingsService} from '../domain/settings/settings.service';
import {BrightnessSlider} from '../components/brightness-slider';
import type EventBus from '../infrastructure/events/event-bus';
import {Pager} from '../components/pager';

interface AppLayoutProps {
  eventBus: EventBus;
  settingsService: SettingsService;
}

export function AppLayout({
  eventBus,
  settingsService,
}: AppLayoutProps): ReactNode {
  const {themeMode, setThemeMode} = useTheme();
  const theme: Theme =
    themeMode === ThemeMode.dark ? darkThemeColors : lightThemeColors;

  useEffect(() => {
    settingsService.applyBrightness();
  }, []);

  return (
    <View style={[styles.root, {backgroundColor: theme.background}]}>
      <Pager>
        <View style={styles.page}>
          <Pressable
            style={styles.button}
            onPress={() => {
              setThemeMode(
                themeMode === ThemeMode.dark ? ThemeMode.light : ThemeMode.dark,
              );
            }}>
            <Text style={{color: 'white', fontSize: 24}}>Toggle Theme</Text>
          </Pressable>
        </View>
        <View style={styles.page}>
          <BrightnessSlider
            eventBus={eventBus}
            settingsService={settingsService}
          />
        </View>
      </Pager>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  button: {
    width: 200,
    height: 75,
    borderRadius: 10,
    backgroundColor: 'orange',
    justifyContent: 'center',
    alignItems: 'center',
  },
  page: {
    width: screen.width,
    height: screen.height - 72,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
});
