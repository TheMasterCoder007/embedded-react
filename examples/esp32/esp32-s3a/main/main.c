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

#include "display.h"
#include "fault_screen.h"
#include "frame_log.h"
#include "headless_backend.h"
#include "hot_reload.h"
#include "js_heap.h"
#include "native_modules.h"
#include "network.h"
#include "network_js.h"
#include "perf_overlay.h"
#include "perf_trace.h"
#include "render_worker.h"
#include "touch.h"

#include "esp_heap_caps.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "esp_timer.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "er_host.h"
#include "er_perf.h"
#include "er_runtime.h"
#include "er_scene.h"
#include "er_slot_reload.h"
#include "erb_package_slots_esp32.h"
#include "esp32_lcd_backend.h"
#include "pie_blend.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define FRAME_MS 20U // ~50 Hz, just above the panel's refresh

// whole-screen rotation, clockwise: 0, 90, 180 or 270
#ifndef ER_BOARD_ROTATION
#define ER_BOARD_ROTATION 0
#endif

// logging
#define LOG_TAG "MAIN"
#define JS_LOG_TAG "JS"

// QuickJS stops a deep recursion at three quarters of the main task stack, before it corrupts the task. The last
// quarter holds what app_main has used and the C frames under the deepest JS call.
#define JS_MAX_STACK_BYTES (CONFIG_ESP_MAIN_TASK_STACK_SIZE / 4 * 3)

// A runaway app fails with a JS out-of-memory error, shown on the error screen, instead of using up the PSRAM the
// framebuffers and the engine's pools share.
#define JS_MEMORY_LIMIT_BYTES (4U * 1024U * 1024U)

// floor under QuickJS's automatic GC, 0 to leave its own schedule alone
#define JS_GC_THRESHOLD_BYTES 0U

// The console may be away while the app loads, so what the boot found is logged from the frame loop.
#define BOOT_REPORT_BYTES (ERB_PACKAGE_SLOT_REJECTION_TEXT_BYTES + 128)
#define DISPLAY_REPORT_BYTES 192
#define LOG_WINDOW_FRAMES 30U

// time
#define US_PER_MS 1000
#define SECONDS_PER_MINUTE 60

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

// boot report
static char s_boot_report[BOOT_REPORT_BYTES];
static char s_display_report[DISPLAY_REPORT_BYTES];
static bool s_boot_reported = false;
static bool s_render_worker_started = false;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Milliseconds since boot.
 */
static uint32_t now_ms()
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

/**
 * @brief Microseconds since boot, for the engine's frame instrumentation.
 */
static uint32_t now_us()
{
    return (uint32_t)esp_timer_get_time();
}

/**
 * @brief Used by the runtime to log messages: the app's console.* and its errors.
 *
 * @param line - The message to log.
 */
static void host_log(const char* line)
{
    ESP_LOGI(JS_LOG_TAG, "%s", line);
}

/**
 * @brief Initialize the panel and the render backend. When either fails the engine gets a backend that draws
 *        nothing, so the app still runs and logs why.
 *
 * @return True if the panel is drawing, false if the host runs headless
 */
static bool start_display()
{
    esp_lcd_panel_handle_t panel = nullptr;
    const bool panel_ready = display_init(&panel);
    if (panel_ready && er_esp32_lcd_backend_init(panel, ER_LCD_PIXEL_RGB565))
    {
        snprintf(s_display_report, sizeof(s_display_report), "backend active, %s", display_last_note());
        return true;
    }

    ESP_LOGW(LOG_TAG, "display init failed, running headless");
    headless_backend_install();
    if (panel_ready)
    {
        // the panel owns internal DMA buffers the backend never frees, so give them back
        esp_lcd_panel_del(panel);
        snprintf(s_display_report, sizeof(s_display_report), "render backend init failed; panel released");
    }
    else
    {
        snprintf(s_display_report, sizeof(s_display_report), "%s", display_last_error());
    }
    return false;
}

/**
 * @brief Start the QuickJS runtime with its heap in PSRAM and its stack guard set.
 *
 * @return True if the runtime started, false otherwise
 */
