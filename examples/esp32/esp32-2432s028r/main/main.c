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

/*
 * embedded-react — ESP32-2432S028R "Cheap Yellow Display" host (Flow B).
 *
 * The no-PSRAM peer of the ESP32-S3 example: NO QuickJS and no JS at runtime — exactly what fits a plain
 * ESP32-WROOM-32's internal RAM. It brings up the CYD's ST7789 SPI panel + XPT2046 touch (board.c), registers
 * the lean SPI render backend, loads the active package from its flash slot, and runs the frame loop: poll
 * touch, pump animations, commit, present, tick. The package is written separately from the firmware
 * (`embedded-react flash`), so changing the UI needs no firmware rebuild.
 *
 * See ../README.md.
 */

#include "board.h"
#include "er_error_screen.h"
#include "er_host.h"
#include "er_scene.h"
#include "erb_package_slots_esp32.h"
#include "erb_runtime.h"
#include "esp32_spi_lcd_backend.h"
#include "fault_record.h"
#include "frame_log.h"
#include "native_modules.h"

#if ER_BOARD_HOTRELOAD
#include "driver/uart.h"
#include "erb_package_reload.h"
#endif

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include <stdio.h>
#include <stdlib.h>

static const char* TAG = "embedded-react";

/** @brief The app's mutable state. A package states what it needs, and the thermostat takes under 1 KB. */
#ifndef ER_BOARD_ARENA_BYTES
#define ER_BOARD_ARENA_BYTES (4 * 1024)
#endif

static uint32_t s_arena[ER_BOARD_ARENA_BYTES / sizeof(uint32_t)];

/**
 * @brief Fonts a package may bring, one per family and size. Each takes a ERBitmapFont here; its glyph tables and
 *        bitmaps stay in flash. 0 leaves the storage out.
 */
#ifndef ER_BOARD_FONT_COUNT
#define ER_BOARD_FONT_COUNT 16
#endif

#if ER_BOARD_FONT_COUNT > 0
static ERBitmapFont s_fonts[ER_BOARD_FONT_COUNT];
static ErAssetsStorage s_font_storage = {.fonts = s_fonts, .font_count = ER_BOARD_FONT_COUNT};
#endif

/** @brief Longest a rejected package's reason or a fault stays on screen at boot; a tap ends it sooner. */
#define REJECTED_HOLD_MS 10000U

/** @brief Room for one line of erb_error_message(). */
#define ERROR_MESSAGE_BYTES 160

/** @brief Target frame period for the adaptive pacer (~60 fps); heavy frames just run as fast as work allows.
 *  Also sets the touch sample rate (one poll per frame), so a smaller value = finer drag tracking. */
#define ER_TARGET_FRAME_MS 16U

#define US_PER_MS 1000

/* A forced failure, to check the error screen on hardware: `idf.py -DER_BOARD_CRASH_TEST=1` panics 5 s after boot.
 * The error screen shows after the reset, naming it, then the app comes back and it happens again. */
#ifdef ER_BOARD_CRASH_TEST
#define CRASH_TEST_AFTER_MS 5000U

/** @brief Panics once the time has come. */
static void crash_test(uint32_t since_boot_ms)
{
    if (since_boot_ms >= CRASH_TEST_AFTER_MS)
    {
        *(volatile uint32_t*)0u = 0u;
    }
}
#endif

/** @brief Prints one line to the host: reload progress, runtime reports and the app's console.*. */
static void host_log(const char* line, void* context)
{
    (void)context;
    ESP_LOGI(TAG, "%s", line);
}

#if ER_BOARD_HOTRELOAD
/* The UART moves to the host's speed once the board is up, so the console reads at this rate from then on. Its RX ring
 * is drained as a chunk comes in, and the host waits for each reply, so nothing arrives while flash is being written.
 */
#define RELOAD_UART UART_NUM_0
#define RELOAD_UART_BAUD 460800
#define RELOAD_CHUNK_BYTES 4096U
#define RELOAD_UART_RX_BYTES 2048
#define RELOAD_READ_BYTES 128

/* How long one read waits for the next bytes of a package, and how long a silent host is waited for before the frame
 * loop runs again. */
#define RELOAD_READ_WAIT_MS 10
#define RELOAD_QUIET_MS 250

/* From the heap, once the board is up: as static data the receiver takes the RAM FreeRTOS starts its first tasks from.
 */
static ErbPackageReload* s_reload;

/** @brief Hands the receiver everything the UART has. A package part way in is waited for here, with no frame between
 *         its chunks, since the app is about to be replaced. */
