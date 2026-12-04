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

#include "esp_lcd_panel_ops.h"
#include "main.h"

#include "esp_log.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/
#define BSP_I2C_SDA (GPIO_NUM_7)
#define BSP_I2C_SCL (GPIO_NUM_8)

// TEMPORARY
#define DOT_SIZE 8

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/
esp_lcd_touch_handle_t touch_handle = nullptr;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/
esp_lcd_touch_handle_t touch_init()
{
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
    ESP_ERROR_CHECK(i2c_new_master_bus(&bus_config, &i2c_bus));

    // The GT911 picks its address at power-up, so ask both
    esp_lcd_panel_io_i2c_config_t io_config = ESP_LCD_TOUCH_IO_I2C_GT911_CONFIG();
    if (i2c_master_probe(i2c_bus, ESP_LCD_TOUCH_IO_I2C_GT911_ADDRESS, 100) != ESP_OK)
    {
        if (i2c_master_probe(i2c_bus, ESP_LCD_TOUCH_IO_I2C_GT911_ADDRESS_BACKUP, 100) != ESP_OK)
        {
            ESP_LOGE(TAG, "GT911 not found at 0x5D or 0x14");
            return nullptr;
        }
        io_config.dev_addr = ESP_LCD_TOUCH_IO_I2C_GT911_ADDRESS_BACKUP;
    }
    ESP_LOGI(TAG, "GT911 found at 0x%02X", (unsigned)io_config.dev_addr);

    // create touch IO handle
    esp_lcd_panel_io_handle_t touch_io = nullptr;
    ESP_ERROR_CHECK(esp_lcd_new_panel_io_i2c(i2c_bus, &io_config, &touch_io));

    esp_lcd_touch_config_t touch_config = {
        .x_max = LCD_H_RES,
        .y_max = LCD_V_RES,
        .rst_gpio_num = GPIO_NUM_NC,
        .int_gpio_num = GPIO_NUM_NC,
        .flags = {
            .mirror_x = 1, // the touch layer sits 180° from the display
            .mirror_y = 1,
        },
    };
    ESP_ERROR_CHECK(esp_lcd_touch_new_i2c_gt911(touch_io, &touch_config, &touch_handle));

    return touch_handle;
}

void touch_update(esp_lcd_panel_handle_t panel, esp_lcd_touch_handle_t touch)
{
    // create dot for touch test
    uint16_t dot[DOT_SIZE * DOT_SIZE];
    for (int pixel = 0; pixel < DOT_SIZE * DOT_SIZE; pixel++)
    {
        dot[pixel] = 0xFFFF; // white
    }

    esp_lcd_touch_point_data_t point;
    uint8_t point_count = 0;

    // read_data talks to the chip over I2C; get_data copies out what it read
    if (esp_lcd_touch_read_data(touch) == ESP_OK
        && esp_lcd_touch_get_data(touch, &point, &point_count, 1) == ESP_OK
        && point_count > 0)
    {
        int x = point.x > LCD_H_RES - DOT_SIZE ? LCD_H_RES - DOT_SIZE : point.x;
        int y = point.y > LCD_V_RES - DOT_SIZE ? LCD_V_RES - DOT_SIZE : point.y;
        ESP_LOGI(TAG, "touch %d,%d", x, y);
        esp_lcd_panel_draw_bitmap(panel, x, y, x + DOT_SIZE, y + DOT_SIZE, dot);
    }
    vTaskDelay(pdMS_TO_TICKS(20)); // ~50 Hz, and lets the idle task run
}