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
 * A node moved by a native-driver transform animation must keep painting, frame by frame, on a
 * damage-clipped host.
 *
 * The bug this guards: the compositor exempts transformed subtrees from its prune-by-cached-bounds,
 * off a flag the layout pass caches — and an animation-only frame runs no layout pass. A transform
 * that appeared after the last layout left the node prunable, so the damage clip chasing it across
 * the screen pruned it away and the node went blank.
 *
 * Every frame is compared against a full repaint of the same scene state — the same invariant
 * test_opacity_equiv.c asserts for static prop mutations, here for an animated transform.
 */

#include "er_host.h"
#include "er_node_internal.h"
#include "er_scene.h"
#include "renderer_internal.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define FRAMEBUFFER_WIDTH 320
#define FRAMEBUFFER_HEIGHT 120
#define OPACITY_OPAQUE 255U

#define ANIMATION_MS 480 /* animation duration */
#define FRAME_MS 16      /* per-tick advance */
#define FRAMES 40        /* ticks driven (runs past the end so the settled frames are checked too) */

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Framebuffer the backend stubs rasterise into.
 */
typedef struct
{
    uint32_t* framebuffer;  /**< Flat ARGB8888 framebuffer. */
    int framebuffer_width;  /**< Width in pixels. */
    int framebuffer_height; /**< Height in pixels. */
} TestCtx;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_blend_count; /* blend_rect calls: a capture blends back out row by row, a plain paint fills */

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — backend stubs
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Rounds a 0–65025 product back to 0–255 the way the engine's blenders do. */
static uint32_t div255(uint32_t value)
{
    return (value + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
}

/**
 * @brief Backend fill_rect: source-over composites a straight-alpha colour into the framebuffer.
 *
 * @param[in] argb    Straight-alpha ARGB8888 fill colour.
 * @param[in] x       Left edge.
 * @param[in] y       Top edge.
 * @param[in] width   Width in pixels.
 * @param[in] height  Height in pixels.
 * @param[in] ctx     Pointer to TestCtx.
 */
static void fill_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    TestCtx* test_context = ctx;
    const uint32_t alpha = (argb >> 24) & 0xFFU;
    if (alpha == 0U || width <= 0 || height <= 0)
        return;
    const uint32_t inverse_alpha = ER_CHANNEL_MAX - alpha;
    const uint32_t source_red = (argb >> 16) & 0xFFU, source_green = (argb >> 8) & 0xFFU, source_blue = argb & 0xFFU;

    for (int row = y; row < y + height; row++)
    {
        if (row < 0 || row >= test_context->framebuffer_height)
            continue;
        for (int column = x; column < x + width; column++)
        {
            if (column < 0 || column >= test_context->framebuffer_width)
                continue;
            uint32_t* destination = &test_context->framebuffer[row * test_context->framebuffer_width + column];
            const uint32_t destination_red = (*destination >> 16) & 0xFFU,
                           destination_green = (*destination >> 8) & 0xFFU, destination_blue = *destination & 0xFFU;
            *destination = 0xFF000000U | ((div255(source_red * alpha) + div255(destination_red * inverse_alpha)) << 16)
                           | ((div255(source_green * alpha) + div255(destination_green * inverse_alpha)) << 8)
                           | (div255(source_blue * alpha) + div255(destination_blue * inverse_alpha));
        }
    }
}

/**
 * @brief Backend copy_rect: source-over composites a premultiplied buffer into the framebuffer.
 *
 * Fully transparent source pixels are skipped and the rest blended, matching the engine's own
 * scratch copy — an unconditional overwrite would erase the background under antialiased edges and
 * make the comparison depend on repaint history rather than on scene state.
 *
 * @param[in] source  Source pixel buffer (premultiplied ARGB8888).
 * @param[in] stride  Source row stride in bytes.
 * @param[in] x       Destination left edge.
 * @param[in] y       Destination top edge.
 * @param[in] width   Width in pixels.
 * @param[in] height  Height in pixels.
 * @param[in] ctx     Pointer to TestCtx.
 */
