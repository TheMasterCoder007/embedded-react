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
 * embedded-react — ESP32-S3 host, Phase 3 (RGB display + GT911 touch).
 *
 * The uploaded-app model (peer to the desktop demo): this firmware brings up the Waveshare 7" RGB
 * panel (board.c) + GT911 touch and the portable QuickJS host core (er_runtime, JS heap in PSRAM),
 * then loads its UI + logic as a container (app.erpkg) from the newer of two package slots, the erb_a and erb_b
 * partitions Flow B uses too — memory-mapped and verified (CRC + QuickJS-version), not embedded in the
 * firmware image. The container carries its own assets (images + fonts), read in place from the slot, so they
 * are NOT compiled in. A slot whose app doesn't load falls back to the other; with neither, an on-screen panel
 * says so and the loop keeps running (so it stays visible). If the panel fails to init, a no-op backend keeps
 * the JS stack running and logging over UART. Built with CONFIG_ER_WIFI, it also runs a WiFi station the
 * app can point at a network, and sets the app's Date.now() over SNTP (network.c).
 *
 * Install an app separately from the firmware (see ../README.md):
 *   npx embedded-react build && npx embedded-react flash --board esp32-s3
 *
 * See ../README.md.
 */

#include "board.h"
#include "er_host.h"
#include "er_perf.h" /* per-frame timing split + resource counters (feeds the overlay) */
#include "er_runtime.h"
#include "er_scene.h"
#include "er_slot_reload.h"
#include "erb_package_slots_esp32.h"
#include "esp32_lcd_backend.h"
#include "frame_log.h"
#include "host_common.h"
#include "native_modules.h" /* chip and thermometer, for the watch face */
#include "quickjs.h"        /* JSMallocFunctions (PSRAM JS heap) */

#if ER_BOARD_HOTRELOAD
#include "hotreload_usb.h" /* USB-Serial-JTAG receiver shim (this example's transport) */
#endif

#include "esp_heap_caps.h"
#include "esp_lcd_panel_ops.h"
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#if CONFIG_ER_WIFI
#include "network.h"    /* WiFi station + SNTP: the real time for Date.now() */
#include "network_js.h" /* the app's __erWifi / __erClock */
#endif

#include <stdint.h>
#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

static const char* TAG = "embedded-react";

/* QuickJS stack-overflow guard: three quarters of the main task stack (CONFIG_ESP_MAIN_TASK_STACK_SIZE),
   so deep React/QuickJS recursion is caught before it corrupts the FreeRTOS task stack. The last quarter
   holds what run_app has already used and the C frames under the deepest JS call. The default build's
   64 KB stack gives 48 KB; the WiFi build's smaller one scales it down. Raise the task stack if you hit
   "stack overflow" from JS. */
#define ER_JS_MAX_STACK (CONFIG_ESP_MAIN_TASK_STACK_SIZE / 4 * 3)

/* Hard cap on the JS heap (all of it lives in PSRAM via k_js_malloc_functions). A runaway app fails with a JS
   out-of-memory error — caught and shown on the error screen — instead of exhausting the PSRAM the
   framebuffers and engine pools share. */
#define ER_JS_MEMORY_LIMIT (4u * 1024u * 1024u)

/* Floor under QuickJS's automatic GC (0 = leave its own schedule alone). QuickJS re-derives its trigger
 * from the live set after every collection, so on a 4 MB PSRAM arena with a small live set it
 * mark-sweeps the whole object graph over the octal-SPI bus far more often than it needs to. Raising
 * this trades a higher peak heap for fewer pauses; keep it well under ER_JS_MEMORY_LIMIT. Measure
 * before setting it — the RST/PKR overlay lines show whether GC pauses are what you are actually
 * seeing. */
#define ER_JS_GC_THRESHOLD 0u

#define US_PER_MS 1000U
#define US_PER_SECOND 1000000ULL
#define SECONDS_PER_MINUTE 60
#define BYTES_PER_KB 1024U
#define PERCENT 100U

/* Under ER_BOARD_PERF_DETAIL, the alive line and the JS split are logged and averaged over this many frames. */
#define LOG_WINDOW_FRAMES 30U

/* The display verdict, kept to be logged once the console is back. */
#define DISPLAY_REPORT_BYTES 192
#define BOOT_REPORT_BYTES (ERB_PACKAGE_SLOT_REJECTION_TEXT_BYTES + 128)

