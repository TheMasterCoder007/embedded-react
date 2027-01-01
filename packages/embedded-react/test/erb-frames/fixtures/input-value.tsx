// A TextInput's value: a handler that takes typing up only while unlocked, a value cleared from code, and an
// input that only starts with its text.
import {useState} from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  setKeyboardConfig,
} from 'embedded-react';

setKeyboardConfig({
  gridColumns: 10,
  rowHeight: 30,
  slideDuration: 0,
  layers: [
    [
      [
        {char: 'a', span: 5},
        {char: 'b', span: 5},
      ],
      [{done: true, span: 10}],
    ],
  ],
});

export function App() {
  const [text, setText] = useState('');
  const [locked, setLocked] = useState(false);

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={text}
        placeholder="type here"
        onChangeText={next => {
          if (!locked) setText(next);
        }}
      />
      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => setLocked(!locked)}>
          <Text style={styles.label}>{locked ? 'locked' : 'open'}</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => setText('')}>
          <Text style={styles.label}>clear</Text>
        </Pressable>
      </View>
      <TextInput
        style={[styles.input, {borderColor: locked ? '#c03020' : '#9aa8b8'}]}
        defaultValue="start"
      />
      <Text style={styles.label}>[{text}]</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 10},
  row: {flexDirection: 'row', gap: 10},
  button: {
    flex: 1,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dde4ec',
  },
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
