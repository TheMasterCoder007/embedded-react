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
 * Occlusion culling: a fully opaque node that covers the region being repainted buries everything
 * painted before it, so those layers are skipped entirely instead of being drawn and immediately
 * overwritten. The backend here logs every fill it is handed, which makes "was this layer drawn?"
 * directly observable — a buried layer's colour must simply never reach the backend.
 *
 *   - culled: an opaque full-cover child skips its parent's background and its earlier siblings,
 *   - not culled when the cover cannot prove coverage: translucent, rounded corners (the corner
 *     squares show through), or smaller than the region,
 *   - partial: only the siblings BELOW the cover are skipped, the ones above still paint,
 *   - flags retire: a buried node that changed does not re-damage the same pixels forever, and a
 *     TRANSFORMED sibling is never buried at all (it has no box-shaped footprint to record),
 *   - a translated node buried inside a clipping container still records its translated box, and a
 *     rotated one keeps the container from being buried at all,
 *   - pixel equivalence: the culled frame is byte-identical to one rendered with everything drawn,
 *   - pages: a page inside a ScrollView hides the root's background, alone or with the page beside it,
 *   - cards: a background is painted around opaque children that leave gaps, not under them,
 *   - images: an opaque bitmap hides what is under it as an opaque background does, where it is placed,
 *   - translates: a translated cover hides what is under where it lands,
 *   - tiles: images in rows that cover the region between them hide the background behind the wall,
 *   - random box trees: no frame depends on what the panel held before, and every incremental commit
 *     matches a full repaint.
 *
 * The assertions that a layer WAS skipped are the only ones gated on ERUI_OCCLUSION_CULLING; every
 * "must still paint" and "must look identical" check has to hold with the cull compiled out too.
 */

#include "er_host.h"
#include "er_scene.h"
#include "renderer_internal.h" /* er_force_full_repaint */

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCREEN 200
#define OPACITY_OPAQUE 255U

/* Distinct, easily-recognised layer colours (opaque unless a test overrides the alpha). */
#define COLOR_ROOT 0xFFFFFFFFU  /* root background      */
#define COLOR_DEEP 0xFF0000FFU  /* buried mid layer     */
#define COLOR_INNER 0xFFFF0000U /* buried leaf inside it */
#define COLOR_COVER 0xFF00FF00U /* the opaque occluder  */
#define COLOR_TOP 0xFF00FFFFU   /* sibling ABOVE it     */

/*----------------------------------------------------------------------------------------------------------------------
 - Backend: source-over framebuffer + a log of every fill colour handed to it
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_framebuffer[SCREEN * SCREEN];
static uint32_t s_fills[4096];
static int s_fill_count;
/* Every backend op, not just fills: a transformed node reaches the panel through copy/blend, so a
 * fill-only counter would score "painted nothing" for a subtree that painted plenty. */
static int s_operation_count;
/* Pixels filled in one colour, for measuring how much of a background was painted. */
static uint32_t s_watched_color;
static long s_watched_pixels;
/* Pixels handed over in copies and blends, on the screen or off it. */
static long s_source_pixels;
/* Rows in the tallest copy or blend. */
static int s_tallest_copy;

static void log_reset(void)
{
    s_fill_count = 0;
    s_operation_count = 0;
    s_watched_pixels = 0;
    s_source_pixels = 0;
    s_tallest_copy = 0;
}

/** @brief Whether any fill this frame used the given colour (alpha included). */
static bool drew(uint32_t argb)
{
    for (int fill_index = 0; fill_index < s_fill_count; fill_index++)
        if (s_fills[fill_index] == argb)
            return true;
    return false;
}

