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

#ifndef ESP32_S3_NATIVE_WIFI_H
#define ESP32_S3_NATIVE_WIFI_H

#include "wifi_module.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// how many entries NATIVE_WIFI_ENTRIES adds to the table
#define NATIVE_WIFI_COUNT 11

// the wifi module's entries, in the order native_wifi.c posts their events by
#define NATIVE_WIFI_ENTRIES                                                                                            \
    {WIFI_SCAN_ENTRY, native_wifi_scan}, {WIFI_CONNECT_ENTRY, native_wifi_connect},                                    \
        {WIFI_FORGET_ENTRY, native_wifi_forget}, {WIFI_SET_TIME_ZONE_ENTRY, native_wifi_set_time_zone},                \
        {WIFI_TIME_ZONE_ENTRY, native_wifi_time_zone}, {WIFI_STATUS_ENTRY, native_wifi_status},                        \
        {WIFI_TIME_KNOWN_ENTRY, native_wifi_time_known},                                                               \
        {WIFI_UTC_OFFSET_SECONDS_ENTRY, native_wifi_utc_offset_seconds}, {WIFI_NETWORK_ENTRY, nullptr},                \
        {WIFI_SCAN_DONE_ENTRY, nullptr},                                                                               \
    {                                                                                                                  \
        WIFI_STATUS_CHANGED_ENTRY, nullptr                                                                             \
    }

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Post what changed since the last frame: the Wi-Fi status and a finished scan's networks. Call it once per
 *        frame.
 *
 * @param first_entry - Where NATIVE_WIFI_ENTRIES starts in the table
 */
void native_wifi_frame(int first_entry);

/**
 * @brief Native wifi.scan(): start a scan, whose networks native_wifi_frame() posts.
 *
 * @param arguments - Unused
 * @param result - Receives true if a scan is running
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_scan(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.connect(ssid, password): join a network.
 *
 * @param arguments - The SSID and password
 * @param result - Receives true if the join started
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_connect(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.forget(): leave the network and delete the saved one.
 *
 * @param arguments - Unused
 * @param result - Receives true if it was deleted
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_forget(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.setTimeZone(zone): apply and save a POSIX TZ string.
 *
 * @param arguments - The time zone
 * @param result - Receives true if it was applied and saved
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_set_time_zone(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.timeZone(): the saved time zone.
 *
 * @param arguments - Unused
 * @param result - Receives the POSIX TZ string
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_time_zone(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.status(): the station's current state.
 *
 * @param arguments - Unused
 * @param result - Receives the status record
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_status(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.timeKnown(): whether the clock has synced since boot.
 *
 * @param arguments - Unused
 * @param result - Receives true once the time has synced
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_time_known(const int32_t* arguments, int32_t* result, void* context);

/**
 * @brief Native wifi.utcOffsetSeconds(): the time zone's current offset from UTC.
 *
 * @param arguments - Unused
 * @param result - Receives the offset in seconds
 * @param context - Unused
 * @return True, so the app keeps running
 */
bool native_wifi_utc_offset_seconds(const int32_t* arguments, int32_t* result, void* context);

#endif // ESP32_S3_NATIVE_WIFI_H
