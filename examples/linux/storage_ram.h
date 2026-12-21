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

#ifndef ER_STORAGE_RAM_H
#define ER_STORAGE_RAM_H

/*
 * The storage native module in RAM: where an app's saved data (savedData() in the app) is kept by the desktop hosts
 * and the frame test. The values last through a reload of the app and are gone when the host closes. A board keeps
 * them in flash instead (see examples/esp32/common/storage_nvs.h).
 */

#include "storage_module.h"

/** @brief How many entries STORAGE_RAM_NATIVES adds to a table. */
#define STORAGE_RAM_NATIVE_COUNT 7

/** @brief The module's entries, for a host's ErbNative table, both flows alike. */
#define STORAGE_RAM_NATIVES                                                                                            \
    {STORAGE_GET_INT_ENTRY, storage_ram_get_int}, {STORAGE_SET_INT_ENTRY, storage_ram_set_int},                        \
        {STORAGE_GET_FLOAT_ENTRY, storage_ram_get_float}, {STORAGE_SET_FLOAT_ENTRY, storage_ram_set_float},            \
        {STORAGE_GET_STRING_ENTRY, storage_ram_get_string}, {STORAGE_SET_STRING_ENTRY, storage_ram_set_string},        \
    {                                                                                                                  \
        STORAGE_REMOVE_ENTRY, storage_ram_remove                                                                       \
    }

bool storage_ram_get_int(const int32_t* arguments, int32_t* result, void* context);
bool storage_ram_set_int(const int32_t* arguments, int32_t* result, void* context);
bool storage_ram_get_float(const int32_t* arguments, int32_t* result, void* context);
bool storage_ram_set_float(const int32_t* arguments, int32_t* result, void* context);
bool storage_ram_get_string(const int32_t* arguments, int32_t* result, void* context);
bool storage_ram_set_string(const int32_t* arguments, int32_t* result, void* context);
bool storage_ram_remove(const int32_t* arguments, int32_t* result, void* context);

#endif
