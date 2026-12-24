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

/*----------------------------------------------------------------------------------------------------------------------
 - Includes
 ---------------------------------------------------------------------------------------------------------------------*/

#include "er_host.h"
#include "er_node_internal.h"
#include "er_scene.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define OPACITY_OPAQUE 255U
#define SCREEN_WIDTH 320
#define SCREEN_HEIGHT 240

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_framebuffer[SCREEN_WIDTH * SCREEN_HEIGHT];
/** @brief fb_fill() calls so far. */
static uint32_t s_fill_count;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private — null backend
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Null fill_rect; writes a uniform solid color into the test framebuffer.
 *
 * @param[in] argb    Straight-alpha ARGB8888 fill color.
 * @param[in] x       Left edge.
 * @param[in] y       Top edge.
 * @param[in] width   Width.
 * @param[in] height  Height.
 * @param[in] ctx     Unused.
 */
static void fb_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    s_fill_count++;
    for (int row = y; row < y + height; row++)
        for (int column = x; column < x + width; column++)
            if (row >= 0 && row < SCREEN_HEIGHT && column >= 0 && column < SCREEN_WIDTH)
                s_framebuffer[row * SCREEN_WIDTH + column] = argb;
}

/**
 * @brief Null copy_rect — no-op for tests that only check structural behavior.
 *
 * @param[in] source               Source pixel buffer.
 * @param[in] source_stride_bytes  Row stride.
 * @param[in] x                    Destination left edge.
 * @param[in] y                    Destination top edge.
 * @param[in] width                Width.
 * @param[in] height               Height.
 * @param[in] ctx                  Unused.
 */
static void fb_copy(const void* source, int source_stride_bytes, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)source_stride_bytes;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

/**
 * @brief Null blend_rect — no-op for structural tests.
 *
 * @param[in] source               Source pixel buffer.
 * @param[in] source_stride_bytes  Row stride.
 * @param[in] alpha                Global blend alpha.
 * @param[in] x                    Destination left edge.
 * @param[in] y                    Destination top edge.
 * @param[in] width                Width.
 * @param[in] height               Height.
 * @param[in] ctx                  Unused.
 */
static void
fb_blend(const void* source, int source_stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)source_stride_bytes;
    (void)alpha;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

/**
 * @brief Returns an ERProps with all dimension fields set to ER_LAYOUT_AUTO.
 *
 * Zero-init alone is not sufficient — min_/max_ width/height default to 0
 * (a hard cap), which clamps any positive size to 0 inside the layout engine.
 *
 * @return Default-initialised ERProps ready for use in tests.
 */
static ERProps props_auto(void)
{
    ERProps props;
    memset(&props, 0, sizeof(props));
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = props.height = ER_LAYOUT_AUTO;
    props.min_width = props.max_width = ER_LAYOUT_AUTO;
    props.min_height = props.max_height = ER_LAYOUT_AUTO;
    props.padding = props.padding_left = props.padding_top = props.padding_right = props.padding_bottom =
        ER_LAYOUT_AUTO;
    props.margin = props.margin_left = props.margin_top = props.margin_right = props.margin_bottom = ER_LAYOUT_AUTO;
    props.gap = props.row_gap = props.column_gap = ER_LAYOUT_AUTO;
    props.flex_basis = ER_LAYOUT_AUTO;
    props.opacity = OPACITY_OPAQUE;
    return props;
}

/** @brief The built-in keyboard, shown and hidden in one frame: what every test here but the slide's runs on. */
static const ERKeyboardConfig k_no_slide = {.slide_duration_ms = ER_KEYBOARD_NO_SLIDE};

/**
 * @brief Initialises the engine with the null framebuffer backend.
 */
static void init_backend(void)
{
    static const ERBackend k_backend = {
        .fill_rect = fb_fill,
        .copy_rect = fb_copy,
        .blend_rect = fb_blend,
    };
    memset(s_framebuffer, 0, sizeof(s_framebuffer));
    er_set_backend(&k_backend);
    er_keyboard_set_config(&k_no_slide);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests: ActivityIndicator
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief ActivityIndicator node creates, starts spinning, and renders without crash.
 *
 * Verifies that an ActivityIndicator starts a looping rotation animation when
 * created, advances its angle after a tick, and reports animating=1.
 */
static void test_activity_indicator_renders(void)
{
    init_backend();

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* activity_indicator = er_node_create(ER_NODE_ACTIVITY_INDICATOR);
    props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = 48;
    props.height = 48;
    props.indicator_color = 0xFFFFFFFFU;
    props.animating = 1;
    er_node_set_props(activity_indicator, &props);

    er_tree_append_child(root, activity_indicator);
    er_tree_set_root(root);

    /* Initial spin angle must be 0 before any tick. */
    assert(activity_indicator->transform_rotate_z == 0.0f && "Initial spin angle must be 0");
    assert(activity_indicator->props.activity_indicator.animating == 1 && "ActivityIndicator must be animating");

    /* First commit renders without crash. */
    er_commit();

    /* Advance 500 ms — rotation should be at ~180 degrees (half of 1000 ms cycle). */
    er_tick(500);
    er_commit();

    assert(activity_indicator->transform_rotate_z > 100.0f && activity_indicator->transform_rotate_z < 260.0f
           && "Spin angle must advance after 500 ms tick");

    /* Stopping the animation via props clears rotation advancement. */
    props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = 48;
    props.height = 48;
    props.indicator_color = 0xFFFFFFFFU;
    props.animating = 0;
    er_node_set_props(activity_indicator, &props);
    const float stopped_angle = activity_indicator->transform_rotate_z;
    er_tick(200);
    er_commit();
    assert(activity_indicator->transform_rotate_z == stopped_angle && "Spin angle must not change when animating=0");

    printf("PASS: test_activity_indicator_renders\n");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests: Switch
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Switch renders and animates its thumb from off to on.
 *
 * Verifies that after setting switch_value=1 the thumb position animates
 * and the on-track color is eventually applied.
 */
static void test_switch_renders(void)
{
    init_backend();

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = 0xFF111111U;
    er_node_set_props(root, &props);

    ERNode* switch_node = er_node_create(ER_NODE_SWITCH);
    props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = 60;
    props.height = 30;
    props.top = 105;
    props.left = 130;
    props.switch_value = 0;
    props.track_color_false = 0xFF767577U;
    props.track_color_true = 0xFF2A9D8FU;
    props.thumb_color = 0xFFFFFFFFU;
    er_node_set_props(switch_node, &props);

    er_tree_append_child(root, switch_node);
    er_tree_set_root(root);
    er_commit();

    /* switch_thumb_t should start at 0.0 (off). */
    assert(switch_node->switch_thumb_progress < 0.1f && "Switch thumb must start in off position");

    /* Toggle the switch on. */
    props.switch_value = 1;
    er_node_set_props(switch_node, &props);

    /* After a 300 ms tick the animation should be complete (duration is 200 ms). */
    er_tick(300);
    er_commit();

    assert(switch_node->switch_thumb_progress > 0.9f && "Switch thumb must reach on position after animation");
    assert(switch_node->props.switch_props.value == 1 && "Switch value must be 1 after set");

    printf("PASS: test_switch_renders\n");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests: TextInput
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_change_count = 0;
static char s_last_text[256];

/**
 * @brief ER_EVENT_CHANGE_TEXT callback for test_text_input_keyboard.
 *
 * @param[in] node       Source node (unused).
 * @param[in] data       Event payload containing the updated text.
 * @param[in] user_data  Unused.
 */
static void on_change_text(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)user_data;
    s_change_count++;
    strncpy(s_last_text, data->changed_text ? data->changed_text : "", sizeof(s_last_text) - 1);
}

/**
 * @brief TextInput accepts keyboard input and fires change-text events.
 *
 * Verifies that er_text_input_focus, er_key, and the
 * ER_EVENT_CHANGE_TEXT callback work correctly together.
 */
static void test_text_input_keyboard(void)
{
    init_backend();
    s_change_count = 0;
    s_last_text[0] = '\0';

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = 200;
    props.height = 36;
    props.top = 102;
    props.left = 60;
    props.background_color = 0xFF1A2840U;
    props.border_color = 0xFF2A9D8FU;
    props.border_width = 2;
    props.border_radius = 6;
    props.color = 0xFFFFFFFFU;
    props.font_size = 14;
    props.editable = 1;
    strncpy(props.placeholder, "Type here...", ER_PLACEHOLDER_MAX);
    er_node_set_props(text_input, &props);

    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_change_text, NULL);

    er_tree_append_child(root, text_input);
    er_tree_set_root(root);
    er_commit();

    /* Focus the input. */
    er_text_input_focus(text_input);
    assert(text_input->is_focused && "TextInput must be focused after er_text_input_focus");

    /* Type 'H', 'i'. */
    er_key(0, "H");
    er_key(0, "i");

    assert(s_change_count == 2 && "Change event must fire for each key");
    assert(strcmp(er_text_input_get_text(text_input), "Hi") == 0 && "TextInput text must match typed keys");

    /* Backspace. */
    er_key(ER_KEY_BACKSPACE, NULL);
    assert(strcmp(er_text_input_get_text(text_input), "H") == 0 && "Backspace must remove last character");

    /* Programmatic set. */
    er_text_input_set_text(text_input, "Hello");
    assert(strcmp(er_text_input_get_text(text_input), "Hello") == 0 && "er_text_input_set_text must replace text");

    /* Blur. */
    er_text_input_blur();
    assert(!text_input->is_focused && "TextInput must not be focused after blur");

    /* Key events should be ignored when unfocused. */
    er_key(0, "X");
    assert(strcmp(er_text_input_get_text(text_input), "Hello") == 0 && "Unfocused input must not accept key events");

    printf("PASS: test_text_input_keyboard\n");
}

/**
 * @brief Most runs of one color along any row of a box in the test framebuffer.
 *
 * @param[in] argb    Color to look for.
 * @param[in] x       Box left edge.
 * @param[in] y       Box top edge.
 * @param[in] width   Box width.
 * @param[in] height  Box height.
 *
 * @return The largest number of separate runs on one row.
 */
static int max_runs_in_box(uint32_t argb, int x, int y, int width, int height)
{
    int best = 0;
    for (int row = y; row < y + height; row++)
    {
        int runs = 0;
        bool in_run = false;
        for (int column = x; column < x + width; column++)
        {
            const bool hit = s_framebuffer[row * SCREEN_WIDTH + column] == argb;
            if (hit && !in_run)
                runs++;
            in_run = hit;
        }
        if (runs > best)
            best = runs;
    }
    return best;
}

/**
 * @brief Leftmost column of a box in the test framebuffer that holds a color.
 *
 * @param[in] argb    Color to look for.
 * @param[in] x       Box left edge.
 * @param[in] y       Box top edge.
 * @param[in] width   Box width.
 * @param[in] height  Box height.
 *
 * @return The column, or -1 when the color is not there.
 */
static int first_col_in_box(uint32_t argb, int x, int y, int width, int height)
{
    for (int column = x; column < x + width; column++)
        for (int row = y; row < y + height; row++)
            if (s_framebuffer[row * SCREEN_WIDTH + column] == argb)
                return column;
    return -1;
}

/**
 * @brief A secureTextEntry TextInput draws a dot per character in place of the text, with the cursor after
 *        the dots, and draws the text again once the prop is cleared.
 */
static void test_text_input_secure(void)
{
    init_backend();
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    props = props_auto();
    props.width = 200;
    props.height = 36;
    props.background_color = 0xFF1A2840U;
    props.color = 0xFFFFFFFFU;
    props.cursor_color = 0xFFFF0000U;
    props.font_size = 16;
    props.editable = 1;
    props.secure_text_entry = 1;
    props.padding_horizontal = props.padding_vertical = ER_LAYOUT_AUTO; /* unset, so the field's own padding applies */
    er_node_set_props(text_input, &props);
    er_tree_append_child(root, text_input);
    er_tree_set_root(root);
    er_text_input_set_text(text_input, "a\303\251b"); /* three characters in four bytes */
    er_commit();

    /* The content box: the field's default 4 px / 3 px padding, no border. */
    const int content_x = text_input->computed.x + 4;
    const int content_y = text_input->computed.y + 3;
    const int content_width = text_input->computed.width - 8;
    const int content_height = text_input->computed.height - 6;
    assert(max_runs_in_box(0xFFFFFFFFU, content_x, content_y, content_width, content_height) == 3
           && "One dot per character, not per byte");

    /* At 16 px the dots are 6 px wide and 4 px apart, the first 2 px in; the cursor goes after the last. */
    er_text_input_set_text(text_input, "WWWWWW");
    er_text_input_focus(text_input);
    const uint32_t phase = (uint32_t)(er_now_ms64() % 1000U); /* the cursor shows for the first half of 1 s */
    if (phase >= 500U)
        er_tick(1000U - phase);
    er_commit();
    assert(max_runs_in_box(0xFFFFFFFFU, content_x, content_y, content_width, content_height) == 6
           && "A dot per character");
    assert(first_col_in_box(0xFFFF0000U, content_x, content_y, content_width, content_height) == content_x + 6 * 10
           && "The cursor must follow the dots");

    props.secure_text_entry = 0;
    er_node_set_props(text_input, &props);
    er_commit();
    assert(max_runs_in_box(0xFFFFFFFFU, content_x, content_y, content_width, content_height) != 6
           && "No dots once secureTextEntry is cleared");

    /* The dots grow with a large font: 2 dots at 200 px advance 125 each. */
    props.secure_text_entry = 1;
    props.font_size = 200;
    props.width = 300;
    er_node_set_props(text_input, &props);
    er_text_input_set_text(text_input, "ab");
    er_commit();
    assert(first_col_in_box(0xFFFF0000U, content_x, content_y, 300 - 8, content_height) == content_x + 2 * 125
           && "Dots must size with a 200 px font");

    er_text_input_blur();
    printf("PASS: test_text_input_secure\n");
}

/**
 * @brief A TextInput with editable = 0 ignores keys even while focused, and default props stay editable.
 */
static void test_text_input_read_only(void)
{
    init_backend();
    s_change_count = 0;
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 0;
    er_node_set_props(text_input, &props);
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_change_text, NULL);
    er_tree_append_child(root, text_input);
    er_tree_set_root(root);
    er_text_input_set_text(text_input, "Hi");
    er_commit();

    er_text_input_focus(text_input);
    er_key(0, "X");
    assert(strcmp(er_text_input_get_text(text_input), "Hi") == 0 && "A read-only input must ignore typing");
    er_key(ER_KEY_BACKSPACE, NULL);
    assert(strcmp(er_text_input_get_text(text_input), "Hi") == 0 && "A read-only input must ignore backspace");
    assert(s_change_count == 0 && "A read-only input must not report a change");

    er_props_default(&props);
    props.width = 200;
    props.height = 36;
    er_node_set_props(text_input, &props);
    er_key(0, "!");
    assert(strcmp(er_text_input_get_text(text_input), "Hi!") == 0 && "Default props must leave the input editable");

    er_text_input_blur();
    printf("PASS: test_text_input_read_only\n");
}

