---
title: 'ESP32-S3'
description: 'The Waveshare ESP32-S3-Touch-LCD-7 in either flow: one example project for Flow B and one for Flow A, each with Wi-Fi. Build the firmware once, then flash your app to a package slot.'
---

The ESP32-S3 has one example project for each flow, since a firmware supports one or the other:

| Project                                                                                                                | Flow           | What runs the app                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | -------------- | ----------------------------------------------------------------------------- |
| [`examples/esp32/esp32-s3b`](https://github.com/TheMasterCoder007/embedded-react/tree/master/examples/esp32/esp32-s3b) | B, recommended | The Flow B runtime runs a compiled package. No JavaScript engine and no heap. |
| [`examples/esp32/esp32-s3a`](https://github.com/TheMasterCoder007/embedded-react/tree/master/examples/esp32/esp32-s3a) | A              | A React reconciler on QuickJS, with the JavaScript heap in PSRAM.             |

Both are written to be copied out and adapted, and [The two flows](../../concepts/two-flows.md) says how to choose.

**Board:** Waveshare **ESP32-S3-Touch-LCD-7**. A 7" 800×480 RGB-parallel IPS panel, 8 MB octal
PSRAM, 16 MB flash, a GT911 capacitive touch controller on I²C, and a CH422G I²C expander that drives
the panel's reset, backlight, and touch-reset lines. Two USB-C ports: "UART" (a CH343 bridge) and "USB" (the chip's
native USB, which carries the logs, hot reload and the built-in JTAG).

## How it is put together

The firmware and your app are **two independent artifacts**. The firmware brings up the panel, the touch
controller and Wi-Fi, then loads the app (`app.erpkg`) from the newer of two
[package slots](../../internals/flow-b-packages.md#package-slots) in flash, verified before it runs. Its images and
fonts are read in place from the slot. To ship a new UI you write the other slot; the firmware is untouched, and
the last app stays as a fallback.

Both projects have the same layout. Each file in `main/` does one job:

```text
CMakeLists.txt          top-level IDF project; uses the local checkout, or fetches embedded-react when copied out
sdkconfig.defaults      ESP32-S3, octal PSRAM, 16 MB quad I/O flash, the main task stack, Wi-Fi's RAM settings
partitions.csv          factory (3 MB) and the two package slots, erb_a and erb_b (about 6.5 MB each)
main/
  main.c                host: rotation, panel, backend, touch, the app from its slot, Wi-Fi, frame loop
  display.c             the RGB panel and its backlight
  io_expander.c         the CH422G and the I2C bus it shares with the touch controller
  touch.c               the GT911 touch controller
  render_worker.c       the second core's render worker
  fault_screen.c        the error screen's hold, and the fault the last reset came from
  hot_reload.c          the USB receiver (built only with -DER_BOARD_HOTRELOAD=1)
  native_modules.c      the native module table
  native_chip.c         the `chip` and `thermometer` modules
  Kconfig.projbuild     the NTP server
components/             CMakeLists-only wrappers that compile the engine, the flow's runtime and the backend
```

The Flow B project adds `main/native_wifi.c`, the `wifi` native module, and a `debug` build with VS Code files.
The Flow A project adds `main/js_heap.c` (QuickJS's allocator in PSRAM), `main/network_js.c` (Wi-Fi as JavaScript
globals), `main/perf_overlay.c` and `main/perf_trace.c` (the on-panel metrics), `main/headless_backend.c` (a
backend that draws nothing, for when the panel fails) and components for QuickJS and its bridge.

Dependencies are pulled by CMake `FetchContent` at configure time, nothing is vendored. Inside the
repository an example uses the local engine and runtime; copied out on its own, it fetches them from
GitHub at a pinned tag. The two projects share `partitions.csv`, so a board can change flows without moving its
slots, and `npx embedded-react flash --board esp32-s3` writes either.

## Flow B

You need **ESP-IDF v6.1** installed and exported (`. $IDF_PATH/export.sh`). The first configure downloads the
dependencies, so it needs `git` and a network once.

```bash
cd examples/esp32/esp32-s3b
idf.py set-target esp32s3
idf.py build flash monitor      # picks the port automatically, or pass -p PORT
```

With no package installed, the first boot shows the error screen, saying so. Then, from your own project (a
`create-embedded-react` scaffold or anything that depends on `embedded-react`):

```bash
npx embedded-react build --aot                            # → dist/app.erpkg
npx embedded-react flash --board esp32-s3 --port PORT
```

`flash` runs ESP-IDF's `esptool`, writes the slot that isn't running, and resets the board into your app. The last
good package stays until a new one passes verification. From now on, only this step is needed for a UI change. The
thermostat demo picks its wide layout at 800×480.

A hang resets the board (`CONFIG_ESP_TASK_WDT_PANIC`), and the next boot shows the fault on the error screen. To
check that, add `-DER_BOARD_CRASH_TEST=1` to the build for a panic 5 seconds after boot, or `=2` for a hang. Each
shows the error screen after the reset, naming the fault, then the app comes back and it happens again. `=3`
panics when an app calls `Chip.freeMemory()`, to check a debugger's stop in a call the app made. After a panic the
log has a `fault record:` line, which `npx embedded-react decode-fault` traces with the firmware's ELF.

### Debug an app on F5

`CMakePresets.json` names two builds: `default` in `build/`, and `debug` in `build-debug/`, which is the firmware
with the [debugger's hook](../debugging.md#what-it-needs) (`idf.py --preset debug build flash`). Pass the same
`--preset` to every `idf.py` command for that build.

In VS Code, open `examples/esp32/esp32-s3b` and press F5: it builds the `debug` firmware and the thermostat demo,
flashes what changed, and attaches over the chip's built-in JTAG. A breakpoint in `demos/thermostat/App.jsx` then
stops the board. See [The board examples](../debugging.md#the-board-examples) for what it needs.

## Flow A

```bash
cd examples/esp32/esp32-s3a
idf.py set-target esp32s3
idf.py build flash monitor
```

With no app installed, the panel shows **"No app installed"**. That is the firmware working. Then, from your own
project:

```bash
npx embedded-react build                                  # → dist/app.erpkg
npx embedded-react flash --board esp32-s3 --port PORT
```

The log should read roughly:

```text
I (xxx) TOUCH: GT911 found: '911 '
I (xxx) MAIN: app running from slot a; slot b is staging
I (xxx) JS: React mounted at 800x480
```

`React mounted` plus a lit panel is the win. If the app is missing or rejected, the panel says
why (`No app installed`, `Couldn't load the app: <reason>`). A newer app that fails is given up on, and the one
before it runs, as in Flow B. If the panel itself fails to initialise,
the host falls back to a headless backend so the JavaScript side still runs and logs.

Inside the repository, `cd packages/embedded-react && npm run pack` packs one of the demos instead
(`npm run pack -- watch-face` picks another), and the container lands in
`packages/embedded-react/dist/app.erpkg`, for `npx embedded-react flash dist/app.erpkg --board esp32-s3`.

QuickJS-ng is always fetched, pinned to `v0.15.0`, and that pin matters: bytecode is specific to the QuickJS
version, and the loader rejects a container built for another.

:::info[Why FetchContent and not the component registry]
Flow A needs QuickJS, which is a plain CMake project rather than an ESP-IDF component, so
`idf.py add-dependency` cannot manage it. `FetchContent` pulls the engine, the bridge, and QuickJS
together. The registry holds the engine and the Flow B runtime, but not the bridge or the display backend; see
[Installation](../../getting-started/installation.mdx).
:::

## Changing flows

Switching a board from one project to the other leaves the other flow's app in a slot. Each firmware passes over
the other's without touching it, and runs its own from the other slot if it is there. The next save or `flash`
writes over the other flow's app first.

## Native modules

Both projects register the same [native modules](../native-modules.md), from the boards' device package
(`examples/device`), with a table built from its generated headers:

- `chip` and `thermometer` (`main/native_chip.c`): the chip's name, free internal RAM, a once-a-second event that
  drives the watch face demo's clock, and the chip's temperature sensor, read when the app asks and posted from
  the frame loop.
- `storage` (`examples/esp32/common/storage_nvs.c`): an app's [saved data](../saved-data.md), kept in NVS.
- `wifi` (`main/native_wifi.c`, Flow B only): see [WiFi](#wifi).

## Hot reload over USB

A firmware built with `idf.py -DER_BOARD_HOTRELOAD=1 build flash` accepts a fresh app over the board's
**native USB** port on every save. Plug in the USB port, then from your project:

```bash
npm i serialport                       # once: the optional native dependency for device upload
npx embedded-react dev --device --aot  # Flow B; leave --aot out for Flow A
```

In Flow B each save sends a package to the slot that isn't running. In Flow A the running UI stays on screen
until the new one is in, with component state preserved: a save that changes only code runs from RAM and is kept
in the other slot, a short write; one that changes the assets goes into that slot whole. The backlight is off
while flash is written, since the RGB panel can't keep scanning through a write.

It is off by default and meant for development only; a release firmware should be built without it.
[Hot reload](../hot-reload.md) explains how it works and what it costs.

Two board-specific things make the native USB port work, both already wired up here: the console is
bound to USB-Serial-JTAG (`CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y`), which is what installs the driver
the receiver reads from, and the CH422G's USB select line is driven low in `main/io_expander.c`, because the
native USB pins are muxed with a CAN transceiver and the port never enumerates until the firmware
selects USB. If you adapt an example to a board with the same expander, keep that line.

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

Both examples ask the panel for three framebuffers at every rotation (`LCD_FRAMEBUFFERS` in
`main/display.c`). Each frame goes into one that isn't on screen and the panel switches to it at vsync, so a
node that slides is never shown half drawn. With one framebuffer each frame lands in the one being
scanned out, and a moving node jerks and tears. An 800×480 RGB565 framebuffer is 750 KB of PSRAM. At
rotation 0 the examples use three, 750 KB more than one framebuffer and the canonical one. A rotated
panel keeps the canonical framebuffer as well, four in all, 1.5 MB more. Three framebuffers cost no
frame rate at rotation 0: dragging the thermostat dial in Flow A runs at about 47 fps with three or with
one.

For a board with no PSRAM to spare for two or three framebuffers, build with `-DER_BACKEND_BANDED=1`. The
panel is made with one framebuffer, and the engine draws each change through a band of
`ER_BACKEND_BANDED_ROWS` rows (60 by default) in internal RAM, in strips as wide as the change, which the
backend copies into the framebuffer. The band takes 2 bytes a pixel: 96 KB for 60 rows at 800 wide. It comes
from the heap, with fewer rows when no block is that large; `-DER_BACKEND_BANDED_WIDTH=800` makes it a static
buffer instead. A scroll still moves the pixels already in the framebuffer. Banded mode needs an RGB565
panel at rotation 0. Strips land in the framebuffer being scanned out and nothing waits for the panel's
refresh, so a moving node can tear, as on any panel with no memory of its own. The Flow A example's
on-panel metrics are drawn over whenever the app repaints under them.

To mount the panel turned, set `ER_BOARD_ROTATION` (0, 90, 180, or 270) in `main/CMakeLists.txt`. The
host hands it to `er_set_display_rotation()` before the backend comes up; the backend reads it from the
engine and turns each region onto the panel with `er_rotate_copy()`, and the touch driver passes its
points through as read. At 90 and 270 the app runs at 480×800.

## Adapting an example to another board

Three files are board-specific: `main/display.c`, `main/touch.c` and `main/io_expander.c` bring up _this_ panel,
touch controller and expander. The render backend (`components/esp32-lcd-backend`, which is `backends/esp32-lcd`)
pushes pixels through an `esp_lcd` panel handle.

- For another **RGB or I80 parallel** panel, keep the backend and rewrite those files for your panel
  and touch chip.
- For an **SPI** panel (ILI9341, ST7789, and the like), swap the backend for `backends/esp32-spi-lcd`,
  the banded RGB565 backend the CYD example uses.

## Things to know

- **The host must present.** `er_commit()` paints into the backend's framebuffer and nothing more;
  `main.c` calls `er_esp32_lcd_present()` after each commit to flush the dirty region to the panel.
  Forget it and the screen stays black with a working panel.
- **Panel timings** (porches, pixel clock) and the data-pin to colour-channel map live in
  `main/display.c`. A shifted or rolling image means porch or clock; swapped red and blue means byte order.
- **The CH422G expander** drives the backlight, LCD-reset, and touch-reset lines from `main/io_expander.c`. If
  the backlight stays off, the mode byte and the outputs there are what to check.
- **The GT911** shares the expander's I²C bus; taps in the wrong place usually mean an axis swap.
- **Task stack.** In Flow A, QuickJS and the reconciler recurse deeply; the main task stack is 36 KB, and the
  JavaScript stack limit is set to three quarters of it. A JS "stack overflow" or a FreeRTOS stack
  panic means raise it, at the cost of [Wi-Fi's margin](#wifi). Flow B's is 32 KB, for the render recursion.
- **PSRAM and flash speed.** The defaults run octal PSRAM and flash at 120 MHz, an experimental
  IDF feature that dual-core rendering needs. Flash above 80 MHz depends on the flash chip, so on
  another board drop both to 80 MHz if it fails to boot. A quad-PSRAM board needs
  `CONFIG_SPIRAM_MODE_QUAD`.
- **Flash, PSRAM, and the panel share one bus.** The panel is refilled from PSRAM all the time, and an
  image read from flash holds the bus while it repaints, so a large one can starve the refill, and the
  picture shakes. The flash runs in quad I/O (`main/display.c` refuses a build in DIO), and full-screen art
  should be baked with the asset pipeline's `format: 'rgb565'` option, which halves what each repaint
  reads; an 800×480 background in the default ARGB8888 shakes the panel for a moment each time it is
  drawn.
- **Flow A's first boot pauses** while the bytecode loader reads about 940 KB; that is not a hang.
- **The package slots** are found by their labels, `erb_a` and `erb_b`; keep the labels if you resize them, and
  size each at or above your `.erpkg` plus 4 KB (about 6.5 MB by default).
- **The QuickJS pin**, in Flow A. The tag the top-level `CMakeLists.txt` fetches must match the one the bridge
  builds against and the version stamped into the `.erpkg`; a mismatch is rejected with a panel. Bump
  them together.

## Power

The frame loop skips `er_commit()` on a frame with nothing to draw (`erb_next_frame_ms()` in Flow B, `er_runtime_next_frame_ms()` in Flow A). It still wakes every
frame to poll the touch controller and tick the app's timers. To sleep for longer, wake on the touch controller's
interrupt line and wait for the time the call returns:
[Sleeping between frames](../../api/c-engine.md#sleeping-between-frames). The backlight draws far more than an idle loop,
so dim it first.

## WiFi

Both projects start Wi-Fi by default: a station the app can scan with and join, the network and
time zone saved in encrypted NVS, and NTP keeping `Date.now()` on time. The NTP server is `CONFIG_ER_SNTP_SERVER`
(menuconfig, under **embedded-react: Wi-Fi**; default `pool.ntp.org`), and SNTP resyncs hourly and
after every reconnection.

In the thermostat demo the settings sheet has a **WI-FI** page (scan, pick a network, type its
password on the on-screen keyboard) and a **TIME ZONE** page, and the header clock sets itself.

**How it reaches the app.** `examples/esp32/common/network.c`, shared with the ESP32-P4 example, runs the
station and SNTP on their own tasks, and the frame loop hands the app the wall clock and the time zone, so
`Date.now()` is UTC and the `Date` getters read in the saved zone.

- In Flow B, `main/native_wifi.c` is the `wifi` [native module](../native-modules.md) of the boards' device
  package: `scan`, `connect`, `forget`, `status`, `setTimeZone` and the rest as calls, and the networks a scan
  found and each status change as events. The simulator runs the same app on the module's mock.
- In Flow A, `main/network_js.c` installs two objects into the JavaScript context through
  `ErRuntimeConfig.install_host_globals`: `__erWifi` (`scan`, `networks`, `connect`, `forget`, `status`) and
  `__erClock` (`utcOffsetMs`, `timeZone`, `setTimeZone`). Where they are absent (the simulator, other boards) the
  app leaves the pages out. For host data of your own, write a native module instead: it runs in both flows and on
  a mock in the simulator.

**What it costs**, measured in Flow A with the thermostat idle: about 36 KB of internal RAM once Wi-Fi is up,
about 615 KB of flash, and no measurable change in frame time. This board has little internal RAM to spare, since
the panel's DMA buffers and the engine's hot pools hold it, so both projects are sized around Wi-Fi:

- The main task stack is 36 KB in Flow A and 32 KB in Flow B (`CONFIG_ESP_MAIN_TASK_STACK_SIZE`). A Flow A app
  that recurses deeper than the thermostat gets a JavaScript "stack overflow"; raise it at the cost of Wi-Fi's
  margin.
- The `<Svg>` edge list is 1,024 edges, half the profile's (`ERUI_MAX_VECTOR_EDGES` in
  `components/engine/CMakeLists.txt`; a drawing with more is not painted).
- Wi-Fi and lwIP allocate from PSRAM first, with few static buffers and no aggregation (`sdkconfig.defaults`).
- The render worker's stack, the QuickJS bridge's tables in Flow A and the package verifier's tables in Flow B are
  in PSRAM.

A firmware that needs no Wi-Fi can leave `network_start()` out of `main.c` and give that RAM back to the stack
and the edge list.

With Wi-Fi up, about 22 KB of internal RAM is free. A firmware that needs more for its own code can move the
engine's hot pools to PSRAM, one flag each (`examples/esp32/common/engine_psram.cmake`):

| Flag                         | Moves to PSRAM                                             | Frees | Costs                                                  |
| ---------------------------- | ---------------------------------------------------------- | ----- | ------------------------------------------------------ |
| `-DER_BOARD_PSRAM_VECTOR=1`  | The `<Svg>` rasterizer's lists, and the edge list is 2,048 | 82 KB | 3 to 7% on an `<Svg>` that is rasterized again         |
| `-DER_BOARD_PSRAM_ARC=1`     | The `Dial`'s span cache and rows                           | 12 KB | About 1% on a sweeping `Dial`                          |
| `-DER_BOARD_PSRAM_SCRATCH=1` | The opacity strips                                         | 64 KB | Up to 70% on a large translucent group that is redrawn |

[Memory](../memory.md#internal-ram-beside-external-ram) has the timings.

**The saved settings are encrypted**, password included, with a key in eFuse. **The first boot
writes a random key into eFuse `BLOCK_KEY5`, and that is permanent.** It is the block the
S3 cannot use for flash encryption, so nothing is lost, and the block is read-protected. If KEY5
already holds a different key, Wi-Fi does not start and the log says why;
`CONFIG_NVS_SEC_HMAC_EFUSE_KEY_ID` picks another block. To keep the settings in plain text and leave
the eFuses alone, set `CONFIG_NVS_ENCRYPTION=n` in `sdkconfig.defaults` before the first flash.

## Measuring

The Flow A example always draws a metrics panel in the bottom-right corner of the screen with this host's
own numbers: FPS, CPU load, free PSRAM, and internal RAM. Build with `idf.py -DER_BOARD_PERF_DETAIL=1` to
add the engine's frame instrumentation: last and worst frame times, the split between JavaScript, layout,
raster, and present, and the region the worst frame repainted. `main/perf_overlay.c` formats the host's lines and `main.c` closes each frame before the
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
