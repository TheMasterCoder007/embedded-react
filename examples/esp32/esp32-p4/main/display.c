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

#include <stdlib.h>

#include "driver/gpio.h"
#include "esp_lcd_ek79007.h"
#include "esp_lcd_mipi_dsi.h"
#include "esp_lcd_panel_ops.h"
#include "esp_ldo_regulator.h"
#include "esp_log.h"

#include "display.h"

#include "helpers.h"
#include "driver/ledc.h"

/*----------------------------------------------------------------------------------------------------------------------
 - MACROS
 ---------------------------------------------------------------------------------------------------------------------*/

#define DISPLAY_TRY(call, reason)                                               \
    do                                                                          \
    {                                                                           \
        esp_err_t try_result = (call);                                          \
        if (try_result != ESP_OK)                                               \
        {                                                                       \
            s_display_error = (reason);                                         \
            ESP_LOGE(LOG_TAG, "%s: %s", (reason), esp_err_to_name(try_result)); \
            return false;                                                       \
        }                                                                       \
    } while (0)

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// display
#define BSP_LCD_BACKLIGHT (GPIO_NUM_32)
#define BSP_LCD_RST (GPIO_NUM_33)

#define LCD_BIT_PER_PIXEL (16)

#define BACKLIGHT_LEDC_TIMER   LEDC_TIMER_1
#define BACKLIGHT_LEDC_CHANNEL LEDC_CHANNEL_0
#define BACKLIGHT_DUTY_MAX     1023

// logging
#define LOG_TAG "DISPLAY"

// errors
static const char* s_display_error = "";

// TEMPORARY
#define BAND_ROWS 50

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * Initialize the backlight LEDC channel.
 *
 * @return ESP_OK if initialization was successful, the LEDC error code otherwise
 */
