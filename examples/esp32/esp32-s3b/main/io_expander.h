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

#ifndef ESP32_S3_IO_EXPANDER_H
#define ESP32_S3_IO_EXPANDER_H

#include <stdint.h>

#include "driver/i2c_master.h"
#include "esp_err.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// the CH422G's outputs on this board
#define IO_EXPANDER_TOUCH_RESET (1U << 1)
#define IO_EXPANDER_BACKLIGHT (1U << 2)
#define IO_EXPANDER_LCD_RESET (1U << 3) // active low
#define IO_EXPANDER_USB_SELECT (1U << 5) // low routes GPIO19/20 to the native USB port, high to CAN

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Create the I2C bus the CH422G and the touch controller share, and set the CH422G's pins as outputs.
 *
 * @return ESP_OK if initialization was successful, the I2C error code otherwise
 */
esp_err_t io_expander_init();

/**
 * @brief Drive one or more of the CH422G's outputs.
 *
 * @param mask - The IO_EXPANDER_ outputs to change
 * @param high - True to drive them high, false to drive them low
 * @return ESP_OK if the outputs were written, the I2C error code otherwise
 */
esp_err_t io_expander_set(uint8_t mask, bool high);

/**
 * @brief Get the shared I2C bus.
 *
 * @return The bus handle, or nullptr before io_expander_init()
 */
i2c_master_bus_handle_t io_expander_i2c_bus();

#endif // ESP32_S3_IO_EXPANDER_H
