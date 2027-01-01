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

#ifndef EMBEDDED_REACT_ER_SCENE_H
#define EMBEDDED_REACT_ER_SCENE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* The baked bitmap-font format (ERBitmapFont / ERGlyphInfo). This is a public contract: the build-time
 * font converter emits ERBitmapFont structs and er_font_register() hands them to the engine — the font
 * analog of the premultiplied-ARGB8888 buffer er_image_load() takes. */
#include "er_font.h"

/* The pool sizes: ERUI_MAX_NODES, ERUI_MAX_DAMAGE_RECTS and the per-node vector storage caps below among them. */
#include "er_pools.h"

#ifdef __cplusplus
extern "C"
{

#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Sentinel value for layout fields that were not specified by the caller ("auto").
 *
 * Assign this to any int16_t layout field in ERProps to let the layout engine derive
 * the value automatically (e.g. size from flex grow, margin/padding from shorthand).
 */
#define ER_LAYOUT_AUTO INT16_MIN

/**
 * @brief Degrees to radians, and back.
 *
 * Every angle-valued prop on this ABI (transform rotate, gradient_angle, the Arc widget's sweep) is in
 * DEGREES, so the conversion runs in both directions across the boundary: a host or language binding
 * converts an incoming radian angle to the degrees the prop stores, and the engine converts back to
 * radians to evaluate it. Defined once because the two have to be exact inverses — a hand-written
 * PI/180 on one side and 180/PI on the other lets an angle drift by round-tripping.
 */
#define ER_DEG2RAD 0.017453292519943295f
#define ER_RAD2DEG 57.29577951308232f

/** @brief Maximum length of a TextInput's text, excluding the null terminator. A Text node's has no limit. */
#define ER_TEXT_MAX 255

/** @brief The largest font size text is drawn at, in pixels. A larger request draws at this one. */
#define ER_FONT_SIZE_MAX 500

/** @brief Maximum length of a font family's name, excluding the null terminator. */
#define ER_FONT_FAMILY_MAX 31

/** @brief Maximum length of ERProps::image_name, excluding the null terminator. */
#define ER_IMAGE_NAME_MAX 63

/** @brief Maximum length of ERProps::placeholder, excluding the null terminator. */
#define ER_PLACEHOLDER_MAX 63

/**
 * @brief Upper bound on the display buffer count accepted by er_set_display_buffer_count().
 *
 * The engine stores per-buffer damage “debt” slots in a fixed-size array, so this caps the maximum supported buffer
 * count. Real page-flip hardware uses 2 (double buffer) or 3 (triple buffer); the default remains 1.
 */
#ifndef ERUI_MAX_DISPLAY_BUFFERS
#define ERUI_MAX_DISPLAY_BUFFERS 4
#endif

/**
 * @brief Maximum disjoint dirty rectangles the engine tracks per commit (see er_get_dirty_rects()).
 *
 * Damage beyond this budget is merged into whichever tracked rect wastes the least area, degrading
 * gracefully toward a single bounding box — coverage is never dropped. Saturation is what turns a
 * screen of small scattered updates (a grid of dials, each damaging only its swept sub-arc) into a
 * near-full repaint, because the merged box then also becomes the clip a vector node rasterizes
 * against. Raise it for many small independent widgets that could each draw at the same time; lower it
 * on a tight board — the engine keeps 2 + ERUI_MAX_DISPLAY_BUFFERS sets, so each rect of budget costs
 * 6 * sizeof(ERRect) of .bss. Its default comes from the profile (er_pools.h).
 *
 * ERUI_MAX_NODES, the scene-graph node pool size, is part of the ABI too: a compiled (Flow B) app checks its
 * node count against it at build time.
 */

/**
 * @brief The engine ABI level a Flow B package is checked against, and the oldest one this engine still runs.
 *
 * Bump ER_ABI when a prop, node type, event, animated property or enum value is added. Raise ER_ABI_MIN when
 * one is removed or changes meaning. The prop ids a package names are listed in runtime/erb_props.c.
 */
#define ER_ABI 15
#define ER_ABI_MIN 14

    /*----------------------------------------------------------------------------------------------------------------------
     - Types
     ---------------------------------------------------------------------------------------------------------------------*/

    /** @brief Opaque scene graph node. Obtain via er_node_create(). */
    typedef struct ERNode ERNode;

    /**
     * @brief A reference to one node that stops resolving once that node is destroyed.
     *
     * A tag alone is a pool slot, and a destroyed node's slot is handed to the next node created — possibly by
     * the very handler that destroyed it. Held across app code, a tag can name a node that was never involved.
     * An ERNode* has the same problem. Hold one of these instead, and resolve it with er_node_deref() each time.
     * A zeroed reference resolves to nothing.
     *
     * Serials are 32 bits and wrap after 2^32 creations, so a reference is for holding across callbacks, not
     * for keeping: only a reference that outlived that many creations could match a later node.
     */
    typedef struct
    {
        uint16_t tag;
        uint32_t serial;
    } ERNodeRef;

    /**
     * @brief The engine's pool and buffer sizes, as this build was configured. A Flow B package's needs are
     *        checked against them at load.
     */
    typedef struct
    {
        uint16_t nodes;            /**< ERUI_MAX_NODES. */
        uint16_t vector_nodes;     /**< ERUI_MAX_VECTOR_NODES. */
        uint16_t animation_values; /**< ERUI_MAX_ANIMATION_VALUES. */
        uint16_t animations;       /**< ERUI_MAX_ANIMATIONS. */
        uint16_t animation_groups; /**< ERUI_MAX_ANIMATION_GROUPS. */
        uint16_t value_bindings;   /**< ERUI_MAX_VALUE_BINDINGS: node properties one animated value drives. */
        uint16_t group_entries;    /**< ERUI_MAX_GROUP_ENTRIES. */
        uint16_t images;           /**< ERUI_MAX_IMAGE_REGISTRY. */
        uint16_t font_families;    /**< Font families the registry holds. */
        uint16_t font_sizes;       /**< Sizes the registry holds per family. */
        uint16_t text_inputs;      /**< ERUI_MAX_TEXT_INPUTS. */
        uint16_t opacity_depth;    /**< ERUI_MAX_OPACITY_DEPTH for each render worker. */
        uint16_t transform_width;  /**< ERUI_TRANSFORM_WIDTH, or 0 in a build that can't rotate or scale. */
        uint16_t transform_height; /**< ERUI_TRANSFORM_HEIGHT, or 0 in a build that can't rotate or scale. */
        uint16_t vector_tape;      /**< ERUI_MAX_VECTOR_TAPE. */
        uint16_t vector_paints;    /**< ERUI_MAX_VECTOR_PAINTS. */
        uint16_t vector_gradients; /**< ERUI_MAX_VECTOR_GRADIENTS. */
    } ERPoolLimits;

    /**
     * @brief Axis-aligned rectangle used for clipping and layout.
     */
    typedef struct ERRect
    {
        int x;      /**< Left edge in pixels. */
        int y;      /**< Top edge in pixels. */
        int width;  /**< Width in pixels. */
        int height; /**< Height in pixels. */
    } ERRect;

    /**
     * @brief Supported node types, mirroring core React Native primitives.
     */
    typedef enum
    {
        ER_NODE_VIEW = 0,           /**< Generic container (View). */
        ER_NODE_TEXT,               /**< Text label (Text). */
        ER_NODE_IMAGE,              /**< Bitmap image (Image). */
        ER_NODE_SCROLL_VIEW,        /**< Scrollable container (ScrollView). */
        ER_NODE_FLAT_LIST,          /**< Virtualised list (FlatList). */
        ER_NODE_PRESSABLE,          /**< Touchable area (Pressable). */
        ER_NODE_TEXT_INPUT,         /**< Single-line text input (TextInput). */
        ER_NODE_ACTIVITY_INDICATOR, /**< Spinning activity indicator. */
        ER_NODE_SWITCH,             /**< Boolean toggle switch. */
        ER_NODE_MODAL,              /**< Full-screen modal overlay. */
        ER_NODE_VECTOR,             /**< Vector graphics surface (Svg): rasterized path op-tape. */
        ER_NODE_ARC,                /**< Native arc widget (Arc): analytic track + value indicator + knob. */
    } ERNodeType;

    /*
     * Vector node contract (ER_NODE_VECTOR). A vector node carries a flat float "op-tape" plus a paint
     * table; the JS/SVG layer compiles its shapes into this form and the engine rasterizes it. The JS
     * mirror of these opcodes must stay in sync. Tape coordinates are node-local pixels; each op is an
     * opcode float followed by a fixed argument count:
     *   ER_VECTOR_OP_SHAPE  paint_index            begin a shape; following path ops use paints[index]
     *   ER_VECTOR_OP_MOVE   x y                     start a subpath
     *   ER_VECTOR_OP_LINE   x y                     line to
     *   ER_VECTOR_OP_QUAD   cx cy x y               quadratic bezier
     *   ER_VECTOR_OP_CUBIC  c1x c1y c2x c2y x y     cubic bezier
     *   ER_VECTOR_OP_ARC    cx cy r a0 a1 ccw       circular arc (radians, clockwise-from-+X; ccw!=0 reverses)
     *   ER_VECTOR_OP_CLOSE                          close the current subpath
     *   ER_VECTOR_OP_MASK   kind count              put a clip or mask over the shapes after it
     *   ER_VECTOR_OP_DASH   dash gap                add a dash and the gap after it to this shape's stroke
     *   ER_VECTOR_OP_DASH_OFFSET offset scale       how far into its dashes this shape's stroke starts
     *   ER_VECTOR_OP_IMAGE  id alpha a b c d e f    draw a registered image
     *   ER_VECTOR_OP_REPEAT count columns rows kind x y ux uy vx vy  repeat the shapes after it in tiles
     *
     * A shape with an ER_VECTOR_OP_DASH in its run is stroked in dashes that follow the path's length, each
     * one capped by the paint's cap. Up to ER_VECTOR_DASH_MAX of them make the pattern, which repeats. The
     * stroke starts `offset + scale * the node's dash offset` into it (ER_PROP_VECTOR_DASH_OFFSET), so a
     * scale of 0 leaves the shape out of the node's animated offset. A pattern of no length draws solid.
     *
     * ER_VECTOR_OP_MASK takes the next `count` shapes out of the drawing and makes a mask of them. It adds to
     * the masks already in force, and a shape after it is drawn only where every one of them lets it through.
     * ER_VECTOR_MASK_NONE (with a count of 0) lifts them all. A mask of no shapes lets nothing through.
     *   ER_VECTOR_MASK_CLIP       inside any of its shapes' fills, by each paint's fill rule
     *   ER_VECTOR_MASK_LUMINANCE  its shapes painted in order; the luminance of the result, times its alpha
     *   ER_VECTOR_MASK_ALPHA      its shapes painted in order; the alpha of the result
     *
     * ER_VECTOR_OP_IMAGE draws the image registered as ER_VECTOR_IMAGE_PREFIX followed by `id` in six lowercase
     * hex digits, in order with the shapes around it and under the masks in force. The matrix (a b c d e f)
     * maps its pixels to the tape, and `alpha` (0 to 1) fades it. An image that is not registered draws nothing.
     *
     * ER_VECTOR_OP_REPEAT takes the next `count` shapes and images as a tile and draws them `columns` by `rows`
     * times: where they are, and moved by `column * (ux, uy) + row * (vx, vy)` for every other column and row.
     *   ER_VECTOR_REPEAT_MERGED  each shape's copies are drawn together, as one shape, before the next shape's: for
     *                            copies that do not overlap, so ones that touch leave no seam
     *   ER_VECTOR_REPEAT_CUT     copy by copy, each drawn only inside its own tile: the parallelogram at (x, y),
     *                            moved the same way, with sides (ux, uy) and (vx, vy)
     *   ER_VECTOR_REPEAT_APART   copy by copy, uncut, each drawn whole over the ones before it
     * A drawing's repeats copy at most ER_VECTOR_REPEAT_MAX shapes and images in all, each counted as `count` times
     * its copies. One past that, or with a `columns` or `rows` that is not a whole number from 1, draws its tile once,
     * where it is. Any other kind is merged.
     */
#define ER_VECTOR_OP_SHAPE 0.0f
#define ER_VECTOR_OP_MOVE 1.0f
#define ER_VECTOR_OP_LINE 2.0f
#define ER_VECTOR_OP_QUAD 3.0f
#define ER_VECTOR_OP_CUBIC 4.0f
#define ER_VECTOR_OP_ARC 5.0f
#define ER_VECTOR_OP_CLOSE 6.0f
#define ER_VECTOR_OP_MASK 7.0f
#define ER_VECTOR_OP_DASH 8.0f
#define ER_VECTOR_OP_DASH_OFFSET 9.0f
#define ER_VECTOR_OP_IMAGE 10.0f
#define ER_VECTOR_OP_REPEAT 11.0f

#define ER_VECTOR_DASH_MAX 8       /**< Dash and gap pairs in one shape's pattern. */
#define ER_VECTOR_REPEAT_MAX 16384 /**< Shapes and images a drawing's repeat ops copy in all. */

#define ER_VECTOR_IMAGE_PREFIX "svg-image-" /**< Starts the name an image op's image is registered under. */
#define ER_VECTOR_IMAGE_ID_MAX 0xFFFFFF     /**< The largest image id: six hex digits, exact in a float. */

#define ER_VECTOR_REPEAT_MERGED 0
#define ER_VECTOR_REPEAT_CUT 1
#define ER_VECTOR_REPEAT_APART 2

#define ER_VECTOR_MASK_NONE 0
#define ER_VECTOR_MASK_CLIP 1
#define ER_VECTOR_MASK_LUMINANCE 2
#define ER_VECTOR_MASK_ALPHA 3
#define ER_VECTOR_MASK_GROUPS_MAX 4  /**< Masks in force at once. */
#define ER_VECTOR_MASK_SHAPES_MAX 16 /**< Shapes across the masks in force. */

#define ER_VECTOR_CAP_BUTT 0
#define ER_VECTOR_CAP_ROUND 1
#define ER_VECTOR_CAP_SQUARE 2
#define ER_VECTOR_JOIN_MITER 0
#define ER_VECTOR_JOIN_ROUND 1
#define ER_VECTOR_JOIN_BEVEL 2
#define ER_VECTOR_FILL_NONZERO 0
#define ER_VECTOR_FILL_EVENODD 1

    /**
     * @brief Paint for one vector shape. Colors are exact uint32 ARGB8888 (never floats — a 32-bit
     *        float cannot hold a 32-bit color losslessly).
     */
    typedef struct
    {
        uint32_t fill;         /**< Fill ARGB8888; alpha 0 => no fill. */
        uint32_t stroke;       /**< Stroke ARGB8888; alpha 0 => no stroke. */
        float stroke_width;    /**< Stroke width in px; <= 0 => no stroke. */
        float miter;           /**< Miter limit; <= 0 => default 4. */
        uint8_t cap;           /**< ER_VECTOR_CAP_*. */
        uint8_t join;          /**< ER_VECTOR_JOIN_*. */
        uint8_t fill_rule;     /**< ER_VECTOR_FILL_*. */
        int16_t fill_gradient; /**< 1-based index into the gradient table for the FILL (0 = solid). ERUI_GRADIENT. */
        int16_t
            stroke_gradient; /**< 1-based index into the gradient table for the STROKE (0 = solid). ERUI_GRADIENT. */
    } ERVectorPaint;

    /**
     * @brief Main-axis direction for a flex container.
     */
    typedef enum
    {
        ER_FLEX_COLUMN = 0,         /**< Children stacked top-to-bottom (default). */
        ER_FLEX_ROW = 1,            /**< Children laid out left-to-right. */
        ER_FLEX_ROW_REVERSE = 2,    /**< Children laid out right-to-left. */
        ER_FLEX_COLUMN_REVERSE = 3, /**< Children stacked bottom-to-top. */
    } ERFlexDirection;

    /**
     * @brief Cross-axis alignment for flex items.
     */
    typedef enum
    {
        ER_ALIGN_AUTO = 0,       /**< Inherit from parent's align_items (align_self default). */
        ER_ALIGN_STRETCH = 1,    /**< Stretch to fill cross-axis (align_items default). */
        ER_ALIGN_FLEX_START = 2, /**< Align to the start of the cross-axis. */
        ER_ALIGN_CENTER = 3,     /**< Center on the cross-axis. */
        ER_ALIGN_FLEX_END = 4,   /**< Align to the end of the cross-axis. */
    } ERFlexAlign;

    /**
     * @brief Main-axis distribution of space among flex items.
     */
    typedef enum
    {
        ER_JUSTIFY_FLEX_START = 0,    /**< Pack items toward the start (default). */
        ER_JUSTIFY_CENTER = 1,        /**< Center items along the main axis. */
        ER_JUSTIFY_FLEX_END = 2,      /**< Pack items toward the end. */
        ER_JUSTIFY_SPACE_BETWEEN = 3, /**< Equal space between items; none at edges. */
        ER_JUSTIFY_SPACE_AROUND = 4,  /**< Equal space around each item. */
        ER_JUSTIFY_SPACE_EVENLY = 5,  /**< Equal space between items and at edges. */
    } ERFlexJustify;

    /**
     * @brief Cross-axis distribution of wrap lines within a multi-line flex container.
     *
     * Mirrors React Native / Yoga `alignContent`. Has no effect on a single-line (nowrap)
     * container or when the lines already fill the container's cross size. Default is
     * ER_ALIGN_CONTENT_FLEX_START (Yoga's default).
     */
    typedef enum
    {
        ER_ALIGN_CONTENT_FLEX_START = 0,    /**< Pack lines toward the cross-start (default). */
        ER_ALIGN_CONTENT_FLEX_END = 1,      /**< Pack lines toward the cross-end. */
        ER_ALIGN_CONTENT_CENTER = 2,        /**< Center lines on the cross axis. */
        ER_ALIGN_CONTENT_STRETCH = 3,       /**< Grow each line equally to fill the cross size. */
        ER_ALIGN_CONTENT_SPACE_BETWEEN = 4, /**< Equal space between lines; none at the edges. */
        ER_ALIGN_CONTENT_SPACE_AROUND = 5,  /**< Equal space around each line. */
    } ERAlignContent;

    /**
     * @brief Line-wrapping behaviour for flex containers.
     */
    typedef enum
    {
        ER_WRAP_NOWRAP = 0,       /**< All items on one line; may overflow (default). */
        ER_WRAP_WRAP = 1,         /**< Items wrap onto additional lines as needed. */
        ER_WRAP_WRAP_REVERSE = 2, /**< Items wrap onto additional lines in reverse. */
    } ERFlexWrap;

    /**
     * @brief Position type for a node within its parent.
     */
    typedef enum
    {
        ER_POSITION_RELATIVE = 0, /**< In-flow; left/top/right/bottom offset from flex position. */
        ER_POSITION_ABSOLUTE = 1, /**< Out of flow; positioned against the parent's padding box. */
    } ERPositionType;

    /**
     * @brief Display mode controlling whether a node participates in layout and rendering.
     */
    typedef enum
    {
        ER_DISPLAY_FLEX = 0, /**< Node participates in layout (default). */
        ER_DISPLAY_NONE = 1, /**< Node and its entire subtree are excluded from layout, render, and hit-testing. */
    } ERDisplayMode;

    /**
     * @brief Overflow behaviour controlling how a node clips its content.
     */
    typedef enum
    {
        ER_OVERFLOW_VISIBLE = 0, /**< Content renders beyond node bounds (default). */
        ER_OVERFLOW_HIDDEN = 1,  /**< Content and hit-testing are clipped to node bounds. */
        ER_OVERFLOW_SCROLL = 2,  /**< Content clipped; scroll offset applied by ScrollView. */
    } EROverflow;

    /**
     * @brief How an Image node scales its source bitmap to fill the computed layout rect.
     *
     * Mirrors React Native's Image resizeMode prop.
     */
    typedef enum
    {
        ER_RESIZE_COVER = 0,   /**< Scale to fill, cropping the longer axis from the centre (default). */
        ER_RESIZE_CONTAIN = 1, /**< Scale to fit, letterboxing if aspect ratios differ. */
        ER_RESIZE_STRETCH = 2, /**< Stretch to exactly fill the layout rect, ignoring aspect ratio. */
        ER_RESIZE_REPEAT = 3,  /**< Tile at the image's original pixel size. */
        ER_RESIZE_CENTER = 4,  /**< Display at original size, centred; clip to bounds if larger. */
    } ERResizeMode;

    /**
     * @brief Controls which parts of a node and its subtree can receive pointer events.
     */
    typedef enum
    {
        ER_POINTER_EVENTS_AUTO = 0,     /**< Node and subtree participate in hit-testing (default). */
        ER_POINTER_EVENTS_NONE = 1,     /**< Neither this node nor its children receive touch events. */
        ER_POINTER_EVENTS_BOX_ONLY = 2, /**< Only this node is hittable; children are transparent to touches. */
        ER_POINTER_EVENTS_BOX_NONE = 3, /**< This node is transparent to touches; children are hittable. */
    } ERPointerEvents;

    /**
     * @brief Horizontal alignment of text lines within the layout rectangle.
     */
    typedef enum
    {
        ER_TEXT_ALIGN_LEFT = 0,   /**< Left-align each line (default). */
        ER_TEXT_ALIGN_CENTER = 1, /**< Centre each line horizontally. */
        ER_TEXT_ALIGN_RIGHT = 2,  /**< Right-align each line. */
    } ERTextAlign;

    /**
     * @brief Ellipsis placement when text is truncated by number_of_lines.
     */
    typedef enum
    {
        ER_TEXT_ELLIPSIZE_TAIL = 0, /**< Truncate the end and append '…' (default). */
        ER_TEXT_ELLIPSIZE_CLIP = 3, /**< Clip at boundary without any ellipsis. */
    } ERTextEllipsize;

    /**
     * @brief Decoration line drawn over or under rendered glyphs.
     */
    typedef enum
    {
        ER_TEXT_DECORATION_NONE = 0,         /**< No decoration (default). */
        ER_TEXT_DECORATION_UNDERLINE = 1,    /**< Underline drawn one pixel below the baseline. */
        ER_TEXT_DECORATION_LINE_THROUGH = 2, /**< Strikethrough drawn at mid-cap height. */
    } ERTextDecoration;

    /**
     * @brief Font style applied to rendered glyphs.
     *
     * ER_FONT_STYLE_ITALIC produces a synthetic slant (horizontal shear) because the built-in
     * font blob does not ship a separate italic face.  The effect is a per-row rightward shift
     * proportional to distance from the glyph bottom, giving an ~11° slant.
     */
    typedef enum
    {
        ER_FONT_STYLE_NORMAL = 0, /**< Upright glyphs (default). */
        ER_FONT_STYLE_ITALIC = 1, /**< Synthetic italic via horizontal shear. */
    } ERFontStyle;

    /**
     * @brief Stroke pattern applied to rendered border edges.
     */
    typedef enum
    {
        ER_BORDER_SOLID = 0,  /**< Continuous solid border (default). */
        ER_BORDER_DASHED = 1, /**< Alternating filled and empty dashes (8 px on, 6 px off). */
        ER_BORDER_DOTTED = 2, /**< Small filled dots at regular intervals (3 px on, 3 px off). */
    } ERBorderStyle;

    /**
     * @brief Knob drawn at the value end of an Arc node's indicator (ER_NODE_ARC).
     */
    typedef enum
    {
        ER_ARC_KNOB_NONE = 0,   /**< No knob (default). */
        ER_ARC_KNOB_CIRCLE = 1, /**< Filled circle with an optional border (the Switch-thumb pattern). */
        ER_ARC_KNOB_IMAGE = 2,  /**< Registered image (ERProps::image_name) centred on the value point. */
        ER_ARC_KNOB_CHILD = 3,  /**< The node's FIRST child is positioned by the engine so its centre sits on
                                     the value point — an escape hatch for arbitrary knob content. */
    } ERArcKnob;

    /**
     * @brief Stroke cap shape at both ends of an Arc node's track and indicator (ER_NODE_ARC).
     */
    typedef enum
    {
        ER_ARC_CAP_BUTT = 0,  /**< Flat ends on the boundary rays (default). */
        ER_ARC_CAP_ROUND = 1, /**< Semicircular ends extending half the width past each boundary ray. */
    } ERArcCap;

/** @brief Maximum number of color stops in a View-background gradient (stored in every node's props). */
#define ER_GRADIENT_MAX_STOPS 4

/** @brief Maximum number of color stops in a VECTOR gradient. Larger than the View cap (vector gradients
 *         live in the small per-node vector pool, not in every node), and the baker downsamples beyond it. */
#define ER_VECTOR_GRADIENT_MAX_STOPS 8

/** @brief Maximum number of inline text spans in a Text node. */
#define ER_TEXT_MAX_SPANS 4

/** @brief Maximum length of a single text span's content, excluding the null terminator. */
#define ER_SPAN_TEXT_MAX 63

    /*
     * Per-node vector STORAGE caps — how much of an er_node_set_vector_ops() call the engine keeps. Anything
     * past them is truncated (with a diagnostics warning naming the pool). They are part of the ABI rather
     * than an engine detail because a caller marshals into them: a bridge or a language binding sizes its own
     * staging buffers from these, and one that stages LESS truncates the op-tape before the engine ever sees
     * it — a shape silently missing from the drawing, with the engine's own cap never reached. They are
     * ERUI_MAX_VECTOR_TAPE, ERUI_MAX_VECTOR_PAINTS and ERUI_MAX_VECTOR_GRADIENTS, sized by the profile
     * (er_pools.h), so a consumer derives rather than guesses.
     */

    /**
     * @brief Type of gradient fill applied to a View-family node background.
     *
     * Requires ERUI_GRADIENT to be non-zero at build time. When ERUI_GRADIENT is 0 the
     * gradient_type field is stored but has no rendering effect; background_color is used
     * instead. ER_GRADIENT_RADIAL additionally requires ERUI_GRADIENT_RADIAL.
     */
    typedef enum
    {
        ER_GRADIENT_NONE = 0,   /**< No gradient — background_color is used (default). */
        ER_GRADIENT_LINEAR = 1, /**< Linear gradient at a configurable angle. */
        ER_GRADIENT_RADIAL = 2, /**< Radial gradient from the rect centre outward (requires ERUI_GRADIENT_RADIAL). */
        ER_GRADIENT_CONIC = 3,  /**< Conic/angular gradient (VECTOR fills only; requires ERUI_GRADIENT_CONIC). */
    } ERGradientType;

    /**
     * @brief The corner a linear View gradient runs to.
     *
     * A corner direction follows the box: the two other corners share the middle colour whatever the aspect
     * ratio, as CSS `to bottom right` does. It is resolved from the laid-out size, so gradient_angle is ignored.
     */
    typedef enum
    {
        ER_GRADIENT_CORNER_NONE = 0,         /**< gradient_angle sets the direction (default). */
        ER_GRADIENT_CORNER_TOP_RIGHT = 1,    /**< From the bottom left to the top right. */
        ER_GRADIENT_CORNER_BOTTOM_RIGHT = 2, /**< From the top left to the bottom right. */
        ER_GRADIENT_CORNER_BOTTOM_LEFT = 3,  /**< From the top right to the bottom left. */
        ER_GRADIENT_CORNER_TOP_LEFT = 4,     /**< From the bottom right to the top left. */
    } ERGradientCorner;

    /**
     * @brief One color stop in a gradient.
     *
     * Stops should be ordered by ascending position. The gradient is extrapolated with the
     * first stop's color below stops[0].position and the last stop's color above the last
     * stop's position.
     */
    typedef struct
    {
        uint32_t color; /**< Stop color in straight-alpha ARGB8888. */
        float position; /**< Stop position along the gradient axis [0.0–1.0]. */
    } ERGradientStop;

    /**
     * @brief A gradient fill for a vector shape (referenced by ERVectorPaint.fill_gradient, 1-based).
     *
     * Unlike the View-background gradient (angle within the node box), a vector gradient uses explicit SVG
     * axis geometry in op-tape (node-local) coordinates; the rasterizer offsets it by the node origin. A
     * linear gradient runs along the axis (ax,ay)->(bx,by); a radial gradient is centred at (ax,ay) with
     * radius r; a conic/angular gradient is centred at (ax,ay) and sweeps by angle from a start angle r
     * (radians, clockwise from the top). Requires ERUI_GRADIENT (radial/conic additionally require
     * ERUI_GRADIENT_RADIAL / ERUI_GRADIENT_CONIC).
     */
    typedef struct
    {
        uint8_t type;                                       /**< ERGradientType: LINEAR, RADIAL, or CONIC. */
        uint8_t stop_count;                                 /**< Stop count [2–ER_VECTOR_GRADIENT_MAX_STOPS]. */
        ERGradientStop stops[ER_VECTOR_GRADIENT_MAX_STOPS]; /**< Color stops, ascending position. */
        float ax;                                           /**< Linear: axis start x. Radial/Conic: centre x. */
        float ay;                                           /**< Linear: axis start y. Radial/Conic: centre y. */
        float bx;                                           /**< Linear: axis end x. Radial/Conic: unused. */
        float by;                                           /**< Linear: axis end y. Radial/Conic: unused. */
        float r; /**< Radial: radius. Conic: start angle (rad). Linear: unused. */
    } ERVectorGradient;

    /**
     * @brief Gesture responder query types used with er_responder_query_set().
     *
     * Capture queries (root→leaf) are evaluated before bubble queries (leaf→root).
     * The first node whose callback returns true claims the gesture responder.
     */
    typedef enum
    {
        ER_QUERY_START_SHOULD_SET = 0,         /**< Bubble: claim on touch-down. */
        ER_QUERY_START_SHOULD_SET_CAPTURE = 1, /**< Capture: claim on touch-down (wins over bubble). */
        ER_QUERY_MOVE_SHOULD_SET = 2,          /**< Bubble: claim on touch-move. */
        ER_QUERY_MOVE_SHOULD_SET_CAPTURE = 3,  /**< Capture: claim on touch-move (wins over bubble). */
        ER_QUERY_TERMINATION_REQUEST = 4,      /**< Can the current responder be taken? Return true to yield. */
    } ERResponderQuery;

    /** @brief Number of ERResponderQuery values; used to size the per-node query handler array. */
#define ER_RESPONDER_QUERY_COUNT 5U

    /**
     * @brief Animatable node properties.
     */
    typedef enum
    {
        ER_PROP_OPACITY = 0,        /**< Transparency (0.0–1.0); View family, Text, Image and TextInput. */
        ER_PROP_TRANSLATE_X,        /**< Horizontal translation in pixels. */
        ER_PROP_TRANSLATE_Y,        /**< Vertical translation in pixels. */
        ER_PROP_SCALE_X,            /**< Horizontal scale factor. */
        ER_PROP_SCALE_Y,            /**< Vertical scale factor. */
        ER_PROP_ROTATE_Z,           /**< Rotation around the Z axis in degrees. */
        ER_PROP_ROTATE_X,           /**< Rotation around the X axis in degrees (3D; requires ERUI_3D_TRANSFORMS). */
        ER_PROP_ROTATE_Y,           /**< Rotation around the Y axis in degrees (3D; requires ERUI_3D_TRANSFORMS). */
        ER_PROP_BACKGROUND_COLOR,   /**< Background ARGB8888 color packed as float bits. */
        ER_PROP_COLOR,              /**< Foreground ARGB8888 color packed as float bits. */
        ER_PROP_SWITCH_THUMB,       /**< Switch thumb position 0.0 (off) – 1.0 (on). */
        ER_PROP_ARC_VALUE,          /**< Arc value in [arc_min, arc_max] units (ER_NODE_ARC only). */
        ER_PROP_ARC_VALUE_START,    /**< Arc range-mode low end, same units (ER_NODE_ARC with arc_range). */
        ER_PROP_VECTOR_DASH_OFFSET, /**< Dash offset in pixels, added to its dashed strokes (ER_NODE_VECTOR only). */
    } ERAnimationProp;

    /**
     * @brief Animation algorithm used by ERAnimationConfig.
     */
    typedef enum
    {
        ER_ANIMATION_TIMING = 0, /**< Time-based easing curve. */
        ER_ANIMATION_SPRING = 1, /**< Damped harmonic oscillator. */
        ER_ANIMATION_DECAY = 2,  /**< Exponential friction decay. */
    } ERAnimationType;

    /**
     * @brief Easing curve applied to ER_ANIMATION_TIMING animations.
     *
     * Mirrors the Easing module from React Native.  ER_EASE_BEZIER uses the four
     * bezier_* control-point fields in ERAnimationConfig.  All other values are self-
     * contained.
     */
    typedef enum
    {
        ER_EASE_LINEAR = 0,   /**< Constant rate (default). */
        ER_EASE_EASE,         /**< Smooth ease-in-out (cubic-bezier 0.25,0.1,0.25,1). */
        ER_EASE_EASE_IN,      /**< Accelerate from zero (cubic-bezier 0.42,0,1,1). */
        ER_EASE_EASE_OUT,     /**< Decelerate to zero (cubic-bezier 0,0,0.58,1). */
        ER_EASE_EASE_IN_OUT,  /**< Accelerate then decelerate (cubic-bezier 0.42,0,0.58,1). */
        ER_EASE_QUAD_IN,      /**< Quadratic acceleration. */
        ER_EASE_QUAD_OUT,     /**< Quadratic deceleration. */
        ER_EASE_QUAD_IN_OUT,  /**< Quadratic in then out. */
        ER_EASE_CUBIC_IN,     /**< Cubic acceleration. */
        ER_EASE_CUBIC_OUT,    /**< Cubic deceleration. */
        ER_EASE_CUBIC_IN_OUT, /**< Cubic in then out. */
        ER_EASE_BOUNCE_OUT,   /**< Bouncing deceleration at the end. */
        ER_EASE_ELASTIC_OUT,  /**< Elastic overshoot with decay at the end. */
        ER_EASE_BEZIER,       /**< Custom cubic-bezier; set bezier_x1/y1/x2/y2. */
    } ERAnimationEasing;

    /**
     * @brief Opaque handle returned by er_animation_start() and the group functions.
     *
     * Pass to er_animation_stop() to cancel before completion.  ER_ANIMATION_HANDLE_INVALID
     * (0) is the sentinel for "no animation".
     */
    typedef uint16_t ERAnimationHandle;

/** @brief Sentinel value indicating no animation or an already-completed animation. */
#define ER_ANIMATION_HANDLE_INVALID 0U

    /**
     * @brief Opaque handle for a standalone animatable value (useNativeDriver binding model).
     *
     * A standalone value animates a single float that is decoupled from any specific node
     * property.  One or more node-property pairs can be bound to the value; when the value
     * changes every bound pair is updated automatically without re-entering any higher-level
     * layer per frame — the engine-side equivalent of React Native's useNativeDriver: true.
     *
     * Obtain via er_animation_value_create(), release via er_animation_value_destroy().
     */
    typedef uint16_t ERAnimationValueHandle;

/** @brief Sentinel indicating an invalid or destroyed animatable value handle. */
#define ER_ANIMATION_VALUE_INVALID 0U

    /**
     * @brief Callback invoked when an animation or group finishes.
     *
     * @param[in] finished    true when the animation ran to completion; false when
     *                        it was stopped early via er_animation_stop().
     * @param[in] user_data   Opaque pointer supplied at registration.
     */
    typedef void (*ERAnimationCompleteFn)(bool finished, void* user_data);

    /**
     * @brief Event types that can be wired to a callback via er_event_set().
     */
    typedef enum
    {
        ER_EVENT_PRESS = 0,           /**< Tap/click completed. */
        ER_EVENT_LONG_PRESS,          /**< Press held beyond the long-press threshold. */
        ER_EVENT_PRESS_IN,            /**< Finger/pointer entered the hit area. */
        ER_EVENT_PRESS_OUT,           /**< Finger/pointer left the hit area. */
        ER_EVENT_TOUCH_START,         /**< Raw touch-down on this node. */
        ER_EVENT_TOUCH_MOVE,          /**< Raw touch-move on this node. */
        ER_EVENT_TOUCH_END,           /**< Raw touch-up on this node. */
        ER_EVENT_TOUCH_CANCEL,        /**< Raw touch sequence canceled. */
        ER_EVENT_SCROLL,              /**< Scroll offset changed (ScrollView). */
        ER_EVENT_RESPONDER_GRANT,     /**< Node was granted the gesture responder. */
        ER_EVENT_RESPONDER_REJECT,    /**< Node's responder request was denied by the current responder. */
        ER_EVENT_RESPONDER_MOVE,      /**< Gesture moved while this node is the active responder. */
        ER_EVENT_RESPONDER_RELEASE,   /**< Touch ended while this node is the active responder. */
        ER_EVENT_RESPONDER_TERMINATE, /**< Responder was taken by another node or cancelled. */
        ER_EVENT_LAYOUT,              /**< Computed layout rectangle changed. */
        ER_EVENT_CHANGE_TEXT,         /**< TextInput text changed; data->changed_text holds the new string. */
        ER_EVENT_SUBMIT_EDITING,      /**< TextInput Return/Enter key pressed. */
        ER_EVENT_FOCUS,               /**< The node took the focus. */
        ER_EVENT_BLUR,                /**< The node lost the focus. */
        ER_EVENT_VALUE_CHANGE,        /**< Arc value changed by a native drag; data->value holds the new value. */
        ER_EVENT_MOMENTUM_SCROLL_END, /**< A released or animated scroll came to rest (ScrollView). */
        ER_EVENT_TYPE_COUNT_,         /**< Sentinel — not a real event; used for array sizing. */
    } EREventType;

    /**
     * @brief One inline text span with per-span style overrides.
     *
     * Sentinel values cause a field to inherit from the parent Text node.  Sentinels:
     * color == 0, font_size == 0, font_weight == 0xFF, font_style == 0xFF,
     * text_decoration == 0xFF, letter_spacing == ER_LAYOUT_AUTO (INT16_MIN).
     */
    typedef struct
    {
        const char* text;    /**< Null-terminated UTF-8 text fragment; NULL = empty. Borrowed (see ERProps::text). */
        uint32_t color;      /**< ARGB8888; 0 = inherit parent color. */
        uint16_t font_size;  /**< Font size in pixels; 0 = inherit parent font_size. */
        uint8_t font_weight; /**< 0 = normal, 1 = bold, 0xFF = inherit. */
        uint8_t font_style;  /**< ERFontStyle; 0xFF = inherit. */
        uint8_t text_decoration; /**< ERTextDecoration; 0xFF = inherit. */
        int16_t letter_spacing;  /**< Extra pixels per glyph advance; ER_LAYOUT_AUTO = inherit. */
    } ERTextSpan;

    /**
     * @brief Flat property bag passed to er_node_set_props().
     *
     * Initialise all int16_t layout fields to ER_LAYOUT_AUTO and all other fields to zero
     * before setting only the props you need. A zero-initialised ERProps is a valid
     * transparent View with default Yoga layout (flex-column, stretch, no padding/margin).
     *
     * Layout fields use int16_t and accept ER_LAYOUT_AUTO as "not specified — use auto".
     */
    typedef struct ERProps
    {
        /* --- Layout (Yoga-compatible) --- */
        int16_t left;       /**< Offset from flow position / absolute left anchor. */
        int16_t top;        /**< Offset from flow position / absolute top anchor. */
        int16_t right;      /**< Offset from flow position / absolute right anchor. */
        int16_t bottom;     /**< Offset from flow position / absolute bottom anchor. */
        int16_t width;      /**< Explicit width (ER_LAYOUT_AUTO = size from flex). */
        int16_t height;     /**< Explicit height (ER_LAYOUT_AUTO = size from flex). */
        int16_t min_width;  /**< Minimum width constraint. */
        int16_t max_width;  /**< Maximum width constraint. */
        int16_t min_height; /**< Minimum height constraint. */
        int16_t max_height; /**< Maximum height constraint. */
        int16_t padding;    /**< Uniform padding shorthand. */
        int16_t padding_left;
        int16_t padding_top;
        int16_t padding_right;
        int16_t padding_bottom;
        int16_t margin; /**< Uniform margin shorthand. */
        int16_t margin_left;
        int16_t margin_top;
        int16_t margin_right;
        int16_t margin_bottom;
        int16_t gap;             /**< Gap between children (shorthand). */
        int16_t row_gap;         /**< Gap between rows (overrides gap). */
        int16_t column_gap;      /**< Gap between columns (overrides gap). */
        int16_t flex_grow;       /**< How much to grow relative to siblings (0 = no grow). */
        int16_t flex_shrink;     /**< How much to shrink relative to siblings (0 = no shrink). */
        int16_t flex_basis;      /**< Base size before grow/shrink (ER_LAYOUT_AUTO = use width/height). */
        uint8_t flex_direction;  /**< ERFlexDirection — default ER_FLEX_COLUMN. */
        uint8_t flex_wrap;       /**< ERFlexWrap     — default ER_WRAP_NOWRAP. */
        uint8_t align_items;     /**< ERFlexAlign    — default ER_ALIGN_STRETCH. */
        uint8_t align_self;      /**< ERFlexAlign    — default ER_ALIGN_AUTO. */
        uint8_t align_content;   /**< ERAlignContent — default ER_ALIGN_CONTENT_FLEX_START. */
        uint8_t justify_content; /**< ERFlexJustify  — default ER_JUSTIFY_FLEX_START. */
        uint8_t position;        /**< ERPositionType — default ER_POSITION_RELATIVE. */
        uint8_t display;         /**< ERDisplayMode  — default ER_DISPLAY_FLEX. */
        float aspect_ratio; /**< Width/height ratio (0.0 = not set). When one dimension is auto the other is derived. */
        int16_t
            margin_horizontal;   /**< Shorthand for margin_left and margin_right; overridden by the per-edge fields. */
        int16_t margin_vertical; /**< Shorthand for margin_top and margin_bottom; overridden by the per-edge fields. */
        int16_t
            padding_horizontal; /**< Shorthand for padding_left and padding_right; overridden by the per-edge fields. */
        int16_t
            padding_vertical; /**< Shorthand for padding_top and padding_bottom; overridden by the per-edge fields. */
        float flex_basis_percent; /**< flex_basis as a percentage of the parent's main-axis size [0.0–100.0]; 0.0 = not
                                 set. Takes precedence over flex_basis. */
        float width_percent;      /**< width as a percentage of the parent's content width [0.0–100.0]; 0.0 = not set.
                                 Takes precedence over width. */
        float height_percent;     /**< height as a percentage of the parent's content height [0.0–100.0]; 0.0 = not set.
                                 Takes precedence over height. */
        float left_percent; /**< left as a percentage of the containing block's width; 0.0 = not set. Wins over left. */
        float top_percent;  /**< top as a percentage of the containing block's height; 0.0 = not set. Wins over top. */
        float right_percent; /**< right as a percentage of the containing block's width; 0.0 = not set. Wins over right.
                              */
        float bottom_percent; /**< bottom as a percentage of the containing block's height; 0.0 = not set. Wins over
                             bottom. */
        /* A 0% inset is expressed as 0 in the pixel field above, not as 0.0 here: the two mean the same
           pixel, and 0.0 is this field's "not set" sentinel. */

        /* --- View visual --- */
        uint32_t background_color;          /**< ARGB8888; 0x00000000 = transparent. */
        uint32_t border_color;              /**< ARGB8888 border color for all edges. */
        int16_t border_width;               /**< Uniform border width in pixels; overridden by per-edge widths. */
        int16_t border_radius;              /**< Uniform corner radius in pixels; overridden by per-corner radii. */
        int16_t border_top_left_radius;     /**< Top-left corner radius in pixels; 0 = use border_radius. */
        int16_t border_top_right_radius;    /**< Top-right corner radius in pixels; 0 = use border_radius. */
        int16_t border_bottom_left_radius;  /**< Bottom-left corner radius in pixels; 0 = use border_radius. */
        int16_t border_bottom_right_radius; /**< Bottom-right corner radius in pixels; 0 = use border_radius. */
        int16_t border_left_width;          /**< Left border width in pixels; 0 = use border_width. */
        int16_t border_top_width;           /**< Top border width in pixels; 0 = use border_width. */
        int16_t border_right_width;         /**< Right border width in pixels; 0 = use border_width. */
        int16_t border_bottom_width;        /**< Bottom border width in pixels; 0 = use border_width. */
        uint32_t border_left_color;         /**< Left edge border ARGB8888; 0 = use border_color. */
        uint32_t border_top_color;          /**< Top edge border ARGB8888; 0 = use border_color. */
        uint32_t border_right_color;        /**< Right edge border ARGB8888; 0 = use border_color. */
        uint32_t border_bottom_color;       /**< Bottom edge border ARGB8888; 0 = use border_color. */
        uint8_t border_style;               /**< ERBorderStyle — default ER_BORDER_SOLID. */
        int16_t z_index;  /**< Sibling stacking order; higher values render and hit-test above lower values. */
        uint8_t opacity;  /**< Node opacity 0–255 (255 = fully opaque). */
        uint8_t overflow; /**< EROverflow — default ER_OVERFLOW_VISIBLE. */

        /* --- Interaction --- */
        uint8_t pointer_events;  /**< ERPointerEvents — default ER_POINTER_EVENTS_AUTO. */
        int16_t hit_slop_left;   /**< Extend hit area beyond left edge in pixels. */
        int16_t hit_slop_top;    /**< Extend hit area beyond top edge in pixels. */
        int16_t hit_slop_right;  /**< Extend hit area beyond right edge in pixels. */
        int16_t hit_slop_bottom; /**< Extend hit area beyond bottom edge in pixels. */
        uint16_t long_press_ms;  /**< Hold time before ER_EVENT_LONG_PRESS fires; 0 = the 500 ms default. */
        uint8_t focusable;       /**< Whether the node takes the focus: an ER_FOCUSABLE_* value. */
        uint8_t focus_ring_off;  /**< 1 = the engine draws no focus ring on this node. */
        uint8_t auto_focus;      /**< 1 = the node takes the focus at the first commit after it is set. */

        /* --- ScrollView --- */
        uint8_t paging_enabled;    /**< 1 = a released drag settles on a multiple of the viewport size. */
        uint16_t snap_to_interval; /**< A released drag settles on a multiple of this many pixels; 0 = none.
                                        Wins over paging_enabled. */

        /* --- Text --- */
        const char* text;        /**< Null-terminated UTF-8 string; NULL = empty. The engine keeps the pointer
                                      and reads the string in place, so it must stay valid, and unchanged
                                      between two er_node_set_props() calls, until the node is given
                                      another string or destroyed. A TextInput copies it instead: it is the
                                      input's controlled text (see text_is_default), and NULL leaves what was
                                      typed. */
        const char* font_family; /**< Font family name; NULL or "" = built-in Inter. Borrowed by a Text node as
                                      text is; a TextInput copies it. */
        uint32_t color;          /**< Text ARGB8888; 0 defaults to white. */
        uint16_t font_size;      /**< Font size in pixels, at most ER_FONT_SIZE_MAX. */
        uint8_t font_weight;     /**< 0 = normal, 1 = bold. */
        uint8_t font_style;      /**< ERFontStyle — default ER_FONT_STYLE_NORMAL. */
        uint8_t text_align;      /**< ERTextAlign — default ER_TEXT_ALIGN_LEFT. */
        uint8_t number_of_lines; /**< Maximum rendered lines; 0 = unlimited. */
        uint8_t ellipsize_mode;  /**< ERTextEllipsize — used when number_of_lines truncates. */
        uint8_t text_decoration; /**< ERTextDecoration — default none. */
        int16_t line_height;     /**< Line height in pixels; 0 = use font default. */
        int16_t letter_spacing;  /**< Extra pixels added to each glyph advance; may be negative. */
        uint8_t span_count;      /**< 0 = use text; >0 = render using spans[] instead. */
        ERTextSpan spans[ER_TEXT_MAX_SPANS]; /**< Per-span style overrides; active when span_count > 0. */

        /* --- Image --- */
        char image_name[ER_IMAGE_NAME_MAX + 1]; /**< Asset name registered via er_image_load(). */
        uint8_t resize_mode;                    /**< ERResizeMode — default ER_RESIZE_COVER. */
        uint32_t tint_color;                    /**< Straight-alpha ARGB8888; 0 = no tint. */

        /* --- Transform --- */
        float transform_translate_x; /**< X translation in pixels (0 = none). */
        float transform_translate_y; /**< Y translation in pixels (0 = none). */
        float transform_scale_x;     /**< X scale factor; 0.0 treated as identity (1.0). */
        float transform_scale_y;     /**< Y scale factor; 0.0 treated as identity (1.0). */
        float transform_rotate_z;    /**< Clockwise rotation in degrees (0 = none). */
        float transform_origin_x;    /**< Fractional X pivot [0.0–1.0]; negative = center (0.5). */
        float transform_origin_y;    /**< Fractional Y pivot [0.0–1.0]; negative = center (0.5). */
        float transform_rotate_x;    /**< Rotation around X axis in degrees (3D; requires ERUI_3D_TRANSFORMS). */
        float transform_rotate_y;    /**< Rotation around Y axis in degrees (3D; requires ERUI_3D_TRANSFORMS). */
        float transform_perspective; /**< Perspective distance in pixels; 0 = orthographic (3D; requires
                                        ERUI_3D_TRANSFORMS). */

        /* --- Shadow (View-family only; requires ERUI_SHADOWS at build time) --- */
        uint32_t shadow_color; /**< ARGB8888; default 0xFF000000 (opaque black). */
        float shadow_offset_x; /**< Shadow X offset in pixels (0 = directly behind node). */
        float shadow_offset_y; /**< Shadow Y offset in pixels (0 = directly behind node). */
        float shadow_opacity;  /**< 0.0–1.0; 0 = no shadow (default). */
        uint8_t shadow_radius; /**< Blur radius in pixels; 0 = hard edge. */
        uint8_t elevation;     /**< Android-style elevation in dp; synthesises a shadow when shadow_opacity is 0. */

        /* --- ActivityIndicator --- */
        uint32_t indicator_color; /**< Spinner dot color; 0 = 0xFFFFFFFF (white). */
        uint8_t animating;        /**< 1 = spinning (default when node created), 0 = stopped. */

        /* --- Switch --- */
        uint8_t switch_value;       /**< 0 = off, 1 = on. */
        uint32_t track_color_false; /**< Track color when off; 0 = system gray (0xFF767577). */
        uint32_t track_color_true;  /**< Track color when on;  0 = system blue (0xFF81B0FF). */
        uint32_t thumb_color;       /**< Thumb fill color; 0 = white (0xFFFFFFFF). */

        /* --- TextInput --- */
        char placeholder[ER_PLACEHOLDER_MAX + 1]; /**< Shown when the input is empty. */
        uint32_t placeholder_color;               /**< Placeholder color; 0 = dim gray (0xFF888888). */
        uint32_t cursor_color;                    /**< Cursor bar color; 0 = same as color field. */
        uint8_t editable;                         /**< 1 = editable (default), 0 = read-only. */
        uint8_t secure_text_entry;                /**< 1 = a dot per character (passwords), 0 = the text. */
        uint8_t keyboard_type;   /**< The on-screen keyboard layout the input brings up: an ER_KEYBOARD_TYPE_* value. */
        uint16_t max_length;     /**< Most characters typing may leave in the input; 0 = no limit. */
        uint8_t return_key_type; /**< The label of the keyboard's done key: an ER_RETURN_KEY_* value. */
        uint8_t multiline;       /**< 1 = the text wraps in the input's width and takes line breaks. */
        uint8_t submit_behavior; /**< What the return key does: an ER_SUBMIT_BEHAVIOR_* value. */
        uint8_t text_is_default; /**< 1 = `text` is only the text the input starts with, not its controlled text. */

        /* --- Modal --- */
        uint8_t modal_visible;   /**< 1 = shown, 0 = hidden (default). */
        uint32_t backdrop_color; /**< Full-screen backdrop ARGB8888; alpha 0 = none. er_props_default() sets
                                      0x99000000. */

        /* --- Arc (ER_NODE_ARC) ---
         * Angles are degrees, clockwise from +X (3 o'clock), the SVG / LVGL convention. The arc is centred in
         * the layout box; its outer radius is half the smaller box side. The indicator sweeps from
         * arc_start_angle toward arc_start_angle + arc_sweep_angle by (value - min) / (max - min). The
         * indicator's paint is taken from gradient_type + gradient_stops: ER_GRADIENT_CONIC sweeps the
         * stops along the angle, ER_GRADIENT_RADIAL across the thickness, anything else = arc_indicator_color.
         * image_name names the ER_ARC_KNOB_IMAGE asset. */
        float arc_value;                /**< Current value; clamped to [arc_min, arc_max]. */
        float arc_value_start;          /**< RANGE mode: the band's low end; clamped to [arc_min, arc_value]. */
        float arc_min_span;             /**< RANGE mode: minimum separation the two ends keep, in value units.
                                             0 (default) lets them meet — a drag simply stops at its neighbour.
                                             Above 0, a drag that would close the gap PUSHES the far end along
                                             instead of stopping dead, and stops only when that end reaches the
                                             range bound (a thermostat's minimum heat/cool spread). */
        float arc_min;                  /**< Range start (default 0). */
        float arc_max;                  /**< Range end; arc_max <= arc_min => 100 (or min + 100). */
        float arc_start_angle;          /**< Sweep start in degrees (default 135 when arc_sweep_angle is 0). */
        float arc_sweep_angle;          /**< Sweep extent in degrees; 0 => default 270; clamped to [0, 360]. */
        float arc_step;                 /**< Drag quantisation step in value units; <= 0 => 1. */
        float arc_gap_angle;            /**< Gap between segments in degrees; 0 => 2 (when arc_segments > 1). */
        int16_t arc_width;              /**< Track + indicator thickness in px; 0 => 1/10 of the smaller side. */
        int16_t arc_band_width;         /**< Backing band thickness centred on the track; 0 => no band. */
        int16_t arc_knob_size;          /**< Knob diameter in px; 0 => arc_width + 8. */
        int16_t arc_knob_border_width;  /**< Knob border ring thickness in px (ER_ARC_KNOB_CIRCLE). */
        uint32_t arc_track_color;       /**< Track ARGB8888; alpha 0 = no track. er_props_default() sets
                                             0xFF3A3A3C. */
        uint32_t arc_indicator_color;   /**< Indicator ARGB8888; 0 => 0xFF0A84FF. */
        uint32_t arc_band_color;        /**< Backing band ARGB8888; 0 => 0x33000000. */
        uint32_t arc_knob_color;        /**< Knob fill ARGB8888; 0 => 0xFFFFFFFF. */
        uint32_t arc_knob_border_color; /**< Knob border ARGB8888; 0 => arc_indicator_color. */
        uint8_t arc_segments;           /**< Segment count; 0 or 1 => one continuous arc. */
        uint8_t arc_cap;                /**< ERArcCap — default ER_ARC_CAP_BUTT. */
        uint8_t arc_knob;               /**< ERArcKnob — default ER_ARC_KNOB_NONE. */
        uint8_t arc_adjustable;         /**< 1 => built-in drag-to-set; emits ER_EVENT_VALUE_CHANGE. */
        uint8_t arc_range;              /**< 1 => the indicator spans [arc_value_start, arc_value] and carries a knob
                                             at EACH end (a dual-setpoint dial); 0 => it spans [start, arc_value]. */

        /* --- Vector (ER_NODE_VECTOR) --- */
        float vector_dash_offset; /**< Pixels added to the offset of its dashed strokes (ER_VECTOR_OP_DASH_OFFSET). */

        /* --- Gradient (View-family; requires ERUI_GRADIENT at build time) --- */
        uint8_t gradient_type;       /**< ERGradientType — default ER_GRADIENT_NONE. */
        uint8_t gradient_corner;     /**< ERGradientCorner — default ER_GRADIENT_CORNER_NONE. Linear only. */
        float gradient_angle;        /**< Angle in degrees: 0 = top→bottom, 90 = left→right. */
        uint8_t gradient_stop_count; /**< Number of valid entries in gradient_stops [0–ER_GRADIENT_MAX_STOPS]. */
        ERGradientStop gradient_stops[ER_GRADIENT_MAX_STOPS]; /**< Color stops in order of ascending position. */
    } ERProps;

/**
 * @brief The duration a caller should fill in for a timing animation that names none.
 *
 * The engine itself has no default — a duration_ms of 0 simply finishes at once — so the value lives
 * here for everyone who has to supply one: the built-in ERLayoutAnimationConfig presets, and any binding
 * that marshals a config object with the duration left out. They must agree, or a
 * `LayoutAnimation.configureNext({})` runs at a different speed than the preset it is meant to match.
 */
#define ER_ANIMATION_DEFAULT_DURATION_MS 300U

    /**
     * @brief Animation configuration passed to er_animation_start() and group functions.
     *
     * Zero-initialise, then set only the fields relevant to the chosen type.
     * All fields that are not set default to sensible values (see field docs).
     */
    typedef struct ERAnimationConfig
    {
        ERAnimationType type;     /**< Animation algorithm (default ER_ANIMATION_TIMING). */
        ERAnimationEasing easing; /**< Easing curve for ER_ANIMATION_TIMING (default ER_EASE_LINEAR). */
        uint32_t duration_ms; /**< Duration for ER_ANIMATION_TIMING; ignored for spring/decay. 0 finishes at once. */
        uint32_t delay_ms;    /**< Delay before the animation begins; 0 = start immediately. */
        float stiffness;      /**< Spring stiffness k (ER_ANIMATION_SPRING; default 100). */
        float damping;        /**< Spring damping coefficient c (ER_ANIMATION_SPRING; default 10). */
        float mass;           /**< Spring mass m (ER_ANIMATION_SPRING; default 1). */
        float velocity;       /**< Initial velocity in value/s for spring; value/ms for decay. */
        float deceleration;   /**< Per-ms friction [0,1) for ER_ANIMATION_DECAY (default 0.998). */
        float bezier_x1;      /**< First control point X for ER_EASE_BEZIER [0,1]. */
        float bezier_y1;      /**< First control point Y for ER_EASE_BEZIER. */
        float bezier_x2;      /**< Second control point X for ER_EASE_BEZIER [0,1]. */
        float bezier_y2;      /**< Second control point Y for ER_EASE_BEZIER. */
        bool loop;            /**< Repeat for ER_ANIMATION_TIMING when it completes; ignored otherwise. By
                                   default each cycle RESTARTS from the start (a continuous one-way loop,
                                   e.g. a spinner's 0→360° rotation), matching RN's Animated.loop. */
        bool loop_reverse;    /**< When loop is set: reverse direction each cycle (ping-pong, e.g. an
                                   opacity 0.3↔1.0 "breathing" pulse) instead of restarting. Default false. */
        ERAnimationCompleteFn on_complete; /**< Called when the animation finishes; NULL = none. */
        void* on_complete_user_data;       /**< Forwarded to on_complete as user_data. */
    } ERAnimationConfig;

    /**
     * @brief Configuration for a layout animation applied to nodes whose computed rect changes.
     *
     * Pass to er_layout_animation_configure_next() before calling er_commit().  On the next commit
     * every node whose computed layout rectangle changed will animate from its current display
     * position to the new computed position using this config.  The config is consumed by the
     * first commit after it is registered and has no effect on subsequent commits.
     *
     * Convenience presets: ER_LAYOUT_ANIMATION_EASE_IN_EASE_OUT, ER_LAYOUT_ANIMATION_LINEAR,
     * ER_LAYOUT_ANIMATION_SPRING.
     */
    typedef struct ERLayoutAnimationConfig
    {
        ERAnimationType type;     /**< ER_ANIMATION_TIMING or ER_ANIMATION_SPRING. */
        uint16_t duration_ms;     /**< Duration for ER_ANIMATION_TIMING; ignored for spring. 0 finishes at once. */
        ERAnimationEasing easing; /**< Easing curve for ER_ANIMATION_TIMING; ignored for spring. */
        float stiffness;          /**< Spring stiffness k (ER_ANIMATION_SPRING; 0 = default 100). */
        float damping;            /**< Spring damping c (ER_ANIMATION_SPRING; 0 = default 10). */
        float mass;               /**< Spring mass m (ER_ANIMATION_SPRING; 0 = default 1). */
        float bezier_x1;          /**< Bezier CP1 X for ER_EASE_BEZIER. */
        float bezier_y1;          /**< Bezier CP1 Y for ER_EASE_BEZIER. */
        float bezier_x2;          /**< Bezier CP2 X for ER_EASE_BEZIER. */
        float bezier_y2;          /**< Bezier CP2 Y for ER_EASE_BEZIER. */
    } ERLayoutAnimationConfig;

    /**
     * @brief Single entry in an animation group (er_animation_sequence / parallel / stagger).
     */
    typedef struct
    {
        ERNode* node;             /**< Target scene node. */
        ERAnimationProp prop;     /**< Property to animate. */
        float value;              /**< Target value (same encoding as er_animation_start). */
        ERAnimationConfig config; /**< Per-entry animation configuration. */
    } ERAnimationEntry;

    /**
     * @brief Payload delivered to an EREventFn callback.
     */
    typedef struct EREventData
    {
        int x;                    /**< Touch X coordinate in framebuffer pixels. */
        int y;                    /**< Touch Y coordinate in framebuffer pixels. */
        int dx;                   /**< X displacement from touch-down origin (touch + responder events). */
        int dy;                   /**< Y displacement from touch-down origin (touch + responder events). */
        float vx;                 /**< X velocity in px/ms at the last sampled move (touch + responder events). */
        float vy;                 /**< Y velocity in px/ms at the last sampled move (touch + responder events). */
        float scroll_x;           /**< Scroll offset X (ER_EVENT_SCROLL, ER_EVENT_MOMENTUM_SCROLL_END). */
        float scroll_y;           /**< Scroll offset Y (ER_EVENT_SCROLL, ER_EVENT_MOMENTUM_SCROLL_END). */
        ERRect layout_rect;       /**< New computed rectangle, x/y relative to the parent (ER_EVENT_LAYOUT). */
        const char* changed_text; /**< Points into node's text buffer (ER_EVENT_CHANGE_TEXT). */
        float value;              /**< New widget value (ER_EVENT_VALUE_CHANGE). */
        float value_start;        /**< New low end of a RANGE Arc (ER_EVENT_VALUE_CHANGE; = value otherwise). */
        int location_x;           /**< Touch X from the node's left edge (press events). */
        int location_y;           /**< Touch Y from the node's top edge (press events). */
    } EREventData;

    /**
     * @brief Callback signature for node event handlers.
     *
     * @param[in] node       The node that fired the event.
     * @param[in] data       Event-specific payload (type depends on EREventType).
     * @param[in] user_data  Opaque pointer supplied when the handler was registered.
     */
    typedef void (*EREventFn)(ERNode* node, const EREventData* data, void* user_data);

    /**
     * @brief Callback signature for gesture responder negotiation queries.
     *
     * Returns true when the node wishes to become (or remain) the active gesture responder.
     *
     * @param[in] node       The node being queried.
     * @param[in] data       Current touch event payload (x, y, dx, dy, vx, vy populated).
     * @param[in] user_data  Opaque pointer supplied at registration.
     *
     * @return true to claim or retain the responder; false to pass.
     */
    typedef bool (*ERResponderQueryFn)(ERNode* node, const EREventData* data, void* user_data);

    /*----------------------------------------------------------------------------------------------------------------------
     - Functions: Public
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Allocates a new scene graph node of the given type.
     *
     * All layout fields default to ER_LAYOUT_AUTO and all visual fields to zero.
     * The node is dirty on creation and will be rendered on the next er_commit().
     *
     * @param[in] type  Node type to create.
     *
     * @return Pointer to the new node, or NULL if the pool is exhausted.
     */
    ERNode* er_node_create(ERNodeType type);

    /**
     * @brief Destroys a node and returns its slot to the pool.
     *
     * The node must have been removed from its parent tree before this call. Pointers to it are not usable
     * afterwards, and the next node created may take its slot; an ERNodeRef tells the two apart.
     *
     * @param[in] node  Node to destroy.
     */
    void er_node_destroy(ERNode* node);

    /**
     * @brief Returns a node's first child, or NULL if it has none.
     *
     * For walking a subtree — e.g. the bridge recursively tears down a deleted subtree, since React
     * passes only the subtree's top node to removeChild and the renderer owns destroying the rest.
     *
     * @param[in] node  Node to query (NULL → NULL).
     * @return The first child, or NULL.
     */
    ERNode* er_node_first_child(const ERNode* node);

    /**
     * @brief Returns a node's next sibling, or NULL if it is the last child.
     *
     * @param[in] node  Node to query (NULL → NULL).
     * @return The next sibling, or NULL.
     */
    ERNode* er_node_next_sibling(const ERNode* node);

    /**
     * @brief Returns a node's parent, or NULL for a node that isn't in a tree (or is the root).
     *
     * @param[in] node  Node to query (NULL → NULL).
     * @return The parent, or NULL.
     */
    ERNode* er_node_parent(const ERNode* node);

    /**
     * @brief Returns a node's type.
     *
     * Lets a host dispatch on the kind of node behind a handle — e.g. the bridge delivering
     * ER_EVENT_VALUE_CHANGE as a boolean for a Switch and a number for an Arc.
     *
     * @param[in] node  Node to query (NULL → ER_NODE_VIEW).
     * @return The ERNodeType it was created with.
     */
    ERNodeType er_node_get_type(const ERNode* node);

    /**
     * @brief Returns an Arc node's current value (props, native animation, or drag — whichever wrote last).
     *
     * @param[in] node  Arc node (any other node, or NULL → 0).
     * @return The value in [arc_min, arc_max] units.
     */
    float er_arc_get_value(const ERNode* node);

    /**
     * @brief Returns the number of nodes currently in use (live scene nodes).
     *
     * A diagnostic for scene size and for spotting a node leak — e.g. it should return to a stable value
     * after a hot reload tears down and rebuilds the tree, not climb each time.
     *
     * @return Count of in-use nodes in the pool.
     */
    int er_node_in_use_count(void);

    /**
     * @brief Makes a reference to a node that er_node_deref() resolves only while that same node lives.
     *
     * @param[in] node  Node to reference; NULL makes a reference that never resolves.
     *
     * @return The reference.
     */
    ERNodeRef er_node_ref(const ERNode* node);

    /**
     * @brief Resolves a reference made by er_node_ref().
     *
     * @param[in] ref  Reference to resolve.
     *
     * @return The node, or NULL once it has been destroyed — even if another node now occupies its slot.
     */
    ERNode* er_node_deref(ERNodeRef ref);

    /**
     * @brief Reports the engine's pool and buffer sizes, as this build was configured.
     *
     * @param[out] limits  Receives the sizes.
     */
    void er_pool_limits(ERPoolLimits* limits);

    /**
     * @brief Initialises an ERProps to its defaults, ready for the caller to set specific fields.
     *
     * ERProps is mostly zero-defaulted, but several fields have non-zero defaults that must be seeded
     * before er_node_set_props (layout fields → ER_LAYOUT_AUTO, opacity → 255, transform origin → 0.5,
     * editable/animating → 1, shadow_color → opaque black, backdrop_color → the dim, arc_track_color →
     * grey). Always start from this, then assign only
     * the props you set — both so unset fields behave correctly and so byte-identical prop bags hash
     * equal (er_node_set_props skips no-op updates). Used by the QuickJS bridge and the Flow B AOT
     * codegen alike, so they produce identical bags.
     *
     * @param[out] props  Property bag to initialise.
     */
    void er_props_default(ERProps* props);

    /**
     * @brief Applies a property bag to a node, marking it dirty for re-render.
     *
     * Only the fields relevant to the node's type are copied; others are ignored.
     * All layout fields are always applied regardless of type.
     *
     * @param[in] node   Target node.
     * @param[in] props  Properties to apply.
     *
     * @return Whether they differ from the props it had.
     */
    bool er_node_set_props(ERNode* node, const ERProps* props);

    /**
     * @brief Appends a child node to the end of a parent's child list.
     *
     * @param[in] parent  Parent node.
     * @param[in] child   Child node to append.
     */
    void er_tree_append_child(ERNode* parent, ERNode* child);

    /**
     * @brief Inserts a child into a parent's child list immediately before another child.
     *
     * If @p child is already a child of @p parent it is first detached from its current position,
     * so this also reorders (moves) an existing child. When @p before is NULL, or is not a child of
     * @p parent, the child is appended at the end (matching append semantics).
     *
     * @param[in] parent  Parent node.
     * @param[in] child   Child node to insert or move.
     * @param[in] before  Sibling to insert before, or NULL to append.
     */
    void er_tree_insert_before(ERNode* parent, ERNode* child, ERNode* before);

    /**
     * @brief Removes a child node from its parent's child list.
     *
     * @param[in] parent  Parent node.
     * @param[in] child   Child node to remove.
     */
    void er_tree_remove_child(ERNode* parent, ERNode* child);

    /**
     * @brief Sets the root of the scene tree for subsequent commits.
     *
     * @param[in] root  Node to use as the scene root.
     */
    void er_tree_set_root(ERNode* root);

    /**
     * @brief Commits all pending tree mutations: runs the Yoga layout pass then paints dirty nodes.
     *
     * The layout pass is recomputed only when a prop set or tree mutation changed something that
     * can affect a computed rect since the last commit (or when a LayoutAnimation is pending), and
     * then only for the subtrees the change can move: it stops at the nearest box whose size its
     * contents cannot change. Static frames and frames that only advance animations skip the flex +
     * text-measure pass and just repaint dirty nodes. Use er_layout_pass_count() to observe how often
     * layout actually ran.
     */
    void er_commit(void);

    /**
     * @brief Resets the engine to an empty scene: frees every node, clears the root, and resets the
     *        animation, layout-animation, vector, and input subsystems.
     *
     * Intended for mid-process teardown before re-running a fresh app (the simulator's live reload —
     * see tools/simulator/README.md). Keeps the active render backend, registered images (er_image_load), and
     * registered fonts (er_font_register / built-in) — only the scene graph and its derived state are
     * cleared. The next er_commit() fully repaints. The monotonic clock (er_now_ms) is preserved.
     *
     * Callers that drive JS must also reset their side (e.g. recreate the QuickJS context so the
     * NativeUI bridge's handle table / registries start clean) — this resets only the C engine.
     */
    void er_reset(void);

    /**
     * @brief Receives one engine warning: a complete line with no newline at its end.
     *
     * @param[in] line     The message. Valid only for the duration of the call.
     * @param[in] context  The pointer given to er_set_log().
     */
    typedef void (*ERLogFn)(const char* line, void* context);

    /**
     * @brief Sets where the engine's warnings go. Without one they are written to stderr.
     *
     * The engine warns when a pool or buffer first turns something away, naming the flag to raise, and
     * again after an er_reset().
     * ERUI_DIAGNOSTICS decides which warnings a build has. A warning can come from a render worker, so the
     * function must be safe to call from another thread when ERUI_RENDER_WORKERS is above 1. er_reset()
     * keeps it.
     *
     * @param[in] log      The function to call, or NULL to go back to stderr.
     * @param[in] context  Passed back to @p log.
     */
    void er_set_log(ERLogFn log, void* context);

    /**
     * @brief A pool or buffer that can turn a request away.
     */
    typedef enum
    {
        ER_LIMIT_NODES = 0,         /**< ERUI_MAX_NODES: a node was not created. */
        ER_LIMIT_TRANSFORM_BUFFER,  /**< ERUI_TRANSFORM_WIDTH x _HEIGHT: a node painted without its transform. */
        ER_LIMIT_OPACITY_DEPTH,     /**< ERUI_MAX_OPACITY_DEPTH: a nested fade faded each child on its own. */
        ER_LIMIT_SHADOW_BUFFER,     /**< ERUI_SCRATCH_WIDTH x _HEIGHT: a shadow was not drawn. */
        ER_LIMIT_CLIP_DEPTH,        /**< ERUI_MAX_CLIP_DEPTH: a clip was not applied. */
        ER_LIMIT_ANIMATIONS,        /**< ERUI_MAX_ANIMATIONS: an animation did not start. */
        ER_LIMIT_ANIMATION_GROUPS,  /**< ERUI_MAX_ANIMATION_GROUPS: a sequence or parallel did not start. */
        ER_LIMIT_ANIMATION_VALUES,  /**< ERUI_MAX_ANIMATION_VALUES: an animated value was not created. */
        ER_LIMIT_LAYOUT_ANIMATIONS, /**< ERUI_MAX_LAYOUT_ANIMATIONS: a node jumped to its new layout. */
        ER_LIMIT_FONT_FAMILIES,     /**< ERUI_MAX_FONT_FAMILIES: a font family was not registered. */
        ER_LIMIT_FONT_SIZES,        /**< ERUI_MAX_FONT_SIZES: a size of a font family was not registered. */
        ER_LIMIT_COUNT
    } ERLimit;

    /**
     * @brief How many times a pool or buffer has turned a request away since the last er_reset().
     *
     * A refused paint counts each time it is refused, which can be several times a frame. Stops at 65535.
     * Always 0 with ERUI_DIAGNOSTICS 0.
     *
     * @param[in] limit  Which one.
     * @return The count.
     */
    uint16_t er_limit_hits(ERLimit limit);

    /**
     * @brief Sets the largest the scene may be, for a host running a scene it doesn't trust to fit the panel.
     *
     * The root's size is clamped to these bounds, and a full repaint draws nothing past them, so a node's size
     * can't make a frame paint a far larger area than the panel. er_reset() keeps them.
     *
     * @param[in] width   Panel width in pixels; 0 removes the limit on this axis.
     * @param[in] height  Panel height in pixels; 0 removes the limit on this axis.
     */
    void er_set_screen_bounds(int width, int height);

    /**
     * @brief Leaves a screen rect to the host, which draws there itself (a performance overlay, say).
     *
     * A commit that paints by damage rect cuts this rect out of its passes, so the app is not drawn
     * under it and the host's pixels there stay as they are. A full repaint still paints it, as does
     * a commit whose rects cannot be cut (too many pieces, or a layout animation running), and so
     * does a backend that renders in full-width strips. A host has to put its pixels back after
     * those, which it can tell from where the backend was asked to draw. Moving or clearing the rect
     * repaints the old area on the next commit.
     *
     * @param[in] x       Left edge, in screen pixels.
     * @param[in] y       Top edge.
     * @param[in] width   Width; 0 or less leaves no rect to the host.
     * @param[in] height  Height; 0 or less leaves no rect to the host.
     */
    void er_set_reserved_rect(int x, int y, int width, int height);

    /**
     * @brief Declares how many display buffers the host rotates (page-flip / multi-buffer), so er_commit()
     *        repaints enough each frame to keep every buffer correct.
     *
     * The default is 1: er_commit() is purely incremental and assumes a single persistent framebuffer whose
     * untouched pixels survive to the next frame (the standard retained-framebuffer / GRAM model).
     *
     * Some displays instead rotate N framebuffers and hardware page-flip between them (e.g. an LTDC that
     * reloads its scan-out address at vblank from two SDRAM buffers). There the buffer the host is about to
     * render into was last displayed N presents ago — it is (N-1) frames stale — so painting only the current
     * frame's damage leaves everything else stale (moved elements ghost; a change disjoint from other damage
     * lands in one buffer but not the other and never appears).
     *
     * With @p count > 1 the engine gives each rotating buffer a damage "debt": every commit's damage is unioned
     * into all buffers, and the buffer being rendered is repainted over its accumulated debt (bringing it
     * fully current) and cleared. Because commits are driven by React (a burst at mount, none when idle) and
     * NOT by the display's present loop, the host must mark each page-flip with er_display_present() so the
     * engine advances to the next buffer; the debt model then converges regardless of how many commits fall
     * between presents. After init, er_reset(), a backend swap, or any event that forces a full repaint, every
     * buffer owes a full frame, so each repaints the whole screen the next time it is rendered.
     *
     * A backend that can read its buffers sets ERBackend.buffer_sync. The engine then has it copy
     * the debt from the buffer presented last and renders only the commit's own damage, so a change is
     * rendered once, not once per buffer. A commit that changes nothing still copies, and paints nothing.
     * er_get_dirty_rect() and er_get_dirty_rects() report the commit's own damage, not what was copied.
     *
     * The host renders through the normal render backend, pointing get-framebuffer at the off-screen buffer,
     * then flips (and calls er_display_present()) — no third "canonical" buffer and no host-side convergence
     * copy are needed. The engine needs no knowledge of the framebuffer addresses or vblank — only the buffer
     * count and a present tick per flip.
     *
     * @param[in] count  Number of rotating display buffers (>= 1). Clamped to [1, ERUI_MAX_DISPLAY_BUFFERS];
     *               1 restores the default single-buffer (pure incremental) behaviour.
     */
    void er_set_display_buffer_count(int count);

    /**
     * @brief Returns the current display buffer count set by er_set_display_buffer_count() (default 1).
     *
     * @return The (clamped) number of rotating display buffers the engine is repainting for.
     */
    int er_get_display_buffer_count(void);

    /**
     * @brief Signals that one page-flip / present has occurred, so the next er_commit() renders the next
     *        rotating buffer.
     *
     * Call once per hardware buffer flip, AFTER the er_commit() that painted the buffer being presented.
     * Required only when er_set_display_buffer_count(count) has count > 1; a no-op for the default single buffer.
     * Decoupling this from er_commit() is what lets the engine track presents independently of React-driven
     * commits (which can fire several times, or not at all, between two presents).
     */
    void er_display_present(void);

    /**
     * @brief How far the app's picture is turned, clockwise, to fit the panel as it is mounted.
     */
    typedef enum
    {
        ER_ROTATION_0 = 0,     /**< The app draws in the panel's own orientation (the default). */
        ER_ROTATION_90 = 90,   /**< Turned a quarter clockwise: the app is panel_height wide. */
        ER_ROTATION_180 = 180, /**< Upside down: same size as the panel. */
        ER_ROTATION_270 = 270, /**< Turned a quarter anticlockwise: the app is panel_height wide. */
    } ERDisplayRotation;

    /**
     * @brief Sets how the panel is mounted, so the app can be drawn in another orientation than the panel scans.
     *
     * Call once at init, before the backend comes up. The app's (logical) size is the panel's size, swapped at
     * 90 and 270: a 480×1280 panel mounted at 90 runs a 1280×480 app. With it set:
     *  - er_get_display_size() returns the logical size, for `screen` and `Dimensions`;
     *  - er_touch() takes panel coordinates and turns them into logical ones;
     *  - er_get_dirty_rect() and er_get_dirty_rects() report panel coordinates;
     *  - er_rotate_copy() copies a panel rect out of a logical-shape buffer, turned.
     * The engine still draws in logical coordinates, so a backend renders into a logical-shape buffer and
     * presents with er_rotate_copy(). Setting it forces a full repaint; er_reset() keeps it.
     *
     * @param[in] rotation      One of the ER_ROTATION_* values.
     * @param[in] panel_width   The panel's width as it scans, in pixels.
     * @param[in] panel_height  The panel's height as it scans, in pixels.
     *
     * @return true when set; false, with the setting unchanged, for another angle or a size below 1.
     */
    bool er_set_display_rotation(ERDisplayRotation rotation, int panel_width, int panel_height);

    /**
     * @brief Returns the rotation set by er_set_display_rotation() (ER_ROTATION_0 by default).
     *
     * @return The current rotation.
     */
    ERDisplayRotation er_get_display_rotation(void);

    /**
     * @brief Returns the size the app draws at: the panel size, swapped at 90 and 270.
     *
     * @param[out] width   Logical width in pixels. May be NULL.
     * @param[out] height  Logical height in pixels. May be NULL.
     *
     * @return true once er_set_display_rotation() has set a size; false (and 0 x 0) before.
     */
    bool er_get_display_size(int* width, int* height);

    /**
     * @brief Turns a logical rect into the panel rect it lands on, under the display rotation.
     *
     * For a backend that tracks its own damage in logical coordinates: the result is the rect to pass to
     * er_rotate_copy() and to flush.
     *
     * @param[in,out] rect  Rect: logical in, panel out.
     */
    void er_display_rect_to_panel(ERRect* rect);

    /**
     * @brief Copies a panel rect out of a logical-shape buffer into the panel's buffer, turned by the rotation.
     *
     * The shared present step for a backend that renders logically: pass each rect er_get_dirty_rects() reports
     * and the panel's buffer receives exactly those pixels. 90 and 270 work in strips a few pixels wide so both
     * buffers stay in cache. At ER_ROTATION_0 it is a plain row copy. Both buffers use the same pixel format,
     * any of 1 to 4 bytes per pixel, and any row stride.
     *
     * @param[in]  source                    The logical-shape buffer, at logical (0, 0).
     * @param[in]  source_stride_bytes       Bytes from one source row to the next.
     * @param[out] destination               The panel's buffer, at panel (0, 0).
     * @param[in]  destination_stride_bytes  Bytes from one destination row to the next.
     * @param[in]  bytes_per_pixel           Pixel size in bytes, 1 to 4.
     * @param[in]  panel_rect                Rect to copy, in panel coordinates; clipped to the panel. NULL copies
     *                                       the whole panel.
     */
    void er_rotate_copy(const void* source,
                        int source_stride_bytes,
                        void* destination,
                        int destination_stride_bytes,
                        int bytes_per_pixel,
                        const ERRect* panel_rect);

    /**
     * @brief er_rotate_copy() from a source that holds only part of the logical screen, such as a band buffer.
     *
     * The panel rect must lie inside what the source holds.
     *
     * @param[in]  source                    The buffer; its first pixel is logical (source_x, source_y).
     * @param[in]  source_stride_bytes       Bytes from one source row to the next.
     * @param[in]  source_x                  Logical X of the source's first pixel.
     * @param[in]  source_y                  Logical Y of the source's first pixel.
     * @param[out] destination               The panel's buffer, at panel (0, 0).
     * @param[in]  destination_stride_bytes  Bytes from one destination row to the next.
     * @param[in]  bytes_per_pixel           Pixel size in bytes, 1 to 4.
     * @param[in]  panel_rect                Rect to copy, in panel coordinates; clipped to the panel.
     */
    void er_rotate_copy_strip(const void* source,
                              int source_stride_bytes,
                              int source_x,
                              int source_y,
                              void* destination,
                              int destination_stride_bytes,
                              int bytes_per_pixel,
                              const ERRect* panel_rect);

    /**
     * @brief Returns how many times er_commit() has actually run the layout pass.
     *
     * Increments once per commit that recomputes layout, and stays unchanged on commits that take
     * the static/animation-only fast path. Intended for diagnostics and profiling — e.g. confirming
     * that an idle screen is not re-solving flex every frame.
     *
     * @return Monotonic count of executed layout passes since process start.
     */
    uint32_t er_layout_pass_count(void);

    /**
     * @brief Returns how many times the text renderer has measured a glyph run
     *        (er_text_measure() + er_text_measure_spans() + er_text_measure_lines() combined).
     *
     * Monotonic since process start. Intended for diagnostics and profiling — e.g. confirming
     * that the layout pass's per-node intrinsic-size cache is actually preventing a Text node
     * from being remeasured once per ancestor it has, rather than once per layout pass.
     *
     * @return Monotonic count of glyph-run measurements since process start.
     */
    uint32_t er_text_measure_count(void);

    /**
     * @brief Returns the number of milliseconds elapsed since er_set_backend() was called.
     *
     * Wraps back to zero after ~49.7 days of uptime; er_now_ms64() does not.
     *
     * @return Monotonic timestamp in milliseconds, accumulated from er_tick() calls.
     */
    uint32_t er_now_ms(void);

    /**
     * @brief er_now_ms() as 64 bits, so it keeps counting past the 32-bit wrap. `performance.now()` and
     *        `Date.now()` read it in both flows.
     *
     * @return Monotonic timestamp in milliseconds, accumulated from er_tick() calls.
     */
    uint64_t er_now_ms64(void);

    /**
     * @brief Registers a baked bitmap font blob under a name for use by Text nodes.
     *
     * The blob is copied into the engine's static font pool (sized by ERUI_FONT_POOL_BYTES;
     * when that is 0 this call is a no-op). Loading the same name with a new size adds that
     * size to the family. Loading the same name and size again replaces it: the pool bytes
     * are reused in place when the new blob fits the prior footprint, otherwise fresh bytes
     * are consumed and the old ones are not reclaimed. Load each font once where possible.
     *
     * @param[in] name    Null-terminated font family name (e.g. "Inter").
     * @param[in] buffer  Pointer to the font blob data (FONT wire format v1).
     * @param[in] length  Size of the blob in bytes.
     */
    void er_font_load(const char* name, const void* buffer, size_t length);

    /**
     * @brief The engine's own copy of a registered font family's name: a string that stays valid to give a
     *        Text node as its font_family when the caller's own does not.
     *
     * @param[in] name  Null-terminated font family name; may be NULL.
     *
     * @return The registered name, or "" when no such family is registered, which draws in the built-in font
     *         as an unregistered family does.
     */
    const char* er_font_family_name(const char* name);

    /**
     * @brief Registers a baked bitmap font (one pixel size) under a family name for Text nodes.
     *
     * Unlike er_font_load(), the ERBitmapFont is referenced by pointer and never copied — it must point
     * at storage that stays live for the program's lifetime (typically a flash-resident `const` struct
     * emitted by the font converter), so this needs no font pool (works with ERUI_FONT_POOL_BYTES = 0)
     * and costs zero RAM. This is the primary, build-time path for adding custom fonts.
     *
     * Call once per (family, pixel_size). Registering the same family with a new pixel_size adds that
     * size; registering an existing (family, pixel_size) replaces it in place. Text nodes select the
     * registered size closest to their fontSize (see er_font_registry_get). A NULL family or font, or a
     * full registry, is a no-op.
     *
     * @param[in] family  Null-terminated font family name (e.g. "Roboto").
     * @param[in] font    Pointer to the baked ERBitmapFont (caller-owned, must outlive all uses).
     */
    void er_font_register(const char* family, const ERBitmapFont* font);

    /**
     * @brief Registers a premultiplied ARGB8888 image under a name for use by Image nodes.
     *
     * The pixel buffer is caller-owned and referenced by pointer, never copied, so it must
     * stay live for as long as any Image node uses the name. Registering an existing name
     * replaces its buffer/dimensions in place (no engine-side memory is leaked); each
     * distinct name occupies one of ERUI_MAX_IMAGE_REGISTRY slots.
     *
     * @param[in] name         Null-terminated image asset name.
     * @param[in] argb_pixels  Pointer to the premultiplied ARGB8888 pixel data (row-major).
     * @param[in] width        Image width in pixels.
     * @param[in] height       Image height in pixels.
     */
    void er_image_load(const char* name, const void* argb_pixels, int width, int height);

    /**
     * @brief Registers a 16-bit RGB565 image under a name for use by Image nodes.
     *
     * Same ownership and replacement rules as er_image_load(), but the pixel data is
     * RGB565 (2 bytes per pixel, row-major, native endianness, 2-byte aligned) instead of
     * ARGB8888 — half the storage and half the source-read bandwidth on every repaint.
     * RGB565 has no alpha channel, so the image is treated as fully opaque and rendered
     * through the opaque copy path (no per-pixel blending). Intended for full-screen
     * backgrounds and other opaque art; use er_image_load() for anything with
     * transparency.
     *
     * @param[in] name           Null-terminated image asset name.
     * @param[in] rgb565_pixels  Pointer to the RGB565 pixel data (row-major).
     * @param[in] width          Image width in pixels.
     * @param[in] height         Image height in pixels.
     */
    void er_image_load_rgb565(const char* name, const void* rgb565_pixels, int width, int height);

    /**
     * @brief Registers a premultiplied ARGB8888 image whose opacity the caller already knows.
     *
     * Same ownership and replacement rules as er_image_load(), without its scan of every pixel. For
     * images made at runtime, where the decoder knows whether it produced any alpha. Passing
     * opaque = true for pixels that aren't all opaque draws them wrong.
     *
     * @param[in] name         Null-terminated image asset name.
     * @param[in] argb_pixels  Pointer to the premultiplied ARGB8888 pixel data (row-major).
     * @param[in] width        Image width in pixels.
     * @param[in] height       Image height in pixels.
     * @param[in] opaque       True when every pixel's alpha is 255.
     */
    void er_image_load_argb8888(const char* name, const void* argb_pixels, int width, int height, bool opaque);

    /**
     * @brief Unregisters one image and frees its slot.
     *
     * The engine stops reading the pixels once this returns, so the caller may free them. An Image
     * node still using the name draws nothing the next time it repaints.
     *
     * @param[in] name  Null-terminated image asset name.
     *
     * @return true when the name was registered.
     */
    bool er_image_unload(const char* name);

    /**
     * @brief Reports whether an image is registered under a name.
     *
     * @param[in] name  Null-terminated image asset name.
     *
     * @return true when one of the er_image_load functions registered it.
     */
    bool er_image_exists(const char* name);

    /**
     * @brief Unregisters every image. er_reset() keeps them; a host loading a different app's assets calls
     *        this first, so a name the new app doesn't have stops pointing at the old app's pixels.
     */
    void er_image_clear(void);

    /**
     * @brief Unregisters every font registered with er_font_register() or er_font_load(). The built-in font
     *        stays. The registry doesn't own the fonts: whoever made a font's tables still owns them (the
     *        heap tables er_assets_load_pack makes are kept for the process).
     */
    void er_font_clear(void);

    /**
     * @brief Starts an animation on a node property.
     *
     * Any previously running animation on the same node+prop is cancelled before
     * the new one starts.  If config is NULL a zero-duration linear timing animation
     * is used, snapping the property to value immediately.
     *
     * @param[in] node    Node to animate.
     * @param[in] prop    Property to animate.
     * @param[in] value   Target value; for color props, pass the ARGB8888 word packed into
     *                   a float via memcpy (use the color_bits() pattern).
     * @param[in] config  Animation configuration, or NULL for an immediate snap.
     *
     * @return Handle identifying this animation; ER_ANIMATION_HANDLE_INVALID on failure.
     */
    ERAnimationHandle
    er_animation_start(ERNode* node, ERAnimationProp prop, float value, const ERAnimationConfig* config);

    /**
     * @brief Cancels a running animation on a node property.
     *
     * @param[in] node  Node whose animation should be cancelled.
     * @param[in] prop  Property whose animation should be cancelled.
     */
    void er_animation_cancel(ERNode* node, ERAnimationProp prop);

    /**
     * @brief Stops any animation (or group) identified by handle.
     *
     * The on_complete callback, if any, is called with finished = false.  Passing
     * ER_ANIMATION_HANDLE_INVALID is a no-op.
     *
     * @param[in] handle  Handle returned by er_animation_start() or a group function.
     */
    void er_animation_stop(ERAnimationHandle handle);

    /**
     * @brief Runs a list of animations one after another (Animated.sequence equivalent).
     *
     * Each animation starts only after the previous one finishes.  on_complete is
     * called after the last entry completes.
     *
     * @param[in] entries      Array of animation entries.
     * @param[in] count        Number of entries (capped at ERUI_MAX_GROUP_ENTRIES).
     * @param[in] on_complete  Called when all entries finish; NULL = none.
     * @param[in] user_data    Forwarded to on_complete.
     *
     * @return Group handle, or ER_ANIMATION_HANDLE_INVALID if no group slot is free.
     */
    ERAnimationHandle er_animation_sequence(const ERAnimationEntry* entries,
                                            uint16_t count,
                                            ERAnimationCompleteFn on_complete,
                                            void* user_data);

    /**
     * @brief Starts all animations simultaneously (Animated.parallel equivalent).
     *
     * on_complete is called once all entries have finished.
     *
     * @param[in] entries      Array of animation entries.
     * @param[in] count        Number of entries (capped at ERUI_MAX_GROUP_ENTRIES).
     * @param[in] on_complete  Called when every entry finishes; NULL = none.
     * @param[in] user_data    Forwarded to on_complete.
     *
     * @return Group handle, or ER_ANIMATION_HANDLE_INVALID if no group slot is free.
     */
    ERAnimationHandle er_animation_parallel(const ERAnimationEntry* entries,
                                            uint16_t count,
                                            ERAnimationCompleteFn on_complete,
                                            void* user_data);

    /**
     * @brief Starts animations with a fixed delay between each start (Animated.stagger equivalent).
     *
     * Entry i starts after i × stagger_ms milliseconds.  on_complete is called once
     * all entries have finished.
     *
     * @param[in] entries      Array of animation entries.
     * @param[in] count        Number of entries (capped at ERUI_MAX_GROUP_ENTRIES).
     * @param[in] stagger_ms   Delay in milliseconds between consecutive entry starts.
     * @param[in] on_complete  Called when every entry finishes; NULL = none.
     * @param[in] user_data    Forwarded to on_complete.
     *
     * @return Group handle, or ER_ANIMATION_HANDLE_INVALID if no group slot is free.
     */
    ERAnimationHandle er_animation_stagger(const ERAnimationEntry* entries,
                                           uint16_t count,
                                           uint32_t stagger_ms,
                                           ERAnimationCompleteFn on_complete,
                                           void* user_data);

    /**
     * @brief Creates a standalone animatable float value.
     *
     * The value is independent of any specific node or property until node-property pairs
     * are registered with er_animation_value_bind().  When animated, every bound pair is updated
     * on each engine tick without any higher-level involvement per frame.
     *
     * @param[in] initial_value  Starting float value.
     *
     * @return New handle, or ER_ANIMATION_VALUE_INVALID if the value pool is exhausted.
     */
    ERAnimationValueHandle er_animation_value_create(float initial_value);

    /**
     * @brief Destroys a standalone animatable value and cancels any running animation on it.
     *
     * Any node-property bindings registered via er_animation_value_bind() are released.
     * Passing ER_ANIMATION_VALUE_INVALID is a no-op.
     *
     * @param[in] handle  Handle returned by er_animation_value_create().
     */
    void er_animation_value_destroy(ERAnimationValueHandle handle);

    /**
     * @brief Binds a node property to this value.
     *
     * From this point on, whenever the value changes (via er_animation_value_animate() or
     * er_animation_value_set()), node->prop is updated automatically and the node is marked dirty.
     * Duplicate bindings for the same node+prop pair are silently ignored.  The binding
     * capacity per value is fixed at compile time (ERUI_MAX_VALUE_BINDINGS, default 4); a binding past it
     * is refused, with a warning under ERUI_DIAGNOSTICS 2.
     * A color property is refused; bind one with er_animation_value_bind_color().
     *
     * @param[in] handle  Target animatable value.
     * @param[in] node    Scene node to receive updates.
     * @param[in] prop    Animatable property on the node to update.
     */
    void er_animation_value_bind(ERAnimationValueHandle handle, ERNode* node, ERAnimationProp prop);

    /**
     * @brief Removes all node-property bindings from this value.
     *
     * The value itself is not destroyed; call er_animation_value_destroy() to free the slot.
     *
     * @param[in] handle  Target animatable value.
     */
    void er_animation_value_unbind_all(ERAnimationValueHandle handle);

    /**
     * @brief Releases whatever animated value drives one property of one node.
     *
     * The counterpart to er_animation_value_bind() for a caller that knows the node and the property but not
     * which value owns the binding — a reconciler re-rendering a prop that used to be animated and now is
     * not, or is now driven by a different value.  er_animation_value_unbind_all() is too coarse there: it would
     * also unbind that value from every other node it drives.
     *
     * Bindings for this exact node+property pair are dropped from EVERY value, so a property that ended up
     * bound twice is left owned by nobody.  Unbinding is silent and takes effect immediately; the property
     * keeps its last animated value until something writes it (typically the er_node_set_props that
     * follows).  Unknown pairs are a no-op.
     *
     * @param[in] node  Scene node to release; NULL is a no-op.
     * @param[in] prop  Animatable property to release on that node.
     */
    void er_animation_unbind_prop(ERNode* node, ERAnimationProp prop);

    /**
     * @brief Starts an animation that drives a standalone value toward to_value.
     *
     * All bound node-property pairs are updated on each tick as the value interpolates.
     * Any previously running animation on this value is cancelled first.  If config is NULL a
     * zero-duration snap is applied immediately.
     *
     * Supports the same animation types (timing/spring/decay), easing, delay, loop, and
     * completion callback as er_animation_start().  Color properties are not supported for
     * standalone values.
     *
     * @param[in] handle    Standalone value to animate.
     * @param[in] to_value  Target float value.
     * @param[in] config    Animation configuration, or NULL for an immediate snap.
     *
     * @return Handle identifying this animation; ER_ANIMATION_HANDLE_INVALID on failure.
     */
    ERAnimationHandle
    er_animation_value_animate(ERAnimationValueHandle handle, float to_value, const ERAnimationConfig* config);

    /**
     * @brief Immediately sets a standalone value and pushes it to all bound node properties.
     *
     * Any running animation on the value is cancelled before the new value is applied.
     * Equivalent to er_animation_value_animate(handle, value, NULL).
     *
     * @param[in] handle  Target animatable value.
     * @param[in] value   New float value to apply.
     */
    void er_animation_value_set(ERAnimationValueHandle handle, float value);

    /**
     * @brief Returns the current float of a standalone animatable value.
     *
     * @param[in] handle  Target animatable value.
     *
     * @return Current value, or 0.0f if handle is invalid.
     */
    float er_animation_value_get(ERAnimationValueHandle handle);

/*----------------------------------------------------------------------------------------------------------------------
 - Interpolation ranges
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Maximum number of breakpoints (input/output pairs) in an interpolation mapping. */
#define ER_INTERPOLATE_MAX_POINTS 8

    /**
     * @brief Out-of-range behavior for an interpolation, mirroring React Native's `extrapolate`.
     */
    typedef enum ERExtrapolate
    {
        ER_EXTRAPOLATE_EXTEND = 0, /**< Continue the slope of the nearest segment past the range (default). */
        ER_EXTRAPOLATE_CLAMP,      /**< Clamp to the nearest endpoint of the output range. */
        ER_EXTRAPOLATE_IDENTITY    /**< Pass the raw input through unchanged outside the range. */
    } ERExtrapolate;

    /**
     * @brief Piecewise-linear mapping from an input range to an output range.
     *
     * @details Mirrors React Native's `value.interpolate({ inputRange, outputRange, extrapolate })`.
     * `input_range` must be monotonically increasing; `output_range` entries may be non-monotonic.
     * `point_count` must be >= 2.  Inputs between two breakpoints are linearly interpolated.
     * Inputs outside the range obey `extrapolate_left` / `extrapolate_right`.
     */
    typedef struct
    {
        float input_range[ER_INTERPOLATE_MAX_POINTS];  /**< Ascending input breakpoints. */
        float output_range[ER_INTERPOLATE_MAX_POINTS]; /**< Output value at each breakpoint. */
        uint8_t point_count;             /**< Number of valid breakpoints [2–ER_INTERPOLATE_MAX_POINTS]. */
        ERExtrapolate extrapolate_left;  /**< Behavior for inputs below input_range[0]. */
        ERExtrapolate extrapolate_right; /**< Behavior for inputs above the last breakpoint. */
    } ERInterpolation;

    /**
     * @brief Maps a single float through a piecewise-linear interpolation.
     *
     * @param[in] input             Value to map.
     * @param[in] input_range       Ascending input breakpoints (point_count entries).
     * @param[in] output_range      Output values at each breakpoint (point_count entries).
     * @param[in] point_count       Number of breakpoints; values < 2 return input unchanged.
     * @param[in] extrapolate_left  Behavior for inputs below input_range[0].
     * @param[in] extrapolate_right Behavior for inputs above the last breakpoint.
     *
     * @return The interpolated output value.
     */
    float er_interpolate(float input,
                         const float* input_range,
                         const float* output_range,
                         int point_count,
                         ERExtrapolate extrapolate_left,
                         ERExtrapolate extrapolate_right);

    /**
     * @brief Binds a shared animatable value to a node property through an interpolation mapping.
     *
     * @details Like er_animation_value_bind(), but on every value change the raw float is first mapped
     * through @p interpolation before being written to the property.  This is the engine-side equivalent
     * of `value.interpolate({ inputRange, outputRange })` in React Native's useNativeDriver path.
     *
     * @param[in] handle         Animatable value to bind.
     * @param[in] node           Target node.
     * @param[in] prop           Property to drive.
     * @param[in] interpolation  Interpolation mapping (copied; must have point_count >= 2).
     */
    void er_animation_value_bind_interpolated(ERAnimationValueHandle handle,
                                              ERNode* node,
                                              ERAnimationProp prop,
                                              const ERInterpolation* interpolation);

    /**
     * @brief Piecewise-linear mapping from an input range to ARGB8888 colors.
     *
     * @details The color twin of ERInterpolation, for `outputRange: ['#000', '#fff']`. Each channel,
     * alpha included, is interpolated in straight alpha and clamped to 0–255. ER_EXTRAPOLATE_IDENTITY
     * has no meaning for a color and behaves as ER_EXTRAPOLATE_CLAMP.
     */
    typedef struct
    {
        float input_range[ER_INTERPOLATE_MAX_POINTS];     /**< Ascending input breakpoints. */
        uint32_t output_range[ER_INTERPOLATE_MAX_POINTS]; /**< ARGB8888 color at each breakpoint. */
        uint8_t point_count;             /**< Number of valid breakpoints [2–ER_INTERPOLATE_MAX_POINTS]. */
        ERExtrapolate extrapolate_left;  /**< Behavior for inputs below input_range[0]. */
        ERExtrapolate extrapolate_right; /**< Behavior for inputs above the last breakpoint. */
    } ERColorInterpolation;

    /**
     * @brief Maps a single float through a color interpolation.
     *
     * @param[in] input          Value to map.
     * @param[in] interpolation  Mapping; point_count < 2 returns 0 (transparent).
     *
     * @return The interpolated ARGB8888 color.
     */
    uint32_t er_interpolate_color(float input, const ERColorInterpolation* interpolation);

    /**
     * @brief Binds a shared animatable value to a color property through a color interpolation.
     *
     * @details The native-driver form of `value.interpolate({ inputRange, outputRange: [colors] })` on
     * `backgroundColor` or `color`. A color prop takes only this binding: er_animation_value_bind() and
     * er_animation_value_bind_interpolated() refuse one, since a plain float is not a color.
     *
     * @param[in] handle         Animatable value to bind.
     * @param[in] node           Target node.
     * @param[in] prop           ER_PROP_BACKGROUND_COLOR or ER_PROP_COLOR.
     * @param[in] interpolation  Color mapping (copied; must have point_count >= 2).
     */
    void er_animation_value_bind_color(ERAnimationValueHandle handle,
                                       ERNode* node,
                                       ERAnimationProp prop,
                                       const ERColorInterpolation* interpolation);

    /**
     * @brief Returns the axis-aligned bounding rectangle of all pixels repainted by the last er_commit()
     *        that painted anything.
     *
     * Useful for partial-update display drivers (SPI DMA, etc.) that can restrict
     * their transfer to only the changed region each frame.  The rect is in framebuffer
     * pixels and is guaranteed to cover every pixel modified by that commit.
     * It may be slightly conservative (e.g. shadows expand it by their blur radius).
     *
     * A commit that finds nothing dirty does NOT clear the value -- it keeps reporting the last commit
     * that did paint, so it stays readable anywhere in the frame. This matters on Flow A (QuickJS),
     * where React commits inside er_runtime_pump() and the host's own er_commit() is the no-op one;
     * a host that consumed the rect must therefore track that itself (e.g. by frame counter) rather
     * than relying on the next commit to reset it. er_reset() clears it.
     *
     * @param[out] out  Populated with the dirty rectangle; set to {0,0,0,0} when
     *                  nothing has been repainted since the last er_reset().  May be NULL if only the
     *                  return value is needed.
     *
     * @return true when at least one node was repainted and @p out contains a valid
     *         non-empty rectangle; false when nothing has painted since the last er_reset().
     */
    bool er_get_dirty_rect(ERRect* out);

    /**
     * @brief Returns the disjoint rectangles actually repainted by the last er_commit() that painted.
     *
     * The engine tracks damage as a small set of pairwise-disjoint rects rather than one bounding
     * box, so a change in one screen corner and another in the opposite corner repaint (and can be
     * flushed as) two small regions instead of the span between them. This is the per-rect
     * counterpart of er_get_dirty_rect(), for display drivers that can issue one transfer window per
     * region.
     *
     * Guarantees: the returned rects are pairwise disjoint, screen-bounded, and together cover every
     * pixel modified by that commit (a full repaint reports one root-sized rect). When @p max_rects is
     * too small to hold them all, the covering bounding box is written to out[0] and 1 is returned, so
     * coverage holds for any capacity. Like er_get_dirty_rect(), a commit that paints nothing leaves
     * the previous answer in place rather than clearing it; er_reset() clears it.
     *
     * @param[in,out] out        Receives up to @p max_rects rectangles. Pass NULL to query the count.
     * @param[in]     max_rects  Capacity of @p out. At most ERUI_MAX_DAMAGE_RECTS rects exist.
     *
     * @return Number of rects written (0 when nothing has been repainted since the last er_reset());
     *         with @p out NULL or @p max_rects <= 0, the number of rects available.
     */
    int er_get_dirty_rects(ERRect* out, int max_rects);

    /**
     * @brief Programmatically sets the scroll offset of a ScrollView node.
     *
     * The offset is clamped to the valid range [0, content_size − viewport_size] on each
     * axis.  If the new offset differs from the current one, ER_EVENT_SCROLL is dispatched with
     * the updated scroll_x / scroll_y values, and the node is marked dirty when the content lands
     * on a different whole pixel (a sub-pixel step repaints nothing). A NaN coordinate leaves that
     * axis unchanged.
     *
     * @param[in] node  ScrollView node to update.
     * @param[in] x     Desired horizontal scroll offset in pixels.
     * @param[in] y     Desired vertical scroll offset in pixels.
     */
    void er_scroll_view_set_offset(ERNode* node, float x, float y);

    /**
     * @brief Scrolls a ScrollView to an offset, at once or with an ease-out the engine runs.
     *
     * Stops a fling or settle already under way. The offset is clamped as in er_scroll_view_set_offset(),
     * and a NaN coordinate leaves that axis unchanged. An animated scroll fires
     * ER_EVENT_MOMENTUM_SCROLL_END when it comes to rest.
     *
     * @param[in] node      ScrollView node to scroll.
     * @param[in] x         Desired horizontal scroll offset in pixels.
     * @param[in] y         Desired vertical scroll offset in pixels.
     * @param[in] animated  true to ease to the offset, false to jump.
     */
    void er_scroll_view_scroll_to(ERNode* node, float x, float y, bool animated);

    /**
     * @brief Where a ScrollView is scrolled to, and how far it can go.
     */
    typedef struct
    {
        float x;     /**< Horizontal scroll offset in pixels. */
        float y;     /**< Vertical scroll offset in pixels. */
        float max_x; /**< Largest horizontal offset er_scroll_view_set_offset() accepts. */
        float max_y; /**< Largest vertical offset er_scroll_view_set_offset() accepts. */
    } ERScrollOffset;

    /**
     * @brief Reads the scroll offset of a ScrollView node and its scroll range.
     *
     * The range comes from the last er_commit(): content added since then is not counted until the
     * next one.
     *
     * @param[in]  node  ScrollView node to read.
     * @param[out] out   Receives the offset and the largest offset on each axis.
     *
     * @return true if @p node is a ScrollView and @p out was written.
     */
    bool er_scroll_view_get_offset(const ERNode* node, ERScrollOffset* out);

    /**
     * @brief Registers an event handler on a node.
     *
     * Replaces any previously registered handler for the same event type.
     *
     * @param[in] node       Target node.
     * @param[in] event      Event type to listen for.
     * @param[in] callback   Callback to invoke when the event fires, or NULL to remove.
     * @param[in] user_data  Opaque pointer forwarded to the callback.
     */
    void er_event_set(ERNode* node, EREventType event, EREventFn callback, void* user_data);

    /**
     * @brief Registers a gesture responder query callback on a node.
     *
     * Query callbacks return a bool and participate in the capture/bubble negotiation
     * protocol that decides which node owns the active gesture. Replaces any previously
     * registered callback for the same query type.
     *
     * @param[in] node       Target node.
     * @param[in] query      Query type (see ERResponderQuery).
     * @param[in] callback   Callback to invoke during negotiation, or NULL to remove.
     * @param[in] user_data  Opaque pointer forwarded to the callback.
     */
    void er_responder_query_set(ERNode* node, ERResponderQuery query, ERResponderQueryFn callback, void* user_data);

    /**
     * @brief Returns how many fingers are currently down (touch sequences in flight).
     *
     * This is RN's `gestureState.numberActiveTouches` — what a gesture recogniser reads to tell a
     * one-finger pan from a two-finger one. The engine owns the per-finger touch slots, so neither an
     * compiled app nor a JS module can count them for itself without shadowing every touch event.
     *
     * Counts fingers whose touch-down landed on a node: a touch that hit nothing starts no sequence
     * and so is not tracked.
     *
     * @return Number of active touches, 0 when nothing is down.
     */
    int er_touch_active_count(void);

    /*------------------------------------------------------------------------------------------------------
     - Focus (for devices driven by keys or an encoder; the host calls are in er_host.h)
     ------------------------------------------------------------------------------------------------------*/

/** @brief ERProps.focusable: the node decides by what it is. A node with a press handler, a Switch, an
 *         editable TextInput and an adjustable Arc take the focus. */
#define ER_FOCUSABLE_AUTO 0U
#define ER_FOCUSABLE_YES 1U /**< The node takes the focus, whatever it is. */
#define ER_FOCUSABLE_NO 2U  /**< The node never takes the focus. */

/** @brief The focus ring's colour and width until er_focus_set_ring() changes them. */
#define ER_FOCUS_RING_COLOR 0xFF4488FFU
#define ER_FOCUS_RING_WIDTH 2

    /**
     * @brief Gives a node the focus, or takes it from the node that has it.
     *
     * Fires ER_EVENT_BLUR on the node that had the focus, then ER_EVENT_FOCUS on the new one. A TextInput
     * given the focus takes the typing as with er_text_input_focus(). A node that cannot take the focus
     * (see ERProps.focusable; hidden, or outside the Modal that is showing) is left alone. The next
     * er_commit() scrolls the ScrollViews around the node to bring it into view.
     *
     * @param[in] node  Node to focus, or NULL to leave nothing focused.
     */
    void er_focus_set(ERNode* node);

    /**
     * @brief Returns the node that has the focus, a focused TextInput included, or NULL.
     */
    ERNode* er_focus_get(void);

    /**
     * @brief Reports whether er_focus_activate() has put the focused node into editing.
     *
     * While editing, er_focus_move() changes the focused Dial's value or scrolls the focused ScrollView.
     */
    bool er_focus_is_editing(void);

    /**
     * @brief Sets the ring the engine draws inside the focused node's box.
     *
     * The ring shows once the host has moved or activated the focus, and hides at the next touch. It is drawn
     * at twice the width while the node is being edited. A node with ERProps.focus_ring_off draws none.
     *
     * @param[in] color  ARGB8888 ring colour.
     * @param[in] width  Ring width in pixels; 0 draws no ring on any node.
     */
    void er_focus_set_ring(uint32_t color, int width);

    /*------------------------------------------------------------------------------------------------------
     - On-screen software keyboard (compiled in only when ERUI_ONSCREEN_KEYBOARD=1; for touch-only devices)
     ------------------------------------------------------------------------------------------------------*/

    /** @brief What a keyboard key does when pressed. */
    typedef enum ERKeyboardKeyType
    {
        ER_KEYBOARD_KEY_CHAR = 0,    /**< types the key's `text` (a letter, digit, symbol, or " " for space) */
        ER_KEYBOARD_KEY_BACKSPACE,   /**< deletes the character before the cursor */
        ER_KEYBOARD_KEY_DONE,        /**< submits the input, then dismisses the keyboard (blurs the input) */
        ER_KEYBOARD_KEY_LAYER,       /**< switches the visible layer to `layer` (shift / 123 / #+= / ABC) */
        ER_KEYBOARD_KEY_CURSOR_LEFT, /**< moves the cursor one character left */
        ER_KEYBOARD_KEY_CURSOR_RIGHT /**< moves the cursor one character right */
    } ERKeyboardKeyType;

    /** @brief A symbol the engine draws on a key in place of its label, in the key's label color and sized from
     *         the label font size. */
    typedef enum ERKeyboardIcon
    {
        ER_KEYBOARD_ICON_NONE = 0,  /**< the label */
        ER_KEYBOARD_ICON_BACKSPACE, /**< a left-pointing tag with a cross */
        ER_KEYBOARD_ICON_ENTER,     /**< a return arrow */
        ER_KEYBOARD_ICON_SHIFT,     /**< an up arrow */
        ER_KEYBOARD_ICON_HIDE       /**< a down chevron */
    } ERKeyboardIcon;

    /** @brief One key. `span` is its width in grid columns; rows are laid out proportionally so keys flex
     *         to any screen width. For ER_KEYBOARD_KEY_LAYER, `highlight_layer` (else 0xFF) draws the key active
     *         when that layer is showing — e.g. a shift key lit on the UPPERCASE layer. A `one_shot` layer key
     *         switches for one character: the next ER_KEYBOARD_KEY_CHAR typed returns to the layer it was
     *         pressed on. */
    typedef struct ERKeyboardKey
    {
        const char* label;       /**< text shown on the key; NULL falls back to `text` */
        const char* text;        /**< string typed for ER_KEYBOARD_KEY_CHAR (e.g. "a", " "); ignored otherwise */
        uint8_t type;            /**< ERKeyboardKeyType */
        uint8_t layer;           /**< target layer for ER_KEYBOARD_KEY_LAYER */
        uint8_t span;            /**< width in grid columns (>= 1) */
        uint8_t highlight_layer; /**< highlight this key while this layer shows (0xFF = never) */
        uint8_t icon;            /**< ERKeyboardIcon drawn in place of the label (0 = the label) */
        uint8_t one_shot;        /**< for ER_KEYBOARD_KEY_LAYER: 1 = return after the next character key */
        uint32_t fill_color;     /**< this key's fill ARGB (0 = the config's key_color) */
        uint32_t label_color;    /**< this key's label or icon ARGB (0 = the config's label_color) */
    } ERKeyboardKey;

    /** @brief A row of keys (laid out left→right, centred when narrower than the grid). */
    typedef struct ERKeyboardRow
    {
        const ERKeyboardKey* keys;
        uint8_t count;
    } ERKeyboardRow;

    /** @brief One layer (page) of rows — e.g. lowercase, UPPERCASE, numbers, symbols. */
    typedef struct ERKeyboardLayer
    {
        const ERKeyboardRow* rows;
        uint8_t count;
    } ERKeyboardLayer;

    /** @brief A layout an input picks by its place in ERKeyboardConfig.layouts. */
    typedef struct ERKeyboardLayout
    {
        const ERKeyboardLayer* layers;
        uint8_t layer_count;
    } ERKeyboardLayout;

    /** @brief The layout a TextInput brings up (ERProps.keyboard_type). A type with no layout behind it shows
     *         the default one. Each layout starts on its layer 0, and the strip is as tall as its own rows. */
#define ER_KEYBOARD_TYPE_DEFAULT 0U /**< the config's `layers`, or the built-in QWERTY */
#define ER_KEYBOARD_TYPE_NUMERIC 1U /**< the built-in number pad */
#define ER_KEYBOARD_TYPE_CUSTOM 2U  /**< this plus n is the config's `layouts[n]` */

    /** @brief What the keyboard's done keys read while a TextInput has the focus (ERProps.return_key_type). Any but
     *         the default replaces the key's own label or icon. */
#define ER_RETURN_KEY_DEFAULT 0U /**< the key's own label, or a return arrow while the key adds a line */
#define ER_RETURN_KEY_DONE 1U
#define ER_RETURN_KEY_GO 2U
#define ER_RETURN_KEY_NEXT 3U
#define ER_RETURN_KEY_SEARCH 4U
#define ER_RETURN_KEY_SEND 5U

    /** @brief What the return key, or the keyboard's done key, does in a TextInput (ERProps.submit_behavior). */
#define ER_SUBMIT_BEHAVIOR_DEFAULT 0U         /**< a line break in a multiline input, a submit in any other */
#define ER_SUBMIT_BEHAVIOR_SUBMIT 1U          /**< submits and keeps the focus */
#define ER_SUBMIT_BEHAVIOR_BLUR_AND_SUBMIT 2U /**< submits, then gives up the focus */
#define ER_SUBMIT_BEHAVIOR_NEWLINE 3U         /**< adds a line break; a single-line input submits and blurs */

/** @brief An ERKeyboardConfig.slide_duration_ms that shows and hides the keyboard in one frame. */
#define ER_KEYBOARD_NO_SLIDE 0xFFFFU

    /** @brief Full keyboard description supplied by the app. Any color/size left 0 uses the engine default,
     *         so a caller can override just a few fields. `layers` NULL keeps the built-in QWERTY layout. */
    typedef struct ERKeyboardConfig
    {
        const ERKeyboardLayer* layers; /**< layer array; NULL = built-in QWERTY (lower/UPPER/123/#+=) */
        uint8_t layer_count;
        uint8_t grid_columns;            /**< total columns a row's spans add up to (0 = 20) */
        uint16_t row_height_px;          /**< height of each key row (0 = auto, ~1/11 of the screen height) */
        uint8_t key_gap_px;              /**< gap inset around each key (0 = 2) */
        uint8_t key_radius_px;           /**< key corner radius (0 = 5) */
        uint16_t font_size_px;           /**< label font size (0 = 16) */
        uint32_t panel_color;            /**< strip backdrop ARGB (0 = default) */
        uint32_t key_color;              /**< key fill ARGB (0 = default) */
        uint32_t key_active_color;       /**< highlighted-key fill ARGB (0 = default) */
        uint32_t label_color;            /**< key label ARGB (0 = default) */
        uint32_t key_pressed_color;      /**< fill ARGB of the key under the finger (0 = default) */
        uint16_t key_repeat_delay_ms;    /**< hold before a character, backspace or cursor key repeats (0 = 500) */
        uint16_t key_repeat_interval_ms; /**< time between repeats after that (0 = 80) */
        const ERKeyboardLayout* layouts; /**< more layouts, for inputs whose keyboard_type names one; NULL = none */
        uint8_t layout_count;
        const char* font_family;    /**< label font family; NULL or "" = built-in Inter */
        uint16_t slide_duration_ms; /**< time to slide in or out (0 = 200, ER_KEYBOARD_NO_SLIDE = no slide) */
    } ERKeyboardConfig;

    /**
     * @brief Supplies a custom on-screen-keyboard layout / appearance, replacing the built-in QWERTY.
     *
     * Only takes effect when the engine is built with ERUI_ONSCREEN_KEYBOARD=1 (a no-op otherwise). The
     * config (and every array / string it points at) must stay alive for as long as the keyboard is used —
     * pass static data. Pass NULL to restore the built-in default. Layout is span-proportional, so the same
     * config flexes across screen sizes. There is no auto-scroll-into-view yet, so place inputs above the
     * keyboard's bottom strip.
     *
     * @param[in] config  Keyboard description, or NULL for the built-in QWERTY.
     */
    void er_keyboard_set_config(const ERKeyboardConfig* config);

    /**
     * @brief Called when the on-screen keyboard shows or hides.
     *
     * @param[in] shown      true when it has shown, false when it has hidden.
     * @param[in] user_data  The pointer given to er_keyboard_set_listener().
     */
    typedef void (*ERKeyboardListener)(bool shown, void* user_data);

    /**
     * @brief Sets the one listener told when the on-screen keyboard shows or hides.
     *
     * It shows when a TextInput takes the focus with none focused before, and hides when the focus goes.
     * Moving the focus from one input to another tells nothing, unless the new input's layout makes the strip
     * a different height: then it is told the keyboard has shown again. Never called when the engine is built
     * without ERUI_ONSCREEN_KEYBOARD=1. er_reset() hides the keyboard without a call.
     *
     * @param[in] listener   The listener, or NULL for none.
     * @param[in] user_data  Passed back to the listener.
     */
    void er_keyboard_set_listener(ERKeyboardListener listener, void* user_data);

    /**
     * @brief Reads the strip of the screen the on-screen keyboard covers.
     *
     * @param[out] frame  The strip, in screen pixels.
     *
     * @return true when the keyboard is showing; false when it is hidden or not compiled in.
     */
    bool er_keyboard_get_frame(ERRect* frame);

    /**
     * @brief Gives keyboard focus to a TextInput node.
     *
     * Blurs whichever node had the focus, marks the node dirty to draw the cursor,
     * and fires ER_EVENT_FOCUS on the new node and ER_EVENT_BLUR on the old one.
     * The cursor starts at the end of the text.
     * The old node has lost the focus by the time its blur handler runs, so the handler may blur again
     * to no effect. A focus the handler gives an input itself stands, in place of this one.
     *
     * @param[in] node  TextInput node to focus, or NULL to only blur.
     */
    void er_text_input_focus(ERNode* node);

    /**
     * @brief Removes keyboard focus from whichever TextInput currently has it.
     *
     * Fires ER_EVENT_BLUR on the previously focused node and marks it dirty.
     * No-op when no input is focused.
     */
    void er_text_input_blur(void);

    /**
     * @brief Returns a pointer to the TextInput node's current text buffer.
     *
     * The returned pointer is valid until the node is destroyed or its text is
     * modified by er_text_input_set_text() or a key event.
     *
     * @param[in] node  TextInput node.
     *
     * @return Null-terminated UTF-8 string, or NULL if node is not a TextInput.
     */
    const char* er_text_input_get_text(const ERNode* node);

    /**
     * @brief Replaces the TextInput node's current text with the supplied string.
     *
     * Fires no event. Truncates at ER_TEXT_MAX bytes. On the focused input, a cursor
     * at the end stays at the end and one inside the text keeps its place.
     *
     * er_node_set_props() calls this for a TextInput whose props have a text, the empty
     * string included. Such an input is controlled: a typed edit fires
     * ER_EVENT_CHANGE_TEXT, and is undone unless the input is given its text again
     * before the handler returns. Props with a NULL text leave the input's text alone,
     * and so do props whose text_is_default is set, once the node's props have carried a text
     * or it has been typed into.
     *
     * @param[in] node  TextInput node.
     * @param[in] text  Null-terminated UTF-8 string.
     */
    void er_text_input_set_text(ERNode* node, const char* text);

    /**
     * @brief Sets inline text spans on a Text node, enabling per-span style overrides.
     *
     * When count > 0 the node renders using the provided span array instead of its
     * text string.  Each span contributes a UTF-8 text fragment; style fields left at
     * their sentinel values inherit from the node's base ERProps: color == 0,
     * font_size == 0, font_weight == 0xFF, font_style == 0xFF, text_decoration == 0xFF,
     * letter_spacing == ER_LAYOUT_AUTO.  Passing count == 0 or spans == NULL reverts to
     * single-string rendering.
     *
     * @param[in] node   Text node to configure.
     * @param[in] spans  Array of span descriptors; may be NULL when count == 0.
     * @param[in] count  Number of spans; clamped to ER_TEXT_MAX_SPANS.
     */
    void er_node_set_text_spans(ERNode* node, const ERTextSpan* spans, uint8_t count);

    /**
     * @brief Stops every Text node reading a string: a text, font family or span text that points at it
     *        becomes empty.
     *
     * Call it before freeing a string a node may still show, when the node gets no new props first.
     *
     * @param[in] string  The string about to go; NULL does nothing.
     */
    void er_drop_text(const char* string);

    /**
     * @brief Sets the vector op-tape and paint table on an ER_NODE_VECTOR (Svg) node.
     *
     * The node re-rasterizes its shapes into its layout box on the next paint. The op-tape and paints
     * are copied into engine-owned storage (bounded; excess is dropped). Passing op_count == 0 clears the
     * node's geometry. The node takes its size from its layout/style (width/height), not the tape.
     *
     * @param[in] node            Vector node to configure (no-op for other node types).
     * @param[in] ops             Flat op-tape (see the ER_VECTOR_OP_* contract above).
     * @param[in] op_count        Number of floats in @p ops.
     * @param[in] paints          Paint table (one ERVectorPaint per shape).
     * @param[in] paint_count     Number of paint entries.
     * @param[in] gradients       Gradient table the paints index into (ERUI_GRADIENT).
     * @param[in] gradient_count  Number of gradient entries.
     */
    void er_node_set_vector_ops(ERNode* node,
                                const float* ops,
                                int op_count,
                                const ERVectorPaint* paints,
                                int paint_count,
                                const ERVectorGradient* gradients,
                                int gradient_count);

    /**
     * @brief Restricts the next commit's damage for a vector node to a sub-region of its box.
     *
     * By default a changed vector node damages (repaints + flushes) its whole layout box. For an
     * interactive update that only touches a small area (e.g. a dial handle moving), call this with the
     * node-local bounding rect of the change; the engine then damages only that rect, so the repaint and
     * panel flush stay tight. The hint applies to ONE commit and is cleared after; er_node_set_vector_ops
     * resets it to a full-box repaint. The rect is intersected with the node box; its corners are clipped to
     * ±16383 first, which holds any box, so a huge rect still covers what it says.
     *
     * @param[in] node    Vector node (no-op for other types).
     * @param[in] x       Sub-rect left, in node-local pixels.
     * @param[in] y       Sub-rect top, in node-local pixels.
     * @param[in] width   Sub-rect width.
     * @param[in] height  Sub-rect height.
     */
    void er_node_set_vector_dirty_rect(ERNode* node, int x, int y, int width, int height);

    /*----------------------------------------------------------------------------------------------------------------------
     - Layout animation
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief 300 ms timing animation with ease-in-out cubic.
     *
     * Mirrors React Native's LayoutAnimation.Presets.easeInEaseOut.
     */
    extern const ERLayoutAnimationConfig ER_LAYOUT_ANIMATION_EASE_IN_EASE_OUT;

    /**
     * @brief 300 ms timing animation with linear easing.
     *
     * Mirrors React Native's LayoutAnimation.Presets.linear.
     */
    extern const ERLayoutAnimationConfig ER_LAYOUT_ANIMATION_LINEAR;

    /**
     * @brief Spring animation using the default React Native spring parameters.
     *
     * Mirrors React Native's LayoutAnimation.Presets.spring.
     */
    extern const ERLayoutAnimationConfig ER_LAYOUT_ANIMATION_SPRING;

    /**
     * @brief Registers a layout animation config to apply on the next er_commit().
     *
     * On the next commit every node whose computed layout rectangle changed from the
     * previous commit will animate from its current display position to the new computed
     * position using this config.  The config is consumed after one commit and has no
     * effect on subsequent commits unless er_layout_animation_configure_next() is called again.
     *
     * Nodes that are appearing for the first time (prev computed rect was zero-size) are
     * snapped to their target immediately without animation; they are treated as creations
     * rather than updates.
     *
     * @param[in] config  Layout animation config. NULL is a no-op.
     */
    void er_layout_animation_configure_next(const ERLayoutAnimationConfig* config);

    /**
     * @brief Reports whether a layout-animation config is armed for the next commit.
     *
     * Returns true between an er_layout_animation_configure_next() call and the er_commit() that
     * consumes it; false otherwise.  Useful for coordinating layout transitions (e.g. avoid
     * arming a second config before the first is consumed).
     *
     * @return true when a configured layout animation has not yet been consumed by a commit.
     */
    bool er_layout_animation_has_pending(void);

#ifdef __cplusplus
}
#endif

#endif
