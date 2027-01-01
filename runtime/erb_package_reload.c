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

#include "erb_package_reload.h"

#include "er_container.h"
#include "er_error_screen.h"

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define HINT_STILL_RUNNING "The last app is still running. Tap to go back to it."
#define HINT_FELL_BACK "The last package sent with its assets is running. Tap to go back to it."
#define HINT_RESTARTED "The last package that loaded is running again. Tap to go back to it."
#define HINT_SAVE_AGAIN "Fix it and save again."

/** @brief Longest line to the host, with its NUL. */
#define LINE_BYTES 224u

/** @brief Room for one line of erb_error_message(). */
#define ERROR_MESSAGE_BYTES 160u

/** @brief A PACKAGE_BEGIN frame's payload. */
#define BEGIN_PAYLOAD_BYTES 4u

/** @brief ErbError::function when no function was running. */
#define NO_FUNCTION 0xFFFFu

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Sends the host one line.
 *
 * @param[in] reload  The receiver.
 * @param[in] format  As for printf; its arguments follow.
 */
static void __attribute__((format(printf, 2, 3))) say(const ErbPackageReload* reload, const char* format, ...)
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
    uint32_t value;
    memcpy(&value, bytes, sizeof(value));
    return value;
}

/**
 * @brief The asset pack in a slot's package, when it was sent with one.
 *
 * @param[in]  reload        The receiver.
 * @param[in]  slot          The slot, or ERB_PACKAGE_SLOT_NONE.
 * @param[out] assets        Receives the pack, in place.
 * @param[out] assets_bytes  Receives its length.
 */
static bool slot_assets(const ErbPackageReload* reload, int slot, const void** assets, uint32_t* assets_bytes)
{
    const uint8_t* package = NULL;
    uint32_t package_bytes = 0u;
    return slot != ERB_PACKAGE_SLOT_NONE
           && erb_package_slot_read(&reload->slots.slots[slot], &package, &package_bytes, NULL)
           && erb_package_assets(package, package_bytes, &reload->config, assets, assets_bytes);
}

/**
 * @brief Finds the pack in the kept slot's package, at the first save rather than at boot, which has just checked the
 *        whole package once already. A package with no pack of its own then keeps no slot.
 *
 * @param[in] reload  The receiver.
 */
static void find_slot_assets(ErbPackageReload* reload)
{
    if (reload->keeps_assets || reload->assets == ERB_PACKAGE_SLOT_NONE || reload->slot_assets)
    {
        return;
    }
    if (!slot_assets(reload, reload->assets, &reload->slot_assets, &reload->slot_assets_bytes))
    {
        reload->assets = ERB_PACKAGE_SLOT_NONE;
    }
}

/** @brief Picks the slot the next package goes into: away from the pack on offer, else away from the app. */
static void choose_staging(ErbPackageReload* reload)
{
    const int kept = reload->assets != ERB_PACKAGE_SLOT_NONE ? reload->assets : reload->active;
    reload->staging = kept == 0 ? 1 : 0;
}

/**
 * @brief Runs an earlier package again once a new one has left nothing running: stopped for it, or torn down by it
 *        faulting as it started. That is the package in the slot with the pack, else the one that was running.
 *
 * @param[in] reload  The receiver.
 *
 * @return true when it runs.
 */
static bool fall_back(ErbPackageReload* reload)
{
    reload->stopped = false;
    const int last = reload->assets != ERB_PACKAGE_SLOT_NONE ? reload->assets : reload->active;
    const uint8_t* package = NULL;
    uint32_t package_bytes = 0u;
    ErbError error;
    if (last == ERB_PACKAGE_SLOT_NONE || last == reload->staging
        || !erb_package_slot_read(&reload->slots.slots[last], &package, &package_bytes, NULL)
        || !erb_load(package, package_bytes, &reload->config, &error))
    {
        reload->active = ERB_PACKAGE_SLOT_NONE;
        return false;
    }
    reload->active = last;
    choose_staging(reload);
    return true;
}

/**
 * @brief Tells the host and the panel why a package didn't make it.
 *
 * @param[in] reload  The receiver.
 * @param[in] error   The reason.
 */
