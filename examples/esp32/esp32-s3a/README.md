# examples/esp32/esp32-s3a — ESP32-S3 host (Flow A)

Runs an Embedded React app on the **Waveshare ESP32-S3-Touch-LCD-7** with a real React reconciler on QuickJS, the
JavaScript heap in PSRAM. The firmware loads the app (`app.erpkg`) from one of two flash slots, verified before it
runs. Changing the UI needs no firmware rebuild. Both cores draw, and the app gets Wi-Fi and the network time.

**Board:** ESP32-S3 with 8 MB octal PSRAM and 16 MB flash, a 7" 800×480 RGB-parallel IPS panel, GT911 capacitive
touch and a CH422G I²C expander.

**Guide:** [embedded-react.dev/guides/boards/esp32-s3](https://embedded-react.dev/guides/boards/esp32-s3) covers the
build, hot reload, the backend, Wi-Fi, the on-panel metrics, and adapting the project to another panel. The same
board runs Flow B, the recommended flow, from [`../esp32-s3b`](../esp32-s3b).

## Layout

```
CMakeLists.txt            top-level IDF project; fetches QuickJS-ng (v0.15.0), and embedded-react when copied out
sdkconfig.defaults        ESP32-S3, octal PSRAM, 16 MB quad I/O flash, a 36 KB main task stack, Wi-Fi's RAM settings
partitions.csv            nvs, factory (3 MB) and the two package slots, erb_a and erb_b (about 6.5 MB each)
main/
  main.c                  host: rotation, panel, backend, touch, QuickJS, the app from its slot, Wi-Fi, frame loop
  display.c / display.h   the RGB panel and its backlight
  io_expander.c           the CH422G and the I2C bus it shares with the touch controller
  touch.c / touch.h       the GT911 touch controller
  render_worker.c         the second core's render worker
  fault_screen.c          the error screen's hold, and the fault the last reset came from
  headless_backend.c      a backend that draws nothing, for when the panel fails
  js_heap.c               QuickJS's allocator, in PSRAM
  hot_reload.c            the USB receiver (built only with -DER_BOARD_HOTRELOAD=1)
  native_modules.c        the native module table
  native_chip.c           the `chip` and `thermometer` modules
  network_js.c            the __erWifi and __erClock host globals, over ../common/network.c
  perf_overlay.c          the host's lines on the on-panel metrics
  perf_trace.c            the engine's frame timings (built only with -DER_BOARD_PERF_DETAIL=1)
  Kconfig.projbuild       the NTP server
components/               CMakeLists-only wrappers that compile the engine, the bridge, QuickJS and the esp32-lcd backend
```

## Build

ESP-IDF v6.1, exported.

```bash
# 1. build and flash the firmware. "No app installed" on the panel means it works.
cd examples/esp32/esp32-s3a
idf.py set-target esp32s3             # first time only
idf.py -p PORT flash monitor          # Ctrl-] leaves the monitor

# 2. build the app (from your app project, or `cd packages/embedded-react && npm run pack` for a repo demo)
npx embedded-react build

# 3. write it to the board's staging slot
npx embedded-react flash --board esp32-s3 --port PORT
```

After editing the JSX, repeat steps 2 and 3, or build the firmware with `idf.py -DER_BOARD_HOTRELOAD=1 build flash`
and let `npx embedded-react dev --device` send the app over the native USB port on every save.

Wi-Fi is on by default, and the first boot writes a key for the saved settings into eFuse `BLOCK_KEY5`, which is
permanent. Set `CONFIG_NVS_ENCRYPTION=n` in `sdkconfig.defaults` before the first flash to leave the eFuses alone.
The NTP server is `CONFIG_ER_SNTP_SERVER` in menuconfig, under **embedded-react: Wi-Fi**.

The pools a frame works hardest are in internal RAM, which leaves about 22 KB of it free with Wi-Fi up. A firmware
that needs more can move them to PSRAM: `-DER_BOARD_PSRAM_SCRATCH=1` (the opacity strips, 64 KB),
`-DER_BOARD_PSRAM_VECTOR=1` (the `<Svg>` rasterizer, 82 KB) and `-DER_BOARD_PSRAM_ARC=1` (the `Dial`, 12 KB).
`../common/engine_psram.cmake` has what each costs in frame time.

`-DER_BOARD_PERF_DETAIL=1` adds the engine's frame timings to the on-panel metrics and an `alive:` line to the log,
and `-DERUI_PERF_OVERLAY=0` takes the metrics off the panel.
