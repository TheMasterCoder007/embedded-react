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
 * On-device hot reload: a package coming in over frames, into the staging slot, and what a bad one leaves behind.
 * Flash here behaves as it does on a board: it erases whole sectors and programs whole pages, which only clear bits.
 */

#include "er_container.h"
#include "er_error_screen.h"
#include "er_host.h"
#include "erb_internal.h"
#include "erb_package.h"
#include "erb_package_reload.h"

#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Harness
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_failed = 0;
static int s_checked = 0;

#define SLOT_WORDS 8192u
#define SLOT_BYTES ((uint32_t)(SLOT_WORDS * sizeof(uint32_t)))
#define CHUNK_BYTES 512u
#define PACKAGE_MAX_BYTES 65536u
#define FRAME_MAX_BYTES (ER_HOTRELOAD_HEADER_SIZE + ERB_PACKAGE_RELOAD_BUFFER_BYTES(CHUNK_BYTES))
#define LAST_LINE_BYTES 256u

/** @brief A sequence past which the next one wraps. */
#define SEQUENCE_LAST 0xFFFFFFFFu

/** @brief What a package has wrong with it. */
enum
{
    GOOD,
    BAD_CRC,
    BOOT_TRAP,
    TOO_BIG,
    NO_PACK,    /**< Its asset pack left out, for a firmware that keeps the same one. */
    OTHER_PACK, /**< The same, built against a pack the firmware doesn't keep. */
};

static uint32_t s_flash[ERB_PACKAGE_SLOT_COUNT][SLOT_WORDS];
static uint32_t s_arena[TEST_ARENA_WORDS];
static uint32_t s_buffer[ERB_PACKAGE_RELOAD_BUFFER_BYTES(CHUNK_BYTES) / sizeof(uint32_t)];
static uint8_t s_package[PACKAGE_MAX_BYTES];
static TPkg s_package_spec;
static ErbConfig s_config;
static ErbPackageSlots s_slots;
static ErbPackageSlotBoot s_boot;
static ErbPackageReload s_reload;
static char s_last_line[LAST_LINE_BYTES];
static char s_outcome[LAST_LINE_BYTES];
static char s_ready_line[LAST_LINE_BYTES];
static uint32_t s_kept_assets[256];
static unsigned s_got_lines;
static unsigned s_dropped_lines;
static unsigned s_ready_lines;
static uint32_t s_last_got;
static bool s_flash_fails;
static bool s_header_fails;
static unsigned s_erases;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        s_checked++;                                                                                                   \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL line %d: %s (last: %s)\n", __LINE__, (message), s_last_line);                                 \
            s_failed = 1;                                                                                              \
        }                                                                                                              \
    } while (0)

static bool sensors_read(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = arguments[0] + 1;
    return true;
}

static const ErbNative s_natives[] = {{"sensors.read", 1, "i:i", sensors_read}};

static void null_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

static void null_copy(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)stride;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

static bool flash_erase(unsigned slot, uint32_t offset, uint32_t bytes, void* context)
{
    (void)context;
    s_erases++;
    CHECK(offset % ERB_PACKAGE_SLOT_SECTOR_BYTES == 0u && bytes % ERB_PACKAGE_SLOT_SECTOR_BYTES == 0u,
          "erases are whole sectors");
    CHECK(offset + bytes <= SLOT_BYTES, "and inside the slot");
    if (s_flash_fails)
    {
        return false;
    }
    memset((uint8_t*)s_flash[slot] + offset, 0xFF, bytes);
    return true;
}

