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
 * Container load test: an asset pack that fails to load fails the whole container, before anything is
 * registered or run. An app that registers nothing loads, and the error screen says so.
 */

#include "er_container.h"
#include "er_error_screen.h"
#include "er_host.h"
#include "er_runtime.h"
#include "er_scene.h"
#include "erpk_pack.h"
#include "host_harness.h"
#include "quickjs.h"

#include <stdio.h>
#include <string.h>

/** @brief Screen the test runtime is configured for. */
#define TEST_SCREEN_WIDTH 320
#define TEST_SCREEN_HEIGHT 240

/*----------------------------------------------------------------------------------------------------------------------
 - Test helpers
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_failed = 0;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL: %s\n", (message));                                                                           \
            s_failed = 1;                                                                                              \
        }                                                                                                              \
    } while (0)

/** @brief The QuickJS tag er_runtime accepts. */
static const char QJS_TAG[] = "v0.15.0";

/** @brief ERCF layout: magic, version, CRC, then the tag; the CRC covers everything after the header. */
#define CONTAINER_VERSION_OFFSET 4
#define CONTAINER_CRC_OFFSET 8
#define CONTAINER_HEADER_BYTES 12u
#define CONTAINER_MAGIC_BYTES 4
#define CONTAINER_COUNT_BYTES 4u

/** @brief A section's header: its type, then its length. */
#define SECTION_LENGTH_OFFSET 4u
#define SECTION_HEADER_BYTES 8u

/** @brief Words in the container buffer. */
#define CONTAINER_WORDS 2048

/* Word-aligned, so where a section lands depends only on its offset. */
static uint32_t s_container_words[CONTAINER_WORDS];
static uint8_t* const s_container = (uint8_t*)s_container_words;
static size_t s_container_length;
static size_t s_pack_offset; /* where build_with_pack put the pack */

static void put_u32(uint8_t* destination, uint32_t value)
{
    destination[0] = (uint8_t)(value & 0xFFu);
    destination[1] = (uint8_t)((value >> 8) & 0xFFu);
    destination[2] = (uint8_t)((value >> 16) & 0xFFu);
    destination[3] = (uint8_t)((value >> 24) & 0xFFu);
}

static void container_begin(uint32_t section_count)
{
    const uint16_t tag_length = (uint16_t)(sizeof(QJS_TAG) - 1u);
    memcpy(s_container, "ERCF", CONTAINER_MAGIC_BYTES);
    put_u32(s_container + CONTAINER_VERSION_OFFSET, ER_CONTAINER_FORMAT_VERSION);
    s_container_length = CONTAINER_HEADER_BYTES;
    s_container[s_container_length++] = (uint8_t)(tag_length & 0xFFu);
    s_container[s_container_length++] = (uint8_t)(tag_length >> 8);
    memcpy(s_container + s_container_length, QJS_TAG, tag_length);
    s_container_length += tag_length;
    put_u32(s_container + s_container_length, section_count);
    s_container_length += CONTAINER_COUNT_BYTES;
}

static void container_section(uint32_t type, const void* data, size_t length)
{
    put_u32(s_container + s_container_length, type);
    put_u32(s_container + s_container_length + SECTION_LENGTH_OFFSET, (uint32_t)length);
    s_container_length += SECTION_HEADER_BYTES;
    memcpy(s_container + s_container_length, data, length);
    s_container_length += length;
}

static void container_seal(void)
{
    put_u32(s_container + CONTAINER_CRC_OFFSET,
            er_crc32(s_container + CONTAINER_HEADER_BYTES, s_container_length - CONTAINER_HEADER_BYTES));
}

static const uint8_t s_bytecode[] = {0u};

/** @brief Room for the last line the runtime logged. */
#define LOG_LINE_BYTES 256

static char s_last_log[LOG_LINE_BYTES];

static void log_line(const char* line)
{
    snprintf(s_last_log, sizeof(s_last_log), "%s", line);
    printf("%s\n", line);
}

/** @brief Adds a section of the bytecode of @p source; false when this build can't compile it. */
static bool container_source(uint32_t type, const char* source)
{
    size_t bytecode_length = 0;
    uint8_t* bytecode = er_runtime_compile_bytecode(source, strlen(source), &bytecode_length);
    if (!bytecode)
    {
        return false;
    }
    container_section(type, bytecode, bytecode_length);
    er_runtime_free(bytecode);
    return true;
}

