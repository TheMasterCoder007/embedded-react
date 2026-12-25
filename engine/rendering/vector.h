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

#ifndef EMBEDDED_REACT_VECTOR_H
#define EMBEDDED_REACT_VECTOR_H

#include "er_diagnostics.h" /* ERUI_WARN_ONCE — the pool-overflow warnings below */
#include "er_scene.h"       /* ERVectorPaint + the ER_VECTOR_OP / _CAP / _JOIN / _FILL contract */

#include <stdbool.h>
#include <stdint.h>

/*
 * Vector rasterizer + the engine-owned op-tape/paint storage pool for ER_NODE_VECTOR nodes.
 * The op-tape/paint encoding is the public contract in er_scene.h; this header is internal to the
 * engine (included by the compositor), exposing the rasterizer and the per-node storage slots.
 *
 * Implementation note: the rasterizer (vector.c) and the per-node storage pool (vector_store.c) are
 * SEPARATE translation units so a target can place the cold storage pool in slower far memory (e.g.
 * ESP32 PSRAM, via a linker fragment) while the hot per-pixel rasterize scratch stays in fast RAM.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Pool-overflow diagnostics (shared by the rasterizer + the storage pool)
 ---------------------------------------------------------------------------------------------------------------------*/

/* When a static pool is exhausted the vector code silently drops geometry — correct and memory-safe, but a
 * truncated shape is easy to mistake for a bug. The first overflow of each pool prints a one-line warning
 * naming the macro to raise. One wording, one latch, one knob (ERUI_DIAGNOSTICS — see er_diagnostics.h). */
#define ERUI_VECTOR_WARN_ONCE(macro_name, capacity)                                                                    \
    ERUI_WARN_ONCE(                                                                                                    \
        "embedded-react vector: %s (%d) exhausted - shape truncated; raise it.\n", macro_name, (int)(capacity))

/*----------------------------------------------------------------------------------------------------------------------
 - Edge cache (per-node cached rasterizer geometry; pool lives in vector_cache.c)
 ---------------------------------------------------------------------------------------------------------------------*/

/* Cache a static node's built rasterizer geometry (flattened + stroked edge lists) so repainting it —
 * e.g. every frame, under a moving sibling's damage rect — skips the tape parse, bezier/arc flattening
 * and stroke outlining and goes straight to the scanline rasterize. How many nodes it holds,
 * ERUI_VECTOR_CACHE_NODES, comes from the profile (er_pools.h); 0 compiles the cache out entirely (no pool,
 * no record/replay code). Its other sizes (_EDGES / _PASSES) and the entry layout are private to the
 * engine — see vector_cache.h. */

/* Opaque to the compositor and to tests: the layout depends on the private pool-size macros, so only
 * the two TUs that share it (vector.c / vector_cache.c, via vector_cache.h) may see it. */
typedef struct ERVecCache ERVecCache;

/**
 * @brief Returns the valid cache entry for (slot, detail), or NULL on a miss.
 *
 * @p detail is 0 for an untransformed node, whose entry holds screen-space edges. A transformed node passes
 * its flattening detail (1 or more): its entry holds layout-space edges. Either serves any origin: replay
 * moves the drawing from the origin it was recorded at.
 *
 * A hit refreshes the entry's LRU stamp and counts toward er_vector_cache_hits().
 */
const ERVecCache* er_vector_cache_lookup(int slot, int detail);

/**
 * @brief Claims an entry to record (slot, detail) into at (origin_x, origin_y), or returns NULL when this render
 *        should not record: the cache is compiled out, the slot's geometry overflowed the entry before (blocked
 *        until the slot is re-stored), or this is the FIRST render of the key — the first call arms
 *        the key and declines; only a later call with the key still intact is granted an entry.
 *
 * That last rule is the two-touch promotion: recording costs a full (unclipped) geometry build plus a
 * copy, which must never be added to an animated node's per-frame tape update — a key only proves it
 * is static by surviving from one render to the next (any er_vector_store() disarms it). The origin is not
 * part of the key, so a node that moves between the two renders still records. The claimed entry is invalid
 * until er_vector_cache_finish(entry, true).
 */
ERVecCache* er_vector_cache_begin(int slot, int origin_x, int origin_y, int detail);

/**
 * @brief Claims a free entry to record an untransformed slot into before its node is first drawn.
 *
 * Skips the two-touch rule: the caller only asks for a node that is at rest. Returns NULL when the slot
 * has an entry or is blocked, and when no entry is free: a drawing not yet seen never evicts one that
 * is. The entry is the first to be evicted until a render uses it. A slot whose entry was dropped by a
 * store before any render used it is refused until a render records it the usual way.
 */
ERVecCache* er_vector_cache_begin_ahead(int slot, int origin_x, int origin_y);

/** @brief The valid untransformed entry of a slot, or NULL; unlike a lookup, it counts as no use. */
ERVecCache* er_vector_cache_peek(int slot);

