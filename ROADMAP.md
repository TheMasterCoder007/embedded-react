# Roadmap

The bulk of Embedded React is built and verified — see the status table in the
[introduction](https://embedded-react.dev/intro). This file is the single home for what's
left: known issues, what must land before 1.0, later work, the performance backlog, and the
longer-term vision.

It is intentionally honest. If something here looks unfinished, it is — the engine,
both flows, the backends that run on hardware, and the simulators all work today, but
this is a beta. What is left before 1.0 is settling the public surface, a handful of
features, and examples.

---

## Known issues & caveats

- **Flow B animation `toValue` uses a snapshot, not live state.** An animation whose
  `toValue` depends on current state may animate toward the value captured when the
  animation was set up rather than the live one.
- **Simulator asset-pack reload leaks buffers.** The engine has no asset *unregister*,
  so each hot-reload of an image/font keeps the previous pack's buffers alive (a few KB
  per changed asset). Harmless for a dev session; never happens on-device.
- **Browser host re-creates its `HEAPU8` view every frame.** WebAssembly memory growth
  detaches typed-array views, so the WASM simulator's present layer re-derives the view
  on each present. This is a workaround, in place and working — noted so it isn't
  "simplified" away.
- **Text is re-measured by each layout pass that reaches it.** A pass measures a `<Text>`
  once per width, but nothing is kept between passes. A change lays out only the subtree
  it can move, and a one-line `<Text>` with a set width skips layout when its text
  changes, so the cost is the content-sized text in that subtree; a change that reaches
  the root still measures every content-sized `<Text>` (see the performance backlog).
- **Performance ceiling on JS-driven drag (Flow A).** A drag whose handler runs in JS
  still costs a React render per frame — around ~24 fps on PSRAM-QuickJS hardware,
  bounded by per-event dispatch rather than rendering. The common cases are covered:
  touch-move coalescing collapses a frame's samples into one dispatch, and `<Dial>` drags
  natively without entering JS at all (the thermostat dial measures ~47 fps on an
  ESP32-S3). Anything still driven from `onTouchMove` keeps the old ceiling; Flow B
  avoids it entirely. Native-driver animations were never affected.

---

## Before 1.0

