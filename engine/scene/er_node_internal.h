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

#ifndef EMBEDDED_REACT_ER_NODE_INTERNAL_H
#define EMBEDDED_REACT_ER_NODE_INTERNAL_H

#include "er_scene.h"
#include <stdbool.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Sentinel tag value meaning "no node" / end of list. */
#define ER_INVALID_TAG UINT16_MAX

/** @brief Duration of a Switch thumb sliding to its new side, in milliseconds. */
#define ER_SWITCH_THUMB_MS 200U

/* ERNode.scroll_flags bits. */
#define ER_SCROLL_FLAG_PAGING 0x01U      /**< A released drag snaps to a multiple of the viewport size. */
#define ER_SCROLL_FLAG_SETTLING 0x02U    /**< The engine is easing the offset to a target (see hit_test.c). */
#define ER_SCROLL_FLAG_END_PENDING 0x04U /**< ER_EVENT_MOMENTUM_SCROLL_END is owed once the content rests. */

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Internal Yoga layout specification stored per node.
 *
 * All int16_t fields use ER_LAYOUT_AUTO (== INT16_MIN) as the "not specified" sentinel.
 * Per-edge padding/margin fields override the corresponding shorthand when set.
 */
typedef struct
{
    int16_t left, top, right, bottom;
    int16_t width, height;
    int16_t min_width, max_width;
    int16_t min_height, max_height;
    int16_t padding;
    int16_t padding_left, padding_top, padding_right, padding_bottom;
    int16_t margin;
    int16_t margin_left, margin_top, margin_right, margin_bottom;
    int16_t gap, row_gap, column_gap;
    int16_t flex_grow, flex_shrink, flex_basis;
    uint8_t flex_direction;   /**< ERFlexDirection  */
    uint8_t flex_wrap;        /**< ERFlexWrap       */
    uint8_t align_items;      /**< ERFlexAlign      */
    uint8_t align_self;       /**< ERFlexAlign      */
    uint8_t align_content;    /**< ERAlignContent   */
    uint8_t justify_content;  /**< ERFlexJustify    */
    uint8_t position;         /**< ERPositionType   */
    uint8_t display;          /**< ERDisplayMode    */
    uint8_t overflow;         /**< EROverflow       */
    float aspect_ratio;       /**< Width/height ratio; 0.0 = not set. */
    float flex_basis_percent; /**< flex_basis as % of parent main-axis; 0.0 = not set. */
    float width_percent;      /**< width as % of parent content width; 0.0 = not set. */
    float height_percent;     /**< height as % of parent content height; 0.0 = not set. */
    float left_percent;       /**< left as % of the containing block's width; 0.0 = not set. */
    float top_percent;        /**< top as % of the containing block's height; 0.0 = not set. */
    float right_percent;      /**< right as % of the containing block's width; 0.0 = not set. */
    float bottom_percent;     /**< bottom as % of the containing block's height; 0.0 = not set. */
} ERLayoutSpec;

/**
 * @brief Resolved per-edge padding in pixels, with every shorthand already folded in.
 */
typedef struct
{
    int16_t left, top, right, bottom;
} ERPadding;

/** @brief Largest pixel offset the compositor casts to int; past every screen, well inside int16_t. */
#define ER_PX_OFFSET_LIMIT 32767.0f

/**
 * @brief A pixel offset from the app (a translate, a shadow offset) that the compositor can cast to int.
 *
 * NaN (a 0/0 in app math) fails every comparison, and a C cast of it, or of a value past the int range, is
 * undefined. NaN is 0 and the rest is clamped to ±32767, which is off every screen.
 *
 * @param[in] offset  Offset in pixels.
 *
 * @return offset, clamped; 0 for NaN.
 */
static inline float er_px_offset(float offset)
{
    if (offset != offset)
        return 0.0f;
    return offset < -ER_PX_OFFSET_LIMIT ? -ER_PX_OFFSET_LIMIT
                                        : (offset > ER_PX_OFFSET_LIMIT ? ER_PX_OFFSET_LIMIT : offset);
}

/**
 * @brief A float prop from the app with NaN replaced, so it cannot reach a cast derived from it.
 *
 * @param[in] value     Incoming value.
 * @param[in] fallback  Value to use for NaN (for a transform component, the one that means unset).
 *
 * @return value, or fallback when value is NaN.
 */
