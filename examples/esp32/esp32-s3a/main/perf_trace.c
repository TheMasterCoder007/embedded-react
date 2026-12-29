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

#include "perf_trace.h"

#if ER_BOARD_PERF_DETAIL

#include <string.h>

#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"

#include "er_perf.h"
#include "esp32_lcd_backend.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

// logging
#define LOG_TAG "PERF"

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static int64_t s_phase_start_us = 0;
static uint32_t s_phase_us[PERF_TRACE_PHASES];
static uint32_t s_frames = 0;

// the JS split, summed over the frames React re-rendered on
static uint32_t s_js_us[ER_PERF_JS_COUNT];
static uint32_t s_js_frames = 0;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void perf_trace_frame_begin(int64_t frame_start_us)
{
    s_phase_start_us = frame_start_us;
    s_frames++;
}

void perf_trace_phase_end(PerfTracePhase phase)
{
    const int64_t now_us = esp_timer_get_time();
    s_phase_us[phase] += (uint32_t)(now_us - s_phase_start_us);
    s_phase_start_us = now_us;
}

void perf_trace_frame_end()
{
    // Every frame runs the pump, so averaging over idle frames too would divide an interaction's cost by however
    // long the window was quiet.
    ERPerfFrame frame;
    if (!er_perf_get_last(&frame) || frame.js_us[ER_PERF_JS_RECONCILE] + frame.js_us[ER_PERF_JS_MARSHAL] == 0U)
    {
        return;
    }

    for (int phase = 0; phase < (int)ER_PERF_JS_COUNT; phase++)
    {
        s_js_us[phase] += frame.js_us[phase];
    }
    s_js_frames++;
}

void perf_trace_log(uint32_t frame_count, uint32_t uptime_ms)
{
    if (s_frames == 0U)
    {
        return;
    }

    ESP_LOGI(LOG_TAG,
             "alive: %u frames, %u ms uptime | avg us/frame: pump=%u commit=%u present=%u | pie=%d int_free=%u",
             (unsigned)frame_count,
             (unsigned)uptime_ms,
             (unsigned)(s_phase_us[PERF_TRACE_PUMP] / s_frames),
             (unsigned)(s_phase_us[PERF_TRACE_COMMIT] / s_frames),
             (unsigned)(s_phase_us[PERF_TRACE_PRESENT] / s_frames),
             (int)er_esp32_lcd_pie_enabled(),
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL));

    if (s_js_frames > 0U)
    {
        ERPerfFrame peak;
        er_perf_get_worst(&peak);
        ESP_LOGI(LOG_TAG,
                 "JSS avg over %u render frames (of %u): D=%u R=%u M=%u C=%u us | peak frame: D=%u R=%u M=%u C=%u",
                 (unsigned)s_js_frames,
                 (unsigned)s_frames,
                 (unsigned)(s_js_us[ER_PERF_JS_DISPATCH] / s_js_frames),
                 (unsigned)(s_js_us[ER_PERF_JS_RECONCILE] / s_js_frames),
                 (unsigned)(s_js_us[ER_PERF_JS_MARSHAL] / s_js_frames),
                 (unsigned)(s_js_us[ER_PERF_JS_COMMIT] / s_js_frames),
                 (unsigned)peak.js_us[ER_PERF_JS_DISPATCH],
                 (unsigned)peak.js_us[ER_PERF_JS_RECONCILE],
                 (unsigned)peak.js_us[ER_PERF_JS_MARSHAL],
                 (unsigned)peak.js_us[ER_PERF_JS_COMMIT]);
    }

    memset(s_phase_us, 0, sizeof(s_phase_us));
    memset(s_js_us, 0, sizeof(s_js_us));
    s_frames = 0;
    s_js_frames = 0;
}

#endif // ER_BOARD_PERF_DETAIL
