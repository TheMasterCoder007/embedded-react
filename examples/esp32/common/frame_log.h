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

#ifndef EMBEDDED_REACT_EXAMPLE_FRAME_LOG_H
#define EMBEDDED_REACT_EXAMPLE_FRAME_LOG_H

/*
 * Frame timing log: one line for each frame that drew, saying where its time went.
 *
 *   idf.py -DER_BOARD_FRAME_LOG=1        tick, layout, measure, render, buffer sync and present
 *   idf.py -DER_BOARD_FRAME_LOG_BLITS=1  the same, with the backend's draw calls timed apart from render
 *
 * Timing the draw calls reads the clock twice a call, about 1 us a read, so it has its own flag. With both
 * flags off the calls below compile to nothing.
 *
 * All times are microseconds. The frame time runs from frame_log_begin() to frame_log_end() and holds every
 * part, the tick included. `measure` is the pass that works out what to repaint, `dirty` the pixels that
 * needed repainting and `written` the pixels sent to the backend for them.
 */

#ifndef ER_BOARD_FRAME_LOG
#define ER_BOARD_FRAME_LOG 0
#endif
#ifndef ER_BOARD_FRAME_LOG_BLITS
#define ER_BOARD_FRAME_LOG_BLITS 0
#endif

#if ER_BOARD_FRAME_LOG || ER_BOARD_FRAME_LOG_BLITS

#include "er_perf.h"

#include "esp_log.h"
#include "esp_timer.h"

#include <stdint.h>
#include <stdio.h>

#define FRAME_LOG_FIELD_BYTES 24

static uint32_t s_frame_log_tick_start_us;
static uint32_t s_frame_log_tick_us;

static inline uint32_t frame_log_now_us(void)
{
    return (uint32_t)esp_timer_get_time();
}

/** @brief Gives the engine's frame instrumentation its clock. Call once, before the frame loop. */
static inline void frame_log_init(void)
{
    er_perf_set_clock(frame_log_now_us);
}

/** @brief Opens the frame, at the top of the loop. */
static inline void frame_log_begin(void)
{
    er_perf_frame_begin();
}

static inline void frame_log_present_begin(void)
{
    er_perf_phase_begin(ER_PERF_PHASE_PRESENT);
}

static inline void frame_log_present_end(void)
{
    er_perf_phase_end(ER_PERF_PHASE_PRESENT);
}

static inline void frame_log_tick_begin(void)
{
    s_frame_log_tick_start_us = frame_log_now_us();
}

static inline void frame_log_tick_end(void)
{
    s_frame_log_tick_us += frame_log_now_us() - s_frame_log_tick_start_us;
}

/** @brief Logs the frame the engine closed last, if it drew anything. */
static inline void frame_log_report(void)
{
    const uint32_t tick_us = s_frame_log_tick_us;
    s_frame_log_tick_us = 0U;

    ERPerfFrame frame;
    if (!er_perf_get_last(&frame) || frame.dirty_pixels == 0U)
    {
        return;
    }

    /* Only a host that runs JavaScript has a js part. */
    char js_field[FRAME_LOG_FIELD_BYTES] = "";
    if (frame.phase_us[ER_PERF_PHASE_JS] > 0U)
    {
        snprintf(js_field, sizeof(js_field), " js=%u", (unsigned)frame.phase_us[ER_PERF_PHASE_JS]);
    }
    /* Without the blits flag the draw calls are not timed, and render holds their time. */
    uint32_t render_us = frame.raster_us[ER_PERF_RASTER_RENDER];
    char blit_field[FRAME_LOG_FIELD_BYTES] = "";
#if ER_BOARD_FRAME_LOG_BLITS
    snprintf(blit_field, sizeof(blit_field), " blit=%u", (unsigned)frame.raster_us[ER_PERF_RASTER_BLIT]);
#else
    render_us += frame.raster_us[ER_PERF_RASTER_BLIT]; /* a banded backend's flushes */
#endif

    ESP_LOGI("frame",
             "%u us:%s tick=%u layout=%u measure=%u render=%u%s sync=%u present=%u | dirty=%u written=%u px",
             (unsigned)frame.frame_us,
             js_field,
             (unsigned)tick_us,
             (unsigned)frame.phase_us[ER_PERF_PHASE_LAYOUT],
             (unsigned)frame.raster_us[ER_PERF_RASTER_PREPASS],
             (unsigned)render_us,
             blit_field,
             (unsigned)frame.raster_us[ER_PERF_RASTER_SYNC],
             (unsigned)frame.phase_us[ER_PERF_PHASE_PRESENT],
             (unsigned)frame.dirty_pixels,
             (unsigned)frame.blit_pixels);
}

/** @brief Closes the frame and logs it, after the last of the frame's work and before the pacing sleep. */
static inline void frame_log_end(void)
{
    er_perf_frame_end();
    frame_log_report();
}

#else

#define frame_log_init() ((void)0)
#define frame_log_begin() ((void)0)
#define frame_log_present_begin() ((void)0)
#define frame_log_present_end() ((void)0)
#define frame_log_tick_begin() ((void)0)
#define frame_log_tick_end() ((void)0)
#define frame_log_report() ((void)0)
#define frame_log_end() ((void)0)

#endif

#endif
