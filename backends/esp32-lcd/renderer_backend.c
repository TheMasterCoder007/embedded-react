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
 * ESP32 LCD render backend — board-agnostic software framebuffer + flush to the panel's format.
 *
 * The engine always hands this backend ARGB8888 sources (straight-alpha fills, premultiplied
 * copy/blend). The backend keeps a persistent "canonical" framebuffer in PSRAM that those
 * fill/copy/blend composite into (premultiplied over an opaque background), tracks the dirty
 * bounding box, and on present pushes just that region to the esp_lcd panel.
 *
 * PANEL PIXEL FORMAT is a parameter of init (ERLcdPixelFormat): RGB565 or RGB888. Everything that
 * touches a panel framebuffer goes by its bytes per pixel.
 *
 * PIXEL FORMAT OF THE CANONICAL FRAMEBUFFER is selectable via ER_BACKEND_FB_RGB565 (default 1, 0 on the
 * ESP32-P4):
 *   - 1 (RGB565): the canonical framebuffer is itself RGB565, and so must the panel be. Compositing unpacks
 *     the dst to 8-bit, blends in full precision, and packs back to 565. Present is then a plain 565→565
 *     copy of the dirty region into the panel framebuffer: no conversion pass, a canonical framebuffer
 *     half the size (2 B/px), and roughly half the per-pixel compositing bandwidth. The ESP32-S3 default.
 *   - 0 (ARGB8888): the canonical framebuffer is ARGB8888 and present converts the dirty region to the
 *     panel's format. With an RGB888 panel nothing is cut to 16 bits, so gradients and shadows show no
 *     banding. The ESP32-P4 default.
 *
 * PPA (ER_BACKEND_PPA, default 0, ESP32-P4 with an ARGB8888 canonical framebuffer): opaque fills, opaque
 * copies and present's conversion go through the pixel processing accelerator at ER_BACKEND_PPA_MIN_PIXELS
 * and up. Blends stay on the CPU: the engine's sources are premultiplied and the PPA blends straight
 * alpha only. Each call blocks until the PPA is done. The PPA driver invalidates the cache lines its
 * output touches, so the PPA takes only the columns that cover whole cache lines and the CPU draws the
 * few either side; nothing the CPU wrote is ever dropped, and no extra cache sync is needed. A self-test
 * at init compares each operation with the CPU's result and turns off any that differ.
 *
 * DIRECT MODE (ER_BACKEND_DIRECT, default 1): when the canonical format is RGB565, the display rotation
 * is 0, and the panel exposes 2–3 rotating framebuffers, the engine composites STRAIGHT into the panel
 * framebuffers — no canonical framebuffer and no present copy. The engine's multi-buffer damage
 * replay (er_set_display_buffer_count / er_display_present) brings each buffer up to date: the
 * backend's buffer_sync copies what it missed from the buffer flipped last (ER_BACKEND_BUFFER_SYNC), so
 * the engine draws only each commit's own changes. A scroll is a copy too (ER_BACKEND_BUFFER_SCROLL):
 * buffer_scroll moves the last frame's pixels, and the engine draws the strip the move exposed.
 * Present is then just a cache writeback of the dirty window plus a buffer flip; with three framebuffers (num_fbs=3)
 * there is always a swapped-out buffer ready to draw into, so the flip never blocks. The canonical-framebuffer path
 * below remains for rotated configs, ARGB8888 canonical builds, RGB888 panels, and single-framebuffer panels. With 2-3
 * panel framebuffers it page flips too: present waits for the last flip, copies what the back framebuffer missed from
 * the one flipped last, then turns the frame's changes into it.
 *
 * ROTATION is the engine's (er_set_display_rotation): the canonical framebuffer has the logical shape,
 * and present turns each region into the panel framebuffer with er_rotate_copy().
 *
 * PANELS: RGB parallel panels (ESP32-S3, er_esp32_lcd_backend_init) and MIPI-DSI DPI panels (ESP32-P4,
 * er_esp32_lcd_backend_init_dsi). Both keep their framebuffers in PSRAM, switch scan-out at the frame
 * boundary after draw_bitmap of a panel-owned buffer, and report that boundary from their ISR, so only
 * the calls that fetch the framebuffers and register that callback differ.
 *
 * Board specifics (timings, pins, reset/backlight) live in the host that creates the panel — this file
 * only needs the panel handle.
 */

#include "er_scene.h" /* er_set_display_buffer_count / er_display_present (direct mode) */
#include "esp32_lcd_backend.h"
#include "er_host.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "sdkconfig.h"
#if CONFIG_SOC_LCDCAM_RGB_LCD_SUPPORTED
#include "esp_lcd_panel_rgb.h"
#endif
#if CONFIG_SOC_MIPI_DSI_SUPPORTED
#include "esp_lcd_mipi_dsi.h"
#endif
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include <stdlib.h>
#include <string.h>

/** @brief 1 = canonical framebuffer is RGB565 (no convert pass); 0 = ARGB8888 (convert at present). */
#ifndef ER_BACKEND_FB_RGB565
#if CONFIG_IDF_TARGET_ESP32P4
#define ER_BACKEND_FB_RGB565 0
#else
#define ER_BACKEND_FB_RGB565 1
#endif
#endif

/** @brief 1 = opaque fills, opaque copies and present's conversion go through the ESP32-P4's PPA.
 *         Needs the ARGB8888 canonical format; 0 = the CPU does everything. */
#ifndef ER_BACKEND_PPA
#define ER_BACKEND_PPA 0
#endif
#if ER_BACKEND_PPA && !ER_BACKEND_FB_RGB565 && CONFIG_SOC_PPA_SUPPORTED
#define ER_LCD_PPA_ACTIVE 1
#include "driver/ppa.h"
#include "esp_cache.h"
#include "esp_memory_utils.h"
#include "esp_private/esp_cache_private.h"
#else
#define ER_LCD_PPA_ACTIVE 0
#endif

/** @brief The PPA takes an operation of this many pixels or more; the CPU is quicker below it. */
#ifndef ER_BACKEND_PPA_MIN_PIXELS
#define ER_BACKEND_PPA_MIN_PIXELS 4096
#endif

/**
 * @brief 1 = composite directly into the panel's rotating framebuffers when possible (RGB565
 *         canonical format, rotation 0, 2-3 panel framebuffers): no canonical framebuffer and no
 *         present copy — the engine's multi-buffer damage replay keeps every panel buffer current.
 *         0 = always use the canonical-framebuffer path.
 */
#ifndef ER_BACKEND_DIRECT
#define ER_BACKEND_DIRECT 1
#endif

/**
 * @brief 1 = in direct mode, copy what the back framebuffer missed from the one flipped last
 *         (buffer_sync) instead of having the engine redraw it. 0 = the engine redraws it.
 */
#ifndef ER_BACKEND_BUFFER_SYNC
#define ER_BACKEND_BUFFER_SYNC 1
#endif

/**
 * @brief 1 = in direct and banded mode, a scroll moves the pixels already drawn (buffer_scroll) and the engine
 *         draws only what the move exposed. 0 = the engine redraws the scrolled area. Direct mode needs
 *         ER_BACKEND_BUFFER_SYNC too.
 */
#ifndef ER_BACKEND_BUFFER_SCROLL
#define ER_BACKEND_BUFFER_SCROLL 1
#endif

/**
 * @brief 1 = draw through a band of rows in internal RAM and copy each finished strip into the panel's one
 *         framebuffer, in place of drawing into framebuffers in PSRAM. It needs the RGB565 canonical format, an
 *         RGB565 panel, rotation 0 and a panel made with one framebuffer. Nothing waits for the panel's refresh,
 *         so a moving node can tear.
 */
#ifndef ER_BACKEND_BANDED
#define ER_BACKEND_BANDED 0
#endif

/** @brief Rows in the band when ER_BACKEND_BANDED is on (internal RAM = screen width x rows x 2 bytes). A band
 *         from the heap is tried from this many rows down in steps of 10 until the allocation fits. */
#ifndef ER_BACKEND_BANDED_ROWS
#define ER_BACKEND_BANDED_ROWS 60
#endif

/**
 * @brief 0 = the band comes from the heap at init. The panel's width in pixels = the band is a static buffer of
 *         that width by ER_BACKEND_BANDED_ROWS, for a band larger than any free block of the heap.
 */
#ifndef ER_BACKEND_BANDED_WIDTH
#define ER_BACKEND_BANDED_WIDTH 0
#endif

/** @brief Rows a band from the heap is cut by when an allocation fails, and the fewest it is tried at. */
#define BAND_ROWS_STEP 10

/** @brief 1 = use the ESP32-S3 PIE 128-bit SIMD blend routines (8 px/iteration) for the hot
 *         source-over paths, verified against the scalar reference by a self-test at init.
 *         Requires the RGB565 canonical format; 0 = always use the scalar C loops. */
#ifndef ER_BACKEND_PIE
#define ER_BACKEND_PIE 1
#endif
#if ER_BACKEND_PIE && ER_BACKEND_FB_RGB565 && defined(CONFIG_IDF_TARGET_ESP32S3)
#define ER_LCD_PIE_ACTIVE 1
#include "pie_blend.h"
#else
#define ER_LCD_PIE_ACTIVE 0
#endif

/** @brief 1 = 2x2 ordered dithering in the SIMD blend paths (default): the RGB565 quantization
 *         error becomes a fine, spatially stable checkerboard instead of a frame-to-frame
 *         shimmer on animated fades. 0 = uniform round-to-nearest. PIE paths only. */
#ifndef ER_BACKEND_DITHER
#define ER_BACKEND_DITHER 1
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

/** @brief Row staging: one slot per CPU core, aligned for the PIE SIMD loads. */
#define STAGE_CORE_COUNT 2
#define STAGE_ALIGNMENT 16

/** @brief Bytes in a kilobyte, for the log lines. */
#define BYTES_PER_KB 1024

/** @brief Bytes in a panel framebuffer pixel, by format. */
#define RGB565_BYTES 2
#define RGB888_BYTES 3

/*----------------------------------------------------------------------------------------------------------------------
 - Pixel-format abstraction (canonical framebuffer)
 ---------------------------------------------------------------------------------------------------------------------*/

#if ER_BACKEND_FB_RGB565

typedef uint16_t fbpx_t; /**< Canonical framebuffer pixel: RGB565. */

/** @brief Packs an opaque ARGB8888 (0xFFRRGGBB) into an RGB565 framebuffer pixel. */
static inline fbpx_t fb_store(uint32_t argb)
{
    const uint16_t red = (uint16_t)(((argb >> 16) & 0xF8U) << 8);
    const uint16_t green = (uint16_t)(((argb >> 8) & 0xFCU) << 3);
    const uint16_t blue = (uint16_t)((argb & 0xF8U) >> 3);
    return (uint16_t)(red | green | blue);
}

/** @brief Unpacks an RGB565 framebuffer pixel to opaque ARGB8888, replicating high bits for accuracy. */
static inline uint32_t fb_load(fbpx_t pixel)
{
    const uint32_t red5 = (pixel >> 11) & 0x1FU;
    const uint32_t green6 = (pixel >> 5) & 0x3FU;
    const uint32_t blue5 = pixel & 0x1FU;
    const uint32_t red = (red5 << 3) | (red5 >> 2);
    const uint32_t green = (green6 << 2) | (green6 >> 4);
    const uint32_t blue = (blue5 << 3) | (blue5 >> 2);
    return ARGB_OPAQUE_ALPHA | (red << 16) | (green << 8) | blue;
}

#define FB_CLEAR_PX ((fbpx_t)0x0000) /* opaque black */

#else /* ARGB8888 canonical */

typedef uint32_t fbpx_t; /**< Canonical framebuffer pixel: ARGB8888 (0xFFRRGGBB). */

static inline fbpx_t fb_store(uint32_t argb)
{
    return ARGB_OPAQUE_ALPHA | (argb & 0x00FFFFFFU);
}

static inline uint32_t fb_load(fbpx_t pixel)
{
    return pixel;
}

/** @brief Converts one ARGB8888 canonical pixel to RGB565. */
static inline uint16_t fb_to_565_px(fbpx_t pixel)
{
    const uint16_t red = (uint16_t)(((pixel >> 16) & 0xF8U) << 8);
    const uint16_t green = (uint16_t)(((pixel >> 8) & 0xFCU) << 3);
    const uint16_t blue = (uint16_t)((pixel & 0xF8U) >> 3);
    return (uint16_t)(red | green | blue);
}

