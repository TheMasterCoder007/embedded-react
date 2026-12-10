// Three inputs on the built-in keyboard: one that leaves the done key its own label, one that makes it read "next" and
// takes three characters, and one that makes it read "search".
import {useState} from 'react';
import {View, Text, TextInput, StyleSheet} from 'embedded-react';

export function App() {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [query, setQuery] = useState('');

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
        value={code}
        placeholder="code"
        maxLength={3}
        returnKeyType="next"
        onChangeText={next => setCode(next)}
      />
      <TextInput
        style={styles.input}
        value={query}
        placeholder="query"
        returnKeyType="search"
        onChangeText={next => setQuery(next)}
      />
      <Text style={styles.label}>
        [{name}] [{code}] [{query}]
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
