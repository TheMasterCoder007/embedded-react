// A fault: the interval's handler runs past the instruction budget. The app stops at the loop, and says so.
import {useState, useEffect} from 'react';
import {View, Text, StyleSheet} from 'embedded-react';

export function App() {
  const [runs, setRuns] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      let total = 0;
      for (let step = 1; step <= 4000; step++) {
        const value = step * 7919 + runs;
        total += Math.trunc(value / 13);
        total += Math.floor(value / 17);
        total += Math.ceil(value / 19);
        total += Math.round(value / 23);
        total = total % 1000003;
      }
      setRuns(count => count + 1);
      console.log('sum', total);
    }, 500);
    return () => clearInterval(id);
  }, []);

  return (
    <View style={styles.root}>
      <Text style={styles.text}>runs {runs}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#182030', padding: 8, gap: 4},
  text: {fontSize: 12, color: '#ffffff'},
});
