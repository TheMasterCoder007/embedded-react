<h1 align="center">
  <img src="https://raw.githubusercontent.com/TheMasterCoder007/embedded-react/master/assets/icons/embedded-react-readme-header-v3.png" alt="Embedded React" width="100%">
</h1>

**React Native for embedded MCUs**: write JSX, run it on a microcontroller. This package is the
JavaScript layer: the React Native-style component API you import, the ahead-of-time compiler that
turns your JSX into a package for a microcontroller (Flow B), the
[`react-reconciler`](https://www.npmjs.com/package/react-reconciler) host config that drives the C
engine at runtime on Linux-class devices (Flow A), and the `embedded-react` CLI with the simulators.

**Documentation: [embedded-react.dev](https://embedded-react.dev)**

## Start here

```bash
npm create embedded-react@latest my-app          # add -- --ts for TypeScript
cd my-app && npm install && npm run dev          # the simulator, with hot reload, at http://localhost:3333
```

Or add it to an existing project:

```bash
npm install embedded-react react@18.3.1
```

```jsx
import {useState} from 'react';
import {View, Text, Pressable, StyleSheet, AppRegistry} from 'embedded-react';

function App() { /* ... */ }
AppRegistry.registerComponent('demo', () => App);
```

The package is the React Native analog: hooks come from `react`, everything else from here.

| Command | What it does |
|---|---|
| `npx embedded-react dev` | Runs your app in the browser simulator with hot reload; the engine `.wasm` ships prebuilt, so there is no native toolchain |
| `npx embedded-react dev --aot` | Runs your app as a Flow B package in the Flow B simulator, reloaded on every save, where an editor can debug it with no board |
| `npx embedded-react dev --device` | The same, streamed to a connected board over USB (a firmware built with hot reload). `--aot` sends Flow B packages |
| `npx embedded-react build` | The Flow A device artifact, `dist/app.erpkg` (bytecode + baked assets + CRC) |
| `npx embedded-react build --aot` | A Flow B package, `dist/app.erpkg`, for the Flow B runtime to load. State, handlers, timers, effects, lists, animations, PanResponder, `<Svg>` and the keyboard config. It holds every layout the app's breakpoints call for, and `--screen 240x320,320x240` keeps only the ones those sizes pick |
| `npx embedded-react build --aot --release` | A Flow B package for release, without its debug table. Every `--aot` build writes `dist/app.erdbg` beside the package, for host tools |
| `npx embedded-react build --aot --bake` | A Flow B package as a C array, `dist/app.erpkg.c`, to link into firmware with no spare partition |
| `npx embedded-react build --aot --limits <file>` | The same build, failed when the app needs more than the limits a firmware build wrote to the file |
| `npx embedded-react flash --board NAME` | Writes `dist/app.erpkg` to the board's staging slot, through `esptool` or `picotool`. The last good package stays until the new one passes verification. `--changed` writes nothing when the last flash wrote this package |
| `npx embedded-react pack --board NAME` | Writes a slot's image to a file, as a UF2 on the RP2040, for a factory line or a board that isn't attached |
| `npx embedded-react flash --chip CHIP` | The same for a board with no example. `pack` takes `--chip` too, and `--board` takes a name from the project's `boards.config.js`: see [Your own board](https://embedded-react.dev/guides/boards/your-own-board) |
| `npx embedded-react where FUNCTION OFFSET` | Prints the source line of a Flow B fault, from the function and offset the error screen shows |
| `npx embedded-react decode-fault RECORD --elf FIRMWARE.elf` | Traces a hard fault from the record the board logs after the reset: the C call chain from the firmware's ELF, and the app's source line. Give `--elf` once for each image of a firmware built as several |
| `npx embedded-react native-header PACKAGE --out DIR` | Writes a C header for each native module a device package or `.ts` file declares, for the firmware to build against |
| `npx embedded-react export` | A self-contained static copy of the simulator with your app, for any static host |

## Where to read more

- [Getting started](https://embedded-react.dev/getting-started): install, the simulator, your first board
- [Components](https://embedded-react.dev/api/components), [hooks](https://embedded-react.dev/api/hooks), [styles](https://embedded-react.dev/api/styles), [Animated](https://embedded-react.dev/api/animated)
- [Assets](https://embedded-react.dev/concepts/assets): images and fonts are baked at build time from plain imports
- [Hot reload](https://embedded-react.dev/guides/hot-reload): what survives a reload and why
- [The AOT subset](https://embedded-react.dev/guides/aot-subset): what the Flow B compiler accepts
- [Intentionally absent React Native APIs](https://embedded-react.dev/api/components#intentionally-absent-react-native-apis): what a microcontroller has no OS for

## Part of a monorepo

This package is the `packages/embedded-react` folder of the
[Embedded React](https://github.com/TheMasterCoder007/embedded-react) repository. The C engine, the
hardware backends, the board examples, the demo apps and the simulators live there, and the engine is
distributed separately as C source (CMake `FetchContent`, the ESP-IDF Component Registry, PlatformIO)
at the same version as this package.

Inside the repository, `npm run pack -- <demo>`, `npm run aot -- <demo>` and `npm run sim -- <demo>`
build one of the apps in `demos/` against the in-repo library, `npm test` runs the unit tests, and
`npm run test:runtime` / `npm run test:bytecode` run the end-to-end tiers against a built bridge.
[Testing](https://embedded-react.dev/internals/testing) and
[Architecture](https://embedded-react.dev/internals/architecture) describe both.

```
src/embedded-react/   the public package surface (components, StyleSheet, Animated, PanResponder, hooks)
src/host-config.mts   the react-reconciler host config → NativeUI.* (the C bridge)
aot/                  the Flow B JSX→package compiler
assets/               build-time bakers: images, fonts, SVG, the ERPK container writer
cli.mts, sim-server.mts   the `embedded-react` CLI and the shared simulator dev server
sim/                  the prebuilt engine .wasm the simulator runs
test/runtime/         end-to-end tests that run inside QuickJS + the real engine
```
