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

// the lengths network_connect() accepts
const SSID_MAX_LENGTH = 32;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 64;

// joining with this password fails, to try the error
const WRONG_PASSWORD = 'wrongpassword';

const NETWORKS: Network[] = [
  {ssid: 'Home', rssi: -48, secure: true},
  {ssid: 'Home Guest', rssi: -61, secure: true},
  {ssid: 'Coffee Shop', rssi: -70, secure: false},
  {ssid: 'Upstairs', rssi: -79, secure: true},
  {ssid: 'Garage', rssi: -88, secure: true},
];

const wifi: NativeMock<Wifi> = emit => {
  let status: Status = {state: IDLE, ssid: ''};
  let attempt = 0;

  // posted after the call returns, since an event posted during a call is dropped, as on the board
  const setStatus = (next: Status) => {
    status = next;
    setTimeout(() => emit('statusChanged', next), 0);
  };

  return {
    scan: () => {
      setTimeout(() => {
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
        (password.length > 0 && password.length < PASSWORD_MIN_LENGTH)
      ) {
        return false;
      }

      // a later connect or a forget replaces this attempt
      const thisAttempt = ++attempt;
      setStatus({state: CONNECTING, ssid});
      setTimeout(() => {
        if (thisAttempt === attempt) {
          setStatus({
            state: password === WRONG_PASSWORD ? FAILED : CONNECTED,
            ssid,
          });
        }
      }, JOIN_MS);
      return true;
    },
    forget: () => {
      attempt++;
      setStatus({state: IDLE, ssid: ''});
      return true;
    },
    setTimeZone: zone => zone.length > 0,
    status: () => status,
  };
};

export default wifi;
