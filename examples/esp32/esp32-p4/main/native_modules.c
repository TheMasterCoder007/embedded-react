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

#include "native_wifi.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

// where each module's entries start in the table
enum
{
    WIFI_FIRST,
    NATIVE_COUNT = WIFI_FIRST + NATIVE_WIFI_COUNT
};

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/

const ErbNative native_modules[NATIVE_COUNT] = {
    [WIFI_FIRST] = NATIVE_WIFI_ENTRIES,
};

const uint16_t native_module_count = NATIVE_COUNT;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void native_modules_frame()
{
    native_wifi_frame(WIFI_FIRST);
}
