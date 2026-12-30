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
 * Focus navigation for a device with no touchscreen.
 *
 * The host moves the focus with er_focus_move() and presses the focused node with er_focus_activate().
 * Each case builds a small scene and checks who has the focus, which handlers ran, and whether the ring
 * was painted.
 */

#include "er_host.h"
#include "er_scene.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 320
#define PANEL_HEIGHT 240
#define RING_COLOR 0xFF12AB34U
#define BUTTON_SIZE 60
#define ROW_HEIGHT 50
#define ROW_COUNT 12
#define LIST_HEIGHT 120
#define FRAME_MS 16U
#define SETTLE_FRAMES 60

#define CHECK(condition)                                                                                               \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #condition);                              \
            exit(1);                                                                                                   \
        }                                                                                                              \
    } while (0)

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief What one node's handlers were told. */
typedef struct
{
    int focus_count;
    int blur_count;
    int press_in_count;
    int press_out_count;
    int press_count;
    int value_count;
    float value;
    float value_start;
} Record;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_ring_fills;

/*----------------------------------------------------------------------------------------------------------------------
 - Backend
 ---------------------------------------------------------------------------------------------------------------------*/

static void fill_rect(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
    if (argb == RING_COLOR)
        s_ring_fills++;
}

static void copy_rect(const void* source, int stride_bytes, int x, int y, int width, int height, void* context)
{
    (void)source;
    (void)stride_bytes;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
}

static void
blend_rect(const void* source, int stride_bytes, uint8_t opacity, int x, int y, int width, int height, void* context)
{
    (void)source;
    (void)stride_bytes;
    (void)opacity;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Scene
 ---------------------------------------------------------------------------------------------------------------------*/

static void on_focus(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    ((Record*)user_data)->focus_count++;
}

static void on_blur(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    ((Record*)user_data)->blur_count++;
}

static void on_press_in(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    ((Record*)user_data)->press_in_count++;
}

static void on_press_out(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    ((Record*)user_data)->press_out_count++;
}

static void on_press(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    ((Record*)user_data)->press_count++;
}

static void on_value(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    Record* record = (Record*)user_data;
    record->value_count++;
    record->value = data->value;
    record->value_start = data->value_start;
}

/** @brief Starts a scene: a root that fills the panel, with the ring hidden as after a touch. */
static ERNode* begin_scene(void)
{
    er_reset();
    er_set_screen_bounds(PANEL_WIDTH, PANEL_HEIGHT);
    er_focus_set_ring(RING_COLOR, ER_FOCUS_RING_WIDTH);
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props;
    er_props_default(&props);
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    /* A touch on the bare root hides the ring a case before this one left showing. */
    er_commit();
    er_touch(0, ER_TOUCH_DOWN, PANEL_WIDTH - 1, PANEL_HEIGHT - 1);
    er_touch(0, ER_TOUCH_UP, PANEL_WIDTH - 1, PANEL_HEIGHT - 1);
    return root;
}

/** @brief Adds a node of a type at a place, with focus and blur recorded. */
static ERNode* add_node(ERNode* parent, ERNodeType type, int left, int top, Record* record, const ERProps* extra)
{
    ERNode* node = er_node_create(type);
    ERProps props;
    if (extra)
        props = *extra;
    else
        er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = (int16_t)left;
    props.top = (int16_t)top;
    if (props.width == ER_LAYOUT_AUTO)
        props.width = BUTTON_SIZE;
    if (props.height == ER_LAYOUT_AUTO)
        props.height = BUTTON_SIZE;
    er_node_set_props(node, &props);
    if (record)
    {
        memset(record, 0, sizeof(*record));
        er_event_set(node, ER_EVENT_FOCUS, on_focus, record);
        er_event_set(node, ER_EVENT_BLUR, on_blur, record);
    }
    er_tree_append_child(parent, node);
    return node;
}

/** @brief Adds a Pressable whose presses are recorded. */
static ERNode* add_button(ERNode* parent, int left, int top, Record* record)
{
    ERNode* button = add_node(parent, ER_NODE_PRESSABLE, left, top, record, NULL);
    er_event_set(button, ER_EVENT_PRESS_IN, on_press_in, record);
    er_event_set(button, ER_EVENT_PRESS_OUT, on_press_out, record);
    er_event_set(button, ER_EVENT_PRESS, on_press, record);
    return button;
}

/** @brief Commits and reports whether the ring was painted. */
static bool commit_paints_ring(void)
{
    s_ring_fills = 0;
    er_commit();
    return s_ring_fills > 0;
}

/** @brief Runs frames until an eased scroll has come to rest. */
static void settle(void)
{
    for (int frame = 0; frame < SETTLE_FRAMES; frame++)
    {
        er_tick(FRAME_MS);
        er_commit();
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Cases
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_next_and_previous_follow_tree_order(void)
{
    ERNode* root = begin_scene();
    Record records[3];
    ERNode* buttons[3];
    for (int index = 0; index < 3; index++)
        buttons[index] = add_button(root, 10 + index * 80, 10, &records[index]);
    add_node(root, ER_NODE_VIEW, 10, 100, NULL, NULL); /* a plain view takes no focus */
    er_commit();

    CHECK(er_focus_get() == NULL);
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == buttons[0]);
    CHECK(records[0].focus_count == 1);
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == buttons[1]);
    CHECK(records[0].blur_count == 1 && records[1].focus_count == 1);
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == buttons[0]); /* past the last, back to the first */
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(er_focus_get() == buttons[2]);
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(er_focus_get() == buttons[1]);
}