/** @brief A container with the bytecode of @p source; false when this build can't compile it. */
static bool build_with_source(const char* source)
{
    container_begin(1u);
    const bool compiled = container_source(ER_SECTION_BYTECODE, source);
    container_seal();
    return compiled;
}

/** @brief The same, after a vendor section, as a whole app has. */
static bool build_with_vendor(const char* source)
{
    container_begin(2u);
    const bool compiled = container_source(ER_SECTION_VENDOR_BYTECODE, "globalThis.vendor = true;")
                          && container_source(ER_SECTION_BYTECODE, source);
    container_seal();
    return compiled;
}

/** @brief A container with one asset pack, then bytecode that fails to load. */
static void build_with_pack(const TestPack* pack)
{
    container_begin(2u);
    s_pack_offset = s_container_length + SECTION_HEADER_BYTES;
    container_section(ER_SECTION_ASSET_PACK, pack->bytes, pack->length);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
}

/** @brief Adds an asset pack on a 4-byte boundary, behind a padding section, as the emitter places one. */
static void container_pack(const TestPack* pack)
{
    static const uint8_t zeros[4];
    container_section(ER_SECTION_PADDING, zeros, (4u - ((s_container_length + 2u * SECTION_HEADER_BYTES) & 3u)) & 3u);
    container_section(ER_SECTION_ASSET_PACK, pack->bytes, pack->length);
}

/** @brief A container with two asset packs, then bytecode that fails to load. */
static void build_with_packs(const TestPack* first, const TestPack* second)
{
    container_begin(5u);
    container_pack(first);
    container_pack(second);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
}

/** @brief A pack of @p family_count fonts, families named from @p first_family on. */
static void build_font_pack(TestPack* pack, char first_family, uint32_t family_count)
{
    tpack_begin(pack, 0u, family_count);
    for (uint32_t family_index = 0; family_index < family_count; family_index++)
    {
        const char family[] = {(char)(first_family + family_index), '\0'};
        tpack_font(pack, family, ER_FONT_FORMAT_1BIT);
    }
}

/** @brief A container with a good pack, then a pack with an unknown image format, then bytecode. */
static void build_with_bad_pack(void)
{
    static TestPack good_pack;
    static TestPack bad_pack;
    tpack_begin(&good_pack, 1u, 0u);
    tpack_image(&good_pack, "good", 0u);
    tpack_begin(&bad_pack, 2u, 0u);
    tpack_image(&bad_pack, "early", 0u);
    tpack_image(&bad_pack, "late", TPACK_UNKNOWN_IMAGE_FORMAT);

    container_begin(3u);
    container_section(ER_SECTION_ASSET_PACK, good_pack.bytes, good_pack.length);
    container_section(ER_SECTION_ASSET_PACK, bad_pack.bytes, bad_pack.length);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
}

/** @brief A container whose asset pack is named by an assets reference of @p length bytes, then bytecode. */
static void build_with_reference(uint32_t crc, uint32_t pack_length, size_t length)
{
    uint8_t reference[ER_ASSETS_REFERENCE_SIZE] = {0};
    put_u32(reference + ER_ASSETS_REFERENCE_CRC_AT, crc);
    put_u32(reference + ER_ASSETS_REFERENCE_BYTES_AT, pack_length);
    container_begin(2u);
    container_section(ER_SECTION_ASSETS_REFERENCE, reference, length);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
}

/** @brief A container carrying @p pack and a reference to it, which no tool writes. */
static void build_with_pack_and_reference(const TestPack* pack)
{
    uint8_t reference[ER_ASSETS_REFERENCE_SIZE] = {0};
    put_u32(reference + ER_ASSETS_REFERENCE_CRC_AT, er_crc32(pack->bytes, pack->length));
    put_u32(reference + ER_ASSETS_REFERENCE_BYTES_AT, pack->length);
    container_begin(3u);
    container_section(ER_SECTION_ASSET_PACK, pack->bytes, pack->length);
    container_section(ER_SECTION_ASSETS_REFERENCE, reference, sizeof(reference));
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
}