/** @brief Event callback: counts the events it receives into an int. */
static void count_event(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    (*(int*)user_data)++;
}

/**
 * @brief Creates an editable 200x36 TextInput at the top of a parent.
 *
 * @param[in] parent  Node to append it to.
 *
 * @return The TextInput.
 */
static ERNode* append_text_input(ERNode* parent)
{
    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    ERProps props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    er_node_set_props(text_input, &props);
    er_tree_append_child(parent, text_input);
    return text_input;
}

/**
 * @brief Destroying the focused TextInput takes the focus with it. A node created into its pool slot, the next one
 *        the engine hands out, is not typed into, focused or blurred, and the on-screen keyboard is erased.
 */
static void test_text_input_destroyed_while_focused(void)
{
    for (int as_input = 0; as_input <= 1; as_input++)
    {
        for (int refocus = 0; refocus <= 1; refocus++)
        {
            init_backend();
            s_change_count = 0;
            er_reset();

            ERNode* root = er_node_create(ER_NODE_VIEW);
            ERProps props = props_auto();
            props.width = SCREEN_WIDTH;
            props.height = SCREEN_HEIGHT;
            props.background_color = 0xFF000000U;
            er_node_set_props(root, &props);
            er_tree_set_root(root);

            ERNode* text_input = append_text_input(root);
            er_text_input_focus(text_input);
            er_commit();
            er_commit(); /* past the first frame's full repaint, so the next commit repaints only what changed */
#if ERUI_ONSCREEN_KEYBOARD
            assert(s_framebuffer[(SCREEN_HEIGHT - 1) * SCREEN_WIDTH] != 0xFF000000U
                   && "The keyboard must be on screen, or the scenario proves nothing");
#endif

            const uint16_t slot = text_input->tag;
            er_tree_remove_child(root, text_input);
            er_node_destroy(text_input);

            ERNode* next = as_input ? append_text_input(root) : er_node_create(ER_NODE_VIEW);
            if (!as_input)
                er_tree_append_child(root, next);
            assert(next->tag == slot && "The new node must reuse the input's slot, or the scenario proves nothing");
            int focus_events = 0;
            er_event_set(next, ER_EVENT_CHANGE_TEXT, on_change_text, NULL);
            er_event_set(next, ER_EVENT_FOCUS, count_event, &focus_events);
            er_event_set(next, ER_EVENT_BLUR, count_event, &focus_events);

            if (refocus)
            {
                er_text_input_focus(append_text_input(root));
                assert(focus_events == 0 && "Focusing another input must not blur the node in the old input's slot");
                er_text_input_blur();
            }
            else
            {
                er_key(0, "a");
                assert(er_input_text(next)[0] == '\0' && s_change_count == 0
                       && "A node in a destroyed input's slot must not take its typing");
                assert(focus_events == 0 && "A node in a destroyed input's slot must not be focused or blurred");

                er_commit();
#if ERUI_ONSCREEN_KEYBOARD
                assert(s_framebuffer[(SCREEN_HEIGHT - 1) * SCREEN_WIDTH] == 0xFF000000U
                       && "The keyboard must be erased with the input it was typing into");
#endif
            }
        }
    }
    printf("PASS: test_text_input_destroyed_while_focused\n");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests: Modal
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Modal is hidden when modal_visible=0 and shows backdrop when visible=1.
 *
 * Uses a black root background.  When the modal is visible its backdrop
 * (semi-transparent dark overlay) blends into the framebuffer.
 */
static void test_modal_visible(void)
{
    init_backend();

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = 0xFF223344U; /* distinct background color */
    er_node_set_props(root, &props);

    ERNode* modal = er_node_create(ER_NODE_MODAL);
    props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    /* Absolute position fills the root. */
    props.position = 1; /* ER_POSITION_ABSOLUTE */
    props.left = 0;
    props.top = 0;
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = 0xFF172233U;
    props.modal_visible = 0;
    props.backdrop_color = 0x88000000U;
    er_node_set_props(modal, &props);

    er_tree_append_child(root, modal);
    er_tree_set_root(root);
    er_commit();

    /* With modal_visible=0 the modal should have display:none — no backdrop. */
    assert(modal->layout.display == 1 && "Hidden modal must have display:none"); /* ER_DISPLAY_NONE=1 */

    /* Show the modal. */
    props.modal_visible = 1;
    er_node_set_props(modal, &props);
    er_commit();

    assert(modal->modal_visible == 1 && "Modal must be visible after setting modal_visible=1");
    assert(modal->layout.display == 0 && "Visible modal must have display:flex"); /* ER_DISPLAY_FLEX=0 */

    printf("PASS: test_modal_visible\n");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests: FlatList
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief FlatList acts as a scrollable container, matching ScrollView behavior.
 *
 * Verifies that a FlatList clips, scrolls, and participates in layout
 * in the same way as a ScrollView.
 */
static void test_flatlist_scrolls(void)
{
    init_backend();

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* flat_list = er_node_create(ER_NODE_FLAT_LIST);
    props = props_auto();
    props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
    props.flex_basis = ER_LAYOUT_AUTO;
    props.width = SCREEN_WIDTH;
    props.height = 120;
    props.overflow = 2;       /* ER_OVERFLOW_SCROLL */
    props.flex_direction = 0; /* ER_FLEX_COLUMN */
    props.align_items = 1;    /* ER_ALIGN_STRETCH */
    er_node_set_props(flat_list, &props);

    /* Add 5 tall rows to exceed the viewport. */
    for (int row_index = 0; row_index < 5; row_index++)
    {
        ERNode* row = er_node_create(ER_NODE_VIEW);
        props = props_auto();
        props.left = props.top = props.right = props.bottom = ER_LAYOUT_AUTO;
        props.flex_basis = ER_LAYOUT_AUTO;
        props.height = 40;
        props.flex_shrink = 0; /* do not shrink below explicit height */
        er_node_set_props(row, &props);
        er_tree_append_child(flat_list, row);
    }

    er_tree_append_child(root, flat_list);
    er_tree_set_root(root);
    er_commit();

    /* Content size (5×40=200) must exceed viewport (120). */
    assert(flat_list->scroll_content_height > flat_list->computed.height
           && "FlatList content must exceed viewport height");

    /* Programmatic scroll. */
    er_scroll_view_set_offset(flat_list, 0.0f, 60.0f);
    assert(flat_list->scroll_offset_y == 60.0f && "FlatList scroll offset must update");

    printf("PASS: test_flatlist_scrolls\n");
}

#if ERUI_ONSCREEN_KEYBOARD
/** @brief What on_keyboard_submit saw. */
static int s_submit_count;
static bool s_focused_at_submit;

/** @brief ER_EVENT_SUBMIT_EDITING callback for test_keyboard_done_submits. */
static void on_keyboard_submit(ERNode* node, const EREventData* data, void* user_data)
{
    (void)user_data;
    s_submit_count++;
    s_focused_at_submit = node->is_focused;
    assert(strcmp(data->changed_text, "Hi") == 0 && "Submit must carry the input's text");
}

/** @brief The on-screen keyboard's done key submits the input, then takes the focus away. */
static void test_keyboard_done_submits(void)
{
    init_backend();
    s_submit_count = 0;
    s_focused_at_submit = false;

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    er_node_set_props(text_input, &props);
    er_event_set(text_input, ER_EVENT_SUBMIT_EDITING, on_keyboard_submit, NULL);
    er_tree_append_child(root, text_input);
    er_tree_set_root(root);
    er_text_input_set_text(text_input, "Hi");
    er_commit();

    er_text_input_focus(text_input);
    er_commit();

    /* The default layout's done key is in the bottom right corner. */
    er_touch(0, ER_TOUCH_DOWN, 310, 235);
    er_touch(0, ER_TOUCH_UP, 310, 235);

    assert(s_submit_count == 1 && "The done key must submit once");
    assert(s_focused_at_submit && "The input must still be focused when it submits");
    assert(!text_input->is_focused && "The done key must take the focus away");

    printf("PASS: test_keyboard_done_submits\n");
}

/** @brief The input a submit made in on_submit_replaces, and the tag of the one it destroyed. */
static ERNode* s_replacement;
static uint16_t s_replaced_tag;

/** @brief ER_EVENT_SUBMIT_EDITING callback that swaps the input for a new one, which takes the focus. */
static void on_submit_replaces(ERNode* node, const EREventData* data, void* user_data)
{
    (void)data;
    ERNode* root = user_data;
    s_replaced_tag = node->tag;
    er_tree_remove_child(root, node);
    er_node_destroy(node);
    s_replacement = er_node_create(ER_NODE_TEXT_INPUT);
    ERProps props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    er_node_set_props(s_replacement, &props);
    er_tree_append_child(root, s_replacement);
    er_text_input_focus(s_replacement);
}

/** @brief The done key leaves alone an input that took the focus while submitting, even one on the old input's tag. */
static void test_keyboard_done_keeps_a_new_focus(void)
{
    init_backend();
    s_replacement = NULL;

    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);

    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    er_node_set_props(text_input, &props);
    er_event_set(text_input, ER_EVENT_SUBMIT_EDITING, on_submit_replaces, root);
    er_tree_append_child(root, text_input);
    er_tree_set_root(root);
    er_commit();

    er_text_input_focus(text_input);
    er_commit();

    er_touch(0, ER_TOUCH_DOWN, 310, 235);
    er_touch(0, ER_TOUCH_UP, 310, 235);

    assert(s_replacement && "The done key must submit");
    assert(s_replacement->tag == s_replaced_tag && "The new input must reuse the old one's tag");
    assert(s_replacement->is_focused && "The new input must keep the focus");

    er_text_input_blur();
    printf("PASS: test_keyboard_done_keeps_a_new_focus\n");
}

/** @brief The default layout's "q" key on this screen, and a pixel inside it clear of its label. */
#define KEY_Q_X 2
#define KEY_Q_Y 146
#define KEY_Q_WIDTH 28
#define KEY_Q_HEIGHT 20
#define KEY_Q_PROBE (156 * SCREEN_WIDTH + 5)
/** @brief The same pixel of the "w" key beside it. */
#define KEY_W_PROBE (156 * SCREEN_WIDTH + 37)
#define KEYBOARD_TOP 144
#define DAMAGE_MARGIN 2
#define PRESSED_COLOR 0xFFCC2200U

/** @brief Commits, then checks the keyboard strip changed only inside the "q" key, in pixels and in damage. */
static void commit_changes_only_key_q(const char* step)
{
    static uint32_t before[SCREEN_WIDTH * SCREEN_HEIGHT];
    memcpy(before, s_framebuffer, sizeof(before));
    er_commit();
    for (int row = KEYBOARD_TOP; row < SCREEN_HEIGHT; row++)
    {
        for (int column = 0; column < SCREEN_WIDTH; column++)
        {
            const bool in_key =
                column >= KEY_Q_X && column < KEY_Q_X + KEY_Q_WIDTH && row >= KEY_Q_Y && row < KEY_Q_Y + KEY_Q_HEIGHT;
            if (!in_key && before[row * SCREEN_WIDTH + column] != s_framebuffer[row * SCREEN_WIDTH + column])
            {
                printf("FAIL: %s changed (%d, %d), outside the key\n", step, column, row);
                assert(false);
            }
        }
    }
    ERRect rects[ERUI_MAX_DAMAGE_RECTS];
    const int rect_count = er_get_dirty_rects(rects, ERUI_MAX_DAMAGE_RECTS);
    bool key_damaged = false;
    for (int rect_index = 0; rect_index < rect_count; rect_index++)
    {
        const ERRect* rect = &rects[rect_index];
        if (rect->y + rect->height <= KEYBOARD_TOP)
            continue; /* the input, above the keyboard */
        key_damaged = true;
        assert(rect->x >= KEY_Q_X - DAMAGE_MARGIN && rect->y >= KEY_Q_Y - DAMAGE_MARGIN
               && rect->x + rect->width <= KEY_Q_X + KEY_Q_WIDTH + DAMAGE_MARGIN
               && rect->y + rect->height <= KEY_Q_Y + KEY_Q_HEIGHT + DAMAGE_MARGIN
               && "A press or release must damage its key's rectangle and no more");
    }
    assert(key_damaged && "A press or release must damage its key");
}

/** @brief ER_EVENT_SUBMIT_EDITING callback that only counts. */
static void on_count_submit(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    (void)user_data;
    s_submit_count++;
}

/** @brief A key draws pressed while its finger is down on it, and only that key repaints. */
static void test_keyboard_pressed_key(void)
{
    init_backend();
    er_reset();
    static const ERKeyboardConfig k_config = {.key_pressed_color = PRESSED_COLOR,
                                              .slide_duration_ms = ER_KEYBOARD_NO_SLIDE};
    er_keyboard_set_config(&k_config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = 0xFF000000U;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();
    er_commit(); /* past the first frame's full repaint */

    const uint32_t key_color = s_framebuffer[KEY_Q_PROBE];
    assert(key_color != PRESSED_COLOR && s_framebuffer[KEY_W_PROBE] == key_color);

    /* Down and up. */
    er_touch(0, ER_TOUCH_DOWN, 10, 150);
    commit_changes_only_key_q("press");
    assert(s_framebuffer[KEY_Q_PROBE] == PRESSED_COLOR && "The key under the finger must draw pressed");
    er_touch(0, ER_TOUCH_MOVE, 12, 152);
    er_commit();
    assert(s_framebuffer[KEY_Q_PROBE] == PRESSED_COLOR && "A move inside the key must keep it pressed");
    er_touch(0, ER_TOUCH_UP, 12, 152);
    commit_changes_only_key_q("release");
    assert(s_framebuffer[KEY_Q_PROBE] == key_color && "A lifted key must draw as it did");

    /* Down, then onto the next key: no key is pressed, and nothing more is typed. */
    er_touch(0, ER_TOUCH_DOWN, 10, 150);
    er_commit();
    assert(s_framebuffer[KEY_Q_PROBE] == PRESSED_COLOR);
    er_touch(0, ER_TOUCH_MOVE, 40, 150);
    commit_changes_only_key_q("move off");
    assert(s_framebuffer[KEY_Q_PROBE] == key_color && "A key the finger left must draw as it did");
    assert(s_framebuffer[KEY_W_PROBE] == key_color && "The key the finger moved onto must not draw pressed");
    er_touch(0, ER_TOUCH_UP, 40, 150);
    er_commit();
    assert(strcmp(er_input_text(text_input), "qq") == 0 && "Each press types once");

    /* Down, then off the keyboard. */
    er_touch(0, ER_TOUCH_DOWN, 10, 150);
    er_commit();
    er_touch(0, ER_TOUCH_MOVE, 10, 100);
    commit_changes_only_key_q("move off the keyboard");
    assert(s_framebuffer[KEY_Q_PROBE] == key_color && "A key the finger left must draw as it did");
    er_touch(0, ER_TOUCH_UP, 10, 100);

    /* Another finger does not lift it. */
    er_touch(0, ER_TOUCH_DOWN, 10, 150);
    er_touch(1, ER_TOUCH_MOVE, 10, 100);
    er_touch(1, ER_TOUCH_MOVE, 40, 150);
    er_touch(1, ER_TOUCH_UP, 40, 150);
    er_commit();
    assert(s_framebuffer[KEY_Q_PROBE] == PRESSED_COLOR && "Another finger must not lift the key");
    er_touch(0, ER_TOUCH_CANCEL, 10, 150);
    er_commit();
    assert(s_framebuffer[KEY_Q_PROBE] == key_color && "A cancelled touch must lift the key");

    /* Two fingers on two keys: each key is pressed until its own finger lifts. */
    er_touch(0, ER_TOUCH_DOWN, 10, 150);
    er_touch(1, ER_TOUCH_DOWN, 40, 150);
    er_commit();
    assert(s_framebuffer[KEY_Q_PROBE] == PRESSED_COLOR && "A second key down must not lift the first");
    assert(s_framebuffer[KEY_W_PROBE] == PRESSED_COLOR && "The second finger's key must draw pressed");
    er_touch(0, ER_TOUCH_UP, 10, 150);
    er_commit();
    assert(s_framebuffer[KEY_Q_PROBE] == key_color && "The first finger's key must lift with it");
    assert(s_framebuffer[KEY_W_PROBE] == PRESSED_COLOR && "The second finger's key must stay pressed");
    er_touch(1, ER_TOUCH_UP, 40, 150);
    er_commit();
    assert(s_framebuffer[KEY_W_PROBE] == key_color && "The second finger's key must lift with it");

    er_text_input_blur();
    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_pressed_key\n");
}

/** @brief A one-row layout of 80 px keys: "a", backspace, a key to layer 1 and done. Layer 1 is all "b". */
#define REPEAT_KEY_A_X 40
#define REPEAT_KEY_BACKSPACE_X 120
#define REPEAT_KEY_LAYER_X 200
#define REPEAT_KEY_DONE_X 280
#define REPEAT_KEY_Y 220
#define REPEAT_DELAY_MS 300U
#define REPEAT_INTERVAL_MS 100U

/** @brief Runs the engine for @p duration_ms in 10 ms frames. */
static void run_for(uint32_t duration_ms)
{
    for (uint32_t elapsed_ms = 0U; elapsed_ms < duration_ms; elapsed_ms += 10U)
    {
        er_commit();
        er_tick(10U);
    }
}

/** @brief ER_EVENT_CHANGE_TEXT callback that hands the focus to the input in user_data. */
static void change_focuses_other(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    er_text_input_focus((ERNode*)user_data);
}

/** @brief A held character or backspace key repeats after the delay, then at the interval. Other keys act once. */
static void test_keyboard_key_repeat(void)
{
    init_backend();
    er_reset();
    static const ERKeyboardKey k_first_keys[] = {
        {"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"<", NULL, ER_KEYBOARD_KEY_BACKSPACE, 0, 1, 0xFFU},
        {"2", NULL, ER_KEYBOARD_KEY_LAYER, 1, 1, 0xFFU},
        {"OK", NULL, ER_KEYBOARD_KEY_DONE, 0, 1, 0xFFU},
    };
    static const ERKeyboardKey k_second_keys[] = {
        {"b", "b", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"b", "b", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"b", "b", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"b", "b", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
    };
    static const ERKeyboardRow k_first_rows[] = {{k_first_keys, 4}};
    static const ERKeyboardRow k_second_rows[] = {{k_second_keys, 4}};
    static const ERKeyboardLayer k_layers[] = {{k_first_rows, 1}, {k_second_rows, 1}};
    static const ERKeyboardConfig k_config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_layers,
        .layer_count = 2,
        .grid_columns = 4,
        .row_height_px = 40,
        .key_repeat_delay_ms = REPEAT_DELAY_MS,
        .key_repeat_interval_ms = REPEAT_INTERVAL_MS,
    };
    er_keyboard_set_config(&k_config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_text_input_set_text(text_input, "0123456789");
    er_text_input_focus(text_input);
    er_commit();

    /* Backspace: once on the press, once at the delay, then once per interval. */
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_BACKSPACE_X, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "012345678") == 0 && "The press must delete once");
    run_for(REPEAT_DELAY_MS - 10U);
    assert(strcmp(er_input_text(text_input), "012345678") == 0 && "No repeat before the delay");
    run_for(10U);
    assert(strcmp(er_input_text(text_input), "01234567") == 0 && "The first repeat comes at the delay");
    run_for(3U * REPEAT_INTERVAL_MS);
    assert(strcmp(er_input_text(text_input), "01234") == 0 && "Then one delete per interval");
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_BACKSPACE_X, REPEAT_KEY_Y);
    run_for(1000U);
    assert(strcmp(er_input_text(text_input), "01234") == 0 && "A lifted key must stop repeating");

    /* A character key repeats too, until the finger leaves it. */
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_A_X, REPEAT_KEY_Y);
    run_for(REPEAT_DELAY_MS + REPEAT_INTERVAL_MS);
    assert(strcmp(er_input_text(text_input), "01234aaa") == 0 && "A held character key must repeat");
    er_touch(0, ER_TOUCH_MOVE, REPEAT_KEY_BACKSPACE_X, REPEAT_KEY_Y);
    run_for(1000U);
    assert(strcmp(er_input_text(text_input), "01234aaa") == 0 && "A key the finger left must stop repeating");
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_BACKSPACE_X, REPEAT_KEY_Y);

    /* A frame much longer than the interval types a few repeats, not one per interval missed. */
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_BACKSPACE_X, REPEAT_KEY_Y);
    er_tick(60000U);
    assert(strcmp(er_input_text(text_input), "012") == 0 && "A long frame must not delete a burst");
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_BACKSPACE_X, REPEAT_KEY_Y);

    /* A held layer key switches once, and the "b" it puts under the finger is not typed. */
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_LAYER_X, REPEAT_KEY_Y);
    run_for(1000U);
    assert(strcmp(er_input_text(text_input), "012") == 0 && "A held layer key must type nothing");
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_LAYER_X, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_A_X, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_A_X, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "012b") == 0 && "The layer key must have switched the layer");

    /* A held done key submits once. */
    er_keyboard_set_config(&k_config); /* back to the first layer */
    s_submit_count = 0;
    er_event_set(text_input, ER_EVENT_SUBMIT_EDITING, on_count_submit, NULL);
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_DONE_X, REPEAT_KEY_Y);
    run_for(1000U);
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_DONE_X, REPEAT_KEY_Y);
    assert(s_submit_count == 1 && "A held done key must submit once");
    assert(strcmp(er_input_text(text_input), "012b") == 0);

    /* A key whose change handler moves the focus does not repeat into the next input. */
    ERNode* next_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, change_focuses_other, next_input);
    er_touch(0, ER_TOUCH_DOWN, REPEAT_KEY_A_X, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "012ba") == 0 && next_input->is_focused);
    run_for(1000U);
    er_touch(0, ER_TOUCH_UP, REPEAT_KEY_A_X, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(next_input), "") == 0 && "A key must not repeat into a newly focused input");

    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_key_repeat\n");
}

