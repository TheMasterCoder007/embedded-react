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
 * A scroll drawn by moving the pixels already on the panel: ERBackend.buffer_scroll.
 *
 * A software backend draws random scenes: a ScrollView of rows, sometimes with a border or rounded
 * corners of its own, inside a frame, under a floating box, over a box behind it, or beside a rect
 * reserved for the host. Each scene runs one script of scrolls and other changes several ways:
 *   - one buffer, fully repainted at every commit: the reference picture of each commit,
 *   - one buffer with buffer_scroll,
 *   - two and three page-flipped buffers with buffer_sync and buffer_scroll,
 *   - one buffer drawn through a band a few rows tall, with buffer_scroll.
 * The buffer just drawn must equal the reference at every commit, and a commit that moved pixels must
 * report every pixel it changed. ER_SCROLL_MOVE_SCENES runs more scenes.
 */

#include "er_host.h"
#include "er_scene.h"
#include "renderer_internal.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 96
#define PANEL_HEIGHT 80
#define PANEL_PIXELS (PANEL_WIDTH * PANEL_HEIGHT)
#define BUFFERS_MAX 3
#define BAND_PIXELS (PANEL_WIDTH * 7)
#define COMMITS_PER_SCENE 24
#define ROWS_MAX 14
#define DEFAULT_SCENES 400
#define STALE_PIXEL 0xFFEE00EEU
#define HOST_PIXEL 0xFF00FFFFU
#define OPACITY_OPAQUE 255U
#define CHANNEL_MAX 255U
/** @brief Moves the default run must make in each mode, so a change that turns the move off is noticed. */
#define MOVES_MIN 500
/** @brief The same for a scroller with a border wider than 1 px. */
#define BORDERED_MOVES_MIN 1000

/** @brief The ways one scene's script is run. */
typedef enum
{
    MODE_REFERENCE = 0,
    MODE_ONE_BUFFER,
    MODE_TWO_BUFFERS,
    MODE_THREE_BUFFERS,
    MODE_BANDED,
    MODE_COUNT
} Mode;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_buffers[BUFFERS_MAX][PANEL_PIXELS];
static uint32_t s_reference[COMMITS_PER_SCENE + 1][PANEL_PIXELS];
static uint32_t s_before[PANEL_PIXELS];
static uint32_t s_band[BAND_PIXELS];
static ERRect s_strip; /**< The strip being drawn through the band; no width outside one. */
static int s_buffer_count;
static int s_back;      /**< The buffer being drawn. */
static int s_presented; /**< The buffer drawn before the last flip. */
static int s_move_calls;
static int s_bordered_moves; /**< Moves made while the scroller had a border wider than 1 px. */
static int s_rounded_moves;  /**< Moves made while the scroller's corners were rounded past its border. */

static uint32_t s_random_state;

static ERNode* s_root;
static ERNode* s_frame; /**< The scroller's parent: the root, or a box inside it. */
static ERNode* s_scroller;
static ERNode* s_floater;
static ERNode* s_rows[ROWS_MAX];
static int s_row_count;
static bool s_horizontal;
static int s_scroller_border; /**< The scroller's border width; 0 for none. */
static int s_scroller_radius; /**< The scroller's corner radius; 0 for square. */
static uint32_t s_scroller_color;
static int s_scroller_padding;
static ERRect s_frame_box;
static ERRect s_scroller_box;
static ERRect s_floater_box;
static ERRect s_reserved;
static int s_offset;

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

/** @brief Returns the pixel an op writes: in the band while a strip is open, else in the buffer being drawn. */
static uint32_t* target_pixel(int x, int y)
{
    if (s_strip.width > 0)
        return &s_band[y * s_strip.width + x];
    return &s_buffers[s_back][y * PANEL_WIDTH + x];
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
    for (int pixel = 0; pixel < BAND_PIXELS; pixel++)
        s_band[pixel] = STALE_PIXEL;
}

/** @brief Copies the finished strip into the buffer. */
static void band_flush(void* context)
{
    (void)context;
    for (int row = 0; row < s_strip.height; row++)
        memcpy(&s_buffers[s_back][(s_strip.y + row) * PANEL_WIDTH + s_strip.x],
               &s_band[row * s_strip.width],
               (size_t)s_strip.width * sizeof(uint32_t));
    s_strip = (ERRect){0, 0, 0, 0};
}

