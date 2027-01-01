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

#include "native_modules.h"

#include "native_screen_brightness.h"
#include "native_wifi.h"
#include "storage_nvs.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

// where each module's entries start in the table
enum
{
    WIFI_FIRST,
    SCREEN_BRIGHTNESS_FIRST = WIFI_FIRST + NATIVE_WIFI_COUNT,
    STORAGE_FIRST = SCREEN_BRIGHTNESS_FIRST + NATIVE_SCREEN_BRIGHTNESS_COUNT,
    NATIVE_COUNT = STORAGE_FIRST + STORAGE_NVS_NATIVE_COUNT
};

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/

const ErbNative native_modules[NATIVE_COUNT] = {
    [WIFI_FIRST] = NATIVE_WIFI_ENTRIES,
    [SCREEN_BRIGHTNESS_FIRST] = NATIVE_SCREEN_BRIGHTNESS_ENTRIES,
    [STORAGE_FIRST] = STORAGE_NVS_NATIVES, // where an app's saved data is kept
};

const uint16_t native_module_count = NATIVE_COUNT;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void native_modules_init()
{
    storage_nvs_init();
}

void native_modules_frame()
{
    native_wifi_frame(WIFI_FIRST);
}

void native_modules_backlight_on()
{
    native_screen_brightness_on();
}
