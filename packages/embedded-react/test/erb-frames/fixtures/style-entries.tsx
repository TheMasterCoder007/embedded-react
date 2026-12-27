// Style array entries a condition switches on: a selected row in a list, and a button's pressed and disabled looks.
import {useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

const ROWS = ['Living room', 'Kitchen', 'Bedroom', 'Garage'];

export function App() {
  const [selected, setSelected] = useState(1);
  const [pressed, setPressed] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [sent, setSent] = useState(0);

  return (
    <View style={styles.root}>
      {ROWS.map((room, index) => (
        <Pressable
          key={room}
          style={[styles.row, index === selected && styles.rowSelected]}
          onPress={() => setSelected(index)}>
          <Text
            style={[
              styles.rowText,
              index === selected ? styles.rowTextSelected : null,
            ]}>
            {room}
          </Text>
        </Pressable>
      ))}
      <Pressable
        style={[
          styles.button,
          pressed && styles.buttonPressed,
          disabled && styles.buttonDisabled,
        ]}
        onPressIn={() => {
          if (disabled) return;
          setPressed(true);
        }}
        onPressOut={() => setPressed(false)}
        onPress={() => {
          if (disabled) return;
          setSent(sent + 1);
        }}>
        <Text style={[styles.buttonText, disabled && {color: '#8090a0'}]}>
          Send
        </Text>
      </Pressable>
      <Pressable style={styles.button} onPress={() => setDisabled(!disabled)}>
        <Text style={styles.buttonText}>{disabled ? 'Enable' : 'Disable'}</Text>
      </Pressable>
      <Text style={styles.label}>sent {sent}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 10, gap: 8},
  row: {
    height: 36,
    paddingHorizontal: 10,
    borderRadius: 6,
    borderWidth: 0,
    borderColor: '#182030',
    backgroundColor: '#243044',
    justifyContent: 'center',
  },
  rowSelected: {
    backgroundColor: '#3060c0',
    borderWidth: 2,
    borderColor: '#80b0ff',
  },
  rowText: {fontSize: 16, color: '#b0c0d0', fontWeight: 'normal'},
  rowTextSelected: {color: '#ffffff', fontWeight: 'bold'},
  button: {
    height: 44,
    borderRadius: 8,
    backgroundColor: '#3060c0',
    opacity: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonPressed: {backgroundColor: '#204080'},
  buttonDisabled: {backgroundColor: '#303a48', opacity: 0.6},
  buttonText: {fontSize: 16, color: '#ffffff'},
  label: {fontSize: 16, color: '#b0c0d0'},
});