/** @brief A one-row layout of 80 px keys: "a", a one-shot key to layer 1, a plain one, and backspace. Layer 1 is
 *         "B", a key back to layer 0, "B" and backspace. */
#define ONE_SHOT_KEY_CHAR_X 40
#define ONE_SHOT_KEY_ONCE_X 120
#define ONE_SHOT_KEY_PLAIN_X 200
#define ONE_SHOT_KEY_BACKSPACE_X 280
#define ONE_SHOT_KEY_Y 220

/** @brief Presses and lifts the key at @p x of the one-shot layout. */
static void tap_one_shot_key(int x)
{
    er_touch(0, ER_TOUCH_DOWN, x, ONE_SHOT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, x, ONE_SHOT_KEY_Y);
}

/** @brief A one-shot layer key switches for one character, then the keyboard returns to the layer it came from. */
static void test_keyboard_one_shot_layer(void)
{
    init_backend();
    er_reset();
    static const ERKeyboardKey k_first_keys[] = {
        {"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"once", NULL, ER_KEYBOARD_KEY_LAYER, 1, 1, 0xFFU, .one_shot = 1},
        {"lock", NULL, ER_KEYBOARD_KEY_LAYER, 1, 1, 0xFFU},
        {"<", NULL, ER_KEYBOARD_KEY_BACKSPACE, 0, 1, 0xFFU},
    };
    static const ERKeyboardKey k_second_keys[] = {
        {"B", "B", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"back", NULL, ER_KEYBOARD_KEY_LAYER, 0, 1, 0xFFU},
        {"B", "B", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"<", NULL, ER_KEYBOARD_KEY_BACKSPACE, 0, 1, 0xFFU},
    };
    static const ERKeyboardRow k_first_rows[] = {{k_first_keys, 4}};
    static const ERKeyboardRow k_second_rows[] = {{k_second_keys, 4}};
    static const ERKeyboardLayer k_layers[] = {{k_first_rows, 1}, {k_second_rows, 1}};
    static const ERKeyboardConfig k_config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_layers,
        .layer_count = 2,
        .grid_columns = 4,
        .row_height_px = 40,
        .key_repeat_delay_ms = REPEAT_DELAY_MS,
        .key_repeat_interval_ms = REPEAT_INTERVAL_MS,
    };
    er_keyboard_set_config(&k_config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();

    /* One character from layer 1, then layer 0 again. */
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    assert(strcmp(er_input_text(text_input), "Ba") == 0 && "A one-shot layer key must switch for one character");

    /* A plain layer key stays until another layer key. */
    tap_one_shot_key(ONE_SHOT_KEY_PLAIN_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    assert(strcmp(er_input_text(text_input), "BaBB") == 0 && "A plain layer key must stay on its layer");
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X); /* layer 1's key back to layer 0 */

    /* Only a character key ends it: a backspace leaves the layer showing. */
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X);
    tap_one_shot_key(ONE_SHOT_KEY_BACKSPACE_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    assert(strcmp(er_input_text(text_input), "BaBBa") == 0 && "A backspace must not end a one-shot layer");

    /* A layer key pressed in between drops the return. */
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X);
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X); /* back */
    tap_one_shot_key(ONE_SHOT_KEY_PLAIN_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    assert(strcmp(er_input_text(text_input), "BaBBaBB") == 0 && "Another layer key must drop the one-shot return");
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X);

    /* The character held does not repeat: the key under the finger is the first layer's now. */
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X);
    er_touch(0, ER_TOUCH_DOWN, ONE_SHOT_KEY_CHAR_X, ONE_SHOT_KEY_Y);
    run_for(1000U);
    er_touch(0, ER_TOUCH_UP, ONE_SHOT_KEY_CHAR_X, ONE_SHOT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "BaBBaBBB") == 0 && "The one-shot character must not repeat");

    /* A newly focused input starts over. */
    tap_one_shot_key(ONE_SHOT_KEY_ONCE_X);
    er_text_input_blur();
    er_text_input_focus(text_input);
    er_commit();
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    tap_one_shot_key(ONE_SHOT_KEY_CHAR_X);
    assert(strcmp(er_input_text(text_input), "BaBBaBBBaa") == 0 && "A focus change must forget the one-shot layer");

    /* The built-in layout's shift is one: shift, a, b types "Ab". Rows 1 and 2 hold "a" and shift … "b". */
    er_keyboard_set_config(&k_no_slide);
    er_text_input_set_text(text_input, "");
    er_commit();
    ERRect strip;
    assert(er_keyboard_get_frame(&strip));
    const int row_height = strip.height / 4;
    const int column_width = SCREEN_WIDTH / 20;
    const int letter_a_x = 2 * column_width;
    const int shift_x = column_width;
    const int letter_b_x = 12 * column_width;
    const int row_1_y = strip.y + row_height + row_height / 2;
    const int row_2_y = strip.y + 2 * row_height + row_height / 2;
    er_touch(0, ER_TOUCH_DOWN, shift_x, row_2_y);
    er_touch(0, ER_TOUCH_UP, shift_x, row_2_y);
    er_touch(0, ER_TOUCH_DOWN, letter_a_x, row_1_y);
    er_touch(0, ER_TOUCH_UP, letter_a_x, row_1_y);
    er_touch(0, ER_TOUCH_DOWN, letter_b_x, row_2_y);
    er_touch(0, ER_TOUCH_UP, letter_b_x, row_2_y);
    assert(strcmp(er_input_text(text_input), "Ab") == 0 && "The built-in shift must be upper case for one letter");

    printf("PASS: test_keyboard_one_shot_layer\n");
}
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Test entry point.
 *
 * @return 0 on success.
 */
