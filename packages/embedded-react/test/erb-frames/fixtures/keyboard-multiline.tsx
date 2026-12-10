// Multiline TextInputs on the built-in keyboard: one wraps, grows with its lines and takes line breaks from the done
// key, and one two lines tall scrolls.
import {useState} from 'react';
import {View, Text, TextInput, StyleSheet} from 'embedded-react';

export function App() {
  const [note, setNote] = useState('');
  const [list, setList] = useState('');

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={note}
        placeholder="note"
        multiline
        onChangeText={next => setNote(next)}
      />
      <TextInput
        style={styles.scrolls}
        value={list}
        placeholder="list"
        multiline
        onChangeText={next => setList(next)}
      />
      <Text style={styles.label}>[{note}]</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 10},
  input: {
    width: 120,
    borderWidth: 1,
    borderColor: '#9aa8b8',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 16,
    color: '#203040',
  },
  scrolls: {
    width: 120,
    height: 48,
    borderWidth: 1,
    borderColor: '#9aa8b8',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 16,
    color: '#203040',
  },
  label: {fontSize: 16, color: '#203040'},
});
