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
 * An idle commit does not walk a tree with no dirty node, and a change on a node with nothing in view
 * is settled by the commit that measures it: no flag is left for a paint that cannot reach the node.
 */

#include "er_host.h"
#include "er_node_internal.h"
#include "er_scene.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCREEN 200
#define BOX_SIZE 20
#define OFF_SCREEN_TOP 400
#define OPACITY_OPAQUE 255U
#define FRAME_MS 16U
#define SLIDE_MS 320U
#define SLIDE_DISTANCE 60.0f
#define FADE_OPACITY 0.5f
#define ARC_SIZE 80
#define ARC_IN_VIEW 40
#define ARC_VALUE_MAX 100.0f
#define ARC_VALUE_FIRST 20.0f
#define ARC_VALUE_SECOND 60.0f
#define ARC_VALUE_THIRD 90.0f
#define ROTATION_DEGREES 30.0f
#define PAGE_SIZE 100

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

static ERNode* add_box(ERNode* root, int top)
{
    ERNode* box = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = 0;
    props.top = top;
    props.width = BOX_SIZE;
    props.height = BOX_SIZE;
    props.background_color = 0xFF3366FFU;
    er_node_set_props(box, &props);
    er_tree_append_child(root, box);
    return box;
}

static void animate(ERNode* node, ERAnimationProp prop, float from, float to)
{
    ERAnimationValueHandle value = er_animation_value_create(from);
    er_animation_value_bind(value, node, prop);
    ERAnimationConfig config;
    memset(&config, 0, sizeof(config));
    config.type = ER_ANIMATION_TIMING;
    config.duration_ms = SLIDE_MS;
    config.easing = ER_EASE_LINEAR;
    er_animation_value_animate(value, to, &config);
}

static ERProps arc_props(int top, float value)
{
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = ARC_IN_VIEW;
    props.top = top;
    props.width = ARC_SIZE;
    props.height = ARC_SIZE;
    props.arc_max = ARC_VALUE_MAX;
    props.arc_value = value;
    props.arc_indicator_color = 0xFF0A84FFU;
    props.arc_track_color = 0xFF202020U;
    return props;
}

