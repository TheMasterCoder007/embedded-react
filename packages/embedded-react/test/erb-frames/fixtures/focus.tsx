// Focus moved by keys: a button that starts with it, a switch, a dial an encoder edits, and two buttons that move
// and drop the focus from code. The first button counts its onFocus and onBlur.
import {useRef, useState} from 'react';
import {
  Dial,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  View,
  blur,
  focus,
} from 'embedded-react';

export function App() {
  const [saves, setSaves] = useState(0);
  const [focuses, setFocuses] = useState(0);
  const [blurs, setBlurs] = useState(0);
  const [muted, setMuted] = useState(false);
  const [level, setLevel] = useState(40);
  const save = useRef(null);

  return (
    <View style={styles.root}>
      <Pressable
        ref={save}
        autoFocus
        style={styles.button}
        onPress={() => setSaves(saves + 1)}
        onFocus={() => setFocuses(focuses + 1)}
        onBlur={() => setBlurs(blurs + 1)}>
        <Text style={styles.label}>Save {saves}</Text>
      </Pressable>
      <Switch
        style={styles.toggle}
        value={muted}
        onValueChange={value => setMuted(value)}
      />
      <Dial
        style={styles.dial}
        value={level}
        min={0}
        max={100}
        step={5}
        thickness={10}
        adjustable
        onChange={value => setLevel(value)}
      />
      <View style={styles.row}>
        <Pressable
          style={styles.button}
          onPress={() => {
            focus(save.current);
          }}>
          <Text style={styles.label}>Back</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          focusRing={false}
          onPress={() => {
            blur();
          }}>
          <Text style={styles.label}>Drop</Text>
        </Pressable>
      </View>
      <Text style={styles.label}>
        {muted ? 'muted' : 'on'} {level} f{focuses} b{blurs}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 10},
  row: {flexDirection: 'row', gap: 10},
  button: {
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#203040',
    justifyContent: 'center',
  },
  toggle: {width: 50, height: 28},
  dial: {width: 90, height: 90},
  label: {fontSize: 16, color: '#8090a0'},
});