/* On-device hot reload over USB-Serial-JTAG. DEV-ONLY and OFF by default — the standard dev workflow is
 * the web simulator (`npx embedded-react dev`); a project opts a board in by building with ER_BOARD_HOTRELOAD=1
 * (see CMakeLists). ER_BOARD_HOTRELOAD_MAX_BYTES sizes the PSRAM buffer a code-only save arrives in: the app's
 * bytecode, run against the resident vendor and the assets in the running slot. A save that changes the assets,
 * or bytecode larger than this, goes to the other package slot instead, so this needn't grow with the app. */
#ifndef ER_BOARD_HOTRELOAD
#define ER_BOARD_HOTRELOAD 0
#endif
#ifndef ER_BOARD_HOTRELOAD_MAX_BYTES
#define ER_BOARD_HOTRELOAD_MAX_BYTES (512 * 1024)
#endif

/*----------------------------------------------------------------------------------------------------------------------
 - QuickJS heap → PSRAM
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief PSRAM-backed calloc for the JS heap. */
static void* er_js_calloc(void* opaque, size_t count, size_t size)
{
    (void)opaque;
    return heap_caps_calloc(count, size, MALLOC_CAP_SPIRAM);
}

/** @brief PSRAM-backed malloc for the JS heap. */
static void* er_js_malloc(void* opaque, size_t size)
{
    (void)opaque;
    return heap_caps_malloc(size, MALLOC_CAP_SPIRAM);
}

/** @brief Frees a JS-heap allocation. */
static void er_js_free(void* opaque, void* pointer)
{
    (void)opaque;
    heap_caps_free(pointer);
}

/** @brief PSRAM-backed realloc for the JS heap. */
static void* er_js_realloc(void* opaque, void* pointer, size_t size)
{
    (void)opaque;
    return heap_caps_realloc(pointer, size, MALLOC_CAP_SPIRAM);
}

/** @brief Reports the usable size of a JS-heap allocation. */
static size_t er_js_usable_size(const void* pointer)
{
    return heap_caps_get_allocated_size((void*)pointer);
}

static const JSMallocFunctions k_js_malloc_functions = {
    .js_calloc = er_js_calloc,
    .js_malloc = er_js_malloc,
    .js_free = er_js_free,
    .js_realloc = er_js_realloc,
    .js_malloc_usable_size = er_js_usable_size,
};

/*----------------------------------------------------------------------------------------------------------------------
 - Host log sink (console.* + runtime errors → UART)
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief er_runtime log callback: one already-formatted line (console.* and error capture) → UART. */
static void uart_log(const char* line)
{
    ESP_LOGI("js", "%s", line);
}

/*----------------------------------------------------------------------------------------------------------------------
 - No-op render backend (display fallback)
 ---------------------------------------------------------------------------------------------------------------------*/

static void noop_fill(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    (void)argb;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}
static void noop_copy(const void* source, int stride, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)stride;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}
static void noop_blend(const void* source, int stride, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    (void)source;
    (void)stride;
    (void)alpha;
    (void)x;
    (void)y;
    (void)width;
    (void)height;
    (void)ctx;
}

/* Headless: nothing to blit into, so every other hook stays NULL. */
static const ERBackend k_noop_backend = {
    .fill_rect = noop_fill,
    .copy_rect = noop_copy,
    .blend_rect = noop_blend,
};

/*----------------------------------------------------------------------------------------------------------------------
 - App
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Returns milliseconds since boot (engine-clock delta source). */
static uint32_t now_ms(void)
{
    return (uint32_t)(esp_timer_get_time() / US_PER_MS);
}

#if ERUI_PERF_OVERLAY
/*----------------------------------------------------------------------------------------------------------------------
 - Performance overlay metrics (gathered host-side; ERUI_PERF_OVERLAY only)
 ---------------------------------------------------------------------------------------------------------------------*/

/* Engine frame diagnostics on the overlay (timing split + resource counters, er_perf.h) — a debugging
 * aid, OFF by default: the everyday overlay is just the four host lines below. Build with
 * `idf.py -DER_BOARD_PERF_DETAIL=1` to append the engine's lines; the same switch compiles the engine's
 * per-frame instrumentation in (components/engine/CMakeLists.txt keys ERUI_PERF_STATS off it), so the
 * default build also pays none of its cost. */
