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
 * The pico-spi-lcd backend's banded mode against its framebuffer.
 *
 * The backend is built four times for the host: with a framebuffer and banded, each with the dither off and
 * on. The panel is a block of memory behind the two panel ops. A script of changes is drawn through each
 * build, and after every commit the banded panel must hold the framebuffer build's pixels.
 *   - a strip stays within the band and within the panel,
 *   - a small change is sent as its own area, not as full-width rows,
 *   - a commit that changes nothing sends nothing.
 */

#include "er_host.h"
#include "er_scene.h"
#include "pico_spi_lcd_backend.h"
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
/** @brief Rows of the band the banded builds are compiled with; see CMakeLists.txt. */
#define BAND_ROWS 6
#define BAND_PIXELS (PANEL_WIDTH * BAND_ROWS)
#define DITHER_COUNT 2
#define COMMIT_COUNT 8
/** @brief The commit that changes one small box, and the commit that changes nothing. */
#define SMALL_CHANGE_COMMIT 5
#define IDLE_COMMIT 6
#define SMALL_BOX_SIZE 10
#define STALE_PIXEL 0xEEEEU
#define OPACITY_OPAQUE 255U

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/* The four builds of the backend, renamed in CMakeLists.txt. */
bool pico_framebuffer_init(const ErPicoLcdPanelOps* ops, int width, int height);
void pico_framebuffer_present(void);
bool pico_framebuffer_dither_init(const ErPicoLcdPanelOps* ops, int width, int height);
void pico_framebuffer_dither_present(void);
bool pico_banded_init(const ErPicoLcdPanelOps* ops, int width, int height);
void pico_banded_present(void);
bool pico_banded_dither_init(const ErPicoLcdPanelOps* ops, int width, int height);
void pico_banded_dither_present(void);

typedef struct
{
    const char* name;
    bool banded;
    bool (*init)(const ErPicoLcdPanelOps* ops, int width, int height);
    void (*present)(void);
} BackendBuild;

static const BackendBuild s_builds[DITHER_COUNT][2] = {
    {{"framebuffer", false, pico_framebuffer_init, pico_framebuffer_present},
     {"banded", true, pico_banded_init, pico_banded_present}},
    {{"framebuffer, dithered", false, pico_framebuffer_dither_init, pico_framebuffer_dither_present},
     {"banded, dithered", true, pico_banded_dither_init, pico_banded_dither_present}},
};

static const char s_text[] = "Steps 4821 of 8000, a line that wraps over a few rows of the panel";
static const char s_text_changed[] = "Steps 4822";

static uint16_t s_panel[PANEL_PIXELS];
static uint16_t s_reference[COMMIT_COUNT][PANEL_PIXELS];

/** @brief The open window, inclusive, and the next pixel written into it. */
static int s_window_x0, s_window_y0, s_window_x1, s_window_y1;
static int s_cursor_x, s_cursor_y;
/** @brief Pixels left in the open window, and the pixels sent since the count was cleared. */
static size_t s_window_left;
static size_t s_pixels_sent;
static size_t s_largest_window;
static bool s_panel_fault;

static ERNode* s_root;
static ERNode* s_moving_box;
static ERNode* s_group;
static ERNode* s_small_box;
static ERNode* s_label;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (panel)
 ---------------------------------------------------------------------------------------------------------------------*/

static void panel_set_window(int x0, int y0, int x1, int y1)
{
    if (x0 < 0 || y0 < 0 || x1 >= PANEL_WIDTH || y1 >= PANEL_HEIGHT || x1 < x0 || y1 < y0)
    {
        fprintf(stderr, "FAIL: window (%d, %d) to (%d, %d) is not on the panel\n", x0, y0, x1, y1);
        s_panel_fault = true;
        s_window_left = 0U;
        return;
    }
    s_window_x0 = s_cursor_x = x0;
    s_window_y0 = s_cursor_y = y0;
    s_window_x1 = x1;
    s_window_y1 = y1;
    s_window_left = (size_t)(x1 - x0 + 1) * (size_t)(y1 - y0 + 1);
    if (s_window_left > s_largest_window)
        s_largest_window = s_window_left;
}

