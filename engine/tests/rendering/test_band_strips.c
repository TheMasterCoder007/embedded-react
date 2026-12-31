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
 * Text and opacity layers drawn through a band that copies strips into a framebuffer.
 *
 * A strip draws only the lines of a text that reach it, and picks the line breaking up where the strip above
 * left it. An opacity layer is cut to the strip's rows. Neither may change the picture: a scene of long
 * wrapped texts and see-through groups is drawn with no band, then through bands of several heights, and
 * every commit of a script of changes must leave the same pixels.
 */

#include "er_host.h"
#include "er_scene.h"
#include "renderer_internal.h"
#include "text_renderer.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 200
#define PANEL_HEIGHT 160
#define PANEL_PIXELS (PANEL_WIDTH * PANEL_HEIGHT)
#define BAND_PIXELS_MAX (PANEL_WIDTH * 40)
#define BAND_HEIGHT_COUNT 5
#define COMMIT_COUNT 7
#define STALE_PIXEL 0xFFEE00EEU
#define OPACITY_OPAQUE 255U
#define CHANNEL_MAX 255U
/** @brief Lines the page text must wrap to, so it crosses many strips. */
#define PAGE_LINES_MIN 8
/** @brief Wrapped texts side by side: more of them cross a strip than the renderer carries line breaks for. */
#define COLUMN_COUNT 6
#define COLUMN_PITCH 33
#define TURNED_DEGREES 8.0f

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Rows of the bands the scene is drawn through; 0 draws straight into the framebuffer. */
static const int s_band_heights[BAND_HEIGHT_COUNT] = {0, 1, 3, 10, 40};

static const char s_page[] =
    "A band holds a few rows of the screen. Each strip is drawn into it and copied to the panel, so a page of "
    "text is cut by many strips.\n\nA strip draws the lines that reach it and leaves the rest alone. The quick "
    "brown fox jumps over the lazy dog, again and again, until the page is full.";
static const char s_page_changed[] =
    "A shorter page, changed while it is on screen.\nIt still wraps over a few lines of the panel and is cut by "
    "the strips that draw it.";
static const char s_cut[] = "This text is cut at three lines and ends in an ellipsis however much of it there is "
                            "to draw on the panel, which is more than three lines can hold at this width.";
static const char s_label[] = "Inside a see-through group, over two boxes that overlap";

static uint32_t s_framebuffer[PANEL_PIXELS];
static uint32_t s_reference[COMMIT_COUNT][PANEL_PIXELS];
static uint32_t s_band[BAND_PIXELS_MAX];
static ERRect s_strip; /**< The strip being drawn through the band; no width outside one. */
static int s_strip_count;

static ERNode* s_root;
static ERNode* s_page_text;
static ERNode* s_group;
static ERNode* s_inner_group;
static ERNode* s_group_box;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (backend)
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t div255(uint32_t value)
{
    value += 0x80U;
    return (value + (value >> 8)) >> 8;
}

/** @brief Source-over of a premultiplied pixel onto an opaque one. */
static uint32_t over(uint32_t destination, uint32_t alpha, uint32_t red, uint32_t green, uint32_t blue)
{
    const uint32_t inverse = CHANNEL_MAX - alpha;
    red += div255(((destination >> 16) & 0xFFU) * inverse);
    green += div255(((destination >> 8) & 0xFFU) * inverse);
    blue += div255((destination & 0xFFU) * inverse);
    return 0xFF000000U | (red << 16) | (green << 8) | blue;
}

/** @brief Returns the pixel an op writes: in the band while a strip is open, else in the framebuffer. */
static uint32_t* target_pixel(int x, int y)
{
    if (s_strip.width > 0)
        return &s_band[y * s_strip.width + x];
    return &s_framebuffer[y * PANEL_WIDTH + x];
}

/** @brief Clips an op to the panel, or to the open strip. Returns false when nothing is left. */
static bool clip_operation(int* x, int* y, int* width, int* height, int* source_x, int* source_y)
{
    const int target_width = s_strip.width > 0 ? s_strip.width : PANEL_WIDTH;
    const int target_height = s_strip.width > 0 ? s_strip.height : PANEL_HEIGHT;
    *source_x = *source_y = 0;
    if (*x < 0)
    {
        *source_x = -*x;
        *width += *x;
        *x = 0;
    }
    if (*y < 0)
    {
        *source_y = -*y;
        *height += *y;
        *y = 0;
    }
    if (*x + *width > target_width)
        *width = target_width - *x;
    if (*y + *height > target_height)
        *height = target_height - *y;
    return *width > 0 && *height > 0;
}

static void fill_rect(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)context;
    int source_x, source_y;
    const uint32_t alpha = argb >> 24;
    if (alpha == 0U || !clip_operation(&x, &y, &width, &height, &source_x, &source_y))
        return;
    const uint32_t red = div255(((argb >> 16) & 0xFFU) * alpha);
    const uint32_t green = div255(((argb >> 8) & 0xFFU) * alpha);
    const uint32_t blue = div255((argb & 0xFFU) * alpha);
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
        {
            uint32_t* pixel = target_pixel(column, row);
            *pixel = over(*pixel, alpha, red, green, blue);
        }
}