#ifndef ER_BOARD_PERF_DETAIL
#define ER_BOARD_PERF_DETAIL 0
#endif

/** @brief Lines this host formats itself (FPS / CPU / PSRAM / IRAM); ER_BOARD_PERF_DETAIL appends the engine's. */
#define PERF_HOST_LINES 4

/** @brief Bytes of one host line, and how often the lines refresh. */
#define PERF_LINE_BYTES 24
#define PERF_REFRESH_US 500000

static char s_perf_text[PERF_HOST_LINES][PERF_LINE_BYTES];
/* Host lines first, then the engine's frame-instrumentation lines (timing split + resource counters,
 * er_perf_overlay_lines) — those point into engine-owned static storage, so they are not copied. */
static const char* s_perf_lines[PERF_HOST_LINES + ER_PERF_OVERLAY_LINES];
static int s_perf_line_count = 0;
static uint32_t s_perf_busy_us = 0; /* the previous frame's full work time (pump+commit+present) */

/**
 * @brief Accumulates frame stats and refreshes the overlay text ~twice a second.
 *
 * CPU load is the share of wall-clock the loop spends working vs. idling in vTaskDelay (LVGL-style),
 * averaged over the window. Returns true only on the frame the text changed, so the caller redraws
 * the panel then and leaves it persistent (and the per-frame flush tight) the rest of the time.
 *
 * @param[in] frame_start_us  esp_timer timestamp captured at the top of this frame.
 *
 * @return true when the displayed metrics were just updated.
 */
static bool perf_overlay_refresh(int64_t frame_start_us)
{
    static int64_t window_start = 0;
    static uint32_t frames = 0;
    static uint64_t busy_sum = 0;

    if (window_start == 0)
    {
        window_start = frame_start_us;
    }
    frames++;
    busy_sum += s_perf_busy_us;

    const int64_t elapsed = frame_start_us - window_start;
    if (elapsed < PERF_REFRESH_US)
    {
        return false;
    }

    const uint32_t fps = (uint32_t)((uint64_t)frames * US_PER_SECOND / (uint64_t)elapsed);
    uint32_t cpu_percent = (uint32_t)(busy_sum * PERCENT / (uint64_t)elapsed);
    if (cpu_percent > PERCENT)
    {
        cpu_percent = PERCENT;
    }
    const uint32_t psram_free_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / BYTES_PER_KB);
    const uint32_t internal_free_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / BYTES_PER_KB);
    snprintf(s_perf_text[0], sizeof(s_perf_text[0]), "FPS %u", (unsigned)fps);
    snprintf(s_perf_text[1], sizeof(s_perf_text[1]), "CPU %u%%", (unsigned)cpu_percent);
    snprintf(s_perf_text[2], sizeof(s_perf_text[2]), "PSRAM %uK", (unsigned)psram_free_kb);
    snprintf(s_perf_text[3], sizeof(s_perf_text[3]), "IRAM %uK", (unsigned)internal_free_kb);
    for (int line = 0; line < PERF_HOST_LINES; line++)
    {
        s_perf_lines[line] = s_perf_text[line];
    }
#if ER_BOARD_PERF_DETAIL
    /* Append the engine's split + counters. This runs before this frame's er_perf_frame_end(), so the
     * numbers are the previous frame's — irrelevant at a 500 ms refresh, and the retained peak (the
     * "PK" lines, which is what a spike hunt actually reads) is unaffected either way. */
    s_perf_line_count = PERF_HOST_LINES + er_perf_overlay_lines(&s_perf_lines[PERF_HOST_LINES], ER_PERF_OVERLAY_LINES);
#else
    s_perf_line_count = PERF_HOST_LINES;
#endif

    frames = 0;
    busy_sum = 0;
    window_start = frame_start_us;
    return true;
}
#endif

/** @brief Microsecond clock for the engine's instrumentation (er_perf.h, and the temporary ER_PROF probes). */
uint32_t er_prof_now_us(void)
{
    return (uint32_t)esp_timer_get_time();
}

/**
 * @brief Boots the engine + er_runtime, loads the app from a package slot, then drives the frame loop.
 */
/** @brief What boot loaded, re-logged from the frame loop with the display verdict. */
static char s_boot_report[BOOT_REPORT_BYTES];

