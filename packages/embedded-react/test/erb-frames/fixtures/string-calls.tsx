// String calls: length, the trims, toLowerCase, startsWith, endsWith and indexOf in render, and a TextInput whose
// handler trims what is typed, limits its length and reads it as a number. A number read from text is a float, so
// the states that keep one start as 0.0.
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
        {char: ' ', span: 2},
        {char: '1', span: 2},
        {char: '2', span: 2},
        {char: '.', span: 2},
        {char: 'x', span: 2},
      ],
      [{done: true, span: 10}],
    ],
  ],
});

const LIMIT = 5;

export function App() {
  const [text, setText] = useState('');
  const [amount, setAmount] = useState(0.0);
  const [valid, setValid] = useState(false);
  const [step, setStep] = useState(0);
  const [name, setName] = useState('Ada Lovelace');
  const [whole, setWhole] = useState(0);
  const [part, setPart] = useState(0.0);
  const [all, setAll] = useState(0.0);
  const [sizes, setSizes] = useState('-');

  const cycle = () => {
    const next = (step + 1) % 5;
    setStep(next);
    if (next === 0) setName('Ada Lovelace');
    if (next === 1) setName('  12.5px ');
    if (next === 2) setName(' 3.5e1 ');
    if (next === 3) setName('0x1F');
    if (next === 4) setName('  Mixed CASE ');
  };

  const read = () => {
    const cut = name.trim();
    const start = parseInt(cut, 10);
    const fraction = parseFloat(cut);
    const number = Number(cut);
    setWhole(Number.isNaN(start) ? -1 : start);
    setPart(Number.isNaN(fraction) ? -1 : fraction);
    setAll(Number.isNaN(number) ? -1 : number);
    setSizes(name.length.toString() + '>' + cut.length.toString());
  };

  return (
    <View style={styles.root}>
      <TextInput
        style={styles.input}
        value={text}
        placeholder="amount"
        onChangeText={next => {
          const kept = next.trimStart();
          if (kept.length > LIMIT) return;
          setText(kept);
          const typed = Number(kept);
          setAmount(Number.isNaN(typed) ? 0 : typed);
          setValid(kept.length > 0 && !Number.isNaN(typed));
        }}
      />
      <Text style={styles.label}>
        [{text}] {text.length}/{LIMIT} = {amount} {valid ? 'ok' : 'no'}, twice{' '}
        {amount * 2}
      </Text>
      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => cycle()}>
          <Text style={styles.label}>next</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => read()}>
          <Text style={styles.label}>read</Text>
        </Pressable>
      </View>
      <Text style={styles.label}>
        {name.length} [{name.trim()}] [{name.trimStart()}] [{name.trimEnd()}]
      </Text>
      <Text style={styles.label}>
        {name.toLowerCase()}|{name.trim().toUpperCase()}|{step.toString()}
      </Text>
      <Text style={styles.label}>
        {name.startsWith('  ') ? 'spaced' : 'tight'}{' '}
        {name.endsWith('px ') ? 'px' : 'none'} {name.indexOf('.')}{' '}
        {name.indexOf('Love')} {name.length > 8 ? 'long' : 'short'}
      </Text>
      <Text style={styles.label}>
        {Number(name)} {parseInt(name, 10)} {parseFloat(name)}{' '}
        {Number.isNaN(Number(name)) ? 'not a number' : 'a number'}
      </Text>
      <Text style={styles.label}>
        read {whole} {part} {all} {sizes}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 8},
  row: {flexDirection: 'row', gap: 10},
  button: {
    flex: 1,
    height: 30,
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
  label: {fontSize: 12, color: '#203040'},
});
