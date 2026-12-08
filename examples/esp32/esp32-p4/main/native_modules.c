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

#include <string.h>

#include "erb_runtime.h"
#include "network.h"
#include "wifi_module.h"

#include "native_modules.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

// each entry's place in the table, which an event is posted by
enum
{
    WIFI_SCAN,
    WIFI_CONNECT,
    WIFI_FORGET,
    WIFI_SET_TIME_ZONE,
    WIFI_STATUS,
    WIFI_NETWORK,
    WIFI_SCAN_DONE,
    WIFI_STATUS_CHANGED,
    NATIVE_COUNT
};

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

// scan
static bool s_scan_asked = false;
static NetworkAp s_rows[NETWORK_SCAN_MAX];
static int s_row_count = -1; // -1 until the scan's results are in
static int s_next_row = 0;

// status
static NetworkStatus s_posted_status;
static bool s_status_posted = false;
static NetworkStatus s_status_result; // status()'s SSID must stay put until the call returns

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Native wifi.scan(): start a scan, whose networks native_modules_frame() posts.
 *
 * @param arguments - Unused
 * @param result - Receives true if a scan is running
 * @param context - Unused
 * @return True, so the app keeps running
 */
static bool wifi_scan(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    const bool started = network_scan_start();
    if (started)
    {
        s_scan_asked = true;
        s_row_count = -1;
        s_next_row = 0;
    }

    *result = started;
    return true;
}

/**
 * @brief Native wifi.connect(ssid, password): join a network.
 *
 * @param arguments - The SSID and password
 * @param result - Receives true if the join started
 * @param context - Unused
 * @return True, so the app keeps running
 */
static bool wifi_connect(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;

    // network_connect() copies both, so reading them in place is fine
    const char* ssid = erb_native_string(arguments[WIFI_CONNECT_ARG_SSID]);
    const char* password = erb_native_string(arguments[WIFI_CONNECT_ARG_PASSWORD]);
    *result = network_connect(ssid, password);
    return true;
}

/**
 * @brief Native wifi.forget(): leave the network and delete the saved one.
 *
 * @param arguments - Unused
 * @param result - Receives true if it was deleted
 * @param context - Unused
 * @return True, so the app keeps running
 */
static bool wifi_forget(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    *result = network_forget();
    return true;
}

/**
 * @brief Native wifi.setTimeZone(zone): apply and save a POSIX TZ string.
 *
 * @param arguments - The time zone
 * @param result - Receives true if it was applied and saved
 * @param context - Unused
 * @return True, so the app keeps running
 */
static bool wifi_set_time_zone(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;

    *result = network_set_time_zone(erb_native_string(arguments[WIFI_SET_TIME_ZONE_ARG_ZONE]));
    return true;
}

/**
 * @brief Native wifi.status(): the station's current state.
 *
 * @param arguments - Unused
 * @param result - Receives the status record
 * @param context - Unused
 * @return True, so the app keeps running
 */
static bool wifi_status(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    network_status(&s_status_result);
    const WifiStatus status = {.state = (int32_t)s_status_result.state, .ssid = s_status_result.ssid};
    wifi_status_pack(result, &status);
    return true;
}

/**
 * @brief Post statusChanged when the state or network differs from what was last posted.
 */
static void post_status()
{
    NetworkStatus status;
    network_status(&status);
    if (s_status_posted && status.state == s_posted_status.state && strcmp(status.ssid, s_posted_status.ssid) == 0)
    {
        return;
    }

    const WifiStatus changed = {.state = (int32_t)status.state, .ssid = status.ssid};
    int32_t cells[WIFI_STATUS_CHANGED_ARG_CELLS];
    wifi_status_pack(&cells[WIFI_STATUS_CHANGED_ARG_STATUS], &changed);

    // a post the runtime can't take is tried again next frame
    if (erb_native_post(WIFI_STATUS_CHANGED, cells))
    {
        s_posted_status = status;
        s_status_posted = true;
    }
}

/**
 * @brief Post a finished scan's networks one by one, then scanDone. Picks up where it left off when a post fails.
 */
static void post_scan()
{
    if (!s_scan_asked)
    {
        return;
    }

    // wait for the scan to finish
    if (s_row_count < 0)
    {
        s_row_count = network_scan_results(s_rows, NETWORK_SCAN_MAX);
        if (s_row_count < 0)
        {
            return;
        }
    }

    while (s_next_row < s_row_count)
    {
        const NetworkAp* row = &s_rows[s_next_row];
        const WifiNetwork network = {.ssid = row->ssid, .rssi = row->rssi, .secure = row->secure};
        int32_t cells[WIFI_NETWORK_ARG_CELLS];
        wifi_network_pack(&cells[WIFI_NETWORK_ARG_NETWORK], &network);
        if (!erb_native_post(WIFI_NETWORK, cells))
        {
            return;
        }
        s_next_row++;
    }

    int32_t cells[WIFI_SCAN_DONE_ARG_CELLS];
    cells[WIFI_SCAN_DONE_ARG_COUNT] = s_row_count;
    if (erb_native_post(WIFI_SCAN_DONE, cells))
    {
        s_scan_asked = false;
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Public
 ---------------------------------------------------------------------------------------------------------------------*/

const ErbNative native_modules[NATIVE_COUNT] = {
    [WIFI_SCAN] = {WIFI_SCAN_ENTRY, wifi_scan},
    [WIFI_CONNECT] = {WIFI_CONNECT_ENTRY, wifi_connect},
    [WIFI_FORGET] = {WIFI_FORGET_ENTRY, wifi_forget},
    [WIFI_SET_TIME_ZONE] = {WIFI_SET_TIME_ZONE_ENTRY, wifi_set_time_zone},
    [WIFI_STATUS] = {WIFI_STATUS_ENTRY, wifi_status},
    [WIFI_NETWORK] = {WIFI_NETWORK_ENTRY, nullptr},
    [WIFI_SCAN_DONE] = {WIFI_SCAN_DONE_ENTRY, nullptr},
    [WIFI_STATUS_CHANGED] = {WIFI_STATUS_CHANGED_ENTRY, nullptr},
};

const uint16_t native_module_count = NATIVE_COUNT;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void native_modules_frame()
{
    post_status();
    post_scan();
}