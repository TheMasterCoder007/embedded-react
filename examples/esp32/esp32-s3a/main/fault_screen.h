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

#ifndef ESP32_S3_FAULT_SCREEN_H
#define ESP32_S3_FAULT_SCREEN_H

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Keep the error screen up until the panel is touched or the hold time ends, then hide it.
 *
 * @param touch_ready - Whether touch started, so a touch can end the hold
 */
void fault_screen_hold(bool touch_ready);

/**
 * @brief Show the fault the last reset came from, if there was one, then log its record for
 *        `embedded-react decode-fault`.
 *
 * @param touch_ready - Whether touch started, so a touch can end the hold
 */
void fault_screen_show_reset_fault(bool touch_ready);

#endif // ESP32_S3_FAULT_SCREEN_H
