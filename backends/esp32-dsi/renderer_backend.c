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

/*
 * ESP32-P4 MIPI-DSI render backend: the engine draws RGB888 straight into the panel's framebuffers.
 *
 * WHAT A FRAME COSTS. The framebuffers are in PSRAM, behind the L2 cache, and the CPU moves far less through that
 * cache than the PSRAM can take: a cache line written is a line fetched and a line written back, and the two
 * cores share the one bus. So the backend keeps the bytes it moves through the cache down:
 *   - a pixel is 3 bytes in the framebuffer, and present copies and converts nothing;
 *   - a blend takes its destination row into internal RAM, blends there, and puts the row back, so each cache
 *     line is fetched and written back once;
 *   - a row of opaque source pixels is written without reading the destination at all;
 *   - large opaque fills and the copy between framebuffers go through the PPA, whose DMA writes PSRAM directly.
 *
 * PAGE FLIPS: with 2 or 3 panel framebuffers the engine draws one that is off screen, and present flips to it at
 * the next frame boundary. The engine's damage replay (er_set_display_buffer_count / er_display_present) keeps
 * every framebuffer current: buffer_sync copies what the back one missed from the one flipped last
 * (ER_BACKEND_BUFFER_SYNC), so the engine draws each change once.
 *
 * PPA (ER_BACKEND_PPA, default 1): opaque fills of ER_BACKEND_PPA_FILL_MIN_PIXELS and up, and buffer_sync copies of
 * ER_BACKEND_PPA_COPY_MIN_PIXELS and up. Blends stay on the CPU: the engine's sources are premultiplied and the PPA
 * blends straight alpha only. Each call blocks until the PPA is done. A self-test at init compares each
 * operation with the CPU's result and turns off any that differs.
 *
 * Rotation 0 only: blits land at panel coordinates. Board specifics (timings, pins, reset, backlight) live in
 * the host that creates the panel.
 */

#include "er_scene.h"
#include "esp32_dsi_backend.h"
#include "native_renderer.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_lcd_mipi_dsi.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "sdkconfig.h"

#include <string.h>

/** @brief 1 = large opaque fills and framebuffer copies go through the PPA; 0 = the CPU does everything. */
#ifndef ER_BACKEND_PPA
#define ER_BACKEND_PPA 1
#endif
#if ER_BACKEND_PPA && CONFIG_SOC_PPA_SUPPORTED
#define ER_DSI_PPA_ACTIVE 1
#include "driver/ppa.h"
#include "esp_cache.h"
#include "esp_private/esp_cache_private.h"
#else
#define ER_DSI_PPA_ACTIVE 0
#endif

/** @brief The PPA takes an opaque fill of this many pixels or more; the CPU is quicker below it. */
#ifndef ER_BACKEND_PPA_FILL_MIN_PIXELS
#define ER_BACKEND_PPA_FILL_MIN_PIXELS 4096
#endif

/** @brief The PPA takes a copy between framebuffers of this many pixels or more. */
#ifndef ER_BACKEND_PPA_COPY_MIN_PIXELS
#define ER_BACKEND_PPA_COPY_MIN_PIXELS 16384
#endif

/** @brief 1 = copy what the back framebuffer missed from the one flipped last; 0 = the engine redraws it. */
#ifndef ER_BACKEND_BUFFER_SYNC
#define ER_BACKEND_BUFFER_SYNC 1
#endif

/** @brief Full scale of an 8-bit color channel. */
#define CHANNEL_MAX 255U

/** @brief Added before dividing by CHANNEL_MAX so the result rounds to nearest. */
#define CHANNEL_ROUND 127U

/** @brief An alpha of this value is fully opaque. */
#define ALPHA_OPAQUE 255U

/** @brief The alpha byte of an opaque ARGB8888 pixel. */
#define ARGB_OPAQUE_ALPHA 0xFF000000U

/** @brief Panel framebuffer counts the backend can rotate through. */
#define DOUBLE_BUFFER_COUNT 2
#define TRIPLE_BUFFER_COUNT 3

/** @brief Bytes in a framebuffer pixel: blue, green, red in memory. */
#define PIXEL_BYTES 3

/** @brief The packed row loops take four pixels as three words. */
#define PACK_PIXELS 4
#define PACK_WORDS 3
#define WORD_BYTES 4U

/** @brief Pixels of a row staged in internal RAM at a time, for each core. */
#define STAGE_PIXELS 1024

/** @brief A blend of fewer pixels than this is done in the framebuffer, a byte at a time. */
#define SHORT_SPAN_PIXELS 16

/*----------------------------------------------------------------------------------------------------------------------
 - State
 ---------------------------------------------------------------------------------------------------------------------*/

static const char* TAG = "er-dsi";

typedef struct
{
    esp_lcd_panel_handle_t panel;
    int width;
    int height;
    uint8_t* framebuffers[TRIPLE_BUFFER_COUNT];
    int framebuffer_count;                    /**< 1 to 3; 1 = the engine draws the framebuffer on screen. */
    int back;                                 /**< Index of the framebuffer the engine draws. */
    uint8_t* target;                          /**< framebuffers[back]. */
    SemaphoreHandle_t flip_done;              /**< Given at each frame boundary, to wake a waiting flip_gate(). */
    volatile uint32_t frame_count;            /**< Frame boundaries so far, counted by the ISR. */
    uint32_t flip_frame[TRIPLE_BUFFER_COUNT]; /**< frame_count read after each framebuffer's last flip. */
    /* What was drawn since the last present: inclusive min corner, exclusive max corner. End <= start = empty. */
    int dirty_x_start, dirty_y_start, dirty_x_end, dirty_y_end;
    ERRect synced; /**< What buffer_sync copied into the back framebuffer, written back from the cache at its
                        flip. Width 0 = nothing. */
} ERDsiBackend;

