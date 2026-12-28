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
 * er_next_frame_ms() tells a host that sleeps between frames when the next one is due: now while something
 * is waiting to be painted or is moving, a time while only a delay, a held press or the cursor's blink is
 * counting down, and never once the scene is at rest.
 */

#include "er_host.h"
#include "er_scene.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCREEN 200
#define BOX_SIZE 40
#define OPACITY_OPAQUE 255U
#define FRAME_MS 16U
#define SETTLE_FRAMES 64
#define SLIDE_MS 160U
#define SLIDE_DELAY_MS 300U
#define SLIDE_DISTANCE 60.0f
#define DELAY_STEP_MS 100U
#define LONG_PRESS_MS 500U
#define PRESS_STEP_MS 200U
#define BLINK_HALF_MS 500U
#define BLINKS_CHECKED 4
#define INPUT_TOP 100
#define INPUT_HEIGHT 30
#define SCROLL_TOP 140
#define SCROLL_CONTENT_HEIGHT 400
#define SCROLL_TARGET 120.0f

static void noop_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

static void noop_copy(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)stride;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

static void noop_blend(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)alpha;
    noop_copy(source, stride, x, y, width, height, ctx);
}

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

static int fail(const char* message)
{
    fprintf(stderr, "FAIL: %s\n", message);
    return EXIT_FAILURE;
}

static int s_long_presses = 0;

static void count_long_press(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    (void)user_data;
    s_long_presses++;
}

static ERProps placed(int top, int width, int height, uint32_t color)
{
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = 0;
    props.top = top;
    props.width = width;
    props.height = height;
    props.background_color = color;
    return props;
}

/** @brief Runs frames as a host does until none is due now. Returns the wait, or 0 if one stayed due. */
static uint32_t run_until_waiting(void)
{
    for (int frame = 0; frame < SETTLE_FRAMES; frame++)
    {
        er_commit();
        er_tick(FRAME_MS);
        const uint32_t wait_ms = er_next_frame_ms();
        if (wait_ms > 0U)
            return wait_ms;
    }
    return 0U;
}

