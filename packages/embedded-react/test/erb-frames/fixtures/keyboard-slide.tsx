// An input low on the screen: the keyboard slides in over it, and the scene shifts up with the keyboard.

import {useState} from 'react';
import {StyleSheet, Text, TextInput, View} from 'embedded-react';

export function App() {
  const [text, setText] = useState('');

  return (
    <View style={styles.root}>
      <Text style={styles.label}>[{text}]</Text>
      <View style={styles.band} />
      <TextInput
        style={styles.input}
        value={text}
        placeholder="type here"
        onChangeText={next => setText(next)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 10},
  label: {fontSize: 16, color: '#203040'},
  band: {height: 180, borderRadius: 6, backgroundColor: '#2a9d8f'},
  input: {
    height: 36,
    borderWidth: 1,
    borderColor: '#9aa8b8',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 16,
  },
});
