// Three inputs, each with a keyboard of its own: the app's default layout, the engine's number pad and a named
// layout of two rows, which makes the strip shorter.
import {useState} from 'react';
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  setKeyboardConfig,
} from 'embedded-react';

setKeyboardConfig({
  rowHeight: 30,
  layers: [
    [
      [
        {char: 'x', span: 10},
        {char: 'y', span: 10},
      ],
      [
        {char: 'z', span: 10},
        {backspace: true, span: 10},
      ],
      [{done: true, span: 20}],
    ],
  ],
  layouts: {
    hex: [
      [
        [
          {char: 'a', span: 3},
          {char: 'b', span: 3},
          {char: 'c', span: 3},
          {char: 'd', span: 3},
          {char: 'e', span: 3},
          {char: 'f', span: 3},
          {label: 'up', layer: 1, span: 2},
        ],
        [{done: true, span: 20}],
      ],
      [
        [
          {char: 'A', span: 3},
          {char: 'B', span: 3},
          {char: 'C', span: 3},
          {char: 'D', span: 3},
          {char: 'E', span: 3},
          {char: 'F', span: 3},
          {label: 'up', layer: 0, span: 2, highlight: true},
        ],
        [{done: true, span: 20}],
      ],
    ],
  },
});

export function App() {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [code, setCode] = useState('');

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={name}
        placeholder="name"
        onChangeText={next => setName(next)}
      />
      <TextInput
        style={styles.input}
        value={amount}
        placeholder="amount"
        keyboardType="numeric"
        onChangeText={next => setAmount(next)}
      />
      <TextInput
        style={styles.input}
        value={code}
        placeholder="code"
        keyboardType="hex"
        onChangeText={next => setCode(next)}
      />
      <Text style={styles.label}>
        [{name}] [{amount}] [{code}]
      </Text>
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
