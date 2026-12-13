// State changes that cannot move a box, and ones that can: a card and a dial whose look follows state, a one-line
// label of a set width, and a label as wide as its text.
import {useState} from 'react';
import {View, Text, Pressable, Dial, StyleSheet} from 'embedded-react';

export function App() {
  const [lit, setLit] = useState(false);
  const [count, setCount] = useState(0);
  const [grown, setGrown] = useState(false);

  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => setLit(!lit)} />
        <Pressable style={styles.button} onPress={() => setCount(count + 1)} />
        <Pressable style={styles.button} onPress={() => setGrown(!grown)} />
      </View>
      <View
        style={[
          styles.card,
          {
            backgroundColor: lit ? '#ffb020' : '#304050',
            borderColor: lit ? '#ffffff' : '#607080',
            opacity: lit ? 1 : 0.6,
            shadowColor: lit ? '#ffb020' : '#000000',
            shadowOpacity: lit ? 0.8 : 0.3,
            transform: [{translateX: lit ? 30 : 0}],
          },
        ]}
      />
      <Dial
        style={styles.dial}
        value={lit ? 80 : 25}
        min={0}
        max={100}
        startAngle={lit ? 180 : 150}
        sweepAngle={lit ? 180 : 240}
        thickness={8}
        trackColor="#30404f"
        indicatorColor={lit ? '#ffb020' : '#40a0ff'}
      />
      <Text style={styles.fixed} numberOfLines={1}>
        Presses {count}
      </Text>
      <View style={styles.row}>
        <Text style={styles.loose}>{grown ? 'A longer label' : 'Short'}</Text>
        <View style={styles.marker} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#101820', padding: 10, gap: 10},
  row: {flexDirection: 'row', gap: 10},
  button: {width: 60, height: 36, borderRadius: 6, backgroundColor: '#3060c0'},
  card: {
    width: 120,
    height: 40,
    borderRadius: 8,
    borderWidth: 2,
    shadowRadius: 6,
  },
  dial: {width: 80, height: 80},
  fixed: {width: 160, fontSize: 16, color: '#f0f0f0'},
  loose: {fontSize: 16, color: '#b0c0d0'},
  marker: {width: 16, height: 16, backgroundColor: '#60e080'},
});
