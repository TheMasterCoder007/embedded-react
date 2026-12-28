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
 * A clipping node cuts its children at the inside of its border.
 *
 * A bordered ScrollView holds rows wider and taller than it, and a bordered View with overflow hidden
 * holds a child that hangs past every edge. The list is scrolled and a row recoloured, once with a full
 * repaint at every commit and once with damage rects. After each commit every border pixel must still
 * be the border's colour, nothing may show outside the boxes, and the damage-rect picture must equal a
 * full repaint of the same scene.
 */

#include "er_host.h"
#include "er_scene.h"
#include "renderer_internal.h"

#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 200
#define PANEL_HEIGHT 120
#define PANEL_PIXELS (PANEL_WIDTH * PANEL_HEIGHT)
#define CHANNEL_MAX 255U
#define ROW_COUNT 6
#define ROW_HEIGHT 30

#define PAGE_COLOR 0xFF101010U
#define BORDER_COLOR 0xFFFFFFFFU
#define BOX_COLOR 0xFF203040U
#define ROW_COLOR 0xFFCC3300U
#define ROW_CHANGED_COLOR 0xFF00AA44U
#define CHILD_COLOR 0xFF8800CCU

/** @brief A bordered box on the panel, with the width of each edge of its border. */
typedef struct
{
    int x, y, width, height;
    int left, top, right, bottom;
} BorderedBox;

static const BorderedBox LIST_BOX = {10, 20, 80, 80, 4, 6, 4, 3};
static const BorderedBox VIEW_BOX = {110, 20, 80, 80, 5, 5, 5, 5};

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_panel[PANEL_PIXELS];
static ERNode* s_list;
static ERNode* s_rows[ROW_COUNT];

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

/** @brief Gives a node the box's place, border and background. */
static void place_box(ERNode* node, const BorderedBox* box, uint8_t overflow)
{
    ERProps props;
    er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = (int16_t)box->x;
    props.top = (int16_t)box->y;
    props.width = (int16_t)box->width;
    props.height = (int16_t)box->height;
    props.background_color = BOX_COLOR;
    props.border_color = BORDER_COLOR;
    props.border_width = (int16_t)box->left;
    props.border_top_width = (int16_t)box->top;
    props.border_right_width = (int16_t)box->right;
    props.border_bottom_width = (int16_t)box->bottom;
    props.overflow = overflow;
    er_node_set_props(node, &props);
}

/** @brief Gives a row its size and colour: wider than the list, so it reaches under both side borders. */
static void style_row(ERNode* row, uint32_t color)
{
    ERProps props;
    er_props_default(&props);
    props.height = ROW_HEIGHT;
    props.width = 120;
    props.margin_left = -20;
    props.flex_shrink = 0;
    props.background_color = color;
    er_node_set_props(row, &props);
}

static void build_scene(void)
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
    place_box(s_list, &LIST_BOX, ER_OVERFLOW_VISIBLE);
    er_tree_append_child(root, s_list);
    for (int row_index = 0; row_index < ROW_COUNT; row_index++)
    {
        s_rows[row_index] = er_node_create(ER_NODE_VIEW);
        style_row(s_rows[row_index], ROW_COLOR);
        er_tree_append_child(s_list, s_rows[row_index]);
    }

    ERNode* view = er_node_create(ER_NODE_VIEW);
    place_box(view, &VIEW_BOX, ER_OVERFLOW_HIDDEN);
    er_tree_append_child(root, view);
    ERNode* child = er_node_create(ER_NODE_VIEW);
    er_props_default(&props);
    props.position = ER_POSITION_ABSOLUTE;
    props.left = -20;
    props.top = -20;
    props.width = 120;
    props.height = 120;
    props.background_color = CHILD_COLOR;
    er_node_set_props(child, &props);
    er_tree_append_child(view, child);

    er_tree_set_root(root);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Checks
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Whether every pixel of the box's border is the border's colour and its inside holds none of the page. */
static bool box_is_whole(const BorderedBox* box, const char* name, const char* step)
{
    for (int y = box->y; y < box->y + box->height; y++)
        for (int x = box->x; x < box->x + box->width; x++)
        {
            const bool in_border = x < box->x + box->left || x >= box->x + box->width - box->right
                                   || y < box->y + box->top || y >= box->y + box->height - box->bottom;
            const uint32_t pixel = s_panel[y * PANEL_WIDTH + x];
            if (in_border ? pixel != BORDER_COLOR : (pixel == BORDER_COLOR || pixel == PAGE_COLOR))
            {
                fprintf(stderr, "FAIL: %s, %s: pixel (%d,%d) is %08x\n", step, name, x, y, (unsigned)pixel);
                return false;
            }
        }
    return true;
}

/** @brief Whether the panel shows both borders whole and only the page outside the two boxes. */
static bool panel_is_right(const char* step)
{
    if (!box_is_whole(&LIST_BOX, "list", step) || !box_is_whole(&VIEW_BOX, "view", step))
        return false;
    for (int y = 0; y < PANEL_HEIGHT; y++)
        for (int x = 0; x < PANEL_WIDTH; x++)
        {
            const bool in_list = x >= LIST_BOX.x && x < LIST_BOX.x + LIST_BOX.width && y >= LIST_BOX.y
                                 && y < LIST_BOX.y + LIST_BOX.height;
            const bool in_view = x >= VIEW_BOX.x && x < VIEW_BOX.x + VIEW_BOX.width && y >= VIEW_BOX.y
                                 && y < VIEW_BOX.y + VIEW_BOX.height;
            if (!in_list && !in_view && s_panel[y * PANEL_WIDTH + x] != PAGE_COLOR)
            {
                fprintf(stderr,
                        "FAIL: %s: pixel (%d,%d) outside the boxes is %08x\n",
                        step,
                        x,
                        y,
                        (unsigned)s_panel[y * PANEL_WIDTH + x]);
                return false;
            }
        }
    return true;
}

/** @brief Commits, checks the panel, and with damage rects checks it against a full repaint too. */
static bool commit_and_check(bool full_repaint, const char* step)
{
    if (full_repaint)
        er_force_full_repaint();
    er_commit();
    if (!panel_is_right(step))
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
                    "FAIL: %s: pixel (%d,%d) is %08x with damage rects, %08x repainted\n",
                    step,
                    pixel_index % PANEL_WIDTH,
                    pixel_index / PANEL_WIDTH,
                    (unsigned)s_drawn[pixel_index],
                    (unsigned)s_panel[pixel_index]);
            return false;
        }
    return true;
}

/** @brief Scrolls the list through its content and recolours rows that lie under its border. */
static bool run(bool full_repaint)
{
    static const int OFFSETS[] = {0, 3, 17, 30, 58, 95, 200, 41, 0};
    build_scene();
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

        /* Rows cut by the top and bottom borders at this offset change with nothing else. */
        snprintf(step,
                 sizeof(step),
                 "%s, rows at offset %d",
                 full_repaint ? "full repaint" : "damage rects",
                 OFFSETS[offset_index]);
        for (int row_index = 0; row_index < ROW_COUNT; row_index++)
            style_row(s_rows[row_index], (offset_index % 2U) ? ROW_COLOR : ROW_CHANGED_COLOR);
        if (!commit_and_check(full_repaint, step))
            return false;
    }
    return true;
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

    if (!run(true) || !run(false))
        return EXIT_FAILURE;
    printf("scroll border: ok\n");
    return EXIT_SUCCESS;
}
