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

#include "perf_overlay.h"

#if ERUI_PERF_OVERLAY

#include "renderer_internal.h" /* er_blit_fill */
#include "text_renderer.h"     /* er_text_render / er_text_measure */

#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define ER_PERF_FONT_SIZE 16U /* metric text size in pixels */
#define ER_PERF_PADDING 6     /* inner padding around the text block */
/* The panel background MUST be opaque: a redraw composites over the persistent framebuffer, so a
 * translucent box would let the previous text bleed through and leave a fading ghost. */
#define ER_PERF_BACKGROUND 0xFF141A24U /* opaque dark panel */
#define ER_PERF_FOREGROUND 0xFF7CF08CU /* light-green metric text */
/* Clamp so a stray count can't run away. Sized to fit a host's own metrics (FPS/CPU/heap) plus the
 * ER_PERF_OVERLAY_LINES frame-instrumentation lines from er_perf_overlay_lines(). */
#define ER_PERF_MAX_LINES 16
/* Bytes of a line kept to tell whether it changed. A longer line is drawn every time. */
#define ER_PERF_LINE_BYTES 48

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/* What the framebuffer holds from the last draw. A panel of width 0 means nothing. */
static ERRect s_drawn_panel;
static int s_drawn_line_height;
static int s_drawn_line_count;
static char s_drawn_lines[ER_PERF_MAX_LINES][ER_PERF_LINE_BYTES];

/* The widest the text has been. See er_perf_overlay_draw(). */
static int s_sticky_width;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Draws one line of text on its row of the panel. */
static void draw_line(const ERRect* panel, const char* line, int line_index, int line_height)
{
    ERTextRenderParams params;
    memset(&params, 0, sizeof(params));
    params.text = line;
    params.clip.x = panel->x + ER_PERF_PADDING;
    params.clip.y = panel->y + ER_PERF_PADDING + line_index * line_height;
    params.clip.width = panel->width - ER_PERF_PADDING * 2;
    params.clip.height = line_height;
    params.color = ER_PERF_FOREGROUND;
    params.font_size = (uint16_t)ER_PERF_FONT_SIZE;
    params.font_family = NULL;
    er_text_render(&params);
}

/** @brief The rect of one line's row, inside the padding. */
static ERRect line_rect(const ERRect* panel, int line_index, int line_height)
{
    const ERRect rect = {panel->x + ER_PERF_PADDING,
                         panel->y + ER_PERF_PADDING + line_index * line_height,
                         panel->width - ER_PERF_PADDING * 2,
                         line_height};
    return rect;
}

/**
 * @brief Draws a part of the panel: the whole of it, or one line's row.
 *
 * @param[in] area        What to draw, inside the panel.
 * @param[in] panel       The panel's rect.
 * @param[in] lines       Every line of the panel.
 * @param[in] line_count  Number of lines.
 * @param[in] line_index  The line whose row @p area is, or -1 for the whole panel.
 * @param[in] line_height Height of a line.
 */
static void draw_area(const ERRect* area,
                      const ERRect* panel,
                      const char* const* lines,
                      int line_count,
                      int line_index,
                      int line_height)
{
    er_blit_fill(ER_PERF_BACKGROUND, area->x, area->y, area->width, area->height);
    if (line_index >= 0)
    {
        draw_line(panel, lines[line_index] ? lines[line_index] : "", line_index, line_height);
        return;
    }
    for (int index = 0; index < line_count; index++)
    {
        if (lines[index])
        {
            draw_line(panel, lines[index], index, line_height);
        }
    }
}

/** @brief Draws a part of the panel, through strips of its own on a backend that bands by pixels. */
static void draw_area_on_screen(const ERRect* area,
                                const ERRect* panel,
                                const char* const* lines,
                                int line_count,
                                int line_index,
                                int line_height,
                                int screen_width,
                                int screen_height)
{
    const EmbeddedRenderBackend* backend = er_backend();
    if (!er_backend_bands_by_pixels(backend))
    {
        draw_area(area, panel, lines, line_count, line_index, line_height);
        return;
    }

    /* No strip is open after a commit, so the panel goes through strips of its own. It is opaque, so
     * a strip needs nothing from beneath it. */
    const int left = area->x < 0 ? 0 : area->x;
    const int top = area->y < 0 ? 0 : area->y;
    const int right = area->x + area->width > screen_width ? screen_width : area->x + area->width;
    const int bottom = area->y + area->height > screen_height ? screen_height : area->y + area->height;
    if (right <= left || bottom <= top)
        return;
    const int budget_rows = backend->band_pixels / (right - left);
    const int strip_rows = budget_rows > 0 ? budget_rows : 1;
    for (int strip_top = top; strip_top < bottom; strip_top += strip_rows)
    {
        const int strip_height = bottom - strip_top < strip_rows ? bottom - strip_top : strip_rows;
        backend->band_begin(left, strip_top, right - left, strip_height, backend->context);
        er_set_band_rect(left, strip_top, right - left, strip_height);
        draw_area(area, panel, lines, line_count, line_index, line_height);
        backend->band_flush(backend->context);
    }
    er_set_band(0, 0);
}

