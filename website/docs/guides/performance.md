---
title: 'Performance'
description: "Where a frame's time goes on a microcontroller, the habits that keep an app fast, and the on-device overlay that shows which subsystem to blame."
---

A 240 MHz microcontroller with a few hundred kilobytes of fast RAM is a different budget from a
phone, but the same rules apply: know where the time goes, and spend it on pixels that changed.

## Where a frame goes

A frame has four phases, and the engine's instrumentation times each one:

| Phase   | Who        | What                                                                                                                              |
| ------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| JS      | the host   | The pump: delivering touches and timers, React's render and diff, the bridge calls that push changes into the engine. Flow A only |
| Layout  | the engine | The flexbox solve and text measurement, for the parts that changed                                                                |
| Raster  | the engine | The damage pre-pass, compositing each damaged rectangle, the blits into the framebuffer                                           |
| Present | the host   | Pushing the changed rows to the panel                                                                                             |

Raster and present scale with the **area repainted**. Layout scales with what moved. JS scales with
how many components re-render and how many nodes the render changed, and on a Flow A board it is
usually the slowest phase when something is slow. Flow B has no JS phase, which makes it the faster
flow for a frame that changes state. Flow A's case is full React, not speed.

## Habits that keep an app fast

**Animate natively.** An `Animated.Value` driven by `timing`, `spring` or `decay` costs no
JavaScript per frame once started, and damages only what it moves. The same motion done with
`setState` on a 16 ms interval re-renders, re-diffs, and re-commits every tick. `LayoutAnimation` for
moves, `<Dial value={animatedValue}>` for gauges, and `Animated.View`/`Image`/`Text` for everything
else.

**Keep drags out of React.** A finger on a dial produces a move event every few milliseconds. If
each one sets state, the whole component re-renders per move, and any `<Svg>` in it rebuilds its
shape tape. Measured on the ESP32-S3, re-parsing a `<Path d>` string on every move was the dominant
cost of a janky dial. The fixes, in order of effect: `<Dial adjustable>` (the drag is handled in C
and only the quantised value reaches JavaScript), `updateVector`/`updateText` for imperative updates
without a render, and local drag state with a `React.memo`'d static face.

**Make updates small.** Every pixel repainted is paid for twice, in raster and in present. A full-
width dim behind a modal costs several times an idle commit on the S3, while the same dim over just
the button is nearly free; dim the button, not the page. A `ScrollView` step repaints its whole
viewport, about 80 ms per step for a 556×326 list on the S3, so keep scrolling regions to the size
they need.

**Hide pages instead of unmounting them.** `display: 'none'` (or `visible={false}`) drops a subtree
out of layout, render, and hit-testing while keeping its nodes and state. Switching back is a
repaint; a conditional render rebuilds every node in the interpreter, which is the dominant cost of
a page change in Flow A. In Flow B a page in a conditional is built when it shows and its nodes go
back to the pool when it hides, so the pool only needs the largest page; `visible` keeps them
built, which costs nodes but makes the switch a repaint.

**Keep transformed and translucent subtrees small.** They are the only things that go through
scratch memory, and a change anywhere inside a transformed subtree repaints the subtree's whole
transformed box.

**Prefer engine widgets to re-tessellated vectors.** A `<Dial>` is one closed-form node; a stroked
`<Svg>` arc is flattened, stroked, and scan-converted every time it changes. A static `<Svg>` is
cached after its first draw; a state-driven one is not.

**Mind the damage budget.** The engine tracks up to 16 disjoint dirty rectangles. A screen with
more independent updaters than that (a grid of dials) merges rectangles, and every vector or arc in
a merged rectangle re-rasterises in full. Boards with few updaters set the budget to 4 to save RAM;
a dashboard wants it at the default.

## Flow B specifics

There is no JS phase: a state change is a slot write and a prop write. What remains is the
engine, so layout, raster, and present are the whole frame, and the habits above about repaint area
and animation are the entire story. Timers are advanced by `erb_tick()`, which the host calls
once per frame.

A state change re-sets only the nodes and drawings that read that state. A node that reads a ref or
`Date.now()` while rendering is re-set on every state change, as a React re-render would read it again.
Keep those reads out of nodes that otherwise depend on a single state.

## Flow A specifics

- **One commit per frame.** The bridge batches a whole pump into one React render and one commit,
  so several animations and a timer on the same frame do not pay for several commits. This is
  automatic; the thing to avoid is doing work _between_ frames that forces extra renders.
