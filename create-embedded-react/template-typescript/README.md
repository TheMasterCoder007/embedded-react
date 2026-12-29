# __APP_NAME__

A new [Embedded React](https://github.com/TheMasterCoder007/embedded-react) app — React Native for embedded MCUs. **TypeScript** starter.

## Develop

```bash
npm install
npm run dev          # WASM simulator with hot reload → http://localhost:3333
npm run dev:aot      # the app as a Flow B package, the way a microcontroller runs it
npm run dev:device   # hot reload on a real board over USB, Flow A (pass in -- <port> for non ESP32 devices)
npm run typecheck    # tsc --noEmit
```

Edit `App.tsx` and save — the simulator hot-reloads and your `useState` is preserved. The canvas fills the
viewport, so the browser's device toolbar drives the board size (e.g., 240×320), pixel-accurate to a panel.

`npm run dev:device` streams the same edits to a connected board instead of the browser. The port is
**auto-detected for ESP32-S3/C3 boards** (they have a fixed USB id); for any other board — STM32, RP2040,
etc. — pass it explicitly: `npm run dev:device -- <port>`. Either way the board's firmware must have
on-device hot reload enabled. This sends a Flow A app; for a board running Flow B firmware add `--aot`:
`npm run dev:device -- <port> --aot`.

## Share

```bash
npm run export       # → sim-export/  (a self-contained static playground, no server)
npx serve sim-export # serve it locally, or deploy the folder to any static host
```

## Build for a device

```bash
npm run build        # → dist/app.erpkg  (QuickJS bytecode + baked assets)
```

That is the Flow A artifact: full React on QuickJS, for a Linux-class device such as a Raspberry Pi.
On a microcontroller, use Flow B instead: `npm run build:aot` compiles the app ahead of time
to a package for your firmware's Flow B runtime, with no JavaScript engine and no heap on the board —
note it supports a subset of the API. `npx embedded-react flash --board <name>` writes either to the board. See
[Your first board](https://embedded-react.dev/getting-started/first-board) for the flows and the
board guides.

## Layout

```
index.tsx          entry — registers <App/>
App.tsx            your UI: View / Text / Pressable / Image / Animated, styled with StyleSheet
types/assets.d.ts  ambient types for asset imports (png / ttf / …)
tsconfig.json      typecheck config (the dev/build pipeline uses esbuild and ignores types)
assets/            images & fonts — import them in code and they're baked automatically
assets.config.js  the built-in font sizes your firmware has, and per-asset bake settings
```

Types for the `embedded-react` API ship with the package itself, so `import {View} from 'embedded-react'`
is typed out of the box.

## Native modules

To reach what the UI can't do on its own (a sensor, the radio, storage), declare a native module: a TypeScript
interface the firmware implements in C, with a mock beside it for the simulator. `nativeModule`, `useNativeEvent`
and the `Int` and `Int64` types come from `embedded-react`. See
[Native modules](https://embedded-react.dev/guides/native-modules).

## On real hardware

The same `App.tsx` runs on a device through the C engine — compiled ahead of time to a package
(Flow B, the one for microcontrollers) or interpreted on QuickJS (Flow A, full React for Linux-class devices). See the [embedded-react repo](https://github.com/TheMasterCoder007/embedded-react)
for the engine, the hardware backends (ESP32, STM32, …), and the on-device examples, and
[embedded-react.dev](https://embedded-react.dev) for the documentation.
