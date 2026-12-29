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

#include "driver/usb_serial_jtag.h"
#include "esp_log.h"

#include "erb_package_reload.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// the USB port carries the logs out and the reload in
#define RELOAD_CHUNK_BYTES 4096U
#define RELOAD_USB_RX_BYTES 8192U
#define RELOAD_USB_TX_BYTES 4096U
#define RELOAD_READ_BYTES 512

// logging
#define LOG_TAG "HOT_RELOAD"

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static ErbPackageReload s_reload;
static uint32_t s_reload_buffer[ERB_PACKAGE_RELOAD_BUFFER_BYTES(RELOAD_CHUNK_BYTES) / sizeof(uint32_t)];

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void hot_reload_start(const ErbPackageSlots* slots, const ErbConfig* config, const ErbPackageSlotBoot* boot)
{
    erb_package_reload_init(
        &s_reload, slots, config, boot, s_reload_buffer, RELOAD_CHUNK_BYTES, config->log, nullptr);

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
    uint8_t bytes[RELOAD_READ_BYTES];
    while (true)
    {
        const int count = usb_serial_jtag_read_bytes(bytes, sizeof(bytes), 0);
        if (count <= 0)
        {
            break;
        }
        erb_package_reload_feed(&s_reload, bytes, (size_t)count);
    }
}

void hot_reload_tap()
{
    erb_package_reload_tap(&s_reload);
}
