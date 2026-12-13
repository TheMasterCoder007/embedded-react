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
 * A rect left to the host: er_set_reserved_rect.
 *
 * A software backend draws into one, two or three buffers, page-flipped with and without buffer_sync. The
 * host keeps its own colour in the reserved rect, as a performance overlay does, and puts it back after a
 * full repaint. At every step the buffer just drawn must match a full repaint everywhere outside the rect
 * and hold the host's colour inside it, and no commit but a full repaint may draw into the rect. A box
 * that sits wholly under the rect, changed with one far from it, must not stay dirty: an idle commit after
 * it paints nothing.
 */

#include "er_node_internal.h"
#include "er_scene.h"
#include "native_renderer.h"
#include "renderer_internal.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define PANEL_WIDTH 96
#define PANEL_HEIGHT 64
#define PANEL_PIXELS (PANEL_WIDTH * PANEL_HEIGHT)
#define BUFFERS_MAX 3
#define STALE_PIXEL 0xFFEE00EEU
#define HOST_PIXEL 0xFF00FF00U
#define OPACITY_OPAQUE 255U
#define EXTENT_FAR (1 << 29)

#define ROOT_COLOR 0xFF102030U
#define WIDE_BOX_COLOR 0xFF3366FFU
#define WIDE_BOX_COLOR_CHANGED 0xFFEE2222U
#define INSIDE_BOX_COLOR 0xFF777777U
#define INSIDE_BOX_COLOR_CHANGED 0xFFFFFFFFU
#define FAR_BOX_COLOR 0xFF00AAAAU
#define FAR_BOX_COLOR_CHANGED 0xFFAA00AAU

/** @brief The host's rect in the bottom-right corner, short of both edges, so a cut leaves four pieces. */
static const ERRect s_reserved = {60, 40, 28, 16};
/** @brief A box over most of the screen, the rect included, as a list scrolling under an overlay. */
static const ERRect s_wide_box = {4, 4, 88, 56};
/** @brief A box wholly under the rect. */
static const ERRect s_inside_box = {64, 44, 12, 8};
/** @brief A box far from the rect, changed with the one under it, so the commit still has rects to paint. */
static const ERRect s_far_box = {8, 8, 10, 10};

typedef enum
{
    STEP_MOUNT = 0,
    STEP_RECOLOR_WIDE,
    STEP_RECOLOR_INSIDE,
    STEP_IDLE_FIRST,
    STEP_IDLE_SECOND,
    STEP_IDLE_THIRD,
    STEP_IDLE_FOURTH,
    STEP_RECOLOR_WIDE_BACK,
    STEP_FULL_REPAINT,
    STEP_RELEASE, /**< The rect goes back to the engine, which paints it from then on. */
    STEP_COUNT
} Step;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_buffers[BUFFERS_MAX][PANEL_PIXELS];
static uint32_t s_reference[STEP_COUNT][PANEL_PIXELS];
static int s_buffer_count;
static int s_back;
static int s_presented;

static int s_operation_count;
static bool s_drew_in_reserved;

static ERNode* s_root;
static ERNode* s_wide;
static ERNode* s_inside;
static ERNode* s_far;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (backend)
 ---------------------------------------------------------------------------------------------------------------------*/

static bool rects_intersect(const ERRect* first, const ERRect* second)
{
    return first->x < second->x + second->width && second->x < first->x + first->width
           && first->y < second->y + second->height && second->y < first->y + first->height;
}

static bool in_reserved(int x, int y)
{
    return x >= s_reserved.x && x < s_reserved.x + s_reserved.width && y >= s_reserved.y
           && y < s_reserved.y + s_reserved.height;
}

/** @brief Clips an op to the panel and notes it. Returns false when nothing is left. */
static bool note_operation(int* x, int* y, int* width, int* height, int* source_x, int* source_y)
{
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
    if (*x + *width > PANEL_WIDTH)
        *width = PANEL_WIDTH - *x;
    if (*y + *height > PANEL_HEIGHT)
        *height = PANEL_HEIGHT - *y;
    if (*width <= 0 || *height <= 0)
        return false;
    s_operation_count++;
    const ERRect operation = {*x, *y, *width, *height};
    s_drew_in_reserved = s_drew_in_reserved || rects_intersect(&operation, &s_reserved);
    return true;
}

