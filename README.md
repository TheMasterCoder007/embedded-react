<h1 align="center">
  <img src="assets/icons/embedded-react-readme-header-v3.png" alt="Embedded React" width="100%">
</h1>

**React Native for embedded MCUs.**
Write a React app, compile it, flash it onto a microcontroller. The UI runs _on the device_, with no browser, no phone, and no OS required.

```jsx
// App.jsx — the same component you'd write for iOS or Android…
import {useState, useEffect} from 'react';
import {Text, Animated, Pressable, useAnimatedValue} from 'embedded-react';

export function App() {
  const opacity = useAnimatedValue(0);
  const [taps, setTaps] = useState(0);

  useEffect(() => {
    Animated.timing(opacity, {
      toValue: 1,
      duration: 400,
      useNativeDriver: true,
    }).start();
  }, []);

  return (
    <Animated.View
      style={{opacity, flex: 1, padding: 20, backgroundColor: '#1a1a2e'}}>
      <Text style={{color: '#fff', fontSize: 24}}>Hello from an ESP32.</Text>
      <Pressable onPress={() => setTaps(taps + 1)}>
        <Text style={{color: '#e94560', marginTop: 12}}>
          Tapped {taps} times
        </Text>
      </Pressable>
    </Animated.View>
  );
}
```

…runs natively on a microcontroller driving a raw SPI or RGB display.

