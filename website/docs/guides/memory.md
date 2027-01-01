---
title: 'Memory'
description: "The engine's compile-time pools, the Flow B runtime's limits, the JavaScript heap in Flow A, and how the board examples were sized to fit."
---

Everything the engine needs is allocated before the first frame, sized by compile-time flags, and
nothing is allocated while rendering. That makes a board's memory budget a list of numbers you
choose rather than a thing you discover under load. This page is the list.

Flow B adds no heap to the list, and its build prints what an app needs of the limits it can count
([Sizing from the build](#sizing-from-the-build)). The framebuffer, the stacks and what the firmware itself
uses are still yours to add up. Flow A adds a JavaScript heap, which is [sized apart](#flow-a-the-javascript-heap)
and needs external RAM on a microcontroller.

## Flag names

A flag's prefix says which layer reads it:

| Prefix        | Layer                     | Set where                                 |
| ------------- | ------------------------- | ----------------------------------------- |
| `ERUI_`       | The engine                | The firmware build                        |
| `ERB_`        | The Flow B runtime        | The firmware build                        |
| `ER_BACKEND_` | A display backend         | The firmware build                        |
| `ER_BRIDGE_`  | The QuickJS bridge        | The firmware build                        |
| `ER_BOARD_`   | An example's own firmware | The firmware build                        |
| `ER_AOT_`     | The Flow B compiler       | The environment of `npm run aot` or `dev` |

Every firmware flag is set the same way, by name: `-D<FLAG>=<value>` when CMake configures (`idf.py
-D<FLAG>=<value>` on ESP-IDF), or `set(<FLAG> <value>)` before the engine is added. A build with no
CMake, such as PlatformIO, passes the same name as a compile definition. In a name that has
`MAX`, it comes first after the prefix. The example firmwares take a flag the same way: one set with `-D`
wins over the value the board's build files give it.

## The engine's pools

Every build picks a **profile**, which sizes every pool for a class of board;
a build that names none stops with an error listing them. Any flag you set yourself wins over the
profile's value.

| Profile     | For                                                               | Select with                                               | Static RAM, features off | With `ERUI_TRANSFORMS=FULL` |
| ----------- | ----------------------------------------------------------------- | --------------------------------------------------------- | ------------------------ | --------------------------- |
| `MCU`       | Boards with no external RAM: RP2040, a plain ESP32                | `-DERUI_PROFILE=MCU`, or `ERUI_PROFILE_MCU=1`             | 70 KB                    | 70 KB                       |
| `MCU_PSRAM` | External RAM for the big pools: ESP32-S3, ESP32-P4, STM32 + SDRAM | `-DERUI_PROFILE=MCU_PSRAM`, or `ERUI_PROFILE_MCU_PSRAM=1` | 0.7 MB                   | 0.9 MB                      |
| `DESKTOP`   | The simulators, Linux and Raspberry Pi-class boards               | `-DERUI_PROFILE=DESKTOP`, or `ERUI_PROFILE_DESKTOP=1`     | 12.4 MB                  | 13.4 MB                     |

The RAM figures are the engine's `.bss` on a 32-bit Arm build, before the framebuffer, the
runtime and your app. On `MCU` most of it is the node pool (about 0.7 KB a node) and the vector
rasterizer's scratch. A node holds no text: a `<Text>` points at its string, which stays in the package
(Flow B) or in the JS heap (Flow A). A profile sets pool sizes only: features such as shadows, gradients and
full transforms stay off until you turn them on. `engine/include/er_pools.h` holds the values.

| Flag                                                            | `MCU`    | `MCU_PSRAM` | `DESKTOP` | What it sizes                                                                                                                                       |
| --------------------------------------------------------------- | -------- | ----------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERUI_MAX_NODES`                                                | 32       | 512         | 1024      | The scene-graph node pool. Every `<View>`, `<Text>` and shape is one node, and a hidden page keeps its nodes                                        |
| `ERUI_MAX_TEXT_INPUTS`                                          | 2        | 8           | 32        | `<TextInput>` nodes at once; each holds its text, 257 bytes. Past it a TextInput is not created, and Flow B refuses the package                     |
| `ERUI_SCRATCH_WIDTH`, `ERUI_SCRATCH_HEIGHT`                     | 8, 8     | 800, 240    | 512, 512  | The offscreen buffer for opacity groups, transforms and shadows: the largest node that can fade or rotate. `W × H × 4` bytes per strip              |
| `ERUI_MAX_OPACITY_DEPTH`                                        | 1        | 2           | 8         | Nested translucent groups, one strip each; Flow B refuses a package that nests deeper                                                               |
| `ERUI_SCRATCH_BAND_HEIGHT`                                      | 8        | 10          | 512       | Strip height; shrink it to render tall fades in more, smaller passes                                                                                |
| `ERUI_TRANSFORM_WIDTH`, `ERUI_TRANSFORM_HEIGHT`                 | 8, 8     | 240, 240    | 512, 512  | The transform source, which cannot be banded; only `ERUI_TRANSFORMS=FULL` uses it. Most `<Svg>` and `<Image>` nodes skip it; Flow B checks it       |
| `ERUI_MAX_IMAGE_ROW_PIXELS`                                     | 240      | 800         | 4096      | The row buffer images and gradients are drawn through; a wider row takes more passes                                                                |
| `ERUI_MAX_DAMAGE_RECTS`                                         | 4        | 16          | 16        | Disjoint dirty rectangles per commit; 4 → 16 costs about 1.1 KB                                                                                     |
| `ERUI_MAX_ANIMATIONS`, `_ANIMATION_VALUES`, `_ANIMATION_GROUPS` | 16, 8, 4 | 64, 16, 8   | 64, 64, 8 | Running animations, animated values and parallel or sequence groups                                                                                 |
| `ERUI_MAX_VALUE_BINDINGS`                                       | 4        | 4           | 16        | Node properties one animated value drives at once, 88 bytes each for every value in the pool. Past it a binding is refused and its node stays still |
| `ERUI_MAX_IMAGE_REGISTRY`                                       | 8        | 128         | 128       | Registered images, about 80 bytes each. Past the limit an image is refused and does not draw, so keep it at or above the asset count                |
| `ERUI_MAX_FONT_FAMILIES`, `ERUI_MAX_FONT_SIZES`                 | 8, 16    | 16, 64      | 32, 128   | Imported fonts registered at once, and the sizes of each. A font takes 36 bytes, plus 4 for each size it can hold                                   |
| `ERUI_FONT_POOL_BYTES`                                          | 0        | 0           | 1 MB      | A static pool for fonts loaded at runtime; 0 disables `er_font_load`                                                                                |

Flags no profile sets:

| Flag                                                                         | Default                  | What it sizes                                                                                                           |
| ---------------------------------------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `ERUI_FADE_CACHE_WIDTH`, `ERUI_FADE_CACHE_HEIGHT`                            | 0 (off)                  | Caches a translucent subtree during a pure opacity animation, roughly doubling fade frame rates; put it in external RAM |
| `ERUI_SHADOWS`, `ERUI_3D_TRANSFORMS`, `ERUI_GRADIENT`, `ERUI_BILINEAR_SCALE` | off                      | Features that cost code and scratch; off is free                                                                        |
| `ERUI_GRADIENT_RADIAL`, `ERUI_GRADIENT_CONIC`                                | off                      | Radial and conic gradients, on top of `ERUI_GRADIENT`                                                                   |
| `ERUI_TRANSFORMS`                                                            | `TRANSLATE_ONLY`         | `FULL` adds scale, rotate and skew, drawn through the transform source                                                  |
| `ERUI_ONSCREEN_KEYBOARD`                                                     | off                      | The built-in keyboard for `<TextInput>`                                                                                 |
| `ERUI_BORDER_AA`, `ERUI_OCCLUSION_CULLING`                                   | on                       | Smooth rounded corners, and skipping layers an opaque node covers                                                       |
| `ERUI_RENDER_WORKERS`                                                        | 1                        | Experimental. Render workers; each one past the first adds its own scratch buffers                                      |
| `ERUI_MAX_DISPLAY_BUFFERS`                                                   | 4                        | Framebuffers a page-flipping backend may cycle through, one damage record each                                          |
| `ERUI_MAX_LAYOUT_ANIMATIONS`                                                 | 16                       | Layout animations running at once                                                                                       |
| `ERUI_MAX_GROUP_ENTRIES`                                                     | 8                        | Animations in one parallel or sequence group                                                                            |
| `ERUI_MAX_CLIP_DEPTH`                                                        | 8                        | Clips nested inside one another                                                                                         |
| `ERUI_ERROR_SCREEN_LINE_BYTES`, `ERUI_ERROR_SCREEN_DETAIL_BYTES`             | 128, 512                 | The longest line and detail the error screen keeps                                                                      |
| `ERUI_FAULT_STACK_WORDS`                                                     | 32                       | Words of the stack a fault record keeps                                                                                 |
| `ERUI_CORTEX_M_FAULT_STACK_BYTES`                                            | 256                      | The Cortex-M fault handler's own stack                                                                                  |
| `ERUI_DIAGNOSTICS`                                                           | 1 in release, 2 in debug | How much the engine reports: 0 compiles its messages out                                                                |
| `ERUI_PERF_OVERLAY`, `ERUI_PERF_STATS`                                       | off                      | The [perf overlay and frame timing](./performance.md#measuring-on-the-device)                                           |
| `ERUI_LAYOUT_VERIFY`                                                         | off                      | Tests only: checks each subtree layout pass against a whole one                                                         |

The vector rasterizer has its own pools. The examples keep them in internal RAM on a board with external RAM;
[Internal RAM beside external RAM](#internal-ram-beside-external-ram) has what moving them costs.

| Flag                                              | `MCU`    | `MCU_PSRAM` | `DESKTOP`  | Bounds                                                                                                         |
| ------------------------------------------------- | -------- | ----------- | ---------- | -------------------------------------------------------------------------------------------------------------- |
| `ERUI_MAX_VECTOR_NODES`                           | 2        | 8           | 64         | `<Svg>` nodes with geometry at once                                                                            |
| `ERUI_MAX_VECTOR_PAINTS`                          | 16       | 16          | 128        | Shapes per `<Svg>`                                                                                             |
| `ERUI_MAX_VECTOR_TAPE`                            | 256      | 1024        | 8192       | Drawing instructions stored per `<Svg>`, in floats                                                             |
| `ERUI_MAX_VECTOR_GRADIENTS`                       | 2        | 8           | 128        | Gradients per `<Svg>`                                                                                          |
| `ERUI_MAX_VECTOR_POINTS`, `ERUI_MAX_VECTOR_EDGES` | 256, 512 | 2048, 2048  | 4096, 4096 | Flattened points, and edges, in one shape                                                                      |
| `ERUI_MAX_VECTOR_SUBPATHS`                        | 8        | 256         | 1024       | Contours and holes in one shape                                                                                |
| `ERUI_MAX_VECTOR_ROW`                             | 240      | 1024        | 4096       | The widest vector node, in pixels                                                                              |
| `ERUI_VECTOR_MASK_EDGES`                          | 64       | 512         | 512        | Edges of the clips and masks on one shape; 0 compiles them out                                                 |
| `ERUI_VECTOR_CACHE_NODES`                         | 0        | 2           | 2          | Static `<Svg>`s that keep their edges and coverage between frames, about 135 KB each; 0 compiles the cache out |
| `ERUI_VECTOR_CACHE_RUN_BYTES`                     | 0        | 49152       | 49152      | Coverage each cached `<Svg>` keeps, so redrawing it skips the rasterizer; 0 keeps edges only                   |
| `ERUI_MAX_ARC_RADIUS`, `ERUI_ARC_SPAN_CACHE`      | 255, 8   | 255, 8      | 255, 8     | The arc widget's shared span cache, about 4 KB                                                                 |

Vector flags no profile sets:

| Flag                                                  | Default  | What it sizes                                                            |
| ----------------------------------------------------- | -------- | ------------------------------------------------------------------------ |
| `ERUI_VECTOR_CACHE_EDGES`, `ERUI_VECTOR_CACHE_PASSES` | 4096, 48 | Edges and rasterize passes each cached `<Svg>` keeps                     |
| `ERUI_VECTOR_GRAD_LUT`                                | 256      | Colours in a gradient's lookup table, 1 KB at 256                        |
| `ERUI_VECTOR_SORT_BUCKETS`                            | 256      | Buckets in the edge sort                                                 |
| `ERUI_VECTOR_ANALYTIC_ARC`                            | 1        | Draws arc-shaped paths through the arc widget's code; 0 tessellates them |

Widths are in the app's frame. On a panel mounted at 90 or 270 (`er_set_display_rotation()`), a
screen-wide node is as wide as the panel is tall. A board that rotates while the app runs sizes
`ERUI_SCRATCH_WIDTH`, `ERUI_MAX_IMAGE_ROW_PIXELS` and `ERUI_MAX_VECTOR_ROW` for the panel's longer
side, since the app is that wide in one of its two orientations.

Turn the perf overlay on and its `VEC n/8 IMG n/128` line shows the pools filling; a screen missing an
asset reads as a full image pool.

## Internal RAM beside external RAM

On a board with PSRAM or SDRAM the firmware's linker placement decides which pools stay in internal RAM.
External RAM sits behind a cache, so a pool is slow there only when a frame reads and writes more of it than
the cache holds. Timed on the ESP32-S3 example (800×480, both cores drawing), render time of a frame:

| Pool                                 | Size  | In internal RAM | In PSRAM | Scene                                  |
| ------------------------------------ | ----- | --------------- | -------- | -------------------------------------- |
| Opacity strips (`scratch_pool.c`)    | 64 KB | 18.5 ms         | 31.2 ms  | A 760×440 translucent group, redrawn   |
|                                      |       | 5.3 ms          | 8.4 ms   | A 320×200 translucent group, redrawn   |
| Vector lists and rows (`vector.c`)   | 82 KB | 113.9 ms        | 116.7 ms | A 420×420 `<Svg>`, rasterized again    |
|                                      |       | 468.7 ms        | 500.0 ms | The same with 1,024 edges in one shape |
| Arc span cache and rows (`arc.c`)    | 12 KB | 11.4 ms         | 11.5 ms  | Twelve `<Dial>`s sweeping              |
| The ESP32 panel backend's blend rows | 12 KB | 18.4 ms         | 19.4 ms  | The 760×440 translucent group          |

The node pool, the transform source, the fade cache, each `<Svg>`'s stored drawing and its cache are in
external RAM on every example.

The ESP32-S3 examples keep all four internal, and take a flag to move each of the three large ones
(`examples/esp32/common/engine_psram.cmake`):

| Flag                       | What it moves to PSRAM                 | Internal RAM freed |
| -------------------------- | -------------------------------------- | ------------------ |
| `ER_BOARD_PSRAM_SCRATCH=1` | The opacity strips                     | 64 KB              |
| `ER_BOARD_PSRAM_VECTOR=1`  | The vector rasterizer's lists and rows | 82 KB              |
| `ER_BOARD_PSRAM_ARC=1`     | The arc widget's span cache and rows   | 12 KB              |

Free internal RAM once the app is running:

| Board     | Profile     | Build                                              | Free internal RAM |
| --------- | ----------- | -------------------------------------------------- | ----------------- |
| ESP32-S3  | `MCU_PSRAM` | The defaults, Wi-Fi up                             | 22 KB             |
| ESP32-S3  | `MCU_PSRAM` | `-DER_BOARD_PSRAM_VECTOR=1 -DER_BOARD_PSRAM_ARC=1` | 116 KB            |
| ESP32-S3  | `MCU_PSRAM` | All three flags                                    | 180 KB            |
| ESP32 CYD | `MCU`       | The defaults, no Wi-Fi                             | 165 KB            |

The rest of the S3's 416 KB holds the firmware's code and data that run from RAM (about 93 KB), the panel's two
bounce buffers (32 KB), the main task's stack (32 KB in Flow B) and Wi-Fi (about 36 KB).

## Sizing from the build

For a Flow B app the compiler knows most of the list. `embedded-react build --aot` prints what each layout
needs of every limit it can count:

```text
What the app needs of the firmware, by layout:
                           240x320  800x480
  arena                        988    19016  bytes of ErbConfig::arena
  ERUI_MAX_NODES                48      433  nodes
  ERUI_MAX_IMAGE_REGISTRY        5        5  images
  ERB_MAX_FUNCTIONS             16       58  functions
  ERB_MAX_FUNCTION_WORDS      1758    12256  words in the longest function
  built-in font at 12, 24 px: ERUI_FONT_INTER_<size>=1 for each

✓ Build succeeded
```

`--flags` adds the flags that fit each layout with nothing spare, ready to paste into a CMake configure:

```text
Flags that fit 240x320 with nothing spare (ErbConfig::arena_bytes 988):
  -DERUI_MAX_NODES=48 -DERUI_MAX_IMAGE_REGISTRY=5 -DERB_MAX_FUNCTIONS=16
  -DERB_MAX_FUNCTION_WORDS=1758 -DERUI_FONT_INTER_12=1 -DERUI_FONT_INTER_24=1
```

A flag the app asks nothing of is left out, and its pool keeps the profile's size. The numbers are what the
runtime checks at load: a firmware built with them loads the app, and one lower refuses it. Leave room above
them for the app to grow. The same numbers are written to `app.needs.json` beside the package.

The compiler can't count what depends on how the app draws: the scratch and row buffers, vector points and
edges, and damage rectangles. Those are found on the board, from the [warnings](#warnings) below.

`--verbose` adds the build id and the size of each table in the program.

A Flow A build prints no needs. What a Flow A app uses depends on what it renders, so measure it with the
[perf overlay](./performance.md#measuring-on-the-device).

### Checking an app against a firmware

The compiler can't see a firmware's flags, so the firmware's build writes them to a file, and the app's build
checks against it:

```cmake
include(<embedded-react>/runtime/erb_limits.cmake)
erb_write_limits(${CMAKE_BINARY_DIR}/er_limits.json
    TARGETS er_engine er_runtime   # the targets the engine and the runtime are compiled in
    ARENA_BYTES 4096               # ErbConfig::arena_bytes
    FONT_COUNT 16                  # ErbConfig::fonts' font_count
    SCREEN 240x320)                # the panel, when it never turns
```

It runs the compiler's preprocessor over the engine's and the runtime's headers with those targets' flags, so
the file holds what the firmware is built with, the profile's values and the headers' defaults included. The
example firmwares write theirs to `er_limits.json` in the build folder. When the engine's folder isn't beside the
runtime's, as with the ESP-IDF components, name it with `ENGINE_DIR <folder>`.

```bash
npx embedded-react build --aot --limits ../firmware/build/er_limits.json
```

The build fails when a limit is too small, naming it, what the app needs and what the firmware has, and writes
no package:

```text
The app doesn't fit the firmware's limits in ../firmware/build/er_limits.json:
  ERUI_MAX_NODES: the firmware has 32; 240x320 needs 48
```

With `SCREEN` in the file, only the layout that panel picks is checked. Without it every layout the package
keeps must fit, so name the board's panels with `--screen`.

The file is one JSON object of numbers by flag name, plus `ARENA_BYTES`, `FONT_COUNT`, `SCREEN_WIDTH` and
`SCREEN_HEIGHT`. A build with no CMake can write it by hand, and a limit it leaves out is not checked.

### The instruction budget

The firmware stops a handler, effect, timer or update that runs more than `ERB_EVENT_BUDGET` instructions, with
the error screen and a line in the log. The build works out the most each one can run, and warns when that is
past the budget:

```text
Warning: a run can pass the firmware's instruction budget (ERB_EVENT_BUDGET, 100000 by default), which stops the app:
  timer timer_0 at App.tsx:10 can run 112017 instructions
The count takes every loop at its full length. Do less in one run, or raise ERB_EVENT_BUDGET in the firmware.
```

The package is still written, and the firmware loads it. The count is a worst case: every loop at its full
length and the costlier side of every `if`, so a run may stay under it. With `--limits` the build reads the
budget from the firmware's file.

## Warnings

The engine warns the first time a pool or buffer turns something away, in one line that names the flag to
raise. It warns again after the app is reloaded:

```text
embedded-react: ERUI_MAX_NODES (128) exhausted - this node and any further one is not created until one is removed; raise it.
```

Both runtimes pass these lines to the firmware's log function, `ErbConfig::log` in Flow B and
`ErRuntimeConfig::log` in Flow A. A firmware that drives the engine itself sets the function with
`er_set_log()`; without one the lines go to `stderr`. A warning raised before the runtime starts, such as a
font registered at boot, needs `er_set_log()` called first.

`ERUI_DIAGNOSTICS` picks which warnings a build has. At 2, the default in a debug build, it has all of them.
At 1, the default in a release build, it keeps the ones that leave no clue on the panel: the node pool, the
vector node pool and the text input pool. At 0 it has none.

Each refusal is also counted. `er_limit_hits()` reads a count, and the perf overlay's `LIM` line shows the
ones above zero: `LIM NODE 3 XFRM 12`.

## The built-in font

The [built-in font](../concepts/assets.md#the-built-in-font) takes flash, not RAM. Each size has its own flag,
`ERUI_FONT_INTER_8` to `ERUI_FONT_INTER_48` in steps of 2: 1 builds the size, 0 leaves it out. Only
`ERUI_FONT_INTER_16` is on by default, and a size left out costs nothing.

| Size  | Flash   | Size  | Flash   | Size  | Flash   |
| ----- | ------- | ----- | ------- | ----- | ------- |
| 8 px  | 4.7 KB  | 22 px | 14.6 KB | 36 px | 29.1 KB |
| 10 px | 5.7 KB  | 24 px | 16.2 KB | 38 px | 31.4 KB |
| 12 px | 6.7 KB  | 26 px | 18.1 KB | 40 px | 33.3 KB |
| 14 px | 8.1 KB  | 28 px | 20.3 KB | 42 px | 35.7 KB |
| 16 px | 9.4 KB  | 30 px | 22.4 KB | 44 px | 38.2 KB |
| 18 px | 11.1 KB | 32 px | 24.7 KB | 46 px | 40.1 KB |
| 20 px | 12.8 KB | 34 px | 26.8 KB | 48 px | 42.2 KB |

Text at a size that is not built draws at the nearest one that is, and so do the error screen and the on-screen
keyboard. A firmware that registers its own fonts can set `ERUI_FONT_INTER_16=0` too. Text with no `fontFamily` then
draws in the first family it registered, and until one is registered no text draws, the error screen's included.

## The framebuffer

The biggest single number on most boards, and the backend's to choose:

- **Full framebuffer.** The ESP32-S3 example keeps an 800×480 framebuffer in PSRAM.
- **Banded.** A backend with no room for a framebuffer keeps a band of `band_height` rows and lets
  the panel's memory retain the rest. The CYD example's two 40-row RGB565 strips are about 19 KB
  each, in place of a 150 KB framebuffer, and they ping-pong so drawing overlaps the SPI transfer.
  `ER_BACKEND_BANDED_ROWS` sets the height: smaller is less RAM and more transfers. The RP2040
  example keeps one band of 80 rows, 38 KB, where a 240×280 framebuffer is 131 KB of its 264 KB; the
  [RP2040 guide](./boards/rp2040.md#banded-or-a-framebuffer) has what each height costs.

The backends' flags that size it:

| Flag                                          | Backend                                | Default | What it does                                                      |
| --------------------------------------------- | -------------------------------------- | ------- | ----------------------------------------------------------------- |
| `ER_BACKEND_FB_RGB565`                        | `esp32-lcd`                            | 1       | An RGB565 framebuffer, 2 bytes a pixel; 0 keeps ARGB8888, 4 bytes |
| `ER_BACKEND_FB8`                              | `esp32-spi-lcd`                        | 0       | 1 keeps an RGB332 framebuffer, 1 byte a pixel                     |
| `ER_BACKEND_BANDED`, `ER_BACKEND_BANDED_ROWS` | `esp32-spi-lcd`, `pico-spi-lcd`, `sdl` | 0, 40   | Draws through a band of rows in place of a framebuffer            |
| `ER_BACKEND_BOUNCE_ROWS`                      | `esp32-spi-lcd`                        | 24      | Rows in the DMA buffer a framebuffer is sent through              |

## Flow B: the runtime's limits

The Flow B runtime's flags say how large an app the firmware accepts. Most size the verifier's fixed
scratch, and a package past one is refused with the reason. Each large page, popup or other branch is a function of
its own, so `ERB_MAX_FUNCTION_WORDS` follows the largest one and `ERB_MAX_FUNCTIONS` grows by one for each.

| Flag                      | Default                    | What it sizes                                                                  |
| ------------------------- | -------------------------- | ------------------------------------------------------------------------------ |
| `ERB_EVENT_BUDGET`        | 100000                     | Instructions one run of an entry point may execute                             |
| `ERB_MAX_FUNCTIONS`       | 256                        | Functions in a package, 8 bytes of scratch each                                |
| `ERB_MAX_FUNCTION_WORDS`  | 16384                      | Instruction words in a function, 1 bit of scratch each                         |
| `ERB_MAX_LOOPS`           | 32                         | Loops in a function                                                            |
| `ERB_MAX_IMPORTS`         | 32                         | Native methods a package imports                                               |
| `ERB_MAX_NATIVE_EVENTS`   | 32                         | Native events a package subscribes to, 2 bytes each                            |
| `ERB_MAX_KEYBOARD_KEYS`   | 128                        | Keys in a package's keyboard layout, 24 bytes each with the on-screen keyboard |
| `ERB_MAX_TEMPLATE_DEPTH`  | 32                         | How deeply a template nests                                                    |
| `ERB_REPORT_PLACES`       | 32                         | Places a limit is reported from before repeats stop being filtered             |
| `ERB_DEBUG_HOOK`          | off                        | The [debugger's hook](./debugging.md) in the VM                                |
| `ERB_DEBUG_STOPS`         | 16                         | Breakpoints the hook holds, 8 bytes each                                       |
| `ERB_DEBUG_LOG_BYTES`     | 1024 with the hook, else 0 | Console lines kept for a debugger to read while the board runs                 |
| `ERB_DEBUG_TRACE_ENTRIES` | 64 with the hook, else 0   | Entries of what each event did, 32 bytes each                                  |
| `ERB_DEBUG_HOST`          | off                        | For a host that serves a debugger itself, as the simulator does                |

The compiler's `ER_AOT_` options size the package's arena, and are listed with
[the Flow B limits](./aot-subset.md). [Sizing from the build](#sizing-from-the-build) prints what an
app needs of the limits above.

## Flow A: the JavaScript heap

Flow A adds QuickJS, React, the reconciler and your app's live objects. Four settings in
`ErRuntimeConfig` control it:

- **`memory_limit`** caps the heap so an app that leaks gets a JavaScript out-of-memory error rather
  than exhausting the system heap under the display driver.
- **`malloc_functions`** decides where the heap lives. Left `NULL`, the bridge's own allocator is
  used and reports real block sizes. If you supply one to put the heap in PSRAM or SDRAM (the ESP32-S3
  example does), its `js_malloc_usable_size` **must** return the true block size
  (`heap_caps_get_allocated_size`, `tlsf_block_size`, `malloc_usable_size`). A stub returning 0
  silently disables garbage collection, and the heap falls a few KB per re-render forever;
  `er_runtime_init` warns when it detects this.
- **`gc_threshold`** sets a floor under QuickJS's collection trigger. With a large external heap the
  default trigger recomputes to 1.5× the live set and mark-sweeps far too often; a floor cut 18% off
  a measured workload on the S3.
- **`max_stack_size`** is the JavaScript stack-overflow guard; set it below the calling task's stack,
  as the next paragraph explains. Left 0, QuickJS keeps its own default.

The interpreter's **stack** is the C stack of the task that calls into it: every JavaScript frame
lives there. Keep that task's stack in internal RAM and size it generously; the ESP32-S3 example uses
a 64 KB main task stack and sets `max_stack_size` to three quarters of it. A JS "stack overflow" or
an RTOS stack panic means raise it.

The bridge's own flags: `ER_BRIDGE_MAX_TIMERS` (64) is how many timers run at once,
`ER_BRIDGE_QUICKJS_LITE` builds QuickJS with no parser for a device that only runs bytecode, and
`ER_BRIDGE_JS_USABLE_SIZE` (`auto`, `native` or `shim`) picks how the heap's block sizes are counted.

Sizes to plan around, measured on the ESP32-S3 with the thermostat: the vendor bytecode (React, the
reconciler and the library) is about 140 KB in the container, and the QuickJS bridge's own tables
are 22 KB, which sit in PSRAM at no measurable cost. Flow B has none of this.

## How the examples are sized

|                    | ESP32-S3                          | ESP32 CYD                                             | RP2040                              |
| ------------------ | --------------------------------- | ----------------------------------------------------- | ----------------------------------- |
| RAM                | 512 KB internal + 8 MB PSRAM      | ~208 KB free at boot, largest block ~110 KB; no PSRAM | 264 KB SRAM                         |
| Flow               | B or A, one project each          | B                                                     | B                                   |
| Profile            | `MCU_PSRAM`                       | `MCU`                                                 | `MCU`                               |
| Framebuffer        | 800×480 in PSRAM                  | Two 40-row RGB565 bands, ~37 KB                       | One 80-row RGB565 band, 38 KB       |
| JS heap            | In PSRAM, in Flow A only          | none                                                  | none                                |
| Node pool          | 512, the profile's                | 42, the thermostat and a spare                        | 168                                 |
| Flow B arena       | 32 KB                             | 2 KB                                                  | 4 KB                                |
| Animation pools    | the profile's                     | the profile's                                         | the profile's                       |
| Built-in font      | 10, 12, 16, 20, 24, 32, 48        | 10, 12, 16, 20, 24, 32                                | 10, 12, 16, 20, 24, 48              |
| Image registry     | the profile's                     | 16                                                    | 8, the profile's                    |
| Damage rectangles  | 16                                | 4                                                     | 4                                   |
| Stack              | 32 KB main task (36 KB in Flow A) | 20 KB main task                                       | 8 KB, both scratch banks, guarded   |
| Shadows, gradients | shadows off                       | shadows off                                           | shadows, gradients and keyboard off |
| Free after boot    | ~22 KB internal                   | ~165 KB internal                                      | ~19 KB                              |

The CYD logs free RAM at boot and again after start-up, the ESP32-S3 once after boot, and in every
`alive:` line of a build with `-DER_BOARD_PERF_DETAIL=1`; watch the later number as you add features. The three `CMakeLists.txt` files are the worked examples of a profile plus a board's own overrides.

## Symptoms and causes

Where a flag is the cause, the engine's [warning](#warnings) names it in the log.

| Symptom                                                              | Likely cause                                                                                                                                                                                                               |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An image draws as a hole; `IMG` reads full in the overlay            | The image registry is full: raise `ERUI_MAX_IMAGE_REGISTRY`                                                                                                                                                                |
| A `<Svg>` stops drawing; `VEC` shows `!FULL`                         | More vector nodes than `ERUI_MAX_VECTOR_NODES`, or more shapes than `ERUI_MAX_VECTOR_PAINTS` in one                                                                                                                        |
| A rotated or scaled node draws without its transform                 | The node is larger than `ERUI_TRANSFORM_WIDTH` by `ERUI_TRANSFORM_HEIGHT`: raise them, or shrink the node                                                                                                                  |
| Overlapping children show through each other in a fade inside a fade | Fades nested deeper than `ERUI_MAX_OPACITY_DEPTH` allows; the inner one fades each child on its own                                                                                                                        |
| A large node has no shadow                                           | The node is larger than `ERUI_SCRATCH_WIDTH` by `ERUI_SCRATCH_HEIGHT`                                                                                                                                                      |
| Content draws outside a clipped parent, deep in the tree             | Clips nested deeper than `ERUI_MAX_CLIP_DEPTH`                                                                                                                                                                             |
| JS "stack overflow", or an RTOS stack-overflow panic                 | The host task's stack is too small for the reconciler's recursion                                                                                                                                                          |
| The RP2040 reboots and logs `rebooted by the watchdog`               | A frame or a driver hung, or the stack overflowed into its guard; a debug `stack=` heartbeat near 8192 points at the stack                                                                                                 |
| Free heap falls a few KB per re-render and never recovers (Flow A)   | The custom allocator's `js_malloc_usable_size` returns 0, so the collector never runs                                                                                                                                      |
| Text has the wrong size on the board but not in the simulator        | The firmware does not build that size of the built-in font: turn on its `ERUI_FONT_INTER_<size>` flag                                                                                                                      |
| An animated node stays where it was laid out                         | Its value drives more node properties than `ERUI_MAX_VALUE_BINDINGS`; a debug build warns once, naming the flag                                                                                                            |
| A long list stops adding rows                                        | The node pool is full (`ERUI_MAX_NODES`), or in Flow B the list is past `ER_AOT_LIST_CAP`                                                                                                                                  |
| An animation does not start, or a value never moves                  | An animation pool is full: `ERUI_MAX_ANIMATIONS`, `ERUI_MAX_ANIMATION_GROUPS` or `ERUI_MAX_ANIMATION_VALUES`; the log names which                                                                                          |
| A layout change jumps instead of animating                           | More layout animations at once than `ERUI_MAX_LAYOUT_ANIMATIONS`                                                                                                                                                           |
| Text draws in the default font, or at the wrong size of its own      | More font families than `ERUI_MAX_FONT_FAMILIES`, or more sizes of one than `ERUI_MAX_FONT_SIZES`                                                                                                                          |
| A Flow B package is refused: `needs more than the firmware reserves` | The app needs more of the arena, a pool or a buffer than the firmware gives. `build --aot --limits` names which before it reaches the board, and `erb error` through a probe on it: [Debugging on a board](./debugging.md) |
| A no-PSRAM ESP32 fails to allocate its band buffers                  | Internal RAM is fragmented: shrink `ER_BACKEND_BANDED_ROWS`, or free DMA-capable RAM elsewhere                                                                                                                             |
