// Keys with their own colors and icons: tinted control keys, and symbols for shift, backspace, hide and enter.
import {useState} from 'react';
import {View, TextInput, StyleSheet, setKeyboardConfig} from 'embedded-react';

const CONTROL = '#46536a';
const ACCENT = '#1f8a4c';

setKeyboardConfig({
  rowHeight: 34,
  fontSize: 18,
  panelColor: '#1c2230',
  keyColor: '#2c3548',
  keyActiveColor: '#c08a20',
  labelColor: '#e8edf5',
  layers: [
    [
      [
        {char: 'q', span: 4},
        {char: 'w', span: 4},
        {char: 'e', span: 4},
        {char: 'r', span: 4},
        {char: 't', span: 4, color: '#703040', labelColor: '#ffd0a0'},
      ],
      [
        {layer: 1, icon: 'shift', span: 4, color: CONTROL},
        {char: 'a', span: 4},
        {char: 's', span: 4},
        {char: 'd', span: 4},
        {backspace: true, icon: 'backspace', span: 4, color: CONTROL},
      ],
      [
        {
          done: true,
          icon: 'hide',
          span: 5,
          color: CONTROL,
          labelColor: '#ff9090',
        },
        {char: ' ', span: 10},
        {
          done: true,
          icon: 'enter',
          span: 5,
          color: ACCENT,
          labelColor: 'white',
        },
      ],
    ],
    [
      [
        {char: 'Q', span: 4},
        {char: 'W', span: 4},
        {char: 'E', span: 4},
        {char: 'R', span: 4},
        {char: 'T', span: 4},
      ],
      [
        {layer: 0, icon: 'shift', span: 4, color: CONTROL, highlight: true},
        {char: 'A', span: 4},
        {char: 'S', span: 4},
        {char: 'D', span: 4},
        {backspace: true, icon: 'backspace', span: 4, color: CONTROL},
      ],
      [
        {done: true, label: 'hide', span: 5, labelColor: '#ff9090'},
        {char: ' ', span: 10},
        {
          done: true,
          icon: 'enter',
          span: 5,
          color: ACCENT,
          labelColor: 'white',
        },
      ],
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
        onChangeText={next => setText(next)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12},
  input: {
    height: 36,
    borderWidth: 1,
    borderColor: '#9aa8b8',
    borderRadius: 6,
    paddingHorizontal: 8,
    fontSize: 16,
    color: '#203040',
  },
});
