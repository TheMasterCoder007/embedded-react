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

#include "hotreload_usb.h"

#include "board.h"
#include "er_runtime.h"
#include "er_scene.h"

#include "driver/usb_serial_jtag.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"

#include <stdint.h>

static const char* TAG = "er-hotreload";

/* Transport: the chip's native USB-Serial-JTAG controller (GPIO19/20), which on this board is the second
 * USB-C port. The console is bound to it (CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG, see sdkconfig.defaults),
 * which keeps the native USB enumerated after boot AND installs the usb_serial_jtag driver — so the SAME
 * port carries logs OUT and hot-reload uploads IN, with USB flow control (the device NAKs when its RX buffer
 * is full, so the host never overruns it). */
#define USB_RX_RING_BYTES (16 * 1024)
#define USB_TX_RING_BYTES (4 * 1024)
#define READ_BYTES 512

/** @brief A package's chunk: a multiple of a flash page. */
#define CHUNK_BYTES (16 * 1024)

/** @brief Bytes one frame reads while no package is coming in, so a code-only save doesn't hold up the app. */
#define READ_PER_FRAME_BYTES (64 * 1024)

/* How long one read waits for the next bytes of a package, and how long a silent host is waited for before the frame
 * loop runs again. */
#define READ_WAIT_MS 10U
#define QUIET_MS 250U

/* The RGB panel can't keep scanning through a flash write and glitches, so the backlight stays off from the first write
 * until this long after the last, by when the app has drawn. */
#define DARK_AFTER_WRITE_MS 250U

#define BYTES_PER_KB 1024
#define US_PER_MS 1000

/*----------------------------------------------------------------------------------------------------------------------
 - State
 ---------------------------------------------------------------------------------------------------------------------*/

static ErSlotReload s_reload;
static ErbPackageSlots s_flash_slots;
static uint8_t* s_buffer = NULL;
static bool s_started = false;
static bool s_panel_dark = false;
static uint32_t s_last_write_ms = 0;

static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

static void host_log(const char* line, void* context)
{
    (void)context;
    ESP_LOGI(TAG, "%s", line);
}

/** @brief Turns the backlight off ahead of a flash write. */
static void panel_go_dark(void)
{
    if (!s_panel_dark)
    {
        board_display_set_backlight(false);
        s_panel_dark = true;
    }
}

static bool dark_erase(unsigned slot, uint32_t offset, uint32_t bytes, void* context)
{
    panel_go_dark();
    const bool erased = s_flash_slots.erase(slot, offset, bytes, context);
    s_last_write_ms = now_ms();
    return erased;
}

static bool dark_program(unsigned slot, uint32_t offset, const void* data, uint32_t bytes, void* context)
{
    panel_go_dark();
    const bool programmed = s_flash_slots.program(slot, offset, data, bytes, context);
    s_last_write_ms = now_ms();
    return programmed;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool er_hotreload_usb_start(const ErbPackageSlots* slots, const ErSlotBoot* boot, size_t max_bytes)
{
    s_buffer = (uint8_t*)heap_caps_malloc(max_bytes, MALLOC_CAP_SPIRAM);
    if (!s_buffer)
    {
        ESP_LOGE(TAG, "PSRAM alloc failed (%u bytes) — hot reload disabled", (unsigned)max_bytes);
        return false;
    }
    s_flash_slots = *slots;
    ErbPackageSlots reload_slots = *slots;
    reload_slots.erase = dark_erase;
    reload_slots.program = dark_program;
    if (!er_slot_reload_init(&s_reload, &reload_slots, boot, s_buffer, max_bytes, CHUNK_BYTES, host_log, NULL))
    {
        ESP_LOGE(TAG, "the buffer can't hold a chunk — hot reload disabled");
        heap_caps_free(s_buffer);
        s_buffer = NULL;
        return false;
    }

    /* With the console bound to USJ, ESP-IDF may have installed the driver already, which is just as good. */
    usb_serial_jtag_driver_config_t usb_config = {
        .rx_buffer_size = USB_RX_RING_BYTES,
        .tx_buffer_size = USB_TX_RING_BYTES,
    };
    const esp_err_t error = usb_serial_jtag_driver_install(&usb_config);
    if (error != ESP_OK && error != ESP_ERR_INVALID_STATE)
    {
        ESP_LOGE(TAG, "usb_serial_jtag install failed: %s — hot reload disabled", esp_err_to_name(error));
        heap_caps_free(s_buffer);
        s_buffer = NULL;
        return false;
    }

    s_started = true;
    ESP_LOGI(TAG,
             "on-device hot reload ready (native USB-Serial-JTAG, %u KB PSRAM buffer; %u KB PSRAM free)",
             (unsigned)(max_bytes / BYTES_PER_KB),
             (unsigned)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / BYTES_PER_KB));
    return true;
}

void er_hotreload_usb_pump(void)
{
    if (!s_started)
    {
        return;
    }
    uint8_t bytes[READ_BYTES];
    uint32_t last_read_ms = now_ms();
    size_t read_this_frame = 0;
    bool started = false;
    for (;;)
    {
        const bool receiving = er_slot_reload_receiving(&s_reload);
        if (!receiving && read_this_frame >= READ_PER_FRAME_BYTES)
        {
            break;
        }
        const int count = usb_serial_jtag_read_bytes(bytes, sizeof(bytes), receiving ? pdMS_TO_TICKS(READ_WAIT_MS) : 0);
        if (count > 0)
        {
            started = er_slot_reload_feed(&s_reload, bytes, (size_t)count) || started;
            read_this_frame += (size_t)count;
            last_read_ms = now_ms();
        }
        else if (!receiving || now_ms() - last_read_ms >= QUIET_MS)
        {
            break;
        }
    }
    if (started)
    {
        ESP_LOGI(TAG,
                 "after reload: %u KB PSRAM free; %d nodes",
                 (unsigned)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / BYTES_PER_KB),
                 er_node_in_use_count());
    }
    if (s_panel_dark && now_ms() - s_last_write_ms >= DARK_AFTER_WRITE_MS)
    {
        board_display_set_backlight(true);
        s_panel_dark = false;
    }
}
