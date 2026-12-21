// A setter's argument is worked out once, before the setter runs. Each setter reads `value` again after setting its
// field, and is given a value read from that field: through its getter, by a compound assignment, and from a method
// that changes a field. An object's setters and a class instance's.
import {useState} from 'react';
import {View, Text, Pressable, StyleSheet} from 'embedded-react';

const store = {
  $on: false,
  $total: 0,
  last: 0,
  steps: 0,
  get on() {
    return this.$on;
  },
  set on(value: boolean) {
    this.$on = value;
    this.last = value ? 1 : 2;
  },
  get total() {
    return this.$total;
  },
  set total(value: number) {
    this.$total = value;
    this.last = this.$total + value;
  },
  next() {
    this.steps += 1;
    return this.steps * 10;
  },
};

class Meter {
  $on = false;
  $total = 0;
  last = 0;
  steps = 0;

  get on() {
    return this.$on;
  }

  set on(value: boolean) {
    this.$on = value;
    this.last = value ? 1 : 2;
  }

  get total() {
    return this.$total;
  }

  set total(value: number) {
    this.$total = value;
    this.last = this.$total + value;
  }

  next() {
    this.steps += 1;
    return this.steps * 10;
  }
}

const meter = new Meter();

export function App() {
  const [shown, setShown] = useState(0);
  const [presses, setPresses] = useState(0);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            store.on = !store.on;
            setShown(store.last);
            setPresses(presses + 1);
          }}>
          <Text style={styles.buttonText}>flip</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            store.total += 2;
            setShown(store.last);
            setPresses(presses + 1);
          }}>
          <Text style={styles.buttonText}>add</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            store.total = store.next();
            setShown(store.last);
            setPresses(presses + 1);
          }}>
          <Text style={styles.buttonText}>next</Text>
        </Pressable>
      </View>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            meter.on = !meter.on;
            setShown(meter.last);
            setPresses(presses + 1);
          }}>
          <Text style={styles.buttonText}>flip</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            meter.total += 2;
            setShown(meter.last);
            setPresses(presses + 1);
          }}>
          <Text style={styles.buttonText}>add</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            meter.total = meter.next();
            setShown(meter.last);
            setPresses(presses + 1);
          }}>
          <Text style={styles.buttonText}>next</Text>
        </Pressable>
      </View>
      <Text style={styles.text}>
        shown {shown} presses {presses}
      </Text>
      <Text style={[styles.text, {color: store.on ? '#60e080' : '#f0f0f0'}]}>
        object total {store.total} last {store.last} steps {store.steps}
      </Text>
      <Text style={[styles.text, {color: meter.on ? '#60e080' : '#f0f0f0'}]}>
        instance total {meter.total} last {meter.last} steps {meter.steps}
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
