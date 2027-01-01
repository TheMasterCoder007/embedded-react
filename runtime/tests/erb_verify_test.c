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
 * One test per verifier rule (website/docs/internals/flow-b-packages.md, "Verifier rules"): the baseline
 * package passes, and a package that breaks one rule is rejected with that rule's reason.
 */

#include "er_date.h"
#include "er_host.h"
#include "erb_internal.h"
#include "erb_package.h"

#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Harness
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_failed = 0;
static int s_checked = 0;

static uint32_t s_package[TEST_PACKAGE_WORDS];
static uint32_t s_arena[TEST_ARENA_WORDS];
static TPkg s_package_spec;
static ErbConfig s_config;
static ErbProgram s_program;

static bool sensors_read(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = arguments[0] + 1;
    return true;
}

static const ErbNative s_natives[] = {{"sensors.read", 1, "i:i", sensors_read}, {"sensors.reading", 1, "v:ib", NULL}};

/** @brief The baseline package and a config it fits. */
static TPkg* base(void)
{
    tpkg_base(&s_package_spec);
    memset(&s_config, 0, sizeof(s_config));
    s_config.arena = s_arena;
    s_config.arena_bytes = sizeof(s_arena);
    s_config.screen_width = TPKG_SCREEN;
    s_config.screen_height = TPKG_SCREEN;
    s_config.natives = s_natives;
    s_config.native_count = 2;
    return &s_package_spec;
}

static ErbError verify_bytes(const void* bytes, size_t length, bool* ok)
{
    ErbError error;
    *ok = erb_verify(bytes, length, &s_config, &s_program, &error);
    return error;
}

static void expect(ErbStatus expected, const char* what, int line)
{
    const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    bool ok;
    const ErbError error = verify_bytes(s_package, length, &ok);
    s_checked++;
    const bool pass = expected == ERB_OK ? ok : (!ok && error.status == expected);
    if (!pass)
    {
        printf("FAIL line %d (%s): expected %s, got %s (%s)\n",
               line,
               what,
               erb_status_name(expected),
               ok ? "ok" : erb_status_name(error.status),
               ok ? "" : error.detail);
        s_failed = 1;
    }
}

#define EXPECT(status, what) expect(status, what, __LINE__)

/** @brief A header flag bit no format version defines. */
#define UNKNOWN_FLAG 0x8000u

/* The image and font counts in an ERPK pack's header. */
#define TEST_IMAGE_COUNT_AT 8u
#define TEST_FONT_COUNT_AT 12u

/** @brief A slot flag bit no format version defines. */
#define UNKNOWN_SLOT_FLAG 0x80u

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

/** @brief Replaces a function's code, keeping its register types. */
static void set_code(uint16_t function, const uint32_t* code, uint32_t words)
{
    TFunction* record = &s_package_spec.functions[function];
    tpkg_set_code(&s_package_spec, function, s_package_spec.types + record->types, record->registers, code, words);
}

