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

#ifndef ER_ASSETS_INTERNAL_H
#define ER_ASSETS_INTERNAL_H

/*
 * er_assets_internal — the pack walk shared by er_assets.c (checking, caller storage) and
 * er_assets_heap.c (fonts from the heap). The heap path is its own file so a firmware with no heap never
 * links the allocator.
 */

#include "er_assets.h"

/** @brief Font families a walk tells apart: at least all the registry holds. Past it every font counts as a family. */
#if ERUI_MAX_FONT_FAMILIES > 16
#define ER_ASSETS_MAX_FAMILIES ((uint32_t)(ERUI_MAX_FONT_FAMILIES))
#else
#define ER_ASSETS_MAX_FAMILIES 16u
#endif

/** @brief A font family seen so far: its name in the pack (as far as the registry compares it), and its sizes. */
typedef struct
{
    const uint8_t* name;
    uint8_t name_length;
    uint16_t sizes;
} ErAssetsFamily;

/** @brief One walk over a pack. */
typedef struct
{
    bool registering;         /**< Register each image and font; else only check and count. */
    ErAssetsStorage* storage; /**< Registering: where each font's ERBitmapFont comes from. */
    ErAssetsInfo info;        /**< Counts so far. */
    uint32_t* image_names;    /**< Non-NULL: receives each image's name record, as an offset into the pack. */
    uint32_t image_capacity;  /**< Length of image_names; later images are counted but not listed. */
    ErAssetsFamily families[ER_ASSETS_MAX_FAMILIES];
} ErAssetsWalk;

/**
 * @brief Walks a pack: checks every record and, when registering, registers each image and font.
 *
 * @return true when the whole pack was read cleanly and every font had room.
 */
bool er_assets_walk(const uint8_t* source, size_t length, ErAssetsWalk* walk);

#endif