static void report_failure(ErbPackageReload* reload, const ErbError* error)
{
    char message[ERROR_MESSAGE_BYTES];
    erb_error_message(error, message, sizeof(message));
    const bool slot_pack = reload->assets != ERB_PACKAGE_SLOT_NONE;
    const bool fell_back = !erb_running() && fall_back(reload);
    reload->stopped = false;
    say(reload,
        "hot reload: %s%s",
        message,
        !fell_back  ? ""
        : slot_pack ? " (running the last package sent with its assets)"
                    : " (running the last package that loaded)");
    const bool running = erb_running();
    erb_show_error_hint(error,
                        !fell_back  ? running ? HINT_STILL_RUNNING : HINT_SAVE_AGAIN
                        : slot_pack ? HINT_FELL_BACK
                                    : HINT_RESTARTED);
    reload->error_screen_shown = running;
    reload->receiving = false;
}

/**
 * @brief Reports a failure that isn't from loading, which has only a status and what went wrong.
 *
 * @param[in] reload  The receiver.
 * @param[in] status  The reason.
 * @param[in] detail  Which step failed.
 */
static void report_status(ErbPackageReload* reload, ErbStatus status, const char* detail)
{
    ErbError error;
    memset(&error, 0, sizeof(error));
    error.status = status;
    error.detail = detail;
    error.function = NO_FUNCTION;
    report_failure(reload, &error);
}

/**
 * @brief Whether the firmware's asset pack is clear of the slots, where no package can be written over it.
 *
 * @param[in] reload  The receiver.
 */