- **Large lists cost per child, changed or not.** A state change makes React revisit every child
  the component renders. Children whose props are unchanged send nothing to the engine, and a
  `React.memo` child with unchanged props does not render again, but React still visits each one
  and compares its props to find that out, and the component builds any element it creates afresh.
  In QuickJS on a microcontroller that is the expensive part. On the ESP32-S3, one state change in a
  component rendering 440 plain `View` tiles cost:

  | Tiles written as                   | Per update |
  | ---------------------------------- | ---------- |
  | inline style objects               | 955 ms     |
  | style objects hoisted to constants | 550 ms     |
  | a `React.memo` tile component      | 330 ms     |
  | the tile array in `useMemo`        | 150 ms     |

  Keep fast-changing state out of components that render long lists, and memoize the list when it
  can't move. Even memoized, React walks every child, which is 113 ms of that 150 ms on the S3, so a
  screen of hundreds of views that updates often belongs in Flow B, where a state change re-sets
  only the nodes that read it.

- **The garbage collector.** QuickJS is reference-counted first, so ordinary garbage goes at once;
  mark-sweep runs for cycles, and its trigger recomputes to 1.5× the live set after each pass. On a
  board with a large external heap that means frequent walks of the object graph over a slow bus;
  `ErRuntimeConfig.gc_threshold` puts a floor under the trigger, which cut 18% off a measured
  workload on the S3. Placement (a tiered allocator) was tried and measured at about 2%, and is not
  offered.
- **Bytecode, not source.** `embedded-react build` ships QuickJS bytecode with source text and
  debug tables stripped, about 8× smaller than unstripped bytecode, and the device never runs the parser. A
  firmware that only ever loads bytecode can drop the parser entirely with
  `-DER_BRIDGE_QUICKJS_LITE=ON`, saving about 60 KB of flash.

## Measuring on the device

The engine keeps a per-frame timing split and resource counters, retains the **worst frame seen**
with its whole split, and can draw it in the corner of the panel. Set `ERUI_PERF_OVERLAY=1` for
both the engine and the host; the timing lines follow it.
The ESP32-S3 example always draws the overlay in the bottom-right corner; `idf.py -DERUI_PERF_OVERLAY=0`
leaves it out. It costs nothing you can measure: it redraws only the lines whose numbers changed,
about twice a second, and the app is not drawn under it (`er_set_reserved_rect()`). It adds these
lines only when built with `idf.py -DER_BOARD_PERF_DETAIL=1`:

```text
FRM 18.4 PK 2013.1      last frame / worst frame, ms
J6.2 L0.3 R9.1 P2.4     last frame: JS, layout, raster, present
PK J1900 L12 R80 P9     the WORST frame's split: what to blame the spike on
PKDRT 800x40 32k        the WORST frame's repainted region
VEC 3/8 IMG 5/32        vector and image slots in use, out of the pool
RST P0.4 C7.2 B22.1 S0.9 W96k   raster split: pre-pass, composite, blit, sweep + pixels written
PKR P1 C20 B58 S1 W384k the WORST frame's raster split
JSS D2.1 R7.4 M3.8 C9.0 JS split: dispatch, reconcile, marshal, commit
PKJ D40 R1400 M460 C90  the WORST frame's JS split
LIM NODE 3 XFRM 12      pools and buffers that turned something away, and how often
```

The `PK` lines are the point. A frame that spikes once and recovers is invisible to an FPS counter,
but its full split and the region it repainted are retained until `er_perf_reset()`, so minutes
later you can read whether the two seconds went into JavaScript, layout, raster, or the panel
transfer, and whether it went full-screen doing it. The raster line splits further into the
pre-pass (scales with the node pool), the composite (scales with damage area), the blits (write
bandwidth) and the sweep; the JS line into delivering events, React's render, marshalling into the
engine, and the commit the pump drove.

A host without the overlay can still collect the numbers: `ERUI_PERF_STATS=1` compiles the
instrumentation in without drawing, and `er_perf_get_last()`/`er_perf_get_worst()` read it. The
engine has no clock of its own; hand it one with `er_perf_set_clock()` or the phase times read 0.

The ESP32 examples can log the split instead, one line for each frame that drew. Build with
`idf.py -DER_BOARD_FRAME_LOG=1`:

```text
I (5231) frame: 14820 us: tick=310 layout=420 measure=380 render=9100 sync=1900 present=2200 | dirty=38400 written=51200 px
```

Times are microseconds, and the frame time holds every part. `measure` is the damage pre-pass, `dirty`
the pixels that needed repainting and `written` the pixels sent to the backend. `render` includes the
backend's draw calls. `-DER_BOARD_FRAME_LOG_BLITS=1` times those apart, as `blit=`, by reading the clock
around every call: about 2 µs a call, which a frame of many small blits will show. The S3's Flow A
build adds `js=`. Both flags are off by default and cost nothing then.

Two other ways to see cost:

- Built with `-DER_BOARD_PERF_DETAIL=1`, the ESP32-S3 log prints `alive:` lines with frame counts and free
  internal RAM; the CYD logs free
  RAM at boot and after start-up.
- The simulator is exact about layout and pixels but not about speed: a laptop is orders of
  magnitude faster than the target. Measure on the board.

## Build flags that change speed

