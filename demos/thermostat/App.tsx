import React from 'react';
import {
  View,
  Text,
  StyleSheet,
} from 'embedded-react';

export function App(): React.JSX.Element {
  return (
    <View style={styles.root}>
     <Text style={styles.text}>Hello World!</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#07111f',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 10,
  },
  text: {
    fontSize: 32,
  },
});
