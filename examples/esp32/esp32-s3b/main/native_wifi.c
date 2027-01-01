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

#include "native_wifi.h"

#include "network.h"

#include "erb_runtime.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

// each entry's place in NATIVE_WIFI_ENTRIES, which an event is posted by
enum
{
    ENTRY_SCAN,
    ENTRY_CONNECT,
    ENTRY_FORGET,
    ENTRY_SET_TIME_ZONE,
    ENTRY_TIME_ZONE,
    ENTRY_STATUS,
    ENTRY_TIME_KNOWN,
    ENTRY_UTC_OFFSET_SECONDS,
    ENTRY_NETWORK,
    ENTRY_SCAN_DONE,
    ENTRY_STATUS_CHANGED,
    ENTRY_COUNT
};

static_assert(ENTRY_COUNT == NATIVE_WIFI_COUNT, "NATIVE_WIFI_COUNT must match NATIVE_WIFI_ENTRIES");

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

// time
static char s_time_zone_result[NETWORK_TIME_ZONE_BYTES]; // timeZone()'s text must stay put until the call returns

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Post statusChanged when the state, failure or network differs from what was last posted.
 *
 * @param first_entry - Where NATIVE_WIFI_ENTRIES starts in the table
 */
static void post_status(int first_entry)
{
    NetworkStatus status;
    network_status(&status);
    if (s_status_posted && status.state == s_posted_status.state && status.fail == s_posted_status.fail
        && strcmp(status.ssid, s_posted_status.ssid) == 0)
    {
        return;
    }

    const WifiStatus changed = {.state = (int32_t)status.state, .fail = (int32_t)status.fail, .ssid = status.ssid};
    int32_t cells[WIFI_STATUS_CHANGED_ARG_CELLS];
    wifi_status_pack(&cells[WIFI_STATUS_CHANGED_ARG_STATUS], &changed);

    // a post the runtime can't take is tried again next frame
    if (erb_native_post(first_entry + ENTRY_STATUS_CHANGED, cells))
    {
        s_posted_status = status;
        s_status_posted = true;
    }
}

/**
 * @brief Post a finished scan's networks one by one, then scanDone. Picks up where it left off when a post fails.
 *
 * @param first_entry - Where NATIVE_WIFI_ENTRIES starts in the table
 */
static void post_scan(int first_entry)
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
        if (!erb_native_post(first_entry + ENTRY_NETWORK, cells))
        {
            return;
        }
        s_next_row++;
    }

    int32_t cells[WIFI_SCAN_DONE_ARG_CELLS];
    cells[WIFI_SCAN_DONE_ARG_COUNT] = s_row_count;
    if (erb_native_post(first_entry + ENTRY_SCAN_DONE, cells))
    {
        s_scan_asked = false;
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

void native_wifi_frame(int first_entry)
{
    post_status(first_entry);
    post_scan(first_entry);
}

bool native_wifi_scan(const int32_t* arguments, int32_t* result, void* context)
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

bool native_wifi_connect(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;

    // network_connect() copies both, so reading them in place is fine
    const char* ssid = erb_native_string(arguments[WIFI_CONNECT_ARG_SSID]);
    const char* password = erb_native_string(arguments[WIFI_CONNECT_ARG_PASSWORD]);
    *result = network_connect(ssid, password);
    return true;
}

bool native_wifi_forget(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    *result = network_forget();
    return true;
}

bool native_wifi_set_time_zone(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;

    *result = network_set_time_zone(erb_native_string(arguments[WIFI_SET_TIME_ZONE_ARG_ZONE]));
    return true;
}

bool native_wifi_time_zone(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    network_time_zone(s_time_zone_result, sizeof(s_time_zone_result));
    *result = erb_native_text(s_time_zone_result);
    return true;
}

bool native_wifi_status(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    network_status(&s_status_result);
    const WifiStatus status = {
        .state = (int32_t)s_status_result.state,
        .fail = (int32_t)s_status_result.fail,
        .ssid = s_status_result.ssid,
    };
    wifi_status_pack(result, &status);
    return true;
}

bool native_wifi_time_known(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    *result = network_time_known();
    return true;
}

bool native_wifi_utc_offset_seconds(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;

    *result = network_utc_offset_s();
    return true;
}
