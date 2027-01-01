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

#ifndef EMBEDDED_REACT_VECTOR_CACHE_H
#define EMBEDDED_REACT_VECTOR_CACHE_H

#include "vector.h"

/*
 * Layout of the vector edge cache — shared ONLY by vector.c (which records and replays entries) and
 * vector_cache.c (which owns the pool). Everyone else sees ERVecCache as an opaque type through
 * vector.h: the sizes below are private compile-time knobs, so a TU built with different values (a
 * test, a consumer) must never see this layout.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Tunables
 ---------------------------------------------------------------------------------------------------------------------*/

#ifndef ERUI_VECTOR_CACHE_EDGES
#define ERUI_VECTOR_CACHE_EDGES                                                                                        \
    4096 /**< Edges cached per node — the SUM over all its fill+stroke passes, so                                    \
            larger than the per-pass ERUI_MAX_VECTOR_EDGES: a decorated face (60                                       \
            round-capped ticks + a few filled+stroked paths) measures ~2.5-3k. */
#endif
#ifndef ERUI_VECTOR_CACHE_PASSES
#define ERUI_VECTOR_CACHE_PASSES 48 /**< Rasterize passes cached per node (fill + stroke per shape, + arcs). */
#endif

/** @brief Run sets a pass can hold: one, or an analytic arc's fill and stroke. */
#define ER_VEC_PASS_RUN_SETS 2

/*----------------------------------------------------------------------------------------------------------------------
 - Entry layout
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief One rasterizer edge, normalized so y0 <= y1. Built by vector.c's geometry stage; a cache
 *        entry stores the finished lists and replay hands them straight back to the rasterizer.
 */
typedef struct
{
    float x0, y0, x1, y1;
    int direction; /**< +1 if the edge originally went downward (y increasing), else -1. */
} ERVecEdge;

/**
 * @brief The coverage of one paint of a pass, row by row, as it was rasterized at the entry's origin.
 *
 * Each row is a 16-bit byte count, then tokens that run rightwards from @c x0: a header byte with the kind
 * in its top two bits and a length of 1 to 63 in the rest (0 puts the length in the next two bytes), and
 * for ER_VEC_RUN_COVER one coverage byte, 1 to 254, per pixel.
 */
typedef struct
{
    bool built;     /**< The rows are stored; false replays the pass from its edges or arc. */
    int32_t start;  /**< First byte in the entry's run pool. */
    int32_t x0, y0; /**< Where the first row and every row's first token start. */
    int32_t rows;
} ERVecRuns;

enum
{
    ER_VEC_RUN_GAP = 0,  /**< Uncovered pixels. */
    ER_VEC_RUN_FULL = 1, /**< Fully covered pixels. */
    ER_VEC_RUN_COVER = 2 /**< Partly covered pixels, a coverage byte each. */
};

/** @brief What one cached pass replays as. */
enum
{
    ER_VEC_PASS_FILL = 0,   /**< rasterize cached edges with the paint's fill color/gradient + fill rule */
    ER_VEC_PASS_STROKE = 1, /**< rasterize cached edges with the paint's stroke color/gradient (nonzero) */
    ER_VEC_PASS_ARC = 2     /**< re-route to the analytic arc core (no edges; params below) */
};

/**
 * @brief One recorded rasterize pass. FILL/STROKE reference a range of the entry's edge pool; ARC
 *        carries the analytic sector parameters directly (the arc core is already clip-cheap, so its
 *        geometry is re-derived from these rather than tessellated).
 */
typedef struct
{
    uint8_t kind;   /**< ER_VEC_PASS_*. */
    uint16_t paint; /**< Index into the node's paint table (colors/gradients resolve at replay). */
    int32_t start;  /**< First edge in the entry's pool (FILL/STROKE). */
    int32_t count;  /**< Edge count (FILL/STROKE). */
    float bounds_x0, bounds_y0, bounds_x1,
        bounds_y1; /**< Ink bounds — replay skips the pass when a clip cannot see it. */
    float arc_center_x, arc_center_y, arc_radius, arc_start_deg, arc_sweep_deg; /**< ARC only. */
    bool arc_full;                        /**< ARC only: sweep covers the whole circle. */
    ERVecRuns runs[ER_VEC_PASS_RUN_SETS]; /**< Screen-space entries only. ARC: fill, then stroke. */
} ERVecPass;

/**
 * @brief One cached node: the pass list plus the edge pool the passes index into.
 *
 * Valid while (slot, detail) still describe the node: any er_vector_store()/er_vector_free() on the slot
 * invalidates it eagerly. An untransformed node's entry (detail 0) holds screen-space edges with the origin
 * baked in, and replays at another origin by painting them moved. A transformed node's entry (detail > 0) holds
 * layout-space edges, horizontal ones included, and replays through any matrix at any origin.
 */
struct ERVecCache
{
    int slot;               /**< Storage slot this entry mirrors; -1 = empty. */
    bool valid;             /**< False while recording (and after a failed recording). */
    int origin_x, origin_y; /**< Node origin the edges were built at. */
    int detail;             /**< 0 = screen-space edges; else the flattening detail of layout-space edges. */
    uint32_t stamp;
    int pass_count;
    int edge_count;
    bool runs_tried;        /**< The passes' runs were built, as far as they fit. */
    bool runs_open;         /**< The pass at runs_pass has part of its rows built. */
    int32_t runs_pass;      /**< The next pass to build runs for. */
    int32_t runs_row;       /**< The next row of the open pass. */
    int32_t runs_row_start; /**< Where the open pass's last row starts in the run pool. */
    bool ahead;             /**< Recorded before its node was drawn, and no render has used it yet. */
    int32_t run_bytes;
    ERVecPass passes[ERUI_VECTOR_CACHE_PASSES];
    ERVecEdge edges[ERUI_VECTOR_CACHE_EDGES];
    uint8_t run_pool[ERUI_VECTOR_CACHE_RUN_BYTES > 0 ? ERUI_VECTOR_CACHE_RUN_BYTES : 1];
};

#endif