static void
blend_rect(const void* source, int stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* context)
{
    (void)context;
    int source_x, source_y;
    if (!source || alpha == 0U || !clip_operation(&x, &y, &width, &height, &source_x, &source_y))
        return;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row =
            (const uint32_t*)(const void*)((const uint8_t*)source + (size_t)(source_y + row) * (size_t)stride_bytes)
            + source_x;
        for (int column = 0; column < width; column++)
        {
            const uint32_t source_pixel = source_row[column];
            uint32_t* pixel = target_pixel(x + column, y + row);
            *pixel = over(*pixel,
                          div255((source_pixel >> 24) * alpha),
                          div255(((source_pixel >> 16) & 0xFFU) * alpha),
                          div255(((source_pixel >> 8) & 0xFFU) * alpha),
                          div255((source_pixel & 0xFFU) * alpha));
        }
    }
}

static void copy_rect(const void* source, int stride_bytes, int x, int y, int width, int height, void* context)
{
    blend_rect(source, stride_bytes, (uint8_t)OPACITY_OPAQUE, x, y, width, height, context);
}

/** @brief Opens a strip. The band is left stale: the engine draws every pixel of a strip. */
static void band_begin(int x, int y, int width, int height, void* context)
{
    (void)context;
    s_strip = (ERRect){x, y, width, height};
    s_strip_count++;
    for (int pixel = 0; pixel < BAND_PIXELS_MAX; pixel++)
        s_band[pixel] = STALE_PIXEL;
}

/** @brief Copies the finished strip into the framebuffer. */
static void band_flush(void* context)
{
    (void)context;
    for (int row = 0; row < s_strip.height; row++)
        memcpy(&s_framebuffer[(s_strip.y + row) * PANEL_WIDTH + s_strip.x],
               &s_band[row * s_strip.width],
               (size_t)s_strip.width * sizeof(uint32_t));
    s_strip = (ERRect){0, 0, 0, 0};
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (scene)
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
    props.flex_direction = ER_FLEX_COLUMN;
    props.align_items = ER_ALIGN_STRETCH;
    props.align_self = ER_ALIGN_AUTO;
    props.justify_content = ER_JUSTIFY_FLEX_START;
    props.opacity = OPACITY_OPAQUE;
    return props;
}

static ERProps props_absolute(int x, int y, int width, int height, uint32_t color)
{
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = x;
    props.top = y;
    props.width = width;
    props.height = height;
    props.background_color = color;
    return props;
}

static ERProps props_text(int x, int y, int width, int height, const char* text, uint32_t color)
{
    ERProps props = props_absolute(x, y, width, height, 0U);
    props.text = text;
    props.font_size = 12;
    props.color = color;
    return props;
}

static ERNode* add_node(ERNode* parent, ERNodeType type, const ERProps* props)
{
    ERNode* node = er_node_create(type);
    er_node_set_props(node, props);
    er_tree_append_child(parent, node);
    return node;
}

/** @brief A page of wrapped text on the left, a cut and a centred text on the right, a row of narrow columns, a
 * see-through group over them. */
static void build_scene(void)
{
    s_root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = 0xFF182838U;
    er_node_set_props(s_root, &props);

    props = props_text(4, 3, 110, 154, s_page, 0xFFFFFFFFU);
    s_page_text = add_node(s_root, ER_NODE_TEXT, &props);

    props = props_text(120, 5, 76, 60, s_cut, 0xFFFFD060U);
    props.number_of_lines = 3;
    props.ellipsize_mode = ER_TEXT_ELLIPSIZE_TAIL;
    props.text_decoration = ER_TEXT_DECORATION_UNDERLINE;
    add_node(s_root, ER_NODE_TEXT, &props);

    props = props_text(120, 70, 76, 80, s_label, 0xC0A0FFA0U);
    props.text_align = ER_TEXT_ALIGN_CENTER;
    props.line_height = 17;
    props.font_weight = 1;
    add_node(s_root, ER_NODE_TEXT, &props);

    for (int column = 0; column < COLUMN_COUNT; column++)
    {
        props = props_text(2 + column * COLUMN_PITCH, 96, COLUMN_PITCH - 3, 62, s_cut, 0xFFFF9090U);
        add_node(s_root, ER_NODE_TEXT, &props);
    }

#if ERUI_TRANSFORMS_FULL
    /* A turned text is captured whole for every strip that shows part of it. */
    props = props_text(118, 62, 78, 90, s_label, 0xFFFFFFFFU);
    props.transform_rotate_z = TURNED_DEGREES;
    add_node(s_root, ER_NODE_TEXT, &props);
#endif

    props = props_absolute(60, 30, 120, 110, 0xFF4060C0U);
    props.opacity = 150;
    props.border_radius = 9;
    s_group = add_node(s_root, ER_NODE_VIEW, &props);

    props = props_absolute(10, 8, 70, 50, 0xFFC04040U);
    s_group_box = add_node(s_group, ER_NODE_VIEW, &props);
    props = props_absolute(40, 30, 70, 70, 0xC020A060U);
    props.border_radius = 12;
    props.border_width = 2;
    props.border_color = 0xFFFFFFFFU;
    add_node(s_group, ER_NODE_VIEW, &props);
    props = props_text(6, 4, 108, 100, s_label, 0xFFFFFFFFU);
    add_node(s_group, ER_NODE_TEXT, &props);

    props = props_absolute(20, 50, 90, 55, 0xFF202020U);
    props.opacity = 100;
    s_inner_group = add_node(s_group, ER_NODE_VIEW, &props);
    props = props_text(3, 3, 84, 50, s_page_changed, 0xFFFFFF00U);
    add_node(s_inner_group, ER_NODE_TEXT, &props);

    er_tree_set_root(s_root);
}

