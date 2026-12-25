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
#include "er_scene.h"
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PASS "\033[32mPASS\033[0m"
#define FAIL "\033[31mFAIL\033[0m"
#define OPACITY_OPAQUE 255U

#define ASSERT(condition)                                                                                              \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            fprintf(stderr, "  " FAIL " %s:%d  %s\n", __FILE__, __LINE__, #condition);                                 \
            g_failures++;                                                                                              \
        }                                                                                                              \
    } while (0)

#define ASSERT_EQ(actual, expected)                                                                                    \
    do                                                                                                                 \
    {                                                                                                                  \
        if ((actual) != (expected))                                                                                    \
        {                                                                                                              \
            fprintf(                                                                                                   \
                stderr, "  " FAIL " %s:%d  expected %d got %d\n", __FILE__, __LINE__, (int)(expected), (int)(actual)); \
            g_failures++;                                                                                              \
        }                                                                                                              \
    } while (0)

#define ASSERT_FLOAT_NEAR(actual, expected, epsilon)                                                                   \
    do                                                                                                                 \
    {                                                                                                                  \
        float _actual = (float)(actual), _expected = (float)(expected), _epsilon = (float)(epsilon);                   \
        float _diff = _actual - _expected;                                                                             \
        if (_diff < 0.0f)                                                                                              \
            _diff = -_diff;                                                                                            \
        if (_diff > _epsilon)                                                                                          \
        {                                                                                                              \
            fprintf(stderr,                                                                                            \
                    "  " FAIL " %s:%d  expected %.4f near %.4f (eps %.4f)\n",                                          \
                    __FILE__,                                                                                          \
                    __LINE__,                                                                                          \
                    (double)_expected,                                                                                 \
                    (double)_actual,                                                                                   \
                    (double)_epsilon);                                                                                 \
            g_failures++;                                                                                              \
        }                                                                                                              \
    } while (0)

/** @brief Maximum fill_rect calls captured in one test. */
#define MAX_FILL_RECORDS 512

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Records one fill_rect call received by the test backend.
 */
typedef struct
{
    int x;
    int y;
    int width;
    int height;
    uint32_t color;
} FillRecord;

/**
 * @brief Test backend context — captures fill_rect calls.
 */
typedef struct
{
    FillRecord fills[MAX_FILL_RECORDS];
    int fill_count;
} TestCtx;

/**
 * @brief Accumulates ER_EVENT_SCROLL callbacks.
 */
typedef struct
{
    int count;
    float last_x;
    float last_y;
} ScrollRecord;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static int g_failures = 0;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — backend stubs
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief fill_rect backend that records each call.
 *
 * @param[in] argb    Fill color.
 * @param[in] x       Left edge.
 * @param[in] y       Top edge.
 * @param[in] width   Width.
 * @param[in] height  Height.
 * @param[in] ctx     Pointer to TestCtx.
 */
static void fill_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    TestCtx* test_context = (TestCtx*)ctx;
    if (test_context->fill_count < MAX_FILL_RECORDS)
    {
        FillRecord* fill = &test_context->fills[test_context->fill_count++];
        fill->x = x;
        fill->y = y;
        fill->width = width;
        fill->height = height;
        fill->color = argb;
    }
}

/**
 * @brief copy_rect backend stub — no-op.
 *
 * @param[in] source  Unused.
 * @param[in] stride  Unused.
 * @param[in] x       Unused.
 * @param[in] y       Unused.
 * @param[in] width   Unused.
 * @param[in] height  Unused.
 * @param[in] ctx     Unused.
 */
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

/**
 * @brief blend_rect backend stub — no-op.
 *
 * @param[in] source  Unused.
 * @param[in] stride  Unused.
 * @param[in] alpha   Unused.
 * @param[in] x       Unused.
 * @param[in] y       Unused.
 * @param[in] width   Unused.
 * @param[in] height  Unused.
 * @param[in] ctx     Unused.
 */
static void blend_cb(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)stride;
    (void)alpha;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Initialises a test backend and resets the TestCtx.
 *
 * @param[in,out] test_context  Test context to zero.
 * @param[out]    backend       Backend struct to fill.
 */
static void setup_backend(TestCtx* test_context, ERBackend* backend)
{
    memset(test_context, 0, sizeof(*test_context));
    memset(backend, 0, sizeof(*backend));
    backend->fill_rect = fill_cb;
    backend->copy_rect = copy_cb;
    backend->blend_rect = blend_cb;
    backend->context = test_context;
    er_set_backend(backend);
}

/**
 * @brief Returns a zero-initialised ERProps with all layout fields set to ER_LAYOUT_AUTO.
 *
 * @return Fully-auto ERProps ready to have specific fields overwritten.
 */
static ERProps make_props(void)
{
    ERProps props;
    memset(&props, 0, sizeof(props));
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = props.height = ER_LAYOUT_AUTO;
    props.min_width = props.max_width = ER_LAYOUT_AUTO;
    props.min_height = props.max_height = ER_LAYOUT_AUTO;
    props.padding = ER_LAYOUT_AUTO;
    props.padding_left = props.padding_top = props.padding_right = props.padding_bottom = ER_LAYOUT_AUTO;
    props.margin = ER_LAYOUT_AUTO;
    props.margin_left = props.margin_top = props.margin_right = props.margin_bottom = ER_LAYOUT_AUTO;
    props.gap = props.row_gap = props.column_gap = ER_LAYOUT_AUTO;
    props.flex_basis = ER_LAYOUT_AUTO;
    props.flex_direction = ER_FLEX_COLUMN;
    props.align_items = ER_ALIGN_STRETCH;
    props.align_self = ER_ALIGN_AUTO;
    props.justify_content = ER_JUSTIFY_FLEX_START;
    props.opacity = OPACITY_OPAQUE; /* fully opaque so nodes are visible to hit-testing */
    return props;
}