/** @brief ER_EVENT_BLUR callback that blurs again, as a Keyboard.dismiss() in an onBlur does. */
static void blur_again(ERNode* node, const EREventData* data, void* user_data)
{
    (void)data;
    int* calls = (int*)user_data;
    (*calls)++;
    assert(*calls < 3 && "A blur from inside a blur handler must not blur the input again");
    assert(!node->is_focused && "The input has lost the focus by the time its blur handler runs");
    er_text_input_blur();
}

/** @brief ER_EVENT_BLUR callback that hands the focus to the input in user_data. */
static void blur_focuses_other(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    (void)data;
    er_text_input_focus((ERNode*)user_data);
}

/**
 * @brief A blur handler may blur again, which does nothing, or move the focus, which stands.
 */
static void test_text_input_blur_reentrant(void)
{
    init_backend();
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* first = append_text_input(root);
    ERNode* second = append_text_input(root);
    ERNode* third = append_text_input(root);

    /* A handler that blurs again runs once. */
    int blur_calls = 0;
    er_event_set(first, ER_EVENT_BLUR, blur_again, &blur_calls);
    er_text_input_focus(first);
    er_text_input_blur();
    assert(blur_calls == 1 && "Blurring from a blur handler must run the handler once");
    assert(!first->is_focused);

    /* The same, when the blur comes from another input taking the focus. */
    blur_calls = 0;
    er_text_input_focus(first);
    er_text_input_focus(second);
    assert(blur_calls == 1 && second->is_focused && !first->is_focused);
    er_text_input_blur();

    /* A focus the handler gives another input stands after a plain blur. */
    er_event_set(first, ER_EVENT_BLUR, blur_focuses_other, third);
    er_text_input_focus(first);
    er_text_input_blur();
    assert(third->is_focused && !first->is_focused && "A focus set by a blur handler must stand");
    er_text_input_blur();

    /* It stands too when the blur came from a focus on another input. */
    er_text_input_focus(first);
    er_text_input_focus(second);
    assert(third->is_focused && !second->is_focused && !first->is_focused && "One input is focused at a time");
    er_text_input_blur();
    assert(!third->is_focused);

    printf("PASS: test_text_input_blur_reentrant\n");
}

/** @brief Types @p character into the focused input. */
static void type_character(const char* character)
{
    er_key(0, character);
}

/** @brief Presses @p keycode @p count times. */
static void press_key(uint32_t keycode, int count)
{
    for (int press = 0; press < count; press++)
        er_key(keycode, NULL);
}

/** @brief A screen-sized root with one TextInput at its top left, focused. */
static ERNode* focused_text_input(void)
{
    init_backend();
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();
    return text_input;
}

/** @brief Typing, backspace and delete act at the cursor, which the left, right, home and end keys move. */
static void test_text_input_cursor(void)
{
    ERNode* text_input = focused_text_input();
    s_change_count = 0;
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_change_text, NULL);

    type_character("a");
    type_character("b");
    type_character("c");
    press_key(ER_KEY_LEFT, 1);
    type_character("X");
    assert(strcmp(er_input_text(text_input), "abXc") == 0 && "A character must go in at the cursor");
    press_key(ER_KEY_HOME, 1);
    type_character("1");
    press_key(ER_KEY_END, 1);
    type_character("2");
    assert(strcmp(er_input_text(text_input), "1abXc2") == 0 && "Home and end must reach the ends of the text");
    assert(s_change_count == 6);

    /* The ends of the text. */
    press_key(ER_KEY_RIGHT, 3);
    press_key(ER_KEY_DELETE, 1);
    assert(strcmp(er_input_text(text_input), "1abXc2") == 0 && "Delete at the end must remove nothing");
    press_key(ER_KEY_LEFT, 20);
    press_key(ER_KEY_BACKSPACE, 1);
    assert(strcmp(er_input_text(text_input), "1abXc2") == 0 && "Backspace at the start must remove nothing");
    assert(s_change_count == 6 && "A key that changes nothing must not fire a change");
    press_key(ER_KEY_DELETE, 1);
    assert(strcmp(er_input_text(text_input), "abXc2") == 0 && "Delete must remove the character after the cursor");
    press_key(ER_KEY_RIGHT, 3);
    press_key(ER_KEY_BACKSPACE, 1);
    assert(strcmp(er_input_text(text_input), "abc2") == 0 && "Backspace must remove the character before the cursor");
    type_character("Y");
    assert(strcmp(er_input_text(text_input), "abYc2") == 0 && "The cursor must stay where the character was removed");
    assert(s_change_count == 9);

    /* A blur and a focus put the cursor back at the end. */
    er_text_input_blur();
    er_text_input_focus(text_input);
    type_character("!");
    assert(strcmp(er_input_text(text_input), "abYc2!") == 0 && "A focused input must start with its cursor at the end");

    /* A full input takes no more, wherever the cursor is. */
    char full[ER_TEXT_MAX];
    memset(full, 'x', sizeof(full) - 1U);
    full[sizeof(full) - 1U] = '\0';
    er_text_input_set_text(text_input, full);
    press_key(ER_KEY_HOME, 1);
    type_character("\xE2\x82\xAC");
    assert(strcmp(er_input_text(text_input), full) == 0 && "A character that does not fit must not go in");

    printf("PASS: test_text_input_cursor\n");
}

/** @brief The cursor moves, and backspace and delete remove, by whole UTF-8 characters. */
static void test_text_input_cursor_multibyte(void)
{
    ERNode* text_input = focused_text_input();

    /* One, two, three and four byte characters: a, e acute, the euro sign, an emoji, then b. */
    er_text_input_set_text(text_input,
                           "a\xC3\xA9\xE2\x82\xAC\xF0\x9F\x98\x80"
                           "b");
    press_key(ER_KEY_LEFT, 2);
    press_key(ER_KEY_BACKSPACE, 1);
    assert(strcmp(er_input_text(text_input),
                  "a\xC3\xA9\xF0\x9F\x98\x80"
                  "b")
               == 0
           && "Backspace must remove a whole character");
    press_key(ER_KEY_LEFT, 1);
    press_key(ER_KEY_DELETE, 1);
    assert(strcmp(er_input_text(text_input),
                  "a\xF0\x9F\x98\x80"
                  "b")
               == 0
           && "Delete must remove a whole character");
    press_key(ER_KEY_RIGHT, 1);
    type_character("\xC3\xB1");
    assert(strcmp(er_input_text(text_input),
                  "a\xF0\x9F\x98\x80\xC3\xB1"
                  "b")
               == 0
           && "Right must step over a whole character");

    /* New text of the same shape leaves the cursor where it was. */
    er_text_input_set_text(text_input,
                           "A\xF0\x9F\x98\x80\xC3\x91"
                           "B");
    type_character("!");
    assert(strcmp(er_input_text(text_input), "A\xF0\x9F\x98\x80\xC3\x91!B") == 0 && "New text must keep the cursor");

    /* Shorter text pulls it back to the end. */
    er_text_input_set_text(text_input, "xy");
    type_character("z");
    assert(strcmp(er_input_text(text_input), "xyz") == 0 && "A cursor past the new text must go to its end");

    /* New text never leaves it inside a character. */
    press_key(ER_KEY_HOME, 1);
    press_key(ER_KEY_RIGHT, 1);
    er_text_input_set_text(text_input, "\xE2\x82\xAC\xE2\x82\xAC");
    type_character("q");
    assert(strcmp(er_input_text(text_input), "q\xE2\x82\xAC\xE2\x82\xAC") == 0
           && "The cursor must sit on a whole character");

    /* A cursor at the end follows text that grows. */
    press_key(ER_KEY_END, 1);
    er_text_input_set_text(text_input, "longer text");
    type_character("!");
    assert(strcmp(er_input_text(text_input), "longer text!") == 0 && "A cursor at the end must stay at the end");

    printf("PASS: test_text_input_cursor_multibyte\n");
}

/** @brief Typing stops at the input's limit, counted in characters. Text set from code may be longer. */
static void test_text_input_max_length(void)
{
    ERNode* text_input = focused_text_input();
    ERProps props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    props.max_length = 3;
    er_node_set_props(text_input, &props);

    /* One, two and three byte characters fill it; a fourth character is refused. */
    type_character("a");
    type_character("\xC3\xA9");
    type_character("\xE2\x82\xAC");
    type_character("b");
    assert(strcmp(er_input_text(text_input), "a\xC3\xA9\xE2\x82\xAC") == 0 && "The limit must count characters");

    /* Room made by a backspace takes a four byte character. */
    press_key(ER_KEY_BACKSPACE, 1);
    type_character("\xF0\x9F\x98\x80");
    assert(strcmp(er_input_text(text_input), "a\xC3\xA9\xF0\x9F\x98\x80") == 0
           && "A freed place must take a character");

    /* A full input refuses a character in the middle too. */
    press_key(ER_KEY_HOME, 1);
    type_character("b");
    assert(strcmp(er_input_text(text_input), "a\xC3\xA9\xF0\x9F\x98\x80") == 0 && "A full input must refuse typing");

    /* Several characters at once go in whole or not at all. */
    press_key(ER_KEY_DELETE, 2);
    type_character("xyz");
    assert(strcmp(er_input_text(text_input), "\xF0\x9F\x98\x80") == 0 && "Text past the limit must not go in");
    type_character("xy");
    assert(strcmp(er_input_text(text_input), "xy\xF0\x9F\x98\x80") == 0 && "Text up to the limit must go in");

    /* Text set from code is kept past the limit: it can be cut down, not added to. */
    er_text_input_set_text(text_input, "longer");
    press_key(ER_KEY_END, 1);
    type_character("!");
    assert(strcmp(er_input_text(text_input), "longer") == 0 && "Text over the limit must refuse typing");
    press_key(ER_KEY_BACKSPACE, 4);
    type_character("!");
    assert(strcmp(er_input_text(text_input), "lo!") == 0 && "Text cut under the limit must take typing");

    /* No limit again. */
    props.max_length = 0;
    er_node_set_props(text_input, &props);
    type_character("?");
    assert(strcmp(er_input_text(text_input), "lo!?") == 0 && "A 0 limit must be no limit");

    printf("PASS: test_text_input_max_length\n");
}

/** @brief The props a controlled input's handler gives it back, and what it does with an edit. */
static ERProps s_controlled_props;
static enum
{
    CONTROLLED_ACCEPT,
    CONTROLLED_REFUSE,
    CONTROLLED_REPLACE,
    CONTROLLED_SAME,
} s_controlled_answer;

/** @brief ER_EVENT_CHANGE_TEXT callback for test_text_input_controlled: answers as s_controlled_answer says. */
static void on_controlled_change(ERNode* node, const EREventData* data, void* user_data)
{
    /* The input the answer is given to: this one, or the one user_data names. */
    ERNode* target = user_data ? (ERNode*)user_data : node;
    static char accepted[ER_TEXT_MAX + 1];
    if (s_controlled_answer == CONTROLLED_REFUSE)
        return;
    const char* answer = data->changed_text;
    if (s_controlled_answer == CONTROLLED_REPLACE)
        answer = "UP";
    else if (s_controlled_answer == CONTROLLED_SAME)
        answer = "ab";
    strncpy(accepted, answer, ER_TEXT_MAX);
    accepted[ER_TEXT_MAX] = '\0';
    s_controlled_props.text = accepted;
    er_node_set_props(target, &s_controlled_props);
}

/**
 * @brief Props with a text own a TextInput's text: an edit stays only when the handler gives the input its
 *        text again, and a starting text is applied once.
 */
