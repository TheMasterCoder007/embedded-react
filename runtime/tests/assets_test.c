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

#include "er_assets.h"
#include "erpk_pack.h"

#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Test helpers
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_failed = 0;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL: %s\n", (message));                                                                           \
            s_failed = 1;                                                                                              \
        }                                                                                                              \
    } while (0)

static TestPack s_pack;

static void clear_registries(void)
{
    er_image_clear();
    er_font_clear();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_loads_a_good_pack(void)
{
    clear_registries();
    tpack_begin(&s_pack, 2u, 1u);
    tpack_image(&s_pack, "argb", 0u);
    tpack_image(&s_pack, "rgb565", 1u);
    tpack_font(&s_pack, "f", ER_FONT_FORMAT_1BIT);
    CHECK(er_assets_load_pack(s_pack.bytes, s_pack.length), "a good pack loads");
    CHECK(er_image_exists("argb") && er_image_exists("rgb565"), "both images are registered");
}

static void test_unknown_image_format_registers_nothing(void)
{
    clear_registries();
    tpack_begin(&s_pack, 2u, 0u);
    tpack_image(&s_pack, "early", 0u);
    tpack_image(&s_pack, "late", TPACK_UNKNOWN_IMAGE_FORMAT);
    CHECK(!er_assets_load_pack(s_pack.bytes, s_pack.length), "an unknown image format fails the load");
    CHECK(!er_image_exists("early"), "the image before it isn't registered");
}

static void test_bad_font_registers_nothing(void)
{
    clear_registries();
    tpack_begin(&s_pack, 1u, 1u);
    tpack_image(&s_pack, "early", 0u);
    tpack_font(&s_pack, "f", TPACK_UNKNOWN_FONT_FORMAT);
    CHECK(!er_assets_load_pack(s_pack.bytes, s_pack.length), "an unknown font format fails the load");
    CHECK(!er_image_exists("early"), "the image before it isn't registered");
}

static void test_truncated_pack_registers_nothing(void)
{
    clear_registries();
    tpack_begin(&s_pack, 1u, 1u);
    tpack_image(&s_pack, "early", 0u);
    tpack_font(&s_pack, "f", ER_FONT_FORMAT_1BIT);
    CHECK(!er_assets_load_pack(s_pack.bytes, s_pack.length - 1u), "a record past the end fails the load");
    CHECK(!er_image_exists("early"), "the image before it isn't registered");
}

static void test_copy_registers_nothing_on_failure(void)
{
    clear_registries();
    tpack_begin(&s_pack, 2u, 0u);
    tpack_image(&s_pack, "early", 0u);
    tpack_image(&s_pack, "late", TPACK_UNKNOWN_IMAGE_FORMAT);
    CHECK(!er_assets_load_pack_ex(s_pack.bytes, s_pack.length, true), "a bad pack fails the copying load");
    CHECK(!er_image_exists("early"), "nothing is registered from the copy");

    tpack_begin(&s_pack, 1u, 1u);
    tpack_image(&s_pack, "copied", 0u);
    tpack_font(&s_pack, "f", ER_FONT_FORMAT_1BIT);
    CHECK(er_assets_load_pack_ex(s_pack.bytes, s_pack.length, true), "a good pack loads from a copy");
    CHECK(er_image_exists("copied"), "the copy's image is registered");
}

static void test_storage_that_doesnt_fit_registers_nothing(void)
{
    clear_registries();
    tpack_begin(&s_pack, 1u, 1u);
    tpack_image(&s_pack, "early", 0u);
    tpack_font(&s_pack, "f", ER_FONT_FORMAT_1BIT);

    static ERBitmapFont fonts[1];
    ErAssetsStorage no_room = {fonts, 0u, 0u};
    CHECK(!er_assets_load_pack_into(s_pack.bytes, s_pack.length, &no_room), "no room for the font");
    CHECK(!er_image_exists("early"), "the image before the font isn't registered");

    ErAssetsStorage room = {fonts, 1u, 0u};
    CHECK(er_assets_load_pack_into(s_pack.bytes, s_pack.length, &room), "the same pack with room");
    CHECK(er_image_exists("early"), "the image is registered");
    CHECK(room.fonts_used == 1u, "the storage it took");
    /* The glyph table and the bitmap are the pack's own bytes. */
    const uint8_t* pack_end = s_pack.bytes + s_pack.length;
    CHECK((const uint8_t*)fonts[0].glyphs >= s_pack.bytes && (const uint8_t*)fonts[0].glyphs < pack_end
              && fonts[0].bitmap == pack_end - 1 && fonts[0].glyphs[0].advance == 1u,
          "the font points into the pack");

    /* A pack off its word can't have its glyph tables read in place. */
    static uint8_t shifted_pack[sizeof(s_pack.bytes) + 4u];
    memcpy(shifted_pack + 1, s_pack.bytes, s_pack.length);
    ErAssetsInfo shifted_info;
    ErAssetsStorage shifted_room = {fonts, 1u, 0u};
    CHECK(er_assets_check_pack(shifted_pack + 1, s_pack.length, &shifted_info) && shifted_info.misaligned_fonts == 1u,
          "a font in a pack off its word is counted");
    CHECK(!er_assets_load_pack_into(shifted_pack + 1, s_pack.length, &shifted_room), "and doesn't load in place");
    clear_registries();
    CHECK(er_assets_load_pack_ex(shifted_pack + 1, s_pack.length, true), "but loads from a copy");
}

static void test_empty_rgb565_isnt_counted_as_odd(void)
{
    tpack_begin(&s_pack, 2u, 0u);
    tpack_image_sized(&s_pack, "empty", 1u, 0u, 1u);
    tpack_image(&s_pack, "drawn", 1u);
    /* One byte in, so every image's pixels sit on an odd address. */
    static uint8_t shifted[sizeof(s_pack.bytes) + 1u];
    memcpy(shifted + 1, s_pack.bytes, s_pack.length);
    ErAssetsInfo info;
    CHECK(er_assets_check_pack(shifted + 1, s_pack.length, &info), "the shifted pack reads");
    CHECK(info.empty_images == 1u && info.odd_rgb565 == 1u, "only the drawn image counts as odd");
}

static void test_a_family_counts_once_for_all_its_sizes(void)
{
    ERPoolLimits limits;
    er_pool_limits(&limits);
    const uint32_t font_count = limits.font_families * 2u;
    tpack_begin(&s_pack, 0u, font_count);
    for (uint32_t font_index = 0; font_index < font_count; font_index++)
    {
        const char family[] = {(char)('a' + font_index / 2u), '\0'};
        tpack_font(&s_pack, family, ER_FONT_FORMAT_1BIT);
    }
    ErAssetsInfo info;
    CHECK(er_assets_check_pack(s_pack.bytes, s_pack.length, &info), "the pack of families reads");
    CHECK(info.font_families == limits.font_families, "each family the firmware holds counts once");
    CHECK(info.largest_family == 2u, "with both its sizes");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Main
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    test_loads_a_good_pack();
    test_unknown_image_format_registers_nothing();
    test_bad_font_registers_nothing();
    test_truncated_pack_registers_nothing();
    test_copy_registers_nothing_on_failure();
    test_storage_that_doesnt_fit_registers_nothing();
    test_empty_rgb565_isnt_counted_as_odd();
    test_a_family_counts_once_for_all_its_sizes();

    if (s_failed)
    {
        return 1;
    }
    printf("assets: all tests passed\n");
    return 0;
}
