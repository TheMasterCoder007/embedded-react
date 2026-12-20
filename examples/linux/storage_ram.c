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

#include "storage_ram.h"

#include <stdio.h>
#include <string.h>

/** @brief The values the store holds, and the bytes of a key and of a string with their terminators. */
#define STORAGE_ENTRIES 64
#define STORAGE_KEY_BYTES 16
#define STORAGE_STRING_BYTES 256

typedef enum
{
    STORAGE_EMPTY,
    STORAGE_INT,
    STORAGE_FLOAT,
    STORAGE_STRING,
} StorageType;

typedef struct
{
    char key[STORAGE_KEY_BYTES];
    StorageType type;
    int32_t whole;
    float fraction;
    char text[STORAGE_STRING_BYTES];
} StorageEntry;

static StorageEntry s_storage[STORAGE_ENTRIES];

/** @brief The entry a key is stored under, or with @p make an empty one for it. @return NULL when there is none. */
static StorageEntry* storage_entry(const char* key, bool make)
{
    StorageEntry* empty = NULL;
    for (int index = 0; index < STORAGE_ENTRIES; index++)
    {
        StorageEntry* entry = &s_storage[index];
        if (entry->type == STORAGE_EMPTY)
        {
            empty = empty ? empty : entry;
        }
        else if (strcmp(entry->key, key) == 0)
        {
            return entry;
        }
    }
    if (make && empty)
    {
        snprintf(empty->key, sizeof(empty->key), "%s", key);
    }
    return make ? empty : NULL;
}

bool storage_ram_get_int(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    const StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_GET_INT_ARG_KEY]), false);
    *result = entry && entry->type == STORAGE_INT ? entry->whole : arguments[STORAGE_GET_INT_ARG_FALLBACK];
    return true;
}

bool storage_ram_set_int(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_SET_INT_ARG_KEY]), true);
    if (entry)
    {
        entry->type = STORAGE_INT;
        entry->whole = arguments[STORAGE_SET_INT_ARG_VALUE];
    }
    return true;
}

bool storage_ram_get_float(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    const StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_GET_FLOAT_ARG_KEY]), false);
    erb_native_set_float(result,
                         entry && entry->type == STORAGE_FLOAT
                             ? entry->fraction
                             : erb_native_float(arguments[STORAGE_GET_FLOAT_ARG_FALLBACK]));
    return true;
}

bool storage_ram_set_float(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_SET_FLOAT_ARG_KEY]), true);
    if (entry)
    {
        entry->type = STORAGE_FLOAT;
        entry->fraction = erb_native_float(arguments[STORAGE_SET_FLOAT_ARG_VALUE]);
    }
    return true;
}

bool storage_ram_get_string(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    const StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_GET_STRING_ARG_KEY]), false);
    /* The fallback is the app's own string, so its cell is handed back as it is. */
    *result = entry && entry->type == STORAGE_STRING ? erb_native_text(entry->text)
                                                     : arguments[STORAGE_GET_STRING_ARG_FALLBACK];
    return true;
}

bool storage_ram_set_string(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_SET_STRING_ARG_KEY]), true);
    if (entry)
    {
        entry->type = STORAGE_STRING;
        snprintf(entry->text, sizeof(entry->text), "%s", erb_native_string(arguments[STORAGE_SET_STRING_ARG_VALUE]));
    }
    return true;
}

bool storage_ram_remove(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    StorageEntry* entry = storage_entry(erb_native_string(arguments[STORAGE_REMOVE_ARG_KEY]), false);
    if (entry)
    {
        entry->type = STORAGE_EMPTY;
    }
    return true;
}