static void test_text_input_controlled(void)
{
    ERNode* text_input = focused_text_input();
    s_controlled_props = props_auto();
    s_controlled_props.width = 200;
    s_controlled_props.height = 36;
    s_controlled_props.editable = 1;
    s_controlled_props.text = "ab";
    er_node_set_props(text_input, &s_controlled_props);
    assert(strcmp(er_input_text(text_input), "ab") == 0 && "Props with a text must set it");

    /* With no handler nothing takes the edit up. */
    press_key(ER_KEY_END, 1);
    type_character("c");
    assert(strcmp(er_input_text(text_input), "ab") == 0 && "An edit no handler takes up must be undone");

    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_controlled_change, NULL);
    s_controlled_answer = CONTROLLED_ACCEPT;
    type_character("c");
    assert(strcmp(er_input_text(text_input), "abc") == 0 && "An edit the handler sets must stay");

    /* A refused character and a refused backspace leave the text and the cursor where they were. */
    s_controlled_answer = CONTROLLED_REFUSE;
    press_key(ER_KEY_LEFT, 1);
    type_character("x");
    assert(strcmp(er_input_text(text_input), "abc") == 0 && "A refused character must be undone");
    press_key(ER_KEY_BACKSPACE, 1);
    assert(strcmp(er_input_text(text_input), "abc") == 0 && "A refused backspace must be undone");
    s_controlled_answer = CONTROLLED_ACCEPT;
    type_character("-");
    assert(strcmp(er_input_text(text_input), "ab-c") == 0 && "The cursor must stay where a refused edit left it");

    /* The handler may set another text than the one typed. */
    s_controlled_answer = CONTROLLED_REPLACE;
    type_character("x");
    assert(strcmp(er_input_text(text_input), "UP") == 0 && "The text the handler sets must win");

    /* An empty text clears the input. */
    s_controlled_props.text = "";
    er_node_set_props(text_input, &s_controlled_props);
    assert(er_input_text(text_input)[0] == '\0' && "An empty text must clear the input");

    /* Props with no text leave the input what is typed. */
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, NULL, NULL);
    s_controlled_props.text = NULL;
    er_node_set_props(text_input, &s_controlled_props);
    type_character("k");
    er_node_set_props(text_input, &s_controlled_props);
    assert(strcmp(er_input_text(text_input), "k") == 0 && "An input with no text in its props must keep typing");

    /* A starting text is set by the first props that carry a text, and by no later ones. */
    text_input = focused_text_input();
    s_controlled_props.text = "start";
    s_controlled_props.text_is_default = 1;
    er_node_set_props(text_input, &s_controlled_props);
    assert(strcmp(er_input_text(text_input), "start") == 0 && "A starting text must be set");
    type_character("!");
    s_controlled_props.text = "again";
    er_node_set_props(text_input, &s_controlled_props);
    assert(strcmp(er_input_text(text_input), "start!") == 0 && "A starting text must not be put back");

    /* Nor does it replace a text the props owned before. */
    s_controlled_props.text = "owned";
    s_controlled_props.text_is_default = 0;
    er_node_set_props(text_input, &s_controlled_props);
    s_controlled_props.text = "start";
    s_controlled_props.text_is_default = 1;
    er_node_set_props(text_input, &s_controlled_props);
    type_character("?");
    assert(strcmp(er_input_text(text_input), "owned?") == 0 && "A starting text must not replace an owned one");

    /* Nor what was typed into an input whose props had no text yet. */
    text_input = focused_text_input();
    type_character("t");
    er_node_set_props(text_input, &s_controlled_props);
    assert(strcmp(er_input_text(text_input), "t") == 0 && "A starting text must not replace typed text");

    /* A handler that gives another input its text has not taken up this one's edit. */
    ERNode* other = append_text_input(er_get_root_node());
    s_controlled_props.text = "ab";
    s_controlled_props.text_is_default = 0;
    er_node_set_props(text_input, &s_controlled_props);
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_controlled_change, other);
    s_controlled_answer = CONTROLLED_ACCEPT;
    press_key(ER_KEY_END, 1);
    type_character("c");
    assert(strcmp(er_input_text(other), "abc") == 0 && "The handler must set the other input");
    assert(strcmp(er_input_text(text_input), "ab") == 0 && "Text set on another input must not keep this edit");

    /* A handler that gives the input the text it had refuses the edit too, and the cursor stays put. */
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_controlled_change, NULL);
    press_key(ER_KEY_HOME, 1);
    press_key(ER_KEY_RIGHT, 1);
    s_controlled_answer = CONTROLLED_SAME;
    type_character("x");
    assert(strcmp(er_input_text(text_input), "ab") == 0 && "The same value must undo the edit");
    s_controlled_answer = CONTROLLED_ACCEPT;
    type_character("y");
    assert(strcmp(er_input_text(text_input), "ayb") == 0 && "A refused edit must leave the cursor where it was");

    printf("PASS: test_text_input_controlled\n");
}

/** @brief Taps @p x on the input's row. */
static void tap_input(int x)
{
    er_touch(0, ER_TOUCH_DOWN, x, 18);
    er_touch(0, ER_TOUCH_UP, x, 18);
}

/** @brief A tap in the text moves the cursor to the nearest character boundary. */
static void test_text_input_tap_moves_cursor(void)
{
    ERNode* text_input = focused_text_input();

    /* A secure input with no padding: its dots are 10 px apart at the default 16 px font. */
    ERProps props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    props.secure_text_entry = 1;
    er_node_set_props(text_input, &props);
    er_text_input_set_text(text_input, "abcdef");
    er_commit();

    tap_input(30 + 4);
    assert(text_input->is_focused);
    type_character("1");
    assert(strcmp(er_input_text(text_input), "abc1def") == 0 && "A tap must pick the boundary on its left when nearer");
    tap_input(50 + 6);
    type_character("2");
    assert(strcmp(er_input_text(text_input), "abc1de2f") == 0
           && "A tap must pick the boundary on its right when nearer");
    tap_input(1);
    type_character("3");
    assert(strcmp(er_input_text(text_input), "3abc1de2f") == 0 && "A tap before the text must go to its start");
    tap_input(190);
    type_character("4");
    assert(strcmp(er_input_text(text_input), "3abc1de2f4") == 0 && "A tap past the text must go to its end");

    /* Drawn text, with multi-byte characters: the cursor lands between whole characters. */
    props.secure_text_entry = 0;
    er_node_set_props(text_input, &props);
    er_text_input_set_text(text_input, "\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9");
    er_commit();
    tap_input(1);
    type_character("<");
    tap_input(190);
    type_character(">");
    assert(strcmp(er_input_text(text_input), "<\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9\xC3\xA9>")
           == 0);
    er_text_input_set_text(text_input, "mmmmmmmm");
    er_commit();
    tap_input(3);
    press_key(ER_KEY_RIGHT, 1);
    type_character("|");
    assert(strcmp(er_input_text(text_input), "m|mmmmmmm") == 0
           && "A tap in the first character's left half is the start");

    printf("PASS: test_text_input_tap_moves_cursor\n");
}

/** @brief Taps a point on the screen. */
static void tap_at(int x, int y)
{
    er_touch(0, ER_TOUCH_DOWN, x, y);
    er_touch(0, ER_TOUCH_UP, x, y);
}

/** @brief The multiline test's input, and the rows of the framebuffer it is compared over. */
#define MULTILINE_WIDTH 100
#define MULTILINE_SAVED_ROWS 40
/** @brief The columns compared: the text's, short of the scroll bar on the right edge. */
#define MULTILINE_TEXT_WIDTH 90
/** @brief A column the scroll bar covers, and its color. */
#define MULTILINE_BAR_X 97
#define MULTILINE_BAR_COLOR 0xFF9AA4B0U
static uint32_t s_saved_input[MULTILINE_WIDTH * MULTILINE_SAVED_ROWS];

/** @brief Copies the multiline input's pixels out of the framebuffer. */
static void read_input_pixels(uint32_t* pixels)
{
    for (int row = 0; row < MULTILINE_SAVED_ROWS; row++)
        memcpy(&pixels[row * MULTILINE_WIDTH],
               &s_framebuffer[row * SCREEN_WIDTH],
               MULTILINE_TEXT_WIDTH * sizeof(uint32_t));
}

/** @brief A multiline input wraps, takes line breaks from the return key, grows with its lines and scrolls to its
 *         cursor. */
static void test_text_input_multiline(void)
{
    ERNode* text_input = focused_text_input();
    int submit_count = 0;
    s_change_count = 0;
    er_event_set(text_input, ER_EVENT_CHANGE_TEXT, on_change_text, NULL);
    er_event_set(text_input, ER_EVENT_SUBMIT_EDITING, count_event, &submit_count);
    int press_count = 0;
    er_event_set(text_input, ER_EVENT_PRESS, count_event, &press_count);
    ERProps props = props_auto();
    props.width = MULTILINE_WIDTH;
    props.editable = 1;
    props.multiline = 1;
    props.background_color = 0xFFFFFFFFU;
    props.color = 0xFF000000U;
    er_node_set_props(text_input, &props);
    er_commit();
    const int one_line_height = text_input->computed.height;
    assert(one_line_height > 6 && "An empty multiline input must be one line tall");

    /* More lines than the renderer draws at once all count. */
    {
        char many_lines[2 * 70 + 1];
        for (int line = 0; line < 70; line++)
        {
            many_lines[2 * line] = 'a';
            many_lines[2 * line + 1] = '\n';
        }
        many_lines[2 * 70] = '\0';
        er_text_input_set_text(text_input, many_lines);
        er_commit();
        const int many_lines_height = text_input->computed.height;
        er_text_input_set_text(text_input, "a\na");
        er_commit();
        const int line_step = text_input->computed.height - one_line_height;
        assert(many_lines_height == one_line_height + 70 * line_step && "Every line of a long text must count");

        /* A tap past the end of a line that is not the last puts the cursor at that line's end. */
        er_text_input_set_text(text_input, "abc\ndef");
        er_commit();
        tap_at(MULTILINE_WIDTH - 2, 5);
        type_character("X");
        assert(strcmp(er_input_text(text_input), "abcX\ndef") == 0 && "The cursor must measure inside its own line");
        er_text_input_set_text(text_input, "");
        er_commit();
        s_change_count = 0;
    }

    /* The return key adds a line break, and the input grows by a line. */
    type_character("a");
    press_key(ER_KEY_RETURN, 1);
    er_commit();
    const int line_height = text_input->computed.height - one_line_height;
    assert(line_height > 0 && "A line break must grow the input by a line");
    type_character("b");
    er_commit();
    assert(strcmp(er_input_text(text_input), "a\nb") == 0 && "The return key must add a line break");
    assert(text_input->computed.height == one_line_height + line_height);
    assert(submit_count == 0 && text_input->is_focused && "A line break must not submit or blur");
    assert(s_change_count == 3 && "A line break is a change");

    /* A tap picks its line, then the boundary nearest it on that line. */
    tap_at(MULTILINE_WIDTH - 10, 5);
    type_character("1");
    assert(strcmp(er_input_text(text_input), "a1\nb") == 0 && "A tap past a line's text must go to that line's end");
    tap_at(1, 5 + line_height);
    type_character("2");
    assert(strcmp(er_input_text(text_input), "a1\n2b") == 0 && "A tap on the second line must go to that line");
    tap_at(MULTILINE_WIDTH - 10, 5 + line_height);
    type_character("3");
    assert(strcmp(er_input_text(text_input), "a1\n2b3") == 0 && "A tap past the last line's text must go to its end");

    /* Backspace removes the break like any character, and the input shrinks. */
    press_key(ER_KEY_BACKSPACE, 1);
    press_key(ER_KEY_LEFT, 2);
    press_key(ER_KEY_BACKSPACE, 1);
    er_commit();
    assert(strcmp(er_input_text(text_input), "a12b") == 0 && "Backspace must remove a line break");
    assert(text_input->computed.height == one_line_height && "Removing the break must shrink the input");

    /* Text wider than the input wraps at a word, and a tap on a wrapped line lands in it. */
    er_text_input_set_text(text_input, "mmmm mmmm mmmm mmmm");
    er_commit();
    const int wrapped_lines = (text_input->computed.height - one_line_height) / line_height + 1;
    assert(wrapped_lines >= 2 && "Text wider than the input must wrap");
    tap_at(1, 5 + (wrapped_lines - 1) * line_height);
    type_character("X");
    const char* typed = strchr(er_input_text(text_input), 'X');
    assert(typed && typed > er_input_text(text_input) && typed[-1] == ' ' && typed[1] == 'm'
           && "A tap at the start of a wrapped line must go before its first word");

    /* An input one line tall shows the line its cursor is on. */
    props.height = (int16_t)one_line_height;
    er_node_set_props(text_input, &props);
    er_text_input_set_text(text_input, "c");
    press_key(ER_KEY_END, 1);
    er_commit();
    read_input_pixels(s_saved_input);
    static uint32_t now[MULTILINE_WIDTH * MULTILINE_SAVED_ROWS];
    er_text_input_set_text(text_input, "a\nb\nc");
    press_key(ER_KEY_END, 1);
    er_commit();
    read_input_pixels(now);
    assert(memcmp(now, s_saved_input, sizeof(now)) == 0 && "The input must scroll to the cursor's line");
    press_key(ER_KEY_HOME, 1);
    er_commit();
    read_input_pixels(now);
    assert(memcmp(now, s_saved_input, sizeof(now)) != 0 && "The input must scroll back with the cursor");

    /* A bar on the right edge shows where the line in sight is: at the top here. */
    assert(s_framebuffer[5 * SCREEN_WIDTH + MULTILINE_BAR_X] == MULTILINE_BAR_COLOR
           && "An input with more lines than it shows must draw its scroll bar");

    /* A finger dragged up a line scrolls to the next line, and a tap then lands on it. */
    const int drag_from = one_line_height - 3;
    er_touch(0, ER_TOUCH_DOWN, 50, drag_from);
    er_touch(0, ER_TOUCH_MOVE, 50, drag_from - 2);
    er_touch(0, ER_TOUCH_MOVE, 50, drag_from - line_height);
    er_touch(0, ER_TOUCH_UP, 50, drag_from - line_height);
    er_commit();
    tap_at(1, 5);
    type_character("X");
    assert(strcmp(er_input_text(text_input), "a\nXb\nc") == 0 && "A drag must scroll the input by the finger's travel");
    press_key(ER_KEY_BACKSPACE, 1);

    /* A drag that ends on the input scrolls it and is not a press. */
    press_count = 0;
    er_touch(0, ER_TOUCH_DOWN, 50, drag_from);
    er_touch(0, ER_TOUCH_MOVE, 50, drag_from - 8);
    er_touch(0, ER_TOUCH_UP, 50, drag_from - 8);
    er_commit();
    assert(press_count == 0 && "A drag that scrolls the input must not press it");
    tap_at(50, 5);
    assert(press_count == 1 && "A tap must still press the input");

    /* At the end of the text the bar is at the bottom. */
    press_key(ER_KEY_END, 1);
    er_commit();
    assert(s_framebuffer[5 * SCREEN_WIDTH + MULTILINE_BAR_X] != MULTILINE_BAR_COLOR
           && "The scroll bar must move down with the text");
    assert(s_framebuffer[(one_line_height - 5) * SCREEN_WIDTH + MULTILINE_BAR_X] == MULTILINE_BAR_COLOR);
    er_text_input_blur();
    er_text_input_set_text(text_input, "c\nb\na");
    er_commit();
    read_input_pixels(now);
    er_text_input_set_text(text_input, "c");
    er_commit();
    static uint32_t first_line[MULTILINE_WIDTH * MULTILINE_SAVED_ROWS];
    read_input_pixels(first_line);
    assert(memcmp(now, first_line, sizeof(now)) == 0 && "An input without the focus must show its first line");

    /* The return key can submit instead, keeping the focus or giving it up. */
    er_text_input_focus(text_input);
    props.submit_behavior = ER_SUBMIT_BEHAVIOR_SUBMIT;
    er_node_set_props(text_input, &props);
    press_key(ER_KEY_RETURN, 1);
    assert(submit_count == 1 && text_input->is_focused && strcmp(er_input_text(text_input), "c") == 0
           && "A submit behavior must submit, keep the focus and add no line");
    props.submit_behavior = ER_SUBMIT_BEHAVIOR_BLUR_AND_SUBMIT;
    er_node_set_props(text_input, &props);
    press_key(ER_KEY_RETURN, 1);
    assert(submit_count == 2 && !text_input->is_focused && "A blur-and-submit behavior must submit, then blur");

    /* A single-line input takes no line break from the return key. */
    props.multiline = 0;
    props.submit_behavior = ER_SUBMIT_BEHAVIOR_NEWLINE;
    er_node_set_props(text_input, &props);
    er_text_input_focus(text_input);
    press_key(ER_KEY_RETURN, 1);
    assert(submit_count == 3 && strcmp(er_input_text(text_input), "c") == 0
           && "A single-line input must submit where it is asked for a line break");

    /* Nor does a secure one, which stays on one line. */
    props.multiline = 1;
    props.secure_text_entry = 1;
    props.submit_behavior = ER_SUBMIT_BEHAVIOR_DEFAULT;
    er_node_set_props(text_input, &props);
    er_text_input_focus(text_input);
    press_key(ER_KEY_RETURN, 1);
    assert(submit_count == 4 && strcmp(er_input_text(text_input), "c") == 0 && "A secure input must stay on one line");

    er_text_input_blur();
    printf("PASS: test_text_input_multiline\n");
}

