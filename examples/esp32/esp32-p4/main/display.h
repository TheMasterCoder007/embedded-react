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

#ifndef ESP32_P4_DISPLAY_H
#define ESP32_P4_DISPLAY_H

#include <stdint.h>

#include "esp_lcd_types.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

#define DISPLAY_WIDTH 1024
#define DISPLAY_HEIGHT 600

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/
/**
 * Initialize the display.
 *
 * @param out_panel - Receives the panel handle on success; set to nullptr on failure
 * @return True if initialization was successful, false otherwise
 */
bool display_init(esp_lcd_panel_handle_t* out_panel);

/**
 * Set the backlight brightness of the display.
 *
 * @param percent - Brightness percentage (0-100)
 */
void display_set_backlight(uint8_t percent);

/**
 * Get the current backlight brightness level of the display.
 *
 * @return Brightness percentage (0-100)
 */
uint8_t display_get_backlight_level();

/**
 * Get the last error message from the display driver.
 *
 * @return Error message string
 */
const char* display_last_error();

/**
 * Draw bands on the display. (TEMPORARY TEST)
 *
 * @param panel - Handle to the display panel
 * @return True if drawing was successful, false otherwise
 */
bool display_bands(esp_lcd_panel_handle_t panel);

#endif //ESP32_P4_DISPLAY_H