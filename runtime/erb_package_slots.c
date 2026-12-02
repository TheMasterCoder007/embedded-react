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

#include "erb_package_slots.h"

#include "er_container.h"

#include <stddef.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define HINT_NO_PACKAGE "Install one with: embedded-react flash"
#define HINT_LAST_GOOD "Running the last good package."
#define HINT_CLEAR_FAILED "Running the last good package, but couldn't clear this one: the next flash may replace it."

/** @brief The header bytes its CRC covers. */
#define HEADER_CHECKED_BYTES offsetof(SlotHeader, crc)

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief A slot's header, little-endian like the rest of the format. */
typedef struct
{
    uint32_t magic;
    uint32_t sequence;
    uint32_t package_bytes;
    uint32_t crc;
} SlotHeader;

/** @brief What comes before a rejected package's reason. */
typedef struct
{
    uint32_t magic;
    uint32_t text_bytes;
    uint32_t crc;
} RejectionHeader;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

bool erb_package_slot_read(const ErbPackageSlot* slot,
                           const uint8_t** package,
                           uint32_t* package_bytes,
                           uint32_t* sequence)
{
    if (!slot->base || ((uintptr_t)slot->base & 3u) != 0u || slot->bytes <= ERB_PACKAGE_SLOT_HEADER_BYTES)
    {
        return false;
    }
    SlotHeader header;
    memcpy(&header, slot->base, sizeof(header));
    if (header.magic != ERB_PACKAGE_SLOT_MAGIC || header.crc != er_crc32((const uint8_t*)&header, HEADER_CHECKED_BYTES)
        || header.package_bytes == 0u || header.package_bytes > slot->bytes - ERB_PACKAGE_SLOT_HEADER_BYTES)
    {
        return false;
    }
    if (package)
    {
        *package = (const uint8_t*)slot->base + ERB_PACKAGE_SLOT_HEADER_BYTES;
    }
    if (package_bytes)
    {
        *package_bytes = header.package_bytes;
    }
    if (sequence)
    {
        *sequence = header.sequence;
    }
    return true;
}

const char* erb_package_slot_rejection(const ErbPackageSlot* slot)
{
    if (!slot->base || ((uintptr_t)slot->base & 3u) != 0u || slot->bytes <= ERB_PACKAGE_SLOT_HEADER_BYTES)
    {
        return NULL;
    }
    const uint8_t* page = (const uint8_t*)slot->base + ERB_PACKAGE_SLOT_REJECTION_AT;
    RejectionHeader header;
    memcpy(&header, page, sizeof(header));
    const char* text = (const char*)(page + sizeof(header));
    if (header.magic != ERB_PACKAGE_SLOT_REJECTION_MAGIC || header.text_bytes == 0u
        || header.text_bytes > ERB_PACKAGE_SLOT_REJECTION_TEXT_BYTES || text[header.text_bytes - 1u] != '\0'
        || header.crc != er_crc32((const uint8_t*)text, header.text_bytes))
    {
        return NULL;
    }
    return text;
}

/**
 * @brief Keeps why a slot's package was given up on, in its header sector's second page, when that is erased.
 *
 * @param[in] slots   The board's slots.
 * @param[in] slot    The slot.
 * @param[in] reason  Why.
 */
static void keep_rejection(const ErbPackageSlots* slots, unsigned slot, const char* reason)
{
    /* Programming only clears bits, so a page an older writer left as anything but erased can't hold it. */
    const uint8_t* in_flash = (const uint8_t*)slots->slots[slot].base + ERB_PACKAGE_SLOT_REJECTION_AT;
    for (uint32_t index = 0; index < ERB_PACKAGE_SLOT_PAGE_BYTES; index++)
    {
        if (in_flash[index] != 0xFFu)
        {
            return;
        }
    }
    uint8_t page[ERB_PACKAGE_SLOT_PAGE_BYTES]; /* in RAM: flash can't be read while it is programmed */
    memset(page, 0xFF, sizeof(page));
    RejectionHeader header = {ERB_PACKAGE_SLOT_REJECTION_MAGIC, (uint32_t)strlen(reason) + 1u, 0u};
    char* text = (char*)(page + sizeof(header));
    memcpy(text, reason, header.text_bytes);
    header.crc = er_crc32((const uint8_t*)text, header.text_bytes);
    memcpy(page, &header, sizeof(header));
    slots->program(slot, ERB_PACKAGE_SLOT_REJECTION_AT, page, sizeof(page), slots->context);
}

