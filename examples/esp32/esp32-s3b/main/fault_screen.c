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

#include "fault_record.h"
#include "touch.h"

#include "esp_log.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "er_error_screen.h"
#include "er_host.h"
#include "er_scene.h"
#include "esp32_lcd_backend.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define HOLD_MS 10000U
#define HOLD_FRAME_MS 20U

// logging
#define LOG_TAG "FAULT"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void fault_screen_hold(bool touch_ready)
{
    for (uint32_t waited_ms = 0; waited_ms < HOLD_MS; waited_ms += HOLD_FRAME_MS)
    {
        er_commit();
        er_esp32_lcd_present();

        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch_ready && touch_read(&touch_x, &touch_y, &pressed) && pressed)
        {
            break;
        }

        vTaskDelay(pdMS_TO_TICKS(HOLD_FRAME_MS));
    }

    er_error_screen_hide();
}

void fault_screen_show_reset_fault(bool touch_ready)
{
    static ERFaultRecord record;
    if (!fault_record_take(&record))
    {
        return;
    }

    // taking the record clears it, so keep its text to log
    static char text[ER_FAULT_TEXT_BYTES];
    er_fault_text(&record, text, sizeof(text));

    int width = 0;
    int height = 0;
    er_get_display_size(&width, &height);
    er_fault_show_recorded(&record, width, height);
    fault_screen_hold(touch_ready);

    // logged after the hold, when the console is back
    ESP_LOGE(LOG_TAG, "restarted after a fault: %s", record.reason);
    ESP_LOGE(LOG_TAG, "fault record: %s", text);
}
