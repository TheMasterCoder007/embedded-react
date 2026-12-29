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

#include "native_chip.h"

#include "driver/temperature_sensor.h"
#include "esp_heap_caps.h"
#include "esp_log.h"

#include "er_runtime.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define MS_PER_SECOND 1000U

// the range the sensor is set up for, which a chip's own temperature stays in
#define TEMPERATURE_MIN_CELSIUS (-10)
#define TEMPERATURE_MAX_CELSIUS 80

// `idf.py -DER_BOARD_CRASH_TEST=3` panics when an app calls Chip.freeMemory(), to check a debugger's stop in a
// call the app made
#define CRASH_TEST_IN_A_CALL 3

// logging
#define LOG_TAG "NATIVE_CHIP"

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

// each entry's place in NATIVE_CHIP_ENTRIES, which an event is posted by
enum
{
    ENTRY_CHIP_NAME,
    ENTRY_CHIP_FREE_MEMORY,
    ENTRY_CHIP_SECOND,
    ENTRY_THERMOMETER_MEASURE,
    ENTRY_THERMOMETER_READING,
    ENTRY_COUNT
};

static_assert(ENTRY_COUNT == NATIVE_CHIP_COUNT, "NATIVE_CHIP_COUNT must match NATIVE_CHIP_ENTRIES");

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static temperature_sensor_handle_t s_thermometer = nullptr;
static uint32_t s_posted_seconds = 0;
static bool s_measure_asked = false;
static bool s_reading_ready = false;
static float s_reading = 0.0f;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void native_chip_init()
{
    const temperature_sensor_config_t config =
        TEMPERATURE_SENSOR_CONFIG_DEFAULT(TEMPERATURE_MIN_CELSIUS, TEMPERATURE_MAX_CELSIUS);
    if (temperature_sensor_install(&config, &s_thermometer) != ESP_OK
        || temperature_sensor_enable(s_thermometer) != ESP_OK)
    {
        ESP_LOGW(LOG_TAG, "the temperature sensor didn't start; readings won't come");
        s_thermometer = nullptr;
    }
}

void native_chip_frame(int first_entry, uint32_t uptime_ms)
{
    // a post the runtime can't take is tried again next frame
    const uint32_t seconds = uptime_ms / MS_PER_SECOND;
    if (seconds != s_posted_seconds)
    {
        int32_t cells[CHIP_SECOND_ARG_CELLS];
        erb_native_set_int64(&cells[CHIP_SECOND_ARG_UPTIME_MS], (int64_t)uptime_ms);
        if (er_runtime_native_post(first_entry + ENTRY_CHIP_SECOND, cells))
        {
            s_posted_seconds = seconds;
        }
    }

    if (s_measure_asked && !s_reading_ready && s_thermometer != nullptr)
    {
        s_reading_ready = temperature_sensor_get_celsius(s_thermometer, &s_reading) == ESP_OK;
        s_measure_asked = false;
    }

    if (s_reading_ready)
    {
        int32_t cells[THERMOMETER_READING_ARG_CELLS];
        erb_native_set_float(&cells[THERMOMETER_READING_ARG_CELSIUS], s_reading);
        if (er_runtime_native_post(first_entry + ENTRY_THERMOMETER_READING, cells))
        {
            s_reading_ready = false;
        }
    }
}

bool native_chip_name(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    *result = erb_native_text("ESP32-S3");
    return true;
}

bool native_chip_free_memory(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

#if defined(ER_BOARD_CRASH_TEST) && ER_BOARD_CRASH_TEST == CRASH_TEST_IN_A_CALL
    *(volatile uint32_t*)0U = 0U;
#endif
    *result = (int32_t)heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    return true;
}

bool native_chip_measure(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)result;
    (void)context;

    s_measure_asked = true;
    return true;
}
