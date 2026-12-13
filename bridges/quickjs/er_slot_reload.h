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

#ifndef ER_SLOT_RELOAD_H
#define ER_SLOT_RELOAD_H

/*
 * er_slot_reload — Flow A's side of the package slots (erb_package_slots.h): boot from the newest container that loads,
 * and hot reload over ERHR frames (er_hotreload.h) with `embedded-react dev --device`.
 *
 * One slot holds a whole boot container (vendor, app and assets), and the app reads its assets in place from it. The
 * other may hold newer code for it: a container with the app's bytecode alone, naming that slot's asset pack. A save
 * comes one of two ways:
 *   - LOAD_CONTAINER  the app's bytecode alone, naming the asset pack the board holds. It is received into RAM and
 *                     loaded against the resident vendor, keeping the context. Once it loads, it is written to the
 *                     slot without the assets, so a reset runs it too.
 *   - PACKAGE_BEGIN   a whole container, when the save changed the assets, the board holds no framework yet, or the
 *     PACKAGE_CHUNK   bytecode is too large for RAM. It goes into the slot without the assets, a chunk at a time, and
 *                     loads from there; the other slot then becomes the next one written.
 *
 * At boot, newer code runs on top of the whole app it names. If it doesn't load, the whole app runs alone.
 *
 * Each frame gets one line back through the log callback, as Flow B's receiver gives (erb_package_reload.h):
 *   "erb reload: ready <chunk_bytes>"                       send chunks of this size
 *   "erb reload: got <bytes>"                               send from this offset
 *   "dropped frame: payload exceeds buffer (<n> bytes, buffer <m>)"
 *   "dropped frame: <reason>"                               send that frame again
 *   "hot reload: ok (...)"                                  the new app is running
 *   "hot reload: <reason> (...)"                            it isn't
 *
 * A package that passes its checks replaces the running app, so its slot gets a header even when the app then fails,
 * and boot falls back from it to the other. Code saves are then refused, so the host sends the whole app, which goes
 * into the failed one's slot and leaves the last app that loaded. One refused before that leaves the running app as
 * it was.
 */

#include "er_container.h"
#include "er_hotreload.h"
#include "erb_package_slots.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief The bytes in front of a chunk: its offset. */
#define ER_SLOT_RELOAD_CHUNK_HEADER_BYTES 4u

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief What er_slot_boot() did. */
typedef struct
{
    int active;                  /**< The slot of the whole app running, or ERB_PACKAGE_SLOT_NONE. */
    int code;                    /**< The slot of the newer code running on it, or ERB_PACKAGE_SLOT_NONE. */
    int staging;                 /**< The slot the next save goes into. */
    uint32_t sequence;           /**< The newest valid slot's sequence; 0 when neither is valid. */
    int rejected;                /**< The newest slot, when it failed to load; else ERB_PACKAGE_SLOT_NONE. */
    ErContainerStatus status;    /**< Why it failed; ER_CONTAINER_OK when nothing did. */
    bool clear_failed;           /**< The rejected slot's header still reads as valid. */
    const char* rejected_before; /**< Why the staging slot's container didn't load at an earlier boot; else NULL. */
} ErSlotBoot;

/** @brief A receiver. Treat the fields as private. */
typedef struct
{
    ErbPackageSlots slots;
    ErHotReload parser;
    void (*log)(const char* line, void* context);
    void* log_context;
    uint8_t* buffer;
    size_t capacity;
    uint32_t chunk_bytes;
    int active;             /**< The slot the running app's assets come from, or ERB_PACKAGE_SLOT_NONE. */
    int code;               /**< The slot holding the running code, when it isn't the active one. */
    int staging;            /**< The slot the next save goes into: never the active one. */
    uint32_t sequence;      /**< The newest sequence written. */
    uint32_t package_bytes; /**< The package coming in. */
    uint32_t received;      /**< Its bytes so far. */
    bool receiving;         /**< A package is coming in. */
    bool failed;            /**< The whole app in the active slot threw as it started. */
    bool stopped;           /**< That app was stopped for a package going into its slot. */
} ErSlotReload;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Loads the newest container that loads, at boot, reading its assets in place, and gives up on a newer one that
 *        didn't, as erb_package_slots_boot() does for Flow B. Call it after er_runtime_init().
 *
 * @param[in]  slots  The board's slots.
 * @param[out] boot   Receives what happened.
 *
 * @return true when an app is running.
 */
bool er_slot_boot(const ErbPackageSlots* slots, ErSlotBoot* boot);

/**
 * @brief Puts up the error screen for a boot that had an error, saying what to do next.
 *
 * @param[in] boot  From er_slot_boot().
 */
void er_slot_boot_show_error(const ErSlotBoot* boot);

/**
 * @brief Readies a receiver, after er_slot_boot().
 *
 * @param[out] reload       The receiver.
 * @param[in]  slots        The board's slots, with erase and program set; copied.
 * @param[in]  boot         From er_slot_boot().
 * @param[in]  buffer       RAM for one frame: the largest bytecode-only save it takes, and at least
 *                          @p chunk_bytes + ER_SLOT_RELOAD_CHUNK_HEADER_BYTES; kept.
 * @param[in]  capacity     Its size.
 * @param[in]  chunk_bytes  The chunk size for packages, a multiple of ERB_PACKAGE_SLOT_PAGE_BYTES.
 * @param[in]  log          Prints one line to the host.
 * @param[in]  log_context  Passed to @p log.
 *
 * @return false when @p buffer can't hold a chunk.
 */
bool er_slot_reload_init(ErSlotReload* reload,
                         const ErbPackageSlots* slots,
                         const ErSlotBoot* boot,
                         uint8_t* buffer,
                         size_t capacity,
                         uint32_t chunk_bytes,
                         void (*log)(const char* line, void* context),
                         void* log_context);

/**
 * @brief Takes bytes from the host, from the task that owns the runtime: it writes flash, and may replace the app.
 *
 * @param[in] reload  The receiver.
 * @param[in] data    The bytes.
 * @param[in] length  How many.
 *
 * @return true when a new app started.
 */
bool er_slot_reload_feed(ErSlotReload* reload, const uint8_t* data, size_t length);

/**
 * @brief Whether a package is part way in. A board can wait for the rest without a frame in between, since the app
 *        is about to be replaced.
 *
 * @param[in] reload  The receiver.
 *
 * @return true from a package's start until its last chunk, or until it fails.
 */
bool er_slot_reload_receiving(const ErSlotReload* reload);

#endif
