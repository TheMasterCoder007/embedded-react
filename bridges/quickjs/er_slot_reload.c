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

#include "er_slot_reload.h"

#include "er_runtime.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define TITLE_NO_APP "No app installed"
#define TITLE_LOAD_FAILED "Couldn't load the app"
#define REASON_NO_APP "Neither package slot holds a Flow A app."
#define HINT_NO_APP "Install one with: embedded-react flash"
#define HINT_LAST_GOOD "Running the last good app."
#define HINT_CLEAR_FAILED "Running the last good app, but couldn't clear this one: the next flash may replace it."
#define HINT_REBUILD "Build it again and install it with: embedded-react flash"

/** @brief Longest line to the host, with its NUL. */
#define LINE_BYTES 160u

/** @brief A PACKAGE_BEGIN frame's payload. */
#define BEGIN_PAYLOAD_BYTES 4u

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Sends the host one line.
 *
 * @param[in] reload  The receiver.
 * @param[in] format  As for printf; its arguments follow.
 */
static void __attribute__((format(printf, 2, 3))) say(const ErSlotReload* reload, const char* format, ...)
{
    char line[LINE_BYTES];
    va_list arguments;
    va_start(arguments, format);
    vsnprintf(line, sizeof(line), format, arguments);
    va_end(arguments);
    reload->log(line, reload->log_context);
}

