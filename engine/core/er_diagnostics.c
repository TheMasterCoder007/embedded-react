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
#include "renderer_internal.h"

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
/* One row for each render worker, so a worker only ever writes its own counts. */
static uint16_t s_limit_hits[ERUI_RENDER_WORKERS][ER_LIMIT_COUNT];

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
    /* The other workers' rows are only read here. Two workers that reach the same limit for the first time
     * at the same moment can both see no count and both warn: one extra line, accepted over a lock. */
    const bool first = er_limit_hits(limit) == 0U;
    uint16_t* hits = &s_limit_hits[er_render_worker_id()][limit];
    if (*hits < UINT16_MAX)
    {
        (*hits)++;
    }
    return first;
}

void er_diagnostic_reset(void)
{
    memset(s_limit_hits, 0, sizeof(s_limit_hits));
}

uint16_t er_limit_hits(ERLimit limit)
{
    if ((unsigned)limit >= (unsigned)ER_LIMIT_COUNT)
    {
        return 0U;
    }
    uint32_t total = 0U;
    for (int worker = 0; worker < ERUI_RENDER_WORKERS; worker++)
    {
        total += s_limit_hits[worker][limit];
    }
    return total < UINT16_MAX ? (uint16_t)total : UINT16_MAX;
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
