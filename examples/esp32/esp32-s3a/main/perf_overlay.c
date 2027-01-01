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

#include "perf_overlay.h"

#if ERUI_PERF_OVERLAY

#include <stdio.h>

#include "esp_heap_caps.h"

#include "er_perf.h"
#include "er_scene.h"
#include "esp32_lcd_backend.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// the lines this host formats itself; ER_BOARD_PERF_DETAIL adds the engine's after them
#define HOST_LINES 4
#define LINE_BYTES 24
#define REFRESH_US 500000

#define US_PER_SECOND 1000000ULL
#define BYTES_PER_KB 1024U
#define PERCENT 100U

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static char s_text[HOST_LINES][LINE_BYTES];
static const char* s_lines[HOST_LINES + ER_PERF_OVERLAY_LINES];
static int s_line_count = 0;

// the window the metrics are averaged over
static int64_t s_window_start_us = 0;
static uint32_t s_window_frames = 0;
static uint64_t s_window_busy_us = 0;
static uint32_t s_last_busy_us = 0;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Count the frame and format the metrics when the window ends.
 *
 * @param frame_start_us - When this frame started
 * @return True when the lines were just updated, false otherwise
 */
static bool refresh_lines(int64_t frame_start_us)
{
    if (s_window_start_us == 0)
    {
        s_window_start_us = frame_start_us;
    }
    s_window_frames++;
    s_window_busy_us += s_last_busy_us;

    const int64_t elapsed_us = frame_start_us - s_window_start_us;
    if (elapsed_us < REFRESH_US)
    {
        return false;
    }

    // CPU is the share of the window the loop spent working instead of sleeping
    const uint32_t fps = (uint32_t)((uint64_t)s_window_frames * US_PER_SECOND / (uint64_t)elapsed_us);
    uint32_t cpu_percent = (uint32_t)(s_window_busy_us * PERCENT / (uint64_t)elapsed_us);
    if (cpu_percent > PERCENT)
    {
        cpu_percent = PERCENT;
    }
    const uint32_t psram_free_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_SPIRAM) / BYTES_PER_KB);
    const uint32_t internal_free_kb = (uint32_t)(heap_caps_get_free_size(MALLOC_CAP_INTERNAL) / BYTES_PER_KB);

    snprintf(s_text[0], LINE_BYTES, "FPS %u", (unsigned)fps);
    snprintf(s_text[1], LINE_BYTES, "CPU %u%%", (unsigned)cpu_percent);
    snprintf(s_text[2], LINE_BYTES, "PSRAM %uK", (unsigned)psram_free_kb);
    snprintf(s_text[3], LINE_BYTES, "IRAM %uK", (unsigned)internal_free_kb);
    for (int line = 0; line < HOST_LINES; line++)
    {
        s_lines[line] = s_text[line];
    }
    s_line_count = HOST_LINES;

#if ER_BOARD_PERF_DETAIL
    // the engine's lines point into its own storage, so they are not copied
    s_line_count += er_perf_overlay_lines(&s_lines[HOST_LINES], ER_PERF_OVERLAY_LINES);
#endif

    s_window_frames = 0;
    s_window_busy_us = 0;
    s_window_start_us = frame_start_us;
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void perf_overlay_frame(int64_t frame_start_us)
{
    if (!refresh_lines(frame_start_us))
    {
        return;
    }

    int screen_width = 0;
    int screen_height = 0;
    er_get_display_size(&screen_width, &screen_height);

    // The engine leaves the overlay's rectangle unpainted and the backend keeps what is drawn here, so the
    // overlay costs nothing between refreshes.
    if (!er_esp32_lcd_overlay_begin())
    {
        er_perf_overlay_reset();
    }
    ERRect panel;
    ERRect drawn;
    er_perf_overlay_draw(screen_width, screen_height, s_lines, s_line_count, &panel, &drawn);
    er_esp32_lcd_overlay_capture(&panel, &drawn);
}

void perf_overlay_set_busy(uint32_t busy_us)
{
    s_last_busy_us = busy_us;
}

#endif // ERUI_PERF_OVERLAY
