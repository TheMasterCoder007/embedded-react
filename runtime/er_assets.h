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

#ifndef ER_ASSETS_H
#define ER_ASSETS_H

/*
 * er_assets — portable loader for the ERPK binary asset pack (images + fonts), produced by the JS
 * baker (packages/embedded-react/assets/emit-pack.mts). Parses a pack from a memory buffer and registers
 * its images and fonts with the engine (er_image_load / er_font_register). Platform-neutral and
 * filesystem-free — the buffer can be a file read into RAM (simulator) or a pointer into flash (a
 * config container on a device). It is also the asset section of the ERCF config container.
 *
 * The buffer must stay live for as long as the assets are used: image pixels, glyph tables and glyph bitmaps
 * are referenced by pointer into it, so it must sit on a 4-byte boundary. er_assets_load_pack's ERBitmapFont
 * structs, which hold those pointers, are heap-allocated (er_assets_heap.c) and kept for the process (a reload
 * leaks the previous set rather than risk a dangling reference; a few dozen bytes a font).
 *
 * The loaders check the whole pack before registering anything, so a pack that fails to load leaves the
 * registries as they were. That includes an image pixel format this firmware doesn't know.
 *
 * For a VOLATILE source — a hot-reload staging buffer that gets reused for the next upload — use
 * er_assets_load_pack_ex(buffer, length, copy=true): it takes its own (reused) copy of the pack and points the
 * engine at that, so the caller's buffer is free the moment the load returns. The plain
 * er_assets_load_pack() is the zero-copy path (copy=false): assets are referenced in @p buffer in place, so
 * a config mmap'd from flash costs no RAM for its pixels — keep it for production boot + desktop.
 */

#include "er_container.h"
#include "er_scene.h" /* ERBitmapFont, ERGlyphInfo, ERExtraGlyph */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/** @brief What a pack holds, as er_assets_check_pack counts it. */
typedef struct
{
    uint32_t images;           /**< Images. */
    uint32_t fonts;            /**< Fonts (one per family and size). */
    uint32_t glyphs;           /**< Glyph records, over every font. */
    uint32_t extra_glyphs;     /**< Extra-glyph records (codepoints past a font's range), over every font. */
    uint32_t misaligned;       /**< Images whose pixels don't sit on their word size (a pack off a 4-byte boundary). */
    uint32_t empty_images;     /**< Images with no width or no height, which the engine won't register. */
    uint32_t odd_rgb565;       /**< Non-empty RGB565 images on an odd address, which the engine won't register. */
    uint32_t misaligned_fonts; /**< Fonts whose glyph tables don't sit on a word (a pack off a 4-byte boundary). */
    uint32_t font_families;    /**< Distinct family names, as the font registry compares them. */
    uint32_t largest_family;   /**< The most sizes one family has. */
} ErAssetsInfo;

/**
 * @brief Caller storage for the fonts a pack registers, for a firmware with no heap: one ERBitmapFont per family
 *        and size. Their glyph tables and bitmaps stay in the pack.
 */
typedef struct
{
    ERBitmapFont* fonts; /**< One per font. */
    uint32_t font_count; /**< Length of fonts. */
    uint32_t fonts_used; /**< Set by er_assets_load_pack_into: entries it took. */
} ErAssetsStorage;

/**
 * @brief Parses an ERPK asset pack from memory and registers its images and fonts with the engine
 *        (zero-copy: references @p buffer in place — see header note). Equivalent to er_assets_load_pack_ex
 *        with copy=false; preserved as the original, unchanged entry point.
 *
 * @param[in] buffer  Pack bytes (caller-owned; must outlive use).
 * @param[in] length  Byte length.
 *
 * @return true if parsed and registered; false on a malformed pack or an allocation failure, with nothing
 *         registered.
 */
bool er_assets_load_pack(const void* buffer, size_t length);

/**
 * @brief Like er_assets_load_pack, but optionally takes its own copy of the pack first.
 *
 * @param[in] buffer  Pack bytes.
 * @param[in] length  Byte length.
 * @param[in] copy    true → copy the pack into a persistent (reused) block and register the engine against
 *                    the copy, so @p buffer may be reused/freed immediately (hot reload from a staging buffer).
 *                    false → reference @p buffer in place (identical to er_assets_load_pack).
 *
 * @return true if parsed and registered; false on a malformed pack or an allocation failure, with nothing
 *         registered and the previous copy left intact.
 */
bool er_assets_load_pack_ex(const void* buffer, size_t length, bool copy);

/**
 * @brief Checks a pack without registering anything, and counts what it holds.
 *
 * @param[in]  buffer  Pack bytes.
 * @param[in]  length  Byte length.
 * @param[out] info    Receives the counts (may be NULL).
 *
 * Every font must be drawable: a known format, a dense glyph array that covers [first, last], every glyph's
 * bitmap inside the font's, and extra glyphs in ascending codepoint order. A font whose glyph tables are off
 * their word is counted (misaligned_fonts), and only loads from a copy.
 *
 * @return true when the whole pack reads cleanly, so loading it can't fail part way for its own sake.
 */
bool er_assets_check_pack(const void* buffer, size_t length, ErAssetsInfo* info);

/**
 * @brief Checks every asset pack in a container as one, without registering anything.
 *
 * @param[in]  container  A container er_container_read returned.
 * @param[out] info       Receives the counts over all of its packs (may be NULL). A font family in two packs
 *                        counts once, as the font registry would hold it.
 *
 * @return true when every pack reads cleanly (also when there are none).
 */
bool er_assets_check_container(const ErContainer* container, ErAssetsInfo* info);

/**
 * @brief Like er_assets_check_pack, and also lists the pack's images sorted by name, for er_assets_find_image.
 *
 * @param[in]  buffer    Pack bytes.
 * @param[in]  length    Byte length.
 * @param[out] info      Receives the counts (may be NULL).
 * @param[out] names     Receives each image's name record, as an offset into the pack, sorted by name.
 * @param[in]  capacity  Length of names. Images past it are counted in info but not listed.
 *
 * @return true when the whole pack reads cleanly.
 */
bool er_assets_check_pack_images(
    const void* buffer, size_t length, ErAssetsInfo* info, uint32_t* names, uint32_t capacity);

/**
 * @brief Looks an image up by name in a list er_assets_check_pack_images made, by binary search.
 *
 * @param[in] buffer  The same pack bytes.
 * @param[in] names   The sorted list.
 * @param[in] count   Entries in it.
 * @param[in] name    Null-terminated image name.
 *
 * @return true when the pack has the image.
 */
bool er_assets_find_image(const void* buffer, const uint32_t* names, uint32_t count, const char* name);

/**
 * @brief Like er_assets_load_pack (in place), with the ERBitmapFont structs taken from @p storage instead of the heap.
 *
 * @param[in]     buffer   Pack bytes (caller-owned; must outlive use).
 * @param[in]     length   Byte length.
 * @param[in,out] storage  Font storage; fonts_used reports what was taken.
 *
 * @return true if parsed and registered; false on a malformed pack or more fonts than fit, with nothing
 *         registered.
 */
bool er_assets_load_pack_into(const void* buffer, size_t length, ErAssetsStorage* storage);

#endif
