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

#include "esp_log.h"
#include "esp_timer.h"

#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "er_scene.h"
#include "erb_package_slots_esp32.h"
#include "erb_runtime.h"
#include "esp32_lcd_backend.h"
#include "native_renderer.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define FRAME_MS 16 // ~60 Hz, the panel's refresh

// logging
#define LOG_TAG "MAIN"

// embedded-react arena and storage
#define ERB_ARENA_BYTES (32 * 1024)
#define ERB_FONT_COUNT 16
#define ERROR_MESSAGE_BYTES 160

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

// embedded-react arena and storage
static uint32_t s_arena[ERB_ARENA_BYTES / sizeof(uint32_t)];
static BitmapFont s_fonts[ERB_FONT_COUNT];
static ErAssetsStorage s_font_storage = {.fonts = s_fonts, .font_count = ERB_FONT_COUNT};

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
 */
static void load_package()
{
    ErbPackageSlots slots;
    if (!erb_package_slots_esp32_open(&slots))
    {
        ESP_LOGW(LOG_TAG, "package slots not found in the partition table");
    }

    const ErbConfig config = {
        .arena = s_arena,
        .arena_bytes = sizeof(s_arena),
        .fonts = &s_font_storage,
        .log = host_log,
    };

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
        ESP_LOGI(LOG_TAG, "package running from slot %c", 'a' + boot.active);
    }
    else
    {
        ESP_LOGW(LOG_TAG, "no package running");
    }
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
    if (!er_esp32_lcd_backend_init_dsi(panel, ER_LCD_PIXEL_RGB888))
    {
        ESP_LOGE(LOG_TAG, "render backend init failed");
        return;
    }

    // initialize the touch
    esp_lcd_touch_handle_t touch = nullptr;
    if (!touch_init(&touch))
    {
        ESP_LOGW(LOG_TAG, "touch init failed, input disabled: %s", touch_last_error());
    }

    // load the package
    load_package();

    // main update loop
    bool touch_down = false;
    int last_touch_x = 0;
    int last_touch_y = 0;
    bool backlight_on = false;
    uint32_t previous_ms = now_ms();

    while (1)
    {
        // handle touch
        int touch_x = 0;
        int touch_y = 0;
        bool pressed = false;
        if (touch != nullptr && touch_read(touch, &touch_x, &touch_y, &pressed))
        {
            if (pressed)
            {
                embedded_renderer_touch(0, touch_down ? ER_TOUCH_MOVE : ER_TOUCH_DOWN, touch_x, touch_y);
                touch_down = true;
                last_touch_x = touch_x;
                last_touch_y = touch_y;
            }
            else if (touch_down)
            {
                embedded_renderer_touch(0, ER_TOUCH_UP, last_touch_x, last_touch_y);
                touch_down = false;
            }
        }

        // update time
        const uint32_t now = now_ms();
        const uint32_t delta_ms = now - previous_ms;
        previous_ms = now;
        embedded_renderer_tick(delta_ms);
        erb_tick(delta_ms);

        // commit and present
        er_commit();
        er_esp32_lcd_present();

        // backlight
        if (!backlight_on)
        {
            display_set_backlight(100);
            backlight_on = true;
        }

        // sleep what's left of the frame, at least one tick so the idle task runs
        const uint32_t used_ms = now_ms() - now;
        const uint32_t sleep_ms = used_ms >= FRAME_MS ? 0 : FRAME_MS - used_ms;
        const TickType_t ticks = pdMS_TO_TICKS(sleep_ms);
        vTaskDelay(ticks > 0 ? ticks : 1);
    }
}