**Documentation: [embedded-react.dev](https://embedded-react.dev)** — this README is the short version.

---

## What this is

Most projects that pair "React" with an "ESP32" run React in a web browser on your phone, talking to
the microcontroller over REST or BLE. Embedded React is the opposite. It takes React Native's
approach one level deeper: the host primitives are a **pure C99 engine drawing straight into a
framebuffer or SPI display**, with no operating system underneath. You write the same JSX, the same
`Animated` API, and the same flexbox styles you would use on iOS or Android, and the app runs on an
ESP32, STM32, or RP2040 instead of a phone.

The same app reaches the device through one of two flows, both driving the same engine. **Flow B is the
flow for every microcontroller**: no JavaScript engine and no heap, a package checked whole
before it runs, and a defined outcome for every fault. **Flow A is full React for Linux-class devices**
such as a Raspberry Pi.

|                  | Flow B — ahead of time                                                      | Flow A — runtime                                                                  |
| ---------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| How it runs      | JSX compiled to a package, which a fixed runtime checks and runs from flash | A real React reconciler on [QuickJS](https://bellard.org/quickjs/), on the device |
| Needs            | Internal RAM is enough; no JS engine or heap on a device                    | Megabytes of RAM for the JS heap                                                  |
| Update the UI by | Replacing `app.erpkg`, no firmware rebuild                                  | Replacing `app.erpkg`, no firmware rebuild                                        |
| Trade-off        | A [subset of the API](https://embedded-react.dev/guides/aot-subset)         | RAM, a garbage collector, and more time per frame                                 |

Choosing is a build flag, not a rewrite. [The two flows](https://embedded-react.dev/concepts/two-flows) goes deeper.
Embedded React is not certified to any safety standard: Flow B's properties are what it is designed around, for
you to weigh against your own requirements.

## Quick start

```
npm create embedded-react@latest my-app          # add -- --ts for TypeScript
cd my-app && npm install && npm run dev          # the browser simulator, with hot reload
npm run dev:aot                                  # or, in place of dev: the app as a Flow B package, as a board runs it
```

Or try it with nothing installed in the [playground](https://embedded-react.dev/playground).
[Getting started](https://embedded-react.dev/getting-started) takes it from there to a board.

## Status

Beta. The engine, both flows, the hardware backends, and the simulators are built and verified; from
here the work is fixes and features, tracked in [`ROADMAP.md`](ROADMAP.md).

| Board                                                     | Flow    | Status                                      | Guide                                                             |
| --------------------------------------------------------- | ------- | ------------------------------------------- | ----------------------------------------------------------------- |
| Waveshare ESP32-S3-Touch-LCD-7 (800×480 RGB)              | B or A  | Verified on hardware                        | [ESP32-S3](https://embedded-react.dev/guides/boards/esp32-s3)     |
| Waveshare ESP32-P4-WIFI6-Touch-LCD-7B (1024×600 MIPI-DSI) | B       | Verified on hardware                        | [ESP32-P4](https://embedded-react.dev/guides/boards/esp32-p4)     |
| ESP32-2432S028R "Cheap Yellow Display" (no PSRAM, SPI)    | B       | Verified on hardware                        | [ESP32 CYD](https://embedded-react.dev/guides/boards/esp32-cyd)   |
| Waveshare RP2040-Touch-LCD-1.69 (240×280 SPI)             | B       | Verified on hardware                        | [RP2040](https://embedded-react.dev/guides/boards/rp2040)         |
| Linux / macOS / Windows desktop (SDL)                     | B and A | Working                                     | [Linux](https://embedded-react.dev/guides/boards/linux)           |
| Browser (WebAssembly simulator)                           | B and A | Working                                     | [Simulator](https://embedded-react.dev/getting-started/simulator) |
| STM32H7 (Chrom-ART backend)                               | B       | Running on hardware; public example planned | [STM32H7](https://embedded-react.dev/guides/boards/stm32h7)       |

## Documentation

- [Introduction](https://embedded-react.dev/intro) — what it is and isn't
- [Getting started](https://embedded-react.dev/getting-started) — install, the simulator, a Flow B app on your first board
- [Concepts](https://embedded-react.dev/concepts) — the two flows, the engine and backends, the rendering pipeline, layout, assets
- [Guides](https://embedded-react.dev/guides) — per-board setup, hot reload, the AOT subset, performance, memory, the demo apps
- [API reference](https://embedded-react.dev/api) — components, hooks, styles, `Animated`, the NativeUI bridge, the C engine
- [Internals](https://embedded-react.dev/internals) — architecture, engine internals, writing a backend, testing, releasing, contributing
- [Stability policy](https://embedded-react.dev/stability) — what 1.0 freezes, and what a major, minor, and patch release may change

## Install

Everything ships at one lockstep version (the same `vX.Y.Z` on every channel).

**npm** — the component API, the Flow B compiler, the reconciler (Flow A), and the simulator CLI:

```
npm install embedded-react react@18.3.1     # embedded-react pins React to 18.3.1
```

**CMake / FetchContent** — the C engine as a source (you add a backend and your app):

```cmake
set(ERUI_PROFILE MCU_PSRAM) # the engine's pool sizes: MCU, MCU_PSRAM or DESKTOP
include(FetchContent)
FetchContent_Declare(embedded-react
  GIT_REPOSITORY https://github.com/TheMasterCoder007/embedded-react.git
  GIT_TAG        v0.31.0
  SOURCE_SUBDIR  engine)
FetchContent_MakeAvailable(embedded-react)
target_link_libraries(my_firmware PRIVATE embedded-react)
```

For Flow B, add the runtime from the same checkout:

```cmake
add_subdirectory(${embedded-react_SOURCE_DIR}/runtime ${embedded-react_BINARY_DIR}/runtime)
target_link_libraries(my_firmware PRIVATE erb-runtime)
```

**ESP-IDF** — the [board examples](examples/esp32) use `FetchContent`, which also brings in the Flow B runtime, the
display backend, and, for Flow A, QuickJS. The runtime is also on the component registry, and brings the engine with it:

```
idf.py add-dependency "TheMasterCoder007/embedded-react-runtime^0.31.0"
```

The engine on its own is `TheMasterCoder007/embedded-react`:

```
idf.py add-dependency "TheMasterCoder007/embedded-react^0.31.0"
```

**PlatformIO** — the engine and the Flow B runtime, as one library. It doesn't include the QuickJS bridge yet:

```ini
lib_deps = https://github.com/TheMasterCoder007/embedded-react.git#v0.31.0
```

[Installation](https://embedded-react.dev/getting-started/installation) has the details for each.

## Repository layout

```
engine/                   Pure C99 runtime: scene graph, layout, rendering, text, animation.
backends/                 Hardware adapters, one folder per rendering API or peripheral.
runtime/                  The container reader, asset-pack loader and hot-reload frame parser.
bridges/quickjs/          Flow A: the NativeUI C bridge and er_runtime host core over QuickJS.
packages/embedded-react/  The npm package `embedded-react`: components, reconciler, bundler,
                          asset bakers, the dev/export/build CLI, and the Flow B compiler (aot/).
create-embedded-react/    The `npm create embedded-react` scaffolder and its templates.
demos/                    The thermostat and watch-face demo apps; each builds through both flows.
examples/                 Board firmware projects: one engine + one backend + one flow per board.
tools/                    The SDL simulator, the WebAssembly simulator build, the release scripts.
website/                  The documentation site.
```

Each folder's README says how to build what is in it and points at the relevant docs page.
[Architecture](https://embedded-react.dev/internals/architecture) explains how the layers fit.

## Contributing and releasing

Contributions are welcome on any layer. The rules are in
[Contributing](https://embedded-react.dev/internals/contributing) (summarized in
[`CONTRIBUTING.md`](CONTRIBUTING.md)), the release process in
[Releasing](https://embedded-react.dev/internals/releasing), what counts as a breaking change in the
[Stability policy](https://embedded-react.dev/stability), and what is planned or known-broken in
[`ROADMAP.md`](ROADMAP.md).

## License

Licensed under the [Apache License 2.0](LICENSE). Created and authored by **Cory Lamming** — see [`NOTICE`](NOTICE).
