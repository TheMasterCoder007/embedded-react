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

import {StyleSheet, View} from 'embedded-react';
import {type ReactNode} from 'react';
import type {SettingsService} from '../domain/settings/settings.service';
import type EventBus from '../infrastructure/events/event-bus';
import {Pager} from '../components/pager';
import {HomePage} from '../pages/home-page';
import {ClimatePage} from '../pages/climate-page';
import {WeatherPage} from '../pages/weather-page';
import {SchedulePage} from '../pages/schedule-page';
import {SettingsPage} from '../pages/settings-page';
import {useTheme} from '../providers/theme-provider';
import {ThemeMode} from '../domain/settings/settings.types';
import {darkThemeColors, lightThemeColors} from '../styles/colors';

/*----------------------------------------------------------------------------------------------------------------------
 - Layout: App Layout
 ---------------------------------------------------------------------------------------------------------------------*/

interface AppLayoutProps {
  eventBus: EventBus;
  settingsService: SettingsService;
}

/**
 * @brief AppLayout is the main layout of the app.
 *
 * @param eventBus - Global event bus
 * @param settingsService - Settings service
 * @constructor
 */
export function AppLayout({
  eventBus,
  settingsService,
}: AppLayoutProps): ReactNode {
  const {themeMode} = useTheme();
  const theme =
    themeMode === ThemeMode.dark ? darkThemeColors : lightThemeColors;

  return (
    <View style={[styles.root, {backgroundColor: theme.background}]}>
      <Pager>
        <HomePage />
        <ClimatePage />
        <WeatherPage />
        <SchedulePage />
        <SettingsPage eventBus={eventBus} settingsService={settingsService} />
      </Pager>
    </View>
  );
}

/*----------------------------------------------------------------------------------------------------------------------
 - Style Sheets
 ---------------------------------------------------------------------------------------------------------------------*/

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
