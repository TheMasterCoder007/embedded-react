# examples/esp32/esp32-s3 — ESP32-S3 host (Flow A, with a Flow B build)

The reference Flow A board: a real React reconciler on QuickJS, with the JavaScript heap in PSRAM.
The firmware brings up the panel, the touch controller and QuickJS, then loads the app as a config
container (`app.erpkg`) from a dedicated flash partition, memory-mapped and verified. To ship a new UI
you write one partition; the firmware is untouched.

**Board:** Waveshare **ESP32-S3-Touch-LCD-7**: a 7" 800×480 RGB-parallel IPS panel, 8 MB octal PSRAM,
16 MB flash, a GT911 capacitive touch controller and a CH422G I²C expander.

**Guide:** [embedded-react.dev/guides/boards/esp32-s3](https://embedded-react.dev/guides/boards/esp32-s3)
covers the build, flashing an app, hot reload over USB, the optional WiFi build, the backend, adapting
the project to another panel, and the things that go wrong.

## Layout

```
CMakeLists.txt            top-level IDF project; FetchContent of QuickJS-ng (v0.15.0) + embedded-react
CMakePresets.json         the builds by name: default (Flow A), wifi, flow-b, flow-b-debug
.vscode/                  F5 in VS Code: build, flash and debug the thermostat demo on the Flow B firmware
sdkconfig.defaults        ESP32-S3, octal PSRAM, 16 MB flash, a 64 KB main task stack
sdkconfig.defaults.wifi   layered over the defaults for the WiFi build
sdkconfig.defaults.flow-b layered over the defaults for the Flow B build
partitions.csv            factory (firmware) + two 5 MB package slots, erb_a and erb_b, that both flows boot from
main/
  main.c                  host: PSRAM JS heap, load the app from its slot, frame loop, touch
  main_flow_b.c           the Flow B host: an arena, the active package from its slot, frame loop, touch
  host_common.c           what both hosts share: rotation, the render worker, the error screen's hold
  board.c / board.h       Waveshare 7" bring-up: CH422G expander, RGB panel, GT911 touch
  hotreload_usb.c         the USB receiver (built only with -DER_BOARD_HOTRELOAD=1)
  network_js.c            the __erWifi / __erClock host globals over ../common/network.c (WiFi build)
components/               CMakeLists-only wrappers that compile the fetched (or in-tree) engine, bridge,
                          QuickJS and esp32-lcd backend sources
```

In-tree the example uses the local engine and bridge; copied out on its own it fetches them from
GitHub at a pinned tag, so the folder is a copy-out-ready template.

## Build

ESP-IDF v6.x, exported (`. $IDF_PATH/export.sh`). Flash through the **UART** USB-C port.

```bash
cd examples/esp32/esp32-s3
idf.py set-target esp32s3
idf.py build flash monitor          # "No app installed" on the panel means the firmware works
```

Then, from your app project (or `cd packages/embedded-react && npm run pack` for a repo demo):

```bash
npx embedded-react build                                  # → dist/app.erpkg
npx embedded-react flash --board esp32-s3 --port PORT
```

Optional builds: `idf.py -DER_BOARD_HOTRELOAD=1 build flash` for hot reload over the native USB port
(`npx embedded-react dev --device`), `-DER_BOARD_PERF_DETAIL=1` to add the engine's frame timings to the on-panel metrics and an `alive:` line to the log, and
`idf.py --preset wifi build flash` for the Wi-Fi build, in `build-wifi/`.

## Flow B

No QuickJS: the firmware reserves an arena and loads a compiled package from one of two flash slots.

```bash
idf.py --preset flow-b build flash                                        # in build-flow-b/
npx embedded-react build --aot                                            # → dist/app.erpkg
npx embedded-react flash --board esp32-s3 --port PORT
```

Add `-DER_BOARD_HOTRELOAD=1` to the build to send a package over the native USB port on every save, with
`npx embedded-react dev --device --aot`. `-DER_BOARD_CRASH_TEST=1` forces a panic 5 s after boot and `=2` a hang, to
check the error screen after the reset. After a panic the log has a `fault record:` line, which
`npx embedded-react decode-fault` traces with the firmware's ELF.
`-DER_BOARD_CRASH_TEST=3` panics when an app calls `Chip.freeMemory()`, to check a debugger's stop in a call the
app made.

### Debug an app

`idf.py --preset flow-b-debug build flash` is the Flow B firmware with the hook for breakpoints, stepping and the
stop at a fault (`ERB_DEBUG_HOOK=1`), in `build-flow-b-debug/`.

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
