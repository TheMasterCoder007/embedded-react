# engine

The pure C99 runtime that does everything visible on screen: scene graph, layout, rendering, text,
animation, fonts. Runtime-agnostic by design: `er_scene.h` is the public ABI any frontend calls
into, and the engine never includes a platform header.

**Docs:** [Engine and backends](https://embedded-react.dev/concepts/engine-and-backends) (the
outside view), the [C engine reference](https://embedded-react.dev/api/c-engine), and
[Engine internals](https://embedded-react.dev/internals/engine-internals) (the layout solver, scratch
buffers, damage tracking, the arc widget, frame instrumentation, and every `ERUI_*` flag).

## Layout

| Folder       | What lives here                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `include/`   | Public headers: `er_scene.h` (scene API), `er_host.h` (backend interface), `er_perf.h` (instrumentation and the perf overlay), `er_error_screen.h` (the error screen and the fault record), `er_fault_cortex_m.h` (the Cortex-M fault handler), `er_font.h` (the baked font format), `er_pools.h` (pool sizes), `er_debug.h` (what a debugger reads), `er_version.h`. The only headers downstream code includes directly. |
| `core/`      | Backend glue, frame tick, time advance.                                                                                                                                                                                   |
| `scene/`     | Node pool, tree, props, dirty tracking, render-pass orchestration, hit-testing.                                                                                                                                           |
| `layout/`    | Yoga-compatible flexbox.                                                                                                                                                                                                  |
| `rendering/` | Painters: rounded rectangles, shadows, transforms, gradients, image scaling, vectors, the arc rasteriser, the perf overlay.                                                                                               |
| `text/`      | UTF-8 decoder, glyph rasteriser, multi-line layout.                                                                                                                                                                       |
| `animation/` | `Animated.Value` engine, timing/spring/decay curves, native driver.                                                                                                                                                       |
| `font/`      | Font registry, font blob loader, font bitmaps, built-in font data.                                                                                                                                                        |
| `platform/`  | Reserved for platform-abstraction hooks. Empty today.                                                                                                                                                                     |
| `tests/`     | Host-side CTest suites.                                                                                                                                                                                                   |

## Building

The engine is a CMake static library named `embedded-react`. It pulls in nothing else; from the
repository root:

```
cmake -S engine -B build -DBUILD_TESTING=ON -DERUI_PROFILE=DESKTOP
cmake --build build
ctest --test-dir build --output-on-failure
```

Feature and pool sizes are `ERUI_*` CMake options. `ERUI_PROFILE` (`MCU`, `MCU_PSRAM` or `DESKTOP`)
is required and sizes every pool (`include/er_pools.h`); a pool you set yourself wins over it.
Optional features default off, and so does every size of the built-in font but 16 px (`ERUI_FONT_INTER_<size>`).
[Memory](https://embedded-react.dev/guides/memory) lists each
profile's sizes and walks through sizing them.

## Rules

- **No platform headers.** Pure C99. Hardware specifics live in `backends/`.
- **No React assumptions.** Bindings to React, or anything else, live in `bridges/`.
- **No heap during rendering.** All scratch buffers are static, sized at compile time.
- **Section banners and documented functions**, per [Contributing](https://embedded-react.dev/internals/contributing).
