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

#include <stdio.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_rgb.h"
#include "esp_log.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "display.h"

#include "io_expander.h"

// sdkconfig.defaults turns this off, but an sdkconfig generated before that keeps it on. With it on, a flash write
// or a debugger halt can leave lines on the panel until a reset.
#if CONFIG_LCD_RGB_RESTART_IN_VSYNC
#error "CONFIG_LCD_RGB_RESTART_IN_VSYNC must be off: delete this build's sdkconfig file and build again"
#endif

// The same for quad I/O flash: in DIO, images read from flash starve the panel and it shakes on a repaint.
#if !CONFIG_ESPTOOLPY_FLASHMODE_QIO
#error "CONFIG_ESPTOOLPY_FLASHMODE_QIO must be on: delete this build's sdkconfig file and build again"
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// panel
#define LCD_PIXEL_CLOCK_HZ (21 * 1000 * 1000)
#define LCD_DATA_WIDTH 16 // RGB565
#define LCD_DMA_BURST_BYTES 64
#define LCD_HSYNC (GPIO_NUM_46)
#define LCD_VSYNC (GPIO_NUM_3)
#define LCD_DE (GPIO_NUM_5)
#define LCD_PCLK (GPIO_NUM_7)
#define LCD_PORCH 8
#define LCD_SYNC_PULSE_WIDTH 4

// With three framebuffers the backend draws into one that isn't on screen and flips at vsync, so a moving node is
// never shown half drawn, at any rotation. A banded build (ER_BACKEND_BANDED=1) sets one: strips are copied into
// the framebuffer on screen.
#ifndef LCD_FRAMEBUFFERS
#define LCD_FRAMEBUFFERS 3
#endif

// reset pulse, and the panel's recovery time after it
#define LCD_RESET_MS 20
#define LCD_RESET_RECOVERY_MS 120

// messages kept for after the console comes back
#define ERROR_BYTES 160
#define NOTE_BYTES 64

// logging
#define LOG_TAG "DISPLAY"

// Bounce buffer sizes to try, in scanlines, largest first. They are internal DMA RAM, which is scarce by the time
// the panel comes up. 10 lines is what this panel wants; a smaller size refills more often and can flicker.
static const int BOUNCE_LINES[] = {10, 6, 4};
#define BOUNCE_SIZES (sizeof(BOUNCE_LINES) / sizeof(BOUNCE_LINES[0]))

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static char s_display_error[ERROR_BYTES] = "";
static char s_display_note[NOTE_BYTES] = "";

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Log a failed step and keep it for display_last_error().
 *
 * @param step - What failed
 * @param error - The error code it failed with
 * @return False, for the caller to return
 */
static bool fail(const char* step, esp_err_t error)
{
    snprintf(s_display_error, sizeof(s_display_error), "%s: %s", step, esp_err_to_name(error));
    ESP_LOGE(LOG_TAG, "%s", s_display_error);
    return false;
}

/**
 * @brief Pulse the panel's reset line, release the touch reset and turn the backlight on.
 *
 * @return ESP_OK if every output was written, the I2C error code otherwise
 */
static esp_err_t reset_panel()
{
    esp_err_t result = io_expander_set(IO_EXPANDER_LCD_RESET, false);
    if (result != ESP_OK)
    {
        return result;
    }
    vTaskDelay(pdMS_TO_TICKS(LCD_RESET_MS));

    result = io_expander_set(IO_EXPANDER_LCD_RESET, true);
    if (result != ESP_OK)
    {
        return result;
    }
    vTaskDelay(pdMS_TO_TICKS(LCD_RESET_RECOVERY_MS));

    return io_expander_set(IO_EXPANDER_BACKLIGHT | IO_EXPANDER_TOUCH_RESET, true);
}

/**
 * @brief Create the RGB panel with the largest bounce buffer that fits in internal DMA RAM.
 *
 * @param out_panel - Receives the panel handle on success
 * @return ESP_OK if the panel was created, the error code of the last attempt otherwise
 */
