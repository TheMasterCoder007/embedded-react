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

#ifndef STORAGE_NVS_H
#define STORAGE_NVS_H

/*
 * The storage native module on NVS: where an app's saved data (savedData() in the app) is kept through a power
 * cycle. Each field is one NVS key in the `app_data` namespace: an Int and a boolean as an i32, a number as its
 * bits in a u32, a string as a str. The firmware never changes when an app's fields do.
 *
 * A board puts STORAGE_NVS_NATIVES in its ErbNative table and calls storage_nvs_init() before it loads an app.
 */

#include "storage_module.h"

/** @brief How many entries STORAGE_NVS_NATIVES adds to a table. */
#define STORAGE_NVS_NATIVE_COUNT 7

/** @brief The module's entries, for a board's ErbNative table, both flows alike. */
#define STORAGE_NVS_NATIVES                                                                                            \
    {STORAGE_GET_INT_ENTRY, storage_nvs_get_int}, {STORAGE_SET_INT_ENTRY, storage_nvs_set_int},                        \
        {STORAGE_GET_FLOAT_ENTRY, storage_nvs_get_float}, {STORAGE_SET_FLOAT_ENTRY, storage_nvs_set_float},            \
        {STORAGE_GET_STRING_ENTRY, storage_nvs_get_string}, {STORAGE_SET_STRING_ENTRY, storage_nvs_set_string},        \
    {                                                                                                                  \
        STORAGE_REMOVE_ENTRY, storage_nvs_remove                                                                       \
    }

/**
 * @brief Starts NVS and opens the namespace the values are kept in.
 *
 * Call it before an app loads: a field is read as the app starts. When it fails, every get gives its fallback and a
 * set is dropped, so an app still runs on its defaults.
 */
void storage_nvs_init(void);

bool storage_nvs_get_int(const int32_t* arguments, int32_t* result, void* context);
bool storage_nvs_set_int(const int32_t* arguments, int32_t* result, void* context);
bool storage_nvs_get_float(const int32_t* arguments, int32_t* result, void* context);
bool storage_nvs_set_float(const int32_t* arguments, int32_t* result, void* context);
bool storage_nvs_get_string(const int32_t* arguments, int32_t* result, void* context);
bool storage_nvs_set_string(const int32_t* arguments, int32_t* result, void* context);
bool storage_nvs_remove(const int32_t* arguments, int32_t* result, void* context);

#endif
