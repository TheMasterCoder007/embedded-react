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

#ifndef EMBEDDED_REACT_RENDERER_INTERNAL_H
#define EMBEDDED_REACT_RENDERER_INTERNAL_H

#include "er_host.h"
#include "er_scene.h" /* ER_DEG2RAD / ER_RAD2DEG — the ABI's angle units */

#include <math.h>
#include <stdbool.h>
#include <stdint.h>

/* Forward declaration (full definition in er_node_internal.h) */
struct ERNode;

/* Keeps a helper's stack frame out of its caller's: a large buffer in a rarely taken path must not be
 * folded into a frame that is live on every call. noclone stops GCC duplicating it per call site. */
#if defined(__clang__)
#define ER_NOINLINE __attribute__((noinline))
#elif defined(__GNUC__)
#define ER_NOINLINE __attribute__((noinline, noclone))
#else
#define ER_NOINLINE
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Shared render math
 *
 * Small helpers the rasterizers must agree on exactly, rather than each keeping its own copy: two paths that
 * quantize the same angle differently leave a seam where they meet, and two spellings of the same pixel scale
 * invite reaching for the wrong one.
 ---------------------------------------------------------------------------------------------------------------------*/

#define ER_PI 3.14159265358979323846f
#define ER_HALF_PI 1.57079632679489661923f

/** @brief Below this magnitude in BOTH arguments, atan2 has no defined direction and answers 0. */
#define ER_ATAN2_DEGENERATE_EPSILON 1e-12f

/** @brief Polynomial coefficients of er_fast_atan2(), highest power first. */
#define ER_ATAN2_POLY_A 0.0464964749f
#define ER_ATAN2_POLY_B 0.15931422f
#define ER_ATAN2_POLY_C 0.327622764f

/** @brief Full scale of an 8-bit colour channel. */
#define ER_CHANNEL_MAX 255U

/** @brief Added before dividing by ER_CHANNEL_MAX so the result rounds to nearest. */
#define ER_CHANNEL_ROUND 127U

/** @brief ER_CHANNEL_MAX as a float, for turning a 0-1 coverage into a channel value. */
#define ER_CHANNEL_MAX_FLOAT 255.0f

/** @brief An alpha or coverage of this value draws at full strength. */
#define ER_ALPHA_OPAQUE 255U

/**
 * @brief Scales a PREMULTIPLIED ARGB8888 pixel by an 8-bit coverage.
 *
 * All four channels scale, not just alpha: the value is premultiplied, so leaving the colour channels alone
 * would brighten the fringe instead of fading it. For a STRAIGHT-alpha colour use the alpha-only variant in
 * rrect.c instead — applying this one to a straight-alpha pixel darkens it.
 *
 * @param[in] pixel     Premultiplied ARGB8888 pixel.
 * @param[in] coverage  Coverage in [0, 255].
 *
 * @return The pixel scaled by coverage/255, still premultiplied.
 */