/** @brief Replaces a function's code and register types. */
static void
set_code_types(uint16_t function, const uint8_t* types, uint8_t registers, const uint32_t* code, uint32_t words)
{
    tpkg_set_code(&s_package_spec, function, types, registers, code, words);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Baseline
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_baseline_passes(void)
{
    base();
    EXPECT(ERB_OK, "the baseline package verifies");
    CHECK(s_program.function_count == 7u && s_program.slot_count == 11u, "the program's tables are found");
    CHECK(s_program.natives[0] == 0u, "the import resolves to the firmware's native");
    CHECK(s_program.counting[0] == 0u, "nothing in the baseline can exceed the budget");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Container
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_container(void)
{
    base();
    uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    ((uint8_t*)s_package)[length - 1u] ^= 0xFFu;
    bool ok;
    ErbError error = verify_bytes(s_package, length, &ok);
    CHECK(!ok && error.status == ERB_ERROR_CORRUPT, "a CRC mismatch is corrupt");

    length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    ((uint8_t*)s_package)[0] = 'X';
    error = verify_bytes(s_package, length, &ok);
    CHECK(!ok && error.status == ERB_ERROR_CORRUPT, "a bad magic is not a package");

    length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    static uint32_t shifted[TEST_PACKAGE_WORDS + 8];
    memcpy((uint8_t*)shifted + 2, s_package, length);
    error = verify_bytes((uint8_t*)shifted + 2, length, &ok);
    CHECK(!ok && error.status == ERB_ERROR_NOT_FLOW_B, "a container off 4-byte alignment is rejected");

    base()->tag = "v0.15.0";
    EXPECT(ERB_ERROR_NOT_FLOW_B, "a Flow A tag");
    base()->program_twice = true;
    EXPECT(ERB_ERROR_NOT_FLOW_B, "two program sections");

    bool ok_null;
    error = verify_bytes(NULL, 0, &ok_null);
    CHECK(!ok_null && error.status == ERB_ERROR_NO_PACKAGE, "no package");

    base()->extra_section_type = ER_SECTION_SIGNATURE + 1u;
    EXPECT(ERB_ERROR_NOT_FLOW_B, "a section type this runtime doesn't know");
}

/** @brief What the verify hook was last given, and what it answers. */
static struct
{
    size_t signature_length;
    uint8_t first_signed;
    void* context;
    bool answer;
    int calls;
} s_hook;

static bool hook(
    const uint8_t* signed_bytes, size_t signed_length, const uint8_t* signature, size_t signature_length, void* context)
{
    s_hook.signature_length = signature && signature[0] == 0x5Au ? signature_length : 0u;
    s_hook.first_signed = signed_length ? signed_bytes[0] : 0u;
    s_hook.context = context;
    s_hook.calls++;
    return s_hook.answer;
}

static void test_signature(void)
{
    base()->signature_length = 64u;
    EXPECT(ERB_OK, "a signed package, on a firmware with no hook");

    base()->signature_length = 64u;
    s_config.verify = hook;
    s_config.context = &s_hook;
    s_hook.answer = true;
    EXPECT(ERB_OK, "a signature the firmware's hook takes");
    CHECK(s_hook.calls == 1 && s_hook.signature_length == 64u && s_hook.context == &s_hook,
          "the hook is given the signature and the firmware's context");
    CHECK(s_hook.first_signed == 3u, "and the container from its tag's length");

    base()->signature_length = 64u;
    s_config.verify = hook;
    s_hook.answer = false;
    EXPECT(ERB_ERROR_SIGNATURE, "a signature the hook refuses");

    base();
    s_config.verify = hook;
    s_hook.answer = false;
    EXPECT(ERB_ERROR_SIGNATURE, "an unsigned package, on a firmware that takes only signed ones");
    CHECK(s_hook.signature_length == 0u, "the hook is told it has no signature");

    /* The hook runs before the package is checked: a malformed one doesn't reach the verifier. */
    base()->major = ERB_FORMAT_MAJOR + 1u;
    s_config.verify = hook;
    s_hook.answer = false;
    EXPECT(ERB_ERROR_SIGNATURE, "a refused package that is also malformed");

    base()->signature_length = 64u;
    s_package_spec.signature_early = true;
    s_hook.calls = 0;
    s_config.verify = hook;
    s_hook.answer = true;
    EXPECT(ERB_ERROR_CORRUPT, "a signature section the program follows");
    CHECK(s_hook.calls == 0, "which the hook isn't asked about");

    base()->signature_length = 64u;
    s_package_spec.signature_unaligned = true;
    EXPECT(ERB_ERROR_NOT_FLOW_B, "a signature section that doesn't start 4-aligned");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Header, panel and needs
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_header(void)
{
    base()->major = ERB_FORMAT_MAJOR + 1u;
    EXPECT(ERB_ERROR_NEWER_FORMAT, "a newer format major");
    base()->minor = ERB_FORMAT_MINOR + 1u;
    EXPECT(ERB_ERROR_NEWER_FORMAT, "a newer format minor");
    base()->flags = UNKNOWN_FLAG;
    EXPECT(ERB_ERROR_NEWER_FORMAT, "an unknown flag bit");
    base()->abi = ER_ABI + 1u;
    EXPECT(ERB_ERROR_ENGINE_ABI, "an engine ABI past the firmware's");
    base()->abi = ER_ABI_MIN - 1u;
    EXPECT(ERB_ERROR_ENGINE_ABI, "an engine ABI older than the firmware runs");
}

static void test_panel_and_needs(void)
{
    base();
    s_config.screen_width = 320;
    EXPECT(ERB_ERROR_NO_PANEL, "no panel for the screen size");

    base();
    s_config.arena_bytes = 600;
    const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    bool ok;
    const ErbError error = verify_bytes(s_package, length, &ok);
    CHECK(!ok && error.status == ERB_ERROR_TOO_BIG && error.resource == ERB_RESOURCE_ARENA && error.needed == 692u
              && error.available == 600u,
          "an arena that doesn't fit, with the amounts");

    base()->panels[0].node_count = ERUI_MAX_NODES + 1u;
    EXPECT(ERB_ERROR_TOO_BIG, "more nodes than the pool");
    base();
    s_config.node_count = 4;
    EXPECT(ERB_ERROR_TOO_BIG, "more nodes than the firmware allows");
    base()->needs[0].amount = 10000u;
    EXPECT(ERB_ERROR_TOO_BIG, "more animated values than the engine has");
    base()->needs[0].resource = 99u;
    EXPECT(ERB_ERROR_TOO_BIG, "an unknown resource");
    base()->needs[0].resource = ERB_RESOURCE_FONTS;
    EXPECT(ERB_ERROR_TOO_BIG, "fonts with no font storage");
    static ErAssetsStorage no_array = {NULL, 1, 0};
    s_config.fonts = &no_array;
    EXPECT(ERB_ERROR_TOO_BIG, "font storage with a count but no array");
    ERPoolLimits limits;
    er_pool_limits(&limits);
    TPkg* bindings_package = base();
    bindings_package->needs[2] = (TNeed){ERB_RESOURCE_VALUE_BINDINGS, limits.value_bindings};
    bindings_package->need_count = 3;
    EXPECT(ERB_OK, "as many bindings on one value as the engine holds");
    bindings_package->needs[2].amount = limits.value_bindings + 1u;
    {
        const uint32_t binding_length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool binding_ok;
        const ErbError binding_error = verify_bytes(s_package, binding_length, &binding_ok);
        CHECK(!binding_ok && binding_error.status == ERB_ERROR_TOO_BIG
                  && binding_error.resource == ERB_RESOURCE_VALUE_BINDINGS
                  && binding_error.available == limits.value_bindings,
              "more bindings on one value than the engine holds, with the amounts");
    }
    base()->needs[1].resource = ERB_RESOURCE_ANIMATION_VALUES;
    EXPECT(ERB_ERROR_TABLE, "a resource needed twice");
    base()->needs[0].amount = 0u;
    EXPECT(ERB_ERROR_STATE, "more animated value slots than the needs declare");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tables
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_directory(void)
{
    base()->misalign_tables = true;
    EXPECT(ERB_ERROR_TABLE, "tables off 4-byte alignment");
    base()->overlap_tables = true;
    EXPECT(ERB_ERROR_TABLE, "two tables overlapping");
    base()->omit[ERB_TABLE_CODE] = true;
    EXPECT(ERB_ERROR_TABLE, "a required table missing");
    base()->extra_table_id = 99u;
    EXPECT(ERB_ERROR_TABLE, "an unknown table id");
    base()->extra_table_id = ERB_TABLE_STRINGS;
    EXPECT(ERB_ERROR_TABLE, "a table listed twice");
    base()->extra_table_id = ERB_TABLE_STRINGS;
    s_package_spec.extra_table_panel = 1u;
    EXPECT(ERB_ERROR_TABLE, "a table for a panel the package doesn't declare");
}

/** @brief Adds a second panel, the first one 80 px wider. */
static TPkg* two_panels(void)
{
    base();
    s_package_spec.panels[1] = s_package_spec.panels[0];
    s_package_spec.panels[1].width = TPKG_SCREEN + 80u;
    s_package_spec.panel_count = 2;
    return &s_package_spec;
}

static void test_panel_tables(void)
{
    two_panels()->per_panel = true;
    EXPECT(ERB_OK, "each panel's own tables, stored once");
    two_panels()->per_panel = true;
    s_config.screen_width = TPKG_SCREEN + 80u;
    EXPECT(ERB_OK, "the second panel's tables");

    /* Another panel's table is skipped, and only this panel's must not overlap. */
    two_panels()->extra_table_id = ERB_TABLE_STRINGS;
    s_package_spec.extra_table_panel = 1u;
    EXPECT(ERB_OK, "a table for another panel");
    two_panels()->extra_table_id = ERB_TABLE_STRINGS;
    s_package_spec.extra_table_panel = 1u;
    s_config.screen_width = TPKG_SCREEN + 80u;
    EXPECT(ERB_ERROR_TABLE, "a panel's table beside the shared one");
    two_panels()->per_panel = true;
    s_package_spec.extra_table_id = ERB_TABLE_CODE;
    s_package_spec.extra_table_panel = 0u;
    EXPECT(ERB_ERROR_TABLE, "a table listed twice for one panel");
    two_panels()->per_panel = true;
    s_package_spec.omit[ERB_TABLE_CODE] = true;
    s_package_spec.extra_table_id = ERB_TABLE_CODE;
    s_package_spec.extra_table_panel = 1u;
    EXPECT(ERB_ERROR_TABLE, "a required table only another panel has");
    two_panels()->panel_field_zero = true;
    s_config.screen_width = TPKG_SCREEN + 80u;
    EXPECT(ERB_ERROR_TABLE, "panel 0's tables only, on the second panel");
}

/** @brief A check that passes on a panel at least arg wide: WIDTH, PUSHI, GE, END. */
#define WIDE_CHECK(width)                                                                                              \
    ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_PUSHI | ((uint32_t)(width) << 8), ERB_CHECK_OP_GE, ERB_CHECK_OP_END

/** @brief The base package with @p words as its only check. */
static TPkg* checked(const uint32_t* words, uint32_t count)
{
    base();
    s_package_spec.check_words = words;
    s_package_spec.check_word_count = count;
    s_package_spec.panel_checks[0] = 0u;
    return &s_package_spec;
}

static void test_layout_checks(void)
{
    /* The first panel whose check passes, on sizes no panel names. */
    static const uint32_t wide_then_any[] = {WIDE_CHECK(400)};
    two_panels();
    s_package_spec.check_words = wide_then_any;
    s_package_spec.check_word_count = 4u;
    s_package_spec.panel_checks[0] = 0u;
    s_package_spec.panel_checks[1] = ERB_CHECK_ALWAYS;
    s_config.screen_width = 500;
    EXPECT(ERB_OK, "the first layout whose check passes");
    CHECK(s_program.panel == 0u, "it is the first panel");
    two_panels();
    s_package_spec.check_words = wide_then_any;
    s_package_spec.check_word_count = 4u;
    s_package_spec.panel_checks[0] = 0u;
    s_package_spec.panel_checks[1] = ERB_CHECK_ALWAYS;
    s_package_spec.panels[0].node_count = ERUI_MAX_NODES + 1u;
    s_config.screen_width = 399;
    EXPECT(ERB_OK, "a layout too big for the firmware, on a screen that doesn't pick it");
    CHECK(s_program.panel == 1u, "it falls to the second panel");

    base();
    s_package_spec.panels[0].node_count = ERUI_MAX_NODES + 1u;
    s_package_spec.check_words = wide_then_any;
    s_package_spec.check_word_count = 4u;
    s_package_spec.panel_checks[0] = ERB_CHECK_ALWAYS;
    EXPECT(ERB_ERROR_TOO_BIG, "a layout too big for the firmware, on a screen that picks it");

    checked(wide_then_any, 4u);
    s_config.screen_width = 399;
    EXPECT(ERB_ERROR_NO_PANEL, "a screen no check passes");

    /* What the VM's arithmetic gives, through each kind of op. */
    static const uint32_t math[] = {
        ERB_CHECK_OP_WIDTH,
        ERB_CHECK_OP_PUSHI | (3u << 8),
        ERB_CHECK_OP_DIV,
        ERB_CHECK_OP_STORE | (5u << 8),
        ERB_CHECK_OP_LOAD | (5u << 8),
        ERB_CHECK_OP_MATH | ((uint32_t)ERB_MATH_FLOOR << 8),
        ERB_CHECK_OP_PUSHI | (2u << 8),
        ERB_CHECK_OP_MATH | ((uint32_t)ERB_MATH_MAX << 8),
        ERB_CHECK_OP_HEIGHT,
        ERB_CHECK_OP_PUSHI | (7u << 8),
        ERB_CHECK_OP_IDIV | ((uint32_t)ERB_CHECK_OP_IDIV_MOD << 8),
        ERB_CHECK_OP_ADD,
        ERB_CHECK_OP_PUSHK,
        0x00000000u,
        0x40590000u, /* 100.0 */
        ERB_CHECK_OP_EQ,
        ERB_CHECK_OP_NOT,
        ERB_CHECK_OP_NOT,
        ERB_CHECK_OP_PUSHI | (1u << 8),
        ERB_CHECK_OP_PUSHI,
        ERB_CHECK_OP_SELECT,
        ERB_CHECK_OP_END,
    };
    checked(math, sizeof(math) / sizeof(math[0]));
    s_config.screen_width = 297; /* 297 / 3 = 99 */
    s_config.screen_height = 8;  /* 8 % 7 = 1 */
    EXPECT(ERB_OK, "a check that works the size out");
    checked(math, sizeof(math) / sizeof(math[0]));
    s_config.screen_width = 300;
    s_config.screen_height = 8;
    EXPECT(ERB_ERROR_NO_PANEL, "the same check on a size it rejects");

    /* A malformed check fails the load, and never reads past its table. */
    static const uint32_t no_op[] = {0u};
    checked(no_op, 1u);
    EXPECT(ERB_ERROR_TABLE, "a check op of 0");
    static const uint32_t unknown[] = {ERB_CHECK_OP_COUNT_};
    checked(unknown, 1u);
    EXPECT(ERB_ERROR_TABLE, "an unknown check op");
    static const uint32_t underflow[] = {ERB_CHECK_OP_ADD};
    checked(underflow, 1u);
    EXPECT(ERB_ERROR_TABLE, "a check that pops an empty stack");
    static const uint32_t no_end[] = {ERB_CHECK_OP_WIDTH};
    checked(no_end, 1u);
    EXPECT(ERB_ERROR_TABLE, "a check that runs off its table");
    static const uint32_t cut_constant[] = {ERB_CHECK_OP_PUSHK, 0u};
    checked(cut_constant, 2u);
    EXPECT(ERB_ERROR_TABLE, "a constant cut off by the table's end");
    static const uint32_t far_local[] = {ERB_CHECK_OP_LOAD | (ERB_CHECK_LOCALS << 8), ERB_CHECK_OP_END};
    checked(far_local, 2u);
    EXPECT(ERB_ERROR_TABLE, "a local past the check's locals");
    static const uint32_t negative_local[] = {ERB_CHECK_OP_LOAD | 0xFFFFFF00u, ERB_CHECK_OP_END};
    checked(negative_local, 2u);
    EXPECT(ERB_ERROR_TABLE, "a negative local");
    static const uint32_t bad_math[] = {
        ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_MATH | ((uint32_t)ERB_MATH_COUNT_ << 8), ERB_CHECK_OP_END};
    checked(bad_math, 3u);
    EXPECT(ERB_ERROR_TABLE, "an unknown math function");
    static const uint32_t bad_division[] = {ERB_CHECK_OP_WIDTH,
                                            ERB_CHECK_OP_WIDTH,
                                            ERB_CHECK_OP_IDIV | ((uint32_t)ERB_CHECK_OP_IDIV_COUNT_ << 8),
                                            ERB_CHECK_OP_END};
    checked(bad_division, 4u);
    EXPECT(ERB_ERROR_TABLE, "an unknown division");
    static uint32_t deep[ERB_CHECK_STACK + 1u];
    for (uint32_t index = 0; index < ERB_CHECK_STACK + 1u; index++)
    {
        deep[index] = ERB_CHECK_OP_WIDTH;
    }
    checked(deep, ERB_CHECK_STACK + 1u);
    EXPECT(ERB_ERROR_TABLE, "a check that overflows its stack");
    static const uint32_t end_only[] = {ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_END};
    checked(end_only, 2u)->panel_checks[0] = 2u;
    EXPECT(ERB_ERROR_TABLE, "a panel's check past the table");
    checked(end_only, 2u)->omit[ERB_TABLE_CHECKS] = true;
    EXPECT(ERB_ERROR_TABLE, "a panel's check with no table");

    /* A later check counts too, whichever panel the screen picks. */
    static const uint32_t wide_then_malformed[] = {WIDE_CHECK(400), 0u};
    two_panels();
    s_package_spec.check_words = wide_then_malformed;
    s_package_spec.check_word_count = 5u;
    s_package_spec.panel_checks[0] = 0u;
    s_package_spec.panel_checks[1] = 4u;
    s_config.screen_width = 500;
    EXPECT(ERB_ERROR_TABLE, "a malformed check after the one that passes");
    two_panels();
    s_package_spec.check_words = wide_then_malformed;
    s_package_spec.check_word_count = 5u;
    s_package_spec.panel_checks[0] = ERB_CHECK_ALWAYS;
    s_package_spec.panel_checks[1] = 4u;
    EXPECT(ERB_ERROR_TABLE, "a malformed check after a layout that takes any screen");

    /* Only the chosen panel's needs have to fit. */
    static const uint32_t narrow_then_any[] = {
        ERB_CHECK_OP_WIDTH, ERB_CHECK_OP_PUSHI | (400u << 8), ERB_CHECK_OP_LT, ERB_CHECK_OP_END};
    checked(narrow_then_any, 4u);
    s_package_spec.panels[1] = s_package_spec.panels[0];
    s_package_spec.panel_count = 2;
    s_package_spec.panel_checks[1] = ERB_CHECK_ALWAYS;
    s_package_spec.needs[2] = (TNeed){ERB_RESOURCE_VECTOR_NODES, 100000u};
    s_package_spec.need_panels[2] = 1u;
    s_package_spec.need_count = 3;
    EXPECT(ERB_OK, "another layout's need that doesn't fit");
    s_config.screen_width = 400;
    s_package_spec.need_panels[2] = 1u;
    EXPECT(ERB_ERROR_TOO_BIG, "the chosen layout's need that doesn't fit");
    base()->need_panels[0] = 1u;
    EXPECT(ERB_ERROR_TABLE, "a need for a panel the package doesn't declare");
}

static void test_strings(void)
{
    base()->strings[STRING_BOOM] = "\xC3\x28";
    EXPECT(ERB_ERROR_STRING, "invalid UTF-8");
    base()->strings[STRING_BOOM] = "\xC0\xAF";
    EXPECT(ERB_ERROR_STRING, "an overlong UTF-8 form");
    base()->strings[STRING_BOOM] = "\xED\xA0\x80";
    EXPECT(ERB_ERROR_STRING, "a UTF-16 surrogate");
    base()->strings[STRING_BOOM] = "caf\xC3\xA9";
    EXPECT(ERB_OK, "valid UTF-8 passes");
}

static void test_arena(void)
{
    base()->regions[1].offset = 28u;
    EXPECT(ERB_ERROR_ARENA, "regions overlapping");
    base();
    s_package_spec.panels[0].arena_bytes = 700u;
    EXPECT(ERB_ERROR_ARENA, "regions that don't add up to arena_bytes");
    base()->regions[2].kind = 99u;
    EXPECT(ERB_ERROR_ARENA, "an unknown region kind");
    base()->regions[2].kind = ERB_REGION_SLOTS;
    EXPECT(ERB_ERROR_ARENA, "a region kind twice");
    base()->regions[1].count = 100u;
    EXPECT(ERB_ERROR_ARENA, "a region whose size doesn't match its count");
    base()->regions[0].offset = 2u;
    EXPECT(ERB_ERROR_ARENA, "an unaligned region");
    base()->region_count = 9u;
    s_package_spec.panels[0].arena_bytes = 436u;
    EXPECT(ERB_ERROR_ARENA, "no register stack");
}

static void test_slots(void)
{
    base()->slots[SLOT_COUNT].type = 99u;
    EXPECT(ERB_ERROR_STATE, "an unknown slot type");
    base()->slots[SLOT_SPEED].offset = 0u;
    EXPECT(ERB_ERROR_STATE, "slots overlapping");
    base()->slots[SLOT_COUNT].offset = 2u;
    EXPECT(ERB_ERROR_STATE, "an unaligned slot");
    base()->slots[SLOT_ROOT].type = ERB_TYPE_INT64;
    EXPECT(ERB_ERROR_STATE, "a slot outside its type's region");
    base()->slots[SLOT_COUNT].dirty_bit = 5u;
    EXPECT(ERB_ERROR_STATE, "a dirty bit past the region");
    base()->slots[SLOT_READY].init = 2u;
    EXPECT(ERB_ERROR_STATE, "a bool initialised to 2");
    base()->slots[SLOT_MODE].init = 2u;
    EXPECT(ERB_ERROR_STATE, "an enum initialised past its set");
    base()->slots[SLOT_MODE].aux = 5u;
    EXPECT(ERB_ERROR_STATE, "an enum naming no set");
    base()->slots[SLOT_LABEL].cap = 3u;
    EXPECT(ERB_ERROR_STATE, "a string initialised past its cap");
    base()->slots[SLOT_COUNT].cap = 3u;
    EXPECT(ERB_ERROR_STATE, "a cap on an int");
    base()->slots[SLOT_BIG].init = 9u;
    EXPECT(ERB_ERROR_STATE, "an int64 naming no constant");
    base()->slots[SLOT_COUNT].flags = UNKNOWN_SLOT_FLAG;
    EXPECT(ERB_ERROR_STATE, "an unknown slot flag");
}

static void test_lists(void)
{
    base()->fields[1].offset = 8u;
    EXPECT(ERB_ERROR_STATE, "a row field past the row");
    base()->fields[1].type = ERB_TYPE_STRING;
    EXPECT(ERB_ERROR_STATE, "a string field with no cap");
    base()->rows[0].size = 6u;
    EXPECT(ERB_ERROR_STATE, "a row size that isn't a multiple of 4");
    base()->slots[SLOT_ITEMS].aux = 3u;
    EXPECT(ERB_ERROR_STATE, "a list naming no row layout");
}

static void test_props(void)
{
    base()->prop_entries[1].prop = 9999u;
    EXPECT(ERB_ERROR_PROP, "a prop id the firmware doesn't have");
    base()->prop_entries[1].kind = ERB_PROP_KIND_COLOR;
    EXPECT(ERB_ERROR_PROP, "a value kind that isn't the prop's");
    base()->prop_entries[1].value = 40000u;
    EXPECT(ERB_ERROR_PROP, "a dimension past int16");
    base()->prop_entries[1] = (TPropEntry){27, ERB_PROP_KIND_ENUM, 7u}; /* flex_direction */
    EXPECT(ERB_ERROR_PROP, "an enum value past the prop's range");
    static char long_text[300];
    memset(long_text, 'a', sizeof(long_text) - 1u);
    base()->strings[STRING_BOOM] = long_text;
    s_package_spec.prop_entries[0].value = STRING_BOOM;
    EXPECT(ERB_OK, "a text of any length, which the engine reads in the package");
    base()->strings[STRING_BOOM] = long_text;
    s_package_spec.prop_entries[1] = (TPropEntry){110, ERB_PROP_KIND_STRING, STRING_BOOM}; /* placeholder */
    EXPECT(ERB_ERROR_PROP, "a placeholder past the firmware's cap");
    base()->prop_entries[3].value = STRING_HELLO;
    EXPECT(ERB_ERROR_PROP, "an image the asset pack doesn't have");
    base()->prop_entries[0].value = 99u;
    EXPECT(ERB_ERROR_PROP, "a string index past the table");
}

static void test_templates(void)
{
    base()->nodes[1].type = 99u;
    EXPECT(ERB_ERROR_TEMPLATE, "an unknown node type");
    base()->nodes[0].children = 5u;
    EXPECT(ERB_ERROR_TEMPLATE, "child counts past the template's nodes");
    base()->nodes[0].children = 2u;
    EXPECT(ERB_ERROR_TEMPLATE, "nodes left over after the tree");
    base()->nodes[0].handle = SLOT_COUNT;
    EXPECT(ERB_ERROR_TEMPLATE, "a handle slot that isn't a node");
    base()->nodes[1].children = 1u;
    s_package_spec.nodes[0].children = 2u;
    EXPECT(ERB_ERROR_TEMPLATE, "a text node with a child");
    base()->panels[0].node_count = 3u;
    EXPECT(ERB_ERROR_TEMPLATE, "a template with more nodes than the panel");
    base()->panels[0].root_template = 2u;
    EXPECT(ERB_ERROR_TEMPLATE, "a root that isn't a root template");
    base()->nodes[4].handle = SLOT_ROOT;
    EXPECT(ERB_ERROR_TEMPLATE, "a row template keeping handles in a single slot");
    base()->nodes[2].props = 9u;
    EXPECT(ERB_ERROR_TEMPLATE, "a prop set that doesn't exist");
    base()->nodes[0].flags = 1u;
    EXPECT(ERB_ERROR_TEMPLATE, "an unknown node flag");
}

static void test_bindings(void)
{
    base()->bindings[0].target = FUNCTION_TIMER;
    EXPECT(ERB_ERROR_BINDING, "an event bound to a function of another kind");
    base()->bindings[2].event = 5u; /* width */
    EXPECT(ERB_ERROR_BINDING, "an animated value bound to a prop that can't animate");
    base()->bindings[2].target = SLOT_COUNT;
    EXPECT(ERB_ERROR_BINDING, "an animated binding to a slot that isn't an animated value");
    base()->nodes[1].bindings = 1u;
    s_package_spec.nodes[1].binding_count = 1u;
    EXPECT(ERB_ERROR_BINDING, "a tape on a text node");
    base()->bindings[1].target = 4u;
    EXPECT(ERB_ERROR_BINDING, "a tape that doesn't exist");
    base()->bindings[1].kind = 9u;
    EXPECT(ERB_ERROR_BINDING, "an unknown binding kind");
    base()->nodes[0].binding_count = 9u;
    EXPECT(ERB_ERROR_BINDING, "node bindings past the table");
    base()->bindings[2] = (TBinding){ERB_BIND_ANIMATED, PROP_BACKGROUND_COLOR, SLOT_FADE};
    EXPECT(ERB_ERROR_BINDING, "a plain animated binding to a color");

    base()->bindings[2] = (TBinding){ERB_BIND_INTERPOLATED, PROP_ROTATE_Z, 0};
    EXPECT(ERB_OK, "an interpolated binding");
    base()->bindings[2] = (TBinding){ERB_BIND_INTERPOLATED, PROP_BACKGROUND_COLOR, 1};
    EXPECT(ERB_OK, "an interpolation onto colors, bound to a color");
    base()->bindings[2] = (TBinding){ERB_BIND_INTERPOLATED, PROP_BACKGROUND_COLOR, 0};
    EXPECT(ERB_ERROR_BINDING, "an interpolation onto numbers, bound to a color");
    base()->bindings[2] = (TBinding){ERB_BIND_INTERPOLATED, PROP_ROTATE_Z, 1};
    EXPECT(ERB_ERROR_BINDING, "an interpolation onto colors, bound to a number");
    base()->bindings[2] = (TBinding){ERB_BIND_INTERPOLATED, PROP_WIDTH, 0};
    EXPECT(ERB_ERROR_BINDING, "an interpolation bound to a prop that can't animate");
    base()->bindings[2] = (TBinding){ERB_BIND_INTERPOLATED, PROP_ROTATE_Z, 2};
    EXPECT(ERB_ERROR_BINDING, "an interpolation that doesn't exist");
}

static void test_interps(void)
{
    base()->interps[0].point_count = 1u;
    EXPECT(ERB_ERROR_ANIMATION, "an interpolation of one point");
    base()->interps[0].point_count = ER_INTERPOLATE_MAX_POINTS + 1u;
    EXPECT(ERB_ERROR_ANIMATION, "more points than the engine holds");
    base()->interps[0].slot = SLOT_COUNT;
    EXPECT(ERB_ERROR_ANIMATION, "an interpolation of a slot that isn't an animated value");
    base()->interps[0].extrapolate_right = ER_EXTRAPOLATE_IDENTITY + 1u;
    EXPECT(ERB_ERROR_ANIMATION, "an unknown extrapolation");
    base()->interps[0].flags = 0x02u;
    EXPECT(ERB_ERROR_ANIMATION, "an unknown interpolation flag");
}

static void test_anims(void)
{
    base()->anims[1].kind = 99u;
    EXPECT(ERB_ERROR_ANIMATION, "an unknown animation kind");
    base()->anims[1].easing = 99u;
    EXPECT(ERB_ERROR_ANIMATION, "an unknown easing");
    base()->anims[0].first = 0u;
    EXPECT(ERB_ERROR_ANIMATION, "a group whose child comes before it");
    base()->anims[0].count = 3u;
    EXPECT(ERB_ERROR_ANIMATION, "a group's children past the table");
    base()->anims[1].target = SLOT_COUNT;
    EXPECT(ERB_ERROR_ANIMATION, "a leaf animating an int slot");
    base()->anims[2] = (TAnim){ERB_ANIMATION_PARALLEL, 0, 0, ERB_NONE, 0, 1, 1, 0, 0, 0, {0, 0, 0, 0}};
    s_package_spec.anim_count = 3u;
    EXPECT(ERB_ERROR_ANIMATION, "a child with two parents");
    base()->anims[0].kind = ERB_ANIMATION_LOOP;
    s_package_spec.anims[0].count = 2u;
    s_package_spec.anims[2] = s_package_spec.anims[1];
    s_package_spec.anim_count = 3u;
    EXPECT(ERB_ERROR_ANIMATION, "a loop of two children");
    base()->anims[1].flags = 0x80u;
    EXPECT(ERB_ERROR_ANIMATION, "an unknown animation flag");
}

/** @brief Replaces the base package's op-tape. */
static void set_tape(const float* floats, uint16_t count)
{
    TPkg* package = base();
    memcpy(package->tape_floats, floats, count * sizeof(float));
    package->tape_float_count = count;
    package->tapes[0].float_count = count;
}

static void test_tape_masks(void)
{
    /* MASK kind count, then a shape of one point. */
    const float masked[] = {7.0f, 1.0f, 1.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f, 0.0f, 0.0f, 6.0f, 7.0f, 0.0f, 0.0f};
    float tape[64];
    set_tape(masked, 14u);
    EXPECT(ERB_OK, "a clip, a shape under it, and the clip lifted");
    memcpy(tape, masked, sizeof(masked));
    tape[1] = 4.0f;
    set_tape(tape, 14u);
    EXPECT(ERB_ERROR_TAPE, "an unknown kind of mask");
    tape[1] = 1.0f;
    tape[2] = 0.0f;
    set_tape(tape, 14u);
    EXPECT(ERB_OK, "a clip of no shapes, which hides what it clips");
    tape[2] = 1.5f;
    set_tape(tape, 14u);
    EXPECT(ERB_ERROR_TAPE, "a mask of a shape and a half");
    tape[2] = 1.0f;
    tape[13] = 1.0f;
    set_tape(tape, 14u);
    EXPECT(ERB_ERROR_TAPE, "lifting the masks, with a shape count");
    tape[2] = 3.0f;
    set_tape(tape, 11u);
    EXPECT(ERB_ERROR_TAPE, "a mask the tape ends before the shapes of");
    tape[13] = 0.0f;
    set_tape(tape, 14u);
    EXPECT(ERB_ERROR_TAPE, "a mask op among another mask's shapes");
    uint16_t count = 0;
    for (int mask = 0; mask <= ER_VECTOR_MASK_GROUPS_MAX; mask++)
    {
        memcpy(tape + count, masked, 5u * sizeof(float));
        count += 5u;
    }
    set_tape(tape, count);
    EXPECT(ERB_ERROR_TAPE, "more masks at once than the engine keeps");
    set_tape(tape, (uint16_t)(count - 5u));
    EXPECT(ERB_OK, "as many masks at once as the engine keeps");
}

static void test_tape_dashes(void)
{
    /* A shape with a dash, its offset, and one point. */
    const float dashed[] = {0.0f, 0.0f, 8.0f, 4.0f, 2.0f, 9.0f, 1.0f, 1.0f, 1.0f, 0.0f, 0.0f};
    float tape[64];
    set_tape(dashed, 11u);
    EXPECT(ERB_OK, "a dashed shape");
    set_tape(dashed + 2, 9u);
    EXPECT(ERB_ERROR_TAPE, "a dash before any shape");
    /* MASK kind 1 of no shapes, then the dash. */
    const float after_mask[] = {0.0f, 0.0f, 7.0f, 1.0f, 0.0f, 8.0f, 4.0f, 2.0f};
    set_tape(after_mask, 8u);
    EXPECT(ERB_ERROR_TAPE, "a dash after a mask op, outside a shape");
    uint16_t count = 2u;
    memcpy(tape, dashed, 2u * sizeof(float));
    for (int dash = 0; dash <= ER_VECTOR_DASH_MAX; dash++)
    {
        memcpy(tape + count, dashed + 2, 3u * sizeof(float));
        count += 3u;
    }
    set_tape(tape, count);
    EXPECT(ERB_ERROR_TAPE, "more dashes in a pattern than the engine keeps");
    set_tape(tape, (uint16_t)(count - 3u));
    EXPECT(ERB_OK, "as many dashes in a pattern as the engine keeps");
    set_tape(tape, 4u);
    EXPECT(ERB_ERROR_TAPE, "a dash cut off from its gap");
}

static void test_tape_images(void)
{
    /* An image, then a shape of one point. */
    const float pictured[] = {10.0f, 43794.0f, 1.0f, 2.0f, 0.0f, 0.0f, 2.0f, 5.0f, 5.0f, 0.0f, 0.0f, 1.0f, 0.0f, 0.0f};
    float tape[64];
    memcpy(tape, pictured, sizeof(pictured));
    set_tape(tape, 14u);
    EXPECT(ERB_OK, "an image, then a shape");
    set_tape(tape, 8u);
    EXPECT(ERB_ERROR_TAPE, "an image cut short");
    tape[1] = 1.5f;
    set_tape(tape, 14u);
    EXPECT(ERB_ERROR_TAPE, "an image id that isn't whole");
    tape[1] = (float)ER_VECTOR_IMAGE_ID_MAX + 1.0f;
    set_tape(tape, 14u);
    EXPECT(ERB_ERROR_TAPE, "an image id past six hex digits");
    /* MASK kind 1 of one shape, then the image where the shape should be. */
    const float in_mask[] = {7.0f, 1.0f, 1.0f, 10.0f, 1.0f, 1.0f, 2.0f, 0.0f, 0.0f, 2.0f, 5.0f, 5.0f};
    set_tape(in_mask, 12u);
    EXPECT(ERB_ERROR_TAPE, "an image among a mask's shapes");
    /* An image between a shape's points and a dash. */
    const float in_shape[] = {0.0f, 0.0f, 10.0f, 1.0f, 1.0f, 2.0f, 0.0f, 0.0f, 2.0f, 5.0f, 5.0f, 8.0f, 4.0f, 2.0f};
    set_tape(in_shape, 14u);
    EXPECT(ERB_ERROR_TAPE, "a dash after an image, outside a shape");
}

static void test_tape_repeats(void)
{
    /* A tile of two repeated 3 by 2, cut: an image, then a shape of one point. */
    const float repeated[] = {11.0f, 2.0f, 3.0f, 2.0f, 1.0f, 0.0f, 0.0f, 10.0f, 0.0f, 0.0f, 10.0f, 10.0f, 43794.0f,
                              1.0f,  2.0f, 0.0f, 0.0f, 2.0f, 5.0f, 5.0f, 0.0f,  0.0f, 1.0f, 0.0f,  0.0f};
    float tape[64];
    memcpy(tape, repeated, sizeof(repeated));
    set_tape(tape, 25u);
    EXPECT(ERB_OK, "a tile of an image and a shape, repeated");
    set_tape(tape, 20u);
    EXPECT(ERB_ERROR_TAPE, "a repeat the tape ends before the shapes of");
    set_tape(tape, 8u);
    EXPECT(ERB_ERROR_TAPE, "a repeat cut short");
    tape[1] = 1.5f;
    set_tape(tape, 25u);
    EXPECT(ERB_ERROR_TAPE, "a repeat of a shape and a half");
    tape[1] = 2.0f;
    tape[2] = 0.0f;
    set_tape(tape, 25u);
    EXPECT(ERB_ERROR_TAPE, "a repeat of no columns");
    tape[2] = 2.5f;
    set_tape(tape, 25u);
    EXPECT(ERB_ERROR_TAPE, "a repeat of part of a column");
    tape[2] = 3.0f;
    tape[3] = (float)(ER_VECTOR_REPEAT_MAX / 4);
    set_tape(tape, 25u);
    EXPECT(ERB_ERROR_TAPE, "more copies than the engine draws");
    /* Two repeats that fit alone, but not together. */
    const float half[] = {11.0f,
                          1.0f,
                          (float)ER_VECTOR_REPEAT_MAX / 2.0f,
                          1.0f,
                          0.0f,
                          0.0f,
                          0.0f,
                          1.0f,
                          0.0f,
                          0.0f,
                          1.0f,
                          0.0f,
                          0.0f,
                          1.0f,
                          0.0f,
                          0.0f};
    float both[48];
    memcpy(both, half, sizeof(half));
    memcpy(both + 16, half, sizeof(half));
    set_tape(both, 32u);
    EXPECT(ERB_OK, "two repeats as many copies as the engine draws");
    memcpy(both + 32, half, sizeof(half));
    both[34] = 1.0f;
    set_tape(both, 48u);
    EXPECT(ERB_ERROR_TAPE, "three repeats more copies than the engine draws");
    tape[3] = 2.0f;
    tape[4] = 2.0f;
    set_tape(tape, 25u);
    EXPECT(ERB_OK, "a tile whose copies are drawn apart");
    tape[4] = 3.0f;
    set_tape(tape, 25u);
    EXPECT(ERB_ERROR_TAPE, "an unknown kind of repeat");
    /* A clip of no shapes where the tile's shape should be. */
    const float mask_in_tile[] = {
        11.0f, 1.0f, 2.0f, 1.0f, 0.0f, 0.0f, 0.0f, 10.0f, 0.0f, 0.0f, 10.0f, 7.0f, 1.0f, 0.0f};
    set_tape(mask_in_tile, 14u);
    EXPECT(ERB_ERROR_TAPE, "a mask op among a repeat's shapes");
    const float tile_in_mask[] = {
        7.0f, 1.0f, 1.0f, 11.0f, 0.0f, 2.0f, 1.0f, 0.0f, 0.0f, 0.0f, 10.0f, 0.0f, 0.0f, 10.0f};
    set_tape(tile_in_mask, 14u);
    EXPECT(ERB_ERROR_TAPE, "a repeat among a mask's shapes");
    set_tape(tile_in_mask + 3, 11u);
    EXPECT(ERB_OK, "a repeat of no shapes");
}

static void test_tapes(void)
{
    test_tape_masks();
    test_tape_dashes();
    test_tape_images();
    test_tape_repeats();
    base()->tape_floats[0] = 12.0f;
    EXPECT(ERB_ERROR_TAPE, "an unknown vector op");
    base()->tape_floats[1] = 3.0f;
    EXPECT(ERB_ERROR_TAPE, "a shape naming no paint");
    base()->tapes[0].float_count = 7u;
    EXPECT(ERB_ERROR_TAPE, "an op cut off from its arguments");
    base()->paints[0].cap = 9u;
    EXPECT(ERB_ERROR_TAPE, "an unknown stroke cap");
    base()->paints[0].fill_gradient = 1;
    EXPECT(ERB_ERROR_TAPE, "a paint naming a gradient the tape doesn't have");
    base()->gradients[0] = (TGradient){ER_GRADIENT_LINEAR, 1, 0, 0, 0, 1, 1, 0};
    s_package_spec.gradient_count = 1u;
    s_package_spec.stops[0] = (TStop){COLOR_WHITE, 0.0f};
    s_package_spec.stop_count = 1u;
    s_package_spec.tapes[0].gradient_count = 1u;
    EXPECT(ERB_ERROR_TAPE, "a gradient with one stop");
    s_package_spec.gradients[0].stop_count = 2u;
    s_package_spec.stops[1] = (TStop){COLOR_BLACK, 1.0f};
    s_package_spec.stop_count = 2u;
    EXPECT(ERB_OK, "a gradient with two stops passes");
    base()->no_vector_needs = true;
    EXPECT(ERB_ERROR_TAPE, "a tape the needs don't cover");
}

/** @brief Checks that the base package with need 2 set is refused over @p resource, with both amounts. */
static void expect_need_refused(uint16_t resource, uint32_t needed, uint32_t available, const char* what, int line)
{
    const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    bool ok;
    const ErbError error = verify_bytes(s_package, length, &ok);
    s_checked++;
    if (ok || error.status != ERB_ERROR_TOO_BIG || error.resource != resource || error.needed != needed
        || error.available != available)
    {
        printf("FAIL line %d: %s\n", line, what);
        s_failed = 1;
    }
}

#define EXPECT_NEED_REFUSED(resource, needed, available, what)                                                         \
    expect_need_refused((resource), (needed), (available), (what), __LINE__)

/** @brief The base package with one more need. */
static void with_need(uint16_t resource, uint32_t amount)
{
    base()->needs[2] = (TNeed){resource, amount};
    s_package_spec.need_count = 3;
}

static void test_size_needs(void)
{
    ERPoolLimits limits;
    er_pool_limits(&limits);

    with_need(ERB_RESOURCE_OPACITY_DEPTH, limits.opacity_depth);
    EXPECT(ERB_OK, "translucent groups as deep as the strips go");
    with_need(ERB_RESOURCE_OPACITY_DEPTH, limits.opacity_depth + 1u);
    EXPECT_NEED_REFUSED(ERB_RESOURCE_OPACITY_DEPTH,
                        limits.opacity_depth + 1u,
                        limits.opacity_depth,
                        "translucent groups deeper than the strips go");

    /* A build that can't rotate or scale has no transform source to outgrow. */
    with_need(ERB_RESOURCE_TRANSFORM_WIDTH, limits.transform_width + 1u);
    if (limits.transform_width)
    {
        EXPECT_NEED_REFUSED(ERB_RESOURCE_TRANSFORM_WIDTH,
                            limits.transform_width + 1u,
                            limits.transform_width,
                            "a turned node wider than the transform source");
    }
    else
    {
        EXPECT(ERB_OK, "a turned node of any width where nothing turns");
    }
    with_need(ERB_RESOURCE_TRANSFORM_HEIGHT, limits.transform_height + 1u);
    if (limits.transform_height)
    {
        EXPECT_NEED_REFUSED(ERB_RESOURCE_TRANSFORM_HEIGHT,
                            limits.transform_height + 1u,
                            limits.transform_height,
                            "a turned node taller than the transform source");
    }
    else
    {
        EXPECT(ERB_OK, "a turned node of any height where nothing turns");
    }

    base()->tapes[0].paint_count = ERUI_MAX_VECTOR_PAINTS + 1u;
    EXPECT_NEED_REFUSED(ERB_RESOURCE_VECTOR_PAINTS,
                        ERUI_MAX_VECTOR_PAINTS + 1u,
                        limits.vector_paints,
                        "more paints in a drawing than the firmware keeps");
    base()->tapes[0].gradient_count = ERUI_MAX_VECTOR_GRADIENTS + 1u;
    EXPECT_NEED_REFUSED(ERB_RESOURCE_VECTOR_GRADIENTS,
                        ERUI_MAX_VECTOR_GRADIENTS + 1u,
                        limits.vector_gradients,
                        "more gradients in a drawing than the firmware keeps");
    base()->no_vector_needs = true;
    with_need(ERB_RESOURCE_VECTOR_TAPE, limits.vector_tape + 1u);
    EXPECT_NEED_REFUSED(
        ERB_RESOURCE_VECTOR_TAPE, limits.vector_tape + 1u, limits.vector_tape, "a longer tape than the firmware keeps");

    /* The debug table says where a refused need comes from, under no function and at its resource. */
    with_need(ERB_RESOURCE_OPACITY_DEPTH, limits.opacity_depth + 1u);
    s_package_spec.debug_entries[1] = (TDebugEntry){ERB_NONE, 0, ERB_RESOURCE_OPACITY_DEPTH, 12};
    s_package_spec.debug_entry_count = 2u;
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        char text[160];
        erb_error_message(&error, text, sizeof(text));
        CHECK(!ok && error.file && strcmp(error.file, "App.jsx") == 0 && error.line == 12u,
              "a refused need names its source line");
        CHECK(strstr(text, "(ERUI_MAX_OPACITY_DEPTH): needs ") && strstr(text, " at App.jsx:12"),
              "and its message names the limit and the line");
    }
    s_package_spec.needs[2].amount = limits.opacity_depth;
    EXPECT(ERB_OK, "a need's debug entry passes");
    {
        const char* file = "";
        uint32_t line = 1u;
        erb_debug_lookup(&s_program, ERB_NONE, ERB_RESOURCE_OPACITY_DEPTH, &file, &line);
        CHECK(file == NULL && line == 0u, "and is no function's line");
    }
    s_package_spec.debug_entries[1].offset = ERB_RESOURCE_COUNT_;
    EXPECT(ERB_ERROR_DEBUG, "a debug entry for a need that isn't one");
    s_package_spec.debug_entries[1].offset = ERB_RESOURCE_OPACITY_DEPTH;
    s_package_spec.debug_entries[1].file = 3u;
    s_package_spec.needs[2].amount = limits.opacity_depth + 1u;
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        CHECK(!ok && error.status == ERB_ERROR_TOO_BIG && error.file == NULL,
              "a need's entry naming no file is left out of the refusal");
    }
}

/** @brief Checks one timer function of an int and a float register against the verifier. */
static void expect_vector_code(ErbStatus expected, const char* what, uint32_t instruction, int line)
{
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_FLOAT};
    const uint32_t code[] = {OP_ABX(LOADI, 0, 1), OP_ABX(LOADK, 1, 0), instruction, OP_ABC(RET, 0, 0, 0)};
    base();
    set_code_types(FUNCTION_TIMER, types, 2, code, 4);
    expect(expected, what, line);
}
#define EXPECT_VECTOR_CODE(expected, what, instruction) expect_vector_code((expected), (what), (instruction), __LINE__)

static void test_vector_code(void)
{
    EXPECT_VECTOR_CODE(ERB_OK, "a fill from an int", OP_ABC(VPAINT, 0, 0, ERB_VECTOR_PAINT_FILL));
    EXPECT_VECTOR_CODE(ERB_OK, "a stroke width from a float", OP_ABC(VPAINT, 1, 0, ERB_VECTOR_PAINT_STROKE_WIDTH));
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE, "a fill from a float", OP_ABC(VPAINT, 1, 0, ERB_VECTOR_PAINT_FILL));
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE, "an unknown paint field", OP_ABC(VPAINT, 0, 0, ERB_VECTOR_PAINT_COUNT_));
    /* A byte indexes every paint of a firmware with more than 255. */