/** @brief Copies the rects from the buffer drawn before the last flip. */
static void buffer_sync(const ERRect* rects, int count, void* context)
{
    (void)context;
    for (int rect_index = 0; rect_index < count; rect_index++)
    {
        const ERRect* rect = &rects[rect_index];
        for (int row = rect->y; row < rect->y + rect->height; row++)
            memcpy(&s_buffers[s_back][row * PANEL_WIDTH + rect->x],
                   &s_buffers[s_presented][row * PANEL_WIDTH + rect->x],
                   (size_t)rect->width * sizeof(uint32_t));
    }
}

/** @brief Fills the area's pixels whose source is in the area from the frame shown last, moved by (dx, dy). */
static void buffer_scroll(const ERRect* area, int dx, int dy, void* context)
{
    (void)context;
    static uint32_t s_source[PANEL_PIXELS];
    s_move_calls++;
    memcpy(s_source, s_buffers[s_buffer_count > 1 ? s_presented : s_back], sizeof(s_source));
    for (int row = area->y; row < area->y + area->height; row++)
        for (int column = area->x; column < area->x + area->width; column++)
        {
            const int source_row = row - dy, source_column = column - dx;
            if (source_row < area->y || source_row >= area->y + area->height || source_column < area->x
                || source_column >= area->x + area->width)
                continue;
            s_buffers[s_back][row * PANEL_WIDTH + column] = s_source[source_row * PANEL_WIDTH + source_column];
        }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (scene)
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t random_below(uint32_t limit)
{
    s_random_state = s_random_state * 1664525U + 1013904223U;
    return (s_random_state >> 8) % limit;
}

static bool random_chance(uint32_t percent)
{
    return random_below(100U) < percent;
}

static int random_between(int low, int high)
{
    return low + (int)random_below((uint32_t)(high - low + 1));
}

/** @brief A colour that is opaque most of the time. */
static uint32_t random_color(uint32_t translucent_percent)
{
    const uint32_t alpha = random_chance(translucent_percent) ? 0x60U + random_below(0x80U) : 0xFFU;
    return (alpha << 24) | (random_below(0x1000000U));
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
    props.flex_direction = ER_FLEX_COLUMN;
    props.align_items = ER_ALIGN_STRETCH;
    props.align_self = ER_ALIGN_AUTO;
    props.justify_content = ER_JUSTIFY_FLEX_START;
    props.opacity = OPACITY_OPAQUE;
    return props;
}

static ERProps props_absolute(const ERRect* box, uint32_t color)
{
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = box->x;
    props.top = box->y;
    props.width = box->width;
    props.height = box->height;
    props.background_color = color;
    return props;
}

/** @brief Gives a row a random length, colour, gap, corners and border. */
static void set_row(ERNode* row)
{
    ERProps props = props_default();
    const int length = random_between(6, 30);
    if (s_horizontal)
        props.width = length;
    else
        props.height = length;
    props.flex_shrink = 0;
    props.background_color = random_color(20U);
    if (random_chance(30U))
        props.margin = random_between(1, 4);
    if (random_chance(15U))
        props.border_radius = (int16_t)random_between(2, 6);
    if (random_chance(15U))
    {
        props.border_width = (int16_t)random_between(1, 2);
        props.border_color = random_color(0U);
    }
    er_node_set_props(row, &props);
}

/** @brief Adds a row at the end, sometimes with a box inside it. */
static void add_row(void)
{
    if (s_row_count >= ROWS_MAX)
        return;
    ERNode* row = er_node_create(ER_NODE_VIEW);
    set_row(row);
    if (random_chance(30U))
    {
        ERNode* inner = er_node_create(ER_NODE_VIEW);
        const ERRect inner_box = {
            random_between(0, 6), random_between(0, 4), random_between(3, 12), random_between(3, 8)};
        const ERProps inner_props = props_absolute(&inner_box, random_color(30U));
        er_node_set_props(inner, &inner_props);
        er_tree_append_child(row, inner);
    }
    er_tree_append_child(s_scroller, row);
    s_rows[s_row_count++] = row;
}

static void remove_row(int row_index)
{
    er_tree_remove_child(s_scroller, s_rows[row_index]);
    er_node_destroy(s_rows[row_index]);
    for (int index = row_index; index + 1 < s_row_count; index++)
        s_rows[index] = s_rows[index + 1];
    s_row_count--;
}

/** @brief Applies the scroller's box, padding and look; a new look only when asked. */
static void set_scroller(bool restyle)
{
    if (restyle)
    {
        /* Mostly see-through or opaque, as lists are; sometimes a tint over what is behind. */
        const uint32_t fill_kind = random_below(10U);
        s_scroller_color = fill_kind < 4U ? 0U : random_color(fill_kind < 6U ? 100U : 0U);
    }
    ERProps props = props_absolute(&s_scroller_box, s_scroller_color);
    props.overflow = ER_OVERFLOW_SCROLL;
    props.flex_direction = s_horizontal ? ER_FLEX_ROW : ER_FLEX_COLUMN;
    if (s_scroller_padding > 0)
        props.padding = s_scroller_padding;
    if (s_scroller_border > 0)
    {
        props.border_width = (int16_t)s_scroller_border;
        props.border_color = 0xFF808080U;
    }
    if (s_scroller_radius > 0)
        props.border_radius = (int16_t)s_scroller_radius;
    er_node_set_props(s_scroller, &props);
}

/** @brief Gives the card around the list a random look: see-through, tinted or opaque, clipping, bordered, round. */
static void set_frame(void)
{
    const uint32_t fill_kind = random_below(10U);
    ERProps props = props_absolute(&s_frame_box, fill_kind < 3U ? 0U : random_color(fill_kind < 5U ? 100U : 0U));
    if (random_chance(30U))
        props.overflow = ER_OVERFLOW_HIDDEN;
    if (random_chance(25U))
    {
        props.border_width = (int16_t)random_between(1, 3);
        props.border_color = random_color(0U);
    }
    if (random_chance(25U))
        props.border_radius = (int16_t)random_between(2, 8);
    er_node_set_props(s_frame, &props);
}

static void set_floater(void)
{
    const ERProps props = props_absolute(&s_floater_box, random_color(25U));
    er_node_set_props(s_floater, &props);
}

/** @brief A random box inside a parent of the given size. */
static ERRect
random_box(int parent_width, int parent_height, int width_min, int width_max, int height_min, int height_max)
{
    ERRect box;
    box.width = random_between(width_min, width_max < parent_width ? width_max : parent_width);
    box.height = random_between(height_min, height_max < parent_height ? height_max : parent_height);
    box.x = random_between(0, parent_width - box.width);
    box.y = random_between(0, parent_height - box.height);
    return box;
}

static void build_scene(void)
{
    s_root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = random_color(0U);
    er_node_set_props(s_root, &props);

    int parent_width = PANEL_WIDTH, parent_height = PANEL_HEIGHT;
    s_frame = s_root;
    if (random_chance(50U))
    {
        s_frame = er_node_create(ER_NODE_VIEW);
        s_frame_box = random_box(PANEL_WIDTH, PANEL_HEIGHT, 60, PANEL_WIDTH, 50, PANEL_HEIGHT);
        set_frame();
        er_tree_append_child(s_root, s_frame);
        parent_width = s_frame_box.width;
        parent_height = s_frame_box.height;
    }

    if (random_chance(20U))
    {
        /* Something behind the list, which shows through a see-through one and does not scroll. */
        ERNode* behind = er_node_create(ER_NODE_VIEW);
        const ERRect behind_box = random_box(parent_width, parent_height, 8, 40, 8, 40);
        props = props_absolute(&behind_box, random_color(20U));
        er_node_set_props(behind, &props);
        er_tree_append_child(s_frame, behind);
    }

    s_horizontal = random_chance(30U);
    s_scroller_border = random_chance(30U) ? random_between(1, 4) : 0;
    s_scroller_radius = random_chance(25U) ? random_between(2, 10) : 0;
    s_scroller_padding = 0;
    s_scroller = er_node_create(ER_NODE_SCROLL_VIEW);
    s_scroller_box = random_box(parent_width, parent_height, 30, parent_width, 24, parent_height);
    /* Sometimes it hangs past its parent, which then clips it or does not. */
    if (random_chance(15U))
        s_scroller_box.x += random_between(-8, 8);
    if (random_chance(15U))
        s_scroller_box.y += random_between(-8, 8);
    set_scroller(true);
    er_tree_append_child(s_frame, s_scroller);
    s_row_count = 0;
    const int row_count = random_between(4, 10);
    for (int row_index = 0; row_index < row_count; row_index++)
        add_row();

    s_floater = NULL;
    if (random_chance(45U))
    {
        /* A box floating over the list: small as a button is, or now and then most of the list's size. */
        s_floater = er_node_create(ER_NODE_VIEW);
        const bool large = random_chance(20U);
        s_floater_box =
            random_box(parent_width, parent_height, large ? 30 : 6, large ? 60 : 16, large ? 24 : 6, large ? 50 : 14);
        set_floater();
        er_tree_append_child(random_chance(70U) ? s_frame : s_root, s_floater);
    }

    s_reserved = (ERRect){0, 0, 0, 0};
    if (random_chance(25U))
        s_reserved = random_box(PANEL_WIDTH, PANEL_HEIGHT, 8, 30, 6, 16);
    er_set_reserved_rect(s_reserved.x, s_reserved.y, s_reserved.width, s_reserved.height);

    er_tree_set_root(s_root);
    s_offset = 0;
}

/** @brief Scrolls to a new offset; the engine clamps it the same way in every run. */
static void scroll_by(int delta)
{
    s_offset += delta;
    if (s_offset < 0)
        s_offset = 0;
    if (s_offset > ROWS_MAX * 40)
        s_offset = ROWS_MAX * 40;
    er_scroll_view_set_offset(s_scroller, s_horizontal ? (float)s_offset : 0.0f, s_horizontal ? 0.0f : (float)s_offset);
    ERScrollOffset placed;
    if (er_scroll_view_get_offset(s_scroller, &placed))
        s_offset = (int)(s_horizontal ? placed.x : placed.y);
}

/** @brief Makes one commit's changes: a scroll most of the time, alone or with something else. */
static void apply_changes(void)
{
    if (random_chance(80U))
    {
        /* A drag's step, a fling's, or a jump of a page or more; sometimes there and back again. */
        const uint32_t kind = random_below(10U);
        const int delta = kind < 6U   ? random_between(-6, 6)
                          : kind < 9U ? random_between(-24, 24)
                                      : random_between(-90, 90);
        scroll_by(delta);
        if (random_chance(8U))
            scroll_by(random_chance(50U) ? -delta : random_between(-4, 4));
    }
    if (!random_chance(35U))
        return;
    switch (random_below(13U))
    {
        case 0U:
        case 1U:
            if (s_row_count > 0)
                set_row(s_rows[random_below((uint32_t)s_row_count)]); /* recolour, and often resize */
            break;
        case 2U:
            if (s_row_count > 2)
                remove_row((int)random_below((uint32_t)s_row_count));
            break;
        case 3U:
            add_row();
            break;
        case 4U:
            if (s_floater)
            {
                s_floater_box.x += random_between(-6, 6);
                s_floater_box.y += random_between(-6, 6);
                set_floater();
            }
            break;
        case 5U:
            if (s_floater)
            {
                er_tree_remove_child(er_node_parent(s_floater), s_floater);
                er_node_destroy(s_floater);
                s_floater = NULL;
            }
            break;
        case 6U:
            /* The list's border or corners change. */
            if (random_chance(50U))
                s_scroller_border = s_scroller_border > 0 ? 0 : random_between(1, 4);
            else
                s_scroller_radius = s_scroller_radius > 0 ? 0 : random_between(2, 10);
            set_scroller(random_chance(50U));
            break;
        case 7U:
            /* The list itself moves or changes size. */
            s_scroller_box.x += random_between(-3, 3);
            s_scroller_box.height += random_between(-4, 4);
            if (s_scroller_box.height < 12)
                s_scroller_box.height = 12;
            set_scroller(false);
            break;
        case 8U:
            /* The card around the list changes its look and nothing else. */
            if (s_frame != s_root)
                set_frame();
            break;
        case 9U:
            /* The card moves or changes size, and the list with it. */
            if (s_frame != s_root)
            {
                s_frame_box.x += random_between(-3, 3);
                s_frame_box.height += random_between(-4, 4);
                set_frame();
            }
            break;
        case 10U:
            /* The list's padding alone: its rows move, its own look does not change. */
            s_scroller_padding = random_between(0, 4);
            set_scroller(false);
            break;
        case 11U:
        {
            ERProps props = props_default();
            props.width = PANEL_WIDTH;
            props.height = PANEL_HEIGHT;
            props.background_color = random_color(0U);
            er_node_set_props(s_root, &props);
            break;
        }
        default:
            er_force_full_repaint();
            break;
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (runs)
 ---------------------------------------------------------------------------------------------------------------------*/

static bool in_reserved(int x, int y)
{
    return x >= s_reserved.x && x < s_reserved.x + s_reserved.width && y >= s_reserved.y
           && y < s_reserved.y + s_reserved.height;
}

/** @brief Draws the host's own pixels into its reserved rect, as a host does after each commit. */
static void draw_host_rect(void)
{
    for (int y = s_reserved.y; y < s_reserved.y + s_reserved.height; y++)
        for (int x = s_reserved.x; x < s_reserved.x + s_reserved.width; x++)
            s_buffers[s_back][y * PANEL_WIDTH + x] = HOST_PIXEL;
}

/**
 * @brief Runs one scene's script in one mode.
 *
 * @return The first commit whose picture is wrong, or -1 when every commit is right.
 */
static int run_scene(uint32_t seed, Mode mode)
{
    static ERBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    if (mode != MODE_REFERENCE)
        backend.buffer_scroll = buffer_scroll;
    if (mode == MODE_TWO_BUFFERS || mode == MODE_THREE_BUFFERS)
        backend.buffer_sync = buffer_sync;
    if (mode == MODE_BANDED)
    {
        backend.band_pixels = BAND_PIXELS;
        backend.band_begin = band_begin;
        backend.band_flush = band_flush;
    }
    s_strip = (ERRect){0, 0, 0, 0};
    s_buffer_count = mode == MODE_TWO_BUFFERS ? 2 : mode == MODE_THREE_BUFFERS ? 3 : 1;

    er_reset();
    er_set_backend(&backend);
    er_set_display_buffer_count(s_buffer_count);
    for (int buffer = 0; buffer < BUFFERS_MAX; buffer++)
        for (int pixel = 0; pixel < PANEL_PIXELS; pixel++)
            s_buffers[buffer][pixel] = STALE_PIXEL;
    s_back = 0;
    s_presented = 0;

    s_random_state = seed;
    build_scene();
    for (int commit_index = 0; commit_index <= COMMITS_PER_SCENE; commit_index++)
    {
        if (commit_index > 0)
            apply_changes();
        /* A host does not always get a frame out between two commits. */
        const bool present = !random_chance(12U);
        if (mode == MODE_REFERENCE)
            er_force_full_repaint();
        memcpy(s_before, s_buffers[s_back], sizeof(s_before));
        const int moves_before = s_move_calls;
        er_commit();
        if (mode == MODE_REFERENCE)
        {
            memcpy(s_reference[commit_index], s_buffers[0], sizeof(s_reference[commit_index]));
            continue;
        }
        for (int y = 0; y < PANEL_HEIGHT; y++)
            for (int x = 0; x < PANEL_WIDTH; x++)
            {
                const uint32_t drawn = s_buffers[s_back][y * PANEL_WIDTH + x];
                if (in_reserved(x, y))
                    continue; /* the host's, whatever the engine left there */
                if (drawn != s_reference[commit_index][y * PANEL_WIDTH + x])
                {
                    fprintf(stderr,
                            "seed %u, mode %d, commit %d, (%d, %d): %08x, expected %08x\n",
                            (unsigned)seed,
                            (int)mode,
                            commit_index,
                            x,
                            y,
                            (unsigned)drawn,
                            (unsigned)s_reference[commit_index][y * PANEL_WIDTH + x]);
                    return commit_index;
                }
            }
        if (s_move_calls != moves_before)
        {
            if (s_scroller_border > 1)
                s_bordered_moves++;
            if (s_scroller_radius > s_scroller_border)
                s_rounded_moves++;
        }
        if (s_buffer_count == 1 && s_move_calls != moves_before)
        {
            /* One buffer shows what changed: every pixel a moving commit changed is reported. */
            ERRect reported = {0, 0, 0, 0};
            const bool has_report = er_get_dirty_rect(&reported);
            for (int y = 0; y < PANEL_HEIGHT; y++)
                for (int x = 0; x < PANEL_WIDTH; x++)
                {
                    if (s_buffers[0][y * PANEL_WIDTH + x] == s_before[y * PANEL_WIDTH + x] || in_reserved(x, y))
                        continue;
                    if (!has_report || x < reported.x || x >= reported.x + reported.width || y < reported.y
                        || y >= reported.y + reported.height)
                    {
                        fprintf(stderr,
                                "seed %u, commit %d: (%d, %d) changed outside the reported rect\n",
                                (unsigned)seed,
                                commit_index,
                                x,
                                y);
                        return commit_index;
                    }
                }
        }
        draw_host_rect();
        if (s_buffer_count > 1 && present)
        {
            s_presented = s_back;
            s_back = (s_back + 1) % s_buffer_count;
            er_display_present();
        }
    }
    return -1;
}

#if ERUI_SHADOWS
/**
 * @brief Scrolls a see-through list inside a card that casts a shadow, and counts the moves made.
 *
 * A shadow shows through a card that is not opaque, so the list's pixels are not flat behind its rows
 * and must be repainted. Behind an opaque card the shadow is hidden, and the pixels can move.
 */
static int moves_over_shadowed_card(uint32_t card_color)
{
    static ERBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    backend.buffer_scroll = buffer_scroll;
    s_buffer_count = 1;
    s_back = 0;
    s_presented = 0;
    er_reset();
    er_set_backend(&backend);
    er_set_display_buffer_count(1);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = 0xFF203040U;
    er_node_set_props(root, &props);

    ERNode* card = er_node_create(ER_NODE_VIEW);
    const ERRect card_box = {10, 10, 70, 60};
    props = props_absolute(&card_box, card_color);
    props.shadow_color = 0xFF000000U;
    props.shadow_opacity = 0.6f;
    props.shadow_radius = 4;
    props.shadow_offset_y = 3.0f;
    er_node_set_props(card, &props);
    er_tree_append_child(root, card);

    ERNode* list = er_node_create(ER_NODE_SCROLL_VIEW);
    const ERRect list_box = {5, 5, 60, 50};
    props = props_absolute(&list_box, 0U);
    props.overflow = ER_OVERFLOW_SCROLL;
    er_node_set_props(list, &props);
    er_tree_append_child(card, list);
    for (int row_index = 0; row_index < 8; row_index++)
    {
        ERNode* row = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.height = 14;
        props.margin = 2;
        props.flex_shrink = 0;
        props.background_color = 0xFF000000U | (uint32_t)(0x202020 * (row_index + 1));
        er_node_set_props(row, &props);
        er_tree_append_child(list, row);
    }
    er_tree_set_root(root);
    er_commit();

    s_move_calls = 0;
    for (int step = 1; step <= 6; step++)
    {
        er_scroll_view_set_offset(list, 0.0f, (float)(step * 5));
        er_commit();
    }
    return s_move_calls;
}
#endif

/**
 * @brief Scrolls a list with a 3 px border of its own, and checks that its pixels move inside the border.
 *
 * The border's top edge is marked on the panel first: a list that scrolls down exposes rows at its bottom,
 * so nothing may draw over the top edge again.
 *
 * @return true when every step moved pixels and the mark is still there.
 */
static bool moves_inside_border(void)
{
    static ERBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    backend.buffer_scroll = buffer_scroll;
    s_buffer_count = 1;
    s_back = 0;
    s_presented = 0;
    er_reset();
    er_set_backend(&backend);
    er_set_display_buffer_count(1);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = 0xFF203040U;
    er_node_set_props(root, &props);

    ERNode* list = er_node_create(ER_NODE_SCROLL_VIEW);
    const ERRect list_box = {10, 10, 70, 60};
    props = props_absolute(&list_box, 0xFFFFFFFFU);
    props.overflow = ER_OVERFLOW_SCROLL;
    props.border_width = 3;
    props.border_color = 0xFF808080U;
    er_node_set_props(list, &props);
    er_tree_append_child(root, list);
    for (int row_index = 0; row_index < 8; row_index++)
    {
        ERNode* row = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.height = 14;
        props.margin = 2;
        props.flex_shrink = 0;
        props.background_color = 0xFF000000U | (uint32_t)(0x202020 * (row_index + 1));
        er_node_set_props(row, &props);
        er_tree_append_child(list, row);
    }
    er_tree_set_root(root);
    er_commit();

    uint32_t* const top_edge = &s_buffers[0][(list_box.y + 1) * PANEL_WIDTH + list_box.x + 1];
    for (int column = 0; column < list_box.width - 2; column++)
        top_edge[column] = STALE_PIXEL;
    s_move_calls = 0;
    for (int step = 1; step <= 6; step++)
    {
        er_scroll_view_set_offset(list, 0.0f, (float)(step * 5));
        er_commit();
    }
    for (int column = 0; column < list_box.width - 2; column++)
        if (top_edge[column] != STALE_PIXEL)
            return false;
    return s_move_calls == 6;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    int scene_count = DEFAULT_SCENES;
    const char* const scenes_text = getenv("ER_SCROLL_MOVE_SCENES");
    if (scenes_text && atoi(scenes_text) > 0)
        scene_count = atoi(scenes_text);

#if ERUI_SHADOWS
    if (moves_over_shadowed_card(0x80FFFFFFU) != 0 || moves_over_shadowed_card(0x00000000U) != 0)
    {
        fprintf(stderr, "FAIL: pixels moved over a shadow that shows through its card\n");
        return EXIT_FAILURE;
    }
    if (moves_over_shadowed_card(0xFFFFFFFFU) != 6)
    {
        fprintf(stderr, "FAIL: no move over an opaque card that casts a shadow\n");
        return EXIT_FAILURE;
    }
#endif

    if (!moves_inside_border())
    {
        fprintf(stderr, "FAIL: a bordered list did not move its pixels inside its border\n");
        return EXIT_FAILURE;
    }

    int moves[MODE_COUNT] = {0};
    for (int scene = 0; scene < scene_count; scene++)
    {
        const uint32_t seed = 0x5C011U + (uint32_t)scene * 2654435761U;
        for (int mode = 0; mode < MODE_COUNT; mode++)
        {
            s_move_calls = 0;
            if (run_scene(seed, (Mode)mode) >= 0)
            {
                fprintf(stderr, "FAIL: scene %d\n", scene);
                return EXIT_FAILURE;
            }
            moves[mode] += s_move_calls;
        }
    }
    printf("%d scenes: %d, %d and %d moved frames with one, two and three buffers, %d through a band\n",
           scene_count,
           moves[MODE_ONE_BUFFER],
           moves[MODE_TWO_BUFFERS],
           moves[MODE_THREE_BUFFERS],
           moves[MODE_BANDED]);
    if (scene_count >= DEFAULT_SCENES)
        for (int mode = MODE_ONE_BUFFER; mode < MODE_COUNT; mode++)
            if (moves[mode] < MOVES_MIN)
            {
                fprintf(stderr, "FAIL: only %d moved frames in mode %d\n", moves[mode], mode);
                return EXIT_FAILURE;
            }
    printf("%d moved frames inside a border wider than 1 px\n", s_bordered_moves);
    if (s_rounded_moves != 0)
    {
        fprintf(stderr, "FAIL: %d moved frames in a scroller rounded past its border\n", s_rounded_moves);
        return EXIT_FAILURE;
    }
    if (scene_count >= DEFAULT_SCENES && s_bordered_moves < BORDERED_MOVES_MIN)
    {
        fprintf(stderr, "FAIL: too few moved frames for a bordered scroller\n");
        return EXIT_FAILURE;
    }
    printf("PASS\n");
    return EXIT_SUCCESS;
}