/** @brief Display verdict, re-logged from the frame loop once the USB console is back. */
static const char* s_display_report = NULL;
static char s_display_report_text[DISPLAY_REPORT_BYTES];

static void run_app(void)
{
    er_perf_set_clock(er_prof_now_us); /* frame instrumentation clock; no-op when ERUI_PERF_STATS is off */

    /* Bring up the RGB panel and draw to it; fall back to the no-op backend if it fails so the JS
       stack still runs (and logs why) over UART. */
    set_display_rotation();
    esp_lcd_panel_handle_t panel = NULL;
    const bool panel_up = board_display_init(&panel);
    const bool display = panel_up && er_esp32_lcd_backend_init(panel, ER_LCD_PIXEL_RGB565);
    if (display)
    {
        ESP_LOGI(TAG, "display backend active");
    }
    else
    {
        ESP_LOGW(TAG, "display init failed — falling back to no-op backend (headless)");
        er_set_backend(&k_noop_backend);
        if (panel_up)
        {
            /* The panel came up and the backend refused it. The panel object owns the internal DMA
               bounce buffers this board has to fight for, and the backend frees nothing on its way
               out, so nothing would ever release them. We created it, so we release it. */
            esp_lcd_panel_del(panel);
            panel = NULL;
        }
    }
    /* What is above this point may not reach the console: the host may not have the native-USB CDC
       open again after the reset yet, and at the first boot after power-up bring-up may connect it.
       Repeat the verdict from the frame loop, where the console is back. */
    if (display)
    {
        snprintf(s_display_report_text,
                 sizeof(s_display_report_text),
                 "backend active%s%s",
                 board_display_last_note()[0] ? ", " : "",
                 board_display_last_note());
    }
    else if (panel_up)
    {
        /* The panel came up — the renderer backend refused it, so the board layer has no error to
           report and asking it for one would say "no reason latched" about the wrong subsystem.
           Past tense on purpose: this line prints from the frame loop, seconds after the handle was
           deleted above, so saying the panel "is up" would send a reader looking for a live one. */
        snprintf(s_display_report_text,
                 sizeof(s_display_report_text),
                 "panel init succeeded (%s) but the renderer backend failed to attach; panel released",
                 board_display_last_note()[0] ? board_display_last_note() : "no note");
    }
    else
    {
        snprintf(s_display_report_text,
                 sizeof(s_display_report_text),
                 "%s",
                 board_display_last_error()[0] ? board_display_last_error() : "init failed (no reason latched)");
    }
    s_display_report = s_display_report_text;

#if ERUI_RENDER_WORKERS > 1
    /* Fork render passes across both CPU cores (after display init so its heap needs come first). */
    install_render_workers();
#endif

    /* No baked assets are compiled in: the app's container carries its own images + fonts and they
       are registered when it loads (er_runtime_load_container) — just like the desktop demo. */

    /* Bring up touch (shares the panel's I2C bus). Optional: the UI still renders without it. */
    const bool touch = display && board_touch_init();
    if (display && !touch)
    {
        ESP_LOGW(TAG, "touch init failed — display works but input is disabled");
    }
    if (display)
    {
        show_reset_fault(touch);
    }

    native_modules_init();

    /* Boot the portable QuickJS host core with the JS heap in PSRAM and the stack guard set. */
    const ErRuntimeConfig runtime_config = {
        .screen_scale = 1.0f, /* the size comes from the engine's display */
        /* With hot reload wired (Phase 4), install the persist store so usePersistentState survives a
           live reload — the same behavior as the desktop simulator. Off when hot reload is compiled out. */
        .install_persist = (ER_BOARD_HOTRELOAD != 0),
        .log = uart_log,
        .malloc_functions = &k_js_malloc_functions, /* JS heap → PSRAM */
        .max_stack_size = ER_JS_MAX_STACK,
        .memory_limit = ER_JS_MEMORY_LIMIT,
        .gc_threshold = ER_JS_GC_THRESHOLD,
        .natives = native_modules,
        .native_count = native_module_count,
#if CONFIG_ER_WIFI
        .install_host_globals = network_js_install, /* __erWifi / __erClock, on every context */
#endif
    };
    if (!er_runtime_init(&runtime_config))
    {
        ESP_LOGE(TAG, "er_runtime_init failed (PSRAM exhausted?)");
        return;
    }

    /* Load the UI + logic from the newer package slot, falling back to the other. On any failure, paint the
       on-screen panel and keep going — the loop below presents it and feeds the watchdog (firmware doesn't halt
       because an app is missing or bad, mirroring the desktop demo). The slots stay mapped for the process: the
       app's assets are read in place. */
    ErbPackageSlots slots;
    erb_package_slots_esp32_open(&slots);
    ErSlotBoot boot;
    const bool running = er_slot_boot(&slots, &boot);
    er_slot_boot_show_error(&boot);
    if (running)
    {
        snprintf(s_boot_report,
                 sizeof(s_boot_report),
                 "app running from slot %c%s; slot %c is staging%s%s%s%s",
                 'a' + boot.active,
                 boot.code != ERB_PACKAGE_SLOT_NONE ? ", with newer code from the other" : "",
                 'a' + boot.staging,
                 boot.status != ER_CONTAINER_OK ? "; rejected the newest: " : "",
                 boot.status != ER_CONTAINER_OK ? er_runtime_container_status_name(boot.status) : "",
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
    ESP_LOGI(TAG, "%s", s_boot_report);
    /* The last good app runs behind the error, so it comes down after a while or a tap. */
    if (display && running && boot.status != ER_CONTAINER_OK)
    {
        hold_error_screen(touch);
    }

#if ER_BOARD_HOTRELOAD
    /* Bring up the hot-reload receiver: `embedded-react dev --device <port>` sends each save over
       USB-Serial-JTAG and the frame loop swaps it in live (see below). Non-fatal if it can't start — the
       installed app still runs. */
    if (!er_hotreload_usb_start(&slots, &boot, ER_BOARD_HOTRELOAD_MAX_BYTES))
    {
        ESP_LOGW(TAG, "hot reload unavailable — running the installed app only");
    }
#endif

    /* Prove layout + paint ran by reporting the painted region of the first commit. */
    er_commit();
    if (display)
    {
        er_esp32_lcd_present(); /* push the mount's paint to the panel (engine doesn't auto-present) */
    }
    ERRect dirty = {0, 0, 0, 0};
    const bool painted = er_get_dirty_rect(&dirty);
    ESP_LOGI(
        TAG, "first commit painted=%d dirty=%d,%d %dx%d", (int)painted, dirty.x, dirty.y, dirty.width, dirty.height);
    ESP_LOGI(TAG,
             "free PSRAM after boot: %u, free internal: %u",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));

#if CONFIG_ER_WIFI
    /* Last, so the panel and the app have had their internal RAM: Wi-Fi runs on what is left. */
    const size_t internal_before_wifi = heap_caps_get_free_size(MALLOC_CAP_INTERNAL);
    if (network_start())
    {
        ESP_LOGI(TAG,
                 "wifi up: free internal %u -> %u, free PSRAM %u",
                 (unsigned)internal_before_wifi,
                 (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                 (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM));
    }
#endif

    /* Frame loop: poll touch, pump JS (promises + timers), commit, present, advance animations. */
    uint32_t previous_ms = now_ms();
    uint32_t frame = 0;
    bool touch_down = false; /* press state machine: turns GT911 snapshots into down/move/up */
    int last_touch_x = 0;
    int last_touch_y = 0;
    while (true)
    {
        /* Forward touch to the engine before pumping so a press lands in the same frame's render. */
        if (touch)
        {
            int touch_x = 0;
            int touch_y = 0;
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
                }
            }
        }

#if ER_BOARD_HOTRELOAD
        /* Take what the host sent, on THIS task (the runtime owner). A code-only save arrives over several
           frames while the old app keeps running; a whole app is waited for here, with the panel dark. */
        er_hotreload_usb_pump();
#endif

#if CONFIG_ER_WIFI
        /* Saves a network that just connected; on an NTP sync, anchors Date.now() to it, here on the task
           that owns the runtime. */
        int64_t epoch_ms = 0;
        if (network_poll(&epoch_ms))
        {
            er_runtime_set_wall_clock(epoch_ms);
            /* Each sync, so a daylight saving change is picked up too. */
            er_runtime_set_time_zone(network_utc_offset_s() / SECONDS_PER_MINUTE);
        }
#endif

        const int64_t frame_start_us = esp_timer_get_time();
        er_perf_frame_begin(); /* frame instrumentation: JS/layout/raster/present split (er_perf.h) */
        er_perf_phase_begin(ER_PERF_PHASE_JS);
        /* Native module events run their handlers at once. */
        native_modules_frame(now_ms(), er_runtime_native_post);
        er_runtime_pump(); /* drain JS promises + fire due timers */
        er_perf_phase_end(ER_PERF_PHASE_JS);
#if ER_BOARD_PERF_DETAIL
        const int64_t pump_end_us = esp_timer_get_time();
#endif
        /* Nothing to draw: the commit is skipped. The overlay's numbers need every frame. */
        if (ERUI_PERF_OVERLAY || er_runtime_next_frame_ms() == 0U)
        {
            er_commit(); /* lay out (if needed) + paint the changed region into the backend; times itself */
        }
#if ER_BOARD_PERF_DETAIL
        const int64_t commit_end_us = esp_timer_get_time();
#endif
#if ERUI_PERF_OVERLAY
        /* Refresh the overlay when the metrics change (~twice a second): only its changed lines are drawn,
           then snapshotted. The engine leaves the overlay's rect unpainted and the backend sends what
           changed as its own tight region, so the overlay costs nothing between refreshes. */
        if (display && perf_overlay_refresh(frame_start_us))
        {
            int screen_width = 0, screen_height = 0;
            er_get_display_size(&screen_width, &screen_height);
            if (!er_esp32_lcd_overlay_begin()) /* save the app dirty box; capture restores it */
            {
                er_perf_overlay_reset();
            }
            ERRect panel;
            ERRect drawn;
            er_perf_overlay_draw(screen_width, screen_height, s_perf_lines, s_perf_line_count, &panel, &drawn);
            er_esp32_lcd_overlay_capture(&panel, &drawn);
        }
#endif
        if (display)
        {
            er_perf_phase_begin(ER_PERF_PHASE_PRESENT);
            er_esp32_lcd_present(); /* flush the app region + re-composite the overlay */
            er_perf_phase_end(ER_PERF_PHASE_PRESENT);
        }
#if ER_BOARD_PERF_DETAIL
        const int64_t present_end_us = esp_timer_get_time();
#endif

        const uint32_t now = now_ms();
        frame_log_tick_begin();
        er_tick(now - previous_ms);
        frame_log_tick_end();
        previous_ms = now;

        /* Close the frame BEFORE the pacing sleep, so frame_us is work time — the same basis as the
         * CPU-load metric, and the number a frame budget is actually measured against. */
        er_perf_frame_end();
        frame_log_report();

#if ER_BOARD_PERF_DETAIL
        /* Frame-phase trace: where the frame time goes, averaged over the log window. */
        static uint32_t s_trace_pump_us = 0, s_trace_commit_us = 0, s_trace_present_us = 0, s_trace_frames = 0;
        s_trace_pump_us += (uint32_t)(pump_end_us - frame_start_us);
        s_trace_commit_us += (uint32_t)(commit_end_us - pump_end_us);
        s_trace_present_us += (uint32_t)(present_end_us - commit_end_us);
        s_trace_frames++;

        /* The JS split over the wire, so a drag can be read without a camera on the panel. Averaged
           over the frames React actually re-rendered on — every frame runs the pump, so folding the
           idle ones in would divide an interaction's cost by however long the window was quiet. */
        static uint32_t s_js_sum[ER_PERF_JS_COUNT] = {0};
        static uint32_t s_js_frames = 0;
        ERPerfFrame perf_frame;
        if (er_perf_get_last(&perf_frame)
            && (perf_frame.js_us[ER_PERF_JS_RECONCILE] + perf_frame.js_us[ER_PERF_JS_MARSHAL]) > 0U)
        {
            for (int phase = 0; phase < (int)ER_PERF_JS_COUNT; phase++)
            {
                s_js_sum[phase] += perf_frame.js_us[phase];
            }
            s_js_frames++;
        }
#endif

        if ((++frame % LOG_WINDOW_FRAMES) == 0U)
        {
            if (s_display_report)
            {
                ESP_LOGI(TAG, "display: %s", s_display_report);
                s_display_report = NULL; /* once is enough */
                ESP_LOGI(TAG, "%s", s_boot_report);
            }
#if ERUI_RENDER_WORKERS > 1
            report_render_workers();
#endif
#if defined(CONFIG_IDF_TARGET_ESP32S3)
            static int s_pie_diag_logged = 0;
            if (!s_pie_diag_logged && !er_esp32_lcd_pie_enabled())
            {
                extern const char* er_pie_diagnostics(void);
                const char* diag = er_pie_diagnostics();
                if (diag[0] != '\0')
                {
                    ESP_LOGW(TAG, "PIE self-test diag: %s", diag);
                }
                s_pie_diag_logged = 1;
            }
#endif
#if ER_BOARD_PERF_DETAIL
            ESP_LOGI(TAG,
                     "alive: %u frames, %u ms uptime | avg us/frame: pump=%u commit=%u present=%u | display=%d "
                     "pie=%d int_free=%u",
                     (unsigned)frame,
                     (unsigned)now,
                     (unsigned)(s_trace_pump_us / s_trace_frames),
                     (unsigned)(s_trace_commit_us / s_trace_frames),
                     (unsigned)(s_trace_present_us / s_trace_frames),
                     (int)display,
                     (int)er_esp32_lcd_pie_enabled(),
                     (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));
            s_trace_pump_us = s_trace_commit_us = s_trace_present_us = s_trace_frames = 0;
            if (s_js_frames)
            {
                ERPerfFrame peak;
                er_perf_get_worst(&peak);
                ESP_LOGI(
                    TAG,
                    "JSS avg over %u render frames (of 30): D=%u R=%u M=%u C=%u us | peak frame: D=%u R=%u M=%u C=%u",
                    (unsigned)s_js_frames,
                    (unsigned)(s_js_sum[ER_PERF_JS_DISPATCH] / s_js_frames),
                    (unsigned)(s_js_sum[ER_PERF_JS_RECONCILE] / s_js_frames),
                    (unsigned)(s_js_sum[ER_PERF_JS_MARSHAL] / s_js_frames),
                    (unsigned)(s_js_sum[ER_PERF_JS_COMMIT] / s_js_frames),
                    (unsigned)peak.js_us[ER_PERF_JS_DISPATCH],
                    (unsigned)peak.js_us[ER_PERF_JS_RECONCILE],
                    (unsigned)peak.js_us[ER_PERF_JS_MARSHAL],
                    (unsigned)peak.js_us[ER_PERF_JS_COMMIT]);
                memset(s_js_sum, 0, sizeof(s_js_sum));
                s_js_frames = 0;
            }
#endif
        }

        /* Adaptive pacing: sleep only the remainder up to ER_TARGET_FRAME_MS so heavy frames are not
           taxed by a fixed delay (the old fixed 16 ms was ~10 ms at 100 Hz ticks — pure overhead on a
           30 ms frame). Always block at least one tick so the idle task runs (watchdog); that floor is
           10 ms at 100 Hz but 1 ms at 1000 Hz, which is why sdkconfig.defaults sets CONFIG_FREERTOS_HZ. */
        const uint32_t used_ms = (uint32_t)((esp_timer_get_time() - frame_start_us) / US_PER_MS);
#if ERUI_PERF_OVERLAY
        s_perf_busy_us = used_ms * US_PER_MS; /* work time (excl. sleep) for the CPU-load metric */
#endif
        const uint32_t sleep_ms = (used_ms >= ER_TARGET_FRAME_MS) ? 0U : (ER_TARGET_FRAME_MS - used_ms);
        TickType_t sleep_ticks = pdMS_TO_TICKS(sleep_ms);
        if (sleep_ticks == 0U)
        {
            sleep_ticks = 1U; /* always yield >= 1 tick so the idle task is fed */
        }
        vTaskDelay(sleep_ticks);
    }
}

/** @brief IDF entry point. */
void app_main(void)
{
    ESP_LOGI(TAG, "embedded-react ESP32-S3 host — Phase 2 (RGB display)");
    ESP_LOGI(TAG,
             "PSRAM free: %u bytes, internal free: %u bytes",
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_SPIRAM),
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));

    if (heap_caps_get_free_size(MALLOC_CAP_SPIRAM) == 0)
    {
        ESP_LOGE(TAG, "no PSRAM detected — check CONFIG_SPIRAM in sdkconfig.defaults");
        return;
    }

    run_app();
}