#if ERUI_MAX_VECTOR_PAINTS <= 255
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE,
                       "a paint past the firmware's",
                       OP_ABC(VPAINT, 0, ERUI_MAX_VECTOR_PAINTS, ERB_VECTOR_PAINT_FILL));
#else
    EXPECT_VECTOR_CODE(ERB_OK, "the last paint a byte indexes", OP_ABC(VPAINT, 0, 255u, ERB_VECTOR_PAINT_FILL));
#endif
    EXPECT_VECTOR_CODE(ERB_OK, "a gradient's radius from a float", OP_ABC(VGRAD, 1, 0, ERB_VECTOR_GRADIENT_RADIUS));
    EXPECT_VECTOR_CODE(ERB_OK, "a stop's color from an int", OP_ABC(VGRAD, 0, 0, ERB_VECTOR_GRADIENT_STOPS + 2u));
    EXPECT_VECTOR_CODE(ERB_OK, "a stop's position from a float", OP_ABC(VGRAD, 1, 0, ERB_VECTOR_GRADIENT_STOPS + 3u));
    EXPECT_VECTOR_CODE(
        ERB_ERROR_BYTECODE, "a stop's position from an int", OP_ABC(VGRAD, 0, 0, ERB_VECTOR_GRADIENT_STOPS + 1u));
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE, "a field between the geometry and the stops", OP_ABC(VGRAD, 1, 0, 5u));
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE,
                       "a stop past the gradient's",
                       OP_ABC(VGRAD, 0, 0, ERB_VECTOR_GRADIENT_STOPS + 2u * ER_VECTOR_GRADIENT_MAX_STOPS));