/** @brief Expands an RGB565 pixel to an opaque ARGB8888 canonical pixel (bit replication, matching the engine). */
static inline fbpx_t fb_from_565_px(uint16_t pixel)
{
    const uint32_t red5 = (pixel >> 11) & 0x1FU;
    const uint32_t green6 = (pixel >> 5) & 0x3FU;
    const uint32_t blue5 = pixel & 0x1FU;
    return ARGB_OPAQUE_ALPHA | (((red5 << 3) | (red5 >> 2)) << 16) | (((green6 << 2) | (green6 >> 4)) << 8)
           | ((blue5 << 3) | (blue5 >> 2));
}

/**
 * @brief Converts a row of ARGB8888 canonical pixels to the panel's format.
 *
 * @param[out] destination      The panel-format row.
 * @param[in]  source           The canonical row.
 * @param[in]  count            Pixels in the row.
 * @param[in]  bytes_per_pixel  2 = RGB565, 3 = RGB888 (blue, green, red in memory), 4 = ARGB8888.
 */
static inline void fb_to_panel_row(uint8_t* destination, const fbpx_t* source, int count, int bytes_per_pixel)
{
    switch (bytes_per_pixel)
    {
        case RGB565_BYTES:
        {
            uint16_t* destination_565 = (uint16_t*)destination;
            for (int index = 0; index < count; index++)
            {
                destination_565[index] = fb_to_565_px(source[index]);
            }
            break;
        }
        case RGB888_BYTES:
            for (int index = 0; index < count; index++, destination += RGB888_BYTES)
            {
                const fbpx_t pixel = source[index];
                destination[0] = (uint8_t)pixel;
                destination[1] = (uint8_t)(pixel >> 8);
                destination[2] = (uint8_t)(pixel >> 16);
            }
            break;
        default:
            memcpy(destination, source, (size_t)count * sizeof(fbpx_t));
            break;
    }
}

#define FB_CLEAR_PX ((fbpx_t)ARGB_OPAQUE_ALPHA) /* opaque black */

#endif /* ER_BACKEND_FB_RGB565 */

/*----------------------------------------------------------------------------------------------------------------------
 - State
 ---------------------------------------------------------------------------------------------------------------------*/

static const char* TAG = "er-lcd";

/** @brief The esp_lcd panel driver behind the handle: each has its own framebuffer and frame-boundary calls. */
typedef enum
{
    PANEL_KIND_RGB, /**< RGB parallel panel (esp_lcd_new_rgb_panel), e.g. the ESP32-S3. */
    PANEL_KIND_DSI, /**< MIPI-DSI DPI panel (esp_lcd_new_panel_dpi), e.g. the ESP32-P4. */
} PanelKind;

/** @brief A dirty box, logical: inclusive min corner, EXCLUSIVE max corner. x_end <= x0 means "empty". */
typedef struct
{
    int x0, y0, x_end, y_end;
} DirtyBox;

typedef struct
{
    esp_lcd_panel_handle_t panel;
    PanelKind panel_kind;
    int width;        /**< Logical (canonical framebuffer) width — what the engine composites into. */
    int height;       /**< Logical (canonical framebuffer) height. */
    int panel_width;  /**< Panel width as it scans (= width/height swapped for 90/270). */
    int panel_height; /**< Panel height as it scans. */
    fbpx_t*
        framebuffer; /**< Composite target: the canonical framebuffer, or (direct mode) the back panel framebuffer. */
#if !ER_BACKEND_FB_RGB565
    uint8_t* shadow; /**< Rotated only: logical-shape copy of the canonical framebuffer in the panel's format, what
                          er_rotate_copy() reads. */
#endif
    ERLcdPixelFormat panel_format;
    int panel_bytes_per_pixel;                        /**< Bytes in a panel framebuffer pixel. */
    bool rotated;                                     /**< The display rotation is not 0. */
    uint8_t* panel_framebuffers[TRIPLE_BUFFER_COUNT]; /**< The panel's framebuffers, in its format. */
    int panel_framebuffer_count;   /**< Number of panel framebuffers (1 to 3); 1 = present draws the live one. */
    int back;                      /**< Index of the off-screen framebuffer to draw next. */
    bool banded;                   /**< Banded mode: `framebuffer` is a band of `band_rows` rows in internal RAM. */
    int band_rows;                 /**< Rows in the band. */
    ERRect strip;                  /**< The strip being drawn, in screen coordinates. */
    bool direct;                   /**< Direct mode: the engine composites straight into the panel framebuffers and the
                                        engine's multi-buffer damage replay keeps them all current — no canonical framebuffer,
                                        no present copy. Requires RGB565 canonical format and panel, rotation 0, and 2+ panel
                                      framebuffers. */
    SemaphoreHandle_t flip_done;   /**< Given at each frame boundary, to wake a waiting flip_gate(). */
    volatile uint32_t frame_count; /**< Frame boundaries so far, counted by the ISR. */
    uint32_t flip_frame[TRIPLE_BUFFER_COUNT]; /**< frame_count read after each framebuffer's last flip. */
    ERRect synced; /**< Direct mode: what buffer_sync copied into the back framebuffer, written back from the cache at
                        its flip. Width 0 = nothing. */
    /* Current dirty box, one per core: a blit grows its own core's box, so blits take no lock.
     * They are merged between frames, when no worker is drawing. */
    DirtyBox dirty[STAGE_CORE_COUNT];
    /* Copy path with page flips: what each panel framebuffer missed while the others were shown, in panel
     * coordinates. Copied from the framebuffer flipped last before the next present into it. */
    ERRect stale[TRIPLE_BUFFER_COUNT];
    int present_count; /**< Copy path: the first present to each panel framebuffer draws the whole screen. */
    /* Persistent overlay: a snapshot (see er_esp32_lcd_overlay_capture) the engine leaves unpainted
     * (er_set_reserved_rect), stamped back where a blit still lands on it, and presented as its own
     * tight region after each capture — not unioned into (and ballooning) the app's dirty box. */
    fbpx_t* overlay_cache;
    int overlay_capacity; /**< Allocated capacity of overlay_cache in pixels. */
    int overlay_x, overlay_y, overlay_width, overlay_height;
    bool overlay_active;
    int overlay_presents_due; /**< Panel framebuffers still missing the last capture. */
    ERRect overlay_fresh;     /**< What the last captures changed, still due to the panel framebuffers. */
    /** Where blits landed on the overlay since it was last stamped, one per core like the dirty box. */
    ERRect overlay_touched[STAGE_CORE_COUNT];
    /* Saved dirty box around an overlay draw (er_esp32_lcd_overlay_begin): drawing the overlay into
     * the framebuffer to snapshot it must not leave the overlay's rect in the APP dirty box, or it
     * would balloon the app's per-frame flush (overlay corner unioned with far-away app damage). */
    DirtyBox saved_dirty[STAGE_CORE_COUNT];
} ERLcdBackend;

static ERLcdBackend s_lcd;

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Blocks until the back framebuffer is safe to draw into.
 *
 * A flip requested by draw_bitmap only takes effect at the next frame boundary, which switches
 * scan-out to the framebuffer flipped last. So the back framebuffer is free once a boundary has
 * passed since the flip that followed its own. The frame count proves that; the semaphore only
 * wakes the wait, so a leftover give can never let a draw through early. With three framebuffers
 * this effectively never blocks; with two it waits up to one refresh.
 */
static inline void flip_gate(void)
{
    if (!s_lcd.flip_done)
    {
        return;
    }
    const uint32_t next_flip_frame = s_lcd.flip_frame[(s_lcd.back + 1) % s_lcd.panel_framebuffer_count];
    if (s_lcd.frame_count != next_flip_frame)
    {
        return;
    }
    while (s_lcd.frame_count == next_flip_frame)
    {
        xSemaphoreTake(s_lcd.flip_done, portMAX_DELAY);
    }
    xSemaphoreGive(s_lcd.flip_done); /* another worker may be waiting on the same boundary */
}

/** @brief Flips to the back framebuffer at the next frame boundary and moves on to the next one. */
static void flip_back(int x_start, int y_start, int x_end, int y_end)
{
    esp_lcd_panel_draw_bitmap(s_lcd.panel, x_start, y_start, x_end, y_end, s_lcd.panel_framebuffers[s_lcd.back]);
    /* Read after the flip is queued: a boundary during draw_bitmap only makes the wait longer. */
    s_lcd.flip_frame[s_lcd.back] = s_lcd.frame_count;
    s_lcd.back = (s_lcd.back + 1) % s_lcd.panel_framebuffer_count;
}

/** @brief Clamps a rect to the framebuffer and returns false if fully off-screen. */
static bool clip_rect(int* x, int* y, int* width, int* height)
{
    if (*x < 0)
    {
        *width += *x;
        *x = 0;
    }
    if (*y < 0)
    {
        *height += *y;
        *y = 0;
    }
    if (*x + *width > s_lcd.width)
    {
        *width = s_lcd.width - *x;
    }
    /* Banded: y is local to the strip, and the band holds no more rows than the strip has. */
    const int rows = s_lcd.banded ? s_lcd.strip.height : s_lcd.height;
    if (*y + *height > rows)
    {
        *height = rows - *y;
    }
    return (*width > 0 && *height > 0);
}

