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

import {type StyleProp, StyleSheet, View, type ViewStyle} from 'embedded-react';
import {type ReactNode} from 'react';

/*----------------------------------------------------------------------------------------------------------------------
 - Component: Page Base
 ---------------------------------------------------------------------------------------------------------------------*/

interface PageBaseProps {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}

/**
 * @brief The base page wrapper
 *
 * @param children - Children to render
 * @param style - Style to apply to the page
 * @returns A base for main pages
 */
export function PageBase({children, style}: PageBaseProps) {
  return <View style={[styles.page, style]}>{children}</View>;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Style Sheets
 ---------------------------------------------------------------------------------------------------------------------*/

const styles = StyleSheet.create({
  page: {
    width: screen.width,
    height: screen.height - 72, // TODO: Move to use nav bar height once nav bar is implemented
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
});
