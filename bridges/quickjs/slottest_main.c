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
 * Flow A package slots: boot from the newest container that loads, and hot reload code into RAM or whole apps into
 * the other slot. Flash here behaves as it does on a board: it erases whole sectors and programs whole pages, which
 * only clear bits.
 */

#include "er_container.h"
#include "er_error_screen.h"
#include "er_runtime.h"
#include "er_scene.h"
#include "er_slot_reload.h"
#include "erpk_pack.h"
#include "host_harness.h"
#include "native_renderer.h"
#include "quickjs.h"

#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Harness
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_failed = 0;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL line %d: %s (last: %s)\n", __LINE__, (message), s_last_line);                                 \
            s_failed = 1;                                                                                              \
        }                                                                                                              \
    } while (0)

#define SLOT_WORDS 32768u
#define SLOT_BYTES ((uint32_t)(SLOT_WORDS * sizeof(uint32_t)))
#define CHUNK_BYTES 256u
#define BUFFER_BYTES 8192u
#define CONTAINER_MAX_BYTES 65536u
#define LINE_BYTES 256u

/** @brief The QuickJS tag er_runtime accepts. */
static const char QJS_TAG[] = "v0.15.0";

/** @brief ERCF layout: magic, version, CRC, then the tag; the CRC covers everything after the header. */
#define CONTAINER_VERSION_AT 4u
#define CONTAINER_CRC_AT 8u
#define CONTAINER_HEADER_BYTES 12u
#define SECTION_HEADER_BYTES 8u

static uint32_t s_flash[ERB_PACKAGE_SLOT_COUNT][SLOT_WORDS];
static uint32_t s_buffer_words[BUFFER_BYTES / sizeof(uint32_t)];
static uint32_t s_container_words[CONTAINER_MAX_BYTES / sizeof(uint32_t)];
static uint8_t* const s_container = (uint8_t*)s_container_words;
static size_t s_container_length;
static ErbPackageSlots s_slots;
static ErSlotBoot s_boot;
static ErSlotReload s_reload;
static char s_last_line[LINE_BYTES];
static char s_outcome[LINE_BYTES];
static unsigned s_ready_lines;
static unsigned s_got_lines;
static unsigned s_erases;
static bool s_fail_header_writes;

static bool flash_erase(unsigned slot, uint32_t offset, uint32_t bytes, void* context)
{
    (void)context;
    s_erases++;
    CHECK(offset % ERB_PACKAGE_SLOT_SECTOR_BYTES == 0u && bytes % ERB_PACKAGE_SLOT_SECTOR_BYTES == 0u,
          "erases are whole sectors");
    CHECK(offset + bytes <= SLOT_BYTES, "and inside the slot");
    memset((uint8_t*)s_flash[slot] + offset, 0xFF, bytes);
    return true;
}

static bool flash_program(unsigned slot, uint32_t offset, const void* data, uint32_t bytes, void* context)
{
    (void)context;
    CHECK(offset % ERB_PACKAGE_SLOT_PAGE_BYTES == 0u && bytes % ERB_PACKAGE_SLOT_PAGE_BYTES == 0u,
          "programs are whole pages");
    CHECK(offset + bytes <= SLOT_BYTES, "and inside the slot");
    if (s_fail_header_writes && offset == 0u)
    {
        return false;
    }
    uint8_t* flash = (uint8_t*)s_flash[slot] + offset;
    const uint8_t* source = (const uint8_t*)data;
    for (uint32_t index = 0; index < bytes; index++)
    {
        CHECK((source[index] & flash[index]) == source[index], "programming only clears bits, so it was erased first");
        flash[index] &= source[index];
    }
    return true;
}

static void flash_invalidate(unsigned slot, void* context)
{
    (void)context;
    static const uint8_t zeros[ERB_PACKAGE_SLOT_PAGE_BYTES];
    flash_program(slot, 0u, zeros, sizeof(zeros), NULL);
}