static uint32_t div255(uint32_t value)
{
    return (value + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
}

static void fb_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    const uint32_t alpha = (argb >> 24) & 0xFFU;
    if (alpha == 0U || width <= 0 || height <= 0)
        return;
    s_operation_count++;
    if (s_fill_count < (int)(sizeof(s_fills) / sizeof(s_fills[0])))
        s_fills[s_fill_count++] = argb;
    for (int row = y; row < y + height; row++)
    {
        if (row < 0 || row >= SCREEN)
            continue;
        for (int column = x; column < x + width; column++)
        {
            if (column < 0 || column >= SCREEN)
                continue;
            if (argb == s_watched_color)
                s_watched_pixels++;
            uint32_t* destination = &s_framebuffer[row * SCREEN + column];
            if (alpha == 0xFFU)
            {
                *destination = 0xFF000000U | (argb & 0x00FFFFFFU);
            }
            else
            {
                const uint32_t inverse_alpha = ER_CHANNEL_MAX - alpha;
                const uint32_t destination_red = (*destination >> 16) & 0xFFU,
                               destination_green = (*destination >> 8) & 0xFFU, destination_blue = *destination & 0xFFU;
                const uint32_t source_red = (argb >> 16) & 0xFFU, source_green = (argb >> 8) & 0xFFU,
                               source_blue = argb & 0xFFU;
                *destination = 0xFF000000U
                               | ((div255(source_red * alpha) + div255(destination_red * inverse_alpha)) << 16)
                               | ((div255(source_green * alpha) + div255(destination_green * inverse_alpha)) << 8)
                               | (div255(source_blue * alpha) + div255(destination_blue * inverse_alpha));
            }
        }
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Source-over composites premultiplied pixels, scaled by a global alpha, into the framebuffer.
 *
 * Real compositing rather than a counter, so a transformed node — which reaches the panel only through
 * copy/blend — lands in s_framebuffer and a pixel comparison can see where it was left.
 */
static void fb_composite(const void* source, int stride, uint32_t alpha, int x, int y, int width, int height)
{
    s_operation_count++;
    s_source_pixels += (long)width * height;
    if (height > s_tallest_copy)
        s_tallest_copy = height;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row = (const uint32_t*)((const uint8_t*)source + (size_t)row * (size_t)stride);
        for (int column = 0; column < width; column++)
        {
            const int destination_x = x + column, destination_y = y + row;
            if (destination_x < 0 || destination_x >= SCREEN || destination_y < 0 || destination_y >= SCREEN)
                continue;
            const uint32_t pixel = source_row[column];
            const uint32_t source_alpha = div255(((pixel >> 24) & 0xFFU) * alpha);
            if (source_alpha == 0U)
                continue;
            const uint32_t inverse_alpha = ER_CHANNEL_MAX - source_alpha;
            uint32_t* destination = &s_framebuffer[destination_y * SCREEN + destination_x];
            const uint32_t destination_red = (*destination >> 16) & 0xFFU,
                           destination_green = (*destination >> 8) & 0xFFU, destination_blue = *destination & 0xFFU;
            *destination = 0xFF000000U
                           | ((div255(((pixel >> 16) & 0xFFU) * alpha) + div255(destination_red * inverse_alpha)) << 16)
                           | ((div255(((pixel >> 8) & 0xFFU) * alpha) + div255(destination_green * inverse_alpha)) << 8)
                           | (div255((pixel & 0xFFU) * alpha) + div255(destination_blue * inverse_alpha));
        }
    }
}

static void fb_copy(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    fb_composite(source, stride, 255U, x, y, width, height);
}

static void fb_blend(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    fb_composite(source, stride, alpha, x, y, width, height);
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

/** @brief Absolutely positioned box, so every test scene has exact, layout-independent geometry. */
static ERProps box(int x, int y, int width, int height, uint32_t argb)
{
    ERProps props = props_default();
    props.position = ER_POSITION_ABSOLUTE;
    props.left = (int16_t)x;
    props.top = (int16_t)y;
    props.width = (int16_t)width;
    props.height = (int16_t)height;
    props.background_color = argb;
    return props;
}

static int fail(const char* message)
{
    fprintf(stderr, "FAIL: %s\n", message);
    return EXIT_FAILURE;
}

/**
 * @brief Builds root → [deep → inner, cover, top].
 *
 * `deep` and `inner` sit under `cover`; `top` is painted after it. The caller supplies cover's
 * type and props so each test can vary exactly one thing about the would-be occluder.
 */
static void build_as(ERNodeType cover_type, const ERProps* cover_props, ERNode** out_inner, ERNode** out_cover)
{
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);

    ERNode* deep = er_node_create(ER_NODE_VIEW);
    ERProps deep_props = box(0, 0, SCREEN, SCREEN, COLOR_DEEP);
    er_node_set_props(deep, &deep_props);

    ERNode* inner = er_node_create(ER_NODE_VIEW);
    ERProps inner_props = box(20, 20, 100, 100, COLOR_INNER);
    er_node_set_props(inner, &inner_props);
    er_tree_append_child(deep, inner);

    ERNode* cover = er_node_create(cover_type);
    er_node_set_props(cover, cover_props);

    ERNode* top = er_node_create(ER_NODE_VIEW);
    ERProps top_props = box(150, 150, 40, 40, COLOR_TOP);
    er_node_set_props(top, &top_props);

    er_tree_append_child(root, deep);
    er_tree_append_child(root, cover);
    er_tree_append_child(root, top);
    er_tree_set_root(root);

    if (out_inner)
        *out_inner = inner;
    if (out_cover)
        *out_cover = cover;
}

/** @brief build_as() with a View as the would-be occluder. */
static void build(const ERProps* cover_props, ERNode** out_inner, ERNode** out_cover)
{
    build_as(ER_NODE_VIEW, cover_props, out_inner, out_cover);
}

/** @brief Renders one full frame with a clean fill log. */
static void full_frame(void)
{
    er_force_full_repaint();
    log_reset();
    er_commit();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests
 ---------------------------------------------------------------------------------------------------------------------*/

/* The headline behaviour: an opaque full-cover child buries the root's background and its earlier
 * siblings, and none of them is drawn at all. The sibling painted AFTER it still is. */
static int check_opaque_cover_culls(void)
{
    ERProps cover_props = box(0, 0, SCREEN, SCREEN, COLOR_COVER);
    build(&cover_props, NULL, NULL);
    full_frame();

#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT))
        return fail("root background drew under a full opaque cover");
    if (drew(COLOR_DEEP) || drew(COLOR_INNER))
        return fail("buried subtree drew under a full opaque cover");
#endif
    if (!drew(COLOR_COVER))
        return fail("the occluder itself did not draw");
    if (!drew(COLOR_TOP))
        return fail("the sibling above the occluder was wrongly culled");

    /* And the result is what it should be: green everywhere except the top sibling's corner. */
    if ((s_framebuffer[100 * SCREEN + 100] & 0x00FFFFFFU) != (COLOR_COVER & 0x00FFFFFFU))
        return fail("centre pixel is not the occluder's colour");
    if ((s_framebuffer[170 * SCREEN + 170] & 0x00FFFFFFU) != (COLOR_TOP & 0x00FFFFFFU))
        return fail("top sibling did not land on screen");
    return EXIT_SUCCESS;
}

/* A translucent cover blends with what is beneath it, so nothing below may be skipped. */
static int check_translucent_cover_does_not_cull(void)
{
    ERProps cover_props = box(0, 0, SCREEN, SCREEN, 0x8000FF00U);
    build(&cover_props, NULL, NULL);
    full_frame();

    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under a TRANSLUCENT cover");
    return EXIT_SUCCESS;
}

/* A shown Modal's backdrop fills the whole root, whatever the Modal's own box. When it is opaque it hides
 * everything painted before the Modal, so a sheet over a busy screen repaints only itself; the default
 * translucent dim hides nothing. */
static int check_modal_backdrop(void)
{
    for (int opaque = 1; opaque >= 0; opaque--)
    {
        ERProps modal_props = box(60, 60, 80, 80, COLOR_COVER); /* the sheet: far from full-screen */
        modal_props.modal_visible = 1;
        modal_props.backdrop_color = opaque ? 0xFF000000U : 0x99000000U; /* the default translucent dim */
        build_as(ER_NODE_MODAL, &modal_props, NULL, NULL);
        full_frame();

        if (!drew(COLOR_COVER) || !drew(COLOR_TOP))
            return fail("the modal's own box or the sibling above it did not draw");
        if (!opaque)
        {
            if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
                return fail("the screen under a TRANSLUCENT modal backdrop was skipped");
            continue;
        }
        if (!drew(0xFF000000U))
            return fail("the opaque modal backdrop did not draw");
#if ERUI_OCCLUSION_CULLING
        if (drew(COLOR_ROOT) || drew(COLOR_DEEP) || drew(COLOR_INNER))
            return fail("the screen under an opaque modal backdrop was drawn");
#endif
        if ((s_framebuffer[10 * SCREEN + 10] & 0x00FFFFFFU) != 0U)
            return fail("the backdrop does not cover the screen outside the modal's box");
        if ((s_framebuffer[100 * SCREEN + 100] & 0x00FFFFFFU) != (COLOR_COVER & 0x00FFFFFFU))
            return fail("the modal's own box did not land on screen");
    }

    /* A backdrop with no alpha is no backdrop: the screen outside the modal's box keeps its own colour. */
    ERProps modal_props = box(60, 60, 80, 80, COLOR_COVER);
    modal_props.modal_visible = 1;
    modal_props.backdrop_color = 0U;
    build_as(ER_NODE_MODAL, &modal_props, NULL, NULL);
    full_frame();
    if (drew(0U) || drew(0x99000000U))
        return fail("a modal with a transparent backdrop drew one");
    if ((s_framebuffer[10 * SCREEN + 10] & 0x00FFFFFFU) != (COLOR_DEEP & 0x00FFFFFFU))
        return fail("a transparent backdrop changed the screen outside the modal's box");
    if ((s_framebuffer[100 * SCREEN + 100] & 0x00FFFFFFU) != (COLOR_COVER & 0x00FFFFFFU))
        return fail("the modal's own box did not land on screen without a backdrop");

    /* A modal that sets none gets the default dim. */
    ERProps defaults;
    er_props_default(&defaults);
    if (defaults.backdrop_color != 0x99000000U)
        return fail("the default props have no modal backdrop");
    return EXIT_SUCCESS;
}

/* Rounded corners leave the corner squares showing whatever is underneath. */
static int check_rounded_cover_does_not_cull(void)
{
    ERProps cover_props = box(0, 0, SCREEN, SCREEN, COLOR_COVER);
    cover_props.border_radius = 16;
    build(&cover_props, NULL, NULL);
    full_frame();

    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under a ROUNDED cover");
    return EXIT_SUCCESS;
}

/* A cover smaller than the repaint region cannot bury it. */
static int check_partial_cover_does_not_cull(void)
{
    ERProps cover_props = box(0, 0, SCREEN, SCREEN - 1, COLOR_COVER);
    build(&cover_props, NULL, NULL);
    full_frame();

    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under a cover one row short of the region");
    return EXIT_SUCCESS;
}

/*
 * A buried node that changes must still retire its dirty flags. If it did not, the damage pre-pass
 * would read it as changed (or moved) on every following commit and repaint the same buried pixels
 * for as long as it stayed hidden — a permanent, invisible cost.
 */
static int check_buried_change_retires(void)
{
    ERNode* inner = NULL;
    ERProps cover_props = box(0, 0, SCREEN, SCREEN, COLOR_COVER);
    build(&cover_props, &inner, NULL);
    full_frame();

    /* Recolour + move the buried leaf: source-dirty AND moved, the two damage sources. */
    ERProps inner_props = box(30, 35, 90, 80, 0xFF123456U);
    er_node_set_props(inner, &inner_props);
    log_reset();
    er_commit();
#if ERUI_OCCLUSION_CULLING
    if (drew(0xFF123456U))
        return fail("buried leaf drew its change");
#endif

    /* Nothing changed since: the commit must be a complete no-op, not a repeat of the same damage. */
    log_reset();
    er_commit();
    if (s_operation_count != 0)
        return fail("a buried change re-damaged on the following idle commit");
    return EXIT_SUCCESS;
}

#if ERUI_TRANSFORMS_FULL
/*
 * A TRANSFORMED sibling must never be buried. Burying it skips the scratch capture that gives it a
 * transformed AABB, so its last_paint_rect is recorded as the raw box; the damage pre-pass measures it
 * as an AABB, the two never agree, and it reads as "moved" on every commit from then on.
 *
 * Nothing looks wrong on screen — a move-only damage sets no dirty flag, so the region is damaged and
 * repainted by nobody. What leaks is the REPORT: er_get_dirty_rect() names that region again on every
 * idle commit, so a partial-update host re-transfers it forever. The assertion is therefore that an
 * idle commit leaves the reported rect exactly where the last real change put it.
 */
static int check_transformed_sibling_not_buried(void)
{
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);

    ERNode* spun = er_node_create(ER_NODE_VIEW);
    ERProps spun_props = box(40, 40, 80, 80, COLOR_DEEP);
    spun_props.transform_rotate_z = 30.0f; /* not translate-only: measured by its transformed AABB */
    er_node_set_props(spun, &spun_props);

    ERNode* cover = er_node_create(ER_NODE_VIEW);
    ERProps cover_props = box(0, 0, SCREEN, SCREEN, COLOR_COVER);
    er_node_set_props(cover, &cover_props);

    /* A small opaque marker on top, far from the rotated node, to give the reported rect a known
     * value that the rotated node's AABB (0,40 110x110) could never be mistaken for. */
    ERNode* marker = er_node_create(ER_NODE_VIEW);
    ERProps marker_props = box(160, 160, 20, 20, COLOR_TOP);
    er_node_set_props(marker, &marker_props);

    er_tree_append_child(root, spun);
    er_tree_append_child(root, cover); /* painted after the rotated node: would bury it */
    er_tree_append_child(root, marker);
    er_tree_set_root(root);

    full_frame();
    er_commit();
    er_commit(); /* settle */

    /* One real change, so the reported rect is the marker and nothing else. */
    ERProps recoloured_marker_props = box(160, 160, 20, 20, 0xFF00AAFFU);
    er_node_set_props(marker, &recoloured_marker_props);
    er_commit();

    ERRect after_change;
    if (!er_get_dirty_rect(&after_change))
        return fail("recolouring the marker reported no damage");
    if (after_change.x < 100)
        return fail("the marker's own change reported a region far from the marker");

    /* Nothing has changed since. The report must not move. */
    for (int commit_index = 0; commit_index < 3; commit_index++)
    {
        er_commit();
        ERRect idle;
        if (!er_get_dirty_rect(&idle))
            return fail("the dirty rect vanished across an idle commit");
        if (idle.x != after_change.x || idle.y != after_change.y || idle.width != after_change.width
            || idle.height != after_change.height)
            return fail("a buried TRANSFORMED sibling re-damages its footprint on every idle commit");
    }
    return EXIT_SUCCESS;
}
#endif

/**
 * @brief Slides a pill along a clipping bar under an opaque panel, then compares the frame with a full repaint.
 *
 * The scene from issues #312 and #369: a bar that clips, a pill sliding in from the right, and an opaque panel
 * at the bar's right end, painted after it, whose child changes between the moves. Every other commit repaints
 * only that child, so the panel covers the whole damage region and the cull can bury the bar.
 *
 * @param[in] rotate_z  The pill's rotation in degrees; 0 leaves it translate-only.
 * @param[in] animated  Drive every change through animated values instead of props, so no commit after the
 *                      first runs a layout pass: the pill is laid out translate-only and the rotation, the
 *                      slide and the blink (an opacity toggle) all arrive on the native driver.
 *
 * @return true when the settled frame matches a full repaint of the same scene.
 */
static bool slide_under_cover_matches_full_repaint(float rotate_z, bool animated)
{
    static uint32_t reference[SCREEN * SCREEN];
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);

    ERNode* bar = er_node_create(ER_NODE_VIEW);
    ERProps bar_props = box(0, 0, SCREEN, 40, 0U);
    bar_props.overflow = ER_OVERFLOW_HIDDEN;
    er_node_set_props(bar, &bar_props);

    ERNode* pill = er_node_create(ER_NODE_VIEW);
    ERProps pill_props = box(0, 10, 40, 20, COLOR_DEEP);
    pill_props.transform_translate_x = 140.0f;
    pill_props.transform_rotate_z = animated ? 0.0f : rotate_z;
    er_node_set_props(pill, &pill_props);
    er_tree_append_child(bar, pill);

    ERNode* panel = er_node_create(ER_NODE_VIEW);
    ERProps panel_props = box(150, 0, 50, 40, COLOR_COVER);
    er_node_set_props(panel, &panel_props);

    ERNode* blink = er_node_create(ER_NODE_VIEW);
    ERProps blink_props = box(20, 15, 10, 10, COLOR_TOP);
    er_node_set_props(blink, &blink_props);
    er_tree_append_child(panel, blink);

    er_tree_append_child(root, bar);
    er_tree_append_child(root, panel); /* painted after the bar: covers the damage whenever only `blink` repaints */
    er_tree_set_root(root);

    full_frame();

    ERAnimationValueHandle slide = er_animation_value_create(140.0f);
    ERAnimationValueHandle spin = er_animation_value_create(0.0f);
    ERAnimationValueHandle fade = er_animation_value_create(1.0f);
    if (animated)
    {
        er_animation_value_bind(slide, pill, ER_PROP_TRANSLATE_X);
        er_animation_value_bind(spin, pill, ER_PROP_ROTATE_Z);
        er_animation_value_bind(fade, blink, ER_PROP_OPACITY);
        er_animation_value_set(spin, rotate_z);
        er_commit();
    }

    bool fade_on = false;
    for (int translate_x = 140; translate_x >= 0; translate_x -= 20)
    {
        fade_on = !fade_on;
        if (animated)
            er_animation_value_set(fade, fade_on ? 0.5f : 1.0f);
        else
        {
            blink_props.background_color = fade_on ? 0xFFE0E040U : COLOR_TOP;
            er_node_set_props(blink, &blink_props);
        }
        er_commit();

        if (animated)
            er_animation_value_set(slide, (float)translate_x);
        else
        {
            pill_props.transform_translate_x = (float)translate_x;
            er_node_set_props(pill, &pill_props);
        }
        er_commit();
    }

    memcpy(reference, s_framebuffer, sizeof(reference));
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    full_frame();
    return memcmp(reference, s_framebuffer, sizeof(reference)) == 0;
}

