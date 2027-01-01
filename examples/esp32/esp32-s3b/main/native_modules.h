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

#ifndef ESP32_S3_NATIVE_MODULES_H
#define ESP32_S3_NATIVE_MODULES_H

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
 * @brief Start storage and the temperature sensor. Call it before a package loads.
 */
void native_modules_init();

/**
 * @brief Post every module's events that are due. Call it once per frame.
 *
 * @param uptime_ms - Milliseconds since boot
 */
void native_modules_frame(uint32_t uptime_ms);

#endif // ESP32_S3_NATIVE_MODULES_H
