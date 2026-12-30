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

#include "arc_widget.h"
#include "er_host.h"
#include "er_node_internal.h"
#include "renderer_internal.h"
#include "transform.h"
#include <stdbool.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief What a move's score adds per pixel a candidate sits off to the side of the focused node. */
#define FOCUS_SIDE_WEIGHT 4
/** @brief The part of its viewport a focused ScrollView scrolls per move, as a divisor. */
#define FOCUS_SCROLL_DIVISOR 4
/** @brief The least a focused ScrollView scrolls per move, in pixels. */
#define FOCUS_SCROLL_MIN_STEP 16

/** @brief What er_focus_activate() has put the focused node into. */
enum
{
    FOCUS_EDIT_NONE = 0,
    FOCUS_EDIT_LOW,  /**< The low end of a range Dial. */
    FOCUS_EDIT_VALUE /**< A Dial's value, or a ScrollView's offset. */
};

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief A node's box on screen, before any clipping. */
typedef struct
{
    int left, top, right, bottom;
} FocusBox;

/** @brief What one walk of the focusable nodes finds around the focused one. */
typedef struct
{
    ERNode* first;  /**< The first focusable node. */
    ERNode* last;   /**< The last one. */
    ERNode* before; /**< The last one ahead of the focused node. */
    ERNode* after;  /**< The first one past it. */
} FocusOrder;

/*----------------------------------------------------------------------------------------------------------------------
 - State
 ---------------------------------------------------------------------------------------------------------------------*/

static ERNodeRef s_focus;     /**< The focused node, when it is not a TextInput: that one is the compositor's. */
static ERNodeRef s_requested; /**< A node whose auto_focus was set and that has not been shown since. */
static uint8_t s_edit = FOCUS_EDIT_NONE;
static bool s_ring_shown = false; /**< The host moved the focus last, not a touch. */
static bool s_reveal = false;     /**< The focus moved since the last commit scrolled it into view. */
static uint8_t s_moving = 0;      /**< The focus is between two nodes: a handler that commits leaves it alone. */
static uint32_t s_ring_color = ER_FOCUS_RING_COLOR;
static int s_ring_width = ER_FOCUS_RING_WIDTH;

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

static bool is_scroller(const ERNode* node)
{
    return node->type == ER_NODE_SCROLL_VIEW || node->type == ER_NODE_FLAT_LIST;
}

/** @brief Whether a node and what is under it can be seen and touched at all. */
static bool subtree_reachable(const ERNode* node)
{
    if (node->layout.display == ER_DISPLAY_NONE || node->pointer_events == ER_POINTER_EVENTS_NONE)
        return false;
    if (node->type == ER_NODE_MODAL && !node->modal_visible)
        return false;
    if ((node->type == ER_NODE_VIEW || is_scroller(node) || node->type == ER_NODE_PRESSABLE
         || node->type == ER_NODE_MODAL)
        && node->props.view.opacity == 0)
        return false;
    return true;
}

static bool has_press_handler(const ERNode* node)
{
    return node->events[ER_EVENT_PRESS].callback || node->events[ER_EVENT_LONG_PRESS].callback
           || node->events[ER_EVENT_PRESS_IN].callback || node->events[ER_EVENT_PRESS_OUT].callback;
}

/** @brief Whether a node and everything above it can be seen and touched. */
static bool shown(const ERNode* node)
{
    for (; node; node = er_get_node(node->parent_tag))
    {
        if (!subtree_reachable(node))
            return false;
    }
    return true;
}

/** @brief Whether a node takes the focus by its own props and type. Its ancestors are not asked. */
static bool wants_focus(const ERNode* node)
{
    if (node->focusable == ER_FOCUSABLE_NO || !subtree_reachable(node))
        return false;
    if (node->focusable == ER_FOCUSABLE_YES)
        return true;
    if (node->pointer_events == ER_POINTER_EVENTS_BOX_NONE)
        return false;
    switch (node->type)
    {
        case ER_NODE_TEXT_INPUT:
            return node->props.text_input.editable != 0U;
        case ER_NODE_SWITCH:
            return true;
        case ER_NODE_ARC:
            return node->props.arc.adjustable != 0U;
        default:
            return has_press_handler(node);
    }
}

/** @brief The next node of a subtree in tree order, skipping what is under an unreachable node. */
static ERNode* tree_next(const ERNode* node, const ERNode* scope)
{
    if (subtree_reachable(node) && node->pointer_events != ER_POINTER_EVENTS_BOX_ONLY)
    {
        ERNode* child = er_get_node(node->first_child_tag);
        if (child)
            return child;
    }
    while (node && node != scope)
    {
        ERNode* sibling = er_get_node(node->next_sibling_tag);
        if (sibling)
            return sibling;
        node = er_get_node(node->parent_tag);
    }
    return NULL;
}

