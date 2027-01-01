// Readouts in an imported font, at the largest size there is and at half of it, both showing state. The press changes
// the numbers and how many digits the large one has.
import {useState} from 'react';
import {Pressable, StyleSheet, Text} from 'embedded-react';
import Inter from '../../../../../assets/fonts/Inter-Regular.ttf';

export function App() {
  const [speed, setSpeed] = useState(8);
  return (
    <Pressable style={styles.root} onPress={() => setSpeed(speed + 39)}>
      <Text style={styles.speed}>{speed}</Text>
      <Text style={styles.ratio}>{(speed / 10).toFixed(1)}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#10141c'},
  speed: {
    position: 'absolute',
    left: 16,
    top: 0,
    fontFamily: Inter,
    fontSize: 500,
    color: '#ffffff',
  },
  ratio: {
    position: 'absolute',
    left: 640,
    top: 160,
    fontFamily: Inter,
    fontSize: 250,
    color: '#ffb000',
  },
});
