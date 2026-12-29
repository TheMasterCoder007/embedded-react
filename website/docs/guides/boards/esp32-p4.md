---
title: 'ESP32-P4'
description: 'Flow B on the Waveshare ESP32-P4-WIFI6-Touch-LCD-7B: a 1024×600 MIPI-DSI panel in 24-bit colour, two render cores, and Wi-Fi through its ESP32-C6.'
---

The ESP32-P4 example runs Flow B on a large panel: your JSX is compiled to a package on your computer, and the
runtime in the firmware checks it and runs it from flash. The panel runs in 24-bit color, both of the P4's cores
draw, and the board's ESP32-C6 gives the app Wi-Fi and the network time. The example project is at
[`examples/esp32/esp32-p4`](https://github.com/TheMasterCoder007/embedded-react/tree/master/examples/esp32/esp32-p4).

**Board:** Waveshare **ESP32-P4-WIFI6-Touch-LCD-7B**. An ESP32-P4 with 32 MB PSRAM and 32 MB flash, a 7" 1024×600
MIPI-DSI panel (EK79007), a GT911 capacitive touch controller on I²C, and an ESP32-C6 for Wi-Fi 6, reached over
SDIO.

```text
App.jsx  →  build --aot  →  app.erpkg  →  flash slot  →  Flow B runtime  →  C engine  →  esp32-dsi backend  →  MIPI-DSI panel
                                                                                ↑
                                                                           GT911 touch
```

## How it is put together

```text
main/main.c            host: rotation, panel, backend, touch, the package from its slot, Wi-Fi, frame loop
main/display.c         the MIPI-DSI panel (EK79007) and its backlight
main/touch.c           the GT911 touch controller
main/render_worker.c   the second core's render worker
main/fault_screen.c    the error screen's hold
main/hot_reload.c      the USB receiver (built only with -DER_BOARD_HOTRELOAD=1)
main/native_modules.c  the native module table
main/native_wifi.c     the wifi native module, over ../common/network.c
CMakeLists.txt         top-level IDF project; fetches embedded-react when copied out
partitions.csv         nvs, factory (4 MB) and two 13.9 MB package slots
sdkconfig.defaults     ESP32-P4, PSRAM, 32 MB quad I/O flash readable past 16 MB, a 60 KB main task stack
```

The panel and touch drivers come from the ESP Component Registry (`esp_lcd_ek79007`, `esp_lcd_touch_gt911`), as do
`esp_hosted` and `esp_wifi_remote` for the C6. Inside the repository the example uses the local engine, runtime,
and backend; copied out on its own, it fetches them from GitHub at a pinned tag.

## Build and flash

You need **ESP-IDF v6.1** installed and exported (`. $IDF_PATH/export.sh`). The first configure downloads the
registry components, so it needs a network once.

**1. Build and flash the firmware.** You do this once. Plug in the USB-C port the chip's USB-Serial-JTAG appears on
(`/dev/cu.usbmodem…` on a Mac), then:

```bash
cd examples/esp32/esp32-p4
idf.py set-target esp32p4          # first time only
idf.py -p PORT flash monitor       # Ctrl-] leaves the monitor
```

With no package installed, the first boot shows the error screen, saying so.

**2. Compile the app.** The thermostat demo picks its wide layout at 1024×600:

```bash
npx embedded-react build --aot      # → dist/app.erpkg
```

**3. Write it to the board.**

```bash
npx embedded-react flash --board esp32-p4 --port PORT
```

`flash` runs `esptool`, so run it from a shell with ESP-IDF exported. Each time you edit the JSX, repeat steps 2 and 3. The firmware doesn't change.

## Hot reload

A firmware built with `idf.py -DER_BOARD_HOTRELOAD=1 build flash` takes a new package over the same USB port on every
save, with the running app on screen until the new one is in:

```bash
npm i serialport                            # once: the optional native dependency for device upload
npx embedded-react dev --device PORT --aot
```

A package the board rejects shows the error screen until you tap it. It is off by default and meant for
development only; [Hot reload](../hot-reload.md#on-the-device-with-flow-b) explains how it works.

The DSI panel restarts its DMA each frame from an interrupt, and a flash write turns the cache off. The example
sets `CONFIG_LCD_DSI_ISR_CACHE_SAFE` so that interrupt still runs while a package is written; without it the panel
flickers blue on every flash and reload.

## Package slots

`partitions.csv` gives the firmware 4 MB and each of two [package slots](../../internals/flow-b-packages.md#package-slots),
`erb_a` and `erb_b`, 13.9 MB. `embedded-react flash` writes the one that isn't running, so the last good package stays
in flash. If the new one fails verification, the board shows the reason over the last good app for 10 seconds, or
until the panel is touched.

The slots reach past 16 MB, which the P4 reads as memory only with `CONFIG_BOOTLOADER_CACHE_32BIT_ADDR_QUAD_FLASH`.
ESP-IDF marks the option experimental and lists the flash chips it supports, this board's GD25Q256 among them. On a
board with another chip, check that list, or keep both slots below 16 MB. A build folder made before the option was
in `sdkconfig.defaults` needs its `sdkconfig` deleted, and the whole firmware flashed again.

The arena is 32 KB (`ER_BOARD_ARENA_BYTES` in `main/main.c`). The build prints what a package needs, and one that needs
more than the firmware reserves is rejected at boot, with both amounts on the error screen.

## The backend

`backends/esp32-dsi` draws **RGB888** straight into the panel's framebuffers, so gradients and shadows have no
16-bit banding and nothing is copied or converted to show a frame. The panel has three framebuffers (`num_fbs` in
`display.c`), so each frame goes into one that isn't on screen and the panel switches at vsync. The host calls
`er_esp32_dsi_backend_init(panel)` once and `er_esp32_dsi_present()` after each `er_commit()`.

The framebuffers are in PSRAM, and the CPU reaches them through a cache both cores share. That is what a frame
costs on this board: a full-screen change takes about 50 ms, a small one a few milliseconds. A rotated panel, or
one in RGB565, uses `backends/esp32-lcd` through `er_esp32_lcd_backend_init_dsi()` instead.

The engine's pools in `components/engine/CMakeLists.txt` are sized for the panel: 1024 nodes, shadows, gradients,
3D transforms, bilinear scaling, and the on-screen keyboard on. `ERUI_RENDER_WORKERS=2` splits each frame's raster
between the main task and a worker pinned to the other core (`main/render_worker.c`).

:::warning[Experimental]

Render workers may change in a minor release. See the [Stability policy](../../stability.md#experimental-surfaces).

:::

Large opaque fills and the copy between framebuffers go through the P4's PPA, its 2D accelerator, which writes
PSRAM several times faster than the CPU. `-DER_BACKEND_PPA=0` turns it off.

## Wi-Fi

The P4 has no radio of its own. The board's ESP32-C6 runs Espressif's `esp_hosted` firmware and the P4 reaches it
over SDIO through `esp_wifi_remote`, which offers the usual `esp_wifi` calls. The C6 is **2.4 GHz only**: a 5 GHz
network fails to join with reason 201, no network found.

`examples/esp32/common/network.c`, shared with the ESP32-S3's Wi-Fi build, runs the station and SNTP on their own
tasks. The network you join and the time zone are saved in NVS, in plain text on this board, and the board rejoins
at boot. Once SNTP syncs, the frame loop calls `erb_set_wall_clock()`, so `Date.now()` is UTC. The NTP server is
`CONFIG_ER_SNTP_SERVER` (menuconfig, under **embedded-react: Wi-Fi**; default `pool.ntp.org`).

## Native modules

`main/native_modules.c` registers the `wifi` [native module](../native-modules.md) of the boards' device package
(`examples/device`), from its generated header, and `main/native_wifi.c` implements it. It is optional in the
package, so an app checks `Wifi.available` and runs on boards without it.

| Member                                | What it does                                                              |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `scan()`                              | Starts a scan; each network arrives as a `network` event, then `scanDone` |
| `connect(ssid, password)`, `forget()` | Joins a network and saves it, or forgets the saved one                    |
| `status()`, `statusChanged`           | Whether it is idle, joining, connected or failed, why, and the network    |
| `setTimeZone(zone)`, `timeZone()`     | The saved time zone, as a POSIX TZ string                                 |
| `timeKnown()`, `utcOffsetSeconds()`   | Whether the clock has synced, and the zone's offset from UTC              |

The frame loop calls `native_modules_frame()`, which has the module post a status change and the scan's results as events. A post
the runtime can't take yet is tried again next frame.

In the thermostat demo the settings sheet gains a **WI-FI** page (scan, pick a network, type its password on the
on-screen keyboard) and a **TIME ZONE** page. The header shows the local time and date once the clock has
synced.

## Power

The frame loop skips `er_commit()` on a frame with nothing to draw (`erb_next_frame_ms()`). It still wakes every
frame to poll the touch controller and tick the app's timers. The GT911's interrupt line is not wired on this
board, so the loop cannot sleep for longer:
[Sleeping between frames](../../api/c-engine.md#sleeping-between-frames). The backlight draws far more than an
idle loop, so dim it first.

## Things to know

- **The DSI PHY's power** comes from the P4's LDO channel 3 at 2.5 V; `display.c` turns it on before the panel.
- **The backlight** is GPIO 32, active low, dimmed through LEDC. It stays dark until the first frame is drawn.
- **The touch layer is turned 180°** from the panel, so `touch.c` mirrors both axes. The GT911 answers at `0x5D`
  or `0x14`; `touch.c` tries both. If touch fails to start, the app runs without input.
- **PSRAM for the engine's static data.** The engine's large pools are placed in PSRAM by
  `components/engine/linker_psram.lf`. The fragment defines its own scheme rather than using `extram_bss`, which
  only `esp_wifi`'s fragment defines.
- **The main component's requirements.** `main/CMakeLists.txt` lists every component it uses in `PRIV_REQUIRES`;
  once a list is given, ESP-IDF no longer adds the others.

## Pinout

| Bus                 | GPIO                                     |
| ------------------- | ---------------------------------------- |
| Display, MIPI-DSI   | 2 DSI data lanes, reset 33, backlight 32 |
| Touch, GT911 on I²C | SDA 7, SCL 8                             |
| C6 over SDIO        | CLK 18, CMD 19, D0–D3 14–17, reset 54    |

## Outside the repository

Copy the example folder out on its own and `idf.py build` fetches the engine, the Flow B runtime, the esp32-dsi
backend, and the shared Wi-Fi code from GitHub at the tag in `CMakeLists.txt`. Flow B needs no QuickJS. The engine
and the runtime are also on the ESP-IDF Component Registry ([Installation](../../getting-started/installation.mdx)
has the command), but the backend is not, so the example uses `FetchContent`, which covers all of them.

The tag has to be a release that includes this example. Until one is out, build the example inside the repository.