Flag names and how to set one are on the [memory page](./memory.md#flag-names), with every flag that
sizes something. These trade speed for quality, RAM or flash:

| Flag                                                                          | Default       | What it does                                                                      |
| ----------------------------------------------------------------------------- | ------------- | --------------------------------------------------------------------------------- |
| `ERUI_RENDER_WORKERS`                                                         | 1             | Experimental. Splits a commit's rows across cores, once the host installs workers |
| `ERUI_OCCLUSION_CULLING`                                                      | on            | Skips layers an opaque node covers                                                |
| `ERUI_FADE_CACHE_WIDTH`, `ERUI_FADE_CACHE_HEIGHT`                             | 0 (off)       | Keeps a fading subtree between frames, roughly doubling fade frame rates          |
| `ERUI_VECTOR_CACHE_NODES`, `ERUI_VECTOR_CACHE_RUN_BYTES`                      | the profile's | Static `<Svg>`s that skip the rasterizer when redrawn                             |
| `ERUI_BILINEAR_SCALE`, `ERUI_BORDER_AA`                                       | off, on       | Smoother scaled images and rounded corners, for more work a pixel                 |
| `ERUI_SHADOWS`, `ERUI_GRADIENT`, `ERUI_TRANSFORMS=FULL`, `ERUI_3D_TRANSFORMS` | off           | Features that draw through the scratch buffers                                    |
| `ERUI_PERF_OVERLAY`, `ERUI_PERF_STATS`                                        | off           | The overlay and timing above                                                      |
| `ER_BRIDGE_QUICKJS_LITE`                                                      | off           | Flow A: QuickJS with no parser, for bytecode only                                 |
| `ERB_EVENT_BUDGET`                                                            | 100000        | Flow B: instructions one event may run before it is stopped                       |

The backends' flags:

| Flag                                                               | Backend                                      | Default     | What it does                                                               |
| ------------------------------------------------------------------ | -------------------------------------------- | ----------- | -------------------------------------------------------------------------- |
| `ER_BACKEND_DIRECT`                                                | `esp32-lcd`                                  | 1           | Draws RGB565 straight into the panel's framebuffer                         |
| `ER_BACKEND_BUFFER_SYNC`                                           | `esp32-lcd`, `esp32-dsi`                     | 1           | Copies what a flipped framebuffer missed; 0 has the engine redraw it       |
| `ER_BACKEND_BUFFER_SCROLL`                                         | `esp32-lcd`                                  | 1           | Moves a scrolled area's pixels; 0 has the engine redraw it                 |
| `ER_BACKEND_BANDED`                                                | `esp32-lcd`                                  | 0           | Draws through a band in internal RAM into one panel framebuffer            |
| `ER_BACKEND_BANDED_ROWS`                                           | `esp32-lcd`                                  | 60          | Rows in that band                                                          |
| `ER_BACKEND_BANDED_WIDTH`                                          | `esp32-lcd`                                  | 0           | The panel's width makes the band a static buffer; 0 takes it from the heap |
| `ER_BACKEND_PIE`                                                   | `esp32-lcd`                                  | 1           | The ESP32-S3's vector instructions for blends                              |
| `ER_BACKEND_PPA`                                                   | `esp32-lcd`, `esp32-dsi`                     | 0, 1        | The ESP32-P4's pixel accelerator for fills and copies                      |
| `ER_BACKEND_PPA_MIN_PIXELS`                                        | `esp32-lcd`                                  | 4096        | The smallest operation sent to it                                          |
| `ER_BACKEND_PPA_FILL_MIN_PIXELS`, `ER_BACKEND_PPA_COPY_MIN_PIXELS` | `esp32-dsi`                                  | 4096, 16384 | The smallest fill and copy sent to it                                      |
| `ER_BACKEND_DITHER`                                                | `esp32-lcd`, `esp32-spi-lcd`, `pico-spi-lcd` | 1, 0, 0     | Dithers 8-bit colour down to RGB565, about 100 ns a pixel on SPI           |
| `ER_BACKEND_BANDED`, `ER_BACKEND_BANDED_ROWS`                      | `esp32-spi-lcd`, `sdl`                       | 0, 40       | Bands in place of a framebuffer: fewer rows is less RAM and more transfers |
| `ER_BACKEND_FB_RGB565`, `ER_BACKEND_FB8`                           | `esp32-lcd`, `esp32-spi-lcd`                 | 1, 0        | The framebuffer's format: fewer bytes a pixel is less to move              |
| `ER_BACKEND_BOUNCE_ROWS`                                           | `esp32-spi-lcd`                              | 24          | Rows a transfer sends at once                                              |
| `ER_BACKEND_SWAP_BGR`                                              | `esp32-spi-lcd`                              | 0           | For a panel that shows red and blue swapped                                |

## What is fast already

Some things that are expensive elsewhere are cheap here and worth using freely: anti-aliased
rounded rectangles and borders, gradients, opaque images (copied with no per-pixel blending, one
DMA transfer on hardware with a blitter), text in the built-in font, and any animation the engine
drives. An idle frame with nothing dirty costs a few microseconds.