static void copy_cb(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    TestCtx* test_context = ctx;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row = (const uint32_t*)((const uint8_t*)source + (size_t)row * (size_t)stride);
        for (int column = 0; column < width; column++)
        {
            const int destination_x = x + column, destination_y = y + row;
            if (destination_x < 0 || destination_x >= test_context->framebuffer_width || destination_y < 0
                || destination_y >= test_context->framebuffer_height)
                continue;
            const uint32_t source_pixel = source_row[column];
            const uint32_t source_alpha = (source_pixel >> 24) & 0xFFU;
            if (source_alpha == 0U)
                continue;
            uint32_t* destination =
                &test_context->framebuffer[destination_y * test_context->framebuffer_width + destination_x];
            if (source_alpha == 0xFFU)
            {
                *destination = source_pixel;
                continue;
            }
            const uint32_t inverse_alpha = ER_CHANNEL_MAX - source_alpha;
            const uint32_t destination_red = (*destination >> 16) & 0xFFU,
                           destination_green = (*destination >> 8) & 0xFFU, destination_blue = *destination & 0xFFU;
            *destination = 0xFF000000U
                           | ((((source_pixel >> 16) & 0xFFU) + div255(destination_red * inverse_alpha)) << 16)
                           | ((((source_pixel >> 8) & 0xFFU) + div255(destination_green * inverse_alpha)) << 8)
                           | ((source_pixel & 0xFFU) + div255(destination_blue * inverse_alpha));
        }
    }
}

/**
 * @brief Backend blend_rect: source-over composites premultiplied pixels scaled by a global alpha.
 *
 * @param[in] source  Source pixel buffer (premultiplied ARGB8888).
 * @param[in] stride  Source row stride in bytes.
 * @param[in] alpha   Global alpha scale 0–255.
 * @param[in] x       Destination left edge.
 * @param[in] y       Destination top edge.
 * @param[in] width   Width in pixels.
 * @param[in] height  Height in pixels.
 * @param[in] ctx     Pointer to TestCtx.
 */