static void fill_rect(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)context;
    int source_x, source_y;
    if ((argb >> 24) == 0U || !note_operation(&x, &y, &width, &height, &source_x, &source_y))
        return;
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
            s_buffers[s_back][row * PANEL_WIDTH + column] = argb;
}

static void
blend_rect(const void* source, int stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* context)
{
    (void)context;
    (void)alpha;
    int source_x, source_y;
    if (!source || !note_operation(&x, &y, &width, &height, &source_x, &source_y))
        return;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row =
            (const uint32_t*)(const void*)((const uint8_t*)source + (size_t)(source_y + row) * (size_t)stride_bytes)
            + source_x;
        memcpy(&s_buffers[s_back][(y + row) * PANEL_WIDTH + x], source_row, (size_t)width * sizeof(uint32_t));
    }
}

static void copy_rect(const void* source, int stride_bytes, int x, int y, int width, int height, void* context)
{
    blend_rect(source, stride_bytes, (uint8_t)OPACITY_OPAQUE, x, y, width, height, context);
}

/** @brief Copies the rects from the buffer drawn before the last flip. Not counted as drawing. */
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

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (scene)
 ---------------------------------------------------------------------------------------------------------------------*/

static int fail(const char* message, int buffer_count, bool with_sync, int step)
{
    fprintf(
        stderr, "FAIL (%d buffers, %s, step %d): %s\n", buffer_count, with_sync ? "sync" : "no sync", step, message);
    return EXIT_FAILURE;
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

static void set_box(ERNode* node, const ERRect* box, uint32_t color)
{
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = box->x;
    props.top = box->y;
    props.width = box->width;
    props.height = box->height;
    props.background_color = color;
    er_node_set_props(node, &props);
}

static void build_scene(void)
{
    s_root = er_node_create(ER_NODE_VIEW);
    s_wide = er_node_create(ER_NODE_VIEW);
    s_inside = er_node_create(ER_NODE_VIEW);
    s_far = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = PANEL_WIDTH;
    props.height = PANEL_HEIGHT;
    props.background_color = ROOT_COLOR;
    er_node_set_props(s_root, &props);
    set_box(s_wide, &s_wide_box, WIDE_BOX_COLOR);
    set_box(s_inside, &s_inside_box, INSIDE_BOX_COLOR);
    set_box(s_far, &s_far_box, FAR_BOX_COLOR);
    er_tree_append_child(s_root, s_wide);
    er_tree_append_child(s_root, s_inside);
    er_tree_append_child(s_root, s_far);
    er_tree_set_root(s_root);
}

static void apply_step(Step step)
{
    switch (step)
    {
        case STEP_MOUNT:
            build_scene();
            break;
        case STEP_RECOLOR_WIDE:
            set_box(s_wide, &s_wide_box, WIDE_BOX_COLOR_CHANGED);
            break;
        case STEP_RECOLOR_INSIDE:
            set_box(s_inside, &s_inside_box, INSIDE_BOX_COLOR_CHANGED);
            set_box(s_far, &s_far_box, FAR_BOX_COLOR_CHANGED);
            break;
        case STEP_RECOLOR_WIDE_BACK:
            set_box(s_wide, &s_wide_box, WIDE_BOX_COLOR);
            break;
        case STEP_FULL_REPAINT:
            er_force_full_repaint();
            break;
        case STEP_RELEASE:
            set_box(s_wide, &s_wide_box, WIDE_BOX_COLOR_CHANGED);
            break;
        default:
            break;
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private (runs)
 ---------------------------------------------------------------------------------------------------------------------*/

static void begin_run(int buffer_count, bool with_sync)
{
    static EmbeddedRenderBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = fill_rect;
    backend.copy_rect = copy_rect;
    backend.blend_rect = blend_rect;
    backend.buffer_sync = with_sync ? buffer_sync : NULL;

    er_reset();
    er_set_reserved_rect(0, 0, 0, 0);
    er_set_display_rotation(ER_ROTATION_0, PANEL_WIDTH, PANEL_HEIGHT);
    embedded_renderer_set_backend(&backend);
    er_set_display_buffer_count(buffer_count);

    for (int buffer = 0; buffer < BUFFERS_MAX; buffer++)
        for (int pixel = 0; pixel < PANEL_PIXELS; pixel++)
            s_buffers[buffer][pixel] = STALE_PIXEL;
    s_buffer_count = buffer_count;
    s_back = 0;
    s_presented = 0;
}

static void commit(void)
{
    s_operation_count = 0;
    s_drew_in_reserved = false;
    er_commit();
}

static void present(void)
{
    s_presented = s_back;
    s_back = (s_back + 1) % s_buffer_count;
    er_display_present();
}

/** @brief The host puts its colour back in the rect of one buffer. */
static void host_stamp(int buffer)
{
    for (int row = s_reserved.y; row < s_reserved.y + s_reserved.height; row++)
        for (int column = s_reserved.x; column < s_reserved.x + s_reserved.width; column++)
            s_buffers[buffer][row * PANEL_WIDTH + column] = HOST_PIXEL;
}

/** @brief One buffer, fully repainted at every step, with no rect left to the host. */
static void run_reference(void)
{
    begin_run(1, false);
    for (int step = 0; step < STEP_COUNT; step++)
    {
        apply_step((Step)step);
        er_force_full_repaint();
        commit();
        memcpy(s_reference[step], s_buffers[0], sizeof(s_reference[step]));
    }
}

static int run(int buffer_count, bool with_sync)
{
    begin_run(buffer_count, with_sync);
    /* Buffers that have had their first full frame since the mount or the forced repaint. */
    int whole_frames = 0;
    for (int step = 0; step < STEP_COUNT; step++)
    {
        if (step == STEP_RELEASE)
            er_set_reserved_rect(0, 0, 0, 0);
        apply_step((Step)step);
        if (step == STEP_FULL_REPAINT)
            whole_frames = 0;
        commit();
        const bool reserved = step >= STEP_MOUNT && step < STEP_RELEASE;
        const bool whole_frame = whole_frames < buffer_count && reserved;

        if (reserved && !whole_frame && s_drew_in_reserved)
            return fail("a damage-clipped commit drew in the reserved rect", buffer_count, with_sync, step);
        if (step == STEP_RECOLOR_INSIDE && (s_inside->dirty || s_inside->source_dirty))
            return fail("the box under the rect was left dirty", buffer_count, with_sync, step);
        if (step == STEP_IDLE_FOURTH && s_operation_count != 0)
            return fail("an idle commit painted: a node under the rect stayed dirty", buffer_count, with_sync, step);
        if (step == STEP_RELEASE && !s_drew_in_reserved)
            return fail("a released rect was not painted", buffer_count, with_sync, step);

        /* A host stamps the rect after a full frame, which paints everything. */
        if (whole_frame)
            host_stamp(s_back);
        if (step == STEP_MOUNT)
            er_set_reserved_rect(s_reserved.x, s_reserved.y, s_reserved.width, s_reserved.height);

        for (int pixel = 0; pixel < PANEL_PIXELS; pixel++)
        {
            const bool host_owned = reserved && in_reserved(pixel % PANEL_WIDTH, pixel / PANEL_WIDTH);
            const uint32_t expected = host_owned ? HOST_PIXEL : s_reference[step][pixel];
            if (s_buffers[s_back][pixel] != expected)
                return fail(host_owned ? "the reserved rect lost the host's pixels"
                                       : "the buffer just drawn is not the reference picture",
                            buffer_count,
                            with_sync,
                            step);
        }
        if (whole_frame)
            whole_frames++;
        present();
    }
    return EXIT_SUCCESS;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    run_reference();
    for (int buffer_count = 1; buffer_count <= BUFFERS_MAX; buffer_count++)
        if (run(buffer_count, false) != EXIT_SUCCESS || (buffer_count > 1 && run(buffer_count, true) != EXIT_SUCCESS))
            return EXIT_FAILURE;
    printf("PASS: a reserved rect is left to the host\n");
    return EXIT_SUCCESS;
}
