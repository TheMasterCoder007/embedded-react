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

#ifndef ESP32_P4_NATIVE_MODULES_H
#define ESP32_P4_NATIVE_MODULES_H

#include "erb_native.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/

extern const ErbNative native_modules[];
extern const uint16_t native_module_count;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Initialize native modules. It must run before an app loads
 */
void native_modules_init();

/**
 * @brief Post what changed since the last frame: the Wi-Fi status and a finished scan's networks. Call it once per
 *        frame, before erb_tick().
 */
void native_modules_frame();

/**
 * @brief Turn the backlight on at the level the app last set, or full when it set none. Call it once the first
 *        frame is presented.
 */
void native_modules_backlight_on();

#endif //ESP32_P4_NATIVE_MODULES_H