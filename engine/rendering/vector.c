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

/*
 * Vector path rasterizer — anti-aliased fills and strokes for the ER_NODE_VECTOR (Svg) node.
 *
 * Pipeline (clean-room, modelled on the standard scanline-coverage approach used by nanosvg/FreeType):
 *   1. Flatten the op-tape's path ops (lines, quadratic/cubic beziers, circular arcs) into polylines,
 *      grouped into subpaths.
 *   2. FILL: turn every subpath into closed edges and rasterize with the paint's winding rule.
 *   3. STROKE: expand each subpath polyline into outline geometry (segment quads + caps + joins) and
 *      rasterize that as a nonzero fill in the stroke color.
 *   4. Rasterize = per pixel row, take SUBSAMPLES sub-scanlines, find edge crossings, walk them by
 *      winding to get covered spans, accumulate fractional horizontal coverage, then stage the row as
 *      premultiplied ARGB and blend it out one call per covered stretch (which composites — incl. into
 *      the RGB565 framebuffer).
 *
 * All working buffers are static and bounded (no allocation); the engine is single-threaded so reuse
 * across shapes is safe. Coordinates from the tape are node-local; the node's screen origin (origin_x, origin_y) is
 * added during flattening, and all painting is clipped to the node box.
 *
 * A transformed node builds the same geometry, in layout space, and each finished edge takes the node's
 * matrix on its way into the edge list. The stroke outline is built before the matrix, so it scales and
 * turns with the shape.
 *
 * A clip or mask (ER_VECTOR_OP_MASK) is kept as its own edge lists. Each row a shape covers under one, the
 * mask's value is worked out for the pixels the shape touched and scales their coverage before the row is
 * staged.
 *
 * A dashed shape (ER_VECTOR_OP_DASH) has its stroke cut along each subpath's length before the outline is
 * built: every dash is stroked as an open path of its own, so it takes the paint's cap at both ends.
 *
 * An image (ER_VECTOR_OP_IMAGE) is rasterized as the parallelogram its pixels map to, and each covered pixel
 * samples the image instead of a paint, so it takes the same edges, masks and transform as a shape.
 *
 * A repeated tile (ER_VECTOR_OP_REPEAT) has each of its shapes flattened once. Every copy's edges are that
 * shape's moved on their way into the edge list, and a shape's copies are rasterized together while they fit.
 */

#include "vector.h"

#include "vector_cache.h" /* ERVecEdge + the cache entry layout (record/replay share it with vector_cache.c) */

#include "arc.h"               /* er_arc_fill_sector — the shared analytic core (ERUI_VECTOR_ANALYTIC_ARC) */
#include "image_registry.h"    /* er_image_registry_get — ER_VECTOR_OP_IMAGE */
#include "renderer_internal.h" /* er_blit_fill, er_blit_blend */

#include <math.h>
#include <stdbool.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Tunables
 ---------------------------------------------------------------------------------------------------------------------*/

/* These back STATIC working buffers that the rasterizer touches per-pixel/per-scanline, so on a
 * PSRAM-bss target (ESP32) they must stay in INTERNAL RAM (see the engine component's linker fragment)
 * — sized to fit there. Raise them (and the internal-RAM budget) for very complex paths. */
/* ERUI_MAX_VECTOR_POINTS, _SUBPATHS, _EDGES, _ROW and _MASK_EDGES come from the profile (er_pools.h). A mask
 * edge count of 0 compiles masks out: their shapes are skipped and the rest draws unmasked. */
#if ERUI_VECTOR_MASK_EDGES > ERUI_MAX_VECTOR_EDGES
#undef ERUI_VECTOR_MASK_EDGES
#define ERUI_VECTOR_MASK_EDGES ERUI_MAX_VECTOR_EDGES /* a mask row shares the crossing lists */
#endif
#ifndef ERUI_VECTOR_SORT_BUCKETS
#define ERUI_VECTOR_SORT_BUCKETS                                                                                       \
    256 /**< Buckets in the edge counting sort. One per clip row until the clip is taller                              \
           than this, then one bucket covers 2/4/... rows — which only activates a few edges                         \
           early, so this is a memory knob, not a correctness one. */
#endif

/* The per-node STORAGE pools (ERUI_MAX_VECTOR_NODES / ERUI_MAX_VECTOR_TAPE / ERUI_MAX_VECTOR_PAINTS) live
 * with that pool in vector_store.c so it can be placed in PSRAM independently of this file's hot scratch. */

#define VEC_SUBSAMPLES 4             /**< Vertical AA sub-scanlines per pixel row. */
#define VEC_CROSS_PRESORT_MIN 32     /**< Crossings on a sub-scanline past which they are presorted. */
#define VEC_FLATNESS_TOLERANCE 0.18f /**< Bezier flatness tolerance (px²). Coarser = fewer edges (AA hides facets). */
#define VEC_ARC_TOLERANCE                                                                                              \
    0.10f                        /**< Arc chord-error tolerance (px). Geometry build is ~1ms, so keep this fine:       \
                                    the rasterize cost is clip-area bound, not edge-count bound, and a coarse          \
                                    value visibly facets small curves (0.25f measures ~13% faster on a stroked         \
                                    ring and shifts its edge by a visible quarter pixel — not worth it). */
#define VEC_JOIN_TOLERANCE 0.05f /**< How far (px) a merged stroke corner may stray from the join it replaces. */
/* Round caps and round joins are polygons, and their vertex counts are what keeps a stroke inside
 * ERUI_MAX_VECTOR_EDGES: a path with many round joins spends its edge budget here first. */
#define VEC_DISC_SEGMENTS_PER_PX 1.5f /**< Cap-disc segments per pixel of radius, before the clamps. */
#define VEC_DISC_SEGMENTS_MIN 8       /**< Below this a small cap reads as a visible polygon. */
#define VEC_DISC_SEGMENTS_MAX 28      /**< Above this a large cap costs edges without looking rounder. */
#define VEC_JOIN_ARC_STEP 0.4f        /**< Round-join fan step in radians (~23 deg); one triangle per step. */
#define VEC_CLOSE_EPSILON 0.05f  /**< Under this gap, a CLOSE that misses its start point counts as landing on it. */
#define VEC_POINT_EPSILON 0.002f /**< Points this close (px) on each axis are one point. */

/* Coverage at or above which a pixel quantizes to alpha 255 ((uint32)(c * 255 + 0.5f) == 255) — i.e.
 * where a row stops being an AA fringe and becomes solid paint. */
#define VEC_FULL_COVERAGE (254.5f / 255.0f)
/* A fully-covered run at least this wide leaves the row blend and goes out as its own er_blit_fill: a
 * fill carries no source pixels, and 64 px is where the DMA2D backend hands a span to its
 * register-to-memory transfer instead of the CPU (its min_dma_pixels default). Below that the two extra
 * backend calls the split costs are worth more than the source reads they save. */
#define VEC_ROW_FILL_MIN 64

#define VEC_FLATTEN_DEPTH_MAX 12        /**< Bezier subdivisions before a curve is taken as flat. */
#define VEC_ARC_MIN_RADIUS 0.5f         /**< Below this radius an arc is sampled at a half-turn step. */
#define VEC_ARC_FALLBACK_STEP 0.2f      /**< Arc step in radians when the chord formula gives none. */
#define VEC_DEGENERATE_EPSILON 1e-6f    /**< Lengths, crosses and radii below this have no direction. */
#define VEC_UNBOUNDED 1e30f             /**< Starting value for a min/max bounds scan. */
#define VEC_NO_ALPHA 0x100U             /**< Not an 8-bit alpha, so the premultiply cache always misses first. */
#define VEC_JOIN_SLIDE_LIMIT 0.25f      /**< Share of the shorter segment a merged corner may slide along. */
#define VEC_CAP_REACH 1.5f              /**< Caps and bevel joins stay within this many half-widths. */
#define VEC_DEFAULT_MITER_LIMIT 4.0f    /**< SVG's default stroke-miterlimit. */
#define VEC_FULL_TURN_EPSILON 1e-4f     /**< A sweep this close to a turn draws a whole circle. */
#define VEC_ARC_START_EPSILON 0.01f     /**< How far a MOVE may sit from the arc's start and still lead into it. */
#define VEC_QUAD_TO_CUBIC (2.0f / 3.0f) /**< Control-point weight when raising a quadratic to a cubic. */
#define VEC_DETAIL_MAX 8                /**< Finest flattening detail a scaled-up transform asks for. */
#define VEC_DETAIL_STEP 1.5f            /**< Scale past which the detail doubles. */
#define VEC_SIMILARITY_EPSILON 1e-4f    /**< How far a matrix may stray from rotate + uniform scale. */
#define VEC_MASK_FULL 65536U            /**< A mask layer's whole-pixel coverage, in the fixed point its rows use. */
#define VEC_MASK_LAYERS_MAX (2 * ER_VECTOR_MASK_SHAPES_MAX) /**< A fill and a stroke for each mask shape. */
#define VEC_LUMINANCE_RED 0.2125f                           /**< A mask's luminance, from its sRGB colour. */
#define VEC_LUMINANCE_GREEN 0.7154f
#define VEC_LUMINANCE_BLUE 0.0721f

/* Op-tape layout: floats an op occupies, opcode included, and the coordinates each op carries. */
#define VEC_DASH_PERIOD_MIN 0.25f /**< A dash pattern shorter than this (px) is drawn solid. */
#define VEC_DASH_CURVE_TURN                                                                                            \
    0.25f /**< sin² of the sharpest turn (30 deg) taken as a flattened curve's, not a corner.                         \
           */
#define VEC_DASH_ARC_TERM (1.0f / 24.0f) /**< An arc is longer than its chord by turn² / 24 of it. */
#define VEC_DASH_CUTS_MAX 4096    /**< Dash ends cut along one subpath; past this the rest of it is left undrawn. */
#define VEC_DASH_DOT_LENGTH 0.01f /**< The length (px) a dash of none is given, so a square cap has a direction. */

#define VEC_MOVE_OP_SIZE 3
#define VEC_MASK_OP_SIZE 3
#define VEC_IMAGE_OP_SIZE 9
#define VEC_REPEAT_OP_SIZE 11
#define VEC_IMAGE_ID_DIGITS 6
#define VEC_IMAGE_WEIGHT_ONE 256U   /**< A bilinear tap's whole weight. */
#define VEC_IMAGE_PAINT 0xFFFFFFFFU /**< Any opaque colour: rasterize skips a transparent one. */
#define VEC_ARC_OP_SIZE 7
#define VEC_POINT_ARGS 2
#define VEC_DASH_ARGS 2
#define VEC_QUAD_ARGS 4
#define VEC_CURVE_ARGS 6

/* Route a shape that IS just a circular arc at the shared analytic core (rendering/arc.c) instead of
 * flattening + stroking it — so an <Arc> or <Circle> in an <Svg> rasterizes through exactly the same
 * code (and anti-aliases identically to) a native ER_NODE_ARC widget, at a fraction of the cost. Only
 * shapes that map EXACTLY are routed (see arc_run_match / arc_paint_ok); everything else keeps the
 * general path, so this can never change a shape it does not fully describe. Set to 0 to restore the
 * pre-#87 all-tessellated behaviour. */
#ifndef ERUI_VECTOR_ANALYTIC_ARC
#define ERUI_VECTOR_ANALYTIC_ARC 1
#endif

/* ERUI_VECTOR_WARN_ONCE lives in vector.h (shared with vector_store.c); the knob behind it is
 * ERUI_DIAGNOSTICS in er_diagnostics.h. */

/*----------------------------------------------------------------------------------------------------------------------
 - Working state (static, reused per render)
 ---------------------------------------------------------------------------------------------------------------------*/

/* One rasterizer edge: ERVecEdge, defined in vector_cache.h — the edge cache (vector_cache.c) stores
 * arrays of them, and replay hands them straight back to rasterize(). */

typedef struct
{
    int start; /**< Index into s_point_x/s_point_y of the first vertex. */
    int count; /**< Vertex count. */
    int closed;
} VecSub;

static float s_point_x[ERUI_MAX_VECTOR_POINTS];
static float s_point_y[ERUI_MAX_VECTOR_POINTS];
static int s_point_count;
static VecSub s_subpaths[ERUI_MAX_VECTOR_SUBPATHS];
static int s_subpath_count;

/* The dash pattern of the shape being built: dash, gap, dash, gap. */
static float s_dash[2 * ER_VECTOR_DASH_MAX];
static int s_dash_count;         /**< Values in s_dash; 0 strokes solid. */
static float s_dash_offset;      /**< How far into the pattern the shape's stroke starts. */
static float s_dash_scale;       /**< How much of the node's dash offset the shape adds to that. */
static float s_node_dash_offset; /**< The dash offset of the node being rendered. */

static ERVecEdge s_edges[ERUI_MAX_VECTOR_EDGES];
static int s_edge_count;
static bool s_edge_truncated; /**< The current build dropped an edge on the pool cap (recording aborts). */
static float s_edge_shift_x, s_edge_shift_y; /**< Added to every edge before the transform: a repeated copy's move. */
static bool s_edge_batched; /**< The pool may fill with copies the caller rasterizes first: no warning when it does. */
static int s_repeat_left;   /**< Shapes and images the drawing's repeat ops may still copy (ER_VECTOR_REPEAT_MAX). */

/* The transform of the node being rendered, or NULL. Geometry is then built in layout space and edge_add
 * maps each edge to the screen. */
static const ERVectorTransform* s_transform;
static float s_box_x[4], s_box_y[4]; /**< Screen corners of the transformed node box that ink is clipped to. */
/* How much finer than one layout pixel curves are flattened: 1 unless a transform scales the node up. */
static float s_detail = 1.0f;
static float s_edge_y_top, s_edge_y_bottom; /**< Clip rows for the current pass; edge_add drops edges outside them. */
/* Whole pixels added to every pixel painted: a cached drawing is rasterized where it was recorded and painted where
 * the node is now. */
static int s_paint_move_x, s_paint_move_y;

/* Edge ordering for the active-edge table: a counting sort writes indices into s_order, and s_buckets ends
 * up holding each bucket's END offset (see rasterize). Indices, not edges, so the sort moves 2 bytes
 * per edge instead of 20 — this is hot per-frame internal RAM. */
#if ERUI_MAX_VECTOR_EDGES <= UINT16_MAX
typedef uint16_t VecIdx;
#else
typedef uint32_t VecIdx;
#endif
static VecIdx s_order[ERUI_MAX_VECTOR_EDGES];
static VecIdx s_buckets[ERUI_VECTOR_SORT_BUCKETS];

static float s_cover[ERUI_MAX_VECTOR_ROW]; /**< Per-pixel coverage accumulator for the current row. */
static int s_row_low, s_row_high;          /**< Touched x-range (clip-local, [lo,hi)) in s_cover for the current row. */

/* One row of PREMULTIPLIED ARGB8888 — the AA path's staging buffer, handed to the backend by emit_row
 * as a single er_blit_blend per covered stretch. Sized like the coverage row (one entry per clip
 * column); the solid and gradient fills share it, so it costs one buffer either way. */
static uint32_t s_row[ERUI_MAX_VECTOR_ROW];

/* Crossing list reused per sub-scanline. */
static float s_cross_x[ERUI_MAX_VECTOR_EDGES];
static int s_cross_direction[ERUI_MAX_VECTOR_EDGES];

/**
 * @brief Puts the first @p cross_count crossings nearly in order by x, with insertion passes over elements a gap
 *        apart, the gap shrinking each pass. The caller's plain insertion sort finishes the order.
 */
static void cross_presort(int cross_count)
{
    static const int gaps[] = {1750, 701, 301, 132, 57, 23, 10, 4};
    for (size_t gap_index = 0; gap_index < sizeof(gaps) / sizeof(gaps[0]); gap_index++)
    {
        const int gap = gaps[gap_index];
        for (int cross_index = gap; cross_index < cross_count; cross_index++)
        {
            const float key_x = s_cross_x[cross_index];
            const int key_direction = s_cross_direction[cross_index];
            int insert_index = cross_index - gap;
            while (insert_index >= 0 && s_cross_x[insert_index] > key_x)
            {
                s_cross_x[insert_index + gap] = s_cross_x[insert_index];
                s_cross_direction[insert_index + gap] = s_cross_direction[insert_index];
                insert_index -= gap;
            }
            s_cross_x[insert_index + gap] = key_x;
            s_cross_direction[insert_index + gap] = key_direction;
        }
    }
}

#if ERUI_VECTOR_MASK_EDGES > 0
/* One painted piece of a mask: the fill or the stroke of one of its shapes, as screen-space edges. */
typedef struct
{
    int start, count;                 /**< Its edges in s_mask_edges. */
    float top, bottom;                /**< The rows its edges span. */
    const ERVectorGradient* gradient; /**< Its paint's gradient in the node's table, or NULL for a solid one. */
    uint8_t even_odd;
    uint8_t value; /**< What a solid one paints into the mask, 0 to 255. */
    uint8_t alpha; /**< How strongly, 0 to 255. */
} VecMaskLayer;

/* One clip or mask in force: a run of layers, painted in order. */
typedef struct
{
    uint8_t kind; /**< ER_VECTOR_MASK_*. */
    uint8_t first_layer, layer_count;
} VecMaskGroup;

static ERVecEdge s_mask_edges[ERUI_VECTOR_MASK_EDGES];
static int s_mask_edge_count;
static VecMaskLayer s_mask_layers[VEC_MASK_LAYERS_MAX];
static int s_mask_layer_count;
static VecMaskGroup s_mask_groups[ER_VECTOR_MASK_GROUPS_MAX];
static int s_mask_origin_x, s_mask_origin_y; /**< The node origin, which a layer's gradient is placed from. */
/* The masks' value for the row being drawn, 0 to 255 per clip column, and one group's on its way into it. */
static uint8_t s_mask_row[ERUI_MAX_VECTOR_ROW];
static uint8_t s_mask_group_row[ERUI_MAX_VECTOR_ROW];
#endif
static int s_mask_group_count; /**< Masks in force; 0 draws unmasked. */
static int s_mask_shape_count; /**< Shapes across them. */
static bool s_mask_failed;     /**< A mask did not fit: shapes draw unmasked until the masks are lifted. */

#if ERUI_VECTOR_CACHE_NODES > 0
/* Edge-cache recording state. Non-NULL while er_vector_render_slot is recording a render into a cache
 * entry (vector_cache.c owns the pool). While recording, edge builds run UNCLIPPED (the cache must
 * hold the node's whole geometry, not just this clip's slice) and the per-shape clip reject is off —
 * a one-render cost paid only for a tape that already proved static (see er_vector_cache_begin). */
static ERVecCache* s_recording;
static bool s_recording_failed; /**< The recording overflowed/truncated; entry will be discarded. */
#define VEC_RECORDING() (s_recording != 0 && !s_recording_failed)
#else
#define VEC_RECORDING() false
#endif
/* Coverage runs: a screen-space entry also keeps what its passes rasterized to, and replays that. */
#if ERUI_VECTOR_CACHE_NODES > 0 && ERUI_VECTOR_CACHE_RUN_BYTES > 0
#define VEC_RUNS 1
#else
#define VEC_RUNS 0
#endif
#define VEC_RUN_SHORT_MAX 63                       /**< Longest run whose length fits its header byte. */
#define VEC_RUN_KIND_SHIFT 6                       /**< A header byte's kind sits above its length. */
#define VEC_RUN_INK 0xFF000000U                    /**< What a pass is rasterized in to read its coverage. */
#define VEC_RUN_UNIT (1.0f / ER_CHANNEL_MAX_FLOAT) /**< A coverage byte back as a coverage. */
#define VEC_RUN_REACH 16000.0f                     /**< Runs are kept for ink within this of the origin. */
#define VEC_RUN_ROW_HEADER 2                       /**< Bytes of a row's byte count. */

/* A transformed recording keeps its edges in layout space: edge_add leaves them unmapped. */
#define VEC_EDGES_IN_LAYOUT() (VEC_RECORDING() && s_transform != 0)

/* The per-node op-tape/paint storage pool (er_vector_store/free/reset/slot_ops/slot_paints + s_slots) lives
 * in vector_store.c — a separate translation unit so a target can place that cold pool in PSRAM (via the
 * engine's linker fragment) while this file's hot per-pixel scratch above stays in fast internal RAM. */

/*----------------------------------------------------------------------------------------------------------------------
 - Geometry building
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Appends a vertex to the current subpath (last entry of s_subpaths). */
static void pt_add(float x, float y)
{
    if (s_point_count >= ERUI_MAX_VECTOR_POINTS)
    {
        ERUI_VECTOR_WARN_ONCE("ERUI_MAX_VECTOR_POINTS", ERUI_MAX_VECTOR_POINTS);
        return;
    }
    if (s_subpath_count == 0)
        return;
    /* Drop a point that lands on the last one. Float rounding can put the same point a hair apart, an arc's start
     * and the MOVE to it for one, and a segment that short has no direction for a join to turn from. The reach
     * shrinks as a transform scales the node up, like the other tolerances. */
    const float epsilon = VEC_POINT_EPSILON / s_detail;
    VecSub* subpath = &s_subpaths[s_subpath_count - 1];
    if (subpath->count > 0)
    {
        const int last = subpath->start + subpath->count - 1;
        if (fabsf(s_point_x[last] - x) <= epsilon && fabsf(s_point_y[last] - y) <= epsilon)
            return;
    }
    s_point_x[s_point_count] = x;
    s_point_y[s_point_count] = y;
    s_point_count++;
    subpath->count++;
}

/** @brief Starts a new subpath at (x,y). */
static void sub_begin(float x, float y)
{
    if (s_subpath_count >= ERUI_MAX_VECTOR_SUBPATHS)
    {
        ERUI_VECTOR_WARN_ONCE("ERUI_MAX_VECTOR_SUBPATHS", ERUI_MAX_VECTOR_SUBPATHS);
        return;
    }
    s_subpaths[s_subpath_count].start = s_point_count;
    s_subpaths[s_subpath_count].count = 0;
    s_subpaths[s_subpath_count].closed = 0;
    s_subpath_count++;
    pt_add(x, y);
}

/** @brief Recursively flattens a cubic bezier into line vertices. */
static void flatten_cubic(float x0, float y0, float x1, float y1, float x2, float y2, float x3, float y3, int depth)
{
    if (depth > VEC_FLATTEN_DEPTH_MAX)
    {
        pt_add(x3, y3);
        return;
    }
    const float chord_x = x3 - x0;
    const float chord_y = y3 - y0;
    const float distance1 = fabsf((x1 - x3) * chord_y - (y1 - y3) * chord_x);
    const float distance2 = fabsf((x2 - x3) * chord_y - (y2 - y3) * chord_x);
    if ((distance1 + distance2) * (distance1 + distance2)
        < VEC_FLATNESS_TOLERANCE / (s_detail * s_detail) * (chord_x * chord_x + chord_y * chord_y))
    {
        pt_add(x3, y3);
        return;
    }
    const float x01 = (x0 + x1) * 0.5f, y01 = (y0 + y1) * 0.5f;
    const float x12 = (x1 + x2) * 0.5f, y12 = (y1 + y2) * 0.5f;
    const float x23 = (x2 + x3) * 0.5f, y23 = (y2 + y3) * 0.5f;
    const float x012 = (x01 + x12) * 0.5f, y012 = (y01 + y12) * 0.5f;
    const float x123 = (x12 + x23) * 0.5f, y123 = (y12 + y23) * 0.5f;
    const float x0123 = (x012 + x123) * 0.5f, y0123 = (y012 + y123) * 0.5f;
    flatten_cubic(x0, y0, x01, y01, x012, y012, x0123, y0123, depth + 1);
    flatten_cubic(x0123, y0123, x123, y123, x23, y23, x3, y3, depth + 1);
}

/**
 * @brief An arc's sweep end_angle - start_angle as it is drawn: forward for clockwise, back for counter-clockwise, and
 * an opposite sweep wrapped by a turn.
 *
 * A turn or more in the drawing direction is a full turn, as a canvas arc is, and so are two finite ends too far
 * apart to subtract. The sweep is app geometry, and past a certain size adding 2π no longer changes it, so the
 * wrap is a fmodf rather than a loop that would never end.
 *
 * @return The sweep, at most a turn either way; NaN for a NaN or infinite end, which draws nothing.
 */
static float arc_sweep(float start_angle, float end_angle, bool counter_clockwise)
{
    const float turn = 2.0f * ER_PI;
    if (!(fabsf(start_angle) < INFINITY && fabsf(end_angle) < INFINITY))
        return NAN;
    float sweep = end_angle - start_angle;
    if (counter_clockwise ? sweep <= -turn : sweep >= turn)
        return counter_clockwise ? -turn : turn;
    /* The opposite way round, ends too far apart to subtract are each brought within a turn first. */
    if (!(fabsf(sweep) < INFINITY))
        sweep = fmodf(fmodf(end_angle, turn) - fmodf(start_angle, turn), turn);
    if (counter_clockwise ? sweep > 0.0f : sweep < 0.0f)
    {
        sweep = fmodf(sweep, turn);
        if (counter_clockwise ? sweep > 0.0f : sweep < 0.0f)
            sweep += counter_clockwise ? -turn : turn;
    }
    return sweep;
}

