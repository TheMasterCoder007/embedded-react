// A TextInput edited in the middle: a keyboard with cursor-left and cursor-right keys, one labelled and one not.
import {useState} from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  setKeyboardConfig,
} from 'embedded-react';

setKeyboardConfig({
  gridColumns: 10,
  rowHeight: 30,
  layers: [
    [
      [
        {char: 'a', span: 2},
        {char: 'b', span: 2},
        {char: 'c', span: 2},
        {char: 'd', span: 2},
        {char: 'e', span: 2},
      ],
      [
        {cursorLeft: true, span: 2},
        {cursorRight: true, label: 'right', span: 2},
        {char: ' ', span: 4},
        {backspace: true, span: 2},
      ],
      [{done: true, span: 10}],
    ],
  ],
});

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
    color: '#203040',
  },
  label: {fontSize: 16, color: '#203040'},
});