static bool flagged(const ERNode* node)
{
    return node->dirty || node->source_dirty;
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
    ERNode* visible_box = add_box(root, 0);
    ERNode* off_screen_box = add_box(root, OFF_SCREEN_TOP);
    ERNode* arc = er_node_create(ER_NODE_ARC);
    ERProps arc_node_props = arc_props(OFF_SCREEN_TOP, ARC_VALUE_FIRST);
    er_node_set_props(arc, &arc_node_props);
    er_tree_append_child(root, arc);
    er_tree_set_root(root);

    er_commit(); /* mount */
    er_commit(); /* settle */

    const uint32_t painted_sequence = root->painted_sequence;
    er_commit();
    if (root->painted_sequence != painted_sequence)
        return fail("an idle commit walked a tree with no dirty node");

    /* Both boxes change on every frame. The paint is clipped to the visible one; the other has no pixel to
     * repaint, and each commit that measures it settles it. */
    animate(visible_box, ER_PROP_TRANSLATE_X, 0.0f, SLIDE_DISTANCE);
    animate(off_screen_box, ER_PROP_OPACITY, 1.0f, FADE_OPACITY);
    for (uint32_t elapsed_ms = 0U; elapsed_ms < SLIDE_MS; elapsed_ms += FRAME_MS)
    {
        er_tick(FRAME_MS);
        er_commit();
        if (flagged(visible_box) || flagged(root))
            return fail("the painted nodes were not cleared");
        if (flagged(off_screen_box))
            return fail("the off-screen box kept a flag no paint can clear");
    }

    const uint32_t settled_sequence = root->painted_sequence;
    er_commit();
    if (flagged(off_screen_box))
        return fail("an idle commit marked the off-screen box again");
    if (root->painted_sequence != settled_sequence)
        return fail("an idle commit walked the tree for a change that was settled");

    /* An arc's value changes out of view: only part of it would be redrawn, and that is settled too. */
    arc_node_props.arc_value = ARC_VALUE_SECOND;
    er_node_set_props(arc, &arc_node_props);
    er_commit();
    if (flagged(arc) || flagged(root))
        return fail("the off-screen arc kept a flag no paint can clear");

    /* It comes into view with another value change. None of it is on the panel, so all of it is drawn. */
    arc_node_props = arc_props(ARC_IN_VIEW, ARC_VALUE_THIRD);
    er_node_set_props(arc, &arc_node_props);
    er_commit();
    ERRect dirty_rect = {0, 0, 0, 0};
    if (!er_get_dirty_rect(&dirty_rect) || dirty_rect.x > ARC_IN_VIEW || dirty_rect.y > ARC_IN_VIEW
        || dirty_rect.x + dirty_rect.width < ARC_IN_VIEW + ARC_SIZE
        || dirty_rect.y + dirty_rect.height < ARC_IN_VIEW + ARC_SIZE)
        return fail("an arc that came into view with a new value was drawn in part");
    if (flagged(arc) || flagged(root))
        return fail("the arc was not cleared by the paint that drew it");

#if ERUI_TRANSFORMS_FULL
    /* A rotated box out of view is measured by its turned footprint, and settles the same way. */
    ERProps turned_props = props_default();
    turned_props.position = ER_POSITION_ABSOLUTE;
    turned_props.left = 0;
    turned_props.top = OFF_SCREEN_TOP;
    turned_props.width = BOX_SIZE;
    turned_props.height = BOX_SIZE;
    turned_props.background_color = 0xFF3366FFU;
    turned_props.transform_rotate_z = ROTATION_DEGREES;
    er_node_set_props(off_screen_box, &turned_props);
    er_commit();
    er_commit();
    turned_props.background_color = 0xFFFF6633U;
    er_node_set_props(off_screen_box, &turned_props);
    er_commit();
    if (flagged(off_screen_box) || flagged(root))
        return fail("the off-screen rotated box kept a flag no paint can clear");

    /* Brought into view, it is damaged where it lands. */
    turned_props.top = ARC_IN_VIEW + ARC_SIZE;
    er_node_set_props(off_screen_box, &turned_props);
    er_commit();
    if (!er_get_dirty_rect(&dirty_rect) || dirty_rect.y + dirty_rect.height < ARC_IN_VIEW + ARC_SIZE + BOX_SIZE)
        return fail("a rotated box that came into view was not drawn");

    /* The same inside a clipped page that is out of view, where no paint reaches. First a change
     * inside a rotated parent: it settles, and is drawn when the page comes into view. */
    ERNode* page = add_box(root, OFF_SCREEN_TOP);
    ERProps page_props = props_default();
    page_props.position = ER_POSITION_ABSOLUTE;
    page_props.left = 0;
    page_props.top = OFF_SCREEN_TOP;
    page_props.width = PAGE_SIZE;
    page_props.height = PAGE_SIZE;
    page_props.overflow = ER_OVERFLOW_HIDDEN;
    er_node_set_props(page, &page_props);
    turned_props.top = 0;
    ERNode* turned_parent = add_box(page, 0);
    er_node_set_props(turned_parent, &turned_props);
    ERNode* inner_box = add_box(turned_parent, 0);
    er_commit();
    er_commit();
    ERProps inner_props = props_default();
    inner_props.position = ER_POSITION_ABSOLUTE;
    inner_props.left = 0;
    inner_props.top = 0;
    inner_props.width = BOX_SIZE;
    inner_props.height = BOX_SIZE;
    inner_props.background_color = 0xFF33CC66U;
    er_node_set_props(inner_box, &inner_props);
    const uint32_t inner_sequence = root->painted_sequence;
    er_commit();
    if (flagged(inner_box) || flagged(turned_parent) || flagged(root))
        return fail("a box inside an out-of-view rotated parent kept a flag no paint can clear");
    if (root->painted_sequence != inner_sequence)
        return fail("a change inside an out-of-view rotated parent walked the tree");

    /* Too wide to rotate, so it paints its plain box, and settling records it that way. */
    ERNode* wide_box = add_box(page, BOX_SIZE * 4);
    ERProps wide_props = turned_props;
    wide_props.top = BOX_SIZE * 4;
    wide_props.width = ERUI_TRANSFORM_WIDTH + BOX_SIZE;
    er_node_set_props(wide_box, &wide_props);
    er_commit();
    er_commit();
    wide_props.background_color = 0xFF33CC66U;
    er_node_set_props(wide_box, &wide_props);
    er_commit();
    if (flagged(wide_box) || flagged(root))
        return fail("the out-of-view wide box kept a flag no paint can clear");
    if (!wide_box->has_last_paint || !wide_box->last_paint_untransformed)
        return fail("a box too wide to rotate was recorded as painted rotated");

    page_props.top = 0;
    er_node_set_props(page, &page_props);
    er_commit();
    if (!er_get_dirty_rect(&dirty_rect) || dirty_rect.height < PAGE_SIZE)
        return fail("the page that came into view was not drawn");
    if (flagged(inner_box) || flagged(wide_box) || flagged(root))
        return fail("the page that came into view left a flag behind");
#endif

    printf("PASS: idle commits walk only for a dirty node, and out-of-view changes are settled\n");
    return EXIT_SUCCESS;
}
