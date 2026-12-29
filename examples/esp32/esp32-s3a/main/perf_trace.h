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

#ifndef ESP32_S3_PERF_TRACE_H
#define ESP32_S3_PERF_TRACE_H

#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// the parts of a frame the trace times, in the order the frame loop runs them
typedef enum
{
    PERF_TRACE_PUMP,
    PERF_TRACE_COMMIT,
    PERF_TRACE_PRESENT,
    PERF_TRACE_PHASES
} PerfTracePhase;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// A log line every 30 frames saying where the frame time went, and the JS part's split, for hunting a slow frame:
// `idf.py -DER_BOARD_PERF_DETAIL=1`. Without the flag these calls compile to nothing.
#if ER_BOARD_PERF_DETAIL

/**
 * @brief Start timing a frame.
 *
 * @param frame_start_us - When this frame started, from esp_timer_get_time()
 */
void perf_trace_frame_begin(int64_t frame_start_us);

/**
 * @brief End a part of the frame: its time runs from the previous part's end.
 *
 * @param phase - The part that just ended
 */
void perf_trace_phase_end(PerfTracePhase phase);

/**
 * @brief Add the frame the engine just closed to the JS split's averages. Call it after er_perf_frame_end().
 */
void perf_trace_frame_end();

/**
 * @brief Log the averages since the last call and start again.
 *
 * @param frame_count - Frames since boot
 * @param uptime_ms - Milliseconds since boot
 */
void perf_trace_log(uint32_t frame_count, uint32_t uptime_ms);

#else

static inline void perf_trace_frame_begin(int64_t frame_start_us)
{
    (void)frame_start_us;
}

static inline void perf_trace_phase_end(PerfTracePhase phase)
{
    (void)phase;
}

static inline void perf_trace_frame_end()
{
}

static inline void perf_trace_log(uint32_t frame_count, uint32_t uptime_ms)
{
    (void)frame_count;
    (void)uptime_ms;
}

#endif

#endif // ESP32_S3_PERF_TRACE_H
