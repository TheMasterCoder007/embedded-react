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

import {useEffect, useState} from 'react';
import {
  View,
  Text,
  Pressable,
  Modal,
  ScrollView,
  TextInput,
  useNativeEvent,
} from 'embedded-react';
import {Wifi} from 'example-device';
import {
  Button,
  GAP,
  HEADER_HEIGHT,
  Header,
  LIST_HEIGHT,
  Label,
  NetworkRow,
  PAGE_HEIGHT,
  PAGE_PADDING,
  PAGE_WIDTH,
  SettingRow,
  ZONES,
} from './network-views.jsx';
import {OVERLAY, SCREEN_HEIGHT, SCREEN_WIDTH} from '../layout.js';

// Flow B's settings sheet: theme, units, and on a wide panel the Wi-Fi and time-zone pages beside them, drawn as
// RichApp.jsx draws them in Flow A. The sheet holds the network state itself, since a Flow B component can't
// call a prop with arguments: the lists are mapped here, where their taps are bound.
//
// The firmware's Wifi module fills these pages. On a board without it, the sheet has theme and units only.

const UTC_ZONE = 11; // ZONES' index of UTC

// Wifi's states and failure reasons
const IDLE = 0;
const CONNECTING = 1;
const CONNECTED = 2;
const WRONG_PASSWORD = 1;
const NOT_FOUND = 2;

const MIN_PASSPHRASE_LENGTH = 8;
const MAX_PASSPHRASE_LENGTH = 63;
const HEX_KEY_LENGTH = 64;
// The sheet is wide only when it has the Wi-Fi column, as in Flow A.
const COMPACT_WIDTH = Math.min(SCREEN_WIDTH - 40, 340);
const WIDE_WIDTH = 664;
const PASSWORD_PAGE_HEIGHT =
  2 * PAGE_PADDING + HEADER_HEIGHT + 44 + 12 + 2 * GAP;

