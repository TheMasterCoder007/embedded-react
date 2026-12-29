# examples/esp32/esp32-p4 — ESP32-P4 host (Flow B)

Runs an Embedded React app on the **Waveshare ESP32-P4-WIFI6-Touch-LCD-7B**. The app is compiled ahead of time to a
package, and the Flow B runtime in the firmware checks it and runs it from one of two flash slots. Changing the UI
needs no firmware rebuild. The panel runs in 24-bit colour, both cores draw, and Wi-Fi comes through the board's
ESP32-C6.

**Board:** ESP32-P4 with 32 MB PSRAM and 32 MB flash, a 7" 1024×600 MIPI-DSI panel (EK79007), GT911 capacitive
touch, and an ESP32-C6 for Wi-Fi over SDIO.

**Guide:** [embedded-react.dev/guides/boards/esp32-p4](https://embedded-react.dev/guides/boards/esp32-p4) covers the
build, hot reload, the backend, Wi-Fi and the `wifi` native module, the pinout, and building outside the repository.

## Layout

```
CMakeLists.txt            top-level IDF project; uses the local checkout, or fetches embedded-react when copied out
sdkconfig.defaults        ESP32-P4, PSRAM, 32 MB quad I/O flash readable past 16 MB, a 60 KB main task stack, DSI interrupts safe during flash writes
partitions.csv            nvs, factory (4 MB) and the two package slots, erb_a and erb_b (13.9 MB each)
main/
  main.c                  host: rotation, panel, backend, touch, the package from its slot, Wi-Fi, frame loop
  display.c / display.h   the MIPI-DSI panel (EK79007) and its backlight
  touch.c / touch.h       the GT911 touch controller
  render_worker.c         the second core's render worker
  fault_screen.c          the error screen's hold
  hot_reload.c            the USB receiver (built only with -DER_BOARD_HOTRELOAD=1)
  native_modules.c        the native module table
  native_wifi.c           the `wifi` module, over ../common/network.c
  Kconfig.projbuild       the NTP server
components/               CMakeLists-only wrappers that compile the engine, the Flow B runtime and the esp32-dsi backend
```

## Build

ESP-IDF v6.1, exported. Plug in the USB-C port the chip's USB-Serial-JTAG appears on.

```bash
# 1. build and flash the firmware. With no package yet, the panel says so.
cd examples/esp32/esp32-p4
idf.py set-target esp32p4             # first time only
idf.py -p PORT flash monitor          # Ctrl-] leaves the monitor

# 2. compile the app (from your app project, or demos/thermostat)
npx embedded-react build --aot

# 3. write it to the board's staging slot
npx embedded-react flash --board esp32-p4 --port PORT
```

After editing the JSX, repeat steps 2 and 3, or build the firmware with `idf.py -DER_BOARD_HOTRELOAD=1 build flash` and let
`npx embedded-react dev --device PORT --aot` send a package on every save. `-DER_BACKEND_PPA=0` keeps large fills
and framebuffer copies off the chip's PPA (on by default). The NTP server is
`CONFIG_ER_SNTP_SERVER` in menuconfig, under **embedded-react: Wi-Fi**. The engine's pools are set in
`components/engine/CMakeLists.txt`, and `ER_BOARD_ARENA_BYTES` is in `main/main.c`.
