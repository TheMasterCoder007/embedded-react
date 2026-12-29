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

#ifndef EMBEDDED_REACT_WEB_BACKEND_H
#define EMBEDDED_REACT_WEB_BACKEND_H

#include <stdint.h>

#ifdef __cplusplus
extern "C"
{
#endif

    /*
     * WASM simulator present layer + host ABI.
     *
     * This is the C side of the browser simulator. The engine renders through backends/software into an
     * ARGB8888 framebuffer; this layer converts that to canvas-ready RGBA and exposes a small flat ABI the
     * host page drives via cwrap. See tools/web-sim/README.md for the full design.
     *
     * Phase W2 runs a real Flow A bundle (QuickJS-in-WASM) via er_web_load_source on top of the portable
     * er_runtime host core. Asset packs (er_web_load_pack) and esbuild-watch hot reload arrive in W3.
     */

    /**
     * @brief Brings up the software backend and allocates the RGBA present buffer.
     *
     * The board shows the app upright; @p rotation says how the panel behind it is mounted, so the panel is
     * the board's size turned and the present buffer holds it as it scans.
     *
     * @param[in] screen_width  Board (app) width in pixels (> 0).
     * @param[in] screen_height  Board (app) height in pixels (> 0).
     * @param[in] rotation  Display rotation: 0, 90, 180 or 270.
     *
     * @return 1 on success, 0 on failure.
     */
    int er_web_init(int screen_width, int screen_height, int rotation);

    /**
     * @brief Builds a static demo scene (W1 fallback when no app bundle has been loaded).
     *
     * Safe to call once after er_web_init(). In W2+ the host normally calls er_web_load_source() instead.
     */
    void er_web_demo_scene(void);

    /**
     * @brief Evaluates a Flow A app bundle (esbuild output) in the QuickJS runtime, replacing any running
     *        app.
     *
     * A private copy is kept so er_web_reset() (hot reload) and er_web_resize() can re-run it. On a JS error
     * an on-screen redbox is shown. The bytes are UTF-8 source text, not bytecode.
     *
     * @param[in] source  App bundle source (UTF-8; not required to be NUL-terminated).
     * @param[in] length  Byte length of @p source.
     */
    void er_web_load_source(const char* source, int length);

    /**
     * @brief Registers a baked ERPK asset pack (images + fonts) so the app's <Image>/custom-font nodes
     *        resolve.
     *
     * Call before er_web_load_source on first load, and again (followed by er_web_reset) when assets change
     * during a hot reload. A private copy of the pack is kept alive because the engine references its pixels +
     * glyph bitmaps by pointer.
     *
     * @param[in] buffer  ERPK pack bytes (as produced by the JS asset baker).
     * @param[in] length  Byte length of @p buffer.
     *
     * @return 1 on success, 0 on a malformed pack or allocation failure.
     */
    int er_web_load_pack(const uint8_t* buffer, int length);

    /**
     * @brief Build-time `qjsc`: compiles a JS app bundle to a QuickJS bytecode blob using the QuickJS already
     *        embedded in this module — so the consumer `embedded-react build` needs no native toolchain.
     *
     * Uses a throwaway runtime (independent of any running app). The caller reads @p *out_length bytes from the
     * returned pointer and frees it with `Module._free`.
     *
     * @param[in]  source      App bundle source (UTF-8).
     * @param[in]  length      Byte length of @p source.
     * @param[out] out_length  Receives the bytecode byte length (0 on a compile error → returns NULL).
     * @param[in]  strip    Non-zero drops the embedded source text + debug tables (release/device:
     *                      ~8x smaller blob); 0 keeps them so dev stack traces have line numbers.
     *
     * @return Pointer to the bytecode in wasm memory (caller frees), or NULL on error.
     */
    const uint8_t* er_web_compile_bytecode(const char* source, int length, int* out_length, int strip);

    /**
     * @brief Changes the board size or rotation at runtime (responsive preview).
     *
     * Resizes the framebuffer + present buffer. An app that follows the size (er_runtime_follows_screen_size())
     * lays out again with its state kept, as on a device that rotates live. Any other app starts again at the
     * new size, as er_web_reset() does, and reads the new `screen` the way it does at boot. A new rotation
     * alone leaves the app running. With no app loaded, er_web_demo_scene() is rebuilt. The host must resize
     * its canvas to the board and its panel image to er_web_framebuffer_width/height.
     *
     * @param[in] screen_width  New board (app) width in pixels (> 0).
     * @param[in] screen_height  New board (app) height in pixels (> 0).
     * @param[in] rotation  Display rotation: 0, 90, 180 or 270.
     *
     * @return 1 on success, 0 on failure (the previous size is kept).
     */
    int er_web_resize(int screen_width, int screen_height, int rotation);

    /**
     * @brief Advances the engine one frame and refreshes the RGBA present buffer.
     *
     * Runs a commit + tick, then converts the software framebuffer (ARGB8888) to RGBA over the frame.
     *
     * @param[in] delta_ms  Milliseconds elapsed since the previous pump.
     */
    void er_web_pump(int delta_ms);

    /**
     * @brief Delivers a pointer event to the engine in panel pixels, as a touch controller reports them.
     *
     * @param[in] phase  0 = down, 1 = move, 2 = up, 3 = cancel (ERTouchPhase order).
     * @param[in] x      X coordinate in panel pixels.
     * @param[in] y      Y coordinate in panel pixels.
     */
    void er_web_touch(int phase, int x, int y);

    /**
     * @brief Moves the focus as a device's keys or encoder would.
     *
     * @param[in] key  0 = next, 1 = previous, 2 = up, 3 = down, 4 = left, 5 = right (ERFocusMove order),
     *                 6 = activate.
     */
    void er_web_key(int key);

    /**
     * @brief Resets the simulator for a hot reload.
     *
     * W1: clears the framebuffer to opaque black. W2 wires this to er_runtime_reset() + bundle reload.
     */
    void er_web_reset(void);

    /**
     * @brief Forgets every value usePersistentState has stored, so the next reload starts from the
     *        app's initial state.
     *
     * The store lives outside the JS context, which is what lets state survive er_web_reset() and
     * er_web_load_source(); a host that wants a clean start (a "reset" button) calls this first.
     */
    void er_web_clear_persist(void);

    /**
     * @brief Returns the RGBA present buffer: the panel as it scans, 4 bytes a pixel in R,G,B,A order.
     *
     * The host wraps this as an ImageData and draws it turned the way the panel is mounted. Valid after
     * er_web_init().
     *
     * @return Pointer to the RGBA buffer, or NULL before init.
     */
    const uint8_t* er_web_framebuffer(void);

    /**
     * @brief Returns the present buffer's (panel's) width in pixels (0 before init).
     */
    int er_web_framebuffer_width(void);

    /**
     * @brief Returns the present buffer's (panel's) height in pixels (0 before init).
     */
    int er_web_framebuffer_height(void);

#ifdef __cplusplus
}
#endif

#endif
