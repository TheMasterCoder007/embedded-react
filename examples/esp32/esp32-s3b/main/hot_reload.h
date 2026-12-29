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

#include "erb_package_slots.h"
#include "erb_runtime.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// Hot reload over the native USB port, for development: `idf.py -DER_BOARD_HOTRELOAD=1 build flash`, then
// `npx embedded-react dev --device --aot`. Without the flag these calls compile to nothing.
#if ER_BOARD_HOTRELOAD

/**
 * @brief Ready the receiver and the USB port it reads, after the package has booted.
 *
 * @param slots - The board's package slots
 * @param config - What a reloaded package loads with
 * @param boot - What the boot found
 */
void hot_reload_start(const ErbPackageSlots* slots, const ErbConfig* config, const ErbPackageSlotBoot* boot);

/**
 * @brief Hand the receiver everything the USB port has. It writes flash and may replace the app, so call it
 *        between frames.
 */
void hot_reload_poll();

/**
 * @brief Tell the receiver the panel was tapped, which clears a rejected package's error screen.
 */
void hot_reload_tap();

#else

static inline void hot_reload_start(const ErbPackageSlots* slots, const ErbConfig* config,
                                    const ErbPackageSlotBoot* boot)
{
    (void)slots;
    (void)config;
    (void)boot;
}

static inline void hot_reload_poll()
{
}

static inline void hot_reload_tap()
{
}

#endif

#endif // ESP32_S3_HOT_RELOAD_H
