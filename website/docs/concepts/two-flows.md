---
title: 'Two flows: ahead of time and runtime'
sidebar_label: 'Two flows'
description: 'Flow B compiles your JSX to a package ahead of time, and is the flow for microcontrollers. Flow A runs full React on QuickJS, for Linux-class devices. Same engine, same app.'
---

The same JSX reaches the device through one of two flows. Both drive the **same C engine** and
the same `<View>`/`<Text>`/flexbox model. The difference is _when_ the dynamism in your app
is resolved: on your computer before it is flashed, or on the device as it runs.

- **Flow B, ahead of time, is the flow for every microcontroller.** The app is compiled to a
  package, and a small fixed runtime checks it and runs it. There is no JavaScript engine and no heap.
- **Flow A, at runtime, is full React for Linux-class devices.** A React reconciler runs on a
  JavaScript engine on the device. It is meant for a board such as a Raspberry Pi, with RAM to spare
  for a JavaScript heap.

[Choosing](#choosing) has the details.

```jsx title="App.jsx"
export default function App() {
  const [count, setCount] = useState(0);
  return (
    <Pressable onPress={() => setCount(c => c + 1)}>
      <Text>count is {count}</Text>
    </Pressable>
  );
}
```

In Flow B, the compiler turns that `useState` into a slot in a package, the handler into bytecode,
and the JSX into a tree the runtime builds through the engine. In Flow A, the `useState` is React's,
running on a JavaScript engine on the chip. Either way the button counts.

## Flow B: JSX compiled to a package

The thing React Native cannot do. An ahead-of-time compiler consumes your JSX and **emits a package**
that a small fixed runtime checks and runs against the engine. There is no JavaScript engine on the device, no garbage collector,
no reconciler. The component tree, the `useState` state machine, event handlers, and animations are
all resolved at compile time.

```text
JSX  →  AOT compiler (packages/embedded-react/aot)  →  app.erpkg
                                                                   ↓
                                                    a flash slot, or the firmware image
                                                                   ↓
                                                    the Flow B runtime (runtime/) calls er_scene.h   (engine/)
```

`npx embedded-react build --aot` writes a package, and `npx embedded-react flash` writes it
to a flash slot, where the firmware's Flow B runtime verifies and runs it, so changing the UI needs no firmware
rebuild. Layout, rendering, touch, scrolling, and animation are engine features, not JavaScript ones,
so they are the same here as in Flow A.

**What you get**

- **Fits chips with only internal RAM.** The watch face demo runs
  on an RP2040 with 264 KB of SRAM; the thermostat runs on a classic ESP32 with no PSRAM.
- **No heap and no garbage collector.** The firmware reserves one arena when it is built, and a
  package states how much of it, and of each engine pool, it needs.
- **Less work per frame.** A state change re-sets only the nodes that read it. There is no render
  and diff in an interpreter, which is the slowest part of a Flow A frame.
- **UI updates without reflashing the firmware.** The firmware and the app are separate artifacts,
  and a board keeps two package slots, so the last good package stays as a fallback.
- **Debugging in the app's own terms**, through a probe or in the simulator: breakpoints in your
  source, state by name. See [Debugging on a board](../guides/debugging.md).
- A smaller, simpler firmware: the engine and the Flow B runtime, and the UI is data in a flash slot.

### What Flow B is designed for

Four properties make a Flow B app's behaviour something you can state ahead of time:

- **No heap.** Nothing is allocated while the app runs, so it can't run out of memory an hour in or
  fragment over a week.
- **A package is checked whole before it runs.** The runtime verifies every table and every function
  at load. A package that fails is refused with the reason, and a board with package slots runs
  the last good one.
- **An instruction budget.** Each event may run a fixed number of instructions, and the runtime works
  out every handler's worst case at load. One that runs past the budget is stopped with the reason,
  so it can't hang the screen.
- **A defined outcome for every fault.** Everything an app can do wrong ends at the error screen with
  the reason, at a reported skip, or at nothing. Arithmetic always has an answer: overflow saturates,
  and division by zero is defined.

Embedded React is not certified to any safety standard, and these properties don't make a product
safe by themselves. They are what Flow B is designed around, for you to weigh against your own
requirements. [Flow B packages](../internals/flow-b-packages.md#fault-policy) lists every check and
every fault.

**What it costs**

- **A subset of the API.** The compiler handles what it can resolve statically: components, props,
  `useState` and `setState` (including the updater form), `useEffect`, refs, `useCallback`/`useMemo`,
  conditionals, `.map` lists, dynamic styles, the `Animated` API, `PanResponder`, `<Svg>` and
  `<Dial>`. It rejects what it cannot compile, and says so at build time with the file and line.
  [The AOT subset](../guides/aot-subset.md) lists the rules.
- **Layouts are picked at boot, not rearranged while running.** A package holds a layout for each of
  the app's breakpoints, and the panel's resolution picks one. See
  [the AOT subset](../guides/aot-subset.md#assets-and-screen-size).
- **Hot reload starts the app over.** [On the device](../guides/hot-reload.md#on-the-device-with-flow-b)
  and in the simulator a save runs the new package from the start, since state doesn't carry across
  a reload yet.

## Flow A: full React at runtime

For Linux-class devices, with RAM to spare. The React Native architecture, faithfully: a real JavaScript runtime ([QuickJS](https://bellard.org/quickjs/))
hosts a React reconciler that drives the engine as the app runs.

```text
JSX  →  esbuild bundle  →  QuickJS bytecode  →  app.erpkg  →  flashed to the device
                                                                   ↓
                                    React reconciler, on QuickJS   (packages/embedded-react)
                                                                   ↓
                                    NativeUI bridge → er_scene.h   (bridges/quickjs/*.c)
                                                                   ↓
                                    layout + render                (engine/)
                                                                   ↓
                                    backend fill / copy / blend    (backends/<display>/)
                                                                   ↓
                                    framebuffer  →  display
```

`npx embedded-react build` bundles your app, compiles it to QuickJS bytecode, and packs it with the
baked images and fonts into one container, `dist/app.erpkg`. The firmware brings up the display and
the JavaScript runtime, then loads the container: from a flash partition, an SD card, over the
air, or however you choose to get it there. The container carries a checksum and the QuickJS
version it was built for, so a mismatched build shows an error panel rather than running garbage.

**What you get**

- Everything JavaScript can express. State, effects, timers, promises, dynamic component trees.
- **UI updates without reflashing.** The firmware and the app are separate artifacts. To ship a new
  UI, write a new `app.erpkg`; the firmware stays as it is.
- **Hot reload on the device.** A firmware built with `-DER_BOARD_HOTRELOAD=1` accepts a fresh container
  over USB on every save, with state preserved. See [Hot reload](../guides/hot-reload.md).

**What it costs**

- **RAM for the JavaScript heap.** React, the reconciler and your app live in QuickJS's heap. On a
  microcontroller that means external RAM: PSRAM on an ESP32-S3, SDRAM on an STM32H7. The heap can go there while
  the engine's own buffers stay in internal RAM.
- **Time per frame.** A state change runs React's render and diff in JavaScript, then crosses the
  bridge into C. The bridge batches a whole frame into one engine commit, and animations run
  natively once started, but the JavaScript half is still the slowest part of a Flow A frame. Flow A
  is the flow with more of React, not the faster one.
- **A heap and a garbage collector**, so memory use and timing depend on what the app has done.
- **Flash.** The bytecode for React and the library is about 140 KB; a small app adds a few KB on
  top, plus its assets.

The runtime is deliberately small. It creates its JavaScript context with only what React needs:
base objects, `RegExp`, `JSON`, `Map`/`Set`, `Promise`, and `Date.now()`/`performance.now()` on
the engine's clock, with a `Date` that only reads the parts of a time. There is no full `Date`, no `Proxy`, no
typed arrays unless the firmware
opts in. The same profile runs on the device, the desktop, and the simulator, so nothing works in
one place and not another.

## Choosing

**On a microcontroller, use Flow B.** It fits in internal RAM, it does less work per frame, and
its behaviour is [bounded ahead of time](#what-flow-b-is-designed-for). That holds on a chip with
external RAM too, such as an ESP32-S3, an ESP32-P4 or an STM32H7 with SDRAM: Flow B uses that RAM
for the framebuffer, the engine's larger pools and, on the ESP32-S3, the runtime's arena.

**On a Linux-class device such as a Raspberry Pi, Flow A is the one to use.** There is RAM for a
JavaScript heap, and full React is worth having: a component tree shaped by data that arrives at
runtime, or an npm library that expects a JavaScript engine. A Raspberry Pi example is planned, and
until it lands the [desktop host](../guides/boards/linux.md) is the Flow A reference.

Flow A also runs on a microcontroller with external RAM, and the repository keeps an ESP32-S3 project
for it. It is not the recommended flow there.

|                        | Flow B                                                                 | Flow A                                               |
| ---------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------- |
| For                    | Every microcontroller, and products that must not fail in unknown ways | Full React on Linux-class devices                    |
| RAM                    | Internal RAM is enough                                                 | Megabytes for the JS heap                            |
| Heap                   | None                                                                   | The JavaScript heap, with a garbage collector        |
| Flash for the app      | Your app as a package, plus its assets                                 | ~140 KB of runtime bytecode + your app + assets      |
| Update the UI by       | Writing a new package; no firmware rebuild                             | Replacing `app.erpkg`; no firmware rebuild           |
| API                    | [The AOT subset](../guides/aot-subset.md)                              | Everything                                           |
| Development loop       | Simulator, then hot reload on the device                               | Simulator, then hot reload on the device             |
| Hot reload keeps state | Not yet                                                                | Yes                                                  |
| Errors                 | Most are compile errors; the rest have a defined outcome               | The error screen                                     |
| Runs on                | ESP32-S3, ESP32-P4, ESP32 "CYD" (no PSRAM), RP2040, STM32H7, desktop   | Desktop and Linux, ESP32-S3 (PSRAM), STM32H7 (SDRAM) |

Two things make the choice cheaper than it looks:

- **It is a build flag, not a rewrite.** The demos in the repository build both ways from one
  source. A Flow B app runs unchanged under Flow A, and an app written for Flow A compiles for
  Flow B if it keeps to the subset.
- **Each flow has a simulator.** `npx embedded-react dev --aot` runs your app as a package in the
  runtime a board runs, and tells you on each save about anything outside the subset.
  `npx embedded-react dev` runs Flow A, which accepts everything.

## Why one engine

Both flows end at the same place: `er_scene.h`, the engine's C API for creating nodes, setting
props, and committing a frame. The engine has no opinion about who calls it. That neutrality is what
makes Flow B possible at all, and it keeps the two flows honest with each other: a layout or
rendering fix lands once and both flows get it. [Engine and backends](./engine-and-backends.md)
explains the layers underneath.