/** @brief The subtree the focus stays in: the last Modal showing, or the whole tree. */
static ERNode* focus_scope(void)
{
    ERNode* root = er_get_root_node();
    ERNode* scope = root;
    for (ERNode* node = root; node; node = tree_next(node, root))
    {
        if (node->type == ER_NODE_MODAL && subtree_reachable(node))
            scope = node;
    }
    return scope;
}

/** @brief Whether a node is in the scope, with nothing unreachable between the two. */
static bool reachable_in(const ERNode* node, const ERNode* scope)
{
    if (!scope)
        return false;
    const ERNode* child = NULL;
    for (const ERNode* above = node; above; above = er_get_node(above->parent_tag))
    {
        if (!subtree_reachable(above))
            return false;
        if (child && above->pointer_events == ER_POINTER_EVENTS_BOX_ONLY)
            return false;
        if (above == scope)
            return true;
        child = above;
    }
    return false;
}

static bool can_focus(const ERNode* node, const ERNode* scope)
{
    return node && wants_focus(node) && reachable_in(node, scope);
}

/** @brief Walks the focusable nodes of a scope once, noting the ones around the focused node. */
static FocusOrder focus_order(ERNode* scope, const ERNode* focused)
{
    FocusOrder order = {0};
    bool passed = false;
    for (ERNode* node = scope; node; node = tree_next(node, scope))
    {
        if (node == focused)
        {
            passed = true;
            continue;
        }
        if (!wants_focus(node))
            continue;
        if (!order.first)
            order.first = node;
        order.last = node;
        if (!passed)
            order.before = node;
        else if (!order.after)
            order.after = node;
    }
    if (!passed)
        order.before = order.after = NULL;
    return order;
}

/** @brief Where a node's box is on screen, under the scroll offsets and translates above it. */
static FocusBox screen_box(const ERNode* node)
{
    int offset_x = 0, offset_y = 0;
    if (er_node_has_offset_translate(node))
    {
        offset_x -= (int)node->transform_translate_x;
        offset_y -= (int)node->transform_translate_y;
    }
    for (const ERNode* above = er_get_node(node->parent_tag); above; above = er_get_node(above->parent_tag))
    {
        if (is_scroller(above))
        {
            offset_x += (int)above->scroll_offset_x;
            offset_y += (int)above->scroll_offset_y;
        }
        if (er_node_has_offset_translate(above))
        {
            offset_x -= (int)above->transform_translate_x;
            offset_y -= (int)above->transform_translate_y;
        }
    }
    FocusBox box;
    box.left = (int)node->computed.x - offset_x;
    box.top = (int)node->computed.y - offset_y;
    box.right = box.left + (int)node->computed.width;
    box.bottom = box.top + (int)node->computed.height;
    return box;
}

/** @brief How far apart two spans are: 0 when they overlap. */
static int span_gap(int first_start, int first_end, int second_start, int second_end)
{
    if (second_start >= first_end)
        return second_start - first_end;
    if (first_start >= second_end)
        return first_start - second_end;
    return 0;
}

/**
 * @brief Scores a candidate for a directional move: lower is nearer.
 *
 * @return The score, or -1 when the candidate is not in that direction.
 */
static int32_t move_score(const FocusBox* from, const FocusBox* candidate, ERFocusMove move)
{
    int ahead, side;
    switch (move)
    {
        case ER_FOCUS_LEFT:
            if (candidate->left >= from->left || candidate->right >= from->right)
                return -1;
            ahead = from->left - candidate->right;
            side = span_gap(from->top, from->bottom, candidate->top, candidate->bottom);
            break;
        case ER_FOCUS_RIGHT:
            if (candidate->right <= from->right || candidate->left <= from->left)
                return -1;
            ahead = candidate->left - from->right;
            side = span_gap(from->top, from->bottom, candidate->top, candidate->bottom);
            break;
        case ER_FOCUS_UP:
            if (candidate->top >= from->top || candidate->bottom >= from->bottom)
                return -1;
            ahead = from->top - candidate->bottom;
            side = span_gap(from->left, from->right, candidate->left, candidate->right);
            break;
        default:
            if (candidate->bottom <= from->bottom || candidate->top <= from->top)
                return -1;
            ahead = candidate->top - from->bottom;
            side = span_gap(from->left, from->right, candidate->left, candidate->right);
            break;
    }
    if (ahead < 0)
        ahead = 0;
    return (int32_t)ahead + (int32_t)side * FOCUS_SIDE_WEIGHT;
}