/**
 * @brief ER_EVENT_SCROLL callback that stores the offset in a ScrollRecord.
 *
 * @param[in] node  Scrolled node (unused).
 * @param[in] data  Event payload.
 * @param[in] user  Pointer to ScrollRecord.
 */
static void on_scroll(ERNode* node, const EREventData* data, void* user)
{
    (void)node;
    ScrollRecord* record = (ScrollRecord*)user;
    record->count++;
    record->last_x = data->scroll_x;
    record->last_y = data->scroll_y;
}

/**
 * @brief ER_EVENT_MOMENTUM_SCROLL_END callback that stores the resting offset in a ScrollRecord.
 *
 * @param[in] node  Scrolled node (unused).
 * @param[in] data  Event payload.
 * @param[in] user  Pointer to ScrollRecord.
 */
static void on_scroll_end(ERNode* node, const EREventData* data, void* user)
{
    on_scroll(node, data, user);
}

/**
 * @brief Returns 1 when any recorded fill intersects (pixel_x, pixel_y) with the given color.
 *
 * @param[in] test_context  Test context holding fill records.
 * @param[in] pixel_x       X coordinate to test.
 * @param[in] pixel_y       Y coordinate to test.
 * @param[in] color         ARGB8888 color to match (0 = any).
 *
 * @return 1 if found, 0 otherwise.
 */
static int fill_covers(const TestCtx* test_context, int pixel_x, int pixel_y, uint32_t color)
{
    for (int fill_index = 0; fill_index < test_context->fill_count; fill_index++)
    {
        const FillRecord* fill = &test_context->fills[fill_index];
        if (color != 0U && fill->color != color)
            continue;
        if (pixel_x >= fill->x && pixel_x < fill->x + fill->width && pixel_y >= fill->y
            && pixel_y < fill->y + fill->height)
            return 1;
    }
    return 0;
}

/**
 * @brief Builds a vertical-scroll scene with a 200×200 viewport and 300 px of content.
 *
 *  Root (200 × 400, flex-col)
 *    ScrollView (200 × 200, overflow:scroll)
 *      child0 (200 × 100, red)
 *      child1 (200 × 100, green)
 *      child2 (200 × 100, blue)   ← entirely below the initial viewport
 *
 * @param[out] sv      The created ScrollView node.
 * @param[out] child0  Red child (layout y = 0..100).
 * @param[out] child1  Green child (layout y = 100..200).
 * @param[out] child2  Blue child (layout y = 200..300).
 */