static bool start_runtime()
{
    const ErRuntimeConfig config = {
        .screen_scale = 1.0f, // the size comes from the engine's display
        .install_persist = ER_BOARD_HOTRELOAD != 0, // usePersistentState survives a hot reload
        .log = host_log,
        .malloc_functions = &js_heap_functions,
        .max_stack_size = JS_MAX_STACK_BYTES,
        .memory_limit = JS_MEMORY_LIMIT_BYTES,
        .gc_threshold = JS_GC_THRESHOLD_BYTES,
        .natives = native_modules,
        .native_count = native_module_count,
        .install_host_globals = network_js_install, // __erWifi and __erClock, on every context
    };
    return er_runtime_init(&config);
}

/**
 * @brief Loads and starts the app from the newer package slot, falling back to the other. With none that loads,
 *        the error screen stays up and the frame loop keeps running under it.
 *
 * @param display_ready - Whether the panel is drawing.
 * @param touch_ready - Whether touch started, so a touch can end the error screen's hold.
 */
static void load_app(bool display_ready, bool touch_ready)
{
    // the slots stay mapped: the app's assets are read in place
    ErbPackageSlots slots;
    if (!erb_package_slots_esp32_open(&slots))
    {
        ESP_LOGW(LOG_TAG, "package slots not found in the partition table");
    }

    ErSlotBoot boot;
    const bool running = er_slot_boot(&slots, &boot);
    er_slot_boot_show_error(&boot);

    const bool rejected = boot.status != ER_CONTAINER_OK;
    if (running)
    {
        snprintf(s_boot_report,
                 sizeof(s_boot_report),
                 "app running from slot %c%s; slot %c is staging%s%s%s%s",
                 'a' + boot.active,
                 boot.code != ERB_PACKAGE_SLOT_NONE ? ", with newer code from the other" : "",
                 'a' + boot.staging,
                 rejected ? "; rejected the newest: " : "",
                 rejected ? er_runtime_container_status_name(boot.status) : "",
                 boot.rejected_before ? "; its app didn't load at an earlier boot: " : "",
                 boot.rejected_before ? boot.rejected_before : "");
    }
    else
    {
        snprintf(s_boot_report,
                 sizeof(s_boot_report),
                 "no app running: %s",
                 boot.rejected == ERB_PACKAGE_SLOT_NONE ? "no slot holds one"
                                                        : er_runtime_container_status_name(boot.status));
    }
    ESP_LOGI(LOG_TAG, "%s", s_boot_report);

    // the last good app runs behind the error, so it comes down after a while or a touch
    if (display_ready && running && rejected)
    {
        fault_screen_hold(touch_ready);
    }

    if (!hot_reload_start(&slots, &boot))
    {
        ESP_LOGW(LOG_TAG, "hot reload unavailable, running the installed app only");
    }
}

/**
 * @brief Log what the boot found, once, after the console has had time to come back.
 */