static ERDsiBackend s_dsi;

/* Render workers on both cores call the blit callbacks at once, so the dirty box sits behind this lock. */
static portMUX_TYPE s_dirty_lock = portMUX_INITIALIZER_UNLOCKED;

/* A row's destination, staged in internal RAM as ARGB8888. Render workers are pinned, so the core picks the slot. */
static uint32_t s_stage[configNUMBER_OF_CORES][STAGE_PIXELS];

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Blocks until the back framebuffer is off screen.
 *
 * A flip takes effect at the next frame boundary, which moves scan-out to the framebuffer flipped last. So the
 * back framebuffer is free once a boundary has passed since the flip that followed its own. The frame count
 * proves that; the semaphore only wakes the wait. With three framebuffers this hardly ever blocks; with two it
 * waits up to one refresh.
 */
static inline void flip_gate(void)
{
    if (!s_dsi.flip_done)
    {
        return;
    }
    const uint32_t next_flip_frame = s_dsi.flip_frame[(s_dsi.back + 1) % s_dsi.framebuffer_count];
    if (s_dsi.frame_count != next_flip_frame)
    {
        return;
    }
    while (s_dsi.frame_count == next_flip_frame)
    {
        xSemaphoreTake(s_dsi.flip_done, portMAX_DELAY);
    }
    xSemaphoreGive(s_dsi.flip_done); /* the other worker may be waiting on the same boundary */
}

/**
 * @brief Clamps a rect to the framebuffer.
 *
 * @param[in,out] x,y,width,height  The rect.
 * @param[out]    skip_x,skip_y     Columns and rows cut from its left and top, for a source's offset.
 *
 * @return false when it is all off screen.
 */
static bool clip_rect(int* x, int* y, int* width, int* height, int* skip_x, int* skip_y)
{
    *skip_x = 0;
    *skip_y = 0;
    if (*x < 0)
    {
        *skip_x = -*x;
        *width += *x;
        *x = 0;
    }
    if (*y < 0)
    {
        *skip_y = -*y;
        *height += *y;
        *y = 0;
    }
    if (*x + *width > s_dsi.width)
    {
        *width = s_dsi.width - *x;
    }
    if (*y + *height > s_dsi.height)
    {
        *height = s_dsi.height - *y;
    }
    return *width > 0 && *height > 0;
}

/** @brief Grows the dirty box to cover an already clipped rect. */
static void mark_dirty(int x, int y, int width, int height)
{
    taskENTER_CRITICAL(&s_dirty_lock);
    if (x < s_dsi.dirty_x_start)
    {
        s_dsi.dirty_x_start = x;
    }
    if (y < s_dsi.dirty_y_start)
    {
        s_dsi.dirty_y_start = y;
    }
    if (x + width > s_dsi.dirty_x_end)
    {
        s_dsi.dirty_x_end = x + width;
    }
    if (y + height > s_dsi.dirty_y_end)
    {
        s_dsi.dirty_y_end = y + height;
    }
    taskEXIT_CRITICAL(&s_dirty_lock);
}

/** @brief Grows @p into to cover @p rect; an empty @p into (width 0) becomes @p rect. */
static void union_rect(ERRect* into, const ERRect* rect)
{
    if (rect->width <= 0 || rect->height <= 0)
    {
        return;
    }
    if (into->width <= 0 || into->height <= 0)
    {
        *into = *rect;
        return;
    }
    const int right = into->x + into->width > rect->x + rect->width ? into->x + into->width : rect->x + rect->width;
    const int bottom =
        into->y + into->height > rect->y + rect->height ? into->y + into->height : rect->y + rect->height;
    into->x = into->x < rect->x ? into->x : rect->x;
    into->y = into->y < rect->y ? into->y : rect->y;
    into->width = right - into->x;
    into->height = bottom - into->y;
}

/** @brief The byte of a framebuffer that holds a pixel's blue. */
static inline uint8_t* pixel_at(uint8_t* framebuffer, int x, int y)
{
    return framebuffer + ((size_t)y * (size_t)s_dsi.width + (size_t)x) * PIXEL_BYTES;
}

/**
 * @brief Source-over of a premultiplied ARGB8888 pixel onto an opaque one: two multiplies, within 1 of exact.
 *        A pixel with no alpha leaves the destination as it is.
 */
static inline uint32_t over_premul(uint32_t destination, uint32_t source_pixel)
{
    const uint32_t source_alpha = source_pixel >> 24;
    if (source_alpha == 0U)
    {
        return destination;
    }
    const uint32_t inverse_alpha = CHANNEL_MAX - source_alpha;
    const uint32_t red_blue =
        ((source_pixel & 0x00FF00FFU) + (((destination & 0x00FF00FFU) * inverse_alpha >> 8) & 0x00FF00FFU))
        & 0x00FF00FFU;
    const uint32_t green =
        ((source_pixel & 0x0000FF00U) + (((destination & 0x0000FF00U) * inverse_alpha >> 8) & 0x0000FF00U))
        & 0x0000FF00U;
    return red_blue | green;
}

