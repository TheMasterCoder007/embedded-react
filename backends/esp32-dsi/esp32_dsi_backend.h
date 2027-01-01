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

#ifndef EMBEDDED_REACT_ESP32_DSI_BACKEND_H
#define EMBEDDED_REACT_ESP32_DSI_BACKEND_H

#include "esp_lcd_panel_ops.h"

#include <stdbool.h>

#ifdef __cplusplus
extern "C"
{
#endif

    /**
     * @brief Initialises the ESP32-P4 MIPI-DSI render backend and registers it with the engine.
     *
     * The engine draws RGB888 straight into the panel's framebuffers: there is no separate drawing framebuffer
     * and no conversion at present. With 2 or 3 panel framebuffers (num_fbs) each frame goes into one that is off
     * screen and the panel switches to it at the next frame boundary; with 1 the backend draws the framebuffer on
     * screen and can tear. Large opaque fills and the copy between framebuffers go through the PPA.
     *
     * Call er_set_display_rotation() with ER_ROTATION_0 and the panel's size first. A rotated panel needs
     * backends/esp32-lcd, which draws into a framebuffer of its own and turns it at present.
     *
     * Set CONFIG_LCD_DSI_ISR_CACHE_SAFE=y, or the panel flashes blue whenever flash is written.
     *
     * @param[in] panel  An initialised MIPI-DSI DPI panel in LCD_COLOR_FMT_RGB888: esp_lcd_new_panel_dpi(), or a
     *                   vendor driver built on it. The driver has no call that reports the format, so another
     *                   one draws a scrambled screen.
     *
     * @return true on success; false when no display size is set, the display is rotated, or the panel has no
     *         framebuffer.
     */
    bool er_esp32_dsi_backend_init(esp_lcd_panel_handle_t panel);

    /**
     * @brief Shows what was drawn since the last call: writes it back from the cache and flips to it at the next
     *        frame boundary.
     *
     * Call once per frame after er_commit(). No-op if nothing changed.
     */
    void er_esp32_dsi_present(void);

    /** @brief Returns true when any drawing goes through the PPA: ER_BACKEND_PPA is 1 and its self-test passed. */
    bool er_esp32_dsi_ppa_enabled(void);

#ifdef __cplusplus
}
#endif

#endif
