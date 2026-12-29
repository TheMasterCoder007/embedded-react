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
 * The Flow B VM and runtime, on the engine with a null backend: saturating arithmetic, loops,
 * calls, text, lists, props, templates, events, timers, effects, animations, inputs, reloads and faults.
 */

#include "er_date.h"
#include "er_error_screen.h"
#include "er_node_internal.h"
#include "erb_debug.h"
#include "erb_internal.h"
#include "erb_package.h"
#include "er_host.h"

#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

/* The engine's vector store, from rendering/vector.h. */
const float* er_vector_slot_ops(int slot, int* op_count);
const ERVectorPaint* er_vector_slot_paints(int slot, int* paint_count);
const ERVectorGradient* er_vector_slot_grads(int slot, int* gradient_count);

/*----------------------------------------------------------------------------------------------------------------------
 - Harness
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_failed = 0;
static int s_checked = 0;

static uint32_t s_package[TEST_PACKAGE_WORDS];
static uint32_t s_arena[TEST_ARENA_WORDS];
static TPkg s_package_spec;
static ErbConfig s_config;
static ErbError s_error;
static ErbStatus s_status;
static char s_log[512];
static bool s_native_fails;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        s_checked++;                                                                                                   \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL line %d: %s\n", __LINE__, (message));                                                         \
            s_failed = 1;                                                                                              \
        }                                                                                                              \
    } while (0)

/** @brief Set for sensors_read to record the app's place, as a fault handler would from inside it. */
static ERFaultRecord* s_fault_inside;

static bool sensors_read(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    if (s_fault_inside)
    {
        erb_fault_record_app(s_fault_inside);
    }
    *result = arguments[0] + 1;
    return !s_native_fails;
}

static bool sensors_scale(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    const float value = (float)arguments[0] / 2.0f;
    memcpy(result, &value, sizeof(value));
    return true;
}

/** @brief What erb_native_post() said when sensors.post posted from inside its call. */
static bool s_posted_inside;

/** @brief The firmware's events, by their index in s_natives. */
#define NATIVE_READING 2
#define NATIVE_IDLE 3

static bool sensors_post(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)result;
    (void)context;
    const int32_t values[2] = {1, 1};
    s_posted_inside = erb_native_post(NATIVE_READING, values);
    return true;
}

static bool text_length(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = (int32_t)strlen(erb_native_string(arguments[0]));
    return true;
}

static bool text_greet(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    static char greeting[64];
    snprintf(greeting, sizeof(greeting), "hi %s", erb_native_string(arguments[0]));
    *result = erb_native_text(greeting);
    return true;
}

static bool text_long(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;
    *result = erb_native_text("longer than fifteen bytes");
    return true;
}

static bool clock_shift(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    erb_native_set_int64(result, erb_native_int64(arguments + 1) + (int64_t)arguments[0] * 1000);
    return true;
}

/** @brief The point, step to the right and twice the step down: {x:i,y:i}:{x:i,y:i}i. */
static bool geo_move(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    result[0] = arguments[0] + arguments[2];
    result[1] = arguments[1] + 2 * arguments[2];
    return true;
}

/** @brief {name:s,at:l,ok:b}: "fix", 6000000000 and a true that isn't 1. */
static bool geo_fix(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;
    result[0] = erb_native_text("fix");
    erb_native_set_int64(result + 1, 6000000000LL);
    result[3] = 7;
    return true;
}

/** @brief The text and clock natives, by their index in s_natives. */
#define NATIVE_TEXT_NAMED 9
#define NATIVE_GEO_FOUND 12

static const ErbNative s_natives[] = {{"sensors.read", 1, "i:i", sensors_read},
                                      {"sensors.scale", 1, "f:i", sensors_scale},
                                      {"sensors.reading", 1, "v:ib", NULL},
                                      {"sensors.idle", 1, "v:", NULL},
                                      {"sensors.post", 1, "v:", sensors_post},
                                      {"text.length", 1, "i:s", text_length},
                                      {"text.greet", 1, "s:s", text_greet},
                                      {"text.long", 1, "s:", text_long},
                                      {"clock.shift", 1, "l:il", clock_shift},
                                      [NATIVE_TEXT_NAMED] = {"text.named", 1, "v:sl", NULL},
                                      {"geo.move", 1, "{x:i,y:i}:{x:i,y:i}i", geo_move},
                                      {"geo.fix", 1, "{name:s,at:l,ok:b}:", geo_fix},
                                      [NATIVE_GEO_FOUND] = {"geo.found", 1, "v:{name:s,at:l}i", NULL}};

static void log_line(const char* line, void* context)
{
    (void)context;
    strncat(s_log, line, sizeof(s_log) - strlen(s_log) - 2u);
    strcat(s_log, "\n");
}

static TPkg* base(void)
{
    erb_unload();
    tpkg_base(&s_package_spec);
    memset(&s_config, 0, sizeof(s_config));
    s_config.arena = s_arena;
    s_config.arena_bytes = sizeof(s_arena);
    s_config.screen_width = TPKG_SCREEN;
    s_config.screen_height = TPKG_SCREEN;
    s_config.natives = s_natives;
    s_config.native_count = sizeof(s_natives) / sizeof(s_natives[0]);
    s_config.log = log_line;
    s_log[0] = '\0';
    s_native_fails = false;
    return &s_package_spec;
}

static bool load(void)
{
    const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    const bool ok = erb_load(s_package, length, &s_config, &s_error);
    if (!ok && s_error.status != ERB_ERROR_UPDATE_LOOP)
    {
        printf("  (load: %s, %s)\n", erb_status_name(s_error.status), s_error.detail ? s_error.detail : "");
    }
    return ok;
}

static uint8_t* slot(uint16_t index)
{
    return (uint8_t*)s_arena + s_package_spec.slots[index].offset;
}

static int32_t slot_int(uint16_t index)
{
    int32_t value;
    memcpy(&value, slot(index), sizeof(value));
    return value;
}

static ERNode* slot_node(uint16_t index, uint32_t element)
{
    int32_t cells[2];
    memcpy(cells, slot(index) + element * 8u, sizeof(cells));
    return erb_rt_node(cells);
}

static uint16_t
helper(const uint8_t* types, uint8_t registers, uint8_t params, uint8_t result, const uint32_t* code, uint32_t words)
{
    return tpkg_function(&s_package_spec, ERB_FUNCTION_KIND_HELPER, params, result, types, registers, code, words);
}

/** @brief Runs a function directly, as the runtime would (the VM marked as running). */
static int32_t call(uint16_t function, int32_t first, int32_t second)
{
    int32_t arguments[2] = {first, second};
    int32_t result = 0;
    g_erb.in_vm = true;
    s_status = erb_vm_run(function, arguments, &result);
    g_erb.in_vm = false;
    return result;
}

static int64_t call64(uint16_t function, int64_t first, int64_t second)
{
    int32_t arguments[4] = {(int32_t)(uint32_t)first,
                            (int32_t)((uint64_t)first >> 32),
                            (int32_t)(uint32_t)second,
                            (int32_t)((uint64_t)second >> 32)};
    int32_t result[2] = {0, 0};
    g_erb.in_vm = true;
    s_status = erb_vm_run(function, arguments, result);
    g_erb.in_vm = false;
    return (int64_t)((uint64_t)(uint32_t)result[0] | ((uint64_t)(uint32_t)result[1] << 32));
}

static int32_t bits(float value)
{
    int32_t cell;
    memcpy(&cell, &value, sizeof(cell));
    return cell;
}

static float as_float(int32_t cell)
{
    float value;
    memcpy(&value, &cell, sizeof(value));
    return value;
}

static uint32_t add_const(float value)
{
    memcpy(&s_package_spec.const32[s_package_spec.const32_count], &value, sizeof(value));
    return s_package_spec.const32_count++;
}

static uint16_t add_string(const char* text)
{
    s_package_spec.strings[s_package_spec.string_count] = text;
    return (uint16_t)s_package_spec.string_count++;
}

/** @brief Fires a node's event handler the way the engine would. */
static void fire(ERNode* node, EREventType event)
{
    EREventData data;
    memset(&data, 0, sizeof(data));
    data.x = 12;
    node->events[event].callback(node, &data, node->events[event].user_data);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Arithmetic
 ---------------------------------------------------------------------------------------------------------------------*/

static uint16_t binop(uint8_t opcode, uint8_t type)
{
    const uint8_t types[] = {type, type};
    const uint32_t code[] = {ERB_ABC(opcode, 0, 0, 1), OP_ABC(RET, 0, 0, 0)};
    return helper(types, 2, 2, type, code, 2);
}

/** @brief The boot function reads the real panel, whatever size the package names, and the root fills it. */
static void test_screen(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint32_t boot[] = {
        OP_ABX(SCREEN, 0, 1),
        OP_ABX(SET32, 0, SLOT_COUNT),
        OP_ABC(RET, 0, 0, 0),
    };
    tpkg_set_code(&s_package_spec, FUNCTION_BOOT, types, 1, boot, 3);
    static const uint32_t any_size[] = {ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_END};
    s_package_spec.check_words = any_size;
    s_package_spec.check_word_count = 2u;
    s_package_spec.panel_checks[0] = 0u;
    s_config.screen_width = 321;
    s_config.screen_height = 123;
    CHECK(load(), "a package loads on a size it never names");
    CHECK(slot_int(SLOT_COUNT) == 123, "SCREEN reads the panel's height");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    CHECK(root && root->layout.width == 321 && root->layout.height == 123, "the root fills the panel");
    erb_unload();
    s_config.screen_width = TPKG_SCREEN;
    s_config.screen_height = TPKG_SCREEN;
}

/** @brief A size left at 0 is the engine's display size, turned by its rotation. */
static void test_screen_from_display(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint32_t boot[] = {
        OP_ABX(SCREEN, 0, 1),
        OP_ABX(SET32, 0, SLOT_COUNT),
        OP_ABC(RET, 0, 0, 0),
    };
    tpkg_set_code(&s_package_spec, FUNCTION_BOOT, types, 1, boot, 3);
    static const uint32_t any_size[] = {ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_END};
    s_package_spec.check_words = any_size;
    s_package_spec.check_word_count = 2u;
    s_package_spec.panel_checks[0] = 0u;
    s_config.screen_width = 0;
    s_config.screen_height = 0;
    CHECK(er_set_display_rotation(ER_ROTATION_90, 123, 321), "a 123x321 panel mounted at 90");
    CHECK(load(), "a package loads with the size left unset");
    CHECK(slot_int(SLOT_COUNT) == 123, "SCREEN reads the turned height");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    CHECK(root && root->layout.width == 321 && root->layout.height == 123, "the root fills the turned panel");
    erb_unload();
    er_set_display_rotation(ER_ROTATION_0, TPKG_SCREEN, TPKG_SCREEN);
    s_config.screen_width = TPKG_SCREEN;
    s_config.screen_height = TPKG_SCREEN;
}

/** @brief A resize function that reads the width into SLOT_COUNT, where the boot function reads the height. */
static void resizable(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint32_t boot[] = {
        OP_ABX(SCREEN, 0, 1),
        OP_ABX(SET32, 0, SLOT_COUNT),
        OP_ABC(RET, 0, 0, 0),
    };
    tpkg_set_code(&s_package_spec, FUNCTION_BOOT, types, 1, boot, 3);
    const uint32_t resize[] = {
        OP_ABX(SCREEN, 0, 0),
        OP_ABX(SET32, 0, SLOT_COUNT),
        OP_ABC(RET, 0, 0, 0),
    };
    tpkg_function(&s_package_spec, ERB_FUNCTION_KIND_RESIZE, 0, 0, types, 1, resize, 3);
    s_config.screen_width = 321;
    s_config.screen_height = 123;
}

/** @brief A new size the running layout takes: SCREEN, the root and the resize function follow, with no reboot. */
static void test_screen_resize(void)
{
    static const uint32_t any_size[] = {ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_END};
    resizable();
    s_package_spec.check_words = any_size;
    s_package_spec.check_word_count = 2u;
    s_package_spec.panel_checks[0] = 0u;
    CHECK(!erb_set_screen_size(123, 321), "no app to resize before a load");
    CHECK(load(), "a resizable package loads");
    CHECK(slot_int(SLOT_COUNT) == 123, "boot read the height");
    CHECK(erb_set_screen_size(321, 123), "the size it has");
    CHECK(slot_int(SLOT_COUNT) == 123, "the same size runs nothing");
    CHECK(erb_set_screen_size(200, 300), "a new size");
    CHECK(slot_int(SLOT_COUNT) == 200, "the resize function ran, and boot didn't");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    CHECK(root && root->layout.width == 200 && root->layout.height == 300, "the root fills the new size");
    CHECK(erb_running(), "the app still runs");
    CHECK(!erb_set_screen_size(40000, 300), "a size past a panel's range");

    CHECK(er_set_display_rotation(ER_ROTATION_90, 150, 250), "a 150x250 panel mounted at 90");
    CHECK(erb_set_screen_size(0, 0), "a size left at 0");
    CHECK(slot_int(SLOT_COUNT) == 250, "the display's turned width");
    er_set_display_rotation(ER_ROTATION_0, TPKG_SCREEN, TPKG_SCREEN);
    erb_unload();

    /* A package with nothing worked out from the size has no resize function. */
    base();
    s_package_spec.check_words = any_size;
    s_package_spec.check_word_count = 2u;
    s_package_spec.panel_checks[0] = 0u;
    CHECK(load(), "a package with no resize function loads");
    CHECK(erb_set_screen_size(200, 300), "it takes a new size");
    root = slot_node(SLOT_ROOT, 0);
    CHECK(root && root->layout.width == 200 && root->layout.height == 300, "its root fills the new size");
    erb_unload();
}

/** @brief A size the running layout doesn't take leaves the app as it was. */
static void test_screen_resize_refused(void)
{
    /* The base package's check takes its own size only. */
    resizable();
    s_config.screen_width = TPKG_SCREEN;
    s_config.screen_height = TPKG_SCREEN;
    CHECK(load(), "a package for one size loads");
    CHECK(!erb_set_screen_size(TPKG_SCREEN + 1, TPKG_SCREEN), "a size its layout doesn't take");
    CHECK(slot_int(SLOT_COUNT) == TPKG_SCREEN, "the resize function didn't run");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    CHECK(root && root->layout.width == TPKG_SCREEN, "the root kept its size");
    CHECK(erb_running(), "the app still runs");
    erb_unload();
}

static void test_int_arithmetic(void)
{
    base();
    const uint16_t add_function = binop(ERB_OP_ADD, ERB_TYPE_INT);
    const uint16_t subtract_function = binop(ERB_OP_SUB, ERB_TYPE_INT);
    const uint16_t multiply_function = binop(ERB_OP_MUL, ERB_TYPE_INT);
    const uint16_t divide_function = binop(ERB_OP_DIV, ERB_TYPE_INT);
    const uint16_t floordiv = binop(ERB_OP_FLOORDIV, ERB_TYPE_INT);
    const uint16_t ceildiv = binop(ERB_OP_CEILDIV, ERB_TYPE_INT);
    const uint16_t rounddiv = binop(ERB_OP_ROUNDDIV, ERB_TYPE_INT);
    const uint16_t modulo_function = binop(ERB_OP_MOD, ERB_TYPE_INT);
    const uint16_t negate_function = binop(ERB_OP_NEG, ERB_TYPE_INT);
    const uint16_t absolute_function = binop(ERB_OP_ABS, ERB_TYPE_INT);
    CHECK(load(), "loads");

    CHECK(call(add_function, INT_MAX, 1) == INT_MAX, "+ saturates up");
    CHECK(call(subtract_function, INT_MIN, 1) == INT_MIN, "- saturates down");
    CHECK(call(multiply_function, 1 << 20, 1 << 20) == INT_MAX, "* saturates");
    CHECK(call(multiply_function, -(1 << 20), 1 << 20) == INT_MIN, "* saturates by sign");
    CHECK(call(divide_function, 7, -2) == -3, "/ truncates toward zero");
    CHECK(call(divide_function, 5, 0) == INT_MAX && call(divide_function, -5, 0) == INT_MIN
              && call(divide_function, 0, 0) == 0,
          "/ 0 by the sign");
    CHECK(call(divide_function, INT_MIN, -1) == INT_MAX, "INT_MIN / -1 saturates");
    CHECK(call(floordiv, -7, 2) == -4 && call(floordiv, 7, 2) == 3, "floor of a quotient");
    CHECK(call(ceildiv, 7, 2) == 4 && call(ceildiv, -7, 2) == -3, "ceil of a quotient");
    CHECK(call(rounddiv, 5, 2) == 3 && call(rounddiv, -5, 2) == -2 && call(rounddiv, 7, -2) == -3,
          "round of a quotient, halves up");
    CHECK(call(floordiv, INT_MIN, -1) == INT_MAX, "floor of INT_MIN / -1 saturates");
    CHECK(call(ceildiv, INT_MIN, -1) == INT_MAX && call(rounddiv, INT_MIN, -1) == INT_MAX
              && call(rounddiv, INT_MIN, 1) == INT_MIN,
          "ceil and round of INT_MIN by a one");
    CHECK(call(rounddiv, INT_MAX, 2) == 1073741824 && call(rounddiv, INT_MIN, 2) == -1073741824
              && call(rounddiv, INT_MAX, INT_MIN) == -1 && call(rounddiv, INT_MIN, INT_MIN) == 1
              && call(rounddiv, 1073741824, INT_MIN) == 0 && call(rounddiv, -1073741824, INT_MIN) == 1,
          "round of a quotient at the ends of the range");
    CHECK(call(floordiv, INT_MIN, 3) == -715827883 && call(ceildiv, INT_MAX, 2) == 1073741824
              && call(floordiv, INT_MAX, INT_MIN) == -1 && call(ceildiv, INT_MIN, INT_MAX) == -1,
          "floor and ceil at the ends of the range");
    CHECK(call(modulo_function, -7, 2) == -1 && call(modulo_function, 7, 0) == 0
              && call(modulo_function, INT_MIN, -1) == 0,
          "% as JS keeps it");
    CHECK(call(negate_function, INT_MIN, 0) == INT_MAX && call(absolute_function, INT_MIN, 0) == INT_MAX,
          "-INT_MIN and abs saturate");
}

static void test_int64_arithmetic(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT64, ERB_TYPE_PAIR};
    const uint32_t add_code[] = {OP_ABC(ADDL, 0, 0, 2), OP_ABC(RET, 0, 0, 0)};
    const uint32_t round_code[] = {OP_ABC(ROUNDDIVL, 0, 0, 2), OP_ABC(RET, 0, 0, 0)};
    const uint32_t floor_code[] = {OP_ABC(FLOORDIVL, 0, 0, 2), OP_ABC(RET, 0, 0, 0)};
    const uint16_t add_function = helper(types, 4, 4, ERB_TYPE_INT64, add_code, 2);
    const uint16_t round = helper(types, 4, 4, ERB_TYPE_INT64, round_code, 2);
    const uint16_t floor_function = helper(types, 4, 4, ERB_TYPE_INT64, floor_code, 2);
    CHECK(load(), "loads");
    CHECK(call64(add_function, INT64_MAX, 1) == INT64_MAX, "64-bit + saturates");
    CHECK(call64(add_function, 1700000000000LL, 1) == 1700000000001LL, "64-bit + of a timestamp");
    CHECK(call64(round, -5, 2) == -2 && call64(round, 5, 2) == 3, "64-bit round of a quotient");
    CHECK(call64(floor_function, INT64_MIN, -1) == INT64_MAX && call64(floor_function, -7, 2) == -4, "64-bit floor");
}

