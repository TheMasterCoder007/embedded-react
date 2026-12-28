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

#ifndef EMBEDDED_REACT_NATIVE_UI_BRIDGE_H
#define EMBEDDED_REACT_NATIVE_UI_BRIDGE_H

#include "quickjs.h"

#ifdef __cplusplus
extern "C"
{

#endif

    /*------------------------------------------------------------------------------------------------------------------
     - Types
     -----------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Receives a JS exception nothing caught: a handler, timer, promise job, animation callback or
     *        render that threw.
     *
     * @param[in] ctx        The context it was thrown in.
     * @param[in] exception  The thrown value; borrowed, so the handler must not free it.
     * @param[in] where      What threw, such as "timer callback".
     */
    typedef void (*ErBridgeUncaughtFn)(JSContext* ctx, JSValueConst exception, const char* where);

    /*------------------------------------------------------------------------------------------------------------------
     - Functions: Public
     -----------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Sets what receives the JS exceptions nothing caught. er_runtime_init() sets one that shows the
     *        error screen; NULL prints them to stderr.
     *
     * @param[in] handler  The handler, or NULL.
     */
    void er_bridge_set_uncaught_handler(ErBridgeUncaughtFn handler);

    /**
     * @brief Installs the NativeUI bridge object into a QuickJS global scope.
     *
     * Creates the global `NativeUI` object whose methods forward React host-config calls
     * (createNode, setProps, appendChild, commit, …) to the engine's er_scene.h API. Call
     * once per JSContext after the runtime is initialized and before evaluating any app
     * bundle. The method surface is documented in packages/embedded-react/README.md.
     *
     * @param[in] ctx  QuickJS context to install the bridge into.
     */
    void er_bridge_install(JSContext* ctx);

    /**
     * @brief Drops the bridge state cached against the current JSRuntime.
     *
     * The bridge interns prop names and remembers the last string it parsed for each enum/color prop,
     * all scoped to one JSRuntime, and it recognises "still the same runtime" by pointer. A fresh
     * JSRuntime very often lands on a freed one's address, so without this a new runtime would inherit
     * the dead one's cache — and unref its strings. Call it before freeing the JSRuntime the bridge was
     * installed on. er_runtime_shutdown() already does; only a host driving QuickJS itself needs to.
     *
     * Not needed between contexts on the SAME runtime (er_runtime_reset / hot reload) — the cached
     * strings stay valid, and keeping them is what makes a reload cheap.
     */
    void er_bridge_release_runtime(void);

    /**
     * @brief Services the JS event loop for one host frame.
     *
     * Drains the QuickJS job queue (Promise reactions / microtasks) and fires any
     * `setTimeout`/`setInterval` callbacks whose deadline has passed on the engine clock
     * (`er_now_ms`). Call once per frame from the host loop, after advancing the clock with
     * `er_tick`. `NativeUI.tick()` performs the same pump for JS-driven loops
     * and tests, so a host that only ticks via JS need not call this directly.
     *
     * Everything the pump runs shares one batch scope: however many callbacks change state, the
     * frame ends in a single `er_commit()` (and, with the reconciler's batcher installed, a single
     * render). Layout and hit areas are therefore current whenever control returns to you — the
     * scope closes before this call does, and an event dispatched straight from a panel driver
     * commits as its handler returns, as does the app's first render. Inside a scope they are not:
     * a callback that runs after another one changed state still reads the previous commit's rects.
     *
     * @param[in] ctx  Context the bridge was installed into (NULL is a no-op).
     */
    void er_bridge_pump(JSContext* ctx);

    /**
     * @brief Calls a JS function as the bridge calls an event handler: in a batch scope and inside React's
     *        batcher, so whatever it sets renders and commits once. An exception it throws goes to the uncaught
     *        handler.
     *
     * @param[in] ctx       Context the bridge was installed into.
     * @param[in] callback  The function.
     * @param[in] argc      Argument count (0..2).
     * @param[in] argv      Arguments.
     * @param[in] where     What threw, for the report, such as "native event".
     */
    void er_bridge_dispatch(JSContext* ctx, JSValueConst callback, int argc, JSValueConst* argv, const char* where);

    /**
     * @brief Tells the app the `screen` global has a new size: runs the NativeUI.setScreenListener callback, as
     *        er_bridge_dispatch() runs a handler. er_runtime_set_screen_size() calls it; only a host that installs
     *        its own `screen` needs to.
     *
     * @param[in] ctx  Context the bridge was installed into (NULL is a no-op).
     */
    void er_bridge_screen_changed(JSContext* ctx);

    /**
     * @brief Whether the app lays out again when the `screen` size changes: it passed `followed` to
     *        NativeUI.setScreenListener, as the library does while the app listens to `Dimensions` or reads
     *        `useWindowDimensions()`.
     *
     * @return false for an app that only read `screen` as it started.
     */
    bool er_bridge_screen_followed(void);

    /**
     * @brief The engine clock as 64 bits (`er_now_ms64`), so it keeps counting past the 32-bit wrap at
     *        ~49.7 days of uptime.
     *
     * What `performance.now()`, `Date.now()` and `NativeUI.now()` read.
     *
     * @return Milliseconds of engine-clock time since the backend was set.
     */
    uint64_t er_bridge_now_ms(void);

    /**
     * @brief er_next_frame_ms() with the app's JavaScript added: 0 with a job queued or a timer due, otherwise
     *        no later than the next timer.
     *
     * @param[in] ctx  Context the bridge was installed into (NULL asks the engine alone).
     *
     * @return 0 when a frame is due now, ER_NEXT_FRAME_NEVER when nothing is waiting, otherwise the
     *         milliseconds until the next frame is due.
     */
    uint32_t er_bridge_next_frame_ms(JSContext* ctx);

    /**
     * @brief Loads and runs a precompiled QuickJS bytecode blob.
     *
     * Reads the blob (produced by er-bridge-quickjs-compile) with JS_ReadObject and runs it with
     * JS_EvalFunction — the parser and source text never run, which is the point on MCU. The QuickJS
     * VM still interprets the bytecode (this is not the Flow B AOT compiler). The blob must come from
     * the SAME QuickJS build/version the host links. Only feed trusted input.
     *
     * @param[in] ctx       QuickJS context (bridge + host globals installed beforehand).
     * @param[in] bytecode  Bytecode bytes.
     * @param[in] length    Byte count.
     *
     * @return The evaluation result, or a JS exception value (check with JS_IsException). The caller
     *         owns the returned value and must JS_FreeValue it.
     */
    JSValue er_bridge_run_bytecode(JSContext* ctx, const uint8_t* bytecode, size_t length);

#ifdef __cplusplus
}
#endif

#endif
