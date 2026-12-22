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

#include "er_scene.h"
#include "font_registry.h"
#include "native_renderer.h"
#include "text_renderer.h"

#include <stdint.h>
#include <stdio.h>
#include <string.h>

/* BUILT_SIZE is the only built-in size in this build, or 0 for none. */

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define SCREEN_WIDTH 128
#define SCREEN_HEIGHT 64
#define OWN_GLYPH_SIZE 8
#define OWN_ADVANCE 10

/*----------------------------------------------------------------------------------------------------------------------
 - Test helpers
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_fail = 0;
static int s_pixels_drawn = 0;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL: %s\n", (message));                                                                           \
            s_fail = 1;                                                                                                \
        }                                                                                                              \
    } while (0)

/** @brief Backend fill_rect: counts the pixels drawn. */
static void count_fill(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)context;
    s_pixels_drawn += width * height;
}

/** @brief Backend copy_rect: counts the pixels drawn. */
static void count_copy(const void* source, int source_stride, int x, int y, int width, int height, void* context)
{
    (void)source;
    (void)source_stride;
    (void)x;
    (void)y;
    (void)context;
    s_pixels_drawn += width * height;
}

/** @brief Backend blend_rect: counts the pixels drawn. */
static void
count_blend(const void* source, int source_stride, uint8_t alpha, int x, int y, int width, int height, void* context)
{
    (void)alpha;
    count_copy(source, source_stride, x, y, width, height, context);
}

/**
 * @brief Draws a text in white.
 *
 * @param[in] text         Text to draw.
 * @param[in] font_family  Family name, or NULL for none.
 * @param[in] font_size    Size asked for.
 *
 * @return Pixels drawn.
 */
static int draw(const char* text, const char* font_family, uint16_t font_size)
{
    ERTextRenderParams params;
    memset(&params, 0, sizeof(params));
    params.text = text;
    params.font_family = font_family;
    params.font_size = font_size;
    params.color = 0xFFFFFFFFU;
    params.clip = (ERRect){0, 0, SCREEN_WIDTH, SCREEN_HEIGHT};
    s_pixels_drawn = 0;
    er_text_render(&params);
    return s_pixels_drawn;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests
 ---------------------------------------------------------------------------------------------------------------------*/

#if BUILT_SIZE > 0
/** @brief Every size asked for draws and measures at the one size there is. */
static void test_one_size(void)
{
    static const uint16_t asked[] = {0, 8, 15, 16, 24, 48, 500};

    CHECK(g_inter_sizes_count == 1U, "one size: only that size is built");

    int built_width = 0;
    int built_height = 0;
    er_text_measure("Hello", BUILT_SIZE, NULL, 0, 0, &built_width, &built_height);
    const int built_pixels = draw("Hello", NULL, BUILT_SIZE);
    CHECK(built_width > 0 && built_pixels > 0, "one size: the built size draws");

    for (size_t index = 0; index < sizeof(asked) / sizeof(asked[0]); index++)
    {
        int width = 0;
        int height = 0;
        CHECK(font_registry_get(NULL, asked[index])->pixel_size == BUILT_SIZE, "one size: every lookup gives it");
        er_text_measure("Hello", asked[index], NULL, 0, 0, &width, &height);
        CHECK(width == built_width && height == built_height, "one size: every size measures as it");
        CHECK(draw("Hello", NULL, asked[index]) == built_pixels, "one size: every size draws as it");
    }
}
#else
/** @brief With no built-in size, text draws in the fonts the firmware registers. */
static void test_no_sizes(void)
{
    CHECK(g_inter_sizes_count == 0U, "no sizes: none is built");

    int width = -1;
    int height = 0;
    er_text_measure("AA", 16, NULL, 0, 0, &width, &height);
    CHECK(width == 0 && height > 0, "no sizes: text with no font has a height and no width");
    CHECK(draw("AA", NULL, 16) == 0, "no sizes: text with no font draws nothing");

    /* One solid glyph, 'A'. */
    static const uint8_t bitmap[OWN_GLYPH_SIZE] = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
    static const GlyphInfo glyph = {
        .width = OWN_GLYPH_SIZE,
        .height = OWN_GLYPH_SIZE,
        .advance = OWN_ADVANCE,
    };
    BitmapFont small = {
        .bitmap = bitmap,
        .glyphs = &glyph,
        .first = 'A',
        .last = 'A',
        .pixel_size = 14,
        .line_height = 14,
        .baseline = 14,
        .format = ERUI_FONT_FORMAT_1BIT,
    };
    BitmapFont large = small;
    large.pixel_size = 30;
    large.line_height = 30;
    er_font_register("Own", &small);
    er_font_register("Own", &large);

    const int own_pixels = 2 * OWN_GLYPH_SIZE * OWN_GLYPH_SIZE;
    CHECK(draw("AA", "Own", 14) == own_pixels, "no sizes: a registered font draws");
    CHECK(draw("AA", NULL, 14) == own_pixels, "no sizes: text with no family draws in the registered font");
    CHECK(font_registry_get(NULL, 16) == &small, "no sizes: no family takes the registered font's nearest size");
    CHECK(font_registry_get("Unknown", 28) == &large, "no sizes: so does a family that is not registered");
    er_text_measure("AA", 14, NULL, 0, 0, &width, &height);
    CHECK(width == 2 * OWN_ADVANCE && height == 14, "no sizes: it measures as the registered font");

    er_font_clear();
    CHECK(draw("AA", NULL, 14) == 0, "no sizes: clearing the fonts leaves nothing to draw with");
}
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Checks text against the built-in sizes this build has.
 *
 * @return 0 on success, 1 on any failure.
 */
int main(void)
{
    static const EmbeddedRenderBackend backend = {
        .fill_rect = count_fill,
        .copy_rect = count_copy,
        .blend_rect = count_blend,
    };
    embedded_renderer_set_backend(&backend);
    er_font_clear();

#if BUILT_SIZE > 0
    test_one_size();
#else
    test_no_sizes();
#endif

    if (!s_fail)
        printf("font sizes: all tests passed\n");
    return s_fail;
}