/** @brief Appends a circular arc, sampled so the chord error stays sub-pixel. */
static void
append_arc(float center_x, float center_y, float radius, float start_angle, float end_angle, int counter_clockwise)
{
    if (radius < 0.0f)
        radius = -radius;
    const float sweep = arc_sweep(start_angle, end_angle, counter_clockwise != 0);
    if (sweep != sweep)
        return; /* nothing to draw */
    /* Step angle so the chord deviation radius*(1-cos(step/2)) stays under VEC_ARC_TOLERANCE px. */
    float step = (radius > VEC_ARC_MIN_RADIUS) ? 2.0f * acosf(1.0f - VEC_ARC_TOLERANCE / s_detail / radius) : ER_PI;
    if (step <= 0.0f || step != step) /* NaN/0 guard */
        step = VEC_ARC_FALLBACK_STEP;
    int step_count = (int)ceilf(fabsf(sweep) / step);
    if (step_count < 1)
        step_count = 1;
    for (int step_index = 0; step_index <= step_count; step_index++)
    {
        const float angle = start_angle + sweep * ((float)step_index / (float)step_count);
        pt_add(center_x + radius * cosf(angle), center_y + radius * sinf(angle));
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Edge list + rasterization
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief The scanline row, counted from @p row_min, that an edge starting at @p y0 is activated on: 0 for one starting
 *        above the rows, -1 for one starting at or below @p row_max (or at NaN), which never crosses a row.
 *
 * Compared in float before the int cast: an edge from app geometry can start past the int range.
 */
static inline int edge_start_row(float y0, int row_min, int row_max)
{
    if (!(y0 < (float)row_max))
        return -1;
    return y0 > (float)row_min ? (int)floorf(y0) - row_min : 0;
}

/** @brief Maps a layout-space point to the screen through the active transform. */
static inline void point_to_screen(float* x, float* y)
{
    const float layout_x = *x, layout_y = *y;
    *x = s_transform->a * layout_x + s_transform->c * layout_y + s_transform->translate_x;
    *y = s_transform->b * layout_x + s_transform->d * layout_y + s_transform->translate_y;
}

/** @brief Maps a screen point back to layout space through the active transform. */
static inline void point_to_layout(float* x, float* y)
{
    const float screen_x = *x, screen_y = *y;
    *x = s_transform->inverse_a * screen_x + s_transform->inverse_c * screen_y + s_transform->inverse_translate_x;
    *y = s_transform->inverse_b * screen_x + s_transform->inverse_d * screen_y + s_transform->inverse_translate_y;
}

/**
 * @brief Adds an edge to the rasterizer edge list (normalized so y0 <= y1), through the active transform.
 *
 * A horizontal edge is dropped, except in a transformed recording: the matrix it replays through can
 * turn it.
 */
static void edge_add(float x0, float y0, float x1, float y1)
{
    x0 += s_edge_shift_x;
    y0 += s_edge_shift_y;
    x1 += s_edge_shift_x;
    y1 += s_edge_shift_y;
    if (VEC_EDGES_IN_LAYOUT())
    {
        if (x0 == x1 && y0 == y1)
            return;
    }
    else
    {
        if (s_transform)
        {
            point_to_screen(&x0, &y0);
            point_to_screen(&x1, &y1);
        }
        if (y0 == y1)
            return;
    }

    if ((y0 <= s_edge_y_top && y1 <= s_edge_y_top) || (y0 >= s_edge_y_bottom && y1 >= s_edge_y_bottom))
        return;
    if (s_edge_count >= ERUI_MAX_VECTOR_EDGES)
    {
        if (!s_edge_batched)
            ERUI_VECTOR_WARN_ONCE("ERUI_MAX_VECTOR_EDGES", ERUI_MAX_VECTOR_EDGES);
        s_edge_truncated = true;
        return;
    }
    ERVecEdge* edge = &s_edges[s_edge_count++];
    if (y0 < y1)
    {
        edge->x0 = x0;
        edge->y0 = y0;
        edge->x1 = x1;
        edge->y1 = y1;
        edge->direction = 1;
    }
    else
    {
        edge->x0 = x1;
        edge->y0 = y1;
        edge->x1 = x0;
        edge->y1 = y0;
        edge->direction = -1;
    }
}

/** @brief Adds coverage for a covered horizontal span [span_start,span_end] (screen px) at the given weight. */
static void cover_span(float span_start, float span_end, float weight, int clip_x0, int width)
{
    /* Reject non-finite spans: NaN/inf coordinates (from a malformed path) survive the clamps below and
     * turn (int)floorf(...) into a wild index that writes s_cover[] out of bounds. Defense in depth. */
    if (!isfinite(span_start) || !isfinite(span_end))
        return;
    if (span_start < (float)clip_x0)
        span_start = (float)clip_x0;
    if (span_end > (float)(clip_x0 + width))
        span_end = (float)(clip_x0 + width);
    if (span_end <= span_start)
        return;
    /* A pixel's share is worked out in screen space, so it is the same wherever the clip starts: a cached
     * drawing is rasterized under another clip than the one it is drawn under. */
    int screen_start = (int)span_start;
    if ((float)screen_start > span_start)
        screen_start--; /* the cast rounds a negative toward zero */
    int screen_end = (int)span_end;
    if ((float)screen_end > span_end)
        screen_end--;
    const int cell_start = screen_start - clip_x0;
    const int cell_end = screen_end - clip_x0;
    int high; /* highest cell index written, for the touched-range tracker */
    if (cell_start == cell_end)
    {
        s_cover[cell_start] += weight * (span_end - span_start);
        high = cell_start;
    }
    else
    {
        s_cover[cell_start] += weight * ((float)(screen_start + 1) - span_start);
        for (int cell = cell_start + 1; cell < cell_end; cell++)
            s_cover[cell] += weight;
        if (cell_end < width)
        {
            s_cover[cell_end] += weight * (span_end - (float)screen_end);
            high = cell_end;
        }
        else
        {
            high = cell_end - 1;
        }
    }
    /* Record the span so the row's clear + emit touch only covered pixels, not the whole clip width. */
    if (cell_start < s_row_low)
        s_row_low = cell_start;
    if (high + 1 > s_row_high)
        s_row_high = high + 1;
}

/** @brief Returns true when winding @p winding counts as "inside" under the given fill rule. */
static int rule_inside(int winding, int even_odd)
{
    return even_odd ? (winding & 1) : (winding != 0);
}

/** @brief Scales a premultiplied-ARGB pixel by an 8-bit coverage (all four channels), rounding to nearest. */
static inline uint32_t vgrad_scale(uint32_t pixel, uint32_t coverage)
{
    const uint32_t alpha = (((pixel >> 24) & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    const uint32_t red = (((pixel >> 16) & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    const uint32_t green = (((pixel >> 8) & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    const uint32_t blue = ((pixel & 0xFFU) * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    return (alpha << 24) | (red << 16) | (green << 8) | blue;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Images
 ---------------------------------------------------------------------------------------------------------------------*/

/* The image an ER_VECTOR_OP_IMAGE fills its parallelogram with, while that is rasterized. */
typedef struct
{
    const ImageEntry* entry; /**< NULL when no image is being drawn. */
    float a, b, c, d, e, f;  /**< Layout pixels to image pixels. */
    uint32_t alpha;          /**< 0 to 255. */
} VecImageFill;

static VecImageFill s_image_fill;

/** @brief One image pixel as premultiplied ARGB8888. */
static inline uint32_t vimg_fetch(const ImageEntry* image, int x, int y)
{
    const size_t pixel_index = (size_t)y * (size_t)image->width + (size_t)x;
    if (image->format == ER_IMAGE_RGB565)
    {
        const uint32_t pixel = ((const uint16_t*)image->pixels)[pixel_index];
        const uint32_t red5 = (pixel >> 11) & 0x1FU, green6 = (pixel >> 5) & 0x3FU, blue5 = pixel & 0x1FU;
        return 0xFF000000U | (((red5 << 3) | (red5 >> 2)) << 16) | (((green6 << 2) | (green6 >> 4)) << 8)
               | ((blue5 << 3) | (blue5 >> 2));
    }
    return ((const uint32_t*)image->pixels)[pixel_index];
}

/** @brief Mixes two premultiplied pixels; @p weight (0 to 256) goes to @p to. */
static inline uint32_t vimg_mix(uint32_t from, uint32_t to, uint32_t weight)
{
    const uint32_t keep = VEC_IMAGE_WEIGHT_ONE - weight;
    const uint32_t alpha_green =
        (((from >> 8) & 0x00FF00FFU) * keep + ((to >> 8) & 0x00FF00FFU) * weight) & 0xFF00FF00U;
    const uint32_t red_blue = (((from & 0x00FF00FFU) * keep + (to & 0x00FF00FFU) * weight) >> 8) & 0x00FF00FFU;
    return alpha_green | red_blue;
}

/** @brief Samples an image bilinearly at a point in its pixels, its edge pixels held past the edge. */
static uint32_t vimg_sample(const ImageEntry* image, float image_x, float image_y)
{
    const float last_x = (float)(image->width - 1), last_y = (float)(image->height - 1);
    image_x -= 0.5f;
    image_y -= 0.5f;
    image_x = image_x > 0.0f ? (image_x < last_x ? image_x : last_x) : 0.0f; /* NaN to 0 */
    image_y = image_y > 0.0f ? (image_y < last_y ? image_y : last_y) : 0.0f;
    const int x0 = (int)image_x, y0 = (int)image_y;
    const int x1 = x0 < image->width - 1 ? x0 + 1 : x0;
    const int y1 = y0 < image->height - 1 ? y0 + 1 : y0;
    const uint32_t weight_x = (uint32_t)((image_x - (float)x0) * (float)VEC_IMAGE_WEIGHT_ONE);
    const uint32_t weight_y = (uint32_t)((image_y - (float)y0) * (float)VEC_IMAGE_WEIGHT_ONE);
    const uint32_t top = vimg_mix(vimg_fetch(image, x0, y0), vimg_fetch(image, x1, y0), weight_x);
    const uint32_t bottom = vimg_mix(vimg_fetch(image, x0, y1), vimg_fetch(image, x1, y1), weight_x);
    return vimg_mix(top, bottom, weight_y);
}

/* gradient.c's always-compiled colour helpers, forward-declared here to keep this TU decoupled from the
 * node internals that gradient.h would pull in. */
uint32_t er_gradient_eval_stops(const ERGradientStop* stops, int count, float position);
uint32_t er_gradient_premul(uint32_t straight_argb);

#if ERUI_GRADIENT

/* Precomputed colour ramp: ERUI_VECTOR_GRAD_LUT premultiplied-ARGB entries sampled across t∈[0,1), rebuilt
 * once per gradient shape (build_grad_lut). The per-pixel sampler then indexes this instead of re-running the
 * stop search/interpolation (er_gradient_eval_stops) every pixel — the bulk of the conic dial's drag cost.
 * 256 matches 8-bit colour resolution; a RAM-tight board may lower it (a 1 KB internal buffer at 256) at the
 * cost of coarser colour steps. Tunable like the other vector pools (CMake cache var; see engine/README). */
#ifndef ERUI_VECTOR_GRAD_LUT
#define ERUI_VECTOR_GRAD_LUT 256
#endif
static uint32_t s_gradient_lut[ERUI_VECTOR_GRAD_LUT];

/** @brief Builds the premultiplied colour LUT for a gradient (one er_gradient_eval_stops per entry). */
static void build_grad_lut(const ERVectorGradient* gradient)
{
    for (int entry_index = 0; entry_index < ERUI_VECTOR_GRAD_LUT; entry_index++)
    {
        const float position = ((float)entry_index + 0.5f) / (float)ERUI_VECTOR_GRAD_LUT;
        s_gradient_lut[entry_index] =
            er_gradient_premul(er_gradient_eval_stops(gradient->stops, gradient->stop_count, position));
    }
}

/** @brief True if a gradient type is supported in this build (radial gated on ERUI_GRADIENT_RADIAL). */
static int vgrad_supported(int type)
{
    if (type == ER_GRADIENT_LINEAR)
        return 1;
#if ERUI_GRADIENT_RADIAL
    if (type == ER_GRADIENT_RADIAL)
        return 1;
#endif
#if ERUI_GRADIENT_CONIC
    if (type == ER_GRADIENT_CONIC)
        return 1;
#endif
    return 0;
}

/**
 * @brief Gradient parameter t at a pixel centre, given in the space the gradient's geometry is in.
 *        Linear: projection onto the axis A->B, normalized. Radial: distance from the centre over r.
 *        Conic: angle of (pixel - centre), clockwise from the top, minus the start angle, wrapped to [0,1).
 *        er_gradient_eval_stops() clamps t to the endpoint colours, so t is left unclamped here.
 */
static float vgrad_t(const ERVectorGradient* gradient, float pixel_x, float pixel_y)
{
#if ERUI_GRADIENT_RADIAL
    if (gradient->type == ER_GRADIENT_RADIAL)
    {
        const float offset_x = pixel_x - gradient->ax, offset_y = pixel_y - gradient->ay;
        return (gradient->r > VEC_DEGENERATE_EPSILON) ? sqrtf(offset_x * offset_x + offset_y * offset_y) / gradient->r
                                                      : 0.0f;
    }
#endif
#if ERUI_GRADIENT_CONIC
    if (gradient->type == ER_GRADIENT_CONIC)
    {
        /* atan2(dx, -dy): 0 at the top, increasing clockwise. Subtract the start angle, wrap to [0,1).
         * Uses the polynomial atan2 approximation — this runs per covered pixel on the drag hot path. */
        float turn_fraction =
            (er_fast_atan2(pixel_x - gradient->ax, -(pixel_y - gradient->ay)) - gradient->r) / (2.0f * ER_PI);
        turn_fraction -= floorf(turn_fraction);
        return turn_fraction;
    }
#endif
    {
        const float axis_x = gradient->bx - gradient->ax, axis_y = gradient->by - gradient->ay;
        const float axis_length_squared = axis_x * axis_x + axis_y * axis_y;
        if (axis_length_squared < VEC_DEGENERATE_EPSILON)
            return 0.0f;
        return ((pixel_x - gradient->ax) * axis_x + (pixel_y - gradient->ay) * axis_y) / axis_length_squared;
    }
}

/**
 * @brief Resolves a paint's 1-based gradient index into a framebuffer-space gradient (or NULL).
 *        Copies the table entry into @p resolved, offsets its op-tape (node-local) geometry by the node origin
 *        (origin_x, origin_y) to match the flattened path, and returns @p resolved — or NULL if the index is out
 *        of range, the type is unsupported in this build, or there are < 2 stops. Used for both fill and stroke.
 */
static const ERVectorGradient* resolve_grad(int gradient_number,
                                            const ERVectorGradient* gradients,
                                            int gradient_count,
                                            int origin_x,
                                            int origin_y,
                                            ERVectorGradient* resolved)
{
    if (gradient_number <= 0 || gradient_number > gradient_count || !gradients)
        return NULL;
    *resolved = gradients[gradient_number - 1];
    if (!vgrad_supported(resolved->type) || resolved->stop_count < 2)
        return NULL;
    resolved->ax += (float)origin_x; /* r is a length and is NOT offset */
    resolved->ay += (float)origin_y;
    resolved->bx += (float)origin_x;
    resolved->by += (float)origin_y;
    return resolved;
}

/**
 * @brief Whether a gradient paints every pixel of a row the same colour: an untransformed linear gradient
 *        whose axis is vertical, so the position along it does not depend on x.
 */
static inline bool grad_row_constant(const ERVectorGradient* gradient)
{
    return !s_transform && gradient->type == ER_GRADIENT_LINEAR && gradient->bx == gradient->ax;
}

/** @brief The premultiplied colour of a row-constant gradient on row @p row_y, as emit_row samples it at @p x. */
static inline uint32_t grad_row_pixel(const ERVectorGradient* gradient, int x, int row_y)
{
    const float position = vgrad_t(gradient, (float)x + 0.5f, (float)row_y + 0.5f);
    const float scaled = position * (float)ERUI_VECTOR_GRAD_LUT;
    const int lut_index = !(scaled > 0.0f)                        ? 0
                          : scaled >= (float)ERUI_VECTOR_GRAD_LUT ? ERUI_VECTOR_GRAD_LUT - 1
                                                                  : (int)scaled;
    return s_gradient_lut[lut_index];
}
#endif /* ERUI_GRADIENT */

/** @brief Hands @p pixel_count staged pixels of s_row, starting at clip-local @p x0, to the backend as one blend. */
static void flush_row(int x0, int pixel_count, int row_y, int clip_x0)
{
    er_blit_blend(s_row,
                  (int)(sizeof(uint32_t) * (size_t)pixel_count),
                  ER_ALPHA_OPAQUE,
                  clip_x0 + x0 + s_paint_move_x,
                  row_y + s_paint_move_y,
                  pixel_count,
                  1);
}

/**
 * @brief Blends the accumulated coverage row into the target, one backend call per covered stretch.
 *
 * Scans only [low,high) — the x-range cover_span() actually touched this row — and zeroes each
 * consumed cell so the next row starts clean without a full-width memset. For a thin stroke in a
 * wide clip this turns the per-row floor from O(clip width) into O(covered width).
 *
 * Covered pixels are staged into s_row as premultiplied ARGB and flushed through flush_row, instead
 * of going out as one er_blit_fill per equal-alpha run. An AA fringe carries a different alpha every
 * pixel, so that split cost one backend call — one clip walk, one dispatch, and on the DMA2D one
 * transfer fence — per PIXEL, and a row of a stroked ring cost a dozen or more. A stretch ends at the
 * first pixel whose coverage quantizes to alpha 0, so the pixels handed to the backend are exactly
 * the ones the run split wrote: a gap between subpaths (the two bands of a ring row) still costs
 * nothing, and no uncovered pixel is ever pushed through the blend.
 *
 * When @p gradient is non-NULL the fill colour is sampled per pixel from the gradient instead of the
 * constant @p color; that path stages uncovered pixels as alpha 0 (a no-op at the backend) and
 * flushes the whole range in one call.
 */
static void emit_row(uint32_t color, const ERVectorGradient* gradient, int row_y, int clip_x0, int low, int high)
{
    if (s_image_fill.entry)
    {
        const VecImageFill* fill = &s_image_fill;
        const int pixel_count = high - low;
        for (int offset = 0; offset < pixel_count; offset++)
        {
            float coverage = s_cover[low + offset];
            s_cover[low + offset] = 0.0f;
            if (coverage <= 0.0f)
            {
                s_row[offset] = 0U;
                continue;
            }
            if (coverage > 1.0f)
                coverage = 1.0f;
            float sample_x = (float)(clip_x0 + low + offset) + 0.5f, sample_y = (float)row_y + 0.5f;
            if (s_transform)
                point_to_layout(&sample_x, &sample_y);
            const float image_x = fill->a * sample_x + fill->c * sample_y + fill->e;
            const float image_y = fill->b * sample_x + fill->d * sample_y + fill->f;
            s_row[offset] = vgrad_scale(vimg_sample(fill->entry, image_x, image_y),
                                        (uint32_t)(coverage * (float)fill->alpha + 0.5f));
        }
        flush_row(low, pixel_count, row_y, clip_x0);
        return;
    }
#if ERUI_GRADIENT
    if (gradient)
    {
        const int pixel_count = high - low;
        /* A vertical linear gradient has one colour per row: look it up once, not per pixel. */
        const bool row_constant = grad_row_constant(gradient);
        const uint32_t row_pixel = row_constant ? grad_row_pixel(gradient, clip_x0 + low, row_y) : 0U;
        for (int offset = 0; offset < pixel_count; offset++)
        {
            float coverage = s_cover[low + offset];
            s_cover[low + offset] = 0.0f; /* consume so the cell is clean for the next row */
            if (coverage <= 0.0f)
            {
                s_row[offset] = 0u; /* uncovered: alpha 0 leaves the destination untouched */
                continue;
            }
            if (coverage > 1.0f)
                coverage = 1.0f;
            if (row_constant)
            {
                const uint32_t coverage_byte = (uint32_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f);
                /* Scaling by full coverage gives the pixel back unchanged. */
                s_row[offset] = coverage_byte == ER_CHANNEL_MAX ? row_pixel : vgrad_scale(row_pixel, coverage_byte);
                continue;
            }
            /* position -> LUT index (clamped; eval clamps to the endpoint colours, so an out-of-range position pins to
             * an end). The LUT entry is premultiplied, so scaling all four channels by coverage finishes the pixel — no
             * per-pixel stop interpolation or premultiply. */
            float sample_x = (float)(clip_x0 + low + offset) + 0.5f, sample_y = (float)row_y + 0.5f;
            if (s_transform)
                point_to_layout(&sample_x, &sample_y); /* the gradient's geometry is in layout space */
            const float position = vgrad_t(gradient, sample_x, sample_y);
            const float scaled = position * (float)ERUI_VECTOR_GRAD_LUT;
            const int lut_index = !(scaled > 0.0f)                        ? 0
                                  : scaled >= (float)ERUI_VECTOR_GRAD_LUT ? ERUI_VECTOR_GRAD_LUT - 1
                                                                          : (int)scaled;
            s_row[offset] = vgrad_scale(s_gradient_lut[lut_index], (uint32_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f));
        }
        flush_row(low, pixel_count, row_y, clip_x0);
        return;
    }
#else
    (void)gradient;
#endif
    const uint32_t paint_alpha = (color >> 24) & 0xFFU;
    const uint32_t color_red = (color >> 16) & 0xFFU, color_green = (color >> 8) & 0xFFU, color_blue = color & 0xFFU;
    /* A fully-covered pixel keeps the paint's own alpha, so its premultiplied value is fixed. */
    const uint32_t full_pixel = (paint_alpha << 24)
                                | (((color_red * paint_alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 16)
                                | (((color_green * paint_alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 8)
                                | ((color_blue * paint_alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX);
    /* One-entry premultiply cache: an AA fringe holds its alpha for a few pixels at a time. 0x100 is an
     * impossible alpha, so the first pixel of the row always misses. */
    uint32_t last_alpha = VEC_NO_ALPHA, last_pixel = 0U;
    int stretch_start = low; /* clip-local x of s_row[0] */
    int staged_count = 0;    /* pixels staged in s_row, not yet flushed */
    int column = low;
    while (column < high)
    {
        const float cell_coverage = s_cover[column];
        if (cell_coverage <= 0.0f)
        {
            /* Uncovered: the cells are already zero, so there is nothing to consume — but they end the
             * stretch, so the gap between the two bands of a ring row is never pushed through a blend.
             * Skipped as a run: for a thin stroke in a wide clip the gaps ARE the row. */
            if (staged_count > 0)
            {
                flush_row(stretch_start, staged_count, row_y, clip_x0);
                staged_count = 0;
            }
            do
            {
                column++;
            } while (column < high && s_cover[column] <= 0.0f);
            stretch_start = column;
            continue;
        }
        if (cell_coverage >= VEC_FULL_COVERAGE)
        {
            /* A fully-covered run is the paint colour at its own alpha from end to end, so it needs
             * none of the per-pixel coverage arithmetic — and past VEC_ROW_FILL_MIN no source row
             * either: it goes out as the one span shape a backend can hand to its blitter, which is
             * how a filled shape's interior stays a single fill per row (and DMA-able) as before. */
            int run = 1;
            while (column + run < high && s_cover[column + run] >= VEC_FULL_COVERAGE)
                run++;
            /* Consume the run so the cells are clean for the next row. memset because these runs are
             * long (a filled shape's interior is one of them) and 0.0f is all-zero bits; the per-cell
             * store below measures ~10% slower on a large fill. */
            memset(&s_cover[column], 0, sizeof(float) * (size_t)run);
            if (run >= VEC_ROW_FILL_MIN)
            {
                if (staged_count > 0)
                {
                    flush_row(stretch_start, staged_count, row_y, clip_x0);
                    staged_count = 0;
                }
                er_blit_fill(color, clip_x0 + column + s_paint_move_x, row_y + s_paint_move_y, run, 1);
                column += run;
                stretch_start = column;
                continue;
            }
            for (int run_index = 0; run_index < run; run_index++)
                s_row[staged_count++] = full_pixel;
            column += run;
            continue;
        }
        float coverage = cell_coverage;
        s_cover[column] = 0.0f; /* consume so the cell is clean for the next row */
        column++;
        if (coverage > 1.0f)
            coverage = 1.0f;
        const uint32_t alpha =
            (paint_alpha * (uint32_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f) + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
        if (alpha == 0U)
        {
            /* Ink too faint to show: nothing to blend, and — like an uncovered cell — it ends the
             * stretch, so the backend is handed exactly the pixels the per-run fills used to write. */
            if (staged_count > 0)
            {
                flush_row(stretch_start, staged_count, row_y, clip_x0);
                staged_count = 0;
            }
            stretch_start = column;
            continue;
        }
        if (alpha != last_alpha)
        {
            last_alpha = alpha;
            /* +127 rounds, which is what the backends' own div255 does when they premultiply a
             * straight-alpha fill — so an AA pixel keeps the exact value it had before the row blend
             * took over from er_blit_fill. */
            last_pixel = (alpha << 24) | (((color_red * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 16)
                         | (((color_green * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 8)
                         | ((color_blue * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX);
        }
        s_row[staged_count++] = last_pixel;
    }
    if (staged_count > 0)
        flush_row(stretch_start, staged_count, row_y, clip_x0);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Clips and masks: a row's value
 ---------------------------------------------------------------------------------------------------------------------*/

#if ERUI_VECTOR_MASK_EDGES > 0
/** @brief Adds a mask layer's covered span [span_start,span_end] (screen px) to s_row, in fixed point. */
static void mask_span(float span_start, float span_end, int clip_x0, int low, int high)
{
    if (!isfinite(span_start) || !isfinite(span_end))
        return;
    span_start -= (float)clip_x0;
    span_end -= (float)clip_x0;
    if (span_start < (float)low)
        span_start = (float)low;
    if (span_end > (float)high)
        span_end = (float)high;
    if (span_end <= span_start)
        return;
    const float weight = (float)(VEC_MASK_FULL / VEC_SUBSAMPLES);
    const int cell_start = (int)floorf(span_start);
    const int cell_end = (int)floorf(span_end);
    if (cell_start == cell_end)
    {
        s_row[cell_start] += (uint32_t)(weight * (span_end - span_start));
        return;
    }
    s_row[cell_start] += (uint32_t)(weight * ((float)(cell_start + 1) - span_start));
    for (int cell = cell_start + 1; cell < cell_end; cell++)
        s_row[cell] += VEC_MASK_FULL / VEC_SUBSAMPLES;
    if (cell_end < high)
        s_row[cell_end] += (uint32_t)(weight * (span_end - (float)cell_end));
}

/**
 * @brief Works out a layer's coverage of clip columns [low,high) on a row, into s_row.
 *
 * s_row is free until the row is staged, so it holds the coverage: VEC_MASK_FULL for a whole pixel.
 *
 * @return false when the layer covers none of them.
 */
static bool mask_layer_cover(const VecMaskLayer* layer, int row_y, int clip_x0, int low, int high)
{
    if ((float)(row_y + 1) <= layer->top || (float)row_y >= layer->bottom)
        return false;
    const ERVecEdge* edges = s_mask_edges + layer->start;
    bool covered = false;
    for (int subsample = 0; subsample < VEC_SUBSAMPLES; subsample++)
    {
        const float sample_y = (float)row_y + ((float)subsample + 0.5f) / (float)VEC_SUBSAMPLES;
        int cross_count = 0;
        for (int edge_index = 0; edge_index < layer->count; edge_index++)
        {
            const ERVecEdge* edge = &edges[edge_index];
            if (sample_y < edge->y0 || sample_y >= edge->y1)
                continue;
            /* Kept in order as it goes in: a mask's row crosses few edges. */
            const float x = edge->x0 + (edge->x1 - edge->x0) * (sample_y - edge->y0) / (edge->y1 - edge->y0);
            int insert_index = cross_count - 1;
            while (insert_index >= 0 && s_cross_x[insert_index] > x)
            {
                s_cross_x[insert_index + 1] = s_cross_x[insert_index];
                s_cross_direction[insert_index + 1] = s_cross_direction[insert_index];
                insert_index--;
            }
            s_cross_x[insert_index + 1] = x;
            s_cross_direction[insert_index + 1] = edge->direction;
            cross_count++;
        }
        int winding = 0;
        for (int cross_index = 0; cross_index < cross_count - 1; cross_index++)
        {
            winding += s_cross_direction[cross_index];
            if (!rule_inside(winding, layer->even_odd))
                continue;
            if (!covered)
            {
                memset(&s_row[low], 0, sizeof(uint32_t) * (size_t)(high - low));
                covered = true;
            }
            mask_span(s_cross_x[cross_index], s_cross_x[cross_index + 1], clip_x0, low, high);
        }
    }
    return covered;
}

/** @brief Works out one mask's value for clip columns [low,high) of a row, 0 to 255 each, into @p row. */
static void mask_group_row(const VecMaskGroup* group, uint8_t* row, int row_y, int clip_x0, int low, int high)
{
    memset(&row[low], 0, (size_t)(high - low));
    for (int layer_index = 0; layer_index < group->layer_count; layer_index++)
    {
        const VecMaskLayer* layer = &s_mask_layers[group->first_layer + layer_index];
        if (!mask_layer_cover(layer, row_y, clip_x0, low, high))
            continue;
        /* The layer is painted over what the earlier ones left, as far as it covers each pixel. */
        float value = (float)layer->value, strength = (float)layer->alpha / ER_CHANNEL_MAX_FLOAT;
        for (int column = low; column < high; column++)
        {
            const uint32_t covered = s_row[column];
            if (covered == 0U)
                continue;
#if ERUI_GRADIENT
            if (layer->gradient)
            {
                float sample_x = (float)(clip_x0 + column) + 0.5f, sample_y = (float)row_y + 0.5f;
                if (s_transform)
                    point_to_layout(&sample_x, &sample_y);
                const uint32_t color = er_gradient_eval_stops(
                    layer->gradient->stops,
                    layer->gradient->stop_count,
                    vgrad_t(layer->gradient, sample_x - (float)s_mask_origin_x, sample_y - (float)s_mask_origin_y));
                strength = (float)((color >> 24) & 0xFFU) / ER_CHANNEL_MAX_FLOAT;
                value = (group->kind == ER_VECTOR_MASK_LUMINANCE)
                            ? VEC_LUMINANCE_RED * (float)((color >> 16) & 0xFFU)
                                  + VEC_LUMINANCE_GREEN * (float)((color >> 8) & 0xFFU)
                                  + VEC_LUMINANCE_BLUE * (float)(color & 0xFFU)
                            : ER_CHANNEL_MAX_FLOAT;
            }
#endif
            const float share = strength * (covered >= VEC_MASK_FULL ? 1.0f : (float)covered / (float)VEC_MASK_FULL);
            const float before = (float)row[column];
            row[column] = (uint8_t)(before + (value - before) * share + 0.5f);
        }
    }
}

/**
 * @brief Scales a row's coverage, clip columns [low,high) of s_cover, by the masks in force.
 *
 * Only the pixels the shape touched are worked out, so a mask costs nothing where its shape is not.
 */
static void mask_apply_row(int row_y, int clip_x0, int low, int high)
{
    for (int group_index = 0; group_index < s_mask_group_count; group_index++)
    {
        if (group_index == 0)
        {
            mask_group_row(&s_mask_groups[0], s_mask_row, row_y, clip_x0, low, high);
            continue;
        }
        mask_group_row(&s_mask_groups[group_index], s_mask_group_row, row_y, clip_x0, low, high);
        for (int column = low; column < high; column++)
            s_mask_row[column] = (uint8_t)(((uint32_t)s_mask_row[column] * s_mask_group_row[column] + ER_CHANNEL_ROUND)
                                           / ER_CHANNEL_MAX);
    }
    for (int column = low; column < high; column++)
    {
        if (s_mask_row[column] != ER_CHANNEL_MAX)
            s_cover[column] *= (float)s_mask_row[column] / ER_CHANNEL_MAX_FLOAT;
    }
}
#endif /* ERUI_VECTOR_MASK_EDGES > 0 */

#if VEC_RUNS
/*----------------------------------------------------------------------------------------------------------------------
 - Coverage runs: writing
 ---------------------------------------------------------------------------------------------------------------------*/

static ERVecCache* s_run_entry;
static ERVecRuns* s_run_target; /**< The run set a pass is being rasterized into, in place of the target. */
static int32_t s_run_row_start; /**< Where the open row's byte count sits in the pool. */
static int s_run_cursor;        /**< Column the open row's next token starts at. */
static bool s_run_failed;       /**< The run set did not fit, or its rows came out of order. */

/** @brief Appends a byte to the run pool. */
static void run_byte(uint32_t value)
{
    if (s_run_entry->run_bytes >= ERUI_VECTOR_CACHE_RUN_BYTES)
    {
        s_run_failed = true;
        return;
    }
    s_run_entry->run_pool[s_run_entry->run_bytes++] = (uint8_t)value;
}

/** @brief Appends a token's header. */
static void run_token(uint32_t kind, int length)
{
    if (length <= VEC_RUN_SHORT_MAX)
    {
        run_byte((kind << VEC_RUN_KIND_SHIFT) | (uint32_t)length);
        return;
    }
    if (length > UINT16_MAX)
        s_run_failed = true;
    run_byte(kind << VEC_RUN_KIND_SHIFT);
    run_byte((uint32_t)length & 0xFFU);
    run_byte((uint32_t)length >> 8);
}

/** @brief Writes the open row's byte count. */
static void run_row_close(void)
{
    if (s_run_target->rows == 0 || s_run_failed)
        return;
    const int32_t length = s_run_entry->run_bytes - s_run_row_start - VEC_RUN_ROW_HEADER;
    if (length > UINT16_MAX)
    {
        s_run_failed = true;
        return;
    }
    s_run_entry->run_pool[s_run_row_start] = (uint8_t)((uint32_t)length & 0xFFU);
    s_run_entry->run_pool[s_run_row_start + 1] = (uint8_t)((uint32_t)length >> 8);
}

/** @brief One pixel's coverage byte: from a coverage row, from premultiplied pixels, or full with neither. */
static inline uint32_t run_value(const float* cover, const uint32_t* pixels, int index)
{
    if (pixels)
        return pixels[index] >> 24;
    if (!cover)
        return ER_CHANNEL_MAX;
    const float coverage = cover[index];
    if (coverage <= 0.0f)
        return 0U;
    if (coverage >= VEC_FULL_COVERAGE)
        return ER_CHANNEL_MAX;
    return (uint32_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f); /* as emit_row quantizes it */
}

/**
 * @brief Appends @p count pixels of row @p row_y, from column @p x, to the run set being built.
 *
 * Rows arrive top to bottom and a row's pixels left to right; rows in between are stored empty.
 */
static void run_put(int row_y, int x, const float* cover, const uint32_t* pixels, int count)
{
    ERVecRuns* runs = s_run_target;
    const int open_row = runs->y0 + runs->rows - 1;
    if (row_y < open_row || row_y < runs->y0)
    {
        s_run_failed = true;
        return;
    }
    while (runs->y0 + runs->rows <= row_y && !s_run_failed)
    {
        run_row_close();
        s_run_row_start = s_run_entry->run_bytes;
        run_byte(0U);
        run_byte(0U);
        runs->rows++;
        s_run_cursor = runs->x0;
    }
    int index = 0;
    while (index < count && !s_run_failed)
    {
        const uint32_t first = run_value(cover, pixels, index);
        const bool flat = first == 0U || first == ER_CHANNEL_MAX;
        int end = index + 1;
        while (end < count)
        {
            const uint32_t value = run_value(cover, pixels, end);
            if (flat ? value != first : (value == 0U || value == ER_CHANNEL_MAX))
                break;
            end++;
        }
        if (first != 0U)
        {
            const int start_x = x + index;
            if (start_x < s_run_cursor)
            {
                s_run_failed = true;
                return;
            }
            if (start_x > s_run_cursor)
                run_token(ER_VEC_RUN_GAP, start_x - s_run_cursor);
            run_token(flat ? ER_VEC_RUN_FULL : ER_VEC_RUN_COVER, end - index);
            if (!flat)
                for (int pixel = index; pixel < end; pixel++)
                    run_byte(run_value(cover, pixels, pixel));
            s_run_cursor = x + end;
        }
        index = end;
    }
}

/** @brief Starts a run set whose rows begin at (@p x0, @p y0). */
static void run_begin(ERVecCache* entry, ERVecRuns* runs, int x0, int y0)
{
    runs->built = false;
    runs->start = entry->run_bytes;
    runs->x0 = x0;
    runs->y0 = y0;
    runs->rows = 0;
    s_run_entry = entry;
    s_run_target = runs;
    s_run_row_start = 0;
    s_run_cursor = x0;
    s_run_failed = false;
}

/** @brief Ends the run set. @return false, with its bytes given back, when it did not fit. */
static bool run_end(void)
{
    ERVecRuns* runs = s_run_target;
    run_row_close();
    s_run_target = 0;
    if (s_run_failed)
    {
        s_run_entry->run_bytes = runs->start;
        return false;
    }
    runs->built = true;
    return true;
}

/** @brief Takes a rasterized row's coverage into the run set, and leaves the row clean. */
static void run_cover_row(int row_y, int clip_x0, int low, int high)
{
    run_put(row_y, clip_x0 + low, &s_cover[low], 0, high - low);
    memset(&s_cover[low], 0, sizeof(float) * (size_t)(high - low));
}

/**
 * @brief The pixel box a run set covers, from ink bounds grown by @p margin.
 *
 * @return false when the ink is too far out or too wide a row to keep.
 */
static bool run_box(float bounds_x0, float bounds_y0, float bounds_x1, float bounds_y1, float margin, int box[4])
{
    if (!(bounds_x0 > -VEC_RUN_REACH && bounds_y0 > -VEC_RUN_REACH && bounds_x1 < VEC_RUN_REACH
          && bounds_y1 < VEC_RUN_REACH))
        return false;
    box[0] = (int)floorf(bounds_x0 - margin);
    box[1] = (int)floorf(bounds_y0 - margin);
    box[2] = (int)ceilf(bounds_x1 + margin) + 1;
    box[3] = (int)ceilf(bounds_y1 + margin) + 1;
    return box[2] - box[0] <= ERUI_MAX_VECTOR_ROW;
}
#endif /* VEC_RUNS */

/* Indices of edges crossing the current scanline (the active-edge table). */
static int s_active[ERUI_MAX_VECTOR_EDGES];

/** @brief Works out the screen corners of the active transform's box. */
static void box_corners_update(void)
{
    const float layout_x[4] = {s_transform->box_x0, s_transform->box_x1, s_transform->box_x1, s_transform->box_x0};
    const float layout_y[4] = {s_transform->box_y0, s_transform->box_y0, s_transform->box_y1, s_transform->box_y1};
    for (int corner = 0; corner < 4; corner++)
    {
        s_box_x[corner] = layout_x[corner];
        s_box_y[corner] = layout_y[corner];
        point_to_screen(&s_box_x[corner], &s_box_y[corner]);
    }
}

/**
 * @brief The stretch of a scanline inside the transformed node box.
 *
 * The box is convex, so a scanline crosses it in one stretch. Spans are trimmed to it, which clips ink
 * to the turned box the way the clip rect clips an unturned one.
 *
 * @return false when the scanline misses the box.
 */
static bool box_span(float sample_y, float* span_start, float* span_end)
{
    float low = VEC_UNBOUNDED, high = -VEC_UNBOUNDED;
    for (int corner = 0; corner < 4; corner++)
    {
        const int next = (corner + 1) & 3;
        const float y0 = s_box_y[corner], y1 = s_box_y[next];
        if ((sample_y < y0) == (sample_y < y1))
            continue;
        const float x = s_box_x[corner] + (s_box_x[next] - s_box_x[corner]) * (sample_y - y0) / (y1 - y0);
        if (x < low)
            low = x;
        if (x > high)
            high = x;
    }
    *span_start = low;
    *span_end = high;
    return high > low;
}

/**
 * @brief Rasterizes an edge list into the clip box with anti-aliasing.
 *
 * @p edges is normally this file's own scratch (s_edges) just built for the pass, but a cache replay
 * hands in a recorded list instead — the pointer indirection is what lets replay skip the geometry
 * build entirely. @p edge_count must not exceed ERUI_MAX_VECTOR_EDGES (the sort/active tables are sized
 * to it); every producer — the build path and the cache recorder — enforces that cap.
 */
static void rasterize(const ERVecEdge* edges,
                      int edge_count,
                      uint32_t color,
                      const ERVectorGradient* gradient,
                      int even_odd,
                      int clip_x0,
                      int clip_y0,
                      int clip_x1,
                      int clip_y1)
{
    /* Bail on a fully-transparent solid colour — unless a gradient supplies the fill colour instead. */
    if (edge_count == 0 || (!gradient && ((color >> 24) & 0xFFU) == 0U))
        return;
    const int width = clip_x1 - clip_x0;
    if (width <= 0)
        return;
    if (width > ERUI_MAX_VECTOR_ROW)
    {
        ERUI_VECTOR_WARN_ONCE("ERUI_MAX_VECTOR_ROW", ERUI_MAX_VECTOR_ROW);
        return;
    }
#if ERUI_GRADIENT
    /* Build the colour LUT once per gradient shape — the per-pixel sampler (emit_row) then indexes it
     * instead of interpolating the stops every pixel. */
    if (gradient)
        build_grad_lut(gradient);
#endif

    float top_y = VEC_UNBOUNDED, bottom_y = -VEC_UNBOUNDED;
    for (int edge_index = 0; edge_index < edge_count; edge_index++)
    {
        if (edges[edge_index].y0 < top_y)
            top_y = edges[edge_index].y0;
        if (edges[edge_index].y1 > bottom_y)
            bottom_y = edges[edge_index].y1;
    }
    /* Clamped to the clip in float first: an edge from app geometry can run past the int range, where the cast is
     * undefined. */
    int row_min = top_y > (float)clip_y0 ? (top_y < (float)clip_y1 ? (int)floorf(top_y) : clip_y1) : clip_y0;
    int row_max = bottom_y < (float)clip_y1 ? (bottom_y > (float)clip_y0 ? (int)ceilf(bottom_y) : clip_y0) : clip_y1;
    if (row_max <= row_min)
        return;

    /* Order edges top-to-bottom so each scanline only tests the few edges actually crossing it (an
     * active-edge table) instead of all of them — the difference between O(edges*rows) and ~O(rows),
     * which is what makes a long arc stroke cheap to rasterize.
     *
     * The ordering is a counting sort on the edge's integer START ROW: one linear pass to histogram,
     * one to place, no comparator calls and no data movement beyond a 2-byte index — where the qsort
     * this replaces cost O(n log n) indirect calls, repeated for every fill, every stroke and every
     * damage rect the node straddles. Rows map to buckets through a shift, so a clip taller than the
     * bucket table just puts a few rows in each bucket. Buckets are activated WHOLE, in row order, so
     * edges need no ordering within one: activating an edge a row or two early is harmless — the
     * crossing test below ignores it until its own y0, and the retire pass drops it once it ends. */
    const int row_count = row_max - row_min;
    int shift = 0;
    while ((row_count >> shift) >= ERUI_VECTOR_SORT_BUCKETS)
        shift++;
    const int bucket_count = ((row_count - 1) >> shift) + 1;
    memset(s_buckets, 0, sizeof(VecIdx) * (size_t)bucket_count);
    for (int edge_index = 0; edge_index < edge_count; edge_index++)
    {
        const int row = edge_start_row(edges[edge_index].y0, row_min, row_max);
        if (row < 0)
            continue; /* starts below the last row scanned: it can never cross one */
        s_buckets[row >> shift]++;
    }
    int total = 0;
    for (int bucket = 0; bucket < bucket_count; bucket++)
    {
        const int bucket_size = (int)s_buckets[bucket];
        s_buckets[bucket] = (VecIdx)total; /* bucket start; the placement pass advances it to the bucket END */
        total += bucket_size;
    }
    if (total == 0)
        return;
    for (int edge_index = 0; edge_index < edge_count; edge_index++)
    {
        const int row = edge_start_row(edges[edge_index].y0, row_min, row_max);
        if (row < 0)
            continue;
        s_order[s_buckets[row >> shift]++] = (VecIdx)edge_index;
    }

    const float subsample_weight = 1.0f / (float)VEC_SUBSAMPLES;
    int next = 0;         /* next edge (in bucket order) not yet activated */
    int active_count = 0; /* count in s_active */

    for (int row_y = row_min; row_y < row_max; row_y++)
    {
        /* Activate this row's bucket (and any before it); retire edges that ended above the row. */
        const int activate_end = (int)s_buckets[(row_y - row_min) >> shift];
        while (next < activate_end)
            s_active[active_count++] = (int)s_order[next++];
        for (int active_index = 0; active_index < active_count;)
        {
            if (edges[s_active[active_index]].y1 <= (float)row_y)
                s_active[active_index] = s_active[--active_count];
            else
                active_index++;
        }

        /* s_cover is left zeroed by the previous row's emit_row (which clears every cell it consumes),
         * so no full-width memset is needed; track the x-range this row actually touches instead. */
        s_row_low = width;
        s_row_high = 0;
        for (int subsample = 0; subsample < VEC_SUBSAMPLES; subsample++)
        {
            const float sample_y = (float)row_y + ((float)subsample + 0.5f) * subsample_weight;
            /* Collect crossings of this sub-scanline from the active set only. */
            int cross_count = 0;
            for (int active_index = 0; active_index < active_count; active_index++)
            {
                const ERVecEdge* edge = &edges[s_active[active_index]];
                if (sample_y < edge->y0 || sample_y >= edge->y1)
                    continue;
                const float fraction = (sample_y - edge->y0) / (edge->y1 - edge->y0);
                s_cross_x[cross_count] = edge->x0 + (edge->x1 - edge->x0) * fraction;
                s_cross_direction[cross_count] = edge->direction;
                cross_count++;
            }
            if (cross_count < 2)
                continue;
            float box_start = 0.0f, box_end = 0.0f;
            if (s_transform && !box_span(sample_y, &box_start, &box_end))
                continue;
            /* Insertion sort crossings by x (m is small in practice). A row that many edges cross is put nearly in
             * order by wider passes first, which keeps the sort well under m squared. */
            if (cross_count > VEC_CROSS_PRESORT_MIN)
                cross_presort(cross_count);
            for (int cross_index = 1; cross_index < cross_count; cross_index++)
            {
                const float key_x = s_cross_x[cross_index];
                const int key_direction = s_cross_direction[cross_index];
                int insert_index = cross_index - 1;
                while (insert_index >= 0 && s_cross_x[insert_index] > key_x)
                {
                    s_cross_x[insert_index + 1] = s_cross_x[insert_index];
                    s_cross_direction[insert_index + 1] = s_cross_direction[insert_index];
                    insert_index--;
                }
                s_cross_x[insert_index + 1] = key_x;
                s_cross_direction[insert_index + 1] = key_direction;
            }
            /* Walk crossings, accumulating winding; emit covered spans. */
            int winding = 0;
            for (int cross_index = 0; cross_index < cross_count - 1; cross_index++)
            {
                winding += s_cross_direction[cross_index];
                if (!rule_inside(winding, even_odd))
                    continue;
                float span_start = s_cross_x[cross_index], span_end = s_cross_x[cross_index + 1];
                if (s_transform)
                {
                    if (span_start < box_start)
                        span_start = box_start;
                    if (span_end > box_end)
                        span_end = box_end;
                }
                cover_span(span_start, span_end, subsample_weight, clip_x0, width);
            }
        }
        if (s_row_high > s_row_low)
        {
#if VEC_RUNS
            if (s_run_target)
            {
                run_cover_row(row_y, clip_x0, s_row_low, s_row_high);
                continue;
            }
#endif
#if ERUI_VECTOR_MASK_EDGES > 0
            if (s_mask_group_count > 0 && !s_mask_failed)
                mask_apply_row(row_y, clip_x0, s_row_low, s_row_high);
#endif
            emit_row(color, gradient, row_y, clip_x0, s_row_low, s_row_high);
        }
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Fill + stroke
 ---------------------------------------------------------------------------------------------------------------------*/

#if ERUI_VECTOR_CACHE_NODES > 0
/**
 * @brief Appends the just-built edge list (s_edges) to the recording entry as one replay pass.
 *
 * Stores the pass's ink bounds off the edges so replay can skip it for a clip that cannot see it —
 * the cached counterpart of shape_clipped_out (which reads the tape the replay no longer walks).
 *
 * @return false when the entry is out of pass or edge capacity (the recording must be discarded).
 */
static bool record_pass(uint8_t kind, int paint_index)
{
    ERVecCache* entry = s_recording;
    if (s_edge_count == 0)
        return true; /* nothing painted, nothing to replay */
    if (entry->pass_count >= ERUI_VECTOR_CACHE_PASSES || entry->edge_count + s_edge_count > ERUI_VECTOR_CACHE_EDGES)
    {
        ERUI_WARN_ONCE("embedded-react vector: edge cache entry full (ERUI_VECTOR_CACHE_EDGES %d / "
                       "ERUI_VECTOR_CACHE_PASSES %d) - node repaints uncached; raise them.\n",
                       (int)ERUI_VECTOR_CACHE_EDGES,
                       (int)ERUI_VECTOR_CACHE_PASSES);
        return false;
    }
    ERVecPass* pass = &entry->passes[entry->pass_count++];
    pass->kind = kind;
    pass->paint = (uint16_t)paint_index;
    pass->start = entry->edge_count;
    pass->count = s_edge_count;
    pass->runs[0].built = false;
    pass->runs[1].built = false;
    float bounds_x0 = VEC_UNBOUNDED, bounds_y0 = VEC_UNBOUNDED, bounds_x1 = -VEC_UNBOUNDED, bounds_y1 = -VEC_UNBOUNDED;
    for (int edge_index = 0; edge_index < s_edge_count; edge_index++)
    {
        const ERVecEdge* edge = &s_edges[edge_index];
        const float low_x = (edge->x0 < edge->x1) ? edge->x0 : edge->x1;
        const float high_x = (edge->x0 < edge->x1) ? edge->x1 : edge->x0;
        if (low_x < bounds_x0)
            bounds_x0 = low_x;
        if (high_x > bounds_x1)
            bounds_x1 = high_x;
        if (edge->y0 < bounds_y0)
            bounds_y0 = edge->y0; /* edges are normalized y0 <= y1 */
        if (edge->y1 > bounds_y1)
            bounds_y1 = edge->y1;
    }
    pass->bounds_x0 = bounds_x0;
    pass->bounds_y0 = bounds_y0;
    pass->bounds_x1 = bounds_x1;
    pass->bounds_y1 = bounds_y1;
    memcpy(entry->edges + entry->edge_count, s_edges, (size_t)s_edge_count * sizeof(ERVecEdge));
    entry->edge_count += s_edge_count;
    return true;
}
#endif /* ERUI_VECTOR_CACHE_NODES > 0 */

#if ERUI_VECTOR_CACHE_NODES > 0
/** @brief Maps a just-recorded layout-space edge list (s_edges) to the screen in place, ready to rasterize. */
static void recorded_edges_to_screen(void)
{
    if (!s_transform)
        return;
    for (int edge_index = 0; edge_index < s_edge_count; edge_index++)
    {
        ERVecEdge* edge = &s_edges[edge_index];
        point_to_screen(&edge->x0, &edge->y0);
        point_to_screen(&edge->x1, &edge->y1);
        if (edge->y0 > edge->y1)
        {
            const float swap_x = edge->x0, swap_y = edge->y0;
            edge->x0 = edge->x1;
            edge->y0 = edge->y1;
            edge->x1 = swap_x;
            edge->y1 = swap_y;
            edge->direction = -edge->direction;
        }
    }
}
#endif /* ERUI_VECTOR_CACHE_NODES > 0 */

/** @brief Adds closed fill edges from every subpath to s_edges, honoring s_edge_y_top/s_edge_y_bottom. */
static void fill_edges(void)
{
    for (int subpath_index = 0; subpath_index < s_subpath_count; subpath_index++)
    {
        const VecSub* subpath = &s_subpaths[subpath_index];
        if (subpath->count < 2)
            continue;
        for (int point_index = 0; point_index < subpath->count - 1; point_index++)
            edge_add(s_point_x[subpath->start + point_index],
                     s_point_y[subpath->start + point_index],
                     s_point_x[subpath->start + point_index + 1],
                     s_point_y[subpath->start + point_index + 1]);
        /* Fill implicitly closes every subpath. */
        edge_add(s_point_x[subpath->start + subpath->count - 1],
                 s_point_y[subpath->start + subpath->count - 1],
                 s_point_x[subpath->start],
                 s_point_y[subpath->start]);
    }
}

/** @brief Builds closed fill edges from every subpath (into s_edges, honoring s_edge_y_top/s_edge_y_bottom). */
static void fill_build(void)
{
    s_edge_count = 0;
    s_edge_truncated = false;
    fill_edges();
}

/** @brief Builds closed edges from every subpath and rasterizes the fill (recording it when armed). */
static void fill_shape(uint32_t color,
                       const ERVectorGradient* gradient,
                       int even_odd,
                       int paint_index,
                       int clip_x0,
                       int clip_y0,
                       int clip_x1,
                       int clip_y1)
{
#if ERUI_VECTOR_CACHE_NODES > 0
    if (VEC_RECORDING())
    {
        /* Record mode: build the FULL edge list (no clip-row drop) so any later clip can replay it. */
        s_edge_y_top = -VEC_UNBOUNDED;
        s_edge_y_bottom = VEC_UNBOUNDED;
        fill_build();
        if (s_edge_truncated)
        {
            /* The unclipped build overflowed the edge pool; a clipped build may keep edges this one
             * dropped, so abandon the recording and fall through to the legacy build for THIS render. */
            s_recording_failed = true;
        }
        else
        {
            if (!record_pass(ER_VEC_PASS_FILL, paint_index))
                s_recording_failed = true;
            /* The built edges are complete either way — rasterize them directly. */
            recorded_edges_to_screen();
            rasterize(s_edges, s_edge_count, color, gradient, even_odd, clip_x0, clip_y0, clip_x1, clip_y1);
            return;
        }
    }
#else
    (void)paint_index;
#endif
    s_edge_y_top = (float)clip_y0;
    s_edge_y_bottom = (float)clip_y1;
    fill_build();
    rasterize(s_edges, s_edge_count, color, gradient, even_odd, clip_x0, clip_y0, clip_x1, clip_y1);
}

/** @brief Adds a filled convex quad (4 corners, CCW or CW) as edges. */
static void add_quad(float x0, float y0, float x1, float y1, float x2, float y2, float x3, float y3)
{
    edge_add(x0, y0, x1, y1);
    edge_add(x1, y1, x2, y2);
    edge_add(x2, y2, x3, y3);
    edge_add(x3, y3, x0, y0);
}

/**
 * @brief Adds a filled disc (used for round caps) approximated by an n-gon.
 *
 * The perimeter is traversed CLOCKWISE (angle decreasing) so the disc's winding sign matches the segment
 * quads from add_quad(). A round cap disc overlaps the stroke body it sits on; under the nonzero rule
 * matching signs make the overlap add (stay filled) — the opposite winding would cancel it to zero and
 * punch a half-circle hole at each arc end.
 */
static void add_disc(float center_x, float center_y, float radius)
{
    if (!(radius > 0.0f))
        return;
    /* Capped before the cast: a stroke width from app geometry can run past the int range. */
    const float screen_radius = radius * s_detail;
    int segment_count = screen_radius < (float)VEC_DISC_SEGMENTS_MAX / VEC_DISC_SEGMENTS_PER_PX
                            ? (int)(screen_radius * VEC_DISC_SEGMENTS_PER_PX)
                            : VEC_DISC_SEGMENTS_MAX;
    if (segment_count < VEC_DISC_SEGMENTS_MIN)
        segment_count = VEC_DISC_SEGMENTS_MIN;
    if (segment_count > VEC_DISC_SEGMENTS_MAX)
        segment_count = VEC_DISC_SEGMENTS_MAX;
    float previous_x = center_x + radius, previous_y = center_y;
    for (int segment_index = 1; segment_index <= segment_count; segment_index++)
    {
        const float angle = -2.0f * ER_PI * (float)segment_index / (float)segment_count;
        const float next_x = center_x + radius * cosf(angle);
        const float next_y = center_y + radius * sinf(angle);
        edge_add(previous_x, previous_y, next_x, next_y);
        previous_x = next_x;
        previous_y = next_y;
    }
}

/** @brief Adds a triangle as edges (for bevel/miter joins). */
static void add_tri(float x0, float y0, float x1, float y1, float x2, float y2)
{
    edge_add(x0, y0, x1, y1);
    edge_add(x1, y1, x2, y2);
    edge_add(x2, y2, x0, y0);
}

/** @brief Unit direction + length of a segment; false when it is degenerate (nothing to stroke). */
static bool seg_dir(float x0, float y0, float x1, float y1, float* unit_x, float* unit_y, float* length)
{
    const float delta_x = x1 - x0, delta_y = y1 - y0;
    const float segment_length = sqrtf(delta_x * delta_x + delta_y * delta_y);
    if (segment_length < VEC_DEGENERATE_EPSILON)
        return false;
    *unit_x = delta_x / segment_length;
    *unit_y = delta_y / segment_length;
    *length = segment_length;
    return true;
}

/**
 * @brief Decides whether a vertex's join can be folded into its two segment quads instead of drawn.
 *
 * Two quads butted at a vertex leave the whole pie slice between them uncovered — the join's job is to
 * fill it, and dropping one notches the stroke by the slice's width (~half_width * turn angle), which is why a
 * near-collinear test alone cannot skip it without leaving a visible bite. Mitering BOTH sides of the
 * shared corner instead closes the slice exactly: the two quads then meet along the angle bisector,
 * with the corner pushed out to half_width/cos(t/2) — and when that is within VEC_JOIN_TOLERANCE of half_width, the
 * result is within a sub-pixel of the round/bevel join it replaces, whichever style is set. That makes it free to apply
 * on smooth flattened curves, where it drops the per-vertex join geometry (and its trig) entirely: an arc's every
 * vertex used to pay for a triangle fan covering a gap thinner than a pixel.
 *
 * @param[in]  in_x,in_y,in_length  Incoming segment direction (unit) and length.
 * @param[in]  out_x,out_y,out_length  Outgoing segment direction (unit) and length.
 * @param[in]  half_width  Stroke half-width.
 * @param[in]  merge_dot   Minimum dot product for the miter to stay within tolerance (see caller).
 * @param[out] offset_x,offset_y       Corner offset vector: the shared corners are vertex +/- (offset_x,offset_y).
 *
 * @return true when the join merged, in which case NO join geometry is needed at this vertex.
 */
static bool join_merge(float in_x,
                       float in_y,
                       float in_length,
                       float out_x,
                       float out_y,
                       float out_length,
                       float half_width,
                       float merge_dot,
                       float* offset_x,
                       float* offset_y)
{
    const float dot = in_x * out_x + in_y * out_y;
    if (dot <= 0.0f || dot < merge_dot)
        return false;
    const float cross = in_x * out_y - in_y * out_x;
    float slide = 0.0f; /* how far the corner slides ALONG the incoming segment; 0 when collinear */
    if (fabsf(cross) > VEC_DEGENERATE_EPSILON)
    {
        slide = half_width * (dot - 1.0f) / cross; /* = -/+ r * tan(t/2) */
        /* Never eat more than a quarter of either segment. Both ends of a segment slide, and on a
         * zigzag they slide OPPOSITE ways (the turn flips sign), so anything looser lets a quad pinch
         * shut at one corner and drop the sliver of coverage the join used to hold. Past the limit the
         * corner simply does not merge and the join is drawn as before. */
        const float slide_limit = VEC_JOIN_SLIDE_LIMIT * ((in_length < out_length) ? in_length : out_length);
        if (slide > slide_limit || slide < -slide_limit)
            return false;
    }
    *offset_x = -in_y * half_width + in_x * slide;
    *offset_y = in_x * half_width + in_y * slide;
    return true;
}

/**
 * @brief Adds the join geometry at a vertex whose corner could not be merged (a real corner).
 *
 * Round joins fan the outer gap with triangles back to the vertex, bevel uses one triangle, and miter
 * extends to the intersection of the outer offset lines (falling back to bevel past the miter limit).
 *
 * @param[in] vertex_x,vertex_y    Vertex position.
 * @param[in] in_x,in_y  Incoming segment direction (unit).
 * @param[in] out_x,out_y  Outgoing segment direction (unit).
 * @param[in] half_width  Stroke half-width.
 * @param[in] join        ER_VECTOR_JOIN_* style.
 * @param[in] miter       Miter limit (multiples of the half-width).
 */
static void add_join(float vertex_x,
                     float vertex_y,
                     float in_x,
                     float in_y,
                     float out_x,
                     float out_y,
                     float half_width,
                     int join,
                     float miter)
{
    /* Outer side normals + which side carries the gap. */
    const float in_normal_x = -in_y * half_width, in_normal_y = in_x * half_width;
    const float out_normal_x = -out_y * half_width, out_normal_y = out_x * half_width;
    const float cross = in_x * out_y - in_y * out_x;
    const float side = (cross < 0.0f) ? 1.0f : -1.0f; /* pick the outer offsets */
    const float outer_in_x = vertex_x + side * in_normal_x, outer_in_y = vertex_y + side * in_normal_y;
    const float outer_out_x = vertex_x + side * out_normal_x, outer_out_y = vertex_y + side * out_normal_y;

    if (join == ER_VECTOR_JOIN_ROUND)
    {
        /* Fan the outer gap with triangles back to the vertex — a true round join in a handful of
         * edges (one triangle for a gentle bend), not a full disc per vertex. */
        const float start_angle = atan2f(outer_in_y - vertex_y, outer_in_x - vertex_x);
        const float end_angle = atan2f(outer_out_y - vertex_y, outer_out_x - vertex_x);
        float turn = end_angle - start_angle;
        while (turn > ER_PI)
            turn -= 2.0f * ER_PI;
        while (turn < -ER_PI)
            turn += 2.0f * ER_PI;
        /* A path that doubles back turns by half a circle, and rounding can wrap that to either sign. The fan
         * goes round the tip, the way the outer side was picked. */
        if (in_x * out_x + in_y * out_y < 0.0f && (side > 0.0f) == (turn > 0.0f))
            turn += (side > 0.0f) ? -2.0f * ER_PI : 2.0f * ER_PI;
        /* A NaN corner (app geometry) gives a NaN turn, which the int cast would leave undefined. */
        int steps = fabsf(turn) < INFINITY ? (int)ceilf(fabsf(turn) / VEC_JOIN_ARC_STEP) : 1;
        if (steps < 1)
            steps = 1;
        float fan_x = outer_in_x, fan_y = outer_in_y;
        for (int step = 1; step <= steps; step++)
        {
            const float angle = start_angle + turn * ((float)step / (float)steps);
            const float next_x = vertex_x + half_width * cosf(angle);
            const float next_y = vertex_y + half_width * sinf(angle);
            add_tri(vertex_x, vertex_y, fan_x, fan_y, next_x, next_y);
            fan_x = next_x;
            fan_y = next_y;
        }
        return;
    }
    if (join == ER_VECTOR_JOIN_MITER)
    {
        /* Miter point = intersection of the two outer offset lines. */
        const float denominator = cross;
        if (fabsf(denominator) > VEC_DEGENERATE_EPSILON)
        {
            const float distance =
                ((outer_out_x - outer_in_x) * out_y - (outer_out_y - outer_in_y) * out_x) / denominator;
            const float miter_x = outer_in_x + in_x * distance;
            const float miter_y = outer_in_y + in_y * distance;
            const float miter_offset_x = miter_x - vertex_x, miter_offset_y = miter_y - vertex_y;
            const float miter_length = sqrtf(miter_offset_x * miter_offset_x + miter_offset_y * miter_offset_y);
            if (miter_length <= miter * half_width)
            {
                add_tri(vertex_x, vertex_y, outer_in_x, outer_in_y, miter_x, miter_y);
                add_tri(vertex_x, vertex_y, miter_x, miter_y, outer_out_x, outer_out_y);
                return;
            }
        }
        /* Too sharp -> fall through to bevel. */
    }
    add_tri(vertex_x, vertex_y, outer_in_x, outer_in_y, outer_out_x, outer_out_y); /* bevel */
}

/** @brief Vertex a segment ends at. Only a closing segment (segment == vertex_count-1) wraps back to the start. */
static inline int seg_end_index(int segment, int vertex_count)
{
    return (segment + 1 == vertex_count) ? 0 : segment + 1;
}

/**
 * @brief Builds stroke outline geometry for one subpath and adds it to the edge list.
 *
 * Each segment becomes a quad of width @p stroke_width and open endpoints get a cap. At an interior vertex the
 * two quads either share a mitered corner (join_merge, the common case on a flattened curve) or butt
 * against each other and the gap between them is filled by join geometry (add_join). The pieces
 * overlap and are unioned by the nonzero fill rule, so no single clean outline polygon is needed.
 *
 * A closed subpath whose CLOSE does not land back on its start point gets one extra segment for that
 * closing edge, so the segment list wraps and its two ends are corners like any other.
 */
static void stroke_subpath(const VecSub* subpath, float stroke_width, int cap, int join, float miter)
{
    const int vertex_count = subpath->count;
    if (vertex_count < 1)
        return;
    const float half_width = stroke_width * 0.5f;
    const float* points_x = &s_point_x[subpath->start];
    const float* points_y = &s_point_y[subpath->start];

    if (vertex_count == 1)
    {
        if (cap == ER_VECTOR_CAP_ROUND)
            add_disc(points_x[0], points_y[0], half_width);
        return;
    }

    const int closed = subpath->closed;

    /* Merge a corner while the miter it produces stays within VEC_JOIN_TOLERANCE of the half-width:
     * |corner| = half_width / cos(t/2), so the bound is cos(t/2) >= half_width / (half_width + tol), and dot =
     * 2cos²(t/2) - 1. */
    const float cos_limit = half_width / (half_width + VEC_JOIN_TOLERANCE / s_detail);
    const float merge_dot = 2.0f * cos_limit * cos_limit - 1.0f;

    /* A CLOSE does not have to bring the path back to where it started, and when it does not there is
     * still an edge from the last vertex to the first. The fill closes every subpath implicitly, so
     * leaving that edge out of the stroke shows up as one unstroked side — a ring sector's radial edge
     * is the usual way to hit it. Give it a segment of its own; the list then wraps, and the vertices
     * at both of its ends become ordinary corners. */
    const float gap_x = points_x[vertex_count - 1] - points_x[0], gap_y = points_y[vertex_count - 1] - points_y[0];
    const bool has_closing_segment = closed && (gap_x * gap_x + gap_y * gap_y > VEC_CLOSE_EPSILON * VEC_CLOSE_EPSILON);
    const int segment_count = closed ? (has_closing_segment ? vertex_count : vertex_count - 1) : (vertex_count - 1);

    /* The corner where the LAST segment meets segment 0 is shared by two quads built at opposite ends
     * of the loop, so it has to be decided before segment 0 is emitted. */
    bool wrap_merged = false;
    float wrap_offset_x = 0.0f, wrap_offset_y = 0.0f;
    float wrap_out_x = 0.0f, wrap_out_y = 0.0f;
    bool wrap_join = false; /* the wrap corner did not merge: its join is emitted with the last quad */
    const int wrap_vertex =
        has_closing_segment ? 0 : (vertex_count - 1); /* the shared vertex: P[0] once the list wraps */
    if (closed && segment_count >= 2)
    {
        /* The outgoing direction leaves the shared vertex toward P[1]. With a closing segment that
         * vertex IS P[0], so this is segment 0's own direction; without one it is P[vertex_count-1], which sits on
         * top of P[0] — and reading it from there is what the per-vertex join has always done. */
        const int last_start = segment_count - 1;
        const int last_end = seg_end_index(last_start, vertex_count);
        float in_x, in_y, in_length, out_x, out_y, out_length;
        if (seg_dir(points_x[last_start],
                    points_y[last_start],
                    points_x[last_end],
                    points_y[last_end],
                    &in_x,
                    &in_y,
                    &in_length)
            && seg_dir(
                points_x[wrap_vertex], points_y[wrap_vertex], points_x[1], points_y[1], &out_x, &out_y, &out_length))
        {
            wrap_out_x = out_x;
            wrap_out_y = out_y;
            wrap_merged = join_merge(
                in_x, in_y, in_length, out_x, out_y, out_length, half_width, merge_dot, &wrap_offset_x, &wrap_offset_y);
            wrap_join = !wrap_merged;
        }
    }

    /* Corner carried from the previous vertex; segment 0 of a closed subpath inherits the wrap corner
     * so both quads meeting there use the same one. */
    bool previous_merged = wrap_merged;
    float previous_offset_x = wrap_offset_x, previous_offset_y = wrap_offset_y;

    for (int segment = 0; segment < segment_count; segment++)
    {
        const int start_index = segment, end_index = seg_end_index(segment, vertex_count);
        float unit_x, unit_y, length;
        if (!seg_dir(points_x[start_index],
                     points_y[start_index],
                     points_x[end_index],
                     points_y[end_index],
                     &unit_x,
                     &unit_y,
                     &length))
        {
            previous_merged = false; /* nothing was emitted here, so the next vertex starts clean */
            continue;
        }
        const float normal_x = -unit_y * half_width, normal_y = unit_x * half_width; /* left normal * r */
        float start_x = points_x[start_index], start_y = points_y[start_index], end_x = points_x[end_index],
              end_y = points_y[end_index];
        /* Square cap: extend the open ends by half_width along the segment direction. */
        if (cap == ER_VECTOR_CAP_SQUARE && !closed)
        {
            if (segment == 0)
            {
                start_x -= unit_x * half_width;
                start_y -= unit_y * half_width;
            }
            if (segment == segment_count - 1)
            {
                end_x += unit_x * half_width;
                end_y += unit_y * half_width;
            }
        }

        /* The corner at this segment's END: shared with the next segment (or, on a closed subpath's
         * last segment, with segment 0 — decided up front so both agree). */
        bool merged = false;
        float offset_x = 0.0f, offset_y = 0.0f;
        if (closed && segment == segment_count - 1)
        {
            merged = wrap_merged;
            offset_x = wrap_offset_x;
            offset_y = wrap_offset_y;
            if (wrap_join)
                add_join(points_x[end_index],
                         points_y[end_index],
                         unit_x,
                         unit_y,
                         wrap_out_x,
                         wrap_out_y,
                         half_width,
                         join,
                         miter);
        }
        else if (segment < segment_count - 1)
        {
            const int next_end_index = seg_end_index(segment + 1, vertex_count);
            float next_unit_x, next_unit_y, next_length;
            if (seg_dir(points_x[end_index],
                        points_y[end_index],
                        points_x[next_end_index],
                        points_y[next_end_index],
                        &next_unit_x,
                        &next_unit_y,
                        &next_length))
            {
                merged = join_merge(unit_x,
                                    unit_y,
                                    length,
                                    next_unit_x,
                                    next_unit_y,
                                    next_length,
                                    half_width,
                                    merge_dot,
                                    &offset_x,
                                    &offset_y);
                if (!merged)
                    add_join(points_x[end_index],
                             points_y[end_index],
                             unit_x,
                             unit_y,
                             next_unit_x,
                             next_unit_y,
                             half_width,
                             join,
                             miter);
            }
        }

        add_quad(previous_merged ? start_x + previous_offset_x : start_x + normal_x,
                 previous_merged ? start_y + previous_offset_y : start_y + normal_y,
                 merged ? end_x + offset_x : end_x + normal_x,
                 merged ? end_y + offset_y : end_y + normal_y,
                 merged ? end_x - offset_x : end_x - normal_x,
                 merged ? end_y - offset_y : end_y - normal_y,
                 previous_merged ? start_x - previous_offset_x : start_x - normal_x,
                 previous_merged ? start_y - previous_offset_y : start_y - normal_y);

        previous_merged = merged;
        previous_offset_x = offset_x;
        previous_offset_y = offset_y;
    }

    /* Caps at open endpoints. */
    if (!closed && cap == ER_VECTOR_CAP_ROUND)
    {
        add_disc(points_x[0], points_y[0], half_width);
        add_disc(points_x[vertex_count - 1], points_y[vertex_count - 1], half_width);
    }
}

/**
 * @brief The length of the dash pattern in force, or 0 when the stroke is solid.
 *
 * A pattern with a negative or non-finite value, or one too short to draw, is solid.
 */
static float dash_period(void)
{
    float period = 0.0f;
    for (int index = 0; index < s_dash_count; index++)
    {
        if (!(s_dash[index] >= 0.0f && s_dash[index] < VEC_UNBOUNDED))
            return 0.0f;
        period += s_dash[index];
    }
    return (period >= VEC_DASH_PERIOD_MIN) ? period : 0.0f;
}

/** @brief One dash on its way to the stroker: a run of points in the spare end of the point pool. */
typedef struct
{
    int start;
    int count;
} VecDash;

/** @brief Appends a point to a dash. */
static void dash_point(VecDash* dash, float x, float y)
{
    const int index = dash->start + dash->count;
    if (index >= ERUI_MAX_VECTOR_POINTS)
    {
        ERUI_VECTOR_WARN_ONCE("ERUI_MAX_VECTOR_POINTS", ERUI_MAX_VECTOR_POINTS);
        return;
    }
    if (dash->count > 0 && s_point_x[index - 1] == x && s_point_y[index - 1] == y)
        return;
    s_point_x[index] = x;
    s_point_y[index] = y;
    dash->count++;
}

/**
 * @brief Strokes one dash as an open path.
 *
 * A dash of no length has one point. A round cap draws it as a dot; a square cap needs a direction, so it is
 * given a sliver of length along the path.
 *
 * @param[in] unit_x,unit_y  The path's direction where the dash ends.
 */
static void dash_stroke(VecDash* dash, float unit_x, float unit_y, float stroke_width, int cap, int join, float miter)
{
    if (dash->count == 1 && cap == ER_VECTOR_CAP_SQUARE && dash->start + 1 < ERUI_MAX_VECTOR_POINTS)
    {
        const float center_x = s_point_x[dash->start], center_y = s_point_y[dash->start];
        s_point_x[dash->start] = center_x - unit_x * VEC_DASH_DOT_LENGTH;
        s_point_y[dash->start] = center_y - unit_y * VEC_DASH_DOT_LENGTH;
        s_point_x[dash->start + 1] = center_x + unit_x * VEC_DASH_DOT_LENGTH;
        s_point_y[dash->start + 1] = center_y + unit_y * VEC_DASH_DOT_LENGTH;
        dash->count = 2;
    }
    const VecSub subpath = {dash->start, dash->count, 0};
    stroke_subpath(&subpath, stroke_width, cap, join, miter);
}

/**
 * @brief sin² of the turn between two segments of a flattened curve, or 0 across a real corner.
 *
 * @param[in] in_x,in_y    The first segment's unit direction.
 * @param[in] out_x,out_y  The next one's.
 */
static float dash_turn(float in_x, float in_y, float out_x, float out_y)
{
    const float cross = in_x * out_y - in_y * out_x;
    const float turn = cross * cross;
    return (in_x * out_x + in_y * out_y > 0.0f && turn < VEC_DASH_CURVE_TURN) ? turn : 0.0f;
}

/**
 * @brief Strokes one subpath in dashes of the pattern in force.
 *
 * A curve is flattened to chords, which are shorter than the curve: lengths are measured along the arc each
 * chord stands for, worked out from the turn at its ends, so a pattern that fits a circle fits its polyline.
 *
 * The pattern runs along the subpath's length from its first point, closing segment included. On a closed
 * subpath that both starts and ends inside a dash, the two are one dash, so the corner between them is
 * joined, not capped: the first is held back until the last is known.
 *
 * @param[in] period  The pattern's length (dash_period), above 0.
 */
static void dash_subpath(const VecSub* subpath, float period, float stroke_width, int cap, int join, float miter)
{
    const int vertex_count = subpath->count;
    const float* points_x = &s_point_x[subpath->start];
    const float* points_y = &s_point_y[subpath->start];
    const bool closed = subpath->closed != 0;
    const float gap_x = points_x[vertex_count - 1] - points_x[0], gap_y = points_y[vertex_count - 1] - points_y[0];
    const bool has_closing_segment = closed && (gap_x * gap_x + gap_y * gap_y > VEC_CLOSE_EPSILON * VEC_CLOSE_EPSILON);
    const int segment_count = has_closing_segment ? vertex_count : vertex_count - 1;

    /* Where in the pattern the path starts. */
    float start_offset = s_dash_offset + s_dash_scale * s_node_dash_offset;
    if (!(fabsf(start_offset) < VEC_UNBOUNDED))
        start_offset = 0.0f;
    float into = fmodf(start_offset, period);
    if (into < 0.0f)
        into += period;
    int entry = 0;
    /* A dash of no length at the very start is still drawn. */
    while (entry < s_dash_count - 1 && (into > s_dash[entry] || (into == s_dash[entry] && into > 0.0f)))
        into -= s_dash[entry++];
    float remaining = s_dash[entry] - into;
    if (remaining < 0.0f)
        remaining = 0.0f;
    bool on = (entry & 1) == 0;
    if (vertex_count < 2)
    {
        /* A lone point has no length: it is drawn when the pattern starts in a dash. */
        if (on)
            stroke_subpath(subpath, stroke_width, cap, join, miter);
        return;
    }

    /* Dashes are built past the shape's own points. */
    VecDash dash = {s_point_count, 0};
    VecDash first = {0, 0};
    bool hold_first = closed && on; /* the path starts inside a dash, which its last one may run into */
    bool cut = false;               /* the pattern changed somewhere along the path */
    int cuts = 0;
    float unit_x = 1.0f, unit_y = 0.0f;
    if (on)
        dash_point(&dash, points_x[0], points_y[0]);

    /* The direction of the segment before the current one; a closed path's first follows its last. */
    float previous_x = 0.0f, previous_y = 0.0f, other_length;
    bool has_previous = closed && segment_count >= 2
                        && seg_dir(points_x[segment_count - 1],
                                   points_y[segment_count - 1],
                                   points_x[seg_end_index(segment_count - 1, vertex_count)],
                                   points_y[seg_end_index(segment_count - 1, vertex_count)],
                                   &previous_x,
                                   &previous_y,
                                   &other_length);

    for (int segment = 0; segment < segment_count && !s_edge_truncated && cuts <= VEC_DASH_CUTS_MAX; segment++)
    {
        const int end_index = seg_end_index(segment, vertex_count);
        const float start_x = points_x[segment], start_y = points_y[segment];
        float chord;
        if (!seg_dir(start_x, start_y, points_x[end_index], points_y[end_index], &unit_x, &unit_y, &chord))
        {
            has_previous = false;
            continue;
        }

        /* The turn at each end; an end with no neighbour takes the other's. */
        const int next = (segment + 1 < segment_count) ? segment + 1 : (closed && segment > 0 ? 0 : -1);
        float next_x, next_y;
        const bool has_next = next >= 0
                              && seg_dir(points_x[next],
                                         points_y[next],
                                         points_x[seg_end_index(next, vertex_count)],
                                         points_y[seg_end_index(next, vertex_count)],
                                         &next_x,
                                         &next_y,
                                         &other_length);
        const float turn_out = has_next ? dash_turn(unit_x, unit_y, next_x, next_y) : 0.0f;
        const float turn_in = has_previous ? dash_turn(previous_x, previous_y, unit_x, unit_y) : turn_out;
        const float stretch = 1.0f + 0.5f * (turn_in + (has_next ? turn_out : turn_in)) * VEC_DASH_ARC_TERM;
        const float length = chord * stretch;
        previous_x = unit_x;
        previous_y = unit_y;
        has_previous = true;

        float at = 0.0f;
        while (length - at > remaining && !s_edge_truncated)
        {
            /* A path far longer than its pattern, or one no float can step along, would never finish. */
            if (++cuts > VEC_DASH_CUTS_MAX)
            {
                ERUI_WARN_ONCE("embedded-react vector: more than %d dashes along one path - the rest of it is "
                               "left undrawn.\n",
                               VEC_DASH_CUTS_MAX / 2);
                on = false;
                dash.count = 0;
                break;
            }
            at += remaining;
            const float along = at / stretch;
            const float x = start_x + unit_x * along, y = start_y + unit_y * along;
            cut = true;
            if (on)
            {
                dash_point(&dash, x, y);
                if (hold_first)
                {
                    /* Kept where it is; the dashes after it are built past it. */
                    first = dash;
                    hold_first = false;
                }
                else
                {
                    dash_stroke(&dash, unit_x, unit_y, stroke_width, cap, join, miter);
                }
            }
            entry = (entry + 1) % s_dash_count;
            remaining = s_dash[entry];
            on = !on;
            if (on)
            {
                dash.start = s_point_count + first.count;
                dash.count = 0;
                dash_point(&dash, x, y);
            }
        }
        remaining -= length - at;
        if (on)
            dash_point(&dash, points_x[end_index], points_y[end_index]);
    }

    if (on && closed && !cut)
    {
        /* One dash covers the whole loop: it has no ends. */
        stroke_subpath(subpath, stroke_width, cap, join, miter);
        return;
    }
    if (on && dash.count > 0)
    {
        /* The last dash runs into the first across the start point. */
        for (int index = 0; index < first.count; index++)
            dash_point(&dash, s_point_x[first.start + index], s_point_y[first.start + index]);
        first.count = 0;
        dash_stroke(&dash, unit_x, unit_y, stroke_width, cap, join, miter);
    }
    if (first.count > 0)
        dash_stroke(&first, unit_x, unit_y, stroke_width, cap, join, miter);
}

/** @brief Adds stroke outline edges for every subpath to s_edges, honoring s_edge_y_top/s_edge_y_bottom. */
static void stroke_edges(float stroke_width, int cap, int join, float miter)
{
    const float period = dash_period();
    for (int subpath_index = 0; subpath_index < s_subpath_count; subpath_index++)
    {
        if (s_subpaths[subpath_index].count < 1)
            continue;
        if (period > 0.0f)
            dash_subpath(&s_subpaths[subpath_index], period, stroke_width, cap, join, miter);
        else
            stroke_subpath(&s_subpaths[subpath_index], stroke_width, cap, join, miter);
    }
}

/** @brief Builds stroke outline edges for every subpath (into s_edges, honoring s_edge_y_top/s_edge_y_bottom). */
static void stroke_build(float stroke_width, int cap, int join, float miter)
{
    s_edge_count = 0;
    s_edge_truncated = false;
    stroke_edges(stroke_width, cap, join, miter);
}

/** @brief Builds stroke geometry for all subpaths and rasterizes it (recording it when armed). */
static void stroke_shape(uint32_t color,
                         const ERVectorGradient* gradient,
                         float stroke_width,
                         int cap,
                         int join,
                         float miter,
                         int paint_index,
                         int clip_x0,
                         int clip_y0,
                         int clip_x1,
                         int clip_y1)
{
    if (stroke_width <= 0.0f)
        return;
#if ERUI_VECTOR_CACHE_NODES > 0
    if (VEC_RECORDING())
    {
        /* Record mode: full edge list, no clip-row drop — see fill_shape for the overflow contract. */
        s_edge_y_top = -VEC_UNBOUNDED;
        s_edge_y_bottom = VEC_UNBOUNDED;
        stroke_build(stroke_width, cap, join, miter);
        if (s_edge_truncated)
        {
            s_recording_failed = true;
        }
        else
        {
            if (!record_pass(ER_VEC_PASS_STROKE, paint_index))
                s_recording_failed = true;
            recorded_edges_to_screen();
            rasterize(s_edges, s_edge_count, color, gradient, 0, clip_x0, clip_y0, clip_x1, clip_y1);
            return;
        }
    }
#else
    (void)paint_index;
#endif
    s_edge_y_top = (float)clip_y0;
    s_edge_y_bottom = (float)clip_y1;
    stroke_build(stroke_width, cap, join, miter);
    rasterize(s_edges, s_edge_count, color, gradient, 0, clip_x0, clip_y0, clip_x1, clip_y1);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Clip rejection
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief A clip box in the space geometry is built in. */
typedef struct
{
    float x0, y0, x1, y1;
} VecClip;

/**
 * @brief The clip box as the geometry sees it, for rejecting a shape before it is built.
 *
 * Without a transform that is the clip itself. With one it is the layout-space bounds of the clip, grown by a
 * screen pixel first for the anti-aliasing fringe.
 */
static VecClip clip_in_build_space(int clip_x0, int clip_y0, int clip_x1, int clip_y1)
{
    VecClip clip = {(float)clip_x0, (float)clip_y0, (float)clip_x1, (float)clip_y1};
    if (!s_transform)
        return clip;
    const float screen_x[4] = {clip.x0 - 1.0f, clip.x1 + 1.0f, clip.x1 + 1.0f, clip.x0 - 1.0f};
    const float screen_y[4] = {clip.y0 - 1.0f, clip.y0 - 1.0f, clip.y1 + 1.0f, clip.y1 + 1.0f};
    clip.x0 = clip.y0 = VEC_UNBOUNDED;
    clip.x1 = clip.y1 = -VEC_UNBOUNDED;
    for (int corner = 0; corner < 4; corner++)
    {
        float x = screen_x[corner], y = screen_y[corner];
        point_to_layout(&x, &y);
        if (x < clip.x0)
            clip.x0 = x;
        if (y < clip.y0)
            clip.y0 = y;
        if (x > clip.x1)
            clip.x1 = x;
        if (y > clip.y1)
            clip.y1 = y;
    }
    return clip;
}

/**
 * @brief How far a paint's ink can reach outside the path itself, in pixels.
 *
 * Half the stroke width, extended for the join style (a miter runs out to miter*half-width) and for
 * square caps, plus a pixel of anti-aliasing slack.
 *
 * The stroke counts whenever one will be DRAWN, which is not the same as the stroke colour being
 * visible: a gradient stroke paints from the gradient table and leaves the solid colour transparent
 * (see the stroke_shape call in er_vector_render). Reading only the colour there would hand back a
 * 1 px margin for a wide gradient stroke and let clip rejection drop a shape whose ink reaches well
 * inside the clip.
 */
static float paint_margin(const ERVectorPaint* paint)
{
    if (!paint)
        return 1.0f;
    float margin = 1.0f;
    const bool has_stroke =
        paint->stroke_width > 0.0f && (((paint->stroke >> 24) & 0xFFU) != 0U || paint->stroke_gradient != 0);
    if (has_stroke)
    {
        const float half_width = paint->stroke_width * 0.5f;
        float reach = VEC_CAP_REACH; /* round/butt/square caps and bevel joins all stay inside 1.5 * half-width */
        if (paint->join == ER_VECTOR_JOIN_MITER)
        {
            const float miter_limit = (paint->miter > 0.0f) ? paint->miter : VEC_DEFAULT_MITER_LIMIT;
            if (miter_limit > reach)
                reach = miter_limit;
        }
        margin += half_width * reach;
    }
    return margin;
}

/** @brief Whether a tape value ends a shape's run of path ops: the next shape, a mask op, an image or a repeat. */
static inline bool ends_shape(float opcode)
{
    return opcode == ER_VECTOR_OP_SHAPE || opcode == ER_VECTOR_OP_MASK || opcode == ER_VECTOR_OP_IMAGE
           || opcode == ER_VECTOR_OP_REPEAT;
}

/**
 * @brief Decides whether a shape's ink cannot reach the clip box, reading only its op run.
 *
 * Bounds the run as it walks it — curves by their control points (a bezier stays inside its control
 * hull), arcs by the centre square — so it needs no flattening and no trig, just a few compares per
 * op. The bound only ever grows, so the moment it reaches the clip the answer is settled and the walk
 * stops: a shape that IS on screen costs a couple of ops, and only one being skipped is walked whole.
 *
 * @param[in]  ops       Op-tape.
 * @param[in]  op_index  Index of the run's first op (just past SHAPE + its paint index).
 * @param[in]  op_count  Tape length.
 * @param[in]  origin_x,origin_y  Node origin added to tape coordinates.
 * @param[in]  margin  Margin the paint adds around the path (paint_margin).
 * @param[in]  clip    Clip box, in the space the geometry is built in (clip_in_build_space).
 * @param[out] end  Receives the tape index just past the run (only meaningful when skipping).
 *
 * @return true when the shape cannot touch the clip and may be skipped whole. False is always safe:
 *         it is also the answer for a truncated or unknown op, which the general parser then handles.
 */
static bool shape_clipped_out(const float* ops,
                              int op_index,
                              int op_count,
                              int origin_x,
                              int origin_y,
                              float margin,
                              const VecClip* clip,
                              int* end)
{
    const float reach_x0 = clip->x0 - margin, reach_y0 = clip->y0 - margin;
    const float reach_x1 = clip->x1 + margin, reach_y1 = clip->y1 + margin;
    bool found_any = false;
    float bounds_x0 = VEC_UNBOUNDED, bounds_y0 = VEC_UNBOUNDED, bounds_x1 = -VEC_UNBOUNDED, bounds_y1 = -VEC_UNBOUNDED;

    while (op_index < op_count && !ends_shape(ops[op_index]))
    {
        const float opcode = ops[op_index++];
        if (opcode == ER_VECTOR_OP_DASH || opcode == ER_VECTOR_OP_DASH_OFFSET)
        {
            if (op_index + VEC_DASH_ARGS > op_count)
                return false;
            op_index += VEC_DASH_ARGS; /* lengths, not points */
            continue;
        }
        const int argument_count = (opcode == ER_VECTOR_OP_MOVE || opcode == ER_VECTOR_OP_LINE)   ? VEC_POINT_ARGS
                                   : (opcode == ER_VECTOR_OP_QUAD)                                ? VEC_QUAD_ARGS
                                   : (opcode == ER_VECTOR_OP_CUBIC || opcode == ER_VECTOR_OP_ARC) ? VEC_CURVE_ARGS
                                   : (opcode == ER_VECTOR_OP_CLOSE)                               ? 0
                                                                                                  : -1;
        if (argument_count < 0 || op_index + argument_count > op_count)
            return false; /* unknown or truncated: let the general parser deal with it */
        if (opcode == ER_VECTOR_OP_ARC)
        {
            /* Bound the whole circle: cheaper than working out which quadrants the sweep touches, and
             * a partial arc is only ever a sub-box of it. */
            const float arc_center_x = (float)origin_x + ops[op_index];
            const float arc_center_y = (float)origin_y + ops[op_index + 1];
            const float arc_radius = fabsf(ops[op_index + 2]);
            if (arc_center_x - arc_radius < bounds_x0)
                bounds_x0 = arc_center_x - arc_radius;
            if (arc_center_y - arc_radius < bounds_y0)
                bounds_y0 = arc_center_y - arc_radius;
            if (arc_center_x + arc_radius > bounds_x1)
                bounds_x1 = arc_center_x + arc_radius;
            if (arc_center_y + arc_radius > bounds_y1)
                bounds_y1 = arc_center_y + arc_radius;
            found_any = true;
        }
        else
        {
            for (int argument = 0; argument < argument_count; argument += 2)
            {
                const float x = (float)origin_x + ops[op_index + argument];
                const float y = (float)origin_y + ops[op_index + argument + 1];
                if (x < bounds_x0)
                    bounds_x0 = x;
                if (y < bounds_y0)
                    bounds_y0 = y;
                if (x > bounds_x1)
                    bounds_x1 = x;
                if (y > bounds_y1)
                    bounds_y1 = y;
                found_any = true;
            }
        }
        op_index += argument_count;
        /* The box only grows: once it overlaps the clip, no later op can make this shape skippable. */
        if (found_any && bounds_x1 > reach_x0 && bounds_x0 < reach_x1 && bounds_y1 > reach_y0 && bounds_y0 < reach_y1)
            return false;
    }

    *end = op_index;
    return found_any;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Public entry
 ---------------------------------------------------------------------------------------------------------------------*/

#if ERUI_VECTOR_ANALYTIC_ARC

/**
 * @brief A shape's op-run recognised as one plain circular arc — the tape both flows emit for
 *        `<Arc>` (a bare ARC) and `<Circle>` (MOVE, ARC 0..2PI, CLOSE).
 */
typedef struct
{
    float center_x, center_y; /**< Centre in framebuffer pixels (the node origin already folded in). */
    float radius;             /**< Radius in pixels. */
    float start_deg;          /**< Sweep start, degrees clockwise from +X. */
    float sweep_deg;          /**< Sweep extent, (0, 360]. */
    bool full;                /**< Sweep covers the whole circle. */
    int end;                  /**< Tape index just past this shape's op run. */
} VecArcRun;

/**
 * @brief Matches a shape's op run against the single-arc pattern.
 *
 * Accepts, in order: an optional MOVE, exactly one ARC, an optional CLOSE — and nothing else before the
 * next SHAPE / the end of the tape. A leading MOVE must land on the arc's own start point (the redundant
 * MOVE `<Circle>` emits); one that does NOT would make the general path draw a connecting line into the
 * arc, which no sector can express, so it falls back. The epsilon also absorbs the ULP-level mismatch a
 * float-rounded MOVE can carry, which the general path's exact-equality vertex dedupe misses.
 *
 * @param[in]  ops       Op-tape.
 * @param[in]  op_index  Index of the run's first op (just past SHAPE + its paint index).
 * @param[in]  op_count  Tape length.
 * @param[in]  origin_x,origin_y  Node origin added to tape coordinates.
 * @param[out] out  Receives the arc on a match.
 *
 * @return true when the run is exactly one arc.
 */
static bool arc_run_match(const float* ops, int op_index, int op_count, int origin_x, int origin_y, VecArcRun* out)
{
    bool have_move = false, have_arc = false;
    float move_x = 0.0f, move_y = 0.0f, arc_start_x = 0.0f, arc_start_y = 0.0f;

    while (op_index < op_count && !ends_shape(ops[op_index]))
    {
        const float opcode = ops[op_index];
        if (opcode == ER_VECTOR_OP_MOVE)
        {
            if (have_move || have_arc || op_index + VEC_MOVE_OP_SIZE > op_count)
                return false; /* a second subpath, or a MOVE after the arc: not a lone arc */
            move_x = (float)origin_x + ops[op_index + 1];
            move_y = (float)origin_y + ops[op_index + 2];
            have_move = true;
            op_index += VEC_MOVE_OP_SIZE;
        }
        else if (opcode == ER_VECTOR_OP_ARC)
        {
            if (have_arc || op_index + VEC_ARC_OP_SIZE > op_count)
                return false;
            const float arc_center_x = (float)origin_x + ops[op_index + 1];
            const float arc_center_y = (float)origin_y + ops[op_index + 2];
            float arc_radius = ops[op_index + 3];
            const float start_angle = ops[op_index + 4];
            const float end_angle = ops[op_index + 5];
            const bool counter_clockwise = (ops[op_index + 6] != 0.0f);
            if (arc_radius < 0.0f)
                arc_radius = -arc_radius;

            /* Normalise to a forward (clockwise, increasing-angle) sweep, matching append_arc's wrap. */
            const float drawn_sweep = arc_sweep(start_angle, end_angle, counter_clockwise);
            const float sweep = (drawn_sweep < 0.0f) ? -drawn_sweep : drawn_sweep;
            if (!(sweep > 0.0f))
                return false; /* degenerate or NaN: nothing to draw analytically */
            out->center_x = arc_center_x;
            out->center_y = arc_center_y;
            out->radius = arc_radius;
            /* The sector core works in degrees from this start: one a turn or more out is brought within a turn,
             * or a huge one would swallow the sweep added to it. */
            float start = (drawn_sweep < 0.0f) ? (start_angle + drawn_sweep) : start_angle;
            if (!(fabsf(start) < 2.0f * ER_PI))
                start = fmodf(start, 2.0f * ER_PI);
            out->start_deg = start * ER_RAD2DEG;
            out->sweep_deg = sweep * ER_RAD2DEG;
            out->full = (sweep >= 2.0f * ER_PI - VEC_FULL_TURN_EPSILON);
            arc_start_x = arc_center_x + arc_radius * cosf(start_angle);
            arc_start_y = arc_center_y + arc_radius * sinf(start_angle);
            have_arc = true;
            op_index += VEC_ARC_OP_SIZE;
        }
        else if (opcode == ER_VECTOR_OP_CLOSE)
        {
            if (!have_arc)
                return false;
            op_index += 1;
        }
        else
        {
            return false; /* a line/curve joins the arc — the general path owns joins and end caps */
        }
    }

    if (!have_arc)
        return false;
    if (have_move
        && (fabsf(move_x - arc_start_x) > VEC_ARC_START_EPSILON || fabsf(move_y - arc_start_y) > VEC_ARC_START_EPSILON))
        return false;
    out->end = op_index;
    return true;
}

/**
 * @brief Whether a paint on a matched arc run maps exactly onto the analytic core.
 *
 * @param[in] paint  The shape's paint.
 * @param[in] arc    The matched arc.
 *
 * @return true when both the fill and the stroke (whichever are present) can be drawn as sectors.
 */
static bool arc_paint_ok(const ERVectorPaint* paint, const VecArcRun* arc)
{
    if (!paint || arc->radius <= 0.0f)
        return false;
    const bool has_fill = ((paint->fill >> 24) & 0xFFU) != 0U;
    const bool has_stroke = ((paint->stroke >> 24) & 0xFFU) != 0U && paint->stroke_width > 0.0f;
    if (!has_fill && !has_stroke)
        return false; /* nothing to draw; let the general path no-op */
    /* A filled PARTIAL arc closes on a CHORD (a circular segment), while the analytic core draws a
     * SECTOR — different shapes. Only a full circle's fill (a plain disc) maps. */
    if (has_fill && !arc->full)
        return false;
    if (has_stroke)
    {
        if (paint->cap == ER_VECTOR_CAP_SQUARE)
            return false; /* the analytic core has butt and round caps only */
        if (paint->stroke_width * 0.5f >= arc->radius)
            return false; /* the band swallows the centre and self-intersects — keep the outline path */
    }
    return true;
}

/**
 * @brief Maps a matched arc run to the screen through the active transform.
 *
 * A circle stays a circle only under a rotation with a uniform scale, and the sector core cannot clip to a
 * turned box, so the arc's ink has to sit inside the node box.
 *
 * @param[in,out] arc    The matched arc, in layout space; mapped in place.
 * @param[in]     paint  The shape's paint.
 *
 * @return false when the sector core cannot draw it and the general path must.
 */
static bool arc_run_to_screen(VecArcRun* arc, const ERVectorPaint* paint)
{
    const float scale = sqrtf(s_transform->a * s_transform->a + s_transform->b * s_transform->b);
    const float tolerance = VEC_SIMILARITY_EPSILON * scale;
    if (!(scale > VEC_DEGENERATE_EPSILON) || !(fabsf(s_transform->a - s_transform->d) <= tolerance)
        || !(fabsf(s_transform->b + s_transform->c) <= tolerance))
        return false;
    float reach = arc->radius;
    if (((paint->stroke >> 24) & 0xFFU) != 0U && paint->stroke_width > 0.0f)
        reach += paint->stroke_width * 0.5f;
    if (arc->center_x - reach < s_transform->box_x0 || arc->center_y - reach < s_transform->box_y0
        || arc->center_x + reach > s_transform->box_x1 || arc->center_y + reach > s_transform->box_y1)
        return false;
    point_to_screen(&arc->center_x, &arc->center_y);
    arc->radius *= scale;
    arc->start_deg = fmodf(arc->start_deg + atan2f(s_transform->b, s_transform->a) * ER_RAD2DEG, 360.0f);
    return true;
}

/**
 * @brief Describes one paint of a matched arc run to the analytic core: its fill (a disc) or its stroke (a ring).
 *
 * @return false when the paint has no such part.
 */
static bool arc_run_sector(const VecArcRun* arc,
                           const ERVectorPaint* paint,
                           float stroke_scale,
                           bool stroke,
                           int clip_x0,
                           int clip_y0,
                           int clip_x1,
                           int clip_y1,
                           ERArcSector* sector)
{
    memset(sector, 0, sizeof(*sector));
    sector->center_x = arc->center_x;
    sector->center_y = arc->center_y;
    sector->start_deg = arc->start_deg;
    sector->end_deg = arc->start_deg + arc->sweep_deg;
    sector->clip_x0 = clip_x0;
    sector->clip_y0 = clip_y0;
    sector->clip_x1 = clip_x1;
    sector->clip_y1 = clip_y1;
    if (!stroke)
    {
        if (((paint->fill >> 24) & 0xFFU) == 0U)
            return false;
        sector->outer_radius = arc->radius; /* reached only when full (arc_paint_ok) → a disc */
        sector->inner_radius = 0.0f;
        sector->cap = ER_ARC_CAP_BUTT;
        sector->color = paint->fill;
        return true;
    }
    if (((paint->stroke >> 24) & 0xFFU) == 0U || !(paint->stroke_width > 0.0f))
        return false;
    const float half_width = paint->stroke_width * 0.5f * stroke_scale;
    sector->outer_radius = arc->radius + half_width;
    sector->inner_radius = arc->radius - half_width;
    sector->cap = (paint->cap == ER_VECTOR_CAP_ROUND) ? ER_ARC_CAP_ROUND : ER_ARC_CAP_BUTT;
    sector->color = paint->stroke;
    return true;
}

/** @brief Paints a matched arc run through the analytic core: fill (disc) then stroke (ring). */
static void arc_run_draw(const VecArcRun* arc,
                         const ERVectorPaint* paint,
                         float stroke_scale,
                         int clip_x0,
                         int clip_y0,
                         int clip_x1,
                         int clip_y1)
{
    ERArcSector sector;
    for (int part = 0; part < 2; part++)
        if (arc_run_sector(arc, paint, stroke_scale, part == 1, clip_x0, clip_y0, clip_x1, clip_y1, &sector))
            er_arc_fill_sector(&sector);
}

static uint32_t s_analytic_arcs = 0U;

#if ERUI_VECTOR_CACHE_NODES > 0
/**
 * @brief Records a matched analytic-arc run as a replay pass (no edges — the sector core re-derives
 *        its geometry from these few parameters, and is already cheap under a small clip).
 *
 * @return false when the entry is out of pass capacity (the recording must be discarded).
 */
static bool record_arc(const VecArcRun* arc, int paint_index, const ERVectorPaint* paint)
{
    ERVecCache* entry = s_recording;
    if (entry->pass_count >= ERUI_VECTOR_CACHE_PASSES)
        return false;
    ERVecPass* pass = &entry->passes[entry->pass_count++];
    pass->kind = ER_VEC_PASS_ARC;
    pass->paint = (uint16_t)paint_index;
    pass->start = 0;
    pass->count = 0;
    pass->runs[0].built = false;
    pass->runs[1].built = false;
    /* Ink reach: the radius, plus half the stroke width when one is drawn (arc_paint_ok already
     * limited caps/joins to styles that stay inside it). */
    float reach = arc->radius;
    if (((paint->stroke >> 24) & 0xFFU) != 0U && paint->stroke_width > 0.0f)
        reach += paint->stroke_width * 0.5f;
    pass->bounds_x0 = arc->center_x - reach;
    pass->bounds_y0 = arc->center_y - reach;
    pass->bounds_x1 = arc->center_x + reach;
    pass->bounds_y1 = arc->center_y + reach;
    pass->arc_center_x = arc->center_x;
    pass->arc_center_y = arc->center_y;
    pass->arc_radius = arc->radius;
    pass->arc_start_deg = arc->start_deg;
    pass->arc_sweep_deg = arc->sweep_deg;
    pass->arc_full = arc->full;
    return true;
}
#endif /* ERUI_VECTOR_CACHE_NODES > 0 */

#endif /* ERUI_VECTOR_ANALYTIC_ARC */

uint32_t er_vector_analytic_arc_count(void)
{
#if ERUI_VECTOR_ANALYTIC_ARC
    return s_analytic_arcs;
#else
    return 0U;
#endif
}

void er_vector_analytic_arc_count_reset(void)
{
#if ERUI_VECTOR_ANALYTIC_ARC
    s_analytic_arcs = 0U;
#endif
}

/**
 * @brief Flattens one shape's run of path ops into s_subpaths, up to the next shape or mask op.
 *
 * @return The tape index just past the run.
 */
static int build_subpaths(const float* ops, int op_index, int op_count, int origin_x, int origin_y)
{
    s_point_count = 0;
    s_subpath_count = 0;
    s_dash_count = 0;
    s_dash_offset = 0.0f;
    s_dash_scale = 0.0f;
    float current_x = 0.0f, current_y = 0.0f;
    while (op_index < op_count && !ends_shape(ops[op_index]))
    {
        const float opcode = ops[op_index++];
        /* Verify this op's args fit within the tape before reading them. A tape truncated mid-op —
         * e.g. the JS bridge capping it at ERUI_MAX_VECTOR_TAPE, or any malformed input — would
         * otherwise read past op_count into adjacent memory, producing NaN/garbage coordinates that
         * index s_cover[] out of bounds and crash. Stop parsing the shape's tail instead. */
        const int argument_count = (opcode == ER_VECTOR_OP_MOVE || opcode == ER_VECTOR_OP_LINE)   ? VEC_POINT_ARGS
                                   : (opcode == ER_VECTOR_OP_QUAD)                                ? VEC_QUAD_ARGS
                                   : (opcode == ER_VECTOR_OP_CUBIC || opcode == ER_VECTOR_OP_ARC) ? VEC_CURVE_ARGS
                                   : (opcode == ER_VECTOR_OP_DASH || opcode == ER_VECTOR_OP_DASH_OFFSET) ? VEC_DASH_ARGS
                                                                                                         : 0;
        if (op_index + argument_count > op_count)
            break;
        if (opcode == ER_VECTOR_OP_DASH)
        {
            if (s_dash_count + VEC_DASH_ARGS <= 2 * ER_VECTOR_DASH_MAX)
            {
                s_dash[s_dash_count++] = ops[op_index];
                s_dash[s_dash_count++] = ops[op_index + 1];
            }
            else
            {
                ERUI_WARN_ONCE("embedded-react vector: more than %d dashes in one stroke's pattern - the rest are "
                               "left off.\n",
                               ER_VECTOR_DASH_MAX);
            }
            op_index += VEC_DASH_ARGS;
        }
        else if (opcode == ER_VECTOR_OP_DASH_OFFSET)
        {
            s_dash_offset = ops[op_index++];
            s_dash_scale = ops[op_index++];
        }
        else if (opcode == ER_VECTOR_OP_MOVE)
        {
            current_x = (float)origin_x + ops[op_index++];
            current_y = (float)origin_y + ops[op_index++];
            sub_begin(current_x, current_y);
        }
        else if (opcode == ER_VECTOR_OP_LINE)
        {
            current_x = (float)origin_x + ops[op_index++];
            current_y = (float)origin_y + ops[op_index++];
            pt_add(current_x, current_y);
        }
        else if (opcode == ER_VECTOR_OP_QUAD)
        {
            const float control_x = (float)origin_x + ops[op_index++];
            const float control_y = (float)origin_y + ops[op_index++];
            const float end_x = (float)origin_x + ops[op_index++];
            const float end_y = (float)origin_y + ops[op_index++];
            /* Elevate the quadratic to a cubic and reuse the cubic flattener. */
            const float control1_x = current_x + VEC_QUAD_TO_CUBIC * (control_x - current_x);
            const float control1_y = current_y + VEC_QUAD_TO_CUBIC * (control_y - current_y);
            const float control2_x = end_x + VEC_QUAD_TO_CUBIC * (control_x - end_x);
            const float control2_y = end_y + VEC_QUAD_TO_CUBIC * (control_y - end_y);
            flatten_cubic(current_x, current_y, control1_x, control1_y, control2_x, control2_y, end_x, end_y, 0);
            current_x = end_x;
            current_y = end_y;
        }
        else if (opcode == ER_VECTOR_OP_CUBIC)
        {
            const float control1_x = (float)origin_x + ops[op_index++];
            const float control1_y = (float)origin_y + ops[op_index++];
            const float control2_x = (float)origin_x + ops[op_index++];
            const float control2_y = (float)origin_y + ops[op_index++];
            const float end_x = (float)origin_x + ops[op_index++];
            const float end_y = (float)origin_y + ops[op_index++];
            flatten_cubic(current_x, current_y, control1_x, control1_y, control2_x, control2_y, end_x, end_y, 0);
            current_x = end_x;
            current_y = end_y;
        }
        else if (opcode == ER_VECTOR_OP_ARC)
        {
            const float arc_center_x = (float)origin_x + ops[op_index++];
            const float arc_center_y = (float)origin_y + ops[op_index++];
            const float arc_radius = ops[op_index++];
            const float start_angle = ops[op_index++];
            const float end_angle = ops[op_index++];
            const int counter_clockwise = (ops[op_index++] != 0.0f);
            if (s_subpath_count == 0)
                sub_begin(arc_center_x + arc_radius * cosf(start_angle), arc_center_y + arc_radius * sinf(start_angle));
            append_arc(arc_center_x, arc_center_y, arc_radius, start_angle, end_angle, counter_clockwise);
            current_x = arc_center_x + arc_radius * cosf(end_angle);
            current_y = arc_center_y + arc_radius * sinf(end_angle);
        }
        else if (opcode == ER_VECTOR_OP_CLOSE)
        {
            if (s_subpath_count > 0)
            {
                VecSub* subpath = &s_subpaths[s_subpath_count - 1];
                subpath->closed = 1;
                /* A subpath begun with the point pool full has no points to go back to. */
                if (subpath->count > 0)
                {
                    current_x = s_point_x[subpath->start];
                    current_y = s_point_y[subpath->start];
                }
            }
        }
        else
        {
            /* Unknown opcode: stop to avoid desync. */
            break;
        }
    }
    return op_index;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Clips and masks: building
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Lifts every mask in force. */
static void mask_reset(void)
{
    s_mask_group_count = 0;
    s_mask_shape_count = 0;
    s_mask_failed = false;
#if ERUI_VECTOR_MASK_EDGES > 0
    s_mask_layer_count = 0;
    s_mask_edge_count = 0;
#endif
}

#if ERUI_VECTOR_MASK_EDGES > 0
/**
 * @brief Keeps the edge list just built (s_edges) as the next layer of the mask being defined.
 *
 * @return false when the layers or the edge pool are full.
 */
static bool mask_layer_add(const ERVectorGradient* gradient, int even_odd, uint8_t value, uint8_t alpha)
{
    if (s_edge_count == 0)
        return true; /* nothing of it reaches these rows */
    if (s_edge_truncated || s_mask_layer_count >= VEC_MASK_LAYERS_MAX
        || s_mask_edge_count + s_edge_count > ERUI_VECTOR_MASK_EDGES)
    {
        ERUI_VECTOR_WARN_ONCE("ERUI_VECTOR_MASK_EDGES", ERUI_VECTOR_MASK_EDGES);
        return false;
    }
    VecMaskLayer* layer = &s_mask_layers[s_mask_layer_count++];
    layer->start = s_mask_edge_count;
    layer->count = s_edge_count;
    layer->gradient = gradient;
    layer->even_odd = (uint8_t)even_odd;
    layer->value = value;
    layer->alpha = alpha;
    layer->top = VEC_UNBOUNDED;
    layer->bottom = -VEC_UNBOUNDED;
    for (int edge_index = 0; edge_index < s_edge_count; edge_index++)
    {
        if (s_edges[edge_index].y0 < layer->top)
            layer->top = s_edges[edge_index].y0;
        if (s_edges[edge_index].y1 > layer->bottom)
            layer->bottom = s_edges[edge_index].y1;
    }
    memcpy(s_mask_edges + s_mask_edge_count, s_edges, (size_t)s_edge_count * sizeof(ERVecEdge));
    s_mask_edge_count += s_edge_count;
    return true;
}

/** @brief What a solid colour paints into a mask of @p kind, 0 to 255. */
static uint8_t mask_value(int kind, uint32_t color)
{
    if (kind != ER_VECTOR_MASK_LUMINANCE)
        return ER_CHANNEL_MAX;
    return (uint8_t)(VEC_LUMINANCE_RED * (float)((color >> 16) & 0xFFU)
                     + VEC_LUMINANCE_GREEN * (float)((color >> 8) & 0xFFU) + VEC_LUMINANCE_BLUE * (float)(color & 0xFFU)
                     + 0.5f);
}

/**
 * @brief Adds the shape just flattened (s_subpaths) to the mask being defined: its fill, then its stroke.
 *
 * A clip takes the fill's area whatever the paint's colours are.
 *
 * @return false when it did not fit.
 */
static bool mask_shape_add(int kind, const ERVectorPaint* paint, const ERVectorGradient* gradients, int gradient_count)
{
    const int even_odd = paint && paint->fill_rule == ER_VECTOR_FILL_EVENODD;
    if (kind == ER_VECTOR_MASK_CLIP)
    {
        fill_build();
        return mask_layer_add(NULL, even_odd, ER_CHANNEL_MAX, ER_CHANNEL_MAX);
    }
    if (!paint)
        return true;
    const ERVectorGradient* fill_gradient = NULL;
    const ERVectorGradient* stroke_gradient = NULL;
#if ERUI_GRADIENT
    /* The table's own entry: a layer's gradient is placed from the node origin when it is sampled. */
    if (paint->fill_gradient > 0 && paint->fill_gradient <= gradient_count && gradients
        && vgrad_supported(gradients[paint->fill_gradient - 1].type)
        && gradients[paint->fill_gradient - 1].stop_count >= 2)
        fill_gradient = &gradients[paint->fill_gradient - 1];
    if (paint->stroke_gradient > 0 && paint->stroke_gradient <= gradient_count && gradients
        && vgrad_supported(gradients[paint->stroke_gradient - 1].type)
        && gradients[paint->stroke_gradient - 1].stop_count >= 2)
        stroke_gradient = &gradients[paint->stroke_gradient - 1];
#else
    (void)gradients;
    (void)gradient_count;
#endif
    if (fill_gradient || ((paint->fill >> 24) & 0xFFU) != 0U)
    {
        fill_build();
        if (!mask_layer_add(fill_gradient, even_odd, mask_value(kind, paint->fill), (uint8_t)(paint->fill >> 24)))
            return false;
    }
    if ((stroke_gradient || ((paint->stroke >> 24) & 0xFFU) != 0U) && paint->stroke_width > 0.0f)
    {
        stroke_build(
            paint->stroke_width, paint->cap, paint->join, paint->miter > 0.0f ? paint->miter : VEC_DEFAULT_MITER_LIMIT);
        if (!mask_layer_add(stroke_gradient, 0, mask_value(kind, paint->stroke), (uint8_t)(paint->stroke >> 24)))
            return false;
    }
    return true;
}
#endif /* ERUI_VECTOR_MASK_EDGES > 0 */

/**
 * @brief Reads an ER_VECTOR_OP_MASK and the shapes it takes, and puts the mask in force.
 *
 * The shapes are read off the tape whether or not the mask is kept, so none of them is ever drawn. A mask
 * that does not fit (too many in force, too many shapes or edges) leaves the shapes after it unmasked until
 * the masks are lifted.
 *
 * @param[in] op_index  Index of the op.
 *
 * @return The tape index just past the mask's shapes.
 */
static int mask_define(const float* ops,
                       int op_index,
                       int op_count,
                       const ERVectorPaint* paints,
                       int paint_count,
                       const ERVectorGradient* gradients,
                       int gradient_count,
                       int origin_x,
                       int origin_y,
                       int clip_y0,
                       int clip_y1)
{
    if (op_index + VEC_MASK_OP_SIZE > op_count)
        return op_count;
    const float kind_value = ops[op_index + 1], count_value = ops[op_index + 2];
    op_index += VEC_MASK_OP_SIZE;
    const int kind = (kind_value >= 0.0f && kind_value <= (float)ER_VECTOR_MASK_ALPHA) ? (int)kind_value : -1;
    /* A count over the limit is still read, so its shapes are skipped; the tape's length bounds it. */
    const int shape_count = (count_value >= 0.0f && count_value <= (float)op_count) ? (int)count_value : 0;
    if (kind == ER_VECTOR_MASK_NONE)
    {
        mask_reset();
        return op_index;
    }
    bool keep = kind > 0 && !s_mask_failed && s_mask_group_count < ER_VECTOR_MASK_GROUPS_MAX
                && s_mask_shape_count + shape_count <= ER_VECTOR_MASK_SHAPES_MAX;
#if ERUI_VECTOR_MASK_EDGES > 0
    if (!keep && !s_mask_failed)
        ERUI_WARN_ONCE("embedded-react vector: more than %d clips and masks at once, or %d shapes in them - "
                       "drawn unmasked.\n",
                       ER_VECTOR_MASK_GROUPS_MAX,
                       ER_VECTOR_MASK_SHAPES_MAX);
    const int first_layer = s_mask_layer_count;
    s_mask_origin_x = origin_x;
    s_mask_origin_y = origin_y;
    s_edge_y_top = (float)clip_y0;
    s_edge_y_bottom = (float)clip_y1;
#else
    (void)paints;
    (void)paint_count;
    (void)gradients;
    (void)gradient_count;
    (void)clip_y0;
    (void)clip_y1;
    keep = false;
#endif
    for (int shape = 0; shape < shape_count && op_index < op_count && ops[op_index] == ER_VECTOR_OP_SHAPE; shape++)
    {
        const float paint_value = (op_index + 1 < op_count) ? ops[op_index + 1] : -1.0f;
        op_index = (op_index + 2 < op_count) ? op_index + 2 : op_count;
        op_index = build_subpaths(ops, op_index, op_count, origin_x, origin_y);
#if ERUI_VECTOR_MASK_EDGES > 0
        const ERVectorPaint* paint =
            (paint_value >= 0.0f && paint_value < (float)paint_count) ? &paints[(int)paint_value] : 0;
        if (keep && !mask_shape_add(kind, paint, gradients, gradient_count))
            keep = false;
#else
        (void)paint_value;
#endif
    }
    if (!keep)
    {
        s_mask_failed = true;
        return op_index;
    }
#if ERUI_VECTOR_MASK_EDGES > 0
    VecMaskGroup* group = &s_mask_groups[s_mask_group_count++];
    group->kind = (uint8_t)kind;
    group->first_layer = (uint8_t)first_layer;
    group->layer_count = (uint8_t)(s_mask_layer_count - first_layer);
    s_mask_shape_count += shape_count;
#endif
    return op_index;
}

/**
 * @brief Reads an ER_VECTOR_OP_IMAGE and draws its image under the masks in force.
 *
 * @param[in] op_index  Index of the op.
 * @param[in] move_x,move_y  How far it is moved from where the tape puts it.
 * @param[in] clip      The clip box in the space the geometry is built in, for skipping an image outside it.
 *
 * @return The tape index just past the op.
 */
static int image_draw(const float* ops,
                      int op_index,
                      int op_count,
                      int origin_x,
                      int origin_y,
                      float move_x,
                      float move_y,
                      const VecClip* clip,
                      int clip_x0,
                      int clip_y0,
                      int clip_x1,
                      int clip_y1)
{
    if (op_index + VEC_IMAGE_OP_SIZE > op_count)
        return op_count;
    const float* arguments = ops + op_index + 1;
    op_index += VEC_IMAGE_OP_SIZE;
#if ERUI_VECTOR_CACHE_NODES > 0
    /* A replay has no tape to find the image in. */
    if (s_recording)
        s_recording_failed = true;
#endif
    const float id = arguments[0], alpha = arguments[1];
    const float a = arguments[2], b = arguments[3], c = arguments[4], d = arguments[5];
    const float e = arguments[6] + (float)origin_x + move_x, f = arguments[7] + (float)origin_y + move_y;
    const float determinant = a * d - b * c;
    if (!(id >= 0.0f && id <= (float)ER_VECTOR_IMAGE_ID_MAX) || (float)(int)id != id || !(alpha > 0.0f) || !isfinite(a)
        || !isfinite(b) || !isfinite(c) || !isfinite(d) || !isfinite(e) || !isfinite(f)
        || !(fabsf(determinant) > VEC_DEGENERATE_EPSILON))
        return op_index;

    static const char digits[] = "0123456789abcdef";
    char name[sizeof(ER_VECTOR_IMAGE_PREFIX) + VEC_IMAGE_ID_DIGITS];
    memcpy(name, ER_VECTOR_IMAGE_PREFIX, sizeof(ER_VECTOR_IMAGE_PREFIX) - 1);
    for (int digit = 0; digit < VEC_IMAGE_ID_DIGITS; digit++)
        name[sizeof(ER_VECTOR_IMAGE_PREFIX) - 1 + digit] =
            digits[((unsigned)id >> (4 * (VEC_IMAGE_ID_DIGITS - 1 - digit))) & 0xFU];
    name[sizeof(ER_VECTOR_IMAGE_PREFIX) - 1 + VEC_IMAGE_ID_DIGITS] = '\0';
    const ImageEntry* image = er_image_registry_get(name);
    if (!image || image->width <= 0 || image->height <= 0)
        return op_index;

    /* Its corners, in layout pixels. */
    const float width = (float)image->width, height = (float)image->height;
    const float corner_x[4] = {e, a * width + e, a * width + c * height + e, c * height + e};
    const float corner_y[4] = {f, b * width + f, b * width + d * height + f, d * height + f};
    float low_x = VEC_UNBOUNDED, low_y = VEC_UNBOUNDED, high_x = -VEC_UNBOUNDED, high_y = -VEC_UNBOUNDED;
    for (int corner = 0; corner < 4; corner++)
    {
        low_x = fminf(low_x, corner_x[corner]);
        low_y = fminf(low_y, corner_y[corner]);
        high_x = fmaxf(high_x, corner_x[corner]);
        high_y = fmaxf(high_y, corner_y[corner]);
    }
    if (high_x < clip->x0 - 1.0f || low_x > clip->x1 + 1.0f || high_y < clip->y0 - 1.0f || low_y > clip->y1 + 1.0f)
        return op_index;

    s_point_count = 0;
    s_subpath_count = 0;
    sub_begin(corner_x[0], corner_y[0]);
    for (int corner = 1; corner < 4; corner++)
        pt_add(corner_x[corner], corner_y[corner]);
    s_edge_y_top = (float)clip_y0;
    s_edge_y_bottom = (float)clip_y1;
    fill_build();

    s_image_fill.entry = image;
    s_image_fill.a = d / determinant;
    s_image_fill.b = -b / determinant;
    s_image_fill.c = -c / determinant;
    s_image_fill.d = a / determinant;
    s_image_fill.e = -(s_image_fill.a * e + s_image_fill.c * f);
    s_image_fill.f = -(s_image_fill.b * e + s_image_fill.d * f);
    s_image_fill.alpha = alpha >= 1.0f ? ER_CHANNEL_MAX : (uint32_t)(alpha * ER_CHANNEL_MAX_FLOAT + 0.5f);
    rasterize(s_edges, s_edge_count, VEC_IMAGE_PAINT, NULL, 0, clip_x0, clip_y0, clip_x1, clip_y1);
    s_image_fill.entry = NULL;
    return op_index;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Repeated tiles
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief An ER_VECTOR_OP_REPEAT's copies. */
typedef struct
{
    int columns, rows;
    int kind;                 /**< ER_VECTOR_REPEAT_*. */
    float x, y;               /**< The first tile's corner, the node origin added. */
    float column_x, column_y; /**< How far one column moves a copy. */
    float row_x, row_y;       /**< How far one row moves a copy. */
} VecRepeat;

/** @brief The columns and rows of copies a shape's box may reach the clip from, as [first, end) ranges. */
typedef struct
{
    int first_column, end_column, first_row, end_row;
} VecReach;

/**
 * @brief Reads a repeat op's arguments after its count, and takes its copies of @p piece_count shapes from the
 *        drawing's budget. Ones that make no lattice, or that the budget cannot cover, give one copy, as it is.
 */
static void repeat_read(const float* arguments, int piece_count, int origin_x, int origin_y, VecRepeat* repeat)
{
    const float columns = arguments[0], rows = arguments[1];
    repeat->kind = (arguments[2] == (float)ER_VECTOR_REPEAT_CUT || arguments[2] == (float)ER_VECTOR_REPEAT_APART)
                       ? (int)arguments[2]
                       : ER_VECTOR_REPEAT_MERGED;
    repeat->x = arguments[3] + (float)origin_x;
    repeat->y = arguments[4] + (float)origin_y;
    repeat->column_x = arguments[5];
    repeat->column_y = arguments[6];
    repeat->row_x = arguments[7];
    repeat->row_y = arguments[8];
    const bool whole = columns >= 1.0f && rows >= 1.0f && columns <= (float)ER_VECTOR_REPEAT_MAX
                       && rows <= (float)ER_VECTOR_REPEAT_MAX && (float)(int)columns == columns
                       && (float)(int)rows == rows;
    const float copies = whole ? (float)piece_count * columns * rows : 0.0f;
    const bool fits = whole && copies <= (float)s_repeat_left;
    if (whole && !fits)
        ERUI_WARN_ONCE("embedded-react vector: a drawing repeats more than %d shapes - the rest are drawn once.\n",
                       ER_VECTOR_REPEAT_MAX);
    if (fits && isfinite(repeat->x) && isfinite(repeat->y) && isfinite(repeat->column_x) && isfinite(repeat->column_y)
        && isfinite(repeat->row_x) && isfinite(repeat->row_y))
    {
        repeat->columns = (int)columns;
        repeat->rows = (int)rows;
        s_repeat_left -= (int)copies;
        return;
    }
    repeat->columns = 1;
    repeat->rows = 1;
    repeat->kind = ER_VECTOR_REPEAT_MERGED;
    repeat->column_x = repeat->column_y = repeat->row_x = repeat->row_y = 0.0f; /* 0 * NaN would move it */
}

/** @brief How far the copy at @p column, @p row is moved from the tile. */
static inline void repeat_move(const VecRepeat* repeat, int column, int row, float* move_x, float* move_y)
{
    *move_x = (float)column * repeat->column_x + (float)row * repeat->row_x;
    *move_y = (float)column * repeat->column_y + (float)row * repeat->row_y;
}

/** @brief Clamps a column or row number, worked out in float, to [0, @p limit]. */
static inline int repeat_clamp(float value, int limit)
{
    if (!(value > 0.0f))
        return 0;
    return value < (float)limit ? (int)value : limit;
}

/**
 * @brief The copies of a box, @p bounds (low x, low y, high x, high y), that may reach the clip. Every copy outside
 *        them misses it; one inside may miss it too.
 */
static VecReach repeat_reach(const VecRepeat* repeat, const float bounds[4], const VecClip* clip)
{
    VecReach reach = {0, repeat->columns, 0, repeat->rows};
    const float determinant = repeat->column_x * repeat->row_y - repeat->row_x * repeat->column_y;
    if (!(fabsf(determinant) > VEC_DEGENERATE_EPSILON))
        return reach;
    /* The moves that put the box over the clip, as columns and rows. */
    const float move_x[2] = {clip->x0 - bounds[2], clip->x1 - bounds[0]};
    const float move_y[2] = {clip->y0 - bounds[3], clip->y1 - bounds[1]};
    float low_column = VEC_UNBOUNDED, low_row = VEC_UNBOUNDED, high_column = -VEC_UNBOUNDED, high_row = -VEC_UNBOUNDED;
    for (int corner = 0; corner < 4; corner++)
    {
        const float x = move_x[corner & 1], y = move_y[corner >> 1];
        const float column = (repeat->row_y * x - repeat->row_x * y) / determinant;
        const float row = (repeat->column_x * y - repeat->column_y * x) / determinant;
        low_column = fminf(low_column, column);
        high_column = fmaxf(high_column, column);
        low_row = fminf(low_row, row);
        high_row = fmaxf(high_row, row);
    }
    if (!(isfinite(low_column) && isfinite(high_column) && isfinite(low_row) && isfinite(high_row)))
        return reach;
    reach.first_column = repeat_clamp(floorf(low_column), repeat->columns);
    reach.end_column = repeat_clamp(floorf(high_column) + 1.0f, repeat->columns);
    reach.first_row = repeat_clamp(floorf(low_row), repeat->rows);
    reach.end_row = repeat_clamp(floorf(high_row) + 1.0f, repeat->rows);
    return reach;
}

/** @brief Whether a box, @p bounds (low x, low y, high x, high y), moved by @p move_x, @p move_y misses the clip. */
static inline bool copy_misses(const float bounds[4], float move_x, float move_y, const VecClip* clip)
{
    return bounds[2] + move_x < clip->x0 || bounds[0] + move_x > clip->x1 || bounds[3] + move_y < clip->y0
           || bounds[1] + move_y > clip->y1;
}

/**
 * @brief Puts a clip of one copy's tile over what is drawn next, until mask_tile_lift.
 *
 * @return false, having added nothing, when there is no room for it: the copy is then drawn uncut.
 */
static bool mask_tile_add(const VecRepeat* repeat, float move_x, float move_y, int clip_y0, int clip_y1)
{
#if ERUI_VECTOR_MASK_EDGES > 0
    if (s_mask_failed || s_mask_group_count >= ER_VECTOR_MASK_GROUPS_MAX
        || s_mask_shape_count >= ER_VECTOR_MASK_SHAPES_MAX)
    {
        ERUI_WARN_ONCE("embedded-react vector: more than %d clips and masks at once with a repeated tile's own - "
                       "its copies are drawn uncut.\n",
                       ER_VECTOR_MASK_GROUPS_MAX);
        return false;
    }
    const float x = repeat->x + move_x, y = repeat->y + move_y;
    s_edge_y_top = (float)clip_y0;
    s_edge_y_bottom = (float)clip_y1;
    s_edge_count = 0;
    s_edge_truncated = false;
    add_quad(x,
             y,
             x + repeat->column_x,
             y + repeat->column_y,
             x + repeat->column_x + repeat->row_x,
             y + repeat->column_y + repeat->row_y,
             x + repeat->row_x,
             y + repeat->row_y);
    const int first_layer = s_mask_layer_count;
    if (!mask_layer_add(NULL, 0, ER_CHANNEL_MAX, ER_CHANNEL_MAX))
        return false;
    VecMaskGroup* group = &s_mask_groups[s_mask_group_count++];
    group->kind = ER_VECTOR_MASK_CLIP;
    group->first_layer = (uint8_t)first_layer;
    group->layer_count = (uint8_t)(s_mask_layer_count - first_layer);
    s_mask_shape_count++;
    return true;
#else
    (void)repeat;
    (void)move_x;
    (void)move_y;
    (void)clip_y0;
    (void)clip_y1;
    return false;
#endif
}

/** @brief Lifts the clip the last mask_tile_add put in force. */
static void mask_tile_lift(void)
{
#if ERUI_VECTOR_MASK_EDGES > 0
    const VecMaskGroup* group = &s_mask_groups[--s_mask_group_count];
    if (group->layer_count > 0)
        s_mask_edge_count = s_mask_layers[group->first_layer].start;
    s_mask_layer_count = group->first_layer;
    s_mask_shape_count--;
#endif
}

/** @brief Adds the fill or stroke edges of the shape in s_subpaths to s_edges. */
static void copy_edges(const ERVectorPaint* paint, bool stroke)
{
    if (stroke)
        stroke_edges(
            paint->stroke_width, paint->cap, paint->join, paint->miter > 0.0f ? paint->miter : VEC_DEFAULT_MITER_LIMIT);
    else
        fill_edges();
}

/** @brief The box around the shape in s_subpaths, @p paint's reach included: low x, low y, high x, high y. */
static void shape_bounds(const ERVectorPaint* paint, float bounds[4])
{
    const float margin = paint_margin(paint);
    bounds[0] = bounds[1] = VEC_UNBOUNDED;
    bounds[2] = bounds[3] = -VEC_UNBOUNDED;
    for (int point = 0; point < s_point_count; point++)
    {
        bounds[0] = fminf(bounds[0], s_point_x[point]);
        bounds[1] = fminf(bounds[1], s_point_y[point]);
        bounds[2] = fmaxf(bounds[2], s_point_x[point]);
        bounds[3] = fmaxf(bounds[3], s_point_y[point]);
    }
    bounds[0] -= margin;
    bounds[1] -= margin;
    bounds[2] += margin;
    bounds[3] += margin;
}

/** @brief A shape's fill and stroke gradients, placed from the node origin; NULL for a solid paint. */
static void shape_gradients(const ERVectorPaint* paint,
                            const ERVectorGradient* gradients,
                            int gradient_count,
                            int origin_x,
                            int origin_y,
                            ERVectorGradient resolved[2],
                            const ERVectorGradient* chosen[2])
{
    chosen[0] = chosen[1] = NULL;
#if ERUI_GRADIENT
    chosen[0] = resolve_grad(paint->fill_gradient, gradients, gradient_count, origin_x, origin_y, &resolved[0]);
    chosen[1] = resolve_grad(paint->stroke_gradient, gradients, gradient_count, origin_x, origin_y, &resolved[1]);
#else
    (void)paint;
    (void)gradients;
    (void)gradient_count;
    (void)origin_x;
    (void)origin_y;
    (void)resolved;
#endif
}

/** @brief Whether @p paint draws its fill (@p stroke false) or its stroke. */
static bool paint_draws(const ERVectorPaint* paint, const ERVectorGradient* gradient, bool stroke)
{
    if (stroke)
        return (gradient || ((paint->stroke >> 24) & 0xFFU) != 0U) && paint->stroke_width > 0.0f;
    return gradient || ((paint->fill >> 24) & 0xFFU) != 0U;
}

/**
 * @brief Paints the fill or stroke of the shape in s_subpaths at each copy that reaches the clip, all together.
 *
 * The copies go into one edge list and are rasterized together, so ones that touch leave no seam. When the pool
 * fills, the copies so far are rasterized and the list starts again.
 */
static void repeat_paint(const VecRepeat* repeat,
                         const VecReach* reach,
                         const float bounds[4],
                         const ERVectorPaint* paint,
                         bool stroke,
                         const ERVectorGradient* gradient,
                         const VecClip* clip,
                         int clip_x0,
                         int clip_y0,
                         int clip_x1,
                         int clip_y1)
{
    const uint32_t color = stroke ? paint->stroke : paint->fill;
    const int even_odd = !stroke && paint->fill_rule == ER_VECTOR_FILL_EVENODD;
    s_edge_count = 0;
    s_edge_truncated = false;
    for (int row = reach->first_row; row < reach->end_row; row++)
    {
        for (int column = reach->first_column; column < reach->end_column; column++)
        {
            float move_x, move_y;
            repeat_move(repeat, column, row, &move_x, &move_y);
            if (copy_misses(bounds, move_x, move_y, clip))
                continue;
            const int batched = s_edge_count;
            s_edge_y_top = (float)clip_y0;
            s_edge_y_bottom = (float)clip_y1;
            s_edge_shift_x = move_x;
            s_edge_shift_y = move_y;
            s_edge_batched = batched > 0;
            copy_edges(paint, stroke);
            s_edge_batched = false;
            if (s_edge_truncated && batched > 0)
            {
                /* The pool filled: paint the copies before this one, then build it again on its own. */
                s_edge_count = batched;
                rasterize(s_edges, s_edge_count, color, gradient, even_odd, clip_x0, clip_y0, clip_x1, clip_y1);
                s_edge_count = 0;
                s_edge_truncated = false;
                copy_edges(paint, stroke);
            }
            s_edge_shift_x = s_edge_shift_y = 0.0f;
        }
    }
    if (s_edge_count > 0)
        rasterize(s_edges, s_edge_count, color, gradient, even_odd, clip_x0, clip_y0, clip_x1, clip_y1);
}

/** @brief Paints the fill and stroke of the shape in s_subpaths once, moved by @p move_x, @p move_y. */
static void copy_paint(const ERVectorPaint* paint,
                       const ERVectorGradient* const gradient[2],
                       float move_x,
                       float move_y,
                       int clip_x0,
                       int clip_y0,
                       int clip_x1,
                       int clip_y1)
{
    for (int pass = 0; pass < 2; pass++)
    {
        const bool stroke = pass == 1;
        if (!paint_draws(paint, gradient[pass], stroke))
            continue;
        s_edge_y_top = (float)clip_y0;
        s_edge_y_bottom = (float)clip_y1;
        s_edge_count = 0;
        s_edge_truncated = false;
        s_edge_shift_x = move_x;
        s_edge_shift_y = move_y;
        copy_edges(paint, stroke);
        s_edge_shift_x = s_edge_shift_y = 0.0f;
        rasterize(s_edges,
                  s_edge_count,
                  stroke ? paint->stroke : paint->fill,
                  gradient[pass],
                  !stroke && paint->fill_rule == ER_VECTOR_FILL_EVENODD,
                  clip_x0,
                  clip_y0,
                  clip_x1,
                  clip_y1);
    }
}

/** @brief The paint a shape op at @p op_index names, or NULL. */
static const ERVectorPaint*
shape_paint_at(const float* ops, int op_index, int op_count, const ERVectorPaint* paints, int paint_count)
{
    const float paint_value = (op_index + 1 < op_count) ? ops[op_index + 1] : -1.0f;
    return (paint_value >= 0.0f && paint_value < (float)paint_count) ? &paints[(int)paint_value] : NULL;
}

/** @brief Draws a merged repeat's tile shape by shape, each shape's copies in one pass. */
static int repeat_merged(const VecRepeat* repeat,
                         int piece_count,
                         const float* ops,
                         int op_index,
                         int op_count,
                         const ERVectorPaint* paints,
                         int paint_count,
                         const ERVectorGradient* gradients,
                         int gradient_count,
                         int origin_x,
                         int origin_y,
                         const VecClip* clip,
                         int clip_x0,
                         int clip_y0,
                         int clip_x1,
                         int clip_y1)
{
    for (int piece = 0; piece < piece_count && op_index < op_count; piece++)
    {
        if (ops[op_index] == ER_VECTOR_OP_IMAGE)
        {
            const int image_index = op_index;
            op_index = (op_index + VEC_IMAGE_OP_SIZE <= op_count) ? op_index + VEC_IMAGE_OP_SIZE : op_count;
            for (int row = 0; row < repeat->rows; row++)
            {
                for (int column = 0; column < repeat->columns; column++)
                {
                    float move_x, move_y;
                    repeat_move(repeat, column, row, &move_x, &move_y);
                    image_draw(ops,
                               image_index,
                               op_count,
                               origin_x,
                               origin_y,
                               move_x,
                               move_y,
                               clip,
                               clip_x0,
                               clip_y0,
                               clip_x1,
                               clip_y1);
                }
            }
            continue;
        }
        if (ops[op_index] != ER_VECTOR_OP_SHAPE)
            break;
        const ERVectorPaint* paint = shape_paint_at(ops, op_index, op_count, paints, paint_count);
        op_index = (op_index + 2 < op_count) ? op_index + 2 : op_count;
        op_index = build_subpaths(ops, op_index, op_count, origin_x, origin_y);
        if (!paint || s_point_count == 0)
            continue;
        float bounds[4];
        shape_bounds(paint, bounds);
        const VecReach reach = repeat_reach(repeat, bounds, clip);
        ERVectorGradient resolved[2];
        const ERVectorGradient* gradient[2];
        shape_gradients(paint, gradients, gradient_count, origin_x, origin_y, resolved, gradient);
        for (int pass = 0; pass < 2; pass++)
            if (paint_draws(paint, gradient[pass], pass == 1))
                repeat_paint(
                    repeat, &reach, bounds, paint, pass == 1, gradient[pass], clip, clip_x0, clip_y0, clip_x1, clip_y1);
    }
    return op_index;
}

/**
 * @brief Draws a cut or apart repeat's tile copy by copy, each copy's shapes in order, so a copy is drawn whole over
 *        the ones before it.
 */
static int repeat_apart(const VecRepeat* repeat,
                        int piece_count,
                        const float* ops,
                        int op_index,
                        int op_count,
                        const ERVectorPaint* paints,
                        int paint_count,
                        const ERVectorGradient* gradients,
                        int gradient_count,
                        int origin_x,
                        int origin_y,
                        const VecClip* clip,
                        int clip_x0,
                        int clip_y0,
                        int clip_x1,
                        int clip_y1)
{
    /* Where the tile ends, and the box around it; an image leaves the box open. */
    const int tile_start = op_index;
    float bounds[4] = {VEC_UNBOUNDED, VEC_UNBOUNDED, -VEC_UNBOUNDED, -VEC_UNBOUNDED};
    bool open = false;
    for (int piece = 0; piece < piece_count && op_index < op_count; piece++)
    {
        if (ops[op_index] == ER_VECTOR_OP_IMAGE)
        {
            open = true;
            op_index = (op_index + VEC_IMAGE_OP_SIZE <= op_count) ? op_index + VEC_IMAGE_OP_SIZE : op_count;
            continue;
        }
        if (ops[op_index] != ER_VECTOR_OP_SHAPE)
            break;
        const ERVectorPaint* paint = shape_paint_at(ops, op_index, op_count, paints, paint_count);
        op_index = (op_index + 2 < op_count) ? op_index + 2 : op_count;
        op_index = build_subpaths(ops, op_index, op_count, origin_x, origin_y);
        if (!paint || s_point_count == 0)
            continue;
        float shape[4];
        shape_bounds(paint, shape);
        bounds[0] = fminf(bounds[0], shape[0]);
        bounds[1] = fminf(bounds[1], shape[1]);
        bounds[2] = fmaxf(bounds[2], shape[2]);
        bounds[3] = fmaxf(bounds[3], shape[3]);
    }
    const int tile_end = op_index;
    if (!open && !(bounds[0] <= bounds[2]))
        return tile_end; /* nothing in it draws */
    const VecReach reach = open ? (VecReach){0, repeat->columns, 0, repeat->rows} : repeat_reach(repeat, bounds, clip);

    for (int row = reach.first_row; row < reach.end_row; row++)
    {
        for (int column = reach.first_column; column < reach.end_column; column++)
        {
            float move_x, move_y;
            repeat_move(repeat, column, row, &move_x, &move_y);
            if (!open && copy_misses(bounds, move_x, move_y, clip))
                continue;
            const bool cut =
                repeat->kind == ER_VECTOR_REPEAT_CUT && mask_tile_add(repeat, move_x, move_y, clip_y0, clip_y1);
            op_index = tile_start;
            while (op_index < tile_end)
            {
                if (ops[op_index] == ER_VECTOR_OP_IMAGE)
                {
                    op_index = image_draw(ops,
                                          op_index,
                                          op_count,
                                          origin_x,
                                          origin_y,
                                          move_x,
                                          move_y,
                                          clip,
                                          clip_x0,
                                          clip_y0,
                                          clip_x1,
                                          clip_y1);
                    continue;
                }
                const ERVectorPaint* paint = shape_paint_at(ops, op_index, op_count, paints, paint_count);
                op_index = (op_index + 2 < op_count) ? op_index + 2 : op_count;
                op_index = build_subpaths(ops, op_index, op_count, origin_x, origin_y);
                if (!paint || s_point_count == 0)
                    continue;
                ERVectorGradient resolved[2];
                const ERVectorGradient* gradient[2];
                shape_gradients(paint, gradients, gradient_count, origin_x, origin_y, resolved, gradient);
                copy_paint(paint, gradient, move_x, move_y, clip_x0, clip_y0, clip_x1, clip_y1);
            }
            if (cut)
                mask_tile_lift();
        }
    }
    return tile_end;
}

/**
 * @brief Reads an ER_VECTOR_OP_REPEAT and draws its tile's copies.
 *
 * @param[in] op_index  Index of the op.
 * @param[in] clip      The clip box in the space the geometry is built in, for skipping copies outside it.
 *
 * @return The tape index just past the tile.
 */
static int repeat_draw(const float* ops,
                       int op_index,
                       int op_count,
                       const ERVectorPaint* paints,
                       int paint_count,
                       const ERVectorGradient* gradients,
                       int gradient_count,
                       int origin_x,
                       int origin_y,
                       const VecClip* clip,
                       int clip_x0,
                       int clip_y0,
                       int clip_x1,
                       int clip_y1)
{
    if (op_index + VEC_REPEAT_OP_SIZE > op_count)
        return op_count;
    const float* arguments = ops + op_index + 1;
    op_index += VEC_REPEAT_OP_SIZE;
#if ERUI_VECTOR_CACHE_NODES > 0
    /* Its copies are not recorded: a replay has no tape to repeat. */
    if (s_recording)
        s_recording_failed = true;
#endif
    /* A count over the tape's length is cut to the shapes it has. */
    const float count_value = arguments[0];
    const int piece_count = !(count_value >= 0.0f) ? 0 : count_value < (float)op_count ? (int)count_value : op_count;
    VecRepeat repeat;
    repeat_read(arguments + 1, piece_count, origin_x, origin_y, &repeat);
    if (repeat.kind == ER_VECTOR_REPEAT_MERGED)
        return repeat_merged(&repeat,
                             piece_count,
                             ops,
                             op_index,
                             op_count,
                             paints,
                             paint_count,
                             gradients,
                             gradient_count,
                             origin_x,
                             origin_y,
                             clip,
                             clip_x0,
                             clip_y0,
                             clip_x1,
                             clip_y1);
    return repeat_apart(&repeat,
                        piece_count,
                        ops,
                        op_index,
                        op_count,
                        paints,
                        paint_count,
                        gradients,
                        gradient_count,
                        origin_x,
                        origin_y,
                        clip,
                        clip_x0,
                        clip_y0,
                        clip_x1,
                        clip_y1);
}

/** @brief Walks an op-tape and paints it — er_vector_render's body, shared with the recording path. */
static void render_tape(const float* ops,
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
                        int clip_y1)
{
    if (!ops || op_count <= 0)
        return;
#if !ERUI_GRADIENT
    (void)gradients;
    (void)gradient_count;
#endif
    /* origin_x, origin_y position the geometry; the clip box bounds the rasterize compute + painting (a sub-region
     * for an interactive update, or the full node box otherwise). */
    const int clip_left = clip_x0, clip_top = clip_y0, clip_right = clip_x1, clip_bottom = clip_y1;
    const VecClip build_clip = clip_in_build_space(clip_x0, clip_y0, clip_x1, clip_y1);

    mask_reset();
    s_repeat_left = ER_VECTOR_REPEAT_MAX;
    int op_index = 0;
    while (op_index < op_count)
    {
        if (ops[op_index] == ER_VECTOR_OP_MASK)
        {
#if ERUI_VECTOR_CACHE_NODES > 0
            /* A masked node is not cached: a replay has no tape to find the mask in. */
            if (s_recording)
                s_recording_failed = true;
#endif
            op_index = mask_define(ops,
                                   op_index,
                                   op_count,
                                   paints,
                                   paint_count,
                                   gradients,
                                   gradient_count,
                                   origin_x,
                                   origin_y,
                                   clip_top,
                                   clip_bottom);
            continue;
        }
        if (ops[op_index] == ER_VECTOR_OP_IMAGE)
        {
            op_index = image_draw(ops,
                                  op_index,
                                  op_count,
                                  origin_x,
                                  origin_y,
                                  0.0f,
                                  0.0f,
                                  &build_clip,
                                  clip_left,
                                  clip_top,
                                  clip_right,
                                  clip_bottom);
            continue;
        }
        if (ops[op_index] == ER_VECTOR_OP_REPEAT)
        {
            op_index = repeat_draw(ops,
                                   op_index,
                                   op_count,
                                   paints,
                                   paint_count,
                                   gradients,
                                   gradient_count,
                                   origin_x,
                                   origin_y,
                                   &build_clip,
                                   clip_left,
                                   clip_top,
                                   clip_right,
                                   clip_bottom);
            continue;
        }
        if (ops[op_index] != ER_VECTOR_OP_SHAPE)
        {
            op_index++; /* tape must start with SHAPE; skip stray values defensively */
            continue;
        }
        op_index++; /* consume SHAPE opcode */
        const float paint_value = (op_index < op_count) ? ops[op_index++] : 0.0f;
        const int paint_index =
            (paint_value >= 0.0f && paint_value < (float)paint_count) ? (int)paint_value : -1; /* NaN too */
        const ERVectorPaint* shape_paint = (paint_index >= 0 && paint_index < paint_count) ? &paints[paint_index] : 0;

        /* Clip reject: bound the shape off the tape and drop it whole when its ink cannot reach the
         * clip box. A few compares per op replaces flattening it, expanding its stroke outline, sorting
         * the edges and walking every row — all of which the rasterizer would otherwise do before the
         * clip threw the result away. This is what makes a tape of many small shapes (tick marks,
         * segments, a legend) cheap to repaint for a damage rect covering only one of them.
         * OFF while recording into the edge cache: the cache must hold every shape, whatever this
         * render's clip — replay does the equivalent skip from each pass's stored bounds. */
        if (!VEC_RECORDING())
        {
            int run_end = 0;
            if (shape_clipped_out(
                    ops, op_index, op_count, origin_x, origin_y, paint_margin(shape_paint), &build_clip, &run_end))
            {
                op_index = run_end;
                continue;
            }
        }

#if ERUI_VECTOR_ANALYTIC_ARC
        /* Analytic fast path: a shape that is just a circular arc goes straight to the shared sector
         * core, skipping flatten + stroke-outline + scanline coverage entirely. A gradient paint keeps
         * the general path — vector gradients carry SVG axis geometry, which the sector core's
         * angle/thickness ramps do not express. */
        if (shape_paint && shape_paint->fill_gradient == 0 && shape_paint->stroke_gradient == 0
            && (s_mask_group_count == 0 || s_mask_failed))
        {
            VecArcRun arc_run, screen_arc;
            float stroke_scale = 1.0f;
            bool analytic = arc_run_match(ops, op_index, op_count, origin_x, origin_y, &arc_run)
                            && arc_paint_ok(shape_paint, &arc_run);
            if (analytic)
            {
                screen_arc = arc_run;
                if (s_transform)
                {
                    analytic = arc_run_to_screen(&screen_arc, shape_paint);
                    stroke_scale = screen_arc.radius / arc_run.radius;
                }
            }
            if (analytic)
            {
#if ERUI_VECTOR_CACHE_NODES > 0
                if (VEC_RECORDING() && !record_arc(&arc_run, paint_index, shape_paint))
                    s_recording_failed = true;
#endif
                arc_run_draw(&screen_arc, shape_paint, stroke_scale, clip_left, clip_top, clip_right, clip_bottom);
                s_analytic_arcs++;
                op_index = arc_run.end;
                continue;
            }
        }
#endif

        op_index = build_subpaths(ops, op_index, op_count, origin_x, origin_y);

        /* Apply the shape's paint: fill first, then stroke (SVG paint order). */
        const ERVectorPaint* paint = shape_paint;
        if (paint)
        {
            const ERVectorGradient* fill_gradient = NULL;
            const ERVectorGradient* stroke_gradient = NULL;
#if ERUI_GRADIENT
            ERVectorGradient fill_resolved, stroke_resolved;
            fill_gradient =
                resolve_grad(paint->fill_gradient, gradients, gradient_count, origin_x, origin_y, &fill_resolved);
            stroke_gradient =
                resolve_grad(paint->stroke_gradient, gradients, gradient_count, origin_x, origin_y, &stroke_resolved);
#endif
            if (fill_gradient || ((paint->fill >> 24) & 0xFFU) != 0U)
                fill_shape(paint->fill,
                           fill_gradient,
                           paint->fill_rule == ER_VECTOR_FILL_EVENODD,
                           paint_index,
                           clip_left,
                           clip_top,
                           clip_right,
                           clip_bottom);
            if ((stroke_gradient || ((paint->stroke >> 24) & 0xFFU) != 0U) && paint->stroke_width > 0.0f)
                stroke_shape(paint->stroke,
                             stroke_gradient,
                             paint->stroke_width,
                             paint->cap,
                             paint->join,
                             paint->miter > 0.0f ? paint->miter : VEC_DEFAULT_MITER_LIMIT,
                             paint_index,
                             clip_left,
                             clip_top,
                             clip_right,
                             clip_bottom);
        }
    }
    mask_reset();
}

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
                      int clip_y1)
{
    /* The tape-only entry point has no node identity to key a cache on, so it never records. */
    render_tape(ops,
                op_count,
                paints,
                paint_count,
                gradients,
                gradient_count,
                origin_x,
                origin_y,
                clip_x0,
                clip_y0,
                clip_x1,
                clip_y1);
}

#if VEC_RUNS
/*----------------------------------------------------------------------------------------------------------------------
 - Coverage runs: building and replaying
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_run_passes = 0U;

/** @brief Takes one stretch of an arc's row into the run set being built. */
static void run_arc_row(int y, int x, const uint32_t* pixels, int count)
{
    run_put(y, x, 0, pixels, count);
}

/** @brief Box pixels one idle step rasterizes into coverage runs: a few milliseconds on a small MCU. */
#define VEC_PREPARE_PIXELS 16384

/**
 * @brief Rasterizes the passes of a screen-space entry into coverage runs, from where the last call stopped.
 *
 * A pass that does not fit the entry's run pool, or is too wide a row to keep, stays on its edges or arc.
 * A pass of edges is rasterized a band of rows at a time, and the call stops once @p budget box pixels are
 * done; an arc is done whole.
 *
 * @return true once every pass was tried.
 */
static bool runs_build_some(ERVecCache* entry, const ERVectorPaint* paints, int paint_count, int32_t budget)
{
    for (; entry->runs_pass < entry->pass_count; entry->runs_pass++, entry->runs_open = false)
    {
        if (budget <= 0)
            return false;
        ERVecPass* pass = &entry->passes[entry->runs_pass];
        if ((int)pass->paint >= paint_count)
            continue;
        const ERVectorPaint* paint = &paints[pass->paint];
        int box[4];
        if (pass->kind == ER_VEC_PASS_ARC)
        {
#if ERUI_VECTOR_ANALYTIC_ARC
            /* The arc core's fringe reaches a pixel past the radius. */
            if (!run_box(pass->bounds_x0, pass->bounds_y0, pass->bounds_x1, pass->bounds_y1, 2.0f, box))
                continue;
            VecArcRun arc = {0};
            arc.center_x = pass->arc_center_x;
            arc.center_y = pass->arc_center_y;
            arc.radius = pass->arc_radius;
            arc.start_deg = pass->arc_start_deg;
            arc.sweep_deg = pass->arc_sweep_deg;
            arc.full = pass->arc_full;
            const int32_t bytes_before = entry->run_bytes;
            for (int part = 0; part < ER_VEC_PASS_RUN_SETS; part++)
            {
                ERArcSector sector;
                if (!arc_run_sector(&arc, paint, 1.0f, part == 1, box[0], box[1], box[2], box[3], &sector))
                    continue;
                sector.color = VEC_RUN_INK;
                run_begin(entry, &pass->runs[part], box[0], box[1]);
                er_arc_cover_sector(&sector, run_arc_row);
                if (!run_end())
                {
                    /* Both parts or neither: the pass replays one way. */
                    pass->runs[0].built = false;
                    entry->run_bytes = bytes_before;
                    break;
                }
            }
            budget -= (box[2] - box[0]) * (box[3] - box[1]);
#endif
            continue;
        }
        if (!run_box(pass->bounds_x0, pass->bounds_y0, pass->bounds_x1, pass->bounds_y1, 0.0f, box))
            continue;
        if (entry->runs_open)
        {
            s_run_entry = entry;
            s_run_target = &pass->runs[0];
            s_run_row_start = entry->runs_row_start;
            s_run_cursor = box[0];
            s_run_failed = false;
        }
        else
        {
            run_begin(entry, &pass->runs[0], box[0], box[1]);
            entry->runs_row = box[1];
        }
        const int width = box[2] - box[0] > 0 ? box[2] - box[0] : 1;
        int row_count = budget / width > 0 ? budget / width : 1;
        if (row_count > box[3] - entry->runs_row)
            row_count = box[3] - entry->runs_row;
        const int band_end = entry->runs_row + row_count;
        rasterize(entry->edges + pass->start,
                  pass->count,
                  VEC_RUN_INK,
                  NULL,
                  pass->kind == ER_VEC_PASS_FILL && paint->fill_rule == ER_VECTOR_FILL_EVENODD,
                  box[0],
                  entry->runs_row,
                  box[2],
                  band_end);
        budget -= row_count * width;
        entry->runs_row = band_end;
        if (band_end < box[3] && !s_run_failed)
        {
            /* The rest of this pass waits for the next call. */
            entry->runs_row_start = s_run_row_start;
            entry->runs_open = true;
            s_run_target = 0;
            return false;
        }
        (void)run_end();
    }
    entry->runs_tried = true;
    return true;
}

/** @brief Builds what is left of an entry's coverage runs, all at once. */
static void runs_build(ERVecCache* entry, const ERVectorPaint* paints, int paint_count)
{
    (void)runs_build_some(entry, paints, paint_count, INT32_MAX);
}

/** @brief Reads a token's header. @return The byte after it. */
static inline const uint8_t* run_read(const uint8_t* token, uint32_t* kind, int* length)
{
    *kind = (uint32_t)token[0] >> VEC_RUN_KIND_SHIFT;
    *length = token[0] & VEC_RUN_SHORT_MAX;
    if (*length != 0)
        return token + 1;
    *length = token[1] | (token[2] << 8);
    return token + 3;
}

/**
 * @brief Paints a pass from its coverage runs straight to the backend, for a plain colour or a gradient with
 *        one colour per row (@p gradient, its LUT built).
 *
 * Writes what emit_row writes for the same coverage, without setting the coverage out as floats and scanning
 * the row for it: a gap costs its token, however wide.
 */
static void runs_replay_direct(const ERVecCache* entry,
                               const ERVecRuns* runs,
                               uint32_t color,
                               const ERVectorGradient* gradient,
                               int clip_x0,
                               int clip_y0,
                               int clip_x1,
                               int clip_y1)
{
#if !ERUI_GRADIENT
    (void)gradient;
#endif
    const uint32_t paint_alpha = (color >> 24) & 0xFFU;
    const uint32_t color_red = (color >> 16) & 0xFFU, color_green = (color >> 8) & 0xFFU, color_blue = color & 0xFFU;
    const uint32_t solid_pixel = (paint_alpha << 24)
                                 | (((color_red * paint_alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 16)
                                 | (((color_green * paint_alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 8)
                                 | ((color_blue * paint_alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX);
    const uint8_t* row = entry->run_pool + runs->start;
    const int row_end = runs->y0 + runs->rows < clip_y1 ? runs->y0 + runs->rows : clip_y1;
    for (int row_y = runs->y0; row_y < row_end; row_y++)
    {
        const uint8_t* token = row + VEC_RUN_ROW_HEADER;
        row = token + (row[0] | (row[1] << 8));
        if (row_y < clip_y0 || token == row)
            continue;
        uint32_t full_pixel = solid_pixel;
#if ERUI_GRADIENT
        if (gradient)
            full_pixel = grad_row_pixel(gradient, clip_x0, row_y);
#endif
        uint32_t last_alpha = VEC_NO_ALPHA, last_pixel = 0U;
        int column = runs->x0;
        int stretch_start = 0, staged_count = 0; /* pixels staged in s_row, from column stretch_start */
        while (token < row && column < clip_x1)
        {
            uint32_t kind;
            int length;
            token = run_read(token, &kind, &length);
            const uint8_t* cover = token;
            int start = column, end = column + length;
            column = end;
            if (kind == ER_VEC_RUN_COVER)
                token += length;
            if (start < clip_x0)
            {
                cover += clip_x0 - start;
                start = clip_x0;
            }
            if (end > clip_x1)
                end = clip_x1;
            if (end <= start)
                continue; /* left of the clip: nothing is staged yet */
            if (kind == ER_VEC_RUN_GAP)
            {
                if (staged_count > 0)
                {
                    flush_row(stretch_start, staged_count, row_y, 0);
                    staged_count = 0;
                }
                continue;
            }
            if (kind == ER_VEC_RUN_FULL)
            {
                if (!gradient && end - start >= VEC_ROW_FILL_MIN)
                {
                    if (staged_count > 0)
                    {
                        flush_row(stretch_start, staged_count, row_y, 0);
                        staged_count = 0;
                    }
                    er_blit_fill(color, start + s_paint_move_x, row_y + s_paint_move_y, end - start, 1);
                    continue;
                }
                if (staged_count == 0)
                    stretch_start = start;
                for (int pixel = start; pixel < end; pixel++)
                    s_row[staged_count++] = full_pixel;
                continue;
            }
            for (int pixel = start; pixel < end; pixel++)
            {
                const uint32_t coverage = cover[pixel - start];
                if (gradient)
                {
                    if (staged_count == 0)
                        stretch_start = pixel;
                    s_row[staged_count++] = vgrad_scale(full_pixel, coverage);
                    continue;
                }
                const uint32_t alpha = (paint_alpha * coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
                if (alpha == 0U)
                {
                    /* Too faint to show: it ends the stretch, as an uncovered pixel does. */
                    if (staged_count > 0)
                    {
                        flush_row(stretch_start, staged_count, row_y, 0);
                        staged_count = 0;
                    }
                    continue;
                }
                if (alpha != last_alpha)
                {
                    last_alpha = alpha;
                    last_pixel = (alpha << 24) | (((color_red * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 16)
                                 | (((color_green * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 8)
                                 | ((color_blue * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX);
                }
                if (staged_count == 0)
                    stretch_start = pixel;
                s_row[staged_count++] = last_pixel;
            }
        }
        if (staged_count > 0)
            flush_row(stretch_start, staged_count, row_y, 0);
    }
}

/**
 * @brief Paints a pass from its coverage runs: each row's coverage is set out as the rasterizer leaves it,
 *        and emitted the same way.
 */
static void runs_replay(const ERVecCache* entry,
                        const ERVecRuns* runs,
                        uint32_t color,
                        const ERVectorGradient* gradient,
                        int clip_x0,
                        int clip_y0,
                        int clip_x1,
                        int clip_y1)
{
    if (!gradient && ((color >> 24) & 0xFFU) == 0U)
        return;
    const int width = clip_x1 - clip_x0;
    if (width <= 0)
        return;
    if (width > ERUI_MAX_VECTOR_ROW)
    {
        ERUI_VECTOR_WARN_ONCE("ERUI_MAX_VECTOR_ROW", ERUI_MAX_VECTOR_ROW);
        return;
    }
#if ERUI_GRADIENT
    if (gradient)
        build_grad_lut(gradient);
    const bool direct = !s_image_fill.entry && (!gradient || grad_row_constant(gradient));
#else
    const bool direct = !s_image_fill.entry;
#endif
    if (direct)
    {
        runs_replay_direct(entry, runs, color, gradient, clip_x0, clip_y0, clip_x1, clip_y1);
        return;
    }
    const uint8_t* row = entry->run_pool + runs->start;
    const int row_end = runs->y0 + runs->rows < clip_y1 ? runs->y0 + runs->rows : clip_y1;
    for (int row_y = runs->y0; row_y < row_end; row_y++)
    {
        const uint8_t* token = row + VEC_RUN_ROW_HEADER;
        row = token + (row[0] | (row[1] << 8));
        if (row_y < clip_y0)
            continue;
        int column = runs->x0, low = width, high = 0;
        while (token < row && column < clip_x1)
        {
            uint32_t kind;
            int length;
            token = run_read(token, &kind, &length);
            const uint8_t* cover = token;
            int start = column, end = column + length;
            column = end;
            if (kind == ER_VEC_RUN_COVER)
                token += length;
            if (kind == ER_VEC_RUN_GAP)
                continue;
            if (start < clip_x0)
            {
                cover += clip_x0 - start;
                start = clip_x0;
            }
            if (end > clip_x1)
                end = clip_x1;
            if (end <= start)
                continue;
            float* cells = &s_cover[start - clip_x0];
            const int count = end - start;
            if (kind == ER_VEC_RUN_FULL)
                for (int cell = 0; cell < count; cell++)
                    cells[cell] = 1.0f;
            else
                for (int cell = 0; cell < count; cell++)
                    cells[cell] = (float)cover[cell] * VEC_RUN_UNIT;
            if (start - clip_x0 < low)
                low = start - clip_x0;
            if (end - clip_x0 > high)
                high = end - clip_x0;
        }
        if (high > low)
            emit_row(color, gradient, row_y, clip_x0, low, high);
    }
}

#if ERUI_VECTOR_ANALYTIC_ARC
/**
 * @brief Paints one paint of an analytic arc from its coverage runs, as the arc core blends it.
 *
 * @p fills_rows lets long opaque stretches go out as fills, which the arc core does for a whole circle.
 */
static void runs_replay_arc(const ERVecCache* entry,
                            const ERVecRuns* runs,
                            uint32_t color,
                            bool fills_rows,
                            int clip_x0,
                            int clip_y0,
                            int clip_x1,
                            int clip_y1)
{
    const uint32_t solid = er_gradient_premul(color);
    const bool opaque = fills_rows && (color >> 24) == ER_ALPHA_OPAQUE;
    const uint8_t* row = entry->run_pool + runs->start;
    const int row_end = runs->y0 + runs->rows < clip_y1 ? runs->y0 + runs->rows : clip_y1;
    for (int row_y = runs->y0; row_y < row_end; row_y++)
    {
        const uint8_t* token = row + VEC_RUN_ROW_HEADER;
        row = token + (row[0] | (row[1] << 8));
        if (row_y < clip_y0)
            continue;
        int column = runs->x0;
        int stretch_start = 0, staged_count = 0; /* pixels staged in s_row, from column stretch_start */
        while (token < row && column < clip_x1)
        {
            uint32_t kind;
            int length;
            token = run_read(token, &kind, &length);
            const uint8_t* cover = token;
            int start = column, end = column + length;
            column = end;
            if (kind == ER_VEC_RUN_COVER)
                token += length;
            if (start < clip_x0)
            {
                cover += clip_x0 - start;
                start = clip_x0;
            }
            if (end > clip_x1)
                end = clip_x1;
            const bool fills = kind == ER_VEC_RUN_FULL && opaque && end - start >= VEC_ROW_FILL_MIN;
            if ((kind == ER_VEC_RUN_GAP || fills || end <= start) && staged_count > 0)
            {
                flush_row(stretch_start, staged_count, row_y, 0);
                staged_count = 0;
            }
            if (kind == ER_VEC_RUN_GAP || end <= start)
                continue;
            if (fills)
            {
                er_blit_fill(color, start + s_paint_move_x, row_y + s_paint_move_y, end - start, 1);
                continue;
            }
            for (int pixel = start; pixel < end; pixel++)
            {
                if (staged_count == ERUI_MAX_VECTOR_ROW)
                {
                    flush_row(stretch_start, staged_count, row_y, 0);
                    staged_count = 0;
                }
                if (staged_count == 0)
                    stretch_start = pixel;
                s_row[staged_count++] =
                    kind == ER_VEC_RUN_FULL ? solid : er_px_scale_premul(solid, (uint32_t)cover[pixel - start]);
            }
        }
        if (staged_count > 0)
            flush_row(stretch_start, staged_count, row_y, 0);
    }
}
#endif /* ERUI_VECTOR_ANALYTIC_ARC */
#endif /* VEC_RUNS */

uint32_t er_vector_run_pass_count(void)
{
#if VEC_RUNS
    return s_run_passes;
#else
    return 0U;
#endif
}

void er_vector_run_pass_count_reset(void)
{
#if VEC_RUNS
    s_run_passes = 0U;
#endif
}

#if ERUI_VECTOR_CACHE_NODES > 0
/**
 * @brief Paints a cache entry: replays each recorded pass whose ink bounds reach the clip.
 *
 * Colors, gradients and fill rules come from the CURRENT paint table, not the recording — the store
 * invalidates the entry on any tape/paint change, so they are the same ones the recording saw; reading
 * them fresh just avoids duplicating paint state into the entry.
 *
 * A transformed entry holds layout-space edges at the origin it was recorded at: each pass is shifted to
 * the current origin and mapped through the matrix into s_edges, then rasterized from there.
 *
 * An untransformed entry holds screen-space edges. When the node has moved since, the edges are rasterized
 * where they were recorded, against the clip moved back there, and each row is painted moved to the node.
 * Its first replay also rasterizes every pass whole into coverage runs, which later replays paint from in
 * place of rasterizing again.
 *
 * @return false, having painted nothing, when the entry holds an analytic arc the current matrix cannot
 *         draw as one; the caller renders the tape instead.
 */
static bool replay_cache(ERVecCache* entry,
                         const ERVectorPaint* paints,
                         int paint_count,
                         const ERVectorGradient* gradients,
                         int gradient_count,
                         int origin_x,
                         int origin_y,
                         int clip_x0,
                         int clip_y0,
                         int clip_x1,
                         int clip_y1)
{
#if !ERUI_GRADIENT
    (void)gradients;
    (void)gradient_count;
#endif
    const bool transformed = s_transform != 0;
    /* A transformed entry replays at any origin, so its geometry is shifted from the one it was built at. */
    const float shift_x = transformed ? (float)(origin_x - entry->origin_x) : 0.0f;
    const float shift_y = transformed ? (float)(origin_y - entry->origin_y) : 0.0f;
    /* An untransformed entry is painted moved instead, by whole pixels. */
    const int move_x = transformed ? 0 : origin_x - entry->origin_x;
    const int move_y = transformed ? 0 : origin_y - entry->origin_y;
    const int raster_x0 = clip_x0 - move_x, raster_y0 = clip_y0 - move_y;
    const int raster_x1 = clip_x1 - move_x, raster_y1 = clip_y1 - move_y;
#if ERUI_VECTOR_ANALYTIC_ARC
    if (transformed)
    {
        for (int pass_index = 0; pass_index < entry->pass_count; pass_index++)
        {
            const ERVecPass* pass = &entry->passes[pass_index];
            if (pass->kind != ER_VEC_PASS_ARC || (int)pass->paint >= paint_count)
                continue;
            VecArcRun arc = {0};
            arc.center_x = pass->arc_center_x + shift_x;
            arc.center_y = pass->arc_center_y + shift_y;
            arc.radius = pass->arc_radius;
            if (!arc_run_to_screen(&arc, &paints[pass->paint]))
                return false;
        }
    }
#endif
#if VEC_RUNS
    if (!transformed && !entry->runs_tried)
        runs_build(entry, paints, paint_count);
#endif
    /* One pixel of slack around the stored bounds: coverage rounds outward to pixel cells. The
     * layout-space clip of a transformed node already has it. */
    const VecClip build_clip = clip_in_build_space(raster_x0, raster_y0, raster_x1, raster_y1);
    const float slack = transformed ? 0.0f : 1.0f;
    const float reach_x0 = build_clip.x0 - slack, reach_y0 = build_clip.y0 - slack;
    const float reach_x1 = build_clip.x1 + slack, reach_y1 = build_clip.y1 + slack;
    for (int pass_index = 0; pass_index < entry->pass_count; pass_index++)
    {
        const ERVecPass* pass = &entry->passes[pass_index];
        if (pass->bounds_x1 + shift_x <= reach_x0 || pass->bounds_x0 + shift_x >= reach_x1
            || pass->bounds_y1 + shift_y <= reach_y0 || pass->bounds_y0 + shift_y >= reach_y1)
            continue; /* this pass cannot touch the clip — the cached form of shape_clipped_out */
        if ((int)pass->paint >= paint_count)
            continue; /* unreachable while invalidation is sound; never index past the table */
        const ERVectorPaint* paint = &paints[pass->paint];
        if (pass->kind == ER_VEC_PASS_ARC)
        {
#if ERUI_VECTOR_ANALYTIC_ARC
#if VEC_RUNS
            if (!transformed && (pass->runs[0].built || pass->runs[1].built))
            {
                s_paint_move_x = move_x;
                s_paint_move_y = move_y;
                if (pass->runs[0].built)
                    runs_replay_arc(
                        entry, &pass->runs[0], paint->fill, pass->arc_full, raster_x0, raster_y0, raster_x1, raster_y1);
                if (pass->runs[1].built)
                    runs_replay_arc(entry,
                                    &pass->runs[1],
                                    paint->stroke,
                                    pass->arc_full,
                                    raster_x0,
                                    raster_y0,
                                    raster_x1,
                                    raster_y1);
                s_paint_move_x = 0;
                s_paint_move_y = 0;
                s_analytic_arcs++;
                s_run_passes++;
                continue;
            }
#endif
            VecArcRun arc;
            arc.center_x = pass->arc_center_x + shift_x + (float)move_x;
            arc.center_y = pass->arc_center_y + shift_y + (float)move_y;
            arc.radius = pass->arc_radius;
            arc.start_deg = pass->arc_start_deg;
            arc.sweep_deg = pass->arc_sweep_deg;
            arc.full = pass->arc_full;
            arc.end = 0; /* tape position; meaningless on replay */
            float stroke_scale = 1.0f;
            if (transformed && arc_run_to_screen(&arc, paint))
                stroke_scale = arc.radius / pass->arc_radius;
            arc_run_draw(&arc, paint, stroke_scale, clip_x0, clip_y0, clip_x1, clip_y1);
            s_analytic_arcs++;
#endif
            continue;
        }
        const ERVectorGradient* gradient = NULL;
#if ERUI_GRADIENT
        ERVectorGradient resolved;
        gradient = resolve_grad((pass->kind == ER_VEC_PASS_FILL) ? paint->fill_gradient : paint->stroke_gradient,
                                gradients,
                                gradient_count,
                                origin_x - move_x,
                                origin_y - move_y,
                                &resolved);
#endif
        const ERVecEdge* edges = entry->edges + pass->start;
        int edge_count = pass->count;
        if (transformed)
        {
            s_edge_count = 0;
            s_edge_truncated = false;
            s_edge_y_top = (float)raster_y0;
            s_edge_y_bottom = (float)raster_y1;
            for (int edge_index = 0; edge_index < pass->count; edge_index++)
            {
                const ERVecEdge* edge = &edges[edge_index];
                const float x0 = edge->x0 + shift_x, y0 = edge->y0 + shift_y;
                const float x1 = edge->x1 + shift_x, y1 = edge->y1 + shift_y;
                if (edge->direction > 0)
                    edge_add(x0, y0, x1, y1);
                else
                    edge_add(x1, y1, x0, y0);
            }
            edges = s_edges;
            edge_count = s_edge_count;
        }
        s_paint_move_x = move_x;
        s_paint_move_y = move_y;
#if VEC_RUNS
        if (!transformed && pass->runs[0].built)
        {
            runs_replay(entry,
                        &pass->runs[0],
                        pass->kind == ER_VEC_PASS_FILL ? paint->fill : paint->stroke,
                        gradient,
                        raster_x0,
                        raster_y0,
                        raster_x1,
                        raster_y1);
            s_run_passes++;
        }
        else
#endif
            if (pass->kind == ER_VEC_PASS_FILL)
            rasterize(edges,
                      edge_count,
                      paint->fill,
                      gradient,
                      paint->fill_rule == ER_VECTOR_FILL_EVENODD,
                      raster_x0,
                      raster_y0,
                      raster_x1,
                      raster_y1);
        else
            rasterize(edges, edge_count, paint->stroke, gradient, 0, raster_x0, raster_y0, raster_x1, raster_y1);
        s_paint_move_x = 0;
        s_paint_move_y = 0;
    }
    return true;
}
#endif /* ERUI_VECTOR_CACHE_NODES > 0 */

void er_vector_dash_offset(float offset)
{
    s_node_dash_offset = offset;
}

#if ERUI_VECTOR_CACHE_NODES > 0
/**
 * @brief Whether a tape draws something a cached edge list cannot: a dashed shape that follows the node's dash
 *        offset, an image or a repeated tile.
 */
static bool tape_skips_cache(const float* ops, int op_count)
{
    static const uint8_t argument_counts[] = {1, 2, 2, 4, 6, 6, 0, 2, 2, 2, 8, 10};
    int op_index = 0;
    while (op_index < op_count)
    {
        const float opcode = ops[op_index];
        if (!(opcode >= ER_VECTOR_OP_SHAPE && opcode <= ER_VECTOR_OP_REPEAT))
            return false;
        if (opcode == ER_VECTOR_OP_IMAGE || opcode == ER_VECTOR_OP_REPEAT
            || (opcode == ER_VECTOR_OP_DASH_OFFSET && op_index + VEC_DASH_ARGS < op_count && ops[op_index + 2] != 0.0f))
            return true;
        op_index += 1 + argument_counts[(int)opcode];
    }
    return false;
}
#endif

/** @brief How much finer than a layout pixel a transform needs curves flattened: 1, 2, 4 or 8. */
static int transform_detail(const ERVectorTransform* transform)
{
    const float scale_x = sqrtf(transform->a * transform->a + transform->b * transform->b);
    const float scale_y = sqrtf(transform->c * transform->c + transform->d * transform->d);
    const float scale = scale_x > scale_y ? scale_x : scale_y;
    int detail = 1;
    while (detail < VEC_DETAIL_MAX && scale > (float)detail * VEC_DETAIL_STEP)
        detail *= 2;
    return detail;
}

bool er_vector_prepare_slot(int slot, int origin_x, int origin_y)
{
#if ERUI_VECTOR_CACHE_NODES > 0
    int op_count = 0, paint_count = 0, gradient_count = 0;
    const float* ops = er_vector_slot_ops(slot, &op_count);
    const ERVectorPaint* paints = er_vector_slot_paints(slot, &paint_count);
    const ERVectorGradient* gradients = er_vector_slot_grads(slot, &gradient_count);
    if (!ops || op_count <= 0)
        return false;
    ERVecCache* entry = er_vector_cache_peek(slot);
    if (entry)
    {
#if VEC_RUNS
        if (!entry->runs_tried)
        {
            (void)runs_build_some(entry, paints, paint_count, VEC_PREPARE_PIXELS);
            return true;
        }
#endif
        return false;
    }
    if (tape_skips_cache(ops, op_count))
        return false;
    s_recording = er_vector_cache_begin_ahead(slot, origin_x, origin_y);
    if (!s_recording)
        return false;
    s_recording_failed = false;
    s_node_dash_offset = 0.0f;
    /* An empty clip: the recording takes the whole geometry, and no pixel is drawn. */
    render_tape(ops, op_count, paints, paint_count, gradients, gradient_count, origin_x, origin_y, 0, 0, 0, 0);
    er_vector_cache_finish(s_recording, !s_recording_failed);
    s_recording = 0;
    return true;
#else
    (void)slot;
    (void)origin_x;
    (void)origin_y;
    return false;
#endif
}

void er_vector_render_slot(int slot,
                           int origin_x,
                           int origin_y,
                           const ERVectorTransform* transform,
                           int clip_x0,
                           int clip_y0,
                           int clip_x1,
                           int clip_y1)
{
    int op_count = 0, paint_count = 0, gradient_count = 0;
    const float* ops = er_vector_slot_ops(slot, &op_count);
    const ERVectorPaint* paints = er_vector_slot_paints(slot, &paint_count);
    const ERVectorGradient* gradients = er_vector_slot_grads(slot, &gradient_count);
    if (!ops || op_count <= 0 || clip_x1 <= clip_x0 || clip_y1 <= clip_y0)
    {
        s_node_dash_offset = 0.0f;
        return;
    }
    /* Cache key: 0 for screen-space edges, the flattening detail for a transformed node's layout-space ones. */
    int detail = 0;
    if (transform)
    {
        detail = transform_detail(transform);
        s_transform = transform;
        s_detail = (float)detail;
        box_corners_update();
    }
#if ERUI_VECTOR_CACHE_NODES > 0
    /* A drawing whose dashes move with the node's offset, or that has an image, is rebuilt each time. */
    const bool follows_offset = tape_skips_cache(ops, op_count);
    /* A hit builds the entry's coverage runs on its first replay. */
    ERVecCache* hit = follows_offset ? 0 : (ERVecCache*)er_vector_cache_lookup(slot, detail);
    const bool replayed = hit
                          && replay_cache(hit,
                                          paints,
                                          paint_count,
                                          gradients,
                                          gradient_count,
                                          origin_x,
                                          origin_y,
                                          clip_x0,
                                          clip_y0,
                                          clip_x1,
                                          clip_y1);
    if (!replayed)
    {
        /* Miss. Maybe record this render — begin() only grants an entry for a tape that stayed unchanged
         * since the previous render (two-touch), so an animated node never pays the record-mode build. A node
         * that only moved between the two still records. */
        s_recording = (hit || follows_offset) ? 0 : er_vector_cache_begin(slot, origin_x, origin_y, detail);
        s_recording_failed = false;
        render_tape(ops,
                    op_count,
                    paints,
                    paint_count,
                    gradients,
                    gradient_count,
                    origin_x,
                    origin_y,
                    clip_x0,
                    clip_y0,
                    clip_x1,
                    clip_y1);
        if (s_recording)
        {
            er_vector_cache_finish(s_recording, !s_recording_failed);
            s_recording = 0;
        }
    }
#else
    (void)detail;
    render_tape(ops,
                op_count,
                paints,
                paint_count,
                gradients,
                gradient_count,
                origin_x,
                origin_y,
                clip_x0,
                clip_y0,
                clip_x1,
                clip_y1);
#endif
    s_transform = 0;
    s_detail = 1.0f;
    s_node_dash_offset = 0.0f;
}