/** @brief The nearest focusable node of a scope in a direction from the focused one, or NULL. */
static ERNode* nearest_in_direction(ERNode* scope, const ERNode* focused, ERFocusMove move)
{
    const FocusBox from = screen_box(focused);
    ERNode* best = NULL;
    int32_t best_score = 0;
    for (ERNode* node = scope; node; node = tree_next(node, scope))
    {
        if (node == focused || !wants_focus(node))
            continue;
        const FocusBox box = screen_box(node);
        const int32_t score = move_score(&from, &box, move);
        if (score >= 0 && (!best || score < best_score))
        {
            best = node;
            best_score = score;
        }
    }
    return best;
}

static void fire(ERNode* node, EREventType event)
{
    const EREventHandler* handler = &node->events[event];
    if (handler->callback)
    {
        EREventData data = {0};
        handler->callback(node, &data, handler->user_data);
    }
}

/** @brief Shows or hides the ring, repainting the focused node when that changes what it draws. */
static void show_ring(bool shown)
{
    if (s_ring_shown == shown)
        return;
    s_ring_shown = shown;
    ERNode* focused = er_focus_get();
    if (focused)
        er_mark_dirty_upward(focused);
}

static void set_edit(ERNode* node, uint8_t edit)
{
    if (s_edit == edit)
        return;
    s_edit = edit;
    er_mark_dirty_upward(node);
}

/** @brief Moves an edited Dial by one step and tells its handler. */
static bool edit_arc(ERNode* arc, bool raise)
{
    const float step = arc->props.arc.step > 0.0f ? arc->props.arc.step : 1.0f;
    const float change = raise ? step : -step;
    const bool changed = (s_edit == FOCUS_EDIT_LOW) ? er_arc_apply_value_start(arc, arc->arc_value_start + change)
                                                    : er_arc_apply_value(arc, arc->arc_value + change);
    if (!changed)
        return false;
    er_mark_dirty_upward(arc);
    const EREventHandler* handler = &arc->events[ER_EVENT_VALUE_CHANGE];
    if (handler->callback)
    {
        EREventData data = {0};
        data.value = arc->arc_value;
        data.value_start = arc->props.arc.range ? arc->arc_value_start : arc->arc_value;
        handler->callback(arc, &data, handler->user_data);
    }
    return true;
}

/** @brief Scrolls an edited ScrollView one step along a move. */
static bool edit_scroller(ERNode* scroller, ERFocusMove move)
{
    ERScrollOffset offset;
    if (!er_scroll_view_get_offset(scroller, &offset))
        return false;
    int viewport_width, viewport_height;
    er_scroll_viewport_size(scroller, &viewport_width, &viewport_height);

    bool horizontal = move == ER_FOCUS_LEFT || move == ER_FOCUS_RIGHT;
    if (move == ER_FOCUS_NEXT || move == ER_FOCUS_PREVIOUS)
        horizontal = offset.max_y <= 0.0f && offset.max_x > 0.0f;
    const bool forward = move == ER_FOCUS_NEXT || move == ER_FOCUS_RIGHT || move == ER_FOCUS_DOWN;

    int step = (horizontal ? viewport_width : viewport_height) / FOCUS_SCROLL_DIVISOR;
    if (step < FOCUS_SCROLL_MIN_STEP)
        step = FOCUS_SCROLL_MIN_STEP;
    const float change = forward ? (float)step : -(float)step;
    const float x = horizontal ? offset.x + change : offset.x;
    const float y = horizontal ? offset.y : offset.y + change;
    /* Its scroll handler is app code, and may destroy it. */
    const ERNodeRef scrolled = er_node_ref(scroller);
    er_scroll_view_set_offset(scroller, x, y);
    scroller = er_node_deref(scrolled);

    ERScrollOffset after;
    return scroller && er_scroll_view_get_offset(scroller, &after) && (after.x != offset.x || after.y != offset.y);
}