static inline uint32_t er_px_scale_premul(uint32_t pixel, uint32_t coverage)
{
    if (coverage >= ER_ALPHA_OPAQUE)
    {
        return pixel;
    }
    const uint32_t alpha = (((pixel >> 24) & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    const uint32_t red = (((pixel >> 16) & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    const uint32_t green = (((pixel >> 8) & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    const uint32_t blue = ((pixel & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    return (alpha << 24) | (red << 16) | (green << 8) | blue;
}

/**
 * @brief atan2 approximation (max error ~0.0015 rad) for the per-pixel conic samplers. Range (-PI, PI].
 *
 * Shared by the arc widget's analytic sector and the vector rasterizer's conic gradient so both quantize an
 * angle to the same colour-LUT entry — an arc gradient and a vector gradient covering the same pixels would
 * otherwise meet on a visible seam. Same argument order as atan2f(y, x). Avoids the soft-float atan2f call
 * on the per-pixel path; the LUT's own ~1.4-degree steps swallow the error.
 *
 * @param[in] y  Numerator (as for atan2f).
 * @param[in] x  Denominator (as for atan2f).
 *
 * @return The angle in radians.
 */
static inline float er_fast_atan2(float y, float x)
{
    const float abs_x = fabsf(x), abs_y = fabsf(y);
    if (abs_x < ER_ATAN2_DEGENERATE_EPSILON && abs_y < ER_ATAN2_DEGENERATE_EPSILON)
    {
        return 0.0f;
    }
    const float ratio = (abs_x > abs_y) ? (abs_y / abs_x) : (abs_x / abs_y); /* ratio in [0,1] */
    const float ratio_squared = ratio * ratio;
    float angle =
        ((-ER_ATAN2_POLY_A * ratio_squared + ER_ATAN2_POLY_B) * ratio_squared - ER_ATAN2_POLY_C) * ratio_squared * ratio
        + ratio; /* atan(ratio) */
    if (abs_y > abs_x)
    {
        angle = ER_HALF_PI - angle;
    }
    if (x < 0.0f)
    {
        angle = ER_PI - angle;
    }
    if (y < 0.0f)
    {
        angle = -angle;
    }
    return angle;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Render workers
 ---------------------------------------------------------------------------------------------------------------------*/

/* Maximum number of render workers this build supports. Every module that keeps mutable state
 * during a render pass holds it in a per-worker context array of this size, indexed by
 * er_render_worker_id(), so N workers can render disjoint screen regions concurrently without
 * sharing state. The default of 1 IS the single-core engine: the arrays have one element, the
 * worker id is the constant 0, and the compiler folds every context access back to the same
 * static addressing as before the contexts existed. */
#ifndef ERUI_RENDER_WORKERS
#define ERUI_RENDER_WORKERS 1
#endif

/**
 * @brief Returns the id of the render worker executing the current code, in [0, ERUI_RENDER_WORKERS).
 *
 * Single-worker builds (the default) always return 0 — a compile-time constant, so per-worker
 * context lookups cost nothing. Multi-worker builds resolve it through the host-installed
 * worker_id hook (see ERWorkers); with no workers installed it is still 0.
 */
#if ERUI_RENDER_WORKERS > 1
int er_render_worker_id(void);
#else
static inline int er_render_worker_id(void)
{
    return 0;
}
#endif

/**
 * @brief Number of render workers a fork-join would use right now: the installed count clamped
 *        to the ERUI_RENDER_WORKERS build cap, or 1 when no workers are installed.
 */
int er_render_workers_active(void);

/**
 * @brief One worker's share of a forked render job.
 *
 * @param[in] worker        This worker's id in [0, worker count) — also the index of its per-worker contexts.
 * @param[in] job_argument  The job argument passed to er_parallel_for.
 */
typedef void (*ERParallelFn)(int worker, void* job_argument);

/**
 * @brief Runs job once per active render worker and returns when every call has finished.
 *
 * Worker 0's share runs on the calling thread; remote workers are signalled FIRST (signalling
 * the calling core's share first would let it preempt the dispatch loop and serialize the whole
 * job — measured on hardware). With one active worker (the default build, no workers installed,
 * or a call from inside a worker) this is exactly job(0, job_argument) — no locks, no signalling.
 */
void er_parallel_for(ERParallelFn job, void* job_argument);

/**
 * @brief Number of commits rendered via the sliced parallel fork since boot.
 *
 * Diagnostic: lets hosts and tests confirm multi-core rendering is actually engaging (the fork
 * skips small damage regions and parallel-unsafe scenes).
 */
uint32_t er_parallel_frames(void);

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Returns the currently active render backend.
 *
 * @return Pointer to the active ERBackend, or NULL if none has been set.
 */
const ERBackend* er_backend(void);

/**
 * @brief Pushes a new clip rectangle, intersected with any currently active clip.
 *
 * All subsequent er_blit_fill / er_blit_copy / er_blit_blend calls are scissored to the
 * intersection of every pushed clip rectangle.  Calls must be balanced with er_pop_clip_rect().
 * Once the stack is full a push is not applied, but it is still counted, so its matching pop
 * leaves every outer clip in place.
 *
 * @param[in] x       Left edge of the clip rectangle.
 * @param[in] y       Top edge of the clip rectangle.
 * @param[in] width   Width of the clip rectangle in pixels.
 * @param[in] height  Height of the clip rectangle in pixels.
 */
void er_push_clip_rect(int x, int y, int width, int height);

/**
 * @brief Pushes a clip rectangle with rounded corners, intersected with any currently active clip.
 *
 * As er_push_clip_rect(), and blits are also cut at each corner arc, with the anti-aliased edge a rounded
 * fill of the same box and radii has.  Balance with er_pop_clip_rect().  A capture begun with
 * er_push_clip_reset() leaves the corners out along with the rect, until it is popped.
 *
 * @param[in] x                    Left edge of the clip rectangle.
 * @param[in] y                    Top edge of the clip rectangle.
 * @param[in] width                Width of the clip rectangle in pixels.
 * @param[in] height               Height of the clip rectangle in pixels.
 * @param[in] radius_top_left      Top-left corner radius; clamped as er_rrect_clamp_radii() does.
 * @param[in] radius_top_right     Top-right corner radius.
 * @param[in] radius_bottom_right  Bottom-right corner radius.
 * @param[in] radius_bottom_left   Bottom-left corner radius.
 */
void er_push_clip_rounded(int x,
                          int y,
                          int width,
                          int height,
                          int radius_top_left,
                          int radius_top_right,
                          int radius_bottom_right,
                          int radius_bottom_left);

/**
 * @brief Narrows a rect to its rows that no rounded corner of the clips in effect cuts.
 *
 * On the rows left the clip is a plain rect, so a pixel is either drawn or not.  On the rows taken away a
 * corner blends its edge pixels, and what is painted under them shows through: nothing there hides
 * another paint whole.
 *
 * @param[in]     x       Rect left edge; the rect lies inside the clip.
 * @param[in,out] y       Rect top edge.
 * @param[in]     width   Rect width.
 * @param[in,out] height  Rect height; 0 when no row is left.
 *
 * @return false when no corner reaches the rect, which is left as it was.
 */
bool er_clip_square_rows(int x, int* y, int width, int* height);

/**
 * @brief Pops the most recently pushed clip rectangle.
 *
 * After this call the previous clip (or no clip, if the stack is now empty) is restored.
 */
void er_pop_clip_rect(void);

/**
 * @brief Pushes a full-extent clip entry WITHOUT intersecting the current top of stack.
 *
 * Used by offscreen source captures (transform subtree render) that must rasterise the whole
 * subtree regardless of outer scissors — the captured output is clipped by the restored stack
 * when it is blended out.  Balance with er_pop_clip_rect().  Like er_push_clip_rect(), a push at
 * a full stack is counted but not applied.
 */
void er_push_clip_reset(void);

/**
 * @brief Sets the current band strip (banded rendering): screen rows [origin_y, origin_y + height).
 *
 * Applied only at the backend-emit boundary — each backend blit is clamped to these rows and its Y
 * translated to the 0-origin band buffer. Deliberately NOT a clip-stack entry, so offscreen-scratch
 * (transform / opacity) source rendering stays complete across strip seams. Set before rendering a
 * strip; call er_set_band(0, 0) afterwards to disable (the full-framebuffer path).
 *
 * @param[in] origin_y  Screen-space top row of the strip (subtracted from blit destinations).
 * @param[in] height    Strip height in rows; 0 disables banding.
 */
void er_set_band(int origin_y, int height);

/**
 * @brief Reports whether the backend bands by pixel budget: band_pixels with both strip hooks.
 *
 * Without band_begin and band_flush the strips would have nowhere to go, so band_pixels is then ignored.
 *
 * @param[in] backend  Backend to test; may be NULL.
 *
 * @return true when damage rects are drawn through strips of their own.
 */
static inline bool er_backend_bands_by_pixels(const ERBackend* backend)
{
    return backend && backend->band_pixels > 0 && backend->band_begin && backend->band_flush;
}

/**
 * @brief Sets a band strip narrower than the screen: er_set_band() plus a column range.
 *
 * Blits are clamped to the strip's columns too, and reach the backend strip-local in both axes, so its
 * band buffer is a plain width x height surface.
 *
 * @param[in] origin_x  Screen-space left column of the strip.
 * @param[in] origin_y  Screen-space top row of the strip.
 * @param[in] width     Strip width in columns; 0 leaves columns alone, as er_set_band() does.
 * @param[in] height    Strip height in rows; 0 disables banding.
 */
void er_set_band_rect(int origin_x, int origin_y, int width, int height);

/**
 * @brief Reports the active band strip, if any (used by render_tree to cull subtrees off-strip).
 *
 * @param[out] origin_y  Strip top (may be NULL).
 * @param[out] height    Strip height (may be NULL).
 *
 * @return true if a band strip is active (height > 0); false in full-framebuffer mode.
 */
bool er_band_active(int* origin_y, int* height);

/**
 * @brief Reports the rows a draw can reach while a band strip is being emitted.
 *
 * False when no strip is active, or when draws are being captured into a scratch layer, which must stay whole.
 * A renderer that works row by row can skip the rows outside [@p top, @p bottom).
 *
 * @param[out] top     First screen row of the strip.
 * @param[out] bottom  One past the strip's last screen row.
 *
 * @return true when only those rows reach the backend.
 */
bool er_band_emit_rows(int* top, int* bottom);

/**
 * @brief Reads the current (top-most) scissor clip rectangle.
 *
 * @param[out] x       Left edge (may be NULL).
 * @param[out] y       Top edge (may be NULL).
 * @param[out] width   Width (may be NULL).
 * @param[out] height  Height (may be NULL).
 *
 * @return true and fills the outputs when a clip is active; false when the stack is empty (no clip).
 */
bool er_get_clip_rect(int* x, int* y, int* width, int* height);

/**
 * @brief Forces a full-screen repaint (no damage clipping) instead of an incremental one.
 *
 * Call after anything that invalidates what the display already holds — e.g. installing a new render
 * backend — so the next commit fully redraws rather than only the changed region. With
 * er_set_display_buffer_count() above 1 this marks EVERY rotating buffer as owing a full frame, so
 * each one redraws the next time it comes round, not just the one about to be rendered.
 */
void er_force_full_repaint(void);

/** @brief Draws the error screen over the whole screen. er_commit() calls it while the screen is up. */
void er_error_screen_draw(void);

/**
 * @brief The panel size the error screen was shown at.
 *
 * @param[out] screen_width   Receives the width in pixels.
 * @param[out] screen_height  Receives the height in pixels.
 */
void er_error_screen_size(int* screen_width, int* screen_height);

/**
 * @brief Fills a rectangle with a solid ARGB color via the active backend.
 *
 * @param[in] argb    ARGB8888 color value (straight alpha).
 * @param[in] x       X coordinate of the rectangle's left edge.
 * @param[in] y       Y coordinate of the rectangle's top edge.
 * @param[in] width   Width of the rectangle in pixels.
 * @param[in] height  Height of the rectangle in pixels.
 */
void er_blit_fill(uint32_t argb, int x, int y, int width, int height);

/**
 * @brief Copies a region of pixels from a source buffer via the active backend.
 *
 * @param[in] source  Pointer to the source pixel buffer (ARGB8888, premultiplied).
 * @param[in] stride  Row stride of the source buffer in bytes.
 * @param[in] x       X coordinate of the destination rectangle.
 * @param[in] y       Y coordinate of the destination rectangle.
 * @param[in] width   Width of the region in pixels.
 * @param[in] height  Height of the region in pixels.
 */
void er_blit_copy(const void* source, int stride, int x, int y, int width, int height);

/**
 * @brief Copies a KNOWN-FULLY-OPAQUE source buffer in the given pixel format via the active backend.
 *
 * The caller guarantees every source pixel is opaque (the image registry's registration-time scan,
 * or the format itself for RGB565). When the backend provides copy_rect_format and no engine-side
 * compositing is pending (no inherited draw alpha, no scratch capture), the buffer is handed
 * through in its source format as ONE backend call for the whole rect — on DMA2D-class hardware
 * a single M2M(_PFC) transfer.
 *
 * @param[in] source  Pointer to the source pixel buffer in @p format layout.
 * @param[in] stride  Row stride of the source buffer in bytes (of @p format).
 * @param[in] format  Pixel format of source.
 * @param[in] x       X coordinate of the destination rectangle.
 * @param[in] y       Y coordinate of the destination rectangle.
 * @param[in] width   Width of the region in pixels.
 * @param[in] height  Height of the region in pixels.
 *
 * @return true when the blit was fully handled (including "fully clipped, nothing to draw").
 *         false only when format != ER_IMAGE_ARGB8888 and the format-aware backend path is unavailable
 *         (no copy_rect_format backend, scratch capture, or inherited alpha) — the caller must then
 *         expand rows on the CPU and emit them through er_blit_copy/er_blit_blend.
 */
bool er_blit_copy_fmt(const void* source, int stride, ERImageFormat format, int x, int y, int width, int height);

/**
 * @brief Blends a source buffer onto the framebuffer at a given global opacity via the active backend.
 *
 * @param[in] source  Pointer to the source pixel buffer (ARGB8888, premultiplied).
 * @param[in] stride  Row stride of the source buffer in bytes.
 * @param[in] alpha   Global opacity (0 = fully transparent, 255 = fully opaque).
 * @param[in] x       X coordinate of the destination rectangle.
 * @param[in] y       Y coordinate of the destination rectangle.
 * @param[in] width   Width of the region in pixels.
 * @param[in] height  Height of the region in pixels.
 */
void er_blit_blend(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height);

/**
 * @brief Clears every worker's backend-blit accounting accumulators (er_perf instrumentation).
 *
 * The compositor calls this when the RASTER phase opens, so whatever accumulates until
 * er_blit_perf_collect() is exactly that commit's backend-blit cost — anything a host draws
 * directly between commits (e.g. the perf overlay panel itself) is discarded here instead of
 * being mis-billed to the next frame's raster phase.
 *
 * Call only while no render workers are in flight (worker accumulators are touched unlocked).
 */
void er_blit_perf_reset(void);

/**
 * @brief Sums every worker's backend-blit accounting since the last er_blit_perf_reset().
 *
 * Reports the time spent inside backend blit callbacks (CPU time, summed across workers) and the
 * pixels handed to them (each call's final post-clip width * height). Both read 0 when ERUI_PERF_STATS is
 * compiled out, and the time alone reads 0 when no er_perf clock is installed.
 *
 * Call only from the commit thread after the render passes have joined.
 *
 * @param[out] microseconds  Receives the summed callback time in microseconds. May be NULL.
 * @param[out] pixels        Receives the summed pixel count. May be NULL.
 */
void er_blit_perf_collect(uint32_t* microseconds, uint32_t* pixels);

/**
 * @brief Sets the inherited draw alpha multiplied into every subsequent blit.
 *
 * Used by the compositor's graceful-degradation path: when a translucent group cannot be
 * composited through a scratch slot, its opacity is instead multiplied into each primitive
 * draw (exact wherever siblings don't overlap). Offscreen captures reset this to 255 for
 * the duration of the capture and re-apply it when the captured buffer is blended out.
 *
 * @param[in] alpha  Draw alpha 0–255 (255 = no dimming, the default).
 */
void er_set_draw_alpha(uint8_t alpha);

/**
 * @brief Returns the current inherited draw alpha (255 when no dimming is active).
 */
uint8_t er_get_draw_alpha(void);

/**
 * @brief Redirects all subsequent blit calls into an off-screen ARGB8888 scratch buffer.
 *
 * After this call er_blit_fill / er_blit_copy / er_blit_blend write pixel data into buffer
 * rather than forwarding to the real backend.  Call er_scratch_end() to restore normal
 * routing.  buffer must remain valid until er_scratch_end() is called.
 *
 * @param[in] buffer    Scratch buffer; width × height premultiplied ARGB8888 pixels, row-major.
 * @param[in] width     Buffer width in pixels.
 * @param[in] height    Buffer height in pixels.
 * @param[in] origin_x  World-space X coordinate that maps to buffer column 0.
 * @param[in] origin_y  World-space Y coordinate that maps to buffer row 0.
 */
void er_scratch_begin(uint32_t* buffer, int width, int height, int origin_x, int origin_y);

/**
 * @brief Clears scratch redirection, restoring blit routing to the real framebuffer.
 */
void er_scratch_end(void);

/**
 * @brief Whether blits are being captured into a scratch buffer (between er_scratch_begin and er_scratch_end).
 *
 * A capture composites with its own rounding, so a primitive that swaps one kind of blit for another to
 * save backend calls keeps its plain path while this holds.
 */
bool er_scratch_active(void);

/**
 * @brief Advances the renderer's internal time counter by delta_ms milliseconds.
 *
 * Called from er_tick() on each frame. The accumulated value is
 * returned by er_now_ms().
 *
 * @param[in] delta_ms  Milliseconds elapsed since the last tick.
 */
void er_clock_tick(uint32_t delta_ms);

/**
 * @brief Advances active native animations by delta_ms milliseconds.
 *
 * @param[in] delta_ms  Milliseconds elapsed since the last tick.
 */
void er_animation_tick(uint32_t delta_ms);

/**
 * @brief Time until a native animation next moves: 0 while one runs, the shortest delay left while all of them
 *        wait, ER_NEXT_FRAME_NEVER with none.
 */
uint32_t er_animation_next_frame_ms(void);

/**
 * @brief Clears all native animations, animation groups, and Animated.Values back to empty.
 *
 * Part of er_reset(); drops every running animation and frees every value/binding slot.
 */
void er_animation_reset(void);

/**
 * @brief Reports the animation pools' sizes (part of er_pool_limits()).
 *
 * @param[out] limits  Receives animations, animation_groups, group_entries, animation_values and value_bindings.
 */
void er_animation_pool_limits(ERPoolLimits* limits);

/**
 * @brief Re-applies the current value of every ERAnimationValue bound to this node.
 *
 * Call after er_node_set_props so a declarative prop update does not clobber a native-driver
 * animation — setProps writes the static value, then this restores the animated one in the same
 * commit. No-op for nodes with no animated bindings.
 *
 * @param[in] node  Node whose animated-bound props should be restored.
 */
void er_animation_reapply_bound(struct ERNode* node);

/**
 * @brief Removes every ERAnimationValue binding that targets the given node tag.
 *
 * Call from er_node_destroy: the destroyed node's tag is recycled by the node pool, so any binding left
 * pointing at it would drive whatever node next reuses the tag (a value pushing its float to the wrong
 * element). No-op when nothing is bound to the tag.
 *
 * @param[in] node_tag  Tag of the node being destroyed.
 */
void er_animation_unbind_node(uint16_t node_tag);

/**
 * @brief Stops every animation started against the given node tag (er_animation_start), and any group holding it.
 *
 * The other half of er_animation_unbind_node, which covers only ERAnimationValue bindings. Call from
 * er_node_destroy: er_animation_tick drops an animation whose node has gone, but only while the tag is still
 * on the free list — the next er_node_create recycles it, and an animation left pointing at it then
 * drives the new node instead (an <ActivityIndicator> unmounted mid-spin makes a plain View rotate).
 * Fires no completion callback; see the implementation for why. No-op when nothing targets the tag.
 *
 * @param[in] node_tag  Tag of the node being destroyed.
 */
void er_animation_cancel_node(uint16_t node_tag);

/**
 * @brief Stops any layout animation interpolating the given node tag.
 *
 * The er_layout_animation_tick half of the same recycled-tag hazard er_animation_cancel_node covers. Call from
 * er_node_destroy. No-op when the tag has no layout animation.
 *
 * @param[in] node_tag  Tag of the node being destroyed.
 */
void er_layout_animation_cancel_node(uint16_t node_tag);

/**
 * @brief Advances all active layout animations by delta_ms milliseconds.
 *
 * Updates node->animated for every node with a running layout animation and marks
 * it dirty so the next er_commit() re-renders it at the interpolated position.
 *
 * @param[in] delta_ms  Milliseconds elapsed since the last tick.
 */
void er_layout_animation_tick(uint32_t delta_ms);

/**
 * @brief Clears all running layout animations and any pending LayoutAnimation config.
 *
 * Part of er_reset().
 */
void er_layout_animation_reset(void);

/**
 * @brief Clears input gesture state.
 */
void er_input_reset(void);

/**
 * @brief Drops a node from every ancestor chain a touch dispatch is still walking. Called by er_node_destroy.
 *
 * The touch state holds nodes by ERNodeRef, which stops resolving on its own. A chain holds bare tags instead,
 * because its buffer is ERUI_MAX_NODES entries on the stack and a ref is four times the size.
 *
 * @param[in] tag  Tag of the node being destroyed.
 */
void er_input_forget_node(uint16_t tag);

/**
 * @brief Advances input gesture timers by delta_ms milliseconds.
 *
 * @param[in] delta_ms  Milliseconds elapsed since the last tick.
 */
void er_input_tick(uint32_t delta_ms);

/**
 * @brief Time until the input needs a tick: 0 with a move parked or a ScrollView coasting or easing, the time
 *        left before a held press becomes a long press, ER_NEXT_FRAME_NEVER otherwise.
 */
uint32_t er_input_next_frame_ms(void);

/**
 * @brief Time until the scene needs a commit: 0 with a change waiting to be painted or the keyboard sliding, the
 *        time left before the text cursor blinks or a held key repeats, ER_NEXT_FRAME_NEVER otherwise.
 */
uint32_t er_scene_next_frame_ms(void);

/**
 * @brief Dispatches a touch event into the scene event subsystem.
 *
 * @param[in] finger_id  Finger index (0 for single-touch devices).
 * @param[in] phase      Phase of the touch event.
 * @param[in] x          X coordinate of the touch point in framebuffer pixels.
 * @param[in] y          Y coordinate of the touch point in framebuffer pixels.
 */
void er_dispatch_touch(uint8_t finger_id, ERTouchPhase phase, int x, int y);

/**
 * @brief Accepts a touch event from the host, coalescing moves to one dispatch per frame.
 *
 * The entry point behind er_touch(). Down, up and cancel go straight through to
 * er_dispatch_touch(); a move is parked (replacing any earlier parked move for that finger) and
 * dispatched by the next er_input_flush_moves().
 *
 * @param[in] finger_id  Finger index (0 for single-touch devices).
 * @param[in] phase      Phase of the touch event.
 * @param[in] x          X coordinate of the touch point in framebuffer pixels.
 * @param[in] y          Y coordinate of the touch point in framebuffer pixels.
 */
void er_input_queue_touch(uint8_t finger_id, ERTouchPhase phase, int x, int y);

/**
 * @brief Turns a panel point into the logical point it shows, under the display rotation.
 *
 * @param[in,out] x  X coordinate: panel in, logical out.
 * @param[in,out] y  Y coordinate: panel in, logical out.
 */
void er_display_point_to_logical(int* x, int* y);

/**
 * @brief Dispatches every finger's parked touch-move (the frame boundary for input).
 *
 * Called at the top of er_commit(), and by the QuickJS bridge at the top of its frame pump so a
 * drag's state updates are already in the scene graph when that frame lays out. Idempotent: a
 * second call in the same frame, or a call with nothing parked, does nothing. A parked move whose
 * position equals the last dispatched one is dropped rather than dispatched.
 */
void er_input_flush_moves(void);

/**
 * @brief True when any finger has a parked move that er_input_flush_moves() would dispatch.
 *
 * Lets a caller know a flush will run JS before it runs one — the QuickJS bridge decides whether
 * the frame is worth opening a React batch for. A parked move that repeats the last dispatched
 * position does NOT count: the flush drops those, so it would run no handler.
 *
 * @return true if at least one finger would dispatch a move.
 */
bool er_input_has_pending_moves(void);

/**
 * @brief Enables or disables touch-move coalescing (enabled by default).
 *
 * With coalescing off, every move is dispatched as it arrives — the pre-coalescing behaviour, for a
 * host that needs every sample (freehand capture) and can pay for it. Disabling flushes anything
 * already parked.
 *
 * @param[in] enabled  true to coalesce moves to one dispatch per frame, false to dispatch each one.
 */
void er_input_set_move_coalescing(bool enabled);

/**
 * @brief Delivers a keyboard event to the currently focused TextInput node.
 *
 * Called by er_key(). Inserts utf8_char into the focused node's text
 * buffer, or processes control codes such as ER_KEY_BACKSPACE and ER_KEY_RETURN.
 *
 * @param[in] keycode    Control key code (ER_KEY_BACKSPACE, ER_KEY_RETURN, …), or 0.
 * @param[in] utf8_char  Null-terminated character to insert, or NULL for control keys.
 */
void er_text_input_key(uint32_t keycode, const char* utf8_char);

/**
 * @brief Moves the focused TextInput's cursor to the character boundary nearest a point.
 *
 * @param[in] node  The focused TextInput.
 * @param[in] x     The point's x in the space the node's computed box is in.
 * @param[in] y     The point's y in that space: it picks the line of a multiline input.
 */
void er_text_input_set_cursor_at(ERNode* node, int x, int y);

/**
 * @brief Scrolls the focused multiline TextInput with the finger that pressed it.
 *
 * @param[in] node     The node the finger pressed.
 * @param[in] delta_y  How far the finger has moved down since it pressed, in pixels.
 *
 * @return true when the input took the move: it has more lines than it shows and the finger has moved far enough.
 */
bool er_text_input_drag(ERNode* node, int delta_y);

/**
 * @brief Presses a node as a tap at its centre would: press in, press out, a Switch's toggle, press.
 *
 * @param[in] node  Node to press.
 */
void er_input_click(ERNode* node);

/** @brief The TextInput that has the keyboard focus, or NULL. */
ERNode* er_text_input_focused(void);

/** @brief er_focus_move() behind the error screen check. */
bool er_focus_nav_move(int move);

/** @brief er_focus_activate() behind the error screen check. */
bool er_focus_nav_activate(void);

/** @brief Takes the focus from a node that is not a TextInput, firing its blur. A TextInput keeps its own. */
void er_focus_release(void);

/** @brief A touch came down: the ring hides and a focused node that is not a TextInput loses the focus. */
void er_focus_touched(void);

/** @brief Remembers a node whose auto_focus prop was just set, for the next commit to focus. */
void er_focus_request(ERNode* node);

/** @brief Per-commit focus work, after layout: drops a focus that can no longer be held, gives a requested
 *         one, and scrolls the focused node into view. */
void er_focus_commit(void);

/**
 * @brief The ring to draw on a node, if it has the focus and its ring shows.
 *
 * @param[in]  node   Node being painted.
 * @param[out] color  Ring colour.
 * @param[out] width  Ring width in pixels.
 *
 * @return true when the node gets a ring.
 */
bool er_focus_ring(const ERNode* node, uint32_t* color, int* width);

/** @brief Forgets the focus. Part of er_reset(). */
void er_focus_reset(void);

/** @brief Fingers tracked at once. */
#define ER_MAX_TOUCHES 5U

/** @brief True when the software keyboard should be drawn (enabled + a TextInput is focused). */
bool er_keyboard_active(void);

/** @brief Draws the on-screen keyboard strip over the bottom of the screen (no-op when inactive). Honours
 *         the active clip / band, so it composites on top of the scene within the current repaint region. */
void er_keyboard_draw(int screen_width, int screen_height);

/** @brief Routes a touch to the on-screen keyboard. Returns true (consumed) when the keyboard is active and
 *         the point is inside its strip — a key DOWN types into the focused input and draws the key pressed
 *         until that finger lifts or leaves it; otherwise false. */
bool er_keyboard_dispatch_touch(uint8_t finger_id, ERTouchPhase phase, int x, int y);

/** @brief Repeats the character, backspace or cursor key a finger holds: after the config's delay, then at its
 * interval. */
void er_keyboard_tick(uint32_t delta_ms);

/** @brief Pixels the scene is shifted up for keyboard avoidance (0 when none); add to a touch Y for hit-testing. */
int er_keyboard_avoid_offset(void);

#endif
