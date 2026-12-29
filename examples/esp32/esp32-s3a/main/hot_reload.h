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

#ifndef ESP32_S3_HOT_RELOAD_H
#define ESP32_S3_HOT_RELOAD_H

#include "er_slot_reload.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// Hot reload over the native USB port, for development: `idf.py -DER_BOARD_HOTRELOAD=1 build flash`, then
// `npx embedded-react dev --device`. Without the flag these calls compile to nothing.
//
// A save that changes only code arrives in a PSRAM buffer while the app keeps running. A whole app goes into the
// package slot that isn't running, with the backlight off while flash is written.
#if ER_BOARD_HOTRELOAD

/**
 * @brief Ready the receiver and the USB port it reads, after the app has booted. When it fails the installed app
 *        still runs.
 *
 * @param slots - The board's package slots
 * @param boot - What the boot found
 * @return True if the receiver is running, false otherwise
 */
bool hot_reload_start(const ErbPackageSlots* slots, const ErSlotBoot* boot);

/**
 * @brief Hand the receiver what the USB port has. It writes flash and may replace the app, so call it between
 *        frames, on the task that owns the runtime.
 */
void hot_reload_poll();

#else

static inline bool hot_reload_start(const ErbPackageSlots* slots, const ErSlotBoot* boot)
{
    (void)slots;
    (void)boot;
    return true;
}

static inline void hot_reload_poll()
{
}

#endif

#endif // ESP32_S3_HOT_RELOAD_H