static bool assets_outside_slots(const ErbPackageReload* reload)
{
    const uintptr_t assets = (uintptr_t)reload->config.assets;
    for (unsigned slot = 0; slot < ERB_PACKAGE_SLOT_COUNT; slot++)
    {
        const uintptr_t base = (uintptr_t)reload->slots.slots[slot].base;
        if (assets < base + reload->slots.slots[slot].bytes && assets + reload->config.assets_bytes > base)
        {
            return false;
        }
    }
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Frames
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Starts on a package: erases the staging slot's header and the room the package takes, so the slot can't read
 *        as whole until it is.
 *
 * @param[in] reload         The receiver.
 * @param[in] package_bytes  The package's length.
 */
static void begin(ErbPackageReload* reload, uint32_t package_bytes)
{
    const uint32_t slot_bytes = reload->slots.slots[reload->staging].bytes;
    if (package_bytes == 0u || slot_bytes <= ERB_PACKAGE_SLOT_HEADER_BYTES
        || package_bytes > slot_bytes - ERB_PACKAGE_SLOT_HEADER_BYTES)
    {
        ErbError error;
        memset(&error, 0, sizeof(error));
        error.status = ERB_ERROR_TOO_BIG;
        error.needed = package_bytes;
        error.available = slot_bytes > ERB_PACKAGE_SLOT_HEADER_BYTES ? slot_bytes - ERB_PACKAGE_SLOT_HEADER_BYTES : 0u;
        error.resource = ERB_RESOURCE_SLOT;
        error.function = NO_FUNCTION;
        report_failure(reload, &error);
        return;
    }
    /* The running package's header didn't write, so the staging slot holds the only package a reset can run. The
     * running package can't be written over either, since the app runs from it. */
    if (reload->active != ERB_PACKAGE_SLOT_NONE
        && !erb_package_slot_read(&reload->slots.slots[reload->active], NULL, NULL, NULL)
        && erb_package_slot_read(&reload->slots.slots[reload->staging], NULL, NULL, NULL))
    {
        report_status(reload, ERB_ERROR_SLOT, "the running package has no header: reset the board before saving again");
        return;
    }
    /* The app runs from the slot about to be erased. */
    if (reload->staging == reload->active)
    {
        erb_unload();
        reload->stopped = true;
    }
    /* The host sends begin again while it waits, and nothing is written yet, so the slot is still erased. */
    const bool erased = reload->receiving && reload->received == 0u && reload->package_bytes == package_bytes;
    if (!erased && !erb_package_slot_erase(&reload->slots, (unsigned)reload->staging, package_bytes))
    {
        reload->receiving = false;
        report_status(reload, ERB_ERROR_SLOT, "erasing the staging slot failed");
        return;
    }
    reload->package_bytes = package_bytes;
    reload->received = 0u;
    reload->receiving = true;
    find_slot_assets(reload);
    const bool slot_pack = !reload->keeps_assets && reload->assets != ERB_PACKAGE_SLOT_NONE;
    const void* assets = slot_pack ? reload->slot_assets : reload->config.assets;
    const uint32_t assets_bytes = slot_pack ? reload->slot_assets_bytes : reload->config.assets_bytes;
    if (reload->keeps_assets || slot_pack)
    {
        if (!reload->assets_crc_known)
        {
            reload->assets_crc = er_crc32((const uint8_t*)assets, assets_bytes);
            reload->assets_crc_known = true;
        }
        say(reload,
            "erb reload: ready %lu assets %08lx %lu",
            (unsigned long)reload->chunk_bytes,
            (unsigned long)reload->assets_crc,
            (unsigned long)assets_bytes);
        return;
    }
    say(reload, "erb reload: ready %lu", (unsigned long)reload->chunk_bytes);
}

/**
 * @brief Loads the whole package, and gives its slot a header once it has.
 *
 * @param[in] reload  The receiver.
 *
 * @return true when the new app is running.
 */
static bool apply(ErbPackageReload* reload)
{
    reload->receiving = false;
    const unsigned slot = (unsigned)reload->staging;
    const uint8_t* package = (const uint8_t*)reload->slots.slots[slot].base + ERB_PACKAGE_SLOT_HEADER_BYTES;
    ErbConfig config = reload->config;
    find_slot_assets(reload);
    const bool other_pack = !reload->keeps_assets && reload->assets != ERB_PACKAGE_SLOT_NONE;
    if (other_pack)
    {
        config.assets = reload->slot_assets;
        config.assets_bytes = reload->slot_assets_bytes;
    }
    ErbError error;
    if (!erb_load(package, reload->package_bytes, &config, &error))
    {
        report_failure(reload, &error);
        return false;
    }
    reload->stopped = false;
    reload->error_screen_shown = false;

    const unsigned other = slot == 0u ? 1u : 0u;
    uint32_t newest = 0u;
    erb_package_slot_read(&reload->slots.slots[other], NULL, NULL, &newest);
    const bool committed = erb_package_slot_commit(&reload->slots, slot, reload->package_bytes, newest + 1u);
    reload->active = (int)slot;
    const void* own_assets = NULL;
    uint32_t own_assets_bytes = 0u;
    const bool sent_whole =
        erb_package_assets(package, reload->package_bytes, &reload->config, &own_assets, &own_assets_bytes);
    if (!reload->keeps_assets && (sent_whole || !other_pack))
    {
        reload->assets = sent_whole ? (int)slot : ERB_PACKAGE_SLOT_NONE;
        reload->slot_assets = own_assets;
        reload->slot_assets_bytes = own_assets_bytes;
        reload->assets_crc_known = false;
    }
    choose_staging(reload);
    say(reload,
        "hot reload: ok (slot %c, %lu bytes%s%s)",
        'a' + slot,
        (unsigned long)reload->package_bytes,
        sent_whole || !other_pack ? ""
        : other == 0u             ? ", assets in slot a"
                                  : ", assets in slot b",
        committed ? "" : "; couldn't write its header, so a reset runs the last package");
    return true;
}

/**
 * @brief Writes one chunk, and loads the package after the last.
 *
 * @param[in] reload       The receiver.
 * @param[in] frame_bytes  The frame's payload length.
 *
 * @return true when a new app started.
 */
static bool chunk(ErbPackageReload* reload, size_t frame_bytes)
{
    /* The app's load already answered, so this is a resend of a last chunk whose reply went missing. */
    if (!reload->receiving || frame_bytes <= ERB_PACKAGE_RELOAD_CHUNK_HEADER_BYTES)
    {
        return false;
    }
    const uint32_t offset = read_u32(reload->buffer);
    const uint32_t length = (uint32_t)(frame_bytes - ERB_PACKAGE_RELOAD_CHUNK_HEADER_BYTES);
    if (offset != reload->received)
    {
        say(reload, "erb reload: got %lu", (unsigned long)reload->received);
        return false;
    }
    const uint32_t remaining = reload->package_bytes - reload->received;
    if (length > reload->chunk_bytes || length > remaining
        || (length % ERB_PACKAGE_SLOT_PAGE_BYTES != 0u && length != remaining))
    {
        report_status(reload, ERB_ERROR_CORRUPT, "a chunk doesn't fit the package");
        return false;
    }

    /* Flash takes whole pages, so a short last chunk is padded as erased flash. */
    uint8_t* data = (uint8_t*)reload->buffer + ERB_PACKAGE_RELOAD_CHUNK_HEADER_BYTES;
    const uint32_t over = length % ERB_PACKAGE_SLOT_PAGE_BYTES;
    const uint32_t padded = over ? length + ERB_PACKAGE_SLOT_PAGE_BYTES - over : length;
    memset(data + length, 0xFF, padded - length);

    const unsigned slot = (unsigned)reload->staging;
    const uint32_t flash_offset = ERB_PACKAGE_SLOT_HEADER_BYTES + offset;
    if (!reload->slots.program(slot, flash_offset, data, padded, reload->slots.context))
    {
        report_status(reload, ERB_ERROR_SLOT, "programming the staging slot failed");
        return false;
    }
    reload->received += length;
    say(reload, "erb reload: got %lu", (unsigned long)reload->received);
    return reload->received == reload->package_bytes ? apply(reload) : false;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Public
 ---------------------------------------------------------------------------------------------------------------------*/

void erb_package_reload_init(ErbPackageReload* reload,
                             const ErbPackageSlots* slots,
                             const ErbConfig* config,
                             const ErbPackageSlotBoot* boot,
                             uint32_t* buffer,
                             uint32_t chunk_bytes,
                             void (*log)(const char* line, void* context),
                             void* log_context)
{
    memset(reload, 0, sizeof(*reload));
    reload->slots = *slots;
    reload->config = *config;
    reload->buffer = buffer;
    reload->chunk_bytes = chunk_bytes;
    reload->log = log;
    reload->log_context = log_context;
    reload->active = boot->active;
    reload->assets = ERB_PACKAGE_SLOT_NONE;
    if (config->assets && config->assets_bytes && assets_outside_slots(reload))
    {
        reload->keeps_assets = true;
        reload->assets_crc = er_crc32((const uint8_t*)config->assets, config->assets_bytes);
        reload->assets_crc_known = true;
    }
    else
    {
        /* Never a pack in a slot this receiver may write over: it offers the running package's own instead. */
        reload->config.assets = NULL;
        reload->config.assets_bytes = 0u;
        reload->assets = boot->assets != ERB_PACKAGE_SLOT_NONE ? boot->assets : boot->active;
    }
    choose_staging(reload);
    if (reload->active == ERB_PACKAGE_SLOT_NONE && reload->assets == ERB_PACKAGE_SLOT_NONE)
    {
        reload->staging = boot->staging;
    }
    er_hotreload_init(&reload->parser, (uint8_t*)buffer, ERB_PACKAGE_RELOAD_BUFFER_BYTES(chunk_bytes));
}

bool erb_package_reload_feed(ErbPackageReload* reload, const uint8_t* data, size_t length)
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
        if (status != ER_HOTRELOAD_FRAME_READY)
        {
            say(reload, "dropped frame: %s", er_hotreload_status_name(status));
            continue;
        }
        switch (reload->parser.message_type)
        {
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
                say(reload, "hot reload: this firmware runs Flow B packages: use dev --device --aot");
                break;
        }
    }
    return started;
}

bool erb_package_reload_receiving(const ErbPackageReload* reload)
{
    return reload->receiving;
}

void erb_package_reload_tap(ErbPackageReload* reload)
{
    if (reload->error_screen_shown && erb_running())
    {
        er_error_screen_hide();
    }
    reload->error_screen_shown = false;
}