/** @brief Scales a premultiplied ARGB8888 pixel, all four channels, by alpha / 255. */
static inline uint32_t scale_premul(uint32_t source_pixel, uint32_t alpha)
{
    const uint32_t scaled_alpha = alpha + (alpha >> 7); /* 255 becomes 256, so full opacity loses nothing */
    const uint32_t alpha_green = ((source_pixel >> 8) & 0x00FF00FFU) * scaled_alpha;
    const uint32_t red_blue = (source_pixel & 0x00FF00FFU) * scaled_alpha;
    return (alpha_green & 0xFF00FF00U) | ((red_blue >> 8) & 0x00FF00FFU);
}

/** @brief Expands an RGB565 pixel to ARGB8888, repeating the high bits as the engine does. */
static inline uint32_t from_rgb565(uint16_t pixel)
{
    const uint32_t red5 = (pixel >> 11) & 0x1FU;
    const uint32_t green6 = (pixel >> 5) & 0x3FU;
    const uint32_t blue5 = pixel & 0x1FU;
    return ARGB_OPAQUE_ALPHA | (((red5 << 3) | (red5 >> 2)) << 16) | (((green6 << 2) | (green6 >> 4)) << 8)
           | ((blue5 << 3) | (blue5 >> 2));
}

/**
 * @brief Writes a row of ARGB8888 pixels to the framebuffer: the three colour bytes of each, in the same order.
 *
 * Four pixels are three whole words once the destination is on a word, so the row costs three stores for every
 * four pixels.
 */
static void pack_row(uint8_t* destination, const uint32_t* source, int count)
{
    int index = 0;
    while (index < count && ((uintptr_t)destination % WORD_BYTES) != 0U)
    {
        const uint32_t pixel = source[index++];
        destination[0] = (uint8_t)pixel;
        destination[1] = (uint8_t)(pixel >> 8);
        destination[2] = (uint8_t)(pixel >> 16);
        destination += PIXEL_BYTES;
    }
    uint32_t* words = (uint32_t*)(void*)destination;
    for (; index + PACK_PIXELS <= count; index += PACK_PIXELS, words += PACK_WORDS)
    {
        const uint32_t second = source[index + 1];
        const uint32_t third = source[index + 2];
        words[0] = (source[index] & 0x00FFFFFFU) | (second << 24);
        words[1] = ((second >> 8) & 0x0000FFFFU) | (third << 16);
        words[2] = ((third >> 16) & 0x000000FFU) | (source[index + 3] << 8);
    }
    destination = (uint8_t*)words;
    for (; index < count; index++, destination += PIXEL_BYTES)
    {
        const uint32_t pixel = source[index];
        destination[0] = (uint8_t)pixel;
        destination[1] = (uint8_t)(pixel >> 8);
        destination[2] = (uint8_t)(pixel >> 16);
    }
}

/** @brief Reads a row of the framebuffer as ARGB8888 pixels. Their alpha bytes are not set. */
static void unpack_row(uint32_t* destination, const uint8_t* source, int count)
{
    int index = 0;
    while (index < count && ((uintptr_t)source % WORD_BYTES) != 0U)
    {
        destination[index++] = (uint32_t)source[0] | ((uint32_t)source[1] << 8) | ((uint32_t)source[2] << 16);
        source += PIXEL_BYTES;
    }
    const uint32_t* words = (const uint32_t*)(const void*)source;
    for (; index + PACK_PIXELS <= count; index += PACK_PIXELS, words += PACK_WORDS)
    {
        const uint32_t first = words[0];
        const uint32_t second = words[1];
        const uint32_t third = words[2];
        destination[index] = first & 0x00FFFFFFU;
        destination[index + 1] = (first >> 24) | ((second & 0x0000FFFFU) << 8);
        destination[index + 2] = (second >> 16) | ((third & 0x000000FFU) << 16);
        destination[index + 3] = third >> 8;
    }
    source = (const uint8_t*)words;
    for (; index < count; index++, source += PIXEL_BYTES)
    {
        destination[index] = (uint32_t)source[0] | ((uint32_t)source[1] << 8) | ((uint32_t)source[2] << 16);
    }
}

/** @brief Blends one premultiplied colour over a framebuffer pixel. */
static inline void blend_fill_pixel(uint8_t* pixel, uint32_t red, uint32_t green, uint32_t blue, uint32_t inverse_alpha)
{
    pixel[0] = (uint8_t)(blue + ((pixel[0] * inverse_alpha) >> 8));
    pixel[1] = (uint8_t)(green + ((pixel[1] * inverse_alpha) >> 8));
    pixel[2] = (uint8_t)(red + ((pixel[2] * inverse_alpha) >> 8));
}

/** @brief Scales the four bytes of a word by inverse_alpha / 256 and adds a word of premultiplied colour bytes. */
static inline uint32_t blend_fill_word(uint32_t word, uint32_t colour_bytes, uint32_t inverse_alpha)
{
    const uint32_t even_bytes = (((word & 0x00FF00FFU) * inverse_alpha) >> 8) & 0x00FF00FFU;
    const uint32_t odd_bytes = (((word >> 8) & 0x00FF00FFU) * inverse_alpha) & 0xFF00FF00U;
    return (even_bytes | odd_bytes) + colour_bytes; /* no byte carries: colour + scaled is under 256 */
}

/**
 * @brief Blends one premultiplied colour over a row of the framebuffer, where it lies.
 *
 * The same sum as over_premul() for every byte. Four pixels are three whole words, and a word's four bytes are
 * scaled with two multiplies, so nothing is unpacked.
 *
 * @param[in,out] destination       The framebuffer bytes of the first pixel.
 * @param[in]     red,green,blue    The colour, premultiplied.
 * @param[in]     inverse_alpha     255 less the colour's alpha.
 * @param[in]     count             Pixels.
 */