/** @brief Grows @p into to cover @p rect; an empty @p into (width 0) becomes @p rect. */
static void union_rect(ERRect* into, const ERRect* rect)
{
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

/**
 * @brief Grows this core's dirty box to include the given (already-clipped) rect.
 *
 * Render workers are core-pinned, so each core's box has one writer and needs no lock.
 */
static void mark_dirty(int x, int y, int width, int height)
{
    const int core = xPortGetCoreID();
    if (s_lcd.overlay_active)
    {
        /* Note what landed on the overlay, so only that is stamped back. */
        const int left = x > s_lcd.overlay_x ? x : s_lcd.overlay_x;
        const int top = y > s_lcd.overlay_y ? y : s_lcd.overlay_y;
        const int right = x + width < s_lcd.overlay_x + s_lcd.overlay_width ? x + width
                                                                            : s_lcd.overlay_x + s_lcd.overlay_width;
        const int bottom = y + height < s_lcd.overlay_y + s_lcd.overlay_height ? y + height
                                                                               : s_lcd.overlay_y + s_lcd.overlay_height;
        if (right > left && bottom > top)
        {
            const ERRect landed = {left, top, right - left, bottom - top};
            union_rect(&s_lcd.overlay_touched[core], &landed);
        }
    }
    DirtyBox* dirty = &s_lcd.dirty[core];
    if (x < dirty->x0)
        dirty->x0 = x;
    if (y < dirty->y0)
        dirty->y0 = y;
    if (x + width > dirty->x_end)
        dirty->x_end = x + width;
    if (y + height > dirty->y_end)
        dirty->y_end = y + height;
}

/** @brief Sets the dirty box to the given corners, with nothing else pending on any core. */
static void set_dirty(int x0, int y0, int x_end, int y_end)
{
    s_lcd.dirty[0] = (DirtyBox){x0, y0, x_end, y_end};
    for (int core = 1; core < STAGE_CORE_COUNT; core++)
    {
        s_lcd.dirty[core] = (DirtyBox){s_lcd.width, s_lcd.height, 0, 0};
    }
}

/** @brief Moves the cores' dirty boxes, merged, into @p box (logical) and empties them; false when all were empty. */
static bool take_dirty(ERRect* box)
{
    DirtyBox merged = s_lcd.dirty[0];
    for (int core = 1; core < STAGE_CORE_COUNT; core++)
    {
        const DirtyBox* dirty = &s_lcd.dirty[core];
        merged.x0 = dirty->x0 < merged.x0 ? dirty->x0 : merged.x0;
        merged.y0 = dirty->y0 < merged.y0 ? dirty->y0 : merged.y0;
        merged.x_end = dirty->x_end > merged.x_end ? dirty->x_end : merged.x_end;
        merged.y_end = dirty->y_end > merged.y_end ? dirty->y_end : merged.y_end;
    }
    box->x = merged.x0;
    box->y = merged.y0;
    box->width = merged.x_end - merged.x0;
    box->height = merged.y_end - merged.y0;
    set_dirty(s_lcd.width, s_lcd.height, 0, 0);
    return merged.x_end > merged.x0 && merged.y_end > merged.y0;
}

/** @brief True when a blit landed on the overlay since it was last stamped. */
static bool overlay_touched_pending(void)
{
    for (int core = 0; core < STAGE_CORE_COUNT; core++)
    {
        if (s_lcd.overlay_touched[core].width > 0)
        {
            return true;
        }
    }
    return false;
}

/** @brief Forgets what blits drew over the overlay. */
static void clear_overlay_touched(void)
{
    memset(s_lcd.overlay_touched, 0, sizeof(s_lcd.overlay_touched));
}

/**
 * @brief Copies rects from the framebuffer flipped last into the back one (direct mode).
 *
 * The copy is not app damage, so it leaves the dirty box alone and causes no flip. It goes out with
 * the next flip, which writes it back from the cache.
 */
static void buffer_sync_cb(const ERRect* rects, int count, void* ctx)
{
    (void)ctx;
    const int previous = (s_lcd.back + s_lcd.panel_framebuffer_count - 1) % s_lcd.panel_framebuffer_count;
    const uint8_t* source_buffer = s_lcd.panel_framebuffers[previous];
    uint8_t* destination_buffer = s_lcd.panel_framebuffers[s_lcd.back];
    const size_t pixel_bytes = (size_t)s_lcd.panel_bytes_per_pixel;
    flip_gate(); /* the back buffer may still be on screen */
    for (int rect_index = 0; rect_index < count; rect_index++)
    {
        int x = rects[rect_index].x;
        int y = rects[rect_index].y;
        int width = rects[rect_index].width;
        int height = rects[rect_index].height;
        if (!clip_rect(&x, &y, &width, &height))
        {
            continue;
        }
        const size_t row_bytes = (size_t)width * pixel_bytes;
        for (int row = y; row < y + height; row++)
        {
            const size_t offset = ((size_t)row * s_lcd.width + x) * pixel_bytes;
            memcpy(destination_buffer + offset, source_buffer + offset, row_bytes);
        }
        const ERRect copied = {x, y, width, height};
        union_rect(&s_lcd.synced, &copied);
    }
}

/**
 * @brief Direct mode: fills an area of the back framebuffer with the last flipped frame moved by (dx, dy).
 *
 * A scroll, drawn as a copy. Only the pixels whose source lies in the area are written; the engine draws
 * the strip the move exposes. Unlike buffer_sync this changes what is on screen, so it counts as
 * painting: the area joins the dirty box, and what landed on the overlay is stamped back.
 */
static void buffer_scroll_cb(const ERRect* area, int dx, int dy, void* ctx)
{
    (void)ctx;
    int x = area->x;
    int y = area->y;
    int width = area->width;
    int height = area->height;
    if (!clip_rect(&x, &y, &width, &height))
    {
        return;
    }
    /* Destination rows and columns whose source, at (column - dx, row - dy), is inside the area. */
    const int first_column = dx > 0 ? x + dx : x;
    const int end_column = dx > 0 ? x + width : x + width + dx;
    const int first_row = dy > 0 ? y + dy : y;
    const int end_row = dy > 0 ? y + height : y + height + dy;
    if (end_column <= first_column || end_row <= first_row)
    {
        return;
    }
    const int previous = (s_lcd.back + s_lcd.panel_framebuffer_count - 1) % s_lcd.panel_framebuffer_count;
    const uint8_t* source_buffer = s_lcd.panel_framebuffers[previous];
    uint8_t* destination_buffer = s_lcd.panel_framebuffers[s_lcd.back];
    const size_t pixel_bytes = (size_t)s_lcd.panel_bytes_per_pixel;
    const size_t row_bytes = (size_t)(end_column - first_column) * pixel_bytes;
    flip_gate(); /* the back buffer may still be on screen */
    if (source_buffer != destination_buffer)
    {
        for (int row = first_row; row < end_row; row++)
        {
            memcpy(destination_buffer + ((size_t)row * s_lcd.width + first_column) * pixel_bytes,
                   source_buffer + ((size_t)(row - dy) * s_lcd.width + (first_column - dx)) * pixel_bytes,
                   row_bytes);
        }
    }
    else
    {
        /* One framebuffer: the rows are read from the buffer being written. A move down starts at the
         * bottom row, so no row is read after it was written, and memmove covers a move within a row. */
        for (int step = 0; step < end_row - first_row; step++)
        {
            const int row = dy > 0 ? end_row - 1 - step : first_row + step;
            memmove(destination_buffer + ((size_t)row * s_lcd.width + first_column) * pixel_bytes,
                    source_buffer + ((size_t)(row - dy) * s_lcd.width + (first_column - dx)) * pixel_bytes,
                    row_bytes);
        }
    }
    mark_dirty(first_column, first_row, end_column - first_column, end_row - first_row);
}

/**
 * @brief Banded mode: moves an area of the panel's framebuffer by (dx, dy), where it is on screen.
 *
 * Only the pixels whose source lies in the area are written; the engine draws the strip the move exposes.
 */
static void band_scroll_cb(const ERRect* area, int dx, int dy, void* ctx)
{
    (void)ctx;
    const int left = area->x < 0 ? 0 : area->x;
    const int top = area->y < 0 ? 0 : area->y;
    const int right = area->x + area->width > s_lcd.panel_width ? s_lcd.panel_width : area->x + area->width;
    const int bottom = area->y + area->height > s_lcd.height ? s_lcd.height : area->y + area->height;
    /* Destination rows and columns whose source, at (column - dx, row - dy), is inside the area. */
    const int first_column = dx > 0 ? left + dx : left;
    const int end_column = dx > 0 ? right : right + dx;
    const int first_row = dy > 0 ? top + dy : top;
    const int end_row = dy > 0 ? bottom : bottom + dy;
    if (end_column <= first_column || end_row <= first_row)
    {
        return;
    }
    fbpx_t* panel = (fbpx_t*)s_lcd.panel_framebuffers[0];
    const size_t row_bytes = (size_t)(end_column - first_column) * sizeof(fbpx_t);
    /* A move down starts at the bottom row, so no row is read after it was written, and memmove covers a move
     * within a row. */
    for (int step = 0; step < end_row - first_row; step++)
    {
        const int row = dy > 0 ? end_row - 1 - step : first_row + step;
        memmove(panel + (size_t)row * s_lcd.panel_width + first_column,
                panel + (size_t)(row - dy) * s_lcd.panel_width + (first_column - dx),
                row_bytes);
    }
    /* draw_bitmap with the panel's own buffer copies nothing: it writes the cache back over the window. */
    esp_lcd_panel_draw_bitmap(s_lcd.panel, first_column, first_row, end_column, end_row, s_lcd.panel_framebuffers[0]);
}

/** @brief Stamps part of the overlay snapshot back over the framebuffer. */
static void stamp_overlay(const ERRect* area)
{
    if (area->width <= 0 || area->height <= 0)
    {
        return;
    }
    const int column = area->x - s_lcd.overlay_x;
    for (int row = area->y - s_lcd.overlay_y; row < area->y - s_lcd.overlay_y + area->height; row++)
    {
        memcpy(s_lcd.framebuffer + (size_t)(s_lcd.overlay_y + row) * s_lcd.width + area->x,
               s_lcd.overlay_cache + (size_t)row * s_lcd.overlay_width + column,
               (size_t)area->width * sizeof(fbpx_t));
    }
}

/** @brief Stamps back what blits drew over the overlay, and what the last captures changed when due. */
static void stamp_overlay_due(bool overlay_due)
{
    for (int core = 0; core < STAGE_CORE_COUNT; core++)
    {
        stamp_overlay(&s_lcd.overlay_touched[core]);
    }
    clear_overlay_touched();
    if (overlay_due)
    {
        stamp_overlay(&s_lcd.overlay_fresh);
    }
}

/** @brief Counts one present of the last captures, forgetting them once every framebuffer has them. */
static void overlay_presented(void)
{
    s_lcd.overlay_presents_due--;
    if (s_lcd.overlay_presents_due <= 0)
    {
        s_lcd.overlay_fresh = (ERRect){0, 0, 0, 0};
    }
}

/** @brief Allocates PSRAM for a framebuffer, on a cache line when the PPA may write to it. */
static void* allocate_psram(size_t bytes);

#if ER_LCD_PPA_ACTIVE

/*----------------------------------------------------------------------------------------------------------------------
 - PPA (ESP32-P4)
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Transactions a PPA client can hold at once. Calls block, so a client only ever has one. */
#define PPA_PENDING_TRANSACTIONS 1

/** @brief Cores that can draw at once. */
#define PPA_CORE_COUNT configNUMBER_OF_CORES

/** @brief Self-test picture: wide enough that its middle block covers whole cache lines in every format. */
#define PPA_TEST_WIDTH 128
#define PPA_TEST_HEIGHT 48
#define PPA_TEST_BLOCK_X 64
#define PPA_TEST_BLOCK_Y 8
#define PPA_TEST_BLOCK_WIDTH 64
#define PPA_TEST_BLOCK_HEIGHT 32

/** @brief A pixel buffer as the PPA sees it. */
typedef struct
{
    void* pixels;
    int width;  /**< Pixels from one row to the next. */
    int height; /**< Rows. */
    int bytes_per_pixel;
} PpaPicture;

typedef struct
{
    /* One pair per core: render workers are core-pinned, and the driver is only safe between separate clients. */
    ppa_client_handle_t fill_clients[PPA_CORE_COUNT];
    ppa_client_handle_t copy_clients[PPA_CORE_COUNT]; /**< Scale-rotate-mirror at 1:1: a copy that converts. */
    size_t line_bytes;                                /**< Cache line size of PSRAM. */
    /* One switch per operation, cleared when its self-test fails or the driver refuses a call. */
    bool fill;
    bool copy_argb;
    bool copy_565;
    bool convert;
} ERLcdPpa;

static ERLcdPpa s_ppa;

/** @brief The PPA colour mode of a pixel size. */
static ppa_srm_color_mode_t ppa_color_mode(int bytes_per_pixel)
{
    switch (bytes_per_pixel)
    {
        case RGB565_BYTES:
            return PPA_SRM_COLOR_MODE_RGB565;
        case RGB888_BYTES:
            return PPA_SRM_COLOR_MODE_RGB888;
        default:
            return PPA_SRM_COLOR_MODE_ARGB8888;
    }
}

/** @brief A picture's size in bytes, rounded up to whole cache lines as the driver wants it. */
static uint32_t ppa_picture_bytes(const PpaPicture* picture)
{
    const size_t bytes = (size_t)picture->width * picture->height * picture->bytes_per_pixel;
    return (uint32_t)((bytes + s_ppa.line_bytes - 1U) & ~(s_ppa.line_bytes - 1U));
}

/**
 * @brief Reads a PPA call's result. A full queue only sends this call to the CPU; any other error turns the
 *        operation off.
 */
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

/** @brief Fills a block of an ARGB8888 picture with one opaque pixel. */
static esp_err_t ppa_fill_block(const PpaPicture* picture, uint32_t argb, int x, int y, int width, int height)
{
    const ppa_fill_oper_config_t config = {
        .out =
            {
                .buffer = picture->pixels,
                .buffer_size = ppa_picture_bytes(picture),
                .pic_w = (uint32_t)picture->width,
                .pic_h = (uint32_t)picture->height,
                .block_offset_x = (uint32_t)x,
                .block_offset_y = (uint32_t)y,
                .fill_cm = PPA_FILL_COLOR_MODE_ARGB8888,
            },
        .fill_block_w = (uint32_t)width,
        .fill_block_h = (uint32_t)height,
        .fill_argb_color = {.val = argb},
        .mode = PPA_TRANS_MODE_BLOCKING,
    };
    return ppa_do_fill(s_ppa.fill_clients[xPortGetCoreID()], &config);
}

/** @brief Copies a block from one picture to another, converting the format. The output is opaque. */
static esp_err_t ppa_copy_block(const PpaPicture* source,
                                int source_x,
                                int source_y,
                                const PpaPicture* destination,
                                int x,
                                int y,
                                int width,
                                int height)
{
    /* The driver drops the cache for the whole of every output row, so what the CPU drew there goes to memory first. */
    const size_t row_bytes = (size_t)destination->width * (size_t)destination->bytes_per_pixel;
    esp_cache_msync((uint8_t*)destination->pixels + (size_t)y * row_bytes,
                    (size_t)height * row_bytes,
                    ESP_CACHE_MSYNC_FLAG_DIR_C2M | ESP_CACHE_MSYNC_FLAG_UNALIGNED);
    const ppa_srm_oper_config_t config = {
        .in =
            {
                .buffer = source->pixels,
                .pic_w = (uint32_t)source->width,
                .pic_h = (uint32_t)source->height,
                .block_w = (uint32_t)width,
                .block_h = (uint32_t)height,
                .block_offset_x = (uint32_t)source_x,
                .block_offset_y = (uint32_t)source_y,
                .srm_cm = ppa_color_mode(source->bytes_per_pixel),
            },
        .out =
            {
                .buffer = destination->pixels,
                .buffer_size = ppa_picture_bytes(destination),
                .pic_w = (uint32_t)destination->width,
                .pic_h = (uint32_t)destination->height,
                .block_offset_x = (uint32_t)x,
                .block_offset_y = (uint32_t)y,
                .srm_cm = ppa_color_mode(destination->bytes_per_pixel),
            },
        .rotation_angle = PPA_SRM_ROTATION_ANGLE_0,
        .scale_x = 1.0F,
        .scale_y = 1.0F,
        .alpha_update_mode = PPA_ALPHA_FIX_VALUE,
        .alpha_fix_val = ALPHA_OPAQUE,
        .mode = PPA_TRANS_MODE_BLOCKING,
    };
    return ppa_do_scale_rotate_mirror(s_ppa.copy_clients[xPortGetCoreID()], &config);
}

/**
 * @brief Narrows a span of columns to the part the PPA can write: whole cache lines of a big enough block.
 *
 * A block that ends inside a cache line shares that line with pixels the CPU wrote. With whole lines only, the
 * block shares none; the CPU draws the columns left over.
 *
 * @param[in]  picture       The picture the PPA would write to.
 * @param[in]  x             First column.
 * @param[in]  width         Columns.
 * @param[in]  height        Rows, for the size check.
 * @param[out] middle_x      First column for the PPA.
 * @param[out] middle_width  Columns for the PPA.
 *
 * @return false when the PPA should not take any of it.
 */
static bool ppa_whole_lines(const PpaPicture* picture, int x, int width, int height, int* middle_x, int* middle_width)
{
    const int line_bytes = (int)s_ppa.line_bytes;
    const int row_bytes = picture->width * picture->bytes_per_pixel;
    /* Every row has to start on a cache line. */
    if (width * height < ER_BACKEND_PPA_MIN_PIXELS || ((uintptr_t)picture->pixels % (uintptr_t)line_bytes) != 0U
        || (row_bytes % line_bytes) != 0)
    {
        return false;
    }
    /* Pixels until a pixel starts on a cache line again: the line size over what it shares with the pixel size. */
    int shared = line_bytes;
    int remainder = picture->bytes_per_pixel;
    while (remainder != 0)
    {
        const int next = shared % remainder;
        shared = remainder;
        remainder = next;
    }
    const int step = line_bytes / shared;
    const int start = ((x + step - 1) / step) * step;
    const int end = ((x + width) / step) * step;
    if (end <= start || (end - start) * height < ER_BACKEND_PPA_MIN_PIXELS)
    {
        return false;
    }
    *middle_x = start;
    *middle_width = end - start;
    return true;
}

/** @brief The canonical framebuffer as a PPA picture. */
static PpaPicture ppa_canonical_picture(void)
{
    const PpaPicture picture = {s_lcd.framebuffer, s_lcd.width, s_lcd.height, (int)sizeof(fbpx_t)};
    return picture;
}

/** @brief A deterministic opaque test pixel. */
static uint32_t ppa_test_pixel(int index)
{
    return ARGB_OPAQUE_ALPHA | (((uint32_t)index * 2654435761U) >> 8);
}

/** @brief Reports whether a test picture equals the expected one inside the test block and is untouched outside it. */
static bool ppa_test_matches(const uint8_t* actual, const uint8_t* expected, const uint8_t* before, int bytes_per_pixel)
{
    for (int row = 0; row < PPA_TEST_HEIGHT; row++)
    {
        for (int column = 0; column < PPA_TEST_WIDTH; column++)
        {
            const bool inside = row >= PPA_TEST_BLOCK_Y && row < PPA_TEST_BLOCK_Y + PPA_TEST_BLOCK_HEIGHT
                                && column >= PPA_TEST_BLOCK_X && column < PPA_TEST_BLOCK_X + PPA_TEST_BLOCK_WIDTH;
            const size_t offset = ((size_t)row * PPA_TEST_WIDTH + column) * (size_t)bytes_per_pixel;
            if (memcmp(actual + offset, (inside ? expected : before) + offset, (size_t)bytes_per_pixel) != 0)
            {
                return false;
            }
        }
    }
    return true;
}

/**
 * @brief Runs each PPA operation on a small picture and turns off any whose pixels differ from the CPU's.
 *
 * The CPU draws the columns beside every PPA block, so the two have to agree exactly or a seam would show.
 */
static void ppa_selftest(void)
{
    const int pixel_count = PPA_TEST_WIDTH * PPA_TEST_HEIGHT;
    const int panel_bytes = s_lcd.panel_bytes_per_pixel;
    uint32_t* source_argb = (uint32_t*)allocate_psram((size_t)pixel_count * sizeof(uint32_t));
    uint16_t* source_565 = (uint16_t*)allocate_psram((size_t)pixel_count * sizeof(uint16_t));
    uint32_t* actual = (uint32_t*)allocate_psram((size_t)pixel_count * sizeof(uint32_t));
    uint32_t* expected = (uint32_t*)allocate_psram((size_t)pixel_count * sizeof(uint32_t));
    uint32_t* before = (uint32_t*)allocate_psram((size_t)pixel_count * sizeof(uint32_t));
    if (!source_argb || !source_565 || !actual || !expected || !before)
    {
        ESP_LOGW(TAG, "PPA self-test could not allocate; the CPU draws everything");
        s_ppa.fill = s_ppa.copy_argb = s_ppa.copy_565 = s_ppa.convert = false;
    }
    else
    {
        for (int index = 0; index < pixel_count; index++)
        {
            source_argb[index] = ppa_test_pixel(index);
            source_565[index] = fb_to_565_px(ppa_test_pixel(index + pixel_count));
        }
        const PpaPicture argb_picture = {source_argb, PPA_TEST_WIDTH, PPA_TEST_HEIGHT, (int)sizeof(uint32_t)};
        const PpaPicture rgb565_picture = {source_565, PPA_TEST_WIDTH, PPA_TEST_HEIGHT, RGB565_BYTES};
        const PpaPicture actual_argb = {actual, PPA_TEST_WIDTH, PPA_TEST_HEIGHT, (int)sizeof(uint32_t)};
        const PpaPicture actual_panel = {actual, PPA_TEST_WIDTH, PPA_TEST_HEIGHT, panel_bytes};
        const size_t argb_bytes = (size_t)pixel_count * sizeof(uint32_t);

        /* Fill. */
        const uint32_t fill_pixel = 0xFF3366C9U;
        memset(before, 0x5A, argb_bytes);
        memcpy(actual, before, argb_bytes);
        for (int index = 0; index < pixel_count; index++)
        {
            expected[index] = fill_pixel;
        }
        s_ppa.fill =
            ppa_fill_block(&actual_argb,
                           fill_pixel,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           PPA_TEST_BLOCK_WIDTH,
                           PPA_TEST_BLOCK_HEIGHT)
                == ESP_OK
            && ppa_test_matches(
                (const uint8_t*)actual, (const uint8_t*)expected, (const uint8_t*)before, (int)sizeof(uint32_t));

        /* Opaque ARGB8888 copy. */
        memcpy(actual, before, argb_bytes);
        s_ppa.copy_argb =
            ppa_copy_block(&argb_picture,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           &actual_argb,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           PPA_TEST_BLOCK_WIDTH,
                           PPA_TEST_BLOCK_HEIGHT)
                == ESP_OK
            && ppa_test_matches(
                (const uint8_t*)actual, (const uint8_t*)source_argb, (const uint8_t*)before, (int)sizeof(uint32_t));

        /* RGB565 copy. */
        memcpy(actual, before, argb_bytes);
        for (int index = 0; index < pixel_count; index++)
        {
            expected[index] = fb_from_565_px(source_565[index]);
        }
        s_ppa.copy_565 =
            ppa_copy_block(&rgb565_picture,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           &actual_argb,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           PPA_TEST_BLOCK_WIDTH,
                           PPA_TEST_BLOCK_HEIGHT)
                == ESP_OK
            && ppa_test_matches(
                (const uint8_t*)actual, (const uint8_t*)expected, (const uint8_t*)before, (int)sizeof(uint32_t));

        /* Present's conversion to the panel's format. */
        memcpy(actual, before, argb_bytes);
        for (int row = 0; row < PPA_TEST_HEIGHT; row++)
        {
            fb_to_panel_row((uint8_t*)expected + (size_t)row * PPA_TEST_WIDTH * (size_t)panel_bytes,
                            source_argb + (size_t)row * PPA_TEST_WIDTH,
                            PPA_TEST_WIDTH,
                            panel_bytes);
        }
        s_ppa.convert =
            ppa_copy_block(&argb_picture,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           &actual_panel,
                           PPA_TEST_BLOCK_X,
                           PPA_TEST_BLOCK_Y,
                           PPA_TEST_BLOCK_WIDTH,
                           PPA_TEST_BLOCK_HEIGHT)
                == ESP_OK
            && ppa_test_matches((const uint8_t*)actual, (const uint8_t*)expected, (const uint8_t*)before, panel_bytes);
    }
    heap_caps_free(source_argb);
    heap_caps_free(source_565);
    heap_caps_free(actual);
    heap_caps_free(expected);
    heap_caps_free(before);
    ESP_LOGI(TAG,
             "PPA self-test: fill %s, ARGB8888 copy %s, RGB565 copy %s, present conversion %s",
             s_ppa.fill ? "on" : "OFF",
             s_ppa.copy_argb ? "on" : "OFF",
             s_ppa.copy_565 ? "on" : "OFF",
             s_ppa.convert ? "on" : "OFF");
}

/** @brief Registers the PPA clients. On failure every operation stays with the CPU. */
static void ppa_start(void)
{
    memset(&s_ppa, 0, sizeof(s_ppa));
    if (esp_cache_get_alignment(MALLOC_CAP_SPIRAM | MALLOC_CAP_DMA, &s_ppa.line_bytes) != ESP_OK
        || s_ppa.line_bytes < sizeof(uint32_t))
    {
        s_ppa.line_bytes = sizeof(uint32_t);
    }
    const ppa_client_config_t fill_config = {
        .oper_type = PPA_OPERATION_FILL,
        .max_pending_trans_num = PPA_PENDING_TRANSACTIONS,
    };
    const ppa_client_config_t copy_config = {
        .oper_type = PPA_OPERATION_SRM,
        .max_pending_trans_num = PPA_PENDING_TRANSACTIONS,
    };
    for (int core = 0; core < PPA_CORE_COUNT; core++)
    {
        if (ppa_register_client(&fill_config, &s_ppa.fill_clients[core]) != ESP_OK
            || ppa_register_client(&copy_config, &s_ppa.copy_clients[core]) != ESP_OK)
        {
            ESP_LOGW(TAG, "PPA unavailable; the CPU draws everything");
            return;
        }
    }
    s_ppa.fill = s_ppa.copy_argb = s_ppa.copy_565 = s_ppa.convert = true;
}

#endif /* ER_LCD_PPA_ACTIVE */

static void* allocate_psram(size_t bytes)
{
#if ER_LCD_PPA_ACTIVE
    const size_t line_bytes = s_ppa.line_bytes;
    return heap_caps_aligned_alloc(line_bytes, (bytes + line_bytes - 1U) & ~(line_bytes - 1U), MALLOC_CAP_SPIRAM);
#else
    return heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM);
#endif
}