/** @brief Ends a recording: success=true publishes the entry, success=false discards it and blocks the slot. */
void er_vector_cache_finish(ERVecCache* entry, bool success);

/** @brief Drops any cache entry (and pending promotion / block) for a storage slot. */
void er_vector_cache_invalidate_slot(int slot);

/** @brief Drops everything the cache holds about a storage slot that was freed. */
void er_vector_cache_free_slot(int slot);

/** @brief Drops every cache entry (part of er_vector_reset()). */
void er_vector_cache_reset(void);

/** @brief Cached passes painted from their coverage runs since the last reset, for tests and tuning. */
uint32_t er_vector_run_pass_count(void);

/** @brief Zeroes er_vector_run_pass_count(). */
void er_vector_run_pass_count_reset(void);

/** @brief Renders served from the cache since the last stats reset (0 when compiled out). */
uint32_t er_vector_cache_hits(void);

/** @brief Recordings published since the last stats reset (0 when compiled out). */
uint32_t er_vector_cache_builds(void);

/** @brief Zeroes the hit/build counters. */
void er_vector_cache_stats_reset(void);

/*----------------------------------------------------------------------------------------------------------------------
 - Rasterizer
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief A node's affine transform, for an `<Svg>` painted through it.
 *
 * The matrix maps layout space (the tape's coordinates plus the node origin) to the screen:
 *   screen_x = a * x + c * y + translate_x
 *   screen_y = b * x + d * y + translate_y
 * The inverse maps the screen back. Ink is clipped to the box, which is in layout space.
 */
typedef struct
{
    float a, b, c, d, translate_x, translate_y;
    float inverse_a, inverse_b, inverse_c, inverse_d, inverse_translate_x, inverse_translate_y;
    float box_x0, box_y0, box_x1, box_y1;
} ERVectorTransform;

/**
 * @brief Rasterizes a vector op-tape into the active render target at a node's box.
 *
 * Each shape is filled (if its paint has a non-transparent fill) then stroked (if it has a
 * non-transparent stroke and positive width), in tape order. Anti-aliased coverage is composited via
 * the engine blit layer, so it blends correctly into the framebuffer and through opacity/transform
 * scratch. Painting is clipped to [clip_x0, clip_x1) x [clip_y0, clip_y1).
 *
 * @param[in] ops             Flat op-tape (see the ER_VECTOR_OP_* contract in er_scene.h).
 * @param[in] op_count        Number of floats in @p ops.
 * @param[in] paints          Paint table (one ERVectorPaint per entry).
 * @param[in] paint_count     Number of paint entries.
 * @param[in] gradients       Gradient table; a paint's 1-based fill_gradient indexes it (NULL/0 when none).
 * ERUI_GRADIENT.
 * @param[in] gradient_count  Number of gradient entries.
 * @param[in] origin_x        Geometry origin X in framebuffer pixels (node box left).
 * @param[in] origin_y        Geometry origin Y in framebuffer pixels (node box top).
 * @param[in] clip_x0         Clip box left edge (rasterize + paint are limited to this rect).
 * @param[in] clip_y0         Clip box top edge.
 * @param[in] clip_x1         Clip box right edge (exclusive).
 * @param[in] clip_y1         Clip box bottom edge (exclusive).
 */
void er_vector_render(const float* ops,
                      int op_count,
                      const ERVectorPaint* paints,
                      int paint_count,
                      const ERVectorGradient* gradients,
                      int gradient_count,
                      int origin_x,
                      int origin_y,
                      int clip_x0,
                      int clip_y0,
                      int clip_x1,
                      int clip_y1);

/**
 * @brief Sets the dash offset of the node the next er_vector_render_slot() draws (ER_PROP_VECTOR_DASH_OFFSET).
 *
 * That call clears it.
 *
 * @param[in] offset  The offset, in pixels.
 */
void er_vector_dash_offset(float offset);

/**
 * @brief Does one step of the work a stored drawing's first renders would do, and draws nothing.
 *
 * The first step records the drawing's edges into a free cache entry and the steps after it build its
 * coverage runs, a few thousand pixels each, so a node brought into view later is painted from the cache
 * from its first frame. A render that comes first builds the rest of the runs itself.
 * A transformed node is not prepared: its entry depends on the transform it is drawn through.
 *
 * @param[in] slot      Storage slot of the drawing.
 * @param[in] origin_x  Screen X the drawing would be drawn at.
 * @param[in] origin_y  Screen Y the drawing would be drawn at.
 *
 * @return true when a step was done, false when there is nothing to do for this slot.
 */
bool er_vector_prepare_slot(int slot, int origin_x, int origin_y);

