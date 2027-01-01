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
 * An <Svg> made ready during idle commits must paint as one cached by being drawn.
 *
 *   - random drawings: each is cached the usual way (three renders) and ahead (er_vector_prepare_slot),
 *     then painted at its position and moved under a clip; the two must match pixel for pixel, and
 *     preparing must draw nothing. Every other drawing is painted before its coverage is all built.
 * ER_VECTOR_PREPARE_DRAWINGS runs more drawings.
 *   - scenes: a drawing at rest, in view or out of it, is prepared after a pause and painted from the
 *     cache when it moves; a hidden one is left alone; a cached drawing is never evicted for one not yet seen; a
 *     drawing that keeps changing is not prepared, and one that changes between pauses is prepared once.
 *     Nothing is prepared under a finger.
 */

#include "er_host.h"
#include "er_scene.h"
#include "renderer_internal.h" /* er_force_full_repaint */
#include "vector.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCREEN 240
#define DRAWING_BOX 120
#define DEFAULT_DRAWINGS 300
#define TAPE_MAX 256
#define PAINT_MAX 6
#define STEP_LIMIT 1000
#define OPACITY_OPAQUE 255U
#define UNTOUCHED 0x12345678U
#define FULL_CIRCLE 6.2832f
/** @brief Idle commits that are sure to reach both steps of every drawing a scene holds. */
#define PAUSE_COMMITS 40

#if ERUI_VECTOR_CACHE_NODES > 0 && ERUI_VECTOR_CACHE_RUN_BYTES > 0
#define RUNS_ON 1
#else
#define RUNS_ON 0
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Framebuffer backend
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_framebuffer[SCREEN * SCREEN];
static uint32_t s_expected[SCREEN * SCREEN];

static uint32_t div255(uint32_t value)
{
    return (value + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
}

/** @brief One premultiplied pixel at a global alpha over the framebuffer. */
static void put_pixel(int x, int y, uint32_t premultiplied, uint32_t alpha)
{
    if (x < 0 || y < 0 || x >= SCREEN || y >= SCREEN)
        return;
    uint32_t* destination = &s_framebuffer[y * SCREEN + x];
    const uint32_t keep = ER_CHANNEL_MAX - div255(((premultiplied >> 24) & 0xFFU) * alpha);
    uint32_t result = 0xFF000000U;
    for (int shift = 0; shift < 24; shift += 8)
        result |=
            (div255(((premultiplied >> shift) & 0xFFU) * alpha) + div255(((*destination >> shift) & 0xFFU) * keep))
            << shift;
    *destination = result;
}

static void fb_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    const uint32_t alpha = (argb >> 24) & 0xFFU;
    uint32_t premultiplied = alpha << 24;
    for (int shift = 0; shift < 24; shift += 8)
        premultiplied |= div255(((argb >> shift) & 0xFFU) * alpha) << shift;
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
            put_pixel(column, row, premultiplied, ER_CHANNEL_MAX);
}

static void fb_copy(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    const uint32_t* source_pixels = source;
    const int pitch = (stride > 0) ? stride / (int)sizeof(uint32_t) : width;
    for (int row = 0; row < height; row++)
        for (int column = 0; column < width; column++)
            if (y + row >= 0 && x + column >= 0 && y + row < SCREEN && x + column < SCREEN)
                s_framebuffer[(y + row) * SCREEN + x + column] = source_pixels[row * pitch + column];
}

static void fb_blend(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    const uint32_t* source_pixels = source;
    const int pitch = (stride > 0) ? stride / (int)sizeof(uint32_t) : width;
    for (int row = 0; row < height; row++)
        for (int column = 0; column < width; column++)
            put_pixel(x + column, y + row, source_pixels[row * pitch + column], alpha);
}

static const ERBackend k_backend = {fb_fill, fb_copy, fb_blend, NULL, NULL, NULL};