static inline float er_nan_or(float value, float fallback)
{
    return value != value ? fallback : value;
}

/**
 * @brief Resolves ONE padding edge: the per-edge value, else the shorthand, else the caller's default.
 *
 * Split out so a node with a built-in inset of its own can reuse the exact same cascade instead of
 * re-deriving it — TextInput does, to keep its historic 4 px / 3 px field padding as the value an
 * unset edge falls back to. Everything else passes 0 via er_layout_padding().
 *
 * @param[in] edge       Per-edge field (paddingLeft…), or ER_LAYOUT_AUTO when unset.
 * @param[in] shorthand  The `padding` shorthand, or ER_LAYOUT_AUTO when unset.
 * @param[in] fallback   Value to use when neither is set.
 *
 * @return The resolved edge, clamped to >= 0.
 */
static inline int16_t er_layout_pad_edge(int16_t edge, int16_t shorthand, int16_t fallback)
{
    const int16_t resolved = (edge != ER_LAYOUT_AUTO) ? edge : (shorthand != ER_LAYOUT_AUTO) ? shorthand : fallback;
    return (resolved < 0) ? 0 : resolved;
}

/**
 * @brief Resolves a node's padding box: per-edge value, else the shorthand, else 0.
 *
 * The single definition of "how wide is this node's padding", shared by everything that needs it —
 * intrinsic measurement, child placement, and the content paint of every leaf that draws its own
 * pixels. Keeping it in one place is the point: the text branch of measure_content() skipped padding
 * entirely for as long as each caller resolved its own.
 *
 * paddingHorizontal / paddingVertical are NOT read here — er_node_set_props() has already expanded
 * them into the per-edge fields (per-edge wins), so by the time a spec exists they are gone.
 *
 * @param[in] spec  Layout spec to resolve. Must not be NULL.
 *
 * @return The four resolved edges, each >= 0.
 */
static inline ERPadding er_layout_padding(const ERLayoutSpec* spec)
{
    ERPadding padding;
    padding.left = er_layout_pad_edge(spec->padding_left, spec->padding, 0);
    padding.top = er_layout_pad_edge(spec->padding_top, spec->padding, 0);
    padding.right = er_layout_pad_edge(spec->padding_right, spec->padding, 0);
    padding.bottom = er_layout_pad_edge(spec->padding_bottom, spec->padding, 0);
    return padding;
}

/**
 * @brief Insets a node's border box to its CONTENT box — the area inside its style `padding`.
 *
 * The layout pass already reserved this space (measure_content() grows an auto-sized node by it, and
 * compute_layout() places children inside it); this is what makes a leaf that paints its own pixels
 * SPEND it, so `<Image style={{width: 64, height: 64, padding: 8}} />` draws 48x48 centred rather
 * than edge to edge. These leaves draw no view border, so there is no border width to subtract.
 *
 * Degenerate padding (wider than the box) collapses to a zero-sized content box rather than going
 * negative, which every renderer downstream already treats as "nothing to draw".
 *
 * @param[in]     spec              Layout spec whose padding applies. Must not be NULL.
 * @param[in,out] x,y,width,height  Border box on entry, content box on return.
 */
static inline void er_layout_content_box(const ERLayoutSpec* spec, int* x, int* y, int* width, int* height)
{
    const ERPadding padding = er_layout_padding(spec);
    *x += padding.left;
    *y += padding.top;
    *width -= (int)padding.left + (int)padding.right;
    *height -= (int)padding.top + (int)padding.bottom;
    if (*width < 0)
        *width = 0;
    if (*height < 0)
        *height = 0;
}

/**
 * @brief Computed layout rectangle produced by the layout pass.
 */
typedef struct
{
    int16_t x, y, width, height;
} ERLayoutRect;

/**
 * @brief Visual properties for a View node.
 */