static void
blend_fill_row(uint8_t* destination, uint32_t red, uint32_t green, uint32_t blue, uint32_t inverse_alpha, int count)
{
    int index = 0;
    for (; index < count && ((uintptr_t)destination % WORD_BYTES) != 0U; index++, destination += PIXEL_BYTES)
    {
        blend_fill_pixel(destination, red, green, blue, inverse_alpha);
    }
    /* The colour bytes of four pixels, as the three words that hold them. */
    const uint32_t first_colours = blue | (green << 8) | (red << 16) | (blue << 24);
    const uint32_t second_colours = green | (red << 8) | (blue << 16) | (green << 24);
    const uint32_t third_colours = red | (blue << 8) | (green << 16) | (red << 24);
    uint32_t* words = (uint32_t*)(void*)destination;
    for (; index + PACK_PIXELS <= count; index += PACK_PIXELS, words += PACK_WORDS)
    {
        words[0] = blend_fill_word(words[0], first_colours, inverse_alpha);
        words[1] = blend_fill_word(words[1], second_colours, inverse_alpha);
        words[2] = blend_fill_word(words[2], third_colours, inverse_alpha);
    }
    destination = (uint8_t*)words;
    for (; index < count; index++, destination += PIXEL_BYTES)
    {
        blend_fill_pixel(destination, red, green, blue, inverse_alpha);
    }
}

/** @brief Sets a rect of a framebuffer to one opaque pixel, on the CPU. */
static void fill_rows(uint8_t* framebuffer, uint32_t argb, int x, int y, int width, int height)
{
    uint32_t* stage = s_stage[xPortGetCoreID()];
    const int staged = width < STAGE_PIXELS ? width : STAGE_PIXELS;
    for (int column = 0; column < staged; column++)
    {
        stage[column] = argb;
    }
    for (int row = 0; row < height; row++)
    {
        for (int column = 0; column < width; column += STAGE_PIXELS)
        {
            const int count = width - column < STAGE_PIXELS ? width - column : STAGE_PIXELS;
            pack_row(pixel_at(framebuffer, x + column, y + row), stage, count);
        }
    }
}

#if ER_DSI_PPA_ACTIVE

/*----------------------------------------------------------------------------------------------------------------------
 - PPA
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Transactions a PPA client can hold at once. Calls block, so a client only ever has one. */
#define PPA_PENDING_TRANSACTIONS 1

/** @brief Self-test picture and the block inside it that the PPA draws. */
#define PPA_TEST_WIDTH 256
#define PPA_TEST_HEIGHT 16
#define PPA_TEST_BLOCK_X 70
#define PPA_TEST_BLOCK_Y 4
#define PPA_TEST_BLOCK_WIDTH 99
#define PPA_TEST_BLOCK_HEIGHT 8

typedef struct
{
    /* One pair per core: render workers are pinned, and the driver is only safe between separate clients. */
    ppa_client_handle_t fill_clients[configNUMBER_OF_CORES];
    ppa_client_handle_t copy_clients[configNUMBER_OF_CORES]; /**< Scale-rotate-mirror at 1:1: a copy. */
    size_t line_bytes;                                       /**< Cache line size of PSRAM. */
    bool rows_on_lines; /**< Every framebuffer row starts on a cache line, so no line holds two rows. */
    /* One switch per operation, cleared when its self-test fails or the driver refuses a call. */
    bool fill;
    bool copy;
} ERDsiPpa;

static ERDsiPpa s_ppa;

/** @brief A picture's size in bytes, rounded up to whole cache lines as the driver wants it. */
static uint32_t ppa_picture_bytes(int width, int height)
{
    const size_t bytes = (size_t)width * (size_t)height * PIXEL_BYTES;
    return (uint32_t)((bytes + s_ppa.line_bytes - 1U) & ~(s_ppa.line_bytes - 1U));
}

/** @brief Reads a PPA call's result. A full queue only sends this call to the CPU; any other error turns the
 *         operation off. */
static bool ppa_succeeded(esp_err_t result, bool* operation_enabled)
{
    if (result == ESP_OK)
    {
        return true;
    }
    if (result != ESP_FAIL && *operation_enabled)
    {
        *operation_enabled = false;
        ESP_LOGW(TAG, "PPA call failed (%s); the CPU takes this operation from now on", esp_err_to_name(result));
    }
    return false;
}

/**
 * @brief Fills a block of an RGB888 picture with one opaque pixel.
 *
 * The driver writes the picture's rows back from the cache and drops them before the fill, so nothing the CPU
 * drew beside the block is lost.
 */
static esp_err_t
ppa_fill_block(uint8_t* picture, int picture_width, int picture_height, uint32_t argb, const ERRect* block)
{
    const ppa_fill_oper_config_t config = {
        .out =
            {
                .buffer = picture,
                .buffer_size = ppa_picture_bytes(picture_width, picture_height),
                .pic_w = (uint32_t)picture_width,
                .pic_h = (uint32_t)picture_height,
                .block_offset_x = (uint32_t)block->x,
                .block_offset_y = (uint32_t)block->y,
                .fill_cm = PPA_FILL_COLOR_MODE_RGB888,
            },
        .fill_block_w = (uint32_t)block->width,
        .fill_block_h = (uint32_t)block->height,
        .fill_argb_color = {.val = argb},
        .mode = PPA_TRANS_MODE_BLOCKING,
    };
    return ppa_do_fill(s_ppa.fill_clients[xPortGetCoreID()], &config);
}