/** @brief A whole app with its framework that names a pack in place of carrying one. */
static void build_with_vendor_and_reference(const TestPack* pack)
{
    uint8_t reference[ER_ASSETS_REFERENCE_SIZE] = {0};
    put_u32(reference + ER_ASSETS_REFERENCE_CRC_AT, er_crc32(pack->bytes, pack->length));
    put_u32(reference + ER_ASSETS_REFERENCE_BYTES_AT, pack->length);
    container_begin(3u);
    container_section(ER_SECTION_VENDOR_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_section(ER_SECTION_ASSETS_REFERENCE, reference, sizeof(reference));
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests
 ---------------------------------------------------------------------------------------------------------------------*/

/* Runs first, while the runtime holds no pack. The bytecode fails to load, so a container that passes every check ends
 * in LOAD_FAILED. */
static void test_assets_reference(void)
{
    static TestPack boot_pack;
    static TestPack reload_pack;
    static uint32_t boot_words[CONTAINER_WORDS]; /* stands in for flash: read in place, never rewritten */
    tpack_begin(&boot_pack, 1u, 0u);
    tpack_image(&boot_pack, "boot", 0u);
    tpack_begin(&reload_pack, 1u, 0u);
    tpack_image(&reload_pack, "reload", 0u);
    const uint32_t boot_crc = er_crc32(boot_pack.bytes, boot_pack.length);
    const uint32_t reload_crc = er_crc32(reload_pack.bytes, reload_pack.length);
    er_image_clear();

    build_with_reference(boot_crc, boot_pack.length, ER_ASSETS_REFERENCE_SIZE);
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_OTHER_ASSETS,
          "a reference before any pack is refused");
    CHECK(strcmp(er_runtime_container_status_name(ER_CONTAINER_OTHER_ASSETS), "unknown") != 0,
          "the refusal has a reason to show");

    build_with_pack(&boot_pack);
    memcpy(boot_words, s_container_words, s_container_length);
    CHECK(er_runtime_load_container(boot_words, s_container_length) == ER_CONTAINER_LOAD_FAILED,
          "a pack read in place loads");

    build_with_reference(boot_crc, boot_pack.length, ER_ASSETS_REFERENCE_SIZE);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_LOAD_FAILED,
          "a reference to the pack read in place passes");
    CHECK(er_image_exists("boot"), "its image is still registered");
    build_with_reference(boot_crc ^ 1u, boot_pack.length, ER_ASSETS_REFERENCE_SIZE);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_OTHER_ASSETS,
          "another CRC is refused");
    build_with_reference(boot_crc, boot_pack.length + 4u, ER_ASSETS_REFERENCE_SIZE);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_OTHER_ASSETS,
          "another length is refused");
    build_with_reference(boot_crc, boot_pack.length, ER_ASSETS_REFERENCE_SIZE - 4u);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_BAD_VERSION,
          "a short reference is malformed");
    build_with_pack_and_reference(&boot_pack);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_BAD_ASSETS,
          "a pack and a reference together are refused");
    CHECK(er_image_exists("boot"), "leaving the registered pack alone");
    build_with_vendor_and_reference(&boot_pack);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_BAD_ASSETS,
          "a framework and a reference together are refused");
    CHECK(er_image_exists("boot"), "leaving it alone again");

    /* A copied pack's source is reused straight after, as a staging buffer is. */
    build_with_pack(&reload_pack);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_LOAD_FAILED,
          "a copied pack loads");
    build_with_reference(reload_crc, reload_pack.length, ER_ASSETS_REFERENCE_SIZE);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_LOAD_FAILED,
          "a reference to the copied pack passes");
    build_with_reference(boot_crc, boot_pack.length, ER_ASSETS_REFERENCE_SIZE);
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_OTHER_ASSETS,
          "a reference to the pack it replaced is refused");

    er_runtime_reset();
    CHECK(er_hotreload_apply(s_container, s_container_length) == ER_CONTAINER_NO_VENDOR,
          "a hot reload after a reset says it has no framework first");
    CHECK(!er_error_screen_active(), "the refusal leaves the app on screen");
    er_image_clear();
}

static void test_bad_pack_fails_the_load(void)
{
    er_image_clear();
    build_with_bad_pack();
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_ASSETS,
          "a bad pack fails the load with its own status");
    CHECK(!er_image_exists("good") && !er_image_exists("early"), "no pack in the container is registered");
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_BAD_ASSETS,
          "the same with copied assets");
    CHECK(!er_image_exists("good") && !er_image_exists("early"), "no pack is registered from the copy");
    CHECK(strcmp(er_runtime_container_status_name(ER_CONTAINER_BAD_ASSETS), "unknown") != 0,
          "the status has a reason to show");
}

