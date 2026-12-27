// List calls that give one value: reduce, some, every, findIndex and find. In render they read a list state, a
// filtered and a sorted list and constant arrays; the "check" handler and an effect work the same ones out. The
// item a find gives is read with `?.`, tested, passed to a component and to a function, and is missing once the
// picked id is 4 or its item is dropped.
import {useEffect, useMemo, useState} from 'react';
import {Pressable, StyleSheet, Text, View} from 'embedded-react';

interface Item {
  id: number;
  title: string;
  price: number;
  done: boolean;
}

const COUPONS = [
  {code: 'five', off: 5},
  {code: 'ten', off: 10},
  {code: 'much', off: 40},
];
const WEIGHTS = [0.5, 1.25, 2];

const isDear = (item: Item) => item.price > 8;

function Picked({item}: {item: Item}) {
  return (
    <Text style={styles.label}>
      row: {item.title} {item.price}
    </Text>
  );
}

export function App() {
  const [items, setItems] = useState<Item[]>([
    {id: 1, title: 'tea', price: 4, done: true},
    {id: 2, title: 'cake', price: 9, done: false},
    {id: 3, title: 'jam', price: 6, done: true},
  ]);
  const [id, setId] = useState(2);
  const [note, setNote] = useState('-');
  const [sum, setSum] = useState(0);
  const [mixed, setMixed] = useState(false);
  const [later, setLater] = useState(false);

  const total = items.reduce((sum, item) => sum + item.price, 0);
  const allDone = items.every(item => item.done);
  const anyDone = items.some(({done}) => done);
  const at = items.findIndex(item => item.id === id);
  const lastDone = items.findIndex((item, index) => index > 0 && item.done);
  const picked = items.find(item => item.id === id);
  const doneTotal = items
    .filter(item => item.done)
    .reduce((sum, item) => sum + item.price, 0);
  const names = items.reduce((text, item) => text + item.title + ' ', '');
  const dearest = useMemo(
    () => items.toSorted((a, b) => b.price - a.price).find(item => !item.done),
    [items],
  );
  const off = COUPONS.reduce((most, coupon) => {
    if (coupon.off > total) return most;
    return Math.max(most, coupon.off);
  }, 0);
  const weight = WEIGHTS.reduce((sum, each) => sum + each, 0);
  const heavy = WEIGHTS.find(each => each > 1);

  useEffect(() => {
    setLater(items.some(item => item.id > id));
  }, [id, items.length]);

  const check = () => {
    const found = items.find(item => item.id === id);
    if (found) {
      setNote(found.title + ' at ' + items.findIndex(item => item.id === id));
    } else {
      setNote('none');
    }
    setSum(items.reduce((sum, item) => sum + (item.done ? item.price : 0), 0));
    setMixed(items.some(isDear) && !items.every(isDear));
  };

  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => setId((id % 4) + 1)}>
          <Text style={styles.label}>next</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() =>
            setItems(
              items.map(item =>
                item.id === id ? {...item, done: !item.done} : item,
              ),
            )
          }>
          <Text style={styles.label}>toggle</Text>
        </Pressable>
        <Pressable
          style={styles.button}
          onPress={() => setItems(items.filter(item => item.id !== id))}>
          <Text style={styles.label}>drop</Text>
        </Pressable>
        <Pressable style={styles.button} onPress={() => check()}>
          <Text style={styles.label}>check</Text>
        </Pressable>
      </View>
      <Text style={styles.label}>
        id {id} total {total} done {doneTotal} off {off} w {weight} {heavy ?? 0}
      </Text>
      <Text style={styles.label}>
        {allDone ? 'all done' : anyDone ? 'some done' : 'none done'} at {at}{' '}
        {lastDone} [{names}]
      </Text>
      <Text style={styles.label}>
        picked {picked?.title ?? 'none'} {picked ? picked.price : -1}
      </Text>
      {picked ? (
        <Picked item={picked} />
      ) : (
        <Text style={styles.label}>row: nothing</Text>
      )}
      {picked && (
        <Text style={styles.label}>dear: {isDear(picked) ? 'yes' : 'no'}</Text>
      )}
      <Text style={styles.label}>open: {dearest?.title ?? 'none'}</Text>
      <Text style={styles.label}>
        check {note} {sum} {mixed ? 'mixed' : 'same'} {later ? 'later' : 'last'}
      </Text>
      {items.map(item => (
        <Text key={item.id} style={styles.label}>
          {item.id} {item.title} {item.price} {item.done ? 'done' : 'open'}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#f4f6f8', padding: 12, gap: 6},
  row: {flexDirection: 'row', gap: 8},
  button: {
    flex: 1,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#dde4ec',
  },
  label: {fontSize: 12, color: '#203040'},
});
