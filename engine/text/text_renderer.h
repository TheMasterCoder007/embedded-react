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

#ifndef EMBEDDED_REACT_TEXT_RENDERER_H
#define EMBEDDED_REACT_TEXT_RENDERER_H

#include "er_scene.h"
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Requested font size is clamped to this range before the registry is asked.
 *
 * The floor is where a bitmap glyph stops being legible; the ceiling is the largest size the font baker
 * bakes. The registry picks the nearest size it has either way. Drawing, BOTH measure paths and anything sized to match
 * the text clamp through er_text_clamp_font_size(), because measuring at one size and drawing at another lays the text
 * out wrong.
 */
#define TEXT_FONT_SIZE_MIN 8U
#define TEXT_FONT_SIZE_MAX ER_FONT_SIZE_MAX

/** @brief Clamps a requested font size to [TEXT_FONT_SIZE_MIN, TEXT_FONT_SIZE_MAX]. */
static inline uint16_t er_text_clamp_font_size(uint16_t font_size)
{
    if (font_size < TEXT_FONT_SIZE_MIN)
        return TEXT_FONT_SIZE_MIN;
    return (font_size > TEXT_FONT_SIZE_MAX) ? TEXT_FONT_SIZE_MAX : font_size;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Parameters passed to er_text_render().
 *
 * Zero-initialise and set only the fields you need.  Defaults produce left-aligned
 * word-wrapped text at the font's natural line height with no decoration.
 */
typedef struct ERTextRenderParams
{
    const char* text;        /**< Null-terminated UTF-8 string. May be NULL (no-op). */
    ERRect clip;             /**< Clipping and layout rectangle in framebuffer coordinates. */
    uint32_t color;          /**< Straight-alpha ARGB8888 text color. */
    uint16_t font_size;      /**< Desired font size in pixels (clamped to [8, 500]). */
    const char* font_family; /**< Font family name, or NULL for the built-in default. */
    uint8_t text_align;      /**< ERTextAlign — default ER_TEXT_ALIGN_LEFT. */
    uint8_t number_of_lines; /**< Maximum rendered lines; 0 = unlimited. */
    uint8_t ellipsize_mode;  /**< ERTextEllipsize — applied when number_of_lines truncates. */
    uint8_t text_decoration; /**< ERTextDecoration — default none. */
    uint8_t font_weight;     /**< 0 = normal, 1 = bold (synthetic double-pass). */
    uint8_t font_style;      /**< ERFontStyle — 0 = normal, 1 = italic (synthetic shear). */
    int16_t line_height;     /**< Line height in pixels; 0 = use the font's natural value. */
    int16_t letter_spacing;  /**< Extra pixels added to each glyph advance; may be negative. */
    uint8_t span_count;      /**< 0 = use text; >0 = render using spans[] instead. */
    const ERTextSpan* spans; /**< Span array; NULL or ignored when span_count == 0. */
} ERTextRenderParams;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Renders UTF-8 text into a clipping rectangle with full layout control.
 *
 * Text wraps on word boundaries when adding the next word would exceed the right edge
 * of clip.  Falls back to character-boundary wrapping for single words wider than clip.
 * Rendering stops when the next line falls below the bottom of clip or number_of_lines
 * is reached.  Codepoints outside the font's coverage fall back to '?'.
 *
 * @param[in] params  Rendering parameters; must not be NULL.
 */
void er_text_render(const ERTextRenderParams* params);

/**
 * @brief Measures the pixel dimensions of a UTF-8 string without rendering it.
 *
 * Computes the width of all codepoints on a single line (newlines are ignored) plus
 * letter_spacing for each glyph.  The height is the font's natural line height.
 *
 * @param[in]  text           Null-terminated UTF-8 string to measure.
 * @param[in]  font_size      Desired font size in pixels (clamped to [8, 500]).
 * @param[in]  font_family    Font family name, or NULL for the built-in default.
 * @param[in]  letter_spacing Extra pixels per glyph advance (same as ERTextRenderParams).
 * @param[in]  font_weight    0 = normal; non-zero = bold (adds the faux-bold +1px/glyph the
 *                            renderer applies, so the measured width matches what is drawn).
 * @param[out] out_width      Receives the measured width in pixels.
 * @param[out] out_height     Receives the font's line height in pixels.
 */
void er_text_measure(const char* text,
                     uint16_t font_size,
                     const char* font_family,
                     int16_t letter_spacing,
                     uint8_t font_weight,
                     int* out_width,
                     int* out_height);

/**
 * @brief Measures inline text spans the way they are rendered (single line, base font).
 *
 * Mirrors the span renderer: every span uses the node's base font (per-span font_size is not
 * applied to advances), with per-span letter_spacing and bold resolved from sentinels against the
 * base values.  This keeps an auto-sized Text node wide enough for bold/styled runs so trailing
 * glyphs are not clipped.
 *
 * @param[in]  spans               Span array (as set via er_node_set_text_spans).
 * @param[in]  span_count          Number of spans.
 * @param[in]  font_size           Base font size in pixels (clamped to [8, 500]).
 * @param[in]  font_family         Base font family name, or NULL for the built-in default.
 * @param[in]  base_letter_spacing Node letter_spacing; a span inherits it when its own is AUTO.
 * @param[in]  base_font_weight    0 = normal; non-zero = bold; a span inherits it when weight is 0xFF.
 * @param[out] out_width           Receives the measured width in pixels.
 * @param[out] out_height          Receives the font's line height in pixels.
 */
void er_text_measure_spans(const ERTextSpan* spans,
                           uint8_t span_count,
                           uint16_t font_size,
                           const char* font_family,
                           int16_t base_letter_spacing,
                           uint8_t base_font_weight,
                           int* out_width,
                           int* out_height);

/**
 * @brief Measures the lines er_text_render() breaks a text into at a given width, without rendering it.
 *
 * Breaks exactly as er_text_render() does with a clip max_width pixels wide: on word boundaries at the
 * advance each glyph is drawn with (span styles and faux bold included), at explicit newlines, and at
 * most number_of_lines lines (0 = unlimited). Of params only the text or spans, font_size, font_family,
 * font_weight, letter_spacing and number_of_lines are read; the clip is ignored.
 *
 * @param[in]  params     Text and style, as passed to er_text_render(); must not be NULL.
 * @param[in]  max_width  Width to break at in pixels; 0 or less breaks at explicit newlines only.
 * @param[out] out_width  Receives the widest line's width in pixels (trailing whitespace excluded).
 * @param[out] out_lines  Receives the number of lines; 0 for empty text.
 */
void er_text_measure_lines(const ERTextRenderParams* params, int max_width, int* out_width, int* out_lines);

/**
 * @brief Breaks one line off a text, as er_text_render() breaks it in a clip max_width pixels wide.
 *
 * Spans and number_of_lines are not read: the text is one run.
 *
 * @param[in]  params      Style, as passed to er_text_render(); must not be NULL.
 * @param[in]  max_width   Width to break at in pixels; 0 or less breaks at explicit newlines only.
 * @param[in]  text        Where the line begins: the start of the text, or what an earlier call returned.
 * @param[out] out_start   Receives the first byte the line draws, past any whitespace it skips.
 * @param[out] out_length  Receives the bytes the line draws.
 *
 * @return Where the next line begins, or NULL when nothing is left to draw.
 */
const char* er_text_next_line(
    const ERTextRenderParams* params, int max_width, const char* text, const char** out_start, int* out_length);

/**
 * @brief Forgets the line breaks er_text_render() carries from one band strip to the next.
 *
 * A strip resumes a long text at the line the strip above drew first. That holds for one commit, while no
 * text changes, so the compositor calls this before it draws a commit's strips.
 */
void er_text_resume_reset(void);

#endif