/*
 * A translated node under an opaque cover must record where its pixels are (issue #312). A clipping container
 * leaves its children's transforms out of subtree_prunable, so the cull can bury a translated child of one;
 * render_tree walks it occluded and must still apply the translate offset, or it records its untranslated box
 * and the next move erases that box instead of the pixels it painted, leaving a trail.
 */
static int check_translated_node_under_cover_leaves_no_trail(void)
{
    if (!slide_under_cover_matches_full_repaint(0.0f, false))
        return fail("a translated node walked under an opaque cover left a trail when it next moved");
    return EXIT_SUCCESS;
}

#if ERUI_TRANSFORMS_FULL
/*
 * The same slide with the pill rotated (issue #369). An occluded walk skips the capture, so it cannot record the
 * transformed footprint the node's pixels occupy, and a record at the raw box would leave the rotated corners on
 * screen after the next move. The cull must not bury the clipping bar at all while it holds such a node, even
 * though the bar's subtree_prunable leaves the clipped child's transform out.
 *
 * Run twice: with the rotation set as a prop, and with it arriving on the native driver after the last layout
 * pass, where nothing but the animation itself can tell the cached flag that the bar now holds one.
 */
static int check_rotated_node_in_clipper_not_buried(void)
{
    if (!slide_under_cover_matches_full_repaint(30.0f, false))
        return fail("a rotated node inside a clipping container left a trail after being buried by an opaque cover");
    if (!slide_under_cover_matches_full_repaint(30.0f, true))
        return fail("a node rotated by an animation inside a clipping container left a trail after being buried");
    return EXIT_SUCCESS;
}

/*
 * A commit whose only change lands off-screen paints nothing, but still walks the tree, marked occluded, to retire
 * the changed node's flags. The dirty chain reaches the root, so every node on that walk refreshes its paint
 * record. A rotated node the walk does not capture must still record the transformed footprint its pixels
 * occupy, or its next move erases the raw box instead and leaves the rotated corners on screen.
 *
 * Two nodes whose real paint falls back to the raw box ride along, so the walk has to predict the capture's
 * admission rather than assume it: a rotated child of the rotated node (a capture is already running) and a
 * rotated strip too wide for the transform source. A wrong guess for the strip over-erases rather than
 * trails, so it is caught by the reported dirty rect instead: a record the damage pre-pass does not predict
 * re-damages on every commit.
 *
 * @param[in] three_d  Tilt the three nodes with rotateX/rotateY and perspective instead of rotating them in
 *                     the plane, so the walk takes the homography path instead of the affine one.
 *
 * @return NULL when every check holds, otherwise what failed.
 */
