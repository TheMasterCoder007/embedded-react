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

#ifndef ESP32_P4_NATIVE_SCREEN_BRIGHTNESS_H
#define ESP32_P4_NATIVE_SCREEN_BRIGHTNESS_H

#include "screen_brightness_module.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// how many entries NATIVE_SCREEN_BRIGHTNESS_ENTRIES adds to the table
#define NATIVE_SCREEN_BRIGHTNESS_COUNT 2

// the screenBrightness module's entries
#define NATIVE_SCREEN_BRIGHTNESS_ENTRIES                                                                               \
    {SCREEN_BRIGHTNESS_GET_BRIGHTNESS_ENTRY, native_screen_brightness_get},                                            \
    {                                                                                                                  \
        SCREEN_BRIGHTNESS_SET_BRIGHTNESS_ENTRY, native_screen_brightness_set                                           \
    }

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Turn the backlight on at the level the app last set, or full when it set none. Call it once the first
 *        frame is presented.
 */
void native_screen_brightness_on();

/**
 * @brief Native screenBrightness.getBrightness(): the level the app last set.
 *
 * @param arguments - Unused
 * @param result - Receives the brightness, 0 to 100
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_screen_brightness_get(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native screenBrightness.setBrightness(brightness): set the backlight level. Before the first frame is
 *        presented the level is kept and applied once the backlight turns on.
 *
 * @param arguments - The brightness, 0 to 100
 * @param result - Receives true if the brightness was set
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_screen_brightness_set(const int32_t* arguments, int32_t* result, void* context);

#endif // ESP32_P4_NATIVE_SCREEN_BRIGHTNESS_H