#if ERUI_TRANSFORMS_FULL
/** @brief A tap on an input inside a scaled parent lands on the character under the finger. */
static void test_text_input_tap_in_scaled_parent(void)
{
    init_backend();
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);

    /* Twice the size about its top left corner: the input's dots are 20 px apart on screen. The parent is small
       enough to be drawn scaled in a build with a small transform buffer. */
    ERNode* scaled = er_node_create(ER_NODE_VIEW);
    props = props_auto();
    props.width = 100;
    props.height = 40;
    props.background_color = 0xFF101010U;
    props.transform_scale_x = 2.0f;
    props.transform_scale_y = 2.0f;
    props.transform_origin_x = 0.0f;
    props.transform_origin_y = 0.0f;
    er_node_set_props(scaled, &props);
    er_tree_append_child(root, scaled);
    ERNode* text_input = er_node_create(ER_NODE_TEXT_INPUT);
    props = props_auto();
    props.width = 100;
    props.height = 36;
    props.editable = 1;
    props.secure_text_entry = 1;
    er_node_set_props(text_input, &props);
    er_tree_append_child(scaled, text_input);
    er_text_input_set_text(text_input, "abcdef");
    er_commit();

    tap_input(2 * (30 + 4));
    assert(text_input->is_focused && "The tap must reach the input");
    type_character("1");
    assert(strcmp(er_input_text(text_input), "abc1def") == 0 && "A tap must go through the parent's scale");

    printf("PASS: test_text_input_tap_in_scaled_parent\n");
}
#endif

#if ERUI_ONSCREEN_KEYBOARD
/** @brief The on-screen keyboard's cursor keys move the cursor, and repeat while held. */
static void test_keyboard_cursor_keys(void)
{
    static const ERKeyboardKey k_keys[] = {
        {"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"<", NULL, ER_KEYBOARD_KEY_BACKSPACE, 0, 1, 0xFFU},
        {"<-", NULL, ER_KEYBOARD_KEY_CURSOR_LEFT, 0, 1, 0xFFU},
        {"->", NULL, ER_KEYBOARD_KEY_CURSOR_RIGHT, 0, 1, 0xFFU},
    };
    static const ERKeyboardRow k_rows[] = {{k_keys, 4}};
    static const ERKeyboardLayer k_layers[] = {{k_rows, 1}};
    static const ERKeyboardConfig k_config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_layers,
        .layer_count = 1,
        .grid_columns = 4,
        .row_height_px = 40,
        .key_repeat_delay_ms = REPEAT_DELAY_MS,
        .key_repeat_interval_ms = REPEAT_INTERVAL_MS,
    };
    ERNode* text_input = focused_text_input();
    er_keyboard_set_config(&k_config);
    er_text_input_set_text(text_input, "0123456789");
    er_commit();

    /* Four 80 px keys: "a", backspace, left and right. */
    const int key_a_x = 40;
    const int key_backspace_x = 120;
    const int key_left_x = 200;
    const int key_right_x = 280;

    er_touch(0, ER_TOUCH_DOWN, key_left_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, key_left_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_DOWN, key_a_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, key_a_x, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "012345678a9") == 0 && "The left key must move the cursor");
    assert(text_input->is_focused && "A cursor key must leave the input focused");

    /* Held: once on the press, once at the delay, then once per interval. */
    er_touch(0, ER_TOUCH_DOWN, key_left_x, REPEAT_KEY_Y);
    run_for(REPEAT_DELAY_MS + 2U * REPEAT_INTERVAL_MS);
    er_touch(0, ER_TOUCH_UP, key_left_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_DOWN, key_backspace_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, key_backspace_x, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "01234678a9") == 0 && "A held cursor key must repeat");

    er_touch(0, ER_TOUCH_DOWN, key_right_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, key_right_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_DOWN, key_a_x, REPEAT_KEY_Y);
    er_touch(0, ER_TOUCH_UP, key_a_x, REPEAT_KEY_Y);
    assert(strcmp(er_input_text(text_input), "012346a78a9") == 0 && "The right key must move the cursor");

    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_cursor_keys\n");
}
#endif

/** @brief What on_keyboard_shown was told, in order: 's' for shown, 'h' for hidden. */
static char s_keyboard_calls[16];

/** @brief Keyboard listener for test_keyboard_listener. */
static void on_keyboard_shown(bool shown, void* user_data)
{
    (void)user_data;
    const size_t length = strlen(s_keyboard_calls);
    assert(length + 1 < sizeof(s_keyboard_calls));
    s_keyboard_calls[length] = shown ? 's' : 'h';
    ERRect frame;
    assert(er_keyboard_get_frame(&frame) == shown && "The frame must be there exactly while the keyboard shows");
}

/**
 * @brief The keyboard listener is told once when the keyboard shows and once when it hides.
 *
 * Without the on-screen keyboard there is nothing to show, so the listener is never told.
 */
static void test_keyboard_listener(void)
{
    init_backend();
    er_reset();

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* first = append_text_input(root);
    ERNode* second = append_text_input(root);
    er_commit();

    s_keyboard_calls[0] = '\0';
    er_keyboard_set_listener(on_keyboard_shown, NULL);
    ERRect frame;
    assert(!er_keyboard_get_frame(&frame) && "No frame while the keyboard is hidden");

    er_text_input_blur(); /* nothing focused: nothing to tell */
    er_text_input_focus(first);
    er_text_input_focus(second); /* the keyboard stays up */
    er_text_input_blur();
    er_text_input_blur();

    /* A blur handler that blurs again while the focus moves on leaves the keyboard up, with no call. */
    int blur_calls = 0;
    er_event_set(first, ER_EVENT_BLUR, blur_again, &blur_calls);
    er_text_input_focus(first);
    er_text_input_focus(second);
    er_text_input_blur();
    er_event_set(first, ER_EVENT_BLUR, NULL, NULL);

    /* Destroying the focused input hides the keyboard too. */
    er_text_input_focus(first);
    er_tree_remove_child(root, first);
    er_node_destroy(first);

    /* A reset hides it without a call. */
    er_text_input_focus(second);
    er_reset();
    er_keyboard_set_listener(NULL, NULL);

#if ERUI_ONSCREEN_KEYBOARD
    assert(strcmp(s_keyboard_calls, "shshshs") == 0 && "One call per show and per hide");
#else
    assert(s_keyboard_calls[0] == '\0' && "No keyboard, no calls");
#endif

    printf("PASS: test_keyboard_listener\n");
}

#if ERUI_ONSCREEN_KEYBOARD
#define LAYOUT_ROW_HEIGHT 24
#define LAYOUT_PANEL_COLOR 0xFF334455U
#define LAYOUT_BACKDROP_COLOR 0xFF000000U

/** @brief Sets a TextInput's keyboard type, keeping the props append_text_input() gave it. */
static void set_keyboard_type(ERNode* text_input, uint8_t keyboard_type)
{
    ERProps props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    props.keyboard_type = keyboard_type;
    er_node_set_props(text_input, &props);
}

/** @brief Taps the on-screen keyboard. */
static void tap_key(int x, int y)
{
    er_touch(0, ER_TOUCH_DOWN, x, y);
    er_touch(0, ER_TOUCH_UP, x, y);
}

/** @brief Commits, then checks the keyboard strip is @p row_count rows tall, with the scene showing above it. */
static void commit_shows_rows(int row_count, const char* step)
{
    er_commit();
    const int strip_top = SCREEN_HEIGHT - row_count * LAYOUT_ROW_HEIGHT;
    ERRect frame;
    if (!er_keyboard_get_frame(&frame) || frame.y != strip_top || frame.height != row_count * LAYOUT_ROW_HEIGHT)
    {
        printf("FAIL: %s: the strip is not %d rows tall\n", step, row_count);
        assert(false);
    }
    if (s_framebuffer[strip_top * SCREEN_WIDTH] != LAYOUT_PANEL_COLOR
        || s_framebuffer[(strip_top - 1) * SCREEN_WIDTH] != LAYOUT_BACKDROP_COLOR)
    {
        printf("FAIL: %s: the strip is not drawn from row %d down\n", step, strip_top);
        assert(false);
    }
}

/**
 * @brief Each input brings up the layout its keyboard type names: the config's own, the built-in number pad or one
 *        of the config's layouts. The strip is as tall as the layout, and the listener is told when it changes.
 */