static void test_previous_with_nothing_focused_takes_the_last(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    add_button(root, 10, 10, &records[0]);
    ERNode* last = add_button(root, 90, 10, &records[1]);
    er_commit();
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(er_focus_get() == last);
}

static void test_directions_pick_the_nearest(void)
{
    ERNode* root = begin_scene();
    Record records[5];
    ERNode* top_left = add_button(root, 10, 10, &records[0]);
    ERNode* top_right = add_button(root, 110, 10, &records[1]);
    ERNode* bottom_left = add_button(root, 10, 110, &records[2]);
    ERNode* bottom_right = add_button(root, 110, 110, &records[3]);
    ERNode* far_right = add_button(root, 250, 60, &records[4]);
    er_commit();

    er_focus_set(top_left);
    CHECK(er_focus_move(ER_FOCUS_RIGHT)); /* only shows the ring */
    CHECK(er_focus_get() == top_left);
    CHECK(er_focus_move(ER_FOCUS_RIGHT));
    CHECK(er_focus_get() == top_right);
    CHECK(er_focus_move(ER_FOCUS_DOWN));
    CHECK(er_focus_get() == bottom_right);
    CHECK(er_focus_move(ER_FOCUS_LEFT));
    CHECK(er_focus_get() == bottom_left);
    CHECK(er_focus_move(ER_FOCUS_UP));
    CHECK(er_focus_get() == top_left);
    CHECK(!er_focus_move(ER_FOCUS_UP)); /* nothing above */
    CHECK(!er_focus_move(ER_FOCUS_LEFT));
    CHECK(er_focus_get() == top_left);
    er_focus_set(top_right);
    CHECK(er_focus_move(ER_FOCUS_RIGHT));
    CHECK(er_focus_get() == far_right);
}

static void test_activate_presses_the_focused_node(void)
{
    ERNode* root = begin_scene();
    Record record;
    ERNode* button = add_button(root, 10, 10, &record);
    er_commit();

    CHECK(er_focus_activate()); /* nothing focused: the first node takes the focus */
    CHECK(er_focus_get() == button);
    CHECK(record.press_count == 0);
    CHECK(er_focus_activate());
    CHECK(record.press_in_count == 1 && record.press_out_count == 1 && record.press_count == 1);
}

static void test_activate_toggles_a_switch(void)
{
    ERNode* root = begin_scene();
    Record record;
    ERNode* toggle = add_node(root, ER_NODE_SWITCH, 10, 10, &record, NULL);
    er_event_set(toggle, ER_EVENT_VALUE_CHANGE, on_value, &record);
    er_event_set(toggle, ER_EVENT_PRESS, on_press, &record);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == toggle);
    CHECK(er_focus_activate());
    CHECK(record.value_count == 1 && record.value == 1.0f && record.press_count == 1);
    CHECK(er_focus_activate());
    CHECK(record.value_count == 2 && record.value == 0.0f);
}