static void reload_log(const char* line, void* context)
{
    (void)context;
    snprintf(s_last_line, sizeof(s_last_line), "%s", line);
    if (strncmp(line, "erb reload: ready", 17) == 0)
    {
        s_ready_lines++;
    }
    else if (strncmp(line, "erb reload: got", 15) == 0)
    {
        s_got_lines++;
    }
    else
    {
        snprintf(s_outcome, sizeof(s_outcome), "%s", line);
    }
}

static void log_line(const char* line)
{
    printf("%s\n", line);
}

/** @brief Empty flash, a fresh runtime, and a receiver for what boot found. */
static void reset(void)
{
    er_runtime_reset();
    er_runtime_forget_assets();
    er_error_screen_hide();
    memset(s_flash, 0xFF, sizeof(s_flash));
    memset(&s_slots, 0, sizeof(s_slots));
    for (unsigned slot = 0; slot < ERB_PACKAGE_SLOT_COUNT; slot++)
    {
        s_slots.slots[slot].base = s_flash[slot];
        s_slots.slots[slot].bytes = SLOT_BYTES;
    }
    s_slots.erase = flash_erase;
    s_slots.program = flash_program;
    s_slots.invalidate = flash_invalidate;
    s_last_line[0] = '\0';
    s_outcome[0] = '\0';
    s_ready_lines = 0u;
    s_got_lines = 0u;
    s_erases = 0u;
    s_fail_header_writes = false;
}

