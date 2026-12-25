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

/* Layout of changed subtrees only: what triggers a pass, how little it measures, and that the
 * rects always match a pass over the whole tree. */

#include "er_host.h"
#include "er_node_internal.h"
#include "er_scene.h"
#include "text_renderer.h"
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SCREEN_WIDTH 400
#define SCREEN_HEIGHT 300
#define OPACITY_OPAQUE 255U

/** @brief A build that checks each subtree pass runs a whole pass after it, which measures everything. */
#if defined(ERUI_LAYOUT_VERIFY) && ERUI_LAYOUT_VERIFY
#define WHOLE_PASS_FOLLOWS true
#else
#define WHOLE_PASS_FOLLOWS false
#endif

/** @brief Nodes in the random tree, the root included. */
#define RANDOM_NODES 48
/** @brief Random trees built. */
#ifndef RANDOM_TREES
#define RANDOM_TREES 200
#endif
/** @brief Most changes made before one commit. */
#define RANDOM_CHANGES_PER_COMMIT 14
/** @brief Changes made to each random tree, each followed by a commit. */
#define RANDOM_CHANGES 150

static uint32_t s_random_state = 0x2545F491U;

static void fill_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)argb, (void)x, (void)y, (void)width, (void)height, (void)ctx;
}

static void copy_cb(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)source, (void)stride, (void)x, (void)y, (void)width, (void)height, (void)ctx;
}

static void blend_cb(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)source, (void)stride, (void)alpha, (void)x, (void)y, (void)width, (void)height, (void)ctx;
}

static int fail(const char* message)
{
    fprintf(stderr, "FAIL: %s\n", message);
    return EXIT_FAILURE;
}

static ERProps props_default(void)
{
    ERProps props;
    er_props_default(&props);
    props.opacity = OPACITY_OPAQUE;
    return props;
}

/** @brief Next value of a fixed-seed generator, below @p limit. */
static uint32_t random_below(uint32_t limit)
{
    s_random_state ^= s_random_state << 13;
    s_random_state ^= s_random_state >> 17;
    s_random_state ^= s_random_state << 5;
    return s_random_state % limit;
}

/** @brief True one time in @p odds. */
static bool one_in(uint32_t odds)
{
    return random_below(odds) == 0U;
}

/** @brief A length that is unset most of the time. */
static int16_t random_length(uint32_t unset_odds, uint32_t limit)
{
    return one_in(unset_odds) ? (int16_t)random_below(limit) : ER_LAYOUT_AUTO;
}

/** @brief Random props for a node of the random tree. */
static ERProps random_props(bool is_text)
{
    static const char* const texts[] = {
        "",
        "On",
        "Heating",
        "Set point 21.5",
        "A longer line of text that wraps when it has to",
        "Two\nlines",
    };
    static const float percents[] = {0.0f, 0.0f, 0.0f, 25.0f, 50.0f, 100.0f};

    ERProps props = props_default();
    props.width = random_length(3, 200);
    props.height = random_length(3, 150);
    if (props.width == ER_LAYOUT_AUTO)
        props.width_percent = percents[random_below(6)];
    if (props.height == ER_LAYOUT_AUTO)
        props.height_percent = percents[random_below(6)];
    props.min_width = random_length(12, 80);
    props.max_width = random_length(12, 200);
    props.min_height = random_length(12, 60);
    props.max_height = random_length(12, 150);
    props.padding = random_length(4, 12);
    props.padding_left = random_length(10, 12);
    props.margin = random_length(5, 10);
    props.margin_top = random_length(10, 10);
    props.gap = random_length(5, 10);
    props.flex_grow = one_in(3) ? 1 : 0;
    props.flex_shrink = one_in(3) ? 1 : 0;
    props.flex_basis = one_in(4) ? (int16_t)random_below(60) : ER_LAYOUT_AUTO;
    if (one_in(12))
        props.flex_basis_percent = 30.0f;
    props.flex_direction = (uint8_t)(one_in(2) ? ER_FLEX_ROW : ER_FLEX_COLUMN);
    if (one_in(10))
        props.flex_direction = (uint8_t)(one_in(2) ? ER_FLEX_ROW_REVERSE : ER_FLEX_COLUMN_REVERSE);
    props.flex_wrap = (uint8_t)(one_in(5) ? ER_WRAP_WRAP : ER_WRAP_NOWRAP);
    props.align_items = (uint8_t)(one_in(2) ? ER_ALIGN_STRETCH : (ER_ALIGN_FLEX_START + random_below(3)));
    if (one_in(5))
        props.align_self = (uint8_t)(ER_ALIGN_STRETCH + random_below(4));
    props.justify_content = (uint8_t)(ER_JUSTIFY_FLEX_START + random_below(6));
    if (one_in(6))
    {
        props.position = ER_POSITION_ABSOLUTE;
        props.left = random_length(2, 100);
        props.top = random_length(2, 100);
        props.right = random_length(2, 100);
        props.bottom = random_length(2, 100);
        if (one_in(6))
            props.left_percent = 10.0f;
    }
    else if (one_in(12))
    {
        props.left = (int16_t)random_below(10);
    }
    if (one_in(12))
        props.display = ER_DISPLAY_NONE;
    if (one_in(12))
        props.overflow = ER_OVERFLOW_SCROLL;
    if (one_in(12))
        props.aspect_ratio = 1.5f;
    props.background_color = 0xFF000000U | random_below(0xFFFFFFU);
    if (is_text)
    {
        props.text = texts[random_below(6)];
        props.font_size = (uint8_t)(one_in(4) ? 20 : 14);
        props.number_of_lines = (uint8_t)random_below(3);
        if (one_in(6))
            props.line_height = 24;
        if (one_in(6))
            props.letter_spacing = 2;
        if (one_in(6))
            props.font_weight = 1;
        props.color = 0xFF000000U | random_below(0xFFFFFFU);
    }
    return props;
}

