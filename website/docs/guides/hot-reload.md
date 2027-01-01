---
title: 'Hot reload'
description: 'The edit-and-see loops of each flow: the simulators and a board over USB. What survives a reload and why.'
---

Save a file, see the change. Each flow has loops that do this, at different distances from the
hardware. All of them re-run your app rather than patching it.

| Loop              | Flow | Runs on                                      | Command                                      | Needs                                          |
| ----------------- | ---- | -------------------------------------------- | -------------------------------------------- | ---------------------------------------------- |
| Flow B simulator  | B    | The Flow B runtime as WebAssembly, in Node   | `npx embedded-react dev --aot`               | Node.js                                        |
| On the device     | B    | Your board, over its serial port             | `npx embedded-react dev --device PORT --aot` | A firmware built with `-DER_BOARD_HOTRELOAD=1` |
| Browser simulator | A    | The engine as WebAssembly, in a tab          | `npx embedded-react dev`                     | Node.js                                        |
| SDL simulator     | A    | The engine and QuickJS natively, in a window | `npm run sim` (in the repository)            | CMake, SDL2, a C compiler                      |
| On the device     | A    | Your board, over its native USB port         | `npx embedded-react dev --device`            | A firmware built with `-DER_BOARD_HOTRELOAD=1` |

The Flow B simulator compiles the app to a package on each save and runs it in the runtime
a board runs, with a page that shows the panel, and an editor can
[debug the app there](./debugging.md#in-the-simulator-with-no-board). On the device it
[compiles a package and sends it](#on-the-device-with-flow-b). Both start the app over on each save.

The Flow A loops keep your component state across the reload, so a counter you had pressed five times
still reads five. [What survives](#what-survives) says how.

## In the browser with Flow A

`npx embedded-react dev` bundles your app with esbuild in watch mode and serves a page that runs the
engine as WebAssembly. On every save it rebundles, re-bakes any changed image or font, and pushes a
reload to the page, which hands the new bundle to the engine in place. No wasm rebuild, no page
reload, and it typically lands well under a second.

This is the loop the [Getting started](../getting-started/simulator.md) pages open with. It renders at any panel size, so a layout can be checked against every
target board without leaving the tab.

## On the desktop

Inside the repository, `npm run sim -- thermostat` from `packages/embedded-react` runs esbuild in watch
mode and launches the SDL simulator, which reloads the window on change. It reads a demo's source
directly against the in-repo library, with no install step. Build the simulator once first, from
the repository root:

```bash
cmake -S tools/simulator -B tools/simulator/build && cmake --build tools/simulator/build
```

The SDL simulator is the maintainers' tool: it runs the real C engine natively, so it works under
gdb and lldb, and it shows JavaScript errors on the error screen. Press **R** for a clean reset that
also forgets persisted state. `ER_ROTATION=90 npm run sim -- thermostat` runs it behind a panel
mounted at 90 degrees (or 180, 270). Press **T** to turn the panel a quarter turn while the app runs,
as a device that rotates live does: the app lays out at its new size and keeps its state. **Tab**, the arrows
and **Enter** move and activate the [focus](../api/components.md#focus), as a device's keys or encoder would.

## On the device with Flow A

The ESP32-S3 Flow A example accepts a fresh app over the board's native USB port while the old one keeps
running, then swaps to the new one with no reboot and no blank "reloading" moment. It is opt-in:

```bash
idf.py -DER_BOARD_HOTRELOAD=1 build flash     # the receiver is compiled out of a default build
```

Then, with both of the board's USB ports plugged in (the UART port for flashing, the native USB
port for reload):

```bash
npm i serialport                 # once: the optional native dependency for device upload
npx embedded-react dev --device  # or npm run dev:device in a scaffolded project
```

`--device` with no port finds an ESP32-S3 or C3 by its fixed USB id; other boards take an explicit
port (`--device /dev/cu.usbmodemXXXX`, or `COM5` on Windows). If no board is found, or the firmware
was built without the receiver, the dev loop says which rather than hanging. The device's own logs
come back over the same port, prefixed `▸`.

An app is a container with three parts: a **vendor** section (React, the reconciler and the library, about 140 KB
of stripped bytecode, run first), your **app** bytecode, and its **assets**. The board keeps the whole container in
one of two [package slots](../internals/flow-b-packages.md#package-slots) in flash, as Flow B does, and reads the
assets from there in place.

A save that leaves the fonts and images as they were sends only your app's bytecode, and the terminal says
`assets unchanged, not sent`. It names the asset pack it was built against, and the board runs it against the vendor
and the assets it holds: it arrives in a RAM buffer while the old app runs, then the runtime takes the **soft
path**, skipping the full context teardown and re-evaluating only the app into the resident context, where
`AppRegistry` re-renders into its existing root and React reconciles the old tree into the new one in place. Once it
runs, the board writes the bytecode to its other slot, a write of a few tens of KB with the panel dark for a moment,
so a reset runs the new code on the same assets. Code that throws isn't kept, and a reset runs the last code that
loaded.

A save that changes the assets sends the whole app instead, and so does the first save to a board with no app, or
one whose bytecode outgrows `ER_BOARD_HOTRELOAD_MAX_BYTES` (512 KB by default). It goes into the slot that isn't running,
a chunk at a time, with the panel dark while flash is written, then starts from there with a full reset. State
written with `usePersistentState` survives that too. The S3's slots hold about 6.5 MB each, so the assets can be far larger
than the RAM buffer.

A corrupt upload is rejected and never disturbs the running app. A whole app that passes its checks and then throws
stays on the board with its error on screen, and a reset falls back to the last app that loaded. The next save goes
as the whole app, into the failed one's slot, so the last app that loaded is kept however many fail in a row. If that
next one doesn't arrive, the board starts the last app that loaded again.

Release firmware should be built without `ER_BOARD_HOTRELOAD`; ship by building once and writing a slot with
`embedded-react flash`, as the [ESP32-S3 guide](./boards/esp32-s3.md) describes.

## On the device with Flow B

The ESP32-S3's Flow B example, the ESP32-P4, the CYD and the RP2040 take a new package over their serial port on every save, with no
reflash and no reboot. It is opt-in in the same way, so build the firmware with `ER_BOARD_HOTRELOAD`:

| Board  | Build with                                      | Port                   |
| ------ | ----------------------------------------------- | ---------------------- |
| S3     | `idf.py -DER_BOARD_HOTRELOAD=1`, in `esp32-s3b` | Native USB             |
| P4     | `idf.py -DER_BOARD_HOTRELOAD=1`                 | USB-C, USB-Serial-JTAG |
| CYD    | `idf.py -DER_BOARD_HOTRELOAD=1`                 | USB-C, the UART port   |
| RP2040 | `cmake -DER_BOARD_HOTRELOAD=1`                  | USB-C, the USB serial  |

Then, from your project:

```bash
npm i serialport                       # once: the optional native dependency for device upload
npx embedded-react dev --device PORT --aot
```

A board with no package yet is fine: the first save installs one. The CYD's UART moves to 460800 baud once it has
booted, so its logs read at that rate.

Each save compiles a debug package, so a fault names its source line, and sends it to the staging slot a piece at a
time. The running app stays on screen and keeps running while it arrives. Then the board checks the whole package:

- **It passes:** the board tears the old app down, resets the arena, and starts the new one. That slot then becomes the
  active one, so a reset keeps running it, and the old package stays as the fallback.
- **It fails the check:** the app keeps running with its state, under the error screen with the reason. Tap to go back
  to it. The reason also comes back to your terminal. The slots stay as they were.
- **It faults while starting:** the old app is already gone, so the board starts an earlier package again (the last
  one sent whole, or with a firmware that keeps its own pack, the one that was running), under the error screen with
  the reason. Tap to go back to it. A reset runs the last package that started.

A build error stays on your computer, and the board isn't touched.

A save that leaves the fonts and images as they were sends only the program, and the terminal says
`assets unchanged, not sent`. The board runs it against the asset pack in the slot of the last package sent whole,
and keeps that slot: the program goes into the other one, and so does every later save until one changes the assets,
which sends the whole package there. A reset runs the program on the same pack. Since the app runs in place from the
slot a save writes over, a save after a program-only one stops the app while it arrives, and one that fails the check
or faults leaves the last package sent whole running, under the error screen. A firmware that keeps a pack of its own outside
the slots, such as one with a package built into its image, offers that pack instead. A package that reaches a board
without the pack it was built against is refused with "built against an asset pack this firmware doesn't keep".
The [package format page](../internals/flow-b-packages.md#hot-reload) has the details.

Component state starts over on each reload, since a package's state doesn't carry across yet. Writing flash pauses the
whole chip for a moment, so the app stutters while a package arrives. The S3's RGB panel can't keep scanning through a
write, so its backlight goes off until the app has drawn again. Release firmware should be built without
`ER_BOARD_HOTRELOAD`, and ship with [`embedded-react flash`](../internals/flow-b-packages.md).

## What survives

The rest of this page is about Flow A, whose state survives a reload.

State survives because of a build-time transform, not runtime magic. In every Flow A hot-reload loop, the
bundler rewrites each `useState(init)` in _your_ files (never the library's) to
`usePersistentState("file::Component#n", init)`, keyed by the component's name and the hook's
order within it. The store behind that hook lives on the C side of the runtime, outside the
JavaScript context, so it outlives the reload. The device loop applies the transform too, and an
`ER_BOARD_HOTRELOAD` firmware installs the store. A release build has neither, and `useState` is exactly
`useState`.

That keying has consequences worth knowing:

- Editing JSX, styles or handler logic keeps state. That is the common case.
- Adding, removing, or reordering the `useState` calls in a component shifts its keys and resets that
  component's state. Renaming the component does the same.
- Values must be JSON-serializable. A value that is not (a function, say) is kept in memory for
  the session but not persisted across the next reload.
- `usePersistentState` is exported, so you can use it directly with your own key when you want
  state that is explicitly meant to survive.

The [playground](/playground) on this site runs the same transform in the browser, which is why
its counter survives an edit there too.
