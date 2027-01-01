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

#include "rrect.h"
#include "renderer_internal.h"
#include <math.h>
#include <string.h>

/* ERUI_BORDER_AA is defaulted in rrect.h, so every rasterizer that masks to a rounded edge agrees. */

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief ERRRectBorder::style values. */
#define BORDER_STYLE_SOLID 0
#define BORDER_STYLE_DASHED 1

/** @brief Nominal dash and dot patterns in pixels, before they are stretched to fit the perimeter. */
#define BORDER_DASH_LENGTH 8.0f
#define BORDER_DASH_GAP 6.0f
#define BORDER_DOT_LENGTH 3.0f
#define BORDER_DOT_GAP 3.0f

/** @brief Full scale of mix_argb()'s blend position. */
#define MIX_POSITION_SCALE 256

/** @brief atan_ratio()'s polynomial: pi/4 and its two correction terms. */
#define ATAN_RATIO_QUARTER_PI 0.7853981634f
#define ATAN_RATIO_POLY_A 0.2447f
#define ATAN_RATIO_POLY_B 0.0663f

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Scales ONLY the alpha channel of a straight-alpha ARGB8888 color by a coverage byte.
 *
 * The straight-alpha counterpart of er_px_scale_premul(): the colour channels are left alone because
 * they are not premultiplied. Applying the premultiplied variant here would darken the colour as well
 * as fade it.
 *
 * @param[in] argb      Straight-alpha ARGB8888 color.
 * @param[in] coverage  Multiplier in the range [0, 255].
 *
 * @return Color with its alpha channel scaled by coverage/255.
 */
static uint32_t scale_straight_alpha(uint32_t argb, uint8_t coverage)
{
    uint32_t alpha = ((argb >> 24) * (uint32_t)coverage + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX;
    return (argb & 0x00FFFFFFU) | (alpha << 24);
}

/**
 * @brief Fills one horizontal span [x0, x1) at scanline row_y.
 *
 * @param[in] argb   Straight-alpha ARGB8888 color.
 * @param[in] row_y  Y coordinate of the scanline.
 * @param[in] x0     Leftmost pixel, inclusive.
 * @param[in] x1     Rightmost pixel, exclusive.
 */
static void fill_span(uint32_t argb, int row_y, int x0, int x1)
{
    if (x1 > x0)
        er_blit_fill(argb, x0, row_y, x1 - x0, 1);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Largest corner radius whose corners go to the backend as blocks; sizes buffers on the stack. */
#if defined(ERUI_PROFILE_MCU)
#define CORNER_BLOCK_RADIUS_MAX 8
#else
#define CORNER_BLOCK_RADIUS_MAX 20
#endif

/**
 * @brief Whether a rect has any pixel that a blit would reach, so staging its pixels is worth the work.
 *
 * @param[in] x       Left edge in framebuffer pixels.
 * @param[in] y       Top edge in framebuffer pixels.
 * @param[in] width   Width in pixels.
 * @param[in] height  Height in pixels.
 *
 * @return false when the clip or the strip being drawn leaves none of it; true otherwise.
 */
static bool block_in_clip(int x, int y, int width, int height)
{
    int band_top, band_bottom;
    if (er_band_emit_rows(&band_top, &band_bottom) && (y >= band_bottom || y + height <= band_top))
        return false;
    int clip_x, clip_y, clip_width, clip_height;
    if (!er_get_clip_rect(&clip_x, &clip_y, &clip_width, &clip_height))
        return true;
    return x < clip_x + clip_width && y < clip_y + clip_height && x + width > clip_x && y + height > clip_y;
}

/**
 * @brief Narrows a shape's rows to those the clip and the strip being drawn can show.
 *
 * A shape drawn row by row skips the others before working out their arcs: a box painted in pieces, through a
 * small damage rect or in band strips, pays only for the rows it shows.
 *
 * @param[in]  y          The shape's top edge in framebuffer pixels.
 * @param[in]  height     Its rows.
 * @param[out] first_row  First row that can show, relative to y.
 * @param[out] end_row    One past the last, relative to y; equal to first_row when none can.
 */
static void rows_in_clip(int y, int height, int* first_row, int* end_row)
{
    int top = y;
    int bottom = y + height;
    int clip_top = 0, clip_height = 0;
    if (er_get_clip_rect(NULL, &clip_top, NULL, &clip_height))
    {
        if (clip_top > top)
            top = clip_top;
        if (clip_top + clip_height < bottom)
            bottom = clip_top + clip_height;
    }
    int band_top, band_bottom;
    if (er_band_emit_rows(&band_top, &band_bottom))
    {
        if (band_top > top)
            top = band_top;
        if (band_bottom < bottom)
            bottom = band_bottom;
    }
    if (bottom < top)
        bottom = top;
    *first_row = top - y;
    *end_row = bottom - y;
}

/**
 * @brief Whether corner blocks reach the framebuffer as the row path's fills do.
 *
 * Under an inherited alpha a copy becomes a blend, and a scratch capture premultiplies a fill its own way:
 * neither need round as those fills do.
 *
 * @return true when the block path may be taken.
 */
static bool corner_blocks_usable(void)
{
    return er_get_draw_alpha() == ER_ALPHA_OPAQUE && !er_scratch_active() && er_backend() != NULL;
}

/**
 * @brief Paints the corner rows of an opaque rounded rect: a block for each corner and a fill between them.
 *
 * What the row-by-row path writes, in far fewer backend calls: on a framebuffer in slow memory the fixed
 * cost of a call is more than the one fringe pixel most of those calls carry. A corner's pixels are staged
 * premultiplied, the uncovered ones as alpha 0, which a copy leaves alone.
 *
 * @param[in] argb           Opaque ARGB8888 color.
 * @param[in] x              Box left edge in framebuffer pixels.
 * @param[in] y              Box top edge in framebuffer pixels.
 * @param[in] width          Box width in pixels, more than twice corner_radius.
 * @param[in] height         Box height in pixels, more than twice corner_radius.
 * @param[in] corner_radius  Clamped radius, 1 to CORNER_BLOCK_RADIUS_MAX.
 */
static void fill_corner_blocks(uint32_t argb, int x, int y, int width, int height, int corner_radius)
{
    const int size = corner_radius;
    const int right_x = x + width - size, bottom_y = y + height - size;
    /* Top-left, top-right, bottom-right, bottom-left: each is the one before it turned over once. */
    const int corner_x[4] = {x, right_x, right_x, x};
    const int corner_y[4] = {y, y, bottom_y, bottom_y};
    bool shown[4];
    bool any_shown = false;
    for (int corner = 0; corner < 4; corner++)
    {
        shown[corner] = block_in_clip(corner_x[corner], corner_y[corner], size, size);
        any_shown = any_shown || shown[corner];
    }
    er_blit_fill(argb, x + size, y, width - 2 * size, size);
    er_blit_fill(argb, x + size, bottom_y, width - 2 * size, size);
    if (!any_shown)
        return;

    uint32_t block[CORNER_BLOCK_RADIUS_MAX * CORNER_BLOCK_RADIUS_MAX]; /* the top-left corner, top row first */
    for (int corner_row = 1; corner_row <= corner_radius; corner_row++)
    {
        float sample_radius = (float)corner_radius - 0.5f;
        float sample_y = (float)corner_row - 0.5f;
        const float chord_squared = sample_radius * sample_radius - sample_y * sample_y;
        float exact_half_width = chord_squared > 0.0f ? sqrtf(chord_squared) : 0.0f;
        int half_width = (int)(exact_half_width + 0.5f);
        uint32_t* row_pixels = block + (size_t)(corner_radius - corner_row) * (size_t)size;
        const int solid_start = corner_radius - half_width; /* first solid column of the row */
        for (int column = 0; column < size; column++)
            row_pixels[column] = column >= solid_start ? argb : 0U;
#if ERUI_BORDER_AA
        for (int step = 0, step_count = er_rrect_fringe_max(corner_radius); step < step_count; step++)
        {
            const float coverage = er_rrect_fringe_cov(corner_radius, half_width, corner_row, step);
            if (coverage <= 0.0f)
                break;
            const int column = solid_start - 1 - step;
            if (coverage < 1.0f && column >= 0)
            {
                /* The fringe color as the backends premultiply a straight-alpha fill. */
                const uint32_t alpha =
                    scale_straight_alpha(argb, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)) >> 24;
                row_pixels[column] = (alpha << 24)
                                     | (((((argb >> 16) & 0xFFU) * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 16)
                                     | (((((argb >> 8) & 0xFFU) * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 8)
                                     | (((argb & 0xFFU) * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX);
            }
        }
#endif
    }

    /* One buffer serves all four: its columns are reversed between left and right, its rows between top and bottom. */
    const int stride = size * (int)sizeof(uint32_t);
    bool columns_reversed = false, rows_reversed = false;
    for (int corner = 0; corner < 4; corner++)
    {
        if (!shown[corner])
            continue;
        if (columns_reversed != (corner == 1 || corner == 2))
        {
            for (int row = 0; row < size; row++)
                for (int left = row * size, right = left + size - 1; left < right; left++, right--)
                {
                    const uint32_t pixel = block[left];
                    block[left] = block[right];
                    block[right] = pixel;
                }
            columns_reversed = !columns_reversed;
        }
        if (rows_reversed != (corner >= 2))
        {
            for (int top = 0, bottom = size - 1; top < bottom; top++, bottom--)
                for (int column = 0; column < size; column++)
                {
                    const uint32_t pixel = block[top * size + column];
                    block[top * size + column] = block[bottom * size + column];
                    block[bottom * size + column] = pixel;
                }
            rows_reversed = !rows_reversed;
        }
        er_blit_copy(block, stride, corner_x[corner], corner_y[corner], size, size);
    }
}

void er_rrect_fill(uint32_t argb, int x, int y, int width, int height, int radius)
{
    if (width <= 0 || height <= 0 || (argb >> 24) == 0)
        return;

    if (radius <= 0)
    {
        er_blit_fill(argb, x, y, width, height);
        return;
    }

    /* Clamp so corner arc centers never cross; produces a pill / capsule shape. */
    int corner_radius = radius;
    if (2 * corner_radius >= width)
        corner_radius = (width - 1) / 2;
    if (2 * corner_radius >= height)
        corner_radius = (height - 1) / 2;

    if (corner_radius <= 0)
    {
        er_blit_fill(argb, x, y, width, height);
        return;
    }

    /* Middle strip — full width, no corner rounding. */
    int middle_height = height - 2 * corner_radius;
    if (middle_height > 0)
        er_blit_fill(argb, x, y + corner_radius, width, middle_height);

    /* An opaque box with ordinary corners paints them as four blocks. */
    if ((argb >> 24) == ER_ALPHA_OPAQUE && corner_radius <= CORNER_BLOCK_RADIUS_MAX && corner_blocks_usable())
    {
        fill_corner_blocks(argb, x, y, width, height, corner_radius);
        return;
    }

    /*
     * Corner rows: iterate corner_row from 1 (one step into the corner region, just inside
     * the straight middle band) up to corner_radius (the outermost corner row).
     *
     * Arc center (left): (x + corner_radius, y + corner_radius) for the top corners.
     * Arc center (right): (x + width - 1 - corner_radius, y + corner_radius).
     *
     * For a scanline corner_row rows above the horizontal center line:
     *   exact_half_width = sqrt(corner_radius² − corner_row²)  — arc half-width (float)
     *   half_width       = floor(exact_half_width)             — last fully-inside column offset
     *
     * Interior span: [x + corner_radius − half_width,  x + width − corner_radius + half_width)
     * AA edge pixels (when ERUI_BORDER_AA): columns are stepped outward from the
     *   interior edge (step = 0, 1, 2, ...) until SDF coverage drops to zero.
     *   Pixel centre at a step has offset (half_width + step + 0.5, corner_row - 0.5) from the arc
     *   centre; coverage = corner_radius + 0.5 - distance.  Typically 1-3 iterations; up to
     *   O(sqrt(corner_radius)) at the arc apex.
     */
    /* Rows the clip leaves out are skipped before their arc is worked out: a box painted in pieces,
     * or through a small damage rect, pays only for the corner rows it shows. */
    int first_shown, end_shown;
    rows_in_clip(y, height, &first_shown, &end_shown);
    const bool clipped = first_shown > 0 || end_shown < height;
    const int clip_top = y + first_shown;
    const int clip_height = end_shown - first_shown;

    for (int corner_row = 1; corner_row <= corner_radius; corner_row++)
    {
        if (clipped)
        {
            const int top_row = y + corner_radius - corner_row;
            const int bottom_row = y + height - corner_radius - 1 + corner_row;
            const bool top_shown = top_row >= clip_top && top_row < clip_top + clip_height;
            const bool bottom_shown = bottom_row >= clip_top && bottom_row < clip_top + clip_height;
            if (!top_shown && !bottom_shown)
                continue;
        }
        /*
         * Compute the solid-span half-width using pixel-centre SDF sampling,
         * consistent with the AA fringe loop below.
         */
        float sample_radius = (float)corner_radius - 0.5f;
        float sample_y = (float)corner_row - 0.5f;
        /* At the last row the two squares are equal, and a fused multiply-subtract can leave a tiny negative. */
        const float chord_squared = sample_radius * sample_radius - sample_y * sample_y;
        float exact_half_width = chord_squared > 0.0f ? sqrtf(chord_squared) : 0.0f;
        int half_width = (int)(exact_half_width + 0.5f); /* round to nearest */
        int x0 = x + corner_radius - half_width;
        int x1 = x + width - corner_radius + half_width;

        int top_row_y = y + corner_radius - corner_row;
        int bottom_row_y = y + height - corner_radius - 1 + corner_row;

        fill_span(argb, top_row_y, x0, x1);
        if (bottom_row_y != top_row_y)
            fill_span(argb, bottom_row_y, x0, x1);

#if ERUI_BORDER_AA
        for (int step = 0, step_count = er_rrect_fringe_max(corner_radius); step < step_count; step++)
        {
            const float coverage = er_rrect_fringe_cov(corner_radius, half_width, corner_row, step);
            if (coverage <= 0.0f)
                break;
            if (coverage < 1.0f)
            {
                uint32_t fringe_color = scale_straight_alpha(argb, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f));
                int fringe_left_x = x0 - 1 - step;
                int fringe_right_x = x1 + step;

                if (fringe_left_x >= x)
                {
                    er_blit_fill(fringe_color, fringe_left_x, top_row_y, 1, 1);
                    if (bottom_row_y != top_row_y)
                        er_blit_fill(fringe_color, fringe_left_x, bottom_row_y, 1, 1);
                }
                if (fringe_right_x < x + width)
                {
                    er_blit_fill(fringe_color, fringe_right_x, top_row_y, 1, 1);
                    if (bottom_row_y != top_row_y)
                        er_blit_fill(fringe_color, fringe_right_x, bottom_row_y, 1, 1);
                }
            }
        }
#endif
    }
}

/**
 * @brief Computes the solid arc half-width at distance row_distance from a corner arc centre.
 *
 * Uses the same pixel-centre SDF sampling as er_rrect_fill so that
 * er_rrect_fill_corners and er_rrect_fill produce identical edges when all four
 * radii are equal.
 *
 * @param[in] radius        Corner radius in pixels.
 * @param[in] row_distance  Distance from arc centre row (1 = outermost corner row).
 *
 * @return Number of solid pixels inward from the arc centre column.
 */
static int corner_dx(int radius, int row_distance)
{
    float sample_radius = (float)radius - 0.5f;
    float sample_y = (float)row_distance - 0.5f;
    float chord_squared = sample_radius * sample_radius - sample_y * sample_y;
    if (chord_squared < 0.0f)
        return 0;
    return (int)(sqrtf(chord_squared) + 0.5f);
}

void er_rrect_clamp_radii(int width,
                          int height,
                          int* radius_top_left,
                          int* radius_top_right,
                          int* radius_bottom_right,
                          int* radius_bottom_left)
{
    /* Degenerate box: no area, so no corners to round. Handled first so the clamps below can divide
     * and scale by width and height freely. */
    if (width <= 0 || height <= 0)
    {
        *radius_top_left = *radius_top_right = *radius_bottom_right = *radius_bottom_left = 0;
        return;
    }

    /* A negative radius is meaningless — square that corner off. This has to happen BEFORE the
     * uniform test below, for two reasons: it decides which clamp runs (a stray negative would drop
     * an otherwise-uniform set into the mixed path), and the proportional scaling there multiplies by
     * the radius, so a negative would survive it and come back out negative. Reachable from an app:
     * borderTopLeftRadius 10 with borderRadius -5 resolves to (10, -5, -5, -5). */
    if (*radius_top_left < 0)
        *radius_top_left = 0;
    if (*radius_top_right < 0)
        *radius_top_right = 0;
    if (*radius_bottom_right < 0)
        *radius_bottom_right = 0;
    if (*radius_bottom_left < 0)
        *radius_bottom_left = 0;

    if (*radius_top_left == *radius_top_right && *radius_top_right == *radius_bottom_right
        && *radius_bottom_right == *radius_bottom_left)
    {
        /* Uniform: keep opposite arcs tangent, the same clamp er_rrect_fill applies, so a uniform
         * radius produces one shape no matter which of the two fills paints it. Cannot go negative:
         * the input is >= 0 and width, height are >= 1, so (width - 1) / 2 is >= 0 too. */
        int radius = *radius_top_left;
        if (2 * radius >= width)
            radius = (width - 1) / 2;
        if (2 * radius >= height)
            radius = (height - 1) / 2;
        *radius_top_left = *radius_top_right = *radius_bottom_right = *radius_bottom_left = radius;
        return;
    }

    /* Mixed: scale each opposing pair down proportionally so neighbouring arcs do not overlap. */
    if (*radius_top_left + *radius_top_right > width)
    {
        int pair_sum = *radius_top_left + *radius_top_right;
        *radius_top_left = *radius_top_left * width / pair_sum;
        *radius_top_right = *radius_top_right * width / pair_sum;
    }
    if (*radius_bottom_left + *radius_bottom_right > width)
    {
        int pair_sum = *radius_bottom_left + *radius_bottom_right;
        *radius_bottom_left = *radius_bottom_left * width / pair_sum;
        *radius_bottom_right = *radius_bottom_right * width / pair_sum;
    }
    if (*radius_top_left + *radius_bottom_left > height)
    {
        int pair_sum = *radius_top_left + *radius_bottom_left;
        *radius_top_left = *radius_top_left * height / pair_sum;
        *radius_bottom_left = *radius_bottom_left * height / pair_sum;
    }
    if (*radius_top_right + *radius_bottom_right > height)
    {
        int pair_sum = *radius_top_right + *radius_bottom_right;
        *radius_top_right = *radius_top_right * height / pair_sum;
        *radius_bottom_right = *radius_bottom_right * height / pair_sum;
    }
}

void er_rrect_row(int width,
                  int height,
                  int radius_top_left,
                  int radius_top_right,
                  int radius_bottom_right,
                  int radius_bottom_left,
                  int row,
                  ERRRectRow* out)
{
    out->x0 = 0;
    out->x1 = width;
    out->left_radius = out->left_half_width = out->left_row_distance = 0;
    out->right_radius = out->right_half_width = out->right_row_distance = 0;

    /* Left edge: which corner arc (if any) cuts into this row. */
    if (row < radius_top_left)
    {
        out->left_radius = radius_top_left;
        out->left_row_distance = radius_top_left - row;
    }
    else if (radius_bottom_left > 0 && row >= height - radius_bottom_left)
    {
        out->left_radius = radius_bottom_left;
        out->left_row_distance = row - (height - radius_bottom_left) + 1;
    }
    if (out->left_radius > 0)
    {
        out->left_half_width = corner_dx(out->left_radius, out->left_row_distance);
        out->x0 = out->left_radius - out->left_half_width;
    }

    /* Right edge. */
    if (row < radius_top_right)
    {
        out->right_radius = radius_top_right;
        out->right_row_distance = radius_top_right - row;
    }
    else if (radius_bottom_right > 0 && row >= height - radius_bottom_right)
    {
        out->right_radius = radius_bottom_right;
        out->right_row_distance = row - (height - radius_bottom_right) + 1;
    }
    if (out->right_radius > 0)
    {
        out->right_half_width = corner_dx(out->right_radius, out->right_row_distance);
        out->x1 = width - out->right_radius + out->right_half_width;
    }
}

float er_rrect_fringe_cov(int radius, int half_width, int row_distance, int step)
{
    const float sample_y = (float)row_distance - 0.5f;
    const float sample_x = (float)half_width + (float)step + 0.5f;
    return (float)radius + 0.5f - sqrtf(sample_x * sample_x + sample_y * sample_y);
}

int er_rrect_fringe_len(int radius, int half_width, int row_distance)
{
#if ERUI_BORDER_AA
    if (radius <= 0)
        return 0;
    int step = 0;
    while (step < er_rrect_fringe_max(radius) && er_rrect_fringe_cov(radius, half_width, row_distance, step) > 0.0f)
        step++;
    return step;
#else
    (void)radius;
    (void)half_width;
    (void)row_distance;
    return 0;
#endif
}

/**
 * @brief Fills one scanline of a rounded rect: its solid span and the fringe either side of it.
 *
 * Pixels in [skip_x0, skip_x1) are left alone, for a caller that paints them itself.
 *
 * @param[in] argb        Straight-alpha ARGB8888 color.
 * @param[in] x           Box left edge in framebuffer pixels.
 * @param[in] absolute_y  Scanline in framebuffer pixels.
 * @param[in] width       Box width in pixels.
 * @param[in] span        The row's span and corner arcs, from er_rrect_row().
 * @param[in] skip_x0     First skipped pixel, relative to the box's left edge.
 * @param[in] skip_x1     End of the skipped pixels (exclusive); <= skip_x0 skips nothing.
 */
static void fill_row(uint32_t argb, int x, int absolute_y, int width, const ERRRectRow* span, int skip_x0, int skip_x1)
{
    if (skip_x1 <= skip_x0)
    {
        fill_span(argb, absolute_y, x + span->x0, x + span->x1);
    }
    else
    {
        fill_span(argb, absolute_y, x + span->x0, x + (span->x1 < skip_x0 ? span->x1 : skip_x0));
        fill_span(argb, absolute_y, x + (span->x0 > skip_x1 ? span->x0 : skip_x1), x + span->x1);
    }

#if ERUI_BORDER_AA
    /* AA fringe on the left corner edge. */
    for (int step = 0, step_count = er_rrect_fringe_max(span->left_radius); step < step_count; step++)
    {
        const float coverage =
            er_rrect_fringe_cov(span->left_radius, span->left_half_width, span->left_row_distance, step);
        if (coverage <= 0.0f)
            break;
        const int fringe_x = span->x0 - 1 - step;
        if (coverage < 1.0f && fringe_x >= 0 && (fringe_x < skip_x0 || fringe_x >= skip_x1))
            er_blit_fill(scale_straight_alpha(argb, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)),
                         x + fringe_x,
                         absolute_y,
                         1,
                         1);
    }

    /* AA fringe on the right corner edge. */
    for (int step = 0, step_count = er_rrect_fringe_max(span->right_radius); step < step_count; step++)
    {
        const float coverage =
            er_rrect_fringe_cov(span->right_radius, span->right_half_width, span->right_row_distance, step);
        if (coverage <= 0.0f)
            break;
        const int fringe_x = span->x1 + step;
        if (coverage < 1.0f && fringe_x < width && (fringe_x < skip_x0 || fringe_x >= skip_x1))
            er_blit_fill(scale_straight_alpha(argb, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)),
                         x + fringe_x,
                         absolute_y,
                         1,
                         1);
    }
#else
    (void)width;
#endif
}

/** @brief The larger of two ints. */
static int max_int(int first, int second)
{
    return first > second ? first : second;
}

void er_rrect_fill_corners(uint32_t argb,
                           int x,
                           int y,
                           int width,
                           int height,
                           int radius_top_left,
                           int radius_top_right,
                           int radius_bottom_right,
                           int radius_bottom_left)
{
    if (width <= 0 || height <= 0 || (argb >> 24) == 0)
        return;

    er_rrect_clamp_radii(width, height, &radius_top_left, &radius_top_right, &radius_bottom_right, &radius_bottom_left);

    /* Rows clear of every corner are one rect, not a span a row. */
    const int straight_top = max_int(radius_top_left, radius_top_right);
    int straight_bottom = height - max_int(radius_bottom_left, radius_bottom_right);
    if (straight_bottom > straight_top)
        er_blit_fill(argb, x, y + straight_top, width, straight_bottom - straight_top);
    else
        straight_bottom = straight_top;

    int first_row, end_row;
    rows_in_clip(y, height, &first_row, &end_row);
    for (int row = first_row; row < end_row; row++)
    {
        if (row >= straight_top && row < straight_bottom)
            row = straight_bottom;
        if (row >= end_row)
            break;

        ERRRectRow span;
        er_rrect_row(
            width, height, radius_top_left, radius_top_right, radius_bottom_right, radius_bottom_left, row, &span);
        fill_row(argb, x, y + row, width, &span, 0, 0);
    }
}

/** @brief Subtracts an inset from a corner radius without going negative. */
static int inset_radius(int radius, int first_edge, int second_edge)
{
    const int thicker_edge =
        (first_edge > second_edge) ? first_edge : second_edge; /* the thicker of the two edges meeting at this corner */
    return (radius > thicker_edge) ? radius - thicker_edge : 0;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Band shading: which edge owns a pixel, and whether a dash pattern paints it there
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Everything a band pixel needs to be shaded: its owning edge, and the dash phase there.
 *
 * Two questions get asked per pixel. WHICH EDGE — adjacent colours have to meet on a diagonal
 * through each corner, not on a horizontal or vertical cut, or a two-colour border shows an obvious
 * step where the colours change. AND IS THE DASH ON — a dash pattern runs ALONG the border, which on
 * a rounded rect means measuring arc length around eight segments (four straight runs, four quarter
 * arcs) rather than stepping x or y, so the dashes flow through the corners instead of stopping at
 * them.
 *
 * A single-colour solid border answers both trivially and takes the `uniform` fast path.
 */
typedef struct
{
    uint8_t style;     /**< 0 = solid (the perimeter walk is skipped entirely). */
    bool uniform;      /**< One colour, no dashes: whole runs emit in a single fill. */
    bool one_color;    /**< All four edges the same colour: no mitre to resolve. */
    int width, height; /**< Outer box size. */
    int radius_top_left, radius_top_right, radius_bottom_right, radius_bottom_left; /**< Clamped outer radii. */
    int band_left, band_top, band_right, band_bottom;          /**< Per-edge band widths, clamped to >= 0. */
    uint32_t left_color, top_color, right_color, bottom_color; /**< Per-edge colours. */
    float mitre_scale_top_left, mitre_scale_top_right, mitre_scale_bottom_right,
        mitre_scale_bottom_left; /**< 1 / |(width, width)| per corner: scales a mitre cross product to pixels. */
    float segment_start[8];      /**< Arc-length at the start of each segment, clockwise from (radius_top_left, 0). */
    float period;                /**< One dash + gap. */
    float on_length;             /**< Painted share of a period. */
} BandCtx;

/**
 * @brief Mixes two straight-alpha ARGB8888 colours channel by channel.
 *
 * @param[in] from      Colour at position 0.
 * @param[in] to        Colour at position 256.
 * @param[in] position  Blend position in [0, 256].
 *
 * @return The blended colour.
 */
static uint32_t mix_argb(uint32_t from, uint32_t to, int position)
{
    uint32_t out = 0;
    for (int shift = 0; shift < 32; shift += 8)
    {
        const int from_channel = (int)((from >> shift) & 0xFFu);
        const int to_channel = (int)((to >> shift) & 0xFFu);
        out |= (uint32_t)(from_channel + (to_channel - from_channel) * position / MIX_POSITION_SCALE) << shift;
    }
    return out;
}

/**
 * @brief Blends the two colours meeting at a mitre, by how far the pixel sits across the seam.
 *
 * Without this the mitre is the one hard edge in the whole rasterizer — every arc it meets is
 * anti-aliased — and at 45 degrees a hard diagonal staircases badly, reading as the two colours
 * interlocking rather than meeting on a line.
 *
 * @param[in] negative_color  Colour on the negative side of the seam.
 * @param[in] positive_color  Colour on the positive side.
 * @param[in] distance        Signed distance from the pixel centre to the seam, in pixels, positive toward
 *                            @p positive_color.
 *
 * @return The colour for this pixel.
 */
static uint32_t mitre_mix(uint32_t negative_color, uint32_t positive_color, float distance)
{
    if (negative_color == positive_color)
        return positive_color;
#if ERUI_BORDER_AA
    const float coverage = distance + 0.5f;
    if (coverage <= 0.0f)
        return negative_color;
    if (coverage >= 1.0f)
        return positive_color;
    return mix_argb(negative_color, positive_color, (int)(coverage * (float)MIX_POSITION_SCALE + 0.5f));
#else
    return (distance > 0.0f) ? positive_color : negative_color;
#endif
}

/** @brief 1 / |(first_width, second_width)|, or 0 when the corner has no band at all. */
static float mitre_norm(int first_width, int second_width)
{
    const float length = sqrtf((float)(first_width * first_width + second_width * second_width));
    return (length > 0.0f) ? (1.0f / length) : 0.0f;
}

/**
 * @brief atan(numerator/denominator) for non-negative arguments, to about 0.0015 rad.
 *
 * Accurate to a fraction of a pixel at any radius a border is drawn at, and a handful of multiplies
 * rather than a libm call — this runs per band pixel inside the corner arcs, on parts without an FPU.
 *
 * @param[in] numerator    Numerator, >= 0.
 * @param[in] denominator  Denominator, >= 0.
 *
 * @return The angle in radians, within [0, pi/2].
 */
static float atan_ratio(float numerator, float denominator)
{
    if (denominator <= 0.0f)
        return (numerator > 0.0f) ? ER_HALF_PI : 0.0f;
    const bool steep = (numerator > denominator);
    const float ratio = steep ? (denominator / numerator) : (numerator / denominator);
    const float angle =
        ratio * (ATAN_RATIO_QUARTER_PI - (ratio - 1.0f) * (ATAN_RATIO_POLY_A + ATAN_RATIO_POLY_B * ratio));
    return steep ? (ER_HALF_PI - angle) : angle;
}

/**
 * @brief Measures the rounded perimeter and fits the dash pattern to it.
 *
 * The nominal pattern (8-on/6-off dashed, 3-on/3-off dotted) is stretched slightly so a whole number
 * of periods spans the perimeter — otherwise the walk closes on a stub dash at the top-left corner.
 *
 * @param[out] band                 Receives the shading context.
 * @param[in]  border               Per-edge widths, colours and style.
 * @param[in]  width                Outer width in pixels.
 * @param[in]  height               Outer height in pixels.
 * @param[in]  radius_top_left      Clamped top-left radius.
 * @param[in]  radius_top_right     Clamped top-right radius.
 * @param[in]  radius_bottom_right  Clamped bottom-right radius.
 * @param[in]  radius_bottom_left   Clamped bottom-left radius.
 */
static void band_init(BandCtx* band,
                      const ERRRectBorder* border,
                      int width,
                      int height,
                      int radius_top_left,
                      int radius_top_right,
                      int radius_bottom_right,
                      int radius_bottom_left)
{
    const uint8_t style = border->style;
    band->style = style;
    band->width = width;
    band->height = height;
    band->radius_top_left = radius_top_left;
    band->radius_top_right = radius_top_right;
    band->radius_bottom_right = radius_bottom_right;
    band->radius_bottom_left = radius_bottom_left;
    band->band_left = (border->left > 0) ? border->left : 0;
    band->band_top = (border->top > 0) ? border->top : 0;
    band->band_right = (border->right > 0) ? border->right : 0;
    band->band_bottom = (border->bottom > 0) ? border->bottom : 0;
    band->left_color = border->left_color;
    band->top_color = border->top_color;
    band->right_color = border->right_color;
    band->bottom_color = border->bottom_color;
    band->one_color = (border->left_color == border->top_color) && (border->top_color == border->right_color)
                      && (border->right_color == border->bottom_color);
    band->uniform = (style == BORDER_STYLE_SOLID) && band->one_color;
    band->mitre_scale_top_left = mitre_norm(band->band_left, band->band_top);
    band->mitre_scale_top_right = mitre_norm(band->band_right, band->band_top);
    band->mitre_scale_bottom_right = mitre_norm(band->band_right, band->band_bottom);
    band->mitre_scale_bottom_left = mitre_norm(band->band_left, band->band_bottom);
    if (style == BORDER_STYLE_SOLID)
        return;

    const float top = (float)(width - radius_top_left - radius_top_right) > 0.0f
                          ? (float)(width - radius_top_left - radius_top_right)
                          : 0.0f;
    const float right = (float)(height - radius_top_right - radius_bottom_right) > 0.0f
                            ? (float)(height - radius_top_right - radius_bottom_right)
                            : 0.0f;
    const float bottom = (float)(width - radius_bottom_right - radius_bottom_left) > 0.0f
                             ? (float)(width - radius_bottom_right - radius_bottom_left)
                             : 0.0f;
    const float left = (float)(height - radius_bottom_left - radius_top_left) > 0.0f
                           ? (float)(height - radius_bottom_left - radius_top_left)
                           : 0.0f;

    /* Clockwise from the top edge's left end. */
    band->segment_start[0] = 0.0f;                         /* top edge, left -> right */
    band->segment_start[1] = band->segment_start[0] + top; /* top-right arc */
    band->segment_start[2] =
        band->segment_start[1] + ER_HALF_PI * (float)radius_top_right; /* right edge, top -> bottom */
    band->segment_start[3] = band->segment_start[2] + right;           /* bottom-right arc */
    band->segment_start[4] =
        band->segment_start[3] + ER_HALF_PI * (float)radius_bottom_right; /* bottom edge, right -> left */
    band->segment_start[5] = band->segment_start[4] + bottom;             /* bottom-left arc */
    band->segment_start[6] =
        band->segment_start[5] + ER_HALF_PI * (float)radius_bottom_left; /* left edge, bottom -> top */
    band->segment_start[7] = band->segment_start[6] + left;              /* top-left arc */
    const float perimeter = band->segment_start[7] + ER_HALF_PI * (float)radius_top_left;

    const float dash_length = (style == BORDER_STYLE_DASHED) ? BORDER_DASH_LENGTH : BORDER_DOT_LENGTH;
    const float gap_length = (style == BORDER_STYLE_DASHED) ? BORDER_DASH_GAP : BORDER_DOT_GAP;
    const float nominal_period = dash_length + gap_length;
    float periods = (perimeter > 0.0f) ? (perimeter / nominal_period) : 1.0f;
    periods = (float)(int)(periods + 0.5f); /* round to a whole number so the pattern closes */
    if (periods < 1.0f)
        periods = 1.0f;
    band->period = (perimeter > 0.0f) ? (perimeter / periods) : nominal_period;
    band->on_length = band->period * (dash_length / nominal_period);
}

/**
 * @brief Picks which edge owns a band pixel.
 *
 * Adjacent colours meet on the line the two band widths imply — 45 degrees when they are equal,
 * tilted toward the thinner edge otherwise, matching how the web splits a border corner. Inside a
 * ROUNDED corner that line is radial from the arc centre; the comparison there reads inverted next
 * to the square case, because those pixels sit up-and-left of the centre rather than down-and-right
 * of a corner point.
 *
 * @param[in] band     Shading context.
 * @param[in] pixel_x  Pixel column, relative to the box's left edge.
 * @param[in] pixel_y  Pixel row, relative to the box's top edge.
 *
 * @return The owning edge's colour.
 */
static uint32_t band_color(const BandCtx* band, int pixel_x, int pixel_y)
{
    if (band->one_color)
        return band->top_color;

    /* Pixel centre: the seam is a real line, so it has to be measured from the centre of the pixel
     * to fade correctly rather than snapping to the grid. */
    const float center_x = (float)pixel_x + 0.5f;
    const float center_y = (float)pixel_y + 0.5f;

    /* Top-left. The rounded case measures from the arc centre, which is why its terms read inverted
     * next to the square one: those pixels sit up-and-left of the centre, not down-and-right of a
     * corner point. Positive distance is the top edge's side. */
    if (band->radius_top_left > 0)
    {
        if (pixel_x < band->radius_top_left && pixel_y < band->radius_top_left)
            return mitre_mix(band->left_color,
                             band->top_color,
                             ((float)band->band_top * ((float)band->radius_top_left - center_y)
                              - (float)band->band_left * ((float)band->radius_top_left - center_x))
                                 * band->mitre_scale_top_left);
    }
    else if (pixel_x < band->band_left && pixel_y < band->band_top)
    {
        return mitre_mix(band->left_color,
                         band->top_color,
                         ((float)band->band_top * center_x - (float)band->band_left * center_y)
                             * band->mitre_scale_top_left);
    }

    /* Top-right. */
    if (band->radius_top_right > 0)
    {
        if (pixel_x >= band->width - band->radius_top_right && pixel_y < band->radius_top_right)
            return mitre_mix(band->right_color,
                             band->top_color,
                             ((float)band->band_top * ((float)band->radius_top_right - center_y)
                              - (float)band->band_right * (center_x - (float)(band->width - band->radius_top_right)))
                                 * band->mitre_scale_top_right);
    }
    else if (pixel_x >= band->width - band->band_right && pixel_y < band->band_top)
    {
        return mitre_mix(band->right_color,
                         band->top_color,
                         ((float)band->band_top * ((float)band->width - center_x) - (float)band->band_right * center_y)
                             * band->mitre_scale_top_right);
    }

    /* Bottom-right. */
    if (band->radius_bottom_right > 0)
    {
        if (pixel_x >= band->width - band->radius_bottom_right && pixel_y >= band->height - band->radius_bottom_right)
            return mitre_mix(band->right_color,
                             band->bottom_color,
                             ((float)band->band_bottom * (center_y - (float)(band->height - band->radius_bottom_right))
                              - (float)band->band_right * (center_x - (float)(band->width - band->radius_bottom_right)))
                                 * band->mitre_scale_bottom_right);
    }
    else if (pixel_x >= band->width - band->band_right && pixel_y >= band->height - band->band_bottom)
    {
        return mitre_mix(band->right_color,
                         band->bottom_color,
                         ((float)band->band_bottom * ((float)band->width - center_x)
                          - (float)band->band_right * ((float)band->height - center_y))
                             * band->mitre_scale_bottom_right);
    }

    /* Bottom-left. */
    if (band->radius_bottom_left > 0)
    {
        if (pixel_x < band->radius_bottom_left && pixel_y >= band->height - band->radius_bottom_left)
            return mitre_mix(band->left_color,
                             band->bottom_color,
                             ((float)band->band_bottom * (center_y - (float)(band->height - band->radius_bottom_left))
                              - (float)band->band_left * ((float)band->radius_bottom_left - center_x))
                                 * band->mitre_scale_bottom_left);
    }
    else if (pixel_x < band->band_left && pixel_y >= band->height - band->band_bottom)
    {
        return mitre_mix(
            band->left_color,
            band->bottom_color,
            ((float)band->band_bottom * center_x - (float)band->band_left * ((float)band->height - center_y))
                * band->mitre_scale_bottom_left);
    }

    /* Clear of every corner: the pixel hugs exactly one straight edge. */
    const int distance_top = pixel_y;
    const int distance_bottom = band->height - 1 - pixel_y;
    const int distance_left = pixel_x;
    const int distance_right = band->width - 1 - pixel_x;
    if (distance_top <= distance_bottom && distance_top <= distance_left && distance_top <= distance_right)
        return band->top_color;
    if (distance_right <= distance_bottom && distance_right <= distance_left)
        return band->right_color;
    if (distance_bottom <= distance_left)
        return band->bottom_color;
    return band->left_color;
}

/**
 * @brief Maps a band pixel to its distance along the rounded perimeter.
 *
 * @param[in] band     Shading context.
 * @param[in] pixel_x  Pixel column, relative to the box's left edge.
 * @param[in] pixel_y  Pixel row, relative to the box's top edge.
 *
 * @return Arc length from the start of the top edge, clockwise.
 */
static float perimeter_s(const BandCtx* band, int pixel_x, int pixel_y)
{
    /* Corner arcs, each measured from where the preceding straight edge ends. */
    if (pixel_x < band->radius_top_left && pixel_y < band->radius_top_left)
        return band->segment_start[7]
               + (float)band->radius_top_left
                     * atan_ratio((float)(band->radius_top_left - pixel_y), (float)(band->radius_top_left - pixel_x));
    if (pixel_x >= band->width - band->radius_top_right && pixel_y < band->radius_top_right)
        return band->segment_start[1]
               + (float)band->radius_top_right
                     * atan_ratio((float)(pixel_x - (band->width - band->radius_top_right)),
                                  (float)(band->radius_top_right - pixel_y));
    if (pixel_x >= band->width - band->radius_bottom_right && pixel_y >= band->height - band->radius_bottom_right)
        return band->segment_start[3]
               + (float)band->radius_bottom_right
                     * atan_ratio((float)(pixel_y - (band->height - band->radius_bottom_right)),
                                  (float)(pixel_x - (band->width - band->radius_bottom_right)));
    if (pixel_x < band->radius_bottom_left && pixel_y >= band->height - band->radius_bottom_left)
        return band->segment_start[5]
               + (float)band->radius_bottom_left
                     * atan_ratio((float)(band->radius_bottom_left - pixel_x),
                                  (float)(pixel_y - (band->height - band->radius_bottom_left)));

    /* Straight runs: a band pixel clear of the arcs belongs to whichever edge it hugs. */
    const int distance_top = pixel_y;
    const int distance_bottom = band->height - 1 - pixel_y;
    const int distance_left = pixel_x;
    const int distance_right = band->width - 1 - pixel_x;
    if (distance_top <= distance_bottom && distance_top <= distance_left && distance_top <= distance_right)
        return band->segment_start[0] + (float)(pixel_x - band->radius_top_left);
    if (distance_right <= distance_bottom && distance_right <= distance_left)
        return band->segment_start[2] + (float)(pixel_y - band->radius_top_right);
    if (distance_bottom <= distance_left)
        return band->segment_start[4] + (float)((band->width - band->radius_bottom_right) - pixel_x);
    return band->segment_start[6] + (float)((band->height - band->radius_bottom_left) - pixel_y);
}

/** @brief True when the dash pattern paints the band at this pixel (always true for a solid border). */
static bool dash_on(const BandCtx* band, int pixel_x, int pixel_y)
{
    if (band->style == BORDER_STYLE_SOLID)
        return true;
    return fmodf(perimeter_s(band, pixel_x, pixel_y), band->period) < band->on_length;
}

/**
 * @brief Emits one horizontal band run, split wherever the owning edge or the dash phase changes.
 *
 * A single-colour solid border emits the whole run in one fill; otherwise the run is walked pixel by
 * pixel and equal neighbours are coalesced, so a corner that changes colour mid-run still costs only
 * the two fills it needs.
 *
 * @param[in] band        Shading context.
 * @param[in] x           Box left edge in framebuffer pixels.
 * @param[in] absolute_y  Scanline in framebuffer pixels.
 * @param[in] row         Scanline relative to the box's top edge.
 * @param[in] x0          Run start, relative to the box's left edge.
 * @param[in] x1          Run end (exclusive), relative to the box's left edge.
 */
static void band_run(const BandCtx* band, int x, int absolute_y, int row, int x0, int x1)
{
    if (x1 <= x0)
        return;
    if (band->uniform)
    {
        if (band->left_color >> 24)
            fill_span(band->left_color, absolute_y, x + x0, x + x1);
        return;
    }
    int run_start = -1;
    uint32_t run_color = 0;
    for (int column = x0; column <= x1; column++)
    {
        uint32_t color = 0;
        bool painted = false;
        if (column < x1)
        {
            color = band_color(band, column, row);
            painted = ((color >> 24) != 0) && dash_on(band, column, row);
        }
        if (run_start >= 0 && (!painted || color != run_color))
        {
            fill_span(run_color, absolute_y, x + run_start, x + column);
            run_start = -1;
        }
        if (painted && run_start < 0)
        {
            run_start = column;
            run_color = color;
        }
    }
}

void er_rrect_fill_ring_edges(int x,
                              int y,
                              int width,
                              int height,
                              int radius_top_left,
                              int radius_top_right,
                              int radius_bottom_right,
                              int radius_bottom_left,
                              const ERRRectBorder* border)
{
    if (width <= 0 || height <= 0 || !border)
        return;
    if (border->left <= 0 && border->top <= 0 && border->right <= 0 && border->bottom <= 0)
        return;
    if ((border->left_color >> 24) == 0 && (border->top_color >> 24) == 0 && (border->right_color >> 24) == 0
        && (border->bottom_color >> 24) == 0)
        return;

    er_rrect_clamp_radii(width, height, &radius_top_left, &radius_top_right, &radius_bottom_right, &radius_bottom_left);

    /* The inset shape the band is hollowed out by. Corners stay concentric by shrinking each radius
     * by the thicker of the two edges meeting there; a band thick enough to consume the interior
     * leaves no hole at all. */
    const int band_left = (border->left > 0) ? border->left : 0;
    const int band_top = (border->top > 0) ? border->top : 0;
    const int band_right = (border->right > 0) ? border->right : 0;
    const int band_bottom = (border->bottom > 0) ? border->bottom : 0;
    const int inner_width = width - band_left - band_right;
    const int inner_height = height - band_top - band_bottom;
    const bool has_inner = (inner_width > 0 && inner_height > 0);
    int inner_radius_top_left = inset_radius(radius_top_left, band_left, band_top);
    int inner_radius_top_right = inset_radius(radius_top_right, band_right, band_top);
    int inner_radius_bottom_right = inset_radius(radius_bottom_right, band_right, band_bottom);
    int inner_radius_bottom_left = inset_radius(radius_bottom_left, band_left, band_bottom);
    if (has_inner)
        er_rrect_clamp_radii(inner_width,
                             inner_height,
                             &inner_radius_top_left,
                             &inner_radius_top_right,
                             &inner_radius_bottom_right,
                             &inner_radius_bottom_left);

    BandCtx band;
    band_init(&band, border, width, height, radius_top_left, radius_top_right, radius_bottom_right, radius_bottom_left);

    /* Rows clear of every corner hold the two sides of a solid one-colour band: a rect each, not two spans a row. */
    int straight_top = 0;
    int straight_bottom = 0;
    if (band.uniform && has_inner)
    {
        straight_top = max_int(max_int(radius_top_left, radius_top_right),
                               band_top + max_int(inner_radius_top_left, inner_radius_top_right));
        straight_bottom = height
                          - max_int(max_int(radius_bottom_left, radius_bottom_right),
                                    band_bottom + max_int(inner_radius_bottom_left, inner_radius_bottom_right));
        if (straight_bottom > straight_top)
        {
            const int straight_height = straight_bottom - straight_top;
            if (band_left > 0)
                er_blit_fill(band.left_color, x, y + straight_top, band_left, straight_height);
            if (band_right > 0)
                er_blit_fill(band.left_color, x + width - band_right, y + straight_top, band_right, straight_height);
        }
        else
        {
            straight_bottom = straight_top;
        }
    }

    int first_row, end_row;
    rows_in_clip(y, height, &first_row, &end_row);
    for (int row = first_row; row < end_row; row++)
    {
        if (row >= straight_top && row < straight_bottom)
            row = straight_bottom;
        if (row >= end_row)
            break;

        ERRRectRow outer;
        er_rrect_row(
            width, height, radius_top_left, radius_top_right, radius_bottom_right, radius_bottom_left, row, &outer);

        const int inner_row = row - band_top;
        const bool inner_here = has_inner && inner_row >= 0 && inner_row < inner_height;

        if (!inner_here)
        {
            /* A row above or below the interior: band all the way across. */
            band_run(&band, x, y + row, row, outer.x0, outer.x1);
        }
        else
        {
            ERRRectRow inner;
            er_rrect_row(inner_width,
                         inner_height,
                         inner_radius_top_left,
                         inner_radius_top_right,
                         inner_radius_bottom_right,
                         inner_radius_bottom_left,
                         inner_row,
                         &inner);
            inner.x0 += band_left; /* inset-relative -> outer-relative; the arc fields stay radius-relative */
            inner.x1 += band_left;

            /* Left band: outer edge inward, stopping short of the interior's own fringe. */
            const int inner_fringe_left =
                er_rrect_fringe_len(inner.left_radius, inner.left_half_width, inner.left_row_distance);
            band_run(&band, x, y + row, row, outer.x0, inner.x0 - inner_fringe_left);

            /* Right band: mirror. */
            const int inner_fringe_right =
                er_rrect_fringe_len(inner.right_radius, inner.right_half_width, inner.right_row_distance);
            band_run(&band, x, y + row, row, inner.x1 + inner_fringe_right, outer.x1);

#if ERUI_BORDER_AA
            /* Inner edge: these pixels are partly inside the interior, so the band keeps only the
             * share the interior does NOT cover. */
            for (int step = 0; step < inner_fringe_left; step++)
            {
                const float coverage =
                    er_rrect_fringe_cov(inner.left_radius, inner.left_half_width, inner.left_row_distance, step);
                const int fringe_x = inner.x0 - 1 - step;
                if (coverage >= 1.0f || fringe_x < outer.x0 || fringe_x >= outer.x1 || !dash_on(&band, fringe_x, row))
                    continue;
                const uint32_t fringe_color = band_color(&band, fringe_x, row);
                if (fringe_color >> 24)
                    er_blit_fill(
                        scale_straight_alpha(fringe_color, (uint8_t)((1.0f - coverage) * ER_CHANNEL_MAX_FLOAT + 0.5f)),
                        x + fringe_x,
                        y + row,
                        1,
                        1);
            }
            for (int step = 0; step < inner_fringe_right; step++)
            {
                const float coverage =
                    er_rrect_fringe_cov(inner.right_radius, inner.right_half_width, inner.right_row_distance, step);
                const int fringe_x = inner.x1 + step;
                if (coverage >= 1.0f || fringe_x < outer.x0 || fringe_x >= outer.x1 || !dash_on(&band, fringe_x, row))
                    continue;
                const uint32_t fringe_color = band_color(&band, fringe_x, row);
                if (fringe_color >> 24)
                    er_blit_fill(
                        scale_straight_alpha(fringe_color, (uint8_t)((1.0f - coverage) * ER_CHANNEL_MAX_FLOAT + 0.5f)),
                        x + fringe_x,
                        y + row,
                        1,
                        1);
            }
#endif
        }

#if ERUI_BORDER_AA
        /* Outer edge: the same fringe a filled rounded rect lays down, so the ring's silhouette
         * matches a solid fill's exactly. */
        for (int step = 0, step_count = er_rrect_fringe_max(outer.left_radius); step < step_count; step++)
        {
            const float coverage =
                er_rrect_fringe_cov(outer.left_radius, outer.left_half_width, outer.left_row_distance, step);
            if (coverage <= 0.0f)
                break;
            const int fringe_x = outer.x0 - 1 - step;
            if (coverage >= 1.0f || fringe_x < 0 || !dash_on(&band, fringe_x, row))
                continue;
            const uint32_t fringe_color = band_color(&band, fringe_x, row);
            if (fringe_color >> 24)
                er_blit_fill(scale_straight_alpha(fringe_color, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)),
                             x + fringe_x,
                             y + row,
                             1,
                             1);
        }
        for (int step = 0, step_count = er_rrect_fringe_max(outer.right_radius); step < step_count; step++)
        {
            const float coverage =
                er_rrect_fringe_cov(outer.right_radius, outer.right_half_width, outer.right_row_distance, step);
            if (coverage <= 0.0f)
                break;
            const int fringe_x = outer.x1 + step;
            if (coverage >= 1.0f || fringe_x >= width || !dash_on(&band, fringe_x, row))
                continue;
            const uint32_t fringe_color = band_color(&band, fringe_x, row);
            if (fringe_color >> 24)
                er_blit_fill(scale_straight_alpha(fringe_color, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)),
                             x + fringe_x,
                             y + row,
                             1,
                             1);
        }
#endif
    }
}

void er_rrect_fill_ring(uint32_t argb,
                        int x,
                        int y,
                        int width,
                        int height,
                        int radius_top_left,
                        int radius_top_right,
                        int radius_bottom_right,
                        int radius_bottom_left,
                        int band_width)
{
    const ERRRectBorder border = {band_width, band_width, band_width, band_width, argb, argb, argb, argb, 0};
    er_rrect_fill_ring_edges(
        x, y, width, height, radius_top_left, radius_top_right, radius_bottom_right, radius_bottom_left, &border);
}

/**
 * @brief A straight-alpha color as the backends premultiply a fill of it.
 *
 * @param[in] argb  Straight-alpha ARGB8888 color.
 *
 * @return The premultiplied pixel.
 */
static uint32_t premultiply_fill(uint32_t argb)
{
    const uint32_t alpha = argb >> 24;
    return (alpha << 24) | (((((argb >> 16) & 0xFFU) * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 16)
           | (((((argb >> 8) & 0xFFU) * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX) << 8)
           | (((argb & 0xFFU) * alpha + ER_CHANNEL_ROUND) / ER_CHANNEL_MAX);
}

/**
 * @brief Stages the pixels fill_row() would paint in columns [segment_x0, segment_x1) of one scanline.
 *
 * The same span, fringe and skip rules as fill_row(), written premultiplied into a buffer; a pixel that
 * fill_row() leaves alone is left alone here.
 *
 * @param[out] pixels      Receives the pixels, one for each column of the segment.
 * @param[in] segment_x0   First column, relative to the box's left edge.
 * @param[in] segment_x1   End of the columns (exclusive).
 * @param[in] argb         Straight-alpha ARGB8888 color.
 * @param[in] offset_x     Where the span's box starts, relative to the box the segment is measured in.
 * @param[in] width        The span's box width in pixels.
 * @param[in] span         The row's span and corner arcs, from er_rrect_row().
 * @param[in] skip_x0      First skipped pixel, relative to the span's box.
 * @param[in] skip_x1      End of the skipped pixels (exclusive); <= skip_x0 skips nothing.
 */
static void stage_row(uint32_t* pixels,
                      int segment_x0,
                      int segment_x1,
                      uint32_t argb,
                      int offset_x,
                      int width,
                      const ERRRectRow* span,
                      int skip_x0,
                      int skip_x1)
{
    const uint32_t solid = premultiply_fill(argb);
    for (int column = segment_x0; column < segment_x1; column++)
    {
        const int span_x = column - offset_x;
        if (span_x >= span->x0 && span_x < span->x1 && (skip_x1 <= skip_x0 || span_x < skip_x0 || span_x >= skip_x1))
            pixels[column - segment_x0] = solid;
    }
#if ERUI_BORDER_AA
    for (int step = 0, step_count = er_rrect_fringe_max(span->left_radius); step < step_count; step++)
    {
        const float coverage =
            er_rrect_fringe_cov(span->left_radius, span->left_half_width, span->left_row_distance, step);
        if (coverage <= 0.0f)
            break;
        const int fringe_x = span->x0 - 1 - step;
        const int column = fringe_x + offset_x;
        if (coverage < 1.0f && fringe_x >= 0 && (fringe_x < skip_x0 || fringe_x >= skip_x1) && column >= segment_x0
            && column < segment_x1)
            pixels[column - segment_x0] =
                premultiply_fill(scale_straight_alpha(argb, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)));
    }
    for (int step = 0, step_count = er_rrect_fringe_max(span->right_radius); step < step_count; step++)
    {
        const float coverage =
            er_rrect_fringe_cov(span->right_radius, span->right_half_width, span->right_row_distance, step);
        if (coverage <= 0.0f)
            break;
        const int fringe_x = span->x1 + step;
        const int column = fringe_x + offset_x;
        if (coverage < 1.0f && fringe_x < width && (fringe_x < skip_x0 || fringe_x >= skip_x1) && column >= segment_x0
            && column < segment_x1)
            pixels[column - segment_x0] =
                premultiply_fill(scale_straight_alpha(argb, (uint8_t)(coverage * ER_CHANNEL_MAX_FLOAT + 0.5f)));
    }
#else
    (void)width;
#endif
}

/**
 * @brief Fills a uniformly bordered rounded rect with an opaque background, each pixel written once.
 *
 * The band is painted around the background, not under it. Only the pixels on the background's
 * anti-aliased edge get both colours: the border, then the background at its coverage.
 *
 * @param[in] background_argb  Opaque background color.
 * @param[in] border_argb      Border color, opaque or translucent.
 * @param[in] border_width     Band width in pixels, > 0.
 * @param[in] x                Outer box left edge in framebuffer pixels.
 * @param[in] y                Outer box top edge in framebuffer pixels.
 * @param[in] width            Outer box width in pixels.
 * @param[in] height           Outer box height in pixels.
 * @param[in] radius_top_left      Outer top-left radius.
 * @param[in] radius_top_right     Outer top-right radius.
 * @param[in] radius_bottom_right  Outer bottom-right radius.
 * @param[in] radius_bottom_left   Outer bottom-left radius.
 */
static void fill_bordered_opaque(uint32_t background_argb,
                                 uint32_t border_argb,
                                 int border_width,
                                 int x,
                                 int y,
                                 int width,
                                 int height,
                                 int radius_top_left,
                                 int radius_top_right,
                                 int radius_bottom_right,
                                 int radius_bottom_left)
{
    const int inner_width = width - 2 * border_width;
    const int inner_height = height - 2 * border_width;
    if (inner_width <= 0 || inner_height <= 0)
    {
        er_rrect_fill_corners(border_argb,
                              x,
                              y,
                              width,
                              height,
                              radius_top_left,
                              radius_top_right,
                              radius_bottom_right,
                              radius_bottom_left);
        return;
    }

    int inner_radius_top_left = inset_radius(radius_top_left, border_width, border_width);
    int inner_radius_top_right = inset_radius(radius_top_right, border_width, border_width);
    int inner_radius_bottom_right = inset_radius(radius_bottom_right, border_width, border_width);
    int inner_radius_bottom_left = inset_radius(radius_bottom_left, border_width, border_width);
    er_rrect_clamp_radii(width, height, &radius_top_left, &radius_top_right, &radius_bottom_right, &radius_bottom_left);
    er_rrect_clamp_radii(inner_width,
                         inner_height,
                         &inner_radius_top_left,
                         &inner_radius_top_right,
                         &inner_radius_bottom_right,
                         &inner_radius_bottom_left);

    /* Rows clear of every corner arc are three plain rects: left band, background, right band. */
    const int straight_top = max_int(max_int(radius_top_left, radius_top_right),
                                     border_width + max_int(inner_radius_top_left, inner_radius_top_right));
    int straight_bottom = height
                          - max_int(max_int(radius_bottom_left, radius_bottom_right),
                                    border_width + max_int(inner_radius_bottom_left, inner_radius_bottom_right));
    /* The top and bottom corner bands meet or cross: a row can then be cut by arcs from both. */
    const bool bands_overlap = straight_bottom < straight_top;
    if (bands_overlap)
        straight_bottom = straight_top;
    if (straight_bottom > straight_top)
    {
        const int straight_height = straight_bottom - straight_top;
        er_blit_fill(border_argb, x, y + straight_top, border_width, straight_height);
        er_blit_fill(background_argb, x + border_width, y + straight_top, inner_width, straight_height);
        er_blit_fill(border_argb, x + width - border_width, y + straight_top, border_width, straight_height);
    }

    /* Ordinary corners go to the backend as blocks: for each corner the border's pixels, then the
     * background's over them, and a fill of each color between the two corners of a band. It is what the
     * rows below paint, in a handful of calls where they make one for every fringe pixel. */
    const int top_band = straight_top;
    const int bottom_band = height - straight_bottom;
    if (!bands_overlap && top_band <= CORNER_BLOCK_RADIUS_MAX && bottom_band <= CORNER_BLOCK_RADIUS_MAX
        && 2 * top_band <= width && 2 * bottom_band <= width && corner_blocks_usable())
    {
        uint32_t border_block[CORNER_BLOCK_RADIUS_MAX * CORNER_BLOCK_RADIUS_MAX];
        uint32_t background_block[CORNER_BLOCK_RADIUS_MAX * CORNER_BLOCK_RADIUS_MAX];
        for (int band = 0; band < 2; band++)
        {
            const int size = band == 0 ? top_band : bottom_band;
            const int first_row = band == 0 ? 0 : straight_bottom;
            if (size <= 0)
                continue;
            /* Between the corners a band is border for its outer border_width rows and background for the rest. */
            const int border_rows = border_width < size ? border_width : size;
            const int middle_width = width - 2 * size;
            if (middle_width > 0)
            {
                er_blit_fill(
                    border_argb, x + size, y + (band == 0 ? 0 : height - border_rows), middle_width, border_rows);
                if (size > border_rows)
                    er_blit_fill(background_argb,
                                 x + size,
                                 y + (band == 0 ? border_rows : first_row),
                                 middle_width,
                                 size - border_rows);
            }
            for (int side = 0; side < 2; side++)
            {
                const int segment_x0 = side == 0 ? 0 : width - size;
                if (!block_in_clip(x + segment_x0, y + first_row, size, size))
                    continue;
                memset(border_block, 0, sizeof(uint32_t) * (size_t)size * (size_t)size);
                memset(background_block, 0, sizeof(uint32_t) * (size_t)size * (size_t)size);
                bool has_background = false;
                for (int block_row = 0; block_row < size; block_row++)
                {
                    const int row = first_row + block_row;
                    ERRRectRow outer;
                    er_rrect_row(width,
                                 height,
                                 radius_top_left,
                                 radius_top_right,
                                 radius_bottom_right,
                                 radius_bottom_left,
                                 row,
                                 &outer);
                    uint32_t* border_pixels = border_block + (size_t)block_row * (size_t)size;
                    const int inner_row = row - border_width;
                    if (inner_row < 0 || inner_row >= inner_height)
                    {
                        stage_row(border_pixels, segment_x0, segment_x0 + size, border_argb, 0, width, &outer, 0, 0);
                        continue;
                    }
                    ERRRectRow inner;
                    er_rrect_row(inner_width,
                                 inner_height,
                                 inner_radius_top_left,
                                 inner_radius_top_right,
                                 inner_radius_bottom_right,
                                 inner_radius_bottom_left,
                                 inner_row,
                                 &inner);
                    stage_row(border_pixels,
                              segment_x0,
                              segment_x0 + size,
                              border_argb,
                              0,
                              width,
                              &outer,
                              border_width + inner.x0,
                              border_width + inner.x1);
                    stage_row(background_block + (size_t)block_row * (size_t)size,
                              segment_x0,
                              segment_x0 + size,
                              background_argb,
                              border_width,
                              inner_width,
                              &inner,
                              0,
                              0);
                    has_background = true;
                }
                const int stride = size * (int)sizeof(uint32_t);
                er_blit_copy(border_block, stride, x + segment_x0, y + first_row, size, size);
                if (has_background)
                    er_blit_copy(background_block, stride, x + segment_x0, y + first_row, size, size);
            }
        }
        return;
    }

    int first_row, end_row;
    rows_in_clip(y, height, &first_row, &end_row);
    for (int row = first_row; row < end_row; row++)
    {
        if (row >= straight_top && row < straight_bottom)
            row = straight_bottom;
        if (row >= end_row)
            break;

        ERRRectRow outer;
        er_rrect_row(
            width, height, radius_top_left, radius_top_right, radius_bottom_right, radius_bottom_left, row, &outer);

        const int inner_row = row - border_width;
        if (inner_row < 0 || inner_row >= inner_height)
        {
            fill_row(border_argb, x, y + row, width, &outer, 0, 0);
            continue;
        }

        ERRRectRow inner;
        er_rrect_row(inner_width,
                     inner_height,
                     inner_radius_top_left,
                     inner_radius_top_right,
                     inner_radius_bottom_right,
                     inner_radius_bottom_left,
                     inner_row,
                     &inner);
        /* The border skips the background's solid span, not its fringe. */
        fill_row(border_argb, x, y + row, width, &outer, border_width + inner.x0, border_width + inner.x1);
        fill_row(background_argb, x + border_width, y + row, inner_width, &inner, 0, 0);
    }
}

void er_rrect_fill_bordered_corners(uint32_t background_argb,
                                    uint32_t border_argb,
                                    int border_width,
                                    int x,
                                    int y,
                                    int width,
                                    int height,
                                    int radius_top_left,
                                    int radius_top_right,
                                    int radius_bottom_right,
                                    int radius_bottom_left)
{
    if (border_width <= 0 || (border_argb >> 24) == 0)
    {
        er_rrect_fill_corners(background_argb,
                              x,
                              y,
                              width,
                              height,
                              radius_top_left,
                              radius_top_right,
                              radius_bottom_right,
                              radius_bottom_left);
        return;
    }
    if (width <= 0 || height <= 0)
        return;

    if ((background_argb >> 24) == ER_ALPHA_OPAQUE)
    {
        fill_bordered_opaque(background_argb,
                             border_argb,
                             border_width,
                             x,
                             y,
                             width,
                             height,
                             radius_top_left,
                             radius_top_right,
                             radius_bottom_right,
                             radius_bottom_left);
        return;
    }

    /* Anything less than opaque — a translucent background, the transparent default, or a gradient
     * already painted into this box — is drawn as the band, then the background inside it. */
    er_rrect_fill_ring(border_argb,
                       x,
                       y,
                       width,
                       height,
                       radius_top_left,
                       radius_top_right,
                       radius_bottom_right,
                       radius_bottom_left,
                       border_width);
    const int inner_width = width - 2 * border_width;
    const int inner_height = height - 2 * border_width;
    if ((background_argb >> 24) != 0 && inner_width > 0 && inner_height > 0)
        er_rrect_fill_corners(background_argb,
                              x + border_width,
                              y + border_width,
                              inner_width,
                              inner_height,
                              inset_radius(radius_top_left, border_width, border_width),
                              inset_radius(radius_top_right, border_width, border_width),
                              inset_radius(radius_bottom_right, border_width, border_width),
                              inset_radius(radius_bottom_left, border_width, border_width));
}

void er_rrect_fill_bordered(
    uint32_t background_argb, uint32_t border_argb, int border_width, int x, int y, int width, int height, int radius)
{
    if (border_width <= 0 || (border_argb >> 24) == 0)
    {
        er_rrect_fill(background_argb, x, y, width, height, radius);
        return;
    }
    if (width <= 0 || height <= 0)
        return;

    if ((background_argb >> 24) == ER_ALPHA_OPAQUE)
    {
        fill_bordered_opaque(
            background_argb, border_argb, border_width, x, y, width, height, radius, radius, radius, radius);
        return;
    }

    const int inner_x = x + border_width;
    const int inner_y = y + border_width;
    const int inner_width = width - 2 * border_width;
    const int inner_height = height - 2 * border_width;
    const int inner_radius = radius > border_width ? radius - border_width : 0;

    /* Anything less than opaque — a translucent background, the transparent default, or a gradient
     * already painted into this box — is drawn as the band, then the background inside it. */
    er_rrect_fill_ring(border_argb, x, y, width, height, radius, radius, radius, radius, border_width);
    if ((background_argb >> 24) != 0 && inner_width > 0 && inner_height > 0)
        er_rrect_fill(background_argb, inner_x, inner_y, inner_width, inner_height, inner_radius);
}