static void test_too_many_font_families_fails_the_load(void)
{
    ERPoolLimits limits;
    er_pool_limits(&limits);
    static TestPack pack;
    const uint32_t family_count = limits.font_families + 1u;
    tpack_begin(&pack, 1u, family_count);
    tpack_image(&pack, "early", 0u);
    for (uint32_t family_index = 0; family_index < family_count; family_index++)
    {
        const char family[] = {(char)('a' + family_index), '\0'};
        tpack_font(&pack, family, ER_FONT_FORMAT_1BIT);
    }
    er_image_clear();
    build_with_pack(&pack);
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_ASSETS,
          "more font families than the registry holds fails the load");
    CHECK(!er_image_exists("early"), "nothing from it is registered");
}

static void test_packs_are_counted_together(void)
{
    ERPoolLimits limits;
    er_pool_limits(&limits);
    const uint32_t half = limits.font_families / 2u + 1u;
    static TestPack first;
    static TestPack second;
    build_font_pack(&first, 'a', half);
    build_font_pack(&second, (char)('a' + half), half);
    build_with_packs(&first, &second);
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_ASSETS,
          "two packs that each fit but not together fail the load");

    build_font_pack(&second, 'a', half);
    build_with_packs(&first, &second);
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_LOAD_FAILED,
          "the same families in both packs take one slot each");
}

static void test_empty_images_take_no_slot(void)
{
    ERPoolLimits limits;
    er_pool_limits(&limits);
    static TestPack pack;
    tpack_begin(&pack, limits.images + 1u, 0u);
    for (uint32_t image_index = 0; image_index < limits.images; image_index++)
    {
        char name[8];
        snprintf(name, sizeof(name), "i%u", (unsigned)image_index);
        tpack_image(&pack, name, 0u);
    }
    tpack_image_sized(&pack, "empty", 0u, 0u, 1u);
    er_image_clear();
    build_with_pack(&pack);
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_LOAD_FAILED,
          "a full registry's worth of images plus an empty one fits");
    er_image_clear();
}

static void test_failed_full_reload_keeps_the_context(void)
{
    static TestPack bad_pack;
    tpack_begin(&bad_pack, 1u, 0u);
    tpack_image(&bad_pack, "late", TPACK_UNKNOWN_IMAGE_FORMAT);
    container_begin(3u);
    container_section(ER_SECTION_VENDOR_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_section(ER_SECTION_ASSET_PACK, bad_pack.bytes, bad_pack.length);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();

    JSContext* context = er_runtime_context();
    JSValue global = JS_GetGlobalObject(context);
    JS_SetPropertyStr(context, global, "__kept", JS_NewInt32(context, 1));
    JS_FreeValue(context, global);

    CHECK(er_hotreload_apply(s_container, s_container_length) == ER_CONTAINER_BAD_ASSETS,
          "a full reload with a bad pack fails");
    context = er_runtime_context();
    global = JS_GetGlobalObject(context);
    JSValue kept = JS_GetPropertyStr(context, global, "__kept");
    CHECK(JS_IsNumber(kept), "the context wasn't reset");
    JS_FreeValue(context, kept);
    JS_FreeValue(context, global);
}

static void test_odd_rgb565_pixels_fail_the_load(void)
{
    static TestPack pack;
    tpack_begin(&pack, 1u, 0u);
    tpack_image(&pack, "rgb565", 1u);
    er_image_clear();
    build_with_pack(&pack);
    CHECK((uintptr_t)(s_container + s_pack_offset) & 1u, "the pack starts on an odd address");
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_ASSETS,
          "RGB565 pixels on an odd address fail the load");
    CHECK(!er_image_exists("rgb565"), "the image isn't registered");
    /* The bytecode fails to load, so a pack that passes ends in LOAD_FAILED. */
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_LOAD_FAILED,
          "a copy is aligned, so the same pack loads");
    CHECK(er_image_exists("rgb565"), "the copy's image is registered");
}

