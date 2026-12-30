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

/*
 * erb_vm — the Flow B interpreter. It trusts what the verifier checked (opcodes, register indices and types,
 * branch targets, table indices from operands, call targets and the stack depth) and checks only what
 * depends on values: node handles, list rows from data, string caps, pool room and the budget.
 *
 * A call pushes a frame on the register stack in the arena instead of recursing in C, so the VM adds one
 * fixed C frame whatever the app does.
 */

#include "erb_debug.h"
#include "erb_internal.h"
#include "erb_props.h"

#include "er_date.h"

#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/** @brief Placement for the dispatch loop: an RP2040 port defines this to its RAM section. */
#ifndef ERB_VM_HOT
#define ERB_VM_HOT
#endif

/** @brief Room for an int64 or a shortest float as text, with its sign and NUL. */
#define NUMBER_TEXT_SIZE 24u

/** @brief Room for toFixed's output: the integer digits of a large float plus ERB_FIXED_DIGITS_MAX decimals. */
#define FIXED_TEXT_SIZE 64u

/** @brief From here on, toFixed prints a number as String() does. */
#define FIXED_LIMIT 1e21f

/**
 * @brief toFixed's fixed-point working number, in 32-bit words. The fraction reaches down to the smallest float's
 *        lowest bit (2^-149), and the whole part holds anything below FIXED_LIMIT (under 2^70) in at most
 *        FIXED_WHOLE_DIGITS digits.
 */
#define FIXED_FRACTION_WORDS 5u
#define FIXED_WHOLE_WORDS 3u
#define FIXED_WHOLE_DIGITS 22u

/** @brief The most significant digits a float needs to read back as itself. */
#define FLOAT_ROUND_TRIP_DIGITS 9

/** @brief JS writes a number without an exponent while its point is past this and at most the max. */
#define JS_PLAIN_POINT_MIN (-6)
#define JS_PLAIN_POINT_MAX 21

/** @brief Bits in a float's significand, its hidden bit included. */
#define FLOAT_SIGNIFICAND_BITS 24

/** @brief UTF-8: a continuation byte is 10xxxxxx, and a lead byte from 0xF0 starts a character past the BMP. */
#define UTF8_CONTINUATION_MASK 0xC0u
#define UTF8_CONTINUATION 0x80u
#define UTF8_FOUR_BYTE_LEAD 0xF0u

/** @brief The lead bytes of U+0080-U+00BF and U+00C0-U+00FF, and of U+0178 and U+039C. */
#define UTF8_LATIN1_LOW_LEAD 0xC2u
#define UTF8_LATIN1_HIGH_LEAD 0xC3u
#define UTF8_Y_DIAERESIS_LEAD 0xC5u
#define UTF8_GREEK_MU_LEAD 0xCEu

/** @brief Second bytes, after their lead, of the Latin-1 letters toUpperCase and toLowerCase change. */
#define UTF8_MICRO 0xB5u       /**< µ, after 0xC2: upper case is Greek Μ, U+039C. */
#define UTF8_SHARP_S 0x9Fu     /**< ß, after 0xC3: upper case is "SS". */
#define UTF8_LOWER_FIRST 0xA0u /**< à, after 0xC3. */
#define UTF8_LOWER_LAST 0xBEu  /**< þ, after 0xC3. */
#define UTF8_DIVISION 0xB7u    /**< ÷, after 0xC3: not a letter. */
#define UTF8_UPPER_FIRST 0x80u /**< À, after 0xC3. */
#define UTF8_UPPER_LAST 0x9Eu  /**< Þ, after 0xC3. */
#define UTF8_TIMES 0x97u       /**< ×, after 0xC3: not a letter. */
#define UTF8_Y_DIAERESIS 0xBFu /**< ÿ, after 0xC3: upper case is Ÿ, U+0178. */
#define UTF8_CAPITAL_Y_DIAERESIS 0xB8u
#define UTF8_CAPITAL_MU 0x9Cu
#define LATIN1_CASE_OFFSET 0x20u

/* Cells of a call frame, before its registers. */
#define FRAME_CALLER 0u      /**< The calling function, or FRAME_NO_CALLER for the entry point. */
#define FRAME_RETURN_PC 1u   /**< Where the caller resumes. */
#define FRAME_CALLER_BASE 2u /**< The caller's frame. */
#define FRAME_NO_CALLER (-1)

/*----------------------------------------------------------------------------------------------------------------------
 - Arithmetic
 ---------------------------------------------------------------------------------------------------------------------*/

static int32_t saturate32(int64_t value)
{
    return value > INT32_MAX ? INT32_MAX : value < INT32_MIN ? INT32_MIN : (int32_t)value;
}

static int32_t div_zero32(int32_t dividend)
{
    return dividend > 0 ? INT32_MAX : dividend < 0 ? INT32_MIN : 0;
}

/** @brief A quotient by -1: the negation, which only overflows for INT32_MIN. */
static int32_t negate32(int32_t value)
{
    return value == INT32_MIN ? INT32_MAX : -value;
}

static int32_t div32(int32_t dividend, int32_t divisor)
{
    if (divisor == 0)
    {
        return div_zero32(dividend);
    }
    if (divisor == -1)
    {
        return negate32(dividend);
    }
    return dividend / divisor;
}

static int32_t floordiv32(int32_t dividend, int32_t divisor)
{
    if (divisor == 0)
    {
        return div_zero32(dividend);
    }
    if (divisor == -1)
    {
        return negate32(dividend);
    }
    const int32_t quotient = dividend / divisor;
    return (dividend % divisor != 0 && (dividend < 0) != (divisor < 0)) ? quotient - 1 : quotient;
}

static int32_t ceildiv32(int32_t dividend, int32_t divisor)
{
    if (divisor == 0)
    {
        return div_zero32(dividend);
    }
    if (divisor == -1)
    {
        return negate32(dividend);
    }
    const int32_t quotient = dividend / divisor;
    return (dividend % divisor != 0 && (dividend < 0) == (divisor < 0)) ? quotient + 1 : quotient;
}

/** @brief Math.round(dividend / divisor), halves up: divides the magnitudes, then rounds by the rest. */
static int32_t rounddiv32(int32_t dividend, int32_t divisor)
{
    if (divisor == 0)
    {
        return div_zero32(dividend);
    }
    const uint32_t dividend_magnitude = dividend < 0 ? 0u - (uint32_t)dividend : (uint32_t)dividend;
    const uint32_t divisor_magnitude = divisor < 0 ? 0u - (uint32_t)divisor : (uint32_t)divisor;
    const uint32_t quotient = dividend_magnitude / divisor_magnitude;
    const uint32_t rest = dividend_magnitude % divisor_magnitude;
    const uint32_t rest_to_divisor = divisor_magnitude - rest;
    if ((dividend < 0) != (divisor < 0))
    {
        /* A negative quotient: a half rounds up, toward zero. */
        const uint32_t magnitude = quotient + (rest > rest_to_divisor ? 1u : 0u);
        return magnitude > (uint32_t)INT32_MAX ? INT32_MIN : -(int32_t)magnitude;
    }
    const uint32_t magnitude = quotient + (rest >= rest_to_divisor ? 1u : 0u);
    return magnitude > (uint32_t)INT32_MAX ? INT32_MAX : (int32_t)magnitude;
}

static int32_t mod32(int32_t dividend, int32_t divisor)
{
    return (divisor == 0 || divisor == -1) ? 0 : dividend % divisor;
}

static int64_t add64(int64_t left, int64_t right)
{
    if (right > 0 ? left > INT64_MAX - right : left < INT64_MIN - right)
    {
        return right > 0 ? INT64_MAX : INT64_MIN;
    }
    return left + right;
}

static int64_t sub64(int64_t left, int64_t right)
{
    if (right < 0 ? left > INT64_MAX + right : left < INT64_MIN + right)
    {
        return right < 0 ? INT64_MAX : INT64_MIN;
    }
    return left - right;
}

static int64_t mul64(int64_t left, int64_t right)
{
#if defined(__clang__) || (defined(__GNUC__) && __GNUC__ >= 5)
    int64_t product;
    if (!__builtin_mul_overflow(left, right, &product))
    {
        return product;
    }
#else
    if (left == 0 || right == 0
        || (left > 0 ? (right > 0 ? left <= INT64_MAX / right : right >= INT64_MIN / left)
                     : (right > 0 ? left >= INT64_MIN / right : left >= INT64_MAX / right)))
    {
        return left * right;
    }
#endif
    return (left < 0) == (right < 0) ? INT64_MAX : INT64_MIN;
}

static int64_t neg64(int64_t value)
{
    return value == INT64_MIN ? INT64_MAX : -value;
}

/** @brief The zero divisor and INT64_MIN / -1, shared by every 64-bit division. Returns true when handled. */
static bool div_edge64(int64_t dividend, int64_t divisor, int64_t* out)
{
    if (divisor == 0)
    {
        *out = dividend > 0 ? INT64_MAX : dividend < 0 ? INT64_MIN : 0;
        return true;
    }
    if (divisor == -1)
    {
        *out = neg64(dividend);
        return true;
    }
    return false;
}

static int64_t div64(int64_t dividend, int64_t divisor)
{
    int64_t out;
    return div_edge64(dividend, divisor, &out) ? out : dividend / divisor;
}

static int64_t floordiv64(int64_t dividend, int64_t divisor)
{
    int64_t out;
    if (div_edge64(dividend, divisor, &out))
    {
        return out;
    }
    const int64_t quotient = dividend / divisor;
    return (dividend % divisor != 0 && (dividend < 0) != (divisor < 0)) ? quotient - 1 : quotient;
}

static int64_t ceildiv64(int64_t dividend, int64_t divisor)
{
    int64_t out;
    if (div_edge64(dividend, divisor, &out))
    {
        return out;
    }
    const int64_t quotient = dividend / divisor;
    return (dividend % divisor != 0 && (dividend < 0) == (divisor < 0)) ? quotient + 1 : quotient;
}

/** @brief Math.round(dividend / divisor), halves up: the floor, plus one when the rest is at least half the divisor. */
static int64_t rounddiv64(int64_t dividend, int64_t divisor)
{
    int64_t out;
    if (div_edge64(dividend, divisor, &out))
    {
        return out;
    }
    int64_t quotient = dividend / divisor;
    int64_t rest = dividend % divisor;
    if (rest != 0 && (rest < 0) != (divisor < 0))
    {
        quotient -= 1;
        rest += divisor;
    }
    return (divisor > 0 ? rest >= divisor - rest : rest <= divisor - rest) ? quotient + 1 : quotient;
}

static int64_t mod64(int64_t dividend, int64_t divisor)
{
    return (divisor == 0 || divisor == -1) ? 0 : dividend % divisor;
}

static int32_t float_to_int32(float value)
{
    if (value != value)
    {
        return 0;
    }
    if (value >= -(float)INT32_MIN)
    {
        return INT32_MAX;
    }
    if (value <= (float)INT32_MIN)
    {
        return INT32_MIN;
    }
    return (int32_t)value;
}

static int32_t double_to_int32(double value)
{
    if (value != value)
    {
        return 0;
    }
    if (value >= (double)INT32_MAX)
    {
        return INT32_MAX;
    }
    if (value <= (double)INT32_MIN)
    {
        return INT32_MIN;
    }
    return (int32_t)value;
}