static void reload_poll(void)
{
    if (!s_reload)
    {
        return;
    }
    uint8_t bytes[RELOAD_READ_BYTES];
    int64_t last_read_us = esp_timer_get_time();
    for (;;)
    {
        const bool receiving = erb_package_reload_receiving(s_reload);
        const int count =
            uart_read_bytes(RELOAD_UART, bytes, sizeof(bytes), receiving ? pdMS_TO_TICKS(RELOAD_READ_WAIT_MS) : 0);
        if (count > 0)
        {
            erb_package_reload_feed(s_reload, bytes, (size_t)count);
            last_read_us = esp_timer_get_time();
        }
        else if (!receiving || esp_timer_get_time() - last_read_us >= RELOAD_QUIET_MS * US_PER_MS)
        {
            return;
        }
    }
}
#endif

/** @brief Returns milliseconds since boot (engine-clock delta source). */
static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

/**
 * @brief Keeps the error screen up until the panel is tapped or REJECTED_HOLD_MS passes, then takes it down.
 *
 * @param[in] touch  Whether touch came up, so a tap can end it.
 */
static void hold_error_screen(bool touch)
{
    for (uint32_t waited = 0; waited < REJECTED_HOLD_MS; waited += ER_TARGET_FRAME_MS)
    {
        er_commit();
        er_esp32_spi_lcd_present();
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

/**
 * @brief Shows the fault the last reset came from, if there was one, for as long as hold_error_screen() does, and
 *        logs its record for `embedded-react decode-fault`.
 *
 * @param[in] touch  Whether touch came up, so a tap can end it.
 */
static void show_reset_fault(bool touch)
{
    static ERFaultRecord record;
    if (!fault_record_take(&record))
    {
        return;
    }
    /* The record as text first: showing it clears it. */
    static char text[ER_FAULT_TEXT_BYTES];
    er_fault_text(&record, text, sizeof(text));
    ESP_LOGE(TAG, "restarted after a fault: %s", record.reason);
    ESP_LOGE(TAG, "fault record: %s", text);
    er_fault_show_recorded(&record, BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT);
    hold_error_screen(touch);
}

/**
 * @brief Loads the active package at the panel's size. With none that loads, the error screen stays up and the
 *        frame loop keeps running under it.
 *
 * @param[in] touch  Whether touch came up.
 */
static void load_package(bool touch)
{
    ErbPackageSlots slots;
    erb_package_slots_esp32_open(&slots);

    const ErbConfig config = {
        .arena = s_arena,
        .arena_bytes = sizeof(s_arena),
#if ER_BOARD_FONT_COUNT > 0
        .fonts = &s_font_storage,
#endif
        .screen_width = BOARD_LCD_WIDTH,
        .screen_height = BOARD_LCD_HEIGHT,
        .natives = native_modules,
        .native_count = native_module_count,
        .log = host_log,
    };
    /* Math.random() gives the same numbers every boot unless it is seeded. */
    erb_seed_random(esp_random());
    ErbPackageSlotBoot boot;
    const bool running = erb_package_slots_boot(&slots, &config, &boot);
    if (boot.error.status != ERB_OK)
    {
        char message[ERROR_MESSAGE_BYTES];
        erb_error_message(&boot.error, message, sizeof(message));
        ESP_LOGE(TAG, "package not loaded: %s", message);
        erb_package_slots_show_error(&boot);
    }
    if (running)
    {
        ESP_LOGI(TAG,
                 "package running from slot %c%s; slot %c is staging",
                 'a' + boot.active,
                 boot.assets == ERB_PACKAGE_SLOT_NONE ? "" : " on the other slot's assets",
                 'a' + boot.staging);
        if (boot.rejected_before)
        {
            ESP_LOGW(TAG,
                     "the package in slot %c didn't load at an earlier boot: %s",
                     'a' + boot.staging,
                     boot.rejected_before);
        }
        if (boot.clear_failed)
        {
            ESP_LOGE(TAG, "couldn't clear the rejected package's header: the next flash may replace the last good one");
        }
        if (boot.error.status != ERB_OK)
        {
            hold_error_screen(touch);
        }
    }
#if ER_BOARD_HOTRELOAD
    ErbPackageReload* reload = malloc(sizeof(*reload));
    uint32_t* reload_buffer = malloc(ERB_PACKAGE_RELOAD_BUFFER_BYTES(RELOAD_CHUNK_BYTES));
    const bool installed =
        reload && reload_buffer && uart_driver_install(RELOAD_UART, RELOAD_UART_RX_BYTES, 0, 0, NULL, 0) == ESP_OK;
    if (installed && uart_set_baudrate(RELOAD_UART, RELOAD_UART_BAUD) == ESP_OK)
    {
        erb_package_reload_init(reload, &slots, &config, &boot, reload_buffer, RELOAD_CHUNK_BYTES, host_log, NULL);
        s_reload = reload;
        ESP_LOGI(TAG, "on-device hot reload ready, at %d baud", RELOAD_UART_BAUD);
    }
    else
    {
        if (installed)
        {
            uart_driver_delete(RELOAD_UART);
        }
        free(reload_buffer);
        free(reload);
        ESP_LOGE(TAG, "hot reload disabled: no RAM for the receiver, or the UART driver didn't start");
    }
#endif
}

/** @brief Boots the panel + engine, loads the package, then drives the frame loop. */
static void run_app(void)
{
    fault_record_install(erb_fault_record_app);
    esp_lcd_panel_handle_t panel = NULL;
    esp_lcd_panel_io_handle_t io = NULL;
    if (!board_display_init(&panel, &io))
    {
        ESP_LOGE(TAG, "display init failed — halting");
        return;
    }
    if (!er_esp32_spi_lcd_backend_init(panel, io, BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT))
    {
        ESP_LOGE(TAG, "render backend init failed (out of internal RAM?) — halting");
        return;
    }
    const bool touch = board_touch_init();
    if (!touch)
    {
        ESP_LOGW(TAG, "touch init failed — UI renders but input is disabled");
    }

    show_reset_fault(touch);
    native_modules_init();
    load_package(touch);
    frame_log_init();

    /* The software keyboard is compiled in via ERUI_ONSCREEN_KEYBOARD=1 (components/engine/CMakeLists.txt)
     * and auto-shows whenever a TextInput is focused — no runtime call needed. Customise its layout/colours
     * with er_keyboard_set_config(&config) here if desired. */
    ESP_LOGI(TAG, "free internal RAM after boot: %u bytes", (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));

    /* Frame loop. The press state machine turns XPT2046 polls into down/move/up for the engine. */
    uint32_t previous_ms = now_ms();
#ifdef ER_BOARD_CRASH_TEST
    const uint32_t boot_ms = previous_ms;
#endif
    bool touch_down = false;
    int last_touch_x = 0, last_touch_y = 0;
    while (true)
    {
        const int64_t frame_start_us = esp_timer_get_time();
        frame_log_begin();

        if (touch)
        {
            int touch_x = 0, touch_y = 0;
            bool pressed = false;
            if (board_touch_read(&touch_x, &touch_y, &pressed))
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
#if ER_BOARD_HOTRELOAD
                    if (s_reload)
                    {
                        erb_package_reload_tap(s_reload);
                    }
#endif
                }
            }
        }

        /* Nothing to draw: the commit is skipped. The ticks below still run, so the app's timers keep time. */
        if (erb_next_frame_ms() == 0U)
        {
            er_commit();
        }
        frame_log_present_begin();
        er_esp32_spi_lcd_present();
        frame_log_present_end();

        const uint32_t now = now_ms();
        const uint32_t delta_ms = now - previous_ms;
        frame_log_tick_begin();
        er_tick(delta_ms);
        erb_tick(delta_ms); /* advance the app's timers (setInterval/setTimeout); no-op if the app has none */
        frame_log_tick_end();
        previous_ms = now;
        native_modules_frame(now);
        frame_log_end();

#ifdef ER_BOARD_CRASH_TEST
        crash_test(now - boot_ms);
#endif

#if ER_BOARD_HOTRELOAD
        reload_poll();
#endif

        /* Adaptive pacing: sleep the remainder up to the target; always yield >=1 tick for the idle task. */
        const uint32_t used_ms = (uint32_t)((esp_timer_get_time() - frame_start_us) / US_PER_MS);
        const uint32_t sleep_ms = (used_ms >= ER_TARGET_FRAME_MS) ? 0U : (ER_TARGET_FRAME_MS - used_ms);
        TickType_t ticks = pdMS_TO_TICKS(sleep_ms);
        if (ticks == 0U)
        {
            ticks = 1U;
        }
        vTaskDelay(ticks);
    }
}

/** @brief IDF entry point. */
void app_main(void)
{
    ESP_LOGI(TAG, "embedded-react ESP32-2432S028R (CYD) host — Flow B (no QuickJS)");
    ESP_LOGI(TAG, "free internal RAM: %u bytes", (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
    run_app();
}
