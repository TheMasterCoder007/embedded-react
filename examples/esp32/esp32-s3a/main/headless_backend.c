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

#include "headless_backend.h"

#include "er_host.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Fill a rectangle: nothing to draw into.
 */
static void fill_rect(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
}

/**
 * @brief Copy pixels: nothing to draw into.
 */
static void copy_rect(const void* source, int stride, int x, int y, int width, int height, void* context)
{
    (void)source;
    (void)stride;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
}

/**
 * @brief Blend pixels: nothing to draw into.
 */
static void blend_rect(
    const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* context)
{
    (void)source;
    (void)stride;
    (void)alpha;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void headless_backend_install()
{
    static const ERBackend backend = {
        .fill_rect = fill_rect,
        .copy_rect = copy_rect,
        .blend_rect = blend_rect,
    };
    er_set_backend(&backend);
}
