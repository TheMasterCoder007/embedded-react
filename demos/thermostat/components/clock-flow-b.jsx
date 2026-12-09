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
import {Pressable, Text} from 'embedded-react';
import {Wifi} from 'example-device';
import {MINUTE, MONTHS, WEEKDAYS} from './calendar.js';
import {THEMES} from '../theme.js';

// Flow B's header clock, drawn as clock.jsx's HeaderClock is in Flow A. It shows the board's network time in the
// saved time zone, so render it only where Wifi.available is true.

const THEME = THEMES.dark;
const CLOCK_POLL_MS = 1000;
const MS_PER_SECOND = 1000;
const DAY = 1440 * MINUTE;
// Days since 1970 stay far below this; taking them modulo it makes them a 32-bit number Flow B can do date maths on.
const DAYS_LIMIT = 1000000;

// The civil-date algorithm calendar.js uses, counting in 400-year eras from 0000-03-01.
const DAYS_PER_ERA = 146097;
const EPOCH_DAYS = 719468; // 0000-03-01 to 1970-01-01

/** The header readout: the local time and date once the board has synced, and --:-- until then. */
export function HeaderClock({onPress}) {
  const [known, setKnown] = useState(false);
  const [timeText, setTimeText] = useState('--:--');
  const [dateText, setDateText] = useState('SET CLOCK');

  // Checked once a second, which also follows a new time zone or a daylight-saving change.
  useEffect(() => {
    const timer = setInterval(() => {
      if (Wifi.available && Wifi.timeKnown()) {
        const localMs = Date.now() + Wifi.utcOffsetSeconds() * MS_PER_SECOND;
        const days = Math.floor(localMs / DAY) % DAYS_LIMIT;
        const minuteOfDay = Math.floor((localMs % DAY) / MINUTE);
        const hour = Math.floor(minuteOfDay / 60);
        const minute = minuteOfDay % 60;
        const hour12 = hour % 12 === 0 ? 12 : hour % 12;

        const shiftedDays = days + EPOCH_DAYS;
        const era = Math.floor(shiftedDays / DAYS_PER_ERA);
        const dayOfEra = shiftedDays - era * DAYS_PER_ERA;
        const yearOfEra = Math.floor(
          (dayOfEra -
            Math.floor(dayOfEra / 1460) +
            Math.floor(dayOfEra / 36524) -
            Math.floor(dayOfEra / 146096)) /
            365,
        );
        const dayOfYear =
          dayOfEra -
          (365 * yearOfEra +
            Math.floor(yearOfEra / 4) -
            Math.floor(yearOfEra / 100));
        const shiftedMonth = Math.floor((5 * dayOfYear + 2) / 153);
        const month = shiftedMonth < 10 ? shiftedMonth + 3 : shiftedMonth - 9;
        const day = dayOfYear - Math.floor((153 * shiftedMonth + 2) / 5) + 1;

        setTimeText(
          hour12 +
            ':' +
            (minute < 10 ? '0' : '') +
            minute +
            ' ' +
            (hour < 12 ? 'AM' : 'PM'),
        );
        setDateText(
          WEEKDAYS[(days + 4) % 7] + ', ' + MONTHS[month - 1] + ' ' + day,
        );
        setKnown(true);
      }
    }, CLOCK_POLL_MS);
    return () => clearInterval(timer);
  }, []);

  return (
    <Pressable onPress={onPress} style={{alignItems: 'flex-end', gap: 3}}>
      <Text
        style={{
          fontSize: 20,
          fontWeight: '500',
          color: known ? THEME.foreground : THEME.dim,
        }}>
        {timeText}
      </Text>
      <Text style={{fontSize: 10, letterSpacing: 1, color: THEME.dim}}>
        {dateText}
      </Text>
    </Pressable>
  );
}
