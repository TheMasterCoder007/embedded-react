// Where a press landed: a bar that fills to the tap, and a pad in a scrolled list, moved by a transform, that
// reports the point each press event carries, on the pad and on the screen.
import {useCallback, useState} from 'react';
import {Pressable, ScrollView, StyleSheet, Text, View} from 'embedded-react';
import type {PressEvent} from 'embedded-react';

export function App() {
  const [seek, setSeek] = useState(0);
  const [tapX, setTapX] = useState(0);
  const [tapY, setTapY] = useState(0);
  const [pageX, setPageX] = useState(0);
  const [pageY, setPageY] = useState(0);
  const [inX, setInX] = useState(0);
  const [inY, setInY] = useState(0);
  const [outX, setOutX] = useState(0);
  const [outY, setOutY] = useState(0);
  const [heldX, setHeldX] = useState(0);
  const [heldY, setHeldY] = useState(0);
  const onPadOut = useCallback((event: PressEvent) => {
    setOutX(event.nativeEvent.locationX);
    setOutY(event.nativeEvent.locationY);
  }, []);
  return (
    <View style={styles.root}>
      <Text style={styles.label}>bar {seek}</Text>
      <Pressable
        style={styles.bar}
        onPress={event => {
          setSeek(event.nativeEvent.locationX);
          setTapX(event.nativeEvent.locationX);
          setTapY(event.nativeEvent.locationY);
          setPageX(event.nativeEvent.pageX);
          setPageY(event.nativeEvent.pageY);
        }}>
        <View style={[styles.fill, {width: seek}]} />
      </Pressable>
      <Text style={styles.label}>
        at {tapX},{tapY} page {pageX},{pageY}
      </Text>
      <Text style={styles.label}>
        in {inX},{inY} out {outX},{outY}
      </Text>
      <Text style={styles.label}>
        held {heldX},{heldY}
      </Text>
      <ScrollView style={styles.scroll}>
        <View style={styles.spacer} />
        <Pressable
          style={styles.pad}
          onPressIn={event => {
            setInX(event.nativeEvent.locationX);
            setInY(event.nativeEvent.locationY);
          }}
          onPressOut={onPadOut}
          onLongPress={event => {
            setHeldX(event.nativeEvent.locationX);
            setHeldY(event.nativeEvent.locationY);
          }}
        />
        <View style={styles.tail} />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#ffffff', padding: 8, gap: 8},
  label: {height: 20, fontSize: 16, color: '#102030'},
  bar: {marginLeft: 20, width: 200, height: 30, backgroundColor: '#e0e0e0'},
  fill: {height: 30, backgroundColor: '#405060'},
  scroll: {height: 100, borderWidth: 2, borderColor: '#405060'},
  spacer: {height: 60, backgroundColor: '#f0e0c0'},
  pad: {
    marginLeft: 40,
    width: 120,
    height: 60,
    backgroundColor: '#c0d8f0',
    transform: [{translateX: 10}],
  },
  tail: {height: 100, backgroundColor: '#f0e0c0'},
});
