---
title: 'Guides'
description: 'Board-by-board setup, hot reload, the AOT subset, native modules, performance, memory and debugging.'
---

The concepts pages explain how Embedded React works. These guides are about getting a particular
thing done.

## Boards

Each verified board has an example firmware project in the repository and a guide here that walks
from a fresh checkout to the app on the panel.

| Board                                  | Flow   | Display                                       | Guide                                                        |
| -------------------------------------- | ------ | --------------------------------------------- | ------------------------------------------------------------ |
| Waveshare ESP32-S3-Touch-LCD-7         | B or A | 7" 800×480 RGB, capacitive touch              | [ESP32-S3](./boards/esp32-s3.md)                             |
| Waveshare ESP32-P4-WIFI6-Touch-LCD-7B  | B      | 7" 1024×600 MIPI-DSI, capacitive touch, Wi-Fi | [ESP32-P4](./boards/esp32-p4.md)                             |
| ESP32-2432S028R "Cheap Yellow Display" | B      | 2.4" 240×320 SPI, resistive touch             | [ESP32 CYD](./boards/esp32-cyd.md)                           |
| Waveshare RP2040-Touch-LCD-1.69        | B      | 1.69" 240×280 SPI, capacitive touch, IMU      | [RP2040](./boards/rp2040.md)                                 |
| Linux desktop                          | B or A | SDL window                                    | [Linux](./boards/linux.md)                                   |
| STM32H7                                | B      | LTDC panel via Chrom-ART                      | [STM32H7](./boards/stm32h7.md) (example project in progress) |

Flow B is the flow for every microcontroller, and Flow A is full React for Linux-class devices such as a Raspberry Pi.
[Two flows](../concepts/two-flows.md) says when to pick which.

## Working with the toolchain

- [Hot reload](./hot-reload.md): the edit-and-see loops of each flow, in the browser, on the desktop and
  on a board over USB, and what survives a reload.
- [The AOT subset](./aot-subset.md): what the Flow B compiler accepts, what it refuses and
  how it tells you.
- [Native modules](./native-modules.md): give an app a sensor, a radio or anything else the firmware does in C,
  with the same TypeScript interface in both flows and a mock in the simulator.
- [Saved data](./saved-data.md): keep an app's settings through a power cycle, with fields the app declares and a
  storage module the firmware implements once.
- [The demo apps](./demos.md): the thermostat and the watch face, what each exercises, and what it
  took to keep both compiling under Flow B.

## Fitting the hardware

- [Performance](./performance.md): where a frame's time goes, the habits that keep an app fast on a
  microcontroller, and the on-device overlay that shows you which subsystem to blame for a slow frame.
- [Memory](./memory.md): the engine's compile-time pools, the Flow B runtime's limits, the JavaScript
  heap in Flow A, and how the board examples were sized to fit.
- [Debugging on a board](./debugging.md): a Flow B app through a debug probe, with GDB commands that read it by
  its own names, breakpoints in its source, and the same from VS Code, an Eclipse-based IDE, CLion or the
  simulator with no board.