static void test_focusable_prop_decides(void)
{
    ERNode* root = begin_scene();
    Record records[4];
    ERProps props;

    er_props_default(&props);
    props.focusable = ER_FOCUSABLE_NO;
    ERNode* refused = add_node(root, ER_NODE_PRESSABLE, 10, 10, &records[0], &props);
    er_event_set(refused, ER_EVENT_PRESS, on_press, &records[0]);

    er_props_default(&props);
    props.focusable = ER_FOCUSABLE_YES;
    ERNode* plain = add_node(root, ER_NODE_VIEW, 90, 10, &records[1], &props);

    ERNode* no_handler = add_node(root, ER_NODE_PRESSABLE, 170, 10, &records[2], NULL);

    er_props_default(&props);
    props.display = ER_DISPLAY_NONE;
    ERNode* hidden = add_node(root, ER_NODE_PRESSABLE, 10, 90, &records[3], &props);
    er_event_set(hidden, ER_EVENT_PRESS, on_press, &records[3]);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == plain);
    CHECK(!er_focus_move(ER_FOCUS_NEXT)); /* the only one */
    CHECK(er_focus_get() == plain);
    er_focus_set(refused);
    er_focus_set(no_handler);
    er_focus_set(hidden);
    CHECK(er_focus_get() == plain);
    CHECK(er_focus_activate()); /* a focusable view with no press handler: nothing to run, nothing breaks */
}

static void test_dial_is_edited_then_left(void)
{
    ERNode* root = begin_scene();
    Record dial_record, button_record;
    ERProps props;
    er_props_default(&props);
    props.width = 120;
    props.height = 120;
    props.arc_min = 0.0f;
    props.arc_max = 100.0f;
    props.arc_value = 50.0f;
    props.arc_step = 5.0f;
    props.arc_adjustable = 1U;
    ERNode* dial = add_node(root, ER_NODE_ARC, 10, 10, &dial_record, &props);
    er_event_set(dial, ER_EVENT_VALUE_CHANGE, on_value, &dial_record);
    ERNode* button = add_button(root, 200, 10, &button_record);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == dial);
    CHECK(!er_focus_is_editing());
    CHECK(er_focus_activate());
    CHECK(er_focus_is_editing());
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == dial);
    CHECK(dial_record.value_count == 1 && dial_record.value == 55.0f);
    CHECK(er_arc_get_value(dial) == 55.0f);
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(er_focus_move(ER_FOCUS_LEFT));
    CHECK(dial_record.value == 45.0f);
    CHECK(er_focus_activate());
    CHECK(!er_focus_is_editing());
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == button);
    CHECK(dial_record.value_count == 3);
}

static void test_range_dial_edits_each_end(void)
{
    ERNode* root = begin_scene();
    Record record;
    ERProps props;
    er_props_default(&props);
    props.width = 120;
    props.height = 120;
    props.arc_min = 0.0f;
    props.arc_max = 100.0f;
    props.arc_value_start = 20.0f;
    props.arc_value = 60.0f;
    props.arc_step = 10.0f;
    props.arc_adjustable = 1U;
    props.arc_range = 1U;
    ERNode* dial = add_node(root, ER_NODE_ARC, 10, 10, &record, &props);
    er_event_set(dial, ER_EVENT_VALUE_CHANGE, on_value, &record);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_activate()); /* the low end */
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(record.value_start == 30.0f && record.value == 60.0f);
    CHECK(er_focus_activate()); /* the high end */
    CHECK(er_focus_is_editing());
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(record.value_start == 30.0f && record.value == 50.0f);
    CHECK(er_focus_activate());
    CHECK(!er_focus_is_editing());
}

/** @brief Adds a ScrollView of rows taller than it shows. */
static ERNode* add_list(ERNode* root, Record* list_record, Record* row_records, ERNode** rows, uint8_t focusable)
{
    ERProps props;
    er_props_default(&props);
    props.width = 200;
    props.height = LIST_HEIGHT;
    props.focusable = focusable;
    ERNode* list = add_node(root, ER_NODE_SCROLL_VIEW, 10, 10, list_record, &props);
    for (int index = 0; index < ROW_COUNT; index++)
    {
        ERNode* row = er_node_create(rows ? ER_NODE_PRESSABLE : ER_NODE_VIEW);
        er_props_default(&props);
        props.height = ROW_HEIGHT;
        er_node_set_props(row, &props);
        if (rows)
        {
            memset(&row_records[index], 0, sizeof(row_records[index]));
            er_event_set(row, ER_EVENT_PRESS, on_press, &row_records[index]);
            rows[index] = row;
        }
        er_tree_append_child(list, row);
    }
    return list;
}

