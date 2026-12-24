// textAlign: text aligned each way, a wrapped paragraph centred, a line a button moves, and a Button's centred label.
import {useState} from 'react';
import {Button, Pressable, StyleSheet, Text, View} from 'embedded-react';

export function App() {
  const [right, setRight] = useState(false);
  return (
    <View style={styles.root}>
      <Pressable style={styles.button} onPress={() => setRight(!right)}>
        <Text style={styles.label}>move</Text>
      </Pressable>
      <Text style={styles.line}>auto</Text>
      <Text style={[styles.line, {textAlign: 'left'}]}>left</Text>
      <Text style={[styles.line, {textAlign: 'center'}]}>center</Text>
      <Text style={[styles.line, {textAlign: 'right'}]}>right</Text>
      <Text style={[styles.line, {textAlign: 'center'}]}>
        a paragraph long enough to take three lines, each one centred
      </Text>
      <Text style={[styles.line, {textAlign: right ? 'right' : 'auto'}]}>
        moved
      </Text>
      <Button title="Save" />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#e0e8f0', padding: 12, gap: 8},
  button: {height: 40, borderRadius: 6, padding: 8, backgroundColor: '#90c0f0'},
  label: {fontSize: 16, color: '#102030'},
  line: {fontSize: 16, color: '#102030', textAlign: 'auto'},
});
