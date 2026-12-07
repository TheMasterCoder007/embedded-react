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

#ifndef ESP32_P4_TOUCH_H
#define ESP32_P4_TOUCH_H

#include "esp_lcd_touch_gt911.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Initialize the touch controller.
 *
 * @param out_touch - Receives the touch handle on success; set to nullptr on failure
 * @return True if initialization was successful, false otherwise
 */
bool touch_init(esp_lcd_touch_handle_t* out_touch);

/**
 * @brief Read touch data from the controller.
 *
 * @param touch - Handle to the touch controller
 * @param out_x - Output parameter for the touch X coordinate which is only valid if out_pressed is true
 * @param out_y - Output parameter for the touch Y coordinate which is only valid if out_pressed is true
 * @param out_pressed - Output parameter for the touch pressed state
 * @return True if touch data was successfully read, false otherwise
 */
bool touch_read(esp_lcd_touch_handle_t touch, int* out_x, int* out_y, bool* out_pressed);

/**
 * @brief Get the last error message from the touch controller.
 *
 * @return Pointer to the last error message
 */
const char* touch_last_error();

#endif // ESP32_P4_TOUCH_H