#if !ER_BACKEND_FB_RGB565

/** @brief Converts columns of the canonical framebuffer into a logical-shape buffer in the panel's format, on the CPU.
 */
static void convert_columns(uint8_t* destination, int x, int y, int width, int height)
{
    if (width <= 0)
    {
        return;
    }
    const size_t pixel_bytes = (size_t)s_lcd.panel_bytes_per_pixel;
    for (int row = y; row < y + height; row++)
    {
        const size_t offset = (size_t)row * s_lcd.width + x;
        fb_to_panel_row(destination + offset * pixel_bytes, s_lcd.framebuffer + offset, width, (int)pixel_bytes);
    }
}

/** @brief Converts a region of the canonical framebuffer into a logical-shape buffer in the panel's format. */
static void convert_region(uint8_t* destination, const ERRect* region)
{
#if ER_LCD_PPA_ACTIVE
    const PpaPicture target = {destination, s_lcd.width, s_lcd.height, s_lcd.panel_bytes_per_pixel};
    const PpaPicture canonical = ppa_canonical_picture();
    int middle_x = 0;
    int middle_width = 0;
    if (s_ppa.convert && ppa_whole_lines(&target, region->x, region->width, region->height, &middle_x, &middle_width)
        && ppa_succeeded(
            ppa_copy_block(&canonical, middle_x, region->y, &target, middle_x, region->y, middle_width, region->height),
            &s_ppa.convert))
    {
        convert_columns(destination, region->x, region->y, middle_x - region->x, region->height);
        convert_columns(destination,
                        middle_x + middle_width,
                        region->y,
                        region->x + region->width - (middle_x + middle_width),
                        region->height);
        return;
    }
#endif
    convert_columns(destination, region->x, region->y, region->width, region->height);
}

