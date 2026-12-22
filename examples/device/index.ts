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

import {nativeModule} from 'embedded-react';
import type {Int, Int64} from 'embedded-react';

/*----------------------------------------------------------------------------------------------------------------------
 - Declare Native Module Interfaces
 ---------------------------------------------------------------------------------------------------------------------*/

/** The board's chip. */
export interface Chip {
  /** The chip's name, such as "RP2040". */
  name(): string;
  /** Free heap, in bytes. */
  freeMemory(): Int;
  events: {
    /** Posted once a second, with the milliseconds since boot. */
    second(uptimeMs: Int64): void;
  };
}

/** The chip's own temperature sensor. */
export interface Thermometer {
  /** Starts a reading, which `reading` brings. */
  measure(): void;
  events: {
    reading(celsius: number): void;
  };
}

/** A level's dot, as its offset from the center in pixels. */
export interface Offset {
  x: Int;
  y: Int;
}

/** The accelerometer: a pedometer and a level's tilt. */
export interface Motion {
  events: {
    /** Steps counted since boot. */
    steps(count: Int): void;
    tilt(offset: Offset): void;
  };
}

/** A network a Wi-Fi scan found. */
export interface Network {
  ssid: string;
  /** Signal strength, in dBm. */
  rssi: Int;
  /** Whether it needs a password. */
  secure: boolean;
}

/** Where the Wi-Fi station is. */
export interface Status {
  /** 0 idle, 1 connecting, 2 connected, 3 failed and retrying. */
  state: Int;
  /** Why the last attempt failed: 0 not failed, 1 most often a wrong password, 2 not in range, 3 another reason. */
  fail: Int;
  /** The network it is on or joining, empty when idle. */
  ssid: string;
}

/** Wi-Fi: scan for networks, join one, and the network time and time zone the clock shows. */
export interface Wifi {
  /** Starts a scan, which `network` and `scanDone` bring. */
  scan(): boolean;
  /** Joins a network, saved once it connects. False when an argument is out of range. */
  connect(ssid: string, password: string): boolean;
  /** Leaves the network and deletes the saved one. */
  forget(): boolean;
  /** Applies and saves a POSIX TZ string, such as "PST8PDT,M3.2.0,M11.1.0". */
  setTimeZone(zone: string): boolean;
  /** The saved time zone as a POSIX TZ string, "UTC0" until one is set. */
  timeZone(): string;
  /** The current state, for an app that loads after the last `statusChanged`. */
  status(): Status;
  /** Whether the clock has synced over the network since boot, so `Date.now()` is the real time. */
  timeKnown(): boolean;
  /** The time zone's offset from UTC in seconds, daylight saving included: local time is `Date.now()` plus it. */
  utcOffsetSeconds(): Int;
  events: {
    /** One per network a scan found, since a method can't return a list. */
    network(network: Network): void;
    /** Posted after the last `network`, with how many there were. */
    scanDone(count: Int): void;
    statusChanged(status: Status): void;
  };
}

/** Screen Brightness: Handles the LCD screen brightness (0-100) */
export interface ScreenBrightness {
  getBrightness(): Int;
  setBrightness(brightness: Int): boolean;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Export Native Modules
 ---------------------------------------------------------------------------------------------------------------------*/

export const Chip = nativeModule<Chip>('chip', 1);
export const Thermometer = nativeModule.optional<Thermometer>('thermometer', 1);
export const Motion = nativeModule.optional<Motion>('motion', 1);
export const Wifi = nativeModule.optional<Wifi>('wifi', 1);
export const ScreenBrightness = nativeModule.optional<ScreenBrightness>('screenBrightness', 1);
