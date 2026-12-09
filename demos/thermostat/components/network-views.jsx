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

import {View, Text, Pressable} from 'embedded-react';

// The Wi-Fi and time-zone pieces both flows draw the same: components/network.jsx drives them in Flow A, and
// components/network-flow-b.jsx in Flow B. A tap's callback is bound where the list is mapped, since a Flow B
// component can't call a prop with arguments.

// Time zones to pick from, as POSIX TZ strings with their daylight-saving rules, for the host to apply.
export const ZONES = [
  {name: 'Honolulu', utc: '-10', tz: 'HST10'},
  {name: 'Anchorage', utc: '-9', tz: 'AKST9AKDT,M3.2.0,M11.1.0'},
  {name: 'Vancouver / Los Angeles', utc: '-8', tz: 'PST8PDT,M3.2.0,M11.1.0'},
  {name: 'Edmonton / Denver', utc: '-7', tz: 'MST7MDT,M3.2.0,M11.1.0'},
  {name: 'Phoenix', utc: '-7', tz: 'MST7'},
  {name: 'Winnipeg / Chicago', utc: '-6', tz: 'CST6CDT,M3.2.0,M11.1.0'},
  {name: 'Regina', utc: '-6', tz: 'CST6'},
  {name: 'Toronto / New York', utc: '-5', tz: 'EST5EDT,M3.2.0,M11.1.0'},
  {name: 'Halifax', utc: '-4', tz: 'AST4ADT,M3.2.0,M11.1.0'},
  {name: "St. John's", utc: '-3:30', tz: 'NST3:30NDT,M3.2.0,M11.1.0'},
  {name: 'Sao Paulo', utc: '-3', tz: 'BRT3'},
  {name: 'UTC', utc: '+0', tz: 'UTC0'},
  {name: 'London', utc: '+0', tz: 'GMT0BST,M3.5.0/1,M10.5.0'},
  {name: 'Paris / Berlin', utc: '+1', tz: 'CET-1CEST,M3.5.0,M10.5.0/3'},
  {name: 'Athens / Helsinki', utc: '+2', tz: 'EET-2EEST,M3.5.0/3,M10.5.0/4'},
  {name: 'Moscow', utc: '+3', tz: 'MSK-3'},
  {name: 'Dubai', utc: '+4', tz: 'GST-4'},
  {name: 'India', utc: '+5:30', tz: 'IST-5:30'},
  {name: 'Beijing / Singapore', utc: '+8', tz: 'CST-8'},
  {name: 'Tokyo', utc: '+9', tz: 'JST-9'},
  {name: 'Sydney', utc: '+10', tz: 'AEST-10AEDT,M10.1.0,M4.1.0/3'},
  {name: 'Auckland', utc: '+12', tz: 'NZST-12NZDT,M9.5.0,M4.1.0/3'},
];

// A page is a larger sheet in the settings sheet's place; the list fills what the header leaves.
export const PAGE_WIDTH = 600;
export const PAGE_HEIGHT = 420;
export const PAGE_PADDING = 22;
export const HEADER_HEIGHT = 36;
export const GAP = 14;
export const LIST_HEIGHT = PAGE_HEIGHT - 2 * PAGE_PADDING - HEADER_HEIGHT - GAP;

export function Label({theme, text}) {
  return (
    <Text style={{fontSize: 10, letterSpacing: 2, color: theme.dim}}>
      {text}
    </Text>
  );
}

export function Button({theme, label, strong, onPress}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        height: HEADER_HEIGHT,
        paddingLeft: 16,
        paddingRight: 16,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: strong ? theme.foreground : theme.trackBackground,
      }}>
      <Text
        style={{
          fontSize: 12,
          letterSpacing: 1,
          color: strong ? theme.background : theme.foreground,
        }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A page's header: its title, then what it shows, such as the network, and its buttons. */
export function Header({theme, title, detail, children}) {
  return (
    <View
      style={{
        height: HEADER_HEIGHT,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
      }}>
      <Text
        style={{
          flex: 1,
          fontSize: 12,
          fontWeight: '600',
          letterSpacing: 1,
          color: theme.foreground,
        }}>
        {title}
        {detail}
      </Text>
      {children}
    </View>
  );
}

/** A tappable row: what is set, and a chevron to the page that changes it. */
export function SettingRow({theme, label, value, onPress}) {
  return (
    <View style={{gap: 9}}>
      <Label theme={theme} text={label} />
      <Pressable
        onPress={onPress}
        style={{
          height: 44,
          borderRadius: 9,
          flexDirection: 'row',
          alignItems: 'center',
          paddingLeft: 14,
          paddingRight: 14,
          backgroundColor: theme.trackBackground,
        }}>
        <Text style={{flex: 1, fontSize: 12, color: theme.foreground}}>
          {value}
        </Text>
        <Text style={{fontSize: 16, color: theme.dim}}>{'>'}</Text>
      </Pressable>
    </View>
  );
}

// Each bar's height and the weakest signal that lights it, in dBm.
const BARS = [
  {height: 5, rssi: -128},
  {height: 8, rssi: -75},
  {height: 11, rssi: -65},
  {height: 14, rssi: -55},
];

/** Signal strength as four bars. */
export function Bars({theme, rssi}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'flex-end',
        gap: 2,
        height: 14,
      }}>
      {BARS.map((bar, barIndex) => (
        <View
          key={barIndex}
          style={{
            width: 4,
            height: bar.height,
            backgroundColor: rssi >= bar.rssi ? theme.foreground : theme.dim,
          }}
        />
      ))}
    </View>
  );
}

export function NetworkRow({theme, accessPoint, connected, onPress}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        height: 46,
        borderRadius: 9,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingLeft: 14,
        paddingRight: 14,
        backgroundColor: theme.trackBackground,
      }}>
      <Text style={{flex: 1, fontSize: 16, color: theme.foreground}}>
        {accessPoint.ssid}
      </Text>
      {connected ? (
        <Text
          style={{fontSize: 10, letterSpacing: 1, color: theme.accents.auto}}>
          CONNECTED
        </Text>
      ) : null}
      {accessPoint.secure ? (
        <Text style={{fontSize: 10, letterSpacing: 1, color: theme.dim}}>
          SECURED
        </Text>
      ) : null}
      <Bars theme={theme} rssi={accessPoint.rssi} />
    </Pressable>
  );
}
