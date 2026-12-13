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
 * The slots' own format: headers, rejection notes and erasing. No runtime, so both flows build it.
 */

#include "erb_package_slots.h"

#include "er_container.h"
#include "erb_format.h"

#include <stddef.h>
#include <string.h>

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
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief The header bytes its CRC covers. */
#define HEADER_CHECKED_BYTES offsetof(SlotHeader, crc)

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

ErbPackageFlow erb_package_flow(const uint8_t* package, uint32_t package_bytes)
{
    ErContainer container;
    if (er_container_scan(package, package_bytes, &container) != ER_CONTAINER_OK)
    {
        return ERB_PACKAGE_FLOW_NONE;
    }
    const bool flow_b =
        container.tag_length == sizeof(ERB_TAG) - 1u && memcmp(container.tag, ERB_TAG, sizeof(ERB_TAG) - 1u) == 0;
    return flow_b ? ERB_PACKAGE_FLOW_B : ERB_PACKAGE_FLOW_A;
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

void erb_package_slot_keep_rejection(const ErbPackageSlots* slots, unsigned slot, const char* reason)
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

bool erb_package_slot_erase(const ErbPackageSlots* slots, unsigned slot, uint32_t package_bytes)
{
    const uint32_t used = ERB_PACKAGE_SLOT_HEADER_BYTES + package_bytes;
    const uint32_t over = used % ERB_PACKAGE_SLOT_SECTOR_BYTES;
    const uint32_t end = over ? used + ERB_PACKAGE_SLOT_SECTOR_BYTES - over : used;
    for (uint32_t offset = 0u; offset < end; offset += ERB_PACKAGE_SLOT_BLOCK_BYTES)
    {
        const uint32_t left = end - offset;
        const uint32_t bytes = left < ERB_PACKAGE_SLOT_BLOCK_BYTES ? left : ERB_PACKAGE_SLOT_BLOCK_BYTES;
        if (!slots->erase(slot, offset, bytes, slots->context))
        {
            return false;
        }
    }
    return true;
}
