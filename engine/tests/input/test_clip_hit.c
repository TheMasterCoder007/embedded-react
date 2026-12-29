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
 * The children of a clipping node take a touch only where they are painted.
 *
 * A bordered ScrollView is scrolled so a row lies under its border, a ScrollView with a hitSlop is
 * scrolled so a row lies in the slop band, and a bordered View with overflow hidden holds a child that
 * hangs past every edge. A press on the border or in the band must reach the clipping node and not the
 * child under it, and a press just inside the border must still reach the child. A second such View has
 * rounded corners, and a press in a corner the child is cut out of must not reach the child either.
 */

#include "er_host.h"
#include "er_scene.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 420
#define PANEL_HEIGHT 160
#define ROW_COUNT 6
#define ROW_HEIGHT 30
#define BOX_SIZE 80
#define BOX_TOP 40
#define BORDER_WIDTH 6
#define SLOP 20
#define SCROLL_OFFSET 15
#define CORNER_RADIUS 30

#define BORDERED_LIST_LEFT 10
#define SLOP_LIST_LEFT 110
#define CLIP_VIEW_LEFT 210
#define ROUND_VIEW_LEFT 310

/** @brief Who a press reached. */
typedef enum
{
    PRESSED_NOTHING = 0,
    PRESSED_CONTAINER,
    PRESSED_CHILD
} Pressed;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static Pressed s_pressed;

/*----------------------------------------------------------------------------------------------------------------------
 - Backend
 ---------------------------------------------------------------------------------------------------------------------*/

