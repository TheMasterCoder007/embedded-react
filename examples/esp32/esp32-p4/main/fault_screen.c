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

#include "fault_screen.h"

#include "display.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "er_error_screen.h"
#include "er_host.h"
#include "er_scene.h"
#include "esp32_dsi_backend.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define HOLD_MS 10000U
#define HOLD_FRAME_MS 16U

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void fault_screen_hold(esp_lcd_touch_handle_t touch)
{
    // draw the error screen and turn the backlight on, since the frame loop hasn't run yet
    er_commit();
    er_esp32_dsi_present();
    display_set_backlight(100);

    for (uint32_t waited_ms = 0; waited_ms < HOLD_MS; waited_ms += HOLD_FRAME_MS)
    {
        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch != nullptr && touch_read(touch, &touch_x, &touch_y, &pressed) && pressed)
        {
            break;
        }

        vTaskDelay(pdMS_TO_TICKS(HOLD_FRAME_MS));
        er_commit();
        er_esp32_dsi_present();
    }

    er_error_screen_hide();
}
