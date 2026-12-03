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

import {useState, useEffect} from 'react';
import type {JSX} from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  useNativeEvent,
} from 'embedded-react';
import {Chip, Thermometer, Motion} from 'example-device';

// Watch face — a two-page swipe pager, sized for the Waveshare RP2040-Touch-LCD-1.69 (240×280):
//   • page 0: a digital watch face (clock, weekday/date, the chip, its temperature, a live step counter)
//   • page 1: a bubble level (a dot that rolls with the board's tilt)
// Swipe right-to-left to drag the level page over; release, and it eases to settle as the active page.
//
// It runs in both flows. The pager is a `horizontal pagingEnabled` ScrollView: the engine follows the finger and
// settles the release on a page, so a swipe runs no app code and lays nothing out again.
//
// What the board knows comes from native modules, imported from the boards' device package (examples/device). Each
// board's firmware provides them in C, and the simulator runs on the package's mocks. Every board has the chip,
// whose once-a-second event drives the clock. The thermometer and the motion sensor are optional: a board without
// one shows "--" in its place.
//
// There is no RTC, so the clock shows the time since boot, from 12:00:00 AM.

// ----------------------------------------------------------------------------------------------------
// Model
// ----------------------------------------------------------------------------------------------------
const PAGE_WIDTH = screen.width;
const PAGE_HEIGHT = screen.height;

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_HALF_DAY = 43200;
const MS_PER_SECOND = 1000;
const MEASURE_EVERY_SECONDS = 5;
const BYTES_PER_KILOBYTE = 1024;
const LEVEL_PX = 8;

// ----------------------------------------------------------------------------------------------------
// Design tokens
// ----------------------------------------------------------------------------------------------------
const theme = {
  background: '#0d0d0f',
  card: '#1b1b1e',
  cardBorder: '#2a2a2e',
  white: '#f5f5f7',
  muted: '#8a8a8e',
  colon: '#5a5a5e',
  amber: '#ff9f0a',
  green: '#34c759',
  red: '#ff453a',
  cyan: '#38bdf8',
  pillText: '#1b1300',
};

// ----------------------------------------------------------------------------------------------------
// Shared components
// ----------------------------------------------------------------------------------------------------

interface StatCardProps {
  dot: string;
  label: string;
  value: string;
}

/** One bottom stat card: a colored dot + label, then a big value. */
function StatCard({dot, label, value}: StatCardProps): JSX.Element {
  return (
    <View style={styles.card}>
      <View style={styles.cardHeader}>
        <View style={[styles.dot, {backgroundColor: dot}]} />
        <Text style={styles.cardLabel}>{label}</Text>
      </View>
      <Text style={styles.cardValue}>{value}</Text>
    </View>
  );
}

// ----------------------------------------------------------------------------------------------------
// Page 0 — the watch face
// ----------------------------------------------------------------------------------------------------
interface WatchFaceProps {
  seconds: number;
  chipName: string;
  freeKilobytes: number;
  temperature: string;
  steps: string;
}

function WatchFace({
  seconds,
  chipName,
  freeKilobytes,
  temperature,
  steps,
}: WatchFaceProps): JSX.Element {
  return (
    <View style={styles.page}>
      <View style={styles.topBar}>
        <View>
          <Text style={styles.weekday}>WEDNESDAY</Text>
          <Text style={styles.date}>Jan 1, 2020</Text>
        </View>
        <View style={styles.chip}>
          <Text style={styles.chipName}>{chipName}</Text>
          <Text style={styles.chipMemory}>{freeKilobytes} KB free</Text>
        </View>
      </View>

      <View style={styles.middle}>
        <View style={styles.timeRow}>
          <Text style={styles.time}>
            {((Math.floor(seconds / SECONDS_PER_HOUR) + 11) % 12) + 1}
          </Text>
          <Text style={styles.timeColon}>:</Text>
          <Text style={styles.time}>
            {Math.floor(
              (Math.floor(seconds / SECONDS_PER_MINUTE) % SECONDS_PER_MINUTE) /
                10,
            )}
            {(Math.floor(seconds / SECONDS_PER_MINUTE) % SECONDS_PER_MINUTE) %
              10}
          </Text>
        </View>
        <View style={styles.metaRow}>
          <Text style={styles.ampm}>
            {Math.floor(seconds / SECONDS_PER_HALF_DAY) % 2 === 0 ? 'AM' : 'PM'}
          </Text>
          <View style={styles.pill}>
            <Text style={styles.pillText}>
              {Math.floor((seconds % SECONDS_PER_MINUTE) / 10)}
              {(seconds % SECONDS_PER_MINUTE) % 10}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.cardsRow}>
        <StatCard dot={theme.red} label="TEMP °C" value={temperature} />
        <StatCard dot={theme.green} label="STEPS" value={steps} />
      </View>
    </View>
  );
}

// ----------------------------------------------------------------------------------------------------
// Page 1 — a bubble level (the dot rolls with the board's tilt)
// ----------------------------------------------------------------------------------------------------
interface LevelPageProps {
  dotX: number;
  dotY: number;
}

