// A Date read through its getters, in render, in an effect and in a handler, and a dice rolled with Math.random.
import {useEffect, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/** 2023-11-14 22:13:20 UTC. */
const START_MS = 1700000000000;
const MINUTE_MS = 60000;
const HOUR_MS = 3600000;
const DICE_SIDES = 6;

export function App() {
  const [at, setAt] = useState(START_MS);
  const [bootYear, setBootYear] = useState(0);
  const [pressDay, setPressDay] = useState(0);
  const [pressHours, setPressHours] = useState(0);
  const [rolls, setRolls] = useState(0);
  const [inRange, setInRange] = useState(true);

  useEffect(() => {
    setBootYear(new Date().getFullYear());
  }, []);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            setAt(Math.floor(Date.now() / MINUTE_MS) * MINUTE_MS);
            setPressDay(new Date().getDay());
            setPressHours(new Date().getHours());
          }}>
          <Text style={styles.buttonText}>now</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => setAt(at + 25 * HOUR_MS)}>
          <Text style={styles.buttonText}>later</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            const roll = Math.floor(Math.random() * DICE_SIDES) + 1;
            setRolls(rolls + 1);
            setInRange(inRange && roll >= 1 && roll <= DICE_SIDES);
          }}>
          <Text style={styles.buttonText}>roll</Text>
        </Pressable>
      </View>
      <Text style={styles.label}>
        {DAYS[new Date(at).getDay()]} {new Date(at).getDate()}{' '}
        {MONTHS[new Date(at).getMonth()]} {new Date(at).getFullYear()}
      </Text>
      <Text style={styles.label}>
        {String(new Date(at).getHours()).padStart(2, '0')}:
        {String(new Date(at).getMinutes()).padStart(2, '0')}:
        {String(new Date(at).getSeconds()).padStart(2, '0')}
      </Text>
      <Text style={styles.label}>booted in {bootYear}</Text>
      <Text style={styles.label}>
        pressed on day {pressDay} at {pressHours}
      </Text>
      <Text style={styles.label}>
        {rolls} rolls {inRange ? 'in range' : 'out of range'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#ffffff', padding: 8, gap: 8},
  bar: {flexDirection: 'row', gap: 8, height: 40},
  button: {
    width: 68,
    height: 40,
    backgroundColor: '#405060',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {fontSize: 16, color: '#ffffff'},
  label: {height: 20, fontSize: 16, color: '#102030'},
});