/** @brief True when @p node is @p ancestor or sits below it. */
static bool is_inside(const ERNode* node, const ERNode* ancestor)
{
    for (; node; node = er_get_node(node->parent_tag))
        if (node == ancestor)
            return true;
    return false;
}

/**
 * @brief Commits, then lays the whole tree out again and compares every rect.
 *
 * @return true when the commit's rects were already those of a whole pass.
 */
static bool commit_matches_whole_pass(ERNode* root, ERNode* const* nodes, int node_count)
{
    static ERLayoutRect committed[RANDOM_NODES];
    er_commit();
    for (int node_index = 0; node_index < node_count; node_index++)
        committed[node_index] = nodes[node_index]->computed;
    er_tree_set_root(root); /* asks for a whole pass */
    er_commit();
    for (int node_index = 0; node_index < node_count; node_index++)
    {
        const ERLayoutRect* whole = &nodes[node_index]->computed;
        const ERLayoutRect* subtree = &committed[node_index];
        if (subtree->x != whole->x || subtree->y != whole->y || subtree->width != whole->width
            || subtree->height != whole->height)
        {
            fprintf(stderr,
                    "node %d: %d,%d %dx%d, a whole pass gives %d,%d %dx%d\n",
                    node_index,
                    subtree->x,
                    subtree->y,
                    subtree->width,
                    subtree->height,
                    whole->x,
                    whole->y,
                    whole->width,
                    whole->height);
            return false;
        }
    }
    return true;
}

