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

#include "host_common.h"

#include "er_error_screen.h"
#include "er_scene.h"
#include "esp32_lcd_backend.h"
#include "fault_record.h"
#include "native_renderer.h"

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_system.h"
#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h" /* xTaskCreatePinnedToCoreWithCaps */
#include "freertos/semphr.h"
#include "freertos/task.h"

static const char* TAG = "embedded-react";

/** @brief Longest the error screen is held at boot; a tap ends it sooner. */
#define ERROR_HOLD_MS 10000U

void set_display_rotation(void)
{
    if (!er_set_display_rotation((ERDisplayRotation)ER_DISPLAY_ROTATION, BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT))
    {
        ESP_LOGE(TAG, "bad ER_DISPLAY_ROTATION %d (must be 0/90/180/270)", ER_DISPLAY_ROTATION);
    }
}

void hold_error_screen(bool touch)
{
    for (uint32_t waited = 0; waited < ERROR_HOLD_MS; waited += ER_TARGET_FRAME_MS)
    {
        er_commit();
        er_esp32_lcd_present();
        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch && board_touch_read(&touch_x, &touch_y, &pressed) && pressed)
        {
            break;
        }
        vTaskDelay(pdMS_TO_TICKS(ER_TARGET_FRAME_MS));
    }
    er_error_screen_hide();
}

void show_reset_fault(bool touch)
{
    static ERFaultRecord record;
    if (!fault_record_take(&record))
    {
        return;
    }
    /* The record as text, for `embedded-react decode-fault`: showing it clears it. */
    static char text[ER_FAULT_TEXT_BYTES];
    er_fault_text(&record, text, sizeof(text));
    int width = 0;
    int height = 0;
    er_get_display_size(&width, &height);
    er_fault_show_recorded(&record, width, height);
    hold_error_screen(touch);
    /* After the hold: the console is back by now. */
    ESP_LOGE(TAG, "restarted after a fault: %s", record.reason);
    ESP_LOGE(TAG, "fault record: %s", text);
}

#if ERUI_RENDER_WORKERS > 1
/*----------------------------------------------------------------------------------------------------------------------
 - Multi-core rendering: worker 1 on CPU core 1
 ---------------------------------------------------------------------------------------------------------------------*/

/* The engine never creates threads — this example provides render worker 1 as a FreeRTOS task
 * pinned to core 1 (the main/render task is pinned to core 0 by ESP-IDF's default main-task
 * affinity, so xPortGetCoreID doubles as the worker id). The engine forks each commit's render
 * into horizontal slices across both cores; see EmbeddedRenderWorkers in native_renderer.h. */
static TaskHandle_t s_render_worker;
static SemaphoreHandle_t s_render_worker_done;

/* Worker 1 runs on core 1; the stack size is explained in install_render_workers(). */
#define RENDER_WORKER_ID 1
#define RENDER_WORKER_COUNT 2
#define RENDER_WORKER_STACK_BYTES 24576
#define RENDER_WORKER_PRIORITY 5

/* The worker's stack lives in PSRAM. After boot the internal RAM left is too little and too broken up for it (a
   Flow B build had about 23 KB free, the largest block about 9 KB), and WiFi needs what there is. The worker is
   blocked whenever the main task writes flash, so a PSRAM stack is safe for it. */
#define RENDER_WORKER_STACK_CAPS (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)

/* Whether the worker started, and the largest PSRAM block when it didn't, for report_render_workers(). */
static bool s_render_worker_reported;
static bool s_render_worker_started;
static size_t s_render_worker_largest_block;

static void render_worker_main(void* parameter)
{
    (void)parameter;
    for (;;)
    {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        er_render_worker_execute(RENDER_WORKER_ID);
        xSemaphoreGive(s_render_worker_done);
    }
}

static void render_worker_dispatch(int worker, void* ctx)
{
    (void)worker; /* only worker 1 exists */
    (void)ctx;
    xTaskNotifyGive(s_render_worker);
}

static void render_worker_sync(void* ctx)
{
    (void)ctx;
    xSemaphoreTake(s_render_worker_done, portMAX_DELAY);
}

static int render_worker_id(void)
{
    return xPortGetCoreID(); /* workers are core-pinned: core id == worker id */
}

void install_render_workers(void)
{
    static const EmbeddedRenderWorkers workers = {
        .count = RENDER_WORKER_COUNT,
        .dispatch = render_worker_dispatch,
        .sync = render_worker_sync,
        .worker_id = render_worker_id,
        .context = NULL,
    };
    /* 24 KB: the worker runs the full render recursion (nested composites + transform emits with
     * their on-stack column arrays) but never QuickJS, so it needs render-depth headroom only —
     * 12 KB measurably overflowed on the banded-fade pages. */
    s_render_worker_done = xSemaphoreCreateBinary();
    if (!s_render_worker_done
        || xTaskCreatePinnedToCoreWithCaps(render_worker_main,
                                           "er_worker",
                                           RENDER_WORKER_STACK_BYTES,
                                           NULL,
                                           RENDER_WORKER_PRIORITY,
                                           &s_render_worker,
                                           RENDER_WORKER_ID,
                                           RENDER_WORKER_STACK_CAPS)
               != pdPASS)
    {
        if (s_render_worker_done)
        {
            vSemaphoreDelete(s_render_worker_done);
            s_render_worker_done = NULL;
        }
        s_render_worker_largest_block = heap_caps_get_largest_free_block(RENDER_WORKER_STACK_CAPS);
        return;
    }
    embedded_renderer_set_workers(&workers);
    s_render_worker_started = true;
}

void report_render_workers(void)
{
    if (s_render_worker_reported)
    {
        return;
    }
    s_render_worker_reported = true;
    if (s_render_worker_started)
    {
        ESP_LOGI(TAG, "multi-core rendering: worker 1 pinned to core 1");
    }
    else
    {
        ESP_LOGW(TAG,
                 "render worker creation failed (largest PSRAM block %u B) — rendering stays single-core",
                 (unsigned)s_render_worker_largest_block);
    }
}
#endif /* ERUI_RENDER_WORKERS > 1 */
