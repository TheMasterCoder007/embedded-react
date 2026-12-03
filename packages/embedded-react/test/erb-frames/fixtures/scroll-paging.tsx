// A pager: a horizontal pagingEnabled ScrollView whose page is set when the content comes to rest, dots that ease
// to a page with an animated scrollTo, and a strip of cards that snaps to an interval.
import {useRef, useState} from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  scrollTo,
} from 'embedded-react';
import type {NodeHandle} from 'embedded-react';

const PAGE = 240;
const CARD = 100;
const PAGES = ['#f0e0c0', '#c0d8f0', '#d0e8c8'];
const CARDS = [0, 1, 2, 3, 4];

export function App() {
  const pager = useRef<NodeHandle>(null);
  const [page, setPage] = useState(0);
  const [rests, setRests] = useState(0);
  const [card, setCard] = useState(0);
  return (
    <View style={styles.root}>
      <Text style={styles.label}>
        page {page}, card {card}, rests {rests}
      </Text>
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        style={styles.pager}
        onMomentumScrollEnd={event => {
          setPage(Math.round(event.scrollX / PAGE));
          setRests(count => count + 1);
        }}>
        {PAGES.map((color, index) => (
          <View key={color} style={[styles.page, {backgroundColor: color}]}>
            <Text style={styles.label}>page {index}</Text>
          </View>
        ))}
      </ScrollView>
      <View style={styles.dots}>
        <Pressable
          style={[
            styles.dot,
            {backgroundColor: page === 0 ? '#405060' : '#c0c8d0'},
          ]}
          onPress={() => {
            scrollTo(pager.current, {x: 0, animated: true});
          }}
        />
        <Pressable
          style={[
            styles.dot,
            {backgroundColor: page === 1 ? '#405060' : '#c0c8d0'},
          ]}
          onPress={() => {
            scrollTo(pager.current, {x: PAGE, animated: true});
          }}
        />
        <Pressable
          style={[
            styles.dot,
            {backgroundColor: page === 2 ? '#405060' : '#c0c8d0'},
          ]}
          onPress={() => {
            scrollTo(pager.current, {x: 2 * PAGE, animated: true});
          }}
        />
      </View>
      <ScrollView
        horizontal
        snapToInterval={CARD}
        style={styles.strip}
        onMomentumScrollEnd={event => {
          setCard(Math.round(event.scrollX / CARD));
        }}>
        {CARDS.map(index => (
          <View
            key={index}
            style={[
              styles.card,
              {backgroundColor: index % 2 ? '#c0d8f0' : '#f0e0c0'},
            ]}>
            <Text style={styles.label}>card {index}</Text>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#ffffff', gap: 8},
  pager: {width: PAGE, height: 120},
  page: {width: PAGE, height: 120, padding: 8},
  dots: {flexDirection: 'row', gap: 12, justifyContent: 'center'},
  dot: {width: 24, height: 24, borderRadius: 12},
  strip: {width: PAGE, height: 80},
  card: {width: CARD, height: 80, padding: 8},
  label: {fontSize: 16, color: '#102030', padding: 4},
});