bool erb_package_slot_commit(const ErbPackageSlots* slots, unsigned slot, uint32_t package_bytes, uint32_t sequence)
{
    SlotHeader header = {ERB_PACKAGE_SLOT_MAGIC, sequence, package_bytes, 0u};
    header.crc = er_crc32((const uint8_t*)&header, HEADER_CHECKED_BYTES);
    uint8_t page[ERB_PACKAGE_SLOT_PAGE_BYTES]; /* in RAM: flash can't be read while it is programmed */
    memset(page, 0xFF, sizeof(page));
    memcpy(page, &header, sizeof(header));
    if (!slots->program(slot, 0u, page, sizeof(page), slots->context))
    {
        return false;
    }
    uint32_t read_bytes = 0u;
    uint32_t read_sequence = 0u;
    return erb_package_slot_read(&slots->slots[slot], NULL, &read_bytes, &read_sequence) && read_bytes == package_bytes
           && read_sequence == sequence;
}

bool erb_package_slots_boot(const ErbPackageSlots* slots, const ErbConfig* config, ErbPackageSlotBoot* boot)
{
    memset(boot, 0, sizeof(*boot));
    boot->active = ERB_PACKAGE_SLOT_NONE;
    boot->rejected = ERB_PACKAGE_SLOT_NONE;

    const uint8_t* packages[ERB_PACKAGE_SLOT_COUNT] = {NULL, NULL};
    uint32_t lengths[ERB_PACKAGE_SLOT_COUNT] = {0u, 0u};
    uint32_t sequences[ERB_PACKAGE_SLOT_COUNT] = {0u, 0u};
    bool valid[ERB_PACKAGE_SLOT_COUNT];
    for (unsigned slot = 0; slot < ERB_PACKAGE_SLOT_COUNT; slot++)
    {
        valid[slot] = erb_package_slot_read(&slots->slots[slot], &packages[slot], &lengths[slot], &sequences[slot]);
    }

    /* A signed difference, so the order survives the sequence wrapping. */
    const bool second_is_newer = valid[1] && (!valid[0] || (int32_t)(sequences[1] - sequences[0]) > 0);
    const int newest = second_is_newer ? 1 : 0;
    const int older = second_is_newer ? 0 : 1;
    boot->staging = valid[newest] ? older : 0;

    if (!valid[newest])
    {
        erb_load(NULL, 0u, config, &boot->error); /* no package: remembers the panel, for the error screen */
        return false;
    }
    if (erb_load(packages[newest], lengths[newest], config, &boot->error))
    {
        boot->active = newest;
        /* Kept with a header that wouldn't clear too: any write of a new package erases it. */
        boot->rejected_before = erb_package_slot_rejection(&slots->slots[older]);
        return true;
    }

    boot->rejected = newest;
    if (!valid[older])
    {
        return false;
    }
    /* Before the other loads: the reason may name the failed package's source file. */
    char reason[ERB_PACKAGE_SLOT_REJECTION_TEXT_BYTES];
    erb_error_message(&boot->error, reason, sizeof(reason));
    ErbError older_error;
    if (!erb_load(packages[older], lengths[older], config, &older_error))
    {
        return false;
    }
    boot->active = older;
    boot->staging = newest;
    if (slots->invalidate)
    {
        slots->invalidate((unsigned)newest, slots->context);
    }
    /* Read it back, as the next boot and the host will. */
    boot->clear_failed = erb_package_slot_read(&slots->slots[newest], NULL, NULL, NULL);
    if (slots->program)
    {
        keep_rejection(slots, (unsigned)newest, reason);
    }
    return true;
}

void erb_package_slots_show_error(const ErbPackageSlotBoot* boot)
{
    if (boot->error.status == ERB_OK)
    {
        return;
    }
    const char* hint = NULL;
    if (boot->active != ERB_PACKAGE_SLOT_NONE)
    {
        hint = boot->clear_failed ? HINT_CLEAR_FAILED : HINT_LAST_GOOD;
    }
    else if (boot->error.status == ERB_ERROR_NO_PACKAGE)
    {
        hint = HINT_NO_PACKAGE;
    }
    erb_show_error_hint(&boot->error, hint);
}
