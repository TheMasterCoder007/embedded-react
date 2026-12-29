---
title: 'Linux and desktop'
sidebar_label: 'Linux'
description: 'The desktop host: the same engine and runtimes as the boards, in an SDL2 window, for either flow.'
---

The desktop host is the analogue of a phone emulator, and the on-desktop peer of the boards: the
same C engine, Flow B runtime and QuickJS bridge, with SDL2 as the backend. It is where the C side of a project can be
learned before hardware arrives, and where the engine's own tests run. It builds on Linux, macOS and
Windows; the folder is called `linux` for its origins. A Raspberry Pi running a desktop builds and runs it the
same way. A Linux board like it is what Flow A, full React on a JavaScript engine, is meant for, and a Raspberry Pi
example of its own is planned.

## Flow A: `examples/linux`

The desktop "firmware" mirrors the ESP32-S3's model exactly. The executable ships no app; at start it
loads a container, `app.erpkg`, from a file next to itself, the way the board loads one from its
package slot. The same `.erpkg` runs here and on the device.

You need CMake 3.16+, a C compiler and SDL2 2.0.6 or newer:

```bash
sudo apt install libsdl2-dev   # Debian and Ubuntu
brew install sdl2              # macOS
```

On Windows, install SDL2 through vcpkg and pass its toolchain file to CMake; the build copies
`SDL2.dll` next to the executable.

Then, from the repository root:

```bash
# 1. Pack a demo into a config container
cd packages/embedded-react && npm install && npm run pack     # → dist/app.erpkg
cd ../..

# 2. Build and run the host
cmake -S examples/linux -B examples/linux/build
cmake --build examples/linux/build --target embedded-react-desktop
examples/linux/build/embedded-react-desktop              # runs the container in the slot
```

The build copies `dist/app.erpkg` into the slot next to the executable. Pass a path to run a
specific `.erpkg`, `.qbc` bytecode blob or `.js` source instead. With no config, the window shows a
"No config loaded" panel and stays up, like firmware would. The mouse is forwarded as touch; ESC
quits.

To try a new UI, drop a fresh `app.erpkg` next to the executable and restart it, which is the desktop
version of `embedded-react flash`. For an edit-and-see loop use a simulator instead; see
[Hot reload](../hot-reload.md).

The host is factored into `host.c`, a thin layer over the portable `er_runtime` core: it creates
QuickJS, installs the `NativeUI` bridge and the host globals (`screen`, `console`, timers), loads the
container and runs the frame loop (pump, commit, present). Read it to see the complete Flow A host
in one file.

## Flow B: `examples/linux-aot`

The same window, with the app compiled ahead of time and no QuickJS in the binary. Build a package,
then build the host and run it:

```bash
cd packages/embedded-react && npm run aot -- thermostat     # → dist/app.erpkg
cd ../..
cmake -S examples/linux-aot -B examples/linux-aot/build
cmake --build examples/linux-aot/build --target embedded-react-desktop-aot
examples/linux-aot/build/embedded-react-desktop-aot         # or pass a package's path
```

The window is 800×480 unless `ER_AOT_SCREEN_W` and `ER_AOT_SCREEN_H` say otherwise, and its size picks
the package's layout, which the runtime reads from the engine since the host leaves the package's size
unset. The host reads the package when it starts, so changing the app needs no rebuild.
`main.c` is the reference Flow B host: register the backend, call `erb_load()` once, then loop over
input, `er_commit()`, present and tick.

Both hosts, and the SDL simulator, take `ER_ROTATION=90` (or 180, 270) to run behind a panel mounted
that way, as `er_set_display_rotation()` sets it on a board. The window keeps its size and shows the
app upright, the frames go to the panel through `er_rotate_copy()`, and the mouse reaches the engine
in the panel's coordinates. In the simulator and `examples/linux-aot`, **T** turns the panel a quarter
turn while the app runs: the window takes the app's new shape and the app keeps its state
(`er_host_set_rotation()` in the simulator, `erb_set_screen_size()` in Flow B).

The keyboard stands in for a device's keys or encoder: **Tab** and **Shift+Tab** step the
[focus](../../api/components.md#focus), the arrows move it by direction, and **Enter** or **Space** activates
it (`er_sdl_focus_key()`).

Both desktop hosts register the watch face demo's `chip` [native module](../native-modules.md), from
`examples/linux/desktop_natives.c`, so its package loads and the parity harness can compare the two flows. The [CYD](./esp32-cyd.md) and [RP2040](./rp2040.md) firmware
follow the same shape.

They also register the `storage` module an app's [saved data](../saved-data.md) is kept in
(`examples/linux/storage_ram.c`). It keeps the values in memory, so they last through a reload and are gone when the
host closes.

## Why keep a desktop host

- **It runs under a debugger.** The SDL simulator (`npm run sim`) is the maintainers' engine-debug
  tool because gdb and lldb work on it; the browser simulator, being WebAssembly, is the consumer's.
- **Parity.** The repository's parity harness renders the same app through both flows on the desktop
  and diffs the pixels, which is how "a build flag, not a rewrite" is kept true.
- **Tests.** The engine's CTest suites and the bridge's runtime tests are host-side builds of the
  same code that ships to the boards.
