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

/*----------------------------------------------------------------------------------------------------------------------
 - Analytic annular-sector rasterizer (the Arc widget's core).
 *
 * A stroked arc through the generic vector path (ER_VECTOR_OP_ARC) is flattened to a polyline, offset into a stroke
 * outline and scan-converted with sub-scanline coverage — a cost paid again on every frame of a moving dial.
 * An arc is simple enough to evaluate in closed form instead:
 *
 *   - the RING is two circles: per row, four half-chords (each radius ± half a pixel) split the row into
 *     "hole / inner fringe / solid / outer fringe / outside", and only the fringe pixels need a distance —
 *     the rounded-rect fill's row-span idea (rrect.c) applied to a full circle;
 *   - the SWEEP is two half-planes through the centre (an intersection below 180°, a union above), so the
 *     per-pixel wedge test is two cross products whose magnitudes ARE the anti-aliasing distances;
 *   - round CAPS are two discs, segment GAPS are more wedges, a CONIC paint is the pixel's angle indexed
 *     into a colour LUT, a RADIAL paint its distance across the thickness.
 *
 * Along a row each half-plane's coverage is linear in x, so the stretch the sweep leaves empty and the stretch
 * it covers in full are worked out once per row: only the pixels next to a boundary ray, a fringe or a cap
 * are computed one by one, and a long opaque stretch goes to the backend as a fill.
 *
 * The half-chords of each radius are cached across nodes and frames (keyed by radius + row phase), so a dial
 * that animates only its value re-derives nothing per row but a table lookup.
 ---------------------------------------------------------------------------------------------------------------------*/

/*----------------------------------------------------------------------------------------------------------------------
 - Includes
 ---------------------------------------------------------------------------------------------------------------------*/

#include "arc.h"
#include "gradient.h"          /* er_gradient_eval_stops / er_gradient_premul (always compiled) */
#include "renderer_internal.h" /* er_blit_blend, er_render_worker_id */
#include <math.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Macros
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Pixels per blended chunk: bounds the per-worker row scratch to 1 KB regardless of arc size. */
#define ARC_ROW_CHUNK 256

/** @brief A fully covered run of an opaque sector at least this long goes out as one fill. */
#define ARC_ROW_FILL_MIN 32

/** @brief Colour-ramp entries for a gradient-painted sector (built once per sector call). */
#define ARC_GRADIENT_RAMP_SIZE 128

/** @brief Hard cap on segment count (each gap costs two cross products per pixel). */
#define ARC_MAX_SEGMENTS 32

/** @brief A full turn, half a turn and a quarter turn, in degrees. */
#define ARC_FULL_TURN_DEG 360.0f
#define ARC_HALF_TURN_DEG 180.0f
#define ARC_QUADRANT_DEG 90.0f

/** @brief Past this many degrees the bbox counts every quadrant, since a float stops resolving them. */
#define ARC_BBOX_ANGLE_LIMIT 1e6f

/** @brief 1.0 in the span cache's 8.8 fixed-point half-chords. */
#define ARC_SPAN_FIXED_ONE 256.0f

/** @brief Row fractions closer than this share a span-cache entry. */
#define ARC_SPAN_FRACTION_TOLERANCE (1.0f / 512.0f)

/** @brief A gradient paint needs at least this many stops. */
#define ARC_GRADIENT_MIN_STOPS 2U

/** @brief Radii with a half-chord per row: outer and inner, each plus and minus half a pixel. */
#define ARC_FRINGE_RADII 4

/** @brief How far past the centre, in pixels, a pixel must be to count as across it from the sweep's middle. */
#define ARC_ACROSS_CENTER 1.0f

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief One cached circle: the half-chord of every row, 8.8 fixed point, indexed by floor(|row offset|).
 *
 * Rows of one sector all share the same fractional offset from the centre (the centre of a layout box is
 * an integer or a half), so the key is (radius, that fraction). A circle drawn at a different row phase
 * simply occupies a second entry.
 */
typedef struct
{
    float radius;       /**< Radius this entry was built for; 0 = empty. */
    float fraction;     /**< Fractional part of |row offset| for every row served. */
    uint32_t stamp;     /**< Last-use tick for LRU replacement. */
    uint16_t row_count; /**< Valid entries in half_chords[] (rows 0..row_count-1 intersect the circle). */
    uint16_t half_chords[ERUI_MAX_ARC_RADIUS + 2];
} ArcSpanEntry;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static ArcSpanEntry s_span_cache[ERUI_ARC_SPAN_CACHE];
static uint32_t s_span_tick = 0U;
static uint32_t s_span_misses = 0U;

/** @brief Premultiplied row chunk, one per render worker (the blend source). */
static uint32_t s_row[ERUI_RENDER_WORKERS][ARC_ROW_CHUNK];

/** @brief Gradient colour ramp, one per render worker, rebuilt per gradient-painted sector. */
static uint32_t s_ramp[ERUI_RENDER_WORKERS][ARC_GRADIENT_RAMP_SIZE];

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Clamps a coverage to [0, 1]. */
static inline float clamp01(float value)
{
    return value < 0.0f ? 0.0f : (value > 1.0f ? 1.0f : value);
}

/** @brief Exact half-chord (no cache). */
static inline float half_chord_exact(float radius, float row_offset)
{
    const float chord_squared = radius * radius - row_offset * row_offset;
    return (chord_squared <= 0.0f) ? -1.0f : sqrtf(chord_squared);
}

