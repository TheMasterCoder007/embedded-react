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
#include "fault_record.h"
#include "fault_screen.h"
#include "frame_log.h"
#include "hot_reload.h"
#include "native_modules.h"
#include "network.h"
#include "render_worker.h"
#include "touch.h"

#include "esp_attr.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "er_host.h"
#include "er_scene.h"
#include "erb_package_slots_esp32.h"
#include "erb_runtime.h"
#include "esp32_lcd_backend.h"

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

// embedded-react arena and storage
#ifndef ER_BOARD_ARENA_BYTES
#define ER_BOARD_ARENA_BYTES (32 * 1024)
#endif
#ifndef ER_BOARD_FONT_COUNT
#define ER_BOARD_FONT_COUNT 64
#endif
#define ERROR_MESSAGE_BYTES 160

// The console may be away while the package loads, so what the boot found is logged from the frame loop.
#define BOOT_REPORT_AFTER_MS 3000U
#define BOOT_REPORT_BYTES (ERB_PACKAGE_SLOT_REJECTION_TEXT_BYTES + 96)

// errors
#define DISPLAY_FAILED_REPEAT_MS 2000U

// time
#define US_PER_MS 1000
#define TIME_ZONE_CHECK_MS 1000U
#define SECONDS_PER_MINUTE 60

// A forced failure, to check the error screen on hardware: `idf.py -DER_BOARD_CRASH_TEST=1` panics 5 s after boot
// and =2 hangs, which the task watchdog turns into a reset.
#define CRASH_TEST_AFTER_MS 5000U
#define CRASH_TEST_PANIC 1
#define CRASH_TEST_HANG 2

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

// embedded-react arena and storage, both in PSRAM; the VM measured no slower with the arena there
static EXT_RAM_BSS_ATTR uint32_t s_arena[ER_BOARD_ARENA_BYTES / sizeof(uint32_t)];
#if ER_BOARD_FONT_COUNT > 0
static EXT_RAM_BSS_ATTR ERBitmapFont s_fonts[ER_BOARD_FONT_COUNT];
static ErAssetsStorage s_font_storage = {.fonts = s_fonts, .font_count = ER_BOARD_FONT_COUNT};
#endif

// boot report
static char s_boot_report[BOOT_REPORT_BYTES];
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
 * @brief Used by the runtime to log messages.
 *
 * @param line - The message to log.
 * @param context - context pointer, unused.
 */
static void host_log(const char* line, void* context)
{
    (void)context;
    ESP_LOGI(LOG_TAG, "%s", line);
}

/**
 * @brief Fail the way ER_BOARD_CRASH_TEST asks, once the time has come.
 *
 * @param since_boot_ms - Milliseconds since the frame loop started
 */
static void crash_test(uint32_t since_boot_ms)
{
#ifdef ER_BOARD_CRASH_TEST
    if (since_boot_ms < CRASH_TEST_AFTER_MS)
    {
        return;
    }
#if ER_BOARD_CRASH_TEST == CRASH_TEST_PANIC
    *(volatile uint32_t*)0U = 0U;
#elif ER_BOARD_CRASH_TEST == CRASH_TEST_HANG
    while (true)
    {
    }
#endif
#else
    (void)since_boot_ms;
#endif
}

/**
 * @brief Log what the boot found, once, after the console has had time to come back.
 */
