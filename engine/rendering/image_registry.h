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

#ifndef EMBEDDED_REACT_IMAGE_REGISTRY_H
#define EMBEDDED_REACT_IMAGE_REGISTRY_H

#include "er_host.h" /* ERImageFormat */
#include "er_pools.h"

#include <stdbool.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/*
 * ERUI_MAX_IMAGE_REGISTRY (er_pools.h) caps the images registered at once. Registration past it is refused
 * and those images never draw, so keep it at or above the asset count. Cost is ~80 B a slot on a 32-bit
 * target, most of it the 64-byte name; lookups skip free slots, so unused slots cost only .bss.
 */

/** @brief Maximum length of an image asset name, excluding the null terminator. */
#define IMAGE_NAME_MAX 63U

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief One slot in the image registry representing a single named image asset.
 *
 * (ERImageFormat lives in er_host.h — it is part of the backend blit contract.)
 */
typedef struct
{
    char name[IMAGE_NAME_MAX + 1]; /**< Null-terminated asset name. */
    const void* pixels;            /**< Pixel data in `format` layout (caller-owned). */
    int width;                     /**< Image width in pixels. */
    int height;                    /**< Image height in pixels. */
    uint8_t format;                /**< Pixel layout of buf (ERImageFormat). */
    bool opaque;                   /**< Every pixel is fully opaque (scanned or given at registration). */
    bool in_use;                   /**< True when this slot holds a valid entry. */
} ImageEntry;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Initializes the image registry, clearing all entries.
 */
void er_image_registry_init(void);

/**
 * @brief Stores or replaces an image entry under the given name.
 *
 * If an entry with this name already exists its buffer pointer, dimensions, and format are
 * updated in place (the caller-owned pixel data is not copied). If the name is new, a
 * free slot is claimed. ARGB8888 pixels are scanned once here for full opacity so the
 * renderer can take the opaque copy path on every subsequent blit; RGB565 has no alpha
 * channel and is always opaque.
 *
 * @param[in] name    Null-terminated asset name (max IMAGE_NAME_MAX characters).
 * @param[in] pixels  Pixel data in the given format; caller must keep it live. RGB565 buffers
 *                    must be 2-byte aligned (they are read as uint16_t).
 * @param[in] width   Image width in pixels.
 * @param[in] height  Image height in pixels.
 * @param[in] format  Pixel layout of pixels; values outside ERImageFormat are rejected.
 *
 * @return true on success, false if the registry is full or the arguments are invalid
 *         (unknown format, misaligned RGB565 buffer, non-positive dimensions, NULL name/pixels).
 */
bool er_image_registry_store(const char* name, const void* pixels, int width, int height, ERImageFormat format);

/**
 * @brief Stores or replaces an image whose opacity the caller already knows, skipping the pixel scan.
 *
 * Same rules as er_image_registry_store(). `opaque` is ignored for RGB565, which is always opaque.
 *
 * @param[in] name    Null-terminated asset name (max IMAGE_NAME_MAX characters).
 * @param[in] pixels  Pixel data in the given format; caller must keep it live.
 * @param[in] width   Image width in pixels.
 * @param[in] height  Image height in pixels.
 * @param[in] format  Pixel layout of pixels.
 * @param[in] opaque  True when every pixel is fully opaque.
 *
 * @return true on success, false if the registry is full or the arguments are invalid.
 */
bool er_image_registry_store_known(
    const char* name, const void* pixels, int width, int height, ERImageFormat format, bool opaque);

/**
 * @brief Removes an image, freeing its slot.
 *
 * @param[in] name  Null-terminated asset name.
 *
 * @return true when the name was registered.
 */
bool er_image_registry_remove(const char* name);

/**
 * @brief Retrieves a registered image entry by name.
 *
 * @param[in] name  Null-terminated asset name to look up.
 *
 * @return Pointer to the ImageEntry, or NULL if not found.
 */
const ImageEntry* er_image_registry_get(const char* name);

/**
 * @brief Counts the registry slots currently holding an asset.
 *
 * The perf overlay's "image slots in use" counter — a screen that silently fails to show an image
 * because the registry filled up reads as ERUI_MAX_IMAGE_REGISTRY here.
 *
 * @return Number of occupied slots, 0 to ERUI_MAX_IMAGE_REGISTRY.
 */
unsigned er_image_registry_in_use(void);

#endif