/** @brief Finds or builds the span-cache entry for (radius, fraction); NULL when the radius is too large to cache. */
static ArcSpanEntry* span_entry(float radius, float fraction)
{
    if (radius <= 0.0f || radius >= (float)ERUI_MAX_ARC_RADIUS)
        return NULL;
    s_span_tick++;
    ArcSpanEntry* victim = &s_span_cache[0];
    for (int entry_index = 0; entry_index < ERUI_ARC_SPAN_CACHE; entry_index++)
    {
        ArcSpanEntry* entry = &s_span_cache[entry_index];
        if (entry->radius == radius && fabsf(entry->fraction - fraction) < ARC_SPAN_FRACTION_TOLERANCE)
        {
            entry->stamp = s_span_tick;
            return entry;
        }
        if (entry->radius == 0.0f || entry->stamp < victim->stamp)
            victim = entry;
    }
    /* Miss: (re)build the least recently used entry. Rows 0.. while row + fraction < radius. */
    s_span_misses++;
    victim->radius = radius;
    victim->fraction = fraction;
    victim->stamp = s_span_tick;
    uint16_t row_count = 0U;
    while (row_count < (uint16_t)(ERUI_MAX_ARC_RADIUS + 2))
    {
        const float row_offset = (float)row_count + fraction;
        const float chord = half_chord_exact(radius, row_offset);
        if (chord < 0.0f)
            break;
        victim->half_chords[row_count] = (uint16_t)(chord * ARC_SPAN_FIXED_ONE + 0.5f);
        row_count++;
    }
    victim->row_count = row_count;
    return victim;
}

/** @brief Half-chord of radius @p radius at row offset @p row_offset via a prepared cache entry (or exact when NULL).
 */
static inline float half_chord(const ArcSpanEntry* entry, float radius, float row_offset)
{
    if (!entry)
        return half_chord_exact(radius, row_offset);
    const float abs_row_offset = fabsf(row_offset);
    const int row = (int)abs_row_offset;
    if (row >= (int)entry->row_count)
        return -1.0f;
    return (float)entry->half_chords[row] * (1.0f / ARC_SPAN_FIXED_ONE);
}

/** @brief The half-chords of one row, and what a pixel needs to be fully inside the ring on it. */
typedef struct
{
    float center_x;
    float outer_plus, outer_minus, inner_plus, inner_minus; /**< Half-chords; below zero where the row misses. */
    bool has_hole;                                          /**< The ring has an inner radius. */
} ArcRow;

/** @brief What a stretch of a row needs: nothing, a coverage per pixel, or the sector's full coverage. */
typedef enum
{
    ARC_RUN_DEAD = 0,
    ARC_RUN_PIXELS,
    ARC_RUN_RING, /**< A coverage per pixel from the ring alone: the sweep covers the stretch in full. */
    ARC_RUN_SOLID
} ArcRunKind;

/**
 * @brief Where on one row the sector covers nothing and where it covers every pixel in full, as columns.
 *
 * Both boundary rays are half-planes, and along a row a half-plane's coverage is linear in x, so the columns
 * it leaves empty and the columns it covers in full are each one stretch. The stretches are a pixel short at
 * both ends: the per-pixel loop takes the pixels next to a boundary, so what the row draws is unchanged.
 */
typedef struct
{
    bool whole;         /**< No ray cuts the row: every column takes the ring's own coverage. */
    bool unions;        /**< A sweep above half a turn: the union of the half-planes, not their intersection. */
    int outer0, outer1; /**< Outside [outer0, outer1): empty (intersection) or full (union). */
    int inner0, inner1; /**< Inside [inner0, inner1): full (intersection) or empty (union). */
    int solid0, solid1; /**< The ring covers [solid0, solid1) in full. */
    int guard_count;    /**< Round caps that reach this row: 0 to 2. */
    int guard0[2];      /**< Where each one's columns start: what the rays leave empty there is not empty. */
    int guard1[2];      /**< Where they end (exclusive). */
    bool solid_allowed; /**< One plain colour and no gaps: full coverage is that colour. */
} ArcRowRuns;

/** @brief A stretch of offsets from the centre, both ends included; low above high = empty. */
typedef struct
{
    float low, high;
} ArcStretch;

/** @brief Offsets no row reaches: stands for "no end on this side". */
#define ARC_FAR 1.0e7f

/** @brief A ray this close to level changes its coverage along a row by less than ARC_LEVEL_MARGIN. */
#define ARC_LEVEL_SLOPE 1.0e-6f
#define ARC_LEVEL_MARGIN 0.05f

/** @brief The analytic row stretches are used below this radius and centre, where a float resolves a pixel. */
#define ARC_RUNS_MAX_EXTENT 32768.0f

/** @brief Values a cast to int holds exactly; arc_floor() and arc_ceil() leave anything larger to the library. */
#define ARC_INT_EXACT 1.0e9f

/**
 * @brief floorf() as an int, without the library call: on a chip with no rounding instruction that call
 *        costs more than the rest of a row's arithmetic. Same result for every value.
 */
static inline int arc_floor(float value)
{
    if (!(value > -ARC_INT_EXACT && value < ARC_INT_EXACT))
        return (int)floorf(value);
    const int truncated = (int)value;
    return ((float)truncated > value) ? truncated - 1 : truncated;
}

/** @brief ceilf() as an int; see arc_floor(). */
static inline int arc_ceil(float value)
{
    if (!(value > -ARC_INT_EXACT && value < ARC_INT_EXACT))
        return (int)ceilf(value);
    const int truncated = (int)value;
    return ((float)truncated < value) ? truncated + 1 : truncated;
}

static inline float clamp_far(float value)
{
    return value < -ARC_FAR ? -ARC_FAR : (value > ARC_FAR ? ARC_FAR : value);
}

/**
 * @brief Where a half-plane's coverage, base + slope * offset, reaches @p level along a row.
 *
 * @param[in] slope_inverse  1 / slope; not read when the slope is level with the row.
 * @param[in] level  0 for "covers anything", 1 for "covers in full".
 */