/**
 * @brief Renders a storage slot's geometry at a node's box, through the edge cache when possible.
 *
 * The compositor's entry point for ER_NODE_VECTOR. Same painting contract as er_vector_render() with
 * the slot's stored tape/paints/gradients — but with the slot identity in hand it can cache the built
 * edge lists: a repaint of an unchanged node (same tape, same origin) replays the cached geometry
 * instead of re-flattening and re-stroking the tape. See ERUI_VECTOR_CACHE_NODES; with the cache
 * compiled out (or on a miss) this renders exactly like er_vector_render().
 *
 * A cached drawing painted at the origin it was recorded at matches the tape render pixel for pixel, under any
 * clip. Painted at another origin it is the recording moved by whole pixels. A tape render at that origin builds
 * its geometry again from there, in floats, so it can differ from the moved recording by a pixel's coverage
 * rounding the other way, or by a curve flattened one step differently: under a pixel of edge, never a shape.
 *
 * With a transform the geometry is built in layout space and its edges take the matrix, so strokes and
 * gradients turn and scale with the shape, and nothing is captured into a buffer. The cache then keeps
 * layout-space edges and applies the matrix on replay.
 *
 * @param[in] slot       Storage slot holding the node's tape (er_vector_store); no-op when empty.
 * @param[in] origin_x   Geometry origin X in framebuffer pixels (node box left).
 * @param[in] origin_y   Geometry origin Y in framebuffer pixels (node box top).
 * @param[in] transform  The node's transform, or NULL for none.
 * @param[in] clip_x0    Clip box left edge — the caller passes the node's screen bounds ∩ damage clip.
 * @param[in] clip_y0    Clip box top edge.
 * @param[in] clip_x1    Clip box right edge (exclusive).
 * @param[in] clip_y1    Clip box bottom edge (exclusive).
 */
void er_vector_render_slot(int slot,
                           int origin_x,
                           int origin_y,
                           const ERVectorTransform* transform,
                           int clip_x0,
                           int clip_y0,
                           int clip_x1,
                           int clip_y1);

/**
 * @brief Number of shapes er_vector_render() has routed to the shared analytic arc core since the last
 *        reset (ERUI_VECTOR_ANALYTIC_ARC; always 0 when that is compiled out).
 *
 * A diagnostic for WHICH route a shape took, which is otherwise invisible: an `<Arc>` / `<Circle>` whose
 * paint the sector core cannot express (a gradient, a square cap, a filled partial arc) silently falls
 * back to the general tessellated path. Tests assert the routing decision with it.
 *
 * @return Monotonic count since er_vector_analytic_arc_count_reset().
 */
uint32_t er_vector_analytic_arc_count(void);

/**
 * @brief Zeroes the analytic-arc routing counter.
 */
void er_vector_analytic_arc_count_reset(void);

/*----------------------------------------------------------------------------------------------------------------------
 - Per-node storage pool (a fixed set of slots; a vector node references one by index)
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Copies an op-tape + paint table into a storage slot, allocating one if needed.
 *
 * @param[in] slot         Existing slot index to overwrite, or < 0 to allocate a free one.
 * @param[in] ops          Op-tape to copy (clamped to the slot capacity).
 * @param[in] op_count     Float count in @p ops.
 * @param[in] paints       Paint table to copy (clamped to capacity).
 * @param[in] paint_count  Paint count.
 *
 * @return The slot index now holding the data, or -1 if no slot was available.
 */
int er_vector_store(int slot,
                    const float* ops,
                    int op_count,
                    const ERVectorPaint* paints,
                    int paint_count,
                    const ERVectorGradient* gradients,
                    int gradient_count);

/** @brief Releases a storage slot back to the pool (no-op for an invalid slot). */
void er_vector_free(int slot);

/** @brief Releases every storage slot back to the pool (part of er_reset()). */
void er_vector_reset(void);

/** @brief The number of storage slots: vector nodes that can hold geometry at once. */
int er_vector_capacity(void);

/** @brief Returns a slot's op-tape and writes its float count to @p op_count (NULL/0 for an empty slot). */
const float* er_vector_slot_ops(int slot, int* op_count);

/** @brief Returns a slot's paint table and writes its count to @p paint_count (NULL/0 for an empty slot). */
const ERVectorPaint* er_vector_slot_paints(int slot, int* paint_count);

/**
 * @brief Returns a slot's gradient table and writes its count to @p gradient_count (NULL/0 when none / no
 *        ERUI_GRADIENT).
 */
const ERVectorGradient* er_vector_slot_grads(int slot, int* gradient_count);

/** @brief Storage slots currently holding geometry — the perf overlay's "vector slots in use" counter. */
int er_vector_slots_in_use(void);

/** @brief Total storage slots compiled in (ERUI_MAX_VECTOR_NODES); the denominator for the above. */
int er_vector_slots_total(void);

/**
 * @brief True once a node has been denied a storage slot, i.e. the pool ran out.
 *
 * Sticky rather than momentary: the store fails at commit time, but the consequence — a vector node
 * left with no geometry — persists for as long as that node is mounted, so a per-frame sample would
 * miss the event that explains what is on screen. Cleared only by er_vector_reset() (er_reset()).
 * Surfaced per frame as ERPerfFrame::vector_slots_overflow / the overlay's "VEC n/n!FULL".
 */
bool er_vector_slots_overflowed(void);

#endif
