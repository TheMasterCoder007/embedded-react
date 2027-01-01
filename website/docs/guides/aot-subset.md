---
title: 'The AOT subset'
description: 'What the ahead-of-time compiler accepts, what it refuses and how it tells you. For apps headed to a microcontroller.'
---

The Flow B compiler turns JSX into a package. It can only do that for code it can fully resolve at build
time, so it accepts a subset of what runs under Flow A and refuses the rest, at build time, with the
file and line:

```text
AOT: a state-driven <Path d=…> is not yet supported (use Arc/Circle/Rect/Line for dynamic shapes)
  at App.jsx:41:12
```

The rules come in two kinds. Some are permanent, because a compiled app cannot do what only an
interpreter could: a component tree shaped by data that arrives at runtime, or a `<Path d>` string
built on the fly. Many more are simply **not yet implemented**, and the compiler says so in its
message (`not yet supported`). Those are the ones that shrink with each release; see
[Where the subset is going](#where-the-subset-is-going). This page lists the rules by area as they
stand today, then the habits that keep an app inside them.

:::tip[Test early]
`npm run dev` runs Flow A, which accepts everything. Develop in the Flow B simulator,
`npx embedded-react dev --aot`, from the first day: it compiles the app on every save, so each rule
turns up while the code that breaks it is still one line.
:::

## Components and props

- The entry is `export function App() {...}`. A component returns a JSX element, `null`, or a ternary or `&&`
  between them, and can pick what it returns by state or a prop:
  - an early return, `if (loading) return <Spinner />;`, or several in a row,
  - a `switch` that returns from its cases,
  - a constant table of components, `const Page = SCREENS[page];` then `<Page />`, where
    `const SCREENS = {home: Home, about: About}` or an array names each one. A key the table doesn't have shows
    nothing, or the component after `??`. A computed key, `[Route.Home]`, must be a constant. `Page` can only be
    used as an element.

  Each compiles as the state-driven ternary it stands for, described below. A picked branch holds only `if`,
  `switch` and `return`, so a `const` goes above it, and a hook goes above the first early return, as React has it.
  A list row must be one element: wrap a component that picks in a `<View>` there.

- The left of a state-driven `&&` must be a condition, not a number: React draws a `0` as text, so
  write `count > 0 && <El/>`.
- A state-driven `&&` or ternary builds the branch it picks and destroys it when another is picked,
  so the package needs nodes for the largest set shown at once. To keep a small branch that flips
  often built, write `<El visible={cond}/>` instead. A component in a branch starts again each time the
  branch is built, as React mounts it: its state, refs, lists and animated values go back to their first values and
  its mount effects run. When the branch is destroyed its effects' cleanups run, and the timers and animations it
  started stop, whether or not a cleanup clears them. A branch inside a branch does the same on its own.
  In a list row, every branch is built with the row and toggled, so a component in one keeps its state while it
  is hidden, and its mount effects run once, when the app starts.
  `updateVector` can't draw on a node in a branch, `scrollTo` can't scroll one and `focus` can't focus one.
- An app can be split across files. The compiler follows `App`'s relative imports of `.ts`, `.tsx`, `.js` and
  `.jsx` files, and theirs: components, custom hooks, helpers and constants compile as if they were written in
  the entry, and every rule here applies in each file. Each file keeps its own names, so two files can each
  have a `styles`. A file can pass names on (`export {Card} from './Card'`, `export * from './Card'`) and a
  folder is imported by its `index`. An error names the file and line it is in. Not followed: components from
  npm packages, `import * as` of an app file, and files that import each other in a loop. A file that declares
  [native modules](./native-modules.md) holds only those, and is imported where a module is used, not passed on.
- A component that receives state-driven or function props must destructure them:
  `function Card({title})`. `function Card(props)` works only when every prop is a constant. Rest
  props (`...rest`) are not supported. A spread onto a component (`{...x}`) must be a
  compile-time-constant object.
- A function prop is a function written in place, a `useCallback`, a plain function the caller writes, or a function
  prop the caller was given. The component can pass it to an event, `onPress={onDone}`, or call it from a handler, an
  effect or a timer, `onDone()`, `onPick(item.id)`, `onDone?.()`: the call compiles as the caller's function, reading
  the caller's state, given the values the call passes. `if (onDone)` tests whether one was given. A function picked
  while the app runs, `dark ? onA : onB`, is refused: pass one function that picks. A function prop can't be called in
  render; work the value out in the caller and pass it.
- Every element takes a fixed set of props, style keys, and children; anything else is an `AOT:`
  error at the prop. That covers a prop the element does not have, a style key the engine does not
  draw on it (`backgroundColor` on a `<Text>`, `borderWidth` on an `<Image>`; see
  [Styles](../api/styles.md#flow-b)), text outside a `<Text>`, and children on an `<Image>`,
  `<Switch>`, `<TextInput>` or `<ActivityIndicator>`. `testID` and the accessibility props are
  accepted and ignored everywhere but `<FlatList>`.
- `<Modal>` needs a `visible` prop, and its `animationType` can only be `'none'`; `<Switch>` with
  `onValueChange` needs a `value` prop, and cannot be `disabled`; `disabled` on a `<Pressable>` or
  `<TouchableOpacity>` and `activeOpacity` must be constants. `<Image source>` takes an imported
  asset, a string asset name, `{uri: 'name'}` or string state; a state-driven source bakes every
  image the app imports. `<Text numberOfLines>` and `ellipsizeMode` must be constants, and
  `ellipsizeMode` is `'tail'` or `'clip'`. `visible` or an event on an `<Svg>` is not supported:
  wrap it in a `<View>` or `<Pressable>`.
- `<TextInput>`, `<Switch>`, `<ActivityIndicator>`, `Animated.View`/`Text`/`Image` and a
  module-level `setKeyboardConfig({...})` also compile. A `<TextInput keyboardType>` must be a constant:
  `default`, `numeric` or a name in the config's `layouts`. Its `maxLength`, `returnKeyType` and
  `submitBehavior` must be constants too. Its `value` is controlled as in Flow A: an edit stays when the
  `onChangeText` handler sets the state the `value` reads.
- `<FlatList>` honours `data`, `renderItem`, `keyExtractor` and `style` only, and
  `renderItem` must destructure `({item, index})`. For anything more, use `<ScrollView>` with `.map`.
- `<SectionList>` is unrolled at build time, so the number of sections is fixed: write `sections`
  out in place or use a constant array. A section's fields fold or are state, and its `data` is
  anything `.map` takes, list state included. Its callbacks destructure `({item, index, section})`
  and `({section})`.
- `<Button>` and `<ImageBackground>` compile to the trees they render in Flow A. `disabled` on a
  `<Button>` must be a constant.

## State, hooks, and lists

- `useState`, `setState` (including the updater form), `useEffect` with an array-literal dependency
  list and an optional cleanup as its last statement, `useRef`, `useCallback`, `useMemo`, and
  `useAnimatedValue` with a constant initial value (every `Animated` call drives one).
- A `const` in a component body worked out from state, props and other such consts, `const doubled = count * 2`
  or `const label = count > 3 ? 'high' : 'low'`, is its expression wherever it is read: text, styles, conditions,
  handlers and effects. One that builds text, `const line = 'n=' + count`, is shown in a `<Text>`, a string state or a
  `<TextInput value>`, and refused anywhere else. One that can't be worked out is refused by name where it is read.
  A `let` reassigned in render is not supported.
- `useMemo` can have a block body, worked out like a helper that returns a value (see Handlers): locals, `if`,
  `switch`, loops and a `return` on every path. An updater can have a block body too:
  `setN(v => { const next = v + 1; if (next > 9) return 0; return next; })`. It can use locals, branches, and loops,
  and each `return` gives the new value. It can't set other state, call a helper as a statement, start a timer, or
  write a local from outside it.
- `useReducer(reducer, initial)` holds any state `useState` can. The reducer is a function of the app or
  written inline, and each `dispatch(action)` runs it in place, as a block-bodied updater (above). An action's
  constant fields fold, so `switch (action.type)` keeps only the case a dispatch takes, and a `default: throw` for a
  type no dispatch sends is dropped. A type picked at run time, `{type: up ? 'inc' : 'dec'}`, dispatches each action
  in a branch of its own. A `throw` a dispatch can reach is refused, as is an init function (the third argument).
  `dispatch` can't be passed to a component yet; pass a callback that calls it.
- A state can start as `null` or `undefined`, be set to a number, a string, a boolean or an object of those, and be
  cleared again: `useState<number | null>(null)`. Its kind comes from its TypeScript type (a reducer's from the type
  it returns), or else from the constants it is set to; one that is only ever null is refused. It reads as JS reads
  it in a test, `error && <Text>{error}</Text>` or `user ? user.name : 'none'`, a comparison, `picked === id` or
  `picked === null`, with `??`, with `?.` on an object, `user?.name ?? 'none'`, in text and as an effect's
  dependency. A strict test names the one nullish value it holds, so test one set to both with `== null`.
  Arithmetic and `<` read a null number as 0, as JS does; one that can be undefined, or a null string, needs a
  fallback first: `(count ?? 0) + 1`. An object that can be null is compared only with null; compare its fields with
  `?.`. A state whose type allows null can be cleared from a child; without a type, a child's `null` is refused. A
  list starts as `[]`, not null.
- A starting value is worked out when the app is built, from constants, the app's own functions and the fields of a
  [class instance](#classes). One that reads anything else, another state or `Date.now()`, is refused by name. The
  function form, `useState(() => …)`, is not supported.
- A TypeScript `enum` (or `const enum`) is the constant object TypeScript makes of it, so a member is a constant
  wherever one is accepted, a state's or a class field's starting value included, and an enum is exported and
  imported like any other constant. A member is worked out from numbers, strings and the members and enums before it,
  `Both = Light | Sound`; one that can't be, such as a function call, is refused by name.
- A constant object can be read by a string state, `LABELS[mode]`, when the state only ever holds the object's keys:
  it starts as one, it is set only to constants (an updater or a reducer may also keep it as it is), and its setter
  isn't passed on. A class field works the same when it is only set to constants. The read can be text, a number, a
  colour, a style or a field of one, `STYLES[mode].color`. A string the compiler can't narrow to the keys is refused.
- A constant object or array can't be changed after it is declared: the package takes it as it is written there.
  `LABELS.home = 'Start'`, `delete LABELS.home`, `Object.assign(LABELS, …)`, `NAMES.push('c')` and the other array
  methods that change the array are refused at module level and in a component's body, through another name for the
  constant too, for text, a style and a table of components alike. Put the value where the constant is declared, or
  keep a value that changes in state. Module code can still fill an object no component reads.
- A custom hook, a `use…` function of the app, is inlined where it is called, so each call (and each instance
  of a component that calls it) has state of its own. Call it at the top of a component or another hook, as React
  requires. It returns once, at its end, and can't call itself. Its result can be destructured,
  `const {count, inc} = useCounter(0)` or `const [on, flip] = useToggle()`, or read by key, `counter.count`.
- `createContext(default)` at module level, `<C.Provider value={…}>` and `const v = useContext(C)` (or
  `const {a, b} = useContext(C)`) at the top of a component or hook. Each read is worked out at compile time from the
  nearest provider above the component, or the default with none, and binds as a prop given that value would. A
  provider adds no node: where one element is wanted, like a component's root, it must wrap one. A value can hold
  functions, but not a setter: pass a function that calls it. A function is read by key,
  `const {bump} = useContext(C)`, and called as a function prop is. An object that holds functions can be written in
  place or built first, `const value = {count, bump}` or `useMemo(() => ({count, bump}), [count])`, but not
  returned from a block in `useMemo`. `<C.Consumer>` is not supported.
- An effect runs after the render, as React's does, and what it sets is drawn at once. One that keeps changing what
  it depends on stops the app after 50 passes, where React reports an update loop. The error names the line where
  the last effect changed a state; it may not be the only effect in the loop.
- Host data (a sensor, a clock) reaches the app through a [native module](./native-modules.md), which the
  package lists as imports and events the runtime matches at load. `useHostValue(initial)` is still there for a
  single number: the compiler lists it as a package input, and the host sets it with `erb_input_set_int`.
- `.map` over list state builds a pool of rows, sized by `ER_AOT_LIST_CAP` (16 by default, lower it
  on a tight board). A list state holds objects of strings, numbers and booleans, nested objects
  included, or plain numbers, strings, or booleans. Its fields are those of its initial items, and an
  appended item can leave fields out but not add new ones.
- A field that some item leaves out, or sets to `null`, reads as `undefined`: text shows nothing, it
  is falsy, and `??` and `=== undefined` work. Anywhere else a missing number reads as 0, so write
  `item.width ?? 40` where the difference matters.
- `items[i].field` and `values[i]` read a row by a runtime whole-number index, in render and in
  handlers. Past the end, `items[i].field` stops the app with the error screen, as JS throws there;
  `items[i]?.field` and `values[i]` read as `undefined`. A constant array read by a runtime index
  is kept in RAM, like a list state, and holds at most 32767 elements.
- A list state, a row's item, or `items[i]` can be passed to a component.
- A list's setter takes `[...items, item]` to append, `items.slice(0, n)` to keep the first items, `[]` to clear,
  and these to remove item n: `items.filter((_, i) => i !== n)`, `items.toSpliced(n, 1)` and
  `[...items.slice(0, n), ...items.slice(n + 1)]`. Past the end, nothing is removed. A negative n counts back from
  the end as JS does, except in the slices at -1, where JS repeats the list: that stops the app with the error
  screen. The updater form, `setItems(prev => …)`, works too.
- `items.map(item => …)` and `items.with(n, item)` change items in place. The new item spreads the old one first and
  sets what changes, `{...item, done: !item.done}`, and `map`'s function can pick between items and `item` itself
  with `?:` on the item and its index. It can't read other items by index, since they are set in place; read one
  into a `const` before the setter. A field set to `undefined` is left out from then on. `with` past the end stops
  the app with the error screen, as JS throws there. `with` counts a negative n back from the end, but
  `items[n]` doesn't, so `items.with(n, {...items[n], …})` with a negative n stops the app too.
- A list's setter also takes `items.filter(item => …)` and a sort: `items.toSorted((a, b) => …)`, `[...items].sort(…)`
  or `items.slice().sort(…)`, one after another too. They change the rows in place, so their functions can't read
  other items by index. `items.sort(…)` on the list itself is refused, as it would change state in place.
- In render, `items.filter(…)` and a sort work inline before `.map`, `.length` or `[i]`, and in a `const` or a
  `useMemo`. The list they make holds the row numbers they keep, as many as the source holds, and is rebuilt when
  what it reads changes. Their functions read state and props, but not a handler's locals, and in a handler, effect, or
  timer not its event, a ref or the clock either, since the list is worked out later. They can't be used inside a
  list row.
- A sort keeps equal items in order, as JS's does. It compares each item with those before it, so a list of n items
  takes up to n²/2 compares: fine for a list in the tens. It needs a compare function, except on a list of strings.
  `a.n - b.n || a.m - b.m` breaks a tie on another field.
- `items.some(…)`, `every`, `findIndex` and `reduce` give one value from a list state, a constant array or a filtered
  or sorted list: `items.reduce((sum, item) => sum + item.price, 0)`, `items.filter(item => item.done).some(isDear)`.
  Each is the loop it stands for, at most the list's cap long, and works wherever a
  [value worked out with a loop](#handlers) does: in render, a `useMemo`, a handler, an effect or a function of the
  app, but not inside a list row. Their function is written in the call or is a function of the app by name; it
  takes the item, which can be taken apart, `({done}) => done`, and the index, but not the list. It can have a
  block body, as long as it doesn't `return` from inside a loop of its own.
- `reduce` works out a number, a boolean or a string, and needs its starting value: without one JS throws on an
  empty list. A reduce to an array or an object is refused, as are `flatMap` and `flat`.
- `items.find(…)` gives the item at its `findIndex`, which may be missing. Read it in place or keep it in a `const`
  or a `useMemo`: `found?.title` reads as `undefined` while there is none, `found ? … : …`, `found && …` and
  `if (found) { … }` test it, and it can be passed to a component or a function. `found.title` with no item stops
  the app with the error screen, as JS throws there. The const names the item's row, not a copy of it: in a handler,
  read what you need from it before a setter changes the list.
- Strings compare with `<`, `>`, `<=`, `>=` and `a.localeCompare(b)`, by UTF-16 code unit as JS's `<` orders them:
  capitals before small letters, and no locale rules.
- `text.split(separator, limit)` makes a list of strings. A setter takes it on a list of strings,
  `setWords(line.split(','))`; in render it works inline before `.map`, `.length`, `[i]`, `filter` or a sort, and in a
  `const` or a `useMemo`, rebuilt when what it reads changes; in a handler, effect, or timer it must be a `const`, read
  as `parts[i]` and `parts.length`. `useState('a,b'.split(','))` starts a list state.
- The separator is any string, an empty one giving each character, and the limit any whole number. A regular
  expression is refused. Pieces past the list's cap (`ER_AOT_LIST_CAP`) are dropped and reported, so `.length` counts
  at most the cap. Each piece holds as many bytes as the string it comes from, which must be kept somewhere (a state,
  a prop, a local), not built in place.
- `.map` over an array built in render (inline, a `const`, a `useMemo`, or a prop) unrolls one row
  per element, and its elements can read state. Such an array can't be read by a runtime index.
  A list computed at runtime from anything else does not compile.
- `Date.now()` and `performance.now()` work and are 64-bit whole milliseconds. Keep a timestamp in
  state, a ref, or a local; compare it; show it; divide it by a constant with `%` or
  `Math.floor/ceil/round/trunc(a / b)`. A plain `/`, a divisor from state, or mixing it with a float
  or a boolean is a compile error.
- A `Date` is read at once through `getHours`, `getMinutes`, `getSeconds`, `getDay`, `getDate`, `getMonth` or
  `getFullYear`: `new Date().getHours()` for now, `new Date(ms).getDay()` for a time in whole milliseconds. Each
  gives a whole number in the time zone the firmware sets with `erb_set_time_zone()`, UTC until then. A `Date`
  isn't kept in state, a `const` or a prop: keep the milliseconds. The other methods, such as `getTime` and
  `toLocaleString`, are refused.
- `Math.random()` works in a handler, an effect and a timer, and gives a float from 0 up to 1:
  `Math.floor(Math.random() * 6) + 1` rolls a dice. Keep what it draws in state; in render it is a compile error.
  The numbers repeat from boot to boot unless the firmware seeds them with `erb_seed_random()`.
- Whole-number arithmetic is defined at the edges: `+`, `-`, `*` and negation saturate rather than
  overflow, `x % 0` is 0, `x / 0` saturates, and a float that is NaN or out of range becomes 0 or
  the nearest integer. Constant maths is folded at build time.

## Handlers

An event handler body may contain `const` and `let` locals holding a number, a boolean, or a string, including one
built with `+`, a template literal or the string helpers above; `if` and
`else`; `switch`; `for` and `for…of` loops with `break` and `continue`; `return`, early or not; state setter calls;
`ref.current` writes, including `+=` and `++`; `setInterval`, `setTimeout` and their clears; `updateVector` calls;
`scrollTo(ref.current, {x, y, animated})`, whose position a `const` keeps (`const {y, maxY} = scrollTo(list.current)`);
[native module](../api/hooks.md#nativemodule) calls; `Alert.alert`; `Keyboard.dismiss()`; `focus(ref.current)` and `blur()`; `console.log`, `warn` and `error`; and `.start()` or `.stop()`
on any `Animated` animation or composition. `while` and `try` are not lowered, and a
`break` in a `switch` must end its case.

- A press handler reads where the press is from `event.nativeEvent`: `locationX` and `locationY` on the pressed
  element, `pageX` and `pageY` on the screen.
- A `let` can be set with `=`, `+=` and the like, `++` and `--`. It keeps the kind of value it starts with: a
  boolean holds booleans and a string strings. A whole number given a fraction or a timestamp anywhere holds one
  from the start.
- `for…of` goes over a list state, a constant array, a filtered or sorted list, or a handler's split, at most the
  list's cap (`ER_AOT_LIST_CAP`) times. The item is a `const` or a `let`; it can be taken apart,
  `for (const {id, done} of items)`, and `for (const [i, item] of items.entries())` gives the index too. The item
  itself can't be set, but a `let`'s fields taken apart can.
- A `for` loop declares its counter with `let` and steps it by a constant (`i++`, `i--`, `i += 2`). It starts and
  ends at constants, lists' lengths or an outer loop's counter, so the compiler can count its visits:
  `for (let i = items.length - 1; i >= 0; i--)`. The body can read the counter but not set it, and it must stay a
  32-bit whole number. A loop runs at most 65535 times, and a long loop counts against the event's instruction
  budget. A function holds at most 32 loops, or what the firmware's `ERB_MAX_LOOPS` allows: the RP2040 firmware
  takes 16, and refuses a package with more when it loads.
- Inside a loop, a setter can't change the list it goes over, since React's loop sees the list as it was. A
  setter given a value that reads its own state, `setTotal(total + item.n)`, must take the updater form,
  `setTotal(t => t + item.n)`: React's would read `total` from before the loop each time. Or add up into a `let`
  and set the state once after the loop.
- Labels, `while`, `do…while`, `for…in` and a `var` in a loop's declaration are refused.
- `console.log`, `console.warn` and `console.error` send one line to the firmware's log hook (`ErbConfig::log`), as
  they do in Flow A: the arguments printed as a string `+` prints them, with a space between. Numbers, booleans and
  strings print; an object or a list doesn't. A line is cut at 255 bytes, firmware with no hook drops it, and a
  `--release` package leaves the calls out.
- [`Keyboard.dismiss()`](../api/components.md#keyboard) is the one `Keyboard` call a package has. Its events are
  not lowered; an input's `onFocus` and `onBlur` say when the keyboard shows and hides.
- [`focus(ref.current)` and `blur()`](../api/components.md#focus) move and drop the focus. They are followed by
  their import from `embedded-react`, so they can only be called, not stored or passed. A handler that moves
  the focus more than once fires `onBlur` and `onFocus` for what changed by its end, not for each step. Of the
  focus props, `autoFocus` is a constant.
- [`Alert.alert(title, message, buttons, options)`](../api/components.md#alert) builds its dialog where it is
  called, so `buttons` is written out as an array there, and a button's `style` and `cancelable` are constants. The
  dialog is drawn after the handler returns: its title, message, labels and handlers read state, props and
  constants, not the handler's own locals or its event. A second alert replaces the one showing. Each call inside a
  list row builds a dialog per row, about half a kilobyte of flash each.
- A native method takes `Int`, `number` and `boolean` arguments. An `Int` parameter takes only a whole number, so
  pass `Math.round(x)` for a fraction. Its result is kept in state like any value: a float result needs a float
  state, `useState(0.0)`. Strings and objects aren't passed yet, and a call in render is refused.

Helper functions are inlined where they are called, and a helper cannot call itself. One called as a statement may
do anything a handler does, and its `return` leaves only the helper. One whose result is used, in a handler or in
render, works out a value: it may declare locals, branch with `if` and `switch`, loop, and must return a value on
every path. It can't set state, call a helper as a statement, or write a local from outside it. Only a helper that
returns on one path can build text with `+` or a template literal. A helper can be passed a list, which it reads or
loops over as the list, and a list's item, `isDone(item)` or `isDone(items[i])`, whose fields it reads.

A function written in a handler, `const twice = (v) => v * 2`, and a function prop or context value compile the same
way where they are called. Each reads the names around it where it was written, and its parameters are worked out
where it is called.

A function in an effect's dependency list never changes in a package, so it is left out: `[value, onChange]` runs
the effect when `value` changes.

A memo or helper that loops (or declares a `let`) can't be one expression, so it runs as statements. Its `return`s
must all give numbers, all booleans or all strings. In a handler, effect or timer it runs just before the statement
that calls it. In render it keeps its value in a slot of its own, worked out again in the update, before anything
that reads it, when what its loop reads changes. Each component instance has its own. One can't be called inside a
list row; work it out for the whole list in a `useMemo` instead.
`setInterval`/`setTimeout` callbacks must be inline functions. `updateText` is Flow A only.

### Async functions

A package can't wait: it has no `Promise`, and a function isn't kept alive from one event to the next. An `async`
function, method, handler or stored callback still compiles when nothing it reaches waits, as an event bus's
`publish` does when its handlers return at once. It runs to its end as an ordinary call, and `await` on it is the
call.

```tsx
class EventBus {
  handlers: Handler[] = [];

  async publish(value: number): Promise<void> {
    for (const handler of this.handlers) {
      await handler(value);
    }
  }
}

<Pressable
  onPress={async () => {
    await bus.publish(1);
    setSent(bus.sent);
  }}
/>;
```

- `await` goes on a call to one of the app's own functions. An `await` on anything else is refused, since it would
  wait: a `Promise`, `fetch`, a native module call. `new Promise`, `Promise.all` and `.then` are refused too. For a
  delay, call `setTimeout` with what comes next.
- Await every call to an `async` function that itself awaits, or make the call the last thing its function does
  (`onPress={() => bus.publish(1)}`, or `void bus.publish(1)` as the last statement). React would run what follows
  an un-awaited call before the call finishes, a package can't, and so the compiler refuses it rather than run the
  two in another order.
- The same goes for a loop: `handlers.forEach(async handler => { await … })` starts every call side by side, and is
  refused. Write a `for…of` that awaits each one.
- The result of an `async` call is read through `await`: `const count = await service.count()`.
- State set before and after an `await` lands in one update, where React may draw between the two.

## Classes

A class declared at module level compiles when its instances are made there too, each a `const` of its own. The
compiler then knows every instance, its class and its fields, so it needs no heap:

```js
class Counter {
  count = 0;

  constructor(step) {
    this.step = step;
  }

  next() {
    this.count += this.step;
    return this.count;
  }
}

const counter = new Counter(2);

// onPress={() => setShown(counter.next())}
```

- `new` takes constants and other instances, and its constructor is worked out at build time. A constructor sets
  fields, `this.total = start`, from constants, its parameters and other instances; it can declare a `const` and
  call `super(…)`, and nothing else. A field can hold an instance, passed in or made in place:
  `bus = new Bus()`.
- Each field that is set gets a slot, typed from its starting value as a state is: a number, a boolean, a string,
  an object of those, or a list of them. It keeps that kind, and needs a starting value where it is declared or in
  the constructor. A field typed to allow null can start as one, `last: string | null = null`, and works as a state
  that starts as null does. A field nothing sets is a constant, which folds wherever a constant can go, a
  `StyleSheet` included, and can hold an array.
- A field that holds an array of numbers, strings, booleans or flat objects is a list, with the list cap
  (`ER_AOT_LIST_CAP`) and rows that are fixed when it starts, as a list state's are. It takes `push(item)`, `pop()`,
  `shift()`, `splice(n, 1)`, `sort(…)`, `items[n] = item`, `items[n].done = true`, `length = n`, and being set to
  anything a list state's setter takes: `this.todos = this.todos.filter(todo => !todo.done)`. Each change is a
  statement of its own. A full list drops the item and logs the limit to raise. `items[n] = item` replaces an item
  that is there: past the end it stops the app, as `with` does, where JS would grow the array.
- Render reads a list field as it reads a list state: `map`, `filter`, a sort, `length` and `items[i]`.
- A field that starts as `[]` holds values when values are added to it, and its rows are worked out from them, so
  the compiler must be able to tell each one's kind: a literal, a state, a constant, another field, a method's
  argument given one of those, or what is worked out from them. One that is given functions holds callbacks (see
  below), and one given both is refused.
- A method's argument that reads a field is read once, before the method runs, as JavaScript reads it. In a
  statement that calls two methods, keep such an argument in a `const` first.
- A method compiles as a helper does (see Handlers), once for each instance that calls it, so it can't call itself.
  Getters and setters, `#private` fields, `private`, `readonly`, `static`, `extends` and `super.method()` work. A
  function kept in a field, `flip = () => { … }`, can be passed as a handler: `onPress={toggle.flip}`. A method
  can't, since it would lose its `this`; pass `() => counter.next()`. The same goes for a field written as
  `function () { … }` that reads `this`.
- A static field a subclass inherits is set through the class that declares it: `Shape.made++`, not
  `Square.made++`.
- A class is declared above the first `new` or `extends` that names it. A class and one it extends can't both
  declare the same `#private` name.
- Call a method from a handler, an effect, a timer or a helper, in any component or file. Render can read a field,
  a getter, or a method that only works out a value. A method that sets a field can't be called in render.
- A package doesn't run module code when the app starts, so code at module level can't change an instance:
  `service.setMode('dark');` or `bus.subscribe(…);` beside the `const` is refused, as is a function called there that
  does it. Give the field its value in the class or through the constructor, or change it in an effect.
- Setting a field doesn't render again, as in React. The screen shows the new value when a state changes.
- A field is set in a statement of its own, `this.count += 1;`, or as what a method returns: `return this.id++;`.
- An instance can be a prop, a context's value, or a field of an object passed as either:
  `<ThemeProvider themeService={theme}>`, then `<ThemeContext.Provider value={themeService}>`. A component is
  compiled where it is rendered, so the compiler knows which instance it was given, and one rendered in two places
  with two instances reads the right one in each. Use the instance through the prop or the context value, a
  `const` made from it, or a destructure of it; `service?.next()` works too. Name it in a hook's dependencies if
  you like: it never changes, so nothing runs again for it.
- A state can start from an instance's field, a getter, or a method that only works out a value:
  `useState(settingsService.getThemeMode())`, reached directly, through a prop or through a context. It starts with
  what the instance holds when the app starts, and keeps its own value when the field changes later. A list or an
  object is copied, so change the field by setting a new one, `this.rooms = [...this.rooms, room]`: after
  `this.rooms.push(room)`, React's state would hold the new room too. A method that sets a field or calls a stored
  callback can't give a starting value.
- Which instance a prop or a context holds is settled at build time. A choice the app makes as it runs,
  `dark ? darkTheme : lightTheme`, is refused: pass one instance and keep what changes in a field of it.

Not supported: `new` in a handler, a loop or render; passing an instance to a function as an argument; a class
declared inside a function; an array inside a list field's item; and `unshift`, `reverse` and `fill` on a list
field.

### Callbacks stored in a field

A field can keep functions to call later, which is what an event bus needs:

```js
class EventBus {
  handlers = [];

  subscribe(handler) {
    this.handlers.push(handler);
  }

  unsubscribe(handler) {
    const index = this.handlers.indexOf(handler);
    if (index >= 0) {
      this.handlers.splice(index, 1);
    }
  }

  publish(value) {
    for (const handler of this.handlers) {
      handler(value);
    }
  }
}

const bus = new EventBus();

// In a component:
useEffect(() => {
  const add = value => setTotal(previous => previous + value);
  bus.subscribe(add);
  return () => bus.unsubscribe(add);
}, [step]);
```

- A field that starts as `[]` and is given functions holds callbacks, up to `ER_AOT_LIST_CAP` of them. A full one drops the callback and
  logs the limit to raise, as a full list does. It takes `push`, `indexOf`, `splice(n, 1)`, `filter`, `forEach`,
  `for…of`, `.length`, and being set to `[]`, `[...handlers, handler]` or a filter of itself. Callbacks are
  compared by reference: `each !== handler`. Keep an `indexOf` in a `const` of its own, then test it:
  `const index = this.handlers.indexOf(handler);`.
- A field that starts as `new Map()` holds an array of callbacks for each key. Every key is a constant where the
  method is called, an enum member or a string, so the Map becomes one fixed array a key. It takes
  `get(key) ?? []`, `set(key, handlers)`, `delete(key)` and `clear()`.
- A field that starts as `null` and is called, `this.onChange?.(value)`, holds one callback or none.
- A callback is written in a handler, an effect or a timer, as a `const` or in place, and passed to the method
  that stores it. It can read and set its component's state, refs and props, and call methods. It can't read a
  local of the function it is written in, the handler's event or a list row's item, since those are gone by the
  time it is called; the compiler names what it captured. Keep that value in a state, or pass it in the call.
- A function written in one place is one callback, however many times that code runs. Two runs of an effect
  store the same callback, where JavaScript makes a new function each time, so subscribe once and unsubscribe in
  the cleanup.
- Every call through one field passes the same number of values: numbers, booleans or strings.
- The compiler works out every callback each call can reach, so the worst case is known at build time. A callback
  that could end up calling itself, by publishing to the bus it is subscribed to, is refused.
- An effect with no dependencies never runs its cleanup, since the app is never unmounted, so its `unsubscribe`
  is left out.

Not supported: calling a stored callback in render.

### State without a class

A `let` at module level, and an object written there with methods, keep state the same way an instance does:

```js
let hits = 0;

const counter = {
  value: 0,
  bump() {
    this.value += 1;
    return this.value;
  },
  reset: () => {
    counter.value = 0;
  },
};

// onPress={() => { hits += 1; setShown(counter.bump()); }}
```

- A `let` that a handler, an effect, a timer or a helper sets gets a slot, typed from what it starts as: a number, a
  boolean or a string. It needs a starting value, and keeps that kind. It can be read anywhere, exported, and set
  from another file through a function. A `let` nothing sets is a constant.
- Setting it doesn't render again, as in React. The screen shows the new value when a state changes.
- A `let` can't be set as a component renders, in its body or in a custom hook's. Set it in a handler or an effect.
- An object with at least one function in it is compiled as an instance of a class with those members, so
  everything above about fields, methods, getters and setters holds for it, passing it as a prop or a context value
  included. In a method, `this` is the object. An arrow function has no `this`, so it reads the object by its name.
- The object's members are the ones it is written with. A spread, a computed name or `__proto__: base` in it, and a
  member added later, `counter.extra = 1`, are refused.
- Code at module level can't set the `let` or change the object, as it can't change an instance.

Not supported: an object made while the app runs, a `let` that holds a function and is set, and `var`.

### Saved data

`savedData()` declares the fields an app keeps through a power cycle (see [Saved data](./saved-data.md)):

```tsx
const Saved = savedData<AppData>({brightness: 80, vesselName: 'Boat'});

// const [brightness, setBrightness] = useState(Saved.brightness);
// onPress={() => { Saved.brightness = 40; setBrightness(40); }}
```

- The declaration is compiled as a module-level object with a getter and a setter for each field, so a field is read
  and set wherever such an object's is, and setting one doesn't render again.
- Boot loads each field from the firmware's storage module, before the first frame. A field the app never uses is
  never loaded.
- A `useState` or a `useRef` that starts from a field starts from its default and is set from the field as its
  component is built, before it is shown.
- A string field takes a 255-byte buffer.

Not supported: reading or setting a field at module level, a second `savedData()`, and one called anywhere but a
module-level `const`.

## Styles and colours

- Colors are `#rgb`, `#rrggbb`, `#rrggbbaa` or a named color. `rgba()` and `hsl()` are not parsed.
  A state-driven color must be a color constant or a ternary of constants, such as a [theme's](#themes).
- A `View`'s `backgroundColor` alpha is ignored (the fill is opaque); borders and vector paints do
  blend. For a "10% tint" fill, pre-mix a solid color.
- Static or state-driven is decided per style key, so constants and state can share one inline
  object. A state-driven value works on colors, `opacity`, sizes, margins, padding, `gap`,
  `flexGrow`/`flexShrink`, border radii, `borderWidth`, `zIndex`, `fontSize`, `lineHeight`,
  `letterSpacing` and the enums `flexDirection`, `flexWrap`, `alignItems`, `alignSelf`, `justifyContent`,
  `position`, `display` and `textAlign`. The other keys, `flex`, `flexBasis`, `left`/`top`/`right`/`bottom` and `fontWeight`
  among them, must be constants or a ternary of constants.
- A `transform` takes constant, state-driven and animated entries in one array:
  ``transform: [{translateX: 10}, {rotate: `${turn}deg`}, {scale: pulse}]``. The array is written in
  place, or picked by a ternary between two constant arrays. `transformOrigin` must be a constant or a ternary of
  constants.
- A state-driven enum style (`display`, `flexDirection` and the like) must be a string literal or a
  ternary of literals. `display: page === 'home' ? 'flex' : 'none'` compiles; `visible={bool}` takes
  any boolean.
- `fontFamily` takes an imported font (`import Manrope from './Manrope-Light.ttf'`), on a `Text` and a
  `TextInput`. It can follow state as a ternary of imported fonts, and every imported font is then baked
  at that text's sizes. A weight is its own file and its own family.
- `textAlign` takes `auto`, `left`, `center` or `right` on a `Text`, and can follow state as a ternary of them.
- `overflow` is not in the subset.

### Themes

Keep each palette as a constant object and pick one by state:

```jsx
const DARK = {surface: '#131517', text: '#ffffff', gap: 8};
const LIGHT = {surface: '#ffffff', text: '#101112', gap: 12};
const Theme = createContext(LIGHT);

function Card() {
  const theme = useContext(Theme);
  return (
    <View style={{backgroundColor: theme.surface, padding: theme.gap}}>
      <Text style={{color: theme.text}}>Hello</Text>
    </View>
  );
}

export function App() {
  const [dark, setDark] = useState(true);
  return (
    <Theme.Provider value={dark ? DARK : LIGHT}>
      <Card />
    </Theme.Provider>
  );
}
```

- The choice is split into one ternary per key, and a key both palettes agree on stays a constant. It works in a
  provider's value, a `const`, a prop and a custom hook's result, and through nested objects and arrays.
- The palettes must be constant objects with the same keys. `{...BASE, surface: '#000'}` at module level is a constant.
- A style can be picked too: `style={dark ? darkStyles.card : lightStyles.card}`, or
  `const styles = dark ? darkStyles : lightStyles`. Both sides must set the same keys, except where an earlier entry of
  a style array sets the one left out.
- A style array entry can be switched on by a condition: `style={[styles.row, selected && styles.rowSelected]}`, or
  `selected ? styles.rowSelected : null`. Each key it sets needs a value from an entry before it, which is what the key
  goes back to. Several such entries work in one array, and a later one wins.

## Text

A `<Text>` compiles to one formatted string. Interpolation (`count is {count}`) and one level of nested
`<Text>` spans work; a span inside a span, a dynamic `{...}` segment inside a multi-span text, and a
state-driven style on a span do not. A ternary in text cannot mix a string branch with a numeric
one, or a boolean branch with a non-boolean one; split those into two `{cond && <Text/>}` nodes.
Comparing a string with a number is refused rather than coerced. A nested `<Text>` holds at most 4
spans by default; `ER_AOT_MAX_TEXT_SPANS` raises it, and must match the engine's `ER_TEXT_MAX_SPANS`.

Template literals, `String(x)`, `x.toString()`, `x.toFixed(n)`, `s.padStart(n, fill)`, `s.slice(start, end)`,
`s.trim()`, `s.trimStart()`, `s.trimEnd()`, `s.toUpperCase()` and `s.toLowerCase()` work in text and wherever else a
string is built: a string state's setter, a list's string field, and a handler's `const`. `s.length`,
`s.indexOf(search)`, `s.includes(search)`, `s.startsWith(search)` and `s.endsWith(search)` give a number or a boolean
anywhere one is allowed, and `Number(s)`, `parseInt(s, 10)` and `parseFloat(s)` read a number from a string.

- `toFixed` takes 0 to 20 decimals and rounds as JS does. A fraction is a 32-bit float, though, so a long one can
  differ from Flow A in its last digits.
- `padStart` pads one value with one ASCII character. Pad each value on its own:
  `` `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` ``. `slice` cuts one value the same way.
- The numbers `toFixed` and `padStart` take must be constants; `slice`'s start and end can be any whole numbers.
  The limits here hold even when the whole call is a constant, so turning a constant into state never stops an app
  compiling.
- `toUpperCase` and `toLowerCase` change ASCII and Latin-1 letters (`é` to `É`, `ß` to `SS`) and leave other
  characters as they are.
- A trim works on one value, as `padStart` does, and removes the whitespace JS does.
- `length` and `indexOf` count as JS does. They, the searches and the number readers need a string kept somewhere: a
  state, a prop, a list item's field or a local, not one built in place. Keep a built one in a `const` first:
  `const kept = next.trim(); if (kept.length > 8) return;`. The searches take no position.
- A number read from a string is a 32-bit float, and NaN when the string spells none: test it with `Number.isNaN`.
  Keep it in a float state, `useState(0.0)`; a whole-number state cuts it to a whole number and holds 0 for NaN.
  `parseInt` takes the radix 10, written out.
- `includes` searches for a string, with no start position, in a string that's kept somewhere (a state, a prop, a
  local). Put one built in place into a `const` first.
- A ternary in text still can't build a string in a branch, so `{ready ? t.toFixed(1) : '--'}` is refused.

Text can only show glyphs its font bakes. The built-in font has printable ASCII plus a fixed symbol
set: `×`, `•`, `−`, `–` and `—` are there; `·` and `✕` are not, and render as `?`. An imported font
has ASCII, the characters in the app's strings and what `assets.config.js` adds. The build warns about any
character the font file has no glyph for. See
[Assets](../concepts/assets.md).

## Animation

- `Animated.timing`, `spring`, `decay`, `sequence`, `parallel`, `stagger`, `delay` and `loop` all
  compile, with `.start()` and `anim.stop()`. `loop` can repeat a timing, spring, decay or sequence
  (not a parallel or stagger), and `iterations` must be a build-time constant. A `sequence` you
  start takes `timing`, `spring`, `decay` and `delay` entries, but not a nested `parallel`,
  `stagger` or `loop`. A sequence inside a `parallel` or `stagger` takes a `parallel` or `stagger`
  too, and ends when one of its steps is interrupted. A `.start(callback)` on a `parallel` or
  `stagger` runs once every animation and delay in it has ended. When one is interrupted the
  callback runs at once with `finished: false`. Interrupting one of a `parallel`'s animations stops
  the rest, with a callback or without (unless `stopTogether: false`); a `stagger`'s animations run
  on. A `parallel`, or a `stagger` with a callback, takes up to 31 animations, or 30 when its
  callback waits on a delay that outlasts them. A sequence of several steps inside one counts
  towards that, with each of its steps and delays, and starting such a `parallel` or `stagger`
  again stops the run before it.
- A timing's `easing` is an `Easing` token or `Easing.bezier(x1, y1, x2, y2)`, written in the
  config. Anything else fails the build, React Native's `Easing.quad` and `Easing.out(...)` forms
  included: use `Easing.quadIn` and `Easing.cubicOut`.
- `interpolate` takes an object literal with `inputRange` and `outputRange` of equal length, up to
  8 breakpoints.
- The engine drives every animation natively once started, in both flows.

## Vector shapes and dials

- A static `<Svg source={imported.svg}>` supports the full baked feature set: `viewBox`, groups,
  gradients. A state-driven `<Svg>` (shapes whose props come from state) uses absolute pixels, with
  no `viewBox` and no `<G>`, and its children must be literal shape elements.
- An `<Svg>` cannot sit directly under a state-driven `&&` or ternary, or in a row of a state list:
  put the condition on a wrapping `<View>`.
- An `<Svg>`'s own style takes a state-driven `transform`. Any other state-driven style goes on a
  wrapping `<View>`.
- An `<SvgText>` is baked to outlines at build time: its text, position and font must be constants.
  Its paint may come from state.
- `<ClipPath>` and `<Mask>` need a static `<Svg>`. A `clipPath` or `mask` that names nothing in its
  `<Svg>`, or more than 4 of them on one shape, fails the build.
- In a state-driven `<Svg>`, a `<LinearGradient>` or `<RadialGradient>` must be constant, and one across a
  shape's box needs that shape constant (use `gradientUnits="userSpaceOnUse"` for one state moves). A
  `<Polygon>` or `<Polyline>` takes constant `points`, and the opacities must be constant. A `fill` or
  `stroke` that names no gradient, or a gradient of more than 8 stops, fails the build.
- A `strokeDasharray` must be constant. A `strokeDashoffset` may come from state or from an animated
  value, and an `<Svg>` takes one animated value for it.
- A state-driven `<Path d>` is not supported. Use `<Arc>`, `<Circle>`, `<Rect>` and `<Line>` for
  geometry that moves; they take `Math.sin`/`Math.cos` in their props.
- By default one `<Svg>` node holds at most 16 shapes, and the engine 8 vector nodes at once
  (`ERUI_MAX_VECTOR_PAINTS`, `ERUI_MAX_VECTOR_NODES`; see [Memory](./memory.md)). Combine many tick
  marks into one `<Path>` with several subpaths rather than many `<Line>`s.
- For a dial, gauge or progress ring, use `<Dial>`: one engine node, animated natively, with
  built-in drag-to-set. Its `indicatorGradient` must be a static object with 2 to 4 stops, and its
  `onChange` an inline function or a `useCallback`.

## Gestures

`PanResponder.create({...})` compiles when kept in a `useRef` and given an object literal of
callbacks, spread onto a host element. Should-set predicates must be a single boolean expression.
`onPanResponderStart`/`End` are refused: they report extra fingers, and Flow B lowers one gesture
per responder. The gesture itself runs
in the engine's C responder negotiation, so the compiled version is not a transpilation.

## Assets and screen size

Images and SVGs must be imports (`import logo from './logo.png'`).

Values derived from `screen.width` and `screen.height` (with `+ - * /`, comparisons, ternaries and
`Math.min`, `max`, `floor`, `ceil`, `round`, `trunc` and `abs`) are worked out at boot from the real
panel. A branch on `screen` whose two sides differ only in values (styles, props, `{text}`) is one
tree whose values are picked at boot. `Dimensions.get('window')` and `useWindowDimensions()` read the
same values, and a `const` can destructure them: `const {width, height} = useWindowDimensions()`.

A branch that changes the tree adds a layout. A package declares no sizes: the compiler finds the
layouts from the app's breakpoints, proves every panel size up to 32767×32767 has one, and stores each
with a check. The firmware passes its resolution and the loader picks the first layout whose check
passes, so one package runs on every panel. Anything identical between layouts is stored once, and
only the chosen layout uses RAM.

```jsx
const WIDE = screen.width >= 480;

export function App() {
  return WIDE ? <TwoColumns /> : <OneColumn />;
}
```

A top-level `if (COMPACT) return ...` or a returned ternary keeps a whole layout in one place.

- **A state's initial value** derived from `screen` is worked out at boot, as long as it is a number
  or a boolean. A string adds a layout for each value.
- **`width={screen.width}` on an `<Svg viewBox>`** is worked out at boot, and the drawing scales with
  no layout per size. Shapes calculated from `screen` fail the build, naming the expression: draw in
  the viewBox's units instead.
- **Every layout has to compile.** One that doesn't fails the build, and the error names a size that
  picks it. A package holds at most 16 layouts; past that the build fails, naming the expression that
  changes the most.
- **`--screen 240x320,800x480` only drops layouts.** It keeps the ones those sizes pick, which saves
  the flash of the rest. A panel that picks a dropped layout shows the error screen.

Limits worth knowing:

- Fonts are baked at fixed sizes. Breakpoint sizes work, but `fontSize: screen.width / 10` snaps to the
  nearest baked size, with a warning.
- Every board gets every layout, including the images and fonts only one layout uses, unless
  `--screen` drops them.
- The build proves each layout compiles, not that it looks right. A very small screen gets the
  smallest layout and may overflow, as on the web.

## Fixed limits

A compiled app keeps its state in buffers sized at build time. The compiler checks each limit where it
can know the answer, and the app reports the rest at run time:

| Limit                                                         | Default                   | Raise it with                                             | When it is past                                                                                                                                                                                             |
| ------------------------------------------------------------- | ------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rows in a list state                                          | 16                        | `ER_AOT_LIST_CAP`                                         | An initial list with more rows fails the build. An append to a full list is skipped and reported, and so are a split's pieces past it.                                                                      |
| Bytes in a string built from itself, like `setLog(log + '.')` | 47 (a 48-byte buffer)     | `ER_AOT_LIST_STR_CAP`                                     | A constant string that is too long, as an initial value or a write, fails the build. A string built at run time is cut short and reported.                                                                  |
| Bytes in a string written at run time                         | 255                       | Fixed in `er_scene.h` (`ER_TEXT_MAX`)                     | A constant string that is too long fails the build. A string built at run time is cut short and reported.                                                                                                   |
| Bytes in a `<Text>` span, a placeholder or an image name      | 63                        | Fixed in `er_scene.h`                                     | A constant string that is too long fails the build. A constant `<Text>` has no limit: the engine reads it in the package.                                                                                   |
| Engine nodes                                                  | the profile's, 32 to 1024 | `ERUI_MAX_NODES`                                          | The app's node count is fixed when it compiles, and the runtime checks it against `ERUI_MAX_NODES` when it loads the package, refusing one a pool can't hold. A node the pool cannot give is reported.      |
| Live timers                                                   | 8                         | `ER_AOT_MAX_TIMERS`                                       | A `setTimeout` or `setInterval` past it never fires, and is reported.                                                                                                                                       |
| Tape values in one `<Svg>`                                    | 1024                      | `ERUI_MAX_VECTOR_TAPE` and `ER_AOT_MAX_VECTOR_TAPE`       | A drawing past it fails the build. The compiler cannot see the firmware's value, so set `ER_AOT_MAX_VECTOR_TAPE` to the board's `ERUI_MAX_VECTOR_TAPE` when it differs.                                     |
| Node properties one animated value drives at once             | 4                         | `ERUI_MAX_VALUE_BINDINGS` and `ER_AOT_MAX_VALUE_BINDINGS` | A value past it fails the build, naming it. Set `ER_AOT_MAX_VALUE_BINDINGS` to the board's `ERUI_MAX_VALUE_BINDINGS` when it differs; a package that needs more than the firmware holds is refused at load. |
| Native methods a package imports                              | 32                        | `ERB_MAX_IMPORTS` and `ER_AOT_MAX_IMPORTS`                | An app past it fails the build. Raise both together: a firmware with a lower limit refuses the package when it loads.                                                                                       |
| Native events a package lists                                 | 32                        | `ERB_MAX_NATIVE_EVENTS` and `ER_AOT_MAX_NATIVE_EVENTS`    | An app past it fails the build. Raise both together: a firmware with a lower limit refuses the package when it loads.                                                                                       |
| Animation completion waits                                    | 8                         | Fixed in the compiler                                     | The run ends at once, as not finished, and is reported.                                                                                                                                                     |

Every other string state, list field, and local is sized to the longest value that can reach it: its initial
value, the constants it is set to, and the most a number, a boolean, or another string can print. A string copied
from a `<TextInput>` holds 255 bytes. To keep one smaller, or to bound a string built from itself, cut it with a
fixed-length `slice`. `setName(text.slice(0, 20))` holds 60 bytes, since a character can take 3, and
`setLog(log.slice(-39) + '.')` holds 40, since everything in it is ASCII.

`ER_AOT_LIST_CAP`, `ER_AOT_LIST_STR_CAP` and `ER_AOT_MAX_TIMERS` are read by the compiler (`npm run aot`, or
`embedded-react build --aot`). They size what the package holds, so raising one needs no firmware rebuild. A report is
one line through the runtime's log hook, once for each place in the app that can hit it, and names the limit to raise:

```text
ERB: list full; the row was dropped (raise ER_AOT_LIST_CAP) (App.jsx:41)
```

## Where the subset is going

The subset is a snapshot, not a boundary. Flow B started with the parts of the API a compiler can
resolve most directly, and every release since has widened it; `Animated.loop` around a sequence,
counted loops, `anim.stop()`, `useHostValue`, `PanResponder`, `<Dial>` and 64-bit time all arrived
after the first version. The direction is for anything that runs in the simulator to compile, and
for the remaining gap to be the permanent kind.

Queued next, from the [roadmap](/roadmap):

- **Live `toValue`.** An animation whose target depends on current state animates toward the value
  captured when the animation was set up, not the live one. Tracked for the animation hardening
  pass.
- **Animation composition on hardware.** Hardening `sequence`, `parallel`, `loop` and
  `interpolate`, and imperative refs, on the no-PSRAM boards.

If a rule on this page is in your way, say so in an
[issue](https://github.com/TheMasterCoder007/embedded-react/issues): the order the gaps close in
follows what real apps hit.

## Keeping an app in the subset

- Build for Flow B from the start, and let the compiler's messages shape the code.
- Separate static from dynamic: `StyleSheet.create` for what never changes, a small inline overlay
  for what does.
- Express a calculation as a helper that returns a value, or as `const` chains.
- Reach for `<Dial>` and `<Arc>` before a `<Path>` that would need to change.
- Use `visible` and `display: 'none'` to switch pages; they cost no node churn in either flow.

The demos in the repository build both ways and are the best worked examples; the thermostat's
compact layout in particular is a tour of these rules.
