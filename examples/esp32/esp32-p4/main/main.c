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
#include "network.h"
#include "native_modules.h"
#include "render_worker.h"
#include "fault_screen.h"
#include "hot_reload.h"
#include "frame_log.h"

#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "er_scene.h"
#include "erb_package_slots_esp32.h"
#include "erb_runtime.h"
#include "esp32_dsi_backend.h"
#include "er_host.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define FRAME_MS 16 // ~60 Hz, the panel's refresh

// logging
#define LOG_TAG "MAIN"

// embedded-react arena and storage
#ifndef ER_BOARD_ARENA_BYTES
#define ER_BOARD_ARENA_BYTES (32 * 1024)
#endif
#ifndef ER_BOARD_FONT_COUNT
#define ER_BOARD_FONT_COUNT 16
#endif
#define ERROR_MESSAGE_BYTES 160

// time zone
#define TIME_ZONE_CHECK_MS 1000U
#define SECONDS_PER_MINUTE 60

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

// embedded-react arena and storage
static uint32_t s_arena[ER_BOARD_ARENA_BYTES / sizeof(uint32_t)];
#if ER_BOARD_FONT_COUNT > 0
static ERBitmapFont s_fonts[ER_BOARD_FONT_COUNT];
static ErAssetsStorage s_font_storage = {.fonts = s_fonts, .font_count = ER_BOARD_FONT_COUNT};
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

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
 * @brief Loads and starts the configured package from available package slots.
 *
 * Opens the ESP32 package slot table, prepares the runtime configuration with
 * arena memory, font storage, and logging callback, then attempts to boot the
 * active package slot. Any boot error is converted to a readable message,
 * logged, and displayed through the package slot error handler. The final boot
 * state is logged, including the active slot when a package is running.
 *
 * @param touch - The touch handle, or nullptr when touch failed to start.
 */
static void load_package(esp_lcd_touch_handle_t touch)
{
    ErbPackageSlots slots;
    const bool slots_found = erb_package_slots_esp32_open(&slots);
    if (!slots_found)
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
    if (boot.error.status != ERB_OK)
    {
        char message[ERROR_MESSAGE_BYTES] = "";
        erb_error_message(&boot.error, message, sizeof(message));
        ESP_LOGE(LOG_TAG, "package: %s", message);
        erb_package_slots_show_error(&boot);
    }

    if (running)
    {
        ESP_LOGI(LOG_TAG,
                 "package running from slot %c%s",
                 'a' + boot.active,
                 boot.assets == ERB_PACKAGE_SLOT_NONE ? "" : " on the other slot's assets");

        if (boot.error.status != ERB_OK)
        {
            fault_screen_hold(touch);
        }
    }
    else
    {
        ESP_LOGW(LOG_TAG, "no package running");
    }

    // start it even without slots, since the frame loop polls it; it refuses a package it has nowhere to write
    hot_reload_start(&slots, &config, &boot);
}

/**
 * @brief Milliseconds since boot.
 */
static uint32_t now_ms()
{
    return (uint32_t)(esp_timer_get_time() / 1000);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief The main entry point for the firmware
 */
void app_main()
{
    // initialize the engine display rotation and size
    if (!er_set_display_rotation(ER_ROTATION_0, DISPLAY_WIDTH, DISPLAY_HEIGHT))
    {
        ESP_LOGE(LOG_TAG, "display rotation failed");
        return;
    }

    // initialize the display
    esp_lcd_panel_handle_t panel = nullptr;
    if (!display_init(&panel))
    {
        ESP_LOGE(LOG_TAG, "display init failed: %s", display_last_error());
        return;
    }

    // initialize the backend
    if (!er_esp32_dsi_backend_init(panel))
    {
        ESP_LOGE(LOG_TAG, "render backend init failed");
        return;
    }

    // split each frame's raster across both cores; one core still works if this fails
    if (!render_worker_init())
    {
        ESP_LOGW(LOG_TAG, "render worker failed, rendering on one core");
    }

    // initialize the touch
    esp_lcd_touch_handle_t touch = nullptr;
    if (!touch_init(&touch))
    {
        ESP_LOGW(LOG_TAG, "touch init failed, input disabled: %s", touch_last_error());
    }

    // initialize the native modules
    native_modules_init();

    // load the package
    load_package(touch);

    // start Wi-Fi; the app still runs without it
    if (!network_start())
    {
        ESP_LOGW(LOG_TAG, "wifi start failed, running offline");
    }

    // main update loop
    bool touch_down = false;
    int last_touch_x = 0;
    int last_touch_y = 0;
    bool backlight_on = false;
    uint32_t previous_ms = now_ms();
    uint32_t time_zone_checked_ms = previous_ms;
    frame_log_init();

    while (1)
    {
        frame_log_begin();

        // handle touch
        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch != nullptr && touch_read(touch, &touch_x, &touch_y, &pressed))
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

        // receive a hot reload
        hot_reload_poll();

        // once the time is synced, hand the app the wall clock
        int64_t epoch_ms = 0;
        if (network_poll(&epoch_ms))
        {
            erb_set_wall_clock(epoch_ms);
        }

        // hand the app the time zone: the app can change it, and daylight saving moves it
        if (now_ms() - time_zone_checked_ms >= TIME_ZONE_CHECK_MS)
        {
            time_zone_checked_ms = now_ms();
            erb_set_time_zone(network_utc_offset_s() / SECONDS_PER_MINUTE);
        }

        // post Wi-Fi status changes and scan results to the app
        native_modules_frame();

        // update time
        const uint32_t now = now_ms();
        const uint32_t delta_ms = now - previous_ms;
        previous_ms = now;
        frame_log_tick_begin();
        er_tick(delta_ms);
        erb_tick(delta_ms);
        frame_log_tick_end();

        // commit and present; with nothing to draw the commit is skipped
        if (erb_next_frame_ms() == 0U)
        {
            er_commit();
        }
        frame_log_present_begin();
        er_esp32_dsi_present();
        frame_log_present_end();
        frame_log_end();

        // backlight
        if (!backlight_on)
        {
            native_modules_backlight_on();
            backlight_on = true;
        }

        // sleep what's left of the frame, at least one tick so the idle task runs
        const uint32_t used_ms = now_ms() - now;
        const uint32_t sleep_ms = used_ms >= FRAME_MS ? 0 : FRAME_MS - used_ms;
        const TickType_t ticks = pdMS_TO_TICKS(sleep_ms);
        vTaskDelay(ticks > 0 ? ticks : 1);
    }
}