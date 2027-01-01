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

import {StyleSheet, Text} from 'embedded-react';
import {useTheme} from '../providers/theme-provider';
import {darkThemeColors, lightThemeColors} from '../styles/colors';
import {ThemeMode} from '../domain/settings/settings.types';
import {PageBase} from './page-base';

/*----------------------------------------------------------------------------------------------------------------------
 - Component: Schedule Page
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief The schedule page
 *
 * @returns The schedule page
 */
export function SchedulePage() {
  const {themeMode} = useTheme();
  const theme =
    themeMode === ThemeMode.dark ? darkThemeColors : lightThemeColors;

  return (
    <PageBase style={styles.page}>
      <Text style={{color: theme.text, fontSize: 48}}>Schedule Page</Text>
    </PageBase>
  );
}

/*----------------------------------------------------------------------------------------------------------------------
 - Style Sheets
 ---------------------------------------------------------------------------------------------------------------------*/

const styles = StyleSheet.create({
  page: {
    backgroundColor: '#ff2b2b',
  },
});