static const char* offscreen_change_keeps_transformed_footprint(bool three_d)
{
    static uint32_t reference[SCREEN * SCREEN];
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);

    ERNode* spun = er_node_create(ER_NODE_VIEW);
    ERProps spun_props = box(40, 40, 60, 30, COLOR_DEEP);
    er_node_set_props(spun, &spun_props);

    ERNode* nested = er_node_create(ER_NODE_VIEW);
    ERProps nested_props = box(10, 5, 20, 10, COLOR_INNER);
    er_node_set_props(nested, &nested_props);
    er_tree_append_child(spun, nested);

    ERNode* wide = er_node_create(ER_NODE_VIEW);
    ERProps wide_props = box(-30, 150, ERUI_TRANSFORM_WIDTH + 10, 12, COLOR_COVER);
    er_node_set_props(wide, &wide_props);

#if ERUI_3D_TRANSFORMS
    if (three_d)
    {
        spun_props.transform_rotate_y = 50.0f;
        spun_props.transform_perspective = 150.0f;
        nested_props.transform_rotate_x = 40.0f;
        nested_props.transform_perspective = 100.0f;
        wide_props.transform_rotate_x = 30.0f;
        wide_props.transform_perspective = 200.0f;
    }
    else
#endif
    {
        (void)three_d;
        spun_props.transform_rotate_z = 30.0f;
        nested_props.transform_rotate_z = 20.0f;
        wide_props.transform_rotate_z = 3.0f;
    }
    er_node_set_props(spun, &spun_props);
    er_node_set_props(nested, &nested_props);
    er_node_set_props(wide, &wide_props);

    /* Entirely left of the screen: its damage clamps to nothing. */
    ERNode* offscreen = er_node_create(ER_NODE_VIEW);
    ERProps offscreen_props = box(-100, 0, 20, 20, COLOR_TOP);
    er_node_set_props(offscreen, &offscreen_props);

    ERNode* marker = er_node_create(ER_NODE_VIEW);
    ERProps marker_props = box(180, 180, 10, 10, COLOR_TOP);
    er_node_set_props(marker, &marker_props);

    er_tree_append_child(root, spun);
    er_tree_append_child(root, wide);
    er_tree_append_child(root, offscreen);
    er_tree_append_child(root, marker);
    er_tree_set_root(root);

    full_frame();

    offscreen_props.background_color = 0xFF123456U;
    er_node_set_props(offscreen, &offscreen_props);
    er_commit();

    /* Each record must also be the one the damage pre-pass predicts, or the node reads as moved on every
     * commit from here on. Nothing repaints a clean node, so the pixels stay right and the check below
     * would pass; what leaks is the reported dirty rect. Recolour a marker far from every transformed
     * node: the report must be the marker alone. */
    marker_props.background_color = 0xFF00AAFFU;
    er_node_set_props(marker, &marker_props);
    er_commit();
    ERRect after;
    if (!er_get_dirty_rect(&after))
        return "recolouring the marker reported no damage";
    if (after.x < 160 || after.y < 160)
        return "after an off-screen-only commit, a transformed node re-damaged a footprint it did not paint";

    /* That commit painted, so every record is a real one again. Go back off-screen, then move. */
    offscreen_props.background_color = COLOR_TOP;
    er_node_set_props(offscreen, &offscreen_props);
    er_commit();

    /* Far enough that the new footprint cannot cover what the old one left: the erase of the old record
     * alone decides whether the corners survive. */
    spun_props.transform_translate_x = 100.0f;
    spun_props.transform_translate_y = 90.0f;
    er_node_set_props(spun, &spun_props);
    wide_props.transform_translate_y = -20.0f;
    er_node_set_props(wide, &wide_props);
    er_commit();

    memcpy(reference, s_framebuffer, sizeof(reference));
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    full_frame();
    if (memcmp(reference, s_framebuffer, sizeof(reference)) != 0)
        return "a transformed node left a trail after a commit whose only change was off-screen";
    return NULL;
}

static int check_rotated_node_keeps_footprint_across_offscreen_change(void)
{
    const char* error = offscreen_change_keeps_transformed_footprint(false);
    return error ? fail(error) : EXIT_SUCCESS;
}

#if ERUI_3D_TRANSFORMS
/* The same with perspective tilts: the homography path predicts admission and records the projected AABB. */
static int check_3d_node_keeps_footprint_across_offscreen_change(void)
{
    const char* error = offscreen_change_keeps_transformed_footprint(true);
    return error ? fail(error) : EXIT_SUCCESS;
}
#endif
#endif

/*
 * The catch-all. Drive an incremental, damage-clipped sequence over a scene whose occluder is only
 * SOMETIMES a valid one, then compare against the same scene rendered with a forced full repaint.
 * Any cull that skipped a layer it should not have shows up as a pixel difference.
 */
static int check_pixel_equivalence(void)
{
    static uint32_t reference[SCREEN * SCREEN];
    ERNode* inner = NULL;
    ERNode* cover = NULL;

    ERProps cover_props = box(0, 0, SCREEN, SCREEN, COLOR_COVER);
    build(&cover_props, &inner, &cover);
    full_frame();

    /* A sequence of incremental commits: shrink the cover so the buried layers reappear, recolour
     * the buried leaf while it is exposed, then make the cover opaque and full-screen again. */
    ERProps step = box(0, 0, SCREEN, 120, COLOR_COVER);
    er_node_set_props(cover, &step);
    er_commit();

    ERProps inner_props = box(20, 130, 100, 60, 0xFF884400U);
    er_node_set_props(inner, &inner_props);
    er_commit();

    step = box(0, 0, SCREEN, 120, 0xA000FF00U); /* translucent: the layers below must show through */
    er_node_set_props(cover, &step);
    er_commit();

    memcpy(reference, s_framebuffer, sizeof(reference));

    /* Same scene, everything drawn. */
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    full_frame();

    if (memcmp(reference, s_framebuffer, sizeof(reference)) != 0)
        return fail("incremental (culled) frame differs from a full repaint");
    return EXIT_SUCCESS;
}

/** @brief Colours of the two pages the paging tests put side by side. */
#define COLOR_PAGE_ONE 0xFF112233U
#define COLOR_PAGE_TWO 0xFF445566U

/**
 * @brief Builds root → wrapper → horizontal ScrollView → [page one, page two], each page a full screen.
 *
 * The wrapper and the ScrollView have no background, so only the pages can hide the root's.
 *
 * @param[in]  second_page_height  Height of page two; less than SCREEN leaves a gap under it.
 * @param[out] out_wrapper         The wrapper View.
 * @param[out] out_scroller        The ScrollView.
 */
static void build_pages(int second_page_height, ERNode** out_wrapper, ERNode** out_scroller)
{
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);

    ERNode* wrapper = er_node_create(ER_NODE_VIEW);
    ERProps wrapper_props = box(0, 0, SCREEN, SCREEN, 0U);
    er_node_set_props(wrapper, &wrapper_props);

    ERNode* scroller = er_node_create(ER_NODE_SCROLL_VIEW);
    ERProps scroller_props = box(0, 0, SCREEN, SCREEN, 0U);
    er_node_set_props(scroller, &scroller_props);

    ERNode* page_one = er_node_create(ER_NODE_VIEW);
    ERProps page_one_props = box(0, 0, SCREEN, SCREEN, COLOR_PAGE_ONE);
    er_node_set_props(page_one, &page_one_props);

    ERNode* page_two = er_node_create(ER_NODE_VIEW);
    ERProps page_two_props = box(SCREEN, 0, SCREEN, second_page_height, COLOR_PAGE_TWO);
    er_node_set_props(page_two, &page_two_props);

    er_tree_append_child(scroller, page_one);
    er_tree_append_child(scroller, page_two);
    er_tree_append_child(wrapper, scroller);
    er_tree_append_child(root, wrapper);
    er_tree_set_root(root);

    if (out_wrapper)
        *out_wrapper = wrapper;
    if (out_scroller)
        *out_scroller = scroller;
}