typedef struct
{
    uint32_t background_color; /**< ARGB8888; 0x00000000 = transparent. */
    uint32_t border_color;     /**< ARGB8888 uniform border color. */
    int16_t border_width;      /**< Uniform border width in pixels. */
    int16_t border_radius;     /**< Uniform corner radius in pixels. */
    /* Per-corner radii (0 = fall back to border_radius). */
    int16_t border_top_left_radius;
    int16_t border_top_right_radius;
    int16_t border_bottom_right_radius;
    int16_t border_bottom_left_radius;
    /* Per-edge border widths (0 = fall back to border_width). */
    int16_t border_left_width;
    int16_t border_top_width;
    int16_t border_right_width;
    int16_t border_bottom_width;
    /* Per-edge border colors (0 = fall back to border_color). */
    uint32_t border_left_color;
    uint32_t border_top_color;
    uint32_t border_right_color;
    uint32_t border_bottom_color;
    uint8_t border_style; /**< ERBorderStyle: 0=solid, 1=dashed, 2=dotted. */
    uint8_t opacity;      /**< 0–255. */

    /* Shadow */
    uint32_t shadow_color; /**< ARGB8888; default 0xFF000000 (black). */
    float shadow_offset_x; /**< Shadow X offset in pixels. */
    float shadow_offset_y; /**< Shadow Y offset in pixels. */
    float shadow_opacity;  /**< 0.0–1.0; 0 means no shadow. */
    uint8_t shadow_radius; /**< Blur radius in pixels. */
    uint8_t elevation;     /**< Android-style elevation in dp; synthesises a shadow when shadow_opacity is 0. */

    /* Gradient (requires ERUI_GRADIENT) */
    uint8_t gradient_type;                                /**< ERGradientType. */
    uint8_t gradient_corner;                              /**< ERGradientCorner; linear only. */
    float gradient_angle;                                 /**< Angle in degrees (0 = top→bottom, 90 = left→right). */
    uint8_t gradient_stop_count;                          /**< Number of active stops [0–ER_GRADIENT_MAX_STOPS]. */
    ERGradientStop gradient_stops[ER_GRADIENT_MAX_STOPS]; /**< Color stops in order of ascending position. */
} ERViewProps;

/**
 * @brief Visual properties for a Text node.
 */
typedef struct
{
    const char* text;        /**< The caller's string, read in place; never NULL. */
    const char* font_family; /**< The caller's string, read in place; never NULL. */
    uint32_t color;          /**< ARGB8888. */
    uint16_t font_size;
    uint8_t font_weight; /**< 0 = normal, 1 = bold. */
    uint8_t font_style;  /**< ERFontStyle — 0 = normal, 1 = italic. */
    uint8_t text_align;  /**< ERTextAlign. */
    uint8_t number_of_lines;
    uint8_t ellipsize_mode;  /**< ERTextEllipsize. */
    uint8_t text_decoration; /**< ERTextDecoration. */
    int16_t line_height;     /**< 0 = font default. */
    int16_t letter_spacing;
    uint8_t span_count;                  /**< 0 = use text[]; >0 = use spans[]. */
    ERTextSpan spans[ER_TEXT_MAX_SPANS]; /**< Inline span descriptors. */
    uint8_t opacity;                     /**< 0–255. */
    uint32_t line_hash;                  /**< Hash of what sets the height of a line, as last applied. */
} ERTextProps;

/**
 * @brief Visual properties for an Image node.
 */
typedef struct
{
    char image_name[ER_IMAGE_NAME_MAX + 1];
    uint8_t resize_mode; /**< ERResizeMode */
    uint32_t tint_color; /**< Straight-alpha ARGB8888 tint; 0 = no tint. */
    /* Corner radii the bitmap is clipped to: the per-corner value, else border_radius; 0 = square. */
    int16_t border_top_left_radius;
    int16_t border_top_right_radius;
    int16_t border_bottom_right_radius;
    int16_t border_bottom_left_radius;
    uint8_t opacity; /**< 0–255. */
} ERImageProps;

/**
 * @brief Visual properties for an ActivityIndicator node.
 */
typedef struct
{
    uint32_t color;    /**< Spinner dot color; 0 = 0xFFFFFFFF (white). */
    uint8_t animating; /**< 1 = spinning, 0 = stopped. */
} ERActivityIndicatorProps;

/**
 * @brief Visual properties for a Switch node.
 */
typedef struct
{
    uint8_t value;              /**< 0 = off, 1 = on. */
    uint32_t track_color_false; /**< Track color when off. */
    uint32_t track_color_true;  /**< Track color when on. */
    uint32_t thumb_color;       /**< Thumb circle fill color. */
} ERSwitchProps;

/**
 * @brief Visual properties for an Arc node (ER_NODE_ARC). Mirrors the arc_* ERProps fields; see er_scene.h
 *        for the defaults each zero value resolves to.
 */