static void start_receiver(void)
{
    CHECK(er_slot_reload_init(&s_reload,
                              &s_slots,
                              &s_boot,
                              (uint8_t*)s_buffer_words,
                              sizeof(s_buffer_words),
                              CHUNK_BYTES,
                              reload_log,
                              NULL),
          "the receiver starts");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Containers
 ---------------------------------------------------------------------------------------------------------------------*/

static void put_u32(uint8_t* destination, uint32_t value)
{
    destination[0] = (uint8_t)(value & 0xFFu);
    destination[1] = (uint8_t)((value >> 8) & 0xFFu);
    destination[2] = (uint8_t)((value >> 16) & 0xFFu);
    destination[3] = (uint8_t)((value >> 24) & 0xFFu);
}

static void container_begin_tagged(uint32_t section_count, const char* tag)
{
    const uint16_t tag_length = (uint16_t)strlen(tag);
    memcpy(s_container, "ERCF", 4u);
    put_u32(s_container + CONTAINER_VERSION_AT, ER_CONTAINER_FORMAT_VERSION);
    s_container_length = CONTAINER_HEADER_BYTES;
    s_container[s_container_length++] = (uint8_t)(tag_length & 0xFFu);
    s_container[s_container_length++] = (uint8_t)(tag_length >> 8);
    memcpy(s_container + s_container_length, tag, tag_length);
    s_container_length += tag_length;
    put_u32(s_container + s_container_length, section_count);
    s_container_length += 4u;
}

static void container_begin(uint32_t section_count)
{
    container_begin_tagged(section_count, QJS_TAG);
}

static void container_section(uint32_t type, const void* data, size_t length)
{
    put_u32(s_container + s_container_length, type);
    put_u32(s_container + s_container_length + 4u, (uint32_t)length);
    s_container_length += SECTION_HEADER_BYTES;
    memcpy(s_container + s_container_length, data, length);
    s_container_length += length;
}

/** @brief A section of compiled @p source. */
static void container_source(uint32_t type, const char* source)
{
    size_t length = 0;
    uint8_t* bytecode = er_runtime_compile_bytecode(source, strlen(source), &length);
    CHECK(bytecode != NULL, "the source compiles");
    if (bytecode)
    {
        container_section(type, bytecode, length);
        er_runtime_free(bytecode);
    }
}

static void container_seal(void)
{
    put_u32(s_container + CONTAINER_CRC_AT,
            er_crc32(s_container + CONTAINER_HEADER_BYTES, s_container_length - CONTAINER_HEADER_BYTES));
}

/** @brief The vendor every whole app carries: it counts its runs, so a test can tell a reset from a soft reload. */
static const char VENDOR_SOURCE[] = "globalThis.__vendorRuns = (globalThis.__vendorRuns | 0) + 1;";

/** @brief An app that records its name. */
static void app_source(char* source, size_t capacity, const char* name)
{
    snprintf(source, capacity, "globalThis.__build = '%s';", name);
}

/** @brief A pack with one image, named @p image. */
static void build_pack(TestPack* pack, const char* image)
{
    tpack_begin(pack, 1u, 0u);
    tpack_image(pack, image, 0u);
}

/** @brief A whole app: its pack on a 4-byte boundary, the vendor, then the app's @p source. */
static void build_whole_source(const TestPack* pack, const char* source)
{
    static const uint8_t zeros[4];
    container_begin(4u);
    container_section(ER_SECTION_PADDING, zeros, (4u - ((s_container_length + 2u * SECTION_HEADER_BYTES) & 3u)) & 3u);
    container_section(ER_SECTION_ASSET_PACK, pack->bytes, pack->length);
    container_source(ER_SECTION_VENDOR_BYTECODE, VENDOR_SOURCE);
    container_source(ER_SECTION_BYTECODE, source);
    container_seal();
}

/** @brief A whole app named @p name. */
static void build_whole(const TestPack* pack, const char* name)
{
    char source[128];
    app_source(source, sizeof(source), name);
    build_whole_source(pack, source);
}

/** @brief A whole app named @p name that throws once it has run. */
static void build_throwing_whole(const TestPack* pack, const char* name)
{
    char source[128];
    snprintf(source, sizeof(source), "globalThis.__build = '%s'; throw new Error('boom');", name);
    build_whole_source(pack, source);
}

/** @brief The app named @p name alone, naming @p pack in place of its assets. */
static void build_code_only(const TestPack* pack, const char* name)
{
    char source[128];
    app_source(source, sizeof(source), name);
    uint8_t reference[ER_ASSETS_REFERENCE_SIZE];
    put_u32(reference + ER_ASSETS_REFERENCE_CRC_AT, er_crc32(pack->bytes, pack->length));
    put_u32(reference + ER_ASSETS_REFERENCE_BYTES_AT, pack->length);
    container_begin(2u);
    container_section(ER_SECTION_ASSETS_REFERENCE, reference, sizeof(reference));
    container_source(ER_SECTION_BYTECODE, source);
    container_seal();
}

/** @brief A Flow B package, as the board's other flow leaves in a slot. Its program is never run here. */
static void build_flow_b(void)
{
    static const uint8_t program[16] = {0};
    container_begin_tagged(1u, "erb");
    container_section(4u, program, sizeof(program));
    container_seal();
}

/** @brief Writes the container into @p slot with @p sequence, as `embedded-react flash` does. */
static void install(unsigned slot, uint32_t sequence)
{
    const uint32_t over = (uint32_t)s_container_length % ERB_PACKAGE_SLOT_PAGE_BYTES;
    const uint32_t padded = (uint32_t)s_container_length + (over ? ERB_PACKAGE_SLOT_PAGE_BYTES - over : 0u);
    memset(s_container + s_container_length, 0xFF, padded - s_container_length);
    CHECK(erb_package_slot_erase(&s_slots, slot, (uint32_t)s_container_length), "the slot erases");
    flash_program(slot, ERB_PACKAGE_SLOT_HEADER_BYTES, s_container, padded, NULL);
    CHECK(erb_package_slot_commit(&s_slots, slot, (uint32_t)s_container_length, sequence), "the header writes");
}

/** @brief The name of the app running, or "" when none has run. */
static const char* running_build(void)
{
    static char build[64];
    build[0] = '\0';
    JSContext* context = er_runtime_context();
    JSValue global = JS_GetGlobalObject(context);
    JSValue value = JS_GetPropertyStr(context, global, "__build");
    const char* text = JS_IsString(value) ? JS_ToCString(context, value) : NULL;
    if (text)
    {
        snprintf(build, sizeof(build), "%s", text);
        JS_FreeCString(context, text);
    }
    JS_FreeValue(context, value);
    JS_FreeValue(context, global);
    return build;
}

static int32_t vendor_runs(void)
{
    JSContext* context = er_runtime_context();
    JSValue global = JS_GetGlobalObject(context);
    JSValue value = JS_GetPropertyStr(context, global, "__vendorRuns");
    int32_t runs = 0;
    JS_ToInt32(context, &runs, value);
    JS_FreeValue(context, value);
    JS_FreeValue(context, global);
    return runs;
}

static bool slot_valid(unsigned slot)
{
    return erb_package_slot_read(&s_slots.slots[slot], NULL, NULL, NULL);
}

static uint32_t slot_sequence(unsigned slot)
{
    uint32_t sequence = 0u;
    erb_package_slot_read(&s_slots.slots[slot], NULL, NULL, &sequence);
    return sequence;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Frames
 ---------------------------------------------------------------------------------------------------------------------*/

static uint8_t s_frame[ER_HOTRELOAD_HEADER_SIZE + CONTAINER_MAX_BYTES];

static size_t frame(uint8_t type, const void* payload, uint32_t bytes)
{
    memset(s_frame, 0, ER_HOTRELOAD_HEADER_SIZE);
    memcpy(s_frame, "ERHR", 4u);
    s_frame[4] = ER_HOTRELOAD_PROTOCOL_VERSION;
    s_frame[5] = type;
    put_u32(s_frame + 8, bytes);
    put_u32(s_frame + 12, er_crc32((const uint8_t*)payload, bytes));
    memcpy(s_frame + ER_HOTRELOAD_HEADER_SIZE, payload, bytes);
    return ER_HOTRELOAD_HEADER_SIZE + bytes;
}

/** @brief Sends the container as a code-only save. */
static bool send_code(void)
{
    return er_slot_reload_feed(
        &s_reload, s_frame, frame(ER_HOTRELOAD_MESSAGE_LOAD_CONTAINER, s_container, (uint32_t)s_container_length));
}

static bool send_begin(uint32_t length)
{
    uint8_t payload[4];
    put_u32(payload, length);
    return er_slot_reload_feed(&s_reload, s_frame, frame(ER_HOTRELOAD_MESSAGE_PACKAGE_BEGIN, payload, sizeof(payload)));
}

/** @brief Sends the container as a whole app, as the host's PackageTransfer does. */
static bool send_whole(void)
{
    const uint32_t length = (uint32_t)s_container_length;
    bool started = send_begin(length);
    static uint8_t payload[4u + CHUNK_BYTES];
    for (uint32_t offset = 0; offset < length; offset += CHUNK_BYTES)
    {
        const uint32_t remaining = length - offset;
        const uint32_t bytes = remaining < CHUNK_BYTES ? remaining : CHUNK_BYTES;
        put_u32(payload, offset);
        memcpy(payload + 4u, s_container + offset, bytes);
        started =
            er_slot_reload_feed(&s_reload, s_frame, frame(ER_HOTRELOAD_MESSAGE_PACKAGE_CHUNK, payload, 4u + bytes))
            || started;
    }
    return started;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Tests
 ---------------------------------------------------------------------------------------------------------------------*/

static TestPack s_pack_one;
static TestPack s_pack_two;

static void test_boot_with_no_app(void)
{
    reset();
    CHECK(!er_slot_boot(&s_slots, &s_boot), "nothing runs");
    CHECK(s_boot.active == ERB_PACKAGE_SLOT_NONE && s_boot.staging == 0, "slot a is written first");
    CHECK(s_boot.rejected == ERB_PACKAGE_SLOT_NONE, "nothing was given up on");
    er_slot_boot_show_error(&s_boot);
    CHECK(er_error_screen_active(), "the screen says there's no app");

    /* A code-only save needs a framework the board doesn't have, so the host sends the whole app. */
    start_receiver();
    build_code_only(&s_pack_one, "code");
    CHECK(!send_code(), "a code-only save doesn't start");
    CHECK(strstr(s_outcome, "needs the framework") != NULL, "it says why");
    build_whole(&s_pack_one, "first");
    CHECK(send_whole(), "the whole app starts");
    CHECK(strncmp(s_outcome, "hot reload: ok (slot a", 22) == 0, "from slot a");
    CHECK(strcmp(running_build(), "first") == 0 && er_image_exists("one"), "with its assets");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 1u, "and slot a has a header");
}

static void test_boot_picks_the_newest(void)
{
    reset();
    build_whole(&s_pack_one, "older");
    install(0u, 7u);
    build_whole(&s_pack_two, "newer");
    install(1u, 8u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "an app runs");
    CHECK(s_boot.active == 1 && s_boot.staging == 0, "the newest");
    CHECK(strcmp(running_build(), "newer") == 0 && er_image_exists("two"), "with its assets, read in place");
    CHECK(s_boot.status == ER_CONTAINER_OK && s_boot.rejected_before == NULL, "and nothing was given up on");
}

static void test_boot_falls_back(void)
{
    reset();
    build_whole(&s_pack_one, "good");
    install(0u, 1u);
    build_whole(&s_pack_two, "broken");
    s_container[s_container_length - 1u] ^= 0xFFu; /* its CRC no longer matches */
    install(1u, 2u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "an app runs");
    CHECK(s_boot.active == 0 && s_boot.staging == 1 && s_boot.rejected == 1,
          "the older, and the newer was given up on");
    CHECK(s_boot.status == ER_CONTAINER_BAD_CRC && !s_boot.clear_failed, "for its CRC, and its header cleared");
    CHECK(strcmp(running_build(), "good") == 0 && er_image_exists("one"), "the older's app and assets");
    CHECK(!slot_valid(1u), "the newer reads as empty");

    reset();
    build_whole(&s_pack_one, "good");
    install(0u, 1u);
    build_whole(&s_pack_two, "throws");
    /* An app that throws after its pack registered: the fallback must not keep that pack's images. */
    char source[] = "throw new Error('no');";
    container_begin(4u);
    static const uint8_t zeros[4];
    container_section(ER_SECTION_PADDING, zeros, (4u - ((s_container_length + 2u * SECTION_HEADER_BYTES) & 3u)) & 3u);
    container_section(ER_SECTION_ASSET_PACK, s_pack_two.bytes, s_pack_two.length);
    container_source(ER_SECTION_VENDOR_BYTECODE, VENDOR_SOURCE);
    container_source(ER_SECTION_BYTECODE, source);
    container_seal();
    install(1u, 2u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "an app runs");
    CHECK(s_boot.active == 0 && s_boot.status == ER_CONTAINER_LOAD_FAILED, "the older, after the newer threw");
    CHECK(er_image_exists("one") && !er_image_exists("two"), "with only the older's assets");
    er_slot_boot_show_error(&s_boot);
    CHECK(er_error_screen_active(), "and the screen says what happened");
    er_error_screen_hide();

    /* The next boot runs the same app and remembers why the other slot was given up on. */
    CHECK(er_slot_boot(&s_slots, &s_boot), "the next boot runs");
    CHECK(s_boot.active == 0 && s_boot.rejected == ERB_PACKAGE_SLOT_NONE, "the same app, with nothing new given up");
    CHECK(s_boot.rejected_before
              && strcmp(s_boot.rejected_before, er_runtime_container_status_name(ER_CONTAINER_LOAD_FAILED)) == 0,
          "and the reason kept");
}

static void test_reloads(void)
{
    reset();
    build_whole(&s_pack_one, "booted");
    install(0u, 4u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "the app boots");
    start_receiver();
    CHECK(vendor_runs() == 1, "its vendor ran once");

    /* A code-only save runs against the resident vendor, with the assets in the slot, and is kept in the other. */
    build_code_only(&s_pack_one, "edited");
    CHECK(send_code(), "a code-only save starts");
    CHECK(strncmp(s_outcome, "hot reload: ok", 14) == 0 && strstr(s_outcome, "kept in slot b") != NULL,
          "and says where it's kept");
    CHECK(strcmp(running_build(), "edited") == 0 && vendor_runs() == 1, "with no reset");
    CHECK(er_image_exists("one") && slot_valid(0u), "the assets as they were, in a slot left alone");
    CHECK(slot_valid(1u) && slot_sequence(1u) == 5u, "slot b holds the code, newest");

    /* A reset runs the kept code on the whole app. */
    CHECK(er_slot_boot(&s_slots, &s_boot), "a reset runs");
    CHECK(s_boot.active == 0 && s_boot.code == 1 && s_boot.staging == 1, "slot a's app with slot b's code");
    CHECK(strcmp(running_build(), "edited") == 0 && er_image_exists("one"), "the edited code, with a's assets");
    start_receiver();

    /* The next code goes to slot b again: a holds the assets. */
    build_code_only(&s_pack_one, "edited twice");
    CHECK(send_code() && strstr(s_outcome, "kept in slot b") != NULL, "the next code is kept in slot b too");
    CHECK(slot_sequence(1u) == 6u && slot_valid(0u), "as the newest, with a untouched");

    /* Code that throws isn't kept, so a reset runs the last code that loaded. */
    container_begin(2u);
    {
        uint8_t reference[ER_ASSETS_REFERENCE_SIZE];
        put_u32(reference + ER_ASSETS_REFERENCE_CRC_AT, er_crc32(s_pack_one.bytes, s_pack_one.length));
        put_u32(reference + ER_ASSETS_REFERENCE_BYTES_AT, s_pack_one.length);
        container_section(ER_SECTION_ASSETS_REFERENCE, reference, sizeof(reference));
        container_source(ER_SECTION_BYTECODE, "throw new Error('no');");
        container_seal();
    }
    CHECK(!send_code(), "code that throws doesn't start");
    CHECK(slot_sequence(1u) == 6u, "and isn't kept");
    er_error_screen_hide();

    /* A save that changed the assets is refused as code alone, then sent whole to the slot holding the code. */
    build_code_only(&s_pack_two, "new assets");
    CHECK(!send_code(), "code naming other assets doesn't start");
    CHECK(strstr(s_outcome, "asset pack") != NULL, "it says why");
    build_whole(&s_pack_two, "new assets");
    CHECK(send_whole(), "the whole app starts");
    CHECK(s_ready_lines == 1u && s_got_lines > 1u, "a chunk at a time");
    CHECK(strncmp(s_outcome, "hot reload: ok (slot b", 22) == 0, "from slot b");
    CHECK(strcmp(running_build(), "new assets") == 0 && vendor_runs() == 1, "after a reset");
    CHECK(er_image_exists("two") && !er_image_exists("one"), "with only its own assets");
    CHECK(slot_valid(1u) && slot_sequence(1u) == 7u && slot_valid(0u), "slot b is the newest, and a still whole");

    /* Code against the new assets goes to slot a, then a whole app replaces it there. */
    build_code_only(&s_pack_two, "edited again");
    CHECK(send_code() && strcmp(running_build(), "edited again") == 0, "code runs against slot b's assets");
    CHECK(strstr(s_outcome, "kept in slot a") != NULL && slot_sequence(0u) == 8u, "kept in slot a");
    build_whole(&s_pack_one, "back");
    CHECK(send_whole(), "the next whole app starts");
    CHECK(strncmp(s_outcome, "hot reload: ok (slot a", 22) == 0 && slot_sequence(0u) == 9u, "in slot a");

    /* What boot then picks: the last whole app, with no code on it. */
    CHECK(er_slot_boot(&s_slots, &s_boot) && s_boot.active == 0, "a reset runs the last whole app");
    CHECK(s_boot.code == ERB_PACKAGE_SLOT_NONE && strcmp(running_build(), "back") == 0, "by itself");
}

static void test_kept_code_that_fails_at_boot(void)
{
    reset();
    build_whole(&s_pack_one, "whole");
    install(0u, 1u);
    /* Code built against assets slot a doesn't hold, as a firmware change might leave. */
    build_code_only(&s_pack_two, "orphan");
    install(1u, 2u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "an app runs");
    CHECK(s_boot.active == 0 && s_boot.code == ERB_PACKAGE_SLOT_NONE, "the whole app alone");
    CHECK(s_boot.rejected == 1 && s_boot.status == ER_CONTAINER_OTHER_ASSETS, "the code given up on");
    CHECK(strcmp(running_build(), "whole") == 0 && !slot_valid(1u), "its header cleared");

    /* Code with no whole app to run on. */
    reset();
    build_code_only(&s_pack_one, "alone");
    install(0u, 1u);
    CHECK(!er_slot_boot(&s_slots, &s_boot), "code alone doesn't run");
    CHECK(s_boot.rejected == 0 && s_boot.status == ER_CONTAINER_NO_VENDOR, "for want of a whole app");
}

static void test_bad_whole_apps(void)
{
    reset();
    build_whole(&s_pack_one, "booted");
    install(0u, 1u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "the app boots");
    start_receiver();

    /* Refused before it touches the runtime: the running app stays, and the slot gets no header. */
    build_whole(&s_pack_two, "corrupt");
    s_container[s_container_length - 1u] ^= 0xFFu;
    CHECK(!send_whole(), "a corrupt app doesn't start");
    CHECK(strstr(s_outcome, "hot reload:") != NULL && strstr(s_outcome, "ok") == NULL, "it says why");
    CHECK(strcmp(running_build(), "booted") == 0 && er_image_exists("one"), "the app keeps running");
    CHECK(!slot_valid(1u), "slot b has no header");

    /* So the next one goes to slot b too. */
    build_whole(&s_pack_two, "fixed");
    CHECK(send_whole() && strncmp(s_outcome, "hot reload: ok (slot b", 22) == 0, "the next whole app goes to slot b");

    /* Too big for a slot: refused with both sizes, before anything is erased. */
    const unsigned erases = s_erases;
    CHECK(!send_begin(SLOT_BYTES), "an app the slot can't hold doesn't start");
    CHECK(strstr(s_outcome, "too big for a package slot") != NULL, "it says so");
    CHECK(strstr(s_outcome, "slot 126976") != NULL, "with the room there is");
    CHECK(s_erases == erases && !er_slot_reload_receiving(&s_reload), "and nothing is erased");

    /* Code too big for the buffer: the dev loop reads both sizes. */
    char expected[LINE_BYTES];
    const size_t bytes = frame(ER_HOTRELOAD_MESSAGE_LOAD_CONTAINER, s_container, BUFFER_BYTES + 4u);
    er_slot_reload_feed(&s_reload, s_frame, bytes);
    snprintf(expected,
             sizeof(expected),
             "dropped frame: payload exceeds buffer (%u bytes, buffer %u)",
             (unsigned)(BUFFER_BYTES + 4u),
             (unsigned)BUFFER_BYTES);
    CHECK(strcmp(s_last_line, expected) == 0, "an oversize frame names both sizes");
}

static void test_header_that_wont_write(void)
{
    reset();
    build_whole(&s_pack_one, "booted");
    install(0u, 1u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "the app boots");
    start_receiver();

    /* The whole app runs from slot b, but b gets no header, so a reset runs a's app. */
    s_fail_header_writes = true;
    build_whole(&s_pack_two, "unsealed");
    CHECK(send_whole() && strcmp(running_build(), "unsealed") == 0, "the whole app runs");
    CHECK(strstr(s_outcome, "couldn't write its header") != NULL, "it says the header didn't write");
    CHECK(!slot_valid(1u) && slot_valid(0u), "slot a keeps the only header");
    s_fail_header_writes = false;

    /* Code runs, but isn't kept over slot a, the app a reset still needs. */
    build_code_only(&s_pack_two, "edited");
    CHECK(send_code() && strcmp(running_build(), "edited") == 0, "code on the new assets runs");
    CHECK(strstr(s_outcome, "couldn't keep it in flash") != NULL, "it isn't kept");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 1u, "slot a is untouched");
    CHECK(er_slot_boot(&s_slots, &s_boot) && strcmp(running_build(), "booted") == 0, "a reset runs slot a's app");
}

static void test_whole_apps_that_throw(void)
{
    reset();
    build_whole(&s_pack_one, "booted");
    install(0u, 1u);
    CHECK(er_slot_boot(&s_slots, &s_boot), "the app boots");
    start_receiver();

    /* It replaced the app, so it stays on screen with its slot active. */
    build_throwing_whole(&s_pack_two, "first throw");
    CHECK(!send_whole() && strcmp(running_build(), "first throw") == 0, "a whole app that throws stays");
    CHECK(slot_valid(1u) && slot_sequence(1u) == 2u, "in slot b");
    CHECK(erb_package_slot_rejection(&s_slots.slots[1]) != NULL, "with a record that it failed, for `flash`");

    /* Code on it is refused, so the host sends the whole app. */
    build_code_only(&s_pack_two, "edited");
    CHECK(!send_code() && strstr(s_outcome, "needs the whole app") != NULL, "code on it is refused");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 1u && slot_sequence(1u) == 2u, "and nothing is written");

    /* The next one goes over it, so slot a keeps the last app that loaded. */
    build_throwing_whole(&s_pack_one, "second throw");
    CHECK(!send_whole() && strcmp(running_build(), "second throw") == 0, "a second one stays too");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 1u, "slot a is untouched");
    CHECK(slot_valid(1u) && slot_sequence(1u) == 3u, "it went into slot b");

    /* One that doesn't arrive starts the last app that loaded again, and leaves slot b without a header. */
    build_whole(&s_pack_two, "corrupt");
    s_container[s_container_length - 1u] ^= 0xFFu;
    CHECK(!send_whole() && strcmp(running_build(), "booted") == 0, "a corrupt one brings slot a's app back");
    CHECK(strstr(s_outcome, "running the last app that loaded") != NULL, "it says so");

    /* A reset runs slot a's app as well. */
    CHECK(er_slot_boot(&s_slots, &s_boot) && strcmp(running_build(), "booted") == 0, "a reset runs slot a's app");
    start_receiver();

    /* After a fix, saves go to the other slot again. */
    build_throwing_whole(&s_pack_two, "third throw");
    CHECK(!send_whole() && slot_valid(1u) && slot_sequence(1u) == 2u, "another one goes into slot b");
    build_whole(&s_pack_two, "fixed");
    CHECK(send_whole() && strcmp(running_build(), "fixed") == 0, "the fixed app runs");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 1u, "from slot b, past slot a's app");
    build_whole(&s_pack_one, "next");
    CHECK(send_whole() && strncmp(s_outcome, "hot reload: ok (slot a", 22) == 0, "and the next goes into slot a");
}

