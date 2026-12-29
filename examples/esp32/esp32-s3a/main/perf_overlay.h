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

#ifndef ESP32_S3_PERF_OVERLAY_H
#define ESP32_S3_PERF_OVERLAY_H

#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// The on-panel metrics (FPS, CPU, free PSRAM and free internal RAM), bottom right. `idf.py -DERUI_PERF_OVERLAY=0`
// compiles them out, and these calls with them. `-DER_BOARD_PERF_DETAIL=1` adds the engine's frame timings.
#if ERUI_PERF_OVERLAY

/**
 * @brief Count the frame, and about twice a second draw the metrics that changed. Call it once per frame, after
 *        the commit and before the present.
 *
 * @param frame_start_us - When this frame started, from esp_timer_get_time()
 */
void perf_overlay_frame(int64_t frame_start_us);

/**
 * @brief Record how long the frame's work took, which the CPU metric is the share of. Call it before the frame's
 *        sleep.
 *
 * @param busy_us - Microseconds from the frame's start to the end of its work
 */
void perf_overlay_set_busy(uint32_t busy_us);

#else

static inline void perf_overlay_frame(int64_t frame_start_us)
{
    (void)frame_start_us;
}

static inline void perf_overlay_set_busy(uint32_t busy_us)
{
    (void)busy_us;
}

#endif

#endif // ESP32_S3_PERF_OVERLAY_H