static inline ArcStretch half_plane_stretch(float base, float slope, float slope_inverse, float level)
{
    if (fabsf(slope) < ARC_LEVEL_SLOPE)
    {
        /* Level with the row: all of it or none, decided with room for what the slope still adds. */
        const bool reached = (level > 0.0f) ? (base >= level + ARC_LEVEL_MARGIN) : (base > -ARC_LEVEL_MARGIN);
        return reached ? (ArcStretch){-ARC_FAR, ARC_FAR} : (ArcStretch){ARC_FAR, -ARC_FAR};
    }
    /* By the slope's inverse, worked out once for the sector: a division per row is the dearer. What it
     * moves a crossing by is far inside the pixel the stretches keep clear at each end. */
    const float crossing = clamp_far((level - base) * slope_inverse);
    return (slope > 0.0f) ? (ArcStretch){crossing, ARC_FAR} : (ArcStretch){-ARC_FAR, crossing};
}

/** @brief The offsets a stretch that runs off one side (or is all or nothing) leaves out. */
static inline ArcStretch stretch_complement(ArcStretch stretch)
{
    if (stretch.low > stretch.high)
        return (ArcStretch){-ARC_FAR, ARC_FAR};
    if (stretch.low <= -ARC_FAR && stretch.high >= ARC_FAR)
        return (ArcStretch){ARC_FAR, -ARC_FAR};
    if (stretch.low <= -ARC_FAR)
        return (ArcStretch){stretch.high, ARC_FAR};
    return (ArcStretch){-ARC_FAR, stretch.low};
}

static inline ArcStretch stretch_intersect(ArcStretch first, ArcStretch second)
{
    return (ArcStretch){first.low > second.low ? first.low : second.low,
                        first.high < second.high ? first.high : second.high};
}

/** @brief The kind of the stretch that starts at column @p x, and in @p end where it stops (at most @p limit). */
static inline ArcRunKind row_run(const ArcRowRuns* runs, int x, int limit, int* end)
{
    int stop = limit;
#define ARC_CUT(boundary)                                                                                              \
    do                                                                                                                 \
    {                                                                                                                  \
        if ((boundary) > x && (boundary) < stop)                                                                       \
            stop = (boundary);                                                                                         \
    } while (0)
    ArcRunKind kind = ARC_RUN_SOLID;
    if (!runs->whole)
    {
        ARC_CUT(runs->outer0);
        ARC_CUT(runs->outer1);
        ARC_CUT(runs->inner0);
        ARC_CUT(runs->inner1);
        const bool outside = x < runs->outer0 || x >= runs->outer1;
        const bool inside = x >= runs->inner0 && x < runs->inner1;
        if (runs->unions)
            kind = inside ? ARC_RUN_DEAD : (outside ? ARC_RUN_SOLID : ARC_RUN_PIXELS);
        else
            kind = outside ? ARC_RUN_DEAD : (inside ? ARC_RUN_SOLID : ARC_RUN_PIXELS);
    }
    if (kind == ARC_RUN_DEAD)
    {
        /* A round cap paints past its ray, so its own columns are worked out; the rest of the row stays empty. */
        for (int guard_index = 0; guard_index < runs->guard_count; guard_index++)
        {
            ARC_CUT(runs->guard0[guard_index]);
            ARC_CUT(runs->guard1[guard_index]);
            if (x >= runs->guard0[guard_index] && x < runs->guard1[guard_index])
                kind = ARC_RUN_PIXELS;
        }
    }
    if (kind == ARC_RUN_SOLID)
    {
        /* Here the rays cover the stretch in full, so a pixel that still needs working out needs only the
         * ring's edges. Not on a row no ray was worked out for, nor one a round cap reaches: a cap's
         * coverage is taken against the sweep's. */
        const ArcRunKind worked = (runs->whole || runs->guard_count > 0) ? ARC_RUN_PIXELS : ARC_RUN_RING;
        if (!runs->solid_allowed)
        {
            kind = worked;
        }
        else
        {
            ARC_CUT(runs->solid0);
            ARC_CUT(runs->solid1);
            if (x < runs->solid0 || x >= runs->solid1)
                kind = worked;
        }
    }
#undef ARC_CUT
    *end = stop;
    return kind;
}

/** @brief What a sector's pixels are computed from: everything that is the same on every row. */
typedef struct
{
    float center_x, center_y;
    float outer_radius, inner_radius, thickness;
    bool full_circle, wedge_intersects;
    float start_cos, start_sin, end_cos, end_sin;
    float mid_cos, mid_sin; /**< Unit vector down the middle of the sweep. */
    bool has_caps;
    float cap_radius, cap_reach, start_cap_x, start_cap_y, end_cap_x, end_cap_y;
    int gap_count;
    const float *gap_start_cos, *gap_start_sin, *gap_end_cos, *gap_end_sin;
    bool conic, radial;
    float gradient_start, gradient_span;
    const uint32_t* ramp;
    uint32_t solid;
} ArcShape;