/** @brief Builds random trees, changes them at random, and checks every commit against a whole pass. */
static int test_random_trees(void)
{
    for (int tree_index = 0; tree_index < RANDOM_TREES; tree_index++)
    {
        er_reset();
        ERNode* nodes[RANDOM_NODES];
        bool is_text[RANDOM_NODES];

        nodes[0] = er_node_create(ER_NODE_VIEW);
        is_text[0] = false;
        ERProps root_props = props_default();
        root_props.width = SCREEN_WIDTH;
        root_props.height = SCREEN_HEIGHT;
        er_node_set_props(nodes[0], &root_props);
        for (int node_index = 1; node_index < RANDOM_NODES; node_index++)
        {
            is_text[node_index] = one_in(3);
            nodes[node_index] = er_node_create(is_text[node_index] ? ER_NODE_TEXT : ER_NODE_VIEW);
            const ERProps props = random_props(is_text[node_index]);
            er_node_set_props(nodes[node_index], &props);
            int parent_index = (int)random_below((uint32_t)node_index);
            while (is_text[parent_index])
                parent_index = (int)random_below((uint32_t)node_index);
            er_tree_append_child(nodes[parent_index], nodes[node_index]);
        }
        er_tree_set_root(nodes[0]);
        er_commit();

        for (int change_index = 0; change_index < RANDOM_CHANGES; change_index++)
        {
            /* Mostly one to three changes per commit, so several subtrees are marked at once, and now
             * and then enough to fill the list of them. */
            const int changes = 1 + (int)random_below(one_in(4) ? RANDOM_CHANGES_PER_COMMIT : 3);
            for (int change = 0; change < changes; change++)
            {
                const int node_index = 1 + (int)random_below(RANDOM_NODES - 1);
                ERNode* node = nodes[node_index];
                if (node->first_child_tag == ER_INVALID_TAG && one_in(10))
                {
                    /* A new node in the slot of one just destroyed, which the next commit lays out. */
                    int parent_index = (int)random_below(RANDOM_NODES);
                    if (is_text[parent_index] || parent_index == node_index)
                        continue;
                    ERNode* old_parent = er_get_node(node->parent_tag);
                    if (old_parent)
                        er_tree_remove_child(old_parent, node);
                    er_node_destroy(node);
                    node = er_node_create(is_text[node_index] ? ER_NODE_TEXT : ER_NODE_VIEW);
                    nodes[node_index] = node;
                    const ERProps props = random_props(is_text[node_index]);
                    er_node_set_props(node, &props);
                    er_tree_append_child(nodes[parent_index], node);
                    /* Sometimes changed again once it is in the tree, so the change is at the new node. */
                    if (one_in(2))
                    {
                        const ERProps later_props = random_props(is_text[node_index]);
                        er_node_set_props(node, &later_props);
                    }
                }
                else if (one_in(4))
                {
                    int parent_index = (int)random_below(RANDOM_NODES);
                    if (is_text[parent_index] || is_inside(nodes[parent_index], node))
                        continue;
                    /* Half the moves go straight to the new parent; the rest are removed first, and
                     * sometimes left out of the tree until a later change puts them back. */
                    ERNode* old_parent = er_get_node(node->parent_tag);
                    const bool removed_first = old_parent && one_in(2);
                    if (removed_first)
                        er_tree_remove_child(old_parent, node);
                    if (!removed_first || !one_in(3))
                        er_tree_append_child(nodes[parent_index], node);
                }
                else
                {
                    const ERProps props = random_props(is_text[node_index]);
                    er_node_set_props(node, &props);
                }
            }
            if (!commit_matches_whole_pass(nodes[0], nodes, RANDOM_NODES))
            {
                fprintf(stderr, "tree %d, change %d\n", tree_index, change_index);
                return fail("random trees: a subtree pass left a rect a whole pass would not");
            }
        }
    }
    er_reset();
    return EXIT_SUCCESS;
}

