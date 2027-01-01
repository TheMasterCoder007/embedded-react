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

#include "io_expander.h"

#include "esp_check.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// I2C bus
#define I2C_PORT I2C_NUM_0
#define I2C_SDA (GPIO_NUM_8)
#define I2C_SCL (GPIO_NUM_9)
#define I2C_TIMEOUT_MS 100
#define I2C_GLITCH_IGNORE_COUNT 7

// CH422G: each of its registers is an I2C address of its own
#define CH422G_ADDRESS_MODE 0x24
#define CH422G_ADDRESS_OUTPUTS 0x38
#define CH422G_MODE_OUTPUT 0x01
#define CH422G_SCL_HZ 100000

// logging
#define LOG_TAG "IO_EXPANDER"

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static i2c_master_bus_handle_t s_i2c_bus = nullptr;
static i2c_master_dev_handle_t s_mode_device = nullptr;
static i2c_master_dev_handle_t s_outputs_device = nullptr;

// The outputs as last written. The resets start released. USB select starts low: high would take the native USB
// port off the bus at every boot, and a debugger's link with it.
static uint8_t s_outputs = (uint8_t)~IO_EXPANDER_USB_SELECT;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Write the tracked outputs to the CH422G.
 *
 * @return ESP_OK if the outputs were written, the I2C error code otherwise
 */
static esp_err_t write_outputs()
{
    return i2c_master_transmit(s_outputs_device, &s_outputs, 1, I2C_TIMEOUT_MS);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

esp_err_t io_expander_init()
{
    const i2c_master_bus_config_t bus_config = {
        .i2c_port = I2C_PORT,
        .sda_io_num = I2C_SDA,
        .scl_io_num = I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = I2C_GLITCH_IGNORE_COUNT,
        .flags.enable_internal_pullup = true,
    };
    ESP_RETURN_ON_ERROR(i2c_new_master_bus(&bus_config, &s_i2c_bus), LOG_TAG, "i2c bus");

    const i2c_device_config_t mode_config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = CH422G_ADDRESS_MODE,
        .scl_speed_hz = CH422G_SCL_HZ,
    };
    const i2c_device_config_t outputs_config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = CH422G_ADDRESS_OUTPUTS,
        .scl_speed_hz = CH422G_SCL_HZ,
    };
    ESP_RETURN_ON_ERROR(i2c_master_bus_add_device(s_i2c_bus, &mode_config, &s_mode_device), LOG_TAG, "mode device");
    ESP_RETURN_ON_ERROR(
        i2c_master_bus_add_device(s_i2c_bus, &outputs_config, &s_outputs_device), LOG_TAG, "outputs device");

    // push-pull outputs, then the starting levels; the CH422G keeps them across a chip reset
    const uint8_t mode = CH422G_MODE_OUTPUT;
    ESP_RETURN_ON_ERROR(i2c_master_transmit(s_mode_device, &mode, 1, I2C_TIMEOUT_MS), LOG_TAG, "output mode");
    ESP_RETURN_ON_ERROR(write_outputs(), LOG_TAG, "starting outputs");

    return ESP_OK;
}

esp_err_t io_expander_set(uint8_t mask, bool high)
{
    if (high)
    {
        s_outputs |= mask;
    }
    else
    {
        s_outputs &= (uint8_t)~mask;
    }

    return write_outputs();
}

i2c_master_bus_handle_t io_expander_i2c_bus()
{
    return s_i2c_bus;
}
