// Drawings that move without changing: one in a list that scrolls, one on a page that slides.
import {
  View,
  Text,
  ScrollView,
  Svg,
  Path,
  Circle,
  Arc,
  StyleSheet,
} from 'embedded-react';

const PAGE = 240;
const ROWS = [0, 1, 2, 3, 4, 5];
const SWEEP = {
  type: 1 as const,
  ax: 0,
  ay: 0,
  bx: 100,
  by: 0,
  stops: [
    {offset: 0, color: '#f4a261'},
    {offset: 1, color: '#4cc9f0'},
  ],
};

export function App() {
  return (
    <View style={styles.root}>
      <ScrollView style={styles.list}>
        <View style={styles.row}>
          <Svg width={100} height={70} viewBox="0 0 100 70">
            <Path
              d="M6.3 58.7 C20.4 4.1 41.9 4.6 50.2 34.8 S82.6 66.3 94.1 11.7"
              fill="none"
              strokeGradient={SWEEP}
              strokeWidth={5.5}
              strokeLinecap="round"
            />
            <Path
              d="M12.7 62.2 Q33.1 40.6 52.4 61.9 T92.8 60.3 Z"
              fill="#3060c0"
              stroke="#102030"
              strokeWidth={1.5}
            />
            <Circle cx={78.4} cy={24.6} r={9.3} fill="#c04020" />
          </Svg>
        </View>
        {ROWS.map(row => (
          <View
            key={row}
            style={[
              styles.row,
              {backgroundColor: row % 2 ? '#c0d8f0' : '#f0e0c0'},
            ]}>
            <Text style={styles.label}>row {row}</Text>
          </View>
        ))}
      </ScrollView>
      <ScrollView horizontal pagingEnabled style={styles.pager}>
        <View style={[styles.page, {backgroundColor: '#f0e0c0'}]}>
          <Svg width={100} height={70} viewBox="0 0 100 70">
            <Path
              d="M50.5 4.2 L79.3 66.1 L5.4 28.7 L95.6 28.9 L21.2 65.8 Z"
              fillGradient={SWEEP}
              fillRule="evenodd"
              stroke="#102030"
              strokeWidth={2.5}
              strokeLinejoin="round"
            />
            <Arc
              cx={50.3}
              cy={36.4}
              r={30.2}
              startAngle={200}
              endAngle={340}
              fill="none"
              stroke="#20a040"
              strokeWidth={4}
              strokeLinecap="round"
            />
          </Svg>
        </View>
        <View style={[styles.page, {backgroundColor: '#c0d8f0'}]}>
          <Text style={styles.label}>page 1</Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#ffffff', gap: 8},
  list: {width: PAGE, height: 180},
  row: {height: 76, padding: 3},
  pager: {width: PAGE, height: 120},
  page: {width: PAGE, height: 120, padding: 7},
  label: {fontSize: 16, color: '#102030'},
});