static esp_err_t backlight_init(void)
{
    const ledc_timer_config_t timer_config = {
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .duty_resolution = LEDC_TIMER_10_BIT, // 0..1023
        .timer_num = BACKLIGHT_LEDC_TIMER,
        .freq_hz = 5000,
        .clk_cfg = LEDC_AUTO_CLK,
    };
    const ledc_channel_config_t channel_config = {
        .gpio_num = BSP_LCD_BACKLIGHT,
        .speed_mode = LEDC_LOW_SPEED_MODE,
        .channel = BACKLIGHT_LEDC_CHANNEL,
        .timer_sel = BACKLIGHT_LEDC_TIMER,
        .duty = 0, // start dark
        .hpoint = 0,
        .flags.output_invert = 1, // backlight is active low
    };

    const esp_err_t result = ledc_timer_config(&timer_config);
    if (result != ESP_OK)
    {
        return result;
    }

    return ledc_channel_config(&channel_config);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/
bool display_init(esp_lcd_panel_handle_t* out_panel)
{
    *out_panel = nullptr;
    esp_lcd_panel_handle_t panel = nullptr;

    ESP_LOGI(LOG_TAG, "MIPI DSI PHY Powering on");
    esp_ldo_channel_handle_t ldo_mipi_phy = nullptr;
    esp_ldo_channel_config_t ldo_mipi_phy_config = {
        .chan_id = 3,
        .voltage_mv = 2500,
    };
    DISPLAY_TRY(esp_ldo_acquire_channel(&ldo_mipi_phy_config, &ldo_mipi_phy), "MIPI DSI PHY power (LDO) failed");

    ESP_LOGI(LOG_TAG, "Initialize MIPI DSI bus");
    esp_lcd_dsi_bus_handle_t mipi_dsi_bus = nullptr;
    esp_lcd_dsi_bus_config_t bus_config = EK79007_PANEL_BUS_DSI_2CH_CONFIG();
    DISPLAY_TRY(esp_lcd_new_dsi_bus(&bus_config, &mipi_dsi_bus), "DSI bus init failed");

    ESP_LOGI(LOG_TAG, "Install panel IO");
    esp_lcd_panel_io_handle_t mipi_dbi_io = nullptr;
    esp_lcd_dbi_io_config_t dbi_config = EK79007_PANEL_IO_DBI_CONFIG();
    DISPLAY_TRY(esp_lcd_new_panel_io_dbi(mipi_dsi_bus, &dbi_config, &mipi_dbi_io), "Panel IO init failed");

    ESP_LOGI(LOG_TAG, "Install EK79007S panel driver");
    esp_lcd_dpi_panel_config_t dpi_config = EK79007_1024_600_PANEL_60HZ_CONFIG_CF(LCD_COLOR_FMT_RGB565);
    ek79007_vendor_config_t vendor_config = {
        .mipi_config =
        {
            .dsi_bus = mipi_dsi_bus,
            .dpi_config = &dpi_config,
        },
    };
    const esp_lcd_panel_dev_config_t panel_config = {
        .reset_gpio_num = BSP_LCD_RST,
        .rgb_ele_order = LCD_RGB_ELEMENT_ORDER_RGB,
        .bits_per_pixel = LCD_BIT_PER_PIXEL,
        .vendor_config = &vendor_config,
    };
    DISPLAY_TRY(esp_lcd_new_panel_ek79007(mipi_dbi_io, &panel_config, &panel), "Panel driver install failed");
    DISPLAY_TRY(esp_lcd_panel_reset(panel), "Panel reset failed");
    DISPLAY_TRY(esp_lcd_panel_init(panel), "Panel init failed");

    // initialize the backlight
    DISPLAY_TRY(backlight_init(), "Backlight PWM init failed");

    *out_panel = panel;
    return true;
}

void display_set_backlight(uint8_t percent)
{
    const uint8_t brightness = get_min(100, percent);
    const uint32_t duty = (BACKLIGHT_DUTY_MAX * brightness) / 100;
    ledc_set_duty(LEDC_LOW_SPEED_MODE, BACKLIGHT_LEDC_CHANNEL, duty);
    ledc_update_duty(LEDC_LOW_SPEED_MODE, BACKLIGHT_LEDC_CHANNEL);
}

uint8_t display_get_backlight_level()
{
    const uint32_t duty = ledc_get_duty(LEDC_LOW_SPEED_MODE, BACKLIGHT_LEDC_CHANNEL);
    if (duty == LEDC_ERR_DUTY)
    {
        return 0;
    }
    
    return (duty * 100 + BACKLIGHT_DUTY_MAX / 2) / BACKLIGHT_DUTY_MAX;
}

const char* display_last_error()
{
    return s_display_error;
}

bool display_bands(esp_lcd_panel_handle_t panel)
{
    uint16_t* band = malloc(DISPLAY_WIDTH * BAND_ROWS * sizeof(uint16_t));
    if (band == nullptr)
    {
        s_display_error = "Colour bar buffer allocation failed";
        ESP_LOGE(LOG_TAG, "%s", s_display_error);
        return false;
    }

    bool drawn = true;
    for (int y = 0; y < DISPLAY_HEIGHT; y += BAND_ROWS)
    {
        constexpr uint16_t colours[] = {0xF800, 0x07E0, 0x001F};
        const uint16_t colour = colours[(y / BAND_ROWS) % 3];
        for (int pixel = 0; pixel < DISPLAY_WIDTH * BAND_ROWS; pixel++)
        {
            band[pixel] = colour;
        }

        // x_end and y_end are exclusive
        const esp_err_t draw_result = esp_lcd_panel_draw_bitmap(panel, 0, y, DISPLAY_WIDTH, y + BAND_ROWS, band);
        if (draw_result != ESP_OK)
        {
            s_display_error = "Panel draw failed";
            ESP_LOGE(LOG_TAG, "%s: %s", s_display_error, esp_err_to_name(draw_result));
            drawn = false;
            break;
        }
    }

    free(band);
    if (drawn)
    {
        ESP_LOGI(LOG_TAG, "Colour bars drawn");
    }

    return drawn;
}