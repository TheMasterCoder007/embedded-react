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

#include "font_bitmap.h"

/** @brief Drawn for a codepoint the font has no glyph for, when the font has this one. */
#define FONT_FALLBACK_CODEPOINT ((uint32_t)'?')

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Finds where one row of an ERUI_GLYPH_RLE glyph ends.
 *
 * @param[in] bytes        The glyph's bytes.
 * @param[in] byte_count   Bytes from the glyph's first to the end of the font's bitmap.
 * @param[in] row_start    Offset of the row's first token.
 * @param[in] glyph_width  Pixels the row's tokens must add up to.
 * @param[in] format       Bits per pixel.
 *
 * @return Offset of the byte past the row, or 0 when the row is malformed.
 */
static uint32_t
glyph_row_end(const uint8_t* bytes, uint32_t byte_count, uint32_t row_start, uint32_t glyph_width, uint8_t format)
{
    uint32_t next = row_start;
    uint32_t column = 0U;
    while (column < glyph_width)
    {
        if (next >= byte_count)
            return 0U;
        const uint8_t control = bytes[next++];
        const uint32_t kind = control & ERUI_GLYPH_TOKEN_KIND_MASK;
        uint32_t length = (control & ERUI_GLYPH_TOKEN_LENGTH_MASK) + 1U;
        uint32_t extra_bytes = 0U;
        if (kind == ERUI_GLYPH_TOKEN_PIXELS)
            extra_bytes = font_row_bytes(format, length);
        else if (kind == ERUI_GLYPH_TOKEN_LONG)
            extra_bytes = 1U;
        if (extra_bytes > byte_count - next)
            return 0U;
        if (kind == ERUI_GLYPH_TOKEN_LONG)
            length = (((control & ERUI_GLYPH_TOKEN_LONG_LENGTH_MASK) << 8) | bytes[next]) + 1U;
        next += extra_bytes;
        column += length;
    }
    return column == glyph_width ? next : 0U;
}

/** @brief True when an ERUI_GLYPH_RLE glyph's rows are well formed and lie in its @p byte_count bytes. */
static bool glyph_runs_fit(const GlyphInfo* glyph, uint8_t format, const uint8_t* bytes, uint32_t byte_count)
{
    const uint32_t table_bytes = (uint32_t)glyph->height * ERUI_GLYPH_ROW_OFFSET_BYTES;
    if (table_bytes > byte_count)
        return false;
    /* A row follows the one above or repeats it, so no byte is read twice however the offsets are set. */
    uint32_t row_start = 0U;
    uint32_t row_end = table_bytes;
    for (uint32_t row = 0; row < glyph->height; row++)
    {
        const uint8_t* entry = bytes + row * ERUI_GLYPH_ROW_OFFSET_BYTES;
        const uint32_t offset = (uint32_t)entry[0] | ((uint32_t)entry[1] << 8);
        if (row > 0U && offset == row_start)
            continue;
        if (offset != row_end)
            return false;
        row_start = offset;
        row_end = glyph_row_end(bytes, byte_count, row_start, glyph->width, format);
        if (row_end == 0U)
            return false;
    }
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

const GlyphInfo* font_glyph(const BitmapFont* font, uint32_t codepoint)
{
    if (codepoint >= font->first && codepoint <= font->last)
        return &font->glyphs[codepoint - font->first];

    if (font->extras_count > 0U && font->extras)
    {
        uint32_t low = 0U;
        uint32_t high = font->extras_count;
        while (low < high)
        {
            const uint32_t middle = low + ((high - low) >> 1);
            const uint32_t middle_codepoint = font->extras[middle].codepoint;
            if (middle_codepoint == codepoint)
                return &font->extras[middle].info;
            if (middle_codepoint < codepoint)
                low = middle + 1U;
            else
                high = middle;
        }
    }

    if (FONT_FALLBACK_CODEPOINT >= font->first && FONT_FALLBACK_CODEPOINT <= font->last)
        return &font->glyphs[FONT_FALLBACK_CODEPOINT - font->first];
    return &font->glyphs[0];
}

uint32_t font_row_bytes(uint8_t format, uint32_t width)
{
    switch (format)
    {
        case ERUI_FONT_FORMAT_1BIT:
            return (width + 7U) / 8U;
        case ERUI_FONT_FORMAT_2BIT:
            return (width + 3U) / 4U;
        case ERUI_FONT_FORMAT_4BIT:
            return (width + 1U) / 2U;
        case ERUI_FONT_FORMAT_8BIT:
            return width;
        default:
            return 0U;
    }
}

bool font_glyph_fits(const GlyphInfo* glyph, uint8_t format, const uint8_t* bitmap, uint32_t bitmap_length)
{
    if (glyph->width == 0U || glyph->height == 0U)
        return true; /* nothing drawn */
    if (glyph->bitmap_offset > bitmap_length)
        return false;
    const uint32_t byte_count = bitmap_length - glyph->bitmap_offset;
    switch (glyph->encoding)
    {
        case ERUI_GLYPH_RAW:
            /* At most a byte a pixel, so two 16-bit sizes can't overflow. */
            return font_row_bytes(format, glyph->width) * glyph->height <= byte_count;
        case ERUI_GLYPH_RLE:
            return glyph_runs_fit(glyph, format, bitmap + glyph->bitmap_offset, byte_count);
        default:
            return false;
    }
}