#endif /* !ER_BACKEND_FB_RGB565 */

/**
 * @brief Copies what a panel framebuffer missed from the one flipped last (copy path, page flips).
 *
 * @param[in]     target  The panel framebuffer about to be presented into.
 * @param[in,out] bounds  Grown to cover what was copied, panel coordinates.
 */
static void catch_up(int target, ERRect* bounds)
{
    const ERRect missed = s_lcd.stale[target];
    if (missed.width <= 0 || missed.height <= 0)
    {
        return;
    }
    const int previous = (target + s_lcd.panel_framebuffer_count - 1) % s_lcd.panel_framebuffer_count;
    const uint8_t* source_buffer = s_lcd.panel_framebuffers[previous];
    uint8_t* destination_buffer = s_lcd.panel_framebuffers[target];
    const size_t pixel_bytes = (size_t)s_lcd.panel_bytes_per_pixel;
    const size_t row_bytes = (size_t)missed.width * pixel_bytes;
    for (int row = missed.y; row < missed.y + missed.height; row++)
    {
        const size_t offset = ((size_t)row * s_lcd.panel_width + missed.x) * pixel_bytes;
        memcpy(destination_buffer + offset, source_buffer + offset, row_bytes);
    }
    union_rect(bounds, &missed);
}

/**
 * @brief Copies a logical region of the canonical framebuffer into a panel framebuffer, turned.
 *
 * @param[out]    destination  The panel framebuffer.
 * @param[in]     region       The region, logical.
 * @param[in,out] bounds       Grown to cover the region's panel rect.
 */
static void present_region(uint8_t* destination, const ERRect* region, ERRect* bounds)
{
    const int pixel_bytes = s_lcd.panel_bytes_per_pixel;
    ERRect panel_rect = *region;
    er_display_rect_to_panel(&panel_rect);
#if ER_BACKEND_FB_RGB565
    const uint8_t* source = (const uint8_t*)s_lcd.framebuffer;
#else
    if (!s_lcd.rotated)
    {
        /* Logical and panel coordinates agree: convert straight into the panel framebuffer. */
        convert_region(destination, region);
        union_rect(bounds, &panel_rect);
        return;
    }
    convert_region(s_lcd.shadow, region);
    const uint8_t* source = s_lcd.shadow;
#endif
    er_rotate_copy(
        source, s_lcd.width * pixel_bytes, destination, s_lcd.panel_width * pixel_bytes, pixel_bytes, &panel_rect);
    union_rect(bounds, &panel_rect);
}

/**
 * @brief Composites one premultiplied ARGB8888 source pixel over an opaque dst pixel (8-bit precision).
 *
 * out_rgb = src_rgb + dst_rgb * (255 - src_a) / 255   (premultiplied "over"; dst alpha is implicitly 1)
 *
 * @param[in] destination  Existing pixel unpacked to opaque ARGB8888 (0xFFRRGGBB).
 * @param[in] source_pixel   Premultiplied source pixel (0xAARRGGBB, RGB already scaled by alpha).
 *
 * @return The composited opaque pixel (0xFFRRGGBB), ready to pack via fb_store.
 */
/**
 * @brief Fast source-over of a premultiplied ARGB8888 pixel onto an opaque canonical pixel.
 *
 * Paired-channel arithmetic: R+B blend in one 32-bit multiply, G in another — 2 multiplies
 * per pixel instead of ~6, at the cost of ≤1 LSB darkening (inverse_alpha = 255 - source_alpha with >>8), which is
 * below the RGB565 quantization step. This is the per-pixel core of the composited-strip →
 * framebuffer emit, the hottest loop on PSRAM-framebuffer boards.
 */
static inline fbpx_t over_premul_fast(fbpx_t destination, uint32_t source_pixel)
{
    const uint32_t source_alpha = source_pixel >> 24;
    if (source_alpha == ALPHA_OPAQUE)
    {
        return fb_store(source_pixel);
    }
    if (source_alpha == 0U)
    {
        return destination;
    }
    const uint32_t inverse_alpha = CHANNEL_MAX - source_alpha;
    const uint32_t destination_argb = fb_load(destination);
    const uint32_t out_red_blue =
        ((source_pixel & 0x00FF00FFU) + (((destination_argb & 0x00FF00FFU) * inverse_alpha >> 8) & 0x00FF00FFU))
        & 0x00FF00FFU;
    const uint32_t out_green =
        ((source_pixel & 0x0000FF00U) + (((destination_argb & 0x0000FF00U) * inverse_alpha >> 8) & 0x0000FF00U))
        & 0x0000FF00U;
    return fb_store(ARGB_OPAQUE_ALPHA | out_red_blue | out_green);
}

/** @brief Scales a premultiplied ARGB8888 pixel (all four channels) by alpha/255, paired. */
static inline uint32_t scale_premul_fast(uint32_t source_pixel, uint32_t alpha)
{
    /* a1 in [0,256]: 255→256 keeps full-opacity lossless. */
    const uint32_t scaled_alpha = alpha + (alpha >> 7);
    const uint32_t alpha_green = ((source_pixel >> 8) & 0x00FF00FFU) * scaled_alpha; /* A and G lanes */
    const uint32_t red_blue = (source_pixel & 0x00FF00FFU) * scaled_alpha;           /* R and B lanes */
    return ((alpha_green & 0xFF00FF00U)) | ((red_blue >> 8) & 0x00FF00FFU);
}