#if ERUI_MAX_VECTOR_GRADIENTS <= 255
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE,
                       "a gradient past the firmware's",
                       OP_ABC(VGRAD, 1, ERUI_MAX_VECTOR_GRADIENTS, ERB_VECTOR_GRADIENT_AX));
#else
    EXPECT_VECTOR_CODE(ERB_OK, "the last gradient a byte indexes", OP_ABC(VGRAD, 1, 255u, ERB_VECTOR_GRADIENT_AX));
#endif
    EXPECT_VECTOR_CODE(ERB_ERROR_BYTECODE, "a commit of a tape that doesn't exist", OP_ABX(VCOMMITP, 0, 1));
}

/** @brief The baseline package with a keyboard of one layer: a row of a key that types and a backspace. */
static TKeyboard* keyboard(void)
{
    base()->has_keyboard = true;
    TKeyboard* layout = &s_package_spec.keyboard;
    layout->layers[0] = (TGroup){0, 1};
    layout->layer_count = 1;
    layout->rows[0] = (TGroup){0, 2};
    layout->row_count = 1;
    layout->keys[0] = (TKey){ERB_NONE, STRING_ON, ER_KEYBOARD_KEY_CHAR, 0, 2, 0xFFu};
    layout->keys[1] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_BACKSPACE, 0, 1, 0xFFu};
    layout->key_count = 2;
    return layout;
}

/** @brief That keyboard with two named layouts after its one layer: one of two layers, one of one. Each layer is a
 *         row of one key. */
static TKeyboard* keyboard_layouts(void)
{
    TKeyboard* layout = keyboard();
    layout->rows[0] = (TGroup){0, 1};
    for (uint32_t index = 1; index < 4; index++)
    {
        layout->layers[index] = (TGroup){(uint16_t)index, 1};
        layout->rows[index] = (TGroup){(uint16_t)index, 1};
        layout->keys[index] = layout->keys[0];
    }
    layout->layer_count = layout->row_count = layout->key_count = 4;
    layout->layouts[0] = (TGroup){1, 2};
    layout->layouts[1] = (TGroup){3, 1};
    layout->layout_count = 2;
    layout->layout_layer_count = 3;
    return layout;
}

static void test_keyboard(void)
{
    keyboard();
    EXPECT(ERB_OK, "a keyboard layout");
    base()->has_keyboard = true;
    s_package_spec.keyboard.colors[1] = COLOR_BLUE;
    EXPECT(ERB_OK, "a keyboard's look over the built-in layout");
    keyboard()->font_size = 500u;
    EXPECT(ERB_OK, "a keyboard with labels past 255 px");
    TKeyboard* layout = keyboard();
    layout->has_font_family = true;
    layout->font_family = STRING_ON;
    layout->keys[1].icon = ER_KEYBOARD_ICON_HIDE;
    layout->keys[1].fill_color = COLOR_BLUE;
    layout->keys[1].label_color = COLOR_BLUE;
    EXPECT(ERB_OK, "a label font, and a key with an icon and its own colors");
    layout = keyboard();
    layout->has_font_family = true;
    layout->font_family = 0xFFF0u;
    EXPECT(ERB_ERROR_TABLE, "a label font that isn't a string");
    keyboard()->keys[1].icon = ER_KEYBOARD_ICON_HIDE + 1u;
    EXPECT(ERB_ERROR_TABLE, "a key icon the engine doesn't have");
    keyboard()->key_count = 3;
    EXPECT(ERB_ERROR_TABLE, "a keyboard table that isn't whole records");
    keyboard()->rows[0].first = 1;
    EXPECT(ERB_ERROR_TABLE, "a row that doesn't start after the one before it");
    keyboard()->rows[0].count = 1;
    EXPECT(ERB_ERROR_TABLE, "rows that leave a key out");
    layout = keyboard();
    layout->layers[1] = (TGroup){1, 0};
    layout->layer_count = 2;
    EXPECT(ERB_ERROR_TABLE, "a layer with no rows");
    keyboard()->keys[0].text = ERB_NONE;
    EXPECT(ERB_ERROR_TABLE, "a key that types nothing");
    keyboard()->keys[1].label = 40;
    EXPECT(ERB_ERROR_TABLE, "a key label that isn't a string");
    keyboard()->keys[1].type = ER_KEYBOARD_KEY_CURSOR_RIGHT + 1u;
    EXPECT(ERB_ERROR_TABLE, "an unknown key type");
    keyboard()->keys[1] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 0, 1, 0xFFu};
    EXPECT(ERB_OK, "a layer key");
    keyboard()->keys[1] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 1, 1, 0xFFu};
    EXPECT(ERB_ERROR_TABLE, "a layer key switching to a layer that isn't there");
    keyboard()->keys[1] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 0, 1, 0xFFu, .one_shot = 1};
    EXPECT(ERB_OK, "a one-shot layer key");
    keyboard()->keys[1] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 0, 1, 0xFFu, .one_shot = 2};
    EXPECT(ERB_ERROR_TABLE, "a one-shot byte that isn't 0 or 1");
    keyboard()->keys[1].one_shot = 1;
    EXPECT(ERB_ERROR_TABLE, "a one-shot key that isn't a layer key");
    keyboard()->slide_duration = 300;
    EXPECT(ERB_OK, "a slide duration");
    keyboard()->slide_duration = 0;
    keyboard_layouts();
    EXPECT(ERB_OK, "named layouts");
    keyboard_layouts()->layer_count = 2;
    EXPECT(ERB_ERROR_TABLE, "a keyboard table that isn't whole layouts");
    keyboard_layouts()->layouts[0].first = 0;
    EXPECT(ERB_ERROR_TABLE, "a named layout that starts in the default layout's layers");
    keyboard_layouts()->layouts[1].first = 2;
    EXPECT(ERB_ERROR_TABLE, "a named layout that doesn't start after the one before it");
    keyboard_layouts()->layouts[1].count = 0;
    EXPECT(ERB_ERROR_TABLE, "a named layout with no layers");
    keyboard_layouts()->keys[2] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 1, 1, 0xFFu};
    EXPECT(ERB_OK, "a layer key switching within its named layout");
    keyboard_layouts()->keys[2] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 2, 1, 0xFFu};
    EXPECT(ERB_ERROR_TABLE, "a layer key switching to another layout's layer");
    keyboard_layouts()->keys[0] = (TKey){STRING_OFF, ERB_NONE, ER_KEYBOARD_KEY_LAYER, 1, 1, 0xFFu};
    EXPECT(ERB_ERROR_TABLE, "a default layout's layer key switching to a named layout's layer");
    layout = keyboard_layouts();
    layout->layout_count = ERB_MAX_KEYBOARD_LAYOUTS + 1u;
    EXPECT(ERB_ERROR_TOO_BIG, "more named layouts than the firmware holds");
    layout = keyboard();
    for (uint32_t index = 0; index <= ERB_MAX_KEYBOARD_LAYERS; index++)
    {
        layout->layers[index] = (TGroup){(uint16_t)index, 1};
        layout->rows[index] = (TGroup){(uint16_t)index, 1};
        layout->keys[index] = layout->keys[0];
    }
    layout->layer_count = layout->row_count = layout->key_count = ERB_MAX_KEYBOARD_LAYERS + 1u;
    EXPECT(ERB_ERROR_TOO_BIG, "more keyboard layers than the firmware holds");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions and code
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_functions(void)
{
    base()->functions[FUNCTION_BOOT].words = 999u;
    EXPECT(ERB_ERROR_FUNCTION, "code past the table");
    {
        const uint8_t types[] = {99u};
        const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 1);
        EXPECT(ERB_ERROR_FUNCTION, "an unknown register type");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR};
        const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 3, code, 1);
        EXPECT(ERB_ERROR_FUNCTION, "a 64-bit register on an odd cell");
    }
    {
        const uint32_t code[] = {OP_ABX(LOADI, 0, 1)};
        base();
        set_code(FUNCTION_BOOT, code, 1);
        EXPECT(ERB_ERROR_FUNCTION, "code that runs off its end");
    }
    base()->functions[FUNCTION_BOOT].params = 1u;
    EXPECT(ERB_ERROR_FUNCTION, "a boot function with a parameter");
    base()->functions[FUNCTION_TIMER].kind = ERB_FUNCTION_KIND_QUERY;
    EXPECT(ERB_ERROR_FUNCTION, "a query that returns nothing");
    base()->functions[FUNCTION_TIMER].kind = 0x70u;
    EXPECT(ERB_ERROR_FUNCTION, "an unknown function kind");
    base()->functions[FUNCTION_TIMER].kind = ERB_FUNCTION_KIND_RESIZE;
    s_package_spec.functions[FUNCTION_EFFECT].kind = ERB_FUNCTION_KIND_RESIZE;
    EXPECT(ERB_ERROR_FUNCTION, "two resize functions");
    base()->panels[0].boot_function = FUNCTION_TIMER;
    EXPECT(ERB_ERROR_FUNCTION, "a panel's boot function that isn't one");
    base()->panels[0].update_function = 40u;
    EXPECT(ERB_ERROR_FUNCTION, "a panel's update function past the table");
}

