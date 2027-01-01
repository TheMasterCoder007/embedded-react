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

#ifndef EMBEDDED_REACT_SDL_BACKEND_H
#define EMBEDDED_REACT_SDL_BACKEND_H

#include <SDL2/SDL.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C"
{
#endif

    /*----------------------------------------------------------------------------------------------------------------------
     - Functions: Public
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Initialises the SDL2 render backend and registers it with the engine.
     *
     * Creates two internal textures sized to framebuffer_width × framebuffer_height:
     *   - A render-target (ARGB8888) that acts as a persistent framebuffer; all engine
     *     draw calls write into it, and er_sdl_present() blits it to the screen each frame
     *     regardless of whether er_commit() did any work.
     *   - A streaming (ARGB8888) scratch texture used by copy_rect and blend_rect.
     *
     * The caller retains ownership of renderer and is responsible for destroying it
     * after er_sdl_backend_destroy(). Requires SDL 2.0.6 or later
     * (SDL_ComposeCustomBlendMode).
     *
     * Under er_set_display_rotation(), set before this call, the framebuffer is the app's (logical)
     * shape. A third texture then holds the panel as it scans: er_sdl_present() copies each commit's
     * dirty rects into it through er_rotate_copy() and draws it turned the way the panel is mounted,
     * so the window shows the app upright.
     *
     * @param[in] renderer  SDL2 renderer to draw into. Must outlive the backend.
     * @param[in] framebuffer_width      Framebuffer width in pixels (must be > 0), the app's width.
     * @param[in] framebuffer_height      Framebuffer height in pixels (must be > 0).
     *
     * @return true on success, false if either texture could not be created.
     */
    bool er_sdl_backend_init(SDL_Renderer* renderer, int framebuffer_width, int framebuffer_height);

    /**
     * @brief Gives the backend a new framebuffer size while the app runs, for a window resize or a live
     *        rotation. The engine keeps its scene, images and fonts.
     *
     * Call er_set_display_rotation() first with the new panel size, as for er_sdl_backend_init(): the backend
     * takes its rotation from it, and it makes the next commit repaint in full. A failure leaves the old
     * textures in place, so put the old rotation back. Resize the window before this call, not after.
     *
     * @param[in] framebuffer_width   The app's new width in pixels (must be > 0).
     * @param[in] framebuffer_height  The app's new height in pixels (must be > 0).
     *
     * @return true on success; false before init or when a texture could not be created.
     */
    bool er_sdl_backend_resize(int framebuffer_width, int framebuffer_height);

    /**
     * @brief Moves the focus by a desktop key, as a device's keys or encoder would: Tab and Shift+Tab step
     *        through the focusable nodes, the arrows move by direction, and Return or Space activates.
     *
     * @param[in] event  An event from SDL_PollEvent().
     *
     * @return true when the event was one of those keys.
     */
    bool er_sdl_focus_key(const SDL_Event* event);

    /**
     * @brief Composites the persistent framebuffer onto the screen and presents it.
     *
     * Blits the internal render-target texture to the SDL renderer, then calls
     * SDL_RenderPresent(). Safe to call even when er_commit() was a no-op — the last
     * rendered frame is preserved in the framebuffer texture between calls.
     */
    void er_sdl_present(void);

    /**
     * @brief Toggles a diagnostic overlay that outlines the engine's dirty rect each frame.
     *
     * When enabled, er_sdl_present() draws a yellow rectangle around the union of all
     * pixels repainted by the most recent er_commit().  Frames with no dirty pixels
     * produce no outline.  The overlay is drawn in the logical coordinate space of the
     * SDL window, so pass the same DPI scale factor that was used to compute the
     * physical framebuffer size.
     *
     * @param[in] enable  true to show the overlay, false to hide it.
     * @param[in] scale   DPI scale factor (physical pixels / logical pixels); pass 1.0
     *                    on non-HiDPI displays.
     */
    void er_sdl_set_show_dirty_rect(bool enable, float scale);

    /**
     * @brief Turns a point in the window into the panel point under it, for er_touch().
     *
     * The window shows the panel as it is mounted, so a mouse point is turned into the panel's own
     * coordinates, as a touch controller on the glass reports them. Unchanged at 0 degrees.
     *
     * @param[in,out] x  X coordinate: window pixels in, panel pixels out.
     * @param[in,out] y  Y coordinate: window pixels in, panel pixels out.
     */
    void er_sdl_window_point_to_panel(int* x, int* y);

    /**
     * @brief Destroys the SDL2 backend and frees its scratch texture.
     *
     * The SDL_Renderer passed to er_sdl_backend_init() is not destroyed here;
     * the caller owns it.
     */
    void er_sdl_backend_destroy(void);

#ifdef __cplusplus
}
#endif

#endif