static void test_scroll_view_scrolls_while_edited(void)
{
    ERNode* root = begin_scene();
    Record list_record;
    ERNode* list = add_list(root, &list_record, NULL, NULL, ER_FOCUSABLE_YES);
    er_commit();

    ERScrollOffset offset;
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == list);
    CHECK(er_focus_activate());
    CHECK(er_focus_is_editing());
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_scroll_view_get_offset(list, &offset) && offset.y == (float)(LIST_HEIGHT / 4));
    CHECK(er_focus_move(ER_FOCUS_DOWN));
    CHECK(er_scroll_view_get_offset(list, &offset) && offset.y == (float)(LIST_HEIGHT / 2));
    CHECK(er_focus_move(ER_FOCUS_UP));
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(er_scroll_view_get_offset(list, &offset) && offset.y == 0.0f);
    CHECK(!er_focus_move(ER_FOCUS_PREVIOUS)); /* at the top */
    CHECK(er_focus_activate());
    CHECK(!er_focus_is_editing());
}

static void on_scroll_destroy(ERNode* node, const EREventData* data, void* user_data)
{
    (void)data;
    er_tree_remove_child((ERNode*)user_data, node);
    er_node_destroy(node);
}

static void test_edited_scroll_view_may_destroy_itself(void)
{
    ERNode* root = begin_scene();
    Record list_record;
    ERNode* list = add_list(root, &list_record, NULL, NULL, ER_FOCUSABLE_YES);
    er_event_set(list, ER_EVENT_SCROLL, on_scroll_destroy, root);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_activate());
    CHECK(!er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == NULL);
    CHECK(!er_focus_is_editing());
}

static void test_hidden_input_gives_up_the_focus(void)
{
    ERNode* root = begin_scene();
    Record input_record;
    ERProps props;
    er_props_default(&props);
    props.width = 200;
    props.height = 40;
    props.focusable = ER_FOCUSABLE_NO;
    ERNode* input = add_node(root, ER_NODE_TEXT_INPUT, 10, 100, &input_record, &props);
    er_commit();

    /* A touch focuses an input the keys pass over, and it keeps the focus. */
    er_touch(0, ER_TOUCH_DOWN, 20, 110);
    er_touch(0, ER_TOUCH_UP, 20, 110);
    er_commit();
    CHECK(er_focus_get() == input);

    ERNode* modal = er_node_create(ER_NODE_MODAL);
    ERProps modal_props;
    er_props_default(&modal_props);
    modal_props.modal_visible = 1U;
    er_node_set_props(modal, &modal_props);
    er_tree_append_child(root, modal);
    er_commit();
    CHECK(er_focus_get() == NULL); /* behind the modal */
    CHECK(input_record.blur_count == 1);

    modal_props.modal_visible = 0U;
    er_node_set_props(modal, &modal_props);
    er_commit();
    er_touch(0, ER_TOUCH_DOWN, 20, 110);
    er_touch(0, ER_TOUCH_UP, 20, 110);
    CHECK(er_focus_get() == input);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = 10;
    props.top = 100;
    props.display = ER_DISPLAY_NONE;
    er_node_set_props(input, &props);
    er_commit();
    CHECK(er_focus_get() == NULL); /* hidden */
    CHECK(input_record.blur_count == 2);
}

static void test_scroll_view_without_the_prop_is_passed_over(void)
{
    ERNode* root = begin_scene();
    Record list_record;
    add_list(root, &list_record, NULL, NULL, ER_FOCUSABLE_AUTO);
    er_commit();
    CHECK(!er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == NULL);
}

