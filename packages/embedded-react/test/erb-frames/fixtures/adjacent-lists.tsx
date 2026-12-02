// Adjacent lists: lists one after another with nothing between them, each row a bare Text, so each list's rows go
// before the next list's first row. The first list holds objects, the next two plain numbers, with a conditional
// between those two; a fourth pair sits in a branch. The buttons add a row to the first list, the second, and toggle
// the conditional and the branch.
import {useState} from 'react';
import {View, Text, Pressable, StyleSheet} from 'embedded-react';

export function App() {
  const [tasks, setTasks] = useState([{title: 'one'}, {title: 'two'}]);
  const [sizes, setSizes] = useState([3, 5, 8]);
  const [more] = useState([21, 34]);
  const [shown, setShown] = useState(true);

  return (
    <View style={styles.root}>
      <View style={styles.bar}>
        <Pressable
          style={styles.button}
          onPress={() => setTasks([...tasks, {title: 'task ' + tasks.length}])}>
          <Text style={styles.buttonText}>task</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => setSizes([...sizes, sizes.length * 10])}>
          <Text style={styles.buttonText}>size</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => setShown(!shown)}>
          <Text style={styles.buttonText}>flip</Text>
        </Pressable>
      </View>
      <View style={styles.column}>
        {tasks.map(task => (
          <Text key={task.title} style={styles.task}>
            {task.title}
          </Text>
        ))}
        {sizes.map(size => (
          <Text key={size} style={styles.size}>
            size {size}
          </Text>
        ))}
        {shown && <Text style={styles.between}>between</Text>}
        {more.map(size => (
          <Text key={size} style={styles.more}>
            more {size}
          </Text>
        ))}
      </View>
      {shown && (
        <View style={styles.column}>
          {sizes.map(size => (
            <Text key={size} style={styles.size}>
              in {size}
            </Text>
          ))}
          {tasks.map(task => (
            <Text key={task.title} style={styles.task}>
              in {task.title}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 8, gap: 4},
  bar: {flexDirection: 'row', gap: 4, height: 24},
  button: {
    width: 40,
    height: 24,
    borderRadius: 4,
    backgroundColor: '#3060c0',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: {fontSize: 12, color: '#ffffff'},
  column: {gap: 2},
  task: {fontSize: 12, color: '#f0d070'},
  size: {fontSize: 12, color: '#70d0f0'},
  more: {fontSize: 12, color: '#d080f0'},
  between: {fontSize: 12, color: '#f0f0f0'},
});
