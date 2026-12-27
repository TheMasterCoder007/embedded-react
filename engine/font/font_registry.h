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

#ifndef EMBEDDED_REACT_FONT_REGISTRY_H
#define EMBEDDED_REACT_FONT_REGISTRY_H

#include "er_font.h"
#include <stdbool.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#ifndef ERUI_MAX_FONT_FAMILIES
#define ERUI_MAX_FONT_FAMILIES 8
#endif
#ifndef ERUI_MAX_FONT_SIZES
#define ERUI_MAX_FONT_SIZES 16
#endif

/** @brief Maximum number of distinct font families that can be registered. */
#define FONT_REGISTRY_MAX ((unsigned)(ERUI_MAX_FONT_FAMILIES))

/** @brief Maximum number of pixel sizes registered per font family. */
#define FONT_FAMILY_MAX_SIZES ((unsigned)(ERUI_MAX_FONT_SIZES))

/** @brief Maximum length of a font family name, excluding the null terminator. */
#define FONT_NAME_MAX 31U

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief The built-in Inter Regular font at each size this firmware builds, smallest first.
 *
 * A build flag per size, ERUI_FONT_INTER_8 to ERUI_FONT_INTER_48 in steps of 2, puts that size in: 1 builds
 * it, 0 leaves it out. Only ERUI_FONT_INTER_16 is on by default.
 */
extern const ERBitmapFont* const er_font_inter_sizes[];

/** @brief Number of sizes in er_font_inter_sizes; 0 when every one is left out. */
extern const size_t er_font_inter_sizes_count;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Initializes the font registry, clearing all previously registered fonts.
 */
void er_font_registry_init(void);

/**
 * @brief Adds or replaces a ERBitmapFont in the registry under the given family name.
 *
 * If a family with this name already exists and it already holds a size entry with the
 * same pixel_size, that entry is replaced in place (no new slot is consumed). Otherwise
 * the font is appended as a new size for the family. If the name is new, a fresh family
 * slot is allocated.
 *
 * Note: replacing a size entry only swaps the registry's pointer; it does not reclaim any
 * font-pool bytes the prior ERBitmapFont occupied. See er_font_blob_register() for how the
 * blob loader reuses pool bytes on re-registration.
 *
 * @param[in] name  Null-terminated font family name (max FONT_NAME_MAX characters).
 * @param[in] font  Pointer to the ERBitmapFont to register.
 *
 * @return true on success, false if the registry or the family's size table is full.
 */
bool er_font_registry_add(const char* name, const ERBitmapFont* font);

/**
 * @brief Looks up the exact ERBitmapFont registered for a family name and pixel size.
 *
 * Unlike er_font_registry_get(), this performs no closest-size matching and no fallback to
 * the built-in font: it returns a hit only when an entry with precisely the requested
 * pixel_size exists for the named family.
 *
 * @param[in] name        Null-terminated font family name.
 * @param[in] pixel_size  Exact pixel size to match.
 *
 * @return Pointer to the matching ERBitmapFont, or NULL if none is registered.
 */
const ERBitmapFont* er_font_registry_get_exact(const char* name, uint16_t pixel_size);

/**
 * @brief Retrieves the best-matching ERBitmapFont for a given family name and pixel size.
 *
 * If the name is NULL or empty, or no matching family is found, it falls back to the
 * built-in Inter Regular font at the closest size the firmware builds. A firmware that builds none
 * falls back to the first registered family, or to a font that draws nothing when there is none.
 *
 * @param[in] name        Null-terminated font family name, or NULL for the default.
 * @param[in] pixel_size  Desired font size in pixels (0 defaults to 16).
 *
 * @return Pointer to the closest matching ERBitmapFont (never NULL).
 */
const ERBitmapFont* er_font_registry_get(const char* name, uint16_t pixel_size);

#endif