static void test_focused_row_scrolls_into_view(void)
{
    ERNode* root = begin_scene();
    Record list_record;
    Record row_records[ROW_COUNT];
    ERNode* rows[ROW_COUNT];
    ERNode* list = add_list(root, &list_record, row_records, rows, ER_FOCUSABLE_AUTO);
    er_commit();

    ERScrollOffset offset;
    for (int index = 0; index < 5; index++)
        CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == rows[4]);
    settle();
    /* Row 4 ends at 250: the least scroll that shows it puts its bottom on the list's. */
    CHECK(er_scroll_view_get_offset(list, &offset) && offset.y == (float)(5 * ROW_HEIGHT - LIST_HEIGHT));
    er_focus_set(rows[0]);
    settle();
    CHECK(er_scroll_view_get_offset(list, &offset) && offset.y == 0.0f);
}

static void test_touch_takes_the_focus_and_hides_the_ring(void)
{
    ERNode* root = begin_scene();
    Record record;
    ERNode* button = add_button(root, 10, 10, &record);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(commit_paints_ring());
    er_touch(0, ER_TOUCH_DOWN, 200, 200);
    er_touch(0, ER_TOUCH_UP, 200, 200);
    CHECK(er_focus_get() == NULL);
    CHECK(record.blur_count == 1);
    CHECK(!commit_paints_ring());

    /* A focus the app gives stays hidden until the host moves it. */
    er_focus_set(button);
    CHECK(er_focus_get() == button);
    CHECK(!commit_paints_ring());
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == button);
    CHECK(commit_paints_ring());
}

static void test_ring_can_be_turned_off(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    ERProps props;
    er_props_default(&props);
    props.focus_ring_off = 1U;
    ERNode* quiet = add_node(root, ER_NODE_PRESSABLE, 10, 10, &records[0], &props);
    er_event_set(quiet, ER_EVENT_PRESS, on_press, &records[0]);
    ERNode* button = add_button(root, 90, 10, &records[1]);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == quiet);
    CHECK(!commit_paints_ring());
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == button);
    CHECK(commit_paints_ring());
    er_focus_set_ring(RING_COLOR, 0);
    CHECK(!commit_paints_ring());
}

static void test_modal_keeps_the_focus_inside(void)
{
    ERNode* root = begin_scene();
    Record records[3];
    ERNode* outside = add_button(root, 10, 10, &records[0]);
    er_commit();
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == outside);

    ERNode* modal = er_node_create(ER_NODE_MODAL);
    ERProps props;
    er_props_default(&props);
    props.modal_visible = 1U;
    er_node_set_props(modal, &props);
    er_tree_append_child(root, modal);
    ERNode* first = add_button(modal, 10, 100, &records[1]);
    ERNode* second = add_button(modal, 90, 100, &records[2]);
    er_commit();

    CHECK(er_focus_get() == first); /* the focus left the node behind the modal */
    CHECK(records[0].blur_count == 1);
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == second);
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == first);
    CHECK(!er_focus_move(ER_FOCUS_UP));
    er_focus_set(outside);
    CHECK(er_focus_get() == first);

    props.modal_visible = 0U;
    er_node_set_props(modal, &props);
    er_commit();
    CHECK(er_focus_get() == outside);
}

static void test_auto_focus_takes_the_focus_at_the_commit(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    add_button(root, 10, 10, &records[0]);
    ERProps props;
    er_props_default(&props);
    props.auto_focus = 1U;
    ERNode* wanted = add_node(root, ER_NODE_PRESSABLE, 90, 10, &records[1], &props);
    er_event_set(wanted, ER_EVENT_PRESS, on_press, &records[1]);
    CHECK(er_focus_get() == NULL);
    CHECK(!commit_paints_ring());
    CHECK(er_focus_get() == wanted);
    CHECK(records[1].focus_count == 1);
    /* The same props again ask for nothing. */
    er_focus_set(NULL);
    er_node_set_props(wanted, &props);
    er_commit();
    CHECK(er_focus_get() == NULL);
}