static void test_float_rules(void)
{
    base();
    const uint8_t to_int_types[] = {ERB_TYPE_FLOAT, ERB_TYPE_INT};
    const uint32_t to_int[] = {OP_ABC(FTOI, 1, 0, 0), OP_ABC(RET, 1, 0, 0)};
    const uint16_t float_to_int_function = helper(to_int_types, 2, 1, ERB_TYPE_INT, to_int, 2);
    const uint8_t math_types[] = {ERB_TYPE_FLOAT, ERB_TYPE_FLOAT};
    const uint32_t round_code[] = {OP_ABC(FMATH, 0, 0, 1), ERB_MATH_ROUND, OP_ABC(RET, 0, 0, 0)};
    const uint32_t min_code[] = {OP_ABC(FMATH, 0, 0, 1), ERB_MATH_MIN, OP_ABC(RET, 0, 0, 0)};
    const uint32_t div_code[] = {OP_ABC(FDIV, 0, 0, 1), OP_ABC(RET, 0, 0, 0)};
    const uint16_t round = helper(math_types, 2, 2, ERB_TYPE_FLOAT, round_code, 3);
    const uint16_t min_function = helper(math_types, 2, 2, ERB_TYPE_FLOAT, min_code, 3);
    const uint16_t float_divide_function = helper(math_types, 2, 2, ERB_TYPE_FLOAT, div_code, 2);
    CHECK(load(), "loads");
    CHECK(call(float_to_int_function, bits(NAN), 0) == 0, "NaN to int is 0");
    CHECK(call(float_to_int_function, bits(3e10f), 0) == INT_MAX
              && call(float_to_int_function, bits(-3e10f), 0) == INT_MIN,
          "float to int saturates");
    CHECK(call(float_to_int_function, bits(-2.7f), 0) == -2, "float to int truncates");
    CHECK(as_float(call(round, bits(2.5f), 0)) == 3.0f && as_float(call(round, bits(-2.5f), 0)) == -2.0f,
          "Math.round rounds halves up");
    CHECK(isnan(as_float(call(min_function, bits(NAN), bits(1.0f)))), "Math.min with NaN is NaN");
    CHECK(isinf(as_float(call(float_divide_function, bits(1.0f), bits(0.0f)))),
          "float division by zero is infinite, not a fault");
    CHECK(s_status == ERB_OK, "arithmetic never faults");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Loops, calls and natives
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_loops_and_calls(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t loop_code[] = {
        OP_ABX(LOADI, 2, 1),
        OP_ABX(LOOPSET, 1, 10),
        OP_ABC(ADD, 0, 0, 2),
        OP_ABX(LOOP, 1, -2),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t loop = helper(types, 3, 1, ERB_TYPE_INT, loop_code, 5);
    const uint32_t once_code[] = {
        OP_ABX(LOADI, 2, 1),
        OP_ABX(LOOPSET, 1, 0),
        OP_ABC(ADD, 0, 0, 2),
        OP_ABX(LOOP, 1, -2),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t once = helper(types, 3, 1, ERB_TYPE_INT, once_code, 5);
    const uint32_t native_code[] = {OP_ABX(CALLN, 0, 0), OP_ABC(RET, 1, 0, 0)};
    const uint16_t native = helper(types, 2, 1, ERB_TYPE_INT, native_code, 2);
    TPkg* package = &s_package_spec;
    package->strings[package->string_count] = "sensors.scale";
    package->strings[package->string_count + 1] = "f:i";
    package->imports[package->import_count++] =
        (TImport){(uint16_t)package->string_count, 1, (uint16_t)(package->string_count + 1)};
    package->string_count += 2;
    const uint8_t scale_types[] = {ERB_TYPE_INT, ERB_TYPE_FLOAT};
    const uint32_t scale_code[] = {OP_ABX(CALLN, 0, 1), OP_ABC(RET, 1, 0, 0)};
    const uint16_t scale = helper(scale_types, 2, 1, ERB_TYPE_FLOAT, scale_code, 2);
    CHECK(load(), "loads");
    CHECK(call(loop, 0, 0) == 10, "a loop runs its bound");
    CHECK(call(once, 0, 0) == 1, "a loop with bound 0 runs its body once");
    CHECK(call(native, 41, 0) == 42, "a native import is called with its arguments");
    CHECK(as_float(call(scale, 5, 0)) == 2.5f, "a native's result goes after its arguments, in its own type");

    /* A native fault's record takes the app's place only while the app's code runs. */
    ERFaultRecord fault;
    er_fault_record(&fault, "hard fault", 0x08001234u, 0u);
    erb_fault_record_app(&fault);
    CHECK(er_fault_recorded(&fault) && !(fault.flags & ER_FAULT_FLAG_APP),
          "a fault outside the app's code has no place");
    s_fault_inside = &fault;
    call(native, 41, 0);
    s_fault_inside = NULL;
    CHECK(er_fault_recorded(&fault) && (fault.flags & ER_FAULT_FLAG_APP), "a fault inside a native call has the app's");
    CHECK(fault.app_function == native && fault.app_offset == 0u && fault.app_build_id == g_erb.program.build_id
              && fault.app_panel == g_erb.program.panel,
          "its function, offset, build and layout");

    s_native_fails = true;
    call(native, 41, 0);
    CHECK(s_status == ERB_ERROR_NATIVE && g_erb.error.name && strcmp(g_erb.error.name, "sensors.read") == 0,
          "a native that fails stops the app, naming the module");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Function references
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief A helper that stores callback @p member of set 0 (or no function) in the function slot. */
static uint16_t store_callback(uint16_t member)
{
    const uint8_t types[] = {ERB_TYPE_FUNCTION};
    const uint32_t code[] = {OP_ABX(LOADFN, 0, member), 0u, OP_ABX(SET32, 0, SLOT_MODE), OP_ABC(RET, 0, 0, 0)};
    return helper(types, 1, 0, 0, code, 4);
}

static void test_callbacks(void)
{
    base();
    TPkg* package = &s_package_spec;
    package->slots[SLOT_MODE].type = ERB_TYPE_FUNCTION;
    package->slots[SLOT_MODE].init = ERB_NO_FUNCTION;
    package->fields[0] = (TField){ERB_TYPE_FUNCTION, 0, 0};

    const uint16_t store_first = store_callback(0);
    const uint16_t store_second = store_callback(1);
    const uint16_t store_none = store_callback(ERB_NO_FUNCTION);
    /* Calls whatever the slot holds with the argument, and gives back the count it left. */
    const uint8_t publish_types[] = {ERB_TYPE_INT, ERB_TYPE_FUNCTION};
    const uint32_t publish_code[] = {
        OP_ABX(GET32, 1, SLOT_MODE), OP_ABC(CALLI, 0, 1, 0), 0u, OP_ABX(GET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t publish = helper(publish_types, 2, 1, ERB_TYPE_INT, publish_code, 5);
    const uint8_t same_types[] = {ERB_TYPE_FUNCTION, ERB_TYPE_FUNCTION, ERB_TYPE_BOOL};
    const uint32_t same_code[] = {
        OP_ABX(GET32, 0, SLOT_MODE), OP_ABX(LOADFN, 1, 1), 0u, OP_ABC(EQ, 2, 0, 1), OP_ABC(RET, 2, 0, 0),
    };
    const uint16_t same = helper(same_types, 3, 0, ERB_TYPE_BOOL, same_code, 5);
    /* Appends the second callback to the list, then calls the row's. */
    const uint8_t row_types[] = {ERB_TYPE_INT, ERB_TYPE_FUNCTION, ERB_TYPE_FLOAT, ERB_TYPE_INT, ERB_TYPE_FUNCTION};
    const uint32_t row_code[] = {
        OP_ABX(LOADFN, 1, 1),
        0u,
        OP_ABX(APPEND, 1, SLOT_ITEMS),
        OP_ABX(LOADI, 3, 0),
        OP_ABC(ROWGET, 4, 3, 0),
        SLOT_ITEMS,
        OP_ABC(CALLI, 0, 4, 0),
        0u,
        OP_ABX(GET32, 0, SLOT_COUNT),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t row = helper(row_types, 5, 1, ERB_TYPE_INT, row_code, 10);

    const uint8_t callback_types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t first_code[] = {OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
    const uint32_t second_code[] = {
        OP_ABX(LOADI, 1, 2), OP_ABC(MUL, 0, 0, 1), OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0),
    };
    package->callback_members[0] =
        tpkg_function(package, ERB_FUNCTION_KIND_CALLBACK, 1, 0, callback_types, 2, first_code, 2);
    package->callback_members[1] =
        tpkg_function(package, ERB_FUNCTION_KIND_CALLBACK, 1, 0, callback_types, 2, second_code, 4);
    package->callback_member_count = 2;
    package->callback_sets[0] = (TSet){0, 2};
    package->callback_set_count = 1;

    CHECK(load(), "loads");
    call(publish, 7, 0);
    CHECK(s_status == ERB_ERROR_NO_FUNCTION, "calling a slot that holds no function stops the app");
    CHECK(load(), "loads again");
    call(store_first, 0, 0);
    CHECK(call(publish, 7, 0) == 7, "a stored callback is called with the argument");
    CHECK(call(same, 0, 0) == 0, "two callbacks are different references");
    call(store_second, 0, 0);
    CHECK(call(publish, 7, 0) == 14, "the slot calls whichever callback it holds");
    CHECK(call(same, 0, 0) == 1, "a callback equals itself");
    CHECK(call(row, 9, 0) == 18, "a callback kept in a list row is called");
    call(store_none, 0, 0);
    call(publish, 7, 0);
    CHECK(s_status == ERB_ERROR_NO_FUNCTION, "and a slot cleared back to no function stops it again");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Text
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_text(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_FLOAT, ERB_TYPE_BOOL, ERB_TYPE_ENUM};
    const uint32_t mixed_code[] = {
        OP_ABX(LOADI, 0, 7),
        OP_ABC(FMTI, 0, 0, 0),
        OP_ABC(FMTPAD, 3, '0', 0),
        OP_ABX(LOADE, 3, 1),
        0u,
        OP_ABX(FMTE, 3, 0),
        OP_ABX(LOADI, 2, 1),
        OP_ABC(FMTB, 2, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t mixed = helper(types, 4, 0, 0, mixed_code, 10);
    const uint32_t pi_constant = add_const(3.14159f);
    const uint32_t nan_bits = add_const(NAN);
    const uint32_t neg_zero = add_const(-0.0f);
    const uint32_t floats_code[] = {
        OP_ABX(LOADK, 1, pi_constant),
        OP_ABC(FMTFX, 1, 2, 0),
        OP_ABX(LOADK, 1, nan_bits),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(LOADK, 1, neg_zero),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(GET32, 1, SLOT_SPEED),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t floats = helper(types, 4, 0, 0, floats_code, 10);
    const uint32_t ties_code[] = {
        OP_ABX(LOADK, 1, add_const(22.5f)),
        OP_ABC(FMTFX, 1, 0, 0),
        OP_ABX(LOADK, 1, add_const(0.25f)),
        OP_ABC(FMTFX, 1, 1, 0),
        OP_ABX(LOADK, 1, add_const(-9.5f)),
        OP_ABC(FMTFX, 1, 0, 0),
        OP_ABX(LOADK, 1, add_const(-0.0f)),
        OP_ABC(FMTFX, 1, 1, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t ties = helper(types, 4, 0, 0, ties_code, 10);
    const uint16_t space = add_string(" ");
    const uint32_t digits_code[] = {
        OP_ABX(LOADK, 1, add_const(123456.7f)),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTK, 0, space),
        OP_ABX(LOADK, 1, add_const(1e-7f)),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t digits = helper(types, 4, 0, 0, digits_code, 7);
    const uint32_t layout_code[] = {
        OP_ABX(LOADK, 1, add_const(0.000001f)),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTK, 0, space),
        OP_ABX(LOADK, 1, add_const(-1e21f)),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t layout = helper(types, 4, 0, 0, layout_code, 7);
    const uint32_t short_code[] = {
        OP_ABX(LOADK, 1, add_const(21.5f)),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTK, 0, space),
        OP_ABX(LOADK, 1, add_const(3.5559e-40f)),
        OP_ABC(FMTF, 1, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t shortest = helper(types, 4, 0, 0, short_code, 7);
    const uint32_t large_code[] = {
        OP_ABX(LOADK, 1, add_const(1.2345678e21f)),
        OP_ABC(FMTFX, 1, 2, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t large = helper(types, 4, 0, 0, large_code, 4);
    const uint32_t wide_code[] = {
        OP_ABX(FMTK, 0, add_string("5\xC2\xB0")),
        OP_ABC(FMTPAD, 4, '*', 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t wide = helper(types, 4, 0, 0, wide_code, 4);
    const uint16_t long_text = add_string("a string longer than its cap");
    const uint32_t long_code[] = {OP_ABX(FMTK, 0, long_text), OP_ABX(FMTSET, 0, SLOT_LABEL), OP_ABC(RET, 0, 0, 0)};
    const uint16_t too_long = helper(types, 4, 0, 0, long_code, 3);
    CHECK(load(), "loads");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "hello") == 0, "a string slot starts at its initial value");
    call(mixed, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "007offtrue") == 0, "padStart, an enum's string and a boolean word");
    call(floats, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "3.14NaN01.5") == 0, "toFixed, NaN, -0 and a float as JS prints them");
    call(ties, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "230.3-100.0") == 0, "toFixed rounds a half away from zero");
    call(wide, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "**5\xC2\xB0") == 0, "padStart counts characters, not bytes");
    call(large, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "1.2345678e+21") == 0, "toFixed prints 1e21 and past as String() does");
    call(digits, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "123456.7 1e-7") == 0,
          "a float prints the fewest digits that read back");
    call(shortest, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "21.5 3.5559e-40") == 0,
          "a short value drops its zeros, and a subnormal keeps its fewest digits");
    call(layout, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "0.000001 -1e+21") == 0, "and switches to an exponent where JS does");
    call(too_long, 0, 0);
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "a string longer") == 0, "a string is cut at its slot's cap");
    CHECK(strstr(s_log, "cut short") != NULL, "and the cut is reported");
    const size_t logged = strlen(s_log);
    call(too_long, 0, 0);
    CHECK(strlen(s_log) == logged, "once per place");
}

/**
 * @brief What toFixed(@p digits) should print for @p value: the host printf's exact expansion of the float, cut to
 *        @p digits decimals and rounded up by hand when what was cut is a half or more.
 */
static const char* fixed_expected(char* text, size_t capacity, float value, uint32_t digits)
{
    /* A float has at most 149 decimals, so this many print it exactly. */
    snprintf(text, capacity, "%.160f", (double)value);
    char* point = strchr(text, '.');
    const bool up = point[1u + digits] >= '5';
    size_t length = (size_t)(point - text) + (digits > 0u ? 1u + digits : 0u);
    text[length] = '\0';
    const size_t first = text[0] == '-' ? 1u : 0u;
    for (size_t index = length; up && index-- > first;)
    {
        if (text[index] == '.')
        {
            continue;
        }
        if (text[index] != '9')
        {
            text[index]++;
            return text;
        }
        text[index] = '0';
    }
    if (up)
    {
        memmove(text + first + 1u, text + first, length - first + 1u);
        text[first] = '1';
    }
    return text;
}

/** @brief toFixed is worked out in whole numbers, so it prints on a C library whose printf has no floats. */
static void test_fixed_text(void)
{
    static const uint8_t DIGITS[] = {0, 1, 2, 6, ERB_FIXED_DIGITS_MAX};
    enum
    {
        DIGITS_COUNT = sizeof(DIGITS),
        RANDOM_COUNT = 2000
    };
    static const float EDGES[] = {0.0f,   0.5f,      1.5f,    2.5f,        -2.5f,       0.125f,        0.375f,
                                  0.045f, 0.999999f, 9.9999f, 99.995f,     -0.004f,     1e-45f,        1.17549435e-38f,
                                  1e-7f,  0.1f,      1.005f,  16777216.0f, 123456.789f, 4294967296.0f, 9.9999998e20f,
                                  -1e20f, 1e20f,     0.95f,   -0.95f,      999.5f,      -999.5f,       0.3f};
    base();
    const uint8_t types[] = {ERB_TYPE_FLOAT};
    uint16_t functions[DIGITS_COUNT];
    uint32_t code[DIGITS_COUNT][3];
    for (size_t index = 0; index < DIGITS_COUNT; index++)
    {
        code[index][0] = OP_ABC(FMTFX, 0, DIGITS[index], 0);
        code[index][1] = OP_ABC(FMTLOG, 0, 0, 0);
        code[index][2] = OP_ABC(RET, 0, 0, 0);
        functions[index] = helper(types, 1, 1, 0, code[index], 3);
    }
    CHECK(load(), "a package that prints fixed decimals loads");

    uint32_t wrong = 0;
    uint32_t random = 0x2545F491u;
    for (size_t round = 0; round < sizeof(EDGES) / sizeof(EDGES[0]) + RANDOM_COUNT; round++)
    {
        float value;
        if (round < sizeof(EDGES) / sizeof(EDGES[0]))
        {
            value = EDGES[round];
        }
        else
        {
            random = random * 1664525u + 1013904223u;
            memcpy(&value, &random, sizeof(value));
            if (value != value || isinf(value) || fabsf(value) >= 1e21f)
            {
                continue;
            }
        }
        for (size_t index = 0; index < DIGITS_COUNT; index++)
        {
            char expected[256];
            fixed_expected(expected, sizeof(expected), value, DIGITS[index]);
            s_log[0] = '\0';
            call(functions[index], bits(value), 0);
            const size_t length = strlen(s_log);
            if (length == 0u || s_log[length - 1u] != '\n' || strlen(expected) != length - 1u
                || strncmp(s_log, expected, length - 1u) != 0)
            {
                if (wrong++ == 0u)
                {
                    printf("toFixed(%u) of %.9g: got %swant %s\n", DIGITS[index], (double)value, s_log, expected);
                }
            }
        }
    }
    CHECK(wrong == 0u, "toFixed prints every float's exact value, rounded half away from zero");
}

/** @brief Loads a helper that logs "count 7", then sets the label to "count". @return The helper. */
static uint16_t log_helper(bool with_hook)
{
    base();
    const uint16_t word = add_string("count");
    const uint16_t space = add_string(" ");
    const uint32_t code[] = {
        OP_ABX(FMTK, 0, word),
        OP_ABX(FMTK, 0, space),
        OP_ABX(LOADI, 0, 7),
        OP_ABC(FMTI, 0, 0, 0),
        OP_ABC(FMTLOG, 0, 0, 0),
        OP_ABX(FMTK, 0, word),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint16_t function = helper(types, 1, 0, 0, code, 8);
    if (!with_hook)
    {
        s_config.log = NULL;
    }
    CHECK(load(), "a package that logs loads");
    s_log[0] = '\0';
    return function;
}

/** @brief Integers are written out by hand, so they print on a C library whose printf has no 64-bit conversions. */
static void test_integer_text(void)
{
    base();
    const uint8_t wide_types[] = {ERB_TYPE_INT64, ERB_TYPE_PAIR};
    const uint32_t wide_code[] = {OP_ABC(FMTL, 0, 0, 0), OP_ABC(FMTLOG, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
    const uint8_t narrow_types[] = {ERB_TYPE_INT};
    const uint32_t narrow_code[] = {OP_ABC(FMTI, 0, 0, 0), OP_ABC(FMTLOG, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
    const uint16_t wide = helper(wide_types, 2, 2, 0, wide_code, 3);
    const uint16_t narrow = helper(narrow_types, 1, 1, 0, narrow_code, 3);
    CHECK(load(), "a package that prints integers loads");

    s_log[0] = '\0';
    call64(wide, INT64_MIN, 0);
    call64(wide, INT64_MAX, 0);
    call64(wide, 1700000000000LL, 0);
    CHECK(strcmp(s_log, "-9223372036854775808\n9223372036854775807\n1700000000000\n") == 0,
          "FMTL prints the 64-bit limits and a timestamp");
    s_log[0] = '\0';
    call(narrow, 0, 0);
    call(narrow, INT32_MIN, 0);
    call(narrow, 480, 0);
    CHECK(strcmp(s_log, "0\n-2147483648\n480\n") == 0, "FMTI prints zero, the smallest 32-bit value and a size");
}

static void test_log(void)
{
    call(log_helper(true), 0, 0);
    CHECK(s_status == ERB_OK && strcmp(s_log, "count 7\n") == 0, "FMTLOG sends the line to the host's log");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "count") == 0, "and empties the buffer for the next text");
    call(log_helper(false), 0, 0);
    CHECK(s_status == ERB_OK && strcmp((const char*)slot(SLOT_LABEL), "count") == 0,
          "with no log hook it does nothing");
}

#if ERB_DEBUG_LOG_BYTES
/** @brief Copies @p count bytes of the debugger's log from the byte counted @p at. */
static void debug_log_read(uint32_t at, void* bytes, uint32_t count)
{
    const ErbDebugLog* log = erb_debug.log;
    for (uint32_t index = 0; index < count; index++)
    {
        ((uint8_t*)bytes)[index] = log->data[(at + index) % log->capacity];
    }
}

/** @brief The debugger's log keeps whole lines with the place that logged each, and drops the oldest for room. */
static void test_debug_log(void)
{
    const ErbDebugLog* log = erb_debug.log;
    const uint16_t function = log_helper(true);
    const uint32_t line_bytes = ERB_DEBUG_LOG_HEADER + 7u;
    const uint32_t before = log->written;
    /* Enough to overwrite the ring twice. */
    const uint32_t lines = 2u * log->capacity / line_bytes + 1u;
    for (uint32_t index = 0; index < lines; index++)
    {
        s_log[0] = '\0';
        call(function, 0, 0);
    }
    CHECK(log->written - before == lines * line_bytes, "each logged line is counted with its header");
    CHECK(log->written - log->first <= log->capacity, "the lines kept fit the ring");
    CHECK((log->written - log->first) % line_bytes == 0u && log->written - log->first > log->capacity - line_bytes,
          "and only whole lines were dropped for room");
    uint32_t whole = 0;
    for (uint32_t at = log->first; at != log->written; at += line_bytes)
    {
        uint16_t logged_by = 0;
        uint16_t length = 0;
        uint32_t offset = 0;
        char text[8] = {0};
        debug_log_read(at, &logged_by, sizeof(logged_by));
        debug_log_read(at + 2u, &length, sizeof(length));
        debug_log_read(at + 4u, &offset, sizeof(offset));
        debug_log_read(at + ERB_DEBUG_LOG_HEADER, text, 7u);
        whole += (logged_by == function && length == 7u && offset == 4u && strcmp(text, "count 7") == 0) ? 1u : 0u;
    }
    CHECK(whole == (log->written - log->first) / line_bytes,
          "each kept line has its function, its FMTLOG and its text");
}
#endif

/** @brief The label toUpperCase leaves after printing @p first, then @p second as the last piece. */
static const char* upper_cased(const char* first, const char* second)
{
    base();
    const uint16_t first_string = add_string(first);
    const uint16_t second_string = add_string(second);
    const uint32_t code[] = {
        OP_ABX(FMTK, 0, first_string),
        OP_ABX(FMTK, 0, second_string),
        OP_ABC(FMTUPPER, 0, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint16_t function = helper(types, 1, 0, 0, code, 5);
    if (!load())
    {
        return "(no load)";
    }
    call(function, 0, 0);
    return (const char*)slot(SLOT_LABEL);
}

/** @brief The label @p edit (FMTLOWER, or FMTTRIM with its ends) leaves after printing ">", then @p text. */
static const char* edited(const char* text, uint32_t edit)
{
    base();
    const uint16_t prefix = add_string("> ");
    const uint16_t piece = add_string(text);
    const uint32_t code[] = {
        OP_ABX(FMTK, 0, prefix),
        OP_ABX(FMTK, 0, piece),
        edit,
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint16_t function = helper(types, 1, 0, 0, code, 5);
    if (!load())
    {
        return "(no load)";
    }
    call(function, 0, 0);
    return (const char*)slot(SLOT_LABEL);
}

/** @brief What @p opcode gives for @p text and @p search, into a register of @p result_type. */
static int32_t searched(uint32_t opcode, uint8_t result_type, const char* text, const char* search)
{
    base();
    const uint16_t text_string = add_string(text);
    const uint16_t search_string = add_string(search);
    const uint32_t code[] = {
        OP_ABX(LOADS, 1, text_string),
        OP_ABX(LOADS, 2, search_string),
        ERB_ABC(opcode, 0, 1, 2),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint8_t types[] = {result_type, ERB_TYPE_STRING, ERB_TYPE_STRING};
    const uint16_t function = helper(types, 3, 0, result_type, code, 4);
    if (!load())
    {
        return INT32_MIN;
    }
    return call(function, 0, 0);
}

/** @brief The float SNUM reads from @p text, as @p how reads it. */
static float number_of(const char* text, uint8_t how)
{
    base();
    const uint16_t text_string = add_string(text);
    const uint32_t code[] = {
        OP_ABX(LOADS, 1, text_string),
        OP_ABC(SNUM, 0, 1, how),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint8_t types[] = {ERB_TYPE_FLOAT, ERB_TYPE_STRING};
    const uint16_t function = helper(types, 2, 0, ERB_TYPE_FLOAT, code, 3);
    if (!load())
    {
        return -12345.0f;
    }
    const int32_t cell = call(function, 0, 0);
    float value;
    memcpy(&value, &cell, sizeof(value));
    return value;
}

/** @brief The label slice(@p start, @p end) leaves after printing ">", then @p text as the last piece. */
static const char* sliced(const char* text, int16_t start, int16_t end)
{
    base();
    const uint16_t prefix = add_string(">");
    const uint16_t piece = add_string(text);
    const uint32_t code[] = {
        OP_ABX(FMTK, 0, prefix),
        OP_ABX(FMTK, 0, piece),
        OP_ABX(LOADI, 0, start),
        OP_ABX(LOADI, 1, end),
        OP_ABC(FMTSLICE, 0, 1, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
    const uint16_t function = helper(types, 2, 0, 0, code, 7);
    if (!load())
    {
        return "(no load)";
    }
    call(function, 0, 0);
    return (const char*)slot(SLOT_LABEL);
}

static void test_string_helpers(void)
{
    CHECK(strcmp(upper_cased("", ""), "") == 0, "toUpperCase on an empty buffer leaves it empty");
    CHECK(strcmp(upper_cased("ab", "cd-\xC3\xA9\xC3\xBE"), "abCD-\xC3\x89\xC3\x9E") == 0,
          "toUpperCase changes the last piece only, Latin-1 letters too");
    CHECK(strcmp(upper_cased("", "\xC3\x9F\xC3\xBF\xC2\xB5\xC3\xB7\xE2\x82\xAC"),
                 "SS\xC5\xB8\xCE\x9C\xC3\xB7\xE2\x82\xAC")
              == 0,
          "sharp s, y with diaeresis and micro change as JS changes them; division and euro signs stay");

    CHECK(strcmp(sliced("hello", 1, -1), ">ell") == 0, "slice cuts the last piece, counting back from a negative end");
    CHECK(strcmp(sliced("hello", -3, 32767), ">llo") == 0, "a negative start counts from the end");
    CHECK(strcmp(sliced("hello", -100, 2), ">he") == 0, "a start before the beginning is the beginning");
    CHECK(strcmp(sliced("hello", 3, 1), ">") == 0, "an end before the start leaves nothing");
    CHECK(strcmp(sliced("hello", 9, 12), ">") == 0, "and so does a start past the end");
    CHECK(strcmp(sliced("a\xF0\x9F\x98\x80"
                        "b",
                        1,
                        3),
                 ">\xF0\x9F\x98\x80")
              == 0,
          "a character past the BMP counts as two");
    CHECK(strcmp(sliced("a\xF0\x9F\x98\x80"
                        "b",
                        0,
                        2),
                 ">a")
              == 0,
          "and is dropped when the end splits it");
    CHECK(strcmp(sliced("a\xF0\x9F\x98\x80"
                        "b",
                        2,
                        32767),
                 ">b")
              == 0,
          "or the start does");
    CHECK(strcmp(sliced("5\xC2\xB0"
                        "C",
                        1,
                        2),
                 ">\xC2\xB0")
              == 0,
          "a two-byte character counts as one");

    base();
    const uint16_t haystack = add_string("hello");
    const uint16_t inside = add_string("ell");
    const uint16_t empty = add_string("");
    const uint16_t outside = add_string("elk");
    const uint8_t string_types[] = {ERB_TYPE_BOOL, ERB_TYPE_STRING, ERB_TYPE_STRING};
    const uint16_t includes[3] = {inside, empty, outside};
    uint16_t functions[3];
    for (uint32_t index = 0; index < 3u; index++)
    {
        const uint32_t code[] = {
            OP_ABX(LOADS, 1, haystack),
            OP_ABX(LOADS, 2, includes[index]),
            OP_ABC(SHAS, 0, 1, 2),
            OP_ABC(RET, 0, 0, 0),
        };
        functions[index] = helper(string_types, 3, 0, ERB_TYPE_BOOL, code, 4);
    }
    CHECK(load(), "loads");
    CHECK(call(functions[0], 0, 0) == 1, "includes finds a string inside");
    CHECK(call(functions[1], 0, 0) == 1, "every string includes the empty one");
    CHECK(call(functions[2], 0, 0) == 0, "and not one that isn't there");

    base();
    const uint16_t lower = add_string("apple");
    const uint16_t upper = add_string("Apple");
    const uint16_t longer = add_string("apples");
    const uint16_t accented = add_string("\xC3\xA9"
                                         "clair");
    const uint16_t astral = add_string("\xF0\x9F\x98\x80");
    const uint16_t private_use = add_string("\xEE\x80\x80");
    const uint16_t hangul = add_string("\xED\x9F\xBF");
    const uint8_t order_types[] = {ERB_TYPE_INT, ERB_TYPE_STRING, ERB_TYPE_STRING};
    const uint16_t pairs[8][2] = {
        {lower, lower},
        {upper, lower},
        {longer, lower},
        {lower, longer},
        {accented, lower},
        {astral, private_use},
        {private_use, astral},
        {astral, hangul},
    };
    uint16_t orders[8];
    for (uint32_t index = 0; index < 8u; index++)
    {
        const uint32_t code[] = {
            OP_ABX(LOADS, 1, pairs[index][0]),
            OP_ABX(LOADS, 2, pairs[index][1]),
            OP_ABC(SCMP, 0, 1, 2),
            OP_ABC(RET, 0, 0, 0),
        };
        orders[index] = helper(order_types, 3, 0, ERB_TYPE_INT, code, 4);
    }
    CHECK(load(), "loads");
    CHECK(call(orders[0], 0, 0) == 0, "a string sorts with itself");
    CHECK(call(orders[1], 0, 0) == -1, "a capital sorts before a small letter");
    CHECK(call(orders[2], 0, 0) == 1 && call(orders[3], 0, 0) == -1, "a longer string sorts after its start");
    CHECK(call(orders[4], 0, 0) == 1, "a letter past ASCII sorts after one in it");
    CHECK(call(orders[5], 0, 0) == -1 && call(orders[6], 0, 0) == 1,
          "a character past the BMP sorts before U+E000, as its surrogates do in UTF-16");
    CHECK(call(orders[7], 0, 0) == 1, "and after U+D7FF");

    CHECK(strcmp(edited("AbC-\xC3\x89\xC3\x9E\xC3\x97\xC3\x9F", OP_ABC(FMTLOWER, 0, 0, 0)),
                 "> abc-\xC3\xA9\xC3\xBE\xC3\x97\xC3\x9F")
              == 0,
          "toLowerCase changes the last piece's ASCII and Latin-1 capitals; the multiplication sign stays");
    CHECK(strcmp(edited("\xC5\xB8-\xC5\xB9", OP_ABC(FMTLOWER, 0, 0, 0)), "> \xC3\xBF-\xC5\xB9") == 0,
          "toLowerCase changes U+0178 to U+00FF, and leaves the letter after it alone");
    CHECK(strcmp(edited(" \t a b \n", OP_ABC(FMTTRIM, ERB_TRIM_BOTH, 0, 0)), "> a b") == 0,
          "trim drops the whitespace at both ends of the last piece only");
    CHECK(strcmp(edited("  a  ", OP_ABC(FMTTRIM, ERB_TRIM_START, 0, 0)), "> a  ") == 0, "trimStart keeps the end");
    CHECK(strcmp(edited("  a  ", OP_ABC(FMTTRIM, ERB_TRIM_END, 0, 0)), ">   a") == 0, "trimEnd keeps the start");
    CHECK(strcmp(edited(" \xC2\xA0\xE2\x80\x83", OP_ABC(FMTTRIM, ERB_TRIM_BOTH, 0, 0)), "> ") == 0,
          "a piece of only whitespace trims to nothing");
    CHECK(strcmp(edited("\xE3\x80\x80\xEF\xBB\xBF\xC3\xA9\xE2\x80\xA8\xC2\xA0", OP_ABC(FMTTRIM, ERB_TRIM_BOTH, 0, 0)),
                 "> \xC3\xA9")
              == 0,
          "the whitespace past ASCII is trimmed too, and a letter past ASCII is kept");
    CHECK(strcmp(edited("a\xE2\x80\x8B", OP_ABC(FMTTRIM, ERB_TRIM_BOTH, 0, 0)), "> a\xE2\x80\x8B") == 0,
          "a zero-width space is not whitespace");

    static const char* const cut_short[] = {
        "\xC2", "\xE1", "\xE1\x9A", "\xE2", "\xE2\x80", "\xE2\x81", "\xE3", "\xE3\x80", "\xEF", "\xEF\xBB"};
    for (uint32_t index = 0; index < sizeof(cut_short) / sizeof(cut_short[0]); index++)
    {
        CHECK(erb_space_bytes(cut_short[index]) == 0u, "a whitespace character cut short is not whitespace");
    }
    CHECK(searched(ERB_OP_SLEN, ERB_TYPE_INT, "", "") == 0, "an empty string has no length");
    CHECK(searched(ERB_OP_SLEN, ERB_TYPE_INT, "a\xC3\xA9\xF0\x9F\x98\x80", "") == 4,
          "length counts as JS does: one a character, two for one past the BMP");
    CHECK(searched(ERB_OP_SSTART, ERB_TYPE_BOOL, "hello", "he") == 1, "startsWith finds a start");
    CHECK(searched(ERB_OP_SSTART, ERB_TYPE_BOOL, "hello", "") == 1, "every string starts with the empty one");
    CHECK(searched(ERB_OP_SSTART, ERB_TYPE_BOOL, "hello", "el") == 0, "and not with what is further in");
    CHECK(searched(ERB_OP_SSTART, ERB_TYPE_BOOL, "he", "hello") == 0, "or with a longer string");
    CHECK(searched(ERB_OP_SEND, ERB_TYPE_BOOL, "hello", "lo") == 1, "endsWith finds an end");
    CHECK(searched(ERB_OP_SEND, ERB_TYPE_BOOL, "hello", "") == 1, "every string ends with the empty one");
    CHECK(searched(ERB_OP_SEND, ERB_TYPE_BOOL, "hello", "ll") == 0, "and not with what is further in");
    CHECK(searched(ERB_OP_SEND, ERB_TYPE_BOOL, "lo", "hello") == 0, "or with a longer string");
    CHECK(searched(ERB_OP_SFIND, ERB_TYPE_INT, "hello", "l") == 2, "indexOf gives the first place");
    CHECK(searched(ERB_OP_SFIND, ERB_TYPE_INT, "hello", "") == 0, "the empty string is at the start");
    CHECK(searched(ERB_OP_SFIND, ERB_TYPE_INT, "hello", "z") == -1, "and -1 for a string that isn't there");
    CHECK(searched(ERB_OP_SFIND, ERB_TYPE_INT, "\xC3\xA9\xF0\x9F\x98\x80z", "z") == 3,
          "indexOf counts the characters before as JS does");

    CHECK(number_of("42", ERB_NUMBER_WHOLE_TEXT) == 42.0f, "Number reads a whole number");
    CHECK(number_of(" \t-3.25\n", ERB_NUMBER_WHOLE_TEXT) == -3.25f, "with a sign, a fraction and whitespace around");
    CHECK(number_of("", ERB_NUMBER_WHOLE_TEXT) == 0.0f && number_of("  ", ERB_NUMBER_WHOLE_TEXT) == 0.0f,
          "an empty text is 0");
    CHECK(number_of(".5", ERB_NUMBER_WHOLE_TEXT) == 0.5f && number_of("5.", ERB_NUMBER_WHOLE_TEXT) == 5.0f,
          "a point needs digits on one side only");
    CHECK(number_of("1e3", ERB_NUMBER_WHOLE_TEXT) == 1000.0f && number_of("25E-1", ERB_NUMBER_WHOLE_TEXT) == 2.5f,
          "an exponent scales it");
    CHECK(number_of("0.1", ERB_NUMBER_WHOLE_TEXT) == 0.1f && number_of("16777217", ERB_NUMBER_WHOLE_TEXT) == 16777216.0f
              && number_of("3.4028235e38", ERB_NUMBER_WHOLE_TEXT) == 3.4028235e38f,
          "the nearest float is given");
    CHECK(number_of("0x1F", ERB_NUMBER_WHOLE_TEXT) == 31.0f && number_of("0b101", ERB_NUMBER_WHOLE_TEXT) == 5.0f
              && number_of("0o17", ERB_NUMBER_WHOLE_TEXT) == 15.0f,
          "0x, 0b and 0o numbers are read");
    CHECK(isinf(number_of("-Infinity", ERB_NUMBER_WHOLE_TEXT)) && number_of("-Infinity", ERB_NUMBER_WHOLE_TEXT) < 0.0f
              && isinf(number_of("1e39", ERB_NUMBER_WHOLE_TEXT))
              && isinf(number_of("1e99999999999", ERB_NUMBER_WHOLE_TEXT)),
          "Infinity is read, and a number past every float is Infinity");
    CHECK(number_of("1e-99999999999", ERB_NUMBER_WHOLE_TEXT) == 0.0f, "a number below every float is 0");
    const char* not_numbers[] = {
        "abc", "12px", "1 2", ".", "-", "+", "1e", "0x", "0b2", "-0x1", "1_000", "infinity", "e5"};
    uint32_t refused = 0;
    for (uint32_t index = 0; index < sizeof(not_numbers) / sizeof(not_numbers[0]); index++)
    {
        const float value = number_of(not_numbers[index], ERB_NUMBER_WHOLE_TEXT);
        refused += value != value ? 1u : 0u;
    }
    CHECK(refused == sizeof(not_numbers) / sizeof(not_numbers[0]),
          "Number gives NaN for a text that isn't all one number");

    CHECK(number_of("  12px", ERB_NUMBER_INT_START) == 12.0f, "parseInt reads the whole number a text starts with");
    CHECK(number_of("-7.9", ERB_NUMBER_INT_START) == -7.0f && number_of("1e3", ERB_NUMBER_INT_START) == 1.0f
              && number_of("0x1F", ERB_NUMBER_INT_START) == 0.0f,
          "and stops at a point, an exponent or an x");
    const float no_int = number_of("px", ERB_NUMBER_INT_START);
    const float no_sign = number_of("-", ERB_NUMBER_INT_START);
    const float no_infinity = number_of("Infinity", ERB_NUMBER_INT_START);
    const float no_text = number_of("", ERB_NUMBER_INT_START);
    CHECK(no_int != no_int && no_sign != no_sign && no_infinity != no_infinity && no_text != no_text,
          "parseInt gives NaN when no digit starts the text");
    CHECK(number_of(" 3.5rem", ERB_NUMBER_START) == 3.5f && number_of("1e2x", ERB_NUMBER_START) == 100.0f
              && number_of("1e", ERB_NUMBER_START) == 1.0f && number_of("-.5.5", ERB_NUMBER_START) == -0.5f,
          "parseFloat reads the number a text starts with");
    const float no_float = number_of("", ERB_NUMBER_START);
    const float no_point = number_of(".", ERB_NUMBER_START);
    CHECK(isinf(number_of("Infinityx", ERB_NUMBER_START)) && no_float != no_float && no_point != no_point,
          "parseFloat reads Infinity, and gives NaN when no number starts the text");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Lists
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_lists(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_FLOAT, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t speed = add_const(2.5f);
    const uint32_t fill_code[] = {
        OP_ABX(LOADK, 1, speed),
        OP_ABX(LOADI, 0, 10),
        OP_ABX(APPEND, 0, SLOT_ITEMS),
        OP_ABX(LOADI, 0, 20),
        OP_ABX(APPEND, 0, SLOT_ITEMS),
        OP_ABX(LOADI, 0, 30),
        OP_ABX(APPEND, 0, SLOT_ITEMS),
        OP_ABX(LOADI, 2, 1),
        OP_ABC(ROWGET, 3, 2, 0),
        SLOT_ITEMS,
        OP_ABC(RET, 3, 0, 0),
    };
    const uint16_t fill = helper(types, 4, 0, ERB_TYPE_INT, fill_code, 11);
    const uint32_t length_code[] = {OP_ABX(LEN, 0, SLOT_ITEMS), OP_ABC(RET, 0, 0, 0)};
    const uint16_t length_function = helper(types, 4, 0, ERB_TYPE_INT, length_code, 2);
    const uint32_t pop_code[] = {OP_ABX(POP, 0, SLOT_ITEMS), OP_ABX(LEN, 0, SLOT_ITEMS), OP_ABC(RET, 0, 0, 0)};
    const uint16_t pop_function = helper(types, 4, 0, ERB_TYPE_INT, pop_code, 3);
    const uint32_t slice_code[] = {
        OP_ABX(LOADI, 2, -1),
        OP_ABX(LOADI, 3, 9),
        OP_ABC(SLICE, 2, 3, 0),
        SLOT_ITEMS,
        OP_ABX(LOADI, 2, 0),
        OP_ABC(ROWGET, 0, 2, 0),
        SLOT_ITEMS,
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t slice = helper(types, 4, 0, ERB_TYPE_INT, slice_code, 8);
    const uint32_t past_code[] = {OP_ABX(LOADI, 2, 9), OP_ABC(ROWGET, 0, 2, 0), SLOT_ITEMS, OP_ABC(RET, 0, 0, 0)};
    const uint16_t past = helper(types, 4, 0, ERB_TYPE_INT, past_code, 4);
    const uint8_t remove_types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t remove_code[] = {OP_ABX(REMOVE, 0, SLOT_ITEMS), OP_ABX(LEN, 1, SLOT_ITEMS), OP_ABC(RET, 1, 0, 0)};
    const uint16_t remove = helper(remove_types, 2, 1, ERB_TYPE_INT, remove_code, 3);
    const uint32_t row_code[] = {OP_ABC(ROWGET, 1, 0, 0), SLOT_ITEMS, OP_ABC(RET, 1, 0, 0)};
    const uint16_t row = helper(remove_types, 2, 1, ERB_TYPE_INT, row_code, 3);
    CHECK(load(), "loads");
    CHECK(call(fill, 0, 0) == 20, "rows append and read back");
    CHECK(call(length_function, 0, 0) == 3, "LEN counts them");
    CHECK(call(pop_function, 0, 0) == 2, "POP drops the last");
    CHECK(call(slice, 0, 0) == 20 && call(length_function, 0, 0) == 1,
          "SLICE(-1, 9) keeps the last row, as Array.slice does");
    call(fill, 0, 0);
    call(fill, 0, 0);
    CHECK(call(length_function, 0, 0) == 4, "a full list keeps its cap");
    CHECK(strstr(s_log, "list full") != NULL, "and the dropped row is reported");
    CHECK(call(remove, 0, 0) == 3 && call(row, 0, 0) == 10 && call(row, 2, 0) == 30,
          "REMOVE drops a row and moves the rest up");
    CHECK(call(remove, 3, 0) == 3 && call(remove, -1, 0) == 3, "and leaves the list be for a row past either end");
    CHECK(call(remove, 2, 0) == 2 && call(row, 1, 0) == 20, "the last row goes too");
    call(past, 0, 0);
    CHECK(s_status == ERB_ERROR_LIST_INDEX, "a read past the end stops the app");
}

/** @brief The split test's list: SLOT_ITEMS holding one string of up to 7 bytes a row. */
static const char* split_row(uint32_t row)
{
    return (const char*)slot(SLOT_ITEMS) + ERB_LIST_HEADER_SIZE + row * 8u;
}

/** @brief A string's index in the package, added when it isn't there. */
static uint16_t shared_string(const char* text)
{
    for (uint32_t index = 0; index < s_package_spec.string_count; index++)
    {
        if (strcmp(s_package_spec.strings[index], text) == 0)
        {
            return (uint16_t)index;
        }
    }
    return add_string(text);
}

/** @brief A helper that splits @p text by @p separator, at most @p limit pieces, into SLOT_ITEMS; it gives the count.
 */
static uint16_t split_helper(const char* text, const char* separator, int16_t limit)
{
    const uint8_t types[] = {ERB_TYPE_STRING, ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t code[] = {
        OP_ABX(LOADS, 0, shared_string(text)),
        OP_ABX(LOADS, 1, shared_string(separator)),
        OP_ABX(LOADI, 2, (uint16_t)limit),
        OP_ABC(SPLIT, 0, 1, 2),
        SLOT_ITEMS,
        OP_ABX(LEN, 3, SLOT_ITEMS),
        OP_ABC(RET, 3, 0, 0),
    };
    return helper(types, 4, 0, ERB_TYPE_INT, code, 7);
}

static void test_split(void)
{
    TPkg* package = base();
    package->rows[0] = (TRow){8, 0, 1};
    package->fields[0] = (TField){ERB_TYPE_STRING, 7, 0};
    package->field_count = 1;
    const uint16_t commas = split_helper("a,bb,ccc", ",", -1);
    const uint16_t limited = split_helper("a,bb,ccc", ",", 2);
    const uint16_t none = split_helper("a,bb,ccc", ",", 0);
    const uint16_t empty = split_helper("", ",", -1);
    const uint16_t empty_both = split_helper("", "", -1);
    const uint16_t characters = split_helper("ab\xC2\xB0", "", -1);
    const uint16_t trailing = split_helper("a,", ",", -1);
    const uint16_t long_separator = split_helper("a<>b<>c", "<>", -1);
    const uint16_t missing = split_helper("abc", ";", -1);
    const uint16_t too_many = split_helper("1,2,3,4,5", ",", -1);
    const uint16_t too_long = split_helper("abcdefghij,x", ",", -1);
    const uint8_t own_types[] = {ERB_TYPE_STRING, ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t own_code[] = {
        OP_ABX(LOADI, 2, 1),
        OP_ABC(ROWGET, 0, 2, 0),
        SLOT_ITEMS,
        OP_ABX(LOADS, 1, shared_string(";")),
        OP_ABX(LOADI, 2, -1),
        OP_ABC(SPLIT, 0, 1, 2),
        SLOT_ITEMS,
        OP_ABX(LEN, 3, SLOT_ITEMS),
        OP_ABC(RET, 3, 0, 0),
    };
    const uint16_t own_row = helper(own_types, 4, 0, ERB_TYPE_INT, own_code, 9);
    const uint16_t own_setup = split_helper("a,x;y;z", ",", -1);
    CHECK(load(), "loads");
    CHECK(call(commas, 0, 0) == 3 && strcmp(split_row(0), "a") == 0 && strcmp(split_row(1), "bb") == 0
              && strcmp(split_row(2), "ccc") == 0,
          "SPLIT fills a list with the pieces between separators");
    CHECK(call(limited, 0, 0) == 2 && strcmp(split_row(1), "bb") == 0, "and keeps at most the limit");
    CHECK(call(none, 0, 0) == 0, "a limit of 0 gives no pieces");
    CHECK(call(empty, 0, 0) == 1 && split_row(0)[0] == '\0', "an empty string gives one empty piece");
    CHECK(call(empty_both, 0, 0) == 0, "and none split by an empty separator");
    CHECK(call(characters, 0, 0) == 3 && strcmp(split_row(2), "\xC2\xB0") == 0,
          "an empty separator gives each character, whole");
    CHECK(call(trailing, 0, 0) == 2 && split_row(1)[0] == '\0', "a separator at the end leaves an empty piece");
    CHECK(call(long_separator, 0, 0) == 3 && strcmp(split_row(2), "c") == 0, "a separator can be longer than one byte");
    CHECK(call(missing, 0, 0) == 1 && strcmp(split_row(0), "abc") == 0, "no separator found gives the whole string");
    s_log[0] = '\0';
    CHECK(call(too_many, 0, 0) == 4 && strcmp(split_row(3), "4") == 0, "pieces past the cap are dropped");
    CHECK(strstr(s_log, "list full") != NULL, "and reported");
    s_log[0] = '\0';
    CHECK(call(too_long, 0, 0) == 2 && strcmp(split_row(0), "abcdefg") == 0 && strcmp(split_row(1), "x") == 0,
          "a piece past its field's cap is cut");
    CHECK(strstr(s_log, "cut short") != NULL, "and reported");
    call(own_setup, 0, 0);
    CHECK(call(own_row, 0, 0) == 3 && strcmp(split_row(0), "x") == 0 && strcmp(split_row(2), "z") == 0,
          "a list can split one of its own rows");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Props and templates
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_props(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_FLOAT, ERB_TYPE_INT, ERB_TYPE_NODE, ERB_TYPE_PAIR};
    const uint32_t angle = add_const(45.0f);
    const uint32_t code[] = {
        OP_ABX(LOADK, 0, angle),
        OP_ABX(PROPS, 0, ERB_NONE),
        OP_ABX(PSETF, 0, PROP_ROTATE_Z),
        OP_ABX(GET64, 2, SLOT_ROOT),
        OP_ABC(COMMIT, 2, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t rotate = helper(types, 4, 0, 0, code, 6);
    CHECK(load(), "loads");
    call(rotate, 0, 0);
    CHECK(slot_node(SLOT_ROOT, 0)->transform_rotate_z == 45.0f, "PSETF and COMMIT reach the node");

    erb_rt_props(ERB_NONE);
    erb_rt_pset_float(PROP_WIDTH, 10.5f);
    CHECK(g_erb_props.width == 11, "a dimension rounds halves up");
    erb_rt_pset_float(PROP_WIDTH, -10.5f);
    CHECK(g_erb_props.width == -10, "a negative half rounds up too");
    erb_rt_pset_float(PROP_WIDTH, NAN);
    CHECK(g_erb_props.width == 0, "a NaN dimension is 0");
    erb_rt_pset_float(PROP_WIDTH, 1e9f);
    CHECK(g_erb_props.width == INT16_MAX, "a dimension clamps to int16");
    erb_rt_pset_float(PROP_WIDTH, 32767.0f);
    CHECK(g_erb_props.width == INT16_MAX, "the largest dimension stays");
    erb_rt_pset_float(PROP_WIDTH, 32767.5f);
    CHECK(g_erb_props.width == INT16_MAX, "just past the largest clamps");
    erb_rt_pset_float(PROP_WIDTH, 32768.0f);
    CHECK(g_erb_props.width == INT16_MAX, "and so does 32768");
    erb_rt_pset_float(PROP_WIDTH, 32766.5f);
    CHECK(g_erb_props.width == INT16_MAX, "a half under the largest rounds up to it");
    erb_rt_pset_float(PROP_WIDTH, -32767.5f);
    CHECK(g_erb_props.width == -32767, "a negative half by the smallest rounds up");
    erb_rt_pset_float(PROP_WIDTH, -32768.0f);
    CHECK(g_erb_props.width == INT16_MIN, "the smallest dimension stays");
    erb_rt_pset_float(PROP_WIDTH, -32769.0f);
    CHECK(g_erb_props.width == INT16_MIN, "past the smallest clamps");
    erb_rt_pset_float(PROP_WIDTH, -1e9f);
    CHECK(g_erb_props.width == INT16_MIN, "and so does a far negative");
    erb_rt_pset_float(PROP_WIDTH, INFINITY);
    CHECK(g_erb_props.width == INT16_MAX, "infinity clamps to the largest");
    erb_rt_pset_float(PROP_WIDTH, -INFINITY);
    CHECK(g_erb_props.width == INT16_MIN, "negative infinity clamps to the smallest");
    erb_rt_pset_float(PROP_WIDTH, 1e-40f);
    CHECK(g_erb_props.width == 0, "a subnormal is 0");
    erb_rt_pset_float(PROP_WIDTH, -1e-40f);
    CHECK(g_erb_props.width == 0, "a negative subnormal is 0");
    erb_rt_pset_float(PROP_WIDTH, -0.0f);
    CHECK(g_erb_props.width == 0, "negative zero is 0");
    erb_rt_pset_float(PROP_WIDTH, 0.49999997f);
    CHECK(g_erb_props.width == 0, "the float just under a half rounds down");
    erb_rt_pset_float(PROP_WIDTH, 0.5f);
    CHECK(g_erb_props.width == 1, "a half rounds up");
    erb_rt_pset_float(PROP_WIDTH, -0.5f);
    CHECK(g_erb_props.width == 0, "a negative half rounds up to 0");
    erb_rt_pset_float(PROP_WIDTH, -0.50000006f);
    CHECK(g_erb_props.width == -1, "the float just under a negative half rounds down");
    erb_rt_pset_float(PROP_WIDTH, -1.5f);
    CHECK(g_erb_props.width == -1, "a negative one and a half rounds up");
    erb_rt_pset_float(154u, 80.6f);
    CHECK(g_erb_props.snap_to_interval == 81u, "a snap interval rounds");
    erb_rt_pset_float(154u, 1e9f);
    CHECK(g_erb_props.snap_to_interval == (uint16_t)INT16_MAX, "and caps where a constant one does");
    erb_rt_pset_float(154u, INFINITY);
    CHECK(g_erb_props.snap_to_interval == 0u, "and one that isn't finite is none");
    erb_rt_pset_float(PROP_OPACITY, 0.5f);
    CHECK(g_erb_props.opacity == 128, "an opacity becomes the engine's byte");
    erb_rt_pset_float(PROP_OPACITY, 1.5f);
    CHECK(g_erb_props.opacity == ERB_OPACITY_OPAQUE, "an opacity past 1 is opaque");
    erb_rt_pset_int(PROP_FLEX_DIRECTION, 9);
    CHECK(g_erb_props.flex_direction == ER_FLEX_COLUMN_REVERSE, "an enum prop clamps to its range");
    CHECK(!erb_rt_pset_string(PROP_IMAGE_NAME, "missing"), "an image that isn't registered is reported");
    CHECK(erb_rt_pset_string(PROP_IMAGE_NAME, "img"), "one that is isn't");

    /* A text is read where it is, so the props point at it. */
    erb_rt_props(0);
    CHECK(g_erb_props.text == erb_string(&g_erb.program, STRING_HELLO), "a constant text points into the package");
    char family[] = "not registered";
    CHECK(erb_rt_pset_string(ERB_PROP_FONT_FAMILY, family) && g_erb_props.font_family != family
              && g_erb_props.font_family[0] == '\0',
          "a font family set by code is the font registry's copy of the name, none when it isn't registered");
    const uint8_t text_types[] = {ERB_TYPE_INT};
    const uint32_t text_code[] = {
        OP_ABX(PROPS, 0, ERB_NONE),
        OP_ABX(LOADI, 0, 42),
        OP_ABC(FMTI, 0, 0, 0),
        OP_ABX(FMTTEXT, 0, SLOT_LABEL),
        OP_ABX(SPANTEXT, 1, STRING_ON),
        OP_ABC(RET, 0, 0, 0),
    };
    base();
    const uint16_t text = helper(text_types, 1, 0, 0, text_code, 6);
    CHECK(load(), "loads");
    call(text, 0, 0);
    CHECK(g_erb_props.text == (const char*)slot(SLOT_LABEL) && strcmp(g_erb_props.text, "42") == 0,
          "FMTTEXT builds the text in its slot and points the props at it");
    CHECK(g_erb_props.spans[1].text == erb_string(&g_erb.program, STRING_ON),
          "SPANTEXT points a span into the package");
}

static void test_templates(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_NODE, ERB_TYPE_PAIR, ERB_TYPE_NODE, ERB_TYPE_PAIR, ERB_TYPE_INT};
    const uint32_t build_code[] = {
        OP_ABX(LOADI, 4, 2),
        OP_ABX(GET64, 2, SLOT_ROOT),
        OP_ABC(BUILD, 0, 2, 2),
        ERB_PACK16(1u, 4u), /* template 1, instance index in r4 */
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t build = helper(types, 5, 0, 0, build_code, 5);
    const uint32_t destroy_code[] = {
        OP_ABX(LOADI, 4, 2),
        OP_ABC(GETNI, 0, 4, 0),
        SLOT_ROWS,
        OP_ABC(DESTROY, 0, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t destroy = helper(types, 5, 0, 0, destroy_code, 5);
    const uint32_t commit_code[] = {
        OP_ABX(LOADI, 4, 2),
        OP_ABC(GETNI, 0, 4, 0),
        SLOT_ROWS,
        OP_ABX(PROPS, 0, ERB_NONE),
        OP_ABC(COMMIT, 0, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t commit = helper(types, 5, 0, 0, commit_code, 6);
    const uint32_t past_code[] = {
        OP_ABX(LOADI, 4, 4),
        OP_ABX(GET64, 2, SLOT_ROOT),
        OP_ABC(BUILD, 0, 2, 2),
        ERB_PACK16(1u, 4u), /* template 1, instance index in r4 */
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t build_past = helper(types, 5, 0, 0, past_code, 5);
    const uint32_t build_before_code[] = {
        OP_ABX(LOADI, 4, 2),
        OP_ABC(GETNI, 0, 4, 0),
        SLOT_ROWS,
        OP_ABX(GET64, 2, SLOT_ROOT),
        OP_ABX(LOADI, 4, 3),
        OP_ABC(BUILD, 0, 2, 0),
        ERB_PACK16(1u, 4u), /* template 1, instance index in r4, before the row r0 held */
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t build_before = helper(types, 5, 0, 0, build_before_code, 8);
    CHECK(load(), "loads");

    CHECK(er_node_in_use_count() == 4, "the root template's four nodes are built");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    CHECK(root && er_node_get_type(root) == ER_NODE_VIEW, "the root's handle is kept in its slot");
    CHECK(er_node_get_type(er_node_first_child(root)) == ER_NODE_TEXT, "children are built in order");
    CHECK(slot_int(SLOT_READY) == 1, "the boot function ran");
    CHECK(slot_int(SLOT_FADE) != 0, "an animated value was created for its slot");

    call(build, 0, 0);
    CHECK(s_status == ERB_OK && er_node_in_use_count() == 5, "BUILD adds a row instance");
    CHECK(slot_node(SLOT_ROWS, 2) && er_node_parent(slot_node(SLOT_ROWS, 2)) == root,
          "its handle goes in the row's element of the handle array, under the parent");
    call(destroy, 0, 0);
    CHECK(s_status == ERB_OK && er_node_in_use_count() == 4, "DESTROY removes it");
    call(commit, 0, 0);
    CHECK(s_status == ERB_OK && strstr(s_log, "stale node handle") != NULL,
          "a release package skips a stale handle and reports it");
    call(build_before, 0, 0);
    CHECK(s_status == ERB_OK && er_node_in_use_count() == 4,
          "a release package skips a BUILD before a stale handle, rather than putting the row last");
    call(build_past, 0, 0);
    CHECK(s_status == ERB_ERROR_LIST_INDEX, "a row index past the handle array stops the app");

    base()->flags = ERB_FLAG_DEBUG;
    const uint16_t debug_build = helper(types, 5, 0, 0, build_code, 5);
    const uint16_t debug_destroy = helper(types, 5, 0, 0, destroy_code, 5);
    const uint16_t debug_commit = helper(types, 5, 0, 0, commit_code, 6);
    CHECK(load(), "a debug package loads");
    call(debug_build, 0, 0);
    call(debug_destroy, 0, 0);
    call(debug_commit, 0, 0);
    CHECK(s_status == ERB_ERROR_STALE_NODE, "a debug package stops on a stale handle");

    base()->flags = ERB_FLAG_DEBUG;
    const uint16_t before_build = helper(types, 5, 0, 0, build_code, 5);
    const uint16_t before_destroy = helper(types, 5, 0, 0, destroy_code, 5);
    const uint16_t before_stale = helper(types, 5, 0, 0, build_before_code, 8);
    CHECK(load(), "a debug package loads");
    call(before_build, 0, 0);
    call(before_destroy, 0, 0);
    call(before_stale, 0, 0);
    CHECK(s_status == ERB_ERROR_STALE_NODE, "a debug package stops on a BUILD before a stale handle");
}

/** @brief A helper that scrolls the root to y 250, keeping x, then gives field @p field of where it is. */
static uint16_t scroll_helper(uint8_t field)
{
    const uint8_t types[] = {ERB_TYPE_NODE,
                             ERB_TYPE_PAIR,
                             ERB_TYPE_FLOAT,
                             ERB_TYPE_FLOAT,
                             ERB_TYPE_FLOAT,
                             ERB_TYPE_FLOAT,
                             ERB_TYPE_FLOAT,
                             ERB_TYPE_FLOAT};
    const uint32_t code[] = {
        OP_ABX(LOADK, 2, add_const(NAN)),
        OP_ABX(LOADK, 3, add_const(250.0f)),
        OP_ABX(GET64, 0, SLOT_ROOT),
        OP_ABC(SCROLL, 0, 2, 3),
        OP_ABC(SCROLLAT, 0, 4, 0),
        OP_ABC(RET, 4u + field, 0, 0),
    };
    return helper(types, 8, 0, ERB_TYPE_FLOAT, code, 6);
}

static void test_scroll(void)
{
    base();
    uint16_t fields[4];
    for (uint8_t field = 0; field < 4; field++)
    {
        fields[field] = scroll_helper(field);
    }
    CHECK(load(), "loads");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    CHECK(as_float(call(fields[1], 0, 0)) == 0.0f && as_float(call(fields[3], 0, 0)) == 0.0f,
          "SCROLLAT on a node that doesn't scroll reads zeros");

    /* A scroller whose content is 200 px taller than it. */
    root->type = ER_NODE_SCROLL_VIEW;
    root->scroll_content_width = root->computed.width;
    root->scroll_content_height = (int16_t)(root->computed.height + 200);
    CHECK(as_float(call(fields[1], 0, 0)) == 200.0f, "SCROLL clamps to the range, and SCROLLAT reads where it landed");
    CHECK(as_float(call(fields[0], 0, 0)) == 0.0f, "an axis given NaN stays where it is");
    CHECK(as_float(call(fields[2], 0, 0)) == 0.0f && as_float(call(fields[3], 0, 0)) == 200.0f,
          "with the largest offset on each axis");

    /* SCROLLE eases there over the frames that follow. */
    er_scroll_view_scroll_to(root, 0.0f, 0.0f, false);
    base();
    const uint8_t types[] = {ERB_TYPE_NODE, ERB_TYPE_PAIR, ERB_TYPE_FLOAT, ERB_TYPE_FLOAT};
    const uint32_t ease[] = {
        OP_ABX(LOADK, 2, add_const(NAN)),
        OP_ABX(LOADK, 3, add_const(150.0f)),
        OP_ABX(GET64, 0, SLOT_ROOT),
        OP_ABC(SCROLLE, 0, 2, 3),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t eased = helper(types, 4, 0, 0, ease, 5);
    CHECK(load(), "loads");
    root = slot_node(SLOT_ROOT, 0);
    root->type = ER_NODE_SCROLL_VIEW;
    root->scroll_content_width = root->computed.width;
    root->scroll_content_height = (int16_t)(root->computed.height + 200);
    call(eased, 0, 0);
    ERScrollOffset offset = {0};
    er_scroll_view_get_offset(root, &offset);
    CHECK(s_status == ERB_OK && offset.y == 0.0f, "SCROLLE leaves the content where it is");
    er_tick(100);
    er_scroll_view_get_offset(root, &offset);
    CHECK(offset.y > 0.0f && offset.y < 150.0f, "it eases toward the offset");
    er_tick(400);
    er_scroll_view_get_offset(root, &offset);
    CHECK(offset.y == 150.0f, "and rests on it");
    root->type = ER_NODE_VIEW;
}

/**
 * @brief Adds a timing animation on the node in SLOT_ROOT, and a helper that starts it.
 *
 * @return The helper's function index.
 */
static uint16_t node_animation(void)
{
    s_package_spec.anims[2] = (TAnim){
        ERB_ANIMATION_TIMING, ER_EASE_LINEAR, 0, SLOT_ROOT, PROP_OPACITY, 0, 0, 50, 0, FLOAT_ONE_BITS, {0, 0, 0, 0}};
    s_package_spec.anim_count = 3;
    static const uint8_t types[] = {ERB_TYPE_ANIMATION};
    static const uint32_t start[] = {
        OP_ABX(ASTART, 0, 2), ERB_PACK16(FUNCTION_DONE, ERB_NO_REGISTER), OP_ABC(RET, 0, 0, 0)};
    return helper(types, 1, 0, 0, start, 3);
}

static void test_stale_animation_target(void)
{
    static const uint8_t types[] = {ERB_TYPE_NODE, ERB_TYPE_PAIR};
    static const uint32_t destroy_code[] = {
        OP_ABX(GET64, 0, SLOT_ROOT),
        OP_ABC(DESTROY, 0, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };

    base();
    uint16_t start = node_animation();
    uint16_t destroy = helper(types, 2, 0, 0, destroy_code, 3);
    CHECK(load(), "a release package loads");
    call(destroy, 0, 0);
    call(start, 0, 0);
    CHECK(s_status == ERB_OK && erb_running() && strstr(s_log, "animation not started") != NULL,
          "a release package skips an animation of a destroyed node and reports it");

    base()->flags = ERB_FLAG_DEBUG;
    start = node_animation();
    destroy = helper(types, 2, 0, 0, destroy_code, 3);
    CHECK(load(), "a debug package loads");
    call(destroy, 0, 0);
    call(start, 0, 0);
    CHECK(s_status == ERB_ERROR_STALE_NODE && !erb_running(),
          "a debug package stops on an animation of a destroyed node");

    /* A node with no handle yet is not stale: only the report, even in a debug package. */
    base()->flags = ERB_FLAG_DEBUG;
    s_package_spec.nodes[0].handle = ERB_NONE;
    start = node_animation();
    CHECK(load(), "a debug package with an empty handle loads");
    call(start, 0, 0);
    CHECK(s_status == ERB_OK && erb_running() && strstr(s_log, "animation not started") != NULL,
          "an animation of a node with no handle yet is only reported");
}

static void test_vectors(void)
{
    /* The vector node keeps its handle where the root's was, and its tape has a gradient. */
    base()->nodes[0].handle = ERB_NONE;
    s_package_spec.nodes[3].handle = SLOT_ROOT;
    s_package_spec.gradients[0] = (TGradient){ER_GRADIENT_LINEAR, 2, 0, 0.0f, 0.0f, 10.0f, 0.0f, 0.0f};
    s_package_spec.gradient_count = 1;
    s_package_spec.stops[0] = (TStop){COLOR_WHITE, 0.0f};
    s_package_spec.stops[1] = (TStop){COLOR_BLACK, 1.0f};
    s_package_spec.stop_count = 2;
    s_package_spec.tapes[0].gradient_count = 1;
    const uint32_t four = add_const(4.0f);
    const uint32_t wide = add_const(2.5f);
    s_package_spec.const32[s_package_spec.const32_count] = COLOR_BLUE;
    const uint32_t blue = s_package_spec.const32_count++;
    const uint8_t types[] = {ERB_TYPE_NODE, ERB_TYPE_PAIR, ERB_TYPE_FLOAT, ERB_TYPE_INT};
    const uint32_t own_code[] = {
        OP_ABX(GET64, 0, SLOT_ROOT),
        OP_ABX(VTAPE, 0, 0),
        OP_ABX(LOADK, 2, four),
        OP_ABX(VSET, 2, 6),
        OP_ABX(LOADK, 3, blue),
        OP_ABC(VPAINT, 3, 0, ERB_VECTOR_PAINT_FILL),
        OP_ABC(VGRAD, 3, 0, ERB_VECTOR_GRADIENT_STOPS + 2u),
        OP_ABX(LOADK, 2, wide),
        OP_ABC(VPAINT, 2, 0, ERB_VECTOR_PAINT_STROKE_WIDTH),
        OP_ABC(VGRAD, 2, 0, ERB_VECTOR_GRADIENT_BX),
        OP_ABX(VCOMMITP, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t own_function = helper(types, 4, 0, 0, own_code, 12);
    const uint32_t tape_code[] = {
        OP_ABX(GET64, 0, SLOT_ROOT),
        OP_ABX(VTAPE, 0, 0),
        OP_ABX(LOADK, 3, blue),
        OP_ABC(VPAINT, 3, 0, ERB_VECTOR_PAINT_FILL),
        OP_ABX(VCOMMIT, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t tape_paints = helper(types, 4, 0, 0, tape_code, 6);
    CHECK(load(), "loads");

    const ERNode* node = slot_node(SLOT_ROOT, 0);
    int count = 0;
    CHECK(node && er_vector_slot_paints(node->vector_slot, &count)[0].fill == COLOR_WHITE,
          "a tape binding commits the tape's own paints");
    call(own_function, 0, 0);
    const float* tape = er_vector_slot_ops(node->vector_slot, &count);
    const ERVectorPaint* paint = er_vector_slot_paints(node->vector_slot, &count);
    const ERVectorGradient* gradient = er_vector_slot_grads(node->vector_slot, &count);
    CHECK(s_status == ERB_OK && tape[6] == 4.0f, "VSET writes a float of the scratch");
    CHECK(paint[0].fill == COLOR_BLUE && paint[0].stroke_width == 2.5f, "VPAINT sets the scratch's paint fields");
#if ERUI_GRADIENT
    CHECK(count == 1 && gradient[0].stops[1].color == COLOR_BLUE && gradient[0].bx == 2.5f
              && gradient[0].stops[0].color == COLOR_WHITE,
          "VGRAD sets the scratch's gradient fields, and VTAPE loaded the rest");
#else
    (void)gradient; /* the engine keeps gradients only when it draws them */
#endif
    call(tape_paints, 0, 0);
    tape = er_vector_slot_ops(node->vector_slot, &count);
    CHECK(s_status == ERB_OK && tape[6] == 10.0f
              && er_vector_slot_paints(node->vector_slot, &count)[0].fill == COLOR_WHITE,
          "VCOMMIT commits the tape's own paints");

    /* A package's keyboard loads and is let go of with the app. */
    base()->has_keyboard = true;
    s_package_spec.keyboard.colors[1] = COLOR_BLUE;
    CHECK(load(), "a package with a keyboard loads");
    erb_unload();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Events, inputs and updates
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief An update that writes the count into the label whenever bit 0 is dirty. */
static void count_to_label_update(void)
{
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint32_t code[] = {
        OP_ABX(JDIRTY, 0, 1),
        1u,
        OP_ABC(RET, 0, 0, 0),
        OP_ABX(GET32, 0, SLOT_COUNT),
        OP_ABC(FMTI, 0, 0, 0),
        OP_ABX(FMTSET, 0, SLOT_LABEL),
        OP_ABC(RET, 0, 0, 0),
    };
    tpkg_set_code(&s_package_spec, FUNCTION_UPDATE, types, 1, code, 7);
}

static void test_events_and_inputs(void)
{
    base();
    count_to_label_update();
    CHECK(load(), "loads");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "5") == 0, "the first update gives every state-driven value");

    fire(slot_node(SLOT_ROOT, 0), ER_EVENT_PRESS);
    CHECK(slot_int(SLOT_COUNT) == 12, "a press runs its handler, which calls a helper");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "12") == 0, "then the update re-sets what read the changed slot");

    const int steps = erb_input_find("steps");
    CHECK(steps == 0 && erb_input_find("nope") == -1, "inputs are found by name");
    CHECK(erb_input_set_int(steps, 40) && slot_int(SLOT_COUNT) == 40, "a host input sets its slot");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "40") == 0, "and runs the update");
    CHECK(!erb_input_set_float(steps, 1.0f), "an input of another type is refused");

    const uint8_t types[] = {ERB_TYPE_INT64, ERB_TYPE_PAIR};
    const uint32_t code[] = {OP_ABC(DATENOW, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
    base();
    const uint16_t date = helper(types, 2, 0, ERB_TYPE_INT64, code, 2);
    CHECK(load(), "loads");
    erb_set_wall_clock(1700000000000LL);
    CHECK(call64(date, 0, 0) >= 1700000000000LL, "DATENOW reads the wall clock");
}

#if ERB_DEBUG_TRACE_ENTRIES
/** @brief The entry counted @p number in the debugger's trace. */
static const ErbDebugTraceEntry* trace_entry(uint32_t number)
{
    return &erb_debug.trace->entries[number % erb_debug.trace->capacity];
}

/** @brief The number of the first entry of @p kind from @p number on, or UINT32_MAX when there is none. */
static uint32_t trace_find(uint32_t number, uint8_t kind, uint16_t subject)
{
    for (; number < erb_debug.trace->written; number++)
    {
        if (trace_entry(number)->kind == kind && trace_entry(number)->subject == subject)
        {
            return number;
        }
    }
    return UINT32_MAX;
}

static int32_t trace_int(const uint8_t* value)
{
    int32_t number;
    memcpy(&number, value, sizeof(number));
    return number;
}
#endif

static void test_native_events(void)
{
    /* sensors.reading's handler sets the count to its int while its bool is true. */
    base();
    count_to_label_update();
    TPkg* package = &s_package_spec;
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "sensors.reading";
    package->strings[package->string_count++] = "v:ib";
    package->strings[package->string_count++] = "sensors.post";
    package->strings[package->string_count++] = "v:";
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_BOOL};
        const uint32_t code[] = {OP_ABX(JF, 1, 1), OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        const uint16_t handler = tpkg_function(package, ERB_FUNCTION_KIND_NATIVE_EVENT, 2, 0, types, 2, code, 3);
        package->native_events[package->native_event_count++] = (TNativeEvent){name, 1, (uint16_t)(name + 1), handler};
    }
    package->imports[package->import_count++] = (TImport){(uint16_t)(name + 2), 1, (uint16_t)(name + 3)};
    const uint32_t post_code[] = {OP_ABX(CALLN, 0, 1), OP_ABC(RET, 0, 0, 0)};
    const uint16_t post = helper(NULL, 0, 0, 0, post_code, 2);

    CHECK(!erb_native_post(NATIVE_READING, NULL), "a post with no app running is refused");
    CHECK(load(), "loads");
    const int32_t seven[2] = {7, 1};
#if ERB_DEBUG_TRACE_ENTRIES
    const uint32_t posted = erb_debug.trace->written;
#endif
    CHECK(erb_native_post(NATIVE_READING, seven), "a post is taken");
    CHECK(slot_int(SLOT_COUNT) == 7, "its handler runs with its values");
#if ERB_DEBUG_TRACE_ENTRIES
    CHECK(trace_entry(posted)->kind == ERB_DEBUG_TRACE_EVENT && trace_entry(posted)->subject == ERB_DEBUG_TRACE_HANDLER
              && trace_entry(posted)->function == package->native_events[0].function
              && trace_find(posted, ERB_DEBUG_TRACE_EVENT, ERB_DEBUG_TRACE_UPDATE) == UINT32_MAX,
          "the trace starts the post's event with its handler, and keeps its update under it");
#endif
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "7") == 0, "then the update");
    const int32_t nine[2] = {9, 0};
    CHECK(erb_native_post(NATIVE_READING, nine) && slot_int(SLOT_COUNT) == 7, "the handler reads its bool");
    const int32_t eleven[2] = {11, 5};
    CHECK(erb_native_post(NATIVE_READING, eleven) && slot_int(SLOT_COUNT) == 11, "any nonzero cell is true");

    CHECK(erb_native_post(NATIVE_IDLE, NULL), "an event nothing subscribes to is taken, and dropped");
    CHECK(!erb_native_post(0, seven), "a native function isn't posted");
    CHECK(!erb_native_post(99, seven) && !erb_native_post(-1, seven), "nor an index past the natives");
    CHECK(!erb_native_post(NATIVE_READING, NULL), "nor an event with values but none given");

    s_posted_inside = true;
    call(post, 0, 0);
    CHECK(s_status == ERB_OK && !s_posted_inside, "a post from inside a native call is refused");
    CHECK(slot_int(SLOT_COUNT) == 11, "and runs nothing");

    /* A handler that faults stops the app, as any other does. */
    {
        const uint32_t trap[] = {OP_ABX(TRAP, 0, STRING_BOOM)};
        const TFunction keep = package->functions[package->native_events[0].function];
        tpkg_set_code(
            package, package->native_events[0].function, package->types + keep.types, keep.registers, trap, 1);
    }
    CHECK(load(), "loads");
    CHECK(erb_native_post(NATIVE_READING, seven) && !erb_running(), "a handler's fault stops the app");
    CHECK(erb_last_error()->status == ERB_ERROR_TRAP, "with its reason");
}

static void test_native_values(void)
{
    base();
    TPkg* package = &s_package_spec;
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "text.length";
    package->strings[package->string_count++] = "i:s";
    package->strings[package->string_count++] = "text.greet";
    package->strings[package->string_count++] = "s:s";
    package->strings[package->string_count++] = "text.long";
    package->strings[package->string_count++] = "s:";
    package->strings[package->string_count++] = "clock.shift";
    package->strings[package->string_count++] = "l:il";
    package->strings[package->string_count++] = "text.named";
    package->strings[package->string_count++] = "v:sl";
    const uint16_t length = (uint16_t)package->import_count;
    for (uint16_t index = 0; index < 4; index++)
    {
        package->imports[package->import_count++] =
            (TImport){(uint16_t)(name + 2 * index), 1, (uint16_t)(name + 2 * index + 1)};
    }
    const uint16_t greet = (uint16_t)(length + 1);
    const uint16_t long_text = (uint16_t)(length + 2);
    const uint16_t shift = (uint16_t)(length + 3);

    /* greet("bob") into the label's buffer, then its length. */
    const uint8_t greet_types[] = {ERB_TYPE_STRING, ERB_TYPE_STRING, ERB_TYPE_INT};
    const uint32_t greet_code[] = {
        OP_ABX(LOADS, 0, shared_string("bob")),
        OP_ABX(CALLNS, 0, greet),
        SLOT_LABEL,
        OP_ABX(CALLN, 1, length),
        OP_ABC(RET, 2, 0, 0),
    };
    const uint16_t greeting = helper(greet_types, 3, 0, ERB_TYPE_INT, greet_code, 5);
    const uint8_t long_types[] = {ERB_TYPE_STRING};
    const uint32_t long_code[] = {OP_ABX(CALLNS, 0, long_text), SLOT_LABEL, OP_ABC(RET, 0, 0, 0)};
    const uint16_t cut = helper(long_types, 1, 0, 0, long_code, 3);
    /* shift(3, big): the int64 starts on register 2, past a gap; the cells have none. */
    const uint8_t shift_types[] = {
        ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT64, ERB_TYPE_PAIR};
    const uint32_t shift_code[] = {
        OP_ABX(LOADI, 0, 3),
        OP_ABX(GET64, 2, SLOT_BIG),
        OP_ABX(CALLN, 0, shift),
        OP_ABC(RET, 4, 0, 0),
    };
    const uint16_t shifted = helper(shift_types, 6, 0, ERB_TYPE_INT64, shift_code, 4);
    /* text.named's handler keeps its int64 and the string's length, then the string, read after that call. */
    {
        const uint8_t types[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR};
        const uint32_t code[] = {
            OP_ABX(SET64, 2, SLOT_BIG),
            OP_ABX(CALLN, 0, length),
            OP_ABX(SET32, 1, SLOT_COUNT),
            OP_ABX(SETS, 0, SLOT_LABEL),
            OP_ABC(RET, 0, 0, 0),
        };
        const uint16_t handler = tpkg_function(package, ERB_FUNCTION_KIND_NATIVE_EVENT, 4, 0, types, 4, code, 5);
        package->native_events[package->native_event_count++] =
            (TNativeEvent){(uint16_t)(name + 8), 1, (uint16_t)(name + 9), handler};
    }

    CHECK(load(), "loads");
    CHECK(call(greeting, 0, 0) == 6, "a string argument is read in place, and a result read back by another call");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "hi bob") == 0, "a string result is copied into its buffer");
    CHECK(erb_native_texts_held() == 0u, "and the call lets go of its strings");
    call(cut, 0, 0);
    CHECK(s_status == ERB_OK && strcmp((const char*)slot(SLOT_LABEL), "longer than fif") == 0,
          "a string result past its buffer's cap is cut short");
    CHECK(strstr(s_log, "cut short") != NULL, "and reported");
    CHECK(call64(shifted, 0, 0) == 1234567890123LL + 3000, "an int64 passes as two cells, low word first");

    int32_t values[3];
    values[0] = erb_native_text("posted");
    erb_native_set_int64(values + 1, -5000000000LL);
    CHECK(erb_native_post(NATIVE_TEXT_NAMED, values), "an event with a string and an int64 is taken");
    int64_t big;
    memcpy(&big, slot(SLOT_BIG), sizeof(big));
    CHECK(big == -5000000000LL, "its handler reads the int64 past the gap");
    CHECK(slot_int(SLOT_COUNT) == 6, "and the string, through a call");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "posted") == 0, "which leaves the event's string as it was");
    CHECK(erb_native_texts_held() == 0u, "and the post lets go of it");
    values[0] = erb_native_text("refused");
    erb_unload();
    CHECK(!erb_native_post(NATIVE_TEXT_NAMED, values) && erb_native_texts_held() == 0u,
          "a refused post lets go of its strings too");
}

static void test_native_records(void)
{
    base();
    TPkg* package = &s_package_spec;
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "geo.move";
    package->strings[package->string_count++] = "{x:i,y:i}:{x:i,y:i}i";
    package->strings[package->string_count++] = "geo.fix";
    package->strings[package->string_count++] = "{name:s,at:l,ok:b}:";
    package->strings[package->string_count++] = "geo.found";
    package->strings[package->string_count++] = "v:{name:s,at:l}i";
    const uint16_t move = (uint16_t)package->import_count;
    package->imports[package->import_count++] = (TImport){name, 1, (uint16_t)(name + 1)};
    const uint16_t fix = (uint16_t)package->import_count;
    package->imports[package->import_count++] = (TImport){(uint16_t)(name + 2), 1, (uint16_t)(name + 3)};

    /* move({x: 1, y: 2}, 5): the record's fields, then the step, then the result's fields after them. */
    const uint8_t move_types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
    uint32_t move_code[] = {
        OP_ABX(LOADI, 0, 1),
        OP_ABX(LOADI, 1, 2),
        OP_ABX(LOADI, 2, 5),
        OP_ABX(CALLN, 0, move),
        OP_ABC(RET, 3, 0, 0),
    };
    const uint16_t moved_x = helper(move_types, 5, 0, ERB_TYPE_INT, move_code, 5);
    move_code[4] = OP_ABC(RET, 4, 0, 0);
    const uint16_t moved_y = helper(move_types, 5, 0, ERB_TYPE_INT, move_code, 5);
    /* fix(): its string copied into the label's buffer, its int64 past a gap, then its bool. */
    const uint8_t fix_types[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_BOOL};
    const uint32_t fix_code[] = {
        OP_ABX(CALLNS, 0, fix),
        SLOT_LABEL,
        OP_ABX(SET64, 2, SLOT_BIG),
        OP_ABC(RET, 4, 0, 0),
    };
    const uint16_t fixed = helper(fix_types, 5, 0, ERB_TYPE_BOOL, fix_code, 4);
    /* geo.found's handler keeps the record's string and int64, and the int after it. */
    {
        const uint8_t types[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT};
        const uint32_t code[] = {
            OP_ABX(SETS, 0, SLOT_LABEL),
            OP_ABX(SET64, 2, SLOT_BIG),
            OP_ABX(SET32, 4, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        const uint16_t handler = tpkg_function(package, ERB_FUNCTION_KIND_NATIVE_EVENT, 5, 0, types, 5, code, 4);
        package->native_events[package->native_event_count++] =
            (TNativeEvent){(uint16_t)(name + 4), 1, (uint16_t)(name + 5), handler};
    }

    CHECK(load(), "loads");
    CHECK(call(moved_x, 0, 0) == 6 && call(moved_y, 0, 0) == 12,
          "a record goes as its fields, and comes back in the registers after the arguments");
    CHECK(call(fixed, 0, 0) == 1, "a record's bool is 0 or 1");
    int64_t big;
    memcpy(&big, slot(SLOT_BIG), sizeof(big));
    CHECK(big == 6000000000LL, "its int64 lands past the gap");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "fix") == 0, "and its string in the call's buffer");
    CHECK(erb_native_texts_held() == 0u, "and the call lets go of its strings");

    int32_t values[4];
    values[0] = erb_native_text("found");
    erb_native_set_int64(values + 1, -7);
    values[3] = 42;
    CHECK(erb_native_post(NATIVE_GEO_FOUND, values), "an event with a record is taken");
    memcpy(&big, slot(SLOT_BIG), sizeof(big));
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "found") == 0 && big == -7 && slot_int(SLOT_COUNT) == 42,
          "its handler reads the record's fields and the value after them");
}

static void test_optional_modules(void)
{
    /* Module 0, wifi, is missing its method; module 1 is sensors.scale, which the firmware has. */
    base();
    TPkg* package = &s_package_spec;
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "wifi.connect";
    package->strings[package->string_count++] = "i:i";
    package->strings[package->string_count++] = "sensors.scale";
    package->strings[package->string_count++] = "f:i";
    package->strings[package->string_count++] = "sensors.idle";
    package->strings[package->string_count++] = "v:";
    package->imports[package->import_count++] = (TImport){name, 1, (uint16_t)(name + 1), 1};
    package->imports[package->import_count++] = (TImport){(uint16_t)(name + 2), 1, (uint16_t)(name + 3), 2};
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(LOADI, 0, 99), OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        const uint16_t handler = tpkg_function(package, ERB_FUNCTION_KIND_NATIVE_EVENT, 0, 0, types, 1, code, 3);
        package->native_events[package->native_event_count++] =
            (TNativeEvent){(uint16_t)(name + 4), 1, (uint16_t)(name + 5), handler, 1};
    }
    const uint8_t avail_types[] = {ERB_TYPE_BOOL};
    const uint32_t wifi_code[] = {OP_ABX(AVAIL, 0, 0), OP_ABC(RET, 0, 0, 0)};
    const uint32_t sensors_code[] = {OP_ABX(AVAIL, 0, 1), OP_ABC(RET, 0, 0, 0)};
    const uint16_t wifi = helper(avail_types, 1, 0, ERB_TYPE_BOOL, wifi_code, 2);
    const uint16_t sensors = helper(avail_types, 1, 0, ERB_TYPE_BOOL, sensors_code, 2);
    const uint8_t call_types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t connect_code[] = {OP_ABX(CALLN, 0, 1), OP_ABC(RET, 1, 0, 0)};
    const uint16_t connect = helper(call_types, 2, 1, ERB_TYPE_INT, connect_code, 2);

    CHECK(load(), "a package whose optional module is missing loads");
    CHECK(call(wifi, 0, 0) == 0, "AVAIL says the missing module isn't there");
    CHECK(call(sensors, 0, 0) == 1, "and the one the firmware has is");
    CHECK(erb_native_post(NATIVE_IDLE, NULL) && slot_int(SLOT_COUNT) != 99,
          "a missing module's event the firmware has never runs its handler");
    call(connect, 1, 0);
    CHECK(s_status == ERB_ERROR_IMPORT && g_erb.error.name && strcmp(g_erb.error.name, "wifi.connect") == 0,
          "a call to a missing module stops the app, naming it");
}

/** @brief A press handler reads where on its node the press is, which may be past its edge. */
static void test_press_location(void)
{
    base();
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t code[] = {
        OP_ABC(EVT, 0, ERB_EVENT_FIELD_LOCATION_X, 0),
        OP_ABC(EVT, 1, ERB_EVENT_FIELD_LOCATION_Y, 0),
        OP_ABX(LOADI, 2, 100),
        OP_ABC(MUL, 0, 0, 2),
        OP_ABC(ADD, 0, 0, 1),
        OP_ABX(SET32, 0, SLOT_COUNT),
        OP_ABC(RET, 0, 0, 0),
    };
    tpkg_set_code(&s_package_spec, FUNCTION_PRESS, types, 3, code, 7);
    CHECK(load(), "loads");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    EREventData data;
    memset(&data, 0, sizeof(data));
    data.location_x = 37;
    data.location_y = 9;
    root->events[ER_EVENT_PRESS].callback(root, &data, root->events[ER_EVENT_PRESS].user_data);
    CHECK(slot_int(SLOT_COUNT) == 3709, "a press handler reads where on its node the press landed");
    data.location_x = -3;
    data.location_y = 4;
    root->events[ER_EVENT_PRESS].callback(root, &data, root->events[ER_EVENT_PRESS].user_data);
    CHECK(slot_int(SLOT_COUNT) == -296, "and a point past the node's edge, in its hit slop");
}

/** @brief Runs a function that takes a time in ms and gives back an int. */
static int32_t call_at(uint16_t function, int64_t epoch_ms)
{
    return call(function, (int32_t)(uint32_t)epoch_ms, (int32_t)((uint64_t)epoch_ms >> 32));
}

static void test_random_and_dates(void)
{
    base();
    const uint8_t random_types[] = {ERB_TYPE_FLOAT};
    const uint32_t random_code[] = {OP_ABC(RANDOM, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
    const uint16_t random = helper(random_types, 1, 0, ERB_TYPE_FLOAT, random_code, 2);
    const uint8_t part_types[] = {ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT};
    uint32_t part_code[ER_DATE_PART_COUNT_][2];
    uint16_t parts[ER_DATE_PART_COUNT_];
    for (uint32_t part = 0; part < ER_DATE_PART_COUNT_; part++)
    {
        part_code[part][0] = OP_ABC(DATEPART, 2, 0, part);
        part_code[part][1] = OP_ABC(RET, 2, 0, 0);
        parts[part] = helper(part_types, 3, 2, ERB_TYPE_INT, part_code[part], 2);
    }
    CHECK(load(), "loads");

    float first[8];
    erb_seed_random(1234u);
    bool in_range = true;
    bool varies = false;
    for (uint32_t draw = 0; draw < 8u; draw++)
    {
        const int32_t cell = call(random, 0, 0);
        memcpy(&first[draw], &cell, sizeof(cell));
        in_range = in_range && first[draw] >= 0.0f && first[draw] < 1.0f;
        varies = varies || first[draw] != first[0];
    }
    CHECK(in_range && varies, "RANDOM gives floats from 0 up to 1 that differ");
    erb_seed_random(1234u);
    bool repeats = true;
    for (uint32_t draw = 0; draw < 8u; draw++)
    {
        repeats = repeats && call(random, 0, 0) == bits(first[draw]);
    }
    CHECK(repeats, "the same seed gives the same numbers");
    erb_seed_random(0u);
    CHECK(call(random, 0, 0) != call(random, 0, 0), "a zero seed still moves on");

    /* 2023-11-14 22:13:20 UTC, a Tuesday. */
    const int64_t evening = 1700000000000LL;
    CHECK(call_at(parts[ER_DATE_HOURS], evening) == 22 && call_at(parts[ER_DATE_MINUTES], evening) == 13
              && call_at(parts[ER_DATE_SECONDS], evening) == 20,
          "DATEPART reads the time of day");
    CHECK(call_at(parts[ER_DATE_DAY], evening) == 2 && call_at(parts[ER_DATE_DATE], evening) == 14
              && call_at(parts[ER_DATE_MONTH], evening) == 10 && call_at(parts[ER_DATE_FULL_YEAR], evening) == 2023,
          "and the weekday, day, month and year");
    erb_set_time_zone(120);
    CHECK(call_at(parts[ER_DATE_HOURS], evening) == 0 && call_at(parts[ER_DATE_DAY], evening) == 3
              && call_at(parts[ER_DATE_DATE], evening) == 15,
          "a time zone ahead of UTC moves the date on");
    erb_set_time_zone(-7 * 60 - 30);
    CHECK(call_at(parts[ER_DATE_HOURS], evening) == 14 && call_at(parts[ER_DATE_MINUTES], evening) == 43,
          "one behind UTC by a half hour moves the minutes too");
    erb_set_time_zone(0);
    /* 2024-02-29 12:00:00 UTC, a Thursday. */
    const int64_t leap_day = 1709208000000LL;
    CHECK(call_at(parts[ER_DATE_DATE], leap_day) == 29 && call_at(parts[ER_DATE_MONTH], leap_day) == 1
              && call_at(parts[ER_DATE_DAY], leap_day) == 4,
          "a leap day");
    CHECK(call_at(parts[ER_DATE_FULL_YEAR], -1) == 1969 && call_at(parts[ER_DATE_MONTH], -1) == 11
              && call_at(parts[ER_DATE_DATE], -1) == 31 && call_at(parts[ER_DATE_HOURS], -1) == 23
              && call_at(parts[ER_DATE_SECONDS], -1) == 59 && call_at(parts[ER_DATE_DAY], -1) == 3,
          "a time before the epoch");
    CHECK(call_at(parts[ER_DATE_FULL_YEAR], 0) == 1970 && call_at(parts[ER_DATE_DAY], 0) == 4, "the epoch");
    call_at(parts[ER_DATE_FULL_YEAR], INT64_MAX);
    call_at(parts[ER_DATE_FULL_YEAR], INT64_MIN);
    CHECK(s_status == ERB_OK, "the furthest times are read without a fault");
}

static void test_queries(void)
{
    base();
    /* Says yes while no finger is down. */
    const uint8_t types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t code[] = {
        OP_ABC(EVT, 1, ERB_EVENT_FIELD_TOUCHES, 0),
        OP_ABX(LOADI, 2, 0),
        OP_ABC(EQ, 0, 1, 2),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t query = tpkg_function(
        &s_package_spec, ERB_FUNCTION_KIND_QUERY + ER_QUERY_START_SHOULD_SET, 0, ERB_TYPE_BOOL, types, 3, code, 4);
    s_package_spec.bindings[3] = s_package_spec.bindings[0];
    s_package_spec.bindings[4] = (TBinding){ERB_BIND_QUERY, ER_QUERY_START_SHOULD_SET, query};
    s_package_spec.binding_count = 5;
    s_package_spec.nodes[0].bindings = 3;
    s_package_spec.nodes[0].binding_count = 2;
    CHECK(load(), "loads");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    EREventData data;
    memset(&data, 0, sizeof(data));
    const ERResponderQueryHandler* handler = &root->queries[ER_QUERY_START_SHOULD_SET];
    CHECK(handler->callback && handler->callback(root, &data, handler->user_data),
          "a responder query answers from its function");
}

#if ERB_DEBUG_TRACE_ENTRIES
/** @brief The debugger's trace keeps each event's handler, the states it set, the passes, nodes and effects. */
static void test_debug_trace(void)
{
    const ErbDebugTrace* trace = erb_debug.trace;
    base();
    count_to_label_update();
    CHECK(load(), "loads");
    CHECK(trace->entry_bytes == sizeof(ErbDebugTraceEntry) && trace->capacity == ERB_DEBUG_TRACE_ENTRIES,
          "the trace says its size");
    CHECK(trace->writing == trace->written, "and no entry is being written between events");
    CHECK(trace_entry(0)->kind == ERB_DEBUG_TRACE_EVENT && trace_entry(0)->subject == ERB_DEBUG_TRACE_LOAD,
          "a load starts it again");

    const uint32_t press = trace->written;
    fire(slot_node(SLOT_ROOT, 0), ER_EVENT_PRESS);
    const ErbDebugTraceEntry* event = trace_entry(press);
    CHECK(event->kind == ERB_DEBUG_TRACE_EVENT && event->subject == ERB_DEBUG_TRACE_HANDLER
              && event->function == FUNCTION_PRESS,
          "a press starts its event with its handler");
    const uint32_t count = trace_find(press, ERB_DEBUG_TRACE_STATE, SLOT_COUNT);
    CHECK(count != UINT32_MAX && trace_int(trace_entry(count)->before) == 5
              && trace_int(trace_entry(count)->after) == 12 && trace_entry(count)->function != ERB_NONE,
          "the state it set, with the old and new value and the instruction");
    const uint32_t pass = trace_find(count, ERB_DEBUG_TRACE_PASS, 1u);
    const uint32_t label = trace_find(press, ERB_DEBUG_TRACE_STATE, SLOT_LABEL);
    CHECK(pass != UINT32_MAX && label > pass && trace_entry(label)->function == FUNCTION_UPDATE,
          "then the update pass, and what it set");
    CHECK(memcmp(trace_entry(label)->before, "5", 2) == 0 && memcmp(trace_entry(label)->after, "12", 3) == 0,
          "a string's text is kept");

    const uint32_t input = trace->written;
    CHECK(erb_input_set_int(erb_input_find("steps"), 40), "an input is set");
    CHECK(trace_entry(input)->kind == ERB_DEBUG_TRACE_EVENT && trace_entry(input)->subject == ERB_DEBUG_TRACE_INPUT,
          "an input starts its event");
    CHECK(trace_entry(input + 1u)->kind == ERB_DEBUG_TRACE_STATE && trace_entry(input + 1u)->function == ERB_NONE
              && trace_int(trace_entry(input + 1u)->after) == 40,
          "with the firmware's write");
    CHECK(trace_find(input + 1u, ERB_DEBUG_TRACE_EVENT, ERB_DEBUG_TRACE_UPDATE) == UINT32_MAX,
          "and its update is part of that event");

    /* One post to a native event two components subscribe to is one event, the second handler inside it. */
    base();
    count_to_label_update();
    {
        TPkg* package = &s_package_spec;
        const uint16_t name = (uint16_t)package->string_count;
        package->strings[package->string_count++] = "sensors.reading";
        package->strings[package->string_count++] = "v:ib";
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_BOOL};
        const uint32_t code[] = {OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        for (uint32_t subscriber = 0; subscriber < 2u; subscriber++)
        {
            const uint16_t handler = tpkg_function(package, ERB_FUNCTION_KIND_NATIVE_EVENT, 2, 0, types, 2, code, 2);
            package->native_events[package->native_event_count++] =
                (TNativeEvent){name, 1, (uint16_t)(name + 1), handler};
        }
    }
    CHECK(load(), "loads");
    const uint32_t post = trace->written;
    const int32_t reading[2] = {9, 1};
    CHECK(erb_native_post(NATIVE_READING, reading), "a post is taken");
    const uint32_t second = trace_find(post, ERB_DEBUG_TRACE_SUBSCRIBER, 0u);
    CHECK(trace_entry(post)->kind == ERB_DEBUG_TRACE_EVENT && second != UINT32_MAX
              && trace_entry(second)->function == s_package_spec.native_events[1].function
              && trace_find(post + 1u, ERB_DEBUG_TRACE_EVENT, ERB_DEBUG_TRACE_HANDLER) == UINT32_MAX
              && trace_find(post, ERB_DEBUG_TRACE_EVENT, ERB_DEBUG_TRACE_UPDATE) == UINT32_MAX
              && trace_find(second, ERB_DEBUG_TRACE_PASS, 1u) != UINT32_MAX,
          "the second subscriber's handler runs inside the first's event, and the update after both");

    /* A commit is kept when it changes the node. */
    base();
    const uint8_t types[] = {ERB_TYPE_FLOAT, ERB_TYPE_INT, ERB_TYPE_NODE, ERB_TYPE_PAIR};
    const uint32_t angle = add_const(45.0f);
    const uint32_t code[] = {
        OP_ABX(LOADK, 0, angle),
        OP_ABX(PROPS, 0, ERB_NONE),
        OP_ABX(PSETF, 0, PROP_ROTATE_Z),
        OP_ABX(GET64, 2, SLOT_ROOT),
        OP_ABC(COMMIT, 2, 0, 0),
        OP_ABC(RET, 0, 0, 0),
    };
    const uint16_t rotate = helper(types, 4, 0, 0, code, 6);
    CHECK(load(), "loads");
    const uint32_t first = trace->written;
    call(rotate, 0, 0);
    const ErbDebugTraceEntry* node = trace_entry(first);
    const ERNodeRef root = er_node_ref(slot_node(SLOT_ROOT, 0));
    CHECK(trace->written == first + 1u && node->kind == ERB_DEBUG_TRACE_NODE && node->row == ERB_DEBUG_TRACE_PROPS
              && node->subject == root.tag && node->extra == root.serial && node->offset == 4u,
          "a node whose props change is kept, with the commit's place");
    call(rotate, 0, 0);
    CHECK(trace->written == first + 1u, "one whose props stay is not");

    /* An update loop's last entries are its effect, the state it sets, and the fault. */
    base();
    {
        const uint32_t update[] = {
            OP_ABX(JDIRTY, 0, 1),
            1u,
            OP_ABC(RET, 0, 0, 0),
            OP_ABX(EFFECT, 0, FUNCTION_EFFECT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_UPDATE, NULL, 0, update, 5);
        const uint8_t effect_types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t effect[] = {
            OP_ABX(GET32, 0, SLOT_COUNT),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(SET32, 0, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_EFFECT, effect_types, 2, effect, 5);
    }
    CHECK(!load(), "a loop is a fault");
    const uint32_t last = trace->written - 1u;
    CHECK(trace->written > trace->capacity, "that fills the ring");
    CHECK(trace_entry(last)->kind == ERB_DEBUG_TRACE_FAULT && trace_entry(last)->subject == ERB_ERROR_UPDATE_LOOP,
          "the fault is the last entry, and stays once the app is torn down");
    CHECK(trace_entry(last - 2u)->kind == ERB_DEBUG_TRACE_EFFECT && trace_entry(last - 2u)->function == FUNCTION_EFFECT
              && trace_entry(last - 1u)->kind == ERB_DEBUG_TRACE_STATE && trace_entry(last - 1u)->subject == SLOT_COUNT
              && trace_entry(last - 1u)->offset == 3u,
          "after the effect and its write");
    CHECK(trace_entry(last - 3u)->kind == ERB_DEBUG_TRACE_PASS && trace_entry(last - 3u)->subject == 50u,
          "in the last pass");
}
#endif

/** @brief Commits as a firmware's frames do, until none is due now. */
static void paint_until_waiting(void)
{
    for (int frame = 0; frame < 16 && erb_next_frame_ms() == 0u; frame++)
    {
        er_commit();
    }
}

static void test_timers_and_effects(void)
{
    base();
    {
        const uint8_t types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t boot[] = {
            OP_ABX(LOADI, 0, 1),
            OP_ABX(SET32, 0, SLOT_READY),
            OP_ABX(LOADI, 2, 100),
            OP_ABC(TSTART, 1, 2, 1),
            FUNCTION_TIMER,
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, types, 3, boot, 6);
        const uint8_t timer_types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t timer[] = {
            OP_ABX(GET32, 0, SLOT_COUNT),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(SET32, 0, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_TIMER, timer_types, 2, timer, 5);
    }
    CHECK(load(), "loads");
    CHECK(erb_next_frame_ms() == 0u, "a frame is due while the first paint waits");
    paint_until_waiting();
    CHECK(erb_next_frame_ms() == 100u, "then when the timer is");
    erb_tick(40);
    CHECK(erb_next_frame_ms() == 60u, "which counts down");
    erb_tick(60);
    paint_until_waiting();
    CHECK(erb_next_frame_ms() == 100u, "and starts again once it has fired");
    erb_tick(50);
    erb_tick(50);
    erb_tick(100);
    CHECK(slot_int(SLOT_COUNT) == 8, "a repeating timer fires every interval");
    *erb_debug.halted = true;
    erb_tick(1000);
    CHECK(slot_int(SLOT_COUNT) == 8, "the tick after a debugger's halt counts no time");
    erb_tick(100);
    CHECK(slot_int(SLOT_COUNT) > 8, "the tick after that counts its time");

    /* TSTOP stops every timer that runs a function. */
    base();
    {
        const uint8_t types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t boot[] = {
            OP_ABX(LOADI, 2, 100),
            OP_ABC(TSTART, 1, 2, 1),
            FUNCTION_TIMER,
            OP_ABC(TSTART, 1, 2, 0),
            FUNCTION_TIMER,
            OP_ABX(TSTOP, 0, FUNCTION_TIMER),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, types, 3, boot, 7);
        const uint8_t timer_types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t timer[] = {
            OP_ABX(GET32, 0, SLOT_COUNT),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(SET32, 0, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_TIMER, timer_types, 2, timer, 5);
    }
    CHECK(load(), "loads");
    const int32_t before_stop = slot_int(SLOT_COUNT);
    erb_tick(100);
    erb_tick(100);
    CHECK(slot_int(SLOT_COUNT) == before_stop, "TSTOP stops a function's timers, repeating or not");

    /* A mount effect: queued by the boot function, run after the first update. */
    base();
    {
        const uint32_t boot[] = {OP_ABX(EFFECT, 0, FUNCTION_EFFECT), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, NULL, 0, boot, 2);
        const uint8_t types[] = {ERB_TYPE_STRING};
        const uint32_t effect[] = {OP_ABX(LOADS, 0, STRING_ON), OP_ABX(SETS, 0, SLOT_LABEL), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, FUNCTION_EFFECT, types, 1, effect, 3);
    }
    CHECK(load(), "loads");
    CHECK(strcmp((const char*)slot(SLOT_LABEL), "on") == 0, "a mount effect runs at load");

    /* An effect that keeps setting what its update depends on is an update loop. */
    base();
    {
        const uint32_t update[] = {
            OP_ABX(JDIRTY, 0, 1),
            1u,
            OP_ABC(RET, 0, 0, 0),
            OP_ABX(EFFECT, 0, FUNCTION_EFFECT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_UPDATE, NULL, 0, update, 5);
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t effect[] = {
            OP_ABX(GET32, 0, SLOT_COUNT),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(SET32, 0, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_EFFECT, types, 2, effect, 5);
    }
    CHECK(!load() && s_error.status == ERB_ERROR_UPDATE_LOOP, "more than 50 update passes is a fault");
    CHECK(s_error.function == FUNCTION_EFFECT && s_error.offset == 3u, "at the effect's write to the state");
    CHECK(!erb_running() && er_node_in_use_count() == 0, "and the app is torn down");
    CHECK(er_error_screen_active(), "for the error screen");

    /* An update that keeps setting its own state has no effect to name. */
    base();
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t update[] = {
            OP_ABX(GET32, 0, SLOT_COUNT),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(SET32, 0, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_UPDATE, types, 2, update, 5);
    }
    CHECK(!load() && s_error.status == ERB_ERROR_UPDATE_LOOP, "an update that sets its own state is a fault too");
    CHECK(s_error.function == ERB_NONE, "with no function");

    /* An effect that changed a state once isn't named for a loop the update then runs alone. */
    base();
    {
        const uint32_t boot[] = {OP_ABX(EFFECT, 0, FUNCTION_EFFECT), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, NULL, 0, boot, 2);
        const uint8_t effect_types[] = {ERB_TYPE_INT};
        const uint32_t effect[] = {OP_ABX(LOADI, 0, 100), OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, FUNCTION_EFFECT, effect_types, 1, effect, 3);
        const uint8_t update_types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_BOOL};
        const uint32_t update[] = {
            OP_ABX(GET32, 0, SLOT_COUNT),
            OP_ABX(LOADI, 1, 100),
            OP_ABC(LT, 2, 0, 1),
            OP_ABX(JT, 2, 3),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(SET32, 0, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_UPDATE, update_types, 3, update, 8);
    }
    CHECK(!load() && s_error.status == ERB_ERROR_UPDATE_LOOP, "an update that loops after an effect is a fault");
    CHECK(s_error.function == ERB_NONE, "with no function either");

    /* An effect that queues itself without changing a state never reaches an update pass. */
    base();
    {
        const uint32_t boot[] = {OP_ABX(EFFECT, 0, FUNCTION_EFFECT), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, NULL, 0, boot, 2);
        const uint32_t effect[] = {OP_ABX(EFFECT, 0, FUNCTION_EFFECT), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, FUNCTION_EFFECT, NULL, 0, effect, 2);
    }
    CHECK(!load() && s_error.status == ERB_ERROR_UPDATE_LOOP, "an effect that keeps queuing itself is a fault");
    CHECK(!erb_running() && er_error_screen_active(), "and the app stops on the error screen");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Animations
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_animations(void)
{
    base();
    const uint16_t press = FUNCTION_PRESS;
    {
        const uint8_t types[] = {ERB_TYPE_ANIMATION};
        const uint32_t start[] = {OP_ABX(ASTART, 0, 0),
                                  ERB_PACK16(FUNCTION_DONE, ERB_NO_REGISTER),
                                  OP_ABX(SET32, 0, SLOT_ANIMATION),
                                  OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, press, types, 1, start, 4);
        const uint8_t done_types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT};
        const uint32_t done[] = {
            OP_ABC(EVT, 0, ERB_EVENT_FIELD_FINISHED, 0),
            OP_ABX(LOADI, 1, 100),
            OP_ABX(JF, 0, 1),
            OP_ABX(LOADI, 1, 200),
            OP_ABX(SET32, 1, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_DONE, done_types, 2, done, 6);
        /* A long press stops it. */
        const uint8_t stop_types[] = {ERB_TYPE_ANIMATION};
        const uint32_t stop[] = {OP_ABX(GET32, 0, SLOT_ANIMATION), OP_ABC(ASTOP, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
        const uint16_t stop_function =
            tpkg_function(&s_package_spec, ER_EVENT_LONG_PRESS, 0, 0, stop_types, 1, stop, 3);
        s_package_spec.bindings[3] = s_package_spec.bindings[0];
        s_package_spec.bindings[4] = (TBinding){ERB_BIND_EVENT, ER_EVENT_LONG_PRESS, stop_function};
        s_package_spec.binding_count = 5;
        s_package_spec.nodes[0].bindings = 3;
        s_package_spec.nodes[0].binding_count = 2;
    }
    s_package_spec.has_debug = false;
    CHECK(load(), "loads");
    ERNode* root = slot_node(SLOT_ROOT, 0);
    uint32_t fade;
    memcpy(&fade, slot(SLOT_FADE), sizeof(fade));

    fire(root, ER_EVENT_PRESS);
    CHECK(slot_int(SLOT_ANIMATION) != 0, "ASTART gives a handle");
    for (int step = 0; step < 4; step++)
    {
        er_tick(40);
    }
    CHECK(er_animation_value_get((ERAnimationValueHandle)fade) == 1.0f,
          "a sequence's timing leaf drives the animated value");
    CHECK(slot_int(SLOT_COUNT) == 200, "the completion function runs, finished");

    er_animation_value_set((ERAnimationValueHandle)fade, 0.0f);
    fire(root, ER_EVENT_PRESS);
    er_tick(20);
    fire(root, ER_EVENT_LONG_PRESS);
    CHECK(slot_int(SLOT_COUNT) == 100, "ASTOP runs the completion function, not finished");
    for (int step = 0; step < 4; step++)
    {
        er_tick(40);
    }
    CHECK(slot_int(SLOT_COUNT) == 100, "and nothing of the stopped tree runs on");
    CHECK(erb_running(), "the app runs on");

    /* A parallel group of a delay and a timing: done when both are, and not finished once the timing stops. */
    base();
    {
        s_package_spec.anims[2] = (TAnim){ERB_ANIMATION_PARALLEL, 0, 0, ERB_NONE, 0, 3, 2, 0, 0, 0, {0, 0, 0, 0}};
        s_package_spec.anims[3] = (TAnim){ERB_ANIMATION_TIMING, 0, 0, ERB_NONE, 0, 0, 0, 200, 0, 0, {0, 0, 0, 0}};
        s_package_spec.anims[4] =
            (TAnim){ERB_ANIMATION_TIMING, ER_EASE_LINEAR, 0, SLOT_FADE, 0, 0, 0, 50, 0, FLOAT_ONE_BITS, {0, 0, 0, 0}};
        s_package_spec.anim_count = 5;
        const uint8_t types[] = {ERB_TYPE_ANIMATION};
        const uint32_t start[] = {
            OP_ABX(ASTART, 0, 2), ERB_PACK16(FUNCTION_DONE, ERB_NO_REGISTER), OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, press, types, 1, start, 3);
        const uint8_t done_types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT};
        const uint32_t done[] = {
            OP_ABC(EVT, 0, ERB_EVENT_FIELD_FINISHED, 0),
            OP_ABX(LOADI, 1, 100),
            OP_ABX(JF, 0, 1),
            OP_ABX(LOADI, 1, 200),
            OP_ABX(SET32, 1, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_DONE, done_types, 2, done, 6);
    }
    s_package_spec.has_debug = false;
    CHECK(load(), "a parallel group loads");
    root = slot_node(SLOT_ROOT, 0);
    memcpy(&fade, slot(SLOT_FADE), sizeof(fade));
    fire(root, ER_EVENT_PRESS);
    for (int step = 0; step < 5; step++)
    {
        er_tick(20);
        erb_tick(20);
    }
    CHECK(slot_int(SLOT_COUNT) == 5, "the group waits for its delay after the timing ends");
    for (int step = 0; step < 6; step++)
    {
        er_tick(20);
        erb_tick(20);
    }
    CHECK(slot_int(SLOT_COUNT) == 200, "and is done, finished, once both are");

    er_animation_value_set((ERAnimationValueHandle)fade, 0.0f);
    fire(root, ER_EVENT_PRESS);
    er_tick(20);
    erb_tick(20);
    er_animation_value_set((ERAnimationValueHandle)fade, 0.5f);
    CHECK(slot_int(SLOT_COUNT) == 100, "a stopped child ends it at once, not finished, before its delay is up");

    /* A stagger of a timing and a sequence: the timing stopped ends it as not finished at once, and the sequence
       still takes its turn. */
    base();
    {
        s_package_spec.anims[2] = (TAnim){ERB_ANIMATION_STAGGER, 0, 0, ERB_NONE, 0, 3, 2, 100, 0, 0, {0, 0, 0, 0}};
        s_package_spec.anims[3] =
            (TAnim){ERB_ANIMATION_TIMING, ER_EASE_LINEAR, 0, SLOT_FADE, 0, 0, 0, 50, 0, FLOAT_ONE_BITS, {0, 0, 0, 0}};
        s_package_spec.anims[4] = (TAnim){ERB_ANIMATION_SEQUENCE, 0, 0, ERB_NONE, 0, 5, 1, 0, 0, 0, {0, 0, 0, 0}};
        s_package_spec.anims[5] = s_package_spec.anims[3];
        s_package_spec.anim_count = 6;
        const uint8_t types[] = {ERB_TYPE_ANIMATION};
        const uint32_t start[] = {OP_ABX(ASTART, 0, 2),
                                  ERB_PACK16(FUNCTION_DONE, ERB_NO_REGISTER),
                                  OP_ABX(SET32, 0, SLOT_ANIMATION),
                                  OP_ABC(RET, 0, 0, 0)};
        tpkg_set_code(&s_package_spec, press, types, 1, start, 4);
        const uint8_t done_types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT};
        const uint32_t done[] = {
            OP_ABC(EVT, 0, ERB_EVENT_FIELD_FINISHED, 0),
            OP_ABX(LOADI, 1, 100),
            OP_ABX(JF, 0, 1),
            OP_ABX(LOADI, 1, 200),
            OP_ABX(SET32, 1, SLOT_COUNT),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_DONE, done_types, 2, done, 6);
    }
    s_package_spec.has_debug = false;
    CHECK(load(), "a stagger group loads");
    root = slot_node(SLOT_ROOT, 0);
    memcpy(&fade, slot(SLOT_FADE), sizeof(fade));
    er_animation_value_set((ERAnimationValueHandle)fade, 0.0f);
    fire(root, ER_EVENT_PRESS);
    er_tick(20);
    erb_tick(20);
    er_animation_value_set((ERAnimationValueHandle)fade, 0.5f);
    CHECK(slot_int(SLOT_COUNT) == 100, "a stagger's stopped child ends it at once, not finished");
    for (int step = 0; step < 10; step++)
    {
        er_tick(20);
        erb_tick(20);
    }
    CHECK(er_animation_value_get((ERAnimationValueHandle)fade) == 1.0f, "and its other child still takes its turn");
    for (int press_count = 0; press_count < 3; press_count++)
    {
        fire(root, ER_EVENT_PRESS);
        for (int step = 0; step < 10; step++)
        {
            er_tick(20);
            erb_tick(20);
        }
    }
    CHECK(slot_int(SLOT_ANIMATION) != 0 && slot_int(SLOT_COUNT) == 200,
          "its entries are free once every child is done");

    /* An interpolated binding maps the value onto the prop. */
    base();
    s_package_spec.bindings[3] = s_package_spec.bindings[0];
    s_package_spec.bindings[4] = (TBinding){ERB_BIND_INTERPOLATED, PROP_ROTATE_Z, 0};
    s_package_spec.binding_count = 5;
    s_package_spec.nodes[0].bindings = 3;
    s_package_spec.nodes[0].binding_count = 2;
    s_package_spec.has_debug = false;
    CHECK(load(), "an interpolated binding loads");
    memcpy(&fade, slot(SLOT_FADE), sizeof(fade));
    er_animation_value_set((ERAnimationValueHandle)fade, 0.5f);
    CHECK(slot_node(SLOT_ROOT, 0)->transform_rotate_z == 45.0f, "and drives its prop through the interpolation");
    er_animation_value_set((ERAnimationValueHandle)fade, 3.0f);
    CHECK(slot_node(SLOT_ROOT, 0)->transform_rotate_z == 90.0f, "clamped past its range");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Faults and reloads
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_faults(void)
{
    base();
    {
        const uint32_t trap[] = {OP_ABX(TRAP, 0, STRING_BOOM)};
        const TFunction keep = s_package_spec.functions[FUNCTION_PRESS];
        tpkg_set_code(&s_package_spec, FUNCTION_PRESS, s_package_spec.types + keep.types, keep.registers, trap, 1);
    }
    CHECK(load(), "loads");
    fire(slot_node(SLOT_ROOT, 0), ER_EVENT_PRESS);
    CHECK(!erb_running(), "a TRAP stops the app");
    erb_tick(0);
    const ErbError* error = erb_last_error();
    CHECK(error->status == ERB_ERROR_TRAP && error->name && strcmp(error->name, "boom") == 0, "with the trap's reason");
    CHECK(error->file && strcmp(error->file, "App.jsx") == 0 && error->line == 41, "and the source line");
    CHECK(er_error_screen_active(), "the next tick shows the error screen");
    CHECK(strcmp(s_log, "ERB: fault: app stopped: boom at App.jsx:41\n") == 0, "and logs the fault, once");
    CHECK(load() && !er_error_screen_active(), "and a good load takes it down");

    /* A timer that can run past the budget is counted, and stopped when it does. */
    base();
    {
        const uint8_t types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t boot[] = {
            OP_ABX(LOADI, 2, 10),
            OP_ABC(TSTART, 1, 2, 0),
            FUNCTION_TIMER,
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, types, 3, boot, 4);
        const uint8_t loop_types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t loop[] = {
            OP_ABX(LOOPSET, 0, 1000),
            OP_ABX(LOOPSET, 1, 1000),
            OP_ABX(LOADI, 2, 1),
            OP_ABX(LOOP, 1, -2),
            OP_ABX(LOOP, 0, -4),
            OP_ABC(RET, 0, 0, 0),
        };
        tpkg_set_code(&s_package_spec, FUNCTION_TIMER, loop_types, 3, loop, 6);
    }
    s_config.budget = 5000;
    CHECK(load(), "loads");
    erb_tick(10);
    CHECK(!erb_running() && erb_last_error()->status == ERB_ERROR_BUDGET, "running out of budget stops the app");
    CHECK(strncmp(s_log, "ERB: fault: instruction budget exceeded ", 40) == 0 && strchr(s_log, '\n') != NULL
              && strchr(s_log, '\n')[1] == '\0',
          "and the timer's fault is logged with where it stopped");
    CHECK(er_error_screen_active(), "with the error screen up");
}

static void test_reload(void)
{
    base();
    CHECK(load(), "loads");
    CHECK(er_node_in_use_count() == 4, "four nodes");
    s_package_spec.major = ERB_FORMAT_MAJOR + 1u;
    static uint32_t bad[TEST_PACKAGE_WORDS];
    const uint32_t bad_length = tpkg_build(&s_package_spec, (uint8_t*)bad);
    ErbError error;
    CHECK(!erb_load(bad, bad_length, &s_config, &error) && error.status == ERB_ERROR_NEWER_FORMAT,
          "a package that fails verification is refused");
    CHECK(erb_running() && er_node_in_use_count() == 4, "and the running app is left as it was");
    s_package_spec.major = ERB_FORMAT_MAJOR;
    CHECK(load(), "a good package replaces it");
    CHECK(er_node_in_use_count() == 4, "with no nodes left over");
    erb_unload();
    CHECK(!erb_running() && er_node_in_use_count() == 0, "unloading tears everything down");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Mutations
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Nothing a package holds can crash the host: bytes of the baseline are flipped (and the container
 *        re-sealed, so they get past the CRC), and every mutant that verifies is loaded and driven.
 */
static void test_mutations(void)
{
    base();
    const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    static uint32_t mutant[TEST_PACKAGE_WORDS];
    uint32_t seed = 1u;
    uint32_t verified = 0;
    for (int iteration = 0; iteration < 3000; iteration++)
    {
        memcpy(mutant, s_package, length);
        uint8_t* bytes = (uint8_t*)mutant;
        for (int flip = 0; flip < 3; flip++)
        {
            seed = seed * 1103515245u + 12345u;
            bytes[12u + (seed >> 8) % (length - 12u)] ^= (uint8_t)(1u << ((seed >> 4) & 7u));
        }
        tb_put32(bytes + 8, er_crc32(bytes + 12, length - 12u));
        ErbError error;
        if (!erb_load(mutant, length, &s_config, &error))
        {
            continue;
        }
        verified++;
        ERNode* root = slot_node(SLOT_ROOT, 0);
        for (int event = 0; root && event < ER_EVENT_TYPE_COUNT_; event++)
        {
            if (root->events[event].callback)
            {
                fire(root, (EREventType)event);
            }
        }
        erb_tick(100);
        er_tick(100);
        erb_input_set_int(0, (int32_t)seed);
        erb_unload();
    }
    CHECK(verified > 0u, "some mutants verify, and run without crashing the host");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Main
 ---------------------------------------------------------------------------------------------------------------------*/

static void null_fill(uint32_t argb, int x, int y, int width, int height, void* context)
{
    (void)argb, (void)x, (void)y, (void)width, (void)height, (void)context;
}

static void null_copy(const void* source, int stride, int x, int y, int width, int height, void* context)
{
    (void)source;
    (void)stride;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)context;
}

int main(void)
{
    ERBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = null_fill;
    backend.copy_rect = null_copy;
    er_set_backend(&backend);

    test_screen();
    test_screen_from_display();
    test_screen_resize();
    test_screen_resize_refused();
    test_int_arithmetic();
    test_int64_arithmetic();
    test_float_rules();
    test_loops_and_calls();
    test_callbacks();
    test_native_events();
    test_native_values();
    test_native_records();
    test_optional_modules();
    test_text();
    test_integer_text();
    test_fixed_text();
    test_log();
#if ERB_DEBUG_LOG_BYTES
    test_debug_log();
#endif
    test_string_helpers();
    test_lists();
    test_split();
    test_props();
    test_templates();
    test_scroll();
    test_stale_animation_target();
    test_vectors();
    test_events_and_inputs();
    test_press_location();
    test_random_and_dates();
    test_queries();
    test_timers_and_effects();
#if ERB_DEBUG_TRACE_ENTRIES
    test_debug_trace();
#endif
    test_animations();
    test_faults();
    test_reload();
    test_mutations();

    if (s_failed)
    {
        return 1;
    }
    printf("All %d Flow B VM checks passed\n", s_checked);
    return 0;
}
