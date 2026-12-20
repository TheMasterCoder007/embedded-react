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

#include "storage_nvs.h"

#include "esp_log.h"
#include "nvs.h"
#include "nvs_flash.h"

#include <string.h>

/* The namespace an app's fields are kept in, apart from the firmware's own settings. */
#define STORAGE_NAMESPACE "app_data"

/* The most bytes of a saved string, with its terminator: what an app's field holds. */
#define STRING_BYTES 256

static const char* TAG = "storage";

static nvs_handle_t s_handle;
static bool s_open;

/* A string result, which must stay as it is until the call returns. */
static char s_string[STRING_BYTES];

void storage_nvs_init(void)
{
    esp_err_t error = nvs_flash_init();
    if (error == ESP_ERR_NVS_NO_FREE_PAGES || error == ESP_ERR_NVS_NEW_VERSION_FOUND)
    {
        error = nvs_flash_erase();
        if (error == ESP_OK)
        {
            error = nvs_flash_init();
        }
    }
    if (error == ESP_OK)
    {
        error = nvs_open(STORAGE_NAMESPACE, NVS_READWRITE, &s_handle);
    }
    s_open = error == ESP_OK;
    if (!s_open)
    {
        ESP_LOGE(TAG, "storage didn't start, so saved data won't be kept: %s", esp_err_to_name(error));
    }
}

/*
 * Runs an NVS call on the handle. Firmware that starts NVS again after storage_nvs_init(), as the Wi-Fi code does to
 * erase it on the first encrypted boot, leaves the handle closed, so it is opened again and the call repeated.
 */
#define ON_HANDLE(error, call)                                                                                         \
    do                                                                                                                 \
    {                                                                                                                  \
        (error) = (call);                                                                                              \
        if ((error) == ESP_ERR_NVS_INVALID_HANDLE && nvs_open(STORAGE_NAMESPACE, NVS_READWRITE, &s_handle) == ESP_OK)  \
        {                                                                                                              \
            (error) = (call);                                                                                          \
        }                                                                                                              \
    } while (0)

/* Writes the change to flash, after a set or a remove that worked. */
static void commit(const char* key, esp_err_t error)
{
    if (error == ESP_OK)
    {
        error = nvs_commit(s_handle);
    }
    if (error != ESP_OK)
    {
        ESP_LOGE(TAG, "saving %s failed: %s", key, esp_err_to_name(error));
    }
}

/* Sets a key and writes it to flash. A set that fails may have met a key kept as another type, which is replaced. */
#define SET(key, set)                                                                                                  \
    do                                                                                                                 \
    {                                                                                                                  \
        esp_err_t set_error;                                                                                           \
        ON_HANDLE(set_error, (set));                                                                                   \
        if (set_error != ESP_OK && nvs_erase_key(s_handle, (key)) == ESP_OK)                                           \
        {                                                                                                              \
            set_error = (set);                                                                                         \
        }                                                                                                              \
        commit((key), set_error);                                                                                      \
    } while (0)

bool storage_nvs_get_int(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    int32_t value = 0;
    esp_err_t error = ESP_FAIL;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_GET_INT_ARG_KEY]);
        ON_HANDLE(error, nvs_get_i32(s_handle, key, &value));
    }
    *result = error == ESP_OK ? value : arguments[STORAGE_GET_INT_ARG_FALLBACK];
    return true;
}

bool storage_nvs_set_int(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_SET_INT_ARG_KEY]);
        SET(key, nvs_set_i32(s_handle, key, arguments[STORAGE_SET_INT_ARG_VALUE]));
    }
    return true;
}

bool storage_nvs_get_float(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    /* A number is kept as its bits, which a cell holds too. */
    uint32_t bits = 0;
    esp_err_t error = ESP_FAIL;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_GET_FLOAT_ARG_KEY]);
        ON_HANDLE(error, nvs_get_u32(s_handle, key, &bits));
    }
    *result = error == ESP_OK ? (int32_t)bits : arguments[STORAGE_GET_FLOAT_ARG_FALLBACK];
    return true;
}

bool storage_nvs_set_float(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_SET_FLOAT_ARG_KEY]);
        SET(key, nvs_set_u32(s_handle, key, (uint32_t)arguments[STORAGE_SET_FLOAT_ARG_VALUE]));
    }
    return true;
}

bool storage_nvs_get_string(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    size_t length = sizeof(s_string);
    esp_err_t error = ESP_FAIL;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_GET_STRING_ARG_KEY]);
        ON_HANDLE(error, nvs_get_str(s_handle, key, s_string, &length));
    }
    /* The fallback is the app's own string, so its cell is handed back as it is. */
    *result = error == ESP_OK ? erb_native_text(s_string) : arguments[STORAGE_GET_STRING_ARG_FALLBACK];
    return true;
}

bool storage_nvs_set_string(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_SET_STRING_ARG_KEY]);
        SET(key, nvs_set_str(s_handle, key, erb_native_string(arguments[STORAGE_SET_STRING_ARG_VALUE])));
    }
    return true;
}

bool storage_nvs_remove(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    if (s_open)
    {
        const char* key = erb_native_string(arguments[STORAGE_REMOVE_ARG_KEY]);
        esp_err_t error;
        ON_HANDLE(error, nvs_erase_key(s_handle, key));
        /* A key nothing was stored under has nothing to remove. */
        if (error != ESP_ERR_NVS_NOT_FOUND)
        {
            commit(key, error);
        }
    }
    return true;
}