int main(void)
{
    ERBackend backend = {0};
    backend.fill_rect = noop_fill;
    backend.copy_rect = noop_copy;
    backend.blend_rect = noop_blend;
    er_set_backend(&backend);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = SCREEN;
    root_props.height = SCREEN;
    root_props.background_color = 0xFFFFFFFFU;
    er_node_set_props(root, &root_props);

    ERNode* box = er_node_create(ER_NODE_VIEW);
    ERProps box_props = placed(0, BOX_SIZE, BOX_SIZE, 0xFF3366FFU);
    er_node_set_props(box, &box_props);
    er_tree_append_child(root, box);
    er_event_set(box, ER_EVENT_LONG_PRESS, count_long_press, NULL);

    ERNode* input = er_node_create(ER_NODE_TEXT_INPUT);
    ERProps input_props = placed(INPUT_TOP, SCREEN, INPUT_HEIGHT, 0xFFEEEEEEU);
    er_node_set_props(input, &input_props);
    er_tree_append_child(root, input);

    ERNode* scroll_view = er_node_create(ER_NODE_SCROLL_VIEW);
    ERProps scroll_props = placed(SCROLL_TOP, SCREEN, BOX_SIZE, 0xFFDDDDDDU);
    er_node_set_props(scroll_view, &scroll_props);
    er_tree_append_child(root, scroll_view);
    ERNode* content = er_node_create(ER_NODE_VIEW);
    ERProps content_props = props_default();
    content_props.width = SCREEN;
    content_props.height = SCROLL_CONTENT_HEIGHT;
    er_node_set_props(content, &content_props);
    er_tree_append_child(scroll_view, content);

    er_tree_set_root(root);
    if (er_next_frame_ms() != 0U)
        return fail("a scene not yet painted was not due");
    if (run_until_waiting() != ER_NEXT_FRAME_NEVER)
        return fail("a still scene did not come to rest");

    /* A change is due at once, and the scene rests again once it is painted. */
    box_props.background_color = 0xFFFF6633U;
    er_node_set_props(box, &box_props);
    if (er_next_frame_ms() != 0U)
        return fail("a changed prop was not due");
    if (run_until_waiting() != ER_NEXT_FRAME_NEVER)
        return fail("the scene did not rest after a prop change");

    /* An animation that waits out a delay is due when the delay ends, and on every frame while it runs. */
    ERAnimationConfig slide;
    memset(&slide, 0, sizeof(slide));
    slide.type = ER_ANIMATION_TIMING;
    slide.duration_ms = SLIDE_MS;
    slide.delay_ms = SLIDE_DELAY_MS;
    slide.easing = ER_EASE_LINEAR;
    er_animation_start(box, ER_PROP_TRANSLATE_X, SLIDE_DISTANCE, &slide);
    if (er_next_frame_ms() != SLIDE_DELAY_MS)
        return fail("a delayed animation was not due at the end of its delay");
    er_tick(DELAY_STEP_MS);
    if (er_next_frame_ms() != SLIDE_DELAY_MS - DELAY_STEP_MS)
        return fail("the delay left did not count down");
    er_tick(SLIDE_DELAY_MS - DELAY_STEP_MS);
    if (er_next_frame_ms() != 0U)
        return fail("a running animation was not due");
    if (run_until_waiting() != ER_NEXT_FRAME_NEVER)
        return fail("the scene did not rest after the animation");

    /* A finger held down is due when its press becomes a long press. */
    const int press_x = (int)SLIDE_DISTANCE + BOX_SIZE / 2; /* where the slide left the box */
    er_touch(0, ER_TOUCH_DOWN, press_x, BOX_SIZE / 2);
    const uint32_t hold_wait_ms = run_until_waiting();
    if (hold_wait_ms == 0U || hold_wait_ms > LONG_PRESS_MS)
        return fail("a held press was not due at its long press");
    er_tick(PRESS_STEP_MS);
    if (er_next_frame_ms() != hold_wait_ms - PRESS_STEP_MS)
        return fail("the hold left did not count down");
    er_tick(hold_wait_ms - PRESS_STEP_MS);
    if (s_long_presses != 1)
        return fail("the long press did not fire at the end of the wait");
    if (run_until_waiting() != ER_NEXT_FRAME_NEVER)
        return fail("a press held past its long press was still due");
    er_touch(0, ER_TOUCH_UP, press_x, BOX_SIZE / 2);
    if (run_until_waiting() != ER_NEXT_FRAME_NEVER)
        return fail("the scene did not rest after the release");

    /* An animated scroll is due on every frame until it arrives. */
    er_scroll_view_scroll_to(scroll_view, 0.0f, SCROLL_TARGET, true);
    if (er_next_frame_ms() != 0U)
        return fail("an animated scroll was not due");
    if (run_until_waiting() != ER_NEXT_FRAME_NEVER)
        return fail("the scene did not rest after the scroll");
    ERScrollOffset offset;
    if (!er_scroll_view_get_offset(scroll_view, &offset) || offset.y != SCROLL_TARGET)
        return fail("the scroll did not arrive");

    /* A focused input is due each time its cursor blinks. A host that sleeps the whole wait sees every blink. */
    er_text_input_focus(input);
    uint32_t blink_wait_ms = run_until_waiting();
    for (int blink = 0; blink < BLINKS_CHECKED; blink++)
    {
        if (blink_wait_ms == 0U || blink_wait_ms > BLINK_HALF_MS)
            return fail("a focused input was not due at its cursor's next blink");
        er_tick(blink_wait_ms);
        if (er_next_frame_ms() != 0U)
            return fail("the cursor's blink was not due after the wait");
        blink_wait_ms = run_until_waiting();
    }

    printf("PASS\n");
    return EXIT_SUCCESS;
}