/** @brief Copies a block between two RGB888 pictures of the same shape, at the same place in both. */
static esp_err_t
ppa_copy_block(const uint8_t* source, uint8_t* destination, int picture_width, int picture_height, const ERRect* block)
{
    /* The driver drops the cache over the block's rows without writing them back, so what the CPU drew there
     * goes to memory first. */
    const size_t row_bytes = (size_t)picture_width * PIXEL_BYTES;
    esp_cache_msync(destination + (size_t)block->y * row_bytes,
                    (size_t)block->height * row_bytes,
                    ESP_CACHE_MSYNC_FLAG_DIR_C2M | ESP_CACHE_MSYNC_FLAG_UNALIGNED);
    const ppa_srm_oper_config_t config = {
        .in =
            {
                .buffer = source,
                .pic_w = (uint32_t)picture_width,
                .pic_h = (uint32_t)picture_height,
                .block_w = (uint32_t)block->width,
                .block_h = (uint32_t)block->height,
                .block_offset_x = (uint32_t)block->x,
                .block_offset_y = (uint32_t)block->y,
                .srm_cm = PPA_SRM_COLOR_MODE_RGB888,
            },
        .out =
            {
                .buffer = destination,
                .buffer_size = ppa_picture_bytes(picture_width, picture_height),
                .pic_w = (uint32_t)picture_width,
                .pic_h = (uint32_t)picture_height,
                .block_offset_x = (uint32_t)block->x,
                .block_offset_y = (uint32_t)block->y,
                .srm_cm = PPA_SRM_COLOR_MODE_RGB888,
            },
        .rotation_angle = PPA_SRM_ROTATION_ANGLE_0,
        .scale_x = 1.0F,
        .scale_y = 1.0F,
        .mode = PPA_TRANS_MODE_BLOCKING,
    };
    return ppa_do_scale_rotate_mirror(s_ppa.copy_clients[xPortGetCoreID()], &config);
}

/** @brief Runs each PPA operation on a small picture and turns off any whose bytes differ from the CPU's. */
static void ppa_selftest(void)
{
    const size_t picture_bytes = ppa_picture_bytes(PPA_TEST_WIDTH, PPA_TEST_HEIGHT);
    uint8_t* pictures[3] = {NULL, NULL, NULL}; /* what the PPA drew, what the CPU drew, a source to copy */
    bool allocated = true;
    for (int index = 0; index < 3; index++)
    {
        pictures[index] = (uint8_t*)heap_caps_aligned_alloc(s_ppa.line_bytes, picture_bytes, MALLOC_CAP_SPIRAM);
        allocated = allocated && pictures[index] != NULL;
    }
    if (!allocated)
    {
        ESP_LOGW(TAG, "PPA self-test could not allocate; the CPU draws everything");
        s_ppa.fill = false;
        s_ppa.copy = false;
    }
    else
    {
        uint8_t* actual = pictures[0];
        uint8_t* expected = pictures[1];
        uint8_t* source = pictures[2];
        const ERRect block = {PPA_TEST_BLOCK_X, PPA_TEST_BLOCK_Y, PPA_TEST_BLOCK_WIDTH, PPA_TEST_BLOCK_HEIGHT};
        const int saved_width = s_dsi.width;
        s_dsi.width = PPA_TEST_WIDTH; /* pixel_at() goes by it */

        const uint32_t fill_pixel = 0xFF3366C9U;
        memset(actual, 0x5A, picture_bytes);
        memset(expected, 0x5A, picture_bytes);
        fill_rows(expected, fill_pixel, block.x, block.y, block.width, block.height);
        s_ppa.fill = ppa_fill_block(actual, PPA_TEST_WIDTH, PPA_TEST_HEIGHT, fill_pixel, &block) == ESP_OK
                     && memcmp(actual, expected, picture_bytes) == 0;

        for (size_t index = 0; index < picture_bytes; index++)
        {
            source[index] = (uint8_t)((index * 2654435761U) >> 13);
        }
        memset(actual, 0x5A, picture_bytes);
        memset(expected, 0x5A, picture_bytes);
        for (int row = block.y; row < block.y + block.height; row++)
        {
            memcpy(pixel_at(expected, block.x, row), pixel_at(source, block.x, row), (size_t)block.width * PIXEL_BYTES);
        }
        s_ppa.copy = ppa_copy_block(source, actual, PPA_TEST_WIDTH, PPA_TEST_HEIGHT, &block) == ESP_OK
                     && memcmp(actual, expected, picture_bytes) == 0;
        s_dsi.width = saved_width;
    }
    for (int index = 0; index < 3; index++)
    {
        heap_caps_free(pictures[index]);
    }
    ESP_LOGI(TAG, "PPA self-test: fill %s, framebuffer copy %s", s_ppa.fill ? "on" : "OFF", s_ppa.copy ? "on" : "OFF");
}

