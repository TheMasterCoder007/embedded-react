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

#include "native_screen_brightness.h"

#include "display.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

#define BRIGHTNESS_MIN 0
#define BRIGHTNESS_MAX 100

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static int32_t s_brightness = BRIGHTNESS_MAX;
static bool s_backlight_on = false;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void native_screen_brightness_on()
{
    s_backlight_on = true;
    display_set_backlight((uint8_t)s_brightness);
}

bool native_screen_brightness_get(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    *result = s_brightness;
    return true;
}

bool native_screen_brightness_set(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;

    const int32_t brightness = arguments[SCREEN_BRIGHTNESS_SET_BRIGHTNESS_ARG_BRIGHTNESS];
    if (brightness < BRIGHTNESS_MIN || brightness > BRIGHTNESS_MAX)
    {
        *result = false;
        return true;
    }

    s_brightness = brightness;
    if (s_backlight_on)
    {
        display_set_backlight((uint8_t)brightness);
    }

    *result = true;
    return true;
}