static int fail(const char* message)
{
    fprintf(stderr, "FAIL: %s\n", message);
    return EXIT_FAILURE;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Random drawings
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_random_state = 0x2545F491U;

static uint32_t random_next(void)
{
    s_random_state ^= s_random_state << 13;
    s_random_state ^= s_random_state >> 17;
    s_random_state ^= s_random_state << 5;
    return s_random_state;
}

static int random_below(int limit)
{
    return (int)(random_next() % (uint32_t)limit);
}

/** @brief A coordinate inside the drawing box, on quarter pixels. */
static float random_coordinate(void)
{
    return (float)random_below(DRAWING_BOX * 4) * 0.25f;
}

static uint32_t random_color(void)
{
    static const uint32_t k_alphas[] = {0x00000000U, 0x60000000U, 0xB0000000U, 0xFF000000U, 0xFF000000U};
    return k_alphas[random_below(5)] | (random_next() & 0x00FFFFFFU);
}

typedef struct
{
    float tape[TAPE_MAX];
    int tape_count;
    ERVectorPaint paints[PAINT_MAX];
    int paint_count;
    ERVectorGradient gradient;
    int gradient_count;
} Drawing;

static void tape_put(Drawing* drawing, float value)
{
    if (drawing->tape_count < TAPE_MAX)
        drawing->tape[drawing->tape_count++] = value;
}

static void tape_point(Drawing* drawing, float opcode)
{
    tape_put(drawing, opcode);
    tape_put(drawing, random_coordinate());
    tape_put(drawing, random_coordinate());
}

/** @brief Builds one to five shapes: polygons, open lines, curves, circles, arcs and wide bars. */
static void random_drawing(Drawing* drawing)
{
    memset(drawing, 0, sizeof(*drawing));
#if ERUI_GRADIENT
    drawing->gradient_count = 1;
    drawing->gradient.type = ER_GRADIENT_LINEAR;
    drawing->gradient.stop_count = 2;
    drawing->gradient.stops[0] = (ERGradientStop){random_color() | 0x40000000U, 0.0f};
    drawing->gradient.stops[1] = (ERGradientStop){random_color(), 1.0f};
    const bool top_to_bottom = random_below(2) == 0;
    drawing->gradient.ax = top_to_bottom ? 0.0f : random_coordinate();
    drawing->gradient.ay = random_coordinate() * 0.5f;
    drawing->gradient.bx = top_to_bottom ? 0.0f : random_coordinate();
    drawing->gradient.by = (float)DRAWING_BOX;
#endif
    drawing->paint_count = 1 + random_below(PAINT_MAX);
    for (int shape = 0; shape < drawing->paint_count; shape++)
    {
        ERVectorPaint* paint = &drawing->paints[shape];
        paint->fill = random_color();
        paint->stroke = random_color();
        paint->stroke_width = 0.5f + (float)random_below(16) * 0.5f;
        paint->cap = (uint8_t)random_below(3);
        paint->join = (uint8_t)random_below(3);
        paint->fill_rule = (uint8_t)random_below(2);
#if ERUI_GRADIENT
        if (random_below(4) == 0)
            paint->fill_gradient = 1;
        else if (random_below(8) == 0)
            paint->stroke_gradient = 1;
#endif
        tape_put(drawing, ER_VECTOR_OP_SHAPE);
        tape_put(drawing, (float)shape);
        const int kind = random_below(6);
        if (kind == 0 || kind == 1)
        {
            /* A polygon, or an open line. */
            tape_point(drawing, ER_VECTOR_OP_MOVE);
            const int point_count = 2 + random_below(5);
            for (int point = 0; point < point_count; point++)
                tape_point(drawing, ER_VECTOR_OP_LINE);
            if (kind == 0)
                tape_put(drawing, ER_VECTOR_OP_CLOSE);
        }
        else if (kind == 2)
        {
            tape_point(drawing, ER_VECTOR_OP_MOVE);
            const int curve_count = 1 + random_below(3);
            for (int curve = 0; curve < curve_count; curve++)
            {
                const bool cubic = random_below(2) == 0;
                tape_put(drawing, cubic ? ER_VECTOR_OP_CUBIC : ER_VECTOR_OP_QUAD);
                for (int value = 0; value < (cubic ? 6 : 4); value++)
                    tape_put(drawing, random_coordinate());
            }
            if (random_below(2) == 0)
                tape_put(drawing, ER_VECTOR_OP_CLOSE);
        }
        else if (kind == 3 || kind == 4)
        {
            /* A circle, or part of one. */
            const float start = (kind == 3) ? 0.0f : (float)random_below(600) * 0.01f;
            const float end = (kind == 3) ? FULL_CIRCLE : start + 0.2f + (float)random_below(500) * 0.01f;
            tape_put(drawing, ER_VECTOR_OP_ARC);
            tape_put(drawing, 30.0f + (float)random_below(60));
            tape_put(drawing, 30.0f + (float)random_below(60));
            tape_put(drawing, 4.0f + (float)random_below(25));
            tape_put(drawing, start);
            tape_put(drawing, end);
            tape_put(drawing, (float)random_below(2));
        }
        else
        {
            /* A wide bar, which a top-to-bottom gradient paints a row at a time. */
            const float top = random_coordinate() * 0.5f, bottom = top + 4.0f + (float)random_below(50);
            const float bar[] = {ER_VECTOR_OP_MOVE,
                                 2.0f,
                                 top,
                                 ER_VECTOR_OP_LINE,
                                 (float)DRAWING_BOX - 2.0f,
                                 top,
                                 ER_VECTOR_OP_LINE,
                                 (float)DRAWING_BOX - 2.0f,
                                 bottom,
                                 ER_VECTOR_OP_LINE,
                                 2.0f,
                                 bottom,
                                 ER_VECTOR_OP_CLOSE};
            for (size_t value = 0; value < sizeof(bar) / sizeof(bar[0]); value++)
                tape_put(drawing, bar[value]);
        }
    }
}

static int store_drawing(const Drawing* drawing)
{
    er_vector_reset();
    return er_vector_store(-1,
                           drawing->tape,
                           drawing->tape_count,
                           drawing->paints,
                           drawing->paint_count,
                           drawing->gradient_count ? &drawing->gradient : NULL,
                           drawing->gradient_count);
}

static void paint_slot(int slot, int x, int y, int clip_left, int clip_top, int clip_right, int clip_bottom)
{
    for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
        s_framebuffer[pixel] = 0xFF203040U;
    er_vector_render_slot(slot, x, y, NULL, clip_left, clip_top, clip_right, clip_bottom);
}

/** @brief Compares drawings cached ahead with the same drawings cached by being drawn. */
static int check_random_drawings(int drawing_count)
{
    static Drawing drawing;
    static uint32_t usual_home[SCREEN * SCREEN], usual_moved[SCREEN * SCREEN];
    int prepared_count = 0, split_count = 0;
    er_set_backend(&k_backend);
    er_vector_run_pass_count_reset();
    for (int drawing_index = 0; drawing_index < drawing_count; drawing_index++)
    {
        random_drawing(&drawing);
        const int home_x = 20 + random_below(60), home_y = 20 + random_below(60);
        const int moved_x = home_x + random_below(81) - 40, moved_y = home_y + random_below(81) - 40;
        const int clip_left = random_below(SCREEN / 2), clip_top = random_below(SCREEN / 2);
        const int clip_right = clip_left + 1 + random_below(SCREEN / 2);
        const int clip_bottom = clip_top + 1 + random_below(SCREEN / 2);

        int slot = store_drawing(&drawing);
        if (slot < 0)
            return fail("no storage slot");
        for (int render = 0; render < 3; render++)
            paint_slot(slot, home_x, home_y, 0, 0, SCREEN, SCREEN);
        paint_slot(slot, moved_x, moved_y, clip_left, clip_top, clip_right, clip_bottom);
        memcpy(usual_moved, s_framebuffer, sizeof(usual_moved));
        paint_slot(slot, home_x, home_y, 0, 0, SCREEN, SCREEN);
        memcpy(usual_home, s_framebuffer, sizeof(usual_home));

        slot = store_drawing(&drawing);
        er_vector_cache_stats_reset();
        for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
            s_framebuffer[pixel] = UNTOUCHED;
        /* Every other drawing is painted with its coverage part built, which the paint must finish. */
        const int step_limit = (drawing_index % 2 == 0) ? STEP_LIMIT : 2;
        int step_count = 0;
        while (step_count < step_limit && er_vector_prepare_slot(slot, home_x, home_y))
            step_count++;
        for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
            if (s_framebuffer[pixel] != UNTOUCHED)
                return fail("preparing a drawing painted a pixel");
#if ERUI_VECTOR_CACHE_NODES > 0
        if (step_count >= STEP_LIMIT)
            return fail("preparing a drawing never finished");
        if (step_count > 1 + RUNS_ON)
            split_count++;
        if (er_vector_cache_builds() == 1U)
            prepared_count++;
#else
        if (step_count != 0)
            return fail("a step was done with the cache compiled out");
#endif
        paint_slot(slot, moved_x, moved_y, clip_left, clip_top, clip_right, clip_bottom);
        if (memcmp(usual_moved, s_framebuffer, sizeof(usual_moved)) != 0)
        {
            fprintf(stderr, "drawing %d differs when moved and clipped\n", drawing_index);
            return EXIT_FAILURE;
        }
        paint_slot(slot, home_x, home_y, 0, 0, SCREEN, SCREEN);
        if (memcmp(usual_home, s_framebuffer, sizeof(usual_home)) != 0)
        {
            fprintf(stderr, "drawing %d differs at its position\n", drawing_index);
            return EXIT_FAILURE;
        }
#if ERUI_VECTOR_CACHE_NODES > 0
        if (er_vector_cache_builds() > 1U)
            return fail("a prepared drawing was recorded again when painted");
        if (er_vector_cache_builds() == 1U && er_vector_cache_hits() != 2U)
            return fail("a prepared drawing was not painted from the cache");
#endif
    }
#if ERUI_VECTOR_CACHE_NODES > 0
    if (prepared_count * 10 < drawing_count * 9)
        return fail("fewer than nine drawings in ten fit the cache");
#if RUNS_ON
    if (er_vector_run_pass_count() == 0U)
        return fail("no pass was painted from coverage runs");
    if (split_count == 0)
        return fail("no drawing's coverage took more than one step");
#endif
#endif
    printf(
        "%d drawings, %d prepared ahead, %d in several coverage steps\n", drawing_count, prepared_count, split_count);
    return EXIT_SUCCESS;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Scenes
 ---------------------------------------------------------------------------------------------------------------------*/

static ERProps props_default(void)
{
    ERProps props = {0};
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = props.height = ER_LAYOUT_AUTO;
    props.min_width = props.max_width = ER_LAYOUT_AUTO;
    props.min_height = props.max_height = ER_LAYOUT_AUTO;
    props.padding = props.padding_left = props.padding_top = ER_LAYOUT_AUTO;
    props.padding_right = props.padding_bottom = ER_LAYOUT_AUTO;
    props.margin = props.margin_left = props.margin_top = ER_LAYOUT_AUTO;
    props.margin_right = props.margin_bottom = ER_LAYOUT_AUTO;
    props.gap = props.row_gap = props.column_gap = ER_LAYOUT_AUTO;
    props.flex_basis = ER_LAYOUT_AUTO;
    props.opacity = OPACITY_OPAQUE;
    return props;
}

static void frame(void)
{
    er_commit();
    er_display_present();
}

static void pause(void)
{
    for (int commit = 0; commit < PAUSE_COMMITS; commit++)
        frame();
}

static ERNode* scene_root(void)
{
    er_reset();
    er_set_backend(&k_backend);
    er_vector_cache_stats_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN;
    props.height = SCREEN;
    props.background_color = 0xFF101820U;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    return root;
}

static void place(ERNode* svg, int left, bool shown)
{
    ERProps props = props_default();
    props.width = DRAWING_BOX;
    props.height = DRAWING_BOX;
    props.position = ER_POSITION_ABSOLUTE;
    props.left = left;
    props.top = 30;
    props.display = shown ? ER_DISPLAY_FLEX : ER_DISPLAY_NONE;
    er_node_set_props(svg, &props);
}

/** @brief A filled, stroked triangle and a ring; @p variant moves a corner, so each is a different drawing. */
static void set_drawing(ERNode* svg, int variant)
{
    const float tape[] = {ER_VECTOR_OP_SHAPE,
                          0,
                          ER_VECTOR_OP_MOVE,
                          10,
                          12,
                          ER_VECTOR_OP_LINE,
                          100,
                          20,
                          ER_VECTOR_OP_LINE,
                          40.0f + (float)variant,
                          104,
                          ER_VECTOR_OP_CLOSE,
                          ER_VECTOR_OP_SHAPE,
                          1,
                          ER_VECTOR_OP_ARC,
                          60,
                          60,
                          28,
                          0.0f,
                          FULL_CIRCLE,
                          0};
    const ERVectorPaint paints[2] = {
        {0xC03355AAU, 0xFFFFFFFFU, 3.0f, 0.0f, ER_VECTOR_CAP_ROUND, ER_VECTOR_JOIN_ROUND, ER_VECTOR_FILL_NONZERO, 0, 0},
        {0x00000000U, 0xFFF4A261U, 5.0f, 0.0f, ER_VECTOR_CAP_BUTT, ER_VECTOR_JOIN_MITER, ER_VECTOR_FILL_NONZERO, 0, 0},
    };
    er_node_set_vector_ops(svg, tape, (int)(sizeof(tape) / sizeof(tape[0])), paints, 2, NULL, 0);
}

static ERNode* add_svg(ERNode* root, int left, bool shown, int variant)
{
    ERNode* svg = er_node_create(ER_NODE_VECTOR);
    place(svg, left, shown);
    set_drawing(svg, variant);
    er_tree_append_child(root, svg);
    return svg;
}

#if ERUI_VECTOR_CACHE_NODES > 0

/** @brief Whether every channel of every pixel is within @p step of s_expected. */
static bool matches_expected(uint32_t step)
{
    for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
        for (int shift = 0; shift < 32; shift += 8)
        {
            const uint32_t want = (s_expected[pixel] >> shift) & 0xFFU, got = (s_framebuffer[pixel] >> shift) & 0xFFU;
            if ((want > got ? want - got : got - want) > step)
                return false;
        }
    return true;
}

/** @brief Draws the scene with its drawing cached by three paints at @p cached_left, then moved to @p shown_left. */
static void expect_cached_by_painting(int cached_left, int shown_left)
{
    ERNode* root = scene_root();
    ERNode* svg = add_svg(root, cached_left, true, 0);
    frame();
    for (int repaint = 0; repaint < 3; repaint++)
    {
        er_force_full_repaint();
        frame();
    }
    place(svg, shown_left, true);
    frame();
    memcpy(s_expected, s_framebuffer, sizeof(s_expected));
}

/**
 * @brief A drawing at rest is prepared in a pause, and painted from the cache when it next moves.
 *
 * One painted once in view matches one cached there by being painted. One out of view is recorded where it
 * waits, a screen away from where the other was, so far-off edges round apart: within a colour step.
 */
static int check_prepared_then_moved(int waiting_left, uint32_t step)
{
    expect_cached_by_painting(waiting_left < SCREEN ? waiting_left : 40, 60);

    ERNode* root = scene_root();
    ERNode* svg = add_svg(root, waiting_left, true, 0);
    frame();
    frame();
    if (er_vector_cache_builds() != 0U)
        return fail("a drawing was prepared before the pause was long enough");
    pause();
    if (er_vector_cache_builds() != 1U)
        return fail("a drawing at rest was not prepared in a pause");
    place(svg, 60, true);
    frame();
    if (er_vector_cache_builds() != 1U || er_vector_cache_hits() == 0U)
        return fail("a prepared drawing was not painted from the cache when it moved");
    if (!matches_expected(step))
        return fail("a prepared drawing differs from one cached by being drawn");
    return EXIT_SUCCESS;
}

/** @brief A drawing hidden after it was laid out and painted once keeps its box, and is still left alone. */
static int check_hidden_left_alone(void)
{
    ERNode* root = scene_root();
    ERNode* svg = add_svg(root, 40, true, 0);
    frame();
    place(svg, 40, false);
    frame();
    pause();
    if (er_vector_cache_builds() != 0U)
        return fail("a hidden drawing was prepared");
    return EXIT_SUCCESS;
}

/** @brief With every entry but one taken by a drawing in use, more drawings out of view fill only the free one. */
static int check_never_evicts(void)
{
    ERNode* root = scene_root();
    const int seen_count = ERUI_VECTOR_CACHE_NODES > 1 ? ERUI_VECTOR_CACHE_NODES - 1 : 1;
    for (int seen = 0; seen < seen_count && seen < ERUI_MAX_VECTOR_NODES - 2; seen++)
        add_svg(root, 10 + seen * 20, true, seen);
    frame();
    er_force_full_repaint();
    frame();
    er_force_full_repaint();
    frame();
    const uint32_t seen_builds = er_vector_cache_builds();
    if (seen_builds == 0U)
        return fail("setup: no drawing in view was cached");
    add_svg(root, SCREEN + 100, true, 20);
    add_svg(root, SCREEN + 300, true, 21);
    frame();
    pause();
    if (er_vector_cache_builds() - seen_builds != (uint32_t)ERUI_VECTOR_CACHE_NODES - seen_builds)
        return fail("drawings out of view did not take exactly the free entries");
    const uint32_t builds_before = er_vector_cache_builds();
    er_force_full_repaint();
    frame();
    if (er_vector_cache_builds() != builds_before)
        return fail("a drawing in view lost its entry to one not yet seen");
    return EXIT_SUCCESS;
}

static int check_changing_drawing(void)
{
    ERNode* root = scene_root();
    ERNode* svg = add_svg(root, SCREEN + 100, true, 0);
    frame();
    for (int commit = 1; commit <= PAUSE_COMMITS; commit++)
    {
        set_drawing(svg, commit % 30);
        frame();
    }
    if (er_vector_cache_builds() != 0U)
        return fail("a drawing that changes every commit was prepared");
    for (int change = 1; change <= 5; change++)
    {
        set_drawing(svg, 30 + change);
        pause();
    }
    if (er_vector_cache_builds() != 1U)
        return fail("a drawing that changes between pauses was not prepared exactly once");
    return EXIT_SUCCESS;
}

/** @brief Nothing is prepared while a finger is down, and the pause starts when it lifts. */
static int check_held_finger(void)
{
    ERNode* root = scene_root();
    add_svg(root, SCREEN + 100, true, 0);
    frame();
    er_touch(0, ER_TOUCH_DOWN, 10, 10);
    pause();
    if (er_vector_cache_builds() != 0U)
        return fail("a drawing was prepared under a finger");
    er_touch(0, ER_TOUCH_UP, 10, 10);
    frame();
    frame();
    if (er_vector_cache_builds() != 0U)
        return fail("a drawing was prepared as soon as the finger lifted");
    pause();
    if (er_vector_cache_builds() != 1U)
        return fail("a drawing was not prepared after the finger lifted");
    return EXIT_SUCCESS;
}

#endif /* ERUI_VECTOR_CACHE_NODES > 0 */

int main(void)
{
    int drawing_count = DEFAULT_DRAWINGS;
    const char* const drawings_text = getenv("ER_VECTOR_PREPARE_DRAWINGS");
    if (drawings_text && atoi(drawings_text) > 0)
        drawing_count = atoi(drawings_text);

    if (check_random_drawings(drawing_count) != EXIT_SUCCESS)
        return EXIT_FAILURE;
#if ERUI_VECTOR_CACHE_NODES > 0
    if (check_prepared_then_moved(40, 0U) != EXIT_SUCCESS || check_prepared_then_moved(SCREEN + 100, 1U) != EXIT_SUCCESS
        || check_hidden_left_alone() != EXIT_SUCCESS || check_never_evicts() != EXIT_SUCCESS
        || check_changing_drawing() != EXIT_SUCCESS || check_held_finger() != EXIT_SUCCESS)
        return EXIT_FAILURE;
#else
    (void)add_svg;
    (void)scene_root;
    (void)pause;
    (void)s_expected;
#endif
    er_reset();
    printf("vector prepare: ok\n");
    return EXIT_SUCCESS;
}
