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

#include "er_host.h"
#include "vector.h"

#include <math.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define FRAMEBUFFER_WIDTH 128
#define FRAMEBUFFER_HEIGHT 128

/*----------------------------------------------------------------------------------------------------------------------
 - Test harness (same shape as test_vector.c: capture blit calls into a flat ARGB framebuffer)
 ---------------------------------------------------------------------------------------------------------------------*/

typedef struct
{
    uint32_t* framebuffer;
    int framebuffer_width;
    int framebuffer_height;
} TestCtx;

static void fill_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    TestCtx* test_context = ctx;
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
            if (row >= 0 && column >= 0 && row < test_context->framebuffer_height
                && column < test_context->framebuffer_width)
                test_context->framebuffer[row * test_context->framebuffer_width + column] = argb;
}

static void copy_cb(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)stride;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

/** @brief A premultiplied pixel over another, so a transparent pixel leaves what is under it. */
static uint32_t blend_pixel(uint32_t source, uint32_t target)
{
    const uint32_t keep = 255U - (source >> 24);
    uint32_t result = 0U;
    for (int shift = 0; shift < 32; shift += 8)
    {
        const uint32_t channel = ((source >> shift) & 0xFFU) + (((target >> shift) & 0xFFU) * keep + 127U) / 255U;
        result |= (channel > 255U ? 255U : channel) << shift;
    }
    return result;
}

static void blend_cb(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)alpha;
    TestCtx* test_context = ctx;
    const uint32_t* source_pixels = source;
    const int pitch = (stride > 0) ? stride / (int)sizeof(uint32_t) : width;
    for (int row = 0; row < height; row++)
        for (int column = 0; column < width; column++)
        {
            const int framebuffer_y = y + row, framebuffer_x = x + column;
            if (framebuffer_y >= 0 && framebuffer_x >= 0 && framebuffer_y < test_context->framebuffer_height
                && framebuffer_x < test_context->framebuffer_width)
            {
                uint32_t* target =
                    &test_context->framebuffer[framebuffer_y * test_context->framebuffer_width + framebuffer_x];
                *target = blend_pixel(source_pixels[row * pitch + column], *target);
            }
        }
}

static int fail(const char* message)
{
    fprintf(stderr, "FAIL: %s\n", message);
    return EXIT_FAILURE;
}

#if ERUI_VECTOR_CACHE_NODES > 0 && ERUI_VECTOR_CACHE_RUN_BYTES > 0
#define RUNS_ON 1
#else
#define RUNS_ON 0
#endif

static uint32_t s_framebuffer[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];
static uint32_t s_reference[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];

/** @brief Renders @p slot moved by (@p move_x, @p move_y) under a clip and compares it with s_reference moved alike. */
static bool
matches_reference(int slot, int move_x, int move_y, int clip_left, int clip_top, int clip_right, int clip_bottom)
{
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    er_vector_render_slot(slot, move_x, move_y, NULL, clip_left, clip_top, clip_right, clip_bottom);
    for (int y = 0; y < FRAMEBUFFER_HEIGHT; y++)
        for (int x = 0; x < FRAMEBUFFER_WIDTH; x++)
        {
            const int source_x = x - move_x, source_y = y - move_y;
            const bool inside = x >= clip_left && x < clip_right && y >= clip_top && y < clip_bottom && source_x >= 0
                                && source_x < FRAMEBUFFER_WIDTH && source_y >= 0 && source_y < FRAMEBUFFER_HEIGHT;
            const uint32_t want = inside ? s_reference[source_y * FRAMEBUFFER_WIDTH + source_x] : 0U;
            if (s_framebuffer[y * FRAMEBUFFER_WIDTH + x] != want)
                return false;
        }
    return true;
}

/**
 * @brief Checks that a cached drawing painted from its coverage runs matches the uncached render.
 *
 * Covers a translucent even-odd fill with a translucent stroke, a gradient fill, a round-capped partial arc,
 * a translucent disc and a large opaque one, and a wide fill in a vertical gradient, whole, moved and under
 * clips that cut rows and runs.
 */
