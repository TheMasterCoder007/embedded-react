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

#include "er_scene.h"
#include "font_registry.h"

#include <stdint.h>
#include <stdio.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Test helpers
 ---------------------------------------------------------------------------------------------------------------------*/

static int s_fail = 0;

#define CHECK(condition, message)                                                                                      \
    do                                                                                                                 \
    {                                                                                                                  \
        if (!(condition))                                                                                              \
        {                                                                                                              \
            printf("FAIL: %s\n", (message));                                                                           \
            s_fail = 1;                                                                                                \
        }                                                                                                              \
    } while (0)

static ERBitmapFont s_fonts[ER_FONT_SIZE_MAX];

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Registers a family at every size there is, and reads each one back.
 *
 * @return 0 on success, 1 on any failure.
 */
int main(void)
{
    er_font_registry_init();
    for (uint16_t index = 0; index < ER_FONT_SIZE_MAX; index++)
    {
        s_fonts[index].pixel_size = (uint16_t)(index + 1U);
        CHECK(er_font_registry_add("Own", &s_fonts[index]), "every size: each one registers");
    }
    for (uint16_t index = 0; index < ER_FONT_SIZE_MAX; index++)
    {
        const uint16_t pixel_size = (uint16_t)(index + 1U);
        CHECK(er_font_registry_get_exact("Own", pixel_size) == &s_fonts[index], "every size: each one is found");
        CHECK(er_font_registry_get("Own", pixel_size) == &s_fonts[index], "every size: text at it draws in it");
    }

    CHECK(er_font_registry_add("Own", &s_fonts[0]), "every size: one registered again takes no more room");
    static const ERBitmapFont past = {.pixel_size = ER_FONT_SIZE_MAX + 1U};
    CHECK(!er_font_registry_add("Own", &past), "every size: one more is refused");

    if (!s_fail)
        printf("font registry sizes: all tests passed\n");
    return s_fail;
}
