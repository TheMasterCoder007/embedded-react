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

#include "touch.h"
#include "display.h"

#include "esp_lcd_panel_ops.h"
#include "esp_log.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define LOG_TAG "MAIN"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static void draw_touch_dot(esp_lcd_panel_handle_t panel, int touch_x, int touch_y)
{
    constexpr int DOT_SIZE = 10;

    // create dot for touch test
    uint16_t dot[DOT_SIZE * DOT_SIZE];
    for (int pixel = 0; pixel < DOT_SIZE * DOT_SIZE; pixel++)
    {
        dot[pixel] = 0xFFFF; // white
    }

    esp_lcd_panel_draw_bitmap(panel, touch_x, touch_y, touch_x + DOT_SIZE, touch_y + DOT_SIZE, dot);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * The main entry point for the firmware
 */
void app_main()
{
    // initialize the display
    esp_lcd_panel_handle_t panel = nullptr;
    if (!display_init(&panel))
    {
        ESP_LOGE(LOG_TAG, "display init failed: %s", display_last_error());
        return;
    }
    display_bands(panel);
    display_set_backlight(100);

    // initialize the touch
    esp_lcd_touch_handle_t touch = nullptr;
    if (!touch_init(&touch))
    {
        ESP_LOGW(LOG_TAG, "touch init failed, input disabled: %s", touch_last_error());
    }

    // main update loop
    while (1)
    {
        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch != nullptr && touch_read(touch, &touch_x, &touch_y, &pressed) && pressed)
        {
            draw_touch_dot(panel, touch_x, touch_y);
        }
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}