/** The Wi-Fi status, scan results and time zone the pages show, and what their buttons do. */
function useNetwork() {
  const [page, setPage] = useState(''); // '' for the sheet, 'wifi' or 'zone'
  const [wifiLine, setWifiLine] = useState('NOT CONNECTED');
  const [connectedSsid, setConnectedSsid] = useState('');
  // Starts with a row only so the list's fields are known; a scan clears it.
  const [networks, setNetworks] = useState([
    {ssid: '', rssi: 0, secure: false},
  ]);
  const [scanning, setScanning] = useState(true);
  const [wifiError, setWifiError] = useState('');
  const [pendingSsid, setPendingSsid] = useState(''); // a secured network waiting for its password
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [zoneIndex, setZoneIndex] = useState(UTC_ZONE);
  const [zoneError, setZoneError] = useState('');

  // the status line and which network is connected
  const showStatus = (state, fail, ssid) => {
    setConnectedSsid(state === CONNECTED ? ssid : '');
    if (state === IDLE) {
      setWifiLine('NOT CONNECTED');
    } else if (state === CONNECTING) {
      setWifiLine(ssid + ' • CONNECTING...');
    } else if (state === CONNECTED) {
      setWifiLine(ssid + ' • CONNECTED');
    } else if (fail === WRONG_PASSWORD) {
      setWifiLine(ssid + ' • WRONG PASSWORD?');
    } else if (fail === NOT_FOUND) {
      setWifiLine(ssid + ' • NOT FOUND');
    } else {
      setWifiLine(ssid + ' • NOT CONNECTED');
    }
  };

  // the board's status and saved time zone, read once since their events may have come before the app loaded
  useEffect(() => {
    if (Wifi.available) {
      showStatus(Wifi.status().state, Wifi.status().fail, Wifi.status().ssid);
      const zone = Wifi.timeZone();
      for (let index = 0; index < ZONES.length; index++) {
        if (ZONES[index].tz === zone) {
          setZoneIndex(index);
        }
      }
    }
  }, []);
  useNativeEvent(Wifi, 'statusChanged', status =>
    showStatus(status.state, status.fail, status.ssid),
  );

  // scan rows arrive one by one, then scanDone
  useNativeEvent(Wifi, 'network', network =>
    setNetworks(previous => [
      ...previous,
      {ssid: network.ssid, rssi: network.rssi, secure: network.secure},
    ]),
  );
  useNativeEvent(Wifi, 'scanDone', () => setScanning(false));

  const scan = () => {
    setScanning(true);
    setNetworks([]);
    setWifiError('');
    if (!Wifi.scan()) {
      setScanning(false);
      setWifiError('SCAN FAILED, TRY AGAIN');
    }
  };
  const openWifi = () => {
    setPage('wifi');
    scan();
  };
  const connect = (ssid, secret) => {
    if (!Wifi.connect(ssid, secret)) {
      setWifiError('COULD NOT JOIN ' + ssid);
    }
  };
  const pickNetwork = (ssid, secure) => {
    if (secure) {
      setPendingSsid(ssid);
      setPassword('');
      setPasswordError('');
      return;
    }
    connect(ssid, '');
  };
  // Flow B has no string .length, so slices stand in for it: 8 to 63 characters, or 64 (a raw key).
  const join = () => {
    const eighth = password.slice(
      MIN_PASSPHRASE_LENGTH - 1,
      MIN_PASSPHRASE_LENGTH,
    );
    const sixtyFourth = password.slice(MAX_PASSPHRASE_LENGTH, HEX_KEY_LENGTH);
    const sixtyFifth = password.slice(HEX_KEY_LENGTH, HEX_KEY_LENGTH + 1);
    const tooShort = eighth === '';
    const passphrase = sixtyFourth === '';
    const rawKey = sixtyFourth !== '' && sixtyFifth === '';
    if (tooShort || (!passphrase && !rawKey)) {
      setPasswordError('USE 8-63 CHARACTERS OR 64 HEX DIGITS');
      return;
    }
    // the board refuses a 64 character key that isn't hex, so keep the page open
    if (!Wifi.connect(pendingSsid, password)) {
      setPasswordError("COULDN'T START CONNECTING");
      return;
    }
    setPendingSsid('');
    setPassword('');
  };
  const forget = () => {
    setWifiError('');
    if (!Wifi.forget()) {
      setWifiError("COULDN'T FORGET THE NETWORK");
    }
  };
  const openZone = () => {
    setZoneError('');
    setPage('zone');
  };
  // the board applies the zone even when it can't save it, so keep the page open to say so
  const pickZone = (index, zone) => {
    setZoneIndex(index);
    if (Wifi.setTimeZone(zone)) {
      setZoneError('');
      setPage('');
    } else {
      setZoneError('TIME ZONE SET, BUT NOT SAVED');
    }
  };

  return {
    page,
    setPage,
    wifiLine,
    connectedSsid,
    networks,
    scanning,
    wifiError,
    pendingSsid,
    setPendingSsid,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    passwordError,
    setPasswordError,
    zoneIndex,
    zoneError,
    scan,
    openWifi,
    pickNetwork,
    join,
    forget,
    openZone,
    pickZone,
  };
}

/** One of a row's two choices. */
function Segment({theme, label, on, onPress}) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        flex: 1,
        height: 44,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: on ? theme.foreground : theme.trackBackground,
      }}>
      <Text
        style={{
          fontSize: 12,
          letterSpacing: 1,
          color: on ? theme.background : theme.dim,
        }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** The sheet's title and close button. */
function SheetHeader({theme, onClose}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}>
      <Text
        style={{
          fontSize: 12,
          fontWeight: '600',
          letterSpacing: 1,
          color: theme.foreground,
        }}>
        SETTINGS
      </Text>
      <Pressable
        onPress={onClose}
        style={{
          width: 40,
          height: 40,
          alignItems: 'center',
          justifyContent: 'center',
        }}>
        <Text style={{fontSize: 24, color: theme.dim}}>×</Text>
      </Pressable>
    </View>
  );
}

/** The theme row. */
function ThemeRow({theme, themeName, onDark, onLight}) {
  return (
    <View style={{gap: 9}}>
      <Label theme={theme} text="THEME" />
      <View style={{flexDirection: 'row', gap: 4}}>
        <Segment
          theme={theme}
          label="DARK"
          on={themeName === 'dark'}
          onPress={onDark}
        />
        <Segment
          theme={theme}
          label="LIGHT"
          on={themeName === 'light'}
          onPress={onLight}
        />
      </View>
    </View>
  );
}