static bool flash_program(unsigned slot, uint32_t offset, const void* data, uint32_t bytes, void* context)
{
    (void)context;
    CHECK(offset % ERB_PACKAGE_SLOT_PAGE_BYTES == 0u && bytes % ERB_PACKAGE_SLOT_PAGE_BYTES == 0u,
          "programs are whole pages");
    CHECK(offset + bytes <= SLOT_BYTES, "and inside the slot");
    if (s_flash_fails || (s_header_fails && offset == 0u))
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

static void reload_log(const char* line, void* context)
{
    (void)context;
    snprintf(s_last_line, sizeof(s_last_line), "%s", line);
    uint32_t got = 0u;
    if (sscanf(line, "erb reload: got %u", &got) == 1)
    {
        s_got_lines++;
        s_last_got = got;
    }
    else if (strncmp(line, "erb reload: ready", 17) == 0)
    {
        s_ready_lines++;
        snprintf(s_ready_line, sizeof(s_ready_line), "%s", line);
    }
    else if (strncmp(line, "dropped frame", 13) == 0)
    {
        s_dropped_lines++;
    }
    else
    {
        snprintf(s_outcome, sizeof(s_outcome), "%s", line);
    }
}

/** @brief Empty flash and a config the baseline package fits. */
static void reset(void)
{
    erb_unload();
    er_error_screen_hide();
    memset(s_flash, 0xFF, sizeof(s_flash));
    memset(&s_config, 0, sizeof(s_config));
    s_config.arena = s_arena;
    s_config.arena_bytes = sizeof(s_arena);
    s_config.screen_width = TPKG_SCREEN;
    s_config.screen_height = TPKG_SCREEN;
    s_config.natives = s_natives;
    s_config.native_count = 1;
    memset(&s_slots, 0, sizeof(s_slots));
    for (unsigned slot = 0; slot < ERB_PACKAGE_SLOT_COUNT; slot++)
    {
        s_slots.slots[slot].base = s_flash[slot];
        s_slots.slots[slot].bytes = SLOT_BYTES;
    }
    s_slots.erase = flash_erase;
    s_slots.program = flash_program;
    s_last_line[0] = '\0';
    s_outcome[0] = '\0';
    s_ready_line[0] = '\0';
    s_got_lines = 0u;
    s_dropped_lines = 0u;
    s_ready_lines = 0u;
    s_flash_fails = false;
    s_header_fails = false;
    s_erases = 0u;
}

/** @brief Boots whatever flash holds, and readies the receiver as a board does. */
static void boot(void)
{
    erb_package_slots_boot(&s_slots, &s_config, &s_boot);
    er_error_screen_hide();
    erb_package_reload_init(&s_reload, &s_slots, &s_config, &s_boot, s_buffer, CHUNK_BYTES, reload_log, NULL);
}

/** @brief Builds a package of the given kind into s_package. */
static uint32_t build(int kind)
{
    tpkg_base(&s_package_spec);
    if (kind == BOOT_TRAP)
    {
        const uint32_t trap[] = {OP_ABX(TRAP, 0, STRING_BOOM)};
        const TFunction keep = s_package_spec.functions[FUNCTION_BOOT];
        tpkg_set_code(&s_package_spec, FUNCTION_BOOT, s_package_spec.types + keep.types, keep.registers, trap, 1);
    }
    if (kind == TOO_BIG)
    {
        s_package_spec.panels[0].arena_bytes = sizeof(s_arena) * 2u;
    }
    if (kind == NO_PACK || kind == OTHER_PACK)
    {
        s_package_spec.assets_by_reference = true;
        s_package_spec.assets_reference_crc = kind == OTHER_PACK ? 0x12345678u : 0u;
    }
    const uint32_t length = tpkg_build(&s_package_spec, s_package);
    if (kind == BAD_CRC)
    {
        s_package[length - 1u] ^= 0xFFu;
    }
    return length;
}

/** @brief Writes a slot as `embedded-react flash` does. */
static void install(unsigned slot, uint32_t sequence, int kind)
{
    const uint32_t length = build(kind);
    uint8_t* image = (uint8_t*)s_flash[slot];
    memcpy(image + ERB_PACKAGE_SLOT_HEADER_BYTES, s_package, length);
    uint32_t header[4] = {ERB_PACKAGE_SLOT_MAGIC, sequence, length, 0u};
    header[3] = er_crc32((const uint8_t*)header, 12u);
    memcpy(image, header, sizeof(header));
}

/** @brief Encodes a frame. */
static size_t frame(uint8_t* out, uint8_t type, const void* payload, uint32_t bytes)
{
    memset(out, 0, ER_HOTRELOAD_HEADER_SIZE);
    memcpy(out, "ERHR", 4u);
    out[4] = ER_HOTRELOAD_PROTOCOL_VERSION;
    out[5] = type;
    memcpy(out + 8, &bytes, sizeof(bytes));
    const uint32_t checksum = er_crc32((const uint8_t*)payload, bytes);
    memcpy(out + 12, &checksum, sizeof(checksum));
    memcpy(out + ER_HOTRELOAD_HEADER_SIZE, payload, bytes);
    return ER_HOTRELOAD_HEADER_SIZE + bytes;
}

/** @brief Sends a package's begin frame. */
static bool send_begin(uint32_t length)
{
    uint8_t out[ER_HOTRELOAD_HEADER_SIZE + sizeof(length)];
    const size_t bytes = frame(out, ER_HOTRELOAD_MESSAGE_PACKAGE_BEGIN, &length, sizeof(length));
    return erb_package_reload_feed(&s_reload, out, bytes);
}

/** @brief Sends the chunk at @p offset of s_package. */
static bool send_chunk(uint32_t offset, uint32_t bytes)
{
    uint8_t payload[ERB_PACKAGE_RELOAD_BUFFER_BYTES(CHUNK_BYTES)];
    memcpy(payload, &offset, sizeof(offset));
    memcpy(payload + sizeof(offset), s_package + offset, bytes);
    uint8_t out[FRAME_MAX_BYTES];
    const size_t frame_bytes = frame(out, ER_HOTRELOAD_MESSAGE_PACKAGE_CHUNK, payload, bytes + sizeof(offset));
    return erb_package_reload_feed(&s_reload, out, frame_bytes);
}

/** @brief Sends the whole of s_package as the host does. */
static bool send_package(uint32_t length)
{
    bool started = send_begin(length);
    for (uint32_t offset = 0; offset < length; offset += CHUNK_BYTES)
    {
        const uint32_t remaining = length - offset;
        started = send_chunk(offset, remaining < CHUNK_BYTES ? remaining : CHUNK_BYTES) || started;
    }
    return started;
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
 - Tests
 ---------------------------------------------------------------------------------------------------------------------*/

static void test_first_package(void)
{
    reset();
    boot();
    CHECK(!erb_running() && s_reload.staging == 0, "an empty board runs nothing, and the first slot is next");

    const uint32_t length = build(GOOD);
    CHECK(send_package(length), "a whole package starts");
    CHECK(s_ready_lines == 1u, "the board says the chunk size");
    CHECK(s_last_got == length, "and how far it has got");
    CHECK(strncmp(s_outcome, "hot reload: ok", 14) == 0, "and then that it runs");
    CHECK(erb_running(), "the app runs");
    CHECK(!er_error_screen_active(), "with the no-package screen gone");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 1u, "its slot has a header");
    CHECK(s_reload.active == 0 && s_reload.staging == 1, "and the next package goes in the other");
    CHECK(memcmp((const uint8_t*)s_flash[0] + ERB_PACKAGE_SLOT_HEADER_BYTES, s_package, length) == 0,
          "with the package whole in flash");

    ErbPackageSlotBoot after;
    CHECK(erb_package_slots_boot(&s_slots, &s_config, &after) && after.active == 0, "a reset runs it from flash");
}

static void test_swaps_slots(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    CHECK(erb_running() && s_reload.active == 0, "the board runs its package");

    const uint32_t length = build(GOOD);
    CHECK(send_package(length), "a new one starts");
    CHECK(slot_sequence(1u) == 6u, "with the next sequence");
    CHECK(s_reload.active == 1 && s_reload.staging == 0, "the slots swap");
    CHECK(slot_valid(0u) && slot_sequence(0u) == 5u, "and the old package stays to fall back on");

    CHECK(send_package(length), "and another");
    CHECK(slot_sequence(0u) == 7u && s_reload.active == 0, "goes back in the first slot");

    ErbPackageSlotBoot after;
    CHECK(erb_package_slots_boot(&s_slots, &s_config, &after) && after.active == 0, "a reset runs the newest");
}

static void test_sequence_wraps(void)
{
    reset();
    install(0, SEQUENCE_LAST, GOOD);
    boot();
    CHECK(send_package(build(GOOD)), "a package loads");
    ErbPackageSlotBoot after;
    CHECK(erb_package_slots_boot(&s_slots, &s_config, &after) && after.active == 1, "and is newest across the wrap");
}

static void test_rejected_keeps_running(void)
{
    static const struct
    {
        int kind;
        ErbStatus status;
    } cases[] = {
        {BAD_CRC, ERB_ERROR_CORRUPT},
        {TOO_BIG, ERB_ERROR_TOO_BIG},
    };
    for (size_t index = 0; index < sizeof(cases) / sizeof(cases[0]); index++)
    {
        reset();
        install(0, 5u, GOOD);
        boot();
        const int input = erb_input_find("steps");
        CHECK(input >= 0, "the running app has its input");
        CHECK(erb_input_set_int(input, 42), "and takes values");
        static uint32_t arena_before[sizeof(s_arena) / sizeof(s_arena[0])];
        memcpy(arena_before, s_arena, sizeof(s_arena));

        CHECK(!send_package(build(cases[index].kind)), "a bad package doesn't start");
        CHECK(erb_last_error()->status == cases[index].status, "with the reason kept");
        CHECK(strncmp(s_outcome, "hot reload: ", 12) == 0 && strncmp(s_outcome, "hot reload: ok", 14) != 0,
              "the host hears why");
        CHECK(erb_running(), "the running app is untouched");
        CHECK(memcmp(s_arena, arena_before, sizeof(s_arena)) == 0, "with its state");
        CHECK(er_error_screen_active(), "and the panel shows why");
        CHECK(!slot_valid(1u), "its slot has no header, so a reset won't try it");
        CHECK(slot_valid(0u) && s_reload.active == 0 && s_reload.staging == 1, "and the slots stay as they were");

        erb_package_reload_tap(&s_reload);
        CHECK(!er_error_screen_active() && erb_running(), "a tap goes back to the app");

        CHECK(!send_package(build(cases[index].kind)), "a second bad one is the same");
        CHECK(er_error_screen_active(), "with the reason up");
        CHECK(send_package(build(GOOD)), "and a good one starts");
        CHECK(!er_error_screen_active(), "taking the reason down");
        CHECK(slot_valid(1u) && slot_sequence(1u) == 6u, "in the same slot");
    }
}

static void test_boot_fault(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    CHECK(!send_package(build(BOOT_TRAP)), "a package that faults at boot doesn't start");
    CHECK(strstr(s_outcome, "running the last package sent with its assets") != NULL, "the host is told");
    CHECK(erb_running() && s_reload.active == 0, "slot a's package runs again in its place");
    CHECK(er_error_screen_active(), "and the panel shows why");
    erb_package_reload_tap(&s_reload);
    CHECK(!er_error_screen_active(), "a tap goes back to it");
    CHECK(!slot_valid(1u) && s_reload.staging == 1, "its slot has no header");

    CHECK(send_package(build(GOOD)), "the next save fixes it");
    CHECK(erb_running() && !er_error_screen_active() && slot_sequence(1u) == 6u, "and runs");

    /* Rejected at boot the same way, so a reset goes to the last package that loaded. */
    reset();
    install(0, 5u, GOOD);
    boot();
    send_package(build(BOOT_TRAP));
    ErbPackageSlotBoot after;
    CHECK(erb_package_slots_boot(&s_slots, &s_config, &after) && after.active == 0, "a reset runs the last good");
    CHECK(after.error.status == ERB_OK, "with nothing to report");
}

static void test_too_big_for_slot(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    send_begin(SLOT_BYTES);
    CHECK(s_ready_lines == 0u && s_erases == 0u, "a package past the slot's end touches nothing");
    CHECK(strstr(s_outcome, "package slot") != NULL, "the host hears why");
    CHECK(erb_running() && er_error_screen_active(), "the app runs on, with the reason up");
    CHECK(slot_valid(0u), "and its slot whole");

    s_outcome[0] = '\0';
    send_begin(0u);
    CHECK(s_ready_lines == 0u && s_outcome[0] != '\0', "nor does an empty one get anywhere");
}

static void test_fills_the_slot(void)
{
    /* A short last chunk is padded to a page, which still has to land inside the slot. */
    const uint32_t slot_room = SLOT_BYTES - ERB_PACKAGE_SLOT_HEADER_BYTES;
    const uint32_t lengths[] = {slot_room, slot_room - 1u};
    for (unsigned index = 0; index < sizeof(lengths) / sizeof(lengths[0]); index++)
    {
        reset();
        install(0, 5u, GOOD);
        boot();
        memset(s_package, 0x5A, lengths[index]);
        send_package(lengths[index]);
        CHECK(s_last_got == lengths[index], "every chunk is written");
        CHECK(strstr(s_outcome, "package slot") == NULL, "with flash taking all of it");
        CHECK(erb_running() && slot_valid(0u), "and the app runs on past the bad package");
    }
}

static void test_missing_slot(void)
{
    /* A board that can't open a slot leaves it with no bytes, and has no flash to erase behind it. */
    reset();
    install(0, 5u, GOOD);
    s_slots.slots[1].base = NULL;
    s_slots.slots[1].bytes = 0u;
    boot();
    send_begin(build(GOOD));
    CHECK(s_ready_lines == 0u && s_erases == 0u, "a missing staging slot touches no flash");
    CHECK(strstr(s_outcome, "package slot") != NULL, "the host hears why");
    CHECK(erb_running(), "and the app runs on");

    reset();
    s_slots.slots[0].base = NULL;
    s_slots.slots[0].bytes = 0u;
    s_slots.slots[1].base = NULL;
    s_slots.slots[1].bytes = 0u;
    boot();
    send_begin(build(GOOD));
    CHECK(s_ready_lines == 0u && s_erases == 0u, "nor does a board with no slots at all");
}

static void test_interrupted(void)
{
    reset();
    install(0, 5u, GOOD);
    install(1, 4u, GOOD);
    boot();
    const uint32_t length = build(GOOD);
    send_begin(length);
    CHECK(!slot_valid(1u), "starting clears the staging slot's header");
    send_chunk(0u, CHUNK_BYTES);
    CHECK(erb_running() && slot_valid(0u), "the app runs on while it comes in");

    ErbPackageSlotBoot after;
    CHECK(erb_package_slots_boot(&s_slots, &s_config, &after) && after.active == 0, "a reset now runs the active slot");

    boot();
    CHECK(s_reload.active == 0 && s_reload.staging == 1, "and the partial slot is next");
    CHECK(send_package(length), "the next package goes over it");
    CHECK(slot_sequence(1u) == 6u, "with the next sequence");
}

static void test_flaky_link(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    const uint32_t length = build(GOOD);
    send_begin(length);

    send_chunk(0u, CHUNK_BYTES);
    CHECK(s_last_got == CHUNK_BYTES, "a chunk lands");
    const unsigned erases = s_erases;
    send_chunk(0u, CHUNK_BYTES);
    CHECK(s_last_got == CHUNK_BYTES && s_erases == erases, "a resend of it changes nothing");
    send_chunk(CHUNK_BYTES * 2u, CHUNK_BYTES);
    CHECK(s_last_got == CHUNK_BYTES, "a chunk from ahead asks for the right one");

    /* A corrupt frame is dropped and asks for a resend, and noise in the stream is skipped. */
    uint8_t payload[ERB_PACKAGE_RELOAD_BUFFER_BYTES(CHUNK_BYTES)];
    const uint32_t offset = CHUNK_BYTES;
    memcpy(payload, &offset, sizeof(offset));
    memcpy(payload + sizeof(offset), s_package + offset, CHUNK_BYTES);
    uint8_t out[FRAME_MAX_BYTES];
    const size_t bytes = frame(out, ER_HOTRELOAD_MESSAGE_PACKAGE_CHUNK, payload, sizeof(payload));
    out[bytes - 1u] ^= 0xFFu;
    static const uint8_t noise[] = {'E', 'R', 'x', 0x00, 0xFF};
    erb_package_reload_feed(&s_reload, noise, sizeof(noise));
    erb_package_reload_feed(&s_reload, out, bytes);
    CHECK(s_dropped_lines == 1u && s_last_got == CHUNK_BYTES, "a corrupt chunk is dropped");

    /* The rest arrives a byte at a time, as a slow link hands it over. */
    bool started = false;
    for (uint32_t chunk_start = CHUNK_BYTES; chunk_start < length; chunk_start += CHUNK_BYTES)
    {
        const uint32_t remaining = length - chunk_start;
        const uint32_t take = remaining < CHUNK_BYTES ? remaining : CHUNK_BYTES;
        memcpy(payload, &chunk_start, sizeof(chunk_start));
        memcpy(payload + sizeof(chunk_start), s_package + chunk_start, take);
        const size_t frame_bytes = frame(out, ER_HOTRELOAD_MESSAGE_PACKAGE_CHUNK, payload, take + sizeof(chunk_start));
        for (size_t index = 0; index < frame_bytes; index++)
        {
            started = erb_package_reload_feed(&s_reload, out + index, 1u) || started;
        }
    }
    CHECK(started && erb_running() && slot_sequence(1u) == 6u, "and the package still starts");

    /* The load's answer can pass a resend of the last chunk, which has nothing left to do. */
    const unsigned got = s_got_lines;
    CHECK(!send_chunk(0u, CHUNK_BYTES) && s_got_lines == got, "a chunk with no package coming in is ignored");
}

static void test_bad_chunks(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    const uint32_t length = build(GOOD);
    send_begin(length);
    /* Not a whole page, and not the last chunk. */
    send_chunk(0u, ERB_PACKAGE_SLOT_PAGE_BYTES - 1u);
    CHECK(strncmp(s_outcome, "hot reload: ", 12) == 0, "a chunk that can't be programmed ends the transfer");
    CHECK(erb_running() && er_error_screen_active(), "with the app running, and the reason up");
    const unsigned got = s_got_lines;
    send_chunk(0u, CHUNK_BYTES);
    CHECK(s_got_lines == got, "more chunks wait for a new begin");

    send_begin(CHUNK_BYTES);
    uint8_t payload[ERB_PACKAGE_RELOAD_BUFFER_BYTES(CHUNK_BYTES)];
    const uint32_t offset = 0u;
    memcpy(payload, &offset, sizeof(offset));
    memset(payload + sizeof(offset), 0, CHUNK_BYTES);
    s_outcome[0] = '\0';
    uint8_t out[FRAME_MAX_BYTES];
    size_t bytes = frame(out, ER_HOTRELOAD_MESSAGE_PACKAGE_CHUNK, payload, CHUNK_BYTES / 2u + sizeof(offset));
    erb_package_reload_feed(&s_reload, out, bytes);
    CHECK(s_outcome[0] == '\0', "a partial package isn't loaded");

    bytes = frame(out, ER_HOTRELOAD_MESSAGE_LOAD_CONTAINER, payload, 8u);
    erb_package_reload_feed(&s_reload, out, bytes);
    CHECK(strstr(s_outcome, "--aot") != NULL, "a Flow A frame says what to do");
}

static void test_erases_up_front(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    const uint32_t length = build(GOOD);
    const uint32_t used = ERB_PACKAGE_SLOT_HEADER_BYTES + length;
    const uint32_t blocks = (used + ERB_PACKAGE_SLOT_BLOCK_BYTES - 1u) / ERB_PACKAGE_SLOT_BLOCK_BYTES;
    send_begin(length);
    CHECK(s_erases == blocks, "begin erases the header and the package's room, a block at a time");

    send_begin(length);
    CHECK(s_erases == blocks && s_ready_lines == 2u, "the same begin again answers without erasing");

    for (uint32_t offset = 0u; offset < length; offset += CHUNK_BYTES)
    {
        send_chunk(offset, length - offset < CHUNK_BYTES ? length - offset : CHUNK_BYTES);
    }
    CHECK(s_erases == blocks, "and no chunk erases");
    CHECK(erb_running() && slot_sequence(1u) == 6u, "the package runs from the staging slot");

    send_begin(length);
    CHECK(s_erases > blocks, "the next package erases its own slot");
}

static void test_flash_fails(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    const uint32_t length = build(GOOD);
    s_flash_fails = true;
    send_begin(length);
    CHECK(strstr(s_outcome, "package slot") != NULL, "flash that won't erase is the reason");
    CHECK(s_ready_lines == 0u, "and nothing comes next");
    CHECK(erb_running() && er_error_screen_active(), "with the app running, and the reason up");

    s_flash_fails = false;
    send_begin(length);
    s_flash_fails = true;
    send_chunk(0u, CHUNK_BYTES);
    CHECK(strstr(s_outcome, "package slot") != NULL, "so is flash that won't program");
}

static void test_header_write_fails(void)
{
    reset();
    install(0, 5u, GOOD);
    boot();
    const uint32_t length = build(GOOD);
    s_header_fails = true;
    CHECK(send_package(length), "the new app starts");
    CHECK(strstr(s_outcome, "couldn't write its header") != NULL, "and the host hears a reset won't run it");
    CHECK(!slot_valid(1u) && slot_valid(0u), "so only the last good package has a header");

    s_header_fails = false;
    s_outcome[0] = '\0';
    send_begin(length);
    CHECK(s_ready_lines == 1u, "the next package is refused");
    CHECK(strstr(s_outcome, "package slot") != NULL, "and the host hears why");
    CHECK(slot_valid(0u), "so a reset still has the last good package");
    CHECK(erb_running(), "and the new app runs on");
    ErbPackageSlotBoot after;
    CHECK(erb_package_slots_boot(&s_slots, &s_config, &after) && after.active == 0, "a reset runs it");

    /* The first package has nothing behind it to protect. */
    reset();
    boot();
    s_header_fails = true;
    CHECK(send_package(length), "a first package starts without a header");
    s_header_fails = false;
    CHECK(send_package(length), "and the next one still goes in");
    CHECK(s_reload.active == 1 && slot_valid(1u), "and gets a header");
}

static void test_clear_failed(void)
{
    /* The rejected newest slot still reads as valid, so the running app isn't in the newest slot. */
    reset();
    install(0, 5u, GOOD);
    install(1, 6u, BAD_CRC);
    boot();
    CHECK(erb_running() && s_reload.active == 0 && s_reload.staging == 1, "the last good package runs");
    CHECK(slot_valid(1u), "beside a rejected one no clear took away");
    const uint8_t* running = (const uint8_t*)s_flash[0] + ERB_PACKAGE_SLOT_HEADER_BYTES;
    uint8_t before[64];
    memcpy(before, running, sizeof(before));
    CHECK(send_package(build(GOOD)), "a new package starts");
    CHECK(memcmp(before, running, sizeof(before)) == 0, "written over the rejected one, not the running one");
    CHECK(s_reload.active == 1 && slot_sequence(1u) == 6u, "and newest");
}

/** @brief Gives the firmware the baseline package's asset pack, outside the slots. */
static void keep_assets(void)
{
    tpkg_base(&s_package_spec);
    memcpy(s_kept_assets, s_package_spec.assets, s_package_spec.assets_length);
    s_config.assets = s_kept_assets;
    s_config.assets_bytes = s_package_spec.assets_length;
}

static void test_kept_assets(void)
{
    reset();
    keep_assets();
    boot();
    char expected[LAST_LINE_BYTES];
    snprintf(expected,
             sizeof(expected),
             "erb reload: ready %u assets %08lx %lu",
             CHUNK_BYTES,
             (unsigned long)er_crc32((const uint8_t*)s_kept_assets, s_config.assets_bytes),
             (unsigned long)s_config.assets_bytes);
    const uint32_t without_pack = build(NO_PACK);
    CHECK(without_pack < build(GOOD), "a package without its pack is shorter");
    build(NO_PACK);
    CHECK(send_package(without_pack), "a package without its pack starts");
    CHECK(strcmp(s_ready_line, expected) == 0, "after the reply named the pack the firmware keeps");
    CHECK(erb_running() && slot_valid(0u), "and its slot is the active one");

    /* A reset loads it again from its slot, against the same pack. */
    boot();
    CHECK(s_boot.active == 0 && erb_running(), "a reset runs it again");

    const uint32_t other_pack = build(OTHER_PACK);
    CHECK(!send_package(other_pack), "a package built against another pack doesn't start");
    CHECK(strstr(s_outcome, "doesn't keep") != NULL, "and the host is told why");
    CHECK(erb_running() && !slot_valid(1u), "with the last app still running");

    /* A full package still loads, and the firmware's pack stays the one on offer. */
    CHECK(send_package(build(GOOD)), "a package with its own pack starts");
    CHECK(strcmp(s_ready_line, expected) == 0, "and the reply still names the firmware's pack");
}

static void test_boot_fault_on_kept_assets(void)
{
    /* With the firmware's own pack, the package that was running starts again. */
    reset();
    keep_assets();
    boot();
    CHECK(send_package(build(NO_PACK)), "a package without its pack starts");
    CHECK(!send_package(build(BOOT_TRAP)), "one that faults at boot doesn't");
    CHECK(strstr(s_outcome, "running the last package that loaded") != NULL, "the host is told");
    CHECK(erb_running() && s_reload.active == 0 && s_reload.staging == 1, "slot a's package runs again");
    er_error_screen_hide();
}

static void test_assets_in_a_slot(void)
{
    /* With no pack of its own, the firmware offers the one in the running package's slot. */
    reset();
    install(0u, 1u, GOOD);
    boot();
    const uint32_t without_pack = build(NO_PACK);
    CHECK(send_package(without_pack), "a package without its pack starts");
    CHECK(strstr(s_ready_line, "assets") != NULL, "after the reply offered the slot's pack");
    CHECK(strstr(s_outcome, "assets in slot a") != NULL, "it runs from slot b on slot a's pack");
    CHECK(slot_valid(0u) && slot_valid(1u) && slot_sequence(1u) == 2u, "with both slots kept");
    CHECK(s_reload.staging == 1, "and the next package goes to slot b again");

    /* A reset runs it the same way. */
    boot();
    CHECK(erb_running() && s_boot.active == 1 && s_boot.assets == 0, "a reset runs it on slot a's pack");
    CHECK(s_boot.staging == 1 && s_reload.staging == 1, "and keeps slot a");

    /* The next one stops the app, since it runs from the slot written over. */
    build(NO_PACK);
    CHECK(send_package(without_pack), "the next package without its pack starts");
    CHECK(slot_valid(0u) && slot_sequence(1u) == 2u, "in slot b again, with slot a kept");

    /* One that doesn't load leaves the package sent with its pack running. */
    const uint32_t other_pack = build(OTHER_PACK);
    CHECK(!send_package(other_pack), "a package built against another pack doesn't start");
    CHECK(strstr(s_outcome, "running the last package sent with its assets") != NULL, "and the host is told");
    CHECK(erb_running() && s_reload.active == 0 && !slot_valid(1u), "slot a's package runs");
    er_error_screen_hide();

    /* A package sent whole takes the other slot, and its pack is the one on offer from then on. */
    CHECK(send_package(build(GOOD)), "a package sent whole starts");
    CHECK(strncmp(s_outcome, "hot reload: ok (slot b", 22) == 0 && strstr(s_outcome, "assets in") == NULL,
          "in slot b, on its own pack");
    CHECK(s_reload.staging == 0 && slot_valid(0u), "slot a is next");
    build(NO_PACK);
    CHECK(send_package(without_pack), "a package without its pack starts again");
    CHECK(strstr(s_outcome, "assets in slot b") != NULL, "in slot a, on slot b's pack");
    boot();
    CHECK(s_boot.active == 0 && s_boot.assets == 1 && erb_running(), "and a reset agrees");
}

static void test_boot_without_pack(void)
{
    /* Built against a pack the other slot doesn't hold: boot runs the other alone. */
    reset();
    install(0u, 1u, GOOD);
    install(1u, 2u, OTHER_PACK);
    boot();
    CHECK(erb_running() && s_boot.active == 0 && s_boot.assets == ERB_PACKAGE_SLOT_NONE, "the whole package runs");
    CHECK(s_boot.rejected == 1 && s_boot.error.status == ERB_ERROR_OTHER_ASSETS, "and the other is given up on");

    /* No pack anywhere. */
    reset();
    install(0u, 1u, NO_PACK);
    boot();
    CHECK(!erb_running() && s_boot.rejected == 0, "a package without its pack doesn't run alone");
}

int main(void)
{
    ERBackend backend;
    memset(&backend, 0, sizeof(backend));
    backend.fill_rect = null_fill;
    backend.copy_rect = null_copy;
    er_set_backend(&backend);

    test_first_package();
    test_swaps_slots();
    test_sequence_wraps();
    test_rejected_keeps_running();
    test_boot_fault();
    test_too_big_for_slot();
    test_fills_the_slot();
    test_missing_slot();
    test_interrupted();
    test_flaky_link();
    test_bad_chunks();
    test_erases_up_front();
    test_flash_fails();
    test_header_write_fails();
    test_clear_failed();
    test_kept_assets();
    test_boot_fault_on_kept_assets();
    test_assets_in_a_slot();
    test_boot_without_pack();

    if (s_failed)
    {
        return 1;
    }
    printf("All %d Flow B hot reload checks passed\n", s_checked);
    return 0;
}
