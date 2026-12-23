// A Modal's backdrop: the default dim when it sets none, and none at all for a transparent backdropColor.
import {useState} from 'react';
import {View, Text, Pressable, Modal, StyleSheet} from 'embedded-react';

export function App() {
  const [bare, setBare] = useState(false);

  return (
    <View style={styles.root}>
      <Text style={styles.label}>the screen under the modal</Text>
      <Modal style={styles.modal} visible={!bare}>
        <Pressable style={styles.sheet} onPress={() => setBare(true)}>
          <Text style={styles.label}>dimmed</Text>
        </Pressable>
      </Modal>
      <Modal style={styles.modal} visible={bare} backdropColor="transparent">
        <Pressable style={styles.sheet} onPress={() => setBare(false)}>
          <Text style={styles.label}>no backdrop</Text>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#e0e8f0', padding: 12},
  modal: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 240,
    height: 320,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheet: {
    width: 180,
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
    backgroundColor: '#ffffff',
  },
  label: {fontSize: 16, color: '#102030'},
});