/** The units row. */
function Units({theme, unit, onFahrenheit, onCelsius}) {
  return (
    <View style={{gap: 9}}>
      <Label theme={theme} text="UNITS" />
      <View style={{flexDirection: 'row', gap: 4}}>
        <Segment
          theme={theme}
          label="°F"
          on={unit === 'F'}
          onPress={onFahrenheit}
        />
        <Segment
          theme={theme}
          label="°C"
          on={unit === 'C'}
          onPress={onCelsius}
        />
      </View>
    </View>
  );
}

/** The sheet with theme and units only, for a panel too narrow for the network column. */
export function CompactSettings({
  visible,
  theme,
  themeName,
  onDark,
  onLight,
  unit,
  onFahrenheit,
  onCelsius,
  onClose,
}) {
  return (
    <Modal visible={visible} backdropColor={theme.scrim} style={OVERLAY}>
      <View
        style={{
          width: COMPACT_WIDTH,
          backgroundColor: theme.surface,
          borderWidth: 1,
          borderColor: theme.line,
          borderRadius: 16,
          padding: 22,
          gap: 20,
        }}>
        <SheetHeader theme={theme} onClose={onClose} />
        <ThemeRow
          theme={theme}
          themeName={themeName}
          onDark={onDark}
          onLight={onLight}
        />
        <Units
          theme={theme}
          unit={unit}
          onFahrenheit={onFahrenheit}
          onCelsius={onCelsius}
        />
      </View>
    </Modal>
  );
}