/** @brief A little-endian u32 from the host's bytes. */
static uint32_t read_u32(const void* bytes)
{
    const uint8_t* data = (const uint8_t*)bytes;
    return (uint32_t)data[0] | ((uint32_t)data[1] << 8) | ((uint32_t)data[2] << 16) | ((uint32_t)data[3] << 24);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Boot
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Gives up on a slot that didn't load: clears its header, so the other is the newest, and keeps why.
 *
 * @param[in]     slots  The board's slots.
 * @param[in]     slot   The slot.
 * @param[in,out] boot   Records it.
 */
static void give_up_on(const ErbPackageSlots* slots, int slot, ErSlotBoot* boot)
{
    boot->rejected = slot;
    boot->staging = slot;
    if (slots->invalidate)
    {
        slots->invalidate((unsigned)slot, slots->context);
    }
    boot->clear_failed = erb_package_slot_read(&slots->slots[slot], NULL, NULL, NULL);
    if (slots->program)
    {
        erb_package_slot_keep_rejection(slots, (unsigned)slot, er_runtime_container_status_name(boot->status));
    }
}

/** @brief Starts over and loads a whole app, after one that failed may have run part way and registered assets. */
static bool load_again(const uint8_t* container, uint32_t length)
{
    er_runtime_reset();
    er_runtime_forget_assets();
    return er_runtime_load_container(container, length) == ER_CONTAINER_OK;
}

bool er_slot_boot(const ErbPackageSlots* slots, ErSlotBoot* boot)
{
    memset(boot, 0, sizeof(*boot));
    boot->active = ERB_PACKAGE_SLOT_NONE;
    boot->code = ERB_PACKAGE_SLOT_NONE;
    boot->rejected = ERB_PACKAGE_SLOT_NONE;
    boot->status = ER_CONTAINER_OK;

    const uint8_t* containers[ERB_PACKAGE_SLOT_COUNT] = {NULL, NULL};
    uint32_t lengths[ERB_PACKAGE_SLOT_COUNT] = {0u, 0u};
    uint32_t sequences[ERB_PACKAGE_SLOT_COUNT] = {0u, 0u};
    bool valid[ERB_PACKAGE_SLOT_COUNT];
    bool other_flow[ERB_PACKAGE_SLOT_COUNT];
    for (unsigned slot = 0; slot < ERB_PACKAGE_SLOT_COUNT; slot++)
    {
        valid[slot] = erb_package_slot_read(&slots->slots[slot], &containers[slot], &lengths[slot], &sequences[slot]);
        /* A Flow B package is left as it is, for when the board runs Flow B again. */
        other_flow[slot] = valid[slot] && erb_package_flow(containers[slot], lengths[slot]) == ERB_PACKAGE_FLOW_B;
        valid[slot] = valid[slot] && !other_flow[slot];
    }

    /* A signed difference, so the order survives the sequence wrapping. */
    const bool second_is_newer = valid[1] && (!valid[0] || (int32_t)(sequences[1] - sequences[0]) > 0);
    const int newest = second_is_newer ? 1 : 0;
    const int older = second_is_newer ? 0 : 1;
    boot->staging = valid[newest] ? older : other_flow[0] ? 1 : 0;
    if (!valid[newest])
    {
        return false;
    }
    boot->sequence = sequences[newest];

    /* Newer code, for the whole app in the other slot. */
    if (!er_runtime_container_has_vendor(containers[newest], lengths[newest]))
    {
        if (!valid[older])
        {
            boot->status = ER_CONTAINER_NO_VENDOR;
            boot->rejected = newest;
            return false;
        }
        boot->status = er_runtime_load_container(containers[older], lengths[older]);
        if (boot->status != ER_CONTAINER_OK)
        {
            /* The code needs this app, so both are kept. */
            boot->rejected = older;
            return false;
        }
        boot->active = older;
        boot->staging = newest;
        bool replaced = false;
        const ErContainerStatus code_status =
            er_hotreload_apply_in_place(containers[newest], lengths[newest], &replaced);
        if (code_status == ER_CONTAINER_OK)
        {
            boot->code = newest;
            return true;
        }
        boot->status = code_status;
        if (replaced && !load_again(containers[older], lengths[older]))
        {
            boot->active = ERB_PACKAGE_SLOT_NONE;
            boot->rejected = newest;
            return false;
        }
        give_up_on(slots, newest, boot);
        return true;
    }

    boot->status = er_runtime_load_container(containers[newest], lengths[newest]);
    if (boot->status == ER_CONTAINER_OK)
    {
        boot->active = newest;
        boot->rejected_before = erb_package_slot_rejection(&slots->slots[older]);
        return true;
    }

    boot->rejected = newest;
    /* The older is a whole app only when the newest didn't replace it: newer code would name the newest's assets. */
    if (!valid[older] || !er_runtime_container_has_vendor(containers[older], lengths[older])
        || !load_again(containers[older], lengths[older]))
    {
        return false;
    }
    boot->active = older;
    give_up_on(slots, newest, boot);
    return true;
}

void er_slot_boot_show_error(const ErSlotBoot* boot)
{
    if (boot->rejected == ERB_PACKAGE_SLOT_NONE && boot->active == ERB_PACKAGE_SLOT_NONE)
    {
        er_runtime_show_message(TITLE_NO_APP, REASON_NO_APP, HINT_NO_APP);
        return;
    }
    if (boot->status == ER_CONTAINER_OK)
    {
        return;
    }
    const char* hint = HINT_REBUILD;
    if (boot->active != ERB_PACKAGE_SLOT_NONE)
    {
        hint = boot->clear_failed ? HINT_CLEAR_FAILED : HINT_LAST_GOOD;
    }
    er_runtime_show_message(TITLE_LOAD_FAILED, er_runtime_container_status_name(boot->status), hint);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Frames
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Stops a whole app that threw as it started, so the next one goes into its slot and the last app that loaded
 *        stays in the other.
 */
static void stop_failed(ErSlotReload* reload)
{
    er_runtime_reset();
    er_runtime_forget_assets();
    reload->staging = reload->active;
    reload->active = reload->staging == 0 ? 1 : 0;
    reload->code = ERB_PACKAGE_SLOT_NONE;
    reload->failed = false;
    reload->stopped = true;
}

/**
 * @brief Starts the last app that loaded again, after the package meant to replace a failed one didn't start.
 *
 * @return true when it runs.
 */
static bool restart_last(ErSlotReload* reload)
{
    if (!reload->stopped)
    {
        return false;
    }
    reload->stopped = false;
    const uint8_t* container = NULL;
    uint32_t length = 0u;
    if (!erb_package_slot_read(&reload->slots.slots[reload->active], &container, &length, NULL)
        || !load_again(container, length))
    {
        reload->active = ERB_PACKAGE_SLOT_NONE;
        return false;
    }
    return true;
}

/** @brief Gives up on the package coming in, with the reason as the host's line. */
static void fail(ErSlotReload* reload, const char* reason)
{
    reload->receiving = false;
    const bool restarted = restart_last(reload);
    say(reload, "hot reload: %s%s", reason, restarted ? " (running the last app that loaded)" : "");
}

/**
 * @brief Starts on a package: erases the staging slot's header and the room the package takes, so the slot can't read
 *        as whole until it is.
 *
 * @param[in] reload         The receiver.
 * @param[in] package_bytes  The package's length.
 */
static void begin(ErSlotReload* reload, uint32_t package_bytes)
{
    const int target = reload->failed ? reload->active : reload->staging;
    const uint32_t slot_bytes = reload->slots.slots[target].bytes;
    const uint32_t room = slot_bytes > ERB_PACKAGE_SLOT_HEADER_BYTES ? slot_bytes - ERB_PACKAGE_SLOT_HEADER_BYTES : 0u;
    if (package_bytes == 0u || package_bytes > room)
    {
        reload->receiving = false;
        say(reload,
            "hot reload: too big for a package slot (%lu bytes, slot %lu)",
            (unsigned long)package_bytes,
            (unsigned long)room);
        return;
    }
    /* The running container's header didn't write, so the staging slot holds the only one a reset can run. */
    if (reload->active != ERB_PACKAGE_SLOT_NONE
        && !erb_package_slot_read(&reload->slots.slots[reload->active], NULL, NULL, NULL)
        && erb_package_slot_read(&reload->slots.slots[reload->staging], NULL, NULL, NULL))
    {
        fail(reload, "the running app's slot has no header: reset the board before saving again");
        return;
    }
    if (reload->failed)
    {
        stop_failed(reload);
    }
    /* The host sends begin again while it waits, and nothing is written yet, so the slot is still erased. */
    const bool erased = reload->receiving && reload->received == 0u && reload->package_bytes == package_bytes;
    if (!erased && !erb_package_slot_erase(&reload->slots, (unsigned)reload->staging, package_bytes))
    {
        fail(reload, "erasing the staging slot failed");
        return;
    }
    reload->package_bytes = package_bytes;
    reload->received = 0u;
    reload->receiving = true;
    say(reload, "erb reload: ready %lu", (unsigned long)reload->chunk_bytes);
}

/**
 * @brief Loads the whole package from its slot. Once it passes its checks, the runtime reads from there even if the app
 *        then fails, so the slot gets a header and becomes the active one.
 *
 * @param[in] reload  The receiver.
 *
 * @return true when the new app is running.
 */
static bool apply_package(ErSlotReload* reload)
{
    reload->receiving = false;
    const unsigned slot = (unsigned)reload->staging;
    const uint8_t* container = (const uint8_t*)reload->slots.slots[slot].base + ERB_PACKAGE_SLOT_HEADER_BYTES;
    bool replaced = false;
    const ErContainerStatus status = er_hotreload_apply_in_place(container, reload->package_bytes, &replaced);
    if (!replaced)
    {
        const bool restarted = restart_last(reload);
        say(reload,
            "hot reload: %s (%lu bytes%s)",
            er_runtime_container_status_name(status),
            (unsigned long)reload->package_bytes,
            restarted ? "; running the last app that loaded" : "");
        return false;
    }
    reload->stopped = false;
    reload->failed = status != ER_CONTAINER_OK;

    const unsigned other = slot == 0u ? 1u : 0u;
    const bool committed = erb_package_slot_commit(&reload->slots, slot, reload->package_bytes, reload->sequence + 1u);
    if (committed)
    {
        reload->sequence++;
    }
    /* `flash` reads it, so it doesn't keep this app as the fallback. */
    if (committed && status != ER_CONTAINER_OK)
    {
        erb_package_slot_keep_rejection(&reload->slots, slot, er_runtime_container_status_name(status));
    }
    reload->active = (int)slot;
    reload->code = ERB_PACKAGE_SLOT_NONE;
    reload->staging = (int)other;
    say(reload,
        "hot reload: %s (slot %c, %lu bytes%s)",
        er_runtime_container_status_name(status),
        'a' + slot,
        (unsigned long)reload->package_bytes,
        committed ? "" : "; couldn't write its header, so a reset runs the last app");
    return status == ER_CONTAINER_OK;
}

/**
 * @brief Writes one chunk, and loads the package after the last.
 *
 * @param[in] reload       The receiver.
 * @param[in] frame_bytes  The frame's payload length.
 *
 * @return true when a new app started.
 */
static bool chunk(ErSlotReload* reload, size_t frame_bytes)
{
    /* The app's load already answered, so this is a resend of a last chunk whose reply went missing. */
    if (!reload->receiving || frame_bytes <= ER_SLOT_RELOAD_CHUNK_HEADER_BYTES)
    {
        return false;
    }
    const uint32_t offset = read_u32(reload->buffer);
    const uint32_t length = (uint32_t)(frame_bytes - ER_SLOT_RELOAD_CHUNK_HEADER_BYTES);
    if (offset != reload->received)
    {
        say(reload, "erb reload: got %lu", (unsigned long)reload->received);
        return false;
    }
    const uint32_t remaining = reload->package_bytes - reload->received;
    if (length > reload->chunk_bytes || length > remaining
        || (length % ERB_PACKAGE_SLOT_PAGE_BYTES != 0u && length != remaining))
    {
        fail(reload, "a chunk doesn't fit the package");
        return false;
    }

    /* Flash takes whole pages, so a short last chunk is padded as erased flash. */
    uint8_t* data = reload->buffer + ER_SLOT_RELOAD_CHUNK_HEADER_BYTES;
    const uint32_t over = length % ERB_PACKAGE_SLOT_PAGE_BYTES;
    const uint32_t padded = over ? length + ERB_PACKAGE_SLOT_PAGE_BYTES - over : length;
    memset(data + length, 0xFF, padded - length);

    const unsigned slot = (unsigned)reload->staging;
    if (!reload->slots.program(slot, ERB_PACKAGE_SLOT_HEADER_BYTES + offset, data, padded, reload->slots.context))
    {
        fail(reload, "programming the staging slot failed");
        return false;
    }
    reload->received += length;
    say(reload, "erb reload: got %lu", (unsigned long)reload->received);
    return reload->received == reload->package_bytes ? apply_package(reload) : false;
}

/**
 * @brief Writes code that loaded into the staging slot, so a reset runs it on the whole app in the active slot.
 *
 * @param[in] reload       The receiver.
 * @param[in] frame_bytes  The code's length, in the buffer.
 *
 * @return true when its header reads back.
 */
static bool keep_code(ErSlotReload* reload, uint32_t frame_bytes)
{
    const unsigned slot = (unsigned)reload->staging;
    const uint32_t room = reload->slots.slots[slot].bytes - ERB_PACKAGE_SLOT_HEADER_BYTES;
    /* The whole app's header didn't write, so the staging slot holds the only app a reset can run. */
    if (!erb_package_slot_read(&reload->slots.slots[reload->active], NULL, NULL, NULL))
    {
        return false;
    }
    if (frame_bytes > room || !erb_package_slot_erase(&reload->slots, slot, frame_bytes))
    {
        return false;
    }
    /* Flash takes whole pages, so the last one is padded as erased flash. */
    const uint32_t over = frame_bytes % ERB_PACKAGE_SLOT_PAGE_BYTES;
    const uint32_t whole = frame_bytes - over;
    if (whole
        && !reload->slots.program(slot, ERB_PACKAGE_SLOT_HEADER_BYTES, reload->buffer, whole, reload->slots.context))
    {
        return false;
    }
    if (over)
    {
        uint8_t page[ERB_PACKAGE_SLOT_PAGE_BYTES];
        memset(page, 0xFF, sizeof(page));
        memcpy(page, reload->buffer + whole, over);
        if (!reload->slots.program(
                slot, ERB_PACKAGE_SLOT_HEADER_BYTES + whole, page, sizeof(page), reload->slots.context))
        {
            return false;
        }
    }
    if (!erb_package_slot_commit(&reload->slots, slot, frame_bytes, reload->sequence + 1u))
    {
        return false;
    }
    reload->sequence++;
    reload->code = (int)slot;
    return true;
}

/** @brief Loads a bytecode-only save from RAM, against the resident vendor and the assets the board holds. */
static bool apply_frame(ErSlotReload* reload, size_t frame_bytes)
{
    /* Kept over the last app that loaded, code on a whole app that threw would leave a reset nothing to run. */
    if (reload->failed)
    {
        say(reload,
            "hot reload: needs the whole app, as the last one failed to start (%lu bytes)",
            (unsigned long)frame_bytes);
        return false;
    }
    const ErContainerStatus status = er_hotreload_apply(reload->buffer, frame_bytes);
    /* Code alone, on the whole app in the active slot; never written over that slot. */
    const bool keepable = status == ER_CONTAINER_OK && reload->active != ERB_PACKAGE_SLOT_NONE
                          && reload->staging != reload->active
                          && !er_runtime_container_has_vendor(reload->buffer, frame_bytes);
    if (!keepable)
    {
        say(reload, "hot reload: %s (%lu bytes)", er_runtime_container_status_name(status), (unsigned long)frame_bytes);
        return status == ER_CONTAINER_OK;
    }
    if (keep_code(reload, (uint32_t)frame_bytes))
    {
        say(reload, "hot reload: ok (%lu bytes, kept in slot %c)", (unsigned long)frame_bytes, 'a' + reload->code);
    }
    else
    {
        reload->code = ERB_PACKAGE_SLOT_NONE;
        say(reload,
            "hot reload: ok (%lu bytes; couldn't keep it in flash, so a reset runs the last whole app)",
            (unsigned long)frame_bytes);
    }
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool er_slot_reload_init(ErSlotReload* reload,
                         const ErbPackageSlots* slots,
                         const ErSlotBoot* boot,
                         uint8_t* buffer,
                         size_t capacity,
                         uint32_t chunk_bytes,
                         void (*log)(const char* line, void* context),
                         void* log_context)
{
    memset(reload, 0, sizeof(*reload));
    reload->slots = *slots;
    reload->buffer = buffer;
    reload->capacity = capacity;
    reload->chunk_bytes = chunk_bytes;
    reload->log = log;
    reload->log_context = log_context;
    reload->active = boot->active;
    reload->code = boot->code;
    reload->staging = boot->staging;
    reload->sequence = boot->sequence;
    er_hotreload_init(&reload->parser, buffer, capacity);
    /* A padded last chunk needs room past its bytes. */
    return chunk_bytes % ERB_PACKAGE_SLOT_PAGE_BYTES == 0u
           && capacity >= (size_t)chunk_bytes + ER_SLOT_RELOAD_CHUNK_HEADER_BYTES;
}

bool er_slot_reload_feed(ErSlotReload* reload, const uint8_t* data, size_t length)
{
    bool started = false;
    size_t done = 0u;
    while (done < length)
    {
        size_t consumed = 0u;
        size_t frame_bytes = 0u;
        const ErHotReloadStatus status =
            er_hotreload_feed(&reload->parser, data + done, length - done, &consumed, &frame_bytes);
        done += consumed;
        if (status == ER_HOTRELOAD_NEED_MORE)
        {
            break;
        }
        if (status == ER_HOTRELOAD_OVERFLOW)
        {
            /* The dev loop reads both sizes from this line. */
            say(reload,
                "dropped frame: %s (%lu bytes, buffer %lu)",
                er_hotreload_status_name(status),
                (unsigned long)frame_bytes,
                (unsigned long)reload->capacity);
            continue;
        }
        if (status != ER_HOTRELOAD_FRAME_READY)
        {
            say(reload, "dropped frame: %s", er_hotreload_status_name(status));
            continue;
        }
        switch (reload->parser.message_type)
        {
            case ER_HOTRELOAD_MESSAGE_LOAD_CONTAINER:
                started = apply_frame(reload, frame_bytes) || started;
                break;
            case ER_HOTRELOAD_MESSAGE_PACKAGE_BEGIN:
                if (frame_bytes == BEGIN_PAYLOAD_BYTES)
                {
                    begin(reload, read_u32(reload->buffer));
                }
                break;
            case ER_HOTRELOAD_MESSAGE_PACKAGE_CHUNK:
                started = chunk(reload, frame_bytes) || started;
                break;
            default:
                say(reload, "hot reload: unknown frame type %u", (unsigned)reload->parser.message_type);
                break;
        }
    }
    return started;
}

bool er_slot_reload_receiving(const ErSlotReload* reload)
{
    return reload->receiving;
}
