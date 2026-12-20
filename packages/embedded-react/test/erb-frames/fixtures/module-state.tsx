// Module-level state outside a class: a `let` that is set, and an object literal with methods. Setting either is
// kept without rendering again, so the screen shows it only once a state changes. A number, a boolean and a string
// in a `let`, set from a handler, an effect, a timer and a helper; an object's methods, a getter, an arrow function
// that reads the object by its name, the object passed as a prop, and both from another file.
import {useEffect, useState} from 'react';
import {View, Text, Pressable, StyleSheet} from 'embedded-react';
import {add, tally, total} from './module-state/tally';

let hits = 0;
let armed = false;
let label = 'none';
let mounted = 0;
let late = 0;

const counter = {
  value: 0,
  step: 3,
  bump() {
    this.value += this.step;
    return this.value;
  },
  get doubled() {
    return this.value * 2;
  },
  reset: () => {
    counter.value = 0;
  },
};

function flip() {
  armed = !armed;
  label = armed ? 'armed' : 'safe';
}

function Reader({store}: {store: typeof counter}) {
  const [seen, setSeen] = useState(0);
  return (
    <Pressable style={styles.button} onPress={() => setSeen(store.bump())}>
      <Text style={styles.buttonText}>
        x2 {store.doubled} {seen}
      </Text>
    </Pressable>
  );
}

export function App() {
  const [shown, setShown] = useState(0);
  const [renders, setRenders] = useState(0);

  useEffect(() => {
    mounted = 7;
  }, []);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            hits += 1;
            setShown(hits);
          }}>
          <Text style={styles.buttonText}>hit</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            hits++;
          }}>
          <Text style={styles.buttonText}>quiet</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            counter.bump();
            setRenders(renders + 1);
          }}>
          <Text style={styles.buttonText}>bump</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            counter.reset();
            setRenders(renders + 1);
          }}>
          <Text style={styles.buttonText}>reset</Text>
        </Pressable>
      </View>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            flip();
            setRenders(renders + 1);
          }}>
          <Text style={styles.buttonText}>flip</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            add(5);
            setShown(tally.record());
          }}>
          <Text style={styles.buttonText}>far</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            setTimeout(() => {
              late += 2;
              setRenders(count => count + 1);
            }, 100);
          }}>
          <Text style={styles.buttonText}>later</Text>
        </Pressable>
        <Reader store={counter} />
      </View>
      <Text style={styles.text}>
        shown {shown} hits {hits} mounted {mounted} late {late}
      </Text>
      <Text style={[styles.text, {color: armed ? '#60e080' : '#f0f0f0'}]}>
        {label} counter {counter.value} x2 {counter.doubled}
      </Text>
      <Text style={styles.text}>
        total {total} entries {tally.entries} renders {renders}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 8, gap: 4},
  bar: {flexDirection: 'row', gap: 4, height: 24},
  button: {
    width: 48,
    height: 24,
    borderRadius: 4,
    backgroundColor: '#3060c0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {fontSize: 10, color: '#ffffff'},
  text: {fontSize: 10, color: '#f0f0f0'},
});