/** The sheet with the network column beside the theme and units, and the Wi-Fi and time-zone pages it opens. */
export function WideSettings({
  visible,
  theme,
  themeName,
  onDark,
  onLight,
  unit,
  onFahrenheit,
  onCelsius,
  onClose,
}) {
  const {
    page,
    setPage,
    wifiLine,
    connectedSsid,
    networks,
    scanning,
    wifiError,
    pendingSsid,
    setPendingSsid,
    password,
    setPassword,
    showPassword,
    setShowPassword,
    passwordError,
    setPasswordError,
    zoneIndex,
    zoneError,
    scan,
    openWifi,
    pickNetwork,
    join,
    forget,
    openZone,
    pickZone,
  } = useNetwork();

  return (
    <Modal visible={visible} backdropColor={theme.scrim} style={OVERLAY}>
      {/* The sheet. */}
      <View
        style={{
          display: page === '' ? 'flex' : 'none',
          width: Wifi.available ? WIDE_WIDTH : COMPACT_WIDTH,
          backgroundColor: theme.surface,
          borderWidth: 1,
          borderColor: theme.line,
          borderRadius: 16,
          padding: 22,
          gap: 20,
        }}>
        <SheetHeader theme={theme} onClose={onClose} />
        <View style={{flexDirection: 'row', gap: 28}}>
          <View style={{width: 296, gap: 20}}>
            <ThemeRow
              theme={theme}
              themeName={themeName}
              onDark={onDark}
              onLight={onLight}
            />
            <Units
              theme={theme}
              unit={unit}
              onFahrenheit={onFahrenheit}
              onCelsius={onCelsius}
            />
          </View>
          {Wifi.available ? (
            <View style={{width: 296, gap: 20}}>
              <SettingRow
                theme={theme}
                label="WI-FI"
                value={wifiLine}
                onPress={() => openWifi()}
              />
              <SettingRow
                theme={theme}
                label="TIME ZONE"
                value={ZONES[zoneIndex].name}
                onPress={() => openZone()}
              />
            </View>
          ) : null}
        </View>
      </View>

      {/* The Wi-Fi page. */}
      <View
        style={{
          display: page === 'wifi' && pendingSsid === '' ? 'flex' : 'none',
          width: PAGE_WIDTH,
          height: PAGE_HEIGHT,
          backgroundColor: theme.surface,
          borderWidth: 1,
          borderColor: theme.line,
          borderRadius: 16,
          padding: PAGE_PADDING,
          gap: GAP,
        }}>
        <Header theme={theme} title="WI-FI  •  " detail={wifiLine}>
          <Button theme={theme} label="RESCAN" onPress={() => scan()} />
          {connectedSsid !== '' ? (
            <Button theme={theme} label="FORGET" onPress={() => forget()} />
          ) : null}
          <Button
            theme={theme}
            label="DONE"
            strong
            onPress={() => setPage('')}
          />
        </Header>
        <ScrollView style={{height: LIST_HEIGHT}}>
          <View style={{gap: 6}}>
            {wifiError !== '' ? (
              <Text
                style={{
                  fontSize: 10,
                  letterSpacing: 1,
                  color: theme.accents.heat,
                }}>
                {wifiError}
              </Text>
            ) : null}
            {scanning ? <Label theme={theme} text="SCANNING..." /> : null}
            {!scanning && networks.length === 0 ? (
              <Label theme={theme} text="NO NETWORKS FOUND" />
            ) : null}
            {networks.map(network => (
              <NetworkRow
                key={network.ssid}
                theme={theme}
                accessPoint={network}
                connected={network.ssid === connectedSsid}
                onPress={() => pickNetwork(network.ssid, network.secure)}
              />
            ))}
          </View>
        </ScrollView>
      </View>

      {/* The password for a secured network, at the top so its buttons stay clear of the keyboard. */}
      <View
        style={{
          display: page === 'wifi' && pendingSsid !== '' ? 'flex' : 'none',
          position: 'absolute',
          left: 0,
          top: 0,
          width: SCREEN_WIDTH,
          height: SCREEN_HEIGHT,
          alignItems: 'center',
          paddingTop: 36,
        }}>
        <View
          style={{
            width: PAGE_WIDTH,
            height: PASSWORD_PAGE_HEIGHT,
            backgroundColor: theme.surface,
            borderWidth: 1,
            borderColor: theme.line,
            borderRadius: 16,
            padding: PAGE_PADDING,
            gap: GAP,
          }}>
          <Header theme={theme} title="PASSWORD FOR " detail={pendingSsid}>
            <Button
              theme={theme}
              label="CANCEL"
              onPress={() => setPendingSsid('')}
            />
            <Button theme={theme} label="JOIN" strong onPress={() => join()} />
          </Header>
          <View style={{flexDirection: 'row', alignItems: 'center', gap: 10}}>
            <TextInput
              value={password}
              secureTextEntry={!showPassword}
              onChangeText={text => {
                setPassword(text);
                setPasswordError('');
              }}
              onSubmitEditing={() => join()}
              placeholder="Tap to type the password"
              placeholderTextColor={theme.dim}
              style={{
                flex: 1,
                height: 44,
                borderRadius: 9,
                paddingLeft: 12,
                paddingRight: 12,
                fontSize: 16,
                color: theme.foreground,
                backgroundColor: theme.trackBackground,
              }}
            />
            <Button
              theme={theme}
              label={showPassword ? 'HIDE' : 'SHOW'}
              onPress={() => setShowPassword(!showPassword)}
            />
          </View>
          <Text
            style={{
              fontSize: 10,
              letterSpacing: 1,
              color: passwordError !== '' ? theme.accents.heat : theme.dim,
            }}>
            {passwordError !== '' ? passwordError : 'SAVED ONCE IT CONNECTS'}
          </Text>
        </View>
      </View>

      {/* The time-zone page. */}
      <View
        style={{
          display: page === 'zone' ? 'flex' : 'none',
          width: PAGE_WIDTH,
          height: PAGE_HEIGHT,
          backgroundColor: theme.surface,
          borderWidth: 1,
          borderColor: theme.line,
          borderRadius: 16,
          padding: PAGE_PADDING,
          gap: GAP,
        }}>
        <Header theme={theme} title="TIME ZONE" detail="">
          <Button
            theme={theme}
            label="DONE"
            strong
            onPress={() => setPage('')}
          />
        </Header>
        <ScrollView style={{height: LIST_HEIGHT}}>
          <View style={{gap: 6}}>
            {zoneError !== '' ? (
              <Text
                style={{
                  fontSize: 10,
                  letterSpacing: 1,
                  color: theme.accents.heat,
                }}>
                {zoneError}
              </Text>
            ) : null}
            {ZONES.map((zone, index) => (
              <Pressable
                key={zone.tz}
                onPress={() => pickZone(index, zone.tz)}
                style={{
                  height: 44,
                  borderRadius: 9,
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingLeft: 14,
                  paddingRight: 14,
                  backgroundColor:
                    index === zoneIndex
                      ? theme.foreground
                      : theme.trackBackground,
                }}>
                <Text
                  style={{
                    flex: 1,
                    fontSize: 16,
                    color:
                      index === zoneIndex ? theme.background : theme.foreground,
                  }}>
                  {zone.name}
                </Text>
                <Text
                  style={{
                    fontSize: 12,
                    color: index === zoneIndex ? theme.background : theme.dim,
                  }}>
                  UTC{zone.utc}
                </Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}
