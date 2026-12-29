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
 * A clipping node with rounded corners cuts its children at its inner rounded edge.
 *
 * A rounded ScrollView holds rows wider than it, and a rounded View with overflow hidden holds a child
 * that hangs past every edge, each with and without a border. Each scene is drawn once without the
 * children, which gives the picture the corners must keep. Then the list is scrolled and its rows
 * recoloured, with a full repaint at every commit and with damage rects: outside the inner rounded edge
 * the picture must stay as it was without children, inside it the children must show, and the damage-rect
 * picture must equal a full repaint.
 *
 * The clip is also driven directly: a rounded clip with nothing behind it must cut a fill to the pixels a
 * rounded fill of the same box paints, cut a copy as it cuts a fill, and step aside for a capture.
 */

#include "er_host.h"
#include "er_scene.h"
#include "renderer_internal.h"
#include "rrect.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 260
#define PANEL_HEIGHT 120
#define PANEL_PIXELS (PANEL_WIDTH * PANEL_HEIGHT)
#define CHANNEL_MAX 255U
#define ROW_COUNT 6
#define ROW_HEIGHT 30
#define BOX_SIZE 100
#define RADIUS 16

#define PAGE_COLOR 0xFF101010U
#define BORDER_COLOR 0xFFFFFFFFU
#define BOX_COLOR 0xFF203040U
#define ROW_COLOR 0xFFCC3300U
#define ROW_CHANGED_COLOR 0xFF00AA44U
#define CHILD_COLOR 0xFF8800CCU

#define LIST_X 20
#define VIEW_X 140
#define BOX_Y 10

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_panel[PANEL_PIXELS];
/** @brief The scene without the children: what shows outside each inner rounded edge. */
static uint32_t s_bare[PANEL_PIXELS];
static ERNode* s_list;
static ERNode* s_rows[ROW_COUNT];
static uint32_t s_row_color;
static int s_border_width;

/*----------------------------------------------------------------------------------------------------------------------
 - Backend
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t div255(uint32_t value)
{
    return (value + 127U) / CHANNEL_MAX;
}

/** @brief Draws one premultiplied pixel over the panel. */
static void put(int x, int y, uint32_t pixel)
{
    if (x < 0 || x >= PANEL_WIDTH || y < 0 || y >= PANEL_HEIGHT)
        return;
    uint32_t* destination = &s_panel[y * PANEL_WIDTH + x];
    const uint32_t keep = CHANNEL_MAX - (pixel >> 24);
    uint32_t result = 0xFF000000U;
    for (int shift = 0; shift <= 16; shift += 8)
        result |= (((pixel >> shift) & 0xFFU) + div255(((*destination >> shift) & 0xFFU) * keep)) << shift;
    *destination = result;
}

static void fill_rect(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)context;
    const uint32_t alpha = argb >> 24;
    uint32_t pixel = alpha << 24;
    for (int shift = 0; shift <= 16; shift += 8)
        pixel |= div255(((argb >> shift) & 0xFFU) * alpha) << shift;
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
            put(column, row, pixel);
}

static void
blend_rect(const void* source, int stride_bytes, uint8_t opacity, int x, int y, int width, int height, void* context)
{
    (void)context;
    const uint8_t* source_bytes = source;
    for (int row = 0; row < height; row++, source_bytes += stride_bytes)
    {
        const uint32_t* source_row = (const uint32_t*)source_bytes;
        for (int column = 0; column < width; column++)
        {
            uint32_t pixel = 0U;
            for (int shift = 0; shift <= 24; shift += 8)
                pixel |= div255(((source_row[column] >> shift) & 0xFFU) * opacity) << shift;
            put(x + column, y + row, pixel);
        }
    }
}

