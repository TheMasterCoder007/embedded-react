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

#ifndef EMBEDDED_REACT_ESP32_LCD_BACKEND_H
#define EMBEDDED_REACT_ESP32_LCD_BACKEND_H

#include "er_scene.h" /* ERRect */
#include "esp_lcd_panel_ops.h"

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C"
{
#endif

    /** @brief Pixel format of the panel's framebuffers, as the panel driver was configured. */
    typedef enum
    {
        ER_LCD_PIXEL_RGB565, /**< 2 bytes a pixel. */
        ER_LCD_PIXEL_RGB888, /**< 3 bytes a pixel: blue, green, red in memory (LCD_COLOR_FMT_RGB888). */
    } ERLcdPixelFormat;

    /**
     * @brief Initialises the ESP32 LCD render backend and registers it with the engine.
     *
     * Board-agnostic: it keeps a persistent "canonical" framebuffer in PSRAM that the engine's
     * fill/copy/blend composite into, and on each frame flushes the changed (dirty) region to the
     * supplied esp_lcd panel via esp_lcd_panel_draw_bitmap. The canonical framebuffer's pixel format
     * is selectable with ER_BACKEND_FB_RGB565 (default 1, 0 on the ESP32-P4): RGB565 makes present a plain
     * 565→565 copy (no per-frame conversion, half the bandwidth/footprint) and needs an RGB565 panel;
     * ARGB8888 (0) keeps a full-precision buffer and converts to the panel's format at present. The
     * caller owns the panel (init it first — pins, timings, reset, backlight) and must keep it alive
     * for the backend's lifetime.
     *
     * The size and rotation come from the engine: call er_set_display_rotation() with the panel's size
     * first. The canonical framebuffer has the logical shape, and present turns it onto the panel with
     * er_rotate_copy(). Direct mode needs rotation 0 and RGB565 for both the canonical format and the panel.
     *
     * Built with ER_BACKEND_BANDED=1, and given an RGB565 panel with one framebuffer at rotation 0, it keeps no
     * canonical framebuffer: the engine draws through a band in internal RAM and each strip is copied into the
     * panel's framebuffer, where it is on screen.
     *
     * @param[in] panel         An initialised esp_lcd RGB panel handle (esp_lcd_new_rgb_panel).
     * @param[in] panel_format  The pixel format the panel's framebuffers hold. The driver has no call that
     *                          reports it, so a wrong value draws a scrambled screen.
     *
     * @return true on success; false when no display size is set, the panel has no framebuffer, an
     *         allocation fails, or an RGB888 panel meets an RGB565 canonical build.
     */
    bool er_esp32_lcd_backend_init(esp_lcd_panel_handle_t panel, ERLcdPixelFormat panel_format);

    /**
     * @brief Initialises the backend for a MIPI-DSI panel (ESP32-P4) and registers it with the engine.
     *
     * The same backend as er_esp32_lcd_backend_init(), for a DPI panel handle: esp_lcd_new_panel_dpi(), or a
     * vendor driver built on it. Set num_fbs to 3 in the panel's esp_lcd_dpi_panel_config_t for direct mode
     * with tear-free page flips; with 1 the backend draws into the live framebuffer and can tear.
     * Set CONFIG_LCD_DSI_ISR_CACHE_SAFE=y, or the panel flashes blue whenever flash is written.
     *
     * @param[in] panel         An initialised esp_lcd MIPI-DSI DPI panel handle.
     * @param[in] panel_format  The panel's in_color_format: ER_LCD_PIXEL_RGB565 for LCD_COLOR_FMT_RGB565,
     *                          ER_LCD_PIXEL_RGB888 for LCD_COLOR_FMT_RGB888.
     *
     * @return true on success; false when no display size is set, the chip has no MIPI-DSI, the panel has no
     *         framebuffer, an allocation fails, or an RGB888 panel meets an RGB565 canonical build.
     */
    bool er_esp32_lcd_backend_init_dsi(esp_lcd_panel_handle_t panel, ERLcdPixelFormat panel_format);

    /**
     * @brief Takes a new rotation while the app runs, after er_set_display_rotation() with the same panel size.
     *
     * The canonical framebuffer takes the new logical shape and is cleared, and the next present sends the whole
     * screen. An overlay goes until its next capture. In Flow A, call er_runtime_set_screen_size(0, 0) next so the
     * app lays out at its new size.
     *
     * @return false before init, in direct or banded mode, or when the panel size changed; the backend is then as it was, so
     *         put the old rotation back.
     */
    bool er_esp32_lcd_backend_rotation_changed(void);

    /**
     * @brief Flushes the painted (dirty) region of the framebuffer to the panel.
     *
     * Call once per frame after er_commit(). The engine does not auto-present — it only paints into
     * the backend via fill/copy/blend; this pushes the result to the display. No-op if nothing
     * changed since the last present.
     */
    void er_esp32_lcd_present(void);

    /**
     * @brief Returns true when the PIE SIMD blend routines are active (ESP32-S3, RGB565
     *        canonical format, and the init-time self-test passed).
     */
    bool er_esp32_lcd_pie_enabled(void);

    /**
     * @brief Returns true when any drawing goes through the ESP32-P4's PPA (built with ER_BACKEND_PPA=1, an
     *        ARGB8888 canonical framebuffer, and at least one operation passed the init-time self-test).
     */
    bool er_esp32_lcd_ppa_enabled(void);

    /**
     * @brief Starts drawing the overlay: saves the dirty box and puts back the overlay the app drew over.
     *
     * Call it just before drawing the overlay (whose draw dirties its rect) and pair it with
     * er_esp32_lcd_overlay_capture(), which restores the dirty box, so the overlay never balloons the
     * app's flush.
     *
     * @return true when the framebuffer holds the overlay as last captured, so only its changes need
     *         drawing; false when it must be drawn whole (er_perf_overlay_reset()), as it always is in banded
     *         mode.
     */
    bool er_esp32_lcd_overlay_begin(void);

    /**
     * @brief Snapshots the overlay just drawn in the framebuffer, e.g. the perf overlay.
     *
     * The engine leaves the overlay's rect unpainted (er_set_reserved_rect()), and
     * er_esp32_lcd_present() stamps the snapshot back wherever a blit still lands on it (a full
     * repaint) and sends what changed to every panel framebuffer. So a small always-on overlay can be
     * drawn a couple of times a second, cost nothing in between, and stay flicker-free over a
     * page-flipped panel, without enlarging the app's per-frame dirty region.
     *
     * @param[in] panel  The overlay's rect in framebuffer pixels; width or height 0 disables it.
     * @param[in] drawn  What the host drew in it since er_esp32_lcd_overlay_begin(). Ignored, and the
     *                   whole rect taken, when the rect is new or moved.
     */
    void er_esp32_lcd_overlay_capture(const ERRect* panel, const ERRect* drawn);

#ifdef __cplusplus
}
#endif

#endif