typedef struct
{
    float min;
    float max;
    float value_start; /**< RANGE mode low end (see ERProps::arc_value_start). */
    float min_span;    /**< RANGE mode minimum separation (see ERProps::arc_min_span). */
    float start_angle; /**< Degrees, clockwise from +X. */
    float sweep_angle; /**< Degrees, (0, 360]. */
    float step;
    float gap_angle;
    int16_t width;
    int16_t band_width;
    int16_t knob_size;
    int16_t knob_border_width;
    uint32_t track_color; /**< Alpha 0 = no track; it has no zero default. */
    uint32_t indicator_color;
    uint32_t band_color;
    uint32_t knob_color;
    uint32_t knob_border_color;
    uint8_t segments;
    uint8_t cap;                                          /**< ERArcCap */
    uint8_t knob;                                         /**< ERArcKnob */
    uint8_t adjustable;                                   /**< Built-in drag-to-set. */
    uint8_t range;                                        /**< Two-ended band + a knob per end. */
    uint8_t gradient_type;                                /**< ERGradientType applied to the INDICATOR. */
    uint8_t gradient_stop_count;                          /**< Stops in gradient_stops [0–ER_GRADIENT_MAX_STOPS]. */
    ERGradientStop gradient_stops[ER_GRADIENT_MAX_STOPS]; /**< Indicator colour ramp. */
    char image_name[ER_IMAGE_NAME_MAX + 1];               /**< ER_ARC_KNOB_IMAGE asset. */
} ERArcProps;

/**
 * @brief Visual properties for a TextInput node.
 */
typedef struct
{
    uint32_t background_color;
    uint32_t border_color;
    int16_t border_width;
    int16_t border_radius;
    uint8_t opacity;
    uint32_t color; /**< Text color. */
    uint16_t font_size;
    char font_family[ER_FONT_FAMILY_MAX + 1];
    char placeholder[ER_PLACEHOLDER_MAX + 1];
    uint32_t placeholder_color;
    uint32_t cursor_color;
    uint8_t editable;
    uint8_t secure;          /**< Draw a dot per character (secureTextEntry). */
    uint8_t keyboard_type;   /**< An ER_KEYBOARD_TYPE_* value. */
    uint8_t return_key;      /**< An ER_RETURN_KEY_* value. */
    uint16_t max_length;     /**< Most characters typing may leave; 0 = no limit. */
    uint8_t multiline;       /**< Wrap the text in the input's width. */
    uint8_t submit_behavior; /**< An ER_SUBMIT_BEHAVIOR_* value. */
} ERTextInputProps;

/**
 * @brief Registered event handler and caller-owned context pointer.
 */
typedef struct
{
    EREventFn callback;
    void* user_data;
} EREventHandler;

/**
 * @brief Registered gesture responder query callback and caller-owned context pointer.
 */
typedef struct
{
    ERResponderQueryFn callback;
    void* user_data;
} ERResponderQueryHandler;

/**
 * @brief Full internal scene graph node.
 *
 * ERNode* in the public API points to one of these slots in the static pool.
 * The tag field doubles as the pool index.
 */