static void fill_rect(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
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

/** @brief Records who was pressed; a child's press comes first and is kept. */
static void on_press(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    s_pressed = *(const Pressed*)user_data;
}

/** @brief Adds a pressable container of the given type at a place on the panel. */
static ERNode* add_container(
    ERNode* root, ERNodeType type, int left, int border_width, int border_radius, int hit_slop, uint8_t overflow)
{
    static const Pressed CONTAINER = PRESSED_CONTAINER;
    ERNode* container = er_node_create(type);
    ERProps props;
    er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = (int16_t)left;
    props.top = BOX_TOP;
    props.width = BOX_SIZE;
    props.height = BOX_SIZE;
    props.background_color = 0xFF203040U;
    props.border_color = 0xFFFFFFFFU;
    props.border_width = (int16_t)border_width;
    props.border_radius = (int16_t)border_radius;
    props.hit_slop_top = (int16_t)hit_slop;
    props.overflow = overflow;
    er_node_set_props(container, &props);
    er_event_set(container, ER_EVENT_PRESS, on_press, (void*)&CONTAINER);
    er_tree_append_child(root, container);
    return container;
}

/** @brief Fills a list with pressable rows and scrolls the first one part way out of view. */
static void add_rows(ERNode* list)
{
    static const Pressed CHILD = PRESSED_CHILD;
    for (int row_index = 0; row_index < ROW_COUNT; row_index++)
    {
        ERNode* row = er_node_create(ER_NODE_PRESSABLE);
        ERProps props;
        er_props_default(&props);
        props.height = ROW_HEIGHT;
        props.flex_shrink = 0;
        props.background_color = 0xFFCC3300U;
        er_node_set_props(row, &props);
        er_event_set(row, ER_EVENT_PRESS, on_press, (void*)&CHILD);
        er_tree_append_child(list, row);
    }
}

/** @brief Gives a container a pressable child that hangs past every one of its edges. */
static void add_overhanging_child(ERNode* container)
{
    static const Pressed CHILD = PRESSED_CHILD;
    ERNode* child = er_node_create(ER_NODE_PRESSABLE);
    ERProps props;
    er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = -20;
    props.top = -20;
    props.width = BOX_SIZE + 40;
    props.height = BOX_SIZE + 40;
    props.background_color = 0xFF8800CCU;
    er_node_set_props(child, &props);
    er_event_set(child, ER_EVENT_PRESS, on_press, (void*)&CHILD);
    er_tree_append_child(container, child);
}

static void build_scene(void)
{
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props;
    er_props_default(&props);
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = 0xFF101010U;
    er_node_set_props(root, &props);
    er_tree_set_root(root);

    ERNode* bordered_list =
        add_container(root, ER_NODE_SCROLL_VIEW, BORDERED_LIST_LEFT, BORDER_WIDTH, 0, 0, ER_OVERFLOW_VISIBLE);
    add_rows(bordered_list);
    ERNode* slop_list = add_container(root, ER_NODE_SCROLL_VIEW, SLOP_LIST_LEFT, 0, 0, SLOP, ER_OVERFLOW_VISIBLE);
    add_rows(slop_list);

    add_overhanging_child(
        add_container(root, ER_NODE_PRESSABLE, CLIP_VIEW_LEFT, BORDER_WIDTH, 0, 0, ER_OVERFLOW_HIDDEN));
    add_overhanging_child(
        add_container(root, ER_NODE_PRESSABLE, ROUND_VIEW_LEFT, BORDER_WIDTH, CORNER_RADIUS, 0, ER_OVERFLOW_HIDDEN));

    er_commit();
    er_scroll_view_set_offset(bordered_list, 0.0f, (float)SCROLL_OFFSET);
    er_scroll_view_set_offset(slop_list, 0.0f, (float)SCROLL_OFFSET);
    er_commit();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Checks
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Taps a point and checks who the press reached. */
static bool tap_reaches(int x, int y, Pressed expected, const char* where)
{
    s_pressed = PRESSED_NOTHING;
    er_touch(0, ER_TOUCH_DOWN, x, y);
    er_touch(0, ER_TOUCH_UP, x, y);
    if (s_pressed == expected)
        return true;
    fprintf(stderr, "FAIL: a tap %s at (%d,%d) reached %d, expected %d\n", where, x, y, (int)s_pressed, (int)expected);
    return false;
}

/** @brief Taps each border of a bordered box and a point just inside each one. */
static bool borders_stop_touches(int left, const char* name)
{
    const int middle_x = left + BOX_SIZE / 2;
    const int middle_y = BOX_TOP + BOX_SIZE / 2;
    const int right = left + BOX_SIZE;
    const int bottom = BOX_TOP + BOX_SIZE;
    const int half_border = BORDER_WIDTH / 2;
    char where[64];

    snprintf(where, sizeof(where), "on a border of the %s", name);
    if (!tap_reaches(middle_x, BOX_TOP + half_border, PRESSED_CONTAINER, where)
        || !tap_reaches(middle_x, bottom - half_border, PRESSED_CONTAINER, where)
        || !tap_reaches(left + half_border, middle_y, PRESSED_CONTAINER, where)
        || !tap_reaches(right - half_border, middle_y, PRESSED_CONTAINER, where))
        return false;

    snprintf(where, sizeof(where), "just inside a border of the %s", name);
    return tap_reaches(middle_x, BOX_TOP + BORDER_WIDTH, PRESSED_CHILD, where)
           && tap_reaches(middle_x, bottom - BORDER_WIDTH - 1, PRESSED_CHILD, where)
           && tap_reaches(left + BORDER_WIDTH, middle_y, PRESSED_CHILD, where)
           && tap_reaches(right - BORDER_WIDTH - 1, middle_y, PRESSED_CHILD, where);
}

/** @brief Taps each rounded corner where the child is cut away, and a point the corner arc still holds. */
static bool corners_stop_touches(void)
{
    /* Inside the border on both axes: outside the arc at 10 px from the box's edges, inside it at 15. */
    static const int CUT_AWAY = 10;
    static const int KEPT = 15;
    const int last_x = ROUND_VIEW_LEFT + BOX_SIZE - 1;
    const int last_y = BOX_TOP + BOX_SIZE - 1;
    return tap_reaches(ROUND_VIEW_LEFT + CUT_AWAY, BOX_TOP + CUT_AWAY, PRESSED_CONTAINER, "in the top-left corner")
           && tap_reaches(last_x - CUT_AWAY, BOX_TOP + CUT_AWAY, PRESSED_CONTAINER, "in the top-right corner")
           && tap_reaches(last_x - CUT_AWAY, last_y - CUT_AWAY, PRESSED_CONTAINER, "in the bottom-right corner")
           && tap_reaches(ROUND_VIEW_LEFT + CUT_AWAY, last_y - CUT_AWAY, PRESSED_CONTAINER, "in the bottom-left corner")
           && tap_reaches(ROUND_VIEW_LEFT + KEPT, BOX_TOP + KEPT, PRESSED_CHILD, "inside the top-left arc")
           && tap_reaches(last_x - KEPT, BOX_TOP + KEPT, PRESSED_CHILD, "inside the top-right arc")
           && tap_reaches(last_x - KEPT, last_y - KEPT, PRESSED_CHILD, "inside the bottom-right arc")
           && tap_reaches(ROUND_VIEW_LEFT + KEPT, last_y - KEPT, PRESSED_CHILD, "inside the bottom-left arc");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    static ERBackend backend;
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    er_set_backend(&backend);

    build_scene();

    if (!borders_stop_touches(BORDERED_LIST_LEFT, "ScrollView") || !borders_stop_touches(CLIP_VIEW_LEFT, "View")
        || !borders_stop_touches(ROUND_VIEW_LEFT, "rounded View") || !corners_stop_touches())
        return EXIT_FAILURE;

    /* The first row is scrolled up into the slop band, where it is not painted. */
    const int slop_middle_x = SLOP_LIST_LEFT + BOX_SIZE / 2;
    if (!tap_reaches(slop_middle_x, BOX_TOP - SCROLL_OFFSET / 2, PRESSED_CONTAINER, "in the slop band")
        || !tap_reaches(slop_middle_x, BOX_TOP, PRESSED_CHILD, "on the first row of the slop list"))
        return EXIT_FAILURE;

    printf("clip hit: ok\n");
    return EXIT_SUCCESS;
}