function LevelPage({dotX, dotY}: LevelPageProps): JSX.Element {
  return (
    <View style={styles.page}>
      <Text style={styles.levelTitle}>LEVEL</Text>
      <View style={styles.levelArea}>
        {Motion.available ? (
          <View style={styles.target}>
            <View style={styles.crossHorizontal} />
            <View style={styles.crossVertical} />
            <View style={styles.centerRing} />
            {/* The dot: parked at the target center, then nudged by dynamic margins = the tilt offset. Turns
                green when it settles inside the center ring (the board is level). */}
            <View
              style={[
                styles.levelDot,
                {
                  marginLeft: dotX,
                  marginTop: dotY,
                  backgroundColor:
                    Math.abs(dotX) < LEVEL_PX && Math.abs(dotY) < LEVEL_PX
                      ? theme.green
                      : theme.amber,
                },
              ]}
            />
          </View>
        ) : (
          <Text style={styles.levelMissing}>
            No motion sensor on this board
          </Text>
        )}
      </View>
    </View>
  );
}

// ----------------------------------------------------------------------------------------------------
// App — the swipe pager
// ----------------------------------------------------------------------------------------------------
export function App(): JSX.Element {
  const [seconds, setSeconds] = useState(0); // seconds since boot
  const [chipName, setChipName] = useState('');
  const [freeKilobytes, setFreeKilobytes] = useState(0);
  const [temperature, setTemperature] = useState('--');
  const [steps, setSteps] = useState('--');
  const [dotX, setDotX] = useState(0); // the level dot's offset in px
  const [dotY, setDotY] = useState(0);

  // A call is quick: the name and free memory come straight back. A reading takes a while, so measure() starts
  // one and the thermometer posts `reading` when it is done.
  useEffect(() => {
    setChipName(Chip.name());
    setFreeKilobytes(Math.floor(Chip.freeMemory() / BYTES_PER_KILOBYTE));
    if (Thermometer.available) Thermometer.measure();
  }, []);

  useNativeEvent(Chip, 'second', uptimeMs => {
    const uptime = Math.floor(uptimeMs / MS_PER_SECOND);
    setSeconds(uptime);
    if (uptime % MEASURE_EVERY_SECONDS === 0) {
      setFreeKilobytes(Math.floor(Chip.freeMemory() / BYTES_PER_KILOBYTE));
      if (Thermometer.available) Thermometer.measure();
    }
  });
  useNativeEvent(Thermometer, 'reading', celsius =>
    setTemperature(`${Math.round(celsius)}`),
  );
  useNativeEvent(Motion, 'steps', count => setSteps(`${count}`));
  useNativeEvent(Motion, 'tilt', ({x, y}) => {
    setDotX(x);
    setDotY(y);
  });

  return (
    <ScrollView horizontal pagingEnabled style={styles.root}>
      <WatchFace
        seconds={seconds}
        chipName={chipName}
        freeKilobytes={freeKilobytes}
        temperature={temperature}
        steps={steps}
      />
      <LevelPage dotX={dotX} dotY={dotY} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: theme.background},
  page: {
    width: PAGE_WIDTH,
    height: PAGE_HEIGHT,
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 14,
  },

  // --- Watch face ---
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  weekday: {
    color: theme.white,
    fontSize: 16,
    fontWeight: 'bold',
    letterSpacing: 1,
  },
  date: {color: theme.amber, fontSize: 12, fontWeight: '500', marginTop: 2},
  chip: {alignItems: 'flex-end'},
  chipName: {color: theme.green, fontSize: 16, fontWeight: '600'},
  chipMemory: {
    color: theme.muted,
    fontSize: 12,
    fontWeight: '500',
    marginTop: 2,
  },

  middle: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  timeRow: {flexDirection: 'row', alignItems: 'center'},
  time: {
    color: theme.white,
    fontSize: 48,
    fontWeight: 'bold',
    letterSpacing: 1,
  },
  timeColon: {
    color: theme.colon,
    fontSize: 48,
    fontWeight: 'bold',
    marginHorizontal: 4,
  },
  metaRow: {flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 8},
  ampm: {color: theme.muted, fontSize: 12, fontWeight: '600', letterSpacing: 1},
  pill: {
    backgroundColor: theme.amber,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 2,
    minWidth: 30,
    alignItems: 'center',
  },
  pillText: {color: theme.pillText, fontSize: 12, fontWeight: 'bold'},

  cardsRow: {flexDirection: 'row', gap: 10},
  card: {
    flex: 1,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.cardBorder,
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  cardHeader: {flexDirection: 'row', alignItems: 'center', gap: 6},
  dot: {width: 7, height: 7, borderRadius: 4},
  cardLabel: {
    color: theme.muted,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 1,
  },
  cardValue: {color: theme.white, fontSize: 24, fontWeight: 'bold'},

  // --- Level page ---
  levelTitle: {
    color: theme.white,
    fontSize: 20,
    fontWeight: 'bold',
    letterSpacing: 2,
    marginTop: 6,
  },
  levelArea: {flex: 1, alignItems: 'center', justifyContent: 'center'},
  target: {
    width: 168,
    height: 168,
    borderRadius: 84,
    borderWidth: 2,
    borderColor: theme.cardBorder,
    backgroundColor: theme.card,
  },
  crossHorizontal: {
    position: 'absolute',
    left: 16,
    right: 16,
    top: 81,
    height: 1,
    backgroundColor: theme.cardBorder,
  },
  crossVertical: {
    position: 'absolute',
    top: 16,
    bottom: 16,
    left: 81,
    width: 1,
    backgroundColor: theme.cardBorder,
  },
  centerRing: {
    position: 'absolute',
    left: 70,
    top: 70,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.muted,
  },
  levelMissing: {color: theme.muted, fontSize: 12, fontWeight: '500'},
  levelDot: {
    position: 'absolute',
    left: 74,
    top: 74,
    width: 16,
    height: 16,
    borderRadius: 8,
  },
});
