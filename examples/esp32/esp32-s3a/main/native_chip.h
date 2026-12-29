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

#ifndef ESP32_S3_NATIVE_CHIP_H
#define ESP32_S3_NATIVE_CHIP_H

#include "chip_module.h"
#include "thermometer_module.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// how many entries NATIVE_CHIP_ENTRIES adds to the table
#define NATIVE_CHIP_COUNT 5

// the chip and thermometer modules' entries, in the order native_chip.c posts their events by
#define NATIVE_CHIP_ENTRIES                                                                                            \
    {CHIP_NAME_ENTRY, native_chip_name}, {CHIP_FREE_MEMORY_ENTRY, native_chip_free_memory},                            \
        {CHIP_SECOND_ENTRY, nullptr}, {THERMOMETER_MEASURE_ENTRY, native_chip_measure},                                \
    {                                                                                                                  \
        THERMOMETER_READING_ENTRY, nullptr                                                                             \
    }

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Start the chip's temperature sensor.
 */
void native_chip_init();

/**
 * @brief Post what is due: the chip's second, and a reading measure() asked for. Call it once per frame.
 *
 * @param first_entry - Where NATIVE_CHIP_ENTRIES starts in the table
 * @param uptime_ms - Milliseconds since boot
 */
void native_chip_frame(int first_entry, uint32_t uptime_ms);

/**
 * @brief Native Chip.name(): the chip's name.
 *
 * @param arguments - Unused
 * @param result - Receives the name
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_chip_name(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native Chip.freeMemory(): free internal RAM.
 *
 * @param arguments - Unused
 * @param result - Receives the free bytes
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_chip_free_memory(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native Thermometer.measure(): ask for a reading. A call must be quick, so native_chip_frame() reads the
 *        sensor and posts the reading.
 *
 * @param arguments - Unused
 * @param result - Unused
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_chip_measure(const int32_t* arguments, int32_t* result, void* context);

#endif // ESP32_S3_NATIVE_CHIP_H