/** @brief One pixel of a sector, premultiplied; 0 where the sector does not reach. */
static inline uint32_t
sector_pixel(const ArcShape* shape, const ArcRow* arc_row, float row_offset, int x, int y, bool sweep_full)
{
    const float column_offset = (float)x + 0.5f - shape->center_x;
    const float abs_column_offset = fabsf(column_offset);
    if (abs_column_offset > arc_row->outer_plus || abs_column_offset < arc_row->inner_minus)
        return 0U;

    /* Ring coverage: exact distance only on the two fringes. */
    float distance = -1.0f;
    float coverage = 1.0f;
    if (abs_column_offset >= arc_row->outer_minus)
    {
        distance = sqrtf(column_offset * column_offset + row_offset * row_offset);
        coverage = clamp01(shape->outer_radius + 0.5f - distance);
    }
    if (shape->inner_radius > 0.0f && abs_column_offset <= arc_row->inner_plus)
    {
        if (distance < 0.0f)
            distance = sqrtf(column_offset * column_offset + row_offset * row_offset);
        coverage *= clamp01(distance - shape->inner_radius + 0.5f);
    }
    if (coverage <= 0.0f)
        return 0U;

    /* Sweep: two half-planes through the centre; the cross products are signed distances. */
    if (!shape->full_circle && !sweep_full)
    {
        const float start_side = clamp01(0.5f + (shape->start_cos * row_offset - shape->start_sin * column_offset));
        const float end_side = clamp01(0.5f + (shape->end_sin * column_offset - shape->end_cos * row_offset));
        float wedge_coverage = shape->wedge_intersects ? (start_side < end_side ? start_side : end_side)
                                                       : (start_side > end_side ? start_side : end_side);
        /* The two rays are lines through the centre, and where they nearly coincide a pixel across the
         * centre from a thin sweep sits within the fringe of both: it would take a faint share of the
         * sweep, and one across from a thin gap would lose a share. Which side of the centre a pixel is
         * on settles both. */
        const float along = shape->mid_cos * column_offset + shape->mid_sin * row_offset;
        if (shape->wedge_intersects ? along < -ARC_ACROSS_CENTER : along > ARC_ACROSS_CENTER)
            wedge_coverage = shape->wedge_intersects ? 0.0f : 1.0f;
        float sweep_coverage = coverage * wedge_coverage;
        if (shape->has_caps)
        {
            const float pixel_x = (float)x + 0.5f, pixel_y = (float)y + 0.5f;
            if (fabsf(pixel_x - shape->start_cap_x) <= shape->cap_reach
                && fabsf(pixel_y - shape->start_cap_y) <= shape->cap_reach)
            {
                const float cap_distance = sqrtf((pixel_x - shape->start_cap_x) * (pixel_x - shape->start_cap_x)
                                                 + (pixel_y - shape->start_cap_y) * (pixel_y - shape->start_cap_y));
                const float cap_coverage = clamp01(shape->cap_radius + 0.5f - cap_distance);
                if (cap_coverage > sweep_coverage)
                    sweep_coverage = cap_coverage;
            }
            if (fabsf(pixel_x - shape->end_cap_x) <= shape->cap_reach
                && fabsf(pixel_y - shape->end_cap_y) <= shape->cap_reach)
            {
                const float cap_distance = sqrtf((pixel_x - shape->end_cap_x) * (pixel_x - shape->end_cap_x)
                                                 + (pixel_y - shape->end_cap_y) * (pixel_y - shape->end_cap_y));
                const float cap_coverage = clamp01(shape->cap_radius + 0.5f - cap_distance);
                if (cap_coverage > sweep_coverage)
                    sweep_coverage = cap_coverage;
            }
        }
        coverage = sweep_coverage;
        if (coverage <= 0.0f)
            return 0U;
    }

    /* Segment gaps (each a thin wedge, always < 180°: intersection of its two half-planes). */
    for (int gap_index = 0; gap_index < shape->gap_count; gap_index++)
    {
        const float start_side = clamp01(
            0.5f + (shape->gap_start_cos[gap_index] * row_offset - shape->gap_start_sin[gap_index] * column_offset));
        const float end_side = clamp01(
            0.5f + (shape->gap_end_sin[gap_index] * column_offset - shape->gap_end_cos[gap_index] * row_offset));
        const float gap_coverage = start_side < end_side ? start_side : end_side;
        /* A gap is a thin sweep too: across the centre from it nothing is cut. The two rays' directions
         * add up to twice the gap's middle, near enough. */
        const float along = (shape->gap_start_cos[gap_index] + shape->gap_end_cos[gap_index]) * column_offset
                            + (shape->gap_start_sin[gap_index] + shape->gap_end_sin[gap_index]) * row_offset;
        if (gap_coverage > 0.0f && along >= -2.0f * ARC_ACROSS_CENTER)
            coverage *= (1.0f - gap_coverage);
    }
    if (coverage <= 0.0f)
        return 0U;

    /* Paint. */
    uint32_t premultiplied;
    if (shape->conic)
    {
        float angle = er_fast_atan2(row_offset, column_offset) * ER_RAD2DEG - shape->gradient_start;
        angle -= ARC_FULL_TURN_DEG * floorf(angle / ARC_FULL_TURN_DEG); /* [0, 360) past the ramp's start */
        /* Outside the ramp (a round cap, the AA fringe of a boundary ray): pin to the nearer
         * end instead of wrapping the last stop's colour onto the first cap. */
        if (angle > shape->gradient_span)
            angle = ((angle - shape->gradient_span) < (ARC_FULL_TURN_DEG - angle)) ? shape->gradient_span : 0.0f;
        int ramp_index = (int)((angle / shape->gradient_span) * (float)ARC_GRADIENT_RAMP_SIZE);
        if (ramp_index < 0)
            ramp_index = 0;
        else if (ramp_index >= ARC_GRADIENT_RAMP_SIZE)
            ramp_index = ARC_GRADIENT_RAMP_SIZE - 1;
        premultiplied = shape->ramp[ramp_index];
    }
    else if (shape->radial)
    {
        if (distance < 0.0f)
            distance = sqrtf(column_offset * column_offset + row_offset * row_offset);
        int ramp_index = (int)(((distance - shape->inner_radius) / shape->thickness) * (float)ARC_GRADIENT_RAMP_SIZE);
        if (ramp_index < 0)
            ramp_index = 0;
        else if (ramp_index >= ARC_GRADIENT_RAMP_SIZE)
            ramp_index = ARC_GRADIENT_RAMP_SIZE - 1;
        premultiplied = shape->ramp[ramp_index];
    }
    else
    {
        premultiplied = shape->solid;
    }
    const uint32_t scaled = er_px_scale_premul(premultiplied, (uint32_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f));
    return scaled;
}