static int64_t double_to_int64(double value)
{
    if (value != value)
    {
        return 0;
    }
    if (value >= (double)INT64_MAX)
    {
        return INT64_MAX;
    }
    if (value <= (double)INT64_MIN)
    {
        return INT64_MIN;
    }
    return (int64_t)value;
}

/** @brief Math.round of a float: halves up, as JS rounds. */
static float roundf_js(float value)
{
    const float floor_value = floorf(value);
    return value - floor_value >= 0.5f ? floor_value + 1.0f : floor_value;
}

static double round_js(double value)
{
    const double floor_value = floor(value);
    return value - floor_value >= 0.5 ? floor_value + 1.0 : floor_value;
}

static float fmath(uint32_t function, float left, float right)
{
    switch (function)
    {
        case ERB_MATH_SIN:
            return sinf(left);
        case ERB_MATH_COS:
            return cosf(left);
        case ERB_MATH_TAN:
            return tanf(left);
        case ERB_MATH_SQRT:
            return sqrtf(left);
        case ERB_MATH_ABS:
            return fabsf(left);
        case ERB_MATH_ROUND:
            return roundf_js(left);
        case ERB_MATH_FLOOR:
            return floorf(left);
        case ERB_MATH_CEIL:
            return ceilf(left);
        case ERB_MATH_MIN:
            return (left != left || right != right) ? NAN : left < right ? left : right;
        case ERB_MATH_MAX:
            return (left != left || right != right) ? NAN : left > right ? left : right;
        case ERB_MATH_ATAN2:
            return atan2f(left, right);
        case ERB_MATH_POW:
            return powf(left, right);
        default:
            return fmodf(left, right);
    }
}

static double dmath(uint32_t function, double left, double right)
{
    switch (function)
    {
        case ERB_MATH_SIN:
            return sin(left);
        case ERB_MATH_COS:
            return cos(left);
        case ERB_MATH_TAN:
            return tan(left);
        case ERB_MATH_SQRT:
            return sqrt(left);
        case ERB_MATH_ABS:
            return fabs(left);
        case ERB_MATH_ROUND:
            return round_js(left);
        case ERB_MATH_FLOOR:
            return floor(left);
        case ERB_MATH_CEIL:
            return ceil(left);
        case ERB_MATH_MIN:
            return (left != left || right != right) ? NAN : left < right ? left : right;
        case ERB_MATH_MAX:
            return (left != left || right != right) ? NAN : left > right ? left : right;
        case ERB_MATH_ATAN2:
            return atan2(left, right);
        case ERB_MATH_POW:
            return pow(left, right);
        default:
            return fmod(left, right);
    }
}

double erb_vm_dmath(uint32_t function, double left, double right)
{
    return dmath(function, left, right);
}

double erb_vm_to_int(double value)
{
    return double_to_int32(value);
}

