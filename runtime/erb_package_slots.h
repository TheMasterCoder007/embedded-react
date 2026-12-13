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

#ifndef ERB_PACKAGE_SLOTS_H
#define ERB_PACKAGE_SLOTS_H

/*
 * erb_package_slots — the two flash slots a board keeps packages in (website/docs/internals/flow-b-packages.md).
 *
 * A slot holds a header in an erase sector of its own, then a package:
 *   magic "ERBS" | sequence u32 | package_bytes u32 | crc32 u32 (over the first 12 bytes) | 0xFF padding
 * The header is written after the package, so a valid header means the whole package was written. The valid slot with
 * the newest sequence is the active one, and the other is staging, where the next package goes. A package sent without
 * its asset pack runs on the pack in the other slot, which then stays: the next package goes where it is. A package
 * that fails to
 * load is given up on and the other slot runs, so the last good package stays until a new one passes verification.
 * Why it was given up on is kept in the header sector's second page, so every boot can say so until a package is
 * written over it:
 *   magic "ERBR" | text_bytes u32 (with its NUL) | crc32 u32 (over the text) | text
 *
 * The writers are packages/embedded-react/flash.mts and, on the board, erb_package_reload.h (er_slot_reload.h in
 * Flow A, whose packages are containers the QuickJS runtime loads). The board maps the slots and gives the functions
 * that change them. The format's own functions are in erb_package_slot_io.c, which needs no runtime.
 */

#include "erb_runtime.h"

#include <stdbool.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define ERB_PACKAGE_SLOT_COUNT 2u

/** @brief Bytes before a slot's package: one erase sector, so the header can be written, or cleared, on its own. */
#define ERB_PACKAGE_SLOT_HEADER_BYTES 4096u

/** @brief Flash's erase and program sizes, which the two writers keep to. */
#define ERB_PACKAGE_SLOT_SECTOR_BYTES 4096u
#define ERB_PACKAGE_SLOT_PAGE_BYTES 256u

/** @brief The larger erase flash has. A slot that starts on one gets it for a package's room. */
#define ERB_PACKAGE_SLOT_BLOCK_BYTES 65536u

#define ERB_PACKAGE_SLOT_MAGIC 0x53425245u

/** @brief Why a slot's package was given up on: the header sector's second page. */
#define ERB_PACKAGE_SLOT_REJECTION_AT ERB_PACKAGE_SLOT_PAGE_BYTES
#define ERB_PACKAGE_SLOT_REJECTION_MAGIC 0x52425245u

/** @brief The longest reason a slot keeps, with its NUL. */
#define ERB_PACKAGE_SLOT_REJECTION_TEXT_BYTES (ERB_PACKAGE_SLOT_PAGE_BYTES - 12u)

/** @brief No slot. */
#define ERB_PACKAGE_SLOT_NONE (-1)

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief One slot, memory-mapped. */
typedef struct
{
    const void* base; /**< The slot's first byte, 4-byte aligned. */
    uint32_t bytes;   /**< The slot's size, header included. */
} ErbPackageSlot;

/** @brief The board's slots. */
typedef struct
{
    ErbPackageSlot slots[ERB_PACKAGE_SLOT_COUNT];
    void (*invalidate)(unsigned slot, void* context); /**< Clears a slot's header in flash. */
    /** Erases whole sectors of a slot. Only hot reload needs it. */
    bool (*erase)(unsigned slot, uint32_t offset, uint32_t bytes, void* context);
    /** Programs whole pages of a slot, from RAM. Hot reload needs it, and boot keeps a rejected package's reason
        with it. */
    bool (*program)(unsigned slot, uint32_t offset, const void* data, uint32_t bytes, void* context);
    void* context; /**< Passed to the functions above. */
} ErbPackageSlots;

/** @brief What erb_package_slots_boot() did. */
typedef struct
{
    int active;        /**< The slot running, or ERB_PACKAGE_SLOT_NONE. */
    int assets;        /**< The slot whose asset pack it reads, when it was sent without its own; else
                            ERB_PACKAGE_SLOT_NONE. */
    int staging;       /**< The slot the next package goes into: never the one holding the running app's pack. */
    int rejected;      /**< The newest slot, when it failed to load; else ERB_PACKAGE_SLOT_NONE. */
    ErbError error;    /**< Why it failed, or ERB_ERROR_NO_PACKAGE. Status ERB_OK when neither happened. */
    bool clear_failed; /**< The rejected slot's header still reads as valid, so the next package could replace the
                            last good one. */
    /** Why the staging slot's package didn't load at an earlier boot, read in place from flash; else NULL. */
    const char* rejected_before;
} ErbPackageSlotBoot;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Reads a slot's header. It says nothing of the package, which erb_load() checks whole.
 *
 * @param[in]  slot           The slot.
 * @param[out] package        Receives the package's first byte; may be NULL.
 * @param[out] package_bytes  Receives its length; may be NULL.
 * @param[out] sequence       Receives its sequence; may be NULL.
 *
 * @return true when the slot has a valid header.
 */
