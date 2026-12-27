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

/*----------------------------------------------------------------------------------------------------------------------
 - Includes
 ---------------------------------------------------------------------------------------------------------------------*/

#include "er_host.h"
#include "er_perf.h"
#include "er_scene.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define LOG_LINE_BYTES 256

static int s_log_calls;
static char s_log_line[LOG_LINE_BYTES];
static int s_log_context_marker;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static void keep_line(const char* line, void* context)
{
    assert(context == &s_log_context_marker && "the log function gets the context er_set_log was given");
    s_log_calls++;
    strncpy(s_log_line, line, sizeof(s_log_line) - 1);
    s_log_line[sizeof(s_log_line) - 1] = '\0';
}

/** @brief Creates nodes until the pool turns one away. */
static void fill_node_pool(void)
{
    int created = 0;
    while (er_node_create(ER_NODE_VIEW) != NULL)
        created++;
    assert(created == ERUI_MAX_NODES);
}

/**
 * @brief A full node pool warns once for each er_reset() through the log function, and counts every refusal.
 */
static void test_node_pool_warns_once(void)
{
    er_reset();
    assert(er_limit_hits(ER_LIMIT_NODES) == 0);

    fill_node_pool();
    assert(er_limit_hits(ER_LIMIT_NODES) == 1);
    assert(s_log_calls == 1 && "the first refusal logs one line");
    assert(strstr(s_log_line, "ERUI_MAX_NODES") != NULL && "the line names the flag to raise");
    assert(strchr(s_log_line, '\n') == NULL && "the line has no newline");

    assert(er_node_create(ER_NODE_VIEW) == NULL);
    assert(er_limit_hits(ER_LIMIT_NODES) == 2);
    assert(s_log_calls == 1 && "a second refusal is counted, not logged");

    er_reset();
    assert(er_limit_hits(ER_LIMIT_NODES) == 0 && "er_reset clears the counts");

    fill_node_pool();
    assert(s_log_calls == 2 && "the first refusal after er_reset logs again");
    er_reset();
    printf("test_node_pool_warns_once PASSED\n");
}

/**
 * @brief The animated value pool counts a refusal, and one limit's count leaves the others alone.
 */
static void test_animation_values_counted(void)
{
    er_reset();
    int created = 0;
    while (er_animation_value_create(0.0f) != ER_ANIMATION_VALUE_INVALID)
        created++;
    assert(created > 0);
    assert(er_limit_hits(ER_LIMIT_ANIMATION_VALUES) == 1);
    assert(er_limit_hits(ER_LIMIT_NODES) == 0);
    assert(er_limit_hits(ER_LIMIT_COUNT) == 0 && "an unknown limit reads 0");
    printf("test_animation_values_counted PASSED\n");
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

int main(void)
{
    er_set_log(keep_line, &s_log_context_marker);
    test_node_pool_warns_once();
    test_animation_values_counted();
    er_set_log(NULL, NULL);

    printf("All limit tests PASSED\n");
    return 0;
}
