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

#include "hot_reload.h"

#include "display.h"

#include "driver/usb_serial_jtag.h"
#include "esp_log.h"
#include "esp_timer.h"

#include "freertos/FreeRTOS.h"

#include "erb_package_reload.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// the native USB port carries the logs out and the reload in
#define RELOAD_CHUNK_BYTES 4096U
#define RELOAD_USB_RX_BYTES 8192U
#define RELOAD_USB_TX_BYTES 4096U
#define RELOAD_READ_BYTES 512

// how long one read waits for the next bytes of a package, and how long a silent host is waited for
#define RELOAD_READ_WAIT_MS 10U
#define RELOAD_QUIET_MS 250U

// The RGB panel can't keep scanning through a flash write and glitches, so the backlight stays off from the first
// write until this long after the last, by when the app has drawn.
#define RELOAD_DARK_AFTER_WRITE_MS 250U

#define US_PER_MS 1000

// logging
#define LOG_TAG "HOT_RELOAD"

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static ErbPackageReload s_reload;
static uint32_t s_reload_buffer[ERB_PACKAGE_RELOAD_BUFFER_BYTES(RELOAD_CHUNK_BYTES) / sizeof(uint32_t)];
static ErbPackageSlots s_flash_slots;
static bool s_panel_dark = false;
static uint32_t s_last_write_ms = 0;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Milliseconds since boot.
 */
static uint32_t now_ms()
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

/**
 * @brief Turn the backlight off ahead of a flash write.
 */
static void panel_go_dark()
{
    if (!s_panel_dark)
    {
        display_set_backlight(false);
        s_panel_dark = true;
    }
}

/**
 * @brief Erase part of a slot with the panel dark.
 *
 * @param slot - The slot to erase
 * @param offset - Where in the slot to start
 * @param bytes - How many bytes to erase
 * @param context - The slots' context
 * @return True if the erase succeeded, false otherwise
 */
static bool dark_erase(unsigned slot, uint32_t offset, uint32_t bytes, void* context)
{
    panel_go_dark();
    const bool erased = s_flash_slots.erase(slot, offset, bytes, context);
    s_last_write_ms = now_ms();
    return erased;
}

/**
 * @brief Program part of a slot with the panel dark.
 *
 * @param slot - The slot to program
 * @param offset - Where in the slot to start
 * @param data - The bytes to write
 * @param bytes - How many bytes to write
 * @param context - The slots' context
 * @return True if the write succeeded, false otherwise
 */
static bool dark_program(unsigned slot, uint32_t offset, const void* data, uint32_t bytes, void* context)
{
    panel_go_dark();
    const bool programmed = s_flash_slots.program(slot, offset, data, bytes, context);
    s_last_write_ms = now_ms();
    return programmed;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void hot_reload_start(const ErbPackageSlots* slots, const ErbConfig* config, const ErbPackageSlotBoot* boot)
{
    s_flash_slots = *slots;
    ErbPackageSlots reload_slots = *slots;
    reload_slots.erase = dark_erase;
    reload_slots.program = dark_program;
    erb_package_reload_init(
        &s_reload, &reload_slots, config, boot, s_reload_buffer, RELOAD_CHUNK_BYTES, config->log, nullptr);

    usb_serial_jtag_driver_config_t usb_config = {
        .rx_buffer_size = RELOAD_USB_RX_BYTES,
        .tx_buffer_size = RELOAD_USB_TX_BYTES,
    };

    // the console may have installed the driver already, which is just as good
    const esp_err_t error = usb_serial_jtag_driver_install(&usb_config);
    if (error != ESP_OK && error != ESP_ERR_INVALID_STATE)
    {
        ESP_LOGE(LOG_TAG, "hot reload disabled: %s", esp_err_to_name(error));
    }
}

void hot_reload_poll()
{
    // a package part way in is waited for here, with no frame between its chunks: the panel is dark, and the app
    // is about to be replaced
    uint8_t bytes[RELOAD_READ_BYTES];
    uint32_t last_read_ms = now_ms();
    while (true)
    {
        const bool receiving = erb_package_reload_receiving(&s_reload);
        const TickType_t wait_ticks = receiving ? pdMS_TO_TICKS(RELOAD_READ_WAIT_MS) : 0;
        const int count = usb_serial_jtag_read_bytes(bytes, sizeof(bytes), wait_ticks);
        if (count > 0)
        {
            erb_package_reload_feed(&s_reload, bytes, (size_t)count);
            last_read_ms = now_ms();
        }
        else if (!receiving || now_ms() - last_read_ms >= RELOAD_QUIET_MS)
        {
            break;
        }
    }

    if (s_panel_dark && now_ms() - s_last_write_ms >= RELOAD_DARK_AFTER_WRITE_MS)
    {
        display_set_backlight(true);
        s_panel_dark = false;
    }
}

void hot_reload_tap()
{
    erb_package_reload_tap(&s_reload);
}
