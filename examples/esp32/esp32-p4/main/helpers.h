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

#ifndef ESP32_P4_HELPERS_H
#define ESP32_P4_HELPERS_H

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief This helper function compares two values and returns the largest one.
 *
 * @param min_value - The minimum allowed value
 * @param current_value - The current value to compare against min_value
 * @return The largest value between min_value and current_value
 */
static inline int get_max(int min_value, int current_value)
{
    if (current_value > min_value)
    {
        return current_value;
    }

    return min_value;
}

/**
 * @brief This helper function compares two values and returns the smallest one.
 *
 * @param max_value - The maximum allowed value
 * @param current_value - The current value to compare against max_value
 * @return The smallest value between max_value and current_value
 */
static inline int get_min(int max_value, int current_value)
{
    if (current_value < max_value)
    {
        return current_value;
    }

    return max_value;
}

#endif //ESP32_P4_HELPERS_H