static void log_boot_report()
{
    if (s_boot_report[0] == '\0')
    {
        return;
    }

    ESP_LOGI(LOG_TAG, "%s", s_boot_report);
    ESP_LOGI(LOG_TAG,
             "panel: %s; render worker %s; internal RAM free %u B, largest block %u B",
             display_last_note(),
             s_render_worker_started ? "on core 1" : "failed, rendering on one core",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    s_boot_report[0] = '\0';
}

/**
 * @brief Loads and starts the active package from the package slots, at the panel's size. With none that loads,
 *        the error screen stays up and the frame loop keeps running under it.
 *
 * @param touch_ready - Whether touch started, so a touch can end the error screen's hold.
 */
static void load_package(bool touch_ready)
{
    ErbPackageSlots slots;
    if (!erb_package_slots_esp32_open(&slots))
    {
        ESP_LOGW(LOG_TAG, "package slots not found in the partition table");
    }

    const ErbConfig config = {
        .arena = s_arena,
        .arena_bytes = sizeof(s_arena),
#if ER_BOARD_FONT_COUNT > 0
        .fonts = &s_font_storage,
#endif
        .log = host_log,
        .natives = native_modules,
        .native_count = native_module_count,
    };

    // Math.random() gives the same numbers every boot unless it is seeded
    erb_seed_random(esp_random());

    ErbPackageSlotBoot boot;
    const bool running = erb_package_slots_boot(&slots, &config, &boot);
    char message[ERROR_MESSAGE_BYTES] = "";
    if (boot.error.status != ERB_OK)
    {
        erb_error_message(&boot.error, message, sizeof(message));
        ESP_LOGE(LOG_TAG, "package: %s", message);
        erb_package_slots_show_error(&boot);
    }

    if (running)
    {
        snprintf(s_boot_report,
                 sizeof(s_boot_report),
                 "package running from slot %c%s; slot %c is staging%s%s%s%s%s",
                 'a' + boot.active,
                 boot.assets == ERB_PACKAGE_SLOT_NONE ? "" : " on the other slot's assets",
                 'a' + boot.staging,
                 message[0] ? "; rejected the newest: " : "",
                 message,
                 boot.clear_failed ? "; couldn't clear its header" : "",
                 boot.rejected_before ? "; its package didn't load at an earlier boot: " : "",
                 boot.rejected_before ? boot.rejected_before : "");

        if (boot.error.status != ERB_OK)
        {
            fault_screen_hold(touch_ready);
        }
    }
    else
    {
        snprintf(s_boot_report, sizeof(s_boot_report), "no package running: %s", message);
    }

    // start it even without a package, since the frame loop polls it
    hot_reload_start(&slots, &config, &boot);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief The main entry point for the firmware
 */
void app_main()
{
    // keep a panic's record for the next boot's error screen
    fault_record_install(erb_fault_record_app);

    // initialize the engine display rotation and size
    if (!er_set_display_rotation((ERDisplayRotation)ER_BOARD_ROTATION, DISPLAY_WIDTH, DISPLAY_HEIGHT))
    {
        ESP_LOGE(LOG_TAG, "display rotation failed: ER_BOARD_ROTATION must be 0, 90, 180 or 270");
        return;
    }

    // initialize the display and the backend
    esp_lcd_panel_handle_t panel = nullptr;
    const bool panel_ready = display_init(&panel);
    if (!panel_ready || !er_esp32_lcd_backend_init(panel, ER_LCD_PIXEL_RGB565))
    {
        // say so until someone reads the log: the console may not be back yet
        while (true)
        {
            ESP_LOGE(LOG_TAG,
                     "display init failed: %s",
                     panel_ready ? "render backend init failed" : display_last_error());
            vTaskDelay(pdMS_TO_TICKS(DISPLAY_FAILED_REPEAT_MS));
        }
    }

    // split each frame's raster across both cores; one core still works if this fails
    s_render_worker_started = render_worker_init();

    // initialize the touch
    const bool touch_ready = touch_init();
    if (!touch_ready)
    {
        ESP_LOGW(LOG_TAG, "touch init failed, input disabled: %s", touch_last_error());
    }

    // show the fault the last reset came from, if there was one
    fault_screen_show_reset_fault(touch_ready);

    // load the package
    native_modules_init();
    load_package(touch_ready);

    // start Wi-Fi last, on the internal RAM the panel and the package left; the app still runs without it
    if (!network_start())
    {
        ESP_LOGW(LOG_TAG, "wifi start failed, running offline");
    }

    // main update loop
    bool touch_down = false;
    int last_touch_x = 0;
    int last_touch_y = 0;
    const uint32_t boot_ms = now_ms();
    uint32_t previous_ms = boot_ms;
    uint32_t time_zone_checked_ms = boot_ms;
    frame_log_init();

    while (true)
    {
        const uint32_t frame_start_ms = now_ms();
        frame_log_begin();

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

                // a tap clears a rejected package's error screen
                hot_reload_tap();
            }
        }

        // commit and present; with nothing to draw the commit is skipped
        if (erb_next_frame_ms() == 0U)
        {
            er_commit();
        }
        frame_log_present_begin();
        er_esp32_lcd_present();
        frame_log_present_end();

        // once the time is synced, hand the app the wall clock
        int64_t epoch_ms = 0;
        if (network_poll(&epoch_ms))
        {
            erb_set_wall_clock(epoch_ms);
        }

        // hand the app the time zone: the app can change it, and daylight saving moves it
        const uint32_t now = now_ms();
        if (now - time_zone_checked_ms >= TIME_ZONE_CHECK_MS)
        {
            time_zone_checked_ms = now;
            erb_set_time_zone(network_utc_offset_s() / SECONDS_PER_MINUTE);
        }

        // update time
        const uint32_t delta_ms = now - previous_ms;
        previous_ms = now;
        frame_log_tick_begin();
        er_tick(delta_ms);
        erb_tick(delta_ms);
        frame_log_tick_end();

        // post the chip's second, a temperature reading, Wi-Fi status changes and scan results to the app
        native_modules_frame(now);
        frame_log_end();

        // receive a hot reload
        hot_reload_poll();

        if (now - boot_ms >= BOOT_REPORT_AFTER_MS)
        {
            log_boot_report();
        }
        crash_test(now - boot_ms);

        // sleep what's left of the frame, at least one tick so the idle task runs
        const uint32_t used_ms = now_ms() - frame_start_ms;
        const uint32_t sleep_ms = used_ms >= FRAME_MS ? 0 : FRAME_MS - used_ms;
        const TickType_t ticks = pdMS_TO_TICKS(sleep_ms);
        vTaskDelay(ticks > 0 ? ticks : 1);
    }
}
