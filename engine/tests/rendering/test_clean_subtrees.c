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
 * An idle commit does not walk a tree with no dirty node. It still walks to reach a dirty node the
 * last paint left under a clean parent.
 */

#include "er_node_internal.h"
#include "er_scene.h"
#include "native_renderer.h"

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

static void noop_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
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

int main(void)
{
    EmbeddedRenderBackend backend = {0};
    backend.fill_rect = noop_fill;
    embedded_renderer_set_backend(&backend);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = SCREEN;
    root_props.height = SCREEN;
    root_props.background_color = 0xFFFFFFFFU;
    er_node_set_props(root, &root_props);
    ERNode* visible_box = add_box(root, 0);
    ERNode* off_screen_box = add_box(root, OFF_SCREEN_TOP);
    er_tree_set_root(root);

    er_commit(); /* mount */
    er_commit(); /* settle */

    const uint32_t painted_sequence = root->painted_sequence;
    er_commit();
    if (root->painted_sequence != painted_sequence)
        return fail("an idle commit walked a tree with no dirty node");

    /* Both boxes change. The paint is clipped to the visible one, so the other stays dirty under a clean root. */
    animate(visible_box, ER_PROP_TRANSLATE_X, 0.0f, SLIDE_DISTANCE);
    animate(off_screen_box, ER_PROP_OPACITY, 1.0f, FADE_OPACITY);
    embedded_renderer_tick(FRAME_MS);
    er_commit();
    if (visible_box->dirty || root->dirty)
        return fail("the painted nodes were not cleared");
    if (!off_screen_box->dirty)
        return fail("the off-screen box was cleared by a paint that could not reach it");

    er_commit();
    if (off_screen_box->dirty || off_screen_box->source_dirty)
        return fail("an idle commit did not reach the dirty node under a clean root");

    const uint32_t settled_sequence = root->painted_sequence;
    er_commit();
    if (root->painted_sequence != settled_sequence)
        return fail("an idle commit kept walking after the dirty node was cleared");

    printf("PASS: idle commits walk only for a dirty node\n");
    return EXIT_SUCCESS;
}