/** @brief A screen of fixed-size cards: a change inside one card lays out that card alone. */
static int test_fixed_cards(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.flex_direction = ER_FLEX_ROW;
    props.flex_wrap = ER_WRAP_WRAP;
    er_node_set_props(root, &props);

    enum
    {
        CARDS = 6
    };
    ERNode* labels[CARDS];
    for (int card_index = 0; card_index < CARDS; card_index++)
    {
        ERNode* card = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.width = 120;
        props.height = 90;
        props.padding = 8;
        er_node_set_props(card, &props);

        labels[card_index] = er_node_create(ER_NODE_TEXT);
        props = props_default();
        props.font_size = 14;
        props.text = "Idle";
        er_node_set_props(labels[card_index], &props);
        er_tree_append_child(card, labels[card_index]);
        er_tree_append_child(root, card);
    }
    er_tree_set_root(root);
    er_commit();

    /* A colour is not a layout input. */
    uint32_t passes = er_layout_pass_count();
    props = props_default();
    props.font_size = 14;
    props.text = "Idle";
    props.color = 0xFFFF0000U;
    er_node_set_props(labels[0], &props);
    er_commit();
    if (er_layout_pass_count() != passes)
        return fail("fixed cards: a colour change ran layout");

    /* New text in one card measures that card's label and no other. */
    props.text = "Heating";
    er_node_set_props(labels[0], &props);
    passes = er_layout_pass_count();
    const uint32_t measures = er_text_measure_count();
    er_commit();
    if (er_layout_pass_count() != passes + 1U)
        return fail("fixed cards: new text did not run layout");
    if (!WHOLE_PASS_FOLLOWS && er_text_measure_count() - measures > 2U)
        return fail("fixed cards: new text in one card measured the labels of the others");
    int text_width = 0, text_height = 0;
    er_text_measure("Heating", 14, NULL, 0, 0, &text_width, &text_height);
    if (labels[0]->computed.height != text_height || labels[0]->computed.x != 8 || labels[0]->computed.y != 8)
        return fail("fixed cards: the label's rect is wrong after its text changed");

    /* A whole pass measures every label, which is what the subtree pass saved. */
    const uint32_t whole_measures = er_text_measure_count();
    er_tree_set_root(root);
    er_commit();
    if (er_text_measure_count() - whole_measures < (uint32_t)CARDS)
        return fail("fixed cards: a whole pass no longer measures every label, so the check above proves nothing");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief Cards with no fixed size: a change that leaves a box's size alone lays out that box alone. */
static int test_auto_cards(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.flex_direction = ER_FLEX_ROW;
    er_node_set_props(root, &props);

    ERNode* page = er_node_create(ER_NODE_VIEW);
    props = props_default();
    props.flex_grow = 1;
    props.flex_basis = 0;
    er_node_set_props(page, &props);
    er_tree_append_child(root, page);

    enum
    {
        CARDS = 12
    };
    ERNode* cards[CARDS];
    ERNode* labels[CARDS];
    for (int card_index = 0; card_index < CARDS; card_index++)
    {
        cards[card_index] = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.padding = 2;
        er_node_set_props(cards[card_index], &props);

        ERNode* value_box = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.width = 100;
        er_node_set_props(value_box, &props);

        labels[card_index] = er_node_create(ER_NODE_TEXT);
        props = props_default();
        props.font_size = 14;
        props.text = "Idle";
        er_node_set_props(labels[card_index], &props);
        er_tree_append_child(value_box, labels[card_index]);
        er_tree_append_child(cards[card_index], value_box);
        er_tree_append_child(page, cards[card_index]);
    }
    er_tree_set_root(root);
    er_commit();

    /* The value's box is as wide and as tall as before, so nothing outside it is measured. */
    props.text = "Heat";
    er_node_set_props(labels[0], &props);
    const uint32_t measures = er_text_measure_count();
    er_commit();
    const uint32_t subtree_measures = er_text_measure_count() - measures;

    const uint32_t whole_before = er_text_measure_count();
    er_tree_set_root(root);
    er_commit();
    const uint32_t whole_measures = er_text_measure_count() - whole_before;
    if (whole_measures < (uint32_t)CARDS)
        return fail("auto cards: a whole pass no longer measures every label, so the check below proves nothing");
    if (!WHOLE_PASS_FOLLOWS && subtree_measures >= whole_measures / 2U)
        return fail("auto cards: new text of the same height measured the other cards");

    /* Text that wraps makes its card taller, and the cards below it move down. */
    const int16_t second_card_y = cards[1]->computed.y;
    props.text = "A longer line of text that wraps in its box";
    er_node_set_props(labels[0], &props);
    er_commit();
    if (cards[1]->computed.y <= second_card_y)
        return fail("auto cards: a card that grew did not move the card below it");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief Two changes in one row: an item that measures the same still gives up width to a sibling that grew. */
static int test_sibling_takes_width(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* row = er_node_create(ER_NODE_VIEW);
    props = props_default();
    props.width = 300;
    props.height = 40;
    props.flex_direction = ER_FLEX_ROW;
    er_node_set_props(row, &props);
    er_tree_append_child(root, row);

    ERNode* flexed_item = er_node_create(ER_NODE_VIEW);
    props = props_default();
    props.flex_grow = 1;
    er_node_set_props(flexed_item, &props);
    er_tree_append_child(row, flexed_item);

    ERNode* texts[2];
    for (int text_index = 0; text_index < 2; text_index++)
    {
        texts[text_index] = er_node_create(ER_NODE_TEXT);
        props = props_default();
        props.font_size = 14;
        props.text = "Idle";
        er_node_set_props(texts[text_index], &props);
        er_tree_append_child(text_index == 0 ? flexed_item : row, texts[text_index]);
    }
    er_tree_set_root(root);
    er_commit();

    const int16_t flexed_width = flexed_item->computed.width;
    /* The same letters, so the flexed item measures what it did. */
    props.text = "Idel";
    er_node_set_props(texts[0], &props);
    props.text = "Heating up";
    er_node_set_props(texts[1], &props);
    er_commit();
    int text_width = 0, text_height = 0;
    er_text_measure("Heating up", 14, NULL, 0, 0, &text_width, &text_height);
    if (flexed_item->computed.width >= flexed_width || flexed_item->computed.width + texts[1]->computed.width != 300
        || texts[1]->computed.width != text_width)
        return fail("sibling takes width: the flexed item kept the width it had before its sibling grew");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief A flex: 1 column under the root is settled by the root, so a change inside it stays inside it. */
static int test_flexed_column(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.flex_direction = ER_FLEX_ROW;
    er_node_set_props(root, &props);

    ERNode* labels[2];
    for (int column_index = 0; column_index < 2; column_index++)
    {
        ERNode* column = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.flex_grow = 1;
        props.flex_basis = 0;
        er_node_set_props(column, &props);

        labels[column_index] = er_node_create(ER_NODE_TEXT);
        props = props_default();
        props.font_size = 14;
        props.text = "Idle";
        er_node_set_props(labels[column_index], &props);
        er_tree_append_child(column, labels[column_index]);
        er_tree_append_child(root, column);
    }
    er_tree_set_root(root);
    er_commit();

    props.text = "A longer line of text that wraps when it has to, in half the screen";
    er_node_set_props(labels[0], &props);
    const uint32_t measures = er_text_measure_count();
    er_commit();
    const uint32_t subtree_measures = er_text_measure_count() - measures;

    const ERLayoutRect label_rect = labels[0]->computed;
    const uint32_t whole_before = er_text_measure_count();
    er_tree_set_root(root);
    er_commit();
    const uint32_t whole_measures = er_text_measure_count() - whole_before;
    if (!WHOLE_PASS_FOLLOWS && subtree_measures >= whole_measures)
        return fail("flexed column: new text in one column measured the other column too");
    if (label_rect.width != SCREEN_WIDTH / 2 || label_rect.height != labels[0]->computed.height
        || labels[1]->computed.x != SCREEN_WIDTH / 2)
        return fail("flexed column: rects are wrong after the text changed");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief A root shown again after display:none gets its box back. */
static int test_root_shown_again(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    er_commit();

    props.display = ER_DISPLAY_NONE;
    er_node_set_props(root, &props);
    er_commit();
    if (root->computed.width != 0)
        return fail("root shown again: a hidden root kept its box");

    props.display = ER_DISPLAY_FLEX;
    er_node_set_props(root, &props);
    er_commit();
    if (root->computed.width != SCREEN_WIDTH || root->computed.height != SCREEN_HEIGHT)
        return fail("root shown again: the root did not get its box back");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief ER_EVENT_LAYOUT handler that widens the node in user_data, once. */
static void widen_other(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node, (void)data;
    ERNode* other = (ERNode*)user_data;
    if (other->layout.width == 60)
        return;
    ERProps props = props_default();
    props.width = 60;
    props.height = 20;
    er_node_set_props(other, &props);
}

/** @brief A change a layout handler makes is laid out by the next commit. */
static int test_handler_change_is_kept(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* cards[2];
    ERNode* boxes[2];
    for (int card_index = 0; card_index < 2; card_index++)
    {
        cards[card_index] = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.width = 100;
        props.height = 100;
        props.align_items = ER_ALIGN_FLEX_START;
        er_node_set_props(cards[card_index], &props);
        boxes[card_index] = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.width = 20;
        props.height = 20;
        er_node_set_props(boxes[card_index], &props);
        er_tree_append_child(cards[card_index], boxes[card_index]);
        er_tree_append_child(root, cards[card_index]);
    }
    er_tree_set_root(root);
    er_commit();

    /* Resizing the first box fires its handler during the subtree pass, which resizes the second. */
    er_event_set(boxes[0], ER_EVENT_LAYOUT, widen_other, boxes[1]);
    props = props_default();
    props.width = 30;
    props.height = 20;
    er_node_set_props(boxes[0], &props);
    er_commit();
    er_commit();
    if (boxes[0]->computed.width != 30 || boxes[1]->computed.width != 60)
        return fail("handler change: a change made by a layout handler was never laid out");

    er_reset();
    return EXIT_SUCCESS;
}

static int g_stranger_layouts;
static ERNode* g_doomed_card;

/** @brief ER_EVENT_LAYOUT handler of a node made in a destroyed node's slot. */
static void count_stranger_layout(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node, (void)data, (void)user_data;
    g_stranger_layouts++;
}

/** @brief ER_EVENT_LAYOUT handler that destroys a card waiting its turn and fills its slots again. */
static void replace_doomed_card(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node, (void)data;
    if (!g_doomed_card)
        return;
    er_tree_remove_child((ERNode*)user_data, g_doomed_card);
    er_node_destroy(g_doomed_card);
    g_doomed_card = NULL;
    for (int stranger_index = 0; stranger_index < 2; stranger_index++)
    {
        ERNode* stranger = er_node_create(ER_NODE_VIEW);
        ERProps props = props_default();
        props.width = 10;
        props.height = 10;
        er_node_set_props(stranger, &props);
        /* A box no pass gave it: a layout event for it can only come from being taken for the card. */
        stranger->computed.width = 5;
        er_event_set(stranger, ER_EVENT_LAYOUT, count_stranger_layout, NULL);
    }
}

/** @brief A node made in the slot of a subtree destroyed mid-pass is not taken for that subtree. */
static int test_slot_reuse_is_skipped(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* cards[2];
    ERNode* boxes[2];
    for (int card_index = 0; card_index < 2; card_index++)
    {
        cards[card_index] = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.width = 100;
        props.height = 100;
        props.align_items = ER_ALIGN_FLEX_START;
        er_node_set_props(cards[card_index], &props);
        boxes[card_index] = er_node_create(ER_NODE_VIEW);
        props = props_default();
        props.width = 20;
        props.height = 20;
        er_node_set_props(boxes[card_index], &props);
        er_tree_append_child(cards[card_index], boxes[card_index]);
        er_tree_append_child(root, cards[card_index]);
    }
    er_tree_set_root(root);
    er_commit();

    /* Both cards are solved; the first box's handler then destroys the second card. */
    g_stranger_layouts = 0;
    g_doomed_card = cards[1];
    er_event_set(boxes[0], ER_EVENT_LAYOUT, replace_doomed_card, root);
    for (int card_index = 0; card_index < 2; card_index++)
    {
        props = props_default();
        props.width = 30;
        props.height = 20;
        er_node_set_props(boxes[card_index], &props);
    }
    er_commit();
    if (g_doomed_card)
        return fail("slot reuse: the handler never ran");
    if (g_stranger_layouts != 0)
        return fail("slot reuse: a node in a destroyed subtree's slot was laid out as that subtree");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief Turning secure entry on or off re-sizes an input that grows with its lines. */
static int test_secure_toggle_resizes_input(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.align_items = ER_ALIGN_FLEX_START;
    er_node_set_props(root, &props);

    ERNode* input = er_node_create(ER_NODE_TEXT_INPUT);
    ERProps input_props = props_default();
    input_props.width = 80;
    input_props.multiline = 1;
    input_props.text = "one two three four five six seven eight nine ten";
    er_node_set_props(input, &input_props);
    er_tree_append_child(root, input);
    er_tree_set_root(root);
    er_commit();
    const int wrapped_height = input->computed.height;

    input_props.secure_text_entry = 1;
    er_node_set_props(input, &input_props);
    er_commit();
    const int secure_height = input->computed.height;
    if (secure_height >= wrapped_height)
        return fail("secure toggle: a secure input kept its wrapped height");

    input_props.secure_text_entry = 0;
    er_node_set_props(input, &input_props);
    er_commit();
    if (input->computed.height != wrapped_height)
        return fail("secure toggle: the input did not grow back to its lines");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief A Text with its width set and one line, or its height set too, keeps its box through new text. */
static int test_pinned_text(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.align_items = ER_ALIGN_FLEX_START;
    er_node_set_props(root, &props);

    ERNode* one_line = er_node_create(ER_NODE_TEXT);
    ERProps one_line_props = props_default();
    one_line_props.width = 120;
    one_line_props.number_of_lines = 1;
    one_line_props.font_size = 14;
    one_line_props.text = "Idle";
    er_node_set_props(one_line, &one_line_props);
    er_tree_append_child(root, one_line);

    ERNode* boxed = er_node_create(ER_NODE_TEXT);
    ERProps boxed_props = props_default();
    boxed_props.width = 120;
    boxed_props.height = 40;
    boxed_props.font_size = 14;
    boxed_props.text = "Idle";
    er_node_set_props(boxed, &boxed_props);
    er_tree_append_child(root, boxed);

    ERNode* wrapping = er_node_create(ER_NODE_TEXT);
    ERProps wrapping_props = props_default();
    wrapping_props.width = 120;
    wrapping_props.font_size = 14;
    wrapping_props.text = "Idle";
    er_node_set_props(wrapping, &wrapping_props);
    er_tree_append_child(root, wrapping);

    er_tree_set_root(root);
    er_commit();
    const int line_height = one_line->computed.height;

    uint32_t passes = er_layout_pass_count();
    one_line_props.text = "A longer line of text that would wrap if it could";
    er_node_set_props(one_line, &one_line_props);
    er_commit();
    if (er_layout_pass_count() != passes)
        return fail("pinned text: new text on a one-line label of a set width ran layout");

    boxed_props.text = "A longer line of text that wraps inside its box";
    boxed_props.font_size = 20;
    er_node_set_props(boxed, &boxed_props);
    er_commit();
    if (er_layout_pass_count() != passes)
        return fail("pinned text: new text and font on a label of a set size ran layout");

    /* Spacing and weight make the line wider, not taller. */
    one_line_props.letter_spacing = 2;
    one_line_props.font_weight = 1;
    er_node_set_props(one_line, &one_line_props);
    er_commit();
    if (er_layout_pass_count() != passes)
        return fail("pinned text: new spacing on a one-line label of a set width ran layout");

    /* A taller font makes the one line taller. */
    one_line_props.font_size = 20;
    er_node_set_props(one_line, &one_line_props);
    er_commit();
    if (er_layout_pass_count() != passes + 1U)
        return fail("pinned text: a new font size on a one-line label did not run layout");
    if (one_line->computed.height <= line_height)
        return fail("pinned text: the one-line label did not grow with its font");

    /* A label that may wrap is as tall as its lines. */
    passes = er_layout_pass_count();
    wrapping_props.text = "A longer line of text that wraps onto more lines";
    er_node_set_props(wrapping, &wrapping_props);
    er_commit();
    if (er_layout_pass_count() != passes + 1U)
        return fail("pinned text: new text on a wrapping label did not run layout");
    if (wrapping->computed.height <= line_height)
        return fail("pinned text: the wrapping label did not grow with its lines");

    er_reset();
    return EXIT_SUCCESS;
}

/** @brief Props that only change how a node looks ask for no layout. */
static int test_appearance_props(void)
{
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_default();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* card = er_node_create(ER_NODE_VIEW);
    ERProps card_props = props_default();
    card_props.height = 60;
    card_props.background_color = 0xFF202020U;
    er_node_set_props(card, &card_props);
    er_tree_append_child(root, card);

    ERNode* dial = er_node_create(ER_NODE_ARC);
    ERProps dial_props = props_default();
    dial_props.width = 100;
    dial_props.height = 100;
    dial_props.arc_max = 100.0f;
    dial_props.arc_value = 20.0f;
    er_node_set_props(dial, &dial_props);
    er_tree_append_child(root, dial);

    er_tree_set_root(root);
    er_commit();
    const uint32_t passes = er_layout_pass_count();

    card_props.background_color = 0xFF804020U;
    card_props.border_color = 0xFFFFFFFFU;
    card_props.opacity = 128;
    card_props.transform_rotate_z = 10.0f;
    card_props.transform_translate_x = 12.0f;
    card_props.shadow_opacity = 0.5f;
    card_props.shadow_radius = 4;
    card_props.gradient_type = ER_GRADIENT_LINEAR;
    card_props.gradient_stop_count = 2;
    card_props.gradient_stops[1].color = 0xFF0000FFU;
    card_props.gradient_stops[1].position = 1.0f;
    er_node_set_props(card, &card_props);
    dial_props.arc_value = 70.0f;
    dial_props.arc_start_angle = 150.0f;
    dial_props.arc_sweep_angle = 240.0f;
    dial_props.arc_indicator_color = 0xFF40A0FFU;
    er_node_set_props(dial, &dial_props);
    er_commit();
    if (er_layout_pass_count() != passes)
        return fail("appearance props: a change that moves no rect ran layout");

    er_reset();
    return EXIT_SUCCESS;
}

int main(void)
{
    ERBackend backend = {fill_cb, copy_cb, blend_cb, NULL, NULL, NULL};
    er_set_backend(&backend);

    if (test_fixed_cards() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_auto_cards() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_sibling_takes_width() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_flexed_column() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_root_shown_again() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_handler_change_is_kept() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_slot_reuse_is_skipped() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_secure_toggle_resizes_input() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_pinned_text() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    if (test_appearance_props() != EXIT_SUCCESS)
        return EXIT_FAILURE;
    return test_random_trees();
}