What must land before the 1.0 freeze. All of it is on the
[1.0.0 milestone](https://github.com/TheMasterCoder007/embedded-react/milestone/1).

### The public surface

These change names, formats, or behavior that 1.0 then holds stable.

- **One naming scheme for build flags** ([#585](https://github.com/TheMasterCoder007/embedded-react/issues/585)).
- **One prefix and a defined set of headers for the public C API** ([#586](https://github.com/TheMasterCoder007/embedded-react/issues/586)).
- **Review the package format before the freeze** ([#590](https://github.com/TheMasterCoder007/embedded-react/issues/590)).
- **Decide the text scope for 1.0** ([#594](https://github.com/TheMasterCoder007/embedded-react/issues/594)).
- **Write the 1.0 stability policy** ([#587](https://github.com/TheMasterCoder007/embedded-react/issues/587)).

### Features

- **Warn once wherever a pool or buffer is too small**, through a log hook ([#583](https://github.com/TheMasterCoder007/embedded-react/issues/583)).
- **Flow B: check a package's buffer sizes and vector limits** against the firmware at
  load ([#584](https://github.com/TheMasterCoder007/embedded-react/issues/584)).
- **Report an app's pool needs from the build** ([#591](https://github.com/TheMasterCoder007/embedded-react/issues/591)).
- **Tell the firmware when the next frame is due** ([#592](https://github.com/TheMasterCoder007/embedded-react/issues/592)).
- **Focus navigation** for devices without a touchscreen ([#593](https://github.com/TheMasterCoder007/embedded-react/issues/593)).
- **Rotate and scale `Text` and `View` subtrees** larger than the transform buffer
  ([#597](https://github.com/TheMasterCoder007/embedded-react/issues/597)).
- **`Svg`: rotation on a group** ([#598](https://github.com/TheMasterCoder007/embedded-react/issues/598)).
- **Flow B: `left`, `top`, `right` and `bottom` that follow state** ([#599](https://github.com/TheMasterCoder007/embedded-react/issues/599)).
- **Flow B: keep state across a hot reload** ([#627](https://github.com/TheMasterCoder007/embedded-react/issues/627)).
- **Built-in fonts: a build option per size, and more sizes** ([#718](https://github.com/TheMasterCoder007/embedded-react/issues/718)).

### Backends and examples

The backends that run on hardware (`sdl`, `esp32-lcd`, `esp32-dsi`, `esp32-spi-lcd`, `pico-spi-lcd`,
`dma2d`) and power the simulators (`software`, `web`) are done, and the ESP32-S3,
ESP32-P4, ESP32-2432S028R, RP2040 and desktop examples run end-to-end (see the
[board guides](https://embedded-react.dev/guides)).

- **Linux framebuffer backend and example** (`/dev/fb0`, embedded Linux boards)
  ([#29](https://github.com/TheMasterCoder007/embedded-react/issues/29)).
- **OpenGL ES backend and example** (Raspberry Pi) ([#30](https://github.com/TheMasterCoder007/embedded-react/issues/30)).
- **STM32F746G-DISCO example**: the `dma2d` backend is done; this is a public board
  project that wires it to a panel end to end ([#602](https://github.com/TheMasterCoder007/embedded-react/issues/602)).
- **Ship or remove the README-only examples** (`examples/stm32h7`,
  `examples/raspberry-pi`, `examples/dashboard-demo`, `examples/marine-display`)
  ([#600](https://github.com/TheMasterCoder007/embedded-react/issues/600)).
- **ESP32-S3 example: Flow B by default** ([#626](https://github.com/TheMasterCoder007/embedded-react/issues/626)).

### Docs

- **Lead with Flow B, and say when to pick Flow A** ([#625](https://github.com/TheMasterCoder007/embedded-react/issues/625)).

---

## Later

Not needed for 1.0.

### Flow A

- **Wireless hot reload.** On-device hot reload ships over USB serial; a Wi-Fi transport
  would give the same edit-save-see loop without a cable.
- **Runtime asset registration.** A `NativeUI.loadImage` / `loadFont` path for
  dynamically generated or OTA-delivered assets. `er_font_load` (blob → pool) already
  exists for this; the JS-facing API does not.
- **Hardware keyboard → input.** The on-screen keyboard works on every host; keys from a
  hardware keyboard are not fed to a `TextInput` yet.

### Flow B

- **Live `toValue`** (see Known issues).
- **Animation composition on the no-PSRAM boards.** Hardening `sequence`, `parallel`,
  `loop` and `interpolate`, and imperative refs, there.
- **Simulator: run native modules on their mocks** ([#714](https://github.com/TheMasterCoder007/embedded-react/issues/714)).

### Engine features

- **Canvas API** (`canvas_bindings.c`) — deliberately a stub; land only if the bundled
  React surface needs it.

### Tooling

- **Flash and pack a board that has no example** ([#713](https://github.com/TheMasterCoder007/embedded-react/issues/713)).
- **Prebuilt SDL simulator binary.** `npm run sim` needs a one-time CMake build of the
  SDL simulator. The WASM simulator ships prebuilt and needs only Node.
- **Fast Refresh.** The simulators and hot-reload firmware keep `useState` across a
  reload by keying each call; full per-component Fast Refresh (no keying fragility) is a
  later upgrade.

---

## Performance backlog (engine)

Catalogued optimizations — correctness is fine, these are speed/RAM wins. Roughly
highest-impact first.

- **Keep text measurements between layout passes**; invalidate only when text/font/size/
  spacing props change. A pass already measures each `<Text>` once per width.
- **Cache blurred shadow buffers** keyed on geometry (shadows are fully re-blurred every
  repaint).
- **Cache scaled images** instead of re-sampling every repaint.
- **Resolve `ERBitmapFont*` once** when text props are set and cache on the node, instead
  of a registry lookup per text op.
- **Batch anti-aliased corner blits** into a per-row buffer, one `copy`/`blend` per row,
  instead of per-pixel / per-span.
- **Draw only the border ring** of bordered rounded rects with an opaque background too; today
  only a transparent or translucent background gets the ring, and an opaque one is overdrawn.
- **Clamp software-composite loops once per row** instead of a per-pixel bounds check.
- **Step transform source coordinates incrementally** for `Text` and `View` subtrees, as
  images and `Svg` already do, instead of a matrix-multiply per output pixel.
- **`memset` only the live `w×h` scratch region**, not the whole slot.
- **`er_tree_append_child` is O(n) per append → O(n²)** to build a sibling list; keep a
  `last_child` pointer.
- **Reduce static scratch RAM:** size slots to the largest composited node, tile large
  transformed/opacity subtrees, or share one arena across transform/opacity/shadow.
- **Scroll by moving painted pixels** (deferred,
  [#292](https://github.com/TheMasterCoder007/embedded-react/issues/292)). Every scroll step
  repaints the whole viewport. Moving the painted viewport by the delta and repainting only
  the exposed strip needs a backend "move rect" operation and a full framebuffer, so it
  would be opt-in for backends that have both (ESP32-S3 RGB, STM32 LTDC/DMA2D).

---

## Vision / longer-term

The engine is **runtime-agnostic by construction** — `er_scene.h` is a pure C ABI, and
nothing in `engine/` knows about React. That layering keeps Flow A and Flow B honest
against one C surface and leaves the door open for other frontends without forking the
engine. None of these are committed work; they're why the engine stays neutral:

- **Lua UI** — drive the scene graph from Lua tables / a Lua DSL.
- **JSON UI** — a serialized React-tree format loaded at runtime.
- **Visual editor runtime** — a desktop GUI designer that emits that JSON format.
- **Other scripting APIs** — language-agnostic C bindings other runtimes can wrap.

This does not change the project's identity: **Embedded React is React Native for
embedded MCUs.** React is the supported developer path; the engine's neutrality is an
implementation choice.

---

## Non-goals

Deliberately out of scope:

- **MCU SDK headers** (`stm32h7xx_hal.h`, `esp_lcd.h`, …) anywhere in `engine/`. Hardware
  specifics live in `backends/`.
- **Flash tooling, OpenOCD scripts, deploy automation** — firmware tooling, not engine
  concerns.
- **RTOS setup / task creation** — the caller's responsibility (bare-metal, FreeRTOS,
  Zephyr all work).
- **Display initialization** (SPI, MIPI DSI, LTDC) — the backend's responsibility.
- **Network / fetch** — provided by the firmware if needed.
- **Web-only React APIs** — DOM refs, portals, Suspense, Server Components.
- **Host-only optimizations** — SIMD paths (AVX2, NEON on desktop) in the `software`
  backend. On x86 and desktop it is the simulator, not a target; optimized loops belong in
  the backend of the board that runs them.
- **List virtualization** — `FlatList` windowing, or a native recycling list node.
  `FlatList` is a documented `ScrollView` alias in both flows: every row mounts and stays
  mounted (see [FlatList](https://embedded-react.dev/api/components#flatlist)). Windowing in JS would cost a
  React commit every time the window shifts — during a flick, every frame — the same
  per-event cost that caps Flow A drag, and Flow B has no runtime reconciler to recompute
  a window at all. A native recycling list node is the only version worth building, and it
  is not worth it here: these panels show a few dozen rows, not thousands. Paginate, or
  window by hand against a scroll offset you hold in state.
- **Right-to-left text and complex shaping** — Arabic, Hebrew and the Indic scripts. `<Text>`
  draws one glyph per character, left to right, with no bidi, joining or reordering. Doing it
  properly needs a shaping engine and its tables on the device.
- **Dictionary line breaking** — Thai, Lao and Khmer have no spaces between words, and breaking
  them correctly needs a word list on the device. Their text breaks at the character that
  overflows; put a `\n` where a line should end.
- **`textAlign: 'justify'`** — `left`, `center` and `right` ship.
- **`ellipsizeMode` `head` and `middle`** — `tail` and `clip` ship.
- **Kerning and ligatures in `<Text>`** — glyphs are baked bitmaps placed by their advance.
  `<SvgText>` applies kerning, since it is baked as outlines.
- **Pitching as a general-purpose multi-runtime UI engine.** Non-React frontends *could*
  live in `bridges/` later, but React is the supported path.