struct ERNode
{
    uint16_t tag;
    uint16_t parent_tag;
    uint16_t first_child_tag;
    uint16_t next_sibling_tag;
    uint32_t serial; /**< Creation count when made: tells this node from a later one in its slot (see ERNodeRef). */
    ERNodeType type;
    bool in_use;
    bool dirty;
    bool source_dirty; /**< Set only on the node that was directly dirtied, not on propagated ancestors. Used for
                          dirty-rect accumulation. */
    uint32_t painted_sequence; /**< er_commit sequence that last painted this node. Render workers record it during the
                             paint traversal (an idempotent same-value write, safe when a node straddles two
                             workers' regions); er_commit clears dirty/source_dirty for painted nodes in one
                             sequential post-pass, so the paint recursion itself never mutates shared flags. */
    bool subtree_hidden;       /**< This node is display:none, or an ancestor is. Maintained by the tree/prop mutators
                                  (never by the per-frame walks), so the flat per-commit passes — which have no
                                  top-down parent context — can skip a hidden page in O(1) per node instead of
                                  measuring it. It also retires its dirty flags: a pruned node can never paint, so a
                                  flag it cannot clear would make it damage the same rect on every commit forever. */
#if ERUI_SHADOWS
    bool casts_shadow; /**< Shadow props currently active — feeds the multi-core parallel-unsafe count
                          (the shadow blur runs through shared static scratch). */
#endif
    int16_t z_index;
    uint8_t pointer_events;  /**< ERPointerEvents — controls which parts of the node receive touch events. */
    int16_t hit_slop_left;   /**< Pixels by which the left hit edge extends beyond the computed rect. */
    int16_t hit_slop_top;    /**< Pixels by which the top hit edge extends beyond the computed rect. */
    int16_t hit_slop_right;  /**< Pixels by which the right hit edge extends beyond the computed rect. */
    int16_t hit_slop_bottom; /**< Pixels by which the bottom hit edge extends beyond the computed rect. */
    uint16_t long_press_ms;  /**< Hold time before a long press fires; 0 = the engine default. */
    uint8_t focusable;       /**< ER_FOCUSABLE_* — whether the node takes the focus. */
    bool focus_ring_off;     /**< The engine draws no focus ring on this node. */
    bool auto_focus;         /**< The node asked for the focus when the prop was set. */
    ERLayoutSpec layout;
    ERLayoutRect computed;
    ERLayoutRect previous_layout; /**< Rect last reported to ER_EVENT_LAYOUT (x/y relative to the parent). */
    ERLayoutRect animated;        /**< Current display rect; updated by layout animations; equals computed when idle. */
    ERLayoutRect last_paint_rect; /**< Screen FOOTPRINT this node last painted — its box grown by whatever
                                       it drew outside it, an Arc knob's reach or a shadow's bleed — used
                                       to erase the trail it leaves behind. Recorded already inflated
                                       (see render_tree): re-deriving the reach when the trail is READ
                                       answers from props that may have changed since, which is how
                                       clearing a shadow used to erase only the box (issue #140). */
    bool has_last_paint;          /**< Whether last_paint_rect holds a valid prior-frame rect. */
    /* A ScrollView whose offset moved since the last commit: the whole-pixel offset the frame on the
     * panel was drawn at, for a commit that moves those pixels in place of repainting them. */
    bool scroll_from_set;   /**< scroll_from_x/y are valid: the offset moved since the last commit. */
    bool scroll_only_dirty; /**< Nothing but the scroll has marked this node changed since then. */
    int32_t scroll_from_x, scroll_from_y;
    bool last_paint_untransformed; /**< The last paint of this TRANSFORMED node degraded to its raw,
                                        untransformed box: the scratch capture could not be started, so
                                        last_paint_rect holds that box (knob reach and shadow bleed included
                                        — the fallback paints both) and not the transformed AABB.
                                        The damage pre-pass has to predict the same fallback or the two
                                        never agree and the node reads as moved on every commit. Only
                                        meaningful alongside has_last_paint. */
    uint32_t layout_props_hash;    /**< Hash of the layout (Yoga) block of the last applied ERProps. */
    uint32_t visual_props_hash;    /**< Hash of everything after it — appearance, text, image, transform. */
    bool has_props_hash;           /**< Whether the two hashes above hold a previous update yet. */
    uint8_t scroll_flags;          /**< ER_SCROLL_FLAG_* bits (ScrollView only). */
    uint16_t scroll_snap_interval; /**< Pixels a released drag snaps to a multiple of; 0 = none. */
    float scroll_offset_x;         /**< Horizontal scroll position in pixels (ScrollView only). */
    float scroll_offset_y;         /**< Vertical scroll position in pixels (ScrollView only). */
    float scroll_velocity_x;       /**< Momentum velocity X in px/ms (positive = content moving right). */
    float scroll_velocity_y;       /**< Momentum velocity Y in px/ms (positive = content moving down). */
    int16_t scroll_content_width;  /**< Bounding width of all children; computed after layout (ScrollView only). */
    int16_t scroll_content_height; /**< Bounding height of all children; computed after layout (ScrollView only). */
    /* Transform props: raw values copied from ERProps */
    float transform_translate_x; /**< X translation in pixels. */
    float transform_translate_y; /**< Y translation in pixels. */
    float transform_scale_x;     /**< X scale factor; 0.0 = identity (1.0). */
    float transform_scale_y;     /**< Y scale factor; 0.0 = identity (1.0). */
    float transform_rotate_z;    /**< Clockwise rotation in degrees. */
    float transform_origin_x;    /**< Fractional X pivot; negative = center (0.5). */
    float transform_origin_y;    /**< Fractional Y pivot; negative = center (0.5). */
    float transform_rotate_x;    /**< X-axis rotation in degrees (3D). */
    float transform_rotate_y;    /**< Y-axis rotation in degrees (3D). */
    float transform_perspective; /**< Perspective distance in pixels; 0 = orthographic (3D). */
    bool has_transform;          /**< True when any transform prop is non-identity. */
    EREventHandler events[ER_EVENT_TYPE_COUNT_];
    ERResponderQueryHandler queries[ER_RESPONDER_QUERY_COUNT]; /**< Gesture negotiation callbacks. */
    /* Switch: animated thumb position 0.0 (off) → 1.0 (on). */
    float switch_thumb_progress;
    /* Arc: the live value (props or ER_PROP_ARC_VALUE animation), and the value the last paint used — the
     * pair bounds a value change's damage to the swept sub-arc + the knob's old and new spots. */
    float arc_value;
    float arc_value_start;
    float arc_painted_value;
    int8_t arc_drag_finger;  /**< Finger id currently dragging this arc natively, or -1 when idle.
                                  Ownership is explicit because touches are PER FINGER while this state is
                                  per node: a second finger landing on the same dial must not re-latch the
                                  end or take the value, and releasing a finger that never owned the drag
                                  must not end it. First finger down wins until it lifts. */
    bool arc_drag_low;       /**< RANGE drag: the finger latched onto the LOW end (arc_value_start), not the high one.
                                Latched on touch-down at whichever end was nearer and held for the whole gesture, so a
                                drag never swaps ends when the two values cross. */
    float arc_drag_fraction; /**< Sweep fraction at the last drag sample — the anti-wrap reference. */
    /* Arc: pixels the drawn knob reaches past the layout box on each side (0 when it fits). Folded into
     * the paint bounds, the damage rects and the hit zone, so a knob larger than the ring is never clipped
     * or left unerased. */
    int16_t arc_overhang;
    /* TextInput: its text buffer in the input pool (-1 on any other node), and focus state. */
    int16_t input_slot;
    bool is_focused;
    /* TextInput: its props carry its text, so an edit the props do not take up is undone. */
    bool input_controlled;
    /* TextInput: its props have carried a text, or it has been typed into, so a starting text is no longer
     * applied. */
    bool input_started;
    /* TextInput: it was given its text since an edit's handler was called. */
    bool input_text_set;
    /* Modal: visibility and backdrop color (stored here to avoid growing ERViewProps). */
    uint8_t modal_visible;
    /* Set while a backdrop is on screen. The backdrop covers the whole ROOT, not this node's box, so
     * damage tracking has to know the modal painted further than it measures — and it still has to
     * know that for the one commit that HIDES the modal, when modal_visible is already 0 but the
     * scrim is still on the framebuffer waiting to be erased. */
    uint8_t modal_scrim_shown;
    uint32_t modal_backdrop_color;
    /* Vector (ER_NODE_VECTOR): index into the vector op-tape/paint storage pool, or -1 if none. */
    int16_t vector_slot;
    /* Vector: the live dash offset (props or ER_PROP_VECTOR_DASH_OFFSET animation). */
    float vector_dash_offset;
    /* Vector sub-region damage: when vector_has_dirty, only this node-local rect is damaged on the next
     * commit (instead of the whole node box) — lets an interactive vector update just the changed area. */
    bool vector_has_dirty;
    int16_t vector_dirty_x, vector_dirty_y, vector_dirty_width, vector_dirty_height;
    /* An arc whose two ends both moved: a second node-local rect beside the one above, read only while
     * vector_has_dirty is set. One rect over both ends would take in most of the dial between them. */
    bool arc_has_dirty2;
    int16_t arc_dirty2_x, arc_dirty2_y, arc_dirty2_width, arc_dirty2_height;
    /* Subtree paint bounds (computed coords), refreshed at layout: the union of this node's box and all
     * descendants that can paint outside it. render_tree skips a subtree whose bounds miss the damage,
     * turning the per-commit walk from O(all nodes) into O(nodes near the change). subtree_prunable is
     * false when the bounds may be unreliable (a transform in the subtree), disabling the skip there. */
    int16_t subtree_x, subtree_y, subtree_width, subtree_height;
    bool subtree_prunable;
    /* Whether the bounds above hold for everything under this node, leaving its own transform aside. With
     * a plain translate the whole subtree paints at the bounds moved by it, so render_tree can still skip it. */
    bool subtree_moves_whole;
    /* Whether this node or any descendant has a transform that needs the capture path (rotate, scale, 3D),
     * refreshed with the bounds above. Unlike subtree_prunable it counts the children of a clipping node
     * too: the occlusion cull reads it, and an occluded walk cannot record a captured node's transformed
     * footprint wherever in the subtree that node sits. */
    bool subtree_complex_transform;
    /* Set for the one commit that follows an overflow clip/unclip on this node. What the toggle
     * changes is whether DESCENDANTS may paint outside this box, which the damage pre-pass — which
     * measures every node by its own rect — cannot otherwise see, so the pre-pass damages the
     * post-layout subtree bounds as well (the pre-change ones were banked when the prop was set). */
    bool overflow_toggled;
    /* Set for the one commit that follows a change of this node's opacity or z-index. The whole subtree
     * is drawn at the new alpha or stacking order, so the damage pre-pass adds what the descendants
     * paint outside this box. */
    bool subtree_restyled;
    /* An ancestor changed since the last commit, so this node may have moved with it. Set by the damage
     * pre-pass, cleared by the flag sweep. */
    bool ancestor_changed;
    union
    {
        ERViewProps view;
        ERTextProps text;
        ERImageProps image;
        ERActivityIndicatorProps activity_indicator;
        ERSwitchProps switch_props;
        ERArcProps arc;
        ERTextInputProps text_input;
    } props;
};

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Looks up a node by tag in the static pool.
 *
 * @param[in] tag  Pool tag (index) to look up.
 *
 * @return Pointer to the node if the tag is valid and the node is in use, otherwise NULL.
 */