static void test_bytecode(void)
{
    {
        const uint32_t code[] = {250u, OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_TIMER, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "an unknown opcode");
    }
    {
        const uint32_t code[] = {OP_ABX(LOADI, 5, 1), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_BOOT, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a register past the frame");
    }
    {
        const uint32_t code[] = {OP_ABX(LOADI, 0, 5), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_BOOT, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a bool loaded with 5");
    }
    {
        const uint32_t code[] = {OP_ABX(TSTOP, 0, FUNCTION_EFFECT), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_BOOT, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "TSTOP of a function that isn't a timer");
    }
    {
        const uint32_t code[] = {OP_ABX(TSTOP, 0, 40), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_BOOT, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "TSTOP of a function past the table");
    }
    {
        const uint8_t types[] = {ERB_TYPE_FLOAT, ERB_TYPE_FLOAT};
        const uint32_t code[] = {OP_ABC(ADD, 0, 0, 1), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "integer ADD on float registers");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_BOOL, ERB_TYPE_STRING};
        const uint32_t code[] = {
            OP_ABX(LOADI, 0, 1),
            OP_ABX(LOADI, 1, -1),
            OP_ABX(LOADS, 3, STRING_OFF),
            OP_ABC(FMTS, 3, 0, 0),
            OP_ABC(FMTSLICE, 0, 1, 0),
            OP_ABC(FMTUPPER, 0, 0, 0),
            OP_ABC(SHAS, 2, 3, 3),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 4, code, 8);
        EXPECT(ERB_OK, "slice, toUpperCase and includes on registers of their types");
        const uint32_t logged[] = {OP_ABC(FMTS, 3, 0, 0), OP_ABC(FMTLOG, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, logged, 3);
        EXPECT(ERB_OK, "a text sent to the log");
        const uint32_t float_slice[] = {OP_ABC(FMTSLICE, 3, 1, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, float_slice, 2);
        EXPECT(ERB_ERROR_BYTECODE, "slice with a string as its start");
        const uint32_t int_includes[] = {OP_ABC(SHAS, 2, 3, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, int_includes, 2);
        EXPECT(ERB_ERROR_BYTECODE, "includes of an int register");
        const uint32_t order[] = {OP_ABC(SCMP, 0, 3, 3), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, order, 2);
        EXPECT(ERB_OK, "a string order into an int register");
        const uint32_t bool_order[] = {OP_ABC(SCMP, 2, 3, 3), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, bool_order, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a string order into a bool register");
        const uint32_t int_order[] = {OP_ABC(SCMP, 0, 3, 1), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, int_order, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a string order of an int register");
        const uint32_t searches[] = {
            OP_ABC(SLEN, 0, 3, 0),
            OP_ABC(SSTART, 2, 3, 3),
            OP_ABC(SEND, 2, 3, 3),
            OP_ABC(SFIND, 1, 3, 3),
            OP_ABC(FMTS, 3, 0, 0),
            OP_ABC(FMTLOWER, 0, 0, 0),
            OP_ABC(FMTTRIM, ERB_TRIM_BOTH, 0, 0),
            OP_ABC(FMTLOG, 0, 0, 0),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 4, searches, 9);
        EXPECT(ERB_OK, "length, startsWith, endsWith, indexOf, toLowerCase and trim on registers of their types");
        const uint32_t bool_length[] = {OP_ABC(SLEN, 2, 3, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, bool_length, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a string's length into a bool register");
        const uint32_t int_starts[] = {OP_ABC(SSTART, 2, 3, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, int_starts, 2);
        EXPECT(ERB_ERROR_BYTECODE, "startsWith of an int register");
        const uint32_t bool_find[] = {OP_ABC(SFIND, 2, 3, 3), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, bool_find, 2);
        EXPECT(ERB_ERROR_BYTECODE, "indexOf into a bool register");
        const uint32_t no_ends[] = {OP_ABC(FMTTRIM, 0, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, no_ends, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a trim of no end");
        const uint32_t more_ends[] = {OP_ABC(FMTTRIM, 4, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, more_ends, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a trim of an end there isn't");
        const uint32_t int_number[] = {OP_ABC(SNUM, 0, 3, ERB_NUMBER_WHOLE_TEXT), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, int_number, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a string's number into an int register");
    }
    {
        const uint8_t types[] = {ERB_TYPE_FLOAT, ERB_TYPE_STRING};
        const uint32_t number[] = {
            OP_ABX(LOADS, 1, STRING_OFF),
            OP_ABC(SNUM, 0, 1, ERB_NUMBER_START),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 2, number, 3);
        EXPECT(ERB_OK, "a string's number into a float register");
        const uint32_t unknown_read[] = {
            OP_ABX(LOADS, 1, STRING_OFF),
            OP_ABC(SNUM, 0, 1, ERB_NUMBER_COUNT_),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 2, unknown_read, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a way of reading a number there isn't");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT, ERB_TYPE_FLOAT};
        const uint32_t code[] = {
            OP_ABC(DATENOW, 0, 0, 0),
            OP_ABC(DATEPART, 2, 0, ER_DATE_FULL_YEAR),
            OP_ABC(RANDOM, 3, 0, 0),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 4, code, 4);
        EXPECT(ERB_OK, "a part of a date into an int register and a random number into a float one");
        const uint32_t unknown_part[] = {
            OP_ABC(DATENOW, 0, 0, 0),
            OP_ABC(DATEPART, 2, 0, ER_DATE_PART_COUNT_),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 4, unknown_part, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a part of a date there isn't");
        const uint32_t int_time[] = {OP_ABC(DATEPART, 2, 2, ER_DATE_HOURS), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, int_time, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a part of a date from an int register");
        const uint32_t int_random[] = {OP_ABC(RANDOM, 2, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 4, int_random, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a random number into an int register");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_FLOAT};
        const uint32_t code[] = {OP_ABX(LOADI, 0, 1), OP_ABX(REMOVE, 0, SLOT_ITEMS), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 3);
        EXPECT(ERB_OK, "REMOVE on a list slot");
        const uint32_t float_row[] = {OP_ABX(REMOVE, 1, SLOT_ITEMS), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, float_row, 2);
        EXPECT(ERB_ERROR_BYTECODE, "REMOVE with a float row");
        const uint32_t not_list[] = {OP_ABX(LOADI, 0, 1), OP_ABX(REMOVE, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, not_list, 3);
        EXPECT(ERB_ERROR_BYTECODE, "REMOVE on a slot that isn't a list");
    }
    {
        const uint8_t types[] = {ERB_TYPE_STRING, ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(LOADS, 0, STRING_OFF),
                                 OP_ABX(LOADI, 1, -1),
                                 OP_ABC(SPLIT, 0, 0, 1),
                                 SLOT_ITEMS,
                                 OP_ABC(RET, 0, 0, 0)};
        TPkg* package = base();
        package->rows[0] = (TRow){8, 0, 1};
        package->fields[0] = (TField){ERB_TYPE_STRING, 7, 0};
        package->field_count = 1;
        set_code_types(FUNCTION_TIMER, types, 2, code, 5);
        EXPECT(ERB_OK, "SPLIT into a list of strings");
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 5);
        EXPECT(ERB_ERROR_BYTECODE, "SPLIT into a list of numbers");
        const uint32_t int_limit[] = {
            OP_ABX(LOADS, 0, STRING_OFF), OP_ABC(SPLIT, 0, 0, 0), SLOT_ITEMS, OP_ABC(RET, 0, 0, 0)};
        package = base();
        package->rows[0] = (TRow){8, 0, 1};
        package->fields[0] = (TField){ERB_TYPE_STRING, 7, 0};
        package->field_count = 1;
        set_code_types(FUNCTION_TIMER, types, 2, int_limit, 4);
        EXPECT(ERB_ERROR_BYTECODE, "SPLIT with a string as its limit");
        const uint32_t not_list[] = {OP_ABX(LOADS, 0, STRING_OFF),
                                     OP_ABX(LOADI, 1, -1),
                                     OP_ABC(SPLIT, 0, 0, 1),
                                     SLOT_LABEL,
                                     OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, not_list, 5);
        EXPECT(ERB_ERROR_BYTECODE, "SPLIT into a slot that isn't a list");
    }
    {
        const uint32_t code[] = {OP_ABX(GET32, 0, 99), OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_PRESS, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a slot past the table");
    }
    {
        const uint32_t code[] = {OP_ABX(GET32, 0, SLOT_SPEED), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_PRESS, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a float slot read into an int");
    }
    {
        const uint8_t types[] = {ERB_TYPE_BOOL};
        const uint32_t code[] = {OP_ABX(LOADI, 0, 1), OP_ABX(SET32, 0, SLOT_READY), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a boot-only slot written outside boot");
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 3);
        s_package_spec.functions[FUNCTION_TIMER].kind = ERB_FUNCTION_KIND_RESIZE;
        EXPECT(ERB_OK, "a boot-only slot written by the resize function");
    }
    {
        const uint8_t types[] = {ERB_TYPE_ENUM};
        const uint32_t code[] = {OP_ABX(LOADE, 0, 2), 0u, OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "an enum value past its set");
    }
    base()->functions[FUNCTION_UPDATE].words = 1u;
    EXPECT(ERB_ERROR_BYTECODE, "an instruction cut off from its extension word");
    {
        const uint32_t code[] = {OP_ABX(GET32, 0, SLOT_COUNT), OP_ABX(CALL, 0, FUNCTION_DONE), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_PRESS, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a CALL to an entry point");
    }
    {
        const uint8_t types[] = {ERB_TYPE_FLOAT, ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(CALL, 0, FUNCTION_DOUBLE), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_PRESS, types, 2, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a CALL with a float for an int parameter");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABC(EVT, 0, ERB_EVENT_FIELD_X, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "EVT in a timer");
        base();
        set_code_types(FUNCTION_PRESS, types, 1, code, 2);
        EXPECT(ERB_OK, "EVT x in a press handler");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABC(EVT, 0, ERB_EVENT_FIELD_TOUCHES, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "EVT touches in a timer");
        base();
        set_code_types(FUNCTION_PRESS, types, 1, code, 2);
        EXPECT(ERB_OK, "EVT touches in a press handler");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABC(EVT, 0, ERB_EVENT_FIELD_LOCATION_X, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_PRESS, types, 1, code, 2);
        EXPECT(ERB_OK, "EVT location in a press handler");
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "EVT location in a timer");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(PSETI, 0, 73), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_PROP, "an int set on a text prop");
    }
    {
        const uint8_t types[] = {ERB_TYPE_STRING};
        const uint32_t text_code[] = {OP_ABX(PSETS, 0, 73), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, text_code, 2);
        EXPECT(ERB_ERROR_PROP, "a register's string set as a text, which the engine would read after it is gone");
        const uint32_t family_code[] = {OP_ABX(PSETS, 0, ERB_PROP_FONT_FAMILY), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, family_code, 2);
        EXPECT(ERB_OK, "a register's string set as a font family");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t buffer_code[] = {OP_ABX(FMTTEXT, 0, SLOT_LABEL), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, buffer_code, 2);
        EXPECT(ERB_OK, "a text built into a string slot");
        const uint32_t count_code[] = {OP_ABX(FMTTEXT, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, count_code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a text built into a slot that holds no string");
        const uint32_t span_code[] = {OP_ABX(SPANTEXT, ER_TEXT_MAX_SPANS - 1, STRING_HELLO), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, span_code, 2);
        EXPECT(ERB_OK, "the last span's text");
        const uint32_t past_code[] = {OP_ABX(SPANTEXT, ER_TEXT_MAX_SPANS, STRING_HELLO), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, past_code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a span past the last");
        const uint32_t string_code[] = {OP_ABX(SPANTEXT, 0, 999), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, string_code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a span's text past the string table");
    }
    {
        const uint8_t types[] = {ERB_TYPE_FLOAT};
        const uint32_t code[] = {OP_ABX(CALLN, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a native called with a float for an int");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(CALLN, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 2);
        EXPECT(ERB_OK, "a native's result in the register after its arguments");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(CALLN, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a native with no register for its result");
    }
    {
        const uint8_t types[] = {ERB_TYPE_NODE, ERB_TYPE_PAIR};
        const uint32_t code[] = {OP_ABC(BUILD, 0, 0, 0), 0u, OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "BUILD of the root template");
    }
    {
        const uint8_t types[] = {
            ERB_TYPE_NODE, ERB_TYPE_PAIR, ERB_TYPE_FLOAT, ERB_TYPE_FLOAT, ERB_TYPE_FLOAT, ERB_TYPE_FLOAT};
        const uint32_t code[] = {OP_ABC(SCROLLAT, 0, 2, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 6, code, 2);
        EXPECT(ERB_OK, "a scroll position read into four floats");
        const uint32_t short_code[] = {OP_ABC(SCROLLAT, 0, 3, 0), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 6, short_code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a scroll position read past the frame");
        const uint32_t eased[] = {OP_ABC(SCROLLE, 0, 2, 3), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 6, eased, 2);
        EXPECT(ERB_OK, "an eased scroll to two floats");
        const uint32_t eased_to_node[] = {OP_ABC(SCROLLE, 0, 0, 3), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 6, eased_to_node, 2);
        EXPECT(ERB_ERROR_BYTECODE, "an eased scroll to a node register");
    }
}

static void test_control_flow(void)
{
    {
        const uint32_t code[] = {OP_ABC(RET, 0, 0, 0), OP_ABX(JMP, 0, -2), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_TIMER, code, 3);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a backward JMP");
    }
    {
        /* -1 wraps to UINT32_MAX. */
        const uint32_t code[] = {OP_ABX(JMP, 0, -2), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_TIMER, code, 2);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a branch to -1");
    }
    {
        const uint32_t code[] = {OP_ABX(JMP, 0, 1), OP_ABX(JDIRTY, 0, 0), 1u, OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_UPDATE, code, 4);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a branch into an extension word");
    }
    {
        const uint32_t code[] = {OP_ABX(JMP, 0, 5), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code(FUNCTION_TIMER, code, 2);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a branch past the end");
    }
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
    {
        const uint32_t code[] = {OP_ABX(LOADI, 1, 0), OP_ABX(LOOP, 0, -2), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 3);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a LOOP with no LOOPSET before its body");
    }
    {
        const uint32_t code[] = {
            OP_ABX(LOOPSET, 0, 10),
            OP_ABC(ADD, 0, 0, 1),
            OP_ABX(LOOP, 0, -2),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 4);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a loop counter written in the body");
    }
    {
        const uint32_t code[] = {
            OP_ABX(JMP, 0, 1),
            OP_ABX(LOOPSET, 0, 10),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(LOOP, 0, -2),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 5);
        EXPECT(ERB_ERROR_CONTROL_FLOW, "a jump into a loop's body");
    }
    {
        const uint32_t code[] = {
            OP_ABX(LOOPSET, 0, 10),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(LOOP, 0, -2),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 2, code, 4);
        EXPECT(ERB_OK, "a bounded loop passes");
    }
}

static void test_calls(void)
{
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(CALL, 0, FUNCTION_DOUBLE), OP_ABC(RET, 0, 0, 0)};
        base();
        set_code_types(FUNCTION_DOUBLE, types, 2, code, 2);
        EXPECT(ERB_ERROR_RECURSION, "a helper calling itself");
    }
    {
        /* A second helper, before the first in the table, that the first calls: a call back up the table. */
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t helper[] = {OP_ABC(RET, 0, 0, 0)};
        base();
        const uint16_t later =
            tpkg_function(&s_package_spec, ERB_FUNCTION_KIND_HELPER, 1, ERB_TYPE_INT, types, 2, helper, 1);
        const uint32_t code[] = {OP_ABX(CALL, 0, FUNCTION_DOUBLE), OP_ABC(RET, 0, 0, 0)};
        set_code_types(later, types, 2, code, 2);
        s_package_spec.functions[later].params = 1;
        EXPECT(ERB_ERROR_RECURSION, "a call to a function earlier in the table");
    }
    base()->regions[9].count = 4u;
    s_package_spec.regions[9].bytes = 16u;
    s_package_spec.panels[0].arena_bytes = TPKG_ARENA_BYTES - 240u;
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        CHECK(!ok && error.status == ERB_ERROR_STACK && error.needed == 10u && error.available == 4u,
              "a call path deeper than the register stack, with the amounts");
    }
}

static uint16_t s_callback_caller;

/** @brief The baseline plus a caller of callback set 0 and its two callbacks, each taking an int. */
static TPkg* with_callbacks(void)
{
    TPkg* package = base();
    const uint8_t caller_types[] = {ERB_TYPE_INT, ERB_TYPE_FUNCTION};
    const uint32_t caller_code[] = {
        OP_ABX(LOADFN, 1, 1),
        0u,
        OP_ABC(CALLI, 0, 1, 0),
        0u,
        OP_ABC(RET, 0, 0, 0),
    };
    s_callback_caller = tpkg_function(package, ERB_FUNCTION_KIND_HELPER, 1, 0, caller_types, 2, caller_code, 5);
    const uint8_t types[] = {ERB_TYPE_INT};
    const uint32_t code[] = {OP_ABX(SET32, 0, SLOT_COUNT), OP_ABC(RET, 0, 0, 0)};
    package->callback_members[0] = tpkg_function(package, ERB_FUNCTION_KIND_CALLBACK, 1, 0, types, 1, code, 2);
    package->callback_members[1] = tpkg_function(package, ERB_FUNCTION_KIND_CALLBACK, 1, 0, types, 1, code, 2);
    package->callback_member_count = 2;
    package->callback_sets[0] = (TSet){0, 2};
    package->callback_set_count = 1;
    return package;
}

static void test_callbacks(void)
{
    with_callbacks();
    EXPECT(ERB_OK, "a call through a function reference passes");
    const uint16_t caller = s_callback_caller;
    const uint16_t second = s_package_spec.callback_members[1];

    with_callbacks()->callback_sets[0].count = 3u;
    EXPECT(ERB_ERROR_TABLE, "a callback set past the members");
    with_callbacks()->callback_members[1] = FUNCTION_DOUBLE;
    EXPECT(ERB_ERROR_FUNCTION, "a callback set listing a helper");
    with_callbacks()->callback_members[1] = 99u;
    EXPECT(ERB_ERROR_FUNCTION, "a callback set listing no function");
    with_callbacks()->functions[second].result = ERB_TYPE_INT;
    EXPECT(ERB_ERROR_FUNCTION, "a callback with a result");
    {
        const uint8_t types[] = {ERB_TYPE_BOOL};
        const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(second, types, 1, code, 1);
        EXPECT(ERB_ERROR_FUNCTION, "a set's callbacks taking different parameters");
    }
    {
        const uint8_t types[] = {ERB_TYPE_BOOL, ERB_TYPE_FUNCTION};
        const uint32_t code[] = {OP_ABX(LOADFN, 1, 1), 0u, OP_ABC(CALLI, 0, 1, 0), 0u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(caller, types, 2, code, 5);
        s_package_spec.functions[caller].params = 0;
        EXPECT(ERB_ERROR_BYTECODE, "CALLI arguments of the wrong type");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_FUNCTION};
        const uint32_t member[] = {OP_ABX(LOADFN, 1, 2), 0u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(caller, types, 2, member, 3);
        EXPECT(ERB_ERROR_BYTECODE, "LOADFN of a member past the set");
        const uint32_t set[] = {OP_ABX(LOADFN, 1, 0), 1u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(caller, types, 2, set, 3);
        EXPECT(ERB_ERROR_BYTECODE, "LOADFN of a set the package doesn't have");
        const uint32_t integer[] = {OP_ABX(LOADFN, 0, 0), 0u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(caller, types, 2, integer, 3);
        EXPECT(ERB_ERROR_BYTECODE, "LOADFN into an int register");
        const uint32_t through_int[] = {OP_ABC(CALLI, 0, 0, 0), 0u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(caller, types, 2, through_int, 3);
        EXPECT(ERB_ERROR_BYTECODE, "CALLI through an int register");
        const uint32_t none[] = {OP_ABX(LOADFN, 1, ERB_NO_FUNCTION), 0u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(caller, types, 2, none, 3);
        EXPECT(ERB_OK, "LOADFN of no function passes");
    }
    {
        /* A callback that calls its own set: a call back up the table. */
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_FUNCTION};
        const uint32_t code[] = {OP_ABX(LOADFN, 1, 0), 0u, OP_ABC(CALLI, 0, 1, 0), 0u, OP_ABC(RET, 0, 0, 0)};
        with_callbacks();
        set_code_types(second, types, 2, code, 5);
        EXPECT(ERB_ERROR_RECURSION, "a callback calling its own set");
    }

    with_callbacks()->slots[SLOT_MODE].type = ERB_TYPE_FUNCTION;
    s_package_spec.slots[SLOT_MODE].init = ERB_NO_FUNCTION;
    EXPECT(ERB_OK, "a function slot passes");
    s_package_spec.slots[SLOT_MODE].init = 0u;
    EXPECT(ERB_ERROR_STATE, "a function slot that doesn't start empty");
    with_callbacks()->slots[SLOT_MODE].type = ERB_TYPE_FUNCTION;
    s_package_spec.slots[SLOT_MODE].init = ERB_NO_FUNCTION;
    s_package_spec.slots[SLOT_MODE].aux = 1u;
    EXPECT(ERB_ERROR_STATE, "a function slot naming no callback set");
    with_callbacks()->fields[0] = (TField){ERB_TYPE_FUNCTION, 1, 0};
    EXPECT(ERB_ERROR_STATE, "a function field naming no callback set");
}

static void test_budget(void)
{
    /* Two nested loops of 1000 run past the default budget, so the timer is run counting. */
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t code[] = {
        OP_ABX(LOOPSET, 0, 1000),
        OP_ABX(LOOPSET, 1, 1000),
        OP_ABX(LOADI, 2, 1),
        OP_ABX(LOOP, 1, -2),
        OP_ABX(LOOP, 0, -4),
        OP_ABC(RET, 0, 0, 0),
    };
    base();
    set_code_types(FUNCTION_TIMER, types, 3, code, 6);
    EXPECT(ERB_OK, "nested bounded loops pass");
    CHECK((s_program.counting[0] >> FUNCTION_TIMER) & 1u, "an entry whose worst case passes the budget is counted");
    CHECK(!((s_program.counting[0] >> FUNCTION_PRESS) & 1u), "an entry well inside the budget isn't");
}

/** @brief Whether the timer's worst case is exactly `worst`: counted with a budget one under it, and not at it. */
static bool timer_worst_is(uint32_t worst)
{
    s_config.budget = worst - 1u;
    EXPECT(ERB_OK, "the timer's code passes");
    const bool counted_under = (s_program.counting[0] >> FUNCTION_TIMER) & 1u;
    s_config.budget = worst;
    EXPECT(ERB_OK, "the timer's code passes");
    const bool counted_at = (s_program.counting[0] >> FUNCTION_TIMER) & 1u;
    s_config.budget = 0;
    return counted_under && !counted_at;
}

static void test_worst_case_paths(void)
{
    const uint8_t types[] = {ERB_TYPE_BOOL, ERB_TYPE_INT, ERB_TYPE_INT};
    {
        /* Of two branches only the longer counts: the test, five instructions and the return. */
        const uint32_t code[] = {
            OP_ABX(JF, 0, 4),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(JMP, 0, 5),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(LOADI, 1, 2),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 3, code, 11);
        CHECK(timer_worst_is(7), "two branches count as the longer one");
    }
    {
        /* A loop of 10 counts its longest pass, 7, each time, whether a pass branches or leaves early. */
        const uint32_t code[] = {
            OP_ABX(LOOPSET, 2, 10),
            OP_ABX(JF, 0, 3),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(LOADI, 1, 1),
            OP_ABX(JMP, 0, 1),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(JT, 0, 2),
            OP_ABX(LOADI, 1, 3),
            OP_ABX(LOOP, 2, -8),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 3, code, 10);
        CHECK(timer_worst_is(72), "a loop counts its longest pass times its bound");
    }
    {
        /* A return in one branch ends that path; the other runs on. */
        const uint32_t code[] = {
            OP_ABX(JF, 0, 2),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(RET, 0, 0, 0),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(LOADI, 1, 2),
            OP_ABX(LOADI, 1, 2),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 3, code, 7);
        CHECK(timer_worst_is(5), "a path ends at its return");
    }
    {
        /* Every pass returns, so nothing reaches the LOOP. */
        const uint32_t code[] = {
            OP_ABX(LOOPSET, 2, 10),
            OP_ABX(LOADI, 1, 1),
            OP_ABC(RET, 0, 0, 0),
            OP_ABX(LOOP, 2, -3),
            OP_ABC(RET, 0, 0, 0),
        };
        base();
        set_code_types(FUNCTION_TIMER, types, 3, code, 5);
        CHECK(timer_worst_is(21), "a loop every pass returns from still counts");
    }
    for (uint32_t tests = 16; tests <= 17u; tests++)
    {
        /* Two instructions no path reaches, then `tests` branch targets ahead at once. */
        uint32_t code[40];
        uint32_t words = 0;
        code[words++] = OP_ABX(JMP, 0, 2);
        code[words++] = OP_ABX(LOADI, 1, 1);
        code[words++] = OP_ABX(LOADI, 1, 1);
        for (uint32_t test = 0; test < tests; test++)
        {
            code[words++] = OP_ABX(JT, 0, tests - 1u);
        }
        for (uint32_t test = 0; test < tests; test++)
        {
            code[words++] = OP_ABX(LOADI, 1, 2);
        }
        code[words++] = OP_ABC(RET, 0, 0, 0);
        base();
        set_code_types(FUNCTION_TIMER, types, 3, code, words);
        if (tests == 16u)
        {
            CHECK(timer_worst_is(words - 2u), "code no path reaches isn't counted");
        }
        else
        {
            CHECK(timer_worst_is(words), "a function with too many branch targets ahead is summed");
        }
    }
}

/** @brief Subscribes to sensors.reading (an int and a bool) with a handler of these register types. */
static uint16_t subscribe(TPkg* package, uint8_t first_type, uint8_t second_type)
{
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "sensors.reading";
    package->strings[package->string_count++] = "v:ib";
    const uint8_t types[] = {first_type, second_type};
    const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
    const uint16_t handler = tpkg_function(package, ERB_FUNCTION_KIND_NATIVE_EVENT, 2, 0, types, 2, code, 1);
    package->native_events[package->native_event_count++] = (TNativeEvent){name, 1, (uint16_t)(name + 1), handler};
    return handler;
}

static void test_native_events(void)
{
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    EXPECT(ERB_OK, "a handler of an event the firmware declares");
    CHECK(s_program.native_event_count == 1 && s_program.event_natives[0] == 1, "matched to the firmware's event");

    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_config.native_count = 1;
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        CHECK(!ok && error.status == ERB_ERROR_IMPORT && error.name && strcmp(error.name, "sensors.reading") == 0,
              "a missing event, named");
    }
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].version = 2u;
    EXPECT(ERB_ERROR_IMPORT, "an event of another version");
    {
        static const ErbNative functions[] = {{"sensors.read", 1, "i:i", sensors_read},
                                              {"sensors.reading", 1, "v:ib", sensors_read}};
        subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
        s_config.natives = functions;
        EXPECT(ERB_ERROR_IMPORT, "a native function isn't an event");
    }

    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_INT);
    EXPECT(ERB_ERROR_FUNCTION, "a handler whose parameters aren't the event's");
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].function = FUNCTION_TIMER;
    EXPECT(ERB_ERROR_FUNCTION, "a handler that isn't a native event's");
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].function = 99u;
    EXPECT(ERB_ERROR_FUNCTION, "a handler past the functions");
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].signature = STRING_SIGNATURE;
    EXPECT(ERB_ERROR_FUNCTION, "an event signature that returns a value");

    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    while (s_package_spec.native_event_count <= ERB_MAX_NATIVE_EVENTS)
    {
        s_package_spec.native_events[s_package_spec.native_event_count++] = s_package_spec.native_events[0];
    }
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        CHECK(!ok && error.status == ERB_ERROR_TOO_BIG && error.resource == ERB_RESOURCE_NATIVE_EVENTS
                  && error.needed == ERB_MAX_NATIVE_EVENTS + 1u && error.available == ERB_MAX_NATIVE_EVENTS,
              "more events than the firmware holds, with the amounts");
    }
}

/** @brief A package with the natives test_native_values() checks: text.greet ("s:s") as import 1, clock.shift
 *         ("l:il") as import 2, and a handler of text.named ("v:sl") with these register types. */
static void native_values_package(const uint8_t* handler_types, uint8_t handler_params)
{
    static const ErbNative natives[] = {{"sensors.read", 1, "i:i", sensors_read},
                                        {"text.greet", 1, "s:s", sensors_read},
                                        {"clock.shift", 1, "l:il", sensors_read},
                                        {"text.named", 1, "v:sl", NULL}};
    TPkg* package = base();
    s_config.natives = natives;
    s_config.native_count = 4;
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "text.greet";
    package->strings[package->string_count++] = "s:s";
    package->strings[package->string_count++] = "clock.shift";
    package->strings[package->string_count++] = "l:il";
    package->strings[package->string_count++] = "text.named";
    package->strings[package->string_count++] = "v:sl";
    package->imports[package->import_count++] = (TImport){name, 1, (uint16_t)(name + 1)};
    package->imports[package->import_count++] = (TImport){(uint16_t)(name + 2), 1, (uint16_t)(name + 3)};
    const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
    const uint16_t handler = tpkg_function(
        package, ERB_FUNCTION_KIND_NATIVE_EVENT, handler_params, 0, handler_types, handler_params, code, 1);
    package->native_events[package->native_event_count++] =
        (TNativeEvent){(uint16_t)(name + 4), 1, (uint16_t)(name + 5), handler};
}

static void test_native_values(void)
{
    /* An event's int64 takes an even register, after a gap. */
    const uint8_t named[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR};
    native_values_package(named, 4);
    EXPECT(ERB_OK, "strings and int64s in imports and events");
    const uint8_t packed[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
    native_values_package(packed, 4);
    EXPECT(ERB_ERROR_FUNCTION, "an event's int64 where the gap is");

    const uint8_t strings[] = {ERB_TYPE_STRING, ERB_TYPE_STRING};
    {
        const uint32_t code[] = {OP_ABX(CALLNS, 0, 1), SLOT_LABEL, OP_ABC(RET, 0, 0, 0)};
        native_values_package(named, 4);
        set_code_types(FUNCTION_TIMER, strings, 2, code, 3);
        EXPECT(ERB_OK, "a string result copied into a string slot");
    }
    {
        const uint32_t code[] = {OP_ABX(CALLN, 0, 1), OP_ABC(RET, 0, 0, 0)};
        native_values_package(named, 4);
        set_code_types(FUNCTION_TIMER, strings, 2, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a string result with no slot to copy it into");
    }
    {
        const uint32_t code[] = {OP_ABX(CALLNS, 0, 1), SLOT_COUNT, OP_ABC(RET, 0, 0, 0)};
        native_values_package(named, 4);
        set_code_types(FUNCTION_TIMER, strings, 2, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a string result copied into an int slot");
    }
    {
        const uint8_t ints[] = {ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(CALLNS, 0, 0), SLOT_LABEL, OP_ABC(RET, 0, 0, 0)};
        native_values_package(named, 4);
        set_code_types(FUNCTION_TIMER, ints, 2, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "CALLNS of an int result");
    }
    {
        const uint8_t types[] = {
            ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT64, ERB_TYPE_PAIR};
        const uint32_t code[] = {OP_ABX(CALLN, 0, 2), OP_ABC(RET, 0, 0, 0)};
        native_values_package(named, 4);
        set_code_types(FUNCTION_TIMER, types, 6, code, 2);
        EXPECT(ERB_OK, "an int64 argument and result on even registers");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR};
        const uint32_t code[] = {OP_ABX(CALLN, 0, 2), OP_ABC(RET, 0, 0, 0)};
        native_values_package(named, 4);
        set_code_types(FUNCTION_TIMER, types, 6, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "an int64 argument where the gap is");
    }
}

static void test_native_signatures(void)
{
    ErbNativeCodes codes;
    CHECK(erb_native_codes("{x:i,y:i}:{x:i,y:i}i", &codes) && strcmp(codes.results, "ii") == 0
              && strcmp(codes.params, "iii") == 0 && codes.record,
          "a record's fields are its values, in order");
    CHECK(erb_native_codes("v:{a:{b:l,c_2:s},d:f}b", &codes) && strcmp(codes.results, "") == 0
              && strcmp(codes.params, "lsfb") == 0 && !codes.record,
          "a record may hold records");
    CHECK(erb_native_codes("i:", &codes) && strcmp(codes.results, "i") == 0 && !codes.record, "a plain signature");
    const char* malformed[] = {
        "{x:i",
        "{x:i}",
        "{x:i,}:",
        "{}:",
        "{1x:i}:",
        "{x:q}:",
        "{x i}:",
        "v:{x:i}}",
        "v{x:i}:",
        "v:{x:v}",
        ":",
        "",
    };
    for (size_t index = 0; index < sizeof(malformed) / sizeof(malformed[0]); index++)
    {
        CHECK(!erb_native_codes(malformed[index], &codes), malformed[index]);
    }
    CHECK(erb_native_codes("v:{a:i,b:i,c:i,d:i,e:i,f:i,g:i,h:i}{a:i,b:i,c:i,d:i,e:i,f:i,g:i,h:i}", &codes),
          "16 values");
    CHECK(!erb_native_codes("v:{a:i,b:i,c:i,d:i,e:i,f:i,g:i,h:i}{a:i,b:i,c:i,d:i,e:i,f:i,g:i,h:i}i", &codes),
          "but not 17");
}

/** @brief A package with the natives test_native_records() checks: geo.move ("{x:i,y:i}:{x:i,y:i}i") as import 1,
 *         geo.fix ("{name:s,at:l,ok:b}:") as import 2, geo.pair ("{a:s,b:s}:") as import 3, and a handler of
 *         geo.found ("v:{name:s,at:l}i") with these register types. */
static void native_records_package(const uint8_t* handler_types, uint8_t handler_params)
{
    static const ErbNative natives[] = {{"sensors.read", 1, "i:i", sensors_read},
                                        {"geo.move", 1, "{x:i,y:i}:{x:i,y:i}i", sensors_read},
                                        {"geo.fix", 1, "{name:s,at:l,ok:b}:", sensors_read},
                                        {"geo.pair", 1, "{a:s,b:s}:", sensors_read},
                                        {"geo.found", 1, "v:{name:s,at:l}i", NULL}};
    TPkg* package = base();
    s_config.natives = natives;
    s_config.native_count = 5;
    const uint16_t name = (uint16_t)package->string_count;
    package->strings[package->string_count++] = "geo.move";
    package->strings[package->string_count++] = "{x:i,y:i}:{x:i,y:i}i";
    package->strings[package->string_count++] = "geo.fix";
    package->strings[package->string_count++] = "{name:s,at:l,ok:b}:";
    package->strings[package->string_count++] = "geo.pair";
    package->strings[package->string_count++] = "{a:s,b:s}:";
    package->strings[package->string_count++] = "geo.found";
    package->strings[package->string_count++] = "v:{name:s,at:l}i";
    for (uint16_t index = 0; index < 3; index++)
    {
        package->imports[package->import_count++] =
            (TImport){(uint16_t)(name + 2 * index), 1, (uint16_t)(name + 2 * index + 1)};
    }
    const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
    const uint16_t handler = tpkg_function(
        package, ERB_FUNCTION_KIND_NATIVE_EVENT, handler_params, 0, handler_types, handler_params, code, 1);
    package->native_events[package->native_event_count++] =
        (TNativeEvent){(uint16_t)(name + 6), 1, (uint16_t)(name + 7), handler};
}

static void test_native_records(void)
{
    const uint8_t found[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_INT};
    native_records_package(found, 5);
    EXPECT(ERB_OK, "records in imports and events");
    const uint8_t short_found[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR};
    native_records_package(short_found, 4);
    EXPECT(ERB_ERROR_FUNCTION, "an event's handler without the value after its record");

    {
        const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(CALLN, 0, 1), OP_ABC(RET, 0, 0, 0)};
        native_records_package(found, 5);
        set_code_types(FUNCTION_TIMER, types, 5, code, 2);
        EXPECT(ERB_OK, "a record argument and result, field by field");
        set_code_types(FUNCTION_TIMER, types, 4, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a record result past the registers");
    }
    {
        const uint8_t types[] = {ERB_TYPE_STRING, ERB_TYPE_INT, ERB_TYPE_INT64, ERB_TYPE_PAIR, ERB_TYPE_BOOL};
        const uint32_t code[] = {OP_ABX(CALLNS, 0, 2), SLOT_LABEL, OP_ABC(RET, 0, 0, 0)};
        native_records_package(found, 5);
        set_code_types(FUNCTION_TIMER, types, 5, code, 3);
        EXPECT(ERB_OK, "a record result with a string, copied into a string slot");
        const uint32_t unbuffered[] = {OP_ABX(CALLN, 0, 2), OP_ABC(RET, 0, 0, 0)};
        native_records_package(found, 5);
        set_code_types(FUNCTION_TIMER, types, 5, unbuffered, 2);
        EXPECT(ERB_ERROR_BYTECODE, "a record result with a string and no slot to copy it into");
    }
    {
        /* The slot after the label is a list, not a second string buffer. */
        const uint8_t types[] = {ERB_TYPE_STRING, ERB_TYPE_STRING};
        const uint32_t code[] = {OP_ABX(CALLNS, 0, 3), SLOT_LABEL, OP_ABC(RET, 0, 0, 0)};
        native_records_package(found, 5);
        set_code_types(FUNCTION_TIMER, types, 2, code, 3);
        EXPECT(ERB_ERROR_BYTECODE, "a record's second string with no buffer after the first");
    }
}

static void test_imports_and_inputs(void)
{
    base();
    s_config.native_count = 0;
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        CHECK(!ok && error.status == ERB_ERROR_IMPORT && error.name && strcmp(error.name, "sensors.read") == 0,
              "a missing native, named");
    }
    base()->imports[0].version = 2u;
    EXPECT(ERB_ERROR_IMPORT, "a native of another version");
    base()->imports[0].signature = STRING_HELLO;
    EXPECT(ERB_ERROR_IMPORT, "a native with another signature");
    base();
    while (s_package_spec.import_count <= ERB_MAX_IMPORTS)
    {
        s_package_spec.imports[s_package_spec.import_count++] = s_package_spec.imports[0];
    }
    {
        const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
        bool ok;
        const ErbError error = verify_bytes(s_package, length, &ok);
        CHECK(!ok && error.status == ERB_ERROR_TOO_BIG && error.resource == ERB_RESOURCE_IMPORTS
                  && error.needed == ERB_MAX_IMPORTS + 1u && error.available == ERB_MAX_IMPORTS,
              "more imports than the firmware holds, with the amounts");
    }

    base()->inputs[0].slot = SLOT_ITEMS;
    EXPECT(ERB_ERROR_INPUT, "an input on a list");
    base()->inputs[1] = s_package_spec.inputs[0];
    s_package_spec.input_count = 2u;
    EXPECT(ERB_ERROR_INPUT, "two inputs with one name");
    base()->inputs[0].slot = 99u;
    EXPECT(ERB_ERROR_INPUT, "an input on a slot past the table");
}

static void test_optional_modules(void)
{
    base()->imports[0].optional = 1u;
    s_config.native_count = 0;
    EXPECT(ERB_OK, "an optional native the firmware doesn't offer");
    CHECK(s_program.optional_module_count == 1u && s_program.unavailable == 1u && s_program.natives[0] == ERB_NONE,
          "leaves its module unavailable");
    base()->imports[0].optional = 1u;
    EXPECT(ERB_OK, "an optional native the firmware offers");
    CHECK(s_program.unavailable == 0u && s_program.natives[0] == 0u, "leaves its module available");
    base()->imports[0].optional = 3u;
    EXPECT(ERB_OK, "an optional module past others no import names");
    CHECK(s_program.optional_module_count == 3u, "counts up to the highest");
    base()->imports[0].optional = ERB_MAX_OPTIONAL_MODULES + 1u;
    EXPECT(ERB_ERROR_TABLE, "an optional module past the most a package has");

    /* A module the firmware has only part of isn't there at all. */
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.imports[0].optional = 1u;
    s_package_spec.native_events[0].optional = 1u;
    s_config.native_count = 1;
    EXPECT(ERB_OK, "an optional module missing its event");
    CHECK(s_program.unavailable == 1u && s_program.natives[0] == ERB_NONE && s_program.event_natives[0] == ERB_NONE,
          "doesn't call its method that is there");

    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].optional = 1u;
    s_package_spec.native_events[0].function = ERB_NONE;
    EXPECT(ERB_OK, "an optional module's event with no handler");
    CHECK(s_program.event_natives[0] == 1u, "still matched, so availability counts it");
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].function = ERB_NONE;
    EXPECT(ERB_ERROR_FUNCTION, "a required module's event with no handler");
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.native_events[0].optional = ERB_MAX_OPTIONAL_MODULES + 1u;
    EXPECT(ERB_ERROR_TABLE, "an event's optional module past the most");

    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    s_package_spec.strings[s_package_spec.native_events[0].signature] = "v:iz";
    s_package_spec.native_events[0].optional = 1u;
    s_package_spec.native_events[0].function = ERB_NONE;
    EXPECT(ERB_ERROR_FUNCTION, "an unsubscribed event whose signature has an unknown code");

    {
        const uint8_t types[] = {ERB_TYPE_BOOL};
        const uint32_t code[] = {OP_ABX(AVAIL, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base()->imports[0].optional = 1u;
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_OK, "AVAIL of an optional module");
        base();
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "AVAIL with no optional modules");
    }
    {
        const uint8_t types[] = {ERB_TYPE_INT};
        const uint32_t code[] = {OP_ABX(AVAIL, 0, 0), OP_ABC(RET, 0, 0, 0)};
        base()->imports[0].optional = 1u;
        set_code_types(FUNCTION_TIMER, types, 1, code, 2);
        EXPECT(ERB_ERROR_BYTECODE, "AVAIL into an int");
    }
}

static void test_debug(void)
{
    base()->debug_build_id = 1u;
    EXPECT(ERB_ERROR_DEBUG, "a debug table for another build");
    base()->debug_entries[0] = (TDebugEntry){FUNCTION_UPDATE, 0, 1, 1};
    EXPECT(ERB_ERROR_DEBUG, "an entry on an extension word");
    base()->debug_entries[1] = (TDebugEntry){FUNCTION_BOOT, 0, 0, 1};
    s_package_spec.debug_entry_count = 2u;
    EXPECT(ERB_ERROR_DEBUG, "entries out of order");
    base()->debug_entries[0].file = 3u;
    EXPECT(ERB_ERROR_DEBUG, "an entry naming no file");
    base()->debug_names[0] = 7u;
    EXPECT(ERB_ERROR_DEBUG, "a function name past the strings");
    base()->debug_strings[0] = "\xFF";
    EXPECT(ERB_ERROR_DEBUG, "a malformed debug string");
    base()->has_debug = false;
    EXPECT(ERB_OK, "no debug table is fine");
}

static void test_panel_debug(void)
{
    /* Each panel's table names its panel; a package's panels can each have their own. */
    two_panels()->debug_panels[0] = 1u;
    s_package_spec.debug_panels[1] = 0u;
    s_package_spec.debug_table_count = 2u;
    s_config.screen_width = TPKG_SCREEN + 80u;
    EXPECT(ERB_OK, "a table for each panel");
    CHECK(s_program.debug_entries == s_program.debug + ERB_DEBUG_HEADER_SIZE, "the second panel's is the first");
    two_panels()->debug_panels[0] = 1u;
    s_package_spec.debug_entries[0].offset = 1u;
    EXPECT(ERB_OK, "another panel's table isn't checked");
    CHECK(s_program.debug_entries == NULL, "and isn't used");
    two_panels()->debug_panels[1] = 0u;
    s_package_spec.debug_table_count = 2u;
    EXPECT(ERB_ERROR_DEBUG, "two tables for one panel");
    base()->debug_panels[0] = 1u;
    EXPECT(ERB_ERROR_DEBUG, "a table for a panel the package doesn't declare");
    base()->debug_table_count = 0u;
    EXPECT(ERB_ERROR_DEBUG, "an empty debug section");
}

/** @brief A package that leaves its pack out, and the pack the firmware keeps for it. */
/*----------------------------------------------------------------------------------------------------------------------
 - Reserved fields
 ---------------------------------------------------------------------------------------------------------------------*/

static uint32_t s_built_length;

/** @brief Builds the spec's package and finds one of the panel's tables in it; table 0 is the debug section. */
static uint8_t* built_table(uint16_t table_id)
{
    uint8_t* package = (uint8_t*)s_package;
    s_built_length = tpkg_build(&s_package_spec, package);
    ErContainer container;
    if (er_container_scan(package, s_built_length, &container) != ER_CONTAINER_OK)
    {
        return NULL;
    }
    uint8_t* program = NULL;
    for (uint32_t index = 0; index < container.section_count; index++)
    {
        uint8_t* data = package + (container.sections[index].data - package);
        if (container.sections[index].type == ERB_SECTION_DEBUG && table_id == 0u)
        {
            return data;
        }
        if (container.sections[index].type == ERB_SECTION_PROGRAM)
        {
            program = data;
        }
    }
    if (!program || table_id == 0u)
    {
        return NULL;
    }
    const uint8_t* directory = program + ERB_HEADER_SIZE + erb_u16(program + ERB_HEADER_PANEL_COUNT_AT) * ERB_PANEL_SIZE
                               + erb_u16(program + ERB_HEADER_NEED_COUNT_AT) * ERB_NEED_SIZE;
    for (uint32_t index = 0; index < erb_u16(program + ERB_HEADER_TABLE_COUNT_AT); index++)
    {
        const uint8_t* entry = directory + index * ERB_DIRECTORY_SIZE;
        if (erb_u16(entry + ERB_DIRECTORY_ID_AT) == table_id)
        {
            return program + erb_u32(entry + ERB_DIRECTORY_OFFSET_AT);
        }
    }
    return NULL;
}

/** @brief Sets one reserved byte of the package built_table() built, and checks the package is refused for it. */
static void expect_reserved(uint8_t* field, ErbStatus expected, const char* what, int line)
{
    s_checked++;
    if (!field)
    {
        printf("FAIL line %d (%s): the package has no such table\n", line, what);
        s_failed = 1;
        return;
    }
    bool ok;
    ErbError error = verify_bytes(s_package, s_built_length, &ok);
    if (!ok)
    {
        printf("FAIL line %d (%s): refused before the field was set (%s)\n", line, what, error.detail);
        s_failed = 1;
        return;
    }
    *field = 1u;
    tb_put32((uint8_t*)s_package + 8, er_crc32((const uint8_t*)s_package + 12, s_built_length - 12u));
    error = verify_bytes(s_package, s_built_length, &ok);
    if (ok || error.status != expected)
    {
        printf("FAIL line %d (%s): expected %s, got %s\n",
               line,
               what,
               erb_status_name(expected),
               ok ? "ok" : erb_status_name(error.status));
        s_failed = 1;
    }
}

#define EXPECT_RESERVED(field, status, what) expect_reserved(field, status, what, __LINE__)

/** @brief table + offset, or NULL with no table. */
static uint8_t* field_at(uint8_t* table, uint32_t offset)
{
    return table ? table + offset : NULL;
}

static void test_reserved_fields(void)
{
    uint8_t* table;
    base();
    table = built_table(ERB_TABLE_ROWS);
    EXPECT_RESERVED(field_at(table, ERB_HEADERS_FIRST_AT + ERB_ROW_RESERVED_AT), ERB_ERROR_STATE, "a row layout");
    base();
    table = built_table(ERB_TABLE_ROWS);
    EXPECT_RESERVED(
        field_at(table, ERB_HEADERS_FIRST_AT + s_package_spec.row_count * ERB_ROW_SIZE + ERB_FIELD_RESERVED_AT),
        ERB_ERROR_STATE,
        "a row field");
    base();
    table = built_table(ERB_TABLE_PROPS);
    EXPECT_RESERVED(
        field_at(table, ERB_HEADERS_FIRST_AT + s_package_spec.prop_set_count * ERB_SET_SIZE + ERB_PROP_RESERVED_AT),
        ERB_ERROR_PROP,
        "a prop entry");
    base();
    table = built_table(ERB_TABLE_TEMPLATES);
    EXPECT_RESERVED(field_at(table, ERB_HEADERS_FIRST_AT + ERB_TEMPLATE_RESERVED_AT), ERB_ERROR_TEMPLATE, "a template");
    base();
    table = built_table(ERB_TABLE_TEMPLATES);
    EXPECT_RESERVED(field_at(table, ERB_HEADERS_FIRST_AT + erb_u32(table) * ERB_TEMPLATE_SIZE + ERB_NODE_RESERVED_AT),
                    ERB_ERROR_TEMPLATE,
                    "a template node");
    base();
    table = built_table(ERB_TABLE_ANIMATIONS);
    EXPECT_RESERVED(field_at(table, ERB_ANIMATION_RESERVED_AT), ERB_ERROR_ANIMATION, "an animation");
    base();
    table = built_table(ERB_TABLE_TAPES);
    EXPECT_RESERVED(field_at(table, ERB_TAPE_HEADER_SIZE + ERB_TAPE_RESERVED_AT), ERB_ERROR_TAPE, "a tape");
    base();
    table = built_table(ERB_TABLE_TAPES);
    EXPECT_RESERVED(field_at(table, (table ? erb_u32(table + ERB_TAPES_PAINTS_AT) : 0u) + ERB_PAINT_RESERVED_AT),
                    ERB_ERROR_TAPE,
                    "a paint");
    keyboard();
    table = built_table(ERB_TABLE_KEYBOARD);
    EXPECT_RESERVED(field_at(table, ERB_KEYBOARD_RESERVED_AT), ERB_ERROR_TABLE, "the keyboard header's spare byte");
    keyboard();
    table = built_table(ERB_TABLE_KEYBOARD);
    EXPECT_RESERVED(field_at(table, ERB_KEYBOARD_END_RESERVED_AT), ERB_ERROR_TABLE, "the keyboard header's end");
    const TKeyboard* layout = keyboard();
    table = built_table(ERB_TABLE_KEYBOARD);
    EXPECT_RESERVED(
        field_at(table,
                 ERB_KEYBOARD_HEADER_SIZE
                     + (layout->layout_count + layout->layer_count + layout->row_count) * ERB_KEYBOARD_GROUP_SIZE
                     + ERB_KEY_RESERVED_AT),
        ERB_ERROR_TABLE,
        "a keyboard key");
    subscribe(base(), ERB_TYPE_INT, ERB_TYPE_BOOL);
    table = built_table(ERB_TABLE_NATIVE_EVENTS);
    EXPECT_RESERVED(field_at(table, ERB_NATIVE_EVENT_RESERVED_AT), ERB_ERROR_TABLE, "a native event");
    base();
    table = built_table(ERB_TABLE_INTERPOLATIONS);
    EXPECT_RESERVED(field_at(table, ERB_INTERPOLATION_RESERVED_AT), ERB_ERROR_ANIMATION, "an interpolation");
    base();
    table = built_table(0u);
    EXPECT_RESERVED(
        field_at(table, ERB_DEBUG_HEADER_SIZE + ERB_DEBUG_ENTRY_RESERVED_AT), ERB_ERROR_DEBUG, "a debug entry");
}

/** @brief Adds a helper with @p registers registers, so a table whose size follows the functions can be made odd. */
static void add_helper(TPkg* package, uint8_t registers)
{
    const uint8_t types[] = {ERB_TYPE_INT, ERB_TYPE_INT, ERB_TYPE_INT};
    const uint32_t code[] = {OP_ABC(RET, 0, 0, 0)};
    package->debug_names[package->function_count] = 0u;
    tpkg_function(package, ERB_FUNCTION_KIND_HELPER, 0, 0, types, registers, code, 1);
}

static uint32_t strings_bytes(const char* const* strings, uint32_t count)
{
    uint32_t bytes = 4u + count * 4u;
    for (uint32_t index = 0; index < count; index++)
    {
        bytes += (uint32_t)strlen(strings[index]) + 1u;
    }
    return bytes;
}

static void test_table_padding(void)
{
    uint8_t* table;

    /* A third value makes the enum values an odd count, so the table ends in a padding u16. */
    base()->enum_values[2] = STRING_ON;
    s_package_spec.enum_value_count = 3;
    s_package_spec.enum_sets[0].count = 3;
    table = built_table(ERB_TABLE_ENUMS);
    EXPECT_RESERVED(
        field_at(table, ERB_HEADERS_FIRST_AT + ERB_SET_SIZE + 3u * sizeof(uint16_t)), ERB_ERROR_TABLE, "enums padding");
    base()->enum_values[2] = STRING_ON;
    s_package_spec.enum_value_count = 5;
    s_package_spec.enum_sets[0].count = 3;
    EXPECT(ERB_ERROR_TABLE, "enum values no set names");

    with_callbacks();
    s_package_spec.callback_members[2] = s_package_spec.callback_members[0];
    s_package_spec.callback_member_count = 3;
    s_package_spec.callback_sets[0].count = 3;
    table = built_table(ERB_TABLE_CALLBACKS);
    EXPECT_RESERVED(field_at(table, ERB_HEADERS_FIRST_AT + ERB_SET_SIZE + 3u * sizeof(uint16_t)),
                    ERB_ERROR_TABLE,
                    "callbacks padding");

    if ((strings_bytes(base()->strings, s_package_spec.string_count) & 3u) == 0u)
    {
        s_package_spec.strings[s_package_spec.string_count++] = "a";
    }
    table = built_table(ERB_TABLE_STRINGS);
    EXPECT_RESERVED(field_at(table, strings_bytes(s_package_spec.strings, s_package_spec.string_count)),
                    ERB_ERROR_STRING,
                    "strings padding");

    if ((base()->function_count & 1u) == 0u)
    {
        add_helper(&s_package_spec, 1);
    }
    table = built_table(0u);
    EXPECT_RESERVED(field_at(table,
                             ERB_DEBUG_HEADER_SIZE + s_package_spec.debug_entry_count * ERB_DEBUG_ENTRY_SIZE
                                 + s_package_spec.function_count * (uint32_t)sizeof(uint16_t)),
                    ERB_ERROR_DEBUG,
                    "debug function name padding");

    if ((strings_bytes(base()->debug_strings, s_package_spec.debug_string_count) & 3u) == 0u)
    {
        s_package_spec.debug_strings[s_package_spec.debug_string_count++] = "a";
    }
    table = built_table(0u);
    EXPECT_RESERVED(field_at(table,
                             ERB_DEBUG_HEADER_SIZE + s_package_spec.debug_entry_count * ERB_DEBUG_ENTRY_SIZE
                                 + ((s_package_spec.function_count * (uint32_t)sizeof(uint16_t) + 3u) & ~3u)
                                 + strings_bytes(s_package_spec.debug_strings, s_package_spec.debug_string_count)),
                    ERB_ERROR_DEBUG,
                    "debug strings padding");
}

static TPkg* base_by_reference(void)
{
    static uint32_t kept[256];
    base()->assets_by_reference = true;
    memcpy(kept, s_package_spec.assets, s_package_spec.assets_length);
    s_config.assets = kept;
    s_config.assets_bytes = s_package_spec.assets_length;
    return &s_package_spec;
}

static void test_assets_reference(void)
{
    base_by_reference();
    EXPECT(ERB_OK, "a package without its pack, on a firmware that keeps the same one");
    base()->assets_by_reference = true;
    EXPECT(ERB_ERROR_OTHER_ASSETS, "the same package on a firmware that keeps none");
    base_by_reference()->assets_reference_crc = 0x12345678u;
    EXPECT(ERB_ERROR_OTHER_ASSETS, "a package built against another pack");
    base_by_reference();
    s_config.assets_bytes -= 4u;
    EXPECT(ERB_ERROR_OTHER_ASSETS, "a firmware pack of another length");
    base_by_reference();
    s_config.assets = (const uint8_t*)s_config.assets + 1;
    EXPECT(ERB_ERROR_OTHER_ASSETS, "a firmware pack off a word boundary");
    base_by_reference()->assets_reference_size = 4u;
    EXPECT(ERB_ERROR_NOT_FLOW_B, "a short assets reference");
    base_by_reference()->assets_twice = true;
    EXPECT(ERB_ERROR_NOT_FLOW_B, "a pack and a reference to one");

    /* The pack inside a package is the one a firmware keeps. */
    base();
    const uint32_t length = tpkg_build(&s_package_spec, (uint8_t*)s_package);
    const void* assets = NULL;
    uint32_t assets_bytes = 0u;
    CHECK(erb_package_assets(s_package, length, NULL, &assets, &assets_bytes), "a package's pack is found");
    CHECK(assets_bytes == s_package_spec.assets_length && memcmp(assets, s_package_spec.assets, assets_bytes) == 0,
          "in place, whole");
    s_config.verify = hook;
    s_config.context = &s_hook;
    s_hook.answer = false;
    CHECK(!erb_package_assets(s_package, length, &s_config, &assets, &assets_bytes),
          "but not in a package the firmware's hook refuses");
    s_hook.answer = true;
    CHECK(erb_package_assets(s_package, length, &s_config, &assets, &assets_bytes), "only in one it takes");
    base()->assets_length = 0u;
    CHECK(
        !erb_package_assets(s_package, tpkg_build(&s_package_spec, (uint8_t*)s_package), NULL, &assets, &assets_bytes),
        "a package with none has none to find");
    CHECK(!erb_package_assets(NULL, 0u, NULL, &assets, &assets_bytes), "nor has no package");
}

static void test_assets(void)
{
    base()->assets_length = 20u;
    EXPECT(ERB_ERROR_ASSETS, "a truncated asset pack");
    base()->assets[4] = 9u;
    EXPECT(ERB_ERROR_ASSETS, "an asset pack of an unknown version");
    /* A font, with no room for it. The pack is 36 bytes, so two bytes of padding put its glyph table on a word. */
    static const uint8_t font[] = {
        1, 0, 'f', 16, 0, 18, 0, 14, 0, 1, 'A', 0, 'A', 0, 1, 0, 0, 0, 1, 0,    0,
        0, 0, 0,   0,  0, 0,  0, 1,  0, 1, 0,   0, 0,   0, 0, 1, 0, 0, 0, 0xFF,
    };
    base();
    s_package_spec.assets[TEST_FONT_COUNT_AT] = 1u;
    memcpy(s_package_spec.assets + s_package_spec.assets_length, font, sizeof(font));
    s_package_spec.assets_length += sizeof(font);
    EXPECT(ERB_ERROR_TOO_BIG, "a font with no font storage");
    static ERBitmapFont fonts[1];
    static ErAssetsStorage storage = {fonts, 1, 0};
    s_config.fonts = &storage;
    EXPECT(ERB_OK, "the same font with room for it");

    base();
    s_package_spec.assets[21] = 0u; /* the image's width */
    EXPECT(ERB_ERROR_ASSETS, "an image with no width");

    base()->assets[TEST_FONT_COUNT_AT] = 1u;
    memcpy(s_package_spec.assets + s_package_spec.assets_length, font, sizeof(font));
    s_package_spec.assets_length += sizeof(font);
    static ErAssetsStorage no_fonts_array = {NULL, 1, 0};
    s_config.fonts = &no_fonts_array;
    EXPECT(ERB_ERROR_TOO_BIG, "a font with font storage that has a count but no array");
}

/** @brief A font for the test pack: each glyph is glyph_width by glyph_height pixels at bitmap_offset. */
typedef struct
{
    const char* family;
    uint16_t pixel_size;
    uint8_t format;
    uint16_t first;
    uint16_t last;
    uint16_t glyph_count;
    uint16_t glyph_width;
    uint32_t bitmap_offset;
    uint32_t bitmap_length;
    uint16_t extras_count;
    uint32_t extra_codepoints[2];
    uint16_t glyph_height;
    uint16_t encoding;
    const uint8_t* bitmap; /**< NULL for all ones. */
} TestFont;

/** @brief A font that passes every check: 'A' only, one 1-bit pixel. */
static TestFont good_font(const char* family, uint16_t pixel_size)
{
    return (TestFont){family, pixel_size, ER_FONT_FORMAT_1BIT, 'A', 'A', 1u, 1u, 0u, 1u, 0u, {0u, 0u}, 1u, 0u, NULL};
}

static void put_u8(uint8_t value)
{
    s_package_spec.assets[s_package_spec.assets_length++] = value;
}

static void put_u16(uint32_t value)
{
    put_u8(value & 0xFFu);
    put_u8((value >> 8) & 0xFFu);
}

static void put_u32(uint32_t value)
{
    put_u16(value & 0xFFFFu);
    put_u16(value >> 16);
}

static void put_glyph(const TestFont* font)
{
    put_u32(font->bitmap_offset);
    put_u16(font->glyph_width);
    put_u16(font->glyph_height);
    put_u16(0u);
    put_u16(0u);
    put_u16(font->glyph_width); /* advance */
    put_u16(font->encoding);
}

/** @brief Appends @p font to the baseline pack and counts it in the pack's header. */
static void add_font(const TestFont* font)
{
    s_package_spec.assets[TEST_FONT_COUNT_AT]++;
    const size_t name_length = strlen(font->family);
    put_u16((uint32_t)name_length);
    memcpy(s_package_spec.assets + s_package_spec.assets_length, font->family, name_length);
    s_package_spec.assets_length += (uint32_t)name_length;
    put_u16(font->pixel_size);
    put_u16(font->pixel_size + 2u); /* line height */
    put_u16(font->pixel_size - 2u); /* baseline */
    put_u8(font->format);
    put_u16(font->first);
    put_u16(font->last);
    put_u16(font->glyph_count);
    put_u16(font->extras_count);
    put_u32(font->bitmap_length);
    while (s_package_spec.assets_length & 3u)
    {
        put_u8(0u);
    }
    for (uint16_t glyph_index = 0; glyph_index < font->glyph_count; glyph_index++)
    {
        put_glyph(font);
    }
    for (uint16_t extra_index = 0; extra_index < font->extras_count; extra_index++)
    {
        put_u32(font->extra_codepoints[extra_index]);
        put_glyph(font);
    }
    for (uint32_t byte_index = 0; byte_index < font->bitmap_length; byte_index++)
    {
        put_u8(font->bitmap ? font->bitmap[byte_index] : 0xFFu);
    }
}

/** @brief Appends a 1x1 ARGB image to the baseline pack (before any font) and counts it in the pack's header. */
static void add_image(const char* name)
{
    s_package_spec.assets[TEST_IMAGE_COUNT_AT]++;
    const size_t name_length = strlen(name);
    put_u16((uint32_t)name_length);
    memcpy(s_package_spec.assets + s_package_spec.assets_length, name, name_length);
    s_package_spec.assets_length += (uint32_t)name_length;
    put_u32(1u);
    put_u32(1u);
    put_u8(0u); /* ARGB8888 */
    while (s_package_spec.assets_length % 4u)
    {
        put_u8(0u);
    }
    put_u32(COLOR_WHITE);
}

static void test_image_index(void)
{
    base();
    add_image("c");
    add_image("a");
    add_image("imh");
    add_image("b");
    uint32_t names[8];
    ErAssetsInfo info;
    CHECK(er_assets_check_pack_images(s_package_spec.assets, s_package_spec.assets_length, &info, names, 8u)
              && info.images == 5u,
          "a pack's images are listed");
    static const char* const present[] = {"a", "b", "c", "img", "imh"};
    for (uint32_t index = 0; index < 5u; index++)
    {
        CHECK(er_assets_find_image(s_package_spec.assets, names, info.images, present[index]),
              "a listed image is found");
    }
    static const char* const absent[] = {"", "d", "im", "imgs", "A"};
    for (uint32_t index = 0; index < 5u; index++)
    {
        CHECK(!er_assets_find_image(s_package_spec.assets, names, info.images, absent[index]),
              "an image it lacks isn't");
    }
    ERPoolLimits limits;
    er_pool_limits(&limits);
    if (limits.images >= info.images)
    {
        EXPECT(ERB_OK, "an image prop is found among several images");
    }
    else
    {
        EXPECT(ERB_ERROR_ASSETS, "more images than the image registry holds");
    }
    CHECK(er_assets_check_pack_images(s_package_spec.assets, s_package_spec.assets_length, &info, names, 2u)
              && info.images == 5u,
          "images past the list's capacity are still counted");
}

/** @brief Storage for as many one-glyph fonts as the font registry can be asked to hold, and more. */
#define FONT_STORAGE_FONTS 160u

static void give_font_storage(void)
{
    static ERBitmapFont fonts[FONT_STORAGE_FONTS];
    static ErAssetsStorage storage;
    storage = (ErAssetsStorage){fonts, FONT_STORAGE_FONTS, 0};
    s_config.fonts = &storage;
}

/** @brief The baseline package with one font, and room for its tables. */
static void expect_font(const TestFont* font, ErbStatus status, const char* what, int line)
{
    base();
    add_font(font);
    give_font_storage();
    expect(status, what, line);
}

/** @brief Checks a font whose one glyph, 100 by 3 pixels at 4 bits, is stored as the runs in @p bytes. */
static void expect_runs(const uint8_t* bytes, uint32_t byte_count, ErbStatus status, const char* what, int line)
{
    TestFont font = good_font("f", 16u);
    font.format = ER_FONT_FORMAT_4BIT;
    font.glyph_width = 100u;
    font.glyph_height = 3u;
    font.encoding = ER_GLYPH_RLE;
    font.bitmap = bytes;
    font.bitmap_length = byte_count;
    expect_font(&font, status, what, line);
}

static void test_glyph_runs(void)
{
#define EXPECT_RUNS(status, what, ...)                                                                                 \
    do                                                                                                                 \
    {                                                                                                                  \
        static const uint8_t bytes[] = {__VA_ARGS__};                                                                  \
        expect_runs(bytes, sizeof(bytes), status, what, __LINE__);                                                     \
    } while (0)

    /* Rows: 100 solid; the same again; 30 empty, 3 packed pixels, 67 solid. */
    EXPECT_RUNS(ERB_OK, "a run-length glyph", 6, 0, 6, 0, 8, 0, 0xE0, 99, 0x1D, 0x82, 0x12, 0x30, 0xE0, 66);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a row offset table cut short", 6, 0, 6, 0, 6);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a row past the end of the bitmap", 6, 0, 6, 0, 8, 0, 0xE0, 99);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a row that starts away from the last one's end", 6, 0, 6, 0, 7, 0, 0xE0, 99, 99);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a first row inside the offset table", 0, 0, 0, 0, 0, 0, 0xE0, 99);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a row wider than the glyph", 6, 0, 6, 0, 6, 0, 0xE0, 100);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a row narrower than the glyph", 6, 0, 6, 0, 6, 0, 0xE0, 98);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "a long run without its second byte", 6, 0, 6, 0, 6, 0, 0xE0);
    EXPECT_RUNS(ERB_ERROR_ASSETS, "packed pixels past the end of the bitmap", 6, 0, 6, 0, 6, 0, 0x3F, 0xA3, 0, 0);
#undef EXPECT_RUNS

    TestFont font = good_font("f", 16u);
    font.encoding = ER_GLYPH_RLE + 1u;
    expect_font(&font, ERB_ERROR_ASSETS, "a glyph encoding the engine can't draw", __LINE__);
}

static void test_fonts(void)
{
    TestFont font = good_font("f", 16u);
    expect_font(&font, ERB_OK, "a font that passes every check", __LINE__);
    font.format = 3u;
    expect_font(&font, ERB_ERROR_ASSETS, "a font format the engine can't draw", __LINE__);
    font = good_font("f", 16u);
    font.first = 'B';
    expect_font(&font, ERB_ERROR_ASSETS, "a font whose range ends before it starts", __LINE__);
    font = good_font("f", 16u);
    font.last = 'B';
    expect_font(&font, ERB_ERROR_ASSETS, "a dense glyph array shorter than its range", __LINE__);
    font = good_font("f", 16u);
    font.bitmap_offset = 1u;
    expect_font(&font, ERB_ERROR_ASSETS, "a glyph that starts past its font's bitmap", __LINE__);
    font = good_font("f", 16u);
    font.glyph_width = 9u; /* two bytes a row at 1 bit */
    expect_font(&font, ERB_ERROR_ASSETS, "a glyph that runs past its font's bitmap", __LINE__);
    font = good_font("f", 16u);
    font.extras_count = 2u;
    font.extra_codepoints[0] = 300u;
    font.extra_codepoints[1] = 200u;
    expect_font(&font, ERB_ERROR_ASSETS, "extra glyphs out of codepoint order", __LINE__);
    font.extra_codepoints[1] = 400u;
    expect_font(&font, ERB_OK, "extra glyphs in order", __LINE__);
    font = good_font("f", 500u);
    font.glyph_width = 300u;
    font.bitmap_length = 38u; /* 300 pixels at 1 bit */
    expect_font(&font, ERB_OK, "a 500 px font with a glyph wider than a byte holds", __LINE__);
    font.bitmap_length = 37u;
    expect_font(&font, ERB_ERROR_ASSETS, "a wide glyph that runs past its font's bitmap", __LINE__);

    ERPoolLimits limits;
    er_pool_limits(&limits);
    static char families[64][4];
    const uint32_t name_count = sizeof(families) / sizeof(families[0]);
    if (limits.font_families + 1u > name_count || limits.font_sizes + 1u > FONT_STORAGE_FONTS)
    {
        CHECK(false, "the test has enough family names and font storage for the registry's limits");
        return;
    }
    for (uint32_t name_index = 0; name_index < name_count; name_index++)
    {
        snprintf(families[name_index], sizeof(families[0]), "f%02u", (unsigned)(name_index % 100u));
    }
    base();
    give_font_storage();
    for (uint32_t family_index = 0; family_index < limits.font_families; family_index++)
    {
        font = good_font(families[family_index], 16u);
        add_font(&font);
    }
    EXPECT(ERB_OK, "as many font families as the registry holds");
    font = good_font(families[limits.font_families], 16u);
    add_font(&font);
    EXPECT(ERB_ERROR_ASSETS, "one family more than the registry holds");

    /* The registry compares ER_FONT_FAMILY_MAX bytes, so these two are one family. */
    base();
    give_font_storage();
    for (uint32_t family_index = 0; family_index + 1u < limits.font_families; family_index++)
    {
        font = good_font(families[family_index], 16u);
        add_font(&font);
    }
    font = good_font("a family name longer than the registry keeps: one", 16u);
    add_font(&font);
    font = good_font("a family name longer than the registry keeps: two", 18u);
    add_font(&font);
    EXPECT(ERB_OK, "names that differ past ER_FONT_FAMILY_MAX are one family");

    base();
    give_font_storage();
    for (uint32_t size_index = 0; size_index < limits.font_sizes; size_index++)
    {
        font = good_font("f", (uint16_t)(8u + size_index));
        add_font(&font);
    }
    EXPECT(ERB_OK, "as many sizes of one family as the registry holds");
    font = good_font("f", (uint16_t)(8u + limits.font_sizes));
    add_font(&font);
    EXPECT(ERB_ERROR_ASSETS, "one size more than the registry holds");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Messages
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_messages(void)
{
    ErbError error;
    memset(&error, 0, sizeof(error));
    error.function = ERB_NONE;
    error.status = ERB_ERROR_TOO_BIG;
    error.resource = ERB_RESOURCE_ARENA;
    error.needed = 30000;
    error.available = 24576;
    char text[128];
    erb_error_message(&error, text, sizeof(text));
    CHECK(strcmp(text, "arena: needs 30,000 B, firmware reserves 24,576 B") == 0, "the arena message has the amounts");

    error.resource = ERB_RESOURCE_NODES;
    error.needed = 1234567;
    error.available = 512;
    erb_error_message(&error, text, sizeof(text));
    CHECK(strcmp(text, "nodes: needs 1,234,567, firmware reserves 512") == 0, "a count has no unit");

    error.status = ERB_ERROR_ENGINE_ABI;
    error.needed = 9;
    erb_error_message(&error, text, sizeof(text));
    CHECK(strstr(text, "built for engine ABI 9") != NULL, "the ABI message names the package's level");

    error.status = ERB_ERROR_IMPORT;
    error.name = "sensors.read";
    erb_error_message(&error, text, sizeof(text));
    CHECK(strcmp(text, "missing native module: sensors.read") == 0, "the import message names the module");

    error.status = ERB_ERROR_TRAP;
    error.name = NULL;
    error.file = "App.jsx";
    error.line = 41;
    erb_error_message(&error, text, sizeof(text));
    CHECK(strcmp(text, "app stopped at App.jsx:41") == 0, "a fault with a debug table names the source line");

    error.file = NULL;
    error.function = 3;
    error.offset = 12;
    error.build_id = 0xABCD;
    erb_error_message(&error, text, sizeof(text));
    CHECK(strcmp(text, "app stopped in function 3 at 12 (build 0000abcd)") == 0,
          "a fault without one names the function, offset and build");

    erb_error_message(&error, text, 8);
    CHECK(strlen(text) == 7u, "a message is cut to the buffer");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Main
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    test_baseline_passes();
    test_container();
    test_signature();
    test_reserved_fields();
    test_table_padding();
    test_header();
    test_panel_and_needs();
    test_directory();
    test_panel_tables();
    test_layout_checks();
    test_strings();
    test_arena();
    test_slots();
    test_lists();
    test_props();
    test_templates();
    test_bindings();
    test_interps();
    test_anims();
    test_tapes();
    test_size_needs();
    test_vector_code();
    test_keyboard();
    test_functions();
    test_bytecode();
    test_control_flow();
    test_calls();
    test_callbacks();
    test_budget();
    test_worst_case_paths();
    test_imports_and_inputs();
    test_native_events();
    test_native_values();
    test_native_signatures();
    test_native_records();
    test_optional_modules();
    test_debug();
    test_panel_debug();
    test_assets();
    test_assets_reference();
    test_fonts();
    test_glyph_runs();
    test_image_index();
    test_messages();

    if (s_failed)
    {
        return 1;
    }
    printf("All %d Flow B verifier checks passed\n", s_checked);
    return 0;
}
