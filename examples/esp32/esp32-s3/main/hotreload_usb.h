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

#ifndef HOTRELOAD_USB_H
#define HOTRELOAD_USB_H

/*
 * hotreload_usb — the ESP32-S3 shim for on-device hot reload: it reads the native USB port and feeds the portable
 * receiver (er_slot_reload.h), from the frame loop.
 *
 * Transport: the chip's native USB-Serial-JTAG (GPIO19/20), on this board's "USB" port. The console is
 * bound to it (CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG, sdkconfig.defaults), which keeps the port enumerated
 * after boot and installs the usb_serial_jtag driver this shim reads from — so the one port carries
 * device logs OUT and `embedded-react dev --device <port>` uploads IN, at full-speed USB rates with USB
 * flow control. The frame magic + CRC let the parser ignore log echoes (see er_hotreload.h). Flashing
 * stays on the separate CH343/UART0 port. (Routing GPIO19/20 to USB instead of CAN — driving the CH422G
 * USB_SEL line low, required for the port to enumerate at all — is handled in board.c.)
 *
 * A save that changes only code arrives in a PSRAM buffer while the app keeps running. A whole app goes into the
 * package slot that isn't running, with the backlight off while flash is written: the RGB panel can't keep scanning
 * through a write.
 */

#include "er_slot_reload.h"

#include <stdbool.h>
#include <stddef.h>

/**
 * @brief Starts the receiver: allocates the PSRAM buffer and attaches the USB-Serial-JTAG driver. Call once after
 *        er_slot_boot(). Returns false, leaving hot reload off, when that fails; the installed app still runs.
 *
 * @param[in] slots      The board's slots, as er_slot_boot() had them.
 * @param[in] boot       From er_slot_boot().
 * @param[in] max_bytes  The largest code-only save it takes in RAM; one buffer this size is allocated in PSRAM. A
 * larger one goes to a slot.
 *
 * @return true if the receiver is running.
 */
bool er_hotreload_usb_start(const ErbPackageSlots* slots, const ErSlotBoot* boot, size_t max_bytes);

/**
 * @brief Frame-loop hook: hands the receiver what the USB port has, and waits out a package part way in.
 *
 * Call once per frame from the task that owns er_runtime.
 */
void er_hotreload_usb_pump(void);

#endif