static void panel_write_pixels(const uint16_t* pixels, size_t count)
{
    if (count > s_window_left)
    {
        fprintf(stderr, "FAIL: %zu pixels written to a window with %zu left\n", count, s_window_left);
        s_panel_fault = true;
        return;
    }
    for (size_t index = 0; index < count; index++)
    {
        s_panel[s_cursor_y * PANEL_WIDTH + s_cursor_x] = pixels[index];
        if (++s_cursor_x > s_window_x1)
        {
            s_cursor_x = s_window_x0;
            s_cursor_y++;
        }
    }
    s_window_left -= count;
    s_pixels_sent += count;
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

/**
 * @brief Boxes in colours between RGB565 levels, a see-through rounded box over text, a see-through group,
 * boxes with large and dashed corners, and a dial.
 *
 * Nothing is aligned to the band or to the dither's four pixels, so a strip starts at any phase.
 */
static void build_scene(void)
{
    s_root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = 0xFF13243BU;
    er_node_set_props(s_root, &props);

    props = props_text(3, 2, 61, 45, s_text, 0xFFE9F1FBU);
    s_label = add_node(s_root, ER_NODE_TEXT, &props);

    props = props_absolute(51, 7, 37, 29, 0xFF6B4A2DU);
    props.border_radius = 7;
    props.border_width = 2;
    props.border_color = 0xFFF3D27BU;
    s_moving_box = add_node(s_root, ER_NODE_VIEW, &props);

    props = props_absolute(9, 31, 53, 23, 0x9A35B56FU);
    props.border_radius = 5;
    add_node(s_root, ER_NODE_VIEW, &props);

    props = props_absolute(5, 47, 85, 30, 0xFF3D5A9BU);
    props.opacity = 170;
    props.border_radius = 6;
    s_group = add_node(s_root, ER_NODE_VIEW, &props);
    props = props_absolute(7, 5, 31, 17, 0xFFB5423FU);
    add_node(s_group, ER_NODE_VIEW, &props);
    props = props_text(27, 9, 55, 18, s_text_changed, 0xFFFFFFFFU);
    add_node(s_group, ER_NODE_TEXT, &props);

    props = props_absolute(77, 39, SMALL_BOX_SIZE, SMALL_BOX_SIZE, 0xFF7F7F7FU);
    s_small_box = add_node(s_root, ER_NODE_VIEW, &props);

    /* Corners too large for corner blocks, so these are drawn row by row across several strips. */
    props = props_absolute(2, 3, 57, 53, 0x00000000U);
    props.border_radius = 25;
    props.border_width = 3;
    props.border_color = 0xFF9FD3FFU;
    add_node(s_root, ER_NODE_VIEW, &props);
    props = props_absolute(63, 41, 31, 37, 0xFF2D6B4AU);
    props.border_top_left_radius = 15;
    props.border_bottom_right_radius = 9;
    props.border_width = 2;
    props.border_color = 0xFFFFFFFFU;
    props.border_style = ER_BORDER_DASHED;
    add_node(s_root, ER_NODE_VIEW, &props);

    props = props_absolute(55, 3, 39, 39, 0x00000000U);
    props.arc_start_angle = 150.0f;
    props.arc_sweep_angle = 240.0f;
    props.arc_width = 6;
    props.arc_value = 62.0f;
    props.arc_max = 100.0f;
    props.arc_track_color = 0xFF404040U;
    props.arc_indicator_color = 0xFF00A0FFU;
    props.arc_knob = ER_ARC_KNOB_CIRCLE;
    props.arc_knob_size = 9;
    props.arc_knob_color = 0xFFFFFFFFU;
    add_node(s_root, ER_NODE_ARC, &props);

    er_tree_set_root(s_root);
}

/** @brief Changes the scene before a commit. */
static void apply_change(int commit_index)
{
    ERProps props;
    switch (commit_index)
    {
        case 1:
            props = props_absolute(33, 13, 37, 29, 0xFF6B4A2DU);
            props.border_radius = 7;
            props.border_width = 2;
            props.border_color = 0xFFF3D27BU;
            er_node_set_props(s_moving_box, &props);
            break;
        case 2:
            props = props_text(3, 2, 61, 45, s_text_changed, 0xFFE9F1FBU);
            er_node_set_props(s_label, &props);
            break;
        case 3:
            props = props_absolute(5, 47, 85, 30, 0xFF3D5A9BU);
            props.opacity = 90;
            props.border_radius = 6;
            er_node_set_props(s_group, &props);
            break;
        case 4:
            props = props_text(3, 2, 61, 45, s_text, 0xFFFFC07FU);
            er_node_set_props(s_label, &props);
            break;
        case SMALL_CHANGE_COMMIT:
            props = props_absolute(77, 39, SMALL_BOX_SIZE, SMALL_BOX_SIZE, 0xFF85837DU);
            er_node_set_props(s_small_box, &props);
            break;
        case IDLE_COMMIT:
            break;
        default:
            er_force_full_repaint();
            break;
    }
}

/**
 * @brief Runs the script through one build of the backend.
 *
 * @return true when every commit left the picture the framebuffer build recorded.
 */
static bool run_script(const BackendBuild* build)
{
    static const ErPicoLcdPanelOps ops = {panel_set_window, panel_write_pixels};
    for (int pixel = 0; pixel < PANEL_PIXELS; pixel++)
        s_panel[pixel] = STALE_PIXEL;
    s_window_left = 0U;
    s_largest_window = 0U;
    s_panel_fault = false;

    er_reset();
    if (!build->init(&ops, PANEL_WIDTH, PANEL_HEIGHT))
    {
        fprintf(stderr, "FAIL: %s: the backend did not come up\n", build->name);
        return false;
    }
    er_set_display_buffer_count(1);
    build_scene();
    for (int commit_index = 0; commit_index < COMMIT_COUNT; commit_index++)
    {
        if (commit_index > 0)
            apply_change(commit_index);
        s_pixels_sent = 0U;
        er_commit();
        build->present();
        if (s_panel_fault)
            return false;

        if (commit_index == IDLE_COMMIT && s_pixels_sent != 0U)
        {
            fprintf(stderr, "FAIL: %s: an idle commit sent %zu pixels\n", build->name, s_pixels_sent);
            return false;
        }
        if (!build->banded)
        {
            memcpy(s_reference[commit_index], s_panel, sizeof(s_reference[commit_index]));
            continue;
        }
        if (commit_index == SMALL_CHANGE_COMMIT && (s_pixels_sent == 0U || s_pixels_sent >= (size_t)BAND_PIXELS))
        {
            fprintf(stderr, "FAIL: %s: a small change sent %zu pixels\n", build->name, s_pixels_sent);
            return false;
        }
        for (int y = 0; y < PANEL_HEIGHT; y++)
            for (int x = 0; x < PANEL_WIDTH; x++)
                if (s_panel[y * PANEL_WIDTH + x] != s_reference[commit_index][y * PANEL_WIDTH + x])
                {
                    fprintf(stderr,
                            "FAIL: %s, commit %d, (%d, %d): %04x, expected %04x\n",
                            build->name,
                            commit_index,
                            x,
                            y,
                            (unsigned)s_panel[y * PANEL_WIDTH + x],
                            (unsigned)s_reference[commit_index][y * PANEL_WIDTH + x]);
                    return false;
                }
    }
    if (build->banded && s_largest_window > (size_t)BAND_PIXELS)
    {
        fprintf(
            stderr, "FAIL: %s: a strip of %zu pixels, the band holds %d\n", build->name, s_largest_window, BAND_PIXELS);
        return false;
    }
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    for (int dither = 0; dither < DITHER_COUNT; dither++)
    {
        if (!run_script(&s_builds[dither][0]) || !run_script(&s_builds[dither][1]))
            return EXIT_FAILURE;
    }
    printf("PASS\n");
    return EXIT_SUCCESS;
}
