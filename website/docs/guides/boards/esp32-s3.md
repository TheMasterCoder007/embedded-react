---
title: 'ESP32-S3'
description: 'Flow A on the Waveshare ESP32-S3-Touch-LCD-7: build the firmware once, then flash your app as a config container. A Flow B build loads a compiled package instead.'
---

The ESP32-S3 example is the reference Flow A board: a real React reconciler on QuickJS, with the
JavaScript heap in PSRAM. Its example project lives at
[`examples/esp32/esp32-s3`](https://github.com/TheMasterCoder007/embedded-react/tree/master/examples/esp32/esp32-s3)
and is written to be copied out and adapted.

**Board:** Waveshare **ESP32-S3-Touch-LCD-7**. A 7" 800×480 RGB-parallel IPS panel, 8 MB octal
PSRAM, 16 MB flash, a GT911 capacitive touch controller on I²C, and a CH422G I²C expander that drives
the panel's reset, backlight, and touch-reset lines. Two USB-C ports: "UART" (a CH343 bridge, used for
flashing) and "USB" (the chip's native USB, used for hot reload).

## How it is put together

The firmware and your app are **two independent artifacts**. The firmware brings up the panel, the
touch controller, and QuickJS, then loads the app as a **container** (`app.erpkg`) from the newer of two
[package slots](../../internals/flow-b-packages.md#package-slots) in flash: memory-mapped, checksum-verified, and
stamped with the QuickJS version it was built for. Its images and fonts are read in place from the slot. To ship a
new UI you write the other slot; the firmware is untouched, and the last app stays as a fallback.

```text
main/main.c        host: PSRAM JS heap, load the app from its slot, frame loop, touch
main/board.c       panel + touch bring-up for this board (CH422G, RGB panel, GT911)
main/native_modules.c  the chip and its temperature sensor, as native modules (both flows)
CMakeLists.txt     top-level IDF project; fetches QuickJS-ng and, when copied out, embedded-react
partitions.csv     factory (firmware) + two 5 MB package slots, erb_a and erb_b, shared by both flows
sdkconfig.defaults ESP32-S3, octal PSRAM, 16 MB quad I/O flash, a 64 KB main task stack
```

Dependencies are pulled by CMake `FetchContent` at configure time, nothing is vendored. Inside the
repository the example uses the local engine and bridge; copied out on its own, it fetches them from
GitHub at a pinned tag. QuickJS-ng is always fetched, pinned to `v0.15.0`, and that pin matters:
bytecode is specific to the QuickJS version, and the loader rejects a container built for another.

:::info[Why FetchContent and not the component registry]
Flow A needs QuickJS, which is a plain CMake project rather than an ESP-IDF component, so
`idf.py add-dependency` cannot manage it. `FetchContent` pulls the engine, the bridge, and QuickJS
together. The registry holds the engine and the Flow B runtime, but not the bridge or the display backend; see
[Installation](../../getting-started/installation.mdx).
:::

## Build and flash the firmware

You need **ESP-IDF v6.x** installed and exported (`. $IDF_PATH/export.sh`); the example is validated on
v6.0.1. The first configure downloads the dependencies, so it needs `git` and a network once.

```bash
cd examples/esp32/esp32-s3
idf.py set-target esp32s3
idf.py build flash monitor      # picks the port automatically, or pass -p PORT
```

Flash through the **UART** port. With no app installed, the panel shows **"No app installed"**. That is
the firmware working.

## Build and flash your app

From your own project (a `create-embedded-react` scaffold or anything that depends on
`embedded-react`):

```bash
npx embedded-react build                                  # → dist/app.erpkg
npx embedded-react flash --board esp32-s3 --port PORT     # the UART port
```

`flash` runs ESP-IDF's `esptool`, writes the slot that doesn't hold the last whole app, and resets the board into
your app. From now on, only this step is needed for a UI change.

The log should read roughly:

```text
I (xxx) embedded-react: embedded-react ESP32-S3 host
I (xxx) embedded-react: PSRAM free: 6……  internal free: …
I (xxx) board: RGB panel up: 800x480
I (xxx) embedded-react: display backend active
I (xxx) board: GT911 up: product id '911 '
I (xxx) embedded-react: app running from slot a; slot b is staging
I (xxx) js: React mounted at 800x480
I (xxx) embedded-react: alive: 120 frames, …
```

`React mounted` plus a lit panel is the win. If the app is missing or rejected, the panel says
why (`No app installed`, `Couldn't load the app: <reason>`). A newer app that fails is given up on, and the one
before it runs, as in Flow B. If the panel itself fails to initialise,
the host falls back to a headless backend so the JavaScript side still runs and logs.

Inside the repository, `cd packages/embedded-react && npm run pack` packs one of the demos instead
(`npm run pack -- watch-face` picks another), and the container lands in
`packages/embedded-react/dist/app.erpkg`, for `npx embedded-react flash dist/app.erpkg --board esp32-s3`.

The watch face demo uses the [native modules](../native-modules.md) in `main/native_modules.c`, which both
of the S3's builds register: the chip's name, free internal RAM and a once-a-second event that drives its
clock, and the chip's temperature sensor, read when the app asks and posted from the frame loop. They are the
`chip` and `thermometer` of the boards' device package (`examples/device`), and the table is built from its
generated headers.

The same table has the `storage` module, which keeps an app's [saved data](../saved-data.md) in NVS
(`examples/esp32/common/storage_nvs.c`), in both flows.

## Hot reload over USB

A firmware built with `idf.py -DER_BOARD_HOTRELOAD=1 build flash` accepts a fresh app over the board's
**native USB** port on every save, with the running UI staying on screen until the new one is in and
component state preserved. A save that changes only code runs from RAM and is kept in the other slot, a short
write; one that changes the assets goes into that slot whole. The backlight is off while flash is written. Plug in both USB ports, then from your project:

```bash
npm i serialport                 # once: the optional native dependency for device upload
npx embedded-react dev --device  # auto-detects the ESP32's USB-Serial-JTAG
```

It is off by default and meant for development only; a release firmware should be built without it.
[Hot reload](../hot-reload.md) explains how it works and what it costs.

Two board-specific things make the native USB port work, both already wired up here: the console is
bound to USB-Serial-JTAG (`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y`), which is what installs the driver
the receiver reads from, and the CH422G's `USB_SEL` line is driven low in `board.c`, because the
native USB pins are muxed with a CAN transceiver and the port never enumerates until the firmware
selects USB. If you adapt the example to a board with the same expander, keep that line.

## The backend

`backends/esp32-lcd` does the fills, copies and blends on the CPU (on the S3's SIMD unit for the
blend loops) and lets the LCD peripheral DMA the framebuffer out; the host calls
`er_esp32_lcd_present()` after each `er_commit()`. With an unrotated RGB565 panel that exposes two or
three framebuffers it can composite straight into them (`ER_BACKEND_DIRECT`); three framebuffers means
a frame never waits on the display. Before a frame is drawn, the backend copies whatever that
framebuffer missed while the others were shown from the one shown last (`ER_BACKEND_BUFFER_SYNC`), so the
engine draws only the frame's own changes. A scroll is drawn the same way (`ER_BACKEND_BUFFER_SCROLL`):
the backend moves the list's pixels from the last frame, and the engine draws the strip that came into
view and anything floating over the list. A rotated panel or an ARGB8888 build always takes the copy
path: the engine draws into a separate canonical framebuffer that is copied to the panel on present.
With two or three panel framebuffers the copy path page flips too: present waits for the last flip,
copies what the back framebuffer missed from the one shown last, turns the frame's changes into it, and
flips at vsync.

This example asks the panel for three framebuffers at every rotation (`BOARD_LCD_FRAMEBUFFERS` in
`board.c`). Each frame goes into one that isn't on screen and the panel switches to it at vsync, so a
node that slides is never shown half drawn. With one framebuffer each frame lands in the one being
scanned out, and a moving node jerks and tears. An 800×480 RGB565 framebuffer is 750 KB of PSRAM. At
rotation 0 the example uses three, 750 KB more than one framebuffer and the canonical one. A rotated
panel keeps the canonical framebuffer as well, four in all, 1.5 MB more. Three framebuffers cost no
frame rate at rotation 0: dragging the thermostat dial in Flow A runs at about 47 fps with three or with
one.

To mount the panel turned, set `ER_BOARD_ROTATION` (0, 90, 180, or 270) in `main/CMakeLists.txt`. The
host hands it to `er_set_display_rotation()` before the backend comes up; the backend reads it from the
engine and turns each region onto the panel with `er_rotate_copy()`, and the touch driver passes its
points through as read. At 90 and 270 the app runs at 480×800.

## Adapting the example to another board

Two pieces are board-specific. `main/board.c` and `board.h` bring up _this_ panel and touch
controller; the render backend (`components/esp32-lcd-backend`, which is `backends/esp32-lcd`) pushes
pixels through an `esp_lcd` panel handle.

- For another **RGB or I80 parallel** panel, keep the backend and rewrite `board.c` for your panel
  and touch chip.
- For an **SPI** panel (ILI9341, ST7789, and the like), swap the backend for `backends/esp32-spi-lcd`,
  the banded RGB565 backend the CYD example uses.

## Things to know

- **The host must present.** `er_commit()` paints into the backend's framebuffer and nothing more;
  `main.c` calls `er_esp32_lcd_present()` after each commit to flush the dirty region to the panel.
  Forget it and the screen stays black with a working panel.
- **Panel timings** (porches, pixel clock) and the data-pin to colour-channel map live in
  `board.c`. A shifted or rolling image means porch or clock; swapped red and blue means byte order.
- **The CH422G expander** drives the backlight, LCD-reset, and touch-reset lines from `board.c`. If
  the backlight stays off, the config byte and output mask there are what to check.
- **The GT911** shares the panel's I²C bus; taps in the wrong place usually mean an axis swap.
- **Task stack.** QuickJS and the reconciler recurse deeply; the main task stack is 64 KB, and the
  JavaScript stack limit is set to three quarters of it. A JS "stack overflow" or a FreeRTOS stack
  panic means raise it.
- **PSRAM and flash speed.** The defaults run octal PSRAM and flash at 120 MHz, an experimental
  IDF feature that dual-core rendering needs. Flash above 80 MHz depends on the flash chip, so on
  another board drop both to 80 MHz if it fails to boot. A quad-PSRAM board needs
  `CONFIG_SPIRAM_MODE_QUAD`.
- **Flash, PSRAM, and the panel share one bus.** The panel is refilled from PSRAM all the time, and an
  image read from flash holds the bus while it repaints, so a large one can starve the refill, and the
  picture shakes. The flash runs in quad I/O (`board.c` refuses a build in DIO), and full-screen art
  should be baked with the asset pipeline's `format: 'rgb565'` option, which halves what each repaint
  reads; an 800×480 background in the default ARGB8888 shakes the panel for a moment each time it is
  drawn.
- **First boot pauses** while the bytecode loader reads about 940 KB; that is not a hang.
- **The package slots** are found by their labels, `erb_a` and `erb_b`; keep the labels if you resize them, and
  size each at or above your `.erpkg` plus 4 KB (5 MB by default).
- **The QuickJS pin.** The tag the top-level `CMakeLists.txt` fetches must match the one the bridge
  builds against and the version stamped into the `.erpkg`; a mismatch is rejected with a panel. Bump
  them together.

## The Flow B build

The same board can run Flow B: no QuickJS, a fixed arena, and a compiled package in a flash slot. It has its own
sdkconfig layer, and builds `main/main_flow_b.c` in place of `main.c`:

```bash
cd examples/esp32/esp32-s3
idf.py --preset flow-b build flash monitor
```

`CMakePresets.json` names each build: `default` is Flow A in `build/`, and `wifi`, `flow-b` and `flow-b-debug`
build in `build-wifi/`, `build-flow-b/` and `build-flow-b-debug/`. Pass the same `--preset` to every `idf.py`
command for that build.

With no package installed, the first boot shows the error screen, saying so. Then, from your project:

```bash
npx embedded-react build --aot    # → dist/app.erpkg
npx embedded-react flash --board esp32-s3 --port PORT
```

`partitions.csv` has two [package slots](../../internals/flow-b-packages.md#package-slots), `erb_a` and `erb_b`,
5 MB each, the same ones the Flow A build uses. `embedded-react flash` writes the one that isn't running, and the
last good package stays until a new one passes verification. Switching flows leaves the other flow's app in a slot;
each firmware passes over the other's without touching it, and runs its own from the other slot if it is there. The
next save or `flash` writes over the other flow's app first.

The layer also makes a hang reset the board (`CONFIG_ESP_TASK_WDT_PANIC`). To check the error screen, add
`-DER_BOARD_CRASH_TEST=1` to the build for a panic 5 seconds after boot, or `=2` for a hang. Each shows the error
screen after the reset, naming the fault, then the app comes back and it happens again. `=3` panics when an app
calls `Chip.freeMemory()`, to check a debugger's stop in a call the app made.

The thermostat demo picks its wide layout at 800×480.

### Debug an app on F5

The `flow-b-debug` preset is the Flow B firmware with the [debugger's hook](../debugging.md#what-it-needs). In
VS Code, open `examples/esp32/esp32-s3` and press F5: it builds that firmware and the thermostat demo, flashes
what changed, and attaches over the chip's built-in JTAG. A breakpoint in `demos/thermostat/App.jsx` then stops
the board. See [The board examples](../debugging.md#the-board-examples) for what it needs.

## Power

The frame loop skips `er_commit()` on a frame with nothing to draw (`erb_next_frame_ms()` in Flow B, `er_runtime_next_frame_ms()` in Flow A`). It still wakes every
frame to poll the touch controller and tick the app's timers. To sleep for longer, wake on the touch controller's
interrupt line and wait for the time the call returns:
[Sleeping between frames](../../api/c-engine.md#sleeping-between-frames). The backlight draws far more than an idle loop,
so dim it first.

## WiFi

The example has an optional WiFi build: a station the app can scan with and join, the network and
time zone saved in encrypted NVS, and NTP keeping `Date.now()` on time. It is a build of its own,
layered on the defaults, because the WiFi stack needs internal RAM the board is short of:

```bash
idf.py --preset wifi build flash
```

Pass the same preset to every `idf.py` command for this build (`idf.py --preset wifi -p PORT monitor`,
`… menuconfig`); plain `idf.py` keeps building the default firmware. The NTP server is `CONFIG_ER_SNTP_SERVER`
(menuconfig, under **embedded-react: WiFi**; default `pool.ntp.org`), and SNTP resyncs hourly and
after every reconnection.

In the thermostat demo the settings sheet gains a **WI-FI** page (scan, pick a network, type its
password on the on-screen keyboard) and a **TIME ZONE** page, and the header clock sets itself.

**How it reaches the app.** `examples/esp32/common/network.c`, shared with the ESP32-P4 example, runs the
station and SNTP on their own tasks, and the frame loop calls `er_runtime_set_wall_clock()` and
`er_runtime_set_time_zone()` on each sync, so `Date.now()` is UTC and the `Date` getters read in the saved zone. `main/network_js.c` installs two objects into the JavaScript context through
`ErRuntimeConfig.install_host_globals`: `__erWifi` (`scan`, `networks`, `connect`, `forget`, `status`) and
`__erClock` (`utcOffsetMs`, `timeZone`, `setTimeZone`). Where they are absent (the simulator, other boards) the
app leaves the pages out. For host data of your own, write a [native module](../native-modules.md) instead: it
runs in both flows and on a mock in the simulator.

**What it costs**, measured with the thermostat idle: about 36 KB of internal RAM once WiFi is up,
which the WiFi build makes room for by cutting the main task stack from 64 to 36 KB (an app that
recurses deeper than the thermostat gets a JavaScript "stack overflow"; raise
`CONFIG_ESP_MAIN_TASK_STACK_SIZE` at the cost of WiFi's margin) and halving the `<Svg>` edge list to 1,024
edges (`ERUI_MAX_VECTOR_EDGES`; a drawing with more is not painted); about 615 KB of flash; and no
measurable change in frame time.

**The saved settings are encrypted**, password included, with a key in eFuse. **The first boot of the
WiFi build writes a random key into eFuse `BLOCK_KEY5`, and that is permanent.** It is the block the
S3 cannot use for flash encryption, so nothing is lost, and the block is read-protected. If KEY5
already holds a different key, WiFi does not start and the log says why;
`CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID` picks another block. To keep the settings in plain text and leave
the eFuses alone, set `CONFIG_NVS_ENCRYPTION=n` in `sdkconfig.defaults.wifi` before the first flash.

## Measuring

The example always draws a metrics panel in the bottom-right corner of the screen with this host's
own numbers: FPS, CPU load, free PSRAM, and internal RAM. Build with `idf.py -DER_BOARD_PERF_DETAIL=1` to
add the engine's frame instrumentation: last and worst frame times, the split between JavaScript, layout,
raster, and present, and the region the worst frame repainted. `main.c` closes each frame before the
pacing delay, so `FRM` is work time, the same basis as the CPU-load line.

```text
FPS 48                 host metrics
CPU 61%
PSRAM 3204K
IRAM 118K
FRM 18.4 PK 2013.1     frame time: last / worst, ms
J6.2 L0.3 R9.1 P2.4    last frame: JS, layout, raster, present
PK J1900 L12 R80 P9    the WORST frame's split: which subsystem to blame
PKDRT 800x40 32k       the WORST frame's repainted region (pairs with PK)
VEC 3/8 IMG 5/32       vector and image slots in use
```

[Performance](../performance.md) explains how to read it, and
[Engine internals](../../internals/engine-internals.md#frame-instrumentation) has the full line set
and the region policies a host can choose between.
