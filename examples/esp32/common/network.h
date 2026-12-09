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

#ifndef NETWORK_H
#define NETWORK_H

// Wi-Fi for the ESP32 examples: a station the app scans with and joins, the network and time zone saved in NVS,
// and SNTP for the app's clock. Wi-Fi and SNTP run on their own tasks; call these from the frame loop.

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants: Public
 ---------------------------------------------------------------------------------------------------------------------*/

// scan
#define NETWORK_SCAN_MAX 20

// lengths Wi-Fi allows; a 64 character password is the raw key in hex
#define NETWORK_SSID_MAX_LENGTH 32
#define NETWORK_PASSWORD_MIN_LENGTH 8
#define NETWORK_PASSWORD_MAX_LENGTH 64

// buffer sizes, with the terminator
#define NETWORK_SSID_BYTES (NETWORK_SSID_MAX_LENGTH + 1)
#define NETWORK_PASSWORD_BYTES (NETWORK_PASSWORD_MAX_LENGTH + 1)
#define NETWORK_TIME_ZONE_BYTES 64

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Public
 ---------------------------------------------------------------------------------------------------------------------*/

typedef enum
{
    NETWORK_IDLE,       // no network chosen
    NETWORK_CONNECTING, // joining the chosen network
    NETWORK_CONNECTED,  // joined, with an IP address
    NETWORK_FAILED,     // the last attempt failed and it keeps retrying
} NetworkState;

typedef enum
{
    NETWORK_FAIL_NONE,
    NETWORK_FAIL_AUTH,      // usually a wrong password
    NETWORK_FAIL_NOT_FOUND, // no network by that name in range
    NETWORK_FAIL_OTHER,
} NetworkFail;

typedef struct
{
    char ssid[NETWORK_SSID_BYTES];
    int8_t rssi; // dBm
    bool secure; // needs a password
} NetworkAp;

typedef struct
{
    NetworkState state;
    NetworkFail fail;
    char ssid[NETWORK_SSID_BYTES]; // empty when idle
} NetworkStatus;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Start Wi-Fi and SNTP and begin joining the saved network. Returns without waiting for the join.
 *
 * @return True if Wi-Fi started, false otherwise
 */
bool network_start(void);

/**
 * @brief Start a scan in the background. A join in progress pauses until the scan finishes.
 *
 * @return True if a scan is running, false if Wi-Fi is off or the driver refused
 */
bool network_scan_start(void);

/**
 * @brief Get the last scan's networks, strongest first, one per name. Hidden networks and ones this station can't
 *        join (WEP, WPA1 only and enterprise) are left out.
 *
 * @param out - Receives the networks
 * @param max - Capacity of out
 * @return The number written, or -1 while a scan is running or before the first one finishes
 */
int network_scan_results(NetworkAp* out, int max);

/**
 * @brief Join a network. It is saved once it connects, so a wrong password never replaces the saved network.
 *
 * @param ssid - Network name, 1-32 bytes
 * @param password - Empty for an open network, otherwise 8-63 characters or 64 hex digits
 * @return True if the join started, false if Wi-Fi is off or an argument is out of range
 */
bool network_connect(const char* ssid, const char* password);

/**
 * @brief Leave the current network and delete the saved one.
 *
 * @return True if it was deleted, false if Wi-Fi is off or the delete failed
 */
bool network_forget(void);

/**
 * @brief Get the station's state.
 *
 * @param out - Receives the state
 */
void network_status(NetworkStatus* out);

/**
 * @brief Save a network that just connected and report a time sync. Call it once per frame.
 *
 * @param epoch_ms - Receives the time in ms since the Unix epoch, only valid when this returns true
 * @return True once per sync, false otherwise
 */
bool network_poll(int64_t* epoch_ms);

/**
 * @brief Check if the time has synced since boot.
 *
 * @return True if the clock is the real time, false otherwise
 */
bool network_time_known(void);

/**
 * @brief Get the time zone's current UTC offset, daylight saving included.
 *
 * @return Offset in seconds, e.g. -25200 for Vancouver in summer
 */
int32_t network_utc_offset_s(void);

/**
 * @brief Get the saved time zone as a POSIX TZ string, "UTC0" until one is set.
 *
 * @param out - Receives the string
 * @param capacity - Capacity of out
 */
void network_time_zone(char* out, size_t capacity);

/**
 * @brief Apply a POSIX TZ string, e.g. "PST8PDT,M3.2.0,M11.1.0", and save it.
 *
 * @param time_zone - The POSIX TZ string
 * @return True if it was applied and saved, false if it is empty or too long, or if the save failed (it still
 *         applies until the next boot)
 */
bool network_set_time_zone(const char* time_zone);

#endif // NETWORK_H