static esp_err_t create_panel(esp_lcd_panel_handle_t* out_panel)
{
    esp_lcd_rgb_panel_config_t panel_config = {
        .clk_src = LCD_CLK_SRC_DEFAULT,
        .data_width = LCD_DATA_WIDTH,
        .num_fbs = LCD_FRAMEBUFFERS,
        .dma_burst_size = LCD_DMA_BURST_BYTES,
        .hsync_gpio_num = LCD_HSYNC,
        .vsync_gpio_num = LCD_VSYNC,
        .de_gpio_num = LCD_DE,
        .pclk_gpio_num = LCD_PCLK,
        .disp_gpio_num = GPIO_NUM_NC, // the IO expander drives it
        .data_gpio_nums = {
            GPIO_NUM_14, GPIO_NUM_38, GPIO_NUM_18, GPIO_NUM_17, GPIO_NUM_10, // B3..B7
            GPIO_NUM_39, GPIO_NUM_0, GPIO_NUM_45, GPIO_NUM_48, GPIO_NUM_47, GPIO_NUM_21, // G2..G7
            GPIO_NUM_1, GPIO_NUM_2, GPIO_NUM_42, GPIO_NUM_41, GPIO_NUM_40, // R3..R7
        },
        .timings = {
            .pclk_hz = LCD_PIXEL_CLOCK_HZ,
            .h_res = DISPLAY_WIDTH,
            .v_res = DISPLAY_HEIGHT,
            .hsync_back_porch = LCD_PORCH,
            .hsync_front_porch = LCD_PORCH,
            .hsync_pulse_width = LCD_SYNC_PULSE_WIDTH,
            .vsync_back_porch = LCD_PORCH,
            .vsync_front_porch = LCD_PORCH,
            .vsync_pulse_width = LCD_SYNC_PULSE_WIDTH,
            .flags.pclk_active_neg = true,
        },
        .flags.fb_in_psram = true,
    };

    esp_err_t result = ESP_ERR_NO_MEM;
    for (size_t attempt = 0; attempt < BOUNCE_SIZES; attempt++)
    {
        panel_config.bounce_buffer_size_px = (size_t)BOUNCE_LINES[attempt] * DISPLAY_WIDTH;
        result = esp_lcd_new_rgb_panel(&panel_config, out_panel);
        if (result == ESP_OK)
        {
            snprintf(s_display_note,
                     sizeof(s_display_note),
                     "bounce %d lines%s",
                     BOUNCE_LINES[attempt],
                     attempt > 0 ? " (reduced to fit internal DMA RAM)" : "");
            break;
        }

        // only a sizing problem is worth a smaller buffer
        if (result != ESP_ERR_NO_MEM)
        {
            break;
        }
    }

    return result;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool display_init(esp_lcd_panel_handle_t* out_panel)
{
    *out_panel = nullptr;
    s_display_error[0] = '\0';
    s_display_note[0] = '\0';

    esp_err_t result = io_expander_init();
    if (result != ESP_OK)
    {
        return fail("IO expander init failed", result);
    }

    result = reset_panel();
    if (result != ESP_OK)
    {
        return fail("Panel reset line failed", result);
    }

    esp_lcd_panel_handle_t panel = nullptr;
    result = create_panel(&panel);
    if (result != ESP_OK)
    {
        fail("Panel driver install failed", result);
        if (result == ESP_ERR_NO_MEM)
        {
            const size_t used = strlen(s_display_error);
            snprintf(s_display_error + used,
                     sizeof(s_display_error) - used,
                     " (even %d bounce lines; DMA free %u, largest %u)",
                     BOUNCE_LINES[BOUNCE_SIZES - 1],
                     (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA),
                     (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA));
        }
        return false;
    }

    result = esp_lcd_panel_reset(panel);
    if (result == ESP_OK)
    {
        result = esp_lcd_panel_init(panel);
    }
    if (result != ESP_OK)
    {
        // the panel owns its bounce buffers, so give them back
        esp_lcd_panel_del(panel);
        s_display_note[0] = '\0';
        return fail("Panel init failed", result);
    }

    *out_panel = panel;
    return true;
}

void display_set_backlight(bool on)
{
    const esp_err_t result = io_expander_set(IO_EXPANDER_BACKLIGHT, on);
    if (result != ESP_OK)
    {
        ESP_LOGW(LOG_TAG, "backlight: %s", esp_err_to_name(result));
    }
}

const char* display_last_error()
{
    return s_display_error;
}

const char* display_last_note()
{
    return s_display_note;
}