/** @brief Registers the PPA clients and tests them. On failure every operation stays with the CPU. */
static void ppa_start(void)
{
    memset(&s_ppa, 0, sizeof(s_ppa));
    if (esp_cache_get_alignment(MALLOC_CAP_SPIRAM | MALLOC_CAP_DMA, &s_ppa.line_bytes) != ESP_OK
        || s_ppa.line_bytes < WORD_BYTES)
    {
        s_ppa.line_bytes = WORD_BYTES;
    }
    /* The driver syncs whole cache lines. A line that held the end of one row and the start of the next could
     * be one the other core is drawing. */
    const size_t row_bytes = (size_t)s_dsi.width * PIXEL_BYTES;
    s_ppa.rows_on_lines = (row_bytes % s_ppa.line_bytes) == 0U;
    for (int index = 0; index < s_dsi.framebuffer_count; index++)
    {
        s_ppa.rows_on_lines =
            s_ppa.rows_on_lines && ((uintptr_t)s_dsi.framebuffers[index] % (uintptr_t)s_ppa.line_bytes) == 0U;
    }
    if (!s_ppa.rows_on_lines)
    {
        ESP_LOGW(TAG, "framebuffer rows do not start on cache lines; the CPU draws everything");
        return;
    }
    const ppa_client_config_t fill_config = {
        .oper_type = PPA_OPERATION_FILL,
        .max_pending_trans_num = PPA_PENDING_TRANSACTIONS,
    };
    const ppa_client_config_t copy_config = {
        .oper_type = PPA_OPERATION_SRM,
        .max_pending_trans_num = PPA_PENDING_TRANSACTIONS,
    };
    for (int core = 0; core < configNUMBER_OF_CORES; core++)
    {
        if (ppa_register_client(&fill_config, &s_ppa.fill_clients[core]) != ESP_OK
            || ppa_register_client(&copy_config, &s_ppa.copy_clients[core]) != ESP_OK)
        {
            ESP_LOGW(TAG, "PPA unavailable; the CPU draws everything");
            return;
        }
    }
    s_ppa.fill = true;
    s_ppa.copy = true;
    ppa_selftest();
}

#endif /* ER_DSI_PPA_ACTIVE */

