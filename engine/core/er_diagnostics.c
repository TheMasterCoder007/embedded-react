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

#include "er_diagnostics.h"
#include "er_scene.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if ERUI_DIAGNOSTICS >= 1

#include <stdarg.h>
#include <stdio.h>
#include <string.h>

/** @brief Longest warning line, including the null terminator. A longer one is cut short. */
#define ER_DIAGNOSTIC_LINE_BYTES 256

static ERLogFn s_log = NULL;
static void* s_log_context = NULL;
static uint16_t s_limit_hits[ER_LIMIT_COUNT];

void er_set_log(ERLogFn log, void* context)
{
    s_log = log;
    s_log_context = context;
}

void er_diagnostic_log(const char* format, ...)
{
    char line[ER_DIAGNOSTIC_LINE_BYTES];
    va_list arguments;
    va_start(arguments, format);
    vsnprintf(line, sizeof(line), format, arguments);
    va_end(arguments);

    if (s_log)
    {
        s_log(line, s_log_context);
    }
    else
    {
        fprintf(stderr, "%s\n", line);
    }
}

bool er_diagnostic_count(ERLimit limit)
{
    if ((unsigned)limit >= (unsigned)ER_LIMIT_COUNT)
    {
        return false;
    }
    /* A render worker can count at the same moment as another: a lost count, or a warning said twice, is
     * accepted over a lock. */
    const bool first = s_limit_hits[limit] == 0U;
    if (s_limit_hits[limit] < UINT16_MAX)
    {
        s_limit_hits[limit]++;
    }
    return first;
}

void er_diagnostic_reset(void)
{
    memset(s_limit_hits, 0, sizeof(s_limit_hits));
}

uint16_t er_limit_hits(ERLimit limit)
{
    return (unsigned)limit < (unsigned)ER_LIMIT_COUNT ? s_limit_hits[limit] : 0U;
}

#else /* ERUI_DIAGNOSTICS == 0 : compiled out */

void er_set_log(ERLogFn log, void* context)
{
    (void)log;
    (void)context;
}

uint16_t er_limit_hits(ERLimit limit)
{
    (void)limit;
    return 0U;
}

#endif
