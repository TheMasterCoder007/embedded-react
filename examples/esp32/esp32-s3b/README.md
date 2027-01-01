# examples/esp32/esp32-s3b — ESP32-S3 host (Flow B)

Runs an Embedded React app on the **Waveshare ESP32-S3-Touch-LCD-7**. The app is compiled ahead of time to a
package, and the Flow B runtime in the firmware checks it and runs it from one of two flash slots. Changing the UI
needs no firmware rebuild. Both cores draw, and the app gets Wi-Fi and the network time.

**Board:** ESP32-S3 with 8 MB octal PSRAM and 16 MB flash, a 7" 800×480 RGB-parallel IPS panel, GT911 capacitive
touch and a CH422G I²C expander.

**Guide:** [embedded-react.dev/guides/boards/esp32-s3](https://embedded-react.dev/guides/boards/esp32-s3) covers the
build, hot reload, debugging, the backend, Wi-Fi and the `wifi` native module, and adapting the project to another
panel. The same board runs Flow A from [`../esp32-s3a`](../esp32-s3a).

## Layout

```
CMakeLists.txt            top-level IDF project; uses the local checkout, or fetches embedded-react when copied out
CMakePresets.json         the builds by name: default, and debug (the debugger's hook, in build-debug/)
.vscode/                  F5 in VS Code: build, flash and debug the thermostat demo
sdkconfig.defaults        ESP32-S3, octal PSRAM, 16 MB quad I/O flash, a 32 KB main task stack, Wi-Fi's RAM settings
partitions.csv            nvs, factory (3 MB) and the two package slots, erb_a and erb_b (about 6.5 MB each)
main/
  main.c                  host: rotation, panel, backend, touch, the package from its slot, Wi-Fi, frame loop
  display.c / display.h   the RGB panel and its backlight
  io_expander.c           the CH422G and the I2C bus it shares with the touch controller
  touch.c / touch.h       the GT911 touch controller
  render_worker.c         the second core's render worker
  fault_screen.c          the error screen's hold, and the fault the last reset came from
  hot_reload.c            the USB receiver (built only with -DER_BOARD_HOTRELOAD=1)
  native_modules.c        the native module table
  native_chip.c           the `chip` and `thermometer` modules
  native_wifi.c           the `wifi` module, over ../common/network.c
  Kconfig.projbuild       the NTP server
components/               CMakeLists-only wrappers that compile the engine, the Flow B runtime and the esp32-lcd backend
```

## Build

ESP-IDF v6.1, exported.

```bash
# 1. build and flash the firmware. With no package yet, the panel says so.
cd examples/esp32/esp32-s3b
idf.py set-target esp32s3             # first time only
idf.py -p PORT flash monitor          # Ctrl-] leaves the monitor

# 2. compile the app (from your app project, or demos/thermostat)
npx embedded-react build --aot

# 3. write it to the board's staging slot
npx embedded-react flash --board esp32-s3 --port PORT
```

After editing the JSX, repeat steps 2 and 3, or build the firmware with `idf.py -DER_BOARD_HOTRELOAD=1 build flash`
and let `npx embedded-react dev --device --aot` send a package over the native USB port on every save.

Wi-Fi is on by default, and the first boot writes a key for the saved settings into eFuse `BLOCK_KEY5`, which is
permanent. Set `CONFIG_NVS_ENCRYPTION=n` in `sdkconfig.defaults` before the first flash to leave the eFuses alone.
The NTP server is `CONFIG_ER_SNTP_SERVER` in menuconfig, under **embedded-react: Wi-Fi**. The engine's pools are set
in `components/engine/CMakeLists.txt` and `main/CMakeLists.txt`.

The pools a frame works hardest are in internal RAM, which leaves about 22 KB of it free with Wi-Fi up. A firmware
that needs more can move them to PSRAM: `-DER_BOARD_PSRAM_SCRATCH=1` (the opacity strips, 64 KB),
`-DER_BOARD_PSRAM_VECTOR=1` (the `<Svg>` rasterizer, 82 KB) and `-DER_BOARD_PSRAM_ARC=1` (the `Dial`, 12 KB).
`../common/engine_psram.cmake` has what each costs in frame time.

`-DER_BOARD_CRASH_TEST=1` forces a panic 5 s after boot and `=2` a hang, to check the error screen after the reset.
After a panic the log has a `fault record:` line, which `npx embedded-react decode-fault` traces with the firmware's
ELF. `=3` panics when an app calls `Chip.freeMemory()`, to check a debugger's stop in a call the app made.

## Debug an app

`idf.py --preset debug build flash` is the firmware with the hook for breakpoints, stepping and the stop at a fault
(`ERB_DEBUG_HOOK=1`), in `build-debug/`.

In VS Code, open this folder and press F5. It builds that firmware and the thermostat demo, flashes what changed,
and attaches over the chip's built-in JTAG, so a breakpoint in `demos/thermostat/App.jsx` stops the board. It
needs:

- the board's **USB** port connected, not the UART one: it is the probe, and the firmware and the app are flashed
  through it
- VS Code started from a shell with ESP-IDF exported (`code .`), so it finds `idf.py`, OpenOCD and Espressif's GDB
- `npm install` run once in `packages/embedded-react`
- the [extension](https://embedded-react.dev/guides/debugging#install-the-extension)

`.vscode/launch.json` and `.vscode/tasks.json` name the demo and this checkout's CLI by path. Copied out of the
repository, point them at your app's project and its `embedded-react`.
