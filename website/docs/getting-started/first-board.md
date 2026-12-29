---
title: 'Your first board'
sidebar_label: 'First board'
description: 'Build the firmware for a board, compile your app to a Flow B package, and flash it. And where Flow A fits.'
---

Shipping an app has two halves that meet at one generated artifact:

1. **The app.** You build your JSX with the `embedded-react` CLI. This produces the artifact and
   never touches your firmware.
2. **The firmware.** A C project that brings up the display and touch input then hands the
   artifact to the engine. You will usually start from one of the example projects.

## Pick a flow

**On a microcontroller, use Flow B.** The app is compiled to a package on your computer, and a
small fixed runtime in the firmware checks it and runs it. There is no JavaScript engine and no heap
on the board, internal RAM is enough for it, and every example board below supports it.

**Flow A is full React for Linux-class devices** such as a Raspberry Pi. It runs a React reconciler
on a JavaScript engine, so it needs megabytes of RAM for the heap. A Raspberry Pi example is planned.
Until then the [desktop host](../guides/boards/linux.md) and the ESP32-S3's Flow A project show it running.

|                     | Flow B: ahead of time                                                   | Flow A: runtime                                                    |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Choose it when      | The target is a microcontroller                                         | The target is a Linux-class device such as a Raspberry Pi          |
| Build command       | `npx embedded-react build --aot`                                        | `npx embedded-react build`                                         |
| Produces            | `dist/app.erpkg`: a compiled program, assets and a checksum in one file | `dist/app.erpkg`: bytecode, assets and a checksum in one file      |
| Firmware uses it by | Verifying it and running it from a flash slot                           | Loading it at runtime from a flash slot                            |
| To update the UI    | `npx embedded-react flash --board <name>`. **No firmware rebuild**      | `npx embedded-react flash --board <name>`. **No firmware rebuild** |
| API                 | [A subset](../guides/aot-subset.md)                                     | Everything                                                         |

[The two flows](../concepts/two-flows.md) explains what happens on the device in each case.

## Verified boards

Each of these has an example firmware project in the repository and a guide here.

| Board                                  | Display                             | Flow   | Toolchain     | Guide                                      |
| -------------------------------------- | ----------------------------------- | ------ | ------------- | ------------------------------------------ |
| Waveshare ESP32-S3-Touch-LCD-7         | 800×480 RGB, capacitive touch       | B or A | ESP-IDF v6    | [ESP32-S3](../guides/boards/esp32-s3.md)   |
| Waveshare ESP32-P4-WIFI6-Touch-LCD-7B  | 1024×600 MIPI-DSI, capacitive touch | B      | ESP-IDF v6.1  | [ESP32-P4](../guides/boards/esp32-p4.md)   |
| ESP32-2432S028R "Cheap Yellow Display" | 240×320 SPI, resistive touch        | B      | ESP-IDF v5.3+ | [ESP32 CYD](../guides/boards/esp32-cyd.md) |
| Waveshare RP2040-Touch-LCD-1.69        | 240×280 SPI, capacitive touch       | B      | Pico SDK      | [RP2040](../guides/boards/rp2040.md)       |
| Linux, macOS or Windows desktop        | SDL window                          | B or A | CMake, SDL2   | [Linux](../guides/boards/linux.md)         |

No board yet? The [desktop host](../guides/boards/linux.md) runs the same firmware-side code in a desktop
window, which makes it a good way to learn the C side before hardware arrives.

## Flow B: ahead of time

The app is compiled to a package on your computer, and a small fixed runtime in the firmware checks it and
runs it. The firmware and your app are **two independent artifacts**: flash the firmware once, and after that
changing the UI means writing a new package.

**1. Build and flash the firmware.** For the Cheap Yellow Display, with ESP-IDF exported in your shell:

```bash
cd examples/esp32/esp32-2432s028r
idf.py set-target esp32
idf.py -p PORT flash
```

With no package installed yet, the board shows an error screen saying so.

**2. Compile your app.** The package holds a layout for every panel size, and the board's resolution picks one:

```bash
npx embedded-react build --aot
```

This writes `dist/app.erpkg` and prints the RAM and flash it needs. Every template wraps it as
`npm run build:aot`.

**3. Write it to the board.**

```bash
npx embedded-react flash --board esp32-2432s028r --port PORT
```

The board restarts into your app. After an edit, repeat steps 2 and 3. A package that fails verification doesn't
replace the one before it: the board shows the reason, then runs the last good package. Its boot log says why
at every boot, and the next `flash` prints it too.

The steps are the same on the other boards, with the board's own example and `--board` name: the
[ESP32-S3](../guides/boards/esp32-s3.md) (`examples/esp32/esp32-s3b`), the [ESP32-P4](../guides/boards/esp32-p4.md)
and the [RP2040](../guides/boards/rp2040.md). The board guides cover each example's wiring and flash layout.

:::info[Hot reload on the device]
Firmware built with `-DER_BOARD_HOTRELOAD=1` takes a new package over its serial port on every save:
`npx embedded-react dev --device PORT --aot`. It is a development-only option, off by default. See
[Hot reload](../guides/hot-reload.md#on-the-device-with-flow-b).
:::

The ahead-of-time compiler accepts a subset of the API and tells you at build time, with the file
and line, when an app steps outside it. [The AOT subset](../guides/aot-subset.md) lists what is and is not
supported.

## Flow A: runtime

Flow A is meant for Linux-class devices, and its board example is still to come. These steps use the
ESP32-S3's Flow A project, which runs it on a microcontroller with PSRAM. The firmware and
your app are two independent artifacts here too.

**1. Build and flash the firmware.** From a copy of
[`examples/esp32/esp32-s3a`](https://github.com/TheMasterCoder007/embedded-react/tree/master/examples/esp32/esp32-s3a),
with ESP-IDF exported in your shell:

```bash
idf.py set-target esp32s3
idf.py build flash monitor
```

With no app installed yet, the panel shows **"No app installed"**. That is the firmware working.

**2. Build your app and write it to the board.** From your app project:

```bash
npx embedded-react build
npx embedded-react flash --board esp32-s3 --port PORT
```

`flash` writes the app into one of the board's two package slots and resets it, and the log shows
`app running from slot a`. From now on, repeat only step 2.

:::info[Hot reload on the device]
Firmware built with `-DER_BOARD_HOTRELOAD=1` accepts live updates over USB: `npm run dev:device`
re-packs and streams your app on every save. It is a development-only option, off by default. See
[Hot reload](../guides/hot-reload.md).
:::

## Bringing up a different board

The engine is not tied to the boards above. It needs two things from you: a **backend**, which is a
handful of callbacks that fill, copy and blend pixels and push them to your display, and a **frame
loop** that feeds it touch input and time. Several backends already exist (RGB parallel and SPI LCDs
on ESP32, SPI on the RP2040, Chrom-ART on STM32, SDL on the desktop), so a new board is often a
matter of pin and panel configuration.

- [Engine and backends](../concepts/engine-and-backends.md): how the pieces fit.
- [Writing a backend](../internals/writing-a-backend.md): when none of the existing ones fit.
- [Memory](../guides/memory.md): sizing the engine's buffers for a small chip.
- [Your own board](../guides/boards/your-own-board.md): flashing your app to a board that has no example.