static void test_keyboard_layout_per_input(void)
{
    static const ERKeyboardKey k_default_keys[] = {{"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 20, 0xFFU}};
    static const ERKeyboardRow k_default_rows[] = {{k_default_keys, 1}, {k_default_keys, 1}};
    static const ERKeyboardLayer k_default_layers[] = {{k_default_rows, 2}};
    static const ERKeyboardKey k_custom_keys[] = {
        {"x", "x", ER_KEYBOARD_KEY_CHAR, 0, 10, 0xFFU},
        {"y", "y", ER_KEYBOARD_KEY_CHAR, 0, 10, 0xFFU},
    };
    static const ERKeyboardRow k_custom_rows[] = {{k_custom_keys, 2}};
    static const ERKeyboardLayer k_custom_layers[] = {{k_custom_rows, 1}};
    static const ERKeyboardLayout k_layouts[] = {{k_custom_layers, 1}};
    static const ERKeyboardConfig k_config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_default_layers,
        .layer_count = 1,
        .row_height_px = LAYOUT_ROW_HEIGHT,
        .panel_color = LAYOUT_PANEL_COLOR,
        .layouts = k_layouts,
        .layout_count = 1,
    };
    init_backend();
    er_reset();
    er_keyboard_set_config(&k_config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = LAYOUT_BACKDROP_COLOR;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* default_input = append_text_input(root);
    ERNode* numeric_input = append_text_input(root);
    ERNode* custom_input = append_text_input(root);
    set_keyboard_type(numeric_input, ER_KEYBOARD_TYPE_NUMERIC);
    set_keyboard_type(custom_input, ER_KEYBOARD_TYPE_CUSTOM);
    er_commit();
    er_commit();

    memset(s_keyboard_calls, 0, sizeof(s_keyboard_calls));
    er_keyboard_set_listener(on_keyboard_shown, NULL);

    er_text_input_focus(default_input);
    commit_shows_rows(2, "the config's layers");
    tap_key(160, 230);
    assert(strcmp(er_input_text(default_input), "a") == 0 && "The default layout must type");

    /* The pad: 80 px keys, the digits in three columns, a wide 0 under them. */
    er_text_input_focus(numeric_input);
    commit_shows_rows(4, "the number pad");
    tap_key(40, 150);
    tap_key(120, 230);
    assert(strcmp(er_input_text(numeric_input), "10") == 0 && "The number pad must type its digits");

    /* A shorter layout: the taller strip is erased. */
    er_text_input_focus(custom_input);
    commit_shows_rows(1, "a layout of the config");
    tap_key(240, 230);
    assert(strcmp(er_input_text(custom_input), "y") == 0 && "A layout of the config must type");

    /* The focused input changes its type: the keyboard follows. */
    set_keyboard_type(custom_input, ER_KEYBOARD_TYPE_NUMERIC);
    commit_shows_rows(4, "a new type on the focused input");
    tap_key(120, 150);
    assert(strcmp(er_input_text(custom_input), "y2") == 0 && "The focused input's new layout must type");

    /* A type with no layout behind it shows the default. */
    set_keyboard_type(custom_input, ER_KEYBOARD_TYPE_CUSTOM + 1U);
    commit_shows_rows(2, "a type the config has no layout for");

    er_text_input_blur();
    er_commit();
    assert(s_framebuffer[(SCREEN_HEIGHT - 1) * SCREEN_WIDTH] == LAYOUT_BACKDROP_COLOR && "The keyboard must be erased");
    assert(strcmp(s_keyboard_calls, "sssh") == 0 && "A call per show, per new height on a focus move, and per hide");

    er_keyboard_set_listener(NULL, NULL);
    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_layout_per_input\n");
}

#define LOOK_KEY_COLOR 0xFF202020U
#define LOOK_FILL_COLOR 0xFF0000C0U
#define LOOK_LABEL_COLOR 0xFFFF0000U
#define LOOK_KEY_WIDTH (SCREEN_WIDTH / 4)

/** @brief blend_rect that composites, so labels and icons reach the framebuffer. It rounds, so a key's
 *         corner pixels over a panel of the key's color come out as that color. */
static void fb_blend_over(
    const void* source, int source_stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)ctx;
    for (int row = 0; row < height; row++)
    {
        const uint32_t* source_row = (const uint32_t*)((const uint8_t*)source + row * source_stride_bytes);
        for (int column = 0; column < width; column++)
        {
            if (y + row < 0 || y + row >= SCREEN_HEIGHT || x + column < 0 || x + column >= SCREEN_WIDTH)
                continue;
            uint32_t* target = &s_framebuffer[(y + row) * SCREEN_WIDTH + x + column];
            const uint32_t source_alpha = ((source_row[column] >> 24) * alpha + 127U) / 255U;
            uint32_t blended = 0xFF000000U;
            for (int shift = 0; shift < 24; shift += 8)
            {
                const uint32_t above = (((source_row[column] >> shift) & 0xFFU) * alpha + 127U) / 255U;
                const uint32_t below = (((*target >> shift) & 0xFFU) * (255U - source_alpha) + 127U) / 255U;
                blended |= (above + below > 255U ? 255U : above + below) << shift;
            }
            *target = blended;
        }
    }
}

/** @brief copy_rect that composites, as glyph rows need. */
static void fb_copy_over(const void* source, int source_stride_bytes, int x, int y, int width, int height, void* ctx)
{
    fb_blend_over(source, source_stride_bytes, 255U, x, y, width, height, ctx);
}

/** @brief How many pixels of the look test's key are a color, or with @p differ, are any other. Alpha is left out:
 *         fb_fill() writes a rounded corner's as it comes. */
static int look_key_pixels(int key_index, uint32_t color, bool differ)
{
    ERRect strip = {0};
    er_keyboard_get_frame(&strip);
    int count = 0;
    for (int row = strip.y; row < strip.y + strip.height; row++)
        for (int column = key_index * LOOK_KEY_WIDTH; column < (key_index + 1) * LOOK_KEY_WIDTH; column++)
            count += (((s_framebuffer[row * SCREEN_WIDTH + column] ^ color) & 0xFFFFFFU) == 0U) != differ;
    return count;
}

/** @brief How many pixels of the look test's key are mostly red, as the edges of a red label are. */
static int look_key_red_pixels(int key_index)
{
    ERRect strip = {0};
    er_keyboard_get_frame(&strip);
    int count = 0;
    for (int row = strip.y; row < strip.y + strip.height; row++)
        for (int column = key_index * LOOK_KEY_WIDTH; column < (key_index + 1) * LOOK_KEY_WIDTH; column++)
            count += ((s_framebuffer[row * SCREEN_WIDTH + column] >> 16) & 0xFFU) >= 0x80U;
    return count;
}

/** @brief A key's own fill and label colors, its icon, and the config's label font. */
static void test_keyboard_key_look(void)
{
    init_backend();
    static const ERBackend k_blending_backend = {
        .fill_rect = fb_fill,
        .copy_rect = fb_copy_over,
        .blend_rect = fb_blend_over,
    };
    er_set_backend(&k_blending_backend);
    er_reset();
    static const ERKeyboardKey k_keys[] = {
        {"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 5, 0xFFU},
        {"b", "b", ER_KEYBOARD_KEY_CHAR, 0, 5, 0xFFU, ER_KEYBOARD_ICON_NONE, 0, LOOK_FILL_COLOR, LOOK_LABEL_COLOR},
        {"<", NULL, ER_KEYBOARD_KEY_BACKSPACE, 0, 5, 0xFFU, ER_KEYBOARD_ICON_BACKSPACE, 0, 0, LOOK_LABEL_COLOR},
        {"OK", NULL, ER_KEYBOARD_KEY_DONE, 0, 5, 0xFFU, 0xEEU},
    };
    static const ERKeyboardRow k_rows[] = {{k_keys, 4}};
    static const ERKeyboardLayer k_layers[] = {{k_rows, 1}};
    static ERKeyboardConfig config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_layers,
        .layer_count = 1,
        .row_height_px = 40,
        .font_size_px = 24,
        .key_color = LOOK_KEY_COLOR,
        .panel_color = LOOK_KEY_COLOR,
    };
    config.font_family = NULL;
    er_keyboard_set_config(&config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();

    const int key_pixels = LOOK_KEY_WIDTH * 40;
    assert(look_key_pixels(0, LOOK_FILL_COLOR, false) == 0 && "A key with no fill of its own takes the config's");
    assert(look_key_pixels(0, LOOK_KEY_COLOR, true) > 0 && "A label must draw");
    assert(look_key_pixels(1, LOOK_FILL_COLOR, false) > key_pixels / 2 && "A key's own fill must draw");
    assert(look_key_red_pixels(1) > 0 && "A key's own label color must draw");
    assert(look_key_pixels(2, LOOK_LABEL_COLOR, false) > 20 && "An icon must draw, in the key's label color");
    assert(look_key_pixels(3, LOOK_KEY_COLOR, true) == 0 && "An icon the engine doesn't know draws nothing");

    /* A pressed icon key repaints whole. */
    const int icon_pixels = look_key_pixels(2, LOOK_LABEL_COLOR, false);
    er_touch(0, ER_TOUCH_DOWN, 2 * LOOK_KEY_WIDTH + 10, SCREEN_HEIGHT - 20);
    er_commit();
    er_touch(0, ER_TOUCH_UP, 2 * LOOK_KEY_WIDTH + 10, SCREEN_HEIGHT - 20);
    er_commit();
    assert(look_key_pixels(2, LOOK_LABEL_COLOR, false) == icon_pixels && "A released icon key must draw as it did");

    /* The labels take the config's font: one of empty glyphs draws none. The icon stays. */
    static const uint8_t k_blank_bitmap[1];
    static const ERGlyphInfo k_blank_glyphs['~' - ' ' + 1];
    static const ERBitmapFont blank_font = {.bitmap = k_blank_bitmap,
                                            .glyphs = k_blank_glyphs,
                                            .first = ' ',
                                            .last = '~',
                                            .pixel_size = 24U,
                                            .line_height = 30U,
                                            .format = 8U};
    er_font_register("Blank", &blank_font);
    config.font_family = "Blank";
    er_keyboard_set_config(&config);
    er_commit();
    assert(look_key_pixels(0, LOOK_KEY_COLOR, true) == 0 && "The labels must draw in the config's font");
    assert(look_key_pixels(1, LOOK_FILL_COLOR, true) < key_pixels / 2 && look_key_red_pixels(1) == 0);
    assert(look_key_pixels(2, LOOK_LABEL_COLOR, false) == icon_pixels && "The font must leave an icon alone");

    er_text_input_blur();
    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_key_look\n");
}

/* The built-in keyboard on this screen: four rows of 24, and its panel color. */
#define SLIDE_STRIP_HEIGHT 96
#define SLIDE_PANEL_COLOR 0xFF12181FU
/* Halfway through the default 200 ms slide the eased keyboard is 7/8 up. */
#define SLIDE_HALF_MS 100U
#define SLIDE_HALF_TOP (KEYBOARD_TOP + SLIDE_STRIP_HEIGHT / 8)
#define SLIDE_BACKGROUND 0xFF000000U

/** @brief The top and bottom rows of the last commit's damage. */
static void damage_rows(int* top, int* bottom)
{
    ERRect rects[ERUI_MAX_DAMAGE_RECTS];
    const int rect_count = er_get_dirty_rects(rects, ERUI_MAX_DAMAGE_RECTS);
    *top = SCREEN_HEIGHT;
    *bottom = 0;
    for (int rect_index = 0; rect_index < rect_count; rect_index++)
    {
        if (rects[rect_index].y < *top)
            *top = rects[rect_index].y;
        if (rects[rect_index].y + rects[rect_index].height > *bottom)
            *bottom = rects[rect_index].y + rects[rect_index].height;
    }
}

/** @brief The keyboard slides in and out, each frame repainting the strip in view and no more, and an idle commit
 *         paints nothing. */
static void test_keyboard_slides(void)
{
    init_backend();
    er_reset();
    er_keyboard_set_config(NULL);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = SLIDE_BACKGROUND;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_commit();
    er_text_input_focus(text_input);
    er_commit();
    assert(s_framebuffer[(SCREEN_HEIGHT - 1) * SCREEN_WIDTH] == SLIDE_BACKGROUND
           && "The keyboard must start its slide off the screen");
    ERRect frame = {0};
    assert(er_keyboard_get_frame(&frame) && frame.y == KEYBOARD_TOP && "The frame is where the slide ends");

    int top;
    int bottom;
    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(s_framebuffer[(SLIDE_HALF_TOP - 1) * SCREEN_WIDTH] == SLIDE_BACKGROUND);
    assert(s_framebuffer[SLIDE_HALF_TOP * SCREEN_WIDTH] == SLIDE_PANEL_COLOR && "Halfway in time is 7/8 of the way up");
    /* The cursor's input, at the top of the screen, repaints as well. */
    ERRect rects[ERUI_MAX_DAMAGE_RECTS];
    int rect_count = er_get_dirty_rects(rects, ERUI_MAX_DAMAGE_RECTS);
    for (int rect_index = 0; rect_index < rect_count; rect_index++)
        assert((rects[rect_index].y + rects[rect_index].height <= KEYBOARD_TOP
                || rects[rect_index].y >= SLIDE_HALF_TOP - DAMAGE_MARGIN)
               && "A slide frame must repaint the strip in view and no more");

    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(s_framebuffer[KEYBOARD_TOP * SCREEN_WIDTH] == SLIDE_PANEL_COLOR && "The slide must end fully up");
    assert(s_framebuffer[(KEYBOARD_TOP - 1) * SCREEN_WIDTH] == SLIDE_BACKGROUND);

    const uint32_t fill_count = s_fill_count;
    er_commit();
    assert(s_fill_count == fill_count && "A commit with nothing changed must not repaint the keyboard");

    /* Away again: the scene under the strip comes back as it leaves. */
    er_text_input_blur();
    er_commit();
    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(s_framebuffer[(SLIDE_HALF_TOP - 1) * SCREEN_WIDTH] == SLIDE_BACKGROUND && "The scene must be repainted");
    assert(s_framebuffer[SLIDE_HALF_TOP * SCREEN_WIDTH] == SLIDE_PANEL_COLOR);
    damage_rows(&top, &bottom);
    assert(top >= KEYBOARD_TOP - DAMAGE_MARGIN && bottom == SCREEN_HEIGHT);
    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(s_framebuffer[(SCREEN_HEIGHT - 1) * SCREEN_WIDTH] == SLIDE_BACKGROUND && "The slide must end hidden");
    damage_rows(&top, &bottom);
    assert(top >= SLIDE_HALF_TOP - DAMAGE_MARGIN && bottom == SCREEN_HEIGHT);

    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_slides\n");
}

#define SHIFT_MARKER_HEIGHT 60
#define SHIFT_MARKER_COLOR 0xFFCC2200U
/* The input's bottom is 186 and it stops 8 above the strip at 144. */
#define SHIFT_INPUT_TOP 150
#define SHIFT_FULL 50
#define SHIFT_HALF 44

/** @brief The rows of the marker at the top of the scene still on screen. */
static int shift_marker_rows(void)
{
    int rows = 0;
    while (rows < SCREEN_HEIGHT && s_framebuffer[rows * SCREEN_WIDTH] == SHIFT_MARKER_COLOR)
        rows++;
    return rows;
}

/** @brief The scene shift for an input under the keyboard moves with the keyboard as it slides. */
static void test_keyboard_slide_shifts_scene(void)
{
    init_backend();
    er_reset();
    er_keyboard_set_config(NULL);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = SLIDE_BACKGROUND;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* marker = er_node_create(ER_NODE_VIEW);
    props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SHIFT_MARKER_HEIGHT;
    props.margin_bottom = SHIFT_INPUT_TOP - SHIFT_MARKER_HEIGHT;
    props.background_color = SHIFT_MARKER_COLOR;
    er_node_set_props(marker, &props);
    er_tree_append_child(root, marker);
    ERNode* text_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();
    assert(shift_marker_rows() == SHIFT_MARKER_HEIGHT && "The scene must not shift before the keyboard moves");

    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(shift_marker_rows() == SHIFT_MARKER_HEIGHT - SHIFT_HALF && "The shift must keep pace with the keyboard");
    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(shift_marker_rows() == SHIFT_MARKER_HEIGHT - SHIFT_FULL);

    er_text_input_blur();
    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(shift_marker_rows() == SHIFT_MARKER_HEIGHT - SHIFT_HALF && "The shift must leave with the keyboard");
    er_tick(SLIDE_HALF_MS);
    er_commit();
    assert(shift_marker_rows() == SHIFT_MARKER_HEIGHT);

    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_slide_shifts_scene\n");
}

/* The layer switch layout: one row of four keys, each 80 wide in a 40 row, inset by the 2 px gap. */
#define SWITCH_KEY_PITCH 80
#define SWITCH_KEY_Y 202
#define SWITCH_KEY_HEIGHT 36
#define SWITCH_LOWER_COLOR 0xFF2244CCU
#define SWITCH_UPPER_COLOR 0xFF22CC44U

/** @brief A layer switch repaints the keys that draw differently on the new layer, and leaves the rest. */
static void test_keyboard_layer_switch_damage(void)
{
    init_backend();
    er_reset();
    /* The first key changes its fill, the second nothing, the third lights up, and the fourth its label. */
    static const ERKeyboardKey k_lower_keys[] = {
        {"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU, .fill_color = SWITCH_LOWER_COLOR},
        {"-", "-", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"^", NULL, ER_KEYBOARD_KEY_LAYER, 1, 1, 1U},
        {"b", "b", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
    };
    static const ERKeyboardKey k_upper_keys[] = {
        {"a", "A", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU, .fill_color = SWITCH_UPPER_COLOR},
        {"-", "_", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"^", NULL, ER_KEYBOARD_KEY_LAYER, 0, 1, 1U},
        {"B", "B", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
    };
    static const ERKeyboardRow k_lower_rows[] = {{k_lower_keys, 4}};
    static const ERKeyboardRow k_upper_rows[] = {{k_upper_keys, 4}};
    static const ERKeyboardLayer k_layers[] = {{k_lower_rows, 1}, {k_upper_rows, 1}};
    static const ERKeyboardConfig k_config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_layers,
        .layer_count = 2,
        .grid_columns = 4,
        .row_height_px = 40,
    };
    er_keyboard_set_config(&k_config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = SLIDE_BACKGROUND;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* text_input = append_text_input(root);
    er_text_input_focus(text_input);
    er_commit();
    er_commit();

    for (int layer_index = 1; layer_index >= 0; layer_index--)
    {
        er_touch(0, ER_TOUCH_DOWN, 2 * SWITCH_KEY_PITCH + SWITCH_KEY_PITCH / 2, SWITCH_KEY_Y + 10);
        er_touch(0, ER_TOUCH_UP, 2 * SWITCH_KEY_PITCH + SWITCH_KEY_PITCH / 2, SWITCH_KEY_Y + 10);
        er_commit();
        assert(s_framebuffer[(SWITCH_KEY_Y + 10) * SCREEN_WIDTH + SWITCH_KEY_PITCH / 2]
                   == (layer_index ? SWITCH_UPPER_COLOR : SWITCH_LOWER_COLOR)
               && "The layer must have switched");
        ERRect rects[ERUI_MAX_DAMAGE_RECTS];
        const int rect_count = er_get_dirty_rects(rects, ERUI_MAX_DAMAGE_RECTS);
        bool damaged[4] = {false, false, false, false};
        for (int rect_index = 0; rect_index < rect_count; rect_index++)
        {
            const ERRect* rect = &rects[rect_index];
            if (rect->y + rect->height <= SWITCH_KEY_Y - DAMAGE_MARGIN)
                continue; /* the input */
            assert(rect->y >= SWITCH_KEY_Y - DAMAGE_MARGIN
                   && rect->y + rect->height <= SWITCH_KEY_Y + SWITCH_KEY_HEIGHT + DAMAGE_MARGIN
                   && "A layer switch must not repaint the strip around its keys");
            for (int key_index = 0; key_index < 4; key_index++)
            {
                const int key_left = key_index * SWITCH_KEY_PITCH + 2;
                const int key_right = (key_index + 1) * SWITCH_KEY_PITCH - 2;
                if (rect->x < key_right && rect->x + rect->width > key_left)
                    damaged[key_index] = true;
            }
        }
        assert(damaged[0] && damaged[2] && damaged[3] && "The keys that change must repaint");
        assert(!damaged[1] && "A key that draws the same on both layers must be left alone");
    }

    er_text_input_blur();
    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_layer_switch_damage\n");
}

/* The return key layout: a character key and a done key, each 160 wide in a 40 row, inset by the 2 px gap. */
#define RETURN_KEY_PITCH 160
#define RETURN_KEY_WIDTH 156
#define RETURN_KEY_PIXELS (RETURN_KEY_WIDTH * SWITCH_KEY_HEIGHT)

/** @brief Copies the done key's pixels off the screen. */
static void read_done_key(uint32_t* pixels)
{
    for (int row = 0; row < SWITCH_KEY_HEIGHT; row++)
    {
        memcpy(pixels + row * RETURN_KEY_WIDTH,
               &s_framebuffer[(SWITCH_KEY_Y + row) * SCREEN_WIDTH + RETURN_KEY_PITCH + 2],
               RETURN_KEY_WIDTH * sizeof(uint32_t));
    }
}

/** @brief Whether the last commit repainted the done key and left the character key alone. */
static bool only_done_key_damaged(void)
{
    ERRect rects[ERUI_MAX_DAMAGE_RECTS];
    const int rect_count = er_get_dirty_rects(rects, ERUI_MAX_DAMAGE_RECTS);
    bool done_damaged = false;
    for (int rect_index = 0; rect_index < rect_count; rect_index++)
    {
        const ERRect* rect = &rects[rect_index];
        if (rect->y + rect->height <= SWITCH_KEY_Y - DAMAGE_MARGIN)
            continue; /* the inputs */
        if (rect->x < RETURN_KEY_PITCH - 2)
            return false;
        done_damaged = true;
    }
    return done_damaged;
}

/** @brief Sets a TextInput's return key type, keeping the props append_text_input() gave it. */
static void set_return_key_type(ERNode* text_input, uint8_t return_key_type)
{
    ERProps props = props_auto();
    props.width = 200;
    props.height = 36;
    props.editable = 1;
    props.return_key_type = return_key_type;
    er_node_set_props(text_input, &props);
}

/** @brief The done key reads what the focused input's return key type says, and repaints alone when that changes. */
static void test_keyboard_return_key(void)
{
    init_backend();
    /* Labels and icons are anti-aliased: they need a backend that blends. */
    static const ERBackend k_blending_backend = {
        .fill_rect = fb_fill,
        .copy_rect = fb_copy_over,
        .blend_rect = fb_blend_over,
    };
    er_set_backend(&k_blending_backend);
    er_reset();
    static const ERKeyboardKey k_keys[] = {
        {"a", "a", ER_KEYBOARD_KEY_CHAR, 0, 1, 0xFFU},
        {"OK", NULL, ER_KEYBOARD_KEY_DONE, 0, 1, 0xFFU, .icon = ER_KEYBOARD_ICON_ENTER},
    };
    static const ERKeyboardRow k_rows[] = {{k_keys, 2}};
    static const ERKeyboardLayer k_layers[] = {{k_rows, 1}};
    static const ERKeyboardConfig k_config = {
        .slide_duration_ms = ER_KEYBOARD_NO_SLIDE,
        .layers = k_layers,
        .layer_count = 1,
        .grid_columns = 2,
        .row_height_px = 40,
    };
    er_keyboard_set_config(&k_config);

    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    props.background_color = SLIDE_BACKGROUND;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* plain_input = append_text_input(root);
    ERNode* next_input = append_text_input(root);
    set_return_key_type(next_input, ER_RETURN_KEY_NEXT);
    er_text_input_focus(plain_input);
    er_commit();
    er_commit();

    static uint32_t own_label[RETURN_KEY_PIXELS];
    static uint32_t next_label[RETURN_KEY_PIXELS];
    static uint32_t now[RETURN_KEY_PIXELS];
    read_done_key(own_label);

    /* The focus moves to an input with a type: the done key alone repaints, with its label. */
    er_text_input_focus(next_input);
    er_commit();
    read_done_key(next_label);
    assert(memcmp(own_label, next_label, sizeof(own_label)) != 0 && "A return key type must change the done key");
    assert(only_done_key_damaged() && "A new return key type must repaint the done key alone");

    /* The focused input changes its type: the key follows. */
    set_return_key_type(next_input, ER_RETURN_KEY_SEARCH);
    er_commit();
    read_done_key(now);
    assert(memcmp(now, next_label, sizeof(now)) != 0 && memcmp(now, own_label, sizeof(now)) != 0
           && "The focused input's new type must change the done key");
    assert(only_done_key_damaged() && "The focused input's new type must repaint the done key alone");

    /* A type the engine doesn't have, and the default, leave the key its own look. */
    set_return_key_type(next_input, 200U);
    er_commit();
    read_done_key(now);
    assert(memcmp(now, own_label, sizeof(now)) == 0 && "An unknown type must keep the key's own look");
    er_text_input_focus(plain_input);
    er_commit();
    read_done_key(now);
    assert(memcmp(now, own_label, sizeof(now)) == 0 && "The default type must keep the key's own look");

    /* The key still submits. */
    s_submit_count = 0;
    er_event_set(plain_input, ER_EVENT_SUBMIT_EDITING, on_count_submit, NULL);
    tap_key(RETURN_KEY_PITCH + RETURN_KEY_PITCH / 2, SWITCH_KEY_Y + 10);
    assert(s_submit_count == 1 && "The done key must submit");

    er_text_input_blur();
    er_keyboard_set_config(&k_no_slide);
    printf("PASS: test_keyboard_return_key\n");
}
/** @brief The done key adds a line to a multiline input and shows the enter icon for it. */
static void test_keyboard_done_adds_line(void)
{
    init_backend();
    /* Labels and icons are anti-aliased: they need a backend that blends. */
    static const ERBackend k_blending_backend = {
        .fill_rect = fb_fill,
        .copy_rect = fb_copy_over,
        .blend_rect = fb_blend_over,
    };
    er_set_backend(&k_blending_backend);
    er_reset();
    ERNode* root = er_node_create(ER_NODE_VIEW);
    ERProps props = props_auto();
    props.width = SCREEN_WIDTH;
    props.height = SCREEN_HEIGHT;
    er_node_set_props(root, &props);
    er_tree_set_root(root);
    ERNode* plain_input = append_text_input(root);
    ERNode* lines_input = append_text_input(root);
    props = props_auto();
    props.width = 200;
    props.height = 60;
    props.editable = 1;
    props.multiline = 1;
    er_node_set_props(lines_input, &props);
    int submit_count = 0;
    er_event_set(lines_input, ER_EVENT_SUBMIT_EDITING, count_event, &submit_count);
    er_text_input_set_text(lines_input, "Hi");

    /* The bottom right corner of the screen, where the default layout's done key is. */
    enum
    {
        CORNER = 24
    };
    uint32_t plain_key[CORNER * CORNER];
    uint32_t lines_key[CORNER * CORNER];
    er_text_input_focus(plain_input);
    er_commit();
    for (int row = 0; row < CORNER; row++)
        memcpy(&plain_key[row * CORNER],
               &s_framebuffer[(SCREEN_HEIGHT - 30 + row) * SCREEN_WIDTH + SCREEN_WIDTH - 40],
               CORNER * sizeof(uint32_t));
    er_text_input_focus(lines_input);
    er_commit();
    for (int row = 0; row < CORNER; row++)
        memcpy(&lines_key[row * CORNER],
               &s_framebuffer[(SCREEN_HEIGHT - 30 + row) * SCREEN_WIDTH + SCREEN_WIDTH - 40],
               CORNER * sizeof(uint32_t));
    assert(memcmp(plain_key, lines_key, sizeof(plain_key)) != 0 && "A done key that adds a line must not read OK");

    tap_at(310, 235);
    assert(strcmp(er_input_text(lines_input), "Hi\n") == 0 && "The done key must add a line to a multiline input");
    assert(lines_input->is_focused && submit_count == 0 && "Adding a line must not submit or blur");

    /* An input that asks to submit has the key submit and blur. */
    props.submit_behavior = ER_SUBMIT_BEHAVIOR_BLUR_AND_SUBMIT;
    er_node_set_props(lines_input, &props);
    er_commit();
    tap_at(310, 235);
    assert(strcmp(er_input_text(lines_input), "Hi\n") == 0 && submit_count == 1 && !lines_input->is_focused
           && "A blur-and-submit behavior must have the done key submit and blur");

    /* One that submits alone keeps the keyboard up. */
    props.submit_behavior = ER_SUBMIT_BEHAVIOR_SUBMIT;
    er_node_set_props(lines_input, &props);
    er_text_input_focus(lines_input);
    er_commit();
    tap_at(310, 235);
    assert(submit_count == 2 && lines_input->is_focused && "A submit behavior must keep the focus");

    er_text_input_blur();
    printf("PASS: test_keyboard_done_adds_line\n");
}
#endif

int main(void)
{
    test_activity_indicator_renders();
    test_switch_renders();
    test_text_input_keyboard();
    test_text_input_secure();
    test_text_input_read_only();
    test_text_input_destroyed_while_focused();
    test_text_input_blur_reentrant();
    test_text_input_cursor();
    test_text_input_cursor_multibyte();
    test_text_input_max_length();
    test_text_input_controlled();
    test_text_input_tap_moves_cursor();
    test_text_input_multiline();
#if ERUI_TRANSFORMS_FULL
    test_text_input_tap_in_scaled_parent();
#endif
    test_keyboard_listener();
#if ERUI_ONSCREEN_KEYBOARD
    test_keyboard_done_submits();
    test_keyboard_done_keeps_a_new_focus();
    test_keyboard_pressed_key();
    test_keyboard_key_repeat();
    test_keyboard_one_shot_layer();
    test_keyboard_cursor_keys();
    test_keyboard_layout_per_input();
    test_keyboard_key_look();
    test_keyboard_slides();
    test_keyboard_slide_shifts_scene();
    test_keyboard_layer_switch_damage();
    test_keyboard_return_key();
    test_keyboard_done_adds_line();
#endif
    test_modal_visible();
    test_flatlist_scrolls();

    printf("All component tests passed.\n");
    return 0;
}