/* The root's background stays unpainted under pages that sit two levels down: one page at rest, and
 * two pages sharing the screen part way through a swipe, where neither covers it alone. */
static int check_pages_cull_root_background(void)
{
    ERNode* scroller = NULL;
    build_pages(SCREEN, NULL, &scroller);
    full_frame();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT))
        return fail("root background drew under a page that covers it");
#endif
    if (!drew(COLOR_PAGE_ONE))
        return fail("the covering page did not draw");

    er_scroll_view_set_offset(scroller, 70, 0);
    full_frame();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT))
        return fail("root background drew under two pages that cover it between them");
#endif
    if ((s_framebuffer[100 * SCREEN + 100] & 0x00FFFFFFU) != (COLOR_PAGE_ONE & 0x00FFFFFFU))
        return fail("page one is not where the swipe left it");
    if ((s_framebuffer[100 * SCREEN + 150] & 0x00FFFFFFU) != (COLOR_PAGE_TWO & 0x00FFFFFFU))
        return fail("page two is not where the swipe left it");

    /* The swipe as an incremental commit matches a full repaint of the same scene. */
    static uint32_t reference[SCREEN * SCREEN];
    er_scroll_view_set_offset(scroller, 120, 0);
    log_reset();
    er_commit();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT))
        return fail("root background drew in an incremental swipe step");
#endif
    memcpy(reference, s_framebuffer, sizeof(reference));
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    full_frame();
    if (memcmp(reference, s_framebuffer, sizeof(reference)) != 0)
        return fail("incremental swipe step differs from a full repaint");
    return EXIT_SUCCESS;
}

/* Pages that leave part of the screen showing, or sit under a faded or moved wrapper, hide nothing. */
static int check_pages_that_do_not_cover(void)
{
    ERNode* scroller = NULL;
    ERNode* wrapper = NULL;

    /* Page two is short: part way through the swipe the root shows under it. */
    build_pages(SCREEN / 2, NULL, &scroller);
    full_frame(); /* the content is measured before it can be scrolled */
    er_scroll_view_set_offset(scroller, 70, 0);
    full_frame();
    if (!drew(COLOR_ROOT))
        return fail("root background skipped where a short page leaves a gap");
    if ((s_framebuffer[180 * SCREEN + 180] & 0x00FFFFFFU) != (COLOR_ROOT & 0x00FFFFFFU))
        return fail("the gap under the short page is not the root's colour");

    /* A faded wrapper blends its pages with the root. */
    build_pages(SCREEN, &wrapper, NULL);
    ERProps faded_props = box(0, 0, SCREEN, SCREEN, 0U);
    faded_props.opacity = 128U;
    er_node_set_props(wrapper, &faded_props);
    full_frame();
    if (!drew(COLOR_ROOT))
        return fail("root background skipped under a faded wrapper");

    /* A moved wrapper takes its pages off part of the screen. */
    build_pages(SCREEN, &wrapper, NULL);
    ERProps moved_props = box(0, 0, SCREEN, SCREEN, 0U);
    moved_props.transform_translate_x = 40.0f;
    er_node_set_props(wrapper, &moved_props);
    full_frame();
    if (!drew(COLOR_ROOT))
        return fail("root background skipped under a translated wrapper");

    /* A wrapper that clips to half the screen leaves the other half to the root. */
    build_pages(SCREEN, &wrapper, NULL);
    ERProps clipped_props = box(0, 0, SCREEN / 2, SCREEN, 0U);
    clipped_props.overflow = ER_OVERFLOW_HIDDEN;
    er_node_set_props(wrapper, &clipped_props);
    full_frame();
    if (!drew(COLOR_ROOT))
        return fail("root background skipped beside a clipping wrapper");
    if ((s_framebuffer[100 * SCREEN + 150] & 0x00FFFFFFU) != (COLOR_ROOT & 0x00FFFFFFU))
        return fail("the half beside the clipping wrapper is not the root's colour");
    return EXIT_SUCCESS;
}

/** @brief Colours of the two cards the paint-around test puts on the root. */
#define COLOR_CARD_ONE 0xFF223344U
#define COLOR_CARD_TWO 0xFF556677U
#define CARD_SIZE 80

/* Two opaque cards with a gap between them cover no region whole, but the root's background is still
 * painted only where they leave it showing. */
static int check_background_painted_around_cards(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);

    /* The cards sit in a wrapper with no background, as cards in a page's row do. */
    ERNode* row = er_node_create(ER_NODE_VIEW);
    ERProps row_props = box(0, 0, SCREEN, SCREEN, 0U);
    er_node_set_props(row, &row_props);
    ERNode* card_one = er_node_create(ER_NODE_VIEW);
    ERProps card_one_props = box(10, 20, CARD_SIZE, CARD_SIZE, COLOR_CARD_ONE);
    er_node_set_props(card_one, &card_one_props);
    ERNode* card_two = er_node_create(ER_NODE_VIEW);
    ERProps card_two_props = box(110, 60, CARD_SIZE, CARD_SIZE, COLOR_CARD_TWO);
    er_node_set_props(card_two, &card_two_props);
    er_tree_append_child(row, card_one);
    er_tree_append_child(row, card_two);
    er_tree_append_child(root, row);
    er_tree_set_root(root);

    s_watched_color = COLOR_ROOT;
    full_frame();
    const long root_pixels = s_watched_pixels;
    s_watched_color = 0U;
#if ERUI_OCCLUSION_CULLING
    if (root_pixels != (long)SCREEN * SCREEN - 2L * CARD_SIZE * CARD_SIZE)
        return fail("root background was not painted around its two cards");
#else
    if (root_pixels != (long)SCREEN * SCREEN)
        return fail("root background was not painted whole with the cull off");
#endif
    for (int row_index = 0; row_index < SCREEN; row_index++)
    {
        for (int column = 0; column < SCREEN; column++)
        {
            const bool in_one =
                column >= 10 && column < 10 + CARD_SIZE && row_index >= 20 && row_index < 20 + CARD_SIZE;
            const bool in_two =
                column >= 110 && column < 110 + CARD_SIZE && row_index >= 60 && row_index < 60 + CARD_SIZE;
            const uint32_t expected = in_one ? COLOR_CARD_ONE : in_two ? COLOR_CARD_TWO : COLOR_ROOT;
            if ((s_framebuffer[row_index * SCREEN + column] & 0x00FFFFFFU) != (expected & 0x00FFFFFFU))
                return fail("a pixel around the cards has the wrong colour");
        }
    }

    /* A small card hides too little to be worth cutting the background up for. */
    ERProps small_props = box(10, 20, 20, 20, COLOR_CARD_ONE);
    er_node_set_props(card_one, &small_props);
    er_tree_remove_child(row, card_two);
    s_watched_color = COLOR_ROOT;
    full_frame();
    const long whole_pixels = s_watched_pixels;
    s_watched_color = 0U;
    if (whole_pixels != (long)SCREEN * SCREEN)
        return fail("root background was cut up for a card too small to pay for it");
    return EXIT_SUCCESS;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Images, translates and tiles
 ---------------------------------------------------------------------------------------------------------------------*/

#define IMAGE_OPAQUE "opaque"   /* 20x20 ARGB8888, every pixel opaque */
#define IMAGE_WIDE "wide"       /* 20x10 ARGB8888, every pixel opaque */
#define IMAGE_CLEAR "clear"     /* 20x20 ARGB8888, one pixel in four translucent */
#define IMAGE_RGB565 "rgb565"   /* 20x20 RGB565 */
#define IMAGE_PATTERN "pattern" /* 20x20 ARGB8888, opaque, every pixel holds its own row and column */
#define IMAGE_SIZE 20
#define IMAGE_PIXEL 0xFF102030U /* every opaque pixel of the ARGB images */
#define IMAGE_CLEAR_PIXEL 0x80081018U