/** @brief Grows @p into to cover @p rect; an empty @p into becomes @p rect. */
static void union_rect(ERRect* into, const ERRect* rect)
{
    if (into->width <= 0 || into->height <= 0)
    {
        *into = *rect;
        return;
    }
    const int right = into->x + into->width > rect->x + rect->width ? into->x + into->width : rect->x + rect->width;
    const int bottom =
        into->y + into->height > rect->y + rect->height ? into->y + into->height : rect->y + rect->height;
    into->x = into->x < rect->x ? into->x : rect->x;
    into->y = into->y < rect->y ? into->y : rect->y;
    into->width = right - into->x;
    into->height = bottom - into->y;
}

/** @brief Whether a line differs from what its row holds, keeping the new text when it does. */
static bool line_changed(int line_index, const char* line)
{
    const char* text = line ? line : "";
    const size_t length = strlen(text);
    char* kept = s_drawn_lines[line_index];
    if (length < ER_PERF_LINE_BYTES && strcmp(kept, text) == 0)
    {
        return false;
    }
    const size_t kept_length = length < ER_PERF_LINE_BYTES ? length : ER_PERF_LINE_BYTES - 1;
    memcpy(kept, text, kept_length);
    kept[kept_length] = '\0';
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void er_perf_overlay_draw(int screen_width,
                          int screen_height,
                          const char* const* lines,
                          int line_count,
                          ERRect* out_panel,
                          ERRect* out_drawn)
{
    const ERRect empty = {0, 0, 0, 0};
    if (out_panel)
        *out_panel = empty;
    if (out_drawn)
        *out_drawn = empty;

    if (!lines || line_count <= 0 || screen_width <= 0 || screen_height <= 0)
    {
        return;
    }
    if (line_count > ER_PERF_MAX_LINES)
    {
        line_count = ER_PERF_MAX_LINES;
    }

    /* Measure the widest line and the font's natural line height. */
    int max_width = 0;
    int line_height = 0;
    for (int line_index = 0; line_index < line_count; line_index++)
    {
        if (!lines[line_index])
        {
            continue;
        }
        int width = 0;
        int height = 0;
        er_text_measure(lines[line_index], (uint16_t)ER_PERF_FONT_SIZE, NULL, 0, 0, &width, &height);
        if (width > max_width)
        {
            max_width = width;
        }
        if (height > line_height)
        {
            line_height = height;
        }
    }
    if (max_width <= 0 || line_height <= 0)
    {
        return;
    }

    /* Grow-only width: the panel is anchored to a fixed right edge, so if it could shrink as a number
     * gets narrower (proportional font) the old, wider text would peek out past the new background.
     * Keeping the width monotonic (it stabilises within a couple of updates) keeps the box stationary
     * and the background always covering the previous frame's text. */
    if (max_width > s_sticky_width)
    {
        s_sticky_width = max_width;
    }

    ERRect panel;
    panel.width = s_sticky_width + ER_PERF_PADDING * 2;
    panel.height = line_height * line_count + ER_PERF_PADDING * 2;
    /* Flush in the corner: a host can leave the panel's rect to itself (er_set_reserved_rect), and a
     * rect on two edges cuts the app's damage into two passes, not four. */
    panel.x = screen_width - panel.width;
    panel.y = screen_height - panel.height;
    if (out_panel)
        *out_panel = panel;

    /* A panel that moved or changed shape is drawn whole. Otherwise only the lines whose text changed. */
    const bool whole = panel.x != s_drawn_panel.x || panel.y != s_drawn_panel.y || panel.width != s_drawn_panel.width
                       || panel.height != s_drawn_panel.height || line_height != s_drawn_line_height
                       || line_count != s_drawn_line_count;
    ERRect drawn = {0, 0, 0, 0};
    if (whole)
    {
        for (int line_index = 0; line_index < line_count; line_index++)
        {
            (void)line_changed(line_index, lines[line_index]);
        }
        draw_area_on_screen(&panel, &panel, lines, line_count, -1, line_height, screen_width, screen_height);
        drawn = panel;
    }
    else
    {
        for (int line_index = 0; line_index < line_count; line_index++)
        {
            if (!line_changed(line_index, lines[line_index]))
            {
                continue;
            }
            const ERRect row = line_rect(&panel, line_index, line_height);
            draw_area_on_screen(&row, &panel, lines, line_count, line_index, line_height, screen_width, screen_height);
            union_rect(&drawn, &row);
        }
    }
    s_drawn_panel = panel;
    s_drawn_line_height = line_height;
    s_drawn_line_count = line_count;
    if (out_drawn)
        *out_drawn = drawn;
}

void er_perf_overlay_reset(void)
{
    s_drawn_panel = (ERRect){0, 0, 0, 0};
}

#else /* ERUI_PERF_OVERLAY == 0 : compiled out */

void er_perf_overlay_draw(int screen_width,
                          int screen_height,
                          const char* const* lines,
                          int line_count,
                          ERRect* out_panel,
                          ERRect* out_drawn)
{
    (void)screen_width;
    (void)screen_height;
    (void)lines;
    (void)line_count;
    const ERRect empty = {0, 0, 0, 0};
    if (out_panel)
        *out_panel = empty;
    if (out_drawn)
        *out_drawn = empty;
}

void er_perf_overlay_reset(void) {}

#endif