/** @brief Sends a stretch of computed pixels to the sink or the backend. */
static inline void emit_pixels(ERArcRowSink sink, int y, int x, const uint32_t* pixels, int count)
{
    if (sink)
        sink(y, x, pixels, count);
    else
        er_blit_blend(pixels, (int)(sizeof(uint32_t) * (size_t)count), ER_ALPHA_OPAQUE, x, y, count, 1);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

float er_arc_half_chord(float radius, float row_offset)
{
    const float abs_row_offset = fabsf(row_offset);
    const float fraction = abs_row_offset - floorf(abs_row_offset);
    return half_chord(span_entry(radius, fraction), radius, row_offset);
}

void er_arc_span_cache_reset(void)
{
    memset(s_span_cache, 0, sizeof(s_span_cache));
    s_span_tick = 0U;
    s_span_misses = 0U;
}

uint32_t er_arc_span_cache_misses(void)
{
    return s_span_misses;
}

void er_arc_sector_bbox(float center_x,
                        float center_y,
                        float inner_radius,
                        float outer_radius,
                        float start_deg,
                        float end_deg,
                        float padding,
                        float* x0,
                        float* y0,
                        float* x1,
                        float* y1)
{
    if (end_deg < start_deg)
    {
        const float swap = start_deg;
        start_deg = end_deg;
        end_deg = swap;
    }
    if (inner_radius < 0.0f)
        inner_radius = 0.0f;
#define ADD(new_x, new_y)                                                                                              \
    do                                                                                                                 \
    {                                                                                                                  \
        const float point_x = (new_x), point_y = (new_y);                                                              \
        if (point_x < *x0)                                                                                             \
            *x0 = point_x;                                                                                             \
        if (point_y < *y0)                                                                                             \
            *y0 = point_y;                                                                                             \
        if (point_x > *x1)                                                                                             \
            *x1 = point_x;                                                                                             \
        if (point_y > *y1)                                                                                             \
            *y1 = point_y;                                                                                             \
    } while (0)
    const float start_cos = cosf(start_deg * ER_DEG2RAD), start_sin = sinf(start_deg * ER_DEG2RAD);
    const float end_cos = cosf(end_deg * ER_DEG2RAD), end_sin = sinf(end_deg * ER_DEG2RAD);
    ADD(center_x + inner_radius * start_cos, center_y + inner_radius * start_sin);
    ADD(center_x + outer_radius * start_cos, center_y + outer_radius * start_sin);
    ADD(center_x + inner_radius * end_cos, center_y + inner_radius * end_sin);
    ADD(center_x + outer_radius * end_cos, center_y + outer_radius * end_sin);
    /* Axis extremes inside the sweep: the outer circle reaches its bbox edge there. The quadrants are counted in
     * a float, which stops changing past 2^24, so an angle that far out (a <Dial> prop is app math), a NaN or
     * infinite one, or a sweep past a turn takes all four. */
    if (end_deg - start_deg <= ARC_FULL_TURN_DEG && fabsf(start_deg) < ARC_BBOX_ANGLE_LIMIT)
    {
        const float first_quadrant = ceilf(start_deg / ARC_QUADRANT_DEG);
        for (float quadrant = first_quadrant; quadrant * ARC_QUADRANT_DEG <= end_deg; quadrant += 1.0f)
        {
            const float angle = quadrant * ARC_QUADRANT_DEG * ER_DEG2RAD;
            ADD(center_x + outer_radius * cosf(angle), center_y + outer_radius * sinf(angle));
        }
    }
    else
    {
        ADD(center_x + outer_radius, center_y);
        ADD(center_x - outer_radius, center_y);
        ADD(center_x, center_y + outer_radius);
        ADD(center_x, center_y - outer_radius);
    }
#undef ADD
    *x0 -= padding;
    *y0 -= padding;
    *x1 += padding;
    *y1 += padding;
}

/** @brief Rasterizes one sector, to the backend or, with @p sink, as rows of coverage. */
static void rasterize_sector(const ERArcSector* sector, ERArcRowSink sink)
{
    if (!sector)
        return;
    const float outer_radius = sector->outer_radius;
    float inner_radius = sector->inner_radius;
    if (inner_radius < 0.0f)
        inner_radius = 0.0f;
    /* NaN or infinite geometry (app math behind an <Svg> arc or a <Dial> prop) has nothing to draw, and would
     * reach the int casts below as NaN. */
    if (!(fabsf(sector->center_x) < INFINITY && fabsf(sector->center_y) < INFINITY && outer_radius < INFINITY
          && inner_radius == inner_radius && fabsf(sector->start_deg) < INFINITY && fabsf(sector->end_deg) < INFINITY))
        return;
    if (outer_radius <= 0.0f || inner_radius >= outer_radius)
        return;
    float sweep = sector->end_deg - sector->start_deg;
    if (sweep <= 0.0f)
        return;
    if (sweep > ARC_FULL_TURN_DEG)
        sweep = ARC_FULL_TURN_DEG;
    const bool full_circle = (sweep >= ARC_FULL_TURN_DEG);

    const int worker = er_render_worker_id();
    uint32_t* row = s_row[worker];
    uint32_t* ramp = s_ramp[worker];

    /* Paint. */
    const bool conic = (sector->gradient_type == ER_GRADIENT_CONIC && sector->gradient_stops
                        && sector->gradient_stop_count >= ARC_GRADIENT_MIN_STOPS);
    const bool radial = (sector->gradient_type == ER_GRADIENT_RADIAL && sector->gradient_stops
                         && sector->gradient_stop_count >= ARC_GRADIENT_MIN_STOPS);
    const uint32_t solid = er_gradient_premul(sector->color);
    if (!conic && !radial && (sector->color >> 24) == 0U)
        return;
    if (conic || radial)
        for (int ramp_index = 0; ramp_index < ARC_GRADIENT_RAMP_SIZE; ramp_index++)
            ramp[ramp_index] =
                er_gradient_premul(er_gradient_eval_stops(sector->gradient_stops,
                                                          (int)sector->gradient_stop_count,
                                                          ((float)ramp_index + 0.5f) / (float)ARC_GRADIENT_RAMP_SIZE));
    const float gradient_span = (sector->gradient_end_deg != sector->gradient_start_deg)
                                    ? (sector->gradient_end_deg - sector->gradient_start_deg)
                                    : ARC_FULL_TURN_DEG;
    const float gradient_start = sector->gradient_start_deg;
    const float thickness = outer_radius - inner_radius;

    /* Boundary rays. */
    const float start_rad = sector->start_deg * ER_DEG2RAD, end_rad = sector->end_deg * ER_DEG2RAD;
    const float start_cos = cosf(start_rad), start_sin = sinf(start_rad), end_cos = cosf(end_rad),
                end_sin = sinf(end_rad);
    const bool wedge_intersects = (sweep <= ARC_HALF_TURN_DEG);

    /* Round caps: discs of radius cap_radius centred on the mid-radius at each boundary ray. */
    const bool has_caps = (!full_circle && sector->cap == ER_ARC_CAP_ROUND && thickness > 0.0f);
    const float cap_radius = thickness * 0.5f;
    const float mid_radius = (outer_radius + inner_radius) * 0.5f;
    const float start_cap_x = sector->center_x + mid_radius * start_cos,
                start_cap_y = sector->center_y + mid_radius * start_sin;
    const float end_cap_x = sector->center_x + mid_radius * end_cos,
                end_cap_y = sector->center_y + mid_radius * end_sin;
    const float cap_reach = cap_radius + 1.0f;

    /* Segment gaps: precompute the two rays of every gap. */
    int gap_count = 0;
    float gap_start_cos[ARC_MAX_SEGMENTS], gap_start_sin[ARC_MAX_SEGMENTS], gap_end_cos[ARC_MAX_SEGMENTS],
        gap_end_sin[ARC_MAX_SEGMENTS];
    if (sector->segments > 1U && sector->gap_deg > 0.0f)
    {
        int segment_count = (int)sector->segments;
        if (segment_count > ARC_MAX_SEGMENTS)
            segment_count = ARC_MAX_SEGMENTS;
        const float span = sector->segment_end_deg - sector->segment_start_deg;
        const float segment_length = (span - (float)(segment_count - 1) * sector->gap_deg) / (float)segment_count;
        if (segment_length > 0.0f)
        {
            for (int segment_index = 1; segment_index < segment_count; segment_index++)
            {
                const float gap_start = sector->segment_start_deg
                                        + (float)segment_index * (segment_length + sector->gap_deg) - sector->gap_deg;
                const float gap_end = gap_start + sector->gap_deg;
                gap_start_cos[gap_count] = cosf(gap_start * ER_DEG2RAD);
                gap_start_sin[gap_count] = sinf(gap_start * ER_DEG2RAD);
                gap_end_cos[gap_count] = cosf(gap_end * ER_DEG2RAD);
                gap_end_sin[gap_count] = sinf(gap_end * ER_DEG2RAD);
                gap_count++;
            }
        }
    }

    /* Row range, clamped to the clip in float first: a huge radius or centre would run past the int range. */
    const float top_y = sector->center_y - outer_radius - 1.0f, bottom_y = sector->center_y + outer_radius + 1.0f;
    const int y_start = top_y > (float)sector->clip_y0
                            ? (top_y < (float)sector->clip_y1 ? (int)floorf(top_y) : sector->clip_y1)
                            : sector->clip_y0;
    const int y_end = /* exclusive */
        bottom_y < (float)sector->clip_y1 ? (bottom_y > (float)sector->clip_y0 ? (int)ceilf(bottom_y) : sector->clip_y0)
                                          : sector->clip_y1;
    if (y_start >= y_end)
        return;

    /* Row-span cache entries for the four radii (outer ± 0.5, inner ± 0.5). Rows above and below the centre
     * may sit at different fractional offsets from it (they coincide when the centre is on a pixel edge or
     * centre, the layout-box case), so each radius is looked up once per side — never per row, which with a
     * small cache could thrash a rebuild into every scanline. */
    const float offset_below = 0.5f - sector->center_y, offset_above = sector->center_y - 0.5f;
    const float fraction_below = offset_below - floorf(offset_below);
    const float fraction_above = offset_above - floorf(offset_above);
    const float outer_plus_half = outer_radius + 0.5f, outer_minus_half = outer_radius - 0.5f,
                inner_plus_half = inner_radius + 0.5f, inner_minus_half = inner_radius - 0.5f;
    const ArcSpanEntry* entries_below[ARC_FRINGE_RADII];
    const ArcSpanEntry* entries_above[ARC_FRINGE_RADII];
    const float radii[ARC_FRINGE_RADII] = {outer_plus_half, outer_minus_half, inner_plus_half, inner_minus_half};
    const bool radius_used[ARC_FRINGE_RADII] = {
        true, outer_minus_half > 0.0f, inner_radius > 0.0f, inner_minus_half > 0.0f};
    for (int radius_index = 0; radius_index < ARC_FRINGE_RADII; radius_index++)
    {
        entries_below[radius_index] =
            radius_used[radius_index] ? span_entry(radii[radius_index], fraction_below) : NULL;
        entries_above[radius_index] =
            radius_used[radius_index]
                ? ((fraction_above == fraction_below) ? entries_below[radius_index]
                                                      : span_entry(radii[radius_index], fraction_above))
                : NULL;
    }

    const ArcShape shape = {
        .center_x = sector->center_x,
        .center_y = sector->center_y,
        .outer_radius = outer_radius,
        .inner_radius = inner_radius,
        .thickness = thickness,
        .full_circle = full_circle,
        .wedge_intersects = wedge_intersects,
        .mid_cos = cosf((start_rad + end_rad) * 0.5f),
        .mid_sin = sinf((start_rad + end_rad) * 0.5f),
        .start_cos = start_cos,
        .start_sin = start_sin,
        .end_cos = end_cos,
        .end_sin = end_sin,
        .has_caps = has_caps,
        .cap_radius = cap_radius,
        .cap_reach = cap_reach,
        .start_cap_x = start_cap_x,
        .start_cap_y = start_cap_y,
        .end_cap_x = end_cap_x,
        .end_cap_y = end_cap_y,
        .gap_count = gap_count,
        .gap_start_cos = gap_start_cos,
        .gap_start_sin = gap_start_sin,
        .gap_end_cos = gap_end_cos,
        .gap_end_sin = gap_end_sin,
        .conic = conic,
        .radial = radial,
        .gradient_start = gradient_start,
        .gradient_span = gradient_span,
        .ramp = ramp,
        .solid = solid,
    };

    /* One plain colour with no gaps: a pixel covered in full is that colour, with no coverage to work out. */
    const bool plain = !conic && !radial && gap_count == 0;
    const uint32_t solid_full = er_px_scale_premul(solid, ER_CHANNEL_MAX);
    /* Opaque as well: a long enough stretch of them is one fill, with nothing to blend. */
    const bool fills_runs = plain && (sector->color >> 24) == ER_ALPHA_OPAQUE;
    /* The rays' stretches come from float geometry, exact to well under the pixel of margin they keep. */
    const bool analytic = !full_circle && outer_radius < ARC_RUNS_MAX_EXTENT
                          && fabsf(sector->center_x) < ARC_RUNS_MAX_EXTENT
                          && fabsf(sector->center_y) < ARC_RUNS_MAX_EXTENT;
    /* Offset from the centre to column: offset = x + 0.5 - center_x. */
    const float column_shift = sector->center_x - 0.5f;
    /* The rays' slopes along a row are the same on every row. */
    const float start_slope_inverse = (fabsf(start_sin) < ARC_LEVEL_SLOPE) ? 0.0f : 1.0f / -start_sin;
    const float end_slope_inverse = (fabsf(end_sin) < ARC_LEVEL_SLOPE) ? 0.0f : 1.0f / end_sin;
    const float clip_first = (float)(sector->clip_x0 - 1), clip_end = (float)sector->clip_x1;

    for (int y = y_start; y < y_end; y++)
    {
        const float row_offset = (float)y + 0.5f - sector->center_y;
        const ArcSpanEntry* const* entries = (row_offset < 0.0f) ? entries_above : entries_below;
        const float chord_outer_plus = half_chord(entries[0], outer_plus_half, row_offset);
        if (chord_outer_plus < 0.0f)
            continue; /* row misses the circle */
        const float chord_outer_minus = radius_used[1] ? half_chord(entries[1], outer_minus_half, row_offset) : -1.0f;
        const float chord_inner_plus = radius_used[2] ? half_chord(entries[2], inner_plus_half, row_offset) : -1.0f;
        const float chord_inner_minus = radius_used[3] ? half_chord(entries[3], inner_minus_half, row_offset) : -1.0f;

        /* A row with no column in the clip is left before its rays are worked out: the chord ends before
         * the clip or starts after it, or the clip lies in the hole. These are the tests the column loop
         * below ends on, so no row that draws is passed over. An arc repainted where a neighbour moved
         * has most of its rows here. */
        if (sector->center_x + chord_outer_plus - 0.5f <= clip_first
            || sector->center_x - chord_outer_plus - 0.5f >= clip_end
            || (chord_inner_minus > 0.0f && sector->center_x - chord_inner_minus - 0.5f <= clip_first
                && sector->center_x + chord_inner_minus - 0.5f >= clip_end))
            continue;

        const ArcRow arc_row = {sector->center_x,
                                chord_outer_plus,
                                chord_outer_minus,
                                chord_inner_plus,
                                chord_inner_minus,
                                inner_radius > 0.0f};

        /* What the two rays leave empty and cover in full on this row. */
        ArcRowRuns runs;
        memset(&runs, 0, sizeof(runs));
        runs.whole = true;
        runs.solid_allowed = plain;
        if (analytic)
        {
            const float start_base = 0.5f + start_cos * row_offset, start_slope = -start_sin;
            const float end_base = 0.5f - end_cos * row_offset, end_slope = end_sin;
            ArcStretch any_start = half_plane_stretch(start_base, start_slope, start_slope_inverse, 0.0f);
            ArcStretch any_end = half_plane_stretch(end_base, end_slope, end_slope_inverse, 0.0f);
            ArcStretch full_start = half_plane_stretch(start_base, start_slope, start_slope_inverse, 1.0f);
            ArcStretch full_end = half_plane_stretch(end_base, end_slope, end_slope_inverse, 1.0f);
            runs.whole = false;
            runs.unions = !wedge_intersects;
            if (wedge_intersects)
            {
                const ArcStretch any = stretch_intersect(any_start, any_end);
                const ArcStretch full = stretch_intersect(full_start, full_end);
                runs.outer0 = arc_floor(clamp_far(any.low + column_shift)) - 1;
                runs.outer1 = arc_ceil(clamp_far(any.high + column_shift)) + 2;
                runs.inner0 = arc_ceil(clamp_far(full.low + column_shift)) + 1;
                runs.inner1 = arc_floor(clamp_far(full.high + column_shift));
            }
            else
            {
                const ArcStretch none = stretch_intersect(stretch_complement(any_start), stretch_complement(any_end));
                const ArcStretch partial =
                    stretch_intersect(stretch_complement(full_start), stretch_complement(full_end));
                runs.outer0 = arc_floor(clamp_far(partial.low + column_shift)) - 1;
                runs.outer1 = arc_ceil(clamp_far(partial.high + column_shift)) + 2;
                runs.inner0 = arc_ceil(clamp_far(none.low + column_shift)) + 1;
                runs.inner1 = arc_floor(clamp_far(none.high + column_shift));
            }
            /* A round cap paints past its ray: on the rows it reaches, its columns are not taken as empty.
             * A pixel takes a cap's coverage within cap_reach of the cap's centre, and the columns kept
             * here are that and a pixel more each side. */
            if (has_caps)
            {
                const float pixel_y = (float)y + 0.5f;
                if (fabsf(pixel_y - start_cap_y) <= cap_reach + 1.0f)
                {
                    runs.guard0[runs.guard_count] = arc_floor(start_cap_x - cap_reach - 0.5f) - 1;
                    runs.guard1[runs.guard_count] = arc_ceil(start_cap_x + cap_reach - 0.5f) + 2;
                    runs.guard_count++;
                }
                if (fabsf(pixel_y - end_cap_y) <= cap_reach + 1.0f)
                {
                    runs.guard0[runs.guard_count] = arc_floor(end_cap_x - cap_reach - 0.5f) - 1;
                    runs.guard1[runs.guard_count] = arc_ceil(end_cap_x + cap_reach - 0.5f) + 2;
                    runs.guard_count++;
                }
            }
        }
        else if (!full_circle)
        {
            runs.solid_allowed = false; /* geometry too large for the stretches: every pixel is worked out */
        }

        /* Column intervals (pixel-centre x): the whole chord, or the two sides of the hole. */
        float interval_start0, interval_end0, interval_start1, interval_end1;
        int interval_count;
        if (chord_inner_minus > 0.0f)
        {
            interval_start0 = sector->center_x - chord_outer_plus;
            interval_end0 = sector->center_x - chord_inner_minus;
            interval_start1 = sector->center_x + chord_inner_minus;
            interval_end1 = sector->center_x + chord_outer_plus;
            interval_count = 2;
        }
        else
        {
            interval_start0 = sector->center_x - chord_outer_plus;
            interval_end0 = sector->center_x + chord_outer_plus;
            interval_start1 = interval_end1 = 0.0f;
            interval_count = 1;
        }

        for (int interval_index = 0; interval_index < interval_count; interval_index++)
        {
            const float interval_start = (interval_index == 0) ? interval_start0 : interval_start1;
            const float interval_end = (interval_index == 0) ? interval_end0 : interval_end1;
            /* Clamped to the clip in float first, as the rows are. */
            const float first_center = interval_start - 0.5f, last_center = interval_end - 0.5f;
            const int column_start =
                first_center > (float)sector->clip_x0
                    ? (first_center < (float)sector->clip_x1 ? arc_floor(first_center) : sector->clip_x1)
                    : sector->clip_x0;
            const int column_end = /* exclusive */
                last_center < (float)(sector->clip_x1 - 1)
                    ? (last_center > (float)(sector->clip_x0 - 1) ? arc_ceil(last_center) + 1 : sector->clip_x0)
                    : sector->clip_x1;

            if (column_start >= column_end)
                continue; /* this side of the ring is outside the clip */

            /* Where the ring covers this interval in full: between the fringes, a pixel short at both ends. */
            runs.solid0 = runs.solid1 = 0;
            if (chord_outer_minus >= 0.0f && outer_radius < ARC_RUNS_MAX_EXTENT
                && fabsf(sector->center_x) < ARC_RUNS_MAX_EXTENT)
            {
                float solid_low = -chord_outer_minus, solid_high = chord_outer_minus;
                bool has_solid = true;
                if (interval_count == 2)
                {
                    if (interval_index == 0)
                        solid_high = -chord_inner_plus;
                    else
                        solid_low = chord_inner_plus;
                }
                else if (inner_radius > 0.0f && chord_inner_plus >= 0.0f)
                {
                    has_solid = false; /* the row grazes the hole: its fringe sits mid-interval */
                }
                if (has_solid)
                {
                    runs.solid0 = arc_ceil(solid_low + column_shift) + 1;
                    runs.solid1 = arc_floor(solid_high + column_shift);
                }
            }

            int x = column_start;
            int chunk_start = x;
            int chunk_length = 0;
            bool painted_any = false;
            while (x < column_end)
            {
                int run_end;
                const ArcRunKind kind = row_run(&runs, x, column_end, &run_end);
                const bool filled = (kind == ARC_RUN_SOLID && fills_runs && run_end - x >= ARC_ROW_FILL_MIN);
                if (kind == ARC_RUN_DEAD || filled)
                {
                    if (painted_any)
                        emit_pixels(sink, y, chunk_start, row, chunk_length);
                    if (filled && sink)
                        sink(y, x, NULL, run_end - x);
                    else if (filled)
                        er_blit_fill(sector->color, x, y, run_end - x, 1);
                    x = run_end;
                    chunk_start = x;
                    chunk_length = 0;
                    painted_any = false;
                    continue;
                }
                for (; x < run_end; x++)
                {
                    if (chunk_length == ARC_ROW_CHUNK)
                    {
                        if (painted_any)
                            emit_pixels(sink, y, chunk_start, row, chunk_length);
                        chunk_start = x;
                        chunk_length = 0;
                        painted_any = false;
                    }
                    const uint32_t pixel = (kind == ARC_RUN_SOLID)
                                               ? solid_full
                                               : sector_pixel(&shape, &arc_row, row_offset, x, y, kind == ARC_RUN_RING);
                    row[chunk_length++] = pixel;
                    if (pixel != 0U)
                        painted_any = true;
                }
            }
            if (painted_any)
                emit_pixels(sink, y, chunk_start, row, chunk_length);
        }
    }
}

void er_arc_fill_sector(const ERArcSector* sector)
{
    rasterize_sector(sector, NULL);
}

void er_arc_cover_sector(const ERArcSector* sector, ERArcRowSink sink)
{
    rasterize_sector(sector, sink);
}