static int test_runs(void)
{
    TestCtx test_context = {s_framebuffer, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT};
    ERBackend backend = {fill_cb, copy_cb, blend_cb, NULL, NULL, &test_context};
    er_set_backend(&backend);
    er_vector_reset();

    const float tape[] = {/* a star that crosses itself, even-odd */
                          ER_VECTOR_OP_SHAPE,
                          0,
                          ER_VECTOR_OP_MOVE,
                          30.5f,
                          6.25f,
                          ER_VECTOR_OP_LINE,
                          48.0f,
                          58.5f,
                          ER_VECTOR_OP_LINE,
                          4.75f,
                          25.0f,
                          ER_VECTOR_OP_LINE,
                          57.25f,
                          26.5f,
                          ER_VECTOR_OP_LINE,
                          11.0f,
                          57.0f,
                          ER_VECTOR_OP_CLOSE,
                          /* a gradient quad */
                          ER_VECTOR_OP_SHAPE,
                          1,
                          ER_VECTOR_OP_MOVE,
                          66.3f,
                          8.0f,
                          ER_VECTOR_OP_LINE,
                          121.0f,
                          12.6f,
                          ER_VECTOR_OP_LINE,
                          117.4f,
                          49.0f,
                          ER_VECTOR_OP_LINE,
                          70.0f,
                          44.2f,
                          ER_VECTOR_OP_CLOSE,
                          /* a partial arc with round caps */
                          ER_VECTOR_OP_SHAPE,
                          2,
                          ER_VECTOR_OP_ARC,
                          94.0f,
                          92.0f,
                          24.0f,
                          0.6f,
                          4.1f,
                          0,
                          /* a large opaque disc under a translucent one */
                          ER_VECTOR_OP_SHAPE,
                          3,
                          ER_VECTOR_OP_ARC,
                          40.0f,
                          88.0f,
                          34.0f,
                          0.0f,
                          6.2832f,
                          0,
                          ER_VECTOR_OP_SHAPE,
                          4,
                          ER_VECTOR_OP_ARC,
                          52.5f,
                          80.5f,
                          21.5f,
                          0.0f,
                          6.2832f,
                          0,
                          /* a wide quad in a vertical gradient, over the arcs */
                          ER_VECTOR_OP_SHAPE,
                          5,
                          ER_VECTOR_OP_MOVE,
                          8.4f,
                          100.2f,
                          ER_VECTOR_OP_LINE,
                          120.3f,
                          96.0f,
                          ER_VECTOR_OP_LINE,
                          112.0f,
                          125.5f,
                          ER_VECTOR_OP_LINE,
                          20.6f,
                          122.1f,
                          ER_VECTOR_OP_CLOSE};
    const int tape_count = (int)(sizeof(tape) / sizeof(tape[0]));
    const ERVectorPaint paints[6] = {
        {0x803355AAU, 0xA0FFFFFFU, 3.0f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_EVENODD, 0, 0},
        {0x00000000U, 0xFF101010U, 1.5f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 1, 0},
        {0x00000000U, 0xC022CC44U, 7.0f, 0.0f, ER_VECTOR_CAP_ROUND, ER_VECTOR_JOIN_ROUND, ER_VECTOR_FILL_NONZERO, 0, 0},
        {0xFF884422U, 0xFFDDDDDDU, 4.0f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 0, 0},
        {0x6020A0F0U, 0x90FFFF00U, 2.5f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 0, 0},
        {0x00000000U, 0x00000000U, 0.0f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 2, 0},
    };
    ERVectorGradient gradients[2];
    memset(gradients, 0, sizeof(gradients));
    gradients[0].type = ER_GRADIENT_LINEAR;
    gradients[0].stop_count = 2;
    gradients[0].stops[0].color = 0xFFFF0000U;
    gradients[0].stops[0].position = 0.0f;
    gradients[0].stops[1].color = 0x400000FFU;
    gradients[0].stops[1].position = 1.0f;
    gradients[0].ax = 66.0f;
    gradients[0].ay = 8.0f;
    gradients[0].bx = 121.0f;
    gradients[0].by = 49.0f;
    gradients[1].type = ER_GRADIENT_LINEAR;
    gradients[1].stop_count = 2;
    gradients[1].stops[0].color = 0xC000FF80U;
    gradients[1].stops[0].position = 0.0f;
    gradients[1].stops[1].color = 0x10FFFFFFU;
    gradients[1].stops[1].position = 1.0f;
    gradients[1].ax = 64.0f;
    gradients[1].ay = 97.0f;
    gradients[1].bx = 64.0f;
    gradients[1].by = 124.0f;

    const int slot = er_vector_store(-1, tape, tape_count, paints, 6, gradients, 2);
    if (slot < 0)
        return fail("runs: no storage slot");

    /* The uncached render is the reference; the next records, and the one after builds the runs. */
    memset(s_reference, 0, sizeof(s_reference));
    test_context.framebuffer = s_reference;
    er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
    test_context.framebuffer = s_framebuffer;
    er_vector_run_pass_count_reset();
    for (int render_index = 0; render_index < 3; render_index++)
        if (!matches_reference(slot, 0, 0, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT))
            return fail("runs: a whole render differs from the reference");
#if RUNS_ON
    /* Two replays of the star's fill and stroke, the quad's stroke and three arcs, plus the fills of both
     * gradient quads where gradients are built in. */
    if (er_vector_run_pass_count() != 12U && er_vector_run_pass_count() != 16U)
        return fail("runs: a replay did not paint every pass from its runs");
#else
    if (er_vector_run_pass_count() != 0U)
        return fail("runs: counted with the runs compiled out");
#endif

    const int moves[][2] = {{0, 0}, {7, 5}, {-9, 13}, {21, -17}, {-40, -33}};
    const int clips[][4] = {{0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT},
                            {30, 24, 84, 70},
                            {41, 0, 42, FRAMEBUFFER_HEIGHT},
                            {0, 77, FRAMEBUFFER_WIDTH, 78},
                            {17, 60, 111, 127},
                            {90, 90, 91, 91}};
    for (int move_index = 0; move_index < 5; move_index++)
        for (int clip_index = 0; clip_index < 6; clip_index++)
            if (!matches_reference(slot,
                                   moves[move_index][0],
                                   moves[move_index][1],
                                   clips[clip_index][0],
                                   clips[clip_index][1],
                                   clips[clip_index][2],
                                   clips[clip_index][3]))
                return fail("runs: a moved or clipped replay differs from the reference");
    er_vector_free(slot);

    /* Hatching that is all edge: more coverage than an entry holds, so some passes stay on their edges. */
    enum
    {
        HATCH_SHAPES = 5,
        HATCH_LINES = 60
    };
    static float hatch[HATCH_SHAPES * (2 + HATCH_LINES * 6)];
    int hatch_count = 0;
    for (int shape_index = 0; shape_index < HATCH_SHAPES; shape_index++)
    {
        hatch[hatch_count++] = ER_VECTOR_OP_SHAPE;
        hatch[hatch_count++] = 0;
        for (int line_index = 0; line_index < HATCH_LINES; line_index++)
        {
            const float offset = (float)line_index * 2.1f + (float)shape_index * 0.37f;
            hatch[hatch_count++] = ER_VECTOR_OP_MOVE;
            hatch[hatch_count++] = offset;
            hatch[hatch_count++] = 1.0f;
            hatch[hatch_count++] = ER_VECTOR_OP_LINE;
            hatch[hatch_count++] = offset + 3.3f;
            hatch[hatch_count++] = 126.0f;
        }
    }
    const ERVectorPaint hatch_paint = {
        0x00000000U, 0x70FFFFFFU, 1.3f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 0, 0};
    const int hatch_slot = er_vector_store(-1, hatch, hatch_count, &hatch_paint, 1, NULL, 0);
    if (hatch_slot < 0)
        return fail("runs: no slot for the hatching");
    memset(s_reference, 0, sizeof(s_reference));
    test_context.framebuffer = s_reference;
    er_vector_render_slot(hatch_slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
    test_context.framebuffer = s_framebuffer;
    er_vector_run_pass_count_reset();
    for (int render_index = 0; render_index < 3; render_index++)
        if (!matches_reference(hatch_slot, 0, 0, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT))
            return fail("runs: the hatching differs from the reference");
    if (!matches_reference(hatch_slot, -6, 9, 20, 10, 100, 90))
        return fail("runs: the moved hatching differs from the reference");
#if RUNS_ON && ERUI_VECTOR_CACHE_RUN_BYTES == 49152
    /* Three replays of five passes, of which the pool holds some and not all. */
    if (er_vector_run_pass_count() == 0U || er_vector_run_pass_count() >= 3U * HATCH_SHAPES)
        return fail("runs: the hatching did not fall back to edges for the passes that did not fit");
#endif
    er_vector_free(hatch_slot);
    return EXIT_SUCCESS;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Test entry point
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Exercises the vector edge cache (ERUI_VECTOR_CACHE_NODES > 0) through er_vector_render_slot().
 *
 * Verifies that:
 *   - The FIRST render of a static tape does not record (two-touch promotion), the second records, and
 *     the third replays from the cache — with every render producing pixel-identical output, including
 *     the analytic-arc route (counted on replay too).
 *   - A replay under a partial clip paints exactly the reference pixels inside the clip and nothing
 *     outside — the moving-sibling damage-rect case the cache exists for.
 *   - A node that moves by whole pixels replays its entry, painting the reference frame moved with it,
 *     and a node that moves on every render still records on its second.
 *   - er_vector_store() on the slot invalidates the entry AND disarms the promotion, so a tape that
 *     changes every render (an animated dial) never records or replays.
 *   - er_vector_free() invalidates, so a re-issued slot never replays the previous node's geometry.
 *   - A node whose geometry overflows the rasterizer edge pool falls back to uncached rendering with
 *     unchanged output (and stops re-trying, i.e. builds do not climb per render).
 *
 * With the cache compiled out the counters must stay 0 and er_vector_render_slot() must still paint
 * identically to er_vector_render(); the counter assertions are gated accordingly.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first failed assertion.
 */
static uint32_t s_random_state;

/** @brief A repeatable random number in [0, limit). */
static uint32_t random_below(uint32_t limit)
{
    s_random_state = s_random_state * 1664525U + 1013904223U;
    return (s_random_state >> 8) % limit;
}

/** @brief A random coordinate, a quarter pixel apart, from left of and above the framebuffer to well inside it. */
static float random_coordinate(void)
{
    return (float)random_below(480U) * 0.25f - 12.0f;
}

/** @brief A random colour: opaque, translucent or none. */
static uint32_t random_color(void)
{
    const uint32_t kind = random_below(3U);
    const uint32_t alpha = kind == 0U ? 255U : kind == 1U ? 1U + random_below(254U) : 0U;
    return (alpha << 24) | (random_below(256U) << 16) | (random_below(256U) << 8) | random_below(256U);
}

#define RANDOM_SHAPES_MAX 3
#define RANDOM_TAPE_MAX 160

/** @brief Fills @p tape and @p paints with a random drawing of lines, curves and arcs. @return The tape length. */
static int random_drawing(float* tape, ERVectorPaint* paints, int* paint_count)
{
    int length = 0;
    const int shape_count = 1 + (int)random_below(RANDOM_SHAPES_MAX);
    for (int shape = 0; shape < shape_count; shape++)
    {
        ERVectorPaint* paint = &paints[shape];
        memset(paint, 0, sizeof(*paint));
        paint->fill = random_color();
        paint->stroke = random_color();
        paint->stroke_width = 0.5f + (float)random_below(34U) * 0.25f;
        paint->cap = (uint8_t)random_below(3U);
        paint->join = (uint8_t)random_below(3U);
        paint->fill_rule = (uint8_t)random_below(2U);
        tape[length++] = ER_VECTOR_OP_SHAPE;
        tape[length++] = (float)shape;
        tape[length++] = ER_VECTOR_OP_MOVE;
        tape[length++] = random_coordinate();
        tape[length++] = random_coordinate();
        const int op_count = 2 + (int)random_below(5U);
        for (int op = 0; op < op_count; op++)
        {
            const uint32_t kind = random_below(8U);
            int coordinates = 2;
            if (kind == 5U)
            {
                tape[length++] = ER_VECTOR_OP_QUAD;
                coordinates = 4;
            }
            else if (kind == 6U)
            {
                tape[length++] = ER_VECTOR_OP_CUBIC;
                coordinates = 6;
            }
            else if (kind == 7U)
            {
                tape[length++] = ER_VECTOR_OP_ARC;
                tape[length++] = random_coordinate();
                tape[length++] = random_coordinate();
                tape[length++] = 2.0f + (float)random_below(112U) * 0.25f;
                tape[length++] = (float)random_below(628U) * 0.01f;
                tape[length++] = (float)random_below(628U) * 0.01f;
                tape[length++] = (float)random_below(2U);
                continue;
            }
            else
            {
                tape[length++] = ER_VECTOR_OP_LINE;
            }
            for (int coordinate = 0; coordinate < coordinates; coordinate++)
                tape[length++] = random_coordinate();
        }
        if (random_below(2U) == 0U)
            tape[length++] = ER_VECTOR_OP_CLOSE;
    }
    *paint_count = shape_count;
    return length;
}

/**
 * @brief Checks that random drawings come out of the cache as the tape renders them, pixel for pixel.
 *
 * Each is drawn at one origin through the plain render, the recording one and two replays, then replayed under a
 * clip that cuts it. Some of each drawing's ink is left of and above the framebuffer.
 */
static int test_random_drawings(void)
{
    TestCtx test_context = {s_framebuffer, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT};
    ERBackend backend = {fill_cb, copy_cb, blend_cb, NULL, NULL, &test_context};
    er_set_backend(&backend);
    static float tape[RANDOM_TAPE_MAX];
    ERVectorPaint paints[RANDOM_SHAPES_MAX];
    s_random_state = 0x2545F491U;
    for (int drawing = 0; drawing < 1500; drawing++)
    {
        int paint_count = 0;
        const int tape_length = random_drawing(tape, paints, &paint_count);
        const int clip_left = (int)random_below(40U), clip_top = (int)random_below(40U);
        const int clip_right = FRAMEBUFFER_WIDTH - (int)random_below(40U);
        const int clip_bottom = FRAMEBUFFER_HEIGHT - (int)random_below(40U);
        er_vector_reset();
        const int slot = er_vector_store(-1, tape, tape_length, paints, paint_count, NULL, 0);
        if (slot < 0)
            return fail("random drawings: no slot");
        test_context.framebuffer = s_reference;
        memset(s_reference, 0, sizeof(s_reference));
        er_vector_render(
            tape, tape_length, paints, paint_count, NULL, 0, 0, 0, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
        test_context.framebuffer = s_framebuffer;
        for (int render = 0; render < 4; render++)
            if (!matches_reference(slot, 0, 0, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT))
                return fail("random drawings: a cached render differs from the tape render");
        test_context.framebuffer = s_reference;
        memset(s_reference, 0, sizeof(s_reference));
        er_vector_render(
            tape, tape_length, paints, paint_count, NULL, 0, 0, 0, clip_left, clip_top, clip_right, clip_bottom);
        test_context.framebuffer = s_framebuffer;
        if (!matches_reference(slot, 0, 0, clip_left, clip_top, clip_right, clip_bottom))
            return fail("random drawings: a clipped cached render differs from the clipped tape render");
    }
    er_vector_reset();
    return EXIT_SUCCESS;
}

int main(void)
{
    static uint32_t framebuffer[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];
    static uint32_t reference[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];
    TestCtx test_context = {framebuffer, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT};
    ERBackend backend = {fill_cb, copy_cb, blend_cb, NULL, NULL, &test_context};
    er_set_backend(&backend);

    er_vector_reset();
    er_vector_cache_stats_reset();
    er_vector_analytic_arc_count_reset();

    /* A mixed static tape: a filled+stroked polygon, a stroked open path with round joins, and a full
     * circle that routes through the analytic arc core. */
    const float tape[] = {/* shape 0: filled + stroked quad */
                          ER_VECTOR_OP_SHAPE,
                          0,
                          ER_VECTOR_OP_MOVE,
                          12,
                          12,
                          ER_VECTOR_OP_LINE,
                          52,
                          16,
                          ER_VECTOR_OP_LINE,
                          48,
                          52,
                          ER_VECTOR_OP_LINE,
                          14,
                          44,
                          ER_VECTOR_OP_CLOSE,
                          /* shape 1: open zigzag, stroked with round joins */
                          ER_VECTOR_OP_SHAPE,
                          1,
                          ER_VECTOR_OP_MOVE,
                          70,
                          20,
                          ER_VECTOR_OP_LINE,
                          90,
                          40,
                          ER_VECTOR_OP_LINE,
                          74,
                          58,
                          ER_VECTOR_OP_LINE,
                          96,
                          74,
                          /* shape 2: full circle -> analytic arc route (fill + stroke) */
                          ER_VECTOR_OP_SHAPE,
                          2,
                          ER_VECTOR_OP_ARC,
                          40,
                          90,
                          20,
                          0.0f,
                          6.2832f,
                          0};
    const int tape_count = (int)(sizeof(tape) / sizeof(tape[0]));
    const ERVectorPaint paints[3] = {
        {0xFF3355AAu, 0xFFFFFFFFu, 3.0f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 0, 0},
        {0x00000000u, 0xFF22CC44u, 5.0f, 0.0f, ER_VECTOR_CAP_ROUND, ER_VECTOR_JOIN_ROUND, ER_VECTOR_FILL_NONZERO, 0, 0},
        {0xFF884422u, 0xFFDDDDDDu, 4.0f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 0, 0},
    };

    const int slot = er_vector_store(-1, tape, tape_count, paints, 3, NULL, 0);
    if (slot < 0)
        return fail("setup: no storage slot");

    /* --- render #1: legacy path (two-touch: nothing recorded yet); this is the reference frame --- */
    memset(framebuffer, 0, sizeof(framebuffer));
    er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
    memcpy(reference, framebuffer, sizeof(framebuffer));
    const uint32_t arcs_per_render = er_vector_analytic_arc_count();
    if (arcs_per_render == 0)
        return fail("setup: circle did not take the analytic arc route");
#if ERUI_VECTOR_CACHE_NODES > 0
    if (er_vector_cache_builds() != 0 || er_vector_cache_hits() != 0)
        return fail("render #1 must neither record nor hit (two-touch)");
#endif

    /* --- render #2: records; output must not change --- */
    memset(framebuffer, 0, sizeof(framebuffer));
    er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
    if (memcmp(framebuffer, reference, sizeof(framebuffer)) != 0)
        return fail("recording render differs from the reference frame");
#if ERUI_VECTOR_CACHE_NODES > 0
    if (er_vector_cache_builds() != 1)
        return fail("render #2 did not record");
    if (er_vector_cache_hits() != 0)
        return fail("render #2 must not count as a hit");
#endif

    /* --- render #3: replays; output must not change, and the arc must still route analytically --- */
    memset(framebuffer, 0, sizeof(framebuffer));
    er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
    if (memcmp(framebuffer, reference, sizeof(framebuffer)) != 0)
        return fail("replayed render differs from the reference frame");
#if ERUI_VECTOR_CACHE_NODES > 0
    if (er_vector_cache_hits() != 1)
        return fail("render #3 did not replay from the cache");
    if (er_vector_analytic_arc_count() != 3 * arcs_per_render)
        return fail("replay did not route the circle through the analytic arc core");
#endif

    /* --- partial clip replay: exactly the reference pixels inside the clip, nothing outside --- */
    {
        const int clip_left = 30, clip_top = 24, clip_right = 84, clip_bottom = 70;
        memset(framebuffer, 0, sizeof(framebuffer));
        er_vector_render_slot(slot, 0, 0, NULL, clip_left, clip_top, clip_right, clip_bottom);
        for (int y = 0; y < FRAMEBUFFER_HEIGHT; y++)
            for (int x = 0; x < FRAMEBUFFER_WIDTH; x++)
            {
                const int inside = (x >= clip_left && x < clip_right && y >= clip_top && y < clip_bottom);
                const uint32_t want = inside ? reference[y * FRAMEBUFFER_WIDTH + x] : 0u;
                if (framebuffer[y * FRAMEBUFFER_WIDTH + x] != want)
                    return fail(inside ? "partial-clip replay differs from the reference inside the clip"
                                       : "partial-clip replay painted outside the clip");
            }
    }

    /* --- a moved node replays: the reference frame, moved with it, clipped to the framebuffer and to a
     *     partial clip --- */
    {
        const int moves[][2] = {{7, 5}, {-9, 13}, {21, -17}};
#if ERUI_VECTOR_CACHE_NODES > 0
        const uint32_t builds_before = er_vector_cache_builds();
        const uint32_t hits_before = er_vector_cache_hits();
#endif
        for (int move_index = 0; move_index < 3; move_index++)
        {
            const int move_x = moves[move_index][0], move_y = moves[move_index][1];
            const int clip_left = move_index == 2 ? 30 : 0, clip_top = move_index == 2 ? 24 : 0;
            const int clip_right = move_index == 2 ? 84 : FRAMEBUFFER_WIDTH;
            const int clip_bottom = move_index == 2 ? 70 : FRAMEBUFFER_HEIGHT;
            memset(framebuffer, 0, sizeof(framebuffer));
            er_vector_render_slot(slot, move_x, move_y, NULL, clip_left, clip_top, clip_right, clip_bottom);
            for (int y = 0; y < FRAMEBUFFER_HEIGHT; y++)
                for (int x = 0; x < FRAMEBUFFER_WIDTH; x++)
                {
                    const int source_x = x - move_x, source_y = y - move_y;
                    const int inside = x >= clip_left && x < clip_right && y >= clip_top && y < clip_bottom
                                       && source_x >= 0 && source_x < FRAMEBUFFER_WIDTH && source_y >= 0
                                       && source_y < FRAMEBUFFER_HEIGHT;
                    const uint32_t want = inside ? reference[source_y * FRAMEBUFFER_WIDTH + source_x] : 0u;
                    if (framebuffer[y * FRAMEBUFFER_WIDTH + x] != want)
                        return fail("moved replay differs from the reference frame moved with the node");
                }
        }
#if ERUI_VECTOR_CACHE_NODES > 0
        if (er_vector_cache_builds() != builds_before)
            return fail("a moved node rebuilt its entry");
        if (er_vector_cache_hits() != hits_before + 3)
            return fail("a moved node did not replay from the cache");
#endif
    }

    /* --- a node that moves on every render: armed, recorded, then replayed --- */
    {
        if (er_vector_store(slot, tape, tape_count, paints, 3, NULL, 0) != slot)
            return fail("re-store changed the slot");
#if ERUI_VECTOR_CACHE_NODES > 0
        const uint32_t builds_before = er_vector_cache_builds();
        const uint32_t hits_before = er_vector_cache_hits();
#endif
        for (int render_index = 0; render_index < 5; render_index++)
            er_vector_render_slot(
                slot, render_index, 2 * render_index, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
#if ERUI_VECTOR_CACHE_NODES > 0
        if (er_vector_cache_builds() != builds_before + 1)
            return fail("a node that moves on every render did not record once");
        if (er_vector_cache_hits() != hits_before + 3)
            return fail("a node that moves on every render did not replay after its recording");
#endif
    }

    /* --- er_vector_store() invalidates: new geometry must paint, and an every-render tape update
     *     (an animated node) must never record --- */
    {
        const float tape2[] = {ER_VECTOR_OP_SHAPE,
                               0,
                               ER_VECTOR_OP_MOVE,
                               100,
                               100,
                               ER_VECTOR_OP_LINE,
                               120,
                               100,
                               ER_VECTOR_OP_LINE,
                               120,
                               120,
                               ER_VECTOR_OP_LINE,
                               100,
                               120,
                               ER_VECTOR_OP_CLOSE};
        const ERVectorPaint red_paint = {0xFFFF0000u, 0, 0.0f, 0.0f, 0, 0, ER_VECTOR_FILL_NONZERO, 0, 0};
#if ERUI_VECTOR_CACHE_NODES > 0
        const uint32_t builds_before = er_vector_cache_builds();
        const uint32_t hits_before = er_vector_cache_hits();
#endif
        for (int render_index = 0; render_index < 4; render_index++)
        {
            /* Alternate the two tapes so every render sees a fresh store — the animated pattern. */
            const int use2 = render_index & 1;
            if (er_vector_store(slot,
                                use2 ? tape2 : tape,
                                use2 ? (int)(sizeof(tape2) / sizeof(tape2[0])) : tape_count,
                                use2 ? &red_paint : paints,
                                use2 ? 1 : 3,
                                NULL,
                                0)
                != slot)
                return fail("re-store changed the slot");
            memset(framebuffer, 0, sizeof(framebuffer));
            er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
            if (use2)
            {
                if (framebuffer[110 * FRAMEBUFFER_WIDTH + 110] != 0xFFFF0000u)
                    return fail("post-store render did not paint the new geometry");
                if (framebuffer[90 * FRAMEBUFFER_WIDTH + 40] != 0u)
                    return fail("post-store render painted the OLD geometry (stale cache)");
            }
            else if (memcmp(framebuffer, reference, sizeof(framebuffer)) != 0)
                return fail("post-store render of the original tape differs from the reference");
        }
#if ERUI_VECTOR_CACHE_NODES > 0
        if (er_vector_cache_builds() != builds_before)
            return fail("an every-render tape update recorded (two-touch failed to protect it)");
        if (er_vector_cache_hits() != hits_before)
            return fail("an every-render tape update replayed a stale entry");
#endif
    }

    /* --- er_vector_free(): a re-issued slot must not replay the previous node's geometry --- */
    {
        /* Re-establish a cached entry for the original tape first. */
        if (er_vector_store(slot, tape, tape_count, paints, 3, NULL, 0) != slot)
            return fail("re-store changed the slot");
        er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT); /* arm */
        er_vector_render_slot(slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT); /* record */
        er_vector_free(slot);
        const float tape3[] = {ER_VECTOR_OP_SHAPE,
                               0,
                               ER_VECTOR_OP_MOVE,
                               4,
                               4,
                               ER_VECTOR_OP_LINE,
                               24,
                               4,
                               ER_VECTOR_OP_LINE,
                               24,
                               24,
                               ER_VECTOR_OP_LINE,
                               4,
                               24,
                               ER_VECTOR_OP_CLOSE};
        const ERVectorPaint green_paint = {0xFF00FF00u, 0, 0.0f, 0.0f, 0, 0, ER_VECTOR_FILL_NONZERO, 0, 0};
        const int slot2 = er_vector_store(-1, tape3, (int)(sizeof(tape3) / sizeof(tape3[0])), &green_paint, 1, NULL, 0);
        if (slot2 != slot)
            return fail("freed slot was not re-issued (test setup assumption)");
        memset(framebuffer, 0, sizeof(framebuffer));
        er_vector_render_slot(slot2, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
        if (framebuffer[10 * FRAMEBUFFER_WIDTH + 10] != 0xFF00FF00u)
            return fail("re-issued slot did not paint its own geometry");
        if (framebuffer[90 * FRAMEBUFFER_WIDTH + 40] != 0u)
            return fail("re-issued slot replayed the freed node's geometry");
    }

    /* --- a moved node (new origin) misses, re-records at the new position, and paints correctly --- */
    {
        er_vector_free(slot);
        const int slot3 = er_vector_store(-1, tape, tape_count, paints, 3, NULL, 0);
        if (slot3 < 0)
            return fail("no slot for the move test");
        er_vector_render_slot(slot3, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT); /* arm */
        er_vector_render_slot(slot3, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT); /* record at (0,0) */
        memset(framebuffer, 0, sizeof(framebuffer));
        er_vector_render_slot(
            slot3, 6, 3, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT); /* moved: must NOT replay (0,0) edges */
        for (int y = 0; y < FRAMEBUFFER_HEIGHT - 3; y++)
            for (int x = 0; x < FRAMEBUFFER_WIDTH - 6; x++)
                if (framebuffer[(y + 3) * FRAMEBUFFER_WIDTH + (x + 6)] != reference[y * FRAMEBUFFER_WIDTH + x])
                    return fail("moved-origin render is not the reference shifted by the move");
        er_vector_free(slot3);
    }

    /* --- geometry too big to record: identical output every render, and no cache churn --- */
    {
        /* A sharply-reversing zigzag with round joins: every join fans many triangles, overflowing the
         * rasterizer edge pool — the recording must abort (and block), never truncating harder than
         * the legacy build does. */
        static float big[512];
        int big_count = 0;
        big[big_count++] = ER_VECTOR_OP_SHAPE;
        big[big_count++] = 0;
        big[big_count++] = ER_VECTOR_OP_MOVE;
        big[big_count++] = 4.0f;
        big[big_count++] = 60.0f;
        for (int segment_index = 0; segment_index < 160; segment_index++)
        {
            big[big_count++] = ER_VECTOR_OP_LINE;
            big[big_count++] = 5.0f + (float)(segment_index % 2) * 110.0f;
            big[big_count++] = 60.0f + (float)segment_index * 0.05f;
        }
        const ERVectorPaint big_paint = {0x00000000u,
                                         0xFF8080FFu,
                                         6.0f,
                                         0.0f,
                                         ER_VECTOR_CAP_ROUND,
                                         ER_VECTOR_JOIN_ROUND,
                                         ER_VECTOR_FILL_NONZERO,
                                         0,
                                         0};
        const int big_slot = er_vector_store(-1, big, big_count, &big_paint, 1, NULL, 0);
        if (big_slot < 0)
            return fail("no slot for the overflow test");
#if ERUI_VECTOR_CACHE_NODES > 0
        const uint32_t builds_before = er_vector_cache_builds();
#endif
        static uint32_t first[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];
        memset(framebuffer, 0, sizeof(framebuffer));
        er_vector_render_slot(big_slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
        memcpy(first, framebuffer, sizeof(framebuffer));
        for (int frame_index = 0; frame_index < 3; frame_index++)
        {
            memset(framebuffer, 0, sizeof(framebuffer));
            er_vector_render_slot(big_slot, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
            if (memcmp(framebuffer, first, sizeof(framebuffer)) != 0)
                return fail("overflowing node renders inconsistently across frames");
        }
#if ERUI_VECTOR_CACHE_NODES > 0
        if (er_vector_cache_builds() != builds_before)
            return fail("overflowing node published a cache entry");
#endif
        er_vector_free(big_slot);
    }

    if (test_runs() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_random_drawings() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    er_set_backend(&backend);

    /* --- empty / invalid slots are safe no-ops --- */
    er_vector_render_slot(-1, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);
    er_vector_render_slot(1234, 0, 0, NULL, 0, 0, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT);

    er_vector_reset();
    printf("OK\n");
    return EXIT_SUCCESS;
}