/*----------------------------------------------------------------------------------------------------------------------
 - Backend callbacks
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Fills a rect with a straight-alpha ARGB8888 color. */
static void fill_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    int skip_x = 0;
    int skip_y = 0;
    const uint32_t alpha = argb >> 24;
    if (alpha == 0U || !clip_rect(&x, &y, &width, &height, &skip_x, &skip_y))
    {
        return;
    }
    flip_gate();
    if (alpha == ALPHA_OPAQUE)
    {
#if ER_DSI_PPA_ACTIVE
        const ERRect block = {x, y, width, height};
        if (s_ppa.fill && width * height >= ER_BACKEND_PPA_FILL_MIN_PIXELS
            && ppa_succeeded(ppa_fill_block(s_dsi.target, s_dsi.width, s_dsi.height, argb, &block), &s_ppa.fill))
        {
            mark_dirty(x, y, width, height);
            return;
        }
#endif
        fill_rows(s_dsi.target, argb, x, y, width, height);
        mark_dirty(x, y, width, height);
        return;
    }
    const uint32_t red = (((argb >> 16) & 0xFFU) * alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t green = (((argb >> 8) & 0xFFU) * alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t blue = ((argb & 0xFFU) * alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    for (int row = 0; row < height; row++)
    {
        blend_fill_row(pixel_at(s_dsi.target, x, y + row), red, green, blue, CHANNEL_MAX - alpha, width);
    }
    mark_dirty(x, y, width, height);
}

/**
 * @brief Blends part of a premultiplied ARGB8888 row over the framebuffer.
 *
 * @param[out] destination  The framebuffer bytes of the first pixel.
 * @param[in]  source       The source pixels.
 * @param[in]  count        Pixels, at most STAGE_PIXELS.
 * @param[in]  alpha        Global alpha.
 */
static void blend_span(uint8_t* destination, const uint32_t* source, int count, uint32_t alpha)
{
    if (count < SHORT_SPAN_PIXELS)
    {
        /* A glyph row or an edge: too short to be worth staging, so blend the bytes where they lie. */
        for (int index = 0; index < count; index++, destination += PIXEL_BYTES)
        {
            const uint32_t source_pixel = alpha == ALPHA_OPAQUE ? source[index] : scale_premul(source[index], alpha);
            const uint32_t source_alpha = source_pixel >> 24;
            if (source_alpha == ALPHA_OPAQUE)
            {
                destination[0] = (uint8_t)source_pixel;
                destination[1] = (uint8_t)(source_pixel >> 8);
                destination[2] = (uint8_t)(source_pixel >> 16);
            }
            else if (source_alpha != 0U)
            {
                blend_fill_pixel(destination,
                                 (source_pixel >> 16) & 0xFFU,
                                 (source_pixel >> 8) & 0xFFU,
                                 source_pixel & 0xFFU,
                                 CHANNEL_MAX - source_alpha);
            }
        }
        return;
    }
    if (alpha == ALPHA_OPAQUE)
    {
        /* A run of opaque pixels replaces what is there: write it without reading the framebuffer. */
        uint32_t all_alpha = ARGB_OPAQUE_ALPHA;
        for (int index = 0; index < count; index++)
        {
            all_alpha &= source[index];
        }
        if ((all_alpha >> 24) == ALPHA_OPAQUE)
        {
            pack_row(destination, source, count);
            return;
        }
    }
    uint32_t* stage = s_stage[xPortGetCoreID()];
    unpack_row(stage, destination, count);
    if (alpha == ALPHA_OPAQUE)
    {
        for (int index = 0; index < count; index++)
        {
            const uint32_t source_pixel = source[index];
            const uint32_t source_alpha = source_pixel >> 24;
            if (source_alpha == ALPHA_OPAQUE)
            {
                stage[index] = source_pixel;
            }
            else if (source_alpha != 0U)
            {
                stage[index] = over_premul(stage[index], source_pixel);
            }
        }
    }
    else
    {
        for (int index = 0; index < count; index++)
        {
            const uint32_t source_pixel = source[index];
            if (source_pixel != 0U)
            {
                stage[index] = over_premul(stage[index], scale_premul(source_pixel, alpha));
            }
        }
    }
    pack_row(destination, stage, count);
}

/** @brief Blends a premultiplied ARGB8888 buffer over the framebuffer at a global alpha. */
static void
blend_cb(const void* source, int source_stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    int skip_x = 0;
    int skip_y = 0;
    if (alpha == 0U || !clip_rect(&x, &y, &width, &height, &skip_x, &skip_y))
    {
        return;
    }
    flip_gate();
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row =
            (const uint32_t*)((const uint8_t*)source + (size_t)(skip_y + row) * (size_t)source_stride_bytes) + skip_x;
        for (int column = 0; column < width; column += STAGE_PIXELS)
        {
            const int count = width - column < STAGE_PIXELS ? width - column : STAGE_PIXELS;
            blend_span(pixel_at(s_dsi.target, x + column, y + row), source_row + column, count, alpha);
        }
    }
    mark_dirty(x, y, width, height);
}

/** @brief Copies a premultiplied ARGB8888 buffer over the framebuffer. */
static void copy_cb(const void* source, int source_stride_bytes, int x, int y, int width, int height, void* ctx)
{
    blend_cb(source, source_stride_bytes, (uint8_t)ALPHA_OPAQUE, x, y, width, height, ctx);
}

/** @brief Copies a source known to be opaque, in its own format, into the framebuffer. */
static void copy_format_cb(
    const void* source, int source_stride_bytes, ERImageFormat format, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    int skip_x = 0;
    int skip_y = 0;
    if (!clip_rect(&x, &y, &width, &height, &skip_x, &skip_y))
    {
        return;
    }
    flip_gate();
    uint32_t* stage = s_stage[xPortGetCoreID()];
    for (int row = 0; row < height; row++)
    {
        const uint8_t* source_row = (const uint8_t*)source + (size_t)(skip_y + row) * (size_t)source_stride_bytes;
        if (format != ER_IMAGE_RGB565)
        {
            pack_row(pixel_at(s_dsi.target, x, y + row), (const uint32_t*)(const void*)source_row + skip_x, width);
            continue;
        }
        const uint16_t* source_pixels = (const uint16_t*)(const void*)source_row + skip_x;
        for (int column = 0; column < width; column += STAGE_PIXELS)
        {
            const int count = width - column < STAGE_PIXELS ? width - column : STAGE_PIXELS;
            for (int index = 0; index < count; index++)
            {
                stage[index] = from_rgb565(source_pixels[column + index]);
            }
            pack_row(pixel_at(s_dsi.target, x + column, y + row), stage, count);
        }
    }
    mark_dirty(x, y, width, height);
}

/**
 * @brief Copies rects from the framebuffer flipped last into the back one.
 *
 * The copy is not app damage, so it leaves the dirty box alone and causes no flip. It goes out with the next
 * flip, which writes it back from the cache.
 */
static void buffer_sync_cb(const ERRect* rects, int count, void* ctx)
{
    (void)ctx;
    const int previous = (s_dsi.back + s_dsi.framebuffer_count - 1) % s_dsi.framebuffer_count;
    uint8_t* source = s_dsi.framebuffers[previous];
    flip_gate();
    for (int rect_index = 0; rect_index < count; rect_index++)
    {
        ERRect rect = rects[rect_index];
        int skip_x = 0;
        int skip_y = 0;
        if (!clip_rect(&rect.x, &rect.y, &rect.width, &rect.height, &skip_x, &skip_y))
        {
            continue;
        }
        union_rect(&s_dsi.synced, &rect);
#if ER_DSI_PPA_ACTIVE
        if (s_ppa.copy && rect.width * rect.height >= ER_BACKEND_PPA_COPY_MIN_PIXELS
            && ppa_succeeded(ppa_copy_block(source, s_dsi.target, s_dsi.width, s_dsi.height, &rect), &s_ppa.copy))
        {
            continue;
        }
#endif
        for (int row = rect.y; row < rect.y + rect.height; row++)
        {
            memcpy(
                pixel_at(s_dsi.target, rect.x, row), pixel_at(source, rect.x, row), (size_t)rect.width * PIXEL_BYTES);
        }
    }
}

/**
 * @brief Counts a frame boundary from the panel's ISR: scan-out has moved to the framebuffer flipped last. In
 *        IRAM, so it runs while a flash write has the cache off.
 */
static IRAM_ATTR bool
frame_buffer_complete_cb(esp_lcd_panel_handle_t panel, esp_lcd_dpi_panel_event_data_t* event_data, void* user_ctx)
{
    (void)panel;
    (void)event_data;
    (void)user_ctx;
    BaseType_t higher_priority_woken = pdFALSE;
    s_dsi.frame_count++;
    if (s_dsi.flip_done)
    {
        xSemaphoreGiveFromISR(s_dsi.flip_done, &higher_priority_woken);
    }
    return higher_priority_woken == pdTRUE;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool er_esp32_dsi_ppa_enabled(void)
{
#if ER_DSI_PPA_ACTIVE
    return s_ppa.fill || s_ppa.copy;
#else
    return false;
#endif
}

void er_esp32_dsi_present(void)
{
    if (!s_dsi.panel || s_dsi.dirty_x_end <= s_dsi.dirty_x_start || s_dsi.dirty_y_end <= s_dsi.dirty_y_start)
    {
        return; /* nothing drawn: no flip, and a copy alone waits for the next draw */
    }
    ERRect flush = {s_dsi.dirty_x_start,
                    s_dsi.dirty_y_start,
                    s_dsi.dirty_x_end - s_dsi.dirty_x_start,
                    s_dsi.dirty_y_end - s_dsi.dirty_y_start};
    s_dsi.dirty_x_start = s_dsi.width;
    s_dsi.dirty_y_start = s_dsi.height;
    s_dsi.dirty_x_end = 0;
    s_dsi.dirty_y_end = 0;
    union_rect(&flush, &s_dsi.synced);
    s_dsi.synced = (ERRect){0, 0, 0, 0};
    /* With a framebuffer of the panel's own, draw_bitmap copies nothing: it writes the cache back over the rows
     * and scans that framebuffer from the next frame boundary. */
    esp_lcd_panel_draw_bitmap(
        s_dsi.panel, flush.x, flush.y, flush.x + flush.width, flush.y + flush.height, s_dsi.target);
    if (s_dsi.framebuffer_count > 1)
    {
        /* Read after the flip is queued: a boundary during draw_bitmap only makes the next wait longer. */
        s_dsi.flip_frame[s_dsi.back] = s_dsi.frame_count;
        s_dsi.back = (s_dsi.back + 1) % s_dsi.framebuffer_count;
        s_dsi.target = s_dsi.framebuffers[s_dsi.back];
        er_display_present();
    }
}

bool er_esp32_dsi_backend_init(esp_lcd_panel_handle_t panel)
{
    int width = 0;
    int height = 0;
    if (!er_get_display_size(&width, &height))
    {
        ESP_LOGE(TAG, "no display size: call er_set_display_rotation() first");
        return false;
    }
    if (!panel || er_get_display_rotation() != ER_ROTATION_0)
    {
        ESP_LOGE(TAG, "the backend needs a panel at rotation 0; backends/esp32-lcd draws a rotated one");
        return false;
    }
    memset(&s_dsi, 0, sizeof(s_dsi));
    s_dsi.width = width;
    s_dsi.height = height;
    s_dsi.dirty_x_start = width;
    s_dsi.dirty_y_start = height;

    void* first = NULL;
    void* second = NULL;
    void* third = NULL;
    if (esp_lcd_dpi_panel_get_frame_buffer(panel, TRIPLE_BUFFER_COUNT, &first, &second, &third) == ESP_OK && first
        && second && third)
    {
        s_dsi.framebuffer_count = TRIPLE_BUFFER_COUNT;
    }
    else if (esp_lcd_dpi_panel_get_frame_buffer(panel, DOUBLE_BUFFER_COUNT, &first, &second) == ESP_OK && first
             && second)
    {
        s_dsi.framebuffer_count = DOUBLE_BUFFER_COUNT;
        third = NULL;
    }
    else if (esp_lcd_dpi_panel_get_frame_buffer(panel, 1, &first) == ESP_OK && first)
    {
        s_dsi.framebuffer_count = 1;
        second = NULL;
        third = NULL;
    }
    else
    {
        ESP_LOGE(TAG, "the panel has no framebuffer");
        return false;
    }
    s_dsi.framebuffers[0] = (uint8_t*)first;
    s_dsi.framebuffers[1] = (uint8_t*)second;
    s_dsi.framebuffers[2] = (uint8_t*)third;

    /* A flip is only safe to draw behind once its frame boundary has passed, so page flips need the callback. */
    if (s_dsi.framebuffer_count > 1)
    {
        const esp_lcd_dpi_panel_event_callbacks_t callbacks = {
            .on_frame_buf_complete = frame_buffer_complete_cb,
        };
        s_dsi.flip_done = xSemaphoreCreateBinary();
        if (!s_dsi.flip_done || esp_lcd_dpi_panel_register_event_callbacks(panel, &callbacks, NULL) != ESP_OK)
        {
            ESP_LOGW(TAG, "frame boundary callback unavailable; drawing into one framebuffer");
            if (s_dsi.flip_done)
            {
                vSemaphoreDelete(s_dsi.flip_done);
                s_dsi.flip_done = NULL;
            }
            s_dsi.framebuffer_count = 1;
        }
    }
    s_dsi.back = s_dsi.framebuffer_count > 1 ? 1 : 0; /* the first framebuffer shows first */
    s_dsi.target = s_dsi.framebuffers[s_dsi.back];
    for (int index = 0; index < TRIPLE_BUFFER_COUNT; index++)
    {
        s_dsi.flip_frame[index] = s_dsi.frame_count - 1U; /* any value but the count: no flip to wait for */
    }

    /* Black on every framebuffer, and the first one shown, so the panel never scans what the allocator left. */
    for (int index = 0; index < s_dsi.framebuffer_count; index++)
    {
        memset(s_dsi.framebuffers[index], 0, (size_t)width * (size_t)height * PIXEL_BYTES);
    }
    esp_lcd_panel_draw_bitmap(panel, 0, 0, width, height, s_dsi.framebuffers[0]);
    s_dsi.panel = panel;

#if ER_DSI_PPA_ACTIVE
    ppa_start();
#endif

    static EmbeddedRenderBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = fill_cb;
    backend.copy_rect = copy_cb;
    backend.copy_rect_format = copy_format_cb;
    backend.blend_rect = blend_cb;
    backend.buffer_sync = (s_dsi.framebuffer_count > 1 && ER_BACKEND_BUFFER_SYNC) ? buffer_sync_cb : NULL;
    embedded_renderer_set_backend(&backend);
    er_set_display_buffer_count(s_dsi.framebuffer_count);

    ESP_LOGI(TAG,
             "DSI backend ready: RGB888 panel %dx%d, %d fb(s), drawn directly, PPA %s",
             width,
             height,
             s_dsi.framebuffer_count,
             er_esp32_dsi_ppa_enabled() ? "on" : "off");
    return true;
}