ERNode* er_get_node(uint16_t tag);

/**
 * @brief A TextInput's text buffer, ER_TEXT_MAX + 1 bytes.
 *
 * @param[in] node  A TextInput node.
 *
 * @return The buffer.
 */
char* er_input_text(const ERNode* node);

/**
 * @brief The serial after this one. It skips 0 when it wraps, so a zeroed ERNodeRef never matches a node.
 *
 * @param[in] serial  The current serial.
 *
 * @return The next serial, never 0.
 */
static inline uint32_t er_node_next_serial(uint32_t serial)
{
    return serial == UINT32_MAX ? 1U : serial + 1U;
}

/**
 * @brief Returns the current scene root node.
 *
 * @return Root node, or NULL if no root is set.
 */
ERNode* er_get_root_node(void);

/**
 * @brief Cursor over a parent's children in PAINT order: ascending zIndex, append order within one zIndex.
 *
 * This DEFINES the relationship between paint order and hit order: the compositor paints children in cursor
 * order and hit-testing walks the same order keeping the LAST hit, so the topmost drawn node is the one a
 * touch lands on. Both go through this one implementation because any divergence — stability, the
 * er_get_node() NULL fallback, which children are skipped — silently sends touches to a node other than the
 * one on top, which looks like a plausible UI rather than a crash.
 *
 * It walks the sibling list in place, so neither recursive walk keeps a per-level array of child tags on the
 * stack. A walk ends at the first sibling tag that does not resolve.
 */