static inline uint32_t over_premul(uint32_t destination, uint32_t source_pixel)
{
    const uint32_t source_alpha = source_pixel >> 24;
    if (source_alpha == ALPHA_OPAQUE)
    {
        return ARGB_OPAQUE_ALPHA | (source_pixel & 0x00FFFFFFU);
    }
    if (source_alpha == 0U)
    {
        return destination;
    }
    const uint32_t inverse_alpha = CHANNEL_MAX - source_alpha;
    const uint32_t destination_red = (destination >> 16) & 0xFFU;
    const uint32_t destination_green = (destination >> 8) & 0xFFU;
    const uint32_t destination_blue = destination & 0xFFU;
    const uint32_t source_red = (source_pixel >> 16) & 0xFFU;
    const uint32_t source_green = (source_pixel >> 8) & 0xFFU;
    const uint32_t source_blue = source_pixel & 0xFFU;
    const uint32_t red = source_red + (destination_red * inverse_alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t green = source_green + (destination_green * inverse_alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t blue = source_blue + (destination_blue * inverse_alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    return ARGB_OPAQUE_ALPHA | (red << 16) | (green << 8) | blue;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Backend callbacks
 ---------------------------------------------------------------------------------------------------------------------*/

/* Row staging buffer (internal DRAM): the canonical framebuffer lives in PSRAM, where per-pixel
 * read-modify-write stalls ~90 cycles/px. Blends copy the destination row in with a burst memcpy,
 * blend against internal memory, and burst the result back — several times faster than in-place.
 * 16-byte aligned so the PIE SIMD routines can run on it directly. */
#define ER_ROW_STAGE_MAX 1024
/* One staging slot per CPU core: render workers are core-pinned, so indexing by the core id gives
 * every concurrent blit its own buffers with no locking (slot 0 doubles as the single-core slot). */
__attribute__((aligned(STAGE_ALIGNMENT))) static fbpx_t s_row_stage_pool[STAGE_CORE_COUNT][ER_ROW_STAGE_MAX];

/** @brief This core's row staging buffer. */
static inline fbpx_t* row_stage(void)
{
    return s_row_stage_pool[xPortGetCoreID()];
}
#if ER_LCD_PIE_ACTIVE
/* Aligned source staging for the SIMD path when a source row is not 16-byte aligned. */
__attribute__((aligned(STAGE_ALIGNMENT))) static uint32_t s_pie_source_pool[STAGE_CORE_COUNT][ER_ROW_STAGE_MAX];

/** @brief This core's SIMD source staging buffer. */
static inline uint32_t* pie_src_stage(void)
{
    return s_pie_source_pool[xPortGetCoreID()];
}
static bool s_pie = false; /* PIE routines enabled (self-test passed at init) */
#endif

/** @brief Sets columns of the framebuffer to one opaque pixel, on the CPU. */
static void fill_columns(fbpx_t pixel, int x, int y, int width, int height)
{
    if (width <= 0)
    {
        return;
    }
    for (int row = 0; row < height; row++)
    {
        fbpx_t* destination_row = s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + x;
        for (int column = 0; column < width; column++)
        {
            destination_row[column] = pixel;
        }
    }
}

/** @brief Sets an (already-clipped) rect of the framebuffer to one opaque pixel. */
static void fill_opaque(fbpx_t pixel, int x, int y, int width, int height)
{
#if ER_LCD_PPA_ACTIVE
    const PpaPicture canonical = ppa_canonical_picture();
    int middle_x = 0;
    int middle_width = 0;
    if (s_ppa.fill && ppa_whole_lines(&canonical, x, width, height, &middle_x, &middle_width)
        && ppa_succeeded(ppa_fill_block(&canonical, pixel, middle_x, y, middle_width, height), &s_ppa.fill))
    {
        fill_columns(pixel, x, y, middle_x - x, height);
        fill_columns(pixel, middle_x + middle_width, y, x + width - (middle_x + middle_width), height);
        return;
    }
#endif
    fill_columns(pixel, x, y, width, height);
}

/** @brief Fills a rect with a straight-alpha ARGB8888 color, composited over the framebuffer. */
static void fill_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    flip_gate();
    if (!clip_rect(&x, &y, &width, &height))
    {
        return;
    }
    /* Premultiply the straight-alpha fill color, then composite like copy/blend. */
    const uint32_t alpha = argb >> 24;
    const uint32_t premultiplied_red = (((argb >> 16) & 0xFFU) * alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t premultiplied_green = (((argb >> 8) & 0xFFU) * alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t premultiplied_blue = ((argb & 0xFFU) * alpha + CHANNEL_ROUND) / CHANNEL_MAX;
    const uint32_t source_pixel =
        (alpha << 24) | (premultiplied_red << 16) | (premultiplied_green << 8) | premultiplied_blue;
    const fbpx_t opaque_pixel = fb_store(ARGB_OPAQUE_ALPHA | (argb & 0x00FFFFFFU));

    if (alpha == ALPHA_OPAQUE)
    {
        fill_opaque(opaque_pixel, x, y, width, height);
        mark_dirty(x, y, width, height);
        return;
    }
    for (int row = 0; row < height; row++)
    {
        fbpx_t* destination_row = s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + x;
        /* Translucent fill: stage the row internally (see blend_cb). */
        fbpx_t* stage = (width <= ER_ROW_STAGE_MAX) ? row_stage() : destination_row;
        if (stage != destination_row)
            memcpy(stage, destination_row, (size_t)width * sizeof(fbpx_t));
        int first_scalar_column = 0;
#if ER_LCD_PIE_ACTIVE
        if (alpha != 0U && s_pie && stage == row_stage() && width >= ER_PIE_LANES)
        {
            const int group_count = width / ER_PIE_LANES;
            er_pie_fill_row_565(stage, source_pixel, group_count);

            for (int column = group_count * ER_PIE_LANES; column < width; column++)
            {
                stage[column] =
                    er_pie_blend_pixel_565(stage[column], source_pixel, ER_PIE_ALPHA_OPAQUE, ER_PIE_FILL_MATH, column);
            }
            first_scalar_column = width;
        }
#endif
        for (int column = first_scalar_column; column < width; column++)
        {
            stage[column] = over_premul_fast(stage[column], source_pixel);
        }
        if (stage != destination_row)
            memcpy(destination_row, stage, (size_t)width * sizeof(fbpx_t));
    }
    mark_dirty(x, y, width, height);
}

/** @brief Copies a premultiplied ARGB8888 buffer into the framebuffer (premultiplied over). */
static void copy_cb(const void* source, int source_stride_bytes, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    flip_gate();
    const int original_x = x, original_y = y;
    if (!clip_rect(&x, &y, &width, &height))
    {
        return;
    }
    const int skip_x = x - original_x;
    const int skip_y = y - original_y;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row =
            (const uint32_t*)((const uint8_t*)source + (size_t)(skip_y + row) * source_stride_bytes) + skip_x;
        fbpx_t* destination_row = s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + x;
        for (int column = 0; column < width; column++)
        {
            const uint32_t source_pixel = source_row[column];
            const uint32_t source_alpha = source_pixel >> 24;
            if (source_alpha == ALPHA_OPAQUE)
            {
                destination_row[column] = fb_store(source_pixel);
            }
            else if (source_alpha != 0U)
            {
                destination_row[column] = over_premul_fast(destination_row[column], source_pixel);
            }
        }
    }
    mark_dirty(x, y, width, height);
}

/**
 * @brief Copies columns of an opaque source into the framebuffer, on the CPU.
 *
 * @param[in] source               The source buffer.
 * @param[in] source_stride_bytes  Bytes from one source row to the next.
 * @param[in] format               The source's pixel format.
 * @param[in] skip_x               Source column of the first pixel.
 * @param[in] skip_y               Source row of the first pixel.
 * @param[in] x                    Framebuffer column of the first pixel.
 * @param[in] y                    Framebuffer row of the first pixel.
 * @param[in] width                Columns; none when 0 or less.
 * @param[in] height               Rows.
 */
static void copy_fmt_columns(const void* source,
                             int source_stride_bytes,
                             ERImageFormat format,
                             int skip_x,
                             int skip_y,
                             int x,
                             int y,
                             int width,
                             int height)
{
    if (width <= 0)
    {
        return;
    }
    if (format == ER_IMAGE_RGB565)
    {
        for (int row = 0; row < height; row++)
        {
            const uint16_t* source_row =
                (const uint16_t*)((const uint8_t*)source + (size_t)(skip_y + row) * source_stride_bytes) + skip_x;
            fbpx_t* destination_row = s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + x;
#if ER_BACKEND_FB_RGB565
            memcpy(destination_row, source_row, (size_t)width * sizeof(fbpx_t));
#else
            for (int column = 0; column < width; column++)
            {
                destination_row[column] = fb_from_565_px(source_row[column]);
            }
#endif
        }
        return;
    }
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row =
            (const uint32_t*)((const uint8_t*)source + (size_t)(skip_y + row) * source_stride_bytes) + skip_x;
        fbpx_t* destination_row = s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + x;
        for (int column = 0; column < width; column++)
        {
            destination_row[column] = fb_store(source_row[column]); /* opaque contract: no alpha inspection */
        }
    }
}

/** @brief Copies a KNOWN-FULLY-OPAQUE source in its native format into the framebuffer (replace).
 *
 *  The engine only routes buffers its registration-time opacity scan proved opaque (RGB565 is
 *  opaque by construction), so there is no per-pixel alpha branch and no destination read. On the
 *  RGB565 canonical framebuffer a 565 source row is a straight burst memcpy — the whole point of
 *  the 16-bit bake: a full-screen background repaint is h row copies, not ~1M CPU conversions. */
static void copy_fmt_cb(
    const void* source, int source_stride_bytes, ERImageFormat format, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    flip_gate();
    const int original_x = x, original_y = y;
    if (!clip_rect(&x, &y, &width, &height))
    {
        return;
    }
    const int skip_x = x - original_x;
    const int skip_y = y - original_y;
#if ER_LCD_PPA_ACTIVE
    /* The PPA reads RAM only, and a source row has to be a whole number of pixels. */
    const int source_bytes = format == ER_IMAGE_RGB565 ? RGB565_BYTES : (int)sizeof(uint32_t);
    bool* const operation_enabled = format == ER_IMAGE_RGB565 ? &s_ppa.copy_565 : &s_ppa.copy_argb;
    const PpaPicture canonical = ppa_canonical_picture();
    const PpaPicture picture = {(void*)source, source_stride_bytes / source_bytes, skip_y + height, source_bytes};
    int middle_x = 0;
    int middle_width = 0;
    if (*operation_enabled && source_stride_bytes > 0 && (source_stride_bytes % source_bytes) == 0
        && (esp_ptr_internal(source) || esp_ptr_external_ram(source))
        && ppa_whole_lines(&canonical, x, width, height, &middle_x, &middle_width)
        && ppa_succeeded(
            ppa_copy_block(&picture, skip_x + middle_x - x, skip_y, &canonical, middle_x, y, middle_width, height),
            operation_enabled))
    {
        const int right_x = middle_x + middle_width;
        copy_fmt_columns(source, source_stride_bytes, format, skip_x, skip_y, x, y, middle_x - x, height);
        copy_fmt_columns(
            source, source_stride_bytes, format, skip_x + right_x - x, skip_y, right_x, y, x + width - right_x, height);
        mark_dirty(x, y, width, height);
        return;
    }
#endif
    copy_fmt_columns(source, source_stride_bytes, format, skip_x, skip_y, x, y, width, height);
    mark_dirty(x, y, width, height);
}

/** @brief Blends a premultiplied ARGB8888 buffer over the framebuffer at a global alpha. */
static void
blend_cb(const void* source, int source_stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    flip_gate();
    if (alpha == 0U)
    {
        return;
    }
    const int original_x = x, original_y = y;
    if (!clip_rect(&x, &y, &width, &height))
    {
        return;
    }
    const int skip_x = x - original_x;
    const int skip_y = y - original_y;
    const uint32_t global_alpha = alpha;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row =
            (const uint32_t*)((const uint8_t*)source + (size_t)(skip_y + row) * source_stride_bytes) + skip_x;
        fbpx_t* destination_row = s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + x;
        /* Stage the destination row in internal DRAM: one burst in, blend internally, one
         * burst out — instead of a ~90-cycle PSRAM read-modify-write per pixel. */
        fbpx_t* stage = (width <= ER_ROW_STAGE_MAX) ? row_stage() : destination_row;
        if (stage != destination_row)
            memcpy(stage, destination_row, (size_t)width * sizeof(fbpx_t));
        int first_scalar_column = 0;
#if ER_LCD_PIE_ACTIVE
        /* SIMD path: 8 px per iteration on the aligned stage row, plus a matching scalar mop-up
         * for the tail. A misaligned source row is burst-copied to the aligned staging first. */
        if (s_pie && stage == row_stage() && width >= ER_PIE_LANES)
        {
            const uint32_t* simd_source = source_row;
            if (((uintptr_t)source_row & (STAGE_ALIGNMENT - 1U)) != 0U)
            {
                memcpy(pie_src_stage(), source_row, (size_t)width * sizeof(uint32_t));
                simd_source = pie_src_stage();
            }
            const int group_count = width / ER_PIE_LANES;
            /* Dither phase = (x + y) parity of the row's first pixel, so the checkerboard is
             * anchored to screen coordinates (spatially stable across frames and regions). A strip's
             * pixels sit at its origin on the screen. */
            const int strip_origin = s_lcd.banded ? s_lcd.strip.x + s_lcd.strip.y : 0;
            const int dither_phase = ER_BACKEND_DITHER ? ((strip_origin + x + y + row) & 1) : ER_PIE_DITHER_UNIFORM;
            er_pie_blend_row_565(stage, simd_source, group_count, (uint8_t)global_alpha, dither_phase);

            for (int column = group_count * ER_PIE_LANES; column < width; column++)
            {
                stage[column] = er_pie_blend_pixel_565(
                    stage[column], simd_source[column], (uint8_t)global_alpha, dither_phase, column);
            }
            first_scalar_column = width;
        }
#endif
        if (global_alpha == ALPHA_OPAQUE)
        {
            /* Full-alpha path — the common case for composited strips, where most pixels are
             * fully opaque: no global-alpha scaling, opaque pixels skip the dst load. */
            for (int column = first_scalar_column; column < width; column++)
            {
                const uint32_t source_pixel = source_row[column];
                const uint32_t source_alpha = source_pixel >> 24;
                if (source_alpha == ALPHA_OPAQUE)
                {
                    stage[column] = fb_store(source_pixel);
                }
                else if (source_alpha != 0U)
                {
                    stage[column] = over_premul_fast(stage[column], source_pixel);
                }
            }
        }
        else
        {
            for (int column = first_scalar_column; column < width; column++)
            {
                /* Scale the premultiplied source by the global alpha (paired lanes), then over. */
                const uint32_t source_pixel = source_row[column];
                if (source_pixel == 0U)
                    continue;
                stage[column] = over_premul_fast(stage[column], scale_premul_fast(source_pixel, global_alpha));
            }
        }
        if (stage != destination_row)
            memcpy(destination_row, stage, (size_t)width * sizeof(fbpx_t));
    }
    mark_dirty(x, y, width, height);
}

bool er_esp32_lcd_pie_enabled(void)
{
#if ER_LCD_PIE_ACTIVE
    return s_pie;
#else
    return false;
#endif
}

bool er_esp32_lcd_ppa_enabled(void)
{
#if ER_LCD_PPA_ACTIVE
    return s_ppa.fill || s_ppa.copy_argb || s_ppa.copy_565 || s_ppa.convert;
#else
    return false;
#endif
}

/**
 * @brief Banded mode: starts a strip. The engine draws every pixel of it, so the band is not cleared.
 *
 * A strip is as wide as the damage it belongs to, and the blits that follow are local to it in both axes, so
 * the band is a `width x height` surface: the composite width becomes the strip's until it is flushed.
 */
static void band_begin_cb(int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    s_lcd.strip = (ERRect){x, y, width, height};
    s_lcd.width = width;
}

/** @brief Banded mode: copies the finished strip into the panel's framebuffer, which is on screen. */
static void band_flush_cb(void* ctx)
{
    (void)ctx;
    const ERRect strip = s_lcd.strip;
    if (strip.width <= 0 || strip.height <= 0)
    {
        return;
    }
    fbpx_t* panel = (fbpx_t*)s_lcd.panel_framebuffers[0];
    s_lcd.width = s_lcd.panel_width;
    for (int row = 0; row < strip.height; row++)
    {
        memcpy(panel + (size_t)(strip.y + row) * s_lcd.panel_width + strip.x,
               s_lcd.framebuffer + (size_t)row * strip.width,
               (size_t)strip.width * sizeof(fbpx_t));
    }
    /* draw_bitmap with the panel's own buffer copies nothing: it writes the cache back over the window. */
    esp_lcd_panel_draw_bitmap(
        s_lcd.panel, strip.x, strip.y, strip.x + strip.width, strip.y + strip.height, s_lcd.panel_framebuffers[0]);
}

/** @brief Pushes the painted (dirty) region to the panel, re-compositing the overlay. */
void er_esp32_lcd_present(void)
{
    ERRect damage;
    const bool has_damage = take_dirty(&damage);
    if (s_lcd.banded)
    {
        return; /* each strip went to the panel as it was finished */
    }

    if (s_lcd.direct)
    {
        /* Direct mode: the engine composited straight into the back panel framebuffer, after its
         * multi-buffer damage replay brought this buffer up to date (copied by buffer_sync, or
         * redrawn). The dirty box plus the synced box therefore cover every pixel written since this
         * buffer was last flipped: the cache-writeback window draw_bitmap needs. Rotation is 0, so
         * logical and panel coordinates agree. */
        const bool overlay_due = s_lcd.overlay_active && s_lcd.overlay_presents_due > 0;
        if (!has_damage && !overlay_due)
        {
            return; /* nothing changed: no flip, and the engine's buffer ring must not advance */
        }
        ERRect flush = has_damage ? damage : (ERRect){0, 0, 0, 0};
        union_rect(&flush, &s_lcd.synced);
        s_lcd.synced = (ERRect){0, 0, 0, 0};
        if (overlay_due || overlay_touched_pending())
        {
            flip_gate(); /* the stamp writes the back buffer too */
            stamp_overlay_due(overlay_due);
        }
        if (overlay_due)
        {
            union_rect(&flush, &s_lcd.overlay_fresh);
            overlay_presented();
        }

        /* Flip: draw_bitmap with a panel-owned buffer writes back the cache over the given window
         * and switches the scan-out buffer at the next frame boundary. The next frame's first
         * write into the new back buffer gates on flip_gate(). */
        flip_back(flush.x, flush.y, flush.x + flush.width, flush.y + flush.height);
        s_lcd.framebuffer = (fbpx_t*)s_lcd.panel_framebuffers[s_lcd.back];
        er_display_present(); /* the next commit targets the new back buffer's damage debt */
        return;
    }

    const bool page_flips = s_lcd.panel_framebuffer_count > 1;
    /* With page flips, the first present to each framebuffer draws the whole screen so every one starts valid. */
    const bool full_frame = page_flips && s_lcd.present_count < s_lcd.panel_framebuffer_count;

    ERRect region = {0, 0, 0, 0};
    if (full_frame)
    {
        region = (ERRect){0, 0, s_lcd.width, s_lcd.height};
        s_lcd.present_count++;
    }
    else if (has_damage)
    {
        region = damage;
    }

    const bool has_region = region.width > 0 && region.height > 0;
    const bool overlay_due = s_lcd.overlay_active && s_lcd.overlay_presents_due > 0;
    if (!has_region && !overlay_due)
    {
        return;
    }

    const int target = page_flips ? s_lcd.back : 0;
    uint8_t* destination = s_lcd.panel_framebuffers[target];
    ERRect bounds = {0, 0, 0, 0}; /* panel coordinates: the cache-writeback window */
    ERRect fresh = {0, 0, 0, 0};  /* panel coordinates: what this present turns in from the canonical framebuffer */
    /* Where the app drew over the overlay, put it back before the region goes out. */
    stamp_overlay_due(false);
    if (page_flips)
    {
        flip_gate(); /* the back framebuffer may still be on screen */
        if (!full_frame)
        {
            catch_up(target, &bounds);
        }
        s_lcd.stale[target] = (ERRect){0, 0, 0, 0};
    }
    if (has_region)
    {
        present_region(destination, &region, &fresh);
    }
    /* A fresh capture goes out as its own tight region, not unioned into the app's, so a small corner
     * overlay never enlarges the app copy. */
    if (overlay_due)
    {
        present_region(destination, &s_lcd.overlay_fresh, &fresh);
        overlay_presented();
    }
    union_rect(&bounds, &fresh);
    if (!page_flips)
    {
        esp_lcd_panel_draw_bitmap(
            s_lcd.panel, bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height, destination);
        return;
    }

    /* The other framebuffers miss what this one just got. */
    for (int index = 0; index < s_lcd.panel_framebuffer_count; index++)
    {
        if (index != target)
        {
            union_rect(&s_lcd.stale[index], &fresh);
        }
    }
    /* draw_bitmap with a panel-owned buffer copies nothing: it writes the cache back over the window
     * and switches the scan-out buffer at the next frame boundary. */
    flip_back(bounds.x, bounds.y, bounds.x + bounds.width, bounds.y + bounds.height);
}

/** @brief Puts the dirty box back as it was before the overlay was drawn (see er_esp32_lcd_overlay_begin). */
static void restore_dirty_box(void)
{
    memcpy(s_lcd.dirty, s_lcd.saved_dirty, sizeof(s_lcd.dirty));
}

/** @brief Drops the overlay: the engine paints its rect again. */
static void overlay_drop(void)
{
    s_lcd.overlay_active = false;
    s_lcd.overlay_presents_due = 0;
    s_lcd.overlay_fresh = (ERRect){0, 0, 0, 0};
    clear_overlay_touched();
    er_set_reserved_rect(0, 0, 0, 0);
}

bool er_esp32_lcd_overlay_begin(void)
{
    memcpy(s_lcd.saved_dirty, s_lcd.dirty, sizeof(s_lcd.saved_dirty));
    if (s_lcd.banded || !s_lcd.overlay_active)
    {
        return false;
    }
    /* Put back what the app drew over it this frame, so only the overlay's changes need drawing. */
    stamp_overlay_due(false);
    return true;
}

void er_esp32_lcd_overlay_capture(const ERRect* panel, const ERRect* drawn)
{
    int x = panel->x;
    int y = panel->y;
    int width = panel->width;
    int height = panel->height;
    if (s_lcd.banded)
    {
        /* The band holds one strip, so there is no frame to snapshot: the overlay is drawn whole each time. */
        restore_dirty_box();
        return;
    }
    if (width <= 0 || height <= 0 || !clip_rect(&x, &y, &width, &height))
    {
        overlay_drop();
        restore_dirty_box();
        return;
    }
    const bool same_rect = s_lcd.overlay_active && x == s_lcd.overlay_x && y == s_lcd.overlay_y
                           && width == s_lcd.overlay_width && height == s_lcd.overlay_height;
    ERRect fresh = {x, y, width, height};
    if (same_rect)
    {
        /* Only what was drawn: the rest of the snapshot is what the framebuffer holds. */
        const int left = drawn->x > x ? drawn->x : x;
        const int top = drawn->y > y ? drawn->y : y;
        const int right = drawn->x + drawn->width < x + width ? drawn->x + drawn->width : x + width;
        const int bottom = drawn->y + drawn->height < y + height ? drawn->y + drawn->height : y + height;
        fresh = (ERRect){left, top, right - left, bottom - top};
        if (right <= left || bottom <= top)
        {
            clear_overlay_touched();
            restore_dirty_box();
            return;
        }
    }
    else
    {
        const int pixel_count = width * height;
        if (pixel_count > s_lcd.overlay_capacity)
        {
            fbpx_t* new_cache = (fbpx_t*)heap_caps_malloc((size_t)pixel_count * sizeof(fbpx_t), MALLOC_CAP_SPIRAM);
            if (!new_cache)
            {
                overlay_drop();
                restore_dirty_box();
                return;
            }
            if (s_lcd.overlay_cache)
            {
                heap_caps_free(s_lcd.overlay_cache);
            }
            s_lcd.overlay_cache = new_cache;
            s_lcd.overlay_capacity = pixel_count;
        }
        s_lcd.overlay_x = x;
        s_lcd.overlay_y = y;
        s_lcd.overlay_width = width;
        s_lcd.overlay_height = height;
        s_lcd.overlay_fresh = (ERRect){0, 0, 0, 0};
        s_lcd.overlay_active = true;
        er_set_reserved_rect(x, y, width, height);
    }
    const int column = fresh.x - x;
    for (int row = fresh.y - y; row < fresh.y - y + fresh.height; row++)
    {
        memcpy(s_lcd.overlay_cache + (size_t)row * width + column,
               s_lcd.framebuffer + (size_t)(y + row) * s_lcd.width + fresh.x,
               (size_t)fresh.width * sizeof(fbpx_t));
    }
    union_rect(&s_lcd.overlay_fresh, &fresh);
    s_lcd.overlay_presents_due = s_lcd.panel_framebuffer_count > 1 ? s_lcd.panel_framebuffer_count : 1;
    /* The framebuffer now holds the new overlay, drawn by the host. */
    clear_overlay_touched();

    /* Roll the dirty box back to its pre-overlay state: the overlay goes out as its own region, so it
     * must not stay in (and balloon) the app's per-frame dirty region. */
    restore_dirty_box();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Counts a frame boundary from the panel's ISR: scan-out has moved to the framebuffer flipped last. In IRAM,
 * with the frame callbacks, so the ISR can run while a flash write has the cache off.
 */
static IRAM_ATTR bool count_frame_boundary(void)
{
    BaseType_t higher_priority_woken = pdFALSE;
    s_lcd.frame_count++;
    if (s_lcd.flip_done)
    {
        xSemaphoreGiveFromISR(s_lcd.flip_done, &higher_priority_woken);
    }
    return higher_priority_woken == pdTRUE;
}

#if CONFIG_SOC_LCDCAM_RGB_LCD_SUPPORTED
static IRAM_ATTR bool rgb_frame_buf_complete_cb(esp_lcd_panel_handle_t panel,
                                                const esp_lcd_rgb_panel_event_data_t* event_data,
                                                void* user_ctx)
{
    (void)panel;
    (void)event_data;
    (void)user_ctx;
    return count_frame_boundary();
}
#endif

#if CONFIG_SOC_MIPI_DSI_SUPPORTED
static IRAM_ATTR bool
dsi_frame_buf_complete_cb(esp_lcd_panel_handle_t panel, esp_lcd_dpi_panel_event_data_t* event_data, void* user_ctx)
{
    (void)panel;
    (void)event_data;
    (void)user_ctx;
    return count_frame_boundary();
}
#endif

/**
 * @brief Fetches the first @p count framebuffers the panel driver allocated.
 *
 * @return ESP_OK, or an error when the panel has fewer, or this chip lacks the panel's peripheral.
 */
static esp_err_t get_frame_buffers(int count, void** framebuffer0, void** framebuffer1, void** framebuffer2)
{
    if (s_lcd.panel_kind == PANEL_KIND_DSI)
    {
#if CONFIG_SOC_MIPI_DSI_SUPPORTED
        switch (count)
        {
            case TRIPLE_BUFFER_COUNT:
                return esp_lcd_dpi_panel_get_frame_buffer(s_lcd.panel, count, framebuffer0, framebuffer1, framebuffer2);
            case DOUBLE_BUFFER_COUNT:
                return esp_lcd_dpi_panel_get_frame_buffer(s_lcd.panel, count, framebuffer0, framebuffer1);
            default:
                return esp_lcd_dpi_panel_get_frame_buffer(s_lcd.panel, 1, framebuffer0);
        }
#else
        return ESP_ERR_NOT_SUPPORTED;
#endif
    }
#if CONFIG_SOC_LCDCAM_RGB_LCD_SUPPORTED
    switch (count)
    {
        case TRIPLE_BUFFER_COUNT:
            return esp_lcd_rgb_panel_get_frame_buffer(s_lcd.panel, count, framebuffer0, framebuffer1, framebuffer2);
        case DOUBLE_BUFFER_COUNT:
            return esp_lcd_rgb_panel_get_frame_buffer(s_lcd.panel, count, framebuffer0, framebuffer1);
        default:
            return esp_lcd_rgb_panel_get_frame_buffer(s_lcd.panel, 1, framebuffer0);
    }
#else
    return ESP_ERR_NOT_SUPPORTED;
#endif
}

/** @brief Registers the frame-boundary callback that page flips wait on. */
static esp_err_t register_frame_callback(void)
{
    if (s_lcd.panel_kind == PANEL_KIND_DSI)
    {
#if CONFIG_SOC_MIPI_DSI_SUPPORTED
        const esp_lcd_dpi_panel_event_callbacks_t callbacks = {
            .on_frame_buf_complete = dsi_frame_buf_complete_cb,
        };
        return esp_lcd_dpi_panel_register_event_callbacks(s_lcd.panel, &callbacks, NULL);
#else
        return ESP_ERR_NOT_SUPPORTED;
#endif
    }
#if CONFIG_SOC_LCDCAM_RGB_LCD_SUPPORTED
    const esp_lcd_rgb_panel_event_callbacks_t callbacks = {
        .on_frame_buf_complete = rgb_frame_buf_complete_cb,
    };
    return esp_lcd_rgb_panel_register_event_callbacks(s_lcd.panel, &callbacks, NULL);
#else
    return ESP_ERR_NOT_SUPPORTED;
#endif
}

/**
 * @brief Makes sure a rotated ARGB8888 build has its shadow buffer: the canonical framebuffer in the panel's format,
 *        for er_rotate_copy() to read.
 *
 * @return false when the allocation fails.
 */
static bool ensure_shadow(int width, int height)
{
#if ER_BACKEND_FB_RGB565
    (void)width;
    (void)height;
    return true;
#else
    if (s_lcd.shadow)
    {
        return true;
    }
    s_lcd.shadow = (uint8_t*)allocate_psram((size_t)width * height * (size_t)s_lcd.panel_bytes_per_pixel);
    if (!s_lcd.shadow)
    {
        ESP_LOGE(TAG, "shadow framebuffer alloc failed");
    }
    return s_lcd.shadow != NULL;
#endif
}

bool er_esp32_lcd_backend_rotation_changed(void)
{
    int width = 0;
    int height = 0;
    /* A turn keeps the panel, so the canonical framebuffer holds the new shape as it is. Direct and banded mode
     * have none. */
    if (!s_lcd.panel || s_lcd.direct || s_lcd.banded || !er_get_display_size(&width, &height)
        || width * height != s_lcd.width * s_lcd.height)
    {
        return false;
    }
    const ERDisplayRotation rotation = er_get_display_rotation();
    const bool swapped = rotation == ER_ROTATION_90 || rotation == ER_ROTATION_270;
    if (rotation != ER_ROTATION_0 && !ensure_shadow(width, height))
    {
        return false;
    }
    s_lcd.rotated = rotation != ER_ROTATION_0;
    s_lcd.width = width;
    s_lcd.height = height;
    s_lcd.panel_width = swapped ? height : width;
    s_lcd.panel_height = swapped ? width : height;
    for (size_t index = 0; index < (size_t)width * height; index++)
    {
        s_lcd.framebuffer[index] = FB_CLEAR_PX;
    }
    /* The whole screen goes out again, to every panel framebuffer, and the overlay waits for its next capture. */
    set_dirty(0, 0, width, height);
    memset(s_lcd.stale, 0, sizeof(s_lcd.stale));
    s_lcd.present_count = 0;
    overlay_drop();
    return true;
}

static bool backend_init(esp_lcd_panel_handle_t panel, PanelKind panel_kind, ERLcdPixelFormat panel_format)
{
    int width = 0;
    int height = 0;
    if (!er_get_display_size(&width, &height))
    {
        ESP_LOGE(TAG, "no display size: call er_set_display_rotation() first");
        return false;
    }
    if (panel_format != ER_LCD_PIXEL_RGB565 && panel_format != ER_LCD_PIXEL_RGB888)
    {
        ESP_LOGE(TAG, "unknown panel pixel format %d", (int)panel_format);
        return false;
    }
    if (ER_BACKEND_FB_RGB565 && panel_format != ER_LCD_PIXEL_RGB565)
    {
        ESP_LOGE(TAG, "an RGB888 panel needs the ARGB8888 canonical framebuffer: build with ER_BACKEND_FB_RGB565=0");
        return false;
    }
    const ERDisplayRotation rotation = er_get_display_rotation();
    const bool swapped = rotation == ER_ROTATION_90 || rotation == ER_ROTATION_270;
    s_lcd.panel = panel;
    s_lcd.panel_kind = panel_kind;
    s_lcd.panel_format = panel_format;
    s_lcd.panel_bytes_per_pixel = panel_format == ER_LCD_PIXEL_RGB888 ? RGB888_BYTES : RGB565_BYTES;
    s_lcd.rotated = rotation != ER_ROTATION_0;
    s_lcd.width = width; /* logical (canonical framebuffer) */
    s_lcd.height = height;
    s_lcd.panel_width = swapped ? height : width;
    s_lcd.panel_height = swapped ? width : height;
    set_dirty(width, height, 0, 0);
    memset(s_lcd.stale, 0, sizeof(s_lcd.stale));
    s_lcd.present_count = 0;
    s_lcd.overlay_active = false;

    /* Tear-free path: if the panel exposes rotating framebuffers (num_fbs 2 or 3), draw the
     * off-screen one and let draw_bitmap swap it in at vsync. With one, present draws the live
     * framebuffer (can tear). */
    void* framebuffer0 = NULL;
    void* framebuffer1 = NULL;
    void* framebuffer2 = NULL;
    s_lcd.panel_framebuffer_count = 0;
    if (get_frame_buffers(TRIPLE_BUFFER_COUNT, &framebuffer0, &framebuffer1, &framebuffer2) == ESP_OK && framebuffer0
        && framebuffer1 && framebuffer2 && framebuffer0 != framebuffer1 && framebuffer0 != framebuffer2
        && framebuffer1 != framebuffer2)
    {
        s_lcd.panel_framebuffer_count = TRIPLE_BUFFER_COUNT;
    }
    else if (get_frame_buffers(DOUBLE_BUFFER_COUNT, &framebuffer0, &framebuffer1, NULL) == ESP_OK && framebuffer0
             && framebuffer1 && framebuffer0 != framebuffer1)
    {
        s_lcd.panel_framebuffer_count = DOUBLE_BUFFER_COUNT;
        framebuffer2 = NULL;
    }
    else if (get_frame_buffers(1, &framebuffer0, NULL, NULL) == ESP_OK && framebuffer0)
    {
        s_lcd.panel_framebuffer_count = 1;
        framebuffer1 = NULL;
        framebuffer2 = NULL;
    }
    else
    {
        ESP_LOGE(TAG, "the panel has no framebuffer");
        return false;
    }
    s_lcd.panel_framebuffers[0] = (uint8_t*)framebuffer0;
    s_lcd.panel_framebuffers[1] = (uint8_t*)framebuffer1;
    s_lcd.panel_framebuffers[2] = (uint8_t*)framebuffer2;
    s_lcd.back = s_lcd.panel_framebuffer_count > 1 ? 1 : 0; /* with page flips fb0 shows first; draw into fb1 */
    for (int index = 0; index < TRIPLE_BUFFER_COUNT; index++)
    {
        s_lcd.flip_frame[index] = s_lcd.frame_count - 1; /* any value but the count: no flip to wait for */
    }

    /* Page flips must be sequenced: after draw_bitmap queues a buffer switch, the swapped-out buffer
     * only becomes safe to draw into at the next frame boundary. Without that signal a frame could
     * land in the buffer on screen, so the backend draws into one framebuffer instead. */
    if (s_lcd.panel_framebuffer_count > 1)
    {
        s_lcd.flip_done = xSemaphoreCreateBinary();
        if (!s_lcd.flip_done || register_frame_callback() != ESP_OK)
        {
            ESP_LOGW(TAG, "frame_buf_complete callback unavailable; drawing into one framebuffer");
            if (s_lcd.flip_done)
            {
                vSemaphoreDelete(s_lcd.flip_done);
                s_lcd.flip_done = NULL;
            }
            s_lcd.panel_framebuffer_count = 1;
            s_lcd.panel_framebuffers[1] = NULL;
            s_lcd.panel_framebuffers[2] = NULL;
            s_lcd.back = 0;
        }
    }

    /* Direct mode: composite straight into the panel framebuffers. Needs the canonical format to BE
     * the panel format (RGB565), an identity rotation (blits land at panel coordinates), and two or
     * more panel framebuffers. The engine's multi-buffer damage replay brings each one up to date, so
     * no canonical framebuffer is required at all. */
    s_lcd.direct = (ER_BACKEND_DIRECT != 0) && (ER_BACKEND_FB_RGB565 != 0) && panel_format == ER_LCD_PIXEL_RGB565
                   && rotation == ER_ROTATION_0 && s_lcd.panel_framebuffer_count > 1;

#if ER_LCD_PPA_ACTIVE
    ppa_start(); /* before the framebuffers: it reads the cache line size they are allocated on */
#endif

    s_lcd.banded = false;
#if ER_BACKEND_BANDED && ER_BACKEND_FB_RGB565
    if (panel_format == ER_LCD_PIXEL_RGB565 && rotation == ER_ROTATION_0 && s_lcd.panel_framebuffer_count == 1)
    {
#if ER_BACKEND_BANDED_WIDTH > 0
        static fbpx_t s_band[ER_BACKEND_BANDED_WIDTH * ER_BACKEND_BANDED_ROWS]
            __attribute__((aligned(STAGE_ALIGNMENT)));
        if (width <= ER_BACKEND_BANDED_WIDTH)
        {
            s_lcd.framebuffer = s_band;
            s_lcd.banded = true;
            s_lcd.band_rows = ER_BACKEND_BANDED_WIDTH * ER_BACKEND_BANDED_ROWS / width;
        }
#else
        for (int rows = ER_BACKEND_BANDED_ROWS; rows >= BAND_ROWS_STEP && !s_lcd.banded; rows -= BAND_ROWS_STEP)
        {
            s_lcd.framebuffer = (fbpx_t*)heap_caps_aligned_alloc(
                STAGE_ALIGNMENT, (size_t)width * rows * sizeof(fbpx_t), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
            if (s_lcd.framebuffer)
            {
                s_lcd.banded = true;
                s_lcd.band_rows = rows;
            }
        }
#endif
        if (s_lcd.banded)
        {
            memset(s_lcd.panel_framebuffers[0], 0, (size_t)width * height * (size_t)s_lcd.panel_bytes_per_pixel);
            esp_lcd_panel_draw_bitmap(panel, 0, 0, width, height, s_lcd.panel_framebuffers[0]);
            s_lcd.strip = (ERRect){0, 0, width, s_lcd.band_rows};
            ESP_LOGI(TAG, "banded: a %d-row band in internal RAM, copied into one panel framebuffer", s_lcd.band_rows);
        }
        else
        {
            ESP_LOGW(TAG, "banded: no internal RAM for a band, or one narrower than the panel; using a framebuffer");
        }
    }
    else
    {
        ESP_LOGW(TAG, "banded: needs an RGB565 panel, rotation 0 and one panel framebuffer; using a framebuffer");
    }
#endif

    if (s_lcd.banded)
    {
        /* the band is the composite target */
    }
    else if (s_lcd.direct)
    {
        /* All panel framebuffers start as the composite target; clear them to opaque black. */
        for (int index = 0; index < s_lcd.panel_framebuffer_count; index++)
        {
            memset(s_lcd.panel_framebuffers[index], 0, (size_t)width * height * (size_t)s_lcd.panel_bytes_per_pixel);
        }
        /* Push fb0 full-screen once: writes the cleared pixels back through the cache and makes
         * fb0 the displayed buffer, so the panel shows black instead of allocation garbage. */
        esp_lcd_panel_draw_bitmap(panel, 0, 0, width, height, s_lcd.panel_framebuffers[0]);
        s_lcd.framebuffer = (fbpx_t*)s_lcd.panel_framebuffers[s_lcd.back];
    }
    else
    {
        s_lcd.framebuffer = (fbpx_t*)allocate_psram((size_t)width * height * sizeof(fbpx_t));
        if (!s_lcd.framebuffer)
        {
            ESP_LOGE(TAG,
                     "framebuffer alloc failed (need %d KB PSRAM)",
                     (int)((size_t)width * height * sizeof(fbpx_t) / BYTES_PER_KB));
            return false;
        }
        /* Clear the framebuffer to opaque black so the first frame composites over a known background. */
        for (size_t index = 0; index < (size_t)width * height; index++)
        {
            s_lcd.framebuffer[index] = FB_CLEAR_PX;
        }
        if (s_lcd.rotated && !ensure_shadow(width, height))
        {
            heap_caps_free(s_lcd.framebuffer);
            s_lcd.framebuffer = NULL;
            return false;
        }
    }

    static ERBackend backend;
    backend.fill_rect = fill_cb;
    backend.copy_rect = copy_cb;
    backend.copy_rect_format = copy_fmt_cb;
    backend.blend_rect = blend_cb;
    backend.wait = NULL;
    backend.frame_ready = NULL; /* engine doesn't auto-present; the host calls er_esp32_lcd_present() */
    backend.band_pixels = s_lcd.banded ? s_lcd.band_rows * width : 0;
    backend.band_begin = s_lcd.banded ? band_begin_cb : NULL;
    backend.band_flush = s_lcd.banded ? band_flush_cb : NULL;
    backend.buffer_sync = (s_lcd.direct && ER_BACKEND_BUFFER_SYNC) ? buffer_sync_cb : NULL;
    backend.buffer_scroll =
        (s_lcd.direct && ER_BACKEND_BUFFER_SYNC && ER_BACKEND_BUFFER_SCROLL) ? buffer_scroll_cb : NULL;
    if (s_lcd.banded && ER_BACKEND_BUFFER_SCROLL)
    {
        backend.buffer_scroll = band_scroll_cb;
    }
    s_lcd.synced = (ERRect){0, 0, 0, 0};
    backend.context = NULL;
    er_set_backend(&backend);
    /* Direct mode rotates the panel framebuffers; tell the engine so each commit repaints the
     * target buffer's accumulated damage debt (see er_set_display_buffer_count in er_scene.h). */
    er_set_display_buffer_count(s_lcd.direct ? s_lcd.panel_framebuffer_count : 1);

#if ER_LCD_PIE_ACTIVE
    /* Verify the SIMD blends against the scalar reference before trusting them. */
    s_pie = er_pie_blend_selftest();
    ESP_LOGI(TAG, "PIE SIMD blend: %s", s_pie ? "self-test passed, enabled" : "SELF-TEST FAILED, using C loops");
#endif
#if ER_LCD_PPA_ACTIVE
    if (er_esp32_lcd_ppa_enabled())
    {
        ppa_selftest();
    }
#endif

    const char* mode = "canonical fb";
    const char* canonical = ER_BACKEND_FB_RGB565 ? "RGB565" : "ARGB8888";
    if (s_lcd.banded)
    {
        mode = "BANDED into the panel fb,";
        canonical = "no canonical fb";
    }
    else if (s_lcd.direct)
    {
        mode = "DIRECT to panel fbs,";
        canonical = "no canonical fb";
    }
    ESP_LOGI(TAG,
             "LCD backend ready: %s %s panel, logical %dx%d, panel %dx%d, rotation %d°, %d fb(s), %s %s",
             panel_kind == PANEL_KIND_DSI ? "MIPI-DSI" : "RGB",
             panel_format == ER_LCD_PIXEL_RGB888 ? "RGB888" : "RGB565",
             width,
             height,
             s_lcd.panel_width,
             s_lcd.panel_height,
             (int)rotation,
             s_lcd.panel_framebuffer_count,
             mode,
             canonical);
    return true;
}

bool er_esp32_lcd_backend_init(esp_lcd_panel_handle_t panel, ERLcdPixelFormat panel_format)
{
    return backend_init(panel, PANEL_KIND_RGB, panel_format);
}

bool er_esp32_lcd_backend_init_dsi(esp_lcd_panel_handle_t panel, ERLcdPixelFormat panel_format)
{
    return backend_init(panel, PANEL_KIND_DSI, panel_format);
}
