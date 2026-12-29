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

#include "js_heap.h"

#include "esp_heap_caps.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Allocate zeroed memory for the JS heap.
 *
 * @param opaque - Unused
 * @param count - How many items
 * @param size - The size of one item
 * @return The allocation, or nullptr if PSRAM is full
 */
static void* heap_calloc(void* opaque, size_t count, size_t size)
{
    (void)opaque;
    return heap_caps_calloc(count, size, MALLOC_CAP_SPIRAM);
}

/**
 * @brief Allocate memory for the JS heap.
 *
 * @param opaque - Unused
 * @param size - How many bytes
 * @return The allocation, or nullptr if PSRAM is full
 */
static void* heap_malloc(void* opaque, size_t size)
{
    (void)opaque;
    return heap_caps_malloc(size, MALLOC_CAP_SPIRAM);
}

/**
 * @brief Free a JS heap allocation.
 *
 * @param opaque - Unused
 * @param pointer - The allocation to free
 */
static void heap_free(void* opaque, void* pointer)
{
    (void)opaque;
    heap_caps_free(pointer);
}

/**
 * @brief Resize a JS heap allocation.
 *
 * @param opaque - Unused
 * @param pointer - The allocation to resize
 * @param size - Its new size in bytes
 * @return The resized allocation, or nullptr if PSRAM is full
 */
static void* heap_realloc(void* opaque, void* pointer, size_t size)
{
    (void)opaque;
    return heap_caps_realloc(pointer, size, MALLOC_CAP_SPIRAM);
}

/**
 * @brief Get the usable size of a JS heap allocation.
 *
 * @param pointer - The allocation
 * @return Its size in bytes
 */
static size_t heap_usable_size(const void* pointer)
{
    return heap_caps_get_allocated_size((void*)pointer);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/

const JSMallocFunctions js_heap_functions = {
    .js_calloc = heap_calloc,
    .js_malloc = heap_malloc,
    .js_free = heap_free,
    .js_realloc = heap_realloc,
    .js_malloc_usable_size = heap_usable_size,
};
