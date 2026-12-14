// Classes: instances made at module level. A field set in a method is kept without rendering again, so the screen
// shows it only once a state changes. Methods, getters and a setter, a constructor's arguments, a private field, a
// static, a class that extends another, an object in a field, an instance kept in a field, a function kept in one,
// and a class from another file.
import {useEffect, useState} from 'react';
import {View, Text, Pressable, StyleSheet} from 'embedded-react';
import {meter} from './classes/Meter';

class Counter {
  count = 0;
  #calls = 0;

  constructor(private step: number) {}

  next() {
    this.#calls++;
    this.count += this.step;
    return this.count;
  }

  get doubled() {
    return this.count * 2;
  }

  get calls() {
    return this.#calls;
  }

  set start(value: number) {
    this.count = value;
  }

  nextCall() {
    return this.#calls++;
  }
}

class Bus {
  sent = 0;
  last = 'none';

  publish(topic: string) {
    this.sent += 1;
    this.last = topic;
  }
}

class Shape {
  static moved = 0;
  readonly sides: number;

  constructor(sides: number) {
    this.sides = sides;
  }

  describe() {
    return 'sides ' + this.sides;
  }
}

class Square extends Shape {
  position = {x: 0, y: 0};
  on = false;

  constructor(private bus: Bus) {
    super(4);
  }

  describe() {
    return 'square, ' + super.describe();
  }

  move(by: number) {
    for (let step = 0; step < by; step++) {
      this.position.x += 2;
    }
    this.position.y -= 1;
    this.on = !this.on;
    this.bus.publish(this.on ? 'on' : 'off');
    Shape.moved++;
  }

  home = () => {
    this.position = {x: 0, y: 0};
    this.bus.publish('home');
  };
}

const counter = new Counter(2);
const bus = new Bus();
const square = new Square(bus);

function Reader({onPress}: {onPress: () => void}) {
  return (
    <Pressable style={styles.button} onPress={onPress}>
      <Text style={styles.buttonText}>x2 {counter.doubled}</Text>
    </Pressable>
  );
}

export function App() {
  const [shown, setShown] = useState(0);
  const [renders, setRenders] = useState(0);

  useEffect(() => {
    bus.publish('mount');
  }, []);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => setShown(counter.next())}>
          <Text style={styles.buttonText}>next</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => counter.next()}>
          <Text style={styles.buttonText}>quiet</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => {
            square.move(3);
            meter.add(5);
            setRenders(renders + 1);
          }}>
          <Text style={styles.buttonText}>move</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={square.home}>
          <Text style={styles.buttonText}>home</Text>
        </Pressable>
      </View>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => {
            counter.start = 100;
            setShown(counter.nextCall() + 50);
          }}>
          <Text style={styles.buttonText}>start</Text>
        </Pressable>
        <Reader onPress={() => setShown(counter.next())} />
      </View>
      <Text style={styles.text}>
        shown {shown} count {counter.count} calls {counter.calls}
      </Text>
      <Text style={[styles.text, {color: square.on ? '#60e080' : '#f0f0f0'}]}>
        {square.describe()} at {square.position.x},{square.position.y}
      </Text>
      <Text style={styles.text}>
        bus {bus.sent} {bus.last} moved {Shape.moved} renders {renders}
      </Text>
      <Text style={styles.text}>meter {meter.reading}</Text>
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