/** @brief Scrolls every ScrollView around a node so the node shows. */
static void reveal(const ERNode* node)
{
    int left = (int)node->computed.x;
    int top = (int)node->computed.y;
    const int width = (int)node->computed.width;
    const int height = (int)node->computed.height;

    for (ERNode* above = er_get_node(node->parent_tag); above; above = er_get_node(above->parent_tag))
    {
        if (!is_scroller(above))
            continue;
        const ERPadding border = er_node_border_insets(above);
        const int origin_x = (int)above->computed.x + (int)border.left;
        const int origin_y = (int)above->computed.y + (int)border.top;
        int viewport_width, viewport_height;
        er_scroll_viewport_size(above, &viewport_width, &viewport_height);

        ERScrollOffset offset;
        er_scroll_view_get_offset(above, &offset);
        float target_x = offset.x;
        float target_y = offset.y;
        const int content_x = left - origin_x;
        const int content_y = top - origin_y;
        if ((float)content_x < target_x || width > viewport_width)
            target_x = (float)content_x;
        else if ((float)(content_x + width) > target_x + (float)viewport_width)
            target_x = (float)(content_x + width - viewport_width);
        if ((float)content_y < target_y || height > viewport_height)
            target_y = (float)content_y;
        else if ((float)(content_y + height) > target_y + (float)viewport_height)
            target_y = (float)(content_y + height - viewport_height);
        if (target_x < 0.0f)
            target_x = 0.0f;
        if (target_y < 0.0f)
            target_y = 0.0f;
        if (target_x > offset.max_x)
            target_x = offset.max_x;
        if (target_y > offset.max_y)
            target_y = offset.max_y;
        if (target_x != offset.x || target_y != offset.y)
        {
            /* Its scroll handler is app code, and may destroy it. */
            const ERNodeRef scrolled = er_node_ref(above);
            er_scroll_view_scroll_to(above, target_x, target_y, true);
            above = er_node_deref(scrolled);
            if (!above)
                return;
        }

        /* The scrollers further out see the node where this one will have put it. */
        left -= (int)target_x;
        top -= (int)target_y;
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Internal
 ---------------------------------------------------------------------------------------------------------------------*/

void er_focus_release(void)
{
    ERNode* previous = er_node_deref(s_focus);
    s_focus = er_node_ref(NULL);
    s_edit = FOCUS_EDIT_NONE;
    if (!previous)
        return;
    er_mark_dirty_upward(previous);
    fire(previous, ER_EVENT_BLUR);
}

void er_focus_touched(void)
{
    show_ring(false);
    er_focus_release();
}

void er_focus_request(ERNode* node)
{
    s_requested = er_node_ref(node);
}

void er_focus_reset(void)
{
    s_focus = er_node_ref(NULL);
    s_requested = er_node_ref(NULL);
    s_edit = FOCUS_EDIT_NONE;
    s_reveal = false;
    s_moving = 0;
    /* The ring stays as it was: whether the device is driven by keys does not change with the scene. */
}

void er_focus_commit(void)
{
    if (s_moving)
        return;
    ERNode* requested = er_node_deref(s_requested);
    if (requested && !requested->auto_focus)
    {
        requested = NULL;
        s_requested = er_node_ref(NULL);
    }
    /* A hidden node's request waits until the node is shown. */
    if (requested && !shown(requested))
        requested = NULL;
    const ERNode* held = er_node_deref(s_focus);
    if (!requested && !held && !er_text_input_focused() && !s_ring_shown && !s_reveal)
        return;

    ERNode* scope = focus_scope();
    /* The focused node was destroyed, or can no longer be focused. */
    bool lost = !held && s_focus.tag != ER_INVALID_TAG;
    if (lost)
        s_focus = er_node_ref(NULL);
    if (held && !can_focus(held, scope))
    {
        er_focus_release();
        lost = true;
        /* Its blur handler may have destroyed nodes: nothing found before it is used again. */
        scope = focus_scope();
    }
    /* An input a touch focused keeps the focus with focusable off, but not hidden or behind a Modal. */
    const ERNode* typing = er_text_input_focused();
    if (typing && !reachable_in(typing, scope))
    {
        er_text_input_blur();
        lost = true;
        scope = focus_scope();
    }

    if (requested)
    {
        requested = er_node_deref(s_requested);
        s_requested = er_node_ref(NULL);
        if (can_focus(requested, scope))
        {
            er_focus_set(requested);
            scope = focus_scope();
        }
    }

    /* On a device driven by keys the focus goes to what is left, so the next key starts from the top. */
    if (lost && s_ring_shown && !er_focus_get())
    {
        const FocusOrder order = focus_order(scope, NULL);
        if (order.first)
            er_focus_set(order.first);
    }

    if (s_reveal)
    {
        s_reveal = false;
        const ERNode* focused = er_focus_get();
        if (focused)
            reveal(focused);
    }
}

bool er_focus_ring(const ERNode* node, uint32_t* color, int* width)
{
    if (!s_ring_shown || s_ring_width <= 0 || node->focus_ring_off || node != er_focus_get())
        return false;
    *color = s_ring_color;
    *width = (s_edit != FOCUS_EDIT_NONE) ? s_ring_width * 2 : s_ring_width;
    return true;
}

bool er_focus_nav_move(int move)
{
    const bool was_shown = s_ring_shown;
    show_ring(true);
    ERNode* focused = er_focus_get();
    if (focused && !was_shown)
        return true;

    if (focused && s_edit != FOCUS_EDIT_NONE)
    {
        if (focused->type == ER_NODE_ARC)
            return edit_arc(focused, move == ER_FOCUS_NEXT || move == ER_FOCUS_RIGHT || move == ER_FOCUS_UP);
        if (is_scroller(focused))
            return edit_scroller(focused, (ERFocusMove)move);
    }

    ERNode* scope = focus_scope();
    if (focused && !reachable_in(focused, scope))
        focused = NULL;

    ERNode* target;
    if (!focused || move == ER_FOCUS_NEXT || move == ER_FOCUS_PREVIOUS)
    {
        const FocusOrder order = focus_order(scope, focused);
        if (move == ER_FOCUS_PREVIOUS)
            target = order.before ? order.before : order.last;
        else
            target = order.after ? order.after : order.first;
    }
    else
    {
        target = nearest_in_direction(scope, focused, (ERFocusMove)move);
    }
    if (!target || target == er_focus_get())
        return false;
    er_focus_set(target);
    return er_focus_get() != focused;
}

bool er_focus_nav_activate(void)
{
    const bool was_shown = s_ring_shown;
    show_ring(true);
    ERNode* focused = er_focus_get();
    if (!focused)
        return er_focus_nav_move(ER_FOCUS_NEXT);
    if (!was_shown)
        return true;

    if (focused->type == ER_NODE_ARC && focused->props.arc.adjustable)
    {
        if (s_edit == FOCUS_EDIT_NONE)
            set_edit(focused, focused->props.arc.range ? FOCUS_EDIT_LOW : FOCUS_EDIT_VALUE);
        else if (s_edit == FOCUS_EDIT_LOW)
            set_edit(focused, FOCUS_EDIT_VALUE);
        else
            set_edit(focused, FOCUS_EDIT_NONE);
        return true;
    }
    if (is_scroller(focused))
    {
        set_edit(focused, s_edit == FOCUS_EDIT_NONE ? FOCUS_EDIT_VALUE : FOCUS_EDIT_NONE);
        return true;
    }
    if (focused->type == ER_NODE_TEXT_INPUT)
        return false;
    er_input_click(focused);
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

ERNode* er_focus_get(void)
{
    ERNode* input = er_text_input_focused();
    return input ? input : er_node_deref(s_focus);
}

bool er_focus_is_editing(void)
{
    return s_edit != FOCUS_EDIT_NONE && er_node_deref(s_focus) != NULL;
}

void er_focus_set_ring(uint32_t color, int width)
{
    if (width < 0)
        width = 0;
    if (color == s_ring_color && width == s_ring_width)
        return;
    s_ring_color = color;
    s_ring_width = width;
    ERNode* focused = er_focus_get();
    if (focused && s_ring_shown)
        er_mark_dirty_upward(focused);
}

void er_focus_set(ERNode* node)
{
    if (node == er_focus_get())
        return;
    if (node && !can_focus(node, focus_scope()))
        return;

    const ERNodeRef wanted = er_node_ref(node);
    ERNode* typing = er_text_input_focused();
    s_moving++;
    er_focus_release();
    /* The blur handler may have destroyed the node. */
    node = er_node_deref(wanted);
    /* Last, and only the input that had the focus, so a focus its blur handler gives is kept. */
    if (typing && typing == er_text_input_focused() && (!node || node->type != ER_NODE_TEXT_INPUT))
        er_text_input_blur();
    s_moving--;

    /* The input's blur handler may have destroyed the node too, or given the focus itself: that focus stands. */
    node = er_node_deref(wanted);
    ERNode* typing_now = er_text_input_focused();
    if (!node || er_node_deref(s_focus) || (typing_now && typing_now != typing))
        return;

    s_reveal = true;
    if (node->type == ER_NODE_TEXT_INPUT)
    {
        er_text_input_focus(node);
        return;
    }
    if (er_text_input_focused())
        return;
    s_focus = wanted;
    er_mark_dirty_upward(node);
    fire(node, ER_EVENT_FOCUS);
}