/** @brief Changes the scene before a commit: one small change each, so most commits draw a few damage rects. */
static void apply_change(int commit_index)
{
    ERProps props;
    switch (commit_index)
    {
        case 1:
            props = props_text(4, 3, 110, 154, s_page_changed, 0xFFFFFFFFU);
            er_node_set_props(s_page_text, &props);
            break;
        case 2:
            props = props_absolute(60, 30, 120, 110, 0xFF4060C0U);
            props.opacity = 60;
            props.border_radius = 9;
            er_node_set_props(s_group, &props);
            break;
        case 3:
            props = props_absolute(14, 20, 70, 50, 0xFF40C0C0U);
            er_node_set_props(s_group_box, &props);
            break;
        case 4:
            props = props_text(4, 3, 110, 154, s_page, 0xFFB0E0FFU);
            er_node_set_props(s_page_text, &props);
            break;
        case 5:
            props = props_absolute(20, 50, 90, 55, 0xFF202020U);
            props.opacity = 220;
            er_node_set_props(s_inner_group, &props);
            break;
        default:
            er_force_full_repaint();
            break;
    }
}

/**
 * @brief Runs the script through a band of the given rows.
 *
 * @return true when every commit left the reference picture, which a run with no band records.
 */
static bool run_script(int band_rows)
{
    static ERBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    if (band_rows > 0)
    {
        backend.band_pixels = PANEL_WIDTH * band_rows;
        backend.band_begin = band_begin;
        backend.band_flush = band_flush;
    }
    s_strip = (ERRect){0, 0, 0, 0};
    s_strip_count = 0;
    for (int pixel = 0; pixel < PANEL_PIXELS; pixel++)
        s_framebuffer[pixel] = STALE_PIXEL;

    er_reset();
    er_set_backend(&backend);
    er_set_display_buffer_count(1);
    build_scene();
    for (int commit_index = 0; commit_index < COMMIT_COUNT; commit_index++)
    {
        if (commit_index > 0)
            apply_change(commit_index);
        if (band_rows == 0)
            er_force_full_repaint();
        er_commit();
        if (band_rows == 0)
        {
            memcpy(s_reference[commit_index], s_framebuffer, sizeof(s_reference[commit_index]));
            continue;
        }
        for (int y = 0; y < PANEL_HEIGHT; y++)
            for (int x = 0; x < PANEL_WIDTH; x++)
                if (s_framebuffer[y * PANEL_WIDTH + x] != s_reference[commit_index][y * PANEL_WIDTH + x])
                {
                    fprintf(stderr,
                            "FAIL: %d-row band, commit %d, (%d, %d): %08x, expected %08x\n",
                            band_rows,
                            commit_index,
                            x,
                            y,
                            (unsigned)s_framebuffer[y * PANEL_WIDTH + x],
                            (unsigned)s_reference[commit_index][y * PANEL_WIDTH + x]);
                    return false;
                }
    }
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    /* The page has to be long enough to cross the strips. */
    ERTextRenderParams page = {0};
    page.text = s_page;
    page.font_size = 12;
    int page_width = 0;
    int page_lines = 0;
    er_text_measure_lines(&page, 110, &page_width, &page_lines);
    if (page_lines < PAGE_LINES_MIN)
    {
        fprintf(stderr, "FAIL: the page wraps to %d lines, too few to cross the strips\n", page_lines);
        return EXIT_FAILURE;
    }

    for (int index = 0; index < BAND_HEIGHT_COUNT; index++)
    {
        if (!run_script(s_band_heights[index]))
            return EXIT_FAILURE;
        if (s_band_heights[index] > 0 && s_strip_count < COMMIT_COUNT)
        {
            fprintf(stderr, "FAIL: a %d-row band drew %d strips\n", s_band_heights[index], s_strip_count);
            return EXIT_FAILURE;
        }
    }
    printf("PASS\n");
    return EXIT_SUCCESS;
}