static void blend_cb(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    s_blend_count++;
    TestCtx* test_context = ctx;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row = (const uint32_t*)((const uint8_t*)source + (size_t)row * (size_t)stride);
        for (int column = 0; column < width; column++)
        {
            const int destination_x = x + column, destination_y = y + row;
            if (destination_x < 0 || destination_x >= test_context->framebuffer_width || destination_y < 0
                || destination_y >= test_context->framebuffer_height)
                continue;
            const uint32_t source_pixel = source_row[column];
            const uint32_t source_alpha = div255(((source_pixel >> 24) & 0xFFU) * (uint32_t)alpha);
            if (source_alpha == 0U)
                continue;
            const uint32_t inverse_alpha = ER_CHANNEL_MAX - source_alpha;
            /* Source is premultiplied: scale its colour by the same global alpha, not by source_alpha. */
            const uint32_t source_red = div255(((source_pixel >> 16) & 0xFFU) * (uint32_t)alpha);
            const uint32_t source_green = div255(((source_pixel >> 8) & 0xFFU) * (uint32_t)alpha);
            const uint32_t source_blue = div255((source_pixel & 0xFFU) * (uint32_t)alpha);
            uint32_t* destination =
                &test_context->framebuffer[destination_y * test_context->framebuffer_width + destination_x];
            const uint32_t destination_red = (*destination >> 16) & 0xFFU,
                           destination_green = (*destination >> 8) & 0xFFU, destination_blue = *destination & 0xFFU;
            *destination = 0xFF000000U | ((source_red + div255(destination_red * inverse_alpha)) << 16)
                           | ((source_green + div255(destination_green * inverse_alpha)) << 8)
                           | (source_blue + div255(destination_blue * inverse_alpha));
        }
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Prints a failure message.
 *
 * @param[in] message  Message describing the failed assertion.
 *
 * @return EXIT_FAILURE, so callers can `return fail(...)`.
 */
static int fail(const char* message)
{
    fprintf(stderr, "FAIL: %s\n", message);
    return EXIT_FAILURE;
}

/**
 * @brief Returns an ERProps with every int16_t layout field set to ER_LAYOUT_AUTO.
 *
 * @return Initialised ERProps with opacity 255.
 */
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

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — the reproduction
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Slides a bar across the screen on the native driver, checking every frame against a full repaint.
 *
 * The bar starts at translateX 0, so the last layout sees no transform on it, and animates 240 px
 * right — well clear of its 64 px-wide layout box.
 *
 * @param[in,out] test_context  TestCtx owning the framebuffer.
 * @param[in]     with_fade     Also fade a stacked sibling on the native driver, the shape this was
 *                           first reported as.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first diverging frame.
 */
static int run_slide(TestCtx* test_context, bool with_fade)
{
    static uint32_t incremental[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];

    er_reset();
    memset(test_context->framebuffer, 0, sizeof(uint32_t) * FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = FRAMEBUFFER_WIDTH;
    root_props.height = FRAMEBUFFER_HEIGHT;
    root_props.background_color = 0xFF101010U;
    er_node_set_props(root, &root_props);

    ERNode* bar = er_node_create(ER_NODE_VIEW);
    ERProps bar_props = props_default();
    bar_props.position = ER_POSITION_ABSOLUTE;
    bar_props.left = 0;
    bar_props.top = 0;
    bar_props.width = 64;
    bar_props.height = 20;
    bar_props.background_color = 0xFF4DA3FFU;
    er_node_set_props(bar, &bar_props);

    ERNode* fader = er_node_create(ER_NODE_VIEW);
    ERProps fader_props = props_default();
    fader_props.position = ER_POSITION_ABSOLUTE;
    fader_props.left = 0;
    fader_props.top = 34;
    fader_props.width = 300;
    fader_props.height = 20;
    fader_props.background_color = 0xFF3DDC84U;
    er_node_set_props(fader, &fader_props);

    er_tree_append_child(root, bar);
    er_tree_append_child(root, fader);
    er_tree_set_root(root);
    er_force_full_repaint();
    er_commit();

    /* Bind AFTER the layout above, exactly as a press handler starting an animation does. */
    ERAnimationConfig config = {0};
    config.type = ER_ANIMATION_TIMING;
    config.duration_ms = ANIMATION_MS;
    config.easing = ER_EASE_LINEAR;

    ERAnimationValueHandle slide = er_animation_value_create(0.0f);
    er_animation_value_bind(slide, bar, ER_PROP_TRANSLATE_X);
    er_animation_value_animate(slide, 240.0f, &config);

    ERAnimationValueHandle fade = er_animation_value_create(0.0f);
    if (with_fade)
    {
        er_animation_value_bind(fade, fader, ER_PROP_OPACITY);
        er_animation_value_animate(fade, 1.0f, &config);
    }

    for (int frame_index = 0; frame_index < FRAMES; frame_index++)
    {
        er_tick(FRAME_MS);
        er_commit();
        memcpy(incremental, test_context->framebuffer, sizeof(incremental));

        memset(test_context->framebuffer, 0, sizeof(uint32_t) * FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT);
        er_force_full_repaint();
        er_commit();

        if (memcmp(incremental, test_context->framebuffer, sizeof(incremental)) != 0)
        {
            char message[160];
            snprintf(message,
                     sizeof(message),
                     "%s: frame %d of the slide differs from a full repaint of the same state",
                     with_fade ? "translate + sibling fade" : "translate alone",
                     frame_index);
            return fail(message);
        }
        /* Continue the incremental history from the incremental frame, not the reference one. */
        memcpy(test_context->framebuffer, incremental, sizeof(incremental));
    }
    return EXIT_SUCCESS;
}

/**
 * @brief Drops two cards by different amounts on the native driver, checking every frame against a full repaint.
 *
 * Each card carries its child with it, so a pass repainting one card can skip the other by its moved bounds.
 * The second half also slides the first card's child inside it, which takes that card out of the skip.
 *
 * @param[in,out] test_context  TestCtx owning the framebuffer.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first failed assertion.
 */
static int run_falling_cards(TestCtx* test_context)
{
    static uint32_t incremental[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];

    er_reset();
    memset(test_context->framebuffer, 0, sizeof(uint32_t) * FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = FRAMEBUFFER_WIDTH;
    root_props.height = FRAMEBUFFER_HEIGHT;
    root_props.background_color = 0xFF101010U;
    er_node_set_props(root, &root_props);

    ERNode* cards[2];
    ERNode* badges[2];
    for (int card_index = 0; card_index < 2; card_index++)
    {
        cards[card_index] = er_node_create(ER_NODE_VIEW);
        ERProps card_props = props_default();
        card_props.position = ER_POSITION_ABSOLUTE;
        card_props.left = (int16_t)(20 + card_index * 150);
        card_props.top = 10;
        card_props.width = 120;
        card_props.height = 50;
        card_props.background_color = 0xFFFFFFFFU;
        er_node_set_props(cards[card_index], &card_props);

        badges[card_index] = er_node_create(ER_NODE_VIEW);
        ERProps badge_props = props_default();
        badge_props.position = ER_POSITION_ABSOLUTE;
        badge_props.left = 10;
        badge_props.top = 10;
        badge_props.width = 30;
        badge_props.height = 30;
        badge_props.background_color = 0xFF4DA3FFU;
        er_node_set_props(badges[card_index], &badge_props);

        er_tree_append_child(cards[card_index], badges[card_index]);
        er_tree_append_child(root, cards[card_index]);
    }
    er_tree_set_root(root);
    er_force_full_repaint();
    er_commit();

    ERAnimationConfig config = {0};
    config.type = ER_ANIMATION_TIMING;
    config.duration_ms = ANIMATION_MS;
    config.easing = ER_EASE_LINEAR;

    ERAnimationValueHandle first_drop = er_animation_value_create(0.0f);
    ERAnimationValueHandle second_drop = er_animation_value_create(0.0f);
    ERAnimationValueHandle badge_slide = er_animation_value_create(0.0f);
    er_animation_value_bind(first_drop, cards[0], ER_PROP_TRANSLATE_Y);
    er_animation_value_bind(second_drop, cards[1], ER_PROP_TRANSLATE_Y);
    er_animation_value_bind(badge_slide, badges[0], ER_PROP_TRANSLATE_X);

    for (int pass_index = 0; pass_index < 2; pass_index++)
    {
        const bool falling = pass_index == 0;
        er_animation_value_animate(first_drop, falling ? 30.0f : 0.0f, &config);
        er_animation_value_animate(second_drop, falling ? 55.0f : 10.0f, &config);
        if (!falling)
            er_animation_value_animate(badge_slide, 60.0f, &config);

        for (int frame_index = 0; frame_index < FRAMES; frame_index++)
        {
            er_tick(FRAME_MS);
            er_commit();
            memcpy(incremental, test_context->framebuffer, sizeof(incremental));

            memset(test_context->framebuffer, 0, sizeof(incremental));
            er_force_full_repaint();
            er_commit();

            if (memcmp(incremental, test_context->framebuffer, sizeof(incremental)) != 0)
            {
                char message[160];
                snprintf(message,
                         sizeof(message),
                         "falling cards: frame %d of pass %d differs from a full repaint of the same state",
                         frame_index,
                         pass_index);
                return fail(message);
            }
            memcpy(test_context->framebuffer, incremental, sizeof(incremental));

            if (falling && frame_index == 2)
            {
                if (cards[1]->subtree_prunable || !cards[1]->subtree_moves_whole)
                    return fail("a card moved by a translate is not skipped by its moved bounds");
            }
            if (!falling && frame_index == 2)
            {
                if (cards[0]->subtree_moves_whole)
                    return fail("a card with a moving child is still skipped by its own bounds");
                if (!cards[1]->subtree_moves_whole)
                    return fail("a moving child in one card stopped the other card being skipped");
            }
        }
    }
    return EXIT_SUCCESS;
}

/**
 * @brief Recolours a dot under a Modal's backdrop, away from the Modal's box, at rest and moved by a translate.
 *
 * The backdrop covers the whole root, so a repaint that misses the Modal's box must still lay it over the dot.
 *
 * @param[in,out] test_context  TestCtx owning the framebuffer.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first failed assertion.
 */
static int run_modal_backdrop(TestCtx* test_context)
{
    static uint32_t incremental[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];

    er_reset();
    memset(test_context->framebuffer, 0, sizeof(uint32_t) * FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = FRAMEBUFFER_WIDTH;
    root_props.height = FRAMEBUFFER_HEIGHT;
    root_props.background_color = 0xFFF0F0F0U;
    er_node_set_props(root, &root_props);

    ERNode* dot = er_node_create(ER_NODE_VIEW);
    ERProps dot_props = props_default();
    dot_props.position = ER_POSITION_ABSOLUTE;
    dot_props.left = 250;
    dot_props.top = 90;
    dot_props.width = 6;
    dot_props.height = 6;
    dot_props.background_color = 0xFF4DA3FFU;
    er_node_set_props(dot, &dot_props);

    ERNode* modal = er_node_create(ER_NODE_MODAL);
    ERProps modal_props = props_default();
    modal_props.position = ER_POSITION_ABSOLUTE;
    modal_props.left = 40;
    modal_props.top = 10;
    modal_props.width = 80;
    modal_props.height = 40;
    modal_props.background_color = 0xFFFFFFFFU;
    modal_props.modal_visible = 1;
    modal_props.backdrop_color = 0x99000000U;
    er_node_set_props(modal, &modal_props);

    er_tree_append_child(root, dot);
    er_tree_append_child(root, modal);
    er_tree_set_root(root);
    er_force_full_repaint();
    er_commit();

    ERAnimationConfig config = {0};
    config.type = ER_ANIMATION_TIMING;
    config.duration_ms = ANIMATION_MS;
    config.easing = ER_EASE_LINEAR;
    ERAnimationValueHandle drop = er_animation_value_create(0.0f);
    er_animation_value_bind(drop, modal, ER_PROP_TRANSLATE_Y);

    static const uint32_t k_dot_colors[] = {0xFFCC44CCU, 0xFF884422U, 0xFF3DDC84U};
    for (size_t step_index = 0; step_index < sizeof(k_dot_colors) / sizeof(k_dot_colors[0]); step_index++)
    {
        const bool moved = step_index == 2;
        if (moved)
        {
            er_animation_value_animate(drop, 20.0f, &config);
            for (int frame_index = 0; frame_index < FRAMES; frame_index++)
            {
                er_tick(FRAME_MS);
                er_commit();
            }
        }

        dot_props.background_color = k_dot_colors[step_index];
        er_node_set_props(dot, &dot_props);
        er_commit();
        memcpy(incremental, test_context->framebuffer, sizeof(incremental));

        memset(test_context->framebuffer, 0, sizeof(incremental));
        er_force_full_repaint();
        er_commit();
        if (memcmp(incremental, test_context->framebuffer, sizeof(incremental)) != 0)
            return fail(moved ? "a repaint under a moved Modal's backdrop differs from a full repaint"
                              : "a repaint under a Modal's backdrop differs from a full repaint");
        memcpy(test_context->framebuffer, incremental, sizeof(incremental));
    }
    return EXIT_SUCCESS;
}

#if ERUI_SHADOWS

/**
 * @brief Recolours a dot lying under a card's shadow only, with the card at rest and then moved by a translate.
 *
 * The repaint misses the card's box and reaches its shadow, so the card must still be walked to lay the
 * shadow back over the dot.
 *
 * @param[in,out] test_context  TestCtx owning the framebuffer.
 * @param[in]     by_elevation  Cast the shadow from `elevation` alone, not the explicit shadow props.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first failed assertion.
 */
static int run_shadow_edge(TestCtx* test_context, bool by_elevation)
{
    static uint32_t incremental[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];

    er_reset();
    memset(test_context->framebuffer, 0, sizeof(uint32_t) * FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = FRAMEBUFFER_WIDTH;
    root_props.height = FRAMEBUFFER_HEIGHT;
    root_props.background_color = 0xFFF0F0F0U;
    er_node_set_props(root, &root_props);

    /* Right of the card's box, inside its shadow, before and after the card drops 20 px. */
    ERNode* dot = er_node_create(ER_NODE_VIEW);
    ERProps dot_props = props_default();
    dot_props.position = ER_POSITION_ABSOLUTE;
    dot_props.left = 134;
    dot_props.top = 50;
    dot_props.width = 4;
    dot_props.height = 4;
    dot_props.background_color = 0xFF4DA3FFU;
    er_node_set_props(dot, &dot_props);

    ERNode* card = er_node_create(ER_NODE_VIEW);
    ERProps card_props = props_default();
    card_props.position = ER_POSITION_ABSOLUTE;
    card_props.left = 70;
    card_props.top = 20;
    card_props.width = 60;
    card_props.height = 50;
    card_props.background_color = 0xFFFFFFFFU;
    if (by_elevation)
    {
        card_props.elevation = 12;
    }
    else
    {
        card_props.shadow_color = 0xFF000000U;
        card_props.shadow_opacity = 0.8f;
        card_props.shadow_radius = 8;
        card_props.shadow_offset_x = 4;
        card_props.shadow_offset_y = 4;
    }
    er_node_set_props(card, &card_props);

    er_tree_append_child(root, dot);
    er_tree_append_child(root, card);
    er_tree_set_root(root);
    er_force_full_repaint();
    er_commit();

    ERAnimationConfig config = {0};
    config.type = ER_ANIMATION_TIMING;
    config.duration_ms = ANIMATION_MS;
    config.easing = ER_EASE_LINEAR;
    ERAnimationValueHandle drop = er_animation_value_create(0.0f);
    er_animation_value_bind(drop, card, ER_PROP_TRANSLATE_Y);

    static const uint32_t k_dot_colors[] = {0xFFCC44CCU, 0xFF3DDC84U};
    for (size_t step_index = 0; step_index < sizeof(k_dot_colors) / sizeof(k_dot_colors[0]); step_index++)
    {
        const bool moved = step_index == 1;
        if (moved)
        {
            er_animation_value_animate(drop, 20.0f, &config);
            for (int frame_index = 0; frame_index < FRAMES; frame_index++)
            {
                er_tick(FRAME_MS);
                er_commit();
            }
        }

        dot_props.background_color = k_dot_colors[step_index];
        er_node_set_props(dot, &dot_props);
        er_commit();
        memcpy(incremental, test_context->framebuffer, sizeof(incremental));

        memset(test_context->framebuffer, 0, sizeof(incremental));
        er_force_full_repaint();
        er_commit();
        if (memcmp(incremental, test_context->framebuffer, sizeof(incremental)) != 0)
            return fail(moved ? "a repaint under a moved card's shadow differs from a full repaint"
                              : "a repaint under a card's shadow differs from a full repaint");
        memcpy(test_context->framebuffer, incremental, sizeof(incremental));
    }
    return EXIT_SUCCESS;
}

#endif /* ERUI_SHADOWS */

#if ERUI_TRANSFORMS_FULL

/**
 * @brief Compares the incremental frame just committed against a full repaint of the same state.
 *
 * @param[in,out] test_context  TestCtx owning the framebuffer; left holding the incremental frame.
 *
 * @return true when the two frames match.
 */
static bool matches_full_repaint(TestCtx* test_context)
{
    static uint32_t incremental[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];
    memcpy(incremental, test_context->framebuffer, sizeof(incremental));

    memset(test_context->framebuffer, 0, sizeof(incremental));
    er_force_full_repaint();
    er_commit();

    const bool same = memcmp(incremental, test_context->framebuffer, sizeof(incremental)) == 0;
    memcpy(test_context->framebuffer, incremental, sizeof(incremental));
    return same;
}

/**
 * @brief Lifts a card to scale 1.2 and back to 1 on the native driver, then recolours its child at rest.
 *
 * Scale 1 is the identity: the card at rest is painted like an untransformed one, shadow included, and a
 * repaint inside it never goes through the transform scratch.
 *
 * @param[in,out] test_context  TestCtx owning the framebuffer.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first failed assertion.
 */
static int run_lift(TestCtx* test_context)
{
    er_reset();
    memset(test_context->framebuffer, 0, sizeof(uint32_t) * FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps root_props = props_default();
    root_props.width = FRAMEBUFFER_WIDTH;
    root_props.height = FRAMEBUFFER_HEIGHT;
    root_props.background_color = 0xFF101010U;
    er_node_set_props(root, &root_props);

    ERNode* card = er_node_create(ER_NODE_VIEW);
    ERProps card_props = props_default();
    card_props.position = ER_POSITION_ABSOLUTE;
    card_props.left = 130;
    card_props.top = 30;
    card_props.width = 60;
    card_props.height = 60;
    card_props.background_color = 0xFF4DA3FFU;
    card_props.shadow_color = 0xFF000000U;
    card_props.shadow_opacity = 0.8f;
    card_props.shadow_radius = 6;
    card_props.shadow_offset_x = 3;
    card_props.shadow_offset_y = 3;
    er_node_set_props(card, &card_props);

    ERNode* child = er_node_create(ER_NODE_VIEW);
    ERProps child_props = props_default();
    child_props.position = ER_POSITION_ABSOLUTE;
    child_props.left = 10;
    child_props.top = 10;
    child_props.width = 20;
    child_props.height = 20;
    child_props.background_color = 0xFF3DDC84U;
    er_node_set_props(child, &child_props);

    er_tree_append_child(card, child);
    er_tree_append_child(root, card);
    er_tree_set_root(root);
    er_force_full_repaint();
    er_commit();

    /* What the same recolour costs before the card has any scale. */
    child_props.background_color = 0xFFCC44CCU;
    er_node_set_props(child, &child_props);
    s_blend_count = 0;
    er_commit();
    const int unscaled_blend_count = s_blend_count;

    ERAnimationConfig config = {0};
    config.type = ER_ANIMATION_TIMING;
    config.duration_ms = ANIMATION_MS;
    config.easing = ER_EASE_LINEAR;

    ERAnimationValueHandle lift_x = er_animation_value_create(1.0f);
    ERAnimationValueHandle lift_y = er_animation_value_create(1.0f);
    er_animation_value_bind(lift_x, card, ER_PROP_SCALE_X);
    er_animation_value_bind(lift_y, card, ER_PROP_SCALE_Y);

    static const float k_targets[] = {1.2f, 1.0f};
    for (size_t target_index = 0; target_index < sizeof(k_targets) / sizeof(k_targets[0]); target_index++)
    {
        er_animation_value_animate(lift_x, k_targets[target_index], &config);
        er_animation_value_animate(lift_y, k_targets[target_index], &config);
        for (int frame_index = 0; frame_index < FRAMES; frame_index++)
        {
            er_tick(FRAME_MS);
            er_commit();
            if (!matches_full_repaint(test_context))
            {
                char message[160];
                snprintf(message,
                         sizeof(message),
                         "scale to %.1f: frame %d differs from a full repaint of the same state",
                         (double)k_targets[target_index],
                         frame_index);
                return fail(message);
            }
        }
    }

    /* At rest on an explicit scale of 1: no transform, so the damage clip can prune the card. */
    if (card->has_transform || !card->subtree_prunable)
        return fail("a card resting at scale 1 still counts as transformed");
    child_props.background_color = 0xFFFF8800U;
    er_node_set_props(child, &child_props);
    s_blend_count = 0;
    er_commit();
    if (s_blend_count != unscaled_blend_count)
        return fail("a repaint inside a card resting at scale 1 went through the transform scratch");
    if (!matches_full_repaint(test_context))
        return fail("a repaint inside a card resting at scale 1 differs from a full repaint");

    return EXIT_SUCCESS;
}

#endif /* ERUI_TRANSFORMS_FULL */

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Tests that a native-driver transform animation stays visible on a damage-clipped host.
 *
 * @return EXIT_SUCCESS on pass, EXIT_FAILURE on the first failed assertion.
 */
int main(void)
{
    static uint32_t framebuffer[FRAMEBUFFER_WIDTH * FRAMEBUFFER_HEIGHT];
    TestCtx test_context = {framebuffer, FRAMEBUFFER_WIDTH, FRAMEBUFFER_HEIGHT};
    ERBackend backend = {fill_cb, copy_cb, blend_cb, NULL, NULL, &test_context};
    er_set_backend(&backend);

    if (run_slide(&test_context, false) != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (run_slide(&test_context, true) != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (run_falling_cards(&test_context) != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (run_modal_backdrop(&test_context) != EXIT_SUCCESS)
        return EXIT_FAILURE;
#if ERUI_SHADOWS
    if (run_shadow_edge(&test_context, false) != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (run_shadow_edge(&test_context, true) != EXIT_SUCCESS)
        return EXIT_FAILURE;
#endif
#if ERUI_TRANSFORMS_FULL
    if (run_lift(&test_context) != EXIT_SUCCESS)
        return EXIT_FAILURE;
#endif

    return EXIT_SUCCESS;
}
