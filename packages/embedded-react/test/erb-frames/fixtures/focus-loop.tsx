// A handler that moves the focus many times in a loop: the handlers hear only what changed by its end.
import {useRef, useState} from 'react';
import {Pressable, StyleSheet, Text, View, focus} from 'embedded-react';

export function App() {
  const [starts, setStarts] = useState(0);
  const [leftFocuses, setLeftFocuses] = useState(0);
  const [leftBlurs, setLeftBlurs] = useState(0);
  const [rightFocuses, setRightFocuses] = useState(0);
  const left = useRef(null);
  const right = useRef(null);
  const loop = useRef(null);
  const hidden = useRef(null);

  return (
    <View style={styles.root}>
      <Pressable
        ref={loop}
        autoFocus
        style={styles.button}
        onBlur={() => setStarts(starts + 1)}
        onPress={() => {
          // It has the focus already, and a hidden node is refused it: neither changes what is heard.
          focus(loop.current);
          for (let turn = 0; turn < 40; turn++) {
            focus(left.current);
            focus(hidden.current);
            focus(right.current);
            focus(hidden.current);
          }
        }}>
        <Text style={styles.label}>Loop</Text>
      </Pressable>
      <Pressable
        ref={left}
        style={styles.button}
        onPress={() => {}}
        onFocus={() => setLeftFocuses(leftFocuses + 1)}
        onBlur={() => setLeftBlurs(leftBlurs + 1)}>
        <Text style={styles.label}>Left</Text>
      </Pressable>
      <Pressable
        ref={right}
        style={styles.button}
        onPress={() => {}}
        onFocus={() => setRightFocuses(rightFocuses + 1)}>
        <Text style={styles.label}>Right</Text>
      </Pressable>
      <Pressable ref={hidden} style={styles.hidden} onPress={() => {}} />
      <Text style={styles.label}>
        s{starts} l{leftFocuses} {leftBlurs} r{rightFocuses}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 10},
  button: {
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#203040',
    justifyContent: 'center',
  },
  hidden: {display: 'none'},
  label: {fontSize: 16, color: '#8090a0'},
});