static void copy_rect(const void* source, int stride_bytes, int x, int y, int width, int height, void* context)
{
    blend_rect(source, stride_bytes, (uint8_t)CHANNEL_MAX, x, y, width, height, context);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Scene
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Gives a node its place, rounded corners, border and background. */
static void place_box(ERNode* node, int x, uint8_t overflow)
{
    ERProps props;
    er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = (int16_t)x;
    props.top = BOX_Y;
    props.width = BOX_SIZE;
    props.height = BOX_SIZE;
    props.background_color = BOX_COLOR;
    props.border_color = BORDER_COLOR;
    props.border_width = (int16_t)s_border_width;
    props.border_radius = RADIUS;
    props.overflow = overflow;
    er_node_set_props(node, &props);
}

/** @brief Gives a row its size and colour: wider than the list, so it reaches under both sides. */
static void style_row(ERNode* row, uint32_t color)
{
    ERProps props;
    er_props_default(&props);
    props.height = ROW_HEIGHT;
    props.width = BOX_SIZE + 40;
    props.margin_left = -20;
    props.flex_shrink = 0;
    props.background_color = color;
    er_node_set_props(row, &props);
}

static void style_rows(uint32_t color)
{
    s_row_color = color;
    for (int row_index = 0; row_index < ROW_COUNT; row_index++)
        style_row(s_rows[row_index], color);
}

/** @brief Builds the list and the view, with or without what they hold. */
static void build_scene(bool with_children)
{
    er_reset();
    memset(s_panel, 0, sizeof(s_panel));

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props;
    er_props_default(&props);
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = PAGE_COLOR;
    er_node_set_props(root, &props);

    s_list = er_node_create(ER_NODE_SCROLL_VIEW);
    place_box(s_list, LIST_X, ER_OVERFLOW_VISIBLE);
    er_tree_append_child(root, s_list);
    ERNode* view = er_node_create(ER_NODE_VIEW);
    place_box(view, VIEW_X, ER_OVERFLOW_HIDDEN);
    er_tree_append_child(root, view);

    if (with_children)
    {
        for (int row_index = 0; row_index < ROW_COUNT; row_index++)
        {
            s_rows[row_index] = er_node_create(ER_NODE_VIEW);
            er_tree_append_child(s_list, s_rows[row_index]);
        }
        style_rows(ROW_COLOR);

        ERNode* child = er_node_create(ER_NODE_VIEW);
        er_props_default(&props);
        props.position = ER_POSITION_ABSOLUTE;
        props.left = -20;
        props.top = -20;
        props.width = BOX_SIZE + 40;
        props.height = BOX_SIZE + 40;
        props.background_color = CHILD_COLOR;
        er_node_set_props(child, &props);
        er_tree_append_child(view, child);
    }

    er_tree_set_root(root);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Checks
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Where a pixel of a box lies against its inner rounded edge.
 *
 * @return -1 clear outside the edge, 1 clear inside it, 0 on the edge's own pixels.
 */
static int inner_edge_side(int box_x, int x, int y)
{
    const int inner_size = BOX_SIZE - 2 * s_border_width;
    const int inner_radius = RADIUS - s_border_width;
    const int local_x = x - box_x - s_border_width;
    const int local_y = y - BOX_Y - s_border_width;
    if (local_x < 0 || local_y < 0 || local_x >= inner_size || local_y >= inner_size)
        return -1;
    /* Twice the distance from the nearest corner's arc centre to the pixel's centre, on each axis. */
    const int near_x = local_x < inner_size - 1 - local_x ? local_x : inner_size - 1 - local_x;
    const int near_y = local_y < inner_size - 1 - local_y ? local_y : inner_size - 1 - local_y;
    if (near_x >= inner_radius || near_y >= inner_radius)
        return 1;
    const int offset_x = 2 * (inner_radius - near_x) - 1;
    const int offset_y = 2 * (inner_radius - near_y) - 1;
    const int distance_squared = offset_x * offset_x + offset_y * offset_y;
    const int outside = 2 * inner_radius + 2;
    const int inside = 2 * inner_radius - 2;
    if (distance_squared >= outside * outside)
        return -1;
    return distance_squared <= inside * inside ? 1 : 0;
}

/** @brief Whether a box keeps its picture outside its inner rounded edge and shows its content inside. */
static bool box_is_right(int box_x, uint32_t content_color, const char* name, const char* step)
{
    for (int y = 0; y < PANEL_HEIGHT; y++)
        for (int x = box_x - 10; x < box_x + BOX_SIZE + 10; x++)
        {
            const int side = inner_edge_side(box_x, x, y);
            const uint32_t pixel = s_panel[y * PANEL_WIDTH + x];
            if ((side < 0 && pixel != s_bare[y * PANEL_WIDTH + x]) || (side > 0 && pixel != content_color))
            {
                fprintf(stderr,
                        "FAIL: %s, %s, border %d: pixel (%d,%d) is %08x, %s the rounded edge\n",
                        step,
                        name,
                        s_border_width,
                        x,
                        y,
                        (unsigned)pixel,
                        side < 0 ? "outside" : "inside");
                return false;
            }
        }
    return true;
}

/** @brief Commits, checks both boxes, and with damage rects checks the panel against a full repaint too. */
static bool commit_and_check(bool full_repaint, const char* step)
{
    if (full_repaint)
        er_force_full_repaint();
    er_commit();
    if (!box_is_right(LIST_X, s_row_color, "list", step) || !box_is_right(VIEW_X, CHILD_COLOR, "view", step))
        return false;
    if (full_repaint)
        return true;

    static uint32_t s_drawn[PANEL_PIXELS];
    memcpy(s_drawn, s_panel, sizeof(s_drawn));
    memset(s_panel, 0, sizeof(s_panel));
    er_force_full_repaint();
    er_commit();
    for (int pixel_index = 0; pixel_index < PANEL_PIXELS; pixel_index++)
        if (s_drawn[pixel_index] != s_panel[pixel_index])
        {
            fprintf(stderr,
                    "FAIL: %s, border %d: pixel (%d,%d) is %08x with damage rects, %08x repainted\n",
                    step,
                    s_border_width,
                    pixel_index % PANEL_WIDTH,
                    pixel_index / PANEL_WIDTH,
                    (unsigned)s_drawn[pixel_index],
                    (unsigned)s_panel[pixel_index]);
            return false;
        }
    return true;
}

/** @brief Scrolls the list through its content and recolours its rows, at rest and scrolled. */
static bool run(int border_width, bool full_repaint)
{
    static const int OFFSETS[] = {0, 3, 17, 30, 58, 95, 200, 41, 0};
    s_border_width = border_width;

    build_scene(false);
    er_commit();
    memcpy(s_bare, s_panel, sizeof(s_bare));

    build_scene(true);
    if (!commit_and_check(full_repaint, "first frame"))
        return false;
    for (size_t offset_index = 0; offset_index < sizeof(OFFSETS) / sizeof(OFFSETS[0]); offset_index++)
    {
        char step[64];
        snprintf(
            step, sizeof(step), "%s, offset %d", full_repaint ? "full repaint" : "damage rects", OFFSETS[offset_index]);
        er_scroll_view_set_offset(s_list, 0.0f, (float)OFFSETS[offset_index]);
        if (!commit_and_check(full_repaint, step))
            return false;

        snprintf(step,
                 sizeof(step),
                 "%s, rows at offset %d",
                 full_repaint ? "full repaint" : "damage rects",
                 OFFSETS[offset_index]);
        style_rows((offset_index % 2U) ? ROW_COLOR : ROW_CHANGED_COLOR);
        if (!commit_and_check(full_repaint, step))
            return false;
    }
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Checks: the clip by itself
 ---------------------------------------------------------------------------------------------------------------------*/

#define CLIP_X 30
#define CLIP_Y 20
#define CLIP_WIDTH 70
#define CLIP_HEIGHT 50

static void clear_panel(void)
{
    for (int pixel_index = 0; pixel_index < PANEL_PIXELS; pixel_index++)
        s_panel[pixel_index] = PAGE_COLOR;
}

/** @brief Whether the panel equals a saved picture. */
static bool panel_equals(const uint32_t* expected, const char* step)
{
    for (int pixel_index = 0; pixel_index < PANEL_PIXELS; pixel_index++)
        if (s_panel[pixel_index] != expected[pixel_index])
        {
            fprintf(stderr,
                    "FAIL: %s: pixel (%d,%d) is %08x, expected %08x\n",
                    step,
                    pixel_index % PANEL_WIDTH,
                    pixel_index / PANEL_WIDTH,
                    (unsigned)s_panel[pixel_index],
                    (unsigned)expected[pixel_index]);
            return false;
        }
    return true;
}

/** @brief Drives er_push_clip_rounded() with fills and copies, with no scene. */
static bool clip_alone_is_right(void)
{
    static uint32_t s_expected[PANEL_PIXELS];
    static uint32_t s_source[PANEL_PIXELS];
    static const int RADII[][4] = {{16, 16, 16, 16}, {4, 0, 22, 9}, {0, 0, 0, 12}};
    er_reset();

    for (size_t radii_index = 0; radii_index < sizeof(RADII) / sizeof(RADII[0]); radii_index++)
    {
        const int* radii = RADII[radii_index];

        /* A fill over the whole panel is cut to what a rounded fill of the clip's box paints. */
        clear_panel();
        er_rrect_fill_corners(
            CHILD_COLOR, CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, radii[0], radii[1], radii[2], radii[3]);
        memcpy(s_expected, s_panel, sizeof(s_expected));
        clear_panel();
        er_push_clip_rounded(CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, radii[0], radii[1], radii[2], radii[3]);
        er_blit_fill(CHILD_COLOR, 0, 0, PANEL_WIDTH, PANEL_HEIGHT);
        er_pop_clip_rect();
        if (!panel_equals(s_expected, "fill through a rounded clip"))
            return false;

        /* A copy of the same colour is cut the same way. */
        for (int pixel_index = 0; pixel_index < PANEL_PIXELS; pixel_index++)
            s_source[pixel_index] = CHILD_COLOR;
        clear_panel();
        er_push_clip_rounded(CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, radii[0], radii[1], radii[2], radii[3]);
        er_blit_copy(s_source, PANEL_WIDTH * (int)sizeof(uint32_t), 0, 0, PANEL_WIDTH, PANEL_HEIGHT);
        er_pop_clip_rect();
        if (!panel_equals(s_expected, "copy through a rounded clip"))
            return false;

        /* A rect clip inside it keeps the corners. */
        clear_panel();
        er_push_clip_rect(CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT);
        er_rrect_fill_corners(
            CHILD_COLOR, CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, radii[0], radii[1], radii[2], radii[3]);
        er_pop_clip_rect();
        memcpy(s_expected, s_panel, sizeof(s_expected));
        for (int y = 0; y < PANEL_HEIGHT; y++)
            for (int x = 0; x < PANEL_WIDTH; x++)
                if (x >= CLIP_X + CLIP_WIDTH / 2)
                    s_expected[y * PANEL_WIDTH + x] = PAGE_COLOR;
        clear_panel();
        er_push_clip_rounded(CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, radii[0], radii[1], radii[2], radii[3]);
        er_push_clip_rect(0, 0, CLIP_X + CLIP_WIDTH / 2, PANEL_HEIGHT);
        er_blit_fill(CHILD_COLOR, 0, 0, PANEL_WIDTH, PANEL_HEIGHT);
        er_pop_clip_rect();
        er_pop_clip_rect();
        if (!panel_equals(s_expected, "rect clip inside a rounded clip"))
            return false;
    }

    /* A capture's clip reset leaves the corners out, and popping it brings them back. */
    static uint32_t s_rounded[PANEL_PIXELS];
    clear_panel();
    er_rrect_fill(CHILD_COLOR, CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, RADIUS);
    memcpy(s_rounded, s_panel, sizeof(s_rounded));
    for (int pixel_index = 0; pixel_index < PANEL_PIXELS; pixel_index++)
        s_expected[pixel_index] = CHILD_COLOR;
    clear_panel();
    er_push_clip_rounded(CLIP_X, CLIP_Y, CLIP_WIDTH, CLIP_HEIGHT, RADIUS, RADIUS, RADIUS, RADIUS);
    er_push_clip_reset();
    er_blit_fill(CHILD_COLOR, 0, 0, PANEL_WIDTH, PANEL_HEIGHT);
    if (!panel_equals(s_expected, "fill under a clip reset"))
        return false;
    er_pop_clip_rect();
    clear_panel();
    er_blit_fill(CHILD_COLOR, 0, 0, PANEL_WIDTH, PANEL_HEIGHT);
    er_pop_clip_rect();
    if (!panel_equals(s_rounded, "fill after the clip reset is popped"))
        return false;

    /* With every clip popped a fill is whole again. */
    for (int pixel_index = 0; pixel_index < PANEL_PIXELS; pixel_index++)
        s_expected[pixel_index] = CHILD_COLOR;
    er_blit_fill(CHILD_COLOR, 0, 0, PANEL_WIDTH, PANEL_HEIGHT);
    return panel_equals(s_expected, "fill with no clip");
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

    if (!clip_alone_is_right())
        return EXIT_FAILURE;
    /* No border, a border thinner than the radius, and one that squares the inner corners off. */
    static const int BORDER_WIDTHS[] = {0, 4, RADIUS};
    for (size_t border_index = 0; border_index < sizeof(BORDER_WIDTHS) / sizeof(BORDER_WIDTHS[0]); border_index++)
        if (!run(BORDER_WIDTHS[border_index], true) || !run(BORDER_WIDTHS[border_index], false))
            return EXIT_FAILURE;
    printf("rounded clip: ok\n");
    return EXIT_SUCCESS;
}