double erb_vm_idiv(uint32_t mode, double dividend, double divisor)
{
    const int32_t left = double_to_int32(dividend);
    const int32_t right = double_to_int32(divisor);
    switch (mode)
    {
        case ERB_CHECK_OP_IDIV_FLOOR:
            return floordiv32(left, right);
        case ERB_CHECK_OP_IDIV_CEIL:
            return ceildiv32(left, right);
        case ERB_CHECK_OP_IDIV_ROUND:
            return rounddiv32(left, right);
        case ERB_CHECK_OP_IDIV_MOD:
            return mod32(left, right);
        default:
            return div32(left, right);
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Register cells
 ---------------------------------------------------------------------------------------------------------------------*/

static float get_float(const int32_t* cell)
{
    float value;
    memcpy(&value, cell, sizeof(value));
    return value;
}

static void set_float(int32_t* cell, float value)
{
    memcpy(cell, &value, sizeof(value));
}

static int64_t get_int64(const int32_t* cell)
{
    return (int64_t)((uint64_t)(uint32_t)cell[0] | ((uint64_t)(uint32_t)cell[1] << 32));
}

static void set_int64(int32_t* cell, int64_t value)
{
    cell[0] = (int32_t)(uint32_t)(uint64_t)value;
    cell[1] = (int32_t)(uint32_t)((uint64_t)value >> 32);
}

static double get_double(const int32_t* cell)
{
    const uint64_t bits = (uint64_t)get_int64(cell);
    double value;
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static void set_double(int32_t* cell, double value)
{
    uint64_t bits;
    memcpy(&bits, &value, sizeof(bits));
    set_int64(cell, (int64_t)bits);
}

/** @brief RANDOM's generator when the firmware gave no seed: any value but 0. */
#define RANDOM_DEFAULT_SEED 0x9E3779B9u

/** @brief The bits of a float's fraction, so a random float is one of 2^24 evenly spaced values below 1. */
#define RANDOM_FLOAT_BITS 24u

/** @brief The next Math.random(): 0 up to, never reaching, 1. A xorshift generator, which never leaves 0. */
static float next_random(void)
{
    uint32_t state = g_erb.random_state ? g_erb.random_state : RANDOM_DEFAULT_SEED;
    state ^= state << 13;
    state ^= state >> 17;
    state ^= state << 5;
    g_erb.random_state = state;
    return (float)(state >> (32u - RANDOM_FLOAT_BITS)) / (float)(1u << RANDOM_FLOAT_BITS);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Strings and the format buffer
 ---------------------------------------------------------------------------------------------------------------------*/

static char s_format[ER_TEXT_MAX + 1];
static uint32_t s_format_length;
static uint32_t s_piece; /**< Where the last piece starts, for FMTPAD, FMTSLICE, FMTTRIM and the case changes. */
static bool s_format_cut;

static const char* string_of(int32_t ref)
{
    const uint32_t value = (uint32_t)ref;
    if (value == 0u)
    {
        return "";
    }
    if (value & ERB_STRING_ARENA)
    {
        return (const char*)g_erb.arena + (value & ~ERB_STRING_ARENA);
    }
    if (value & ERB_STRING_NATIVE)
    {
        return erb_native_string((int32_t)(value & ~ERB_STRING_NATIVE));
    }
    return erb_string(&g_erb.program, value - 1u);
}

/** @brief The length JS gives @p bytes of UTF-8: one per character, two for one past the BMP. */
static uint32_t js_length(const char* text, uint32_t bytes)
{
    uint32_t length = 0;
    for (uint32_t index = 0; index < bytes; index++)
    {
        const uint8_t byte = (uint8_t)text[index];
        if ((byte & UTF8_CONTINUATION_MASK) != UTF8_CONTINUATION)
        {
            length += byte >= UTF8_FOUR_BYTE_LEAD ? 2u : 1u;
        }
    }
    return length;
}

/**
 * @brief toUpperCase on @p bytes of UTF-8, in place: ASCII and Latin-1 letters as JS changes them, which never
 *        changes their length in bytes. Other characters are left as they are.
 */
static void upper_case(char* text, uint32_t bytes)
{
    for (uint32_t index = 0; index < bytes; index++)
    {
        const uint8_t byte = (uint8_t)text[index];
        if (byte >= 'a' && byte <= 'z')
        {
            text[index] = (char)(byte - LATIN1_CASE_OFFSET);
            continue;
        }
        if (index + 1u >= bytes)
        {
            break;
        }
        const uint8_t next = (uint8_t)text[index + 1u];
        if (byte == UTF8_LATIN1_LOW_LEAD && next == UTF8_MICRO)
        {
            text[index] = (char)UTF8_GREEK_MU_LEAD;
            text[index + 1u] = (char)UTF8_CAPITAL_MU;
        }
        else if (byte == UTF8_LATIN1_HIGH_LEAD && next == UTF8_SHARP_S)
        {
            text[index] = 'S';
            text[index + 1u] = 'S';
        }
        else if (byte == UTF8_LATIN1_HIGH_LEAD && next == UTF8_Y_DIAERESIS)
        {
            text[index] = (char)UTF8_Y_DIAERESIS_LEAD;
            text[index + 1u] = (char)UTF8_CAPITAL_Y_DIAERESIS;
        }
        else if (byte == UTF8_LATIN1_HIGH_LEAD && next >= UTF8_LOWER_FIRST && next <= UTF8_LOWER_LAST
                 && next != UTF8_DIVISION)
        {
            text[index + 1u] = (char)(next - LATIN1_CASE_OFFSET);
        }
        else
        {
            continue;
        }
        index++;
    }
}

/**
 * @brief toLowerCase on @p bytes of UTF-8, in place: ASCII and Latin-1 letters as JS changes them, which never
 *        changes their length in bytes. Other characters are left as they are.
 */
static void lower_case(char* text, uint32_t bytes)
{
    for (uint32_t index = 0; index < bytes; index++)
    {
        const uint8_t byte = (uint8_t)text[index];
        if (byte >= 'A' && byte <= 'Z')
        {
            text[index] = (char)(byte + LATIN1_CASE_OFFSET);
            continue;
        }
        if (index + 1u >= bytes)
        {
            break;
        }
        const uint8_t next = (uint8_t)text[index + 1u];
        if (byte == UTF8_Y_DIAERESIS_LEAD && next == UTF8_CAPITAL_Y_DIAERESIS)
        {
            text[index] = (char)UTF8_LATIN1_HIGH_LEAD;
            text[index + 1u] = (char)UTF8_Y_DIAERESIS;
        }
        else if (byte == UTF8_LATIN1_HIGH_LEAD && next >= UTF8_UPPER_FIRST && next <= UTF8_UPPER_LAST
                 && next != UTF8_TIMES)
        {
            text[index + 1u] = (char)(next + LATIN1_CASE_OFFSET);
        }
        else
        {
            continue;
        }
        index++;
    }
}

/**
 * @brief trim on @p bytes of UTF-8 that a NUL follows: drops the JS whitespace at the @p ends named.
 *
 * @return The bytes kept, moved to the front.
 */
static uint32_t trim_text(char* text, uint32_t bytes, uint32_t ends)
{
    uint32_t last = bytes;
    while ((ends & ERB_TRIM_END) && last > 0u)
    {
        uint32_t character = last - 1u;
        while (character > 0u && ((uint8_t)text[character] & UTF8_CONTINUATION_MASK) == UTF8_CONTINUATION)
        {
            character--;
        }
        if (erb_space_bytes(text + character) != last - character)
        {
            break;
        }
        last = character;
    }

    uint32_t first = 0;
    while ((ends & ERB_TRIM_START) && first < last)
    {
        const uint32_t width = erb_space_bytes(text + first);
        if (width == 0u || first + width > last)
        {
            break;
        }
        first += width;
    }
    memmove(text, text + first, last - first);
    return last - first;
}

/** @brief Where slice puts @p position in a text of @p length, as JS counts a negative one from the end. */
static uint32_t slice_position(int32_t position, uint32_t length)
{
    if (position < 0)
    {
        const uint32_t back = 0u - (uint32_t)position;
        return back >= length ? 0u : length - back;
    }
    return (uint32_t)position > length ? length : (uint32_t)position;
}

/**
 * @brief slice(@p start, @p end) on @p bytes of UTF-8, counted as JS counts: a character past the BMP is two, and one
 *        that the cut splits is dropped.
 *
 * @return The bytes kept, moved to the front.
 */
static uint32_t slice_text(char* text, uint32_t bytes, int32_t start, int32_t end)
{
    const uint32_t length = js_length(text, bytes);
    const uint32_t first = slice_position(start, length);
    const uint32_t last = slice_position(end, length);
    if (last <= first)
    {
        return 0u;
    }

    uint32_t from = bytes;
    uint32_t to = bytes;
    uint32_t units = 0;
    for (uint32_t index = 0; index < bytes; index++)
    {
        const uint8_t byte = (uint8_t)text[index];
        if ((byte & UTF8_CONTINUATION_MASK) == UTF8_CONTINUATION)
        {
            continue;
        }
        const uint32_t width = byte >= UTF8_FOUR_BYTE_LEAD ? 2u : 1u;
        if (from == bytes && units >= first)
        {
            from = index;
        }
        if (units + width > last)
        {
            to = index;
            break;
        }
        units += width;
    }
    if (to <= from)
    {
        return 0u;
    }
    memmove(text, text + from, to - from);
    return to - from;
}

static void format_append(const char* text)
{
    s_piece = s_format_length;
    const size_t length = strlen(text);
    const size_t room = ER_TEXT_MAX - s_format_length;
    const size_t take = length < room ? length : room;
    memcpy(s_format + s_format_length, text, take);
    s_format_length += (uint32_t)take;
    s_format[s_format_length] = '\0';
    s_format_cut |= take < length;
}

/** @brief Adds @p character to a text of @p capacity bytes, dropping it when the text is full. */
static void put_char(char* buffer, size_t capacity, size_t* length, char character)
{
    if (*length + 1u < capacity)
    {
        buffer[(*length)++] = character;
    }
}

/**
 * @brief An integer in decimal. Written by hand because the small C libraries firmware links (newlib-nano) leave
 *        64-bit conversions out of printf, which then prints the "ld" of "%lld" in place of the number.
 */
static const char* integer_text(char* buffer, size_t capacity, int64_t value)
{
    char reversed[NUMBER_TEXT_SIZE];
    size_t count = 0;
    uint64_t magnitude = value < 0 ? 0u - (uint64_t)value : (uint64_t)value;
    do
    {
        reversed[count++] = (char)('0' + (char)(magnitude % 10u));
        magnitude /= 10u;
    } while (magnitude != 0u);

    size_t length = 0;
    if (value < 0)
    {
        put_char(buffer, capacity, &length, '-');
    }
    while (count > 0u)
    {
        put_char(buffer, capacity, &length, reversed[--count]);
    }
    buffer[length] = '\0';
    return buffer;
}

/**
 * @brief A float as String() spells it: the fewest digits that read back as the same float, laid out as JS lays out
 *        a number.
 */
static const char* float_text(char* buffer, size_t capacity, float value)
{
    if (value != value)
    {
        return "NaN";
    }
    if (isinf(value))
    {
        return value > 0.0f ? "Infinity" : "-Infinity";
    }
    if (value == 0.0f)
    {
        return "0";
    }

    /* The value is 0.<digits> times 10 to the power of point. */
    int32_t power_of_ten;
    uint32_t significand = erb_float_digits(value, &power_of_ten);
    char digits[FLOAT_ROUND_TRIP_DIGITS];
    size_t count = 0;
    for (; significand != 0u && count < FLOAT_ROUND_TRIP_DIGITS; significand /= 10u)
    {
        digits[count++] = (char)('0' + significand % 10u);
    }
    for (size_t index = 0; index < count / 2u; index++)
    {
        const char swap = digits[index];
        digits[index] = digits[count - 1u - index];
        digits[count - 1u - index] = swap;
    }
    const int point = (int)power_of_ten + (int)count;

    size_t length = 0;
    if (value < 0.0f)
    {
        put_char(buffer, capacity, &length, '-');
    }
    if (point > JS_PLAIN_POINT_MIN && point <= JS_PLAIN_POINT_MAX)
    {
        if (point <= 0)
        {
            put_char(buffer, capacity, &length, '0');
            put_char(buffer, capacity, &length, '.');
            for (int zero = point; zero < 0; zero++)
            {
                put_char(buffer, capacity, &length, '0');
            }
        }
        for (int index = 0; index < (int)count || index < point; index++)
        {
            if (index == point && index > 0)
            {
                put_char(buffer, capacity, &length, '.');
            }
            put_char(buffer, capacity, &length, index < (int)count ? digits[index] : '0');
        }
    }
    else
    {
        put_char(buffer, capacity, &length, digits[0]);
        if (count > 1u)
        {
            put_char(buffer, capacity, &length, '.');
            for (size_t index = 1; index < count; index++)
            {
                put_char(buffer, capacity, &length, digits[index]);
            }
        }
        char exponent[NUMBER_TEXT_SIZE];
        snprintf(exponent, sizeof(exponent), "e%c%d", point - 1 < 0 ? '-' : '+', abs(point - 1));
        for (const char* character = exponent; *character; character++)
        {
            put_char(buffer, capacity, &length, *character);
        }
    }
    buffer[length] = '\0';
    return buffer;
}

/**
 * @brief A float as toFixed(@p digits) prints it: its exact value, rounded to @p digits decimals with a half going
 *        away from zero. Worked out in whole numbers, because the small C libraries firmware links (newlib-nano)
 *        leave floats out of printf unless the firmware asks for them, and printf rounds a half to even.
 */
static const char* fixed_text(char* buffer, size_t capacity, float value, uint32_t digits)
{
    if (value != value || isinf(value) || fabsf(value) >= FIXED_LIMIT)
    {
        return float_text(buffer, capacity, value);
    }

    /* The magnitude is significand * 2^exponent. It is laid out as a fixed-point number, least significant word
       first: the low words hold the fraction and the high words the whole part. */
    uint32_t words[FIXED_FRACTION_WORDS + FIXED_WHOLE_WORDS] = {0};
    if (value != 0.0f)
    {
        int exponent;
        uint32_t significand = (uint32_t)ldexpf(frexpf(fabsf(value), &exponent), FLOAT_SIGNIFICAND_BITS);
        int shift = exponent - FLOAT_SIGNIFICAND_BITS + (int)(FIXED_FRACTION_WORDS * 32u);
        if (shift < 0)
        {
            /* A subnormal: the bits that would fall off the end are zeros. */
            significand >>= (uint32_t)-shift;
            shift = 0;
        }
        const uint64_t spread = (uint64_t)significand << ((uint32_t)shift % 32u);
        words[(uint32_t)shift / 32u] = (uint32_t)spread;
        words[(uint32_t)shift / 32u + 1u] = (uint32_t)(spread >> 32);
    }

    /* The whole part, by dividing it by ten until nothing is left. */
    char whole[FIXED_WHOLE_DIGITS];
    size_t whole_count = 0;
    bool whole_left;
    do
    {
        uint32_t remainder = 0;
        whole_left = false;
        for (size_t index = FIXED_FRACTION_WORDS + FIXED_WHOLE_WORDS; index-- > FIXED_FRACTION_WORDS;)
        {
            const uint64_t part = ((uint64_t)remainder << 32) | words[index];
            words[index] = (uint32_t)(part / 10u);
            remainder = (uint32_t)(part % 10u);
            whole_left |= words[index] != 0u;
        }
        whole[whole_count++] = (char)('0' + (char)remainder);
    } while (whole_left && whole_count < FIXED_WHOLE_DIGITS);

    size_t length = 0;
    if (value < 0.0f)
    {
        put_char(buffer, capacity, &length, '-');
    }
    const size_t first = length;
    while (whole_count > 0u)
    {
        put_char(buffer, capacity, &length, whole[--whole_count]);
    }

    /* The decimals, by multiplying the fraction by ten: each digit is what carries out of it. */
    if (digits > 0u)
    {
        put_char(buffer, capacity, &length, '.');
    }
    for (uint32_t digit = 0; digit < digits; digit++)
    {
        uint32_t carry = 0;
        for (size_t index = 0; index < FIXED_FRACTION_WORDS; index++)
        {
            const uint64_t part = (uint64_t)words[index] * 10u + carry;
            words[index] = (uint32_t)part;
            carry = (uint32_t)(part >> 32);
        }
        put_char(buffer, capacity, &length, (char)('0' + (char)carry));
    }
    buffer[length] = '\0';

    /* What is left of the fraction is a half or more when its top bit is set: round the text up. */
    if ((words[FIXED_FRACTION_WORDS - 1u] & 0x80000000u) == 0u)
    {
        return buffer;
    }
    for (size_t index = length; index-- > first;)
    {
        if (buffer[index] == '.')
        {
            continue;
        }
        if (buffer[index] != '9')
        {
            buffer[index]++;
            return buffer;
        }
        buffer[index] = '0';
    }
    if (length + 1u < capacity)
    {
        memmove(buffer + first + 1u, buffer + first, length - first + 1u);
        buffer[first] = '1';
    }
    return buffer;
}

/** @brief Copies @p text into a buffer of @p capacity characters. Returns true when it fitted. */
static bool copy_capped(char* destination, uint32_t capacity, const char* text)
{
    const size_t length = strlen(text);
    const size_t take = length < capacity ? length : capacity;
    memmove(destination, text, take);
    destination[take] = '\0';
    return take == length;
}

/*----------------------------------------------------------------------------------------------------------------------
 - The interpreter
 ---------------------------------------------------------------------------------------------------------------------*/

ErbVmPlace g_erb_vm;

#if ERB_DEBUG_HOOK
volatile ErbDebugControl erb_debug_control;

#if defined(__GNUC__)
__attribute__((noinline, used))
#endif
void erb_debug_break(void)
{
#if ERB_DEBUG_HOST
    erb_debug_host_break();
#elif defined(__GNUC__)
    /* An empty function can still be dropped or merged; this keeps it as a place to stop. */
    __asm__ volatile("");
#endif
}

/** @brief Stops at a place in the table, or where the step ends. */
static void debug_check(uint32_t program_counter, uint32_t base)
{
    volatile ErbDebugControl* control = &erb_debug_control;
    const uint16_t function = g_erb_vm.function;
    const bool outside = program_counter < control->step_from || program_counter >= control->step_to;
    bool stop = false;
    switch (control->step)
    {
        case ERB_DEBUG_STEP_INTO:
            stop = function != control->step_function || outside;
            break;
        case ERB_DEBUG_STEP_OVER:
            stop = base < control->step_base || (base == control->step_base && outside);
            break;
        case ERB_DEBUG_STEP_OUT:
            stop = base < control->step_base;
            break;
        case ERB_DEBUG_STEP_ANY:
            stop = true;
            break;
        default:
            break;
    }
    const uint16_t count = control->stop_count < ERB_DEBUG_STOPS ? control->stop_count : ERB_DEBUG_STOPS;
    for (uint16_t index = 0; !stop && index < count; index++)
    {
        stop = control->stops[index].function == function && control->stops[index].offset == program_counter;
    }
    if (stop)
    {
        control->event = ERB_DEBUG_AT_STOP;
        erb_debug_break();
    }
}
#endif

static ErbStatus fault(ErbStatus status, const char* detail, const char* name)
{
    return erb_rt_fault(status, detail, name, g_erb_vm.function, g_erb_vm.program_counter);
}

static void report(const char* what)
{
    erb_rt_report(what, g_erb_vm.function, g_erb_vm.program_counter);
}

/** @brief A node handle that doesn't resolve: a fault in a debug package, a reported skip in a release one. */
static ErbStatus stale(void)
{
    if (g_erb.program.flags & ERB_FLAG_DEBUG)
    {
        return fault(ERB_ERROR_STALE_NODE, "a node handle outlived its node", NULL);
    }
    report("stale node handle; the instruction was skipped");
    return ERB_OK;
}

static uint8_t* slot_data(const uint8_t* slot)
{
    return g_erb.arena + erb_u32(slot + ERB_SLOT_OFFSET_AT);
}

/**
 * @brief A UTF-8 byte's rank in UTF-16 order. A character past the BMP, a surrogate pair in UTF-16, sorts before
 *        U+E000 to U+FFFF there, though its lead byte is higher.
 */
static uint32_t utf16_rank(uint8_t byte)
{
    if (byte >= 0xF0u)
    {
        return byte - 2u;
    }
    if (byte >= 0xEEu)
    {
        return byte + 5u;
    }
    return byte;
}

/** @brief -1, 0 or 1 as @p first sorts before, with or after @p second by UTF-16 code unit, as JS orders strings. */
static int32_t utf16_order(const char* first, const char* second)
{
    const uint8_t* first_byte = (const uint8_t*)first;
    const uint8_t* second_byte = (const uint8_t*)second;
    while (*first_byte && *first_byte == *second_byte)
    {
        first_byte++;
        second_byte++;
    }
    if (*first_byte == *second_byte)
    {
        return 0;
    }
    /* The strings agree up to here, so both bytes start a character or both continue one; only a lead byte moves. */
    const uint32_t first_rank = utf16_rank(*first_byte);
    const uint32_t second_rank = utf16_rank(*second_byte);
    if (first_rank != second_rank)
    {
        return first_rank < second_rank ? -1 : 1;
    }
    return *first_byte < *second_byte ? -1 : 1;
}

static void mark(const uint8_t* slot)
{
    if (slot[ERB_SLOT_FLAGS_AT] & ERB_SLOT_TRACKED)
    {
        erb_rt_set_dirty(erb_u16(slot + ERB_SLOT_DIRTY_BIT_AT));
    }
}

#if ERB_DEBUG_TRACE_ENTRIES
static uint16_t slot_index(const uint8_t* slot)
{
    return (uint16_t)((uint32_t)(slot - g_erb.program.slots) / ERB_SLOT_SIZE);
}

/** @brief Keeps a list's change of row count, or of its rows when the count stays. */
static void trace_count(const uint8_t* slot, uint32_t before, uint32_t after)
{
    erb_rt_trace_state(slot_index(slot), ERB_NONE, 0u, ERB_DEBUG_TRACE_COUNT, &before, &after, sizeof(before));
}

/** @brief Keeps a node's change, at the instruction that made it. */
static void trace_node(ERNode* node, uint16_t change)
{
    const ERNodeRef ref = er_node_ref(node);
    ErbDebugTraceEntry entry;
    memset(&entry, 0, sizeof(entry));
    entry.kind = ERB_DEBUG_TRACE_NODE;
    entry.detail = (uint8_t)er_node_get_type(node);
    entry.function = g_erb_vm.function;
    entry.offset = g_erb_vm.program_counter;
    entry.subject = ref.tag;
    entry.row = change;
    entry.extra = ref.serial;
    erb_rt_trace(&entry);
}
#define TRACE_COUNT(slot, before, after) trace_count((slot), (before), (after))
#define TRACE_NODE(node, change) trace_node((node), (change))
#else
#define TRACE_COUNT(slot, before, after) ((void)0)
#define TRACE_NODE(node, change) ((void)0)
#endif

/**
 * @brief Writes a string into a string buffer of @p capacity, marking @p slot dirty when it changed. @p row and
 *        @p field say which row's field it is, for the trace: ERB_NONE and 0 for the slot's own string.
 */
static void
store_string(const uint8_t* slot, char* buffer, uint32_t capacity, const char* text, uint16_t row, uint32_t field)
{
    if (strcmp(buffer, text) == 0)
    {
        return;
    }
#if ERB_DEBUG_TRACE_ENTRIES
    char before[ERB_TRACE_TEXT_KEPT + 1u];
    erb_rt_trace_keep_text(before, buffer);
#else
    (void)row;
    (void)field;
#endif
    if (!copy_capped(buffer, capacity, text))
    {
        report("string cut short at its cap");
    }
#if ERB_DEBUG_TRACE_ENTRIES
    /* What the state holds now, cut at its cap. */
    erb_rt_trace_text(slot_index(slot), row, field, before, buffer);
#endif
    mark(slot);
}

/** @brief The row field an instruction's extension word names, in a list's pool. NULL when the row isn't there. */
static uint8_t* row_field(uint32_t extension, int32_t row, const uint8_t** slot_out, const uint8_t** field_out)
{
    const ErbProgram* program = &g_erb.program;
    const uint8_t* slot = erb_slot(program, ERB_LOW16(extension));
    const uint8_t* layout = erb_row(program, erb_u16(slot + ERB_SLOT_AUX_AT));
    const uint8_t* field =
        program->fields + (erb_u16(layout + ERB_ROW_FIRST_AT) + ERB_EXTENSION_OPERAND(extension)) * ERB_FIELD_SIZE;
    uint8_t* pool = slot_data(slot);
    uint32_t count;
    memcpy(&count, pool, sizeof(count));
    *slot_out = slot;
    *field_out = field;
    if (row < 0 || (uint32_t)row >= count)
    {
        return NULL;
    }
    return pool + ERB_LIST_HEADER_SIZE + (uint32_t)row * erb_u16(layout + ERB_ROW_SIZE_AT)
           + erb_u32(field + ERB_FIELD_OFFSET_AT);
}

/**
 * @brief Fills the list in @p slot with the pieces of @p text between each @p separator, as JS's split does: an
 *        empty separator gives each character, and at most @p limit pieces are kept (any number when it is negative).
 *        Pieces past the list's cap are dropped, and a piece past its field's cap is cut; both are reported.
 */
static void split_into(const uint8_t* slot, const char* text, const char* separator, int32_t limit)
{
    const ErbProgram* program = &g_erb.program;
    const uint8_t* layout = erb_row(program, erb_u16(slot + ERB_SLOT_AUX_AT));
    const uint8_t* field = program->fields + erb_u16(layout + ERB_ROW_FIRST_AT) * ERB_FIELD_SIZE;
    const uint32_t row_size = erb_u16(layout + ERB_ROW_SIZE_AT);
    const uint32_t field_cap = erb_u16(field + ERB_FIELD_CAP_AT);
    const uint32_t capacity = erb_u16(slot + ERB_SLOT_CAP_AT);
    uint8_t* pool = slot_data(slot);
    uint8_t* rows = pool + ERB_LIST_HEADER_SIZE + erb_u32(field + ERB_FIELD_OFFSET_AT);
    uint32_t count;
    memcpy(&count, pool, sizeof(count));

    /* The text may be one of this list's rows, which the pieces overwrite, so split a copy of it. It may also be a
     * package string, so the addresses are compared as numbers, not as pointers into different objects. */
    const uintptr_t text_at = (uintptr_t)text;
    const uintptr_t pool_at = (uintptr_t)pool;
    if (text_at >= pool_at && text_at - pool_at < ERB_LIST_HEADER_SIZE + capacity * row_size)
    {
        if (!copy_capped(s_format, ER_TEXT_MAX, text))
        {
            report("string cut short at its cap");
        }
        text = s_format;
    }

    const size_t separator_length = strlen(separator);
    const uint32_t most = limit < 0 ? UINT32_MAX : (uint32_t)limit;
    uint32_t pieces = 0;
    bool changed = false;
    bool full = false;
    bool cut = false;
    /* ''.split('') gives no pieces; any other text gives at least one. */
    const char* start = text;
    while (pieces < most && (separator_length || *start))
    {
        const char* end;
        if (separator_length)
        {
            end = strstr(start, separator);
        }
        else
        {
            end = start + 1;
            while (((uint8_t)*end & UTF8_CONTINUATION_MASK) == UTF8_CONTINUATION)
            {
                end++;
            }
        }
        if (pieces >= capacity)
        {
            full = true;
            break;
        }
        const size_t length = end ? (size_t)(end - start) : strlen(start);
        const size_t take = length < field_cap ? length : field_cap;
        char* data = (char*)rows + pieces * row_size;
        if (pieces >= count || memcmp(data, start, take) != 0 || data[take] != '\0')
        {
            memmove(data, start, take);
            data[take] = '\0';
            changed = true;
        }
        cut |= take < length;
        pieces++;
        if (!end || (!separator_length && !*end))
        {
            break;
        }
        start = end + separator_length;
    }

    if (pieces != count)
    {
        memcpy(pool, &pieces, sizeof(pieces));
        changed = true;
    }
    if (changed)
    {
        TRACE_COUNT(slot, count, pieces);
        mark(slot);
    }
    if (full)
    {
        report("list full; the rest of a split was dropped (raise ER_AOT_LIST_CAP)");
    }
    if (cut)
    {
        report("string cut short at its cap");
    }
    if (text == s_format)
    {
        s_format[0] = '\0';
    }
}

ERB_VM_HOT ErbStatus erb_vm_run(uint16_t function, const int32_t* arguments, int32_t* result)
{
    const ErbProgram* program = &g_erb.program;
    uint8_t* arena = g_erb.arena;
    int32_t* stack = (int32_t*)(arena + program->regions[ERB_REGION_STACK].offset);
    uint32_t* dirty = (uint32_t*)(arena + program->regions[ERB_REGION_DIRTY].offset);
    float* tape = (float*)(arena + program->regions[ERB_REGION_TAPE].offset);
    ERProps* props = &g_erb_props;

    const bool counting = erb_bit_get(program->counting, function);
    uint32_t budget_left = g_erb.budget;

    const uint8_t* record = erb_function(program, function);
    const uint32_t* code = program->code + erb_u32(record + ERB_FUNCTION_CODE_AT);
    uint32_t base = 0;
    int32_t* registers = stack + ERB_FRAME_CELLS;
    memset(registers, 0, record[ERB_FUNCTION_REGISTERS_AT] * sizeof(int32_t));
    if (record[ERB_FUNCTION_PARAMS_AT])
    {
        memcpy(registers, arguments, record[ERB_FUNCTION_PARAMS_AT] * sizeof(int32_t));
    }
    stack[FRAME_CALLER] = FRAME_NO_CALLER;
    g_erb_vm.function = function;
    g_erb_vm.frame_base = 0;
    s_format_length = 0;
    s_piece = 0;
    s_format[0] = '\0';
    s_format_cut = false;

    uint32_t program_counter = 0;
    ErbStatus status = ERB_OK;
    for (;;)
    {
        const uint32_t word = code[program_counter];
        const uint8_t operand_a = ERB_A(word);
        const uint8_t operand_b = ERB_B(word);
        const uint8_t operand_c = ERB_C(word);
        const uint16_t operand_bx = ERB_BX(word);
        g_erb_vm.program_counter = program_counter;
#if ERB_DEBUG_HOOK
        if (erb_debug_control.armed)
        {
            debug_check(program_counter, base);
        }
#endif
        if (counting)
        {
            if (budget_left == 0u)
            {
                return fault(ERB_ERROR_BUDGET, "instruction budget exceeded", NULL);
            }
            budget_left--;
        }
        uint32_t next = program_counter + 1u;

        switch (ERB_OP(word))
        {
            /* Moves */
            case ERB_OP_MOVE:
                registers[operand_a] = registers[operand_b];
                if (erb_type_cells(program->types[erb_u32(record + ERB_FUNCTION_TYPES_AT) + operand_a]) == 2u)
                {
                    registers[operand_a + 1] = registers[operand_b + 1];
                }
                break;
            case ERB_OP_LOADI:
                registers[operand_a] = ERB_SBX(word);
                break;
            case ERB_OP_SCREEN:
                registers[operand_a] = operand_bx ? g_erb.config.screen_height : g_erb.config.screen_width;
                break;
            case ERB_OP_AVAIL:
                registers[operand_a] = !(program->unavailable & (1u << operand_bx));
                break;
            case ERB_OP_LOADK:
                registers[operand_a] = (int32_t)program->const32[operand_bx];
                break;
            case ERB_OP_LOADK64:
                memcpy(&registers[operand_a], program->const64 + operand_bx * 8u, 8u);
                break;
            case ERB_OP_LOADS:
                registers[operand_a] = (int32_t)(operand_bx + 1u);
                break;
            case ERB_OP_LOADE:
                registers[operand_a] = operand_bx;
                next = program_counter + 2u;
                break;

            /* Slots */
            case ERB_OP_GET32:
                memcpy(&registers[operand_a], slot_data(erb_slot(program, operand_bx)), 4u);
                break;
            case ERB_OP_GET64:
                memcpy(&registers[operand_a], slot_data(erb_slot(program, operand_bx)), 8u);
                break;
            case ERB_OP_GETS:
                registers[operand_a] =
                    (int32_t)(ERB_STRING_ARENA | erb_u32(erb_slot(program, operand_bx) + ERB_SLOT_OFFSET_AT));
                break;
            case ERB_OP_SET32:
            case ERB_OP_SET64:
            {
                const uint8_t* slot = erb_slot(program, operand_bx);
                const size_t bytes = ERB_OP(word) == ERB_OP_SET32 ? 4u : 8u;
                uint8_t* data = slot_data(slot);
                if (memcmp(data, &registers[operand_a], bytes) != 0)
                {
#if ERB_DEBUG_TRACE_ENTRIES
                    /* A node's handle isn't the app's state. */
                    if (slot[ERB_SLOT_TYPE_AT] != ERB_TYPE_NODE && slot[ERB_SLOT_TYPE_AT] != ERB_TYPE_ANIMATION)
                    {
                        erb_rt_trace_state(operand_bx, ERB_NONE, 0u, 0u, data, &registers[operand_a], (uint32_t)bytes);
                    }
#endif
                    memcpy(data, &registers[operand_a], bytes);
                    mark(slot);
                }
                break;
            }
            case ERB_OP_SETS:
            {
                const uint8_t* slot = erb_slot(program, operand_bx);
                store_string(slot,
                             (char*)slot_data(slot),
                             erb_u16(slot + ERB_SLOT_CAP_AT),
                             string_of(registers[operand_a]),
                             ERB_NONE,
                             0u);
                break;
            }
            case ERB_OP_GETNI:
            {
                const uint8_t* slot = erb_slot(program, ERB_LOW16(code[program_counter + 1u]));
                if (registers[operand_b] < 0 || (uint32_t)registers[operand_b] >= erb_u16(slot + ERB_SLOT_CAP_AT))
                {
                    return fault(ERB_ERROR_LIST_INDEX, "handle index past its array", NULL);
                }
                memcpy(&registers[operand_a], slot_data(slot) + (uint32_t)registers[operand_b] * 8u, 8u);
                next = program_counter + 2u;
                break;
            }

            /* Lists */
            case ERB_OP_LEN:
                memcpy(&registers[operand_a], slot_data(erb_slot(program, operand_bx)), 4u);
                break;
            case ERB_OP_ROWGET:
            case ERB_OP_ROWSET:
            {
                const uint8_t* slot;
                const uint8_t* field;
                uint8_t* data = row_field(code[program_counter + 1u], registers[operand_b], &slot, &field);
                if (!data)
                {
                    return fault(ERB_ERROR_LIST_INDEX, "list row past the list's end", NULL);
                }
                const uint8_t type = field[ERB_FIELD_TYPE_AT];
                if (ERB_OP(word) == ERB_OP_ROWGET)
                {
                    if (type == ERB_TYPE_STRING)
                    {
                        registers[operand_a] = (int32_t)(ERB_STRING_ARENA | (uint32_t)(data - arena));
                    }
                    else
                    {
                        memcpy(&registers[operand_a], data, erb_type_cells(type) * sizeof(int32_t));
                    }
                }
                else if (type == ERB_TYPE_STRING)
                {
                    store_string(slot,
                                 (char*)data,
                                 erb_u16(field + ERB_FIELD_CAP_AT),
                                 string_of(registers[operand_a]),
                                 (uint16_t)registers[operand_b],
                                 ERB_EXTENSION_OPERAND(code[program_counter + 1u]));
                }
                else if (memcmp(data, &registers[operand_a], erb_type_cells(type) * sizeof(int32_t)) != 0)
                {
#if ERB_DEBUG_TRACE_ENTRIES
                    erb_rt_trace_state(slot_index(slot),
                                       (uint16_t)registers[operand_b],
                                       ERB_EXTENSION_OPERAND(code[program_counter + 1u]),
                                       0u,
                                       data,
                                       &registers[operand_a],
                                       erb_type_cells(type) * (uint32_t)sizeof(int32_t));
#endif
                    memcpy(data, &registers[operand_a], erb_type_cells(type) * sizeof(int32_t));
                    mark(slot);
                }
                next = program_counter + 2u;
                break;
            }
            case ERB_OP_APPEND:
            {
                const uint8_t* slot = erb_slot(program, operand_bx);
                const uint8_t* layout = erb_row(program, erb_u16(slot + ERB_SLOT_AUX_AT));
                uint8_t* pool = slot_data(slot);
                uint32_t count;
                memcpy(&count, pool, sizeof(count));
                if (count >= erb_u16(slot + ERB_SLOT_CAP_AT))
                {
                    report("list full; the row was dropped (raise ER_AOT_LIST_CAP)");
                    break;
                }
                uint8_t* row = pool + ERB_LIST_HEADER_SIZE + count * erb_u16(layout + ERB_ROW_SIZE_AT);
                uint32_t cell = operand_a;
                for (uint32_t index = 0; index < erb_u16(layout + ERB_ROW_FIELD_COUNT_AT); index++)
                {
                    const uint8_t* field =
                        program->fields + (erb_u16(layout + ERB_ROW_FIRST_AT) + index) * ERB_FIELD_SIZE;
                    uint8_t* data = row + erb_u32(field + ERB_FIELD_OFFSET_AT);
                    if (field[ERB_FIELD_TYPE_AT] == ERB_TYPE_STRING)
                    {
                        if (!copy_capped((char*)data, erb_u16(field + ERB_FIELD_CAP_AT), string_of(registers[cell])))
                        {
                            report("string cut short at its cap");
                        }
                    }
                    else
                    {
                        memcpy(data, &registers[cell], erb_type_cells(field[ERB_FIELD_TYPE_AT]) * sizeof(int32_t));
                    }
                    cell += erb_type_cells(field[ERB_FIELD_TYPE_AT]);
                }
                TRACE_COUNT(slot, count, count + 1u);
                count++;
                memcpy(pool, &count, sizeof(count));
                mark(slot);
                break;
            }
            case ERB_OP_CLEAR:
            case ERB_OP_POP:
            case ERB_OP_KEEP:
            {
                const uint8_t* slot = erb_slot(program, operand_bx);
                uint8_t* pool = slot_data(slot);
                uint32_t count;
                memcpy(&count, pool, sizeof(count));
                uint32_t kept = 0;
                if (ERB_OP(word) == ERB_OP_POP)
                {
                    kept = count ? count - 1u : 0u;
                }
                else if (ERB_OP(word) == ERB_OP_KEEP)
                {
                    kept = registers[operand_a] < 0                 ? 0u
                           : (uint32_t)registers[operand_a] < count ? (uint32_t)registers[operand_a]
                                                                    : count;
                }
                if (kept != count)
                {
                    TRACE_COUNT(slot, count, kept);
                    memcpy(pool, &kept, sizeof(kept));
                    mark(slot);
                }
                break;
            }
            case ERB_OP_SLICE:
            {
                const uint8_t* slot = erb_slot(program, ERB_LOW16(code[program_counter + 1u]));
                const uint32_t row_size = erb_u16(erb_row(program, erb_u16(slot + ERB_SLOT_AUX_AT)) + ERB_ROW_SIZE_AT);
                uint8_t* pool = slot_data(slot);
                uint32_t count;
                memcpy(&count, pool, sizeof(count));
                const int64_t length = count;
                int64_t start = registers[operand_a] < 0 ? length + registers[operand_a] : registers[operand_a];
                int64_t end = registers[operand_b] < 0 ? length + registers[operand_b] : registers[operand_b];
                start = start < 0 ? 0 : start > length ? length : start;
                end = end < 0 ? 0 : end > length ? length : end;
                const uint32_t kept = end > start ? (uint32_t)(end - start) : 0u;
                if (kept != count)
                {
                    memmove(pool + ERB_LIST_HEADER_SIZE,
                            pool + ERB_LIST_HEADER_SIZE + (uint32_t)start * row_size,
                            kept * row_size);
                    TRACE_COUNT(slot, count, kept);
                    memcpy(pool, &kept, sizeof(kept));
                    mark(slot);
                }
                next = program_counter + 2u;
                break;
            }

            case ERB_OP_REMOVE:
            {
                const uint8_t* slot = erb_slot(program, operand_bx);
                const uint32_t row_size = erb_u16(erb_row(program, erb_u16(slot + ERB_SLOT_AUX_AT)) + ERB_ROW_SIZE_AT);
                uint8_t* pool = slot_data(slot);
                uint32_t count;
                memcpy(&count, pool, sizeof(count));
                /* A row past either end leaves the list as it is, as filter((_, i) => i !== n) does. */
                if (registers[operand_a] < 0 || (uint32_t)registers[operand_a] >= count)
                {
                    break;
                }
                const uint32_t removed = (uint32_t)registers[operand_a];
                uint8_t* row = pool + ERB_LIST_HEADER_SIZE + removed * row_size;
                memmove(row, row + row_size, (count - removed - 1u) * row_size);
                TRACE_COUNT(slot, count, count - 1u);
                count--;
                memcpy(pool, &count, sizeof(count));
                mark(slot);
                break;
            }
            case ERB_OP_SPLIT:
                split_into(erb_slot(program, ERB_LOW16(code[program_counter + 1u])),
                           string_of(registers[operand_a]),
                           string_of(registers[operand_b]),
                           registers[operand_c]);
                next = program_counter + 2u;
                break;

            /* Whole numbers */
            case ERB_OP_ADD:
                registers[operand_a] = saturate32((int64_t)registers[operand_b] + registers[operand_c]);
                break;
            case ERB_OP_SUB:
                registers[operand_a] = saturate32((int64_t)registers[operand_b] - registers[operand_c]);
                break;
            case ERB_OP_MUL:
                registers[operand_a] = saturate32((int64_t)registers[operand_b] * registers[operand_c]);
                break;
            case ERB_OP_DIV:
                registers[operand_a] = div32(registers[operand_b], registers[operand_c]);
                break;
            case ERB_OP_FLOORDIV:
                registers[operand_a] = floordiv32(registers[operand_b], registers[operand_c]);
                break;
            case ERB_OP_CEILDIV:
                registers[operand_a] = ceildiv32(registers[operand_b], registers[operand_c]);
                break;
            case ERB_OP_ROUNDDIV:
                registers[operand_a] = rounddiv32(registers[operand_b], registers[operand_c]);
                break;
            case ERB_OP_MOD:
                registers[operand_a] = mod32(registers[operand_b], registers[operand_c]);
                break;
            case ERB_OP_MIN:
                registers[operand_a] =
                    registers[operand_b] < registers[operand_c] ? registers[operand_b] : registers[operand_c];
                break;
            case ERB_OP_MAX:
                registers[operand_a] =
                    registers[operand_b] > registers[operand_c] ? registers[operand_b] : registers[operand_c];
                break;
            case ERB_OP_NEG:
                registers[operand_a] = registers[operand_b] == INT32_MIN ? INT32_MAX : -registers[operand_b];
                break;
            case ERB_OP_ABS:
                registers[operand_a] = registers[operand_b] >= 0           ? registers[operand_b]
                                       : registers[operand_b] == INT32_MIN ? INT32_MAX
                                                                           : -registers[operand_b];
                break;
            case ERB_OP_ADDL:
                set_int64(&registers[operand_a],
                          add64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_SUBL:
                set_int64(&registers[operand_a],
                          sub64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_MULL:
                set_int64(&registers[operand_a],
                          mul64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_DIVL:
                set_int64(&registers[operand_a],
                          div64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_FLOORDIVL:
                set_int64(&registers[operand_a],
                          floordiv64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_CEILDIVL:
                set_int64(&registers[operand_a],
                          ceildiv64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_ROUNDDIVL:
                set_int64(&registers[operand_a],
                          rounddiv64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_MODL:
                set_int64(&registers[operand_a],
                          mod64(get_int64(&registers[operand_b]), get_int64(&registers[operand_c])));
                break;
            case ERB_OP_MINL:
                set_int64(&registers[operand_a],
                          get_int64(&registers[operand_b]) < get_int64(&registers[operand_c])
                              ? get_int64(&registers[operand_b])
                              : get_int64(&registers[operand_c]));
                break;
            case ERB_OP_MAXL:
                set_int64(&registers[operand_a],
                          get_int64(&registers[operand_b]) > get_int64(&registers[operand_c])
                              ? get_int64(&registers[operand_b])
                              : get_int64(&registers[operand_c]));
                break;
            case ERB_OP_NEGL:
                set_int64(&registers[operand_a], neg64(get_int64(&registers[operand_b])));
                break;
            case ERB_OP_ABSL:
                set_int64(&registers[operand_a],
                          get_int64(&registers[operand_b]) >= 0 ? get_int64(&registers[operand_b])
                                                                : neg64(get_int64(&registers[operand_b])));
                break;

            /* Floats and doubles */
            case ERB_OP_FADD:
                set_float(&registers[operand_a], get_float(&registers[operand_b]) + get_float(&registers[operand_c]));
                break;
            case ERB_OP_FSUB:
                set_float(&registers[operand_a], get_float(&registers[operand_b]) - get_float(&registers[operand_c]));
                break;
            case ERB_OP_FMUL:
                set_float(&registers[operand_a], get_float(&registers[operand_b]) * get_float(&registers[operand_c]));
                break;
            case ERB_OP_FDIV:
                set_float(&registers[operand_a], get_float(&registers[operand_b]) / get_float(&registers[operand_c]));
                break;
            case ERB_OP_FNEG:
                set_float(&registers[operand_a], -get_float(&registers[operand_b]));
                break;
            case ERB_OP_FMATH:
                set_float(&registers[operand_a],
                          fmath(code[program_counter + 1u],
                                get_float(&registers[operand_b]),
                                get_float(&registers[operand_c])));
                next = program_counter + 2u;
                break;
            case ERB_OP_DADD:
                set_double(&registers[operand_a],
                           get_double(&registers[operand_b]) + get_double(&registers[operand_c]));
                break;
            case ERB_OP_DSUB:
                set_double(&registers[operand_a],
                           get_double(&registers[operand_b]) - get_double(&registers[operand_c]));
                break;
            case ERB_OP_DMUL:
                set_double(&registers[operand_a],
                           get_double(&registers[operand_b]) * get_double(&registers[operand_c]));
                break;
            case ERB_OP_DDIV:
                set_double(&registers[operand_a],
                           get_double(&registers[operand_b]) / get_double(&registers[operand_c]));
                break;
            case ERB_OP_DNEG:
                set_double(&registers[operand_a], -get_double(&registers[operand_b]));
                break;
            case ERB_OP_DMATH:
                set_double(&registers[operand_a],
                           dmath(code[program_counter + 1u],
                                 get_double(&registers[operand_b]),
                                 get_double(&registers[operand_c])));
                next = program_counter + 2u;
                break;

            /* Conversions */
            case ERB_OP_ITOF:
                set_float(&registers[operand_a], (float)registers[operand_b]);
                break;
            case ERB_OP_FTOI:
                registers[operand_a] = float_to_int32(get_float(&registers[operand_b]));
                break;
            case ERB_OP_LTOF:
                set_float(&registers[operand_a], (float)get_int64(&registers[operand_b]));
                break;
            case ERB_OP_ITOL:
                set_int64(&registers[operand_a], registers[operand_b]);
                break;
            case ERB_OP_LTOI:
                registers[operand_a] = saturate32(get_int64(&registers[operand_b]));
                break;
            case ERB_OP_DTOI:
                registers[operand_a] = double_to_int32(get_double(&registers[operand_b]));
                break;
            case ERB_OP_FTOD:
                set_double(&registers[operand_a], (double)get_float(&registers[operand_b]));
                break;
            case ERB_OP_DTOF:
                set_float(&registers[operand_a], (float)get_double(&registers[operand_b]));
                break;
            case ERB_OP_ITOD:
                set_double(&registers[operand_a], (double)registers[operand_b]);
                break;
            case ERB_OP_LTOD:
                set_double(&registers[operand_a], (double)get_int64(&registers[operand_b]));
                break;
            case ERB_OP_DTOL:
                set_int64(&registers[operand_a], double_to_int64(get_double(&registers[operand_b])));
                break;
            case ERB_OP_FTOL:
                set_int64(&registers[operand_a], double_to_int64((double)get_float(&registers[operand_b])));
                break;

            /* Comparisons */
            case ERB_OP_EQ:
                registers[operand_a] = registers[operand_b] == registers[operand_c];
                break;
            case ERB_OP_LT:
                registers[operand_a] = registers[operand_b] < registers[operand_c];
                break;
            case ERB_OP_LE:
                registers[operand_a] = registers[operand_b] <= registers[operand_c];
                break;
            case ERB_OP_FEQ:
                registers[operand_a] = get_float(&registers[operand_b]) == get_float(&registers[operand_c]);
                break;
            case ERB_OP_FLT:
                registers[operand_a] = get_float(&registers[operand_b]) < get_float(&registers[operand_c]);
                break;
            case ERB_OP_FLE:
                registers[operand_a] = get_float(&registers[operand_b]) <= get_float(&registers[operand_c]);
                break;
            case ERB_OP_LEQ:
                registers[operand_a] = get_int64(&registers[operand_b]) == get_int64(&registers[operand_c]);
                break;
            case ERB_OP_LLT:
                registers[operand_a] = get_int64(&registers[operand_b]) < get_int64(&registers[operand_c]);
                break;
            case ERB_OP_LLE:
                registers[operand_a] = get_int64(&registers[operand_b]) <= get_int64(&registers[operand_c]);
                break;
            case ERB_OP_DEQ:
                registers[operand_a] = get_double(&registers[operand_b]) == get_double(&registers[operand_c]);
                break;
            case ERB_OP_DLT:
                registers[operand_a] = get_double(&registers[operand_b]) < get_double(&registers[operand_c]);
                break;
            case ERB_OP_DLE:
                registers[operand_a] = get_double(&registers[operand_b]) <= get_double(&registers[operand_c]);
                break;
            case ERB_OP_SEQ:
                registers[operand_a] = strcmp(string_of(registers[operand_b]), string_of(registers[operand_c])) == 0;
                break;
            case ERB_OP_SCMP:
                registers[operand_a] = utf16_order(string_of(registers[operand_b]), string_of(registers[operand_c]));
                break;
            case ERB_OP_SHAS:
                registers[operand_a] = strstr(string_of(registers[operand_b]), string_of(registers[operand_c])) != NULL;
                break;
            case ERB_OP_SLEN:
            {
                const char* text = string_of(registers[operand_b]);
                registers[operand_a] = (int32_t)js_length(text, (uint32_t)strlen(text));
                break;
            }
            case ERB_OP_SSTART:
            {
                const char* search = string_of(registers[operand_c]);
                registers[operand_a] = strncmp(string_of(registers[operand_b]), search, strlen(search)) == 0;
                break;
            }
            case ERB_OP_SEND:
            {
                const char* text = string_of(registers[operand_b]);
                const char* search = string_of(registers[operand_c]);
                const size_t length = strlen(text);
                const size_t search_length = strlen(search);
                registers[operand_a] =
                    search_length <= length && memcmp(text + length - search_length, search, search_length) == 0;
                break;
            }
            case ERB_OP_SFIND:
            {
                const char* text = string_of(registers[operand_b]);
                const char* found = strstr(text, string_of(registers[operand_c]));
                registers[operand_a] = found ? (int32_t)js_length(text, (uint32_t)(found - text)) : -1;
                break;
            }
            case ERB_OP_SNUM:
                set_float(&registers[operand_a], erb_text_number(string_of(registers[operand_b]), operand_c));
                break;
            case ERB_OP_NOT:
                registers[operand_a] = !registers[operand_b];
                break;

            /* Control */
            case ERB_OP_JMP:
                next = (uint32_t)((int32_t)next + ERB_SBX(word));
                break;
            case ERB_OP_JT:
                if (registers[operand_a])
                {
                    next = (uint32_t)((int32_t)next + ERB_SBX(word));
                }
                break;
            case ERB_OP_JF:
                if (!registers[operand_a])
                {
                    next = (uint32_t)((int32_t)next + ERB_SBX(word));
                }
                break;
            case ERB_OP_JDIRTY:
                next = program_counter + 2u;
                if (dirty[program->dirty_words + operand_a] & code[program_counter + 1u])
                {
                    next = (uint32_t)((int32_t)next + ERB_SBX(word));
                }
                break;
            case ERB_OP_LOOPSET:
                registers[operand_a] = operand_bx;
                break;
            case ERB_OP_LOOP:
                if (--registers[operand_a] > 0)
                {
                    next = (uint32_t)((int32_t)next + ERB_SBX(word));
                }
                break;
            case ERB_OP_RET:
            {
                const uint8_t result_type = record[ERB_FUNCTION_RESULT_AT];
                const uint32_t cells = result_type ? erb_type_cells(result_type) : 0u;
                if (stack[base + FRAME_CALLER] == FRAME_NO_CALLER)
                {
#if ERB_DEBUG_HOOK
                    if (erb_debug_control.armed && erb_debug_control.step != ERB_DEBUG_STEP_NONE)
                    {
                        /* A step that runs off the app's code stops before it goes. */
                        erb_debug_control.event = ERB_DEBUG_AT_RETURN;
                        erb_debug_break();
                    }
#endif
                    if (cells && result)
                    {
                        memcpy(result, &registers[operand_a], cells * sizeof(int32_t));
                    }
                    return ERB_OK;
                }
                /* Back to the caller: the result goes to the CALL's A. */
                const uint16_t caller = (uint16_t)stack[base + FRAME_CALLER];
                const uint32_t return_program_counter = (uint32_t)stack[base + FRAME_RETURN_PC];
                const uint32_t caller_base = (uint32_t)stack[base + FRAME_CALLER_BASE];
                int32_t* callee_registers = registers;
                record = erb_function(program, caller);
                code = program->code + erb_u32(record + ERB_FUNCTION_CODE_AT);
                base = caller_base;
                registers = stack + base + ERB_FRAME_CELLS;
                if (cells)
                {
                    memcpy(&registers[ERB_A(code[return_program_counter - 1u])],
                           &callee_registers[operand_a],
                           cells * sizeof(int32_t));
                }
                g_erb_vm.function = caller;
                g_erb_vm.frame_base = base;
                next = return_program_counter;
                break;
            }

            /* Calls */
            case ERB_OP_CALL:
            {
                const uint8_t* callee = erb_function(program, operand_bx);
                const uint32_t callee_base = base + ERB_FRAME_CELLS + record[ERB_FUNCTION_REGISTERS_AT];
                int32_t* callee_registers = stack + callee_base + ERB_FRAME_CELLS;
                stack[callee_base + FRAME_CALLER] = g_erb_vm.function;
                stack[callee_base + FRAME_RETURN_PC] = (int32_t)next;
                stack[callee_base + FRAME_CALLER_BASE] = (int32_t)base;
                memset(callee_registers, 0, callee[ERB_FUNCTION_REGISTERS_AT] * sizeof(int32_t));
                memcpy(callee_registers, &registers[operand_a], callee[ERB_FUNCTION_PARAMS_AT] * sizeof(int32_t));
                record = callee;
                code = program->code + erb_u32(record + ERB_FUNCTION_CODE_AT);
                base = callee_base;
                registers = callee_registers;
                g_erb_vm.function = operand_bx;
                g_erb_vm.frame_base = base;
                next = 0;
                break;
            }
            case ERB_OP_LOADFN:
                registers[operand_a] = operand_bx;
                next = program_counter + 2u;
                break;
            case ERB_OP_CALLI:
            {
                /* The reference holds a place in the set the verifier checked this call against. */
                const uint32_t set = ERB_LOW16(code[program_counter + 1u]);
                const uint32_t member = (uint32_t)registers[operand_b];
                if (member >= erb_callback_count(program, set))
                {
                    return fault(ERB_ERROR_NO_FUNCTION, "the app called a function that isn't set", NULL);
                }
                const uint16_t target = erb_callback_function(program, set, member);
                const uint8_t* callee = erb_function(program, target);
                const uint32_t callee_base = base + ERB_FRAME_CELLS + record[ERB_FUNCTION_REGISTERS_AT];
                int32_t* callee_registers = stack + callee_base + ERB_FRAME_CELLS;
                stack[callee_base + FRAME_CALLER] = g_erb_vm.function;
                stack[callee_base + FRAME_RETURN_PC] = (int32_t)(program_counter + 2u);
                stack[callee_base + FRAME_CALLER_BASE] = (int32_t)base;
                memset(callee_registers, 0, callee[ERB_FUNCTION_REGISTERS_AT] * sizeof(int32_t));
                memcpy(callee_registers, &registers[operand_a], callee[ERB_FUNCTION_PARAMS_AT] * sizeof(int32_t));
                record = callee;
                code = program->code + erb_u32(record + ERB_FUNCTION_CODE_AT);
                base = callee_base;
                registers = callee_registers;
                g_erb_vm.function = target;
                g_erb_vm.frame_base = base;
                next = 0;
                break;
            }
            case ERB_OP_CALLN:
            case ERB_OP_CALLNS:
            {
                const uint8_t* import = program->imports + operand_bx * ERB_IMPORT_SIZE;
                if (program->natives[operand_bx] == ERB_NONE)
                {
                    return fault(ERB_ERROR_IMPORT,
                                 "the app called an optional native module the firmware doesn't have",
                                 erb_string(program, erb_u16(import + ERB_IMPORT_NAME_AT)));
                }
                const ErbNative* native = &g_erb.config.natives[program->natives[operand_bx]];
                /* The verifier read the signature, so it reads. */
                ErbNativeCodes codes;
                erb_native_codes(erb_string(program, erb_u16(import + ERB_IMPORT_SIGNATURE_AT)), &codes);

                /* The registers into C cells: an int64 may start after a gap, and a string goes by a cell. */
                const uint32_t held = erb_native_texts_held();
                int32_t cells[ERB_NATIVE_MAX_CELLS];
                uint32_t cell = 0;
                uint32_t register_index = operand_a;
                for (const char* parameter = codes.params; *parameter; parameter++)
                {
                    register_index = erb_native_register(*parameter, register_index);
                    if (*parameter == 's')
                    {
                        cells[cell++] = erb_native_text(string_of(registers[register_index++]));
                        continue;
                    }
                    for (uint32_t part = 0; part < erb_native_cells(*parameter); part++)
                    {
                        cells[cell++] = registers[register_index++];
                    }
                }
                int32_t value[ERB_NATIVE_MAX_CELLS] = {0};
                const bool succeeded = native->callback(cells, value, g_erb.config.context);
                if (!succeeded)
                {
                    erb_native_texts_release(held);
                    return fault(ERB_ERROR_NATIVE,
                                 "a native import reported failure",
                                 erb_string(program, erb_u16(import + ERB_IMPORT_NAME_AT)));
                }

                /* The results go in the registers after the arguments, a record's fields one by one. A string is
                 * copied into a buffer of the call's own, as other strings are kept: CALLNS names the first. */
                uint32_t buffer = ERB_OP(word) == ERB_OP_CALLNS ? ERB_LOW16(code[program_counter + 1u]) : 0u;
                cell = 0;
                for (const char* returned_code = codes.results; *returned_code; returned_code++)
                {
                    register_index = erb_native_register(*returned_code, register_index);
                    int32_t* returned = &registers[register_index];
                    switch (*returned_code)
                    {
                        case 'b':
                            returned[0] = value[cell] != 0;
                            break;
                        case 'l':
                            returned[0] = value[cell];
                            returned[1] = value[cell + 1u];
                            break;
                        case 's':
                        {
                            const uint8_t* slot = erb_slot(program, buffer++);
                            store_string(slot,
                                         (char*)slot_data(slot),
                                         erb_u16(slot + ERB_SLOT_CAP_AT),
                                         erb_native_string(value[cell]),
                                         ERB_NONE,
                                         0u);
                            returned[0] = (int32_t)(ERB_STRING_ARENA | erb_u32(slot + ERB_SLOT_OFFSET_AT));
                            break;
                        }
                        default:
                            returned[0] = value[cell];
                            break;
                    }
                    register_index += erb_native_cells(*returned_code);
                    cell += erb_native_cells(*returned_code);
                }
                erb_native_texts_release(held);
                if (ERB_OP(word) == ERB_OP_CALLNS)
                {
                    next = program_counter + 2u;
                }
                break;
            }

            /* Text */
            case ERB_OP_FMTK:
                format_append(erb_string(program, operand_bx));
                break;
            case ERB_OP_FMTS:
                format_append(string_of(registers[operand_a]));
                break;
            case ERB_OP_FMTI:
            case ERB_OP_FMTL:
            {
                char text[NUMBER_TEXT_SIZE];
                format_append(integer_text(text,
                                           sizeof(text),
                                           ERB_OP(word) == ERB_OP_FMTI ? (int64_t)registers[operand_a]
                                                                       : get_int64(&registers[operand_a])));
                break;
            }
            case ERB_OP_FMTF:
            {
                char text[NUMBER_TEXT_SIZE];
                format_append(float_text(text, sizeof(text), get_float(&registers[operand_a])));
                break;
            }
            case ERB_OP_FMTB:
                format_append(registers[operand_a] ? "true" : "false");
                break;
            case ERB_OP_FMTE:
            {
                const uint32_t count = erb_enum_count(program, operand_bx);
                format_append(erb_string(
                    program,
                    erb_enum_string(program,
                                    operand_bx,
                                    (uint32_t)registers[operand_a] < count ? (uint32_t)registers[operand_a] : 0u)));
                break;
            }
            case ERB_OP_FMTFX:
            {
                char text[FIXED_TEXT_SIZE];
                format_append(fixed_text(text, sizeof(text), get_float(&registers[operand_a]), operand_b));
                break;
            }
            case ERB_OP_FMTPAD:
            {
                const uint32_t bytes = s_format_length - s_piece;
                const uint32_t length = js_length(s_format + s_piece, bytes);
                if (length < operand_a)
                {
                    uint32_t shift = operand_a - length;
                    if (s_format_length + shift > ER_TEXT_MAX)
                    {
                        shift = ER_TEXT_MAX - s_format_length;
                        s_format_cut = true;
                    }
                    memmove(s_format + s_piece + shift, s_format + s_piece, bytes);
                    memset(s_format + s_piece, operand_b, shift);
                    s_format_length += shift;
                    s_format[s_format_length] = '\0';
                }
                break;
            }
            case ERB_OP_FMTUPPER:
                upper_case(s_format + s_piece, s_format_length - s_piece);
                break;
            case ERB_OP_FMTLOWER:
                lower_case(s_format + s_piece, s_format_length - s_piece);
                break;
            case ERB_OP_FMTTRIM:
                s_format_length = s_piece + trim_text(s_format + s_piece, s_format_length - s_piece, operand_a);
                s_format[s_format_length] = '\0';
                break;
            case ERB_OP_FMTSLICE:
                s_format_length =
                    s_piece
                    + slice_text(
                        s_format + s_piece, s_format_length - s_piece, registers[operand_a], registers[operand_b]);
                s_format[s_format_length] = '\0';
                break;
            case ERB_OP_FMTSET:
            case ERB_OP_FMTTEXT:
            case ERB_OP_FMTLOG:
            {
                if (ERB_OP(word) == ERB_OP_FMTLOG)
                {
                    /* A line past the buffer is cut, and nothing reports it. */
                    erb_rt_log(s_format);
                    s_format_cut = false;
                }
                else if (ERB_OP(word) == ERB_OP_FMTSET)
                {
                    const uint8_t* slot = erb_slot(program, operand_bx);
                    store_string(slot, (char*)slot_data(slot), erb_u16(slot + ERB_SLOT_CAP_AT), s_format, ERB_NONE, 0u);
                }
                else
                {
                    /* The node's own buffer, which the engine reads in place. */
                    const uint8_t* slot = erb_slot(program, operand_bx);
                    char* text = (char*)slot_data(slot);
                    s_format_cut |= !copy_capped(text, erb_u16(slot + ERB_SLOT_CAP_AT), s_format);
                    props->text = text;
                }
                if (s_format_cut)
                {
                    report("text cut short at its cap");
                }
                s_format_length = 0;
                s_piece = 0;
                s_format[0] = '\0';
                s_format_cut = false;
                break;
            }

            /* Props */
            case ERB_OP_PROPS:
                erb_rt_props(operand_bx);
                break;
            case ERB_OP_PSETI:
                erb_rt_pset_int(operand_bx, registers[operand_a]);
                break;
            case ERB_OP_PSETF:
                erb_rt_pset_float(operand_bx, get_float(&registers[operand_a]));
                break;
            case ERB_OP_PSETB:
                erb_rt_pset_int(operand_bx, registers[operand_a] != 0);
                break;
            case ERB_OP_PSETS:
                if (!erb_rt_pset_string(operand_bx, string_of(registers[operand_a])))
                {
                    report("prop text cut short, or an image that isn't registered");
                }
                break;
            case ERB_OP_PSETE:
            {
                const uint32_t extension = code[program_counter + 1u];
                const uint32_t count = erb_enum_count(program, ERB_HIGH16(extension));
                const uint32_t value = (uint32_t)registers[operand_a] < count ? (uint32_t)registers[operand_a] : 0u;
                erb_rt_pset_int(operand_bx, (int32_t)program->const32[ERB_LOW16(extension) + value]);
                next = program_counter + 2u;
                break;
            }
            case ERB_OP_SPANTEXT:
                props->spans[operand_a].text = erb_string(program, operand_bx);
                break;
            case ERB_OP_SPANS:
                props->span_count = operand_a;
                break;
            case ERB_OP_COMMIT:
            {
                ERNode* node = erb_rt_node(&registers[operand_a]);
                if (!node)
                {
                    status = stale();
                    break;
                }
                if (er_node_set_props(node, props))
                {
                    TRACE_NODE(node, ERB_DEBUG_TRACE_PROPS);
                }
                break;
            }

            /* Nodes */
            case ERB_OP_BUILD:
            {
                const uint32_t extension = code[program_counter + 1u];
                const uint8_t index = ERB_EXTENSION_OPERAND(extension);
                ERNode* parent = erb_rt_node(&registers[operand_b]);
                ERNode* before = operand_c == operand_b ? NULL : erb_rt_node(&registers[operand_c]);
                next = program_counter + 2u;
                if (!parent || (operand_c != operand_b && !before))
                {
                    erb_rt_set_node(&registers[operand_a], NULL);
                    status = stale();
                    break;
                }
                if (counting)
                {
                    const uint32_t nodes =
                        erb_u16(erb_template(program, ERB_LOW16(extension)) + ERB_TEMPLATE_NODE_COUNT_AT);
                    if (budget_left < nodes)
                    {
                        return fault(ERB_ERROR_BUDGET, "instruction budget exceeded", NULL);
                    }
                    budget_left -= nodes;
                }
                ERNode* built = NULL;
                status = erb_rt_build(
                    ERB_LOW16(extension), parent, before, index == ERB_NO_REGISTER ? 0 : registers[index], &built);
                erb_rt_set_node(&registers[operand_a], built);
                if (built)
                {
                    TRACE_NODE(built, ERB_DEBUG_TRACE_BUILT);
                }
                break;
            }
            case ERB_OP_DESTROY:
            {
                ERNode* node = erb_rt_node(&registers[operand_a]);
                if (node)
                {
                    TRACE_NODE(node, ERB_DEBUG_TRACE_REMOVED);
                    erb_rt_destroy(node);
                }
                else
                {
                    status = stale();
                }
                break;
            }
            case ERB_OP_SCROLL:
            case ERB_OP_SCROLLE:
            case ERB_OP_FOCUS:
            case ERB_OP_INPUT:
            case ERB_OP_VCOMMIT:
            case ERB_OP_VCOMMITP:
            case ERB_OP_VDIRTY:
            {
                ERNode* node = erb_rt_node(&registers[operand_a]);
                if (!node)
                {
                    status = stale();
                    break;
                }
                if (ERB_OP(word) == ERB_OP_SCROLL || ERB_OP(word) == ERB_OP_SCROLLE)
                {
                    er_scroll_view_scroll_to(node,
                                             get_float(&registers[operand_b]),
                                             get_float(&registers[operand_c]),
                                             ERB_OP(word) == ERB_OP_SCROLLE);
                }
                else if (ERB_OP(word) == ERB_OP_FOCUS)
                {
                    /* Only a call that moved the focus gave it: not one refused, nor one to the node that had it. */
                    const ERNode* focused_before = er_focus_get();
                    er_focus_set(node);
                    if (focused_before != node && er_focus_get() == node)
                    {
                        erb_rt_focus_given(node);
                    }
                }
                else if (ERB_OP(word) == ERB_OP_INPUT)
                {
                    const uint8_t* slot = erb_slot(program, operand_bx);
                    const char* text = er_text_input_get_text(node);
                    store_string(
                        slot, (char*)slot_data(slot), erb_u16(slot + ERB_SLOT_CAP_AT), text ? text : "", ERB_NONE, 0u);
                }
                else if (ERB_OP(word) == ERB_OP_VCOMMIT || ERB_OP(word) == ERB_OP_VCOMMITP)
                {
                    erb_rt_commit_tape(node, operand_bx, tape, ERB_OP(word) == ERB_OP_VCOMMITP);
                    TRACE_NODE(node, ERB_DEBUG_TRACE_DRAWN);
                }
                else
                {
                    er_node_set_vector_dirty_rect(node,
                                                  registers[operand_b],
                                                  registers[operand_b + 1],
                                                  registers[operand_b + 2],
                                                  registers[operand_b + 3]);
                }
                break;
            }
            case ERB_OP_SCROLLAT:
            {
                /* A node that doesn't scroll reads as zeros. */
                ERScrollOffset offset = {0};
                ERNode* node = erb_rt_node(&registers[operand_a]);
                if (!node)
                {
                    status = stale();
                }
                else
                {
                    er_scroll_view_get_offset(node, &offset);
                }
                set_float(&registers[operand_b], offset.x);
                set_float(&registers[operand_b + 1], offset.y);
                set_float(&registers[operand_b + 2], offset.max_x);
                set_float(&registers[operand_b + 3], offset.max_y);
                break;
            }
            case ERB_OP_BLUR:
                if (operand_a != 0u)
                {
                    er_focus_set(NULL);
                }
                else
                {
                    er_text_input_blur();
                }
                break;

            /* Timers */
            case ERB_OP_TSTART:
                registers[operand_a] =
                    erb_rt_timer_start((uint16_t)code[program_counter + 1u], registers[operand_b], operand_c != 0u);
                if (registers[operand_a] < 0)
                {
                    report("timer table full; the timer didn't start (raise ER_AOT_MAX_TIMERS)");
                }
                next = program_counter + 2u;
                break;
            case ERB_OP_TCLEAR:
                erb_rt_timer_clear(registers[operand_a]);
                break;
            case ERB_OP_TSTOP:
                erb_rt_timer_stop((uint16_t)operand_bx);
                break;

            /* Animation */
            case ERB_OP_ASTART:
            {
                const uint32_t extension = code[program_counter + 1u];
                const uint8_t to_first = ERB_EXTENSION_OPERAND(extension);
                registers[operand_a] = (int32_t)erb_rt_anim_start(
                    operand_bx, ERB_LOW16(extension), to_first == ERB_NO_REGISTER ? NULL : &registers[to_first]);
                if (g_erb.faulted)
                {
                    return g_erb.error.status;
                }
                if (registers[operand_a] == 0)
                {
                    report("too many running animations; one didn't start (raise the anims region)");
                }
                next = program_counter + 2u;
                break;
            }
            case ERB_OP_ASTOP:
                erb_rt_anim_stop((uint32_t)registers[operand_a]);
                break;
            case ERB_OP_AVSET:
            case ERB_OP_AVGET:
            {
                uint32_t handle;
                memcpy(&handle, slot_data(erb_slot(program, operand_bx)), sizeof(handle));
                if (ERB_OP(word) == ERB_OP_AVSET)
                {
                    er_animation_value_set((ERAnimationValueHandle)handle, get_float(&registers[operand_a]));
                }
                else
                {
                    set_float(&registers[operand_a], er_animation_value_get((ERAnimationValueHandle)handle));
                }
                break;
            }

            /* Vectors */
            case ERB_OP_VTAPE:
            {
                const uint8_t* record_tape = erb_tape(program, operand_bx);
                memcpy(tape,
                       program->tapes + erb_u32(record_tape + ERB_TAPE_FLOATS_AT),
                       erb_u16(record_tape + ERB_TAPE_FLOAT_COUNT_AT) * sizeof(float));
                erb_rt_load_paints(operand_bx);
                break;
            }
            case ERB_OP_VSET:
                tape[operand_bx] = get_float(&registers[operand_a]);
                break;
            case ERB_OP_VPAINT:
                erb_rt_set_paint(operand_b, operand_c, &registers[operand_a]);
                break;
            case ERB_OP_VGRAD:
                erb_rt_set_gradient(operand_b, operand_c, &registers[operand_a]);
                break;

            /* Event data and clocks */
            case ERB_OP_EVT:
            {
                const ErbEvent* event = &g_erb.event;
                switch (operand_b)
                {
                    case ERB_EVENT_FIELD_X:
                    case ERB_EVENT_FIELD_LAYOUT_X:
                        registers[operand_a] = event->x;
                        break;
                    case ERB_EVENT_FIELD_Y:
                    case ERB_EVENT_FIELD_LAYOUT_Y:
                        registers[operand_a] = event->y;
                        break;
                    case ERB_EVENT_FIELD_DX:
                    case ERB_EVENT_FIELD_LAYOUT_WIDTH:
                        registers[operand_a] = event->delta_x;
                        break;
                    case ERB_EVENT_FIELD_DY:
                    case ERB_EVENT_FIELD_LAYOUT_HEIGHT:
                        registers[operand_a] = event->delta_y;
                        break;
                    case ERB_EVENT_FIELD_VX:
                    case ERB_EVENT_FIELD_SCROLL_X:
                        set_float(&registers[operand_a], event->motion_x);
                        break;
                    case ERB_EVENT_FIELD_VY:
                    case ERB_EVENT_FIELD_SCROLL_Y:
                        set_float(&registers[operand_a], event->motion_y);
                        break;
                    case ERB_EVENT_FIELD_VALUE:
                        set_float(&registers[operand_a], event->value);
                        break;
                    case ERB_EVENT_FIELD_VALUE_START:
                        set_float(&registers[operand_a], event->value_start);
                        break;
                    case ERB_EVENT_FIELD_TOUCHES:
                        registers[operand_a] = event->touches;
                        break;
                    case ERB_EVENT_FIELD_LOCATION_X:
                        registers[operand_a] = (int32_t)event->value;
                        break;
                    case ERB_EVENT_FIELD_LOCATION_Y:
                        registers[operand_a] = (int32_t)event->value_start;
                        break;
                    default:
                        registers[operand_a] = event->finished;
                        break;
                }
                break;
            }
            case ERB_OP_NOW:
                set_int64(&registers[operand_a], (int64_t)er_now_ms64());
                break;
            case ERB_OP_DATENOW:
                set_int64(&registers[operand_a],
                          g_erb.wall_clock_base + (int64_t)(er_now_ms64() - g_erb.wall_clock_set_ms));
                break;
            case ERB_OP_RANDOM:
                set_float(&registers[operand_a], next_random());
                break;
            case ERB_OP_DATEPART:
                registers[operand_a] =
                    er_date_part(get_int64(&registers[operand_b]), g_erb.time_zone_minutes, (ERDatePart)operand_c);
                break;

            /* Faults and effects */
            case ERB_OP_TRAP:
                return fault(ERB_ERROR_TRAP,
                             "the app stopped itself",
                             operand_bx == ERB_NONE ? NULL : erb_string(program, operand_bx));
            case ERB_OP_EFFECT:
                status = erb_rt_queue_effect(operand_bx);
                break;

            default:
                return fault(ERB_ERROR_BYTECODE, "unverified opcode", NULL);
        }
        if (status != ERB_OK)
        {
            return status;
        }
        program_counter = next;
    }
}