static void build_scene(ERNode** sv, ERNode** child0, ERNode** child1, ERNode** child2)
{
    ERProps props;

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    props = make_props();
    props.width = 200;
    props.height = 400;
    props.background_color = 0xFF101010U;
    er_node_set_props(root, &props);

    *sv = er_node_create(ER_NODE_SCROLL_VIEW);
    props = make_props();
    props.width = 200;
    props.height = 200;
    props.overflow = ER_OVERFLOW_SCROLL;
    props.background_color = 0xFF202020U;
    er_node_set_props(*sv, &props);

    *child0 = er_node_create(ER_NODE_VIEW);
    props = make_props();
    props.width = 200;
    props.height = 100;
    props.background_color = 0xFFFF0000U;
    er_node_set_props(*child0, &props);

    *child1 = er_node_create(ER_NODE_VIEW);
    props = make_props();
    props.width = 200;
    props.height = 100;
    props.background_color = 0xFF00FF00U;
    er_node_set_props(*child1, &props);

    *child2 = er_node_create(ER_NODE_VIEW);
    props = make_props();
    props.width = 200;
    props.height = 100;
    props.background_color = 0xFF0000FFU;
    er_node_set_props(*child2, &props);

    er_tree_append_child(root, *sv);
    er_tree_append_child(*sv, *child0);
    er_tree_append_child(*sv, *child1);
    er_tree_append_child(*sv, *child2);

    er_tree_set_root(root);
    er_commit();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — test cases
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Sends one touch-move and dispatches it, standing in for a host frame.
 *
 * er_touch() coalesces moves to the newest one per finger and dispatches that one at
 * the frame boundary, so a test that wants each move observed has to mark the boundary the way a host
 * loop does — er_commit() and the JS pump both flush, and er_flush_touch() is that same
 * flush on its own.
 *
 * @param[in] x  X coordinate of the move.
 * @param[in] y  Y coordinate of the move.
 */
static void touch_move(int x, int y)
{
    er_touch(0, ER_TOUCH_MOVE, x, y);
    er_flush_touch();
}

/**
 * @brief Negative offsets are clamped to zero and do not fire ER_EVENT_SCROLL.
 */
static void test_offset_clamp_negative(void)
{
    printf("test_offset_clamp_negative\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    /* Offset starts at 0. Setting it to negative should leave it at 0. */
    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);
    er_scroll_view_set_offset(scroll_view, -10.0f, -10.0f);
    ASSERT_EQ(record.count, 0); /* no change → no event */
}

/**
 * @brief Offsets beyond the scrollable range are clamped to content_size - viewport_size.
 */
static void test_offset_clamp_max(void)
{
    printf("test_offset_clamp_max\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);
    /* content_h = 300, viewport_h = 200  →  max_y = 100 */

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);
    er_scroll_view_set_offset(scroll_view, 0.0f, 999.0f);
    ASSERT_EQ(record.count, 1);
    ASSERT_FLOAT_NEAR(record.last_y, 100.0f, 0.01f);
}

/**
 * @brief ER_EVENT_SCROLL fires with the correct values and deduplicated (no double-fire).
 */
static void test_scroll_event_dedup(void)
{
    printf("test_scroll_event_dedup\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_scroll_view_set_offset(scroll_view, 0.0f, 50.0f);
    ASSERT_EQ(record.count, 1);
    ASSERT_FLOAT_NEAR(record.last_y, 50.0f, 0.001f);

    er_scroll_view_set_offset(scroll_view, 0.0f, 50.0f); /* same value */
    ASSERT_EQ(record.count, 1);                          /* must not fire again */
}

/**
 * @brief A step that stays within the same whole pixel repaints nothing, but still reports the scroll.
 *
 * Content is placed at the whole-pixel offset, so 10.0 -> 10.4 -> 10.9 draws the same frame three times;
 * crossing into pixel 11 must repaint again.
 */
static void test_subpixel_step_repaints_nothing(void)
{
    printf("test_subpixel_step_repaints_nothing\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);
    er_commit();

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_scroll_view_set_offset(scroll_view, 0.0f, 10.0f);
    er_commit();

    er_scroll_view_set_offset(scroll_view, 0.0f, 10.4f);
    test_context.fill_count = 0;
    er_commit();
    ASSERT_EQ(test_context.fill_count, 0);
    ASSERT_EQ(record.count, 2);
    ASSERT_FLOAT_NEAR(record.last_y, 10.4f, 0.001f);

    er_scroll_view_set_offset(scroll_view, 0.0f, 10.9f);
    test_context.fill_count = 0;
    er_commit();
    ASSERT_EQ(test_context.fill_count, 0);

    er_scroll_view_set_offset(scroll_view, 0.0f, 11.2f);
    test_context.fill_count = 0;
    er_commit();
    ASSERT(test_context.fill_count > 0);
}

/**
 * @brief A NaN offset leaves that axis where it is; the other axis still scrolls.
 */
static void test_nan_offset_keeps_axis(void)
{
    printf("test_nan_offset_keeps_axis\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_scroll_view_set_offset(scroll_view, 0.0f, 40.0f);
    er_scroll_view_set_offset(scroll_view, 0.0f, NAN);
    ASSERT_EQ(record.count, 1); /* nothing changed: no second event */

    er_scroll_view_set_offset(scroll_view, NAN, 60.0f);
    ASSERT_EQ(record.count, 2);
    ASSERT_FLOAT_NEAR(record.last_x, 0.0f, 0.001f);
    ASSERT_FLOAT_NEAR(record.last_y, 60.0f, 0.001f);
    er_commit();
}

/**
 * @brief The getter reports the clamped offset and the scroll range, and refuses a node that does not scroll.
 */
static void test_get_offset(void)
{
    printf("test_get_offset\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);
    /* content_h = 300, viewport_h = 200  →  max_y = 100 */

    ERScrollOffset offset = {0};
    ASSERT(er_scroll_view_get_offset(scroll_view, &offset));
    ASSERT_FLOAT_NEAR(offset.x, 0.0f, 0.001f);
    ASSERT_FLOAT_NEAR(offset.y, 0.0f, 0.001f);
    ASSERT_FLOAT_NEAR(offset.max_x, 0.0f, 0.001f);
    ASSERT_FLOAT_NEAR(offset.max_y, 100.0f, 0.001f);

    er_scroll_view_set_offset(scroll_view, 0.0f, 999.0f);
    ASSERT(er_scroll_view_get_offset(scroll_view, &offset));
    ASSERT_FLOAT_NEAR(offset.y, 100.0f, 0.001f);

    ASSERT(!er_scroll_view_get_offset(first_child, &offset));
    ASSERT(!er_scroll_view_get_offset(NULL, &offset));
    ASSERT(!er_scroll_view_get_offset(scroll_view, NULL));
    er_commit();
}

/**
 * @brief Scrolled-out children are clipped and produce no fill inside the viewport.
 *
 * After scrolling down 100 px child0 (red, layout y=0..100) maps to screen y=-100..0.
 * The active clip rect is [0,0,200,200] so no red pixels land in the viewport area.
 */
static void test_clip_hides_scrolled_out(void)
{
    printf("test_clip_hides_scrolled_out\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    er_scroll_view_set_offset(scroll_view, 0.0f, 100.0f);
    test_context.fill_count = 0;
    er_commit();

    /* No red fill should appear anywhere within the viewport (y < 200). */
    for (int pixel_y = 0; pixel_y < 200; pixel_y++)
    {
        for (int pixel_x = 0; pixel_x < 200; pixel_x++)
        {
            ASSERT(!fill_covers(&test_context, pixel_x, pixel_y, 0xFFFF0000U));
        }
    }
}

/**
 * @brief Scrolled-in children produce fill calls within the viewport after scrolling.
 *
 * After scrolling 100 px child2 (blue, layout y=200..300) maps to screen y=100..200
 * and must produce at least one fill inside [0,100,200,200].
 */
static void test_clip_shows_scrolled_in(void)
{
    printf("test_clip_shows_scrolled_in\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    er_scroll_view_set_offset(scroll_view, 0.0f, 100.0f);
    test_context.fill_count = 0;
    er_commit();

    int found = 0;
    for (int pixel_y = 100; pixel_y < 200 && !found; pixel_y++)
        for (int pixel_x = 0; pixel_x < 200 && !found; pixel_x++)
            found = fill_covers(&test_context, pixel_x, pixel_y, 0xFF0000FFU);
    ASSERT(found);
}

/**
 * @brief A vertical pan gesture that exceeds the slop threshold claims the ScrollView
 *        and advances the scroll offset.
 */
static void test_gesture_claims_scroll_view(void)
{
    printf("test_gesture_claims_scroll_view\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    /* Touch child0 area and drag upward 10 px (> 5 px slop). */
    er_touch(0, ER_TOUCH_DOWN, 100, 50);
    touch_move(100, 44); /* 6 px above slop */
    er_touch(0, ER_TOUCH_UP, 100, 44);

    /* Offset must have increased (upward swipe → scroll down). */
    ASSERT(record.count > 0);
    ASSERT(record.last_y > 0.0f);
}

/**
 * @brief After touch-up the scroll offset continues advancing due to momentum.
 */
static void test_momentum_advances_offset(void)
{
    printf("test_momentum_advances_offset\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    /* Fast upward drag to build velocity. */
    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(16U);
    touch_move(100, 80); /* -20 px in 16 ms */
    er_touch(0, ER_TOUCH_UP, 100, 80);

    const float offset_at_release = record.last_y;

    /* One more tick should push offset further via momentum. */
    er_tick(16U);

    ASSERT(record.last_y > offset_at_release);
}

/**
 * @brief A release reported a frame after the last move, at the same point, keeps the fling.
 */
static void test_momentum_survives_late_release(void)
{
    printf("test_momentum_survives_late_release\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_touch(0, ER_TOUCH_DOWN, 100, 150);
    er_tick(30U);
    touch_move(100, 120);
    er_tick(30U);
    touch_move(100, 90);
    er_tick(30U);
    er_touch(0, ER_TOUCH_UP, 100, 90);

    const float offset_at_release = record.last_y;
    er_tick(30U);
    ASSERT(record.last_y > offset_at_release);
}

/**
 * @brief A finger that rests before it lifts flings nothing.
 */
static void test_rest_before_release_stops(void)
{
    printf("test_rest_before_release_stops\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    /* A slow drag, so the content is still short of its end when the finger lifts. */
    er_touch(0, ER_TOUCH_DOWN, 100, 120);
    er_tick(30U);
    touch_move(100, 112);
    for (int frame_index = 0; frame_index < 10; frame_index++)
        er_tick(30U); /* the finger holds still for 300 ms */
    er_touch(0, ER_TOUCH_UP, 100, 112);

    const float offset_at_release = record.last_y;
    ASSERT(offset_at_release < 100.0f);
    er_tick(30U);
    er_tick(30U);
    ASSERT(record.last_y == offset_at_release);
}

/**
 * @brief A release at a new point measures the speed again.
 */
static void test_release_at_new_point_measures_speed(void)
{
    printf("test_release_at_new_point_measures_speed\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_touch(0, ER_TOUCH_DOWN, 100, 120);
    er_tick(30U);
    touch_move(100, 112);
    for (int frame_index = 0; frame_index < 5; frame_index++)
        er_tick(30U);
    er_touch(0, ER_TOUCH_UP, 100, 142); /* 150 ms later, back the other way */

    const float offset_at_release = record.last_y;
    er_tick(30U);
    ASSERT(record.last_y < offset_at_release);
}

/**
 * @brief Content stays under a finger that stops moving but does not lift.
 */
static void test_held_finger_holds_content(void)
{
    printf("test_held_finger_holds_content\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_touch(0, ER_TOUCH_DOWN, 100, 150);
    er_tick(30U);
    touch_move(100, 120);
    for (int frame_index = 0; frame_index < 10; frame_index++)
    {
        er_tick(30U);
        ASSERT_FLOAT_NEAR(record.last_y, 30.0f, 0.01f);
    }
    er_touch(0, ER_TOUCH_UP, 100, 120);
}

/**
 * @brief A touch cancelled after the finger rested flings nothing.
 */
static void test_cancel_after_rest_stops(void)
{
    printf("test_cancel_after_rest_stops\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_touch(0, ER_TOUCH_DOWN, 100, 150);
    er_tick(30U);
    touch_move(100, 120);
    for (int frame_index = 0; frame_index < 10; frame_index++)
        er_tick(30U);
    er_touch(0, ER_TOUCH_CANCEL, 100, 120);
    er_tick(30U);
    er_tick(30U);
    ASSERT_FLOAT_NEAR(record.last_y, 30.0f, 0.01f);
}

/**
 * @brief ER_EVENT_PRESS callback that counts presses.
 *
 * @param[in] node  Pressed node (unused).
 * @param[in] data  Event payload (unused).
 * @param[in] user  Pointer to the count.
 */
static void count_press(ERNode* node, const EREventData* data, void* user)
{
    (void)node;
    (void)data;
    (*(int*)user)++;
}

/**
 * @brief Drags the content up and lets go, so it coasts.
 *
 * @param[in] distance     Length of the drag in pixels.
 * @param[in] duration_ms  Time the drag takes.
 */
static void fling_content(int distance, uint32_t duration_ms)
{
    er_touch(0, ER_TOUCH_DOWN, 100, 150);
    er_tick(duration_ms);
    touch_move(100, 150 - distance);
    er_touch(0, ER_TOUCH_UP, 100, 150 - distance);
}

/**
 * @brief A touch on coasting content stops it and presses nothing; the next tap presses.
 */
static void test_touch_stops_coasting_content(void)
{
    printf("test_touch_stops_coasting_content\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);
    int press_count = 0;
    er_event_set(second_child, ER_EVENT_PRESS, count_press, &press_count);

    ScrollRecord ended = {0};
    er_event_set(scroll_view, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    fling_content(20, 30U);
    er_tick(30U);
    const float offset_at_touch = record.last_y;
    ASSERT(offset_at_touch > 20.0f);

    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(30U);
    er_touch(0, ER_TOUCH_UP, 100, 100);
    er_tick(30U);
    er_tick(30U);
    ASSERT_FLOAT_NEAR(record.last_y, offset_at_touch, 0.01f);
    ASSERT_EQ(press_count, 0);
    ASSERT_EQ(ended.count, 1);

    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(30U);
    er_touch(0, ER_TOUCH_UP, 100, 100);
    ASSERT_EQ(press_count, 1);
}

/**
 * @brief A finger that stops coasting content can drag it on from there.
 */
static void test_caught_content_follows_finger(void)
{
    printf("test_caught_content_follows_finger\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);
    int press_count = 0;
    er_event_set(second_child, ER_EVENT_PRESS, count_press, &press_count);

    fling_content(20, 30U);
    er_tick(30U);
    const float offset_at_touch = record.last_y;

    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(30U);
    touch_move(100, 90);
    ASSERT_FLOAT_NEAR(record.last_y, offset_at_touch + 10.0f, 0.01f);

    er_touch(0, ER_TOUCH_UP, 100, 90);
    er_tick(30U);
    ASSERT(record.last_y > offset_at_touch + 10.0f);
    ASSERT_EQ(press_count, 0);
}

/**
 * @brief A tap on content that has all but stopped stops it and still presses.
 */
static void test_tap_on_slow_content_presses(void)
{
    printf("test_tap_on_slow_content_presses\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);
    int press_count = 0;
    er_event_set(second_child, ER_EVENT_PRESS, count_press, &press_count);

    fling_content(6, 60U);
    for (int frame_index = 0; frame_index < 15; frame_index++)
        er_tick(30U);
    const float offset_at_touch = record.last_y;

    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(30U);
    er_touch(0, ER_TOUCH_UP, 100, 100);
    er_tick(30U);
    ASSERT_FLOAT_NEAR(record.last_y, offset_at_touch, 0.001f);
    ASSERT_EQ(press_count, 1);
}

/**
 * @brief A second finger on content the first is dragging does not take it.
 */
static void test_second_finger_leaves_drag_alone(void)
{
    printf("test_second_finger_leaves_drag_alone\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);
    int press_count = 0;
    er_event_set(second_child, ER_EVENT_PRESS, count_press, &press_count);

    er_touch(0, ER_TOUCH_DOWN, 100, 150);
    er_tick(30U);
    touch_move(100, 130);
    er_touch(1, ER_TOUCH_DOWN, 50, 100);
    er_tick(30U);
    er_touch(1, ER_TOUCH_UP, 50, 100);
    ASSERT_EQ(press_count, 1);

    touch_move(100, 110);
    ASSERT_FLOAT_NEAR(record.last_y, 40.0f, 0.01f);
    er_touch(0, ER_TOUCH_UP, 100, 110);
    er_tick(30U);
    ASSERT(record.last_y > 40.0f);
}

/**
 * @brief Drags content that has nowhere to go, then taps before the next tick, and checks the tap presses.
 *
 * @param[in] child_height  Height of each of the three children.
 * @param[in] offset        Scroll offset to start from.
 * @param[in] distance_x    Length of the drag to the left.
 * @param[in] distance_y    Length of the drag upward.
 */
static void check_tap_after_stuck_drag(int16_t child_height, float offset, int distance_x, int distance_y)
{
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    int press_count = 0;
    ERNode* children[] = {first_child, second_child, third_child};
    for (int child_index = 0; child_index < 3; child_index++)
    {
        ERProps props = make_props();
        props.width = 200;
        props.height = child_height;
        er_node_set_props(children[child_index], &props);
        er_event_set(children[child_index], ER_EVENT_PRESS, count_press, &press_count);
    }
    er_commit();
    er_scroll_view_set_offset(scroll_view, 0.0f, offset);

    er_touch(0, ER_TOUCH_DOWN, 150, 140);
    er_tick(16U);
    touch_move(150 - distance_x, 140 - distance_y);
    er_touch(0, ER_TOUCH_UP, 150 - distance_x, 140 - distance_y);

    press_count = 0; /* only the tap counts */
    er_touch(0, ER_TOUCH_DOWN, 100, 75);
    er_touch(0, ER_TOUCH_UP, 100, 75);
    ASSERT_EQ(press_count, 1);
}

/**
 * @brief A drag that can't move the content leaves nothing for the next touch to stop, so a tap presses.
 */
static void test_tap_after_stuck_drag_presses(void)
{
    printf("test_tap_after_stuck_drag_presses\n");
    check_tap_after_stuck_drag(50, 0.0f, 0, 40);    /* content that fits */
    check_tap_after_stuck_drag(100, 0.0f, 40, 0);   /* sideways on a vertical list */
    check_tap_after_stuck_drag(100, 100.0f, 0, 40); /* past the end */
    check_tap_after_stuck_drag(100, 0.0f, 0, -40);  /* past the start */
}

/**
 * @brief Momentum velocity decays to zero and the scroll offset stabilises.
 */
static void test_momentum_decays(void)
{
    printf("test_momentum_decays\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord record = {0};
    er_event_set(scroll_view, ER_EVENT_SCROLL, on_scroll, &record);

    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(16U);
    touch_move(100, 70); /* 30 px drag */
    er_touch(0, ER_TOUCH_UP, 100, 70);

    /* Tick many frames; offset must eventually stop changing. */
    float previous_y = record.last_y;
    int settled = 0;
    for (int frame_index = 0; frame_index < 600 && !settled; frame_index++)
    {
        er_tick(16U);
        if (record.last_y == previous_y)
            settled = 1;
        previous_y = record.last_y;
    }
    ASSERT(settled);
}

/**
 * @brief Builds a pager: a 200×200 horizontal ScrollView over pages of one colour each.
 *
 * @param[in] page_count  Pages to build, each @p page_width wide.
 * @param[in] page_width  Width of a page in pixels.
 * @param[in] paging      Whether the ScrollView sets pagingEnabled.
 * @param[in] interval    Its snapToInterval, or 0.
 *
 * @return The ScrollView.
 */
static ERNode* build_pager(int page_count, int16_t page_width, bool paging, uint16_t interval)
{
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = make_props();
    props.width = 200;
    props.height = 400;
    er_node_set_props(root, &props);

    ERNode* pager = er_node_create(ER_NODE_SCROLL_VIEW);
    props = make_props();
    props.width = 200;
    props.height = 200;
    props.overflow = ER_OVERFLOW_SCROLL;
    props.flex_direction = ER_FLEX_ROW;
    props.paging_enabled = paging ? 1U : 0U;
    props.snap_to_interval = interval;
    er_node_set_props(pager, &props);
    er_tree_append_child(root, pager);

    for (int page_index = 0; page_index < page_count; page_index++)
    {
        ERNode* page = er_node_create(ER_NODE_VIEW);
        props = make_props();
        props.width = page_width;
        props.height = 200;
        props.background_color = 0xFF000000U | (uint32_t)(0x40 * (page_index + 1));
        er_node_set_props(page, &props);
        er_tree_append_child(pager, page);
    }

    er_tree_set_root(root);
    er_commit();
    return pager;
}

/**
 * @brief Drags the pager's content left by @p distance pixels over @p frames frames, then lifts.
 *
 * @param[in] distance  Pixels the finger travels left; negative drags right.
 * @param[in] frames    16 ms frames the drag is spread over.
 */
static void drag_pager(int distance, int frames)
{
    er_touch(0, ER_TOUCH_DOWN, 150, 100);
    for (int frame_index = 1; frame_index <= frames; frame_index++)
    {
        er_tick(16U);
        touch_move(150 - distance * frame_index / frames, 100);
    }
    er_touch(0, ER_TOUCH_UP, 150 - distance, 100);
}

/**
 * @brief Runs 16 ms frames until the engine has had @p milliseconds to settle.
 *
 * @param[in] milliseconds  Time to run.
 */
static void run_frames(uint32_t milliseconds)
{
    for (uint32_t elapsed = 0U; elapsed < milliseconds; elapsed += 16U)
        er_tick(16U);
}

/**
 * @brief Reads a ScrollView's horizontal offset.
 *
 * @param[in] scroll_view  ScrollView to read.
 *
 * @return Its scroll offset X.
 */
static float offset_x(const ERNode* scroll_view)
{
    ERScrollOffset offset = {0};
    er_scroll_view_get_offset(scroll_view, &offset);
    return offset.x;
}

/**
 * @brief A slow drag of less than half a page returns to the page it began on, and reports the rest once.
 */
static void test_paging_short_drag_returns(void)
{
    printf("test_paging_short_drag_returns\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode* pager = build_pager(3, 200, true, 0U);
    ScrollRecord ended = {0};
    er_event_set(pager, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    drag_pager(60, 30);
    ASSERT_FLOAT_NEAR(offset_x(pager), 60.0f, 0.5f);
    ASSERT_EQ(ended.count, 0);

    run_frames(160U);
    ASSERT(offset_x(pager) > 0.0f && offset_x(pager) < 60.0f);
    ASSERT_EQ(ended.count, 0);

    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 0.0f, 0.001f);
    ASSERT_EQ(ended.count, 1);
    ASSERT_FLOAT_NEAR(ended.last_x, 0.0f, 0.001f);

    run_frames(400U);
    ASSERT_EQ(ended.count, 1);
}

/**
 * @brief A slow drag past half a page settles on the next page.
 */
static void test_paging_long_drag_advances(void)
{
    printf("test_paging_long_drag_advances\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode* pager = build_pager(3, 200, true, 0U);
    ScrollRecord ended = {0};
    er_event_set(pager, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    drag_pager(130, 60);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);
    ASSERT_EQ(ended.count, 1);
    ASSERT_FLOAT_NEAR(ended.last_x, 200.0f, 0.001f);
}

/**
 * @brief A flick turns one page however short it was, and never more than one however fast.
 */
static void test_paging_flick_turns_one_page(void)
{
    printf("test_paging_flick_turns_one_page\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode* pager = build_pager(4, 200, true, 0U);
    ScrollRecord ended = {0};
    er_event_set(pager, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    drag_pager(40, 2); /* 1.25 px/ms */
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);
    ASSERT_EQ(ended.count, 1);

    drag_pager(-40, 2); /* and back */
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 0.0f, 0.001f);
    ASSERT_EQ(ended.count, 2);

    /* The finger rests for a frame before it lifts: still a flick. */
    er_touch(0, ER_TOUCH_DOWN, 150, 100);
    er_tick(16U);
    touch_move(130, 100);
    er_tick(16U);
    touch_move(110, 100);
    er_tick(16U);
    er_touch(0, ER_TOUCH_UP, 110, 100);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);

    /* A long rest is not. */
    er_touch(0, ER_TOUCH_DOWN, 150, 100);
    er_tick(16U);
    touch_move(130, 100);
    er_tick(16U);
    touch_move(110, 100);
    run_frames(320U);
    er_touch(0, ER_TOUCH_UP, 110, 100);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);
}

/**
 * @brief snapToInterval settles on multiples of the interval, and on the end of the content.
 */
static void test_snap_to_interval(void)
{
    printf("test_snap_to_interval\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    /* Five 90 px cards in a 200 px viewport: the range is 250, the snap points 0, 90, 180 and 250. */
    ERNode* pager = build_pager(5, 90, false, 90U);

    drag_pager(50, 30);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 90.0f, 0.001f);

    drag_pager(30, 30);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 90.0f, 0.001f);

    drag_pager(40, 2);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 180.0f, 0.001f);

    drag_pager(60, 30);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 250.0f, 0.001f);

    drag_pager(-20, 30);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 250.0f, 0.001f);

    drag_pager(-50, 30);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 180.0f, 0.001f);
}

/**
 * @brief A finger landing on a settling pager takes the content where it is.
 */
static void test_drag_takes_over_settle(void)
{
    printf("test_drag_takes_over_settle\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode* pager = build_pager(3, 200, true, 0U);
    ScrollRecord ended = {0};
    er_event_set(pager, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    drag_pager(130, 60);
    run_frames(64U);
    const float caught_at = offset_x(pager);
    ASSERT(caught_at > 130.0f && caught_at < 200.0f);

    er_touch(0, ER_TOUCH_DOWN, 150, 100);
    er_tick(16U);
    touch_move(140, 100);
    const float held_at = offset_x(pager);
    run_frames(160U);
    ASSERT_FLOAT_NEAR(offset_x(pager), held_at, 0.001f);
    ASSERT_EQ(ended.count, 0);

    er_touch(0, ER_TOUCH_UP, 140, 100);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);
    ASSERT_EQ(ended.count, 1);
}

/**
 * @brief An animated scroll eases to its offset and reports the rest once; a plain one jumps and stops it.
 */
static void test_animated_scroll_to(void)
{
    printf("test_animated_scroll_to\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode* pager = build_pager(3, 200, true, 0U);
    ScrollRecord ended = {0};
    er_event_set(pager, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    er_scroll_view_scroll_to(pager, 400.0f, NAN, true);
    ASSERT_FLOAT_NEAR(offset_x(pager), 0.0f, 0.001f);
    run_frames(144U);
    ASSERT(offset_x(pager) > 200.0f && offset_x(pager) < 400.0f);
    ASSERT_EQ(ended.count, 0);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 400.0f, 0.001f);
    ASSERT_EQ(ended.count, 1);
    ASSERT_FLOAT_NEAR(ended.last_x, 400.0f, 0.001f);

    /* Past the end clamps, and a jump part way through takes over. */
    er_scroll_view_scroll_to(pager, -50.0f, NAN, true);
    run_frames(64U);
    er_scroll_view_scroll_to(pager, 200.0f, NAN, false);
    run_frames(400U);
    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);
    ASSERT_EQ(ended.count, 1);
}

/**
 * @brief A drag and its settle only repaint: no frame of either lays the scene out again.
 */
static void test_paging_runs_no_layout(void)
{
    printf("test_paging_runs_no_layout\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode* pager = build_pager(3, 200, true, 0U);
    const uint32_t passes = er_layout_pass_count();

    er_touch(0, ER_TOUCH_DOWN, 150, 100);
    for (int frame_index = 1; frame_index <= 10; frame_index++)
    {
        er_tick(16U);
        er_touch(0, ER_TOUCH_MOVE, 150 - 13 * frame_index, 100);
        er_commit();
    }
    er_touch(0, ER_TOUCH_UP, 20, 100);
    for (int frame_index = 0; frame_index < 30; frame_index++)
    {
        er_tick(16U);
        er_commit();
    }

    ASSERT_FLOAT_NEAR(offset_x(pager), 200.0f, 0.001f);
    ASSERT_EQ(er_layout_pass_count(), passes);
}

/**
 * @brief ER_EVENT_MOMENTUM_SCROLL_END callback that eases the content back to the top, the first time only.
 *
 * @param[in] node  ScrollView that came to rest.
 * @param[in] data  Event data carrying the resting offset.
 * @param[in] user  ScrollRecord to store it in.
 */
static void on_scroll_end_return_to_top(ERNode* node, const EREventData* data, void* user)
{
    ScrollRecord* record = (ScrollRecord*)user;
    on_scroll(node, data, user);
    if (record->count == 1)
        er_scroll_view_scroll_to(node, 0.0f, 0.0f, true);
}

/**
 * @brief A scroll started from the momentum-end handler runs and reports its own rest.
 */
static void test_scroll_started_at_momentum_end_runs(void)
{
    printf("test_scroll_started_at_momentum_end_runs\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord ended = {0};
    er_event_set(scroll_view, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end_return_to_top, &ended);

    fling_content(20, 30U);
    run_frames(8000U);
    ASSERT_EQ(ended.count, 2);
    ASSERT_FLOAT_NEAR(ended.last_y, 0.0f, 0.01f);

    /* Idle frames after the rest report nothing more. */
    run_frames(500U);
    ASSERT_EQ(ended.count, 2);
}

/**
 * @brief A ScrollView that coasts reports its rest once, when the fling has run out.
 */
static void test_momentum_end_fires_once(void)
{
    printf("test_momentum_end_fires_once\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view, &first_child, &second_child, &third_child);

    ScrollRecord ended = {0};
    er_event_set(scroll_view, ER_EVENT_MOMENTUM_SCROLL_END, on_scroll_end, &ended);

    er_touch(0, ER_TOUCH_DOWN, 100, 100);
    er_tick(16U);
    touch_move(100, 95);
    er_touch(0, ER_TOUCH_UP, 100, 95);
    ASSERT_EQ(ended.count, 0);
    er_tick(16U);
    ASSERT_EQ(ended.count, 0);

    run_frames(8000U);
    ASSERT_EQ(ended.count, 1);

    ERScrollOffset offset = {0};
    er_scroll_view_get_offset(scroll_view, &offset);
    ASSERT_FLOAT_NEAR(ended.last_y, offset.y, 0.001f);

    /* A fling into the end of the content rests there at once. */
    er_touch(0, ER_TOUCH_DOWN, 100, 150);
    er_tick(16U);
    touch_move(100, 50);
    er_touch(0, ER_TOUCH_UP, 100, 50);
    run_frames(64U);
    ASSERT_EQ(ended.count, 2);
    ASSERT_FLOAT_NEAR(ended.last_y, 100.0f, 0.001f);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief An unchanged scene settles to zero painting after a scroll, and a row scrolled back into view
 *        is still repainted.
 *
 * HONEST SCOPE: this does NOT reproduce the scrolled-out-footprint leak fixed in compositor.c's damage
 * pre-pass (a moved-but-invisible node re-damaging its old footprint on every commit forever). It was
 * written to guard that fix and does not: it passes with the fix reverted, because this scene is small
 * enough that the scroll commit still reaches first_child and refreshes its last_paint_rect, which clears `moved`
 * before the loop can start.
 *
 * What this DOES guard is worth keeping: an idle scene must not paint, and retiring a footprint must not
 * cost a row its next paint when it scrolls back.
 */
static void test_idle_scene_settles_after_scroll(void)
{
    printf("test_idle_scene_settles_after_scroll\n");
    TestCtx test_context;
    ERBackend backend;
    setup_backend(&test_context, &backend);

    ERNode *scroll_view, *first_child, *second_child, *third_child;
    build_scene(&scroll_view,
                &first_child,
                &second_child,
                &third_child); /* commits once: first_child/second_child painted inside the viewport */

    /* Scroll a full row down: first_child (was y 0..100) moves to y -100..0 — entirely outside the clipper. */
    er_scroll_view_set_offset(scroll_view, 0.0f, 100.0f);
    test_context.fill_count = 0;
    er_commit(); /* first_child is `moved`; its old footprint is unioned once, to erase the trail */

    /* Nothing changes now, so the scene must settle to zero painting. Assert on the BACKEND's fill ops,
     * not on er_get_dirty_rect(): that rect only unions source_dirty nodes the walk actually reached, so
     * a moved-only, pruned node is invisible to it — which is exactly what made this bug so hard to see.
     * An earlier version of this test asserted the rect and passed even with the bug present. */
    test_context.fill_count = 0;
    er_commit();
    ASSERT_EQ(test_context.fill_count, 0);

    /* ...and again, in case the footprint is merely alternating rather than retired. */
    test_context.fill_count = 0;
    er_commit();
    ASSERT_EQ(test_context.fill_count, 0);

    /* Scrolling it back into view must still repaint it: er_mark_dirty_upward marks the SCROLLER
     * source_dirty, so its viewport enters the damage and the walk reaches the child again. Retiring the
     * footprint must not cost the row its next paint. */
    er_scroll_view_set_offset(scroll_view, 0.0f, 0.0f);
    test_context.fill_count = 0;
    er_commit();
    if (test_context.fill_count == 0)
    {
        fprintf(stderr, "  " FAIL " %s:%d  row scrolled back into view was never repainted\n", __FILE__, __LINE__);
        g_failures++;
    }
}

/**
 * @brief Test entry point.
 *
 * @return 0 on success, non-zero when any assertion failed.
 */
int main(void)
{
    test_idle_scene_settles_after_scroll();
    test_offset_clamp_negative();
    test_offset_clamp_max();
    test_scroll_event_dedup();
    test_subpixel_step_repaints_nothing();
    test_nan_offset_keeps_axis();
    test_get_offset();
    test_clip_hides_scrolled_out();
    test_clip_shows_scrolled_in();
    test_gesture_claims_scroll_view();
    test_momentum_advances_offset();
    test_momentum_survives_late_release();
    test_rest_before_release_stops();
    test_release_at_new_point_measures_speed();
    test_held_finger_holds_content();
    test_cancel_after_rest_stops();
    test_touch_stops_coasting_content();
    test_caught_content_follows_finger();
    test_tap_on_slow_content_presses();
    test_second_finger_leaves_drag_alone();
    test_tap_after_stuck_drag_presses();
    test_momentum_decays();
    test_paging_short_drag_returns();
    test_paging_long_drag_advances();
    test_paging_flick_turns_one_page();
    test_snap_to_interval();
    test_drag_takes_over_settle();
    test_animated_scroll_to();
    test_paging_runs_no_layout();
    test_momentum_end_fires_once();
    test_scroll_started_at_momentum_end_runs();

    if (g_failures == 0)
        printf(PASS " all scroll tests passed\n");
    else
        fprintf(stderr, FAIL " %d scroll test(s) failed\n", g_failures);

    return g_failures > 0 ? 1 : 0;
}