static uint32_t s_image_opaque[IMAGE_SIZE * IMAGE_SIZE];
static uint32_t s_image_clear[IMAGE_SIZE * IMAGE_SIZE];
static uint32_t s_image_pattern[IMAGE_SIZE * IMAGE_SIZE];
static uint16_t s_image_rgb565[IMAGE_SIZE * IMAGE_SIZE];

/** @brief The pattern image's pixel at a column and row of the bitmap. */
static uint32_t pattern_pixel(int column, int row)
{
    return 0xFF000000U | ((uint32_t)row << 8) | (uint32_t)column;
}

/** @brief Registers the test images. er_reset() leaves the registry alone, so once is enough. */
static void load_images(void)
{
    for (int pixel = 0; pixel < IMAGE_SIZE * IMAGE_SIZE; pixel++)
    {
        s_image_opaque[pixel] = IMAGE_PIXEL;
        s_image_clear[pixel] = (pixel % 4 == 0) ? IMAGE_CLEAR_PIXEL : IMAGE_PIXEL;
        s_image_rgb565[pixel] = (uint16_t)(pixel * 37);
        s_image_pattern[pixel] = pattern_pixel(pixel % IMAGE_SIZE, pixel / IMAGE_SIZE);
    }
    er_image_load(IMAGE_OPAQUE, s_image_opaque, IMAGE_SIZE, IMAGE_SIZE);
    er_image_load(IMAGE_WIDE, s_image_opaque, IMAGE_SIZE, IMAGE_SIZE / 2);
    er_image_load(IMAGE_CLEAR, s_image_clear, IMAGE_SIZE, IMAGE_SIZE);
    er_image_load_rgb565(IMAGE_RGB565, s_image_rgb565, IMAGE_SIZE, IMAGE_SIZE);
    er_image_load(IMAGE_PATTERN, s_image_pattern, IMAGE_SIZE, IMAGE_SIZE);
}

/** @brief An absolutely positioned Image. */
static ERProps image_box(int x, int y, int width, int height, const char* name, ERResizeMode resize_mode)
{
    ERProps props = box(x, y, width, height, 0U);
    strncpy(props.image_name, name, sizeof(props.image_name) - 1U);
    props.resize_mode = (uint8_t)resize_mode;
    return props;
}

/** @brief Whether every pixel of a screen rect has the colour, alpha aside. */
static bool rect_is(int x, int y, int width, int height, uint32_t argb)
{
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
            if ((s_framebuffer[row * SCREEN + column] & 0x00FFFFFFU) != (argb & 0x00FFFFFFU))
                return false;
    return true;
}

/* An opaque bitmap that fills the screen hides everything painted before it. One with a translucent
 * pixel, a faded one and a missing one hide nothing. */
static int check_opaque_image_culls(void)
{
    ERProps cover_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_OPAQUE, ER_RESIZE_STRETCH);
    build_as(ER_NODE_IMAGE, &cover_props, NULL, NULL);
    full_frame();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT) || drew(COLOR_DEEP) || drew(COLOR_INNER))
        return fail("a layer drew under a full opaque image");
#endif
    if (!drew(COLOR_TOP))
        return fail("the sibling above the image was wrongly culled");
    if (!rect_is(0, 0, 150, SCREEN, IMAGE_PIXEL))
        return fail("the opaque image did not land on screen");

    cover_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_RGB565, ER_RESIZE_REPEAT);
    build_as(ER_NODE_IMAGE, &cover_props, NULL, NULL);
    full_frame();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT) || drew(COLOR_DEEP) || drew(COLOR_INNER))
        return fail("a layer drew under a full tiled RGB565 image");
#endif

    cover_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_CLEAR, ER_RESIZE_STRETCH);
    build_as(ER_NODE_IMAGE, &cover_props, NULL, NULL);
    full_frame();
    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under an image with translucent pixels");

    cover_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_OPAQUE, ER_RESIZE_STRETCH);
    cover_props.opacity = 128U;
    build_as(ER_NODE_IMAGE, &cover_props, NULL, NULL);
    full_frame();
    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under a faded image");

    cover_props = image_box(0, 0, SCREEN, SCREEN, "missing", ER_RESIZE_STRETCH);
    build_as(ER_NODE_IMAGE, &cover_props, NULL, NULL);
    full_frame();
    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under an image that is not registered");
    if (!rect_is(20, 20, 100, 100, COLOR_INNER))
        return fail("the layer under a missing image did not land on screen");
    return EXIT_SUCCESS;
}

/* `contain` letterboxes a wide bitmap: the bars show what is under them, and the background is painted
 * only there. Rounded corners keep the corner squares showing too. */
static int check_image_hides_only_where_placed(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);
    ERNode* image = er_node_create(ER_NODE_IMAGE);
    ERProps image_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_WIDE, ER_RESIZE_CONTAIN);
    er_node_set_props(image, &image_props);
    er_tree_append_child(root, image);
    er_tree_set_root(root);

    s_watched_color = COLOR_ROOT;
    full_frame();
    long root_pixels = s_watched_pixels;
    s_watched_color = 0U;
#if ERUI_OCCLUSION_CULLING
    if (root_pixels != (long)SCREEN * SCREEN / 2)
        return fail("root background was not painted around a letterboxed image");
#endif
    if (!rect_is(0, 0, SCREEN, SCREEN / 4, COLOR_ROOT) || !rect_is(0, SCREEN * 3 / 4, SCREEN, SCREEN / 4, COLOR_ROOT))
        return fail("the bars beside a letterboxed image are not the root's colour");
    if (!rect_is(0, SCREEN / 4, SCREEN, SCREEN / 2, IMAGE_PIXEL))
        return fail("the letterboxed image did not land on screen");

    image_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_OPAQUE, ER_RESIZE_STRETCH);
    image_props.border_radius = 40;
    er_node_set_props(image, &image_props);
    s_watched_color = COLOR_ROOT;
    full_frame();
    root_pixels = s_watched_pixels;
    s_watched_color = 0U;
#if ERUI_OCCLUSION_CULLING
    if (root_pixels != 4L * 40 * 40)
        return fail("root background was not painted in just the corner squares of a rounded image");
#endif
    if ((s_framebuffer[0] & 0x00FFFFFFU) != (COLOR_ROOT & 0x00FFFFFFU))
        return fail("the corner of a rounded image is not the root's colour");
    if (!rect_is(40, 0, SCREEN - 80, SCREEN, IMAGE_PIXEL))
        return fail("the rounded image did not land on screen");
    return EXIT_SUCCESS;
}

/* A rounded image is opaque in a cross. A change buried under either arm of it is not drawn. */
static int check_rounded_image_culls_under_both_arms(void)
{
    const int radius = 40;
    const ERProps buried_boxes[2] = {
        box(radius + 20, 5, 80, 25, COLOR_INNER), /* between the top corners */
        box(5, radius + 20, 25, 80, COLOR_INNER), /* between the left corners */
    };
    for (int arm_index = 0; arm_index < 2; arm_index++)
    {
        er_reset();
        ERNode* root = er_node_create(ER_NODE_VIEW);
        ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
        root_props.position = ER_POSITION_RELATIVE;
        er_node_set_props(root, &root_props);
        ERNode* buried = er_node_create(ER_NODE_VIEW);
        ERProps buried_props = buried_boxes[arm_index];
        er_node_set_props(buried, &buried_props);
        er_tree_append_child(root, buried);
        ERNode* image = er_node_create(ER_NODE_IMAGE);
        ERProps image_props = image_box(0, 0, SCREEN, SCREEN, IMAGE_OPAQUE, ER_RESIZE_STRETCH);
        image_props.border_radius = (int16_t)radius;
        er_node_set_props(image, &image_props);
        er_tree_append_child(root, image);
        er_tree_set_root(root);
        full_frame();

        buried_props.background_color = 0xFF123456U;
        er_node_set_props(buried, &buried_props);
        log_reset();
        er_commit();
#if ERUI_OCCLUSION_CULLING
        if (drew(0xFF123456U))
            return fail("a change under one arm of a rounded image was drawn");
#endif
        if (!rect_is(radius, 0, SCREEN - 2 * radius, SCREEN, IMAGE_PIXEL)
            || !rect_is(0, radius, SCREEN, SCREEN - 2 * radius, IMAGE_PIXEL))
            return fail("the rounded image is not whole after a change under it");
    }
    return EXIT_SUCCESS;
}