typedef struct
{
    const ERNode* parent; /**< Node whose children are walked. */
    ERNode* node;         /**< Current child; NULL once the walk is done. */
    int16_t z_index;      /**< zIndex being walked. */
    bool mixed_z;         /**< The children use more than one zIndex. */
} ERChildCursor;

/**
 * @brief Starts a paint-order walk over a parent's children.
 *
 * @param[out] cursor  Cursor to initialize.
 * @param[in]  parent  Node whose children are walked.
 *
 * @return The first child in paint order, or NULL when there is none.
 */
ERNode* er_child_first(ERChildCursor* cursor, const ERNode* parent);

/**
 * @brief Advances a paint-order walk.
 *
 * @param[in,out] cursor  Cursor from er_child_first().
 *
 * @return The next child in paint order, or NULL when the walk is done.
 */
ERNode* er_child_next(ERChildCursor* cursor);

/**
 * @brief True when @p node confines its descendants' paint to its own box.
 *
 * Either an explicit clipping overflow, or a node type that always scrolls its content behind a
 * viewport. The scissor render_tree pushes, the subtree paint bounds, how far a descendant's damage may
 * reach and which touches the children can take must agree exactly, so they all ask here rather than
 * each spelling the predicate out.
 */
bool er_node_clips_children(const ERNode* node);