static void test_auto_focus_waits_for_a_hidden_node(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    add_button(root, 10, 10, &records[0]);
    ERProps props;
    er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = 90;
    props.top = 10;
    props.width = BUTTON_SIZE;
    props.height = BUTTON_SIZE;
    props.auto_focus = 1U;
    props.display = ER_DISPLAY_NONE;
    ERNode* wanted = add_node(root, ER_NODE_PRESSABLE, 90, 10, &records[1], &props);
    er_event_set(wanted, ER_EVENT_PRESS, on_press, &records[1]);
    er_commit();
    CHECK(er_focus_get() == NULL);
    er_commit();
    CHECK(er_focus_get() == NULL);

    /* Shown, it takes the focus it asked for. */
    props.display = ER_DISPLAY_FLEX;
    er_node_set_props(wanted, &props);
    er_commit();
    CHECK(er_focus_get() == wanted);
    CHECK(records[1].focus_count == 1);

    /* A request the node gives up while hidden is dropped. */
    er_focus_set(NULL);
    props.auto_focus = 0U;
    er_node_set_props(wanted, &props);
    props.auto_focus = 1U;
    props.display = ER_DISPLAY_NONE;
    er_node_set_props(wanted, &props);
    er_commit();
    props.auto_focus = 0U;
    er_node_set_props(wanted, &props);
    er_commit();
    props.display = ER_DISPLAY_FLEX;
    er_node_set_props(wanted, &props);
    er_commit();
    CHECK(er_focus_get() == NULL);
}

static void test_text_input_takes_the_typing(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    ERNode* button = add_button(root, 10, 10, &records[0]);
    ERProps props;
    er_props_default(&props);
    props.width = 200;
    props.height = 40;
    ERNode* input = add_node(root, ER_NODE_TEXT_INPUT, 10, 100, &records[1], &props);
    er_commit();

    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == input);
    CHECK(records[0].blur_count == 1 && records[1].focus_count == 1);
    er_key(0U, "a");
    CHECK(strcmp(er_text_input_get_text(input), "a") == 0);
    CHECK(commit_paints_ring());
    CHECK(er_focus_move(ER_FOCUS_PREVIOUS));
    CHECK(er_focus_get() == button);
    CHECK(records[1].blur_count == 1);
    er_key(0U, "b");
    CHECK(strcmp(er_text_input_get_text(input), "a") == 0);

    /* A tap on the input takes the focus from the button. */
    er_touch(0, ER_TOUCH_DOWN, 20, 110);
    er_touch(0, ER_TOUCH_UP, 20, 110);
    CHECK(er_focus_get() == input);
    CHECK(records[0].blur_count == 2);
}

static ERNode* s_handoff;

static void on_blur_hand_off(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    (void)user_data;
    er_focus_set(s_handoff);
}

static void test_input_blur_handler_gives_the_focus(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    ERNode* first = add_button(root, 10, 10, &records[0]);
    ERNode* second = add_button(root, 90, 10, &records[1]);
    ERProps props;
    er_props_default(&props);
    props.width = 200;
    props.height = 40;
    ERNode* input = add_node(root, ER_NODE_TEXT_INPUT, 10, 100, NULL, &props);
    er_event_set(input, ER_EVENT_BLUR, on_blur_hand_off, NULL);
    er_commit();

    /* Over the node the caller asked for. */
    s_handoff = second;
    er_focus_set(input);
    er_focus_set(first);
    CHECK(er_focus_get() == second);
    CHECK(records[1].focus_count == 1 && records[0].focus_count == 0);

    /* And when the caller asked for nothing. */
    er_focus_set(input);
    er_focus_set(NULL);
    CHECK(er_focus_get() == second);

    /* And when the caller asked for another input, by a call or a tap: one node has the focus. */
    ERNode* other = add_node(root, ER_NODE_TEXT_INPUT, 10, 160, NULL, &props);
    er_commit();
    er_focus_set(input);
    er_focus_set(other);
    CHECK(er_focus_get() == second);
    er_key(0U, "x");
    CHECK(strcmp(er_text_input_get_text(other), "") == 0);
    er_focus_set(input);
    er_touch(0, ER_TOUCH_DOWN, 20, 170);
    er_touch(0, ER_TOUCH_UP, 20, 170);
    CHECK(er_focus_get() == second);
    CHECK(records[1].focus_count == records[1].blur_count + 1);

    /* A button's blur handler that focuses an input keeps it over the input the caller asked for. */
    er_event_set(input, ER_EVENT_BLUR, NULL, NULL);
    er_event_set(first, ER_EVENT_BLUR, on_blur_hand_off, NULL);
    er_focus_set(first);
    s_handoff = other;
    er_focus_set(input);
    CHECK(er_focus_get() == other);
}

