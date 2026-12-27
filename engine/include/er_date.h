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

#ifndef EMBEDDED_REACT_ER_DATE_H
#define EMBEDDED_REACT_ER_DATE_H

/*
 * The parts of a date, as the getters of a JS Date give them: what `new Date(ms).getHours()` reads in both flows.
 * Header-only, with no libc time functions and no allocation.
 */

/*----------------------------------------------------------------------------------------------------------------------
 - Includes
 ---------------------------------------------------------------------------------------------------------------------*/

#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Defines
 ---------------------------------------------------------------------------------------------------------------------*/

#define ER_DATE_MS_PER_SECOND 1000
#define ER_DATE_MS_PER_MINUTE 60000
#define ER_DATE_MS_PER_HOUR 3600000
#define ER_DATE_MS_PER_DAY 86400000

/** @brief The furthest a time zone is from UTC, in minutes. */
#define ER_DATE_OFFSET_MAX_MINUTES (24 * 60)

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief A part of a date, named for the JS getter that reads it. */
typedef enum
{
    ER_DATE_HOURS = 0,     /**< getHours(): 0 to 23. */
    ER_DATE_MINUTES = 1,   /**< getMinutes(): 0 to 59. */
    ER_DATE_SECONDS = 2,   /**< getSeconds(): 0 to 59. */
    ER_DATE_DAY = 3,       /**< getDay(): the weekday, 0 for Sunday. */
    ER_DATE_DATE = 4,      /**< getDate(): the day of the month, from 1. */
    ER_DATE_MONTH = 5,     /**< getMonth(): 0 for January. */
    ER_DATE_FULL_YEAR = 6, /**< getFullYear(). */
    ER_DATE_PART_COUNT_ = 7,
} ERDatePart;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Reads one part of a date in local time.
 *
 * @param[in] epoch_ms        The time, in ms since the epoch (UTC).
 * @param[in] offset_minutes  Local time minus UTC, in minutes: 60 for UTC+1. Clamped to a day either way.
 * @param[in] part            The part to read.
 *
 * @return The part, as the JS getter gives it; 0 for a part there isn't.
 */
static inline int32_t er_date_part(int64_t epoch_ms, int32_t offset_minutes, ERDatePart part)
{
    if (offset_minutes > ER_DATE_OFFSET_MAX_MINUTES)
    {
        offset_minutes = ER_DATE_OFFSET_MAX_MINUTES;
    }
    else if (offset_minutes < -ER_DATE_OFFSET_MAX_MINUTES)
    {
        offset_minutes = -ER_DATE_OFFSET_MAX_MINUTES;
    }

    /* Split into whole days and the ms of the day before the offset is added, so no sum can overflow. */
    int64_t days = epoch_ms / ER_DATE_MS_PER_DAY;
    int64_t day_ms = epoch_ms % ER_DATE_MS_PER_DAY;
    if (day_ms < 0)
    {
        day_ms += ER_DATE_MS_PER_DAY;
        days--;
    }
    day_ms += (int64_t)offset_minutes * ER_DATE_MS_PER_MINUTE;
    if (day_ms < 0)
    {
        day_ms += ER_DATE_MS_PER_DAY;
        days--;
    }
    else if (day_ms >= ER_DATE_MS_PER_DAY)
    {
        day_ms -= ER_DATE_MS_PER_DAY;
        days++;
    }

    switch (part)
    {
        case ER_DATE_HOURS:
            return (int32_t)(day_ms / ER_DATE_MS_PER_HOUR);
        case ER_DATE_MINUTES:
            return (int32_t)(day_ms / ER_DATE_MS_PER_MINUTE % 60);
        case ER_DATE_SECONDS:
            return (int32_t)(day_ms / ER_DATE_MS_PER_SECOND % 60);
        case ER_DATE_DAY:
        {
            /* Day 0, the first of January 1970, was a Thursday. */
            const int64_t weekday = (days + 4) % 7;
            return (int32_t)(weekday < 0 ? weekday + 7 : weekday);
        }
        case ER_DATE_DATE:
        case ER_DATE_MONTH:
        case ER_DATE_FULL_YEAR:
        {
            /* Days to a year, month and day, counting years from the first of March so a leap day ends one. Each
             * era is 400 years, which is 146097 days. */
            const int64_t shifted = days + 719468;
            const int64_t era = (shifted >= 0 ? shifted : shifted - 146096) / 146097;
            const int64_t day_of_era = shifted - era * 146097;
            const int64_t year_of_era =
                (day_of_era - day_of_era / 1460 + day_of_era / 36524 - day_of_era / 146096) / 365;
            const int64_t day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
            const int64_t march_month = (5 * day_of_year + 2) / 153;
            if (part == ER_DATE_DATE)
            {
                return (int32_t)(day_of_year - (153 * march_month + 2) / 5 + 1);
            }
            const int64_t month = march_month < 10 ? march_month + 2 : march_month - 10;
            if (part == ER_DATE_MONTH)
            {
                return (int32_t)month;
            }
            return (int32_t)(year_of_era + era * 400 + (month < 2 ? 1 : 0));
        }
        default:
            return 0;
    }
}

#endif /* EMBEDDED_REACT_ER_DATE_H */
