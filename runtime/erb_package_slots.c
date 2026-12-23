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
#include "erb_format.h"

#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define HINT_NO_PACKAGE "Install one with: embedded-react flash"
#define HINT_LAST_GOOD "Running the last good package."
#define HINT_CLEAR_FAILED "Running the last good package, but couldn't clear this one: the next flash may replace it."

/*----------------------------------------------------------------------------------------------------------------------
 - Helpers
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Whether a package was sent without its asset pack, naming the one it needs instead. */
static bool needs_assets(const uint8_t* package, uint32_t package_bytes)
{
    ErContainer container;
    if (er_container_read(package, package_bytes, &container) != ER_CONTAINER_OK)
    {
        return false;
    }
    for (uint32_t index = 0; index < container.section_count; index++)
    {
        if (container.sections[index].type == ERB_SECTION_ASSETS_REFERENCE)
        {
            return true;
        }
    }
    return false;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

bool erb_package_slots_boot(const ErbPackageSlots* slots, const ErbConfig* config, ErbPackageSlotBoot* boot)
{
    memset(boot, 0, sizeof(*boot));
    boot->active = ERB_PACKAGE_SLOT_NONE;
    boot->assets = ERB_PACKAGE_SLOT_NONE;
    boot->rejected = ERB_PACKAGE_SLOT_NONE;

    const uint8_t* packages[ERB_PACKAGE_SLOT_COUNT] = {NULL, NULL};
    uint32_t lengths[ERB_PACKAGE_SLOT_COUNT] = {0u, 0u};
    uint32_t sequences[ERB_PACKAGE_SLOT_COUNT] = {0u, 0u};
    bool valid[ERB_PACKAGE_SLOT_COUNT];
    bool other_flow[ERB_PACKAGE_SLOT_COUNT];
    for (unsigned slot = 0; slot < ERB_PACKAGE_SLOT_COUNT; slot++)
    {
        valid[slot] = erb_package_slot_read(&slots->slots[slot], &packages[slot], &lengths[slot], &sequences[slot]);
        /* A Flow A container is left as it is, for when the board runs Flow A again. */
        other_flow[slot] = valid[slot] && erb_package_flow(packages[slot], lengths[slot]) == ERB_PACKAGE_FLOW_A;
        valid[slot] = valid[slot] && !other_flow[slot];
    }

    /* A signed difference, so the order survives the sequence wrapping. */
    const bool second_is_newer = valid[1] && (!valid[0] || (int32_t)(sequences[1] - sequences[0]) > 0);
    const int newest = second_is_newer ? 1 : 0;
    const int older = second_is_newer ? 0 : 1;
    boot->staging = valid[newest] ? older : other_flow[0] ? 1 : 0;

    if (!valid[newest])
    {
        erb_load(NULL, 0u, config, &boot->error); /* no package: remembers the panel, for the error screen */
        return false;
    }
    /* Sent without its pack: it reads the one in the other slot, which the next package mustn't erase. */
    ErbConfig with_pack = *config;
    const bool other_pack =
        !config->assets && valid[older] && needs_assets(packages[newest], lengths[newest])
        && erb_package_assets(packages[older], lengths[older], config, &with_pack.assets, &with_pack.assets_bytes);
    if (erb_load(packages[newest], lengths[newest], other_pack ? &with_pack : config, &boot->error))
    {
        boot->active = newest;
        if (other_pack)
        {
            boot->assets = older;
            boot->staging = newest;
            return true;
        }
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
        erb_package_slot_keep_rejection(slots, (unsigned)newest, reason);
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
