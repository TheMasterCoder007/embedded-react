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

#ifndef ESP32_P4_FAULT_SCREEN_H
#define ESP32_P4_FAULT_SCREEN_H

#include "touch.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Keep the error screen up over the running app until the panel is touched or the hold time ends, then
 *        hide it.
 *
 * @param touch - The touch handle, or nullptr when touch failed to start
 */
void fault_screen_hold(esp_lcd_touch_handle_t touch);

#endif // ESP32_P4_FAULT_SCREEN_H
