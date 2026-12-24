// Dial tracks: a ring of three bands made by stacking Dials whose tracks are clear, beside one with the default track.
import {View, Dial, StyleSheet} from 'embedded-react';

export function App() {
  return (
    <View style={styles.root}>
      <View style={styles.stack}>
        <Dial
          style={styles.band}
          value={30}
          thickness={12}
          trackColor="#30404f"
          indicatorColor="#40a0ff"
        />
        <Dial
          style={styles.band}
          valueStart={40}
          value={65}
          range
          thickness={12}
          trackColor="transparent"
          indicatorColor="#40c060"
        />
        <Dial
          style={styles.band}
          valueStart={75}
          value={100}
          range
          thickness={12}
          trackColor="#00000000"
          indicatorColor="#ff8040"
        />
      </View>
      <Dial style={styles.dial} value={50} thickness={12} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#e0e8f0',
    alignItems: 'center',
    padding: 12,
  },
  stack: {width: 140, height: 140, marginBottom: 12},
  band: {position: 'absolute', left: 0, top: 0, width: 140, height: 140},
  dial: {width: 140, height: 140},
});