bool erb_package_slot_read(const ErbPackageSlot* slot,
                           const uint8_t** package,
                           uint32_t* package_bytes,
                           uint32_t* sequence);

/** @brief The flow a slot's package was built for. */
typedef enum
{
    ERB_PACKAGE_FLOW_NONE, /**< Not a container whose header reads. */
    ERB_PACKAGE_FLOW_A,    /**< A Flow A container, tagged with the QuickJS release it targets. */
    ERB_PACKAGE_FLOW_B,    /**< A Flow B package, tagged ERB_TAG. */
} ErbPackageFlow;

/**
 * @brief Reads which flow a package was built for, from its container's tag. A board that runs either flow from the
 *        same slots leaves the other flow's package alone.
 *
 * @param[in] package        The package.
 * @param[in] package_bytes  Its length.
 *
 * @return The flow, or ERB_PACKAGE_FLOW_NONE.
 */
ErbPackageFlow erb_package_flow(const uint8_t* package, uint32_t package_bytes);

/**
 * @brief Reads why a slot's package was given up on at boot, kept until a package is written over it.
 *
 * @param[in] slot  The slot.
 *
 * @return The reason, in place in flash, or NULL when the slot keeps none.
 */
const char* erb_package_slot_rejection(const ErbPackageSlot* slot);

/**
 * @brief Programs a slot's header, once its package is whole. Its header sector must be erased.
 *
 * @param[in] slots          The board's slots.
 * @param[in] slot           The slot.
 * @param[in] package_bytes  The package's length.
 * @param[in] sequence       Its sequence.
 *
 * @return true when the header reads back as valid.
 */
bool erb_package_slot_commit(const ErbPackageSlots* slots, unsigned slot, uint32_t package_bytes, uint32_t sequence);

/**
 * @brief Keeps why a slot's package was given up on, in its header sector's second page, when that is erased.
 *
 * @param[in] slots   The board's slots, with program set.
 * @param[in] slot    The slot.
 * @param[in] reason  Why.
 */
void erb_package_slot_keep_rejection(const ErbPackageSlots* slots, unsigned slot, const char* reason);

/**
 * @brief Erases a slot's header and the room a package takes, a block at a time so flash can use its larger, faster
 *        erase. The slot then can't read as whole until a header is committed.
 *
 * @param[in] slots          The board's slots, with erase set.
 * @param[in] slot           The slot.
 * @param[in] package_bytes  The package's length.
 *
 * @return false when an erase failed.
 */
bool erb_package_slot_erase(const ErbPackageSlots* slots, unsigned slot, uint32_t package_bytes);

/**
 * @brief Loads the newest package that passes, at boot, and gives up on a newer one that didn't.
 *
 * A package sent without its asset pack, when the firmware keeps none, loads against the pack in the other slot, and
 * erb_load() checks it is the one the package was built against.
 *
 * When the newest package fails and the other runs, the failed slot's header is cleared, so the last good
 * package is the newest again and the next one is written over the failed one. If the header still reads as
 * valid afterwards, boot says so in clear_failed. With slots->program, the reason is kept in the failed slot, and
 * each later boot gives it in rejected_before until a package is written there. When neither loads, both are kept,
 * and each boot shows the same reason.
 *
 * @param[in]  slots   The board's slots.
 * @param[in]  config  As for erb_load().
 * @param[out] boot    Receives what happened.
 *
 * @return true when an app is running.
 */
bool erb_package_slots_boot(const ErbPackageSlots* slots, const ErbConfig* config, ErbPackageSlotBoot* boot);

/**
 * @brief Puts up the error screen for a boot with an error, saying what to do next. Over a running app it
 *        stays until er_error_screen_hide().
 *
 * @param[in] boot  From erb_package_slots_boot().
 */
void erb_package_slots_show_error(const ErbPackageSlotBoot* boot);

#endif