/* A cover hides what is under where its translate puts it, not where its layout box is. */
static int check_translated_cover(void)
{
    /* Laid out half off the screen, translated back over all of it. */
    ERProps cover_props = box(0, -100, SCREEN, SCREEN, COLOR_COVER);
    cover_props.transform_translate_y = 100.0f;
    build(&cover_props, NULL, NULL);
    full_frame();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT) || drew(COLOR_DEEP) || drew(COLOR_INNER))
        return fail("a layer drew under a cover translated over the whole screen");
#endif
    if (!rect_is(0, 0, 150, SCREEN, COLOR_COVER))
        return fail("the translated cover did not land on screen");

    /* Laid out over all of the screen, translated half off it. */
    cover_props = box(0, 0, SCREEN, SCREEN, COLOR_COVER);
    cover_props.transform_translate_y = 100.0f;
    build(&cover_props, NULL, NULL);
    full_frame();
    if (!drew(COLOR_DEEP) || !drew(COLOR_INNER))
        return fail("buried subtree skipped under a cover translated half off the screen");
    if (!rect_is(20, 20, 100, 80, COLOR_INNER))
        return fail("the layer a translated cover left showing did not land on screen");
    return EXIT_SUCCESS;
}

#define TILE_SIZE 50
#define TILE_COLUMNS 4
#define TILE_ROWS 6

/**
 * @brief Builds root → wall → rows of image tiles, the wall taller than the screen.
 *
 * @param[in] gap  Space left between one tile and the next.
 */
static ERNode* build_wall(int gap)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    er_node_set_props(root, &root_props);
    ERNode* wall = er_node_create(ER_NODE_VIEW);
    ERProps wall_props = box(0, 0, TILE_COLUMNS * TILE_SIZE, TILE_ROWS * TILE_SIZE, 0U);
    er_node_set_props(wall, &wall_props);
    for (int tile_row = 0; tile_row < TILE_ROWS; tile_row++)
    {
        for (int tile_column = 0; tile_column < TILE_COLUMNS; tile_column++)
        {
            ERNode* tile = er_node_create(ER_NODE_IMAGE);
            const ERProps tile_props = image_box(tile_column * TILE_SIZE,
                                                 tile_row * TILE_SIZE,
                                                 TILE_SIZE - gap,
                                                 TILE_SIZE - gap,
                                                 IMAGE_OPAQUE,
                                                 ER_RESIZE_STRETCH);
            er_node_set_props(tile, &tile_props);
            er_tree_append_child(wall, tile);
        }
    }
    er_tree_append_child(root, wall);
    er_tree_set_root(root);
    return wall;
}

/* A wall of opaque tiles covers the screen between them, so the background behind it is never drawn,
 * however far the wall has moved. Tiles with gaps between them cover nothing whole. */
static int check_tiles_cull_background(void)
{
    ERNode* wall = build_wall(0);
    full_frame();
#if ERUI_OCCLUSION_CULLING
    if (drew(COLOR_ROOT))
        return fail("root background drew behind a wall of tiles");
#endif
    if (!rect_is(0, 0, SCREEN, SCREEN, IMAGE_PIXEL))
        return fail("the wall of tiles did not land on screen");

    static uint32_t incremental[SCREEN * SCREEN];
    for (int offset = -7; offset >= -100; offset -= 31)
    {
        ERProps wall_props = box(0, 0, TILE_COLUMNS * TILE_SIZE, TILE_ROWS * TILE_SIZE, 0U);
        wall_props.transform_translate_y = (float)offset;
        er_node_set_props(wall, &wall_props);
        log_reset();
        er_commit();
#if ERUI_OCCLUSION_CULLING
        if (drew(COLOR_ROOT))
            return fail("root background drew behind a moving wall of tiles");
#endif
        memcpy(incremental, s_framebuffer, sizeof(incremental));
        full_frame();
        if (memcmp(incremental, s_framebuffer, sizeof(incremental)) != 0)
            return fail("a moved wall of tiles differs from a full repaint");
    }

    build_wall(2);
    full_frame();
    if (!rect_is(TILE_SIZE - 2, 0, 2, SCREEN, COLOR_ROOT))
        return fail("the gap between two tiles is not the root's colour");
    return EXIT_SUCCESS;
}

/* The most rows a tiled image copies before moving across; less than a tile of the test image. */
#define REPEAT_STRIP_ROWS_MAX 8

