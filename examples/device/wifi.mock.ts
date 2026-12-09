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

import type {NativeMock} from 'embedded-react';
import type {Network, Status, Wifi} from './index';

const SCAN_MS = 1500;
const JOIN_MS = 2000;

// the board's states, as network.h numbers them
const IDLE = 0;
const CONNECTING = 1;
const CONNECTED = 2;
const FAILED = 3;

// why an attempt failed, as network.h numbers them
const NOT_FAILED = 0;
const WRONG_PASSWORD_FAIL = 1;

// the lengths network_connect() accepts
const SSID_MAX_LENGTH = 32;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 64;
const HEX_KEY = /^[0-9a-fA-F]+$/; // a 64 character password is the raw key in hex

// joining with this password fails, to try the error
const WRONG_PASSWORD = 'wrongpassword';

const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_MINUTE = 60;

const NETWORKS: Network[] = [
  {ssid: 'Home', rssi: -48, secure: true},
  {ssid: 'Home Guest', rssi: -61, secure: true},
  {ssid: 'Coffee Shop', rssi: -70, secure: false},
  {ssid: 'Upstairs', rssi: -79, secure: true},
  {ssid: 'Garage', rssi: -88, secure: true},
];

/**
 * The standard offset in a POSIX TZ string, such as -28800 for "PST8PDT,M3.2.0,M11.1.0". Daylight saving is left
 * out, which is close enough for the simulator.
 */
function standardOffsetSeconds(zone: string): number {
  const match = /^[A-Za-z]+([+-]?)(\d+)(?::(\d+))?/.exec(zone);
  if (!match) {
    return 0;
  }
  const seconds =
    Number(match[2]) * SECONDS_PER_HOUR +
    Number(match[3] ?? 0) * SECONDS_PER_MINUTE;
  // POSIX offsets are west of UTC, so "PST8" is UTC-8
  return match[1] === '-' ? seconds : -seconds;
}

const wifi: NativeMock<Wifi> = emit => {
  let status: Status = {state: IDLE, fail: NOT_FAILED, ssid: ''};
  let attempt = 0;
  let timeZone = 'UTC0';
  let scanning = false;

  // posted after the call returns, since an event posted during a call is dropped, as on the board
  const setStatus = (next: Status) => {
    status = next;
    setTimeout(() => emit('statusChanged', next), 0);
  };

  return {
    scan: () => {
      // a scan already running is left to finish, as on the board
      if (scanning) return true;
      scanning = true;
      setTimeout(() => {
        scanning = false;
        NETWORKS.forEach(network => emit('network', network));
        emit('scanDone', NETWORKS.length);
      }, SCAN_MS);
      return true;
    },
    connect: (ssid, password) => {
      if (
        ssid.length === 0 ||
        ssid.length > SSID_MAX_LENGTH ||
        password.length > PASSWORD_MAX_LENGTH ||
        (password.length > 0 && password.length < PASSWORD_MIN_LENGTH) ||
        (password.length === PASSWORD_MAX_LENGTH && !HEX_KEY.test(password))
      ) {
        return false;
      }

      // a later connect or a forget replaces this attempt
      const thisAttempt = ++attempt;
      setStatus({state: CONNECTING, fail: NOT_FAILED, ssid});
      setTimeout(() => {
        if (thisAttempt === attempt) {
          const wrong = password === WRONG_PASSWORD;
          setStatus({
            state: wrong ? FAILED : CONNECTED,
            fail: wrong ? WRONG_PASSWORD_FAIL : NOT_FAILED,
            ssid,
          });
        }
      }, JOIN_MS);
      return true;
    },
    forget: () => {
      attempt++;
      setStatus({state: IDLE, fail: NOT_FAILED, ssid: ''});
      return true;
    },
    setTimeZone: zone => {
      if (zone.length === 0) {
        return false;
      }
      timeZone = zone;
      return true;
    },
    timeZone: () => timeZone,
    status: () => status,
    // the simulator's Date.now() is already the real time
    timeKnown: () => true,
    utcOffsetSeconds: () => standardOffsetSeconds(timeZone),
  };
};

export default wifi;
