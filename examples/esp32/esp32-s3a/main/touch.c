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

#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_log.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "touch.h"

#include "io_expander.h"

/*----------------------------------------------------------------------------------------------------------------------
 - MACROS
 ---------------------------------------------------------------------------------------------------------------------*/

#define TOUCH_TRY(call, reason)                                                 \
    do                                                                          \
    {                                                                           \
        esp_err_t try_result = (call);                                          \
        if (try_result != ESP_OK)                                               \
        {                                                                       \
            s_touch_error = (reason);                                           \
            ESP_LOGE(LOG_TAG, "%s: %s", (reason), esp_err_to_name(try_result)); \
            return false;                                                       \
        }                                                                       \
    } while (0)

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// GT911
#define TOUCH_INT (GPIO_NUM_4)
#define GT911_ADDRESS 0x5D // the address it takes when INT is low as reset is released
#define GT911_SCL_HZ 400000
#define GT911_TIMEOUT_MS 100
#define GT911_REGISTER_PRODUCT_ID 0x8140
#define GT911_REGISTER_STATUS 0x814E
#define GT911_REGISTER_POINT 0x8150
#define GT911_STATUS_READY 0x80
#define GT911_STATUS_POINT_COUNT 0x0F
#define GT911_PRODUCT_ID_BYTES 4
#define GT911_POINT_BYTES 4 // x then y, 16 bits each, low byte first

// reset sequence
#define GT911_RESET_MS 10
#define GT911_ADDRESS_SETUP_MS 1
#define GT911_BOOT_MS 50

// logging
#define LOG_TAG "TOUCH"

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static i2c_master_dev_handle_t s_gt911 = nullptr;
static const char* s_touch_error = "";

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Read a block of GT911 registers.
 *
 * @param register_address - The first register to read
 * @param out_bytes - Receives the registers
 * @param count - How many bytes to read
 * @return ESP_OK if the registers were read, the I2C error code otherwise
 */
static esp_err_t read_registers(uint16_t register_address, uint8_t* out_bytes, size_t count)
{
    const uint8_t address[] = {(uint8_t)(register_address >> 8), (uint8_t)(register_address & 0xFFU)};
    return i2c_master_transmit_receive(s_gt911, address, sizeof(address), out_bytes, count, GT911_TIMEOUT_MS);
}

/**
 * @brief Write one GT911 register.
 *
 * @param register_address - The register to write
 * @param value - The byte to write
 * @return ESP_OK if the register was written, the I2C error code otherwise
 */
static esp_err_t write_register(uint16_t register_address, uint8_t value)
{
    const uint8_t bytes[] = {(uint8_t)(register_address >> 8), (uint8_t)(register_address & 0xFFU), value};
    return i2c_master_transmit(s_gt911, bytes, sizeof(bytes), GT911_TIMEOUT_MS);
}

/**
 * @brief Make the INT pin an output with no pulls and no interrupt.
 *
 * @return ESP_OK if the pin was configured, the GPIO error code otherwise
 */
static esp_err_t configure_int_output()
{
    const gpio_config_t config = {
        .pin_bit_mask = 1ULL << TOUCH_INT,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    return gpio_config(&config);
}

/**
 * @brief Reset the GT911 with INT held low, so it takes GT911_ADDRESS.
 *
 * @return ESP_OK if the sequence ran, the error code of the step that failed otherwise
 */
static esp_err_t reset_controller()
{
    esp_err_t result = configure_int_output();
    if (result != ESP_OK)
    {
        return result;
    }
    gpio_set_level(TOUCH_INT, 0);

    result = io_expander_set(IO_EXPANDER_TOUCH_RESET, false);
    if (result != ESP_OK)
    {
        return result;
    }
    vTaskDelay(pdMS_TO_TICKS(GT911_RESET_MS + GT911_ADDRESS_SETUP_MS));

    result = io_expander_set(IO_EXPANDER_TOUCH_RESET, true);
    if (result != ESP_OK)
    {
        return result;
    }
    vTaskDelay(pdMS_TO_TICKS(GT911_BOOT_MS));

    // hand INT back to the controller. A second gpio_config() on the pin would log a conflict.
    result = gpio_set_direction(TOUCH_INT, GPIO_MODE_INPUT);
    vTaskDelay(pdMS_TO_TICKS(GT911_BOOT_MS));
    return result;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool touch_init()
{
    const i2c_master_bus_handle_t i2c_bus = io_expander_i2c_bus();
    if (i2c_bus == nullptr)
    {
        s_touch_error = "Touch init before display init";
        ESP_LOGE(LOG_TAG, "%s", s_touch_error);
        return false;
    }

    TOUCH_TRY(reset_controller(), "GT911 reset failed");

    const i2c_device_config_t device_config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = GT911_ADDRESS,
        .scl_speed_hz = GT911_SCL_HZ,
    };
    TOUCH_TRY(i2c_master_bus_add_device(i2c_bus, &device_config, &s_gt911), "Failed to add the GT911 to the bus");

    uint8_t product_id[GT911_PRODUCT_ID_BYTES] = {0};
    TOUCH_TRY(read_registers(GT911_REGISTER_PRODUCT_ID, product_id, sizeof(product_id)), "GT911 not found at 0x5D");
    ESP_LOGI(LOG_TAG, "GT911 found: '%c%c%c%c'", product_id[0], product_id[1], product_id[2], product_id[3]);

    return true;
}

bool touch_read(int* out_x, int* out_y, bool* out_pressed)
{
    uint8_t status = 0;
    if (read_registers(GT911_REGISTER_STATUS, &status, 1) != ESP_OK || !(status & GT911_STATUS_READY))
    {
        return false;
    }

    bool sample_read = true;
    *out_pressed = (status & GT911_STATUS_POINT_COUNT) > 0;
    if (*out_pressed)
    {
        uint8_t point[GT911_POINT_BYTES];
        sample_read = read_registers(GT911_REGISTER_POINT, point, sizeof(point)) == ESP_OK;
        if (sample_read)
        {
            *out_x = point[0] | (point[1] << 8);
            *out_y = point[2] | (point[3] << 8);
        }
    }

    // the controller holds the sample until the status register is cleared
    write_register(GT911_REGISTER_STATUS, 0);
    return sample_read;
}

const char* touch_last_error()
{
    return s_touch_error;
}
