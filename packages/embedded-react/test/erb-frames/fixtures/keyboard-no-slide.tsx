// A keyboard with no slide: it is up, and takes a key, the frame after the input is focused.

import {useState} from 'react';
import {
  StyleSheet,
  Text,
  TextInput,
  View,
  setKeyboardConfig,
} from 'embedded-react';

setKeyboardConfig({slideDuration: 0});

export function App() {
  const [text, setText] = useState('');

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={text}
        placeholder="type here"
        onChangeText={next => setText(next)}
      />
      <Text style={styles.label}>[{text}]</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 10},
  input: {
    height: 36,
    borderWidth: 1,
    borderColor: '#9aa8b8',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 16,
  },
  label: {fontSize: 16, color: '#203040'},
});
