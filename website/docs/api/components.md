---
title: 'Components'
description: 'Every host component and its props, from View to Dial and the Svg family.'
---

The components are the React Native ones, with the same names and, where the engine implements a
prop, the same meaning. This page lists what each takes. Props shared by every component come first.

## Shared props

Every host component accepts these, on top of its own.

| Prop                                                         | Type                  | Notes                                                                                                                                                                                        |
| ------------------------------------------------------------ | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `style`                                                      | style object or array | See [Styles](./styles.md). Arrays and falsy entries are flattened, as in React Native                                                                                                        |
| `visible`                                                    | `boolean`             | `false` prunes the subtree from layout, rendering and hit-testing without unmounting it; the nodes and their React state stay. A `display` in `style` wins over it                           |
| `ref`                                                        | `Ref<NodeHandle>`     | Receives the engine node handle, for [`updateVector`, `updateText`, `scrollTo` and `focus`](#imperative-updates)                                                                             |
| `onLayout`                                                   | `(e) => void`         | `e.nativeEvent.layout` (also `e.layout`) is `{x, y, width, height}` relative to the parent, before any scroll offset or transform, after the commit that laid it out                         |
| `onTouchStart`, `onTouchMove`, `onTouchEnd`, `onTouchCancel` | `(e) => void`         | Raw touches. They bubble from the node that was hit up through its ancestors, whatever the responder system decides. `onTouchCancel` fires when a sequence is abandoned rather than finished |

A touch event carries `{type, x, y, dx, dy, vx, vy}`: the point in screen pixels, the distance
traveled since touch-down, and the velocity in px/ms over the most recent move. That makes a flick
`onTouchEnd={e => e.vx > 0.4 && next()}`, with no gesture recogniser needed.

**Responder props.** Every component also accepts the gesture responder handlers
(`onStartShouldSetResponder`, `onMoveShouldSetResponder`, their `Capture` variants,
`onResponderGrant`/`Move`/`Release`/`Terminate`/`Reject` and `onResponderTerminationRequest`). A
should-set predicate returning `true` claims the gesture through real negotiation in the engine:
the capture phase asks root to leaf, then bubble asks leaf to root, and a granted responder owns the
touch stream, which stops a `ScrollView` ancestor auto-scrolling under it. Most apps use
[`PanResponder`](#panresponder) rather than wiring these directly.

## View

The building block: a box with flexbox layout, background, borders, shadow, and transform.

```jsx
<View
  style={{flex: 1, padding: 16, backgroundColor: '#0d2035', borderRadius: 12}}>
  {children}
</View>
```

`View` has no props beyond the shared ones. Everything it draws comes from `style`.

## Text

```jsx
<Text style={{color: '#e6edf5', fontSize: 20}} numberOfLines={1}>
  Hello, {name}
</Text>
```

| Prop            | Type               | Notes                                                                                       |
| --------------- | ------------------ | ------------------------------------------------------------------------------------------- |
| `numberOfLines` | `number`           | Truncate past this many lines; `0` (default) does not truncate                              |
| `ellipsizeMode` | `'tail' \| 'clip'` | How truncated text is cut: `tail` (default) ends the last line with `…`, `clip` cuts it off |

Children may be a string, an interpolation (`Hi {name}`), or nested `<Text>` runs with their own
style, which become inline spans on one engine node (up to 4 spans). Text draws with the built-in
font unless a baked `fontFamily` is set; see [Assets](../concepts/assets.md) for sizes and glyphs.

Lines break at spaces and between Chinese, Japanese and Korean characters. A line does not start with closing
punctuation such as `。` `、` `）`, or end with an opening bracket. A run with neither kind of break point breaks at
the character that overflows.

Text is drawn left to right, one glyph per character. Right-to-left scripts, scripts that need shaping
(Arabic, the Indic scripts), kerning, ligatures and `textAlign: 'justify'` are not supported; the
[roadmap](/roadmap) lists them as non-goals.

**Flow B:** one level of nested spans; a span cannot carry a state-driven style; a `<Text>` compiles
to a single formatted string, so a ternary in text cannot mix a string branch with a numeric one.
`numberOfLines` and `ellipsizeMode` must be constants, and `ellipsizeMode` is `tail` or `clip`.

## Image

```jsx
import logo from './assets/logo.png';
<Image source={logo} style={{width: 64, height: 64}} resizeMode="contain" />;
```

| Prop         | Type                                                        | Notes                                                                                       |
| ------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `source`     | asset name or `{uri}`                                       | The name an asset import resolves to. React Native's numeric `require()` id is not accepted |
| `resizeMode` | `'cover' \| 'contain' \| 'stretch' \| 'repeat' \| 'center'` | Default `'cover'`                                                                           |
| `tintColor`  | colour                                                      | Recolours the image, keeping its alpha; for monochrome icons                                |
| `imageName`  | `string`                                                    | The engine asset name, when set directly instead of through `source`                        |

An image must be baked into the app; see [Assets](../concepts/assets.md). An opaque image, or one
baked as RGB565, is drawn through the engine's copy fast path with no per-pixel blending.

`borderRadius` and the per-corner radii clip the bitmap to the rounded edge a background with those
radii fills, anti-aliased the same way. The clip is the node's border box, so padding moves the
picture inward without moving the corners.

## Pressable

```jsx
<Pressable onPress={() => setCount(c => c + 1)} style={styles.button}>
  <Text>count is {count}</Text>
</Pressable>
```

| Prop                                                | Type          | Notes                                                                                                                                                                                                                                                                        |
| --------------------------------------------------- | ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onPress`, `onPressIn`, `onPressOut`, `onLongPress` | `(e) => void` | The press family. A press looks for the nearest ancestor carrying one of these, so wrapping a subtree in a single `Pressable` is enough. `e.nativeEvent` has `locationX` and `locationY`, the point on the pressed element, and `pageX` and `pageY`, the point on the screen |
| `delayLongPress`                                    | `number`      | Milliseconds before `onLongPress` fires                                                                                                                                                                                                                                      |
| `disabled`                                          | `boolean`     |                                                                                                                                                                                                                                                                              |

## TouchableOpacity

A `Pressable` that dims while held. Every `Pressable` prop works unchanged.

| Prop            | Type     | Notes                                   |
| --------------- | -------- | --------------------------------------- |
| `activeOpacity` | `number` | Opacity while held, 0 to 1. Default 0.2 |

The fade runs on the native driver, so it costs no re-render. It owns the node's `opacity`:
animated opacity in `style` is ignored here (and rejected by the AOT); animate opacity yourself with
a `Pressable` instead. Any other property, `transform` included, is fine. A dimmed node composites
its whole subtree offscreen, so dim the box that reads as the button rather than the surrounding
screen.

**Flow B:** `activeOpacity` and `disabled` must be literals, not state.

## ScrollView

```jsx
<ScrollView style={{flex: 1}} onScroll={e => setY(e.scrollY)}>
  {rows.map(r => (
    <Row key={r.id} {...r} />
  ))}
</ScrollView>
```

| Prop                  | Type          | Notes                                                               |
| --------------------- | ------------- | ------------------------------------------------------------------- |
| `horizontal`          | `boolean`     | Lays the children out in a row                                      |
| `pagingEnabled`       | `boolean`     | A released drag settles on a multiple of the viewport               |
| `snapToInterval`      | `number`      | A released drag settles on a multiple of this many pixels           |
| `onScroll`            | `(e) => void` | `e.scrollX`, `e.scrollY` in pixels                                  |
| `onMomentumScrollEnd` | `(e) => void` | Fires once when the content comes to rest, with the same two fields |

`onScroll` fires on every step of a drag, fling or settle, and when `scrollTo` moves the content, so keep its
handler small. `onMomentumScrollEnd` fires once after a released drag stops moving and after an animated
`scrollTo` arrives. A scroll with neither handler runs no app code.

A touch on coasting content stops it, and doesn't press what is under the finger.

**Flow B:** a scroll handler reads `e.scrollX` and `e.scrollY` only, and a `useCallback` works as one.
`horizontal` must be a literal or a constant. `pagingEnabled` and `snapToInterval` can come from state.

### Paging

```jsx
<ScrollView
  horizontal
  pagingEnabled
  style={{width: 240, height: 280}}
  onMomentumScrollEnd={e => setPage(Math.round(e.scrollX / 240))}>
  <Clock />
  <Level />
</ScrollView>
```

With `pagingEnabled` or `snapToInterval` set, a release eases the content to a snap point instead of
coasting: back where the drag began after a short drag, on to the neighbour after a long drag or a flick.
It moves at most one page or interval per gesture, and the end of the content is always a snap point.
The engine runs the settle, so it costs no app code and no layout pass. Four ScrollViews can ease at once, and a fifth jumps to its target. `snapToOffsets`, `snapToAlignment` and `decelerationRate` aren't supported.

To scroll from code, pass a ref's handle to [`scrollTo`](#imperative-updates):

```jsx
const list = useRef(null);
// bring row `index` (each 48 px tall) into a 240 px viewport
const showRow = index => {
  const {y} = scrollTo(list.current);
  if (index * 48 < y) scrollTo(list.current, {y: index * 48});
  else if (index * 48 + 48 > y + 240)
    scrollTo(list.current, {y: index * 48 - 192});
};
<ScrollView ref={list} style={{height: 240}}>
  {rows.map(r => (
    <Row key={r.id} {...r} />
  ))}
</ScrollView>;
```

It scrolls whichever axis overflows, so `horizontal` only sets the row layout. Scrolling has momentum
unless it snaps, and a granted gesture
responder inside it (a `PanResponder`, a `Dial adjustable`) takes the touch away from the scroller.

## FlatList

A thin wrapper over `ScrollView`, **not** a virtualized list: every row mounts as a real engine node and
stays mounted.

| Prop           | Type                                | Notes |
| -------------- | ----------------------------------- | ----- |
| `data`         | `readonly T[]`                      |       |
| `renderItem`   | `({item, index}) => ReactNode`      |       |
| `keyExtractor` | `(item, index) => string \| number` |       |
| `style`        | style                               |       |

Both flows perform the same rewrite:

```jsx
<FlatList data={items} keyExtractor={it => it.id} renderItem={({item}) => <Row item={item} />} />
// renders the same tree as
<ScrollView>
  {items.map(item => <Row key={item.id} item={item} />)}
</ScrollView>
```

Write `renderItem` as `({item, index}) => …`; the AOT reads that destructuring literally. Those four
are the only props either flow honours: `horizontal`, `numColumns`, `onEndReached`,
`ListHeaderComponent`, `ItemSeparatorComponent` and the other virtualization knobs have no meaning
here, so the AOT rejects them, Flow A warns once and ignores them, and the types reject them. For
headers, footers, or separators use a `ScrollView` with `.map` directly.

**Every row mounts and stays mounted**, and each row's nodes come out of a fixed pool
(`ERUI_MAX_NODES`) that is small on the boards that need lists most:

| Config                 | `ERUI_MAX_NODES` |
| ---------------------- | ---------------- |
| `MCU` profile          | 32               |
| `MCU_PSRAM`            | 512              |
| `DESKTOP`              | 1024             |
| ESP32-S3 (800×480)     | 512              |
| ESP32 CYD              | 42               |
| RP2040-Touch-LCD 1.69" | 46               |
| Simulator              | 4096             |

Overflow is silent: rows past the cap never appear. A 40-row list of 3-node rows needs 120 slots
before the rest of the UI, more than the two MCU boards above have in total. For a long list,
paginate it, render a fixed window against a scroll offset you own, or split it across screens.
Virtualization is a deliberate non-goal: it would cost a React commit on every scroll frame, and
these panels show a few dozen rows, not thousands.

## SectionList

Also, a thin `ScrollView` wrapper: no virtualization, no sticky headers. Headers, rows, and footers are flat
siblings, as in React Native, so the `FlatList` node budget applies plus a header and a footer per
section.

| Prop                                         | Type                                                   | Notes                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `sections`                                   | `Array<{data, key?, renderItem?, keyExtractor?, ...}>` | A section carries its rows plus any fields of your own; per-section `renderItem` and `keyExtractor` override the list-wide ones |
| `renderItem`                                 | `({item, index, section}) => ReactNode`                | `index` is within the section                                                                                                   |
| `renderSectionHeader`, `renderSectionFooter` | `({section}) => ReactNode`                             |                                                                                                                                 |
| `keyExtractor`                               | `(item, index) => string \| number`                    |                                                                                                                                 |
| `style`                                      | style                                                  |                                                                                                                                 |

Flow B unrolls the sections at build time, so their number is fixed: write `sections` out in place
or use a constant array. A section's `data` can be list state.

## Button

React Native's pre-styled button: a `Pressable` around one centred `Text`, two nodes. It takes no
`style`, as upstream; build the `Pressable` and `Text` yourself when you need one.

| Prop       | Type          | Notes                                   |
| ---------- | ------------- | --------------------------------------- |
| `title`    | `string`      |                                         |
| `onPress`  | `(e) => void` |                                         |
| `color`    | colour        | Fill colour, replacing the default blue |
| `disabled` | `boolean`     | Greys it out and detaches `onPress`     |

It takes the [focus props](#focus). Accessibility, `nextFocus*` and `testID` props are accepted and ignored. Flow B needs `disabled` to be a
constant.

`Button`, `ImageBackground` and `SectionList` are JavaScript over the primitives, as in React Native,
so they add no engine node type. They exist, so a React Native source pastes in and runs; reach for the
primitives directly when you want control. Flow B compiles each to the tree it renders in Flow A.

## ImageBackground

A `View` with an `Image` stretched behind its children, for the case `Image` cannot cover because
it takes no children.

| Prop                 | Type              | Notes                                                                                     |
| -------------------- | ----------------- | ----------------------------------------------------------------------------------------- |
| `style`              | style             | The container: the box the picture fills (its content box, so padding insets the picture) |
| `imageStyle`         | style             | Merged over the fill: `borderRadius`, `opacity`, `tintColor`                              |
| `imageRef`           | `Ref<NodeHandle>` | The `Image` node; the outer `ref` is the `View`                                           |
| _every `Image` prop_ |                   | `source`, `resizeMode`, `tintColor` go to the image                                       |

## TextInput

```jsx
<TextInput
  style={styles.field}
  value={ssid}
  placeholder="Network name"
  onChangeText={setSsid}
  onSubmitEditing={connect}
/>
```

| Prop                                   | Type             | Notes                                                                                    |
| -------------------------------------- | ---------------- | ---------------------------------------------------------------------------------------- |
| `value`                                | `string`         | The input's text. With it the input is controlled. See below                             |
| `defaultValue`                         | `string`         | The text an input with no `value` starts with                                            |
| `placeholder`, `placeholderTextColor`  |                  |                                                                                          |
| `editable`                             | `boolean`        |                                                                                          |
| `secureTextEntry`                      | `boolean`        | Draws a dot per character                                                                |
| `keyboardType`                         | `string`         | The keyboard layout the input brings up: `default`, `numeric`, or a named one. See below |
| `maxLength`                            | `number`         | The most characters the keyboard may type into it                                        |
| `returnKeyType`                        | `string`         | What the keyboard's done key reads: `default`, `done`, `go`, `next`, `search` or `send`  |
| `multiline`                            | `boolean`        | Wraps the text and takes line breaks. See below                                          |
| `submitBehavior`                       | `string`         | What the done key does: `submit`, `blurAndSubmit` or `newline`                           |
| `onChangeText`                         | `(text) => void` |                                                                                          |
| `onSubmitEditing`, `onFocus`, `onBlur` | `(e) => void`    |                                                                                          |

An input with a `value` is controlled, as in React Native: it shows that text, and `value=""` clears it. Typing
calls `onChangeText` with the text as edited, and the edit stays only if the handler sets `value` to it, or to
something else, before it returns. An edit the handler leaves alone is undone, so a handler can refuse a
character or cap what is typed, and a `value` with no `onChangeText` cannot be typed into. An input with no
`value` keeps what is typed itself; `defaultValue` gives it a text to start with, and is not read again.

```jsx
<TextInput value={code} onChangeText={next => setCode(next.toUpperCase())} />
```

The input has a cursor, which starts at the end of the text when the input takes the focus. Typing and backspace
act at the cursor, and a tap in the text moves it to the nearest character.

Focus brings up the engine's on-screen keyboard, in builds that include it (`ERUI_ONSCREEN_KEYBOARD`).
Its done key calls `onSubmitEditing`, then takes the focus away. Its layout and colours are configurable with `setKeyboardConfig`, below, and [`Keyboard`](#keyboard) dismisses it and reports when it shows and hides. The style may set
`cursorColor`.

`keyboardType` picks the layout the keyboard shows while this input has the focus. `default` is the app's own
layout (`setKeyboardConfig`'s `layers`), or the built-in QWERTY. `numeric` is a built-in number pad: the digits,
`-`, `.`, backspace and done. Any other value names one of `setKeyboardConfig`'s `layouts`:

```jsx
setKeyboardConfig({
  layouts: {
    hex: [[[{char: 'a'}, {char: 'b'}, {char: 'c'}, {backspace: true}], [{done: true, span: 4}]]],
  },
});

<TextInput keyboardType="numeric" />
<TextInput keyboardType="hex" />
```

Every layout starts on its first layer, and the strip is as tall as the layout's own rows, so it can change
height as the focus moves between inputs. A name that isn't registered shows the default layout, with a warning.

`maxLength` counts characters, not bytes: an accented letter or an emoji is one. It limits what is typed, so a
`value` set from code may be longer; the input then takes no more until it is cut back under the limit.

`returnKeyType` relabels the keyboard's done key while this input has the focus, whatever layout is up.
`default` leaves the key the label or icon its layout gave it, or the return arrow in a multiline input. The key
does the same thing under every label: it calls `onSubmitEditing`, then takes the focus away. On a narrow key the label is drawn smaller, down to 8 px;
a key too narrow for that clips it, as it would its own label.

```jsx
<TextInput maxLength={4} returnKeyType="search" onSubmitEditing={search} />
```

`multiline` wraps the text in the input's width, at words where it can. With no `height` the input grows a line
at a time, up to its `maxHeight`; with one it scrolls to keep the cursor in sight, a finger dragged over it scrolls it,
and a bar on its right edge shows where the lines in sight are. It shows its first lines again once it loses the
focus. A tap puts the cursor on the line under it. The whole text is at most
255 bytes, line breaks included. A `secureTextEntry` input stays on one line.

In a multiline input the keyboard's done key adds a line break and shows a return arrow. A `returnKeyType` other
than `default` relabels it as in any input; `default` keeps the arrow while the key adds a line. `submitBehavior` changes what the key does: `submit` calls `onSubmitEditing` and keeps the
focus, `blurAndSubmit` calls it and takes the focus away, as in a single-line input, and `newline` is the
multiline default. With no key left to put the keyboard away, a tap outside the input does it.

```jsx
<TextInput
  multiline
  style={{maxHeight: 120}}
  value={note}
  onChangeText={setNote}
/>
```

**Flow B:** `keyboardType`, `maxLength`, `returnKeyType` and `submitBehavior` must be constants, and a
`keyboardType` that isn't registered is a build error.

## Switch

| Prop            | Type              | Notes |
| --------------- | ----------------- | ----- |
| `value`         | `boolean`         |       |
| `onValueChange` | `(value) => void` |       |
| `trackColor`    | `{false?, true?}` |       |
| `thumbColor`    | colour            |       |

**Flow B:** a `Switch` with `onValueChange` needs a `value` prop, and `disabled` is not supported.

## ActivityIndicator

| Prop          | Type      | Notes                                  |
| ------------- | --------- | -------------------------------------- |
| `animating`   | `boolean` | Default `true`                         |
| `style.color` | colour    | The spinner's tint, as in React Native |

The spinner animates in the engine.

## Modal

```jsx
<Modal visible={open} backdropColor="#00000099" style={styles.sheet}>
  {content}
</Modal>
```

| Prop            | Type      | Notes                                                                                |
| --------------- | --------- | ------------------------------------------------------------------------------------ |
| `visible`       | `boolean` | Shows and hides the modal (this is the modal's own switch, not the shared `visible`) |
| `backdropColor` | colour    | The scrim painted behind it; also settable in `style`                                |

Give a modal an explicit full-screen style
(`{position: 'absolute', left: 0, top: 0, width: screen.width, height: screen.height, alignItems: 'center', justifyContent: 'center'}`):
the engine lays a modal out as an ordinary flex child, so without one the sheet is flex-sized rather
than centred on screen. The AOT honours the same style. **Flow B:** `visible` is required, and
`animationType` can only be `'none'`.

A modal that sets no `backdropColor` dims the screen with 60% black. `backdropColor="transparent"`, or any
colour whose alpha is 0, draws no backdrop: the screen stays as it is around the modal. There is no
`transparent` prop. React Native's switches between an opaque white fill and none, and
`backdropColor` says the same thing with one prop; Flow A ignores `transparent` and Flow B refuses it.

## Alert

```jsx
Alert.alert('Delete log?', 'This cannot be undone.', [
  {text: 'Cancel', style: 'cancel'},
  {text: 'Delete', style: 'destructive', onPress: clearLog},
]);
```

React Native's `Alert.alert(title, message, buttons, options)`, drawn as a stock dialog on a
[`<Modal>`](#modal): a white sheet centred over a dimmed app, with the buttons in a row along the
bottom. For a dialog you style yourself, use `<Modal>` directly.

| Argument  | Type                       | Notes                                                  |
| --------- | -------------------------- | ------------------------------------------------------ |
| `title`   | `string`                   | Bold first line                                        |
| `message` | `string`                   | Optional                                               |
| `buttons` | `{text, onPress, style}[]` | Defaults to a single `OK`. Any button closes the alert |
| `options` | `{cancelable, onDismiss}`  | `cancelable` lets a tap outside the sheet close it     |

A button's `style` is `'default'`, `'cancel'` or `'destructive'`; `'destructive'` draws its label in
red and `'cancel'` looks like `'default'`. An alert raised while another is showing waits its turn.
The dialog costs scene nodes only while it is up: five, plus two per button.

**Flow B:** the dialog is built at compile time, where the call is, so `buttons` must be written out
there and nothing in it can read the handler's own locals. An alert raised while another is showing
replaces it. See [Handlers](../guides/aot-subset.md#handlers).

## Keyboard

```jsx
const shown = Keyboard.addListener('keyboardDidShow', event => {
  setInset(event.endCoordinates.height);
});
const hidden = Keyboard.addListener('keyboardDidHide', () => setInset(0));
// later: shown.remove(); hidden.remove();

Keyboard.dismiss();
```

React Native's `Keyboard`, over the engine's on-screen keyboard, which shows while a
[`<TextInput>`](#textinput) has the focus.

| Call                                | Notes                                                                                        |
| ----------------------------------- | -------------------------------------------------------------------------------------------- |
| `Keyboard.dismiss()`                | Takes the focus from the focused input, which hides the keyboard and calls its `onBlur`      |
| `Keyboard.addListener(name, fn)`    | `keyboardDidShow`, `keyboardDidHide` and their `Will` twins. Returns `{remove()}`            |
| `Keyboard.removeAllListeners(name)` | Drops every listener for one event                                                           |
| `Keyboard.isVisible()`              | Whether the keyboard is showing                                                              |
| `Keyboard.metrics()`                | `{screenX, screenY, width, height}` of the strip the keyboard covers, or `undefined` if none |

A listener gets `{endCoordinates}`, shaped like `metrics()`: the keyboard's strip when it shows, and the
same strip just below the screen when it hides. Nothing animates, so each `Will` event fires just
before its `Did`. Moving the focus from one input to another keeps the keyboard up and fires nothing, unless
the new input's [`keyboardType`](#textinput) makes the strip a different height: then the show events fire again
with the new strip.
The engine already lifts the scene so the focused input clears the keyboard.

In a build without the keyboard (`ERUI_ONSCREEN_KEYBOARD` off) no event fires and `isVisible()` is
always `false`; `dismiss()` still takes the focus away.

**Flow B:** `Keyboard.dismiss()` only. To follow the keyboard, set state in the input's `onFocus` and
`onBlur`. See [Handlers](../guides/aot-subset.md#handlers).

## Focus

```jsx
import {Pressable, Switch, Dial, focus} from 'embedded-react';

<Pressable ref={save} autoFocus onPress={store} onFocus={() => setHint('Save')}>
  <Text>Save</Text>
</Pressable>
<Switch value={muted} onValueChange={value => setMuted(value)} />
<Dial value={level} adjustable onChange={value => setLevel(value)} />
// later, from a handler: focus(save.current);
```

A device with keys or a rotary encoder instead of a touchscreen moves a focus through the app. The
firmware turns its keys into [`er_focus_move()` and `er_focus_activate()`](./c-engine.md#events-and-input);
the app needs no code for the common case.

**What takes the focus.** A node with a press handler (`Pressable`, `TouchableOpacity`, `Button`, or a
`View` with `onPress`), a `Switch`, an editable `TextInput` and an `adjustable` `Dial`. A `ScrollView`
takes it only with `focusable`. A disabled `Pressable`, a hidden node and anything behind an open
`Modal` are passed over.

**Order.** Next and previous follow the order the nodes are written in, and wrap at the ends. Up, down,
left and right pick the nearest focusable node that way on screen, and stay put when there is none.

**Activate.** Presses the focused node, as a tap would (`onPressIn`, `onPressOut`, `onPress`), and flips a
`Switch`. On a `Dial` or a focusable `ScrollView` it starts editing: the moves then turn the dial by its
`step`, or scroll, and a second activate leaves. A `range` dial edits its start, then its end.

**The ring.** The focused node is outlined, twice as wide while it is edited. The ring shows once a key
moves the focus and hides again at a touch, which also takes the focus from anything but a `TextInput`.
The firmware sets its colour and width with `er_focus_set_ring()`. A focused node scrolls into view.

These props are on `View`, `Pressable`, `TouchableOpacity`, `Button`, `ScrollView`, `Switch`, `TextInput`
and `Dial`:

| Prop        | Type         | Notes                                                                                         |
| ----------- | ------------ | --------------------------------------------------------------------------------------------- |
| `focusable` | `boolean`    | `true` lets any of them take the focus, `false` passes it over. Left out, the rules above say |
| `focusRing` | `boolean`    | `false` draws no ring on this node, for one that shows its focus with its own style           |
| `autoFocus` | `boolean`    | Takes the focus when the node is first shown. The last one built wins                         |
| `onFocus`   | `() => void` | The node took the focus                                                                       |
| `onBlur`    | `() => void` | The focus left it                                                                             |

To style a focused node yourself, set state in `onFocus` and `onBlur` and turn the ring off with
`focusRing={false}`.

[`focus(handle)` and `blur()`](#imperative-updates) move and drop the focus from code.

**Flow B:** `autoFocus` is a constant. `focusable` and `focusRing` can follow state.

## Dial

The engine's native arc widget: dials, gauges, and progress rings as one node, drawn analytically,
animated natively, with built-in drag-to-set.

```jsx
<Dial
  style={{width: 200, height: 200}}
  min={50}
  max={90}
  value={target}
  thickness={14}
  cap="round"
  trackColor="#1f3550"
  indicatorColor="#38bdf8"
  knob="circle"
  knobSize={22}
  adjustable
  onChange={setTarget}
/>
```

Angles are degrees clockwise from 3 o'clock; the default is a 270° sweep starting at 135°.

| Prop                                                                       | Type                                                     | Notes                                                                                                                                                       |
| -------------------------------------------------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `value`                                                                    | `number \| AnimatedValue`                                | The current value in `[min, max]`; animatable on the native driver                                                                                          |
| `min`, `max`                                                               | `number`                                                 |                                                                                                                                                             |
| `startAngle`, `sweepAngle`                                                 | `number`                                                 | Degrees                                                                                                                                                     |
| `step`                                                                     | `number`                                                 | Drag quantisation, default 1                                                                                                                                |
| `thickness`                                                                | `number`                                                 | Track and indicator thickness in px; default a tenth of the smaller side                                                                                    |
| `bandThickness`, `bandColor`                                               |                                                          | An optional wider backing band behind the track                                                                                                             |
| `trackColor`, `indicatorColor`                                             | colour                                                   | `trackColor="transparent"` draws no track                                                                                                                   |
| `indicatorGradient`                                                        | `{type: 'conic' \| 'radial', stops: [{color, offset?}]}` | Replaces `indicatorColor`. Conic sweeps the stops along the angle, radial across the thickness                                                              |
| `cap`                                                                      | `'butt' \| 'round'`                                      |                                                                                                                                                             |
| `segments`, `gapAngle`                                                     | `number`                                                 | Split the arc into N segments separated by `gapAngle` degrees (default 2)                                                                                   |
| `knob`                                                                     | `'none' \| 'circle' \| 'image' \| 'child'`               | `'child'` positions the first child on the value point, for custom or multiple knobs                                                                        |
| `knobSize`, `knobColor`, `knobBorderColor`, `knobBorderWidth`, `knobImage` |                                                          |                                                                                                                                                             |
| `adjustable`                                                               | `boolean`                                                | The knob follows the finger in the engine; `onChange` gets the quantised value. It claims the gesture ahead of any `ScrollView`                             |
| `range`                                                                    | `boolean`                                                | Dual-setpoint mode: the indicator spans `[valueStart, value]` with a knob at each end. A drag latches the nearer end, and the ends clamp against each other |
| `valueStart`                                                               | `number \| AnimatedValue`                                | Range mode: the low end                                                                                                                                     |
| `minSpan`                                                                  | `number`                                                 | Range mode: the minimum separation. Above 0, a drag that would close the gap pushes the other end along                                                     |
| `onChange`                                                                 | `(value, valueStart) => void`                            |                                                                                                                                                             |

A value change repaints only the swept sliver and the knob, not the whole dial. Hit-testing is
ring-only, so the hole and the unswept gap fall through to what is behind.

**Flow B:** `indicatorGradient` must be a static object (2 to 4 stops); `onChange` an inline function
or a `useCallback`; `knobImage` a static asset.

## Svg

`<Svg>` is one engine node, a vector shape tape. The shape elements inside it are descriptive
children flattened into that tape, like text inside `<Text>`: they take no `style`, no events and no
`ref`, and a component that returns them is never mounted (inline the shapes, or call it as a plain
function). Arrays and fragments of shapes are unwrapped, so a mapped list works.

```jsx
import gauge from './gauge.svg';

<Svg source={gauge} width={120} height={120} />          // a baked file

<Svg width={200} height={200}>                           // shapes described in JSX
  <Circle cx={100} cy={100} r={80} fill="none" stroke="#1f3550" strokeWidth={12} />
  <Arc cx={100} cy={100} r={80} startAngle={-135} endAngle={angle}
       fill="none" stroke="#38bdf8" strokeWidth={12} strokeLinecap="round" />
</Svg>
```

| Prop              | Type              | Notes                                                                                                                                                                                                                    |
| ----------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `source`          | imported `.svg`   | Baked at build time to a vector tape, [text](#text), clips, masks, [patterns, images and filters](#in-an-svg-file) included (or a raster, for what it cannot draw). Scaled to the render box; shape children are ignored |
| `width`, `height` | number or `'N%'`  | The render box, react-native-svg style; a `style` width/height wins. A plain numeric string is ignored; **Flow B** refuses it, and takes `'N%'` only without `viewBox`/`source`                                          |
| `viewBox`         | `'minX minY w h'` | Coordinates are baked into the tape against `width`/`height`, so give those as numbers. **Flow B** works `width={screen.width}` out at boot and scales the drawing then                                                  |
| paint props       |                   | Apply to every shape, like a `<G>` around them all; a `<G>` or shape sets its own over them. Ignored with `source`                                                                                                       |

**Paint props**, on `<Svg>`, `<G>` and every shape: `fill` and `stroke` (a colour, or `url(#id)` naming a
[gradient](#gradients)), `fillOpacity`, `strokeOpacity` and `opacity` (0 to 1), `strokeWidth`, `strokeLinecap`
(`butt`/`round`/`square`), `strokeLinejoin` (`miter`/`round`/`bevel`), `strokeMiterlimit`,
`fillRule` (`nonzero`/`evenodd`), `strokeDasharray`/`strokeDashoffset` (see
[Dashed strokes](#dashed-strokes)), and `fillGradient`/`strokeGradient`, a gradient
`{type: 1 linear | 2 radial | 3 conic, stops: [{color, offset}], ax, ay, bx, by, r}` with up to 8
stops. An `opacity` multiplies into the one on the `<G>` or `<Svg>` around it, and fades each shape on
its own, so shapes that overlap in a faded `<G>` show through one another. Colors accept `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`/`rgba()` and the
[named colours](./styles.md#colours).
**An unfilled shape defaults to black**: set `fill="none"` on anything meant to be stroke-only.

| Shape                                            | Props                                                                                                                                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `<Path>`                                         | `d` (M/L/H/V/C/S/Q/T/A/Z, absolute and relative). Parsing `d` costs more than the primitives; prefer them for anything rebuilt per frame                                                               |
| `<Circle>`                                       | `cx`, `cy`, `r`                                                                                                                                                                                        |
| `<Ellipse>`                                      | `cx`, `cy`, `rx`, `ry`                                                                                                                                                                                 |
| `<Rect>`                                         | `x`, `y`, `width`, `height`, `rx`, `ry` (a negative radius is `auto`, as in SVG; each is clamped to half its side)                                                                                     |
| `<Line>`                                         | `x1`, `y1`, `x2`, `y2`                                                                                                                                                                                 |
| `<Polygon>`, `<Polyline>`                        | `points`, as `'x1,y1 x2,y2 …'` or a flat list of numbers. A polygon is closed, a polyline open                                                                                                         |
| `<Arc>`                                          | `cx`, `cy`, `r`, `startAngle`, `endAngle`: degrees clockwise from 12 o'clock. Not a standard SVG element; it emits a native arc op with no bezier conversion, cheap enough to rebuild every drag frame |
| `<G>`                                            | Groups shapes under one paint and an optional `x`/`y`/`translateX`/`translateY`/`scale`, composed with enclosing groups                                                                                |
| `<SvgText>`                                      | Constant text as glyph outlines: `x`, `y`, `fontFamily`, `fontSize`, `fontWeight`, `letterSpacing`, `textAnchor`, `dominantBaseline`, `transform`. See [Text](#text)                                   |
| `<ClipPath>`, `<Mask>`                           | Shapes another shape or `<G>` is shown through. See [Clips and masks](#clips-and-masks)                                                                                                                |
| `<LinearGradient>`, `<RadialGradient>`, `<Stop>` | Gradients a `fill` or `stroke` names. See [Gradients](#gradients)                                                                                                                                      |
| `<Defs>`                                         | Holds gradients, clips and masks; nothing in it is drawn                                                                                                                                               |

Limits: 16 shapes per `<Svg>` and 8 vector nodes at once, by default (`ERUI_MAX_VECTOR_PAINTS`,
`ERUI_MAX_VECTOR_NODES`). Combine many tick marks into one `<Path>` with several subpaths.

**Flow B:** a state-driven `<Svg>` uses absolute pixels (no `viewBox`, no `<G>`) and literal shape
children; a state-driven `<Path d>` is not supported, and `visible` or an event on an `<Svg>` is
rejected (wrap it in a `View` or `Pressable`).

### Dashed strokes

`strokeDasharray` cuts a stroke into dashes that follow the path's length: a number, a list, or a
string of dash and gap lengths (`'6 3'`), in the drawing's units. An odd count repeats, as in SVG,
and `'none'` is solid. Each dash takes `strokeLinecap`, so a dash of `0` under a round cap is a dot.
`strokeDashoffset` is how far into the pattern the stroke starts.

```tsx
const AROUND = 2 * Math.PI * 40;

function Ring() {
  const left = useAnimatedValue(AROUND);
  useEffect(() => {
    Animated.timing(left, {toValue: AROUND * 0.25, duration: 600}).start();
  }, []);
  return (
    <Svg
      width={120}
      height={120}
      viewBox="0 0 100 100"
      fill="none"
      strokeWidth={8}>
      <Circle cx={50} cy={50} r={40} stroke="#d0d4d8" />
      <Circle
        cx={50}
        cy={50}
        r={40}
        stroke="#3060d0"
        strokeLinecap="round"
        strokeDasharray={[AROUND, AROUND]}
        strokeDashoffset={left}
      />
    </Svg>
  );
}
```

`strokeDashoffset` takes an animated value or an interpolation of one. The engine then moves the
dashes itself, with no re-render and no tape upload, which is what a progress ring or a marching
outline needs. A node has one dash offset, so every animated `strokeDashoffset` in an `<Svg>` follows
the same value: give a second value its own `<Svg>`. A circle starts at 3 o'clock and runs clockwise.

Limits: 8 dashes in one pattern (an odd count takes twice its length), and a pattern shorter than a
quarter of a pixel is drawn solid. Dashes that stay put are cached like any stroke; an `<Svg>` with an
animated offset is rebuilt each frame it is drawn.

**Flow B:** the pattern must be constant. The offset may be a constant, a state-driven value, or an
animated one; a second animated value in one `<Svg>`, or a pattern past the limit, fails the build.

In an `.svg` file, `stroke-dasharray` and `stroke-dashoffset` bake the same way. A file falls back to a
raster when a pattern has a percentage in it or more than 8 dashes.

### Gradients

A `<LinearGradient>` or `<RadialGradient>` holds `<Stop>`s and draws nothing where it sits. A shape, `<G>` or
`<Svg>` paints with one through `fill="url(#id)"` or `stroke="url(#id)"`; each shape it reaches is painted
across its own box.

```tsx
<Svg width={120} height={120} viewBox="0 0 100 100">
  <Defs>
    <LinearGradient id="sky" x1={0} y1={0} x2={0} y2="100%">
      <Stop offset={0} stopColor="#f0b020" />
      <Stop offset={1} stopColor="#e04030" />
    </LinearGradient>
  </Defs>
  <Polygon points="50,6 95,92 5,92" fill="url(#sky)" stroke="#202020" />
</Svg>
```

| Element            | Props                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------- |
| `<LinearGradient>` | `id`, `x1`, `y1`, `x2`, `y2` (default across the box, left to right), `gradientUnits` |
| `<RadialGradient>` | `id`, `cx`, `cy`, `r` (default a circle filling the box), `gradientUnits`             |
| `<Stop>`           | `offset` (0 to 1, or `'50%'`), `stopColor`, `stopOpacity`                             |

Coordinates are numbers or percentages. With `gradientUnits="objectBoundingBox"`, the default, they run 0 to
1 across the painted shape's box; with `userSpaceOnUse` they are in the drawing's own units. A radial across
a box that is not square takes the circle of the same area, as the engine draws circles only. A stop placed
before the one ahead of it is moved up to it. A gradient with one stop paints that colour, and one with
none paints nothing. `fillOpacity`, `strokeOpacity` and `opacity` fade a gradient as they fade a colour.
Up to 8 stops; Flow A resamples a longer gradient down to 8, and Flow B fails the build. A board built
without radial gradients (`ERUI_GRADIENT_RADIAL=0`, as the ESP32-S3 example is) draws a radial one as
its middle colour, as it does a `.svg` file's.

**Flow B:** in a state-driven `<Svg>`, gradients must be constant (a `fillGradient` can follow state), and
one across a shape's box needs that shape's geometry constant: use `userSpaceOnUse` for a shape state moves.
A `fill` or `stroke` that names no gradient, a `<Stop>` outside a gradient, or anything else inside one
fails the build, where Flow A paints nothing for the reference and skips the rest.

### Elements and attributes

What an `.svg` file and an inline `<Svg>` each draw. Inline props are the file's attributes in camelCase
(`stroke-width` is `strokeWidth`). A file may also give any paint attribute in a `style` attribute.

| Element or attribute                                                     | In a file                                             | Inline                                                      |
| ------------------------------------------------------------------------ | ----------------------------------------------------- | ----------------------------------------------------------- |
| `svg`: `width`, `height`, `viewBox`                                      | Yes                                                   | Yes                                                         |
| `g`                                                                      | Yes, moved by `transform`                             | Yes, moved by `x`, `y`, `translateX`, `translateY`, `scale` |
| `path`: `d`                                                              | Yes                                                   | Yes                                                         |
| `rect`: `x`, `y`, `width`, `height`, `rx`, `ry`                          | Yes                                                   | Yes                                                         |
| `circle`: `cx`, `cy`, `r`                                                | Yes                                                   | Yes                                                         |
| `ellipse`: `cx`, `cy`, `rx`, `ry`                                        | Yes                                                   | Yes                                                         |
| `line`: `x1`, `y1`, `x2`, `y2`                                           | Yes                                                   | Yes                                                         |
| `polygon`, `polyline`: `points`                                          | Yes                                                   | Yes                                                         |
| `<Arc>`                                                                  | No                                                    | Yes, not a standard element                                 |
| `text`, `tspan`                                                          | Yes, see [Text](#text)                                | As `<SvgText>`, see [Text](#text)                           |
| `defs`                                                                   | Yes                                                   | Yes                                                         |
| `linearGradient`: `x1`, `y1`, `x2`, `y2`, `gradientUnits`                | Yes                                                   | Yes                                                         |
| `radialGradient`: `cx`, `cy`, `r`, `gradientUnits`                       | Yes                                                   | Yes                                                         |
| `gradientTransform` on a gradient                                        | Yes                                                   | No                                                          |
| `stop`: `offset`, `stop-color`, `stop-opacity`                           | Yes                                                   | Yes                                                         |
| `clipPath`, `mask`                                                       | Yes, and `transform` on a `clipPath`                  | Yes, see [Clips and masks](#clips-and-masks)                |
| `use`, `symbol`, `pattern`, `image` (a `data:` URL)                      | Yes, see [In an `.svg` file](#in-an-svg-file)         | No                                                          |
| `filter`                                                                 | As an image, see [In an `.svg` file](#in-an-svg-file) | No                                                          |
| `foreignObject` and other elements                                       | The whole file falls back to a raster                 | No                                                          |
| `fill`, `stroke`: a colour or `url(#id)`                                 | Yes, and `url(#id)` naming a `pattern`                | Yes                                                         |
| `fill-opacity`, `stroke-opacity`, `opacity`                              | Yes                                                   | Yes                                                         |
| `stroke-width`, `stroke-linecap`, `stroke-linejoin`, `stroke-miterlimit` | Yes                                                   | Yes                                                         |
| `fill-rule`, `clip-rule`                                                 | Yes                                                   | Yes                                                         |
| `stroke-dasharray`, `stroke-dashoffset`                                  | Yes                                                   | Yes, and an animated `strokeDashoffset`                     |
| `clip-path`, `mask`: `url(#id)`                                          | Yes                                                   | Yes                                                         |
| `transform` on a shape                                                   | Yes                                                   | No; `<SvgText>` takes one                                   |
| `fillGradient`, `strokeGradient`                                         | No                                                    | Yes, including a conic gradient                             |

### Clips and masks

A `<ClipPath>` or `<Mask>` holds shapes and draws nothing where it sits. A shape or `<G>` names one with
`clipPath="url(#id)"` or `mask="url(#id)"`, and is then drawn only through it. The rasteriser applies
both as it draws, anti-aliased, with no buffer, so they work under a transformed `<Svg>` and with banding.

```tsx
const WHITE_TO_BLACK = {
  type: 1,
  stops: [
    {color: '#ffffff', offset: 0},
    {color: '#000000', offset: 1},
  ],
  ax: 0,
  ay: 0,
  bx: 100,
  by: 0,
};

<Svg width={120} height={120} viewBox="0 0 100 100">
  <ClipPath id="disc">
    <Circle cx={50} cy={50} r={40} />
  </ClipPath>
  <Mask id="fade">
    <Rect x={0} y={0} width={100} height={100} fillGradient={WHITE_TO_BLACK} />
  </Mask>
  <G clipPath="url(#disc)" mask="url(#fade)">
    <Rect x={0} y={0} width={100} height={50} fill="#e04030" />
    <Rect x={0} y={50} width={100} height={50} fill="#3060d0" />
  </G>
</Svg>;
```

| Element      | Props                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `<ClipPath>` | `id`, `clipPathUnits`, `clipRule`. The clipped element shows inside any of its shapes; their colours are not read            |
| `<Mask>`     | `id`, `maskType` (`luminance` or `alpha`), `x`, `y`, `width`, `height`, `maskUnits`, `maskContentUnits`, and the paint props |

A mask's shapes are painted in order, strokes and gradients included, and the masked element shows as
far as the result is light (`luminance`, the default) or opaque (`alpha`). A shape inside a `<ClipPath>`
takes `clipRule` where a drawn one takes `fillRule`. With `clipPathUnits` or `maskContentUnits` set to
`objectBoundingBox`, the shapes are placed across the element's own box, 0 to 1 each way. A `<ClipPath>`
or `<Mask>` may name another on itself, which narrows it, and a clipped shape may sit in a clipped `<G>`.

Limits: 4 clips and masks on one shape, holding 16 shapes between them. A mask's shapes count toward the
`<Svg>`'s shapes, a clip's count as one, and all of them toward its tape. A mask on a `<G>` is applied to each of its shapes, so shapes that overlap
inside a masked group show through one another where the mask is partly light. A shape inside a
`<ClipPath>` or `<Mask>` cannot take a `clipPath` or `mask` of its own.

**Flow B:** `<ClipPath>` and `<Mask>` need a static `<Svg>`: one with a state-driven shape refuses them.
A reference that names nothing fails the build, where Flow A warns once and draws the shape unmasked.

In an `.svg` file, `clip-path` and `mask` bake the same way, with `clip-rule`, `mask-type`, a `transform`
on a `<clipPath>`, and both kinds of units. A file falls back to a raster when it nests more than the
limits above, clips a shape inside a `<clipPath>` or `<mask>`, or uses a shape function such as
`clip-path="circle(40%)"`.

### Text

Text in an `<Svg>` is baked to glyph outlines at build time, so it scales and turns with the drawing
and the device needs no font for it. Each `<SvgText>`, or each stretch of same-coloured text in a
file, is one shape.

```jsx
import Inter from './fonts/Inter.ttf';

<Svg
  width={200}
  height={200}
  viewBox="0 0 100 100"
  style={{transform: [{rotate: heading}]}}>
  <Circle cx={50} cy={50} r={46} fill="none" stroke="#607080" />
  <SvgText
    x={50}
    y={18}
    fontFamily={Inter}
    fontSize={12}
    textAnchor="middle"
    fill="#fff">
    N
  </SvgText>
</Svg>;
```

| `<SvgText>` prop   | Notes                                                                                              |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `x`, `y`           | Where the baseline starts, or its middle or end by `textAnchor`                                    |
| `fontFamily`       | An imported font, or the name of a font file beside the source file or in its `fonts` folder       |
| `fontSize`         | In px; 16 by default                                                                               |
| `fontWeight`       | `'bold'` or 100 to 900. A weight other than normal uses the family's file for it: `Inter-Bold.ttf` |
| `letterSpacing`    | Extra space after each glyph, in px                                                                |
| `textAnchor`       | `'start'`, `'middle'` or `'end'`                                                                   |
| `dominantBaseline` | `'middle'`, `'central'` or `'hanging'` move `y` off the baseline                                   |
| `transform`        | An SVG transform list, such as `rotate(90 50 50)`, baked into the outlines                         |
| paint props        | As on any shape. These may change at run time                                                      |

The text and every prop in the table above must be constants: literals, module-level constants or
an imported font. **Text that changes at run time is not supported**; put a `<Text>` over the
`<Svg>` for it. A font used only by `<SvgText>` is not baked as a bitmap font.

In an `.svg` file, `<text>` and `<tspan>` bake the same way and honour `x`, `y`, `dx`, `dy`,
`font-family`, `font-size`, `font-weight`, `letter-spacing`, `text-anchor`, `dominant-baseline` and
`transform`. A `font-family` names a font file: `font-family="Inter"` is `Inter.ttf` or `Inter.otf`
beside the `.svg`, in a `fonts` folder next to it, or imported by the file that imports the `.svg`.
The build fails, naming the family, when it finds no file or the font lacks a character. Kerning
is applied; ligatures are not. A file with `<textPath>`, per-glyph positions, `rotate` or
`textLength` falls back to a raster. The raster is drawn with the same font files, never the build machine's fonts.

Outlines are large: a glyph takes roughly 40 to 250 of the 1024 tape values an `<Svg>` holds by default
(`ERUI_MAX_VECTOR_TAPE`), so a dial's cardinal letters fit and a sentence does not. In Flow B a drawing over the
limit fails the build; set `ER_AOT_MAX_VECTOR_TAPE` to match a board that changes it.

### In an `.svg` file

A file's `<use>` and `<symbol>`, `<pattern>` fills and embedded `<image>`s are drawn as vectors too, and an
element with a `filter` is drawn as an image among them.

- **`<use>`** draws what it references in its place, moved by its `x` and `y`, with its own paint passed
  down. A `<symbol>` takes the use's `width` and `height` as its viewport, fits its `viewBox` into it by
  `preserveAspectRatio`, and is cut to it unless its `overflow` is `visible`. A `<use>` that contains
  itself falls back to a raster.
- **A `<pattern>` fill** is baked as one tile, which the device repeats across the shape it fills, under a
  clip of that shape, and the shape's stroke is drawn over them. `patternUnits`, `patternContentUnits`,
  `patternTransform`, `viewBox` and `href` to another pattern are honoured, and `fill-opacity` fades the
  tiles. A pattern costs about one tile of tape however many tiles it covers. A tile whose shapes reach past
  it has each copy cut to it, which counts as one more clip on the shape; with `overflow="visible"` the copies
  are drawn uncut, one tile after another, so where they overlap each is drawn whole over the last. A file falls back to a raster for a
  pattern on a stroke, a gradient or a pattern inside a pattern, or when its patterns repeat more than 16,384
  shapes in all (each tile's shapes times its tiles).
- **An `<image>`** embedded as a `data:` URL (PNG, JPEG or GIF) is registered as an image asset and drawn
  in place, in order with the shapes around it, under any clip on it, fitted by `preserveAspectRatio`.
  It is sampled with a bilinear filter. An image in a `<clipPath>` is ignored, as in a browser; one in a
  `<mask>`, or an embedded SVG, falls back to a raster.
- **A `filter`** is drawn at build time to an image at the file's own size, cut to what it draws, and placed
  where the element is, so the rest of the file stays a vector. When the filter ends by drawing the element
  unchanged over what it made, as a glow, `feDropShadow` or a design tool's drop shadow does, the image holds
  only what lies under the element, and the element is drawn over it as a vector. Any other filter, such as a
  blur, puts the whole element in the image. A filter on the `<svg>` itself, or on a shape in a `<mask>` or
  `<pattern>`, falls back to a raster; in a `<clipPath>` it is ignored, as in a browser.

  The device draws no filter itself. A blur reads the rows around each row, which the rasteriser does not
  keep, so it would need a buffer the size of the element and the blur's work on every frame. An image costs
  flash only: 4 bytes a pixel, so a wide shadow costs more than its shape. Drawn larger than the file's size,
  the image is scaled up and softens while the vector parts stay sharp.

A file that references anything outside itself, such as `<image href="photo.png">` or
`<use href="icons.svg#star">`, fails the build with the reference.

## Intentionally absent React Native APIs

A microcontroller has no operating system: no app switcher, no system chrome, no browser, no
settings service, no other app to hand anything to. The React Native modules that wrap those services
have nothing to wrap here, so Embedded React does not ship them. **Their absence is a decision, not
missing work**, and it will not change. Reaching for one fails at build time (`No matching export …
for import "StatusBar"` in Flow A, `AOT: unknown element <StatusBar>` in Flow B) rather than silently
doing nothing on the device.

| React Native API                                                       | Why it does not apply on an MCU                                                        | Instead                                                                                                |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `StatusBar`                                                            | There is no OS status bar; your app owns every pixel from boot                         | Draw your own header `<View>`                                                                          |
| `SafeAreaView`, safe-area insets                                       | No notch, no home indicator, no system overlay: the whole framebuffer is the safe area | `<View style={{flex: 1}}>`, plus `padding` for a physical bezel                                        |
| `AppState`                                                             | Nothing to background _to_; the app is the firmware and runs from boot to power-off    | Sleep, wake and dim are firmware decisions in your host loop                                           |
| `Appearance`, `useColorScheme`                                         | No OS light/dark setting to read                                                       | Own the theme in app state and pass it down                                                            |
| `Linking`                                                              | No URL handler, no browser, no second app to deep-link into                            |                                                                                                        |
| `AccessibilityInfo`, `accessibility*` props                            | No assistive-technology service on the device                                          |                                                                                                        |
| `Vibration`, `Share`, `Clipboard`, `PermissionsAndroid`, `BackHandler` | Phone and OS services with no embedded counterpart                                     | Drive the hardware (a haptic motor, buttons) from firmware                                             |
| `NativeModules`, Turbo Modules                                         | No OS module registry; the firmware already _is_ the native side                       | [Native modules](../guides/native-modules.md), declared with [`nativeModule`](./hooks.md#nativemodule) |
| `fetch`, `XMLHttpRequest`, `WebSocket`                                 | QuickJS ships no networking, and there is no socket stack underneath it                | Do the I/O in firmware (Wi-Fi, BLE) and feed values into the UI                                        |

Two related notes:

- **`Platform.OS` is `'embedded'`.** There is no `'ios'` or `'android'` branch to take; write
  `Platform.select({embedded: …, default: …})`.
- **Absent-but-planned is a different list.** Gaps that will close (backends, AOT subset limits)
  are in the [roadmap](/roadmap); the permanent scope calls live in its non-goals section.

## PanResponder

Recognizes drags, swipes, and flings through the engine's responder system. Create it once per
component and keep it in a ref; re-creating it per render loses the drag.

```jsx
const pan = useRef(
  PanResponder.create({
    onMoveShouldSetPanResponder: (e, g) => Math.abs(g.dx) > 8,
    onPanResponderMove: (e, g) => setOffset(g.dx),
    onPanResponderRelease: (e, g) => settle(g.vx),
  }),
).current;

<View {...pan.panHandlers} style={styles.track} />;
```

The config is React Native's: the four should-set predicates, `onPanResponderGrant`/`Move`/
`Release`/`Terminate`/`Reject`, `onPanResponderTerminationRequest`, and `onPanResponderStart`/`End`
for extra fingers. Only the Android-specific `onShouldBlockNativeResponder` is absent. Every
callback gets `(event, gestureState)`, where `gestureState` is one mutable object reused for the
responder's lifetime with `stateID`, `moveX`/`moveY`, `x0`/`y0`, `dx`/`dy`, `vx`/`vy` and
`numberActiveTouches`; read what you need during the callback rather than keeping it.

**Flow B:** compiles the same config onto the engine's C negotiation, so the gesture needs no
JavaScript on the device. `onPanResponderStart`/`End` are the exception (Flow A only, rejected by
name).

## Imperative updates

For continuous gestures where a React render per pointer move is too slow: take the node handle from
a `ref`, push updates directly, and commit the result back to React state when the gesture ends.

```jsx
const needle = useRef(null);
// on each move:
updateVector(
  needle.current,
  [
    {
      line: [cx, cy, cx + r * Math.sin(a), cy - r * Math.cos(a)],
      stroke: '#38bdf8',
      strokeWidth: 3,
    },
  ],
  [cx - r, cy - r, 2 * r, 2 * r],
);
```

- **`updateVector(handle, shapes, dirtyRect?)`** sets an `<Svg>` node's geometry from primitive
  descriptors, skipping React and the `d` parser. Each shape has exactly one geometry key (`arc`,
  `circle`, `line`, `rect`, `path`) plus paint in the short spellings (`fill`, `stroke`, `strokeWidth`,
  `cap`, `join`, `miter`, `fillRule`, `dash`, `dashOffset`, `fillGradient`, `strokeGradient`). The optional `dirtyRect`
  `[x, y, w, h]`, in node-local pixels, limits the repaint to that region.
- **`updateText(handle, text)`** sets a `<Text>` node's content without touching its style. A later
  React render reverts it cleanly.
- **`scrollTo(handle, {x, y, animated}?)`** scrolls a `<ScrollView>` and returns `{x, y, maxX, maxY}`: where it
  landed after clamping, and the largest offset on each axis. An axis left out stays where it is, so
  `scrollTo(handle)` only reads. It fires `onScroll` when the offset changes. With `animated: true` the content
  eases there with the paging settle, the call returns where it started, and `onMomentumScrollEnd` fires when
  it arrives.
  **Flow B:** pass the ref's `.current` and an object literal, with `animated` a literal `true` or `false`, and
  keep the position in a `const` before reading it.
- **`focus(handle)`** gives a node the [focus](#focus), calling the `onBlur` of the node that had it and the
  node's own `onFocus`. A `TextInput` brings up the keyboard. **`blur()`** takes the focus from whichever node
  has it.
  **Flow B:** pass the ref's `.current`. The ref can't be on a node in a conditional or a list row.
- **`setKeyboardConfig(config?)`** replaces the on-screen keyboard's layout and colours
  (`panelColor`, `keyColor`, `keyActiveColor`, `keyPressedColor`, `labelColor`, `fontSize`, `rowHeight`, `keyGap`,
  `keyRadius`, `gridColumns`, and `layers` as rows of keys with `char`, `label`, `layer`, `backspace`,
  `done`, `cursorLeft`, `cursorRight`, `span`, `highlight`, `oneShot`, `color`, `labelColor`, `icon`). A `cursorLeft` or
  `cursorRight` key moves the input's cursor one character. A `layer` key marked `oneShot` switches for one
  character, then returns to the layer it was pressed on, as the built-in shift does:
  `{label: 'shift', layer: 1, oneShot: true}`. A key's `color` and `labelColor` replace `keyColor` and
  `labelColor` for that key, and its `icon` (`backspace`, `enter`, `shift` or `hide`) is drawn in place of its
  label, in the label colour: `{backspace: true, icon: 'backspace', color: '#46536a'}`. `fontFamily` names the label
  font, as a `<Text>`'s does. A held character, backspace or cursor key repeats after `keyRepeatDelay` ms (default 500),
  then every `keyRepeatInterval` ms (default 80). The keyboard slides in and out over `slideDuration` ms (default 200),
  and 0 shows and hides it in one frame. `layouts` is an object of more layouts by name, each written as
  `layers` is, for a [`<TextInput keyboardType>`](#textinput) to pick; they share the colours and sizes, and one
  named `numeric` replaces the built-in number pad. Call it before the first render, so every input finds its
  layout. Pass nothing to restore the built-in QWERTY. A no-op in builds without the keyboard.

Measured on the ESP32-S3, an imperative `updateVector` cut the JavaScript cost of a dial drag by
about 98% compared with a render per move. See [Performance](../guides/performance.md).
