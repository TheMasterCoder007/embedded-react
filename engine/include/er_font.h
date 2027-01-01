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

#ifndef EMBEDDED_REACT_ER_FONT_H
#define EMBEDDED_REACT_ER_FONT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C"
{
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief ERBitmapFont format: packed 1-bit-per-pixel glyph bitmaps (MSB-first). */
#define ER_FONT_FORMAT_1BIT 1

/** @brief ERBitmapFont format: packed 2-bit-per-pixel grayscale (4 pixels/byte, MSB pair = left). */
#define ER_FONT_FORMAT_2BIT 2

/** @brief ERBitmapFont format: packed 4-bit-per-pixel grayscale (2 pixels/byte, high nibble = left). */
#define ER_FONT_FORMAT_4BIT 4

/** @brief ERBitmapFont format: 8-bit grayscale glyph bitmaps (1 byte per pixel). */
#define ER_FONT_FORMAT_8BIT 8

/** @brief ERGlyphInfo encoding: the glyph's pixels, row by row, each row padded to a whole byte. */
#define ER_GLYPH_RAW 0

/**
 * @brief ERGlyphInfo encoding: runs.
 *
 * A little-endian uint16_t per row, its offset from the glyph's first byte, then the rows. They are stored in
 * order, and a row the same as the one above it has that row's offset and no bytes. A row is tokens whose
 * lengths add up to the glyph's width. A token's top two bits are its kind and the rest its length less one:
 *
 *   00nnnnnn             empty pixels
 *   01nnnnnn             solid pixels
 *   10nnnnnn pixels      pixels packed as in a raw row, padded to a whole byte
 *   110nnnnn nnnnnnnn    a long run of empty pixels
 *   111nnnnn nnnnnnnn    a long run of solid pixels
 */
#define ER_GLYPH_RLE 1

/** @brief Bytes one row offset of an ER_GLYPH_RLE glyph takes. */
#define ER_GLYPH_ROW_OFFSET_BYTES 2

/* The fields of an ER_GLYPH_RLE token's first byte. */
#define ER_GLYPH_TOKEN_KIND_MASK 0xC0U
#define ER_GLYPH_TOKEN_EMPTY 0x00U
#define ER_GLYPH_TOKEN_SOLID 0x40U
#define ER_GLYPH_TOKEN_PIXELS 0x80U
#define ER_GLYPH_TOKEN_LONG 0xC0U
#define ER_GLYPH_TOKEN_LENGTH_MASK 0x3FU
#define ER_GLYPH_TOKEN_LONG_SOLID 0x20U       /**< Set in a long run of solid pixels. */
#define ER_GLYPH_TOKEN_LONG_LENGTH_MASK 0x1FU /**< The length's high bits; the next byte is the low ones. */

    /*----------------------------------------------------------------------------------------------------------------------
     - Types
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Metrics and bitmap location for a single glyph.
     *
     * The struct is 16 bytes on all targets (4-byte aligned), and an asset pack holds it byte for byte.
     */
    typedef struct
    {
        uint32_t bitmap_offset; /**< Byte offset into the font bitmap array. */
        uint16_t width;         /**< Glyph bitmap width in pixels. */
        uint16_t height;        /**< Glyph bitmap height in pixels. */
        int16_t x_offset;       /**< Horizontal bearing from the cursor origin to the glyph's left edge. */
        int16_t y_offset;       /**< Distance from the top of the line box to the glyph's top edge. */
        uint16_t advance;       /**< Cursor advance in pixels after drawing this glyph. */
        uint16_t encoding;      /**< How the bitmap is stored: ER_GLYPH_RAW or ER_GLYPH_RLE. */
    } ERGlyphInfo;

    /**
     * @brief A codepoint-to-glyph mapping entry for sparse (non-ASCII) glyphs.
     *
     * ERExtraGlyph arrays must be sorted in ascending codepoint order to enable binary search.
     */
    typedef struct
    {
        uint32_t codepoint; /**< Unicode codepoint this entry covers. */
        ERGlyphInfo info;   /**< Glyph metrics for this codepoint. */
    } ERExtraGlyph;

    /**
     * @brief A baked bitmap font at a single pixel size.
     *
     * The dense glyph array covers the contiguous range [first, last].
     * Additional symbols outside that range are stored in the extra array.
     * The format field stores the bits-per-pixel of the bitmap data (ER_FONT_FORMAT_*
     * constants): 1 (packed 1-bit, MSB-first), 2 (2-bit grayscale, 4px/byte),
     * 4 (4-bit grayscale, 2px/byte), or 8 (8-bit grayscale, 1 byte/pixel).
     * Each glyph's encoding says whether its pixels are stored raw or as runs.
     * A value of 0 is treated as 1-bit for backward compatibility.
     */
    typedef struct
    {
        const uint8_t* bitmap;      /**< Font bitmap data; layout determined by format and each glyph's encoding. */
        const ERGlyphInfo* glyphs;  /**< Dense glyph array for codepoints [first, last]. */
        const ERExtraGlyph* extras; /**< Sorted sparse glyph array for out-of-range codepoints. */
        uint16_t extras_count;      /**< Number of entries in the extra array. */
        uint16_t first;             /**< First codepoint covered by the dense glyphs array. */
        uint16_t last;              /**< Last codepoint covered by the dense glyphs array. */
        uint16_t pixel_size;        /**< Nominal font size in pixels. */
        uint16_t line_height;       /**< Recommended line height including leading. */
        uint16_t baseline;          /**< Distance from the top of the line box to the text baseline. */
        uint8_t format; /**< Bits per pixel: 1, 2, 4, or 8 (ER_FONT_FORMAT_* constants). 0 treated as 1-bit. */
    } ERBitmapFont;

    /*----------------------------------------------------------------------------------------------------------------------
     - Functions: Public
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Looks up the ERGlyphInfo for a Unicode codepoint in a ERBitmapFont.
     *
     * Searches the dense array first, then the sorted extras array.
     * Falls back to '?' or the first glyph if the codepoint is not found.
     *
     * @param[in] font       Font to search.
     * @param[in] codepoint  Unicode codepoint to look up.
     *
     * @return Pointer to the matching ERGlyphInfo (never NULL for a valid font).
     */
    const ERGlyphInfo* er_font_glyph(const ERBitmapFont* font, uint32_t codepoint);

    /**
     * @brief Returns the bytes one raw row of a glyph takes.
     *
     * @param[in] format  Bits per pixel (ER_FONT_FORMAT_* constants).
     * @param[in] width   Pixels in the row.
     *
     * @return The row's bytes, or 0 for a format the engine can't draw.
     */
    uint32_t er_font_row_bytes(uint8_t format, uint32_t width);

    /**
     * @brief Checks that a glyph from outside the firmware can be drawn without reading past its font's bitmap.
     *
     * The renderer trusts a glyph's bytes, so a loader calls this on every glyph before it registers a font.
     *
     * @param[in] glyph          Glyph to check.
     * @param[in] format         Bits per pixel (ER_FONT_FORMAT_* constants), one the engine can draw.
     * @param[in] bitmap         The font's bitmap.
     * @param[in] bitmap_length  Bytes in the bitmap.
     *
     * @return true when the glyph's encoding is known, its bytes lie inside the bitmap, and its runs are well formed.
     */
    bool er_font_glyph_fits(const ERGlyphInfo* glyph, uint8_t format, const uint8_t* bitmap, uint32_t bitmap_length);

#ifdef __cplusplus
}
#endif

#endif