/* A tiled image larger than its clip copies only the tiles in sight, in strips a few rows tall. */
static int check_repeat_draws_tiles_in_sight(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = box(0, 0, SCREEN, SCREEN, COLOR_ROOT);
    root_props.position = ER_POSITION_RELATIVE;
    root_props.overflow = ER_OVERFLOW_HIDDEN;
    er_node_set_props(root, &root_props);
    ERNode* image = er_node_create(ER_NODE_IMAGE);
    const ERProps image_props = image_box(-30, -30, 40 * IMAGE_SIZE, 40 * IMAGE_SIZE, IMAGE_OPAQUE, ER_RESIZE_REPEAT);
    er_node_set_props(image, &image_props);
    er_tree_append_child(root, image);
    er_tree_set_root(root);
    full_frame();
    /* 200 px from 30 px into a tile reaches into 12 tiles across, and the rows stop at the clip. */
    if (s_source_pixels > (long)12 * IMAGE_SIZE * SCREEN)
        return fail("a tiled image copied tiles outside its clip");
    if (s_tallest_copy > REPEAT_STRIP_ROWS_MAX)
        return fail("a tiled image copied a whole tile at a time, not a strip across its width");
    if (!rect_is(0, 0, SCREEN, SCREEN, IMAGE_PIXEL))
        return fail("the tiled image did not land on screen");

    /* Every pixel comes from the right place in its tile, with the first tile starting off the screen. */
    const int tile_offset = 30;
    const ERProps pattern_props =
        image_box(-tile_offset, -tile_offset, 40 * IMAGE_SIZE, 40 * IMAGE_SIZE, IMAGE_PATTERN, ER_RESIZE_REPEAT);
    er_node_set_props(image, &pattern_props);
    full_frame();
    for (int screen_y = 0; screen_y < SCREEN; screen_y++)
        for (int screen_x = 0; screen_x < SCREEN; screen_x++)
            if (s_framebuffer[screen_y * SCREEN + screen_x]
                != pattern_pixel((screen_x + tile_offset) % IMAGE_SIZE, (screen_y + tile_offset) % IMAGE_SIZE))
                return fail("a tiled image drew a pixel from the wrong place in its tile");
    return EXIT_SUCCESS;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Random box trees
 ---------------------------------------------------------------------------------------------------------------------*/

#define RANDOM_TREES 300         /* trees a normal run draws */
#define RANDOM_TREES_HASHED 3000 /* trees the `hash` run draws */
#define RANDOM_NODES_MAX 24
#define RANDOM_COMMITS 6

static uint32_t s_random_state;

/** @brief The next value of a fixed sequence, below @p limit. */
static uint32_t random_below(uint32_t limit)
{
    s_random_state = s_random_state * 1664525U + 1013904223U;
    return (s_random_state >> 8) % limit;
}

/** @brief Whether to take a choice made @p percent of the time. */
static bool random_chance(uint32_t percent)
{
    return random_below(100U) < percent;
}

/** @brief A box with a random place, fill, corners, border, opacity, clipping and translate. */
static ERProps random_box(void)
{
    const uint32_t rgb = random_below(0x1000000U);
    uint32_t argb = 0xFF000000U | rgb; /* opaque more often than not: those are the boxes that hide */
    if (random_chance(20U))
        argb = ((40U + random_below(200U)) << 24) | rgb;
    else if (random_chance(25U))
        argb = 0U;
    ERProps props = box((int)random_below(180U) - 20,
                        (int)random_below(180U) - 20,
                        10 + (int)random_below(170U),
                        10 + (int)random_below(170U),
                        argb);
    if (random_chance(30U))
        props.border_radius = (int16_t)(1 + random_below(24U));
    if (random_chance(25U))
    {
        props.border_width = (int16_t)(1 + random_below(6U));
        props.border_color = (random_chance(50U) ? 0xFF000000U : 0x80000000U) | random_below(0x1000000U);
    }
    if (random_chance(10U))
        props.opacity = (uint8_t)(100U + random_below(155U));
    if (random_chance(20U))
        props.overflow = ER_OVERFLOW_HIDDEN;
    if (random_chance(8U))
    {
        props.transform_translate_x = (float)((int)random_below(60U) - 30);
        props.transform_translate_y = (float)((int)random_below(60U) - 30);
    }
    return props;
}

/** @brief A random box turned into an Image: some bitmap, some resize mode, sometimes padded. */
static ERProps random_image(void)
{
    static const char* const k_names[] = {IMAGE_OPAQUE, IMAGE_OPAQUE, IMAGE_WIDE, IMAGE_RGB565, IMAGE_CLEAR};
    ERProps props = random_box();
    props.background_color = 0U;
    props.border_width = 0;
    props.overflow = ER_OVERFLOW_VISIBLE;
    strncpy(props.image_name, k_names[random_below(5U)], sizeof(props.image_name) - 1U);
    props.resize_mode = (uint8_t)random_below(5U);
    if (random_chance(15U))
        props.padding = (int16_t)(1 + random_below(12U));
    return props;
}

/** @brief Folds a frame into a hash of every frame drawn so far. */
static uint32_t hash_frame(uint32_t hash)
{
    for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
        hash = (hash ^ s_framebuffer[pixel]) * 16777619U;
    return hash;
}

/**
 * @brief Draws the scene whole over two different panels and checks both come out the same.
 *
 * The root is opaque and fills the screen, so a pixel that differs was either left unpainted or blended
 * with something that should have been painted under it.
 *
 * @return false when the frame depends on what the panel held.
 */
static bool full_frame_ignores_panel(void)
{
    static uint32_t first[SCREEN * SCREEN];
    for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
        s_framebuffer[pixel] = 0xFFFF00FFU;
    full_frame();
    memcpy(first, s_framebuffer, sizeof(first));
    for (int pixel = 0; pixel < SCREEN * SCREEN; pixel++)
        s_framebuffer[pixel] = 0xFF00FF00U;
    full_frame();
    return memcmp(first, s_framebuffer, sizeof(first)) == 0;
}

/**
 * @brief Draws random trees of boxes, each as a full frame and then through a run of incremental commits.
 *
 * @param[in]  tree_count  How many trees.
 * @param[out] out_hash    Hash of every full frame, for comparing two builds.
 */
static int random_trees(int tree_count, uint32_t* out_hash)
{
    static uint32_t incremental[SCREEN * SCREEN];
    uint32_t hash = 2166136261U;
    s_random_state = 826U;
    for (int tree_index = 0; tree_index < tree_count; tree_index++)
    {
        er_reset();
        ERNode* nodes[RANDOM_NODES_MAX];
        int node_count = 0;
        ERNode* root = er_node_create(ER_NODE_VIEW);
        ERProps root_props = box(0, 0, SCREEN, SCREEN, 0xFF000000U | random_below(0x1000000U));
        root_props.position = ER_POSITION_RELATIVE;
        er_node_set_props(root, &root_props);
        nodes[node_count++] = root;

        const int wanted = 2 + (int)random_below(RANDOM_NODES_MAX - 2);
        while (node_count < wanted)
        {
            /* Parents are picked from the nodes so far, which nests some boxes several levels down. */
            ERNode* parent = nodes[random_below((uint32_t)node_count)];
            if (er_node_get_type(parent) == ER_NODE_IMAGE)
                continue; /* a leaf */
            const ERNodeType type = random_chance(15U)   ? ER_NODE_SCROLL_VIEW
                                    : random_chance(10U) ? ER_NODE_PRESSABLE
                                    : random_chance(25U) ? ER_NODE_IMAGE
                                                         : ER_NODE_VIEW;
            ERNode* node = er_node_create(type);
            const ERProps props = type == ER_NODE_IMAGE ? random_image() : random_box();
            er_node_set_props(node, &props);
            er_tree_append_child(parent, node);
            nodes[node_count++] = node;
        }
        er_tree_set_root(root);
        full_frame(); /* content is measured before it can be scrolled */
        for (int node_index = 1; node_index < node_count; node_index++)
        {
            if (er_node_get_type(nodes[node_index]) == ER_NODE_SCROLL_VIEW)
                er_scroll_view_set_offset(nodes[node_index], (int)random_below(60U), (int)random_below(60U));
        }
        if (!full_frame_ignores_panel())
        {
            fprintf(stderr, "tree %d\n", tree_index);
            return fail("a full frame of a random tree depends on what the panel held");
        }
        hash = hash_frame(hash);

        for (int commit_index = 0; commit_index < RANDOM_COMMITS; commit_index++)
        {
            ERNode* node = nodes[1 + random_below((uint32_t)node_count - 1U)];
            if (er_node_get_type(node) == ER_NODE_SCROLL_VIEW && random_chance(50U))
                er_scroll_view_set_offset(node, (int)random_below(60U), (int)random_below(60U));
            else
            {
                const ERProps props = er_node_get_type(node) == ER_NODE_IMAGE ? random_image() : random_box();
                er_node_set_props(node, &props);
            }
            er_commit();
            memcpy(incremental, s_framebuffer, sizeof(incremental));
            if (!full_frame_ignores_panel())
            {
                fprintf(stderr, "tree %d commit %d\n", tree_index, commit_index);
                return fail("a full frame of a changed random tree depends on what the panel held");
            }
            if (memcmp(incremental, s_framebuffer, sizeof(incremental)) != 0)
            {
                fprintf(stderr, "tree %d commit %d\n", tree_index, commit_index);
                return fail("an incremental commit of a random tree differs from a full repaint");
            }
            hash = hash_frame(hash);
        }
    }
    if (out_hash)
        *out_hash = hash;
    return EXIT_SUCCESS;
}

static int check_random_trees(void)
{
    return random_trees(RANDOM_TREES, NULL);
}

/* With `hash` as the only argument, prints a hash of the random trees' frames instead of running the
 * checks: a build with the cull compiled out must print the same one. */
int main(int argc, char** argv)
{
    static const ERBackend k_backend = {.fill_rect = fb_fill, .copy_rect = fb_copy, .blend_rect = fb_blend};
    er_set_backend(&k_backend);
    load_images();

    if (argc > 1 && strcmp(argv[1], "hash") == 0)
    {
        uint32_t hash = 0U;
        const int result = random_trees(RANDOM_TREES_HASHED, &hash);
        if (result == EXIT_SUCCESS)
            printf("%08x\n", (unsigned)hash);
        return result;
    }

    int (*const cases[])(void) = {
        check_opaque_cover_culls,
        check_translucent_cover_does_not_cull,
        check_modal_backdrop,
        check_rounded_cover_does_not_cull,
        check_partial_cover_does_not_cull,
        check_buried_change_retires,
#if ERUI_TRANSFORMS_FULL
        check_transformed_sibling_not_buried,
#endif
        check_translated_node_under_cover_leaves_no_trail,
#if ERUI_TRANSFORMS_FULL
        check_rotated_node_in_clipper_not_buried,
        check_rotated_node_keeps_footprint_across_offscreen_change,
#if ERUI_3D_TRANSFORMS
        check_3d_node_keeps_footprint_across_offscreen_change,
#endif
#endif
        check_pixel_equivalence,
        check_pages_cull_root_background,
        check_pages_that_do_not_cover,
        check_background_painted_around_cards,
        check_opaque_image_culls,
        check_image_hides_only_where_placed,
        check_rounded_image_culls_under_both_arms,
        check_translated_cover,
        check_tiles_cull_background,
        check_repeat_draws_tiles_in_sight,
        check_random_trees,
    };

    for (size_t case_index = 0; case_index < sizeof(cases) / sizeof(cases[0]); case_index++)
    {
        memset(s_framebuffer, 0, sizeof(s_framebuffer));
        log_reset();
        const int result = cases[case_index]();
        if (result != EXIT_SUCCESS)
            return result;
        er_reset();
    }
    return EXIT_SUCCESS;
}