static void test_other_flow(void)
{
    reset();
    build_whole(&s_pack_one, "booted");
    install(0u, 1u);
    build_flow_b();
    install(1u, 2u);
    CHECK(er_slot_boot(&s_slots, &s_boot) && strcmp(running_build(), "booted") == 0,
          "a newer Flow B package is passed over");
    CHECK(s_boot.active == 0 && s_boot.rejected == ERB_PACKAGE_SLOT_NONE && s_boot.status == ER_CONTAINER_OK,
          "with nothing rejected");
    CHECK(slot_valid(1u) && slot_sequence(1u) == 2u, "and its header kept");

    reset();
    build_flow_b();
    install(0u, 1u);
    CHECK(!er_slot_boot(&s_slots, &s_boot) && s_boot.rejected == ERB_PACKAGE_SLOT_NONE,
          "a Flow B package alone runs nothing");
    CHECK(slot_valid(0u) && s_boot.staging == 1, "and the next app goes into the empty slot");
}

int main(void)
{
    static const EmbeddedRenderBackend backend = ER_HOST_NOOP_BACKEND;
    embedded_renderer_set_backend(&backend);
    ErRuntimeConfig config = {0};
    config.screen_width = 320;
    config.screen_height = 240;
    config.screen_scale = 1.0f;
    config.log = log_line;
    if (!er_runtime_init(&config))
    {
        printf("FAIL: er_runtime_init\n");
        return 1;
    }
    build_pack(&s_pack_one, "one");
    build_pack(&s_pack_two, "two");

    test_boot_with_no_app();
    test_boot_picks_the_newest();
    test_boot_falls_back();
    test_reloads();
    test_kept_code_that_fails_at_boot();
    test_bad_whole_apps();
    test_header_that_wont_write();
    test_whole_apps_that_throw();
    test_other_flow();

    if (s_failed)
    {
        return 1;
    }
    printf("slot reload: all tests passed\n");
    return 0;
}
