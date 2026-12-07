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

#include "native_renderer.h"

#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define RENDER_WORKER_ID 1
#define RENDER_WORKER_COUNT 2
#define RENDER_WORKER_STACK_BYTES (24 * 1024)
#define RENDER_WORKER_PRIORITY 5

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
    static const EmbeddedRenderWorkers workers = {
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

    if (xTaskCreatePinnedToCore(worker_main,
                                "er_worker",
                                RENDER_WORKER_STACK_BYTES,
                                nullptr,
                                RENDER_WORKER_PRIORITY,
                                &s_worker_task,
                                RENDER_WORKER_ID) != pdPASS)
    {
        vSemaphoreDelete(s_worker_done);
        s_worker_done = nullptr;
        return false;
    }

    embedded_renderer_set_workers(&workers);
    return true;
}