static void log_boot_report()
{
    if (s_boot_reported)
    {
        return;
    }
    s_boot_reported = true;

    ESP_LOGI(LOG_TAG, "display: %s", s_display_report);
    ESP_LOGI(LOG_TAG, "%s", s_boot_report);
    ESP_LOGI(LOG_TAG,
             "render worker %s; internal RAM free %u B, PSRAM free %u B",
             s_render_worker_started ? "on core 1" : "failed, rendering on one core",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));

    // why the SIMD blend routines are off, when their self-test failed
    if (!er_esp32_lcd_pie_enabled() && er_pie_diagnostics()[0] != '\0')
    {
        ESP_LOGW(LOG_TAG, "PIE self-test: %s", er_pie_diagnostics());
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Microsecond clock for the engine's ER_PROF probes.
 */
uint32_t er_prof_now_us()
{
    return now_us();
}

/**
 * @brief The main entry point for the firmware
 */
void app_main()
{
    if (heap_caps_get_free_size(MALLOC_CAP_SPIRAM) == 0)
    {
        ESP_LOGE(LOG_TAG, "no PSRAM found: check CONFIG_SPIRAM in sdkconfig.defaults");
        return;
    }

    // frame instrumentation clock; unused unless ERUI_PERF_STATS is on
    er_perf_set_clock(now_us);

    // initialize the engine display rotation and size
    if (!er_set_display_rotation((ERDisplayRotation)ER_BOARD_ROTATION, DISPLAY_WIDTH, DISPLAY_HEIGHT))
    {
        ESP_LOGE(LOG_TAG, "display rotation failed: ER_BOARD_ROTATION must be 0, 90, 180 or 270");
        return;
    }

    // initialize the display and the backend
    const bool display_ready = start_display();

    // split each frame's raster across both cores; one core still works if this fails
    s_render_worker_started = render_worker_init();

    // initialize the touch, which shares the display's I2C bus
    const bool touch_ready = display_ready && touch_init();
    if (display_ready && !touch_ready)
    {
        ESP_LOGW(LOG_TAG, "touch init failed, input disabled: %s", touch_last_error());
    }

    // show the fault the last reset came from, if there was one
    if (display_ready)
    {
        fault_screen_show_reset_fault(touch_ready);
    }

    // start QuickJS and load the app
    native_modules_init();
    if (!start_runtime())
    {
        ESP_LOGE(LOG_TAG, "runtime init failed: PSRAM may be full");
        return;
    }
    load_app(display_ready, touch_ready);

    // start Wi-Fi last, on the internal RAM the panel and the app left; the app still runs without it
    if (!network_start())
    {
        ESP_LOGW(LOG_TAG, "wifi start failed, running offline");
    }

    // main update loop
    bool touch_down = false;
    int last_touch_x = 0;
    int last_touch_y = 0;
    uint32_t previous_ms = now_ms();
    uint32_t frame_count = 0;

    while (true)
    {
        // handle touch
        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch_ready && touch_read(&touch_x, &touch_y, &pressed))
        {
            if (pressed)
            {
                er_touch(0, touch_down ? ER_TOUCH_MOVE : ER_TOUCH_DOWN, touch_x, touch_y);
                touch_down = true;
                last_touch_x = touch_x;
                last_touch_y = touch_y;
            }
            else if (touch_down)
            {
                er_touch(0, ER_TOUCH_UP, last_touch_x, last_touch_y);
                touch_down = false;
            }
        }

        // receive a hot reload
        hot_reload_poll();

        // once the time is synced, hand the app the wall clock and the time zone
        int64_t epoch_ms = 0;
        if (network_poll(&epoch_ms))
        {
            er_runtime_set_wall_clock(epoch_ms);
            er_runtime_set_time_zone(network_utc_offset_s() / SECONDS_PER_MINUTE);
        }

        const int64_t frame_start_us = esp_timer_get_time();
        er_perf_frame_begin();
        perf_trace_frame_begin(frame_start_us);

        // post native module events, then run the app's promises and timers
        er_perf_phase_begin(ER_PERF_PHASE_JS);
        native_modules_frame(now_ms());
        er_runtime_pump();
        er_perf_phase_end(ER_PERF_PHASE_JS);
        perf_trace_phase_end(PERF_TRACE_PUMP);

        // commit; with nothing to draw it is skipped, but the overlay's numbers need every frame
        if (ERUI_PERF_OVERLAY || er_runtime_next_frame_ms() == 0U)
        {
            er_commit();
        }
        perf_trace_phase_end(PERF_TRACE_COMMIT);

        // present
        if (display_ready)
        {
            perf_overlay_frame(frame_start_us);
            er_perf_phase_begin(ER_PERF_PHASE_PRESENT);
            er_esp32_lcd_present();
            er_perf_phase_end(ER_PERF_PHASE_PRESENT);
        }
        perf_trace_phase_end(PERF_TRACE_PRESENT);

        // update time
        const uint32_t now = now_ms();
        frame_log_tick_begin();
        er_tick(now - previous_ms);
        frame_log_tick_end();
        previous_ms = now;

        // close the frame before the sleep, so its time is work time
        er_perf_frame_end();
        frame_log_report();
        perf_trace_frame_end();

        frame_count++;
        if (frame_count % LOG_WINDOW_FRAMES == 0U)
        {
            log_boot_report();
            perf_trace_log(frame_count, now);
        }

        // sleep what's left of the frame, at least one tick so the idle task runs
        const uint32_t used_ms = (uint32_t)((esp_timer_get_time() - frame_start_us) / US_PER_MS);
        perf_overlay_set_busy(used_ms * US_PER_MS);
        const uint32_t sleep_ms = used_ms >= FRAME_MS ? 0 : FRAME_MS - used_ms;
        const TickType_t ticks = pdMS_TO_TICKS(sleep_ms);
        vTaskDelay(ticks > 0 ? ticks : 1);
    }
}