/**
 * @brief The width of each edge of a node's border, which layout keeps its children inside.
 *
 * @param[in] node  Any node.
 *
 * @return The four widths, each >= 0; all zero for a node type that draws no view border.
 */
ERPadding er_node_border_insets(const ERNode* node);

/**
 * @brief The size of a scroller's viewport: its box inside its border.
 *
 * @param[in]  node          ScrollView or FlatList node.
 * @param[out] out_width     Viewport width in pixels.
 * @param[out] out_height    Viewport height in pixels.
 */
void er_scroll_viewport_size(const ERNode* node, int* out_width, int* out_height);

/**
 * @brief Narrows a clipping node's box to the rect its children are cut to: the inside of its border.
 *
 * Each edge moves in by that edge's border width. The scissor render_tree pushes, the occlusion tests,
 * the damage clip and the hit test all take the rect from here, for the reason given on
 * er_node_clips_children().
 *
 * @param[in]     node                                  Node that clips its children.
 * @param[in,out] rect_x,rect_y,rect_width,rect_height  Its box on the way in, the children's clip on the way out.
 */
void er_node_inset_child_clip(const ERNode* node, int* rect_x, int* rect_y, int* rect_width, int* rect_height);

/**
 * @brief Whether a point lies where a clipping node's children are painted.
 *
 * That is the rect from er_node_inset_child_clip(), less what its rounded corners cut away.
 *
 * @param[in] node                             Node that clips its children.
 * @param[in] box_x,box_y                      Its box origin, in the space the point is in.
 * @param[in] box_width,box_height             Its box size.
 * @param[in] point_x,point_y                  Point to test.
 *
 * @return true when a child can be showing at the point.
 */
bool er_node_child_clip_contains(
    const ERNode* node, int box_x, int box_y, int box_width, int box_height, int point_x, int point_y);

/**
 * @brief Marks a node and all ancestors dirty, recording a content change.
 *
 * Also advances the global content generation, which invalidates the compositor's fade cache
 * (the cache of a composited subtree reused across frames of a pure opacity animation).
 *
 * @param[in,out] node  Node whose ancestor chain should be invalidated.
 */
void er_mark_dirty_upward(ERNode* node);

/**
 * @brief Marks a node and all ancestors dirty WITHOUT recording a content change.
 *
 * For repaints where the subtree's rendered content is unchanged and only its blend changes —
 * today that is exactly an animated opacity value being applied. Keeping the content generation
 * stable lets the fade cache reuse the composited subtree and only re-blend at the new alpha.
 *
 * @param[in,out] node  Node whose ancestor chain should be invalidated.
 */
void er_mark_dirty_upward_visual(ERNode* node);

/**
 * @brief Marks a node dirty after its own composited opacity changed.
 *
 * Visual-only for the node's own fade cache, but a content change to an ancestor's: the ancestor's cache
 * holds this node at its old alpha.
 *
 * @param[in,out] node  Node whose opacity changed.
 */
void er_mark_dirty_upward_opacity(ERNode* node);

/**
 * @brief Requests layout on the next er_commit() for the subtree a change at @p node can move.
 *
 * For subsystems outside the compositor whose state change moves a computed rect — e.g. an Arc value
 * animation repositioning its anchored knob child.
 *
 * @param[in] node  Node the change is at.
 */
void er_request_layout_pass(ERNode* node);

/**
 * @brief Requests a refresh of the cached subtree paint bounds on the next er_commit().
 *
 * For subsystems whose state change alters what a node can paint outside its computed box — today an
 * animation adding or removing a transform — without moving any rect, so a layout pass would be
 * wasted but the cached bounds and their prune flag are stale.
 */
void er_request_subtree_bounds_pass(void);

/**
 * @brief Whether a node is a TextInput whose height, left unset, follows its lines of text.
 *
 * @param[in] node  Any node.
 */
bool er_text_input_grows(const ERNode* node);

/**
 * @brief The height a multiline TextInput needs to show every line of its text.
 *
 * @param[in] node       The TextInput.
 * @param[in] box_width  The width of its box, or 0 when unknown: lines then break at line breaks alone.
 *
 * @return The height in pixels, its border and padding included.
 */
int er_text_input_content_height(const ERNode* node, int box_width);

#endif
