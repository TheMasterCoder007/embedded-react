// Saved data: four fields the firmware's storage module keeps. Each button writes one, and the last clears them all.
// The states start from the fields, so a restart shows what was stored.
import {useState} from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  clearSavedData,
  savedData,
} from 'embedded-react';
import type {Int} from 'embedded-react';

interface AppData {
  brightness: Int;
  setTemp: number;
  vesselName: string;
  isFahrenheit: boolean;
}

const Saved = savedData<AppData>({
  brightness: 80,
  setTemp: 21,
  vesselName: 'Boat',
  isFahrenheit: false,
});

function Unit() {
  const [unit] = useState(() => (Saved.isFahrenheit ? 'F' : 'C'));
  return <Text style={styles.text}>unit started as {unit}</Text>;
}

export function App() {
  const [brightness, setBrightness] = useState(Saved.brightness);
  const [temp, setTemp] = useState(Saved.setTemp);
  const [name, setName] = useState(Saved.vesselName);
  const [dimmed, setDimmed] = useState(Saved.brightness < 50);
  const [writes, setWrites] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            Saved.brightness -= 35;
            setBrightness(Saved.brightness);
            setDimmed(Saved.brightness < 50);
          }}>
          <Text style={styles.buttonText}>dim</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            Saved.setTemp = temp + 0.5;
            setTemp(Saved.setTemp);
          }}>
          <Text style={styles.buttonText}>warm</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            Saved.vesselName = 'Ship';
            setName(Saved.vesselName);
          }}>
          <Text style={styles.buttonText}>name</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            Saved.isFahrenheit = !Saved.isFahrenheit;
            setWrites(count => count + 1);
          }}>
          <Text style={styles.buttonText}>unit</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            clearSavedData(Saved);
            setBrightness(Saved.brightness);
            setTemp(Saved.setTemp);
            setName(Saved.vesselName);
            setDimmed(false);
            setWrites(count => count + 1);
          }}>
          <Text style={styles.buttonText}>clear</Text>
        </Pressable>
      </View>
      <Text style={styles.text}>
        brightness {brightness} {dimmed ? 'dim' : 'bright'}
      </Text>
      <Text style={styles.text}>temp {temp.toFixed(1)}</Text>
      <Text style={styles.text}>name {name}</Text>
      <Text style={styles.text}>
        unit {Saved.isFahrenheit ? 'F' : 'C'} after {writes}
      </Text>
      <Text style={styles.text}>held {Saved.brightness}</Text>
      <Unit />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 8, gap: 4},
  bar: {flexDirection: 'row', gap: 4, height: 24},
  button: {
    width: 40,
    height: 24,
    borderRadius: 4,
    backgroundColor: '#3060c0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {fontSize: 10, color: '#ffffff'},
  text: {fontSize: 10, color: '#f0f0f0'},
});
