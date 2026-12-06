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

#include "esp_lcd_touch_gt911.h"
#include "driver/i2c_master.h"

#include "touch.h"
#include "display.h"

#include "esp_log.h"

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
// touch
#define BSP_I2C_SDA (GPIO_NUM_7)
#define BSP_I2C_SCL (GPIO_NUM_8)

// logging
#define LOG_TAG "TOUCH"

// errors
static const char* s_touch_error = "";

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/
bool touch_init(esp_lcd_touch_handle_t* out_touch)
{
    *out_touch = nullptr;
    esp_lcd_touch_handle_t touch = nullptr;

    // create I2C bus handle and bus config
    i2c_master_bus_handle_t i2c_bus = nullptr;
    i2c_master_bus_config_t bus_config = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = BSP_I2C_SDA,
        .scl_io_num = BSP_I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    TOUCH_TRY(i2c_new_master_bus(&bus_config, &i2c_bus), "Failed to create I2C bus");

    // The GT911 picks its address at power-up, so ask both
    esp_lcd_panel_io_i2c_config_t io_config = ESP_LCD_TOUCH_IO_I2C_GT911_CONFIG();
    if (i2c_master_probe(i2c_bus, ESP_LCD_TOUCH_IO_I2C_GT911_ADDRESS, 100) != ESP_OK)
    {
        TOUCH_TRY(i2c_master_probe(i2c_bus, ESP_LCD_TOUCH_IO_I2C_GT911_ADDRESS_BACKUP, 100),
                  "GT911 not found at 0x5D or 0x14");

        io_config.dev_addr = ESP_LCD_TOUCH_IO_I2C_GT911_ADDRESS_BACKUP;
    }
    ESP_LOGI(LOG_TAG, "GT911 found at 0x%02X", (unsigned)io_config.dev_addr);

    // create touch IO handle
    esp_lcd_panel_io_handle_t touch_io = nullptr;
    TOUCH_TRY(esp_lcd_new_panel_io_i2c(i2c_bus, &io_config, &touch_io), "Failed to create touch IO handle");

    esp_lcd_touch_config_t touch_config = {
        .x_max = DISPLAY_WIDTH,
        .y_max = DISPLAY_HEIGHT,
        .rst_gpio_num = GPIO_NUM_NC,
        .int_gpio_num = GPIO_NUM_NC,
        .flags = {
            .mirror_x = 1, // the touch layer sits 180° from the display
            .mirror_y = 1,
        },
    };
    TOUCH_TRY(esp_lcd_touch_new_i2c_gt911(touch_io, &touch_config, &touch), "Failed to create touch handle");

    *out_touch = touch;
    return true;
}

bool touch_read(esp_lcd_touch_handle_t touch, int* out_x, int* out_y, bool* out_pressed)
{
    esp_lcd_touch_point_data_t point;
    uint8_t point_count = 0;

    if (esp_lcd_touch_read_data(touch) != ESP_OK
        || esp_lcd_touch_get_data(touch, &point, &point_count, 1) != ESP_OK)
    {
        return false;
    }

    *out_pressed = point_count > 0;
    if (*out_pressed)
    {
        *out_x = point.x;
        *out_y = point.y;
    }
    return true;
}

const char* touch_last_error()
{
    return s_touch_error;
}