static void test_app_that_registers_nothing_says_so(void)
{
    if (!build_with_source("globalThis.loaded = true;"))
    {
        printf("skip: this build can't compile JS\n");
        return;
    }
    s_last_log[0] = '\0';
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_OK,
          "an app that registers nothing loads");
    CHECK(er_error_screen_active(), "the error screen is up");
    CHECK(strstr(s_last_log, "AppRegistry.registerComponent") != NULL, "the log names registerComponent");

    /* The flag AppRegistry.registerComponent sets. With the framework, so an app-only frame can follow. */
    CHECK(build_with_vendor("globalThis.__erAppRegistered = true;"), "a registering app compiles");
    CHECK(er_runtime_load_container_ex(s_container, s_container_length, true) == ER_CONTAINER_OK,
          "an app that registers loads");
    CHECK(!er_error_screen_active(), "the error screen is down");

    /* The context is kept, so the last app's registration doesn't count for the next. */
    CHECK(build_with_source("globalThis.loaded = true;"), "the unregistered app compiles again");
    CHECK(er_hotreload_apply(s_container, s_container_length) == ER_CONTAINER_OK, "a soft reload of it loads");
    CHECK(er_error_screen_active(), "the error screen is up again");
    er_runtime_reset();
    CHECK(er_hotreload_apply(s_container, s_container_length) == ER_CONTAINER_NO_VENDOR,
          "with no framework in the context, it is refused");
    CHECK(!er_error_screen_active(), "with no error screen, since the host sends the whole app");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Main
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Whether the verify hook refuses, and the signature it was last given. */
static bool s_hook_refuses;
static size_t s_hook_signature_length;

static bool hook(
    const uint8_t* signed_bytes, size_t signed_length, const uint8_t* signature, size_t signature_length, void* context)
{
    (void)signed_bytes;
    (void)signed_length;
    (void)signature;
    (void)context;
    s_hook_signature_length = signature_length;
    return !s_hook_refuses;
}

/* The bytecode fails to load, so a container that passes every check ends in LOAD_FAILED. */
static void test_sections_and_signature(void)
{
    static const uint8_t signature[4] = {1u, 2u, 3u, 4u};
    container_begin(2u);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_section(ER_SECTION_SIGNATURE + 1u, s_bytecode, sizeof(s_bytecode));
    container_seal();
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_VERSION,
          "a section type this loader doesn't know");
    container_begin(2u);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_section(ER_SECTION_PROGRAM, s_bytecode, sizeof(s_bytecode));
    container_seal();
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_VERSION,
          "a Flow B program section");

    container_begin(2u);
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_section(ER_SECTION_SIGNATURE, signature, sizeof(signature));
    container_seal();
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_LOAD_FAILED,
          "a signature the hook takes");
    CHECK(s_hook_signature_length == sizeof(signature), "which the hook was given");
    s_hook_refuses = true;
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_SIGNATURE,
          "a signature the hook refuses");
    CHECK(strcmp(er_runtime_container_status_name(ER_CONTAINER_BAD_SIGNATURE), "unknown") != 0, "which has a name");
    s_hook_refuses = false;

    container_begin(2u);
    container_section(ER_SECTION_SIGNATURE, signature, sizeof(signature));
    container_section(ER_SECTION_BYTECODE, s_bytecode, sizeof(s_bytecode));
    container_seal();
    CHECK(er_runtime_load_container(s_container, s_container_length) == ER_CONTAINER_BAD_VERSION,
          "a signature section the bytecode follows");
}

int main(void)
{
    /* A runtime to load into, so a pack that wrongly passes reaches the bytecode instead of crashing. */
    static const ERBackend backend = ER_HOST_NOOP_BACKEND;
    er_set_backend(&backend);
    ErRuntimeConfig config = {0};
    config.screen_width = TEST_SCREEN_WIDTH;
    config.screen_height = TEST_SCREEN_HEIGHT;
    config.screen_scale = 1.0f;
    config.log = log_line;
    config.verify = hook;
    if (!er_runtime_init(&config))
    {
        printf("FAIL: er_runtime_init\n");
        return 1;
    }

    test_assets_reference();
    test_sections_and_signature();
    test_bad_pack_fails_the_load();
    test_too_many_font_families_fails_the_load();
    test_packs_are_counted_together();
    test_odd_rgb565_pixels_fail_the_load();
    test_empty_images_take_no_slot();
    test_failed_full_reload_keeps_the_context();
    test_app_that_registers_nothing_says_so();

    if (s_failed)
    {
        return 1;
    }
    printf("container load: all tests passed\n");
    return 0;
}
