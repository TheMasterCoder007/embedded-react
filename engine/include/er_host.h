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

#ifndef EMBEDDED_REACT_ER_HOST_H
#define EMBEDDED_REACT_ER_HOST_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C"
{
#endif

    /*----------------------------------------------------------------------------------------------------------------------
     - Types
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Pixel format of a source buffer handed to a backend blit (and of registered images).
     */
    typedef enum
    {
        ER_IMAGE_ARGB8888 = 0, /**< 32-bit premultiplied ARGB (0xAARRGGBB), 4 bytes per pixel. */
        ER_IMAGE_RGB565 = 1,   /**< 16-bit RGB565, 2 bytes per pixel; inherently fully opaque. */
    } ERImageFormat;

    struct ERRect; /* er_scene.h */

    /**
     * @brief Platform-supplied rendering callbacks.
     *
     * The host application fills this struct and passes it to er_set_backend().
     * fill_rect and copy_rect are required: er_set_backend() refuses a backend that leaves either
     * NULL, logs which one (not with ERUI_DIAGNOSTICS at 0, which builds no logging), and nothing
     * is drawn. Every other function pointer is optional.
     * A backend without blend_rect cannot anti-alias shapes: every soft edge the engine draws
     * (vector and arc coverage rows, gradients, shadows, transformed and translucent content) is
     * emitted as a premultiplied row through it, and is silently dropped when it is NULL.
     */
    typedef struct ERBackend
    {
        /** @brief Fill a solid-color rectangle. argb is straight-alpha ARGB8888. Required. */
        void (*fill_rect)(uint32_t argb, int x, int y, int w, int h, void* ctx);

        /** @brief Copy a premultiplied ARGB8888 buffer into the framebuffer. Required: anti-aliased text,
         *         images and rounded corners arrive here. */
        void (*copy_rect)(const void* src, int src_stride_bytes, int x, int y, int w, int h, void* ctx);

        /** @brief Blend a premultiplied ARGB8888 buffer into the framebuffer at the given global alpha.
         *         May be NULL, at the cost of every soft edge — see the note above. */
        void (*blend_rect)(const void* src, int src_stride_bytes, uint8_t alpha, int x, int y, int w, int h, void* ctx);

        /** @brief Block until the hardware has finished consuming the last frame. May be NULL. */
        void (*wait)(void* ctx);

        /** @brief Signal that a new frame is ready for display. May be NULL. */
        void (*frame_ready)(void* ctx);

        /** @brief Opaque context pointer forwarded to every callback. */
        void* context;

        /*------------------------------------------------------------------------------------------------
         - Banded rendering (optional). A backend with no RAM for a full framebuffer keeps only a small
           band buffer of `band_height` rows and relies on the panel's own GRAM to retain the rest of the
           frame. When band_height > 0 the engine renders each commit's damage region as horizontal
           strips: for every strip it calls band_begin(), emits the (Y-translated) fill/copy/blend ops for
           that strip into the band buffer, then calls band_flush() to push it to the panel. The fill/copy/
           blend callbacks receive BAND-LOCAL Y (already offset by the strip's top), so the band buffer is
           a plain `screen_width x band_height` surface. Leave band_height = 0 (and these NULL) for the
           classic full-framebuffer path — the engine behaviour is then unchanged.
         ------------------------------------------------------------------------------------------------*/

        /** @brief Rows per band buffer; > 0 enables banded rendering. 0 = full-framebuffer mode. */
        int band_height;

        /** @brief Begin a strip [x,y,w,h] (screen space): clear the band buffer, remember the rect. */
        void (*band_begin)(int x, int y, int w, int h, void* ctx);

        /** @brief Flush the strip begun by band_begin() to the panel (convert + DMA). */
        void (*band_flush)(void* ctx);

        /*------------------------------------------------------------------------------------------------
         - Format-aware opaque copy (optional). The engine hands a KNOWN-FULLY-OPAQUE source buffer to
           the backend in its registered pixel format, as one call for the whole rect. Contract:
             * fmt names src's pixel layout; src_stride_bytes is the row stride in BYTES of that format.
             * The callback may be invoked with ER_IMAGE_ARGB8888 or ER_IMAGE_RGB565; implementations must
               handle both (ARGB sources may be forwarded to copy_rect).
             * Every source pixel is opaque — the engine only routes buffers its registration-time scan
               (or the format itself, for RGB565) proved opaque. Replace destination pixels outright:
               no per-pixel alpha inspection, no read-modify-write, no opacity pre-scan needed.
             * Coordinates match the other blit callbacks: in banded mode, y is band-local (already
               offset by the strip's top).
             * On DMA2D-class hardware this maps to a single M2M(_PFC) transfer (e.g. FGPFCCR color
               mode RGB565 with an ARGB8888/RGB565 output); on an RGB565 framebuffer a 565 source is
               a plain row memcpy.
           Leave NULL to keep the classic path: the engine expands non-ARGB sources on the CPU and
           emits ARGB8888 through copy_rect — behaviour is then unchanged.
         ------------------------------------------------------------------------------------------------*/

        /** @brief Copy a fully opaque src in the given format into the framebuffer (replace). */
        void (*copy_rect_format)(
            const void* src, int src_stride_bytes, ERImageFormat fmt, int x, int y, int w, int h, void* ctx);

        /*------------------------------------------------------------------------------------------------
         - Banded rendering by pixel budget (optional). For a backend whose band buffer can take a strip
           of any shape, such as one that copies strips into a framebuffer. With band_pixels > 0 the
           engine bands each damage rect on its own: a strip is as wide as its rect and as tall as fits
           in band_pixels, so a small change costs its own area and a narrow rect takes few strips.
           band_begin() gets the strip's rect, and the blit callbacks get coordinates local to the strip
           in BOTH axes, so the band buffer is a plain `w x h` surface with a row pitch of `w`.
           band_begin() need not clear the buffer: the engine draws every pixel of each strip.
           band_pixels must be at least the screen width; band_height is ignored. Both band_begin()
           and band_flush() are required: without them band_pixels is ignored.
         ------------------------------------------------------------------------------------------------*/

        /** @brief Pixels in the band buffer; > 0 enables banded rendering with strips of any shape. */
        int band_pixels;

        /*------------------------------------------------------------------------------------------------
         - Page-flip copy (optional). With er_set_display_buffer_count() above 1, the buffer about to be
           drawn is missing every change made since it was last drawn. With this hook the engine has the
           backend copy those rects from the buffer presented last, then renders only the commit's own
           changes. A commit that changes nothing copies and paints nothing, so a one-off change is
           rendered once, not once per buffer. The backend owns the buffers and picks the source: the
           one that was the target before the last er_display_present(). Rects are logical and never
           overlap. What the commit is about to repaint is left out of them, so an animation is not
           copied and then repainted. The copy must not count as painting, or every change would
           cause a second flip. Leave NULL when the buffers cannot be read back: the
           engine then re-renders what each buffer missed.
         ------------------------------------------------------------------------------------------------*/

        /** @brief Copy these rects from the buffer presented last into the buffer about to be drawn. */
        void (*buffer_sync)(const struct ERRect* rects, int count, void* ctx);

        /*------------------------------------------------------------------------------------------------
         - Scroll by moving pixels (optional). When one ScrollView's offset is all that moved its
           content, the engine has the backend move the frame it already drew: every pixel p of `area`
           whose source p - (dx, dy) is also in `area` takes that source's value from the frame presented
           last. The rest of `area` (the strip the move exposed) is left alone: the engine draws it, and
           whatever does not move with the content, as usual. A scroll then costs a copy and a strip,
           not a repaint of the viewport. With one framebuffer the source is the buffer itself, and the
           move must be safe for the overlap. With er_set_display_buffer_count() above 1 it is the
           buffer presented last, as for buffer_sync, which must be set too. Unlike buffer_sync the move
           changes what is on screen, so a backend that presents only what was painted counts the area
           as painted. The area can take in the rect of er_set_reserved_rect(): a host that draws
           there puts its pixels back after the move. Leave NULL to have scrolls repainted. A backend
           that bands sets it only when its strips go into a framebuffer it can move pixels in: the
           exposed strip is then drawn through the band as any other damage is.
         ------------------------------------------------------------------------------------------------*/

        /** @brief Fill `area` with the last frame's pixels moved by (dx, dy); see above. */
        void (*buffer_scroll)(const struct ERRect* area, int dx, int dy, void* ctx);
    } ERBackend;

    /**
     * @brief Phase of a touch event reported to the renderer.
     */
    typedef enum
    {
        ER_TOUCH_DOWN,   /**< Finger made contact with the screen. */
        ER_TOUCH_MOVE,   /**< Finger moved while in contact. */
        ER_TOUCH_UP,     /**< Finger lifted from the screen. */
        ER_TOUCH_CANCEL, /**< Touch sequence cancelled (e.g. system interrupt). */
    } ERTouchPhase;

    /*----------------------------------------------------------------------------------------------------------------------
     - Functions: Public
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Registers a platform render backend and initialises the font subsystem.
     *
     * Must be called once before any rendering or font loading.
     *
     * A backend with no fill_rect or no copy_rect is refused: the log function er_set_log() set is told
     * which one is missing, and the engine draws nothing until a complete backend is set. With
     * ERUI_DIAGNOSTICS at 0 the backend is refused the same way, with no log line.
     *
     * @param[in] backend  Pointer to the backend descriptor to activate.
     */
    void er_set_backend(const ERBackend* backend);

    /**
     * @brief Host-provided render workers for multi-core rendering (opt-in).
     *
     * @warning Experimental.
     *
     * The engine never creates threads. A host that wants the renderer to use extra cores
     * provides them here: worker 0 is always the thread that calls er_commit(), and workers
     * 1..count-1 are host-owned threads (e.g. pinned FreeRTOS tasks, pthreads) that sit idle
     * until dispatched. When the engine forks a render job it calls dispatch(k) for each extra
     * worker, runs its own share on the calling thread, then calls sync() to join.
     *
     * Contract:
     *  - dispatch(k): cause er_render_worker_execute(k) to be called as soon as possible on
     *    worker k's thread, then return without waiting for it.
     *  - sync(): return only after every er_render_worker_execute() call triggered since the
     *    previous sync() has returned. dispatch()/sync() must order memory like a semaphore
     *    (any real OS primitive does), so job state written before dispatch is visible to the
     *    worker and the worker's writes are visible after sync.
     *  - worker_id(): the calling thread's worker index — 0 for the render thread, k for the
     *    thread that services dispatch(k). Called from render code only (never from other
     *    threads). On core-pinned workers this can be as cheap as reading the core id.
     *
     * Ignored (single-core rendering) unless the engine was built with ERUI_RENDER_WORKERS
     * greater than 1; count is clamped to that build cap. Install before the first commit and
     * leave installed; pass NULL to return to single-core rendering.
     */
    typedef struct ERWorkers
    {
        int count;                               /**< Total workers including worker 0 (the render thread). */
        void (*dispatch)(int worker, void* ctx); /**< Signal worker k to run er_render_worker_execute(k). */
        void (*sync)(void* ctx);                 /**< Wait for all dispatched workers to finish. */
        int (*worker_id)(void);                  /**< Calling thread's worker index. */
        void* context;                           /**< Opaque host context passed to dispatch/sync. */
    } ERWorkers;

    /**
     * @brief Installs (or removes, with NULL) the host's render workers.
     *
     * A no-op in builds with ERUI_RENDER_WORKERS == 1 (the default): the renderer then always
     * runs single-core, exactly as if this function were never called.
     *
     * @warning Experimental.
     */
    void er_set_workers(const ERWorkers* workers);

    /**
     * @brief Runs the engine's pending render job share for worker k.
     *
     * Called by the HOST from worker k's thread in response to a dispatch(k) — never by
     * application code directly, and never for worker 0.
     *
     * @warning Experimental.
     */
    void er_render_worker_execute(int worker);

    /**
     * @brief Advances the renderer by one time step.
     *
     * Call this once per display refresh from the application main loop.
     *
     * @param[in] delta_ms  Milliseconds elapsed since the last call.
     */
    void er_tick(uint32_t delta_ms);

/** @brief er_next_frame_ms(): nothing is waiting, so no frame is needed until the host has something new. */
#define ER_NEXT_FRAME_NEVER UINT32_MAX

    /**
     * @brief Reports how long the host may wait before its next er_tick() and er_commit().
     *
     * For a host that sleeps between frames. Call it after the frame's er_commit() and er_tick(). It covers what
     * the engine runs by itself: a change waiting to be painted, animations, layout animations, scroll momentum,
     * a held press, the on-screen keyboard and the text cursor's blink. The time is counted from the last
     * er_tick(), and the tick that follows the wait is given the whole time that passed.
     *
     * Anything the host does to the scene or the input (er_touch(), a prop set) can bring the next frame
     * forward, so ask again after it. A host woken early by a touch calls er_tick() with the time it slept
     * before it hands the touch over, so what the touch starts is not given time it did not run for. A runtime's timers
     * are its own: ask it instead (erb_next_frame_ms(), er_runtime_next_frame_ms()), and it asks the engine.
     *
     * @return 0 when a frame is due now, ER_NEXT_FRAME_NEVER when nothing is waiting, otherwise the
     *         milliseconds until the next frame is due.
     */
    uint32_t er_next_frame_ms(void);

    /**
     * @brief Delivers a touch event to the renderer's input subsystem.
     *
     * Down, up and cancel are dispatched immediately. Moves are COALESCED: the renderer keeps only the
     * newest one per finger and dispatches it once per frame, at the top of er_commit() (and, on hosts
     * running the QuickJS bridge, at the top of the frame pump, which comes first). Call this as often
     * as the panel or window system reports — a drag then costs one handler run per frame instead of
     * one per sample, and the sample that survives is the newest, which is the one the frame paints.
     * A move that repeats the last dispatched position is dropped entirely, so a finger held still
     * costs nothing. Use er_set_touch_coalescing() to opt out.
     *
     * @param[in] finger_id  Finger index (0 for single-touch devices).
     * @param[in] phase      Phase of the touch event.
     * @param[in] x          X coordinate of the touch point in framebuffer pixels.
     * @param[in] y          Y coordinate of the touch point in framebuffer pixels.
     */
    void er_touch(uint8_t finger_id, ERTouchPhase phase, int x, int y);

    /**
     * @brief Dispatches the newest pending touch-move for every finger right now.
     *
     * er_commit() already does this at the top of each frame, so a normal host loop never needs to
     * call it. Reach for it when input must land at a different point than the commit — a host that
     * runs its own logic between polling the panel and committing, or a test driving a drag one
     * synthetic frame at a time. Doing nothing when nothing is pending, it is safe to call anywhere.
     */
    void er_flush_touch(void);

    /**
     * @brief Reports whether er_flush_touch() has anything to dispatch.
     *
     * Answers "will flushing run a handler?" without running one, for a host that wants to prepare
     * for the JS a flush is about to trigger (the QuickJS bridge uses it to decide whether the frame
     * is worth opening a React batch for). Cheap: a scan of the per-finger parked slots.
     *
     * A finger held still answers false. Its panel keeps reporting moves, but each one repeats the
     * position already dispatched and the flush drops it, so nothing would run.
     *
     * @return true when at least one finger has a move waiting that would be dispatched.
     */
    bool er_has_pending_touch(void);

    /**
     * @brief Turns touch-move coalescing on or off (on by default).
     *
     * Off restores the pre-coalescing behaviour: every move passed to er_touch() is
     * dispatched as it arrives. That is what a host capturing freehand input wants, and it costs a
     * full handler run (and React render) per sample. Anything already pending is flushed first.
     *
     * @param[in] enabled  true to coalesce moves to one per frame, false to dispatch every move.
     */
    void er_set_touch_coalescing(bool enabled);

/** @brief Keycode for the Backspace key. */
#define ER_KEY_BACKSPACE 8U
/** @brief Keycode for the Return / Enter key. */
#define ER_KEY_RETURN 13U
/** @brief Keycode for the Escape key. */
#define ER_KEY_ESCAPE 27U
/** @brief Keycode for the Delete key (forward-delete). */
#define ER_KEY_DELETE 127U
/** @brief Keycodes for the cursor keys. They are Unicode private-use values, so no character has them. */
#define ER_KEY_LEFT 0xE000U
#define ER_KEY_RIGHT 0xE001U
#define ER_KEY_HOME 0xE002U
#define ER_KEY_END 0xE003U

    /**
     * @brief Delivers a keyboard event to the currently focused TextInput node.
     *
     * When a TextInput is focused (via er_text_input_focus()), calling this function
     * inserts utf8_char at the cursor (for printable characters), or processes
     * control codes such as ER_KEY_BACKSPACE and ER_KEY_RETURN. ER_KEY_LEFT, ER_KEY_RIGHT,
     * ER_KEY_HOME and ER_KEY_END move the cursor.
     *
     * @param[in] keycode    Key code (use ER_KEY_* macros for control keys, or 0 for
     *                       pure UTF-8 character input).
     * @param[in] utf8_char  Null-terminated UTF-8 encoded character to insert, or NULL
     *                       for pure control keys (ER_KEY_BACKSPACE, ER_KEY_RETURN, …).
     */
    void er_key(uint32_t keycode, const char* utf8_char);

    /**
     * @brief Where er_focus_move() takes the focus.
     */
    typedef enum
    {
        ER_FOCUS_NEXT,     /**< The next focusable node in tree order, back to the first after the last. */
        ER_FOCUS_PREVIOUS, /**< The one before, back to the last after the first. */
        ER_FOCUS_UP,       /**< The nearest focusable node above the focused one. */
        ER_FOCUS_DOWN,     /**< The nearest one below. */
        ER_FOCUS_LEFT,     /**< The nearest one to the left. */
        ER_FOCUS_RIGHT,    /**< The nearest one to the right. */
    } ERFocusMove;

    /**
     * @brief Moves the focus, for a device driven by keys or a rotary encoder.
     *
     * With nothing focused, any move focuses the first focusable node (the last for ER_FOCUS_PREVIOUS).
     * A directional move with nothing in that direction leaves the focus where it is. The focused node
     * is scrolled into view at the next er_commit().
     *
     * The focus ring is hidden until the first er_focus_move() or er_focus_activate(), and again after a
     * touch. A call that finds a focused node with its ring hidden only shows the ring.
     *
     * While a node is being edited (see er_focus_activate()), a move changes it and the focus stays:
     * ER_FOCUS_NEXT, ER_FOCUS_RIGHT and ER_FOCUS_UP raise a Dial by its step, the others lower it. A
     * ScrollView scrolls along the move, with ER_FOCUS_NEXT and ER_FOCUS_PREVIOUS on the axis it can scroll.
     *
     * @param[in] move  Where to go.
     *
     * @return true when the focus moved, its ring was shown, or the edited node changed.
     */
    bool er_focus_move(ERFocusMove move);

    /**
     * @brief Activates the focused node: the select key, or a press of the encoder.
     *
     * A node with press handlers gets ER_EVENT_PRESS_IN, ER_EVENT_PRESS_OUT and ER_EVENT_PRESS, and a
     * Switch toggles as a tap would. An adjustable Dial or a ScrollView starts being edited, and the next
     * activation ends it; a range Dial edits its low end, then its high end, then ends. With nothing
     * focused, the first focusable node takes the focus.
     *
     * @return true when something was activated, focused or shown.
     */
    bool er_focus_activate(void);

#ifdef __cplusplus
}
#endif

#endif
