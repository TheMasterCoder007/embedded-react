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

#ifndef ESP32_S3_DISPLAY_H
#define ESP32_S3_DISPLAY_H

#include "esp_lcd_types.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

#define DISPLAY_WIDTH 800
#define DISPLAY_HEIGHT 480

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Initialize the IO expander and the RGB panel, and turn the backlight on.
 *
 * @param out_panel - Receives the panel handle on success; set to nullptr on failure
 * @return True if initialization was successful, false otherwise
 */
bool display_init(esp_lcd_panel_handle_t* out_panel);

/**
 * @brief Turn the backlight on or off.
 *
 * @param on - True to turn it on, false to turn it off
 */
void display_set_backlight(bool on);

/**
 * @brief Get the last error message from the display driver. The console may be away while the panel comes up,
 *        so the message is kept for the host to log later.
 *
 * @return Error message string, empty if initialization was successful
 */
const char* display_last_error();

/**
 * @brief Get a note about the last successful initialization, such as the bounce buffer size it settled on.
 *
 * @return Note string, empty if there is none
 */
const char* display_last_note();

#endif // ESP32_S3_DISPLAY_H
