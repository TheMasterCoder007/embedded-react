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


#include "render_worker.h"

#include "er_host.h"

#include "esp_heap_caps.h"

#include "freertos/FreeRTOS.h"
#include "freertos/idf_additions.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define RENDER_WORKER_ID 1
#define RENDER_WORKER_COUNT 2
#define RENDER_WORKER_STACK_BYTES (24 * 1024)
#define RENDER_WORKER_PRIORITY 5

// The stack is in PSRAM: internal RAM goes to the panel's bounce buffers and to Wi-Fi. The worker is blocked
// whenever the main task writes flash, so a PSRAM stack is safe for it.
#define RENDER_WORKER_STACK_CAPS (MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static TaskHandle_t s_worker_task = nullptr;
static SemaphoreHandle_t s_worker_done = nullptr;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief The worker task main function.
 *
 * @param parameter - The task parameter.
 */
static void worker_main(void* parameter)
{
    (void)parameter;
    for (;;)
    {
        ulTaskNotifyTake(pdTRUE, portMAX_DELAY);
        er_render_worker_execute(RENDER_WORKER_ID);
        xSemaphoreGive(s_worker_done);
    }
}

/**
 * @brief Dispatches a worker task.
 *
 * @param worker - The worker ID.
 * @param context - The worker context.
 */
static void worker_dispatch(int worker, void* context)
{
    (void)worker;
    (void)context;
    xTaskNotifyGive(s_worker_task);
}

/**
 * @brief Synchronizes a worker task.
 *
 * @param context - The worker context.
 */
static void worker_sync(void* context)
{
    (void)context;
    xSemaphoreTake(s_worker_done, portMAX_DELAY);
}

/**
 * @brief Gets the worker ID.
 *
 * @return The worker ID.
 */
static int worker_id()
{
    return xPortGetCoreID();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool render_worker_init()
{
    static const ERWorkers workers = {
        .count = RENDER_WORKER_COUNT,
        .dispatch = worker_dispatch,
        .sync = worker_sync,
        .worker_id = worker_id,
        .context = nullptr,
    };

    s_worker_done = xSemaphoreCreateBinary();
    if (s_worker_done == nullptr)
    {
        return false;
    }

    if (xTaskCreatePinnedToCoreWithCaps(worker_main,
                                        "er_worker",
                                        RENDER_WORKER_STACK_BYTES,
                                        nullptr,
                                        RENDER_WORKER_PRIORITY,
                                        &s_worker_task,
                                        RENDER_WORKER_ID,
                                        RENDER_WORKER_STACK_CAPS) != pdPASS)
    {
        vSemaphoreDelete(s_worker_done);
        s_worker_done = nullptr;
        return false;
    }

    er_set_workers(&workers);
    return true;
}