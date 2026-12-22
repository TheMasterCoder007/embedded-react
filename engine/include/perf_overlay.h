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

#ifndef EMBEDDED_REACT_PERF_OVERLAY_H
#define EMBEDDED_REACT_PERF_OVERLAY_H

/*
 * Built-in performance overlay. A small metrics panel — FPS, CPU load, free memory —
 * drawn in the bottom-right corner of the framebuffer, on top of the app.
 *
 * Toggle with the ERUI_PERF_OVERLAY preprocessor define: 0 = compiled out (zero cost), 1 = enabled.
 * Override it from the build (e.g. -DERUI_PERF_OVERLAY=1, or a component compile definition) or by
 * editing the default below. The metrics themselves are platform-specific, so the host gathers them
 * (frame timing, heap stats) and feeds formatted lines to er_perf_overlay_draw(); the engine only
 * renders the panel via its font + the active render backend.
 */
#ifndef ERUI_PERF_OVERLAY
#define ERUI_PERF_OVERLAY 0
#endif

#include "er_scene.h" /* ERRect */

#ifdef __cplusplus
extern "C"
{
#endif

    /**
     * @brief Draws the performance overlay panel in the bottom-right of the framebuffer.
     *
     * Renders an opaque box plus the given text lines using the engine's built-in font, blitting
     * through the active render backend. Call it AFTER er_commit(), so it lands on top of the app. The
     * lines are caller-owned, formatted however the host likes (e.g. "FPS 50", "CPU 55%").
     *
     * Only what changed is drawn: the whole panel the first time, after er_perf_overlay_reset(), or
     * when the panel's size changes, and otherwise just the lines whose text changed. The rest of the
     * panel must still be in the framebuffer from the last call.
     *
     * Compiles to a no-op when ERUI_PERF_OVERLAY == 0.
     *
     * @param[in]  screen_width   Framebuffer width in pixels.
     * @param[in]  screen_height  Framebuffer height in pixels.
     * @param[in]  lines          Array of null-terminated text lines, drawn top to bottom.
     * @param[in]  line_count     Number of lines in @p lines.
     * @param[out] out_panel      Receives the panel's rect; width 0 when there is no panel. May be NULL.
     * @param[out] out_drawn      Receives the rect this call drew, inside the panel; width 0 when nothing
     *                            changed. May be NULL.
     */
    void er_perf_overlay_draw(int screen_width,
                              int screen_height,
                              const char* const* lines,
                              int line_count,
                              ERRect* out_panel,
                              ERRect* out_drawn);

    /**
     * @brief Makes the next er_perf_overlay_draw() draw the whole panel, for a framebuffer that lost it.
     */
    void er_perf_overlay_reset(void);

#ifdef __cplusplus
}
#endif

#endif