static ERNode* s_doomed;

static void on_blur_destroy(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    er_tree_remove_child((ERNode*)user_data, s_doomed);
    er_node_destroy(s_doomed);
}

static void test_blur_handler_may_destroy_the_next_node(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    ERNode* first = add_button(root, 10, 10, &records[0]);
    ERNode* second = add_button(root, 90, 10, &records[1]);
    er_event_set(first, ER_EVENT_BLUR, on_blur_destroy, root);
    er_commit();

    /* A call names it. */
    er_focus_set(first);
    s_doomed = second;
    er_focus_set(second);
    CHECK(er_focus_get() == NULL);
    er_commit();
    CHECK(er_focus_get() == NULL);

    /* Its auto focus waits for the commit that hides the focused node. */
    ERProps props;
    er_props_default(&props);
    props.width = 60;
    props.height = 30;
    props.auto_focus = 1U;
    props.display = ER_DISPLAY_NONE;
    ERNode* third = add_node(root, ER_NODE_PRESSABLE, 90, 60, NULL, &props);
    er_focus_set(first);
    er_commit();
    CHECK(er_focus_get() == first);

    s_doomed = third;
    props.position = ER_POSITION_ABSOLUTE;
    props.left = 90;
    props.top = 60;
    props.display = ER_DISPLAY_FLEX;
    er_node_set_props(third, &props);
    ERProps hide;
    er_props_default(&hide);
    hide.display = ER_DISPLAY_NONE;
    er_node_set_props(first, &hide);
    er_commit();
    CHECK(er_focus_get() == NULL);
}

static void test_destroyed_node_leaves_nothing_focused(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    ERNode* first = add_button(root, 10, 10, &records[0]);
    ERNode* second = add_button(root, 90, 10, &records[1]);
    er_commit();
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    er_tree_remove_child(root, first);
    er_node_destroy(first);
    CHECK(er_focus_get() == NULL);
    er_commit(); /* keys drive the device, so the focus goes to what is left */
    CHECK(er_focus_get() == second);
}

static void on_blur_commit(ERNode* node, const EREventData* data, void* user_data)
{
    on_blur(node, data, user_data);
    er_commit();
}

static void test_blur_handler_that_commits_keeps_the_move(void)
{
    ERNode* root = begin_scene();
    Record records[2];
    ERNode* first = add_button(root, 10, 10, &records[0]);
    ERNode* second = add_button(root, 90, 10, &records[1]);
    er_event_set(first, ER_EVENT_BLUR, on_blur_commit, &records[0]);
    er_commit();
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == first);
    CHECK(er_focus_move(ER_FOCUS_NEXT));
    CHECK(er_focus_get() == second);
    CHECK(records[0].blur_count == 1 && records[1].focus_count == 1);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Entry point
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    ERBackend backend = {0};
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    er_set_backend(&backend);

    test_next_and_previous_follow_tree_order();
    test_previous_with_nothing_focused_takes_the_last();
    test_directions_pick_the_nearest();
    test_activate_presses_the_focused_node();
    test_activate_toggles_a_switch();
    test_focusable_prop_decides();
    test_dial_is_edited_then_left();
    test_range_dial_edits_each_end();
    test_scroll_view_scrolls_while_edited();
    test_edited_scroll_view_may_destroy_itself();
    test_hidden_input_gives_up_the_focus();
    test_scroll_view_without_the_prop_is_passed_over();
    test_focused_row_scrolls_into_view();
    test_touch_takes_the_focus_and_hides_the_ring();
    test_ring_can_be_turned_off();
    test_modal_keeps_the_focus_inside();
    test_auto_focus_takes_the_focus_at_the_commit();
    test_auto_focus_waits_for_a_hidden_node();
    test_text_input_takes_the_typing();
    test_input_blur_handler_gives_the_focus();
    test_blur_handler_may_destroy_the_next_node();
    test_destroyed_node_leaves_nothing_focused();
    test_blur_handler_that_commits_keeps_the_move();

    printf("focus: all cases passed\n");
    return 0;
}
