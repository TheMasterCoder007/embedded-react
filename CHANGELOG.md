# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Versioning is lockstep across all distribution channels (npm, GitHub Release,
ESP-IDF Component Registry, PlatformIO) — a single version drives every artifact.
See [Releasing](https://embedded-react.dev/internals/releasing) for the release process.

## [Unreleased]

### Added

- Focus navigation for devices with keys or an encoder and no touchscreen, in both flows. The firmware calls
  `er_focus_move()` and `er_focus_activate()`; an encoder edits a focused `Dial` or `ScrollView`.
- `focusable`, `focusRing`, `autoFocus`, `onFocus` and `onBlur` on `View`, `Pressable`, `TouchableOpacity`,
  `Button`, `ScrollView`, `Switch` and `Dial`, and `focus(handle)` and `blur()` to move the focus from code.
- `er_focus_set_ring()` sets the focus ring's colour and width.
- The simulators move the focus with Tab, the arrows and Enter.
- `embedded-react flash` and `pack` work with a board that has no example: describe it with `--chip`, or declare
  it in the project's `boards.config.js`.
- The build warns about an opaque image left at the default ARGB8888 format, which a 16-bit panel draws slower
  than an RGB565 bake.
- Flow B: the `textAlign` style on `Text`.
- Flow B: a style array entry a condition switches on: `style={[styles.row, selected && styles.rowSelected]}`.
- Flow B: `length`, `trim`, `trimStart`, `trimEnd`, `toLowerCase`, `startsWith`, `endsWith` and `indexOf` on a
  string, `toString()` on a number, and `Number`, `parseInt` and `parseFloat` on text, tested with `Number.isNaN`.
- Flow B: `some`, `every`, `find`, `findIndex` and `reduce` on a list.
- A press handler reads where the press landed in both flows: `event.nativeEvent.locationX`, `locationY`, `pageX` and
  `pageY`.
- Flow B: `Math.random()` in a handler, an effect and a timer. `erb_seed_random()` seeds it.
- `new Date()` and `new Date(ms)` read through `getHours`, `getMinutes`, `getSeconds`, `getDay`, `getDate`,
  `getMonth` and `getFullYear` in both flows. `erb_set_time_zone()` and `er_runtime_set_time_zone()` set their
  time zone.
- The ESP32 examples log where each drawn frame's time went, built with `-DER_BOARD_FRAME_LOG=1`.
- `er_next_frame_ms()` tells a firmware how long it may sleep before the next frame. `erb_next_frame_ms()` and
  `er_runtime_next_frame_ms()` add the app's timers. The S3, P4, CYD and RP2040 examples skip commits with
  nothing to draw.
- The engine warns the first time the transform buffer, a nested fade, a shadow, the clip stack, the node pool, an
  animation pool or the font registry turns something away, naming the flag to raise. `er_limit_hits()` and the
  perf overlay's `LIM` line count them.
- `er_set_log()` sends the engine's warnings to the firmware's log. Both runtimes set it from their `log` function.
- `embedded-react build --aot` prints what the app needs of each firmware limit and writes it to
  `app.needs.json`. `--flags` prints the flags that fit.
- `build --aot` warns when a handler, effect, timer or update can run past the firmware's instruction budget.
- `build --aot --limits <file>` fails when the app needs more than the firmware has. `erb_write_limits()` in
  `runtime/erb_limits.cmake` writes the firmware's limits to that file.
- `embedded-react build` ends with a green "Build succeeded" or a red "Build failed".
- `ERUI_MAX_FONT_FAMILIES`, `ERUI_MAX_FONT_SIZES` and `ERUI_MAX_CLIP_DEPTH` size the font registry and the clip stack.
- An imported font bakes the characters the app's strings use, with no `extraGlyphs` list.
- Text breaks lines between Chinese, Japanese and Korean characters, and keeps closing punctuation off the start of a
  line and opening brackets off the end.
- Text draws at sizes up to 500 px in both flows, from an imported font.
- The build warns about a font size past 500 px, with the file and line.
- The built-in font comes in every even size from 8 to 48 px, with a build flag for each: `ERUI_FONT_INTER_24=1`.
- `assets.config.js` takes `builtinFont: {sizes: [...]}`, the built-in sizes your firmware has, for the build's font size
  warning.
- A firmware can check who a package comes from: `ErbConfig::verify` (`ErRuntimeConfig::verify` in Flow A) is called
  with the package's signature before it loads. `embedded-react sign` adds a signature your own tool makes.
- `TextInput` takes `defaultValue`, the text an input with no `value` starts with.
- A stability policy: what 1.0 freezes, and what a major, minor and patch release may change.
- Flow B: a package states how deep its translucent groups nest, its largest rotated or scaled node and its largest
  drawing, and the firmware refuses one past `ERUI_MAX_OPACITY_DEPTH`, the transform source or the vector limits.
- Flow B: a refusal over an engine limit names the build flag, both amounts and the source line.
- `er_pool_limits()` reports the opacity depth, the transform source's size and the vector limits.
- A scroll moves the pixels already on screen and draws only what came into view, on a backend with the new
  `buffer_scroll` hook. `esp32-lcd` has it in direct mode; `ER_BACKEND_BUFFER_SCROLL=0` turns it off.
- A `ScrollView` with a border of its own scrolls by moving pixels too, unless its corners are rounded past the border.
- The ESP32-S3 examples can move the engine's hot pools to PSRAM to free internal RAM: `ER_BOARD_PSRAM_SCRATCH`,
  `ER_BOARD_PSRAM_VECTOR` and `ER_BOARD_PSRAM_ARC`. The memory guide has what each frees and costs.
- `esp32-lcd`: a banded mode for a panel with one framebuffer, `ER_BACKEND_BANDED=1`. The engine draws through a
  band in internal RAM (`ER_BACKEND_BANDED_ROWS`) and each strip is copied into the framebuffer. It can tear.
- A backend that bands into a framebuffer can set `buffer_scroll`, so a scroll moves pixels there too.
- `pico-spi-lcd`: a banded mode, `ER_BACKEND_BANDED=1`. The engine draws through a band of
  `ER_BACKEND_BANDED_ROWS` rows and each strip goes straight to the panel, in place of a framebuffer.

### Changed

- Flow B: each large page, popup and branch has its own update function, so an app with many pages fits the
  firmware's function size limit. A branch that isn't shown is skipped with one test.
- Flow B: the instruction budget's worst case follows the longest path through a function, so only the largest
  of the pages or branches a test picks between counts. The firmware and the build work it out the same way.
- The website, the README, and the docs lead with Flow B for microcontrollers, and say when to pick Flow A.
- Every template has `npm run dev:aot` and `npm run build:aot`.
- A view moved by `translateX` or `translateY` is skipped when a repaint does not reach it.
- A banded backend draws only the lines of a text that reach each strip, and an opacity layer once across the
  strips it crosses, not once for each.
- A rounded box, a dial, a gradient, and a scaled image work out only the rows the clip or the strip shows.
- The RP2040 example is banded, with 80 rows in 38 KB where the framebuffer took 131 KB, and holds 168 nodes
  where it held 84. `-DER_BACKEND_BANDED=0` builds it with the framebuffer.
- **Breaking:** a border takes room in layout, as in React Native. The children of a `View`, `Pressable`, `ScrollView`
  or `FlatList` sit inside its border, and a `ScrollView` scrolls by the box inside it.
- **Breaking:** a backend must set `fill_rect` and `copy_rect`. `er_set_backend()` refuses one that leaves either NULL
  and logs which.
- A background is painted around the opaque boxes on top of it, not under them.
- An opaque image hides what is under it, as an opaque background does, and so does a box or image moved by a
  translate. Opaque tiles that cover the screen between them hide the background behind them.
- A `resizeMode: 'repeat'` image copies only the tiles a repaint shows, a few rows at a time across its width.
- Upright text reaches the backend a block of glyph rows at a time, not a row at a time.
- Opaque rounded rects send each corner to the backend as a block, and skip the corners a repaint leaves out.
- A change on a node that is out of view is settled once, not measured again on every frame.
- A change lays out only the nearest box around it whose size stays the same, not the whole page.
- Build flags follow one naming scheme, with no aliases for the old names: `ERUI_` for the engine, `ERB_` for the Flow B
  runtime, `ER_BACKEND_` for backends, `ER_BRIDGE_` for the QuickJS bridge, `ER_BOARD_` for the examples and `ER_AOT_`
  for the compiler. `MAX` comes first in a name that has it, and every firmware flag is a CMake option, in the
  examples too. The renamed flags:
  - `ER_DAMAGE_RECTS_MAX` is `ERUI_MAX_DAMAGE_RECTS`, `ER_DISPLAY_BUFFERS_MAX` is `ERUI_MAX_DISPLAY_BUFFERS`, and
    `ER_PERF_OVERLAY`, `ER_PERF_STATS`, `ER_FAULT_STACK_WORDS` and `ER_CORTEX_M_FAULT_STACK_BYTES` take `ERUI_`.
  - `ERUI_VECTOR_PAINTS_MAX`, `_GRADIENTS_MAX` and `_TAPE_MAX` are `ERUI_MAX_VECTOR_PAINTS`, `_GRADIENTS` and `_TAPE`;
    `ERUI_VECTOR_MAX_POINTS`, `_SUBPATHS`, `_EDGES` and `_ROW` are `ERUI_MAX_VECTOR_POINTS` and so on;
    `ERUI_IMAGE_REGISTRY_MAX` is `ERUI_MAX_IMAGE_REGISTRY` and `ERUI_ARC_MAX_RADIUS` is `ERUI_MAX_ARC_RADIUS`.
  - `ER_LCD_*`, `ER_SPI_LCD_*` and `ER_DSI_*` are `ER_BACKEND_*`: `ER_LCD_DITHER` is `ER_BACKEND_DITHER`.
  - `ER_AOT_VECTOR_TAPE_MAX` is `ER_AOT_MAX_VECTOR_TAPE`, and `ER_RUNTIME_TESTS` is `ERB_TESTS`.
  - In the examples, `ER_HOTRELOAD` is `ER_BOARD_HOTRELOAD`, `ER_PERF_DETAIL` is `ER_BOARD_PERF_DETAIL`,
    `ER_DISPLAY_ROTATION` is `ER_BOARD_ROTATION`, and `ERB_ARENA_BYTES` and `ERB_FONT_COUNT` are `ER_BOARD_ARENA_BYTES`
    and `ER_BOARD_FONT_COUNT`.
- The engine's C API has one prefix and a fixed set of headers, with no aliases for the old names:
  - `embedded_renderer_set_backend`, `_set_workers`, `_tick`, `_touch`, `_key`, `_flush_touch`, `_has_pending_touch` and
    `_set_touch_coalescing` are `er_set_backend`, `er_set_workers`, `er_tick`, `er_touch`, `er_key`, `er_flush_touch`,
    `er_has_pending_touch` and `er_set_touch_coalescing`.
  - `EmbeddedRenderBackend` and `EmbeddedRenderWorkers` are `ERBackend` and `ERWorkers`.
  - `native_renderer.h` is `er_host.h`, `font_bitmap.h` is `er_font.h`, and `perf_overlay.h` is part of `er_perf.h`.
  - `BitmapFont`, `GlyphInfo` and `ExtraGlyph` take `ER`, and `font_glyph`, `font_row_bytes` and `font_glyph_fits` take
    `er_`. `ERUI_FONT_FORMAT_*` and `ERUI_GLYPH_*` are `ER_FONT_FORMAT_*` and `ER_GLYPH_*`. Bake your fonts again.
- `ellipsizeMode` is `'tail'` or `'clip'`. `'head'` and `'middle'` are gone from the type and from `ERTextEllipsize`;
  they were drawn as `'tail'`.
- The ESP32-P4 example's package slots grow from 4 MB to 13.9 MB each. Flash the whole firmware again to use them.
- Firmware has the built-in font at 16 px only, unless its build turns on more sizes. Text at another size draws at the
  nearest one built.
- Fonts are stored compressed: Inter at 250 px takes 149 KB instead of 867 KB, and large text draws faster.
- The asset pack, font blob and package formats changed to hold large and compressed glyphs, so firmware and apps need
  rebuilding together.
- A `TextInput` with a `value` is controlled in both flows: it shows the value, `value=""` clears it, and typing
  stays only when `onChangeText` sets the value. Flow A used to ignore `value`.
- A `Modal` with `backdropColor="transparent"` draws no backdrop. In C, `backdrop_color` 0 now means none, and
  `er_props_default()` sets the default dim.
- The engine ABI is 15. Rebuild firmware and Flow B apps together.
- The Flow B package format is 2.0, the format 1.0 freezes. Firmware no longer loads packages from older builds, and
  refuses a package with a section it doesn't know. Rebuild firmware and apps together.
- Dials and `<Svg>` arcs draw faster, with the same pixels. The ESP32-S3 example sets `ERUI_ARC_SPAN_CACHE=16`.
- A cached `<Svg>` repaints and moves faster, most of all one with a top-to-bottom gradient, with the same pixels.
- A static `<Svg>` is cached while the screen is idle, so a page slides in without building its drawings on the way.
- The `esp32-lcd` backend takes no lock per blit, which saves about 0.9 µs a blit on the ESP32-S3.
- A `Dial` whose angles change, or whose band moves at both ends, repaints only the ends that moved.
  The ESP32-S3 example sets `ERUI_MAX_VECTOR_ROW=1536` and `ERUI_VECTOR_CACHE_NODES=12`.
- A translucent border or rounded box draws its straight sides in fewer calls, with the same pixels.
- The `MCU_PSRAM` profile holds 16 imported fonts at 64 sizes each, and `DESKTOP` 32 at 128. The ESP32-S3 and ESP32-P4
  examples take 64 fonts from a Flow B package.
- `dev --device` starts with a shorter banner. `--verbose` prints the rest.
- `dev --device` prints a load that worked in green and one that failed in red.
- The ESP32-S3 example logs its `alive:` line only when built with `ER_BOARD_PERF_DETAIL=1`.
- **Breaking:** the ESP32-S3 example is two projects, `examples/esp32/esp32-s3b` for Flow B and
  `examples/esp32/esp32-s3a` for Flow A. Both start Wi-Fi by default, and their package slots grew to about 6.5 MB,
  so flash the firmware and the app again.

### Removed

- The placeholder examples that held only a README, and the Raspberry Pi guide.

### Fixed

- An app can use more than 16 sizes of one font, and more than 8 imported fonts. The build warns and names the flags to
  raise, `--limits` checks the firmware's own limits, and the simulators hold 64 fonts at every size.
- Flow B: a `fontSize` picked by `screen.width` or by state bakes only the sizes it can pick.
- The RP2040 example frees its touch and motion sensor bus after a transfer times out, where touch stopped for good.
- Flow B: a fault that stops the running app is logged, with its source line.
- Flow B: every `Easing` token runs its own curve, and an easing the engine does not have fails the build.
- ESP32-S3: the panel gets its full 10-line bounce buffer in Flow B. The Flow B arena moved to PSRAM, which frees
  32 KB of internal RAM.
- A change of `opacity` repaints the children a view draws outside its own box.
- A `ScrollView` or an `overflow: 'hidden'` view cuts its children at the inside of its border.
- A `ScrollView` or an `overflow: 'hidden'` view with `borderRadius` no longer shows its children in its corners.
- A touch on the border, in a rounded corner or in the `hitSlop` of a `ScrollView` or an `overflow: 'hidden'` view
  no longer reaches a child hidden under it.
- A translated or rotated box inside a parent with `opacity` is no longer cut off at the parent's edge.
- A translated box no longer leaves pixels behind when its parent moves and starts clipping in the same update.
- `embedded-react flash` no longer leaves the ESP32-P4 hung after writing a package.
- `er_font_load()` refuses a damaged font instead of reading past it when text is drawn.
- A view given a `transform` in a re-render draws its children where they land.
- A `Dial` that moves and changes value in the same update reports its whole box as repainted.
- A view given a new `zIndex` redraws its children that paint outside its box.
- A `Dial` whose look and value change in the same update repaints fully.
- A `Dial` that turns into a range shows the band its props ask for.
- A `Dial` with a very thin indicator or segment gap no longer leaves a faint line on the opposite side of the ring.
- A `Dial` with `trackColor="transparent"` draws no track. In C, `arc_track_color` with no alpha means none, and
  `er_props_default()` sets the default grey.
- A `ScrollView` or `FlatList` keeps its fling when the release is reported a frame after the last move.
- A `ScrollView` or `FlatList` no longer slides on under a finger that stops moving but stays down.
- A touch on a coasting `ScrollView` or `FlatList` stops it, without pressing what is under the finger.
- An `Svg` repainted from its cache matches its first draw exactly, also when part of it is left of the screen.
- A stroked circle in an `Svg` no longer gets a stray corner at its seam at some positions.
- A round line join where a path doubles straight back always rounds the tip.

## [0.31.0] - 2026-12-21

### Changed

- The engine no longer paints a background that opaque views drawn over it cover, such as the root background under
  full-screen pages in a `ScrollView`.
- A view with a border and an opaque background is painted in one pass instead of two.

## [0.30.0] - 2026-12-21

### Added

- Flow B calls function props and context functions from a handler, an effect, or a timer, with arguments, and
  through several components.
- Flow B calls a function written in a handler where it is written.
- Flow B passes a plain function a component writes as a prop or a context value, and takes a context value built
  first in a `const` or `useMemo`.
- Flow B compiles a `const` in a component body worked out from state or props, such as `const doubled = count * 2`,
  without `useMemo`.
- Flow B keeps a list of values in a class field, such as a todo store's todos, changed with `push`, `splice` and
  the other array methods and rendered with `map`.
- Flow B keeps a state or a class field that starts as `null`, such as a picked id, an error message, or a user, set
  and cleared and read with tests, comparisons, `??` and `?.`.
- Flow B compiles TypeScript enums, in the app's own files or imported, as constants a state or a class field can
  start from.
- Flow B reads a constant object by a string state that only holds its keys, such as `LABELS[mode]`.
- Flow B picks a screen by state with an early return, a `switch`, or a constant table of components, such as
  `SCREENS[page]`.
- Flow B starts a state from a class instance's field, getter, or method, such as
  `useState(settingsService.getThemeMode())`.
- Flow B keeps state in a module-level `let`, and in a module-level object with methods, as it does in a class
  instance.
- `savedData()` keeps an app's own settings through a power cycle in both flows, through a `storage` native module
  the firmware implements once. The ESP32-S3 and CYD examples keep them in NVS.
- Flow B takes the native import and event limits at compile time, with `ER_AOT_MAX_IMPORTS` and
  `ER_AOT_MAX_NATIVE_EVENTS`, to match firmware built with a larger `ERB_MAX_IMPORTS` or `ERB_MAX_NATIVE_EVENTS`.

### Changed

- The ESP32-P4 example draws through a new backend, `backends/esp32-dsi`, which draws RGB888 straight into the
  MIPI-DSI panel's framebuffers. A full-screen frame takes about a quarter of the time.
- Flow B starts a component again each time the branch it is in is shown, as React does: its state goes back to
  its first values, its mount effects run, and its cleanups run when it closes.
- Flow B packages are now format minor 33. Firmware built before this version does not load them.

### Fixed

- Flow B reads a method's argument once, before the method runs, so a method that changes a field the argument
  reads gets the value it was called with.
- Flow B starts a list state from a constant array, which it used to compile as a broken number.
- Flow B refuses module-level code that changes a class instance, such as `service.set('dark');`, instead of
  dropping it.
- A vector drawing with thousands of edges across one row no longer takes seconds to draw.
- Flow B gives a setter the value it was set to, where it used to read the field again after changing it.
- Flow B refuses a change to a constant object or array after it is declared, such as `LABELS.home = 'Start';` or
  `NAMES.push('c');` at module level or in a component's body, instead of dropping it.

## [0.29.0] - 2026-12-15

### Added

- Flow B compiles classes whose instances are made at module level: fields, methods, getters, setters, statics
  and `extends`.
- Flow B passes a class instance as a prop or through a context.
- Flow B stores callbacks in a class field and calls them later: an array, a `Map` with constant keys, or a
  single field. An event bus with subscribe, unsubscribe, and publish compiles.
- Flow B compiles `async` functions and `await` when nothing they reach waits. An `await` that would wait is
  refused.
- Flow B compiles themes as React Native apps write them: a choice by state between constant palettes or styles, in a
  context, a prop, a `const` or a hook's result.
- The thermostat demo's Flow B build switches between its dark and light themes.

### Changed

- Flow B packages are now format minor 32. Firmware built before this version does not load them.

## [0.28.0] - 2026-12-13

### Added

- `ScrollView` snap paging in both flows: `pagingEnabled` and `snapToInterval` settle a released drag on a page,
  run by the engine with no app code.
- `ScrollView` takes `horizontal`, and `onMomentumScrollEnd` fires once when the content comes to rest.
- `scrollTo(handle, {x, y, animated: true})` eases to the offset.
- The ESP32 LCD backend drives MIPI-DSI panels on the ESP32-P4: `er_esp32_lcd_backend_init_dsi()`. Set
  `CONFIG_LCD_DSI_ISR_CACHE_SAFE=y` so the panel keeps refreshing while flash is written.
- The ESP32 LCD backend drives RGB888 panels, with no 16-bit banding on gradients and shadows.
- ESP32-P4: `ER_LCD_PPA=1` draws opaque fills and copies through the pixel processing accelerator.
- An ESP32-P4 example for the Waveshare ESP32-P4-WIFI6-Touch-LCD-7B: Flow B, hot reload, and Wi-Fi through an
  optional `wifi` native module.
- `embedded-react flash` and `pack` take `--board esp32-p4`.
- `er_set_reserved_rect()` leaves a screen rect to the host: commits that paint by damage rect don't draw there.
- The thermostat demo's Flow B build has Wi-Fi, time zone, and a network clock on boards with the example `wifi`
  native module, as the ESP32-P4 example has.
- Flow B hot reload sends only the program when the save didn't change the app's assets: it runs on the asset pack in
  the slot of the last package sent whole, or on one the firmware keeps (`ErbConfig::assets`). It survives a reset.
- Flow A on the ESP32-S3 boots from the two package slots Flow B uses, reading its assets in place, and falls back
  to the last app that loaded. `embedded-react flash --board esp32-s3` installs a Flow A container.
- Flow A hot reload sends only the app's bytecode when the save didn't change its assets, and the whole app into the
  other slot when it did, so apps with large assets reload. Both survive a reset.
- The on-screen keyboard draws the key under the finger pressed, in both flows. `setKeyboardConfig` takes
  `keyPressedColor`.
- A held character or backspace key on the on-screen keyboard repeats, in both flows. `setKeyboardConfig` takes
  `keyRepeatDelay` and `keyRepeatInterval`.
- `TextInput` has a cursor, in both flows: typing and backspace act at it, and a tap in the text moves it.
- `setKeyboardConfig` keys take `cursorLeft` and `cursorRight`.
- `embedded_renderer_key()` takes `ER_KEY_LEFT`, `ER_KEY_RIGHT`, `ER_KEY_HOME` and `ER_KEY_END`.
- `TextInput` takes `keyboardType`, in both flows: `numeric` brings up a built-in number pad, and any other name a
  layout from `setKeyboardConfig`'s new `layouts`.
- `setKeyboardConfig` keys take their own `color` and `labelColor`, and an `icon` (backspace, enter, shift, or
  hide) in place of the label, in both flows. The config takes `fontFamily` for the labels.
- A `setKeyboardConfig` layer key takes `oneShot`, in both flows: it switches for one character.
- The on-screen keyboard slides in and out, in both flows, and the scene shift for a covered input moves with it.
  `setKeyboardConfig` takes `slideDuration`; 0 turns the slide off.
- `TextInput` takes `maxLength` and `returnKeyType`, in both flows.
- `TextInput` takes `multiline` and `submitBehavior`, in both flows.

### Changed

- Packages and containers check their CRC faster: an ESP32-S3 boots and hot reloads sooner.
- Commits on a large static screen are faster: an idle commit no longer walks the tree, and only nodes that
  changed, or sit under one that did, are measured for damage.
- Layout runs only for the part of the screen a change can move, and not at all for a change that moves nothing,
  such as a colour, or new text in a one-line `<Text>` with a set width.
- A static `<Svg>` that scrolls or slides is drawn from the vector cache, in place of being rebuilt on every
  frame it moves.
- Opaque circles and rings draw faster, in an `<Svg>` and in a `Dial`.
- A static `<Svg>` keeps what it rasterized to, so redrawing it as it scrolls or slides skips the rasterizer.
- Flow B hot reload starts an earlier package again when a new one faults as it starts, in place of leaving the
  panel on the error screen with nothing behind it.
- `er_esp32_lcd_backend_init()` takes the panel's pixel format: pass `ER_LCD_PIXEL_RGB565` to keep what you had.
- The ESP32-S3 example's perf overlay costs nothing measurable over a scrolling list: it sits flush in the corner,
  redraws only the lines that changed, and the app is no longer drawn under it. `er_perf_overlay_draw()` reports
  its panel and what it drew as `ERRect`s, `er_perf_overlay_reset()` makes it draw whole, and the ESP32 LCD
  backend's `er_esp32_lcd_overlay_begin()` and `er_esp32_lcd_overlay_capture()` follow.
- Text cut by a damage rect draws only the glyphs inside it.

- `ER_KEY_DELETE` removes the character after the cursor. It used to act as backspace.
- Flow B packages are now format minor 31 and engine ABI 12. Firmware built before this version does not load
  them, and this firmware does not load older packages.
- A node is about half the size: 688 bytes on a 32-bit board, down from 1,396. Text is no longer stored in the
  node.
- `ERProps.text`, `ERProps.font_family` and `ERTextSpan.text` are pointers the engine keeps: the string must stay
  valid while the node shows it. `er_drop_text()` lets go of one before it is freed.
- A `<Text>` can be longer than 255 bytes.
- TextInputs take their text from a pool of their own, `ERUI_MAX_TEXT_INPUTS`.
- The watch-face demo's pager is a `pagingEnabled` ScrollView.
- The built-in keyboard's shift is upper case for one letter.
- The engine's pool sizes come from a build profile, `ERUI_PROFILE` (`MCU`, `MCU_PSRAM` or `DESKTOP`), which every
  build must now set. Pools you set yourself still win.
- The QuickJS bridge's node handles and animation completions follow the engine's pools; `ER_BRIDGE_MAX_HANDLES`
  and `ER_BRIDGE_MAX_ANIM_COMPLETIONS` are gone.
- `ERUI_VECTOR_EDGE_CACHE` is gone: `ERUI_VECTOR_CACHE_NODES=0` compiles the edge cache out.
- Flow B hot reload erases the room a package takes up front, in 64 KB blocks, so a whole package lands sooner.
- The ESP32-S3, ESP32-2432S028R, and RP2040 examples read a package's chunks without a frame between them, and the
  ESP32-2432S028R takes 4 KB chunks.
- The ESP32-S3 example's `config` partition is gone, and its package slots are 5 MB each, at new addresses.
  Install your app again with `embedded-react flash` after flashing this firmware.

### Fixed

- Text that changes over a screen with no background no longer smears: the engine paints black wherever no view
  covers a change.
- The ESP32-S3 example's panel no longer shakes or flickers when a repaint reads a large image from flash: the flash
  runs in quad I/O, and the S3 guide says to bake full-screen art as RGB565.
- In Flow A, an animation the engine can't start calls its `start()` callback with `finished: false`, and no longer
  leaves later animations without a callback.
- The ESP32-S3 example's Flow B hot reload firmware boots again: its main stack no longer takes the internal RAM
  the build needs.
- The ESP32-2432S028R example's hot reload firmware boots again: its receiver comes from the heap.
- A Flow B package whose effects keep queuing each other faults as an update loop in place of hanging.
- The Flow B compiler refuses an `<Svg>` whose state sets the paint of a shape past the 256th, in place of
  painting another shape.
- The debugger reads `<Svg>` nodes in builds with large vector limits, such as the simulators. A build whose pools
  are too large for the debugger fails rather than misreading them.

## [0.27.0] - 2026-12-02

### Changed

- Update the firmware and the CLI together. 0.26 firmware refuses a Flow B package from this release whose app
  animates, and this firmware shows "No app registered" for a Flow A package built by 0.26 until it's rebuilt.

### Fixed

- ESP32-S3 example: a debug session over the built-in JTAG runs on Windows. The firmware no longer switches the
  native USB pins to CAN while it sets up the board at boot, which took OpenOCD's USB link to the chip with it.
- Flow A: an entry that never calls `AppRegistry.registerComponent` no longer shows a black screen. The screen and
  the log say so, on boards and in the simulator.
- Flow B: two `.map` lists with nothing between them no longer fault at start-up with a stale node handle.
- A view the keyboard pushes off the screen is no longer repainted on every commit with two render workers.
- Flow B boards: a package that didn't load at boot says why in the boot log at every later boot, not just the
  first, and the next `flash` prints it.
- ESP32-S3 example: a sliding node moves smoothly, at any rotation. The panel has three framebuffers again, so each
  frame is drawn off screen and shown at vsync.
- ESP32-S3: a rotated panel with more than one framebuffer no longer tears. Present waits for the last flip and
  brings the framebuffer up to date before drawing into it.
- ESP32-S3: with more than one panel framebuffer, the backend copies what a framebuffer missed from the one shown
  last instead of having the engine redraw it. Dragging the thermostat dial runs at about 47 fps, up from 42.
- The GitHub Release's source tarball holds only the source files, without build output.
- An animated value that drives more node properties than `ERUI_MAX_VALUE_BINDINGS` (4) is no longer dropped
  silently: Flow B fails the build naming the value, a package needing more is refused at load, and the engine
  warns once.

## [0.26.0] - 2026-11-30

### Added

- Flow B: an editor's debug session works with a GDB built without threading, as Espressif's for Windows is. The
  debug adapter runs it with GDB/MI.
- Flow B: a debug build keeps a trace of what each event did: the handler, the states it set, the update passes,
  the nodes they changed and the effects, each with its line. `erb trace` prints it, and the VS Code extension's
  Update Trace view shows it.
- Flow B: a debug session prints what the app logs in the Debug Console, each line with its source line, and the VS
  Code extension's Live State view shows the state as it changes, both while the app runs. A board is read
  through OpenOCD without a halt where the chip allows it.
- Flow B: the VS Code extension shows the app's node tree at a stop, with each node's rect and props. A click on a
  node opens its element's line and outlines it on the panel, on an STM32 with an LTDC panel, and in the simulator.
- Flow B: an app debugs from an Eclipse-based IDE through LSP4E and from CLion through LSP4IJ, with a guide section
  for each.
- The VS Code extension is on the Visual Studio Marketplace and Open VSX, published with each release, with a
  launch snippet for each board family.
- The ESP32-S3 example builds, flashes, and debugs its demo app on F5 in VS Code, with a preset for the firmware with
  the debugger's hook.
- `create-embedded-react --board <name>` writes VS Code's launch configuration and tasks for a board.
- `embedded-react flash --changed` writes nothing when the last flash wrote the same package.
- Flow B: a debug session ends with a message when the debug file isn't the one of the app on the board.
- `embedded-react dev --aot` runs a Flow B app in a simulator, with a reload on every save.
- Flow B: an editor debugs an app in the simulator with no board, probe or GDB (`"simulator": true` in a launch
  configuration).
- Flow B: every `build --aot` and `dev --aot` writes `app.erdbg` beside the package, with each state's name
  and each node's source line, for host tools.
- `embedded-react where <function> <offset>` prints the source line of a Flow B fault.
- Flow B: a GDB script in the npm package (`gdb/erb.py`) reads a halted app on a board: its source line and
  call chain, last error, state, pools and nodes, and stops when a state changes. A backtrace shows the app's
  line in the VM's frame.
- Flow B: the debug table names handlers as the source writes them (`onPress`, or a callback's own name).
- Flow B: breakpoints and stepping from GDB (`erb break`, `erb step`, `erb next`, `erb finish`), with firmware
  built with `ERB_DEBUG_HOOK=1`. The app doesn't count the time a board is halted.
- Flow B: `erb locals` shows a function's parameters and locals by name, and `erb where` each function's
  parameters. `app.erdbg` is format 2.
- Flow B: `embedded-react debug-adapter` debugs an app from an editor through GDB, with a VS Code extension
  (`editors/vscode`) that registers it.
- Flow B: the debug adapter checks its GDB before a session and says what to change when it is too old or has no
  Python. Espressif's GDB gets a Python it was built for, with no `PATH` in the configuration. On Windows a Python
  that is installed and not on `PATH` is found through the registry: Python 3.8 for the Arm GNU Toolchain's
  `arm-none-eabi-gdb-py`, and one Espressif's GDB has a build for. A GDB with no Python names xPack's
  `arm-none-eabi-gdb-py3` beside it.
- `embedded-react flash` tries an esptool command again when it found no board, while a board's own USB port comes
  back from a reset. On Windows that is every command after the first.
- Flow B: a debugger stops when the app faults or a load is refused, with the reason and the handler that
  faulted (`erb faults`, and "Stop on app faults" in an editor).
- A hard fault's record holds the link register, the fault status registers, words of the stack, and where a
  Flow B app was. The error screen shows the app's source line beside the fault address.
- A Cortex-M fault handler that fills the record (`er_fault_cortex_m.h`). The RP2040 example uses it, and the
  ESP32 examples record a panic.
- `embedded-react decode-fault` prints a fault record's C call chain and the app's source line, from the
  firmware's ELF.
- Flow B: an update loop fault names the line where the last effect changed a state.
- Flow B debugger: expressions over an app's locals and state (`erb print item.label`, `rows.length > 3`), in
  an editor's hover and Watch too. They read the board and run nothing on it.
- Flow B debugger: a breakpoint takes a condition, a hit count and a log message (`erb break 41 if count === 5`,
  `erb log`, and an editor's Edit Breakpoint).
- Flow B debugger: Break on Value Change on a state in an editor stops on the line that changes it.
- Flow B debugger: lists, rows and objects open to their fields in an editor's Variables pane, and a row's
  field or a local can be set (`erb set rows[2].done true`).

### Fixed

- ESP32-S3 example: pausing in the debugger or writing flash no longer leaves lines on the screen until a reset. A
  build whose `sdkconfig` still has the old panel setting stops with how to fix it.
- ESP32-S3 example: rendering uses both cores again, in both flows. The second core's render task never started.

## [0.25.0] - 2026-11-20

### Added

- Flow B: `fontFamily` with an imported font. `build --aot` bakes each font at the sizes its text uses and
  puts it in the package.
- Flow B board examples reserve room for a package's fonts (`ERB_FONT_COUNT`).
- A rotated or scaled `<Svg>` is drawn through its transform, without the transform buffer, so it works
  at any size and with banding.
- A rotated or scaled `<Image>` is sampled through its transform, without the transform buffer.
- Flow B: a `transform` takes constant and state-driven entries, alone or beside animated ones, and
  `transformOrigin` is supported.
- Flow A: `er_runtime_follows_screen_size()` says whether the running app lays out again on a size change.
- Text in an `.svg` file is baked to vector outlines, so a file with text stays a vector.
- `<SvgText>` draws constant text as vector outlines inside an `<Svg>`, in both flows.
- Flow B: a drawing too long for one `<Svg>` fails the build. `ER_AOT_VECTOR_TAPE_MAX` sets the limit.
- `clip-path` and `mask` in an `.svg` file are drawn by the vector rasteriser, so a file that uses them
  stays a vector.
- `<ClipPath>` and `<Mask>` clip and mask shapes inside an `<Svg>`, in both flows.
- `strokeDasharray` and `strokeDashoffset` dash a stroke inside an `<Svg>`, in both flows, and
  `updateVector` shapes take `dash` and `dashOffset`.
- `strokeDashoffset` takes an animated value, which moves the dashes with no re-render.
- Dashed strokes in an `.svg` file are drawn by the vector rasteriser, so a file that uses them stays a
  vector.
- `<use>`, `<symbol>`, `<pattern>` fills and embedded images in an `.svg` file are drawn as vectors.
- An element with a `filter` in an `.svg` file is drawn as an image, so the rest of the file stays a
  vector. A glow or drop shadow is an image under the element, which stays a vector.
- `<Polygon>`, `<Polyline>`, `<Defs>`, `<LinearGradient>`, `<RadialGradient>` and `<Stop>` inside an
  `<Svg>`, in both flows, with `fill="url(#id)"` and `stroke="url(#id)"`.
- `fillOpacity`, `strokeOpacity` and `opacity` on `<Svg>`, `<G>` and every shape.
- The Svg docs list each element and attribute for a file and inline.
- Flow B: an app can be split across files. The compiler follows the entry's relative imports, and errors,
  the error screen and the debugger name the file (`erb break Card.tsx:12`).

### Changed

- `app.erdbg` is format 3: it lists the app's files, and a line names its file.
- The thermostat demo keeps its layout and model in `layout.js`.
- In an `.svg` file, an `opacity` multiplies into the one around it, `fill-opacity` and `stroke-opacity` fade a
  gradient, and a gradient with one stop paints its colour.
- A gradient fill or stroke carries its middle colour, so a board built without radial gradients draws a
  radial one as that colour instead of nothing.
- A `<pattern>` fill in an `.svg` file is one tile that the device repeats, so a fine pattern fits the tape.

- Asset packs are now version 3: the engine reads a font's glyph tables from the pack in place, so they take
  no RAM. Older packs no longer load, so rebuild the app with this version.
- `ErAssetsStorage` holds fonts only.
- Flow B: the font-size check reports against the family a text uses.
- Flow B: a package with more fonts than the firmware reserves reports both counts.
- Flow B packages are now format minor 21 and engine ABI 3. Firmware built before this version does not
  load them.
- An `.svg` file that references something outside itself fails the build.

### Fixed

- RP2040 example: the Flow B firmware starts again. A heap that began 4 bytes off an 8-byte boundary left
  the framebuffer 4 bytes short at boot. The link check now counts that and malloc's own room.
- Svg: a path closed after its shape ran out of points no longer reads past the point pool.
- The website playground starts again.
- The browser simulator's rotate control turns the app on the panel, so a quarter turn swaps its width and
  height.
- The browser simulator starts an app again when its size changes, so a layout picked from `screen` follows
  the new size. An app that listens to `Dimensions` or reads `useWindowDimensions()` still resizes live.

## [0.24.1] - 2026-11-18

### Added

- dma2d: `no_buffer_sync` in the config turns the page-flip copy off, and the engine renders what each
  buffer missed again.

### Fixed

- dma2d: the page-flip copy no longer tears the picture on some boards. The backend waits for the copy
  before the engine renders.
- ESP32-S3 example: the Flow A firmware builds again.

## [0.24.0] - 2026-11-17

### Added

- dma2d: a rotated panel page-flips. With `band_buffer` and `band_pixels` the engine draws through a small
  band buffer, so both LTDC framebuffers stay scan buffers.
- Engine: a backend that sets `band_pixels` gets each damage rect banded on its own, in strips of any shape
  that fit the budget. `er_rotate_copy_strip()` turns a strip into the panel's buffer.
- Engine: a page-flipping backend with `buffer_sync` copies what a buffer missed from the one shown last,
  so a change is rendered once, not once per buffer. The dma2d backend does this.

## [0.23.0] - 2026-11-17

### Added

- Engine: `er_set_display_rotation()` runs the app at 90, 180, or 270 degrees to a panel mounted against its
  scan direction. Touches and dirty rects are in panel coordinates, and `er_rotate_copy()` presents a rect from
  a logical-shape buffer.
- Simulators and desktop hosts take a display rotation (`ER_ROTATION`, or the web simulator's rotate control and
  `?rotation=`), so a rotated panel can be checked off-device. The SDL and software backends present through
  `er_rotate_copy()`.
- Flow A and Flow B take `screen` from `er_get_display_size()` when the host leaves the size at 0.
- Flow A: `er_runtime_set_screen_size()` gives a running app a new screen size with its state kept, for a panel
  that rotates live. `Dimensions.addEventListener('change', ...)` fires and `useWindowDimensions()` renders again.
- Flow B: `erb_set_screen_size()` gives a running app a new screen size with its state kept, when the size
  picks the layout already running. `examples/linux-aot` turns the panel a quarter turn on T. Package format
  minor 17.
- esp32-lcd: `er_esp32_lcd_backend_rotation_changed()` takes a new rotation while the app runs.
- The simulators resize and rotate without restarting the app. The SDL simulator turns the panel a quarter turn
  on T, and the SDL backend gains `er_sdl_backend_resize()`.
- Engine: `er_display_rect_to_panel()` turns a logical rect into the panel rect it lands on, for a backend that
  tracks its own damage.

### Changed

- esp32-lcd: `er_esp32_lcd_backend_init(panel)` takes its size and rotation from `er_set_display_rotation()`, and
  present turns through `er_rotate_copy()`. The overlay is only sent again after a capture or where the app draws
  over it. The S3 example sets the rotation on the engine and passes touches through as read.
- dma2d: the backend takes its size from `er_set_display_rotation()`. A rotated panel draws into a logical-shape
  `render_buffer`, and the new `er_dma2d_backend_present()` copies each frame's damage into the LTDC framebuffer
  turned and cleans the D-cache. It replaces `er_dma2d_backend_take_dirty()`.

### Fixed

- Flow B: `erb_set_wall_clock()` on a running app no longer builds list rows a second time. Packages need a
  rebuild.

## [0.22.1] - 2026-11-16

### Fixed

- Flow B: an integer in a text printed as `ld` on firmware linked against newlib-nano, whose printf has no 64-bit
  conversions. The VM now writes integers out itself.
- Flow B: `toFixed()` printed nothing on firmware linked against newlib-nano without `-u _printf_float`. The VM now
  works the decimals out in whole numbers.

## [0.22.0] - 2026-11-16

### Added

- Engine: `er_image_unload()` frees a registered image's slot, and `er_image_load_argb8888()` registers an image
  without scanning its pixels for opacity.
- Engine: `er_scroll_view_get_offset()` reads a ScrollView's offset and scroll range.
- `scrollTo(handle, {x, y})` scrolls a ScrollView from a ref and returns where it landed, in both flows. Packages
  are now format minor 16.
- Flow B: `onScroll` on a ScrollView, with `e.scrollX` and `e.scrollY`.
- `Alert.alert(title, message, buttons)` shows a stock dialog over the app, in both flows.
- Flow B: the `flexWrap` style.
- `Keyboard`: `dismiss()` in both flows, and in Flow A the show and hide events, `isVisible()` and `metrics()`.
- Engine: `er_keyboard_set_listener()` reports when the on-screen keyboard shows and hides, and
  `er_keyboard_get_frame()` reads the strip it covers.
- The `backgroundImage` style, as React Native takes it: one `linear-gradient()` or `radial-gradient(circle, ...)`
  behind a View, as a CSS string or a gradient object, in both flows.
- `backends/esp32-spi-lcd` and `backends/pico-spi-lcd`: built with `ER_LCD_DITHER=1`, they dither down to RGB565, so
  a shallow gradient or a fade shows no steps. Off by default.
- Engine: `gradient_corner` runs a linear View gradient to a corner of its box, whatever the aspect ratio. The
  engine ABI is now 2.

### Changed

- Engine: a view that draws nothing itself no longer repaints its box when it only moves or resizes.
- Engine: a transform with a scale of exactly 1 and no rotation is drawn as a plain offset, and keeps its shadow.
- Engine: a node whose only transform is a scale of exactly 1 is skipped like an untransformed one when a repaint
  does not touch it.
- Engine: View gradients interpolate premultiplied, are dithered against banding, and build only the pixels inside
  the repainted rect.

### Removed

- Engine: the unused `ERUI_FONT_SIZES` build option.

### Fixed

- Types: `LayoutAnimation` is typed, so TypeScript apps can call it.
- Engine: a scaled or tinted image wider than `ERUI_MAX_IMAGE_ROW_PIXELS` is drawn whole.
- Flow A: a `for...of` or spread over a string no longer hangs the ESP32-S3.

## [0.21.0] - 2026-11-14

### Added

- Flow B: template literals, `String(x)`, `toFixed` and `padStart` wherever a string is built: text, a string state,
  a list's string field, and a handler's `const`.
- Flow B: `slice`, `toUpperCase` and `includes` on strings. Packages are now format minor 7.
- Flow B lists: `items[i]` reads, nested, optional, and boolean fields, lists of plain values, a list passed to a
  component, and `.map` over an array built in render.
- Flow B lists: remove an item with `filter((_, i) => i !== n)`, `toSpliced(n, 1)` or a pair of slices, and update
  items with `map` and `with`. A list setter takes the updater form too. Packages are now format minor 8.
- Flow B lists: `filter` and `sort` (`toSorted`, or `sort` on a copy), in a setter and in render. Strings compare
  with `<`, `>` and `localeCompare`, by UTF-16 code unit. Packages are now format minor 9.
- Flow B: `split` a string into a list of strings, in a setter, in render, and in a handler's `const`. Pieces past
  the list's cap are dropped and reported. Packages are now format minor 10.
- Flow B: object state, with nested fields, written with spreads, an updater, or a ternary of objects. Objects can be
  built and destructured in handlers and in render, and passed to components.
- Flow B: object state of several shapes, told apart by a tag field like `kind`. A test on the tag narrows which
  fields can be read.
- Flow B: `switch` and early `return` in handlers, effects and helpers, and helpers that return a value, in handlers
  and in render. A helper that calls itself is still refused.
- Flow B: `for` and `for…of` loops in handlers, effects, and helpers, with `break` and `continue`, over list state,
  constant arrays and splits, or counted to a constant or a list's length. Handler locals can be `let` and reassigned.
- Flow B: `useMemo` and state updaters can have a block body. A memo works out its value as a helper does, and an
  updater can use locals, branches, and loops, setting the state at each `return`.
- Flow B: `useReducer`, inlined at each dispatch. Cases the action's type rules out are dropped, so a reducer can
  throw for an unknown type.
- Flow B: `createContext`, `<C.Provider>` and `useContext`, resolved at compile time to the nearest provider.
- Flow B: custom hooks, inlined at each call, so each call has state of its own.
- Flow B: `Button`, `ImageBackground` and `SectionList`, compiled to the trees they render in Flow A. A
  `SectionList`'s sections are fixed at build time, and a section's rows can be list state.
- Flow B: loops in `useMemo` and in helpers used as values, with `let` locals, `break` and `continue`. In render the
  value is worked out again when what it reads changes. A helper can be passed a list.
- Flow B: native modules, declared with `nativeModule<Sensors>('sensors', 1)` and a TypeScript interface. Handlers,
  effects, and timers call their methods with `Int`, `number` and `boolean` values, and the firmware registers each
  one in C.
- Flow A: native modules, through the bridge. The firmware gives the same `ErbNative` table to
  `ErRuntimeConfig::natives`, and a missing method stops the app when it loads.
- The simulators run a native module on a JS mock, `sensors.mock.ts` beside its interface, with its values
  converted as on a board.
- Native module events: the interface declares `events`, and `useNativeEvent(Sensors, 'reading', handler)` runs the
  handler each time the firmware posts one, while its component is mounted. The firmware declares them in its
  `ErbNative` table and posts with `erb_native_post()` or `er_runtime_native_post()`. A mock posts them with `emit`.
  Packages are now format minor 11.
- Optional native modules: `nativeModule.optional<Wifi>('wifi', 1)` loads on a board without the module, and
  `Wifi.available` says whether it is there. Calling one that isn't stops the app. Packages are now format minor 12.
- Native modules pass strings and `Int64` values, as arguments, results, and event values. Packages are now format
  minor 13.
- Native modules pass records, objects of those values, as arguments, results, and event values. Packages are now
  format minor 14.
- A guide to writing a native module. The S3, CYD, and RP2040 examples and both desktop hosts register the watch face
  demo's modules.
- An app can import native modules declared in another file or a package: `import {Can} from 'my-device'`. The
  package ships its `.ts` source, with the mocks beside it.
- `npx embedded-react native-header <package or file>` writes a C header for each native module: record structs
  with pack and unpack helpers, argument offsets, and an entry for the firmware's table.
- The board examples share a device package, `examples/device`, which the watch face imports its native modules
  from. The guide and the `watch-face` template are written around device packages.
- `Dimensions.get('window')` and `useWindowDimensions()`, the React Native way to read the panel's size. In Flow B
  they are worked out at boot, as the `screen` global is.
- Flow B: a `const` can destructure an object that folds, such as `const {width, height} = screen`, at module level
  too.
- Flow B: the shadow styles and `elevation`. All but `shadowOffset` can follow state.
- Flow B: `console.log`, `warn` and `error` in handlers, effects and timers go to the firmware's log hook
  (`ErbConfig::log`). A `--release` package leaves them out. Packages are now format minor 15.
- Flow B: `.start(callback)` on a `parallel` or `stagger` of several animations. The callback runs once they have
  all ended.

### Changed

- The watch face demo is in TypeScript, and its clock, temperature, steps, and level come from native modules instead
  of `useHostValue`. Its pages are the screen's size, so it runs on any panel.
- The TypeScript app template declares the timers.
- The TypeScript app template and the type tests use the ES2023 lib, which the device's QuickJS supports, so
  `with` and `toSpliced` type-check.
- Flow B prints a float with the fewest digits that read back as it, laid out as JS lays out a number, instead of
  six significant digits (`123456.7`, not `123457`).
- Flow B: a state-driven `&&` or ternary builds the branch it picks and destroys it when another is picked, so a
  package needs nodes for its largest screen rather than all of them. `visible={…}` keeps a branch built and toggles
  it.
- Flow B sizes each string state, list field and local from the values that can reach it, instead of giving every
  one 48 bytes. `ER_AOT_LIST_STR_CAP` now only sizes a string built from itself, like `setLog(log + '.')`, and a
  `slice` with a fixed length bounds one: `setLog(log.slice(-39) + '.')`.
- Flow B: a field a list item leaves out reads as `undefined`, as in JS, so `{item.n}` shows nothing instead of `0`.
- Flow B: a list's number field is a fraction when any initial item's value is one, instead of taking the first
  item's kind.
- Flow B: interrupting one animation of a `parallel` stops the rest, as in Flow A. `stopTogether: false` lets them
  run on.
- Flow B: an app whose state or refs hold a timestamp compiles in one pass, instead of again for each slot widened
  to 64 bits.

### Fixed

- Flow B: a list row's item passed to a component no longer fails to compile.
- Flow B: a handler, effect, or timer that reads a state after setting it reads the value its render had, as in
  React, instead of the new one. An updater still gets the latest value, and a second object setter given
  `{...user}` puts back the fields the first one changed, and its shape when it has several.
- Flow B: state a dep-driven effect sets is drawn at once, not at the next event, and a dep-driven effect no longer
  runs twice at boot.
- Flow B: a component without state of its own no longer reads its caller's state in place of a prop or local of
  the same name.
- Flow B: a `sequence` inside a `parallel` or `stagger` ends when one of its steps is interrupted, as in Flow A.
  It can now hold a spring or decay, and animate the same value more than once.

## [0.20.0] - 2026-11-05

### Added

- One Flow B package for every panel size. The compiler finds the layouts from the app's breakpoints, proves every
  size has one, and the panel's resolution picks one at boot. A project names no sizes, and `--screen` is now
  optional: it only drops layouts a product doesn't need.
- Flow B: a state's initial value derived from `screen` is worked out at boot, and so is `width={screen.width}` on an
  `<Svg viewBox>`, which then scales. A component can return a ternary on `screen`.
- `npm run aot` takes `--screen`.
- The Flow B runtime in `runtime/`: it verifies a package, then runs it in a fixed arena, with no
  QuickJS and no heap.
- `embedded-react build --aot` writes a Flow B package and prints the RAM, nodes, and flash it needs.
  It takes state, handlers, timers, effects, lists, animations, PanResponder, `<Svg>`,
  `setKeyboardConfig`, and values worked out from the screen size, so the thermostat demo builds as a
  package.
- A package carries a debug table, so the error screen names the source line (`App.jsx:41`).
  `--release` leaves it out, writing it beside the package as `app.erdbg`, and `--bake` writes the
  package as a C array (`app.erpkg.c`) for boards with no spare partition.
- `npm run erb:frames` checks packages against a golden image of each scenario, and CI runs it.
  `npm run erb:frames:record` records the images.
- One red error screen for both flows, drawn by the engine without the app's scene. It shows the reason,
  the source line, and the amounts involved. An uncaught JS exception in Flow A now shows it too.
- A native fault or watchdog reset can be recorded in no-init RAM and shown after the reset
  (`er_fault_record`, `er_fault_show_recorded`). The RP2040 and ESP32-S3 examples do this.
- CI fuzzes the Flow B loader, verifier, and VM with mutated packages, under ASan and UBSan.
- `er_set_screen_bounds` limits the scene to the panel. Flow B sets it from the panel it loads.
- Flow B boards keep two package slots in flash, active and staging. The last good package stays until a new one
  passes verification, and a package that fails falls back to it. With none installed, the first boot shows the
  error screen.
- `embedded-react flash` writes a package to the board's staging slot, and `embedded-react pack` writes a slot's
  image to a file.
- The CYD and RP2040 examples load their UI from a slot, so changing it needs no firmware rebuild. The ESP32-S3
  example has a Flow B build beside its Flow A one, and `-DER_BOARD_CRASH_TEST` forces a fault or a hang on the
  RP2040 and that build.
- On-device hot reload for Flow B: `embedded-react dev --device --aot` sends a package to the staging slot on every
  save. One that fails verification leaves the running app as it was and shows the reason. The ESP32-S3, CYD, and
  RP2040 examples take it when built with `ER_HOTRELOAD`.
- The Flow B runtime is on every firmware install channel: `embedded-react-runtime` on the ESP-IDF Component Registry,
  the PlatformIO library, and the GitHub Release tarball, now named `embedded-react-vX.Y.Z-src.tar.gz`.

### Changed

- **Breaking:** abbreviated public names are spelled out. In C that covers functions, struct fields, constants, and
  `ERUI_*` build flags: `ERRect::w` is now `width`, `er_anim_*` is `er_animation_*`, `ERB_ERR_*` is `ERB_ERROR_*`
  and `ERUI_SCRATCH_W` is `ERUI_SCRATCH_WIDTH`, for example. In JS, the keyboard's `gridCols` is now `gridColumns`,
  and the SVG `fillGrad` and `strokeGrad` props are `fillGradient` and `strokeGradient`.
- **Breaking:** the npm packages need Node 22.18 or later. Node 18 and 20 are past their end of life.
- Flow B refuses two image imports that share a file name, which used to show one image for both.
- A container whose asset packs fail to load, or don't fit the image and font registries, now fails
  with `ER_CONTAINER_BAD_ASSETS` instead of running with missing images and fonts. That includes an
  image format this firmware doesn't know, from a newer emitter, and RGB565 pixels on an odd address.
- `er_assets_load_pack` and friends now check the whole pack first and register nothing when it fails.
- Flow A node handles carry a generation, so one kept after its node is destroyed does nothing instead
  of reaching the next node to use its slot. Handles are no longer small integers.
- `npm run aot` and the `examples/linux-aot` desktop host now use a package, and `--package` is gone.

### Removed

- **Breaking (Flow B):** the generated C output: `embedded-react build --aot --c`, `app.gen.c`, `compileSource` and
  `npm run aot:same`. Use a package, in a flash slot or linked with `--bake`.

### Fixed

- The engine's ESP-IDF component publishes as `embedded-react`, the name the install command uses. It was going out as
  `engine`.
- The engine compiles on ESP-IDF and PlatformIO without setting `ERUI_MAX_VECTOR_NODES`.
- The on-screen keyboard's done key now calls `onSubmitEditing`. It only took the focus away, so a touch-only board
  could never submit.
- Flow B applies the stale-handle rule to a row built before a destroyed node, which used to go last, and
  to an animation of a destroyed node, which didn't stop a debug package.
- A node sized far past the panel no longer stalls a Flow B frame painting off-screen.
- NaN and out-of-range floats in percentages, dials, animated colors, and vectors no longer reach a
  float-to-int conversion.
- The Flow B verifier rejects a branch to just before the start of a function. It passed, and the VM read outside the
  code.

## [0.19.0] - 2026-10-27

### Changed

- The npm package moved from `bridges/quickjs/js` to `packages/embedded-react`.
- The container reader, `er_assets` and `er_hotreload` moved to a new `runtime/` library that doesn't
  link QuickJS. `er_hotreload_apply` is now declared in `er_runtime.h`.

### Fixed

- On 32-bit targets, a corrupt section length in a container could pass the bounds check.

## [0.18.0] - 2026-10-26

### Added

- `opacity` on `Text` and `Image`, static and animated, in both flows. `TextInput` takes an animated
  `opacity` too.

### Changed

- `onLayout` now reports `x`/`y` relative to the parent instead of the screen, in both flows, and the
  rect is also at `e.nativeEvent.layout`, as in React Native. A hidden node reports an empty box at 0,0.
- AOT: reading `e.layout` outside an `onLayout` handler is now a compile error.

### Fixed

- Animated `backgroundColor` and `color` now work, through `interpolate` with an `outputRange` of
  colors. A value bound to a color directly warns in Flow A and is a compile error in Flow B.
- A prop that stops being animated now repaints at its static value.
- A static `opacity: 0` now hides a `TextInput` or `Modal` instead of drawing it opaque.
- With the fade cache on, a node fading inside a faded parent now updates instead of freezing.
- Paint props on `<Svg>` now apply to its shapes in both flows, like a `<G>` around them all. Flow B
  no longer refuses them.
- Named colors now resolve the same in Flow A styles, SVG paint, and Flow B: one shared list with CSS
  values (`green` is `#008000`), matched in any case.
- Types: `index.d.ts` now matches the runtime for `StyleSheet`, `Animated`, `Easing` and `flexBasis`
  percentages.
- AOT: `useEffect(fn)` with no dependency list is now a compile error instead of running only once.
- Creating a node past `ERUI_MAX_NODES` now logs a line to stderr instead of failing silently, and
  unmounting a render that overflowed the pool frees all of its nodes.
- AOT: Flow B's fixed limits no longer drop data silently. An initial value or constant string too big
  for its buffer is a compile error, a node pool smaller than the app fails the C build, and a full list,
  a string cut short, or a full timer table logs a line to stderr.
- AOT: a multi-line `<Text>` keeps the space beside a `{value}` (`{count} items` no longer renders
  `5items`).
- AOT: a constant `==` or `!=` now folds with JS's loose equality (`undefined == null` is true)
  rather than strict equality (`===`/`!==`).
- AOT: a name on `Object.prototype` (`toString`, `constructor`, …) used as an enum style value, a named
  color, or an undeclared identifier is now a compile error instead of invalid C or a silent wrong value.
- AOT: a `setKeyboardConfig` layout with no layers, or a layer with no rows, is now a located compile
  error instead of C that fails to build.
- AOT: a list append resets the fields the new item leaves out to 0 or `""` instead of keeping a cleared
  item's values.
- AOT: an empty slot in a list append or an `updateVector` dirty rect (`[...items, , item]`) is now a
  located compile error instead of a compiler crash.
- AOT: a component's prop default can now use a module constant (`function Box({ size = SIZE })`).
- A view or `Image` with `aspectRatio` and only a height (or only a width in a column) now takes its other
  size from the ratio instead of from its content, and keeps its ratio when it flexes or is stretched.
- A translated view now moves its children with it, and a `Pressable` inside one can be pressed where it is
  drawn.
- With `ERUI_TRANSFORMS=FULL`, a rotated, scaled, or 3D-transformed node no longer leaves a trail when it
  moves after a commit whose only change was off-screen (a node outside the screen, or scrolled out of
  view, changing). That commit painted nothing, but recorded the node at its untransformed box, so the next
  move erased that box instead of the transformed area its pixels cover.
- A translated, rotated, or scaled node inside an `overflow: 'hidden'` container no longer leaves a trail
  when it moves after a frame in which an opaque view painted over it repainted only its own content (a pill
  sliding along a clipping bar under a panel whose child changes every frame). That frame recorded the node
  at its untransformed box, so the next move erased that box instead of the node's pixels. A container
  holding a rotated, scaled, or 3D-transformed node is now always painted under an opaque cover rather than
  skipped, as one without clipping already was.
- A `<Text>` with no height is as tall as the lines it wraps into at the width it gets, at most
  `numberOfLines`. It used to be laid out one line tall, so everything after its first line was cut off,
  and `numberOfLines` reserved that many lines even for a one-line label. As in React Native, a child is
  measured no wider than its parent's content box, so a long Text in a row wraps at the row's edge instead
  of running past it; a `flex: 1` Text wraps at the width it flexes to, and the row grows to hold it; a
  shrink-wrapped Text is as wide as its widest line.
- An `<Image>` with `borderRadius` or per-corner radii clips its bitmap to the rounded corners, with the
  same anti-aliased edge a background with those radii has. It used to draw square corners, so a rounded
  cover image, or `borderRadius` in an `<ImageBackground>`'s `imageStyle`, had no effect. Flow B accepts
  the radius keys on `<Image>`; it used to reject them with an `AOT:` error.
- Bold text, and a bold or letter-spaced span inside a `<Text>`, wraps at the width it is drawn with. A
  bold title slightly wider than its box used to be broken as one line at the regular advance and drawn
  past the box edge, cut off, instead of wrapping onto a second line; its centered or right-aligned lines
  sat a pixel per glyph off.
- In Flow A (QuickJS), `<Pressable disabled>` now withholds its press event handlers (`onPress`, `onLongPress`, `onPressIn`, `onPressOut`) so the engine skips the node during touch hit-testing, matching React Native and Flow B behavior.
- An `.svg` gradient coordinate that does not parse (`x1="abc"`) now takes its SVG default instead of
  being drawn as 0, so a bad `x2` no longer collapses the gradient to a flat color.
- Flow B: an `<Image>` with a constant source and a state-driven style (or an `<Svg>` drawn from a raster
  fallback with one) now shows its image. `app_update()` sets the node's props from defaults and left the
  constant image name out.
- Flow B: a `.start(onComplete)` on a spring or decay beside a longer delay
  (`Animated.parallel([Animated.spring(b, {toValue: 1}), Animated.delay(500)])`) compiles and calls its
  callback once both the spring and the delay have ended, whichever is last, as Flow A does. Interrupting
  or stopping the spring calls it at once with `finished: false`. It was an `AOT:` error since 0.16.0.
- Flow B: an `Animated` time that folds to `NaN` or `Infinity`, is negative, or is past the int range
  (`Animated.timing(a, {toValue: 1, duration: 0 / 0})`, a `delay`, `Animated.delay(ms)`, the
  `Animated.stagger(ms, …)` interval) fails with an `AOT:` error that names it and points at it, as do the
  times of a composition, or of a counted loop's passes, that add up past the int range. It used to be
  written into the generated C as it was (`duration_ms = NaN;`), which does not build.
- Flow B: a screen size or buffer cap that isn't a whole number in range (`ER_AOT_LIST_CAP=-1`,
  `ER_AOT_LIST_STR_CAP=1.5`, a `--screen` dimension past 32767) fails with an `AOT:` error that names the
  option or variable. Screen dimensions and `listCap` / `listStrCap` take 1–32767, `maxTextSpans` 1–255. They
  used to be written into the generated C as they were (`s_items[-1]`), which does not build, and a
  variable that didn't parse silently took its default; only a blank one does now.

## [0.17.0] - 2026-10-15

### Added

- Flow B: values derived from `screen.width`/`screen.height` are worked out at boot from the real panel
  instead of folded at compile time, so one build runs on every panel that picks the same layout. Module
  constants may use `Math.min`, `max`, `floor`, `ceil`, `round`, `trunc` and `abs`, and a `screen` branch
  whose sides differ only in values becomes one tree whose values are picked at boot.
- Flow B: `er_app_fits(w, h)` reports whether a panel picks the layout the app was compiled for.

### Fixed

- The CYD (no-PSRAM ESP32) example boot-looped on `assert failed: vApplicationGetIdleTaskMemory` since
  0.14.0: the engine's static RAM had grown until FreeRTOS could not allocate its first tasks. The example
  now sizes its node pool to the thermostat's 41 nodes plus one spare.

### Changed

- **Breaking (Flow B):** `er_app_build()` returns `bool`. On a panel that picks another layout than the one
  the app was compiled for, it builds nothing and returns `false`. The board examples check it and log how
  to regenerate, instead of `_Static_assert`ing the exact panel size.
- Flow B: a state change now re-sets only the nodes and drawings that read that state, instead of every
  state-driven node. On the thermostat, a setpoint step re-sets 2 nodes instead of 19, which halves the
  handler's cost on the ESP32-S3.

## [0.16.0] - 2026-10-14

### Changed

- **Breaking (Flow B):** every element declares the props, style keys, and children it lowers, and anything else
  is an `AOT:` error at the prop: an unknown prop, a style key the engine doesn't draw on that element
  (`opacity` on a `<Text>`), text outside a `<Text>`, or children on an `<Image>`. Props that were accepted
  and ignored (`<TextInput autoFocus>`, `<Modal transparent>`, a disabled `<Switch>`) are refused too.
  All of these used to compile and do nothing on the device.

- The Flow B compiler is now a module per stage, written in TypeScript. The generated C and the npm package
  are unchanged; running it from a repo checkout needs Node 22.18 or later.

- Rendering uses far less stack, with identical pixels. Each level of the node tree costs 288 B instead of
  456 B on the RP2040, and 400 B instead of 1,488 B on the ESP32-S3. Drawing a Text costs 848 B
  instead of 3,192 B. Touch hit-testing drops its per-level child array as well.

- Anti-aliased text draws faster: 2- and 4-bit fonts look up each coverage level from a small per-glyph
  table, which replaces four divides per pixel.

- A repaint that touches part of a scaled or tinted image (or of an RGB565 image drawn without a
  `copy_rect_fmt` backend) converts only the repainted part instead of the whole image. A small repaint over
  a 1880×880 bilinear-scaled image took about 20 ms on a desktop host, and now takes under 1 ms.

### Added

- `compileSource` takes the screen size and the buffer caps as options (`screen`, `listCap`, `listStrCap`,
  `maxTextSpans`), so one process can compile for several boards. One left out still falls back to its
  `ER_AOT_*` variable, now read on each compile rather than at import.

### Fixed

- The RP2040 watch example gives its stack an explicit 8 KB with a guard below it. The watch face needs
  about 3.1 KB, past the SDK's 2 KB default, and a deeper app now reboots the board instead of silently
  overwriting the framebuffer.

- Flow B lowers `<Text numberOfLines ellipsizeMode>`, `<TextInput onSubmitEditing onFocus onBlur>`,
  `<Pressable disabled>`, `<ActivityIndicator style={{color}}>`, a percentage `<Svg width>`, fragment
  children, nested ternaries (`a ? <A/> : b ? <B/> : <C/>`) and the gradients of a constant `<Svg>` shape.
  Each used to be dropped without an error.

- In Flow B, a `<Switch>`, `<Dial>`, `<TextInput>`, `<ActivityIndicator>` or `<Modal>` under a state-driven
  `&&` or ternary, or in a row of a state list, shows only while it is chosen. It used to stay visible.

- A Flow B `<Svg source>` with a style width or height bakes its drawing at that size, as Flow A does. It used
  to bake at the attribute's size and draw it clipped into the styled box.

- In Flow B, a later style size replaces an earlier one in the other unit: `[{width: '50%'}, {width: 30}]` is
  30 pixels. Both used to be written, and the percentage won.

- A Flow B transform entry beside an animated one, an animated `rotateX`, and a fifth `<Dial>` gradient stop
  fail with an `AOT:` error. They used to be dropped.

- A Flow B `Math.<name>` or `e.layout.<name>` that names a built-in object property (`Math.toString`,
  say) fails with an `AOT:` error. It used to compile to invalid C.

- In Flow B, a `.start(onComplete)` on an animation that moves nothing (an empty `sequence`, `parallel` or
  `stagger`, or only delays) calls its callback once the delays have passed, as Flow A does. It used to never
  call it.

- In Flow B, a `.start(onComplete)` waits out a trailing delay before calling its callback, as Flow A does. It
  used to call it as soon as the last animation finished. A callback on a spring or decay beside a longer delay
  is now an `AOT:` error.

- A Flow B `updateVector` shape with too few numbers (`arc: [10, 20]`) or an empty slot (`[1, , 3, 4, 5]`) fails
  with an `AOT:` error. It used to write `undefined` into the generated C, or crash the compiler.

- A Flow B list state item holding `NaN` or `Infinity` (`useState([{v: 0 / 0}])`) fails with an `AOT:` error.
  It used to start at 0, or write `Infinity` into the generated C. A field an item leaves out still starts at 0.

- A Flow B gradient on a state-driven `<Svg>` shape with a value that folds to `NaN`, `Infinity` or a
  non-number (`fillGrad={{type: 2, ax: 0 / 0, …}}`, `ax: 'oops'`) fails with an `AOT:` error. It used to be
  computed at runtime, or written into the generated C as an invalid cast.

- In Flow B, the parameter of a `setX(prev => …)` updater keeps the state's boolean type, so `prev === 1` is
  false for a boolean, as in JS. It used to compare the boolean as the number 1.

- In Flow B, a whole number past the int range that isn't a `Date.now()` time behaves as a JS number: it
  converts to float and divides by any number. It used to fail with "a 64-bit time value" errors.

- In Flow B, a `useState` or `useRef` that starts at a whole number past the int range starts 64-bit (past 64
  bits, a float). It used to write the value into an `int`.

- An auto-height row with `flexWrap: 'wrap'` grows to hold every wrapped line. It used to reserve a single line's
  height, so the lines below painted over the siblings that follow it.

## [0.15.0] - 2026-09-27

### Changed

- The starter that `npm create embedded-react` scaffolds is redesigned and responsive: it lays itself out from
  the panel size, so the same file fits a 240×240 watch face and an 800×480 panel.

- The documentation site opens in dark mode for new visitors, whatever their system theme. The toggle still
  switches to light, and the site remembers that choice.

### Added

- The browser simulator's host API gains `er_web_clear_persist()`, which forgets the state `usePersistentState`
  keeps across hot reloads, so a host can offer a true reset.

- A documentation site under `website/` (Docusaurus), deployed to https://embedded-react.dev by GitHub Pages on
  every push to `master`. It republishes this changelog and the roadmap from the repo-root files.

- The READMEs are now short pointers to the site, which is the one source of truth; the material they held (the
  engine internals, the bridge's external-RAM notes, the boards' WiFi and backend detail, the demo write-ups)
  moved there.

### Fixed

- The documentation site's menu opens on phones in dark mode. It had been clipped to the height of the top bar,
  so tapping the menu button seemed to do nothing.

## [0.14.1] - 2026-09-21

### Added

- Flow B compiles `Animated.loop` around an `Animated.sequence`, such as a pulse that grows and shrinks,
  as well as counted loops (`iterations`) and looped springs. An animation can be kept in a `const` and
  stopped later with `anim.stop()`, which the TypeScript types now declare as always present.

### Fixed

- The default starter now builds with `build --aot` and without font-size warnings. Flow B rejected its
  looped logo pulse, and its title and button text used sizes that aren't baked (17 and 15, now 20 and 16).

- In Flow B, a sequence now stops when one of its steps is interrupted, as it does in the simulator. It
  used to carry on, and could leave two animations driving the same value.

- The CYD example README's quick start closes its first code block before the orientation note, so the
  note renders as text, and the copy button grabs only the shell commands.

## [0.14.0] - 2026-09-17

### Added

- The ESP32-S3 example has a Wi-Fi build (`sdkconfig.defaults.wifi`). The thermostat's settings get a Wi-Fi
  page (scan, pick a network, type its password on the on-screen keyboard) and a time-zone picker, both
  saved on the board, and its clock sets itself over NTP. Wi-Fi is a build of its own because it needs
  internal RAM the board is short of, which it takes from the main task's stack headroom. The saved
  settings are encrypted; the first boot writes the key into the chip's eFuses, which is permanent.

- `<TextInput secureTextEntry>` draws a dot for each character typed, in both flows; Flow B used to
  accept the prop and show the text anyway. The thermostat's Wi-Fi password field uses it, with a
  SHOW button.

- `ErRuntimeConfig.install_host_globals` gives a host's own JS globals to every context the app runs in,
  including the fresh one after `er_runtime_reset`, before any app code runs.

- `Date.now()` and `performance.now()` now compile in Flow B, with the same surface as Flow A's lite
  profile. The generated C holds them as 64-bit whole milliseconds, so divide them by a constant with
  `%` or `Math.floor`/`ceil`/`round`/`trunc(a / b)`; a host sets the real time with
  `er_app_set_wall_clock()`. The engine
  clock is also exposed as `er_now_ms64()`, which does not wrap at 49.7 days.

- The thermostat demo has a clock: the time and date in its header, set from the settings sheet. It
  runs on `Date.now()`, so it needs no RTC, but it has to be set again after a power cycle.

- The frame instrumentation now splits the JS phase the way it already split raster: dispatch,
  reconcile, prop/tape marshaling, and the commit the pump drove, with `JSS`/`PKJ` overlay lines.
  Turning "JS is 40 ms" into "React is 30 of it" is what the bridge-performance work needs to be
  ranked by measurement instead of by reading the code.

### Changed

- A list no longer repaints on scroll steps that move it by less than a whole pixel, such as the slow end of a
  fling, since nothing on screen changes.

- A Modal with an opaque `backdropColor` no longer redraws the screen it hides each time something in it
  changes, such as a list scrolling inside a settings sheet.

- The ESP32-S3 example keeps the QuickJS bridge's tables in PSRAM, which frees 22 KB of internal RAM at
  no measurable cost per frame, and compiles in the on-screen keyboard, so a `TextInput` works on its
  touch panel. Its JS stack guard is now three quarters of the main task stack, so changing the stack size
  no longer means changing the guard either.

- CI now runs the QuickJS runtime tests, from source and as bytecode, against both of the bridge job's
  Linux builds (the native and the bare-metal allocator); they had only ever run locally. `ER_BRIDGE_BUILD_DIR`
  points the test runners at a bridge build other than `bridges/quickjs/build`.

- Building a board example against an AOT app generated for a _different_ board is now a compiler
  error instead of firmware that boots and lays out wrong. All three examples consume the same
  `dist/app.gen.c`, and a responsive demo folds its layout to the screen size at generate time, so
  `app.gen.h` now records what it was generated for and each board asserts it. The desktop AOT host
  also sizes its window from that, instead of defaulting to 800x600 whatever the app expects.

- One `ERUI_DIAGNOSTICS` knob replaces `ERUI_VECTOR_DIAGNOSTICS`, `ERUI_IMAGE_DIAGNOSTICS` and
  `ERUI_VECTOR_STORE_WARN`. A target that must not link `<stdio.h>` can now say so once: `0` drops
  every warning, `1` keeps the ones invisible on a real panel, `2` is everything. Defaults are
  unchanged.

- Constants that two places must agree on now live in one place: the shared engine pool sizes, the
  degrees/radians conversion the bridge and the engine apply in opposite directions, the CRC-32 the
  container and the hot-reload frame share, the spring timestep the two animation systems integrate
  at, and the bridge's vector staging caps — which now derive from the engine's and `_Static_assert`
  the ordering. Also named the unexplained tuning values around them (arc bbox sampling, keyboard row
  height, stroke tessellation, elevation shadows).

- Flow A now renders and paints a frame **once**, however many callbacks changed state in it. Timers,
  promise continuations and native events each used to run their own render and engine commit, so N
  animations on a frame cost N of both; they now share one. Measured on an ESP32-S3, each additional
  thing updating on a frame now costs 9.9 ms instead of 16.6 ms.

- `<Svg>` no longer reparses path data it has already seen. An `<Svg>` recompiles its whole op-tape
  whenever any part of it changes, so a moving needle re-ran the SVG `d` parser over every static
  shape beside it; parsed paths (and their transformed geometry) are now cached by `d` string.
  Measured on an ESP32-S3, re-rendering a 14-shape gauge dropped from 100 ms to 47 ms of JS per
  frame. Output is unchanged.

- Applying props is 1.2-2.4x faster. The bridge was re-hashing, reparsing, and re-comparing the same
  style on every commit: colors are now parsed once per string, enum tokens mapped once per value, and
  the change-detection hash over the ~1 KB prop bag reads a word at a time instead of a byte. Measured
  on an ESP32-S3, a `setProps` carrying three `rgba()` colors dropped from 114 us to 48 us and an
  unchanged one from 54 us to 38 us. Uploading an `<Svg>` op-tape is ~1.2x faster too, or ~13x on a
  build with the typed-array intrinsic, where the tape can be passed as a `Float32Array`.

### Fixed

- `er_scroll_view_set_offset` given NaN now leaves that axis where it is. It used to store the NaN, which the
  renderer and touch handling then converted to an integer, which is undefined behavior.

- `<TextInput editable={false}>` no longer accepts typing, in either flow. The engine was turning
  `editable` 0 back into 1.

- In Flow A, `<Modal backdropColor>` now works as a prop, as it already did in Flow B. Flow A read it only
  from the style and silently dropped the prop, so the thermostat's settings sheet had the default
  see-through dim instead of its solid backdrop.

- Dragging a scrollable list no longer presses the row the drag started on when you let go. Once the
  ScrollView (or a pan) takes the gesture, the row gets its press-out and no press, as in React Native.

- A container that takes the gesture on touch-down with `onStartShouldSetResponderCapture` no longer
  lets the `<Pressable>` under the finger fire `onPress` on release. A container that claims without
  capturing still leaves the press alone, as in React Native.

- A node that a touch handler unmounts now drops out of that touch. A `<Dial>` removed from its
  `onTouchStart` or `onResponderGrant` no longer starts a drag, and a node mounted while the finger is still
  down, even by that same handler, no longer picks up the rest of the touch.

- A touch handler that replaces the touched node or one of its ancestors no longer hands the touch to the
  node that took its place. The touch still bubbles up to the original ancestors that are left, even when
  the touched node unmounted itself, and the new node can't claim the gesture.

- Unmounting the focused `<TextInput>` now drops the focus with it. A node mounted right after could
  receive the typing meant for the old input, and the on-screen keyboard could stay drawn with nothing
  focused.

- `er_reset()` now ends every node of the old scene. A handler that resets the scene in the middle of a
  touch no longer has the rest of that touch reach the old nodes, and `er_node_in_use_count()` reports 0
  afterwards instead of the old scene's count.

- On boards that render on more than one core, reloading from a scene with an `<Svg>`, `<Dial>` or shadow into
  one without no longer leaves rendering on a single core for the rest of the session.

- Beside a timestamp, whole-number math inside `Math.floor`, `ceil`, `round`, `trunc`, `abs`, `min` and
  `max`, and `%`, is now worked out in 64 bits in Flow B, as JS would. It was cut to 32 bits first, so
  `Date.now() + Math.trunc(n * 100000 / 2)` saturated. `Math.abs`, `min` and `max` of ints also stay whole
  numbers now: they went through a float, so `Math.max(n, 0)` printed 1000000 as "1e+06".

- Flow B text now prints a float that is Infinity, -Infinity, NaN, or -0 the way JS does: "Infinity",
  "-Infinity", "NaN" and "0". It printed C's "inf", "-inf", "nan" and "-0", as after a division by zero.

- `Math.floor`, `Math.ceil` and `Math.round` of an int divided by an int are now exact in Flow B. They went
  through a float, which rounds a number past 2^24, so `Math.floor(16777217 / 1)` gave 16777216.
  `Math.trunc`, which Flow B did not support, now compiles too.

- A Flow B list whose float field holds a whole number (`0`, `2`) now compiles. The generated C wrote it
  as `0f`, which no C compiler accepts.

- A Flow B whole-number constant past 2^53 now reaches the generated C exactly. It was written the way JS
  prints it, which past 2^53 is a different number.

- A Flow B float constant past about 3.4e38 is now a compile error naming it, as NaN and Infinity already
  were, and one too small for a float is written as 0. Both reached the C as literals the compiler warns
  about. A whole number from 1e21 up in a float field is no longer written as invalid C.

- `%` on a float now compiles in Flow B, as JS's remainder; it used to emit a C `%` on a float, which no
  C compiler accepts. `%=` on a float ref works the same way.

- An `updateVector` dirty rect with a NaN edge is now dropped in both flows, leaving the engine's own
  damage (what changed in the tape, or the whole node), and a huge one is bounded at its edges and clipped at its corners, so it still covers what it says instead of wrapping or stopping short; the engine's
  `er_node_set_vector_dirty_rect()` does this for every caller. Flow A cast the rect to int unguarded,
  and Flow B turned a NaN edge into a zero-size hint that repainted nothing. An `<Svg>` whose changed
  geometry runs that far out repaints the whole node, where the damage rect the engine works out itself
  wrapped, or past the int range hit an undefined cast.

- An `<Svg>` arc swept through a huge or infinite angle no longer hangs the engine, and neither does a
  `<Dial>` with a huge start angle. A turn or more draws the whole circle, as a canvas arc does, even from
  a huge start angle or between ends too far apart to subtract, and a NaN or infinite angle draws
  nothing. A huge stroke width or radius, or a path point past the int range, no longer hits an undefined
  cast in the rasterizer.

- An `<Svg>` update that changes a gradient and moves a shape at once now repaints the whole node. Only
  the moved shape was repainted, so a shape filled with the changed gradient kept its old colors.

- A transform with a huge, lopsided, or infinite scale or rotation, or a 3D corner near the camera plane,
  no longer reaches an undefined float-to-int cast in the engine. Its coordinates clamp, and a matrix
  whose determinant or inverse overflows or goes NaN counts as singular, so the view paints untransformed,
  as it already did for a scale of 0. A view whose transform or shadow reaches far past the screen no
  longer leaves a trail when it moves or shrinks back.

- A NaN opacity, transform or shadow offset (a 0/0 in app math, say) now has a defined result instead of
  undefined behavior in C: the view is fully transparent, the transform component is ignored, and the
  shadow is not shifted. Flow B already made a NaN opacity transparent; Flow A and Animated now agree.

- A Flow B app that sets state nothing on screen reads now compiles. Its handlers called an
  `app_update()` that was never generated, which every C compiler rejects.

- A Flow B list setter's `items.slice(0, n)` now keeps what JS keeps, with a negative `n` counting back
  from the end. It used to leave the list's count negative, so the next append wrote outside the array.
  `items.slice(0)` no longer crashes the compiler, and a slice that does not start at 0 is now a compiler
  error instead of being treated as one that does.

- Integer division and float-to-int conversion in Flow B no longer hit undefined behavior in the generated
  C. A zero divisor gives JS's answer kept whole (`x % 0` is 0, `x / 0` saturates), and a float that is NaN
  or out of range becomes 0 or the nearest int. `Math.round` now rounds halves up as JS does, and a
  state-driven opacity clamps and rounds as Flow A does.

- Whole-number `+`, `-` and `*` in Flow B no longer overflow into undefined behavior in the generated C.
  A result too big for its C type now saturates at the type's limit, and constant math is worked out at
  compile time, so `30 * DAY_MS` stays exact.

- An AOT app whose timers are only cleared from a mount effect's cleanup no longer carries an unused
  `er_timer_clear()`, which warned under `-Wall`. That cleanup never runs on an MCU, so nothing called it.

- `Date.now()` no longer throws in Flow A. The default JS profile leaves `Date` out, so any handler
  that called it died on the spot; it now runs on the engine clock, and a host that knows the real
  time can hand it over with `er_runtime_set_wall_clock()`. `new Date()` still needs the Date
  intrinsic, and now says so. `performance.now()` also no longer wraps back to zero after 49.7 days.

- String concatenation in AOT text now works: `<Text>{'page ' + n + '/' + PAGES}</Text>` lowers to a
  printf format built from the parts. It used to be typed as arithmetic and emit invalid C, so the
  failure surfaced in the host compiler over a generated source the author never wrote. Also supported
  in a string `useState` setter and a `<TextInput value>`; anywhere else it is a located error.

- The AOT now lowers the four per-corner `border*Radius` styles, closing a gap where Flow A accepted
  a style Flow B could not express.

- An AOT style key with no lowering is now reported as unsupported instead of as "a state-driven
  value ... (static only)", advice that could not be followed when the value was already a literal.

- Booleans in the AOT now behave the way they do in Flow A: `{'on: ' + flag}` prints `on: true`, a
  bare `{flag}` child draws nothing (React's rule), nested spans included, and `flag === 1` is false.
  Flow B printed `1` and treated `true === 1` as true.

- A string state setter that reads its own slot (`setLabel(label + '!')`) now builds the new value in a
  temporary first. `snprintf` may not read and write overlapping objects, so an embedded libc was free
  to truncate or corrupt it.

- A ternary mixing a string branch with a numeric one (`{ok ? 1 : 'none'}`) is now a located AOT error
  instead of ill-typed C for the host compiler to reject.

- AOT text that mixes a string with anything else (`{'n=' + name}`) now builds under GCC. Every string
  goes into a fixed-size slot, so an over-long value truncates by design; GCC reports that intent and
  ESP-IDF compiles with `-Werror`, which failed the build. The generated file now says it is deliberate.

- Names now resolve the way JavaScript scopes them, in styles and props as well as text. A runtime
  binding — state, a memo, a prop, a `.map` row item, a handler or event parameter — always beats a
  module constant of the same name, and an inlined child component sees module scope plus its own props
  and consts, never the caller's locals. Previously the constant fold could quietly substitute the module
  value.

- Strings in positions C cannot express are handled instead of reaching the host compiler: string
  equality lowers to `strcmp` (ordering is refused: JS orders by UTF-16 code unit, the device holds
  UTF-8), a string used as a condition tests for non-empty (a bare `char[]` compared
  its address, which GCC rejects), a handler `const` copied from a string state gets its own buffer, and
  arithmetic on a string — `-`, `*`, `/`, `%`, a unary `+`/`-`, or a string driving a numeric style — is
  a located error.

- `undefined` behaves as it does in Flow A: a prop or style entry that is `undefined` — written out, or a
  prop a child component was never given — is omitted, and in text `{undefined}` renders nothing while
  `s + undefined` appends "undefined". Previously an absent prop could hide a node (`visible`) or put
  the word "undefined" in a `placeholder`. A `const` whose value is `undefined` folds like any other; a
  binding _named_ `undefined` is a located error.

- A local, parameter, or state that shadows a module constant now wins when AOT text is folded. The
  constant fold ran before the runtime bindings were consulted, so a shadowed name silently rendered the
  module value instead of the one the code uses.

- AOT text refuses `{cond && 'yes'}` with a located error instead of printing `1`. JS evaluates `&&`
  and `||` to one of their operands, which the emitted C has no way to reproduce; write the branch out
  as `{cond ? 'yes' : ''}`. A logical whose sides are both boolean still lowers.

- A board example built against an AOT app generated from a different _demo_ is now a compiler error
  naming the mismatch, rather than a pile of implicit declarations for host setters that demo never
  generated. The marker encodes the app name one-to-one, so two apps can never share one.

- A dep-driven `useEffect` in the AOT now runs its cleanup before re-running, so a `setInterval` it
  starts is stopped again on the next dep change instead of accumulating for the life of the app.
  Timer ids are generation-tagged so clearing an already-finished one cannot stop an unrelated timer.
  A cleanup returned from inside an `if` would still be dropped, and is now a located error.

- The AOT no longer drops an early `return` from a `useEffect` body — the guard is lowered, so the
  code after it stops running unconditionally. A `return` anywhere else (a handler, a timer or
  animation callback, an inlined helper) is now a located error rather than silence.

- A node moved by a native-driver transform animation no longer vanishes on hosts that repaint only
  the damage rect. Whether a subtree may be pruned is decided from a flag the layout pass caches.
  An animation-only frame skips that pass — so a translate that appeared after the last layout left
  the node prunable, and it was pruned away as soon as it slid clear of its layout box.

- Paint order and hit order can no longer drift apart: the compositor and hit-testing had
  byte-identical copies of the child-collection and z-order sort that define the relationship, and
  now share one. Same for the "can this node capture a transform" rule, spelled out by hand at seven
  sites, and the shadow/gradient prop copy — whose duplicated half of the multi-worker safety counter
  meant a fix to one branch either left parallel rendering off for good or raced on a modal's shadow.

- The four LCD backends disagreed about whether their dirty box was inclusive or exclusive while
  using identical function and field names, so lifting a flush loop from one into another left a
  one-pixel column of stale panel content. They are all exclusive now, matching `ERRect`, with the
  convention in the field names.

- The frame split no longer counts the same commit twice. React commits from inside the pump, so that
  `er_commit()` landed in the JS phase _and_ in layout+raster — the four phases claimed more time than
  the frame lasted and `other_us` sat at 0. JS now reports JS alone.

- A moving `<Svg>` shape no longer leaves part of itself behind. The incremental damage rect for a
  re-uploaded op-tape covered only the control points that changed, not the point each segment starts
  from — so a rotating needle repainted its tip and left the body stale, and the end appeared to
  detach from the rest for a few frames. Segments and curves are now bounded by their anchor too.

- A host that tore down its JS runtime and started another could have the second one inherit the
  first's cached prop names and parsed styles, because a fresh `JSRuntime` is often allocated at the
  freed one's address. `er_runtime_shutdown()` now drops that state; a host driving QuickJS directly
  can call `er_bridge_release_runtime()` itself.

- The ESP32-S3 example now brings its panel up instead of falling back to headless when the RGB
  bounce buffers cannot get 10 scanlines of internal DMA RAM — it tries smaller ones first. The
  reason a panel did not come up is also readable now: bring-up flips the board's USB mux, so those
  errors were logged while the console was down, and they are repeated once it is back.

## [0.13.0] - 2026-09-04

### Added

- `<TouchableOpacity>` now dims on press, in **both flows**. It was a bare alias of `<Pressable>` that
  did nothing on touch; it is now that same one node with its opacity bound to a press animation the
  engine runs in C, so the feedback costs no re-render (and no JS at all on a Flow B device). It owns
  its `opacity`, so animate that one on a `<Pressable>` instead — every other style prop is yours.
- Added `<Button>`, `<ImageBackground>` and `<SectionList>` — the React Native components that are
  just JSX over the primitives, implemented the way RN implements them, so RN source pastes in and
  runs. Flow A only for now: an AOT build rejects them by name and prints the tree to write by hand.
- Added `PanResponder`, in **both flows**. Drags, swipes, and flings come with the start point, the
  travel, and the velocity already worked out, and the gesture rides the engine's real responder
  negotiation: a granted pan owns the touch stream — a ScrollView won't scroll under it and yields a
  started scroll — with capture, rejection, and termination-request all supported. Flow B compiles the
  same source, the AOT lowering it onto that C responder system instead of transpiling the JS state
  machine, so an AOT app needs no JS on the device. The multi-finger join/leave callbacks
  (`onPanResponderStart`/`End`) are Flow A only, though `numberActiveTouches` counts fingers in both;
  RN's Android-specific `onShouldBlockNativeResponder` is out of scope everywhere.
- Raw touch events now carry the gesture: `e.dx`/`e.dy` (travel since touch-down) and `e.vx`/`e.vy`
  (px/ms). A flick is `onTouchEnd={e => e.vx > 0.4 && next()}` in either flow — no recognizer, and
  nothing an AOT handler could have computed for itself.
- The RN responder props (`onStartShouldSetResponder`, `onResponderGrant`, …) now work on every
  component (Flow A), for gestures that don't fit the pan shape.
- A ScrollView that yields a drag to another gesture responder now stops dead instead of coasting
  on its leftover momentum.
- The watch-face demo's swipe pager is now a `PanResponder` in both flows (the hand-rolled variant is
  gone). It gains flick-to-turn and no longer wedges mid-drag when a touch is canceled.
- The shipped TypeScript declarations now cover what the runtime actually supports. Touch handlers
  (`onTouchCancel` and the rest), `pointerEvents`, `<Image resizeMode>` and `tintColor`, per-edge
  borders and radii, shadows, absolute positioning, `fontStyle`/`lineHeight`/`letterSpacing`, and
  `onLayout`/`onScroll`/`onFocus` were all honored by the engine but missing from the types, so
  reaching for one was a compiler error. The SVG components are typed too — `<Circle cx r fill>`
  instead of `Record<string, unknown>` — along with node refs, `updateVector`, and `setKeyboardConfig`.
- `extraGlyphs` in `assets.config.js` — add your app's own characters to a font bake by writing them
  (or their codepoints) directly, instead of hoping a named glyph set covers them.
- Every asset bake now warns about characters the app renders that it has no glyph for, naming the
  font and the `extraGlyphs` line that fixes it. The engine silently substitutes `?` for them, so
  previously you only found out by looking at the device.
- Font-size discovery now folds constants, so a token-driven type scale bakes the sizes it means.
  A scale read as `fontSize: TYPE.title` — or handed to a component as a prop — used to bake nothing
  and collapse the whole app onto one size.
- Every asset bake now warns about a `fontSize` with no baked size, naming what it will render at
  instead, and about sizes it could not read at build time. Unbaked sizes snap silently at runtime,
  so previously you only found out by looking at the device.
- Added `<Dial>`, a native arc widget. Dials, gauges, and progress rings are now one engine node
  instead of a hand-built `<Svg>`. It draws a track, a value indicator, an optional backing band and
  segment gaps, and a knob — a circle, an image, or any child you want anchored to the value. The value
  is animatable, so a ramp runs in the engine with no JS per frame, and `adjustable` gives you
  drag-to-set handled entirely in C. Available in both flows.
- Dual-setpoint dials. `range` gives a dial two ends with a knob on each, for something like a
  thermostat's AUTO band. `minSpan` keeps the pair a set distance apart, pushing the far end along
  instead of stopping dead. `onChange` reports both values.
- `rx` / `ry` on `<Rect>`. Rounded rects no longer need hand-built `<Path>` arc data. Both flows, plus
  imported `.svg` files with `rx`/`ry` on a `<rect>`.
- `onValueChange` on `<Switch>` now works in Flow A. It had only ever fired in AOT builds.
- The engine now caches a static `<Svg>`'s built geometry, so repainting one under a moving sibling
  no longer re-tessellates it every frame — the repaint goes straight to the rasterizer. Animated
  tapes are unaffected, output is pixel-identical, and `ERUI_VECTOR_EDGE_CACHE=0` compiles the cache
  (and its RAM) out on tight boards.
- Per-phase raster timings. The perf overlay's RASTER number now splits into the four things it's
  made of — damage pre-pass, compositing, backend blits, and the dirty-flag sweep — so a slow frame
  names a culprit instead of a phase. A new `blit_px` counter shows how many pixels actually reached
  the backend, which against `dirty_px` gives you the frame's write amplification. Two new overlay
  lines (`RST` for the last frame, `PKR` for the worst), so `ER_PERF_OVERLAY_LINES` is now 7. All of it
  still compiles out with `ER_PERF_STATS=0`.
- A README section for the React Native APIs that are intentionally absent — `StatusBar`,
  `SafeAreaView`, `AppState`, `Appearance`, `Linking`, `AccessibilityInfo` and friends — saying why
  each is N/A without an OS underneath, and what to reach for instead.
- A README section documenting `<FlatList>` as a `ScrollView` alias — no virtualization, every row
  mounts and stays mounted — with the node budget a list costs on real boards and what to do with a
  long list instead. List virtualization is now a stated non-goal rather than deferred work: these
  panels show a few dozen rows, not thousands.
- `gc_threshold` on `ErRuntimeConfig`, plus `er_runtime_run_gc()`. QuickJS re-derives its collection
  schedule from the live set after every GC, so a big external-RAM heap mark-swept far more often than it
  needed to, with no way to change it. You can now hold a longer interval — or take the collector off
  automatic and run it where the pause doesn't show.
- A bridge README section on external-RAM hosts: what `gc_threshold` is worth (18% measured on the
  ESP32-S3), and that QuickJS recurses on the calling task's C stack — already fast RAM on ESP-IDF and
  STM32, and what `max_stack_size` needs to stay under. It also records why a size-tiered heap was
  built, measured (~2% on that board's cache-fronted PSRAM), and dropped.

### Changed

- Every AOT compile error now ends with the screen size the build folded its layout at, and says when
  that was the default. A responsive app picks its branch from `screen`, so compiling at the wrong size
  fails somewhere in a branch meant for another board with nothing pointing back at the cause.
- Anti-aliased vector edges no longer reach the display one run at a time. A row's AA pixels are built
  up in fast RAM and handed over a stretch at a time, with a long solid run still going out as a plain
  fill. Same picture pixel for pixel, 4-12x fewer driver calls, and a quarter off the render time of a
  swept `<Svg>` dial on an ESP32-S3.
- The software and Pico SPI display drivers stopped rescaling pixels by a factor of one, and no longer
  read the framebuffer for pixels that cover it.
- `ViewStyle` accepts object-valued entries, so `shadowOffset` and `transformOrigin` typecheck instead
  of colliding with the index signature.
- `<ScrollView horizontal>` is gone from the types. The runtime never read it — lay the content out
  with `flexDirection: 'row'` instead.
- `maxWidth` / `maxHeight` no longer accept a percentage string. Only `width` and `height` resolve one;
  everywhere else the engine ignored it.
- A `.svg` import is typed as the baked vector artifact it actually is, not as a path string.
- `<Image source>` and `<Dial knobImage>` no longer accept RN's numeric `require()` id. It carries no
  engine-side asset name, so it never resolved — import the asset instead.
- A rotated or scaled node that is too big to transform no longer costs trigonometry on every idle
  commit. The damage pass built the transform matrix and its bounding box first and only then asked
  whether the node could be transformed at all, throwing the work away when the answer was no.
- The engine no longer draws layers that something opaque covers. Painting was strictly bottom-up, so
  every layer inside a repaint region was drawn even where an opaque one buried it — a page background
  over a wallpaper over a root cost three fills where one would do. Measured on a 800x480 ESP32-S3
  with a page stacked over two full-screen layers: a full repaint drops from 95 ms to 33 ms, and a
  single row update went from 8.2 ms to 4.3 ms.
- Changing only a node's layout props no longer repaints its box. The node still looks the same, so
  the repaint now covers what the layout pass actually moved. A layout tweak on a full-screen container
  that lands every child back where it was used to damage the whole screen; on the same S3 panel that
  frame goes from 90 ms to 4.4 ms, and the screen updates 3.6x as often.
- Screens with many small independent updaters repaint far less. Damage tracking kept only four
  disjoint rects per frame, so a grid of dials cascade-merged toward one big box — and since a vector
  or arc node repaints wherever its background was erased, every dial then re-rasterized in full. The
  budget is now 16 (`ER_DAMAGE_RECTS_MAX`). Measured on an 800x480 ESP32-S3 with twelve dials all
  stepping at once: 12x fewer pixels repainted and 4.5x less rasterizing per frame. The two smallest
  no-PSRAM boards (CYD, RP2040) keep the old budget — they have a handful of updaters and no RAM to
  spare — so their builds are byte-for-byte unchanged.
- `<Svg>` shapes repaint much faster. Every render pass used to flatten, stroke, and sort a node's whole
  op-tape before the clip was applied — once per damage rect it straddled. Shapes now drop out against the
  clip before any of that, edges outside it never enter the list, the edge sort is a counting sort, and a
  stroke's smooth corners fold into the segments instead of each drawing its own join. Measured 17–35%
  faster on a full repaint and 35–85% on a damage-rect one, with output unchanged bar a subpixel corner.
- `<Svg>` arcs are much faster now. A plain `<Arc>` or `<Circle>` now goes through the same analytic
  rasterizer `<Dial>` uses rather than being tessellated, so the two render identically at a fraction of
  the cost. Shapes the fast path can't express exactly — a filled partial arc, a square cap, a gradient
  stroke, an arc joined to another segment — still take the old route, so nothing renders differently
  than it describes.
- Touch moves are coalesced to one per frame. Host report moves faster than frames, and under Flow A
  each one used to trigger a React render for a position already stale by the time it painted. The engine
  now dispatches only the newest move per finger, at the frame boundary. Down, up, and cancel are never
  coalesced, and a move that repeats the last position is dropped entirely, so a finger held still costs
  nothing. Nothing changes for a host — keep calling `embedded_renderer_touch()` for every sample. Two new
  entry points come with it: `embedded_renderer_flush_touch()` to dispatch pending moves immediately, and
  `embedded_renderer_set_touch_coalescing(false)` to get every point back for something like freehand
  drawing.
- The thermostat demo's dial is a `<Dial>` now, in both flows. That removed about 800 lines of op-tape
  building, per-touch repainting, and hand-expanded trig.
- `delayLongPress` sets the hold time before `onLongPress` fires, per node, in **both flows**. It was
  fixed at 500 ms for every press on the screen.

### Fixed

- A long press no longer fires `onPress` as well when the finger lifts. React Native treats the long
  press as replacing the tap, and an app that acted on both ran two actions for one gesture. A node
  with no `onLongPress` handler is unaffected — a long hold there is still an ordinary press.
- `setTimeout`, `setInterval` and `Animated` completion callbacks now fire in the WASM simulator. Its
  engine clock ran off the browser's animation frames, which stop while the page is hidden and cap each
  step at 100 ms — so time crawled or stopped, and nothing scheduled ever came due. The simulator now
  advances the clock by real elapsed time, and keeps pumping when the browser stops drawing.
- A decay (fling) animation no longer does an unbounded amount of physics when a frame runs long. Its
  integrator caps its step count, as the spring ones already did, so a fling caught by a stall coasts on
  for a few frames instead of jumping to where it would have landed.
- `<Svg>` no longer drops shapes wrapped in a fragment (both flows) or in a `{list.map(...)}` (Flow A).
  It only walked direct children, so a mapped list of shapes silently drew nothing. A child it still
  cannot draw now says so instead of vanishing: Flow A warns in the console, an AOT build fails.
- `pointerEvents="box-none"` no longer swallows touches that land on one of its own inert children.
  The hit test already skipped the node. However, every dispatch path then walked back up from the hit
  child and handed it the touch anyway — so an overlay wrapping a plain `<Text>` stole presses, raw
  touch events, and responder claims from whatever sat behind it. The node's own handlers are now
  skipped on that walk; its ancestors still receive the touch as before.
- A `ScrollView` with `pointerEvents="box-none"` no longer takes the pan. Auto-scroll was the one grant
  path that never checked pointer events; it now skips such a scroller and lets an outer scrollable
  ancestor scroll instead.
- Each host engine test now starts from an empty node pool. `er_tree_set_root()` only swaps the root,
  so every scenario's tree used to outlive it — a ScrollView flicked in one test kept coasting into
  later ones, firing callbacks into a stack frame that had already returned.
- Flex sizes now land on the same pixel grid as positions, so a row of `flex: 1` children fills its
  parent exactly instead of ending a pixel short. A leftover that does not divide evenly is spread
  across the children the way Yoga spreads it — three equal children in 100px are 33/34/33, not
  33/33/33 — and the same rule now sizes `alignContent: 'stretch'` wrap lines.
- A child too big for its parent now overhangs under `justifyContent: 'center'` / `'flex-end'`, as it
  does in React Native, instead of packing against the start edge. Negative free space was clamped to
  zero before `justifyContent` saw it, so the overflow lost its sign.
- Centred content now lands on the same pixel React Native does. Layout positions were truncated where
  Yoga rounds, so anything centred in an odd amount of free space sat a pixel early — about half of all
  centred layouts, on either axis. `justifyContent`, `alignItems`, `alignContent` and the space-* modes
  are all affected, for flow and absolutely positioned children alike.
- A child on a reversed flex axis (`flexDirection: 'column-reverse'` / `'row-reverse'`) is now held
  off the edge the axis starts from by the margin on _that_ side — `marginBottom` for
  `column-reverse`. Asymmetric margins landed the wrong one against the start edge, so a flow child
  and an identical uninset absolute child disagreed inside a reversed parent.
- `flexWrap: 'wrap-reverse'` now moves the wrap lines to the far cross edge, not just reverse their
  order. They stayed packed against the cross-start, so every child was off by the leftover cross
  space — a single line in a 160px-wide column sat 110px from where React Native puts it.
- An absolutely positioned child now measures from its parent's padding edge, as in CSS and React
  Native, instead of being pushed inward by the parent's padding. `left: 0` means the parent's edge,
  and percentage sizes are a fraction of the whole parent. The thermostat's settings sheet was the
  visible case: its full-screen overlay hung 18px off the right and bottom of the display.
- An absolute child with no `left`/`right` (or no `top`/`bottom`) now lands where it would have sat
  in flow, so the parent's `justifyContent` and `alignItems` place it — centring a parent centres an
  uninset overlay instead of parking it in the top-left corner.
- `left`, `top`, `right` and `bottom` now take a percentage (`left: '50%'`), in **both flows**. Only
  `width` and `height` did, so a percent-positioned overlay silently stacked in the corner.
- A percentage size on `<Dial>`, `<Switch>` or `<ActivityIndicator>` now beats their built-in default
  box in Flow B, instead of being overwritten by it.
- A `0%` length now means 0px instead of being read as "not set", in **both flows**. It matters most
  for `flexBasis: '0%'` (the `flex: 1 1 0%` idiom) and for an inset computed from a value that reaches
  0, such as a slider driven by `left: \`${value}%\``.
- An absolutely positioned node with no explicit size on an axis now grows to fit its content, like a
  flow node. It collapsed to 0 — invisible on screen, since children still painted, but hit-testing
  skipped the whole subtree and every touch inside it fell through to whatever was behind. `width`
  and `height` percentages and `aspectRatio` now resolve on absolutes too.
- Flow A now rounds fractional style dimensions to the nearest pixel instead of truncating them, so a
  layout built from a scale factor lands where Flow B's AOT already put it. The thermostat's dial and
  center readout drew a pixel off between the two flows because of it.
- `npm run parity` now renders Flow A from a packed `app.erpkg` container instead of a bare JS bundle,
  so both flows see the same baked images. The desktop host only registers assets from a container, so
  any demo with an `<Image>` was guaranteed to diverge — the thermostat's settings cog painted in Flow B
  and was simply missing from Flow A.
- `npm run parity` now compares the two flows at the same size on a Retina/HiDPI display. Both desktop
  hosts asked SDL for a HiDPI framebuffer, so a 320×480 scenario rendered at 640×960 — Flow A reads the
  screen size at runtime and filled the frame, while Flow B's layout had been folded from the scenario
  size at compile time and drew in one corner, reporting a 75% divergence that wasn't one. The harness
  now pins both hosts to the scenario size, and fails loudly if either frame comes back another size.
- `padding` now insets what a leaf actually DRAWS, not just the space layout reserved for it. `<Image>`,
  `<Svg>`, `<ActivityIndicator>`, `<Switch>` and `<Dial>` all painted across their whole box, so
  padding on any of them typechecked, marshaled, and then made no visible difference. A `<TextInput>`
  now takes its text inset from `padding` too, replacing the built-in 4px/3px per edge — set none and
  a field looks as it always did.
- `<TextInput>` painted nothing at all. It read its opacity from the wrong field, so every field
  composited at alpha 0 and vanished — background, border, text, and cursor alike.
- `padding` on a `<Text>` now lays out, in both flows. The engine measured an auto-sized text node's
  glyph run and stopped there, so padding on a label typechecked, marshaled, and then did nothing —
  the box never grew and the glyphs never moved. Padded labels and text-only buttons hug their letters
  no longer.
- `<FlatList>` now renders in Flow A. `data` and `renderItem` were dropped as unknown props, so a list
  drew an empty scroller with no warning; it now maps rows into a `<ScrollView>` exactly as the AOT
  already did. Props neither flow supports (`horizontal`, `onEndReached`, …) warn instead of vanishing.
- A prop that stops being animated now takes its new value. Binding an `Animated.Value` to a prop
  handed it to the engine for good, so setting that prop back to a plain number — or to a different
  `Animated.Value` — left the old value still writing it, and the number you set was overwritten on
  every commit. Applies to any animated style prop and to `<Dial value>`.
- Translucent regions on the ESP32-S3 no longer get a darker bar down their right edge when their
  width is not a multiple of 8. The SIMD blend does 8 pixels at a time, and the leftover columns were
  finished by a different rounding rule, so they landed a shade darker than the rest of the row.
- A `<Modal>` with a scale or rotate transform scrimmed only its own box instead of the page behind it,
  and left that scrim behind when it closed. The backdrop covers the whole screen, but a transformed
  modal was measured down a path that never knew that. A zoom entrance settling at scale 1.0 was enough
  to hit it.
- A scaled or rotated view too big for the transform scratch — or sitting inside another transformed
  view — repainted its whole region on every commit, forever. It renders untransformed in that case,
  and damage tracking didn't know.
- A view scaled down almost to nothing — or turned edge-on with `rotateY` — was left half-drawn, and
  stayed that way. Past that point the transform can no longer be undone, so the view renders
  untransformed, and damage tracking was still measuring it at its vanishing size.
- A shadow on one of those views was left behind when it moved, and clipped at its new position. Only
  the view's own box was repainted, and a shadow is drawn outside it.
- A shadow was left on screen when its view was unmounted, hidden with `display: none`, or simply had
  its shadow turned off. Only the bare box was erased in each case; the shadow is drawn outside it.
- Taps on one of those views missed it. It draws untransformed, but touches were still mapped through
  the transform, so the area that answered didn't overlap the area you could see.
- Taps were dropped for one commit after a scale or rotate collapsed to nothing. The view still shows
  its previous frame until the repaint, but touches were already being mapped through the new transform,
  which can no longer be undone. A `<Dial>` animating through that point lost drag samples the same way.
- `translateX`/`translateY` on an `<ActivityIndicator>` did nothing — the spinner stayed at its layout
  position while taps and repaints went to the offset one, and it repainted both spots on every frame
  forever.
- A spinning `<ActivityIndicator>` carrying any transform repainted the whole screen on every frame.
  Its spin angle lives in the same field as `rotate`, so damage tracking read it as a real rotation and
  gave up on bounding it. On an 800x480 panel that was ~10 fps — slow enough that the dots aliased
  against their own spacing and appeared to turn backwards.
- Unmounting a component mid-animation could hand its animation to an unrelated one. Node slots are
  recycled, and a destroyed node's animations kept running against whatever took its slot — an
  `<ActivityIndicator>` that disappeared while spinning left a plain `<View>` rotating on its own.
  Property animations, animation groups and `LayoutAnimation` are all cleaned up now.
- Taps on a view with `rotateX`, `rotateY` or `perspective` were matched against its flat layout box
  instead of the shape you see, so the parts leaning toward you didn't answer and empty space beside
  them did. (`ERUI_3D_TRANSFORMS` builds only.)
- A change to anything inside a rotated or scaled view didn't show up. The view's contents are drawn
  into a scratch buffer and mapped onto the screen. However, the damage tracker measured the changed child
  where it was laid out rather than where the mapping puts it, so the repaint missed the pixels
  entirely, and the change simply stayed invisible.
- Adding or removing a node under a see-through parent — a translucent background, a faded group, the
  soft edge of a rotated view — darkened it. Only the immediate parent was repainted, so it composited
  over the old pixels instead of a fresh background.
- Toggling `overflow` on a view left its children's overflowing pixels wrong. Hiding kept them on
  screen; showing never painted them back. Only the view's own box was ever repainted.
- A child that laid out past its faded parent's box vanished. `opacity` composited the subtree
  through a scratch region bounded by the parent's own rect, which cut the child out entirely — and
  the same child could later reappear at full opacity, unfaded, on a partial repaint.
- A view with a shadow that moved left its old shadow behind and had its new one clipped. Only the
  layout box was repainted, and a shadow is drawn outside it.
- An `<Svg>` path that closes without returning to its start left that closing side unstroked. The fill
  closed the shape, so a ring sector came out with one bare radial edge and a notch at the corner.
- A dial's conic gradient didn't re-color until you released the drag.
- A dial with a center readout couldn't be dragged; the readout swallowed the touch.
- A fast drag could jump to the wrong end of the dial.
- A press handler that unmounted its own node left the following `onPress` dispatch working from a stale
  node slot. The press chain now re-checks the node between callbacks.
- The Flow B AOT compiler no longer declares a C slot for a `useRef` the generated code never
  touches, so a ref that only holds a JS value (a callback, say) stops producing an
  `unused variable` warning in every consumer build.
- The shipped ESP32-S3 example built with an `unused variable` warning from the engine compositor. The
  3D-transform state was declared under a weaker `#if` than every use of it, so a build with
  `ERUI_3D_TRANSFORMS=0` never read it. (GCC device builds only — clang doesn't flag it.)
- `er_get_dirty_rects()` / `er_get_dirty_rect()` reported nothing on Flow A. React commits inside
  `er_runtime_pump()`, so the host's own `er_commit()` — a no-op — was wiping the answer before the
  host could read it. A commit that paints nothing now leaves the last painted rects in place.
- `er_get_dirty_rect()` reported nothing on a full repaint that no node had dirtied while `er_get_dirty_rects()`
  reported the whole screen. Both now report the region actually painted.
- Adding or removing a transform on a view left a rotated or scaled child inside it half-drawn. Only
  the outermost transform is rendered through the scratch buffer, so a change up top silently moves
  the child between its transformed shape and its plain box — and the repaint, which never expected
  it to move, stayed on the old one. The frame did not recover on its own.
- The web-sim build now finds a Homebrew-installed Emscripten. It looked for the CMake toolchain next
  to `emcc` on PATH, which for a packaged install is a symlink or a wrapper script pointing elsewhere.
  Set `EMSCRIPTEN_ROOT` to point it at any install it can't work out on its own.
- `node tools/web-sim/build.mjs` no longer wipes its build directory and recompiles everything on every
  run — it was checking a CMake variable the Emscripten toolchain never caches.
- The JS-heap regression test's "the GC actually reclaims" check now churns reference cycles, which
  only the collector can free. It churned plain objects before — QuickJS frees those by refcount on
  its own — so the check passed unchanged with the collector switched off.

## [0.12.0] - 2026-08-19

### Added

- `display: 'none'` hides a subtree without unmounting it. The node and everything under it drop out
  of layout, rendering, and hit-testing. However, the native nodes stay allocated with their props intact,
  so showing the subtree again is a repaint rather than a rebuild (build each page once, then flip between
  them, instead of tearing down and recreating a few hundred nodes in interpreted QuickJS on every page change).
  `visible`, which was listed as a passthrough prop but did nothing outside `<Modal>`, is now an alias for it:
  `visible={false}` means `display: 'none'`, with an explicit `style.display` winning over it (on
  `<Modal>` it keeps its existing meaning). Works in both flows — Flow A through `style` or the prop,
  Flow B as a static or state-driven style key — and is declared in the TypeScript types.

### Fixed

- Hiding a subtree with `display: 'none'` left pixels on screen when any descendant painted outside
  the hidden node's own box (an absolutely positioned child of a small container, for example).
  Layout stops maintaining a hidden node's descendants, so the damage pre-pass read them as
  unchanged-and-in-place, and they contributed nothing to the repaint; their footprint is now banked
  when the subtree is hidden, the same way a removed node is.

- A hidden subtree is no longer processed every frame. Props set on a node the paint walk prunes —
  which happens continuously, since React keeps rendering a cached page — used to leave dirty flags
  that nothing could ever clear, so the page re-damaged its own rect on every commit for the rest of
  the run. A hidden page now costs nothing per frame and reports no dirty rect.

- `display: 'none'` collapses the hidden node's computed rect, so `onLayout` reports the empty box it
  actually occupies instead of the one it had when it was last visible.

- Pixels vacated by a removed, destroyed, or hidden node are now reported through
  `er_get_dirty_rect()` / `er_get_dirty_rects()` as well as repainted. The node that owned them is
  gone from the render walk, so nothing contributed them to the reported rect, and a host that
  transfers only that rect left the stale content on the panel.

## [0.11.1] - 2026-08-18

### Fixed

- The STM32 DMA2D backend did not compile in 0.11.0 — `wait_pending()` was missing the brace closing
  its polling branch, so every function after it parsed as a nested definition. The poll now waits on
  a named mask (`DMA2D_ISR_DONE`: transfer complete, transfer error, or configuration error) rather
  than on every interrupt flag, so a refused transfer still ends the wait and an unrelated flag
  cannot end it early.

## [0.11.0] - 2026-08-18

### Added

- Opaque images now render through a copy fast path instead of per-pixel blending. Every image is
  scanned once at registration; if no pixel is transparent, repaints replace destination pixels
  outright — no framebuffer read-modify-write and no blend math — which is the common case for
  full-screen backgrounds that previously paid the full ~4 B/px blend cost on every repaint.

- Images can be baked as 16-bit RGB565 (`er_image_load_rgb565()`, or per-image
  `images: { name: { format: 'rgb565' } }` in `assets.config.js` for the JS pipeline): half the
  flash footprint and half the source-read bandwidth of ARGB8888. RGB565 is for fully opaque art —
  the baker rejects sources with transparency — and always uses the opaque copy path. Asset packs
  that use it are written as ERPK version 2 (with 4-byte-aligned pixel records); packs without
  RGB565 images still emit version 1, so existing firmware keeps loading them.

- Backends can take opaque image blits in the image's native format: a new optional
  `copy_rect_fmt` callback on `EmbeddedRenderBackend` receives the source buffer, its pixel format
  (`ERImageFormat`, now part of the public backend header), and the engine's guarantee that every
  pixel is opaque — one whole-rect call, no per-pixel alpha inspection needed. On DMA2D-class
  hardware that is a single M2M_PFC transfer; the bundled ESP32 RGB LCD backend implements it as a
  straight row `memcpy` on its RGB565 framebuffer. Without the callback the engine keeps the CPU
  expansion fallback, so existing backends are unaffected. This closes the gap where a 1:1 RGB565
  background decayed into per-scanline CPU conversion plus one backend call per row — on a
  format-aware backend a full-screen 16-bit background now costs the same single transfer as the
  ARGB path, instead of ~1M conversions and one row blit per scanline.

- The STM32 DMA2D (Chrom-ART) backend is implemented — `backends/dma2d/` is no longer a stub.
  Opaque fills become register-to-memory transfers, opaque copies become memory-to-memory with
  pixel-format conversion (including `copy_rect_fmt`, so an RGB565 image is converted by the
  peripheral's PFC in a single whole-rect transfer), and everything with alpha stays on a CPU
  source-over compositor — DMA2D's blender expects straight-alpha foregrounds while the engine
  emits premultiplied ones, so hardware blending would darken every anti-aliased edge. The
  backend is SDK-free: it carries its own register map (identical on F4/F7/H7/U5) and takes the
  peripheral base address in its config, so it drops into bare-CMSIS, HAL, or service-owned
  firmware alike, with optional hooks for interrupt-driven start/wait and Cortex-M7 D-cache
  maintenance and a `min_dma_pixels` floor below which tiny ops stay on the CPU. Framebuffers may
  be ARGB8888, RGB888, or RGB565, tightly packed or row-padded. Link it as the CMake target
  `er-backend-dma2d`.

- For STM32 LTDC targets, `backends/dma2d/README.md` now documents how to keep static full-screen
  art on a second LTDC layer so the engine (and the bus) never re-blit it at all, plus the
  page-flip loop (`er_set_display_buffer_count` + `er_dma2d_backend_take_dirty`/`set_framebuffer`/
  `er_display_present`) for double- and triple-buffered panels.

- The `copy_rect_fmt` opaque native-format blit is now implemented in the `esp32-spi-lcd`,
  `pico-spi-lcd`, and `sdl` backends, so every example gets the fast path — not just the
  ESP32-S3 RGB board.

- Running out of vector storage slots (`ERUI_MAX_VECTOR_NODES`) now says so in release builds. A
  `<Svg>` that cannot get a slot holds no geometry and draws nothing. Because slots go out in
  mount order, _which_ shapes vanish moves around as screens mount and unmount — on a panel that
  looks like random glitching rather than a pool that needs raising, and it previously cost a full
  debugging cycle to trace. The first refusal now prints one `stderr` line (once per process, even
  under `NDEBUG` — unlike the other vector pools, whose warnings are debug-only) and raises a flag
  the perf overlay shows as `!FULL` on its slot line (`VEC 8/8!FULL`), readable by hosts as
  `ERPerfFrame::vector_slots_overflow`. The marker appears only once a node has actually been
  turned away, since a screen that exactly fills the pool renders fine. `-DERUI_VECTOR_STORE_WARN=0`
  drops the `stderr` line (and with it any `<stdio.h>` dependency) while keeping the flag.

### Changed

- The ESP32-S3 example's on-screen perf overlay now shows only the four host metrics (FPS / CPU /
  PSRAM / IRAM) by default. The engine's frame diagnostics — the FRM/PK timing split, PKDRT repaint
  region, and VEC/IMG slot counters — are a debugging aid and are compiled out with the
  instrumentation that feeds them (`ER_PERF_STATS=0`) unless the firmware is built with
  `idf.py -DER_PERF_DETAIL=1`.

### Fixed

- A `<Modal>` whose style did not cover the whole screen drew its backdrop only behind itself: the
  rest of the page was never dimmed, and closing the modal left the dimming that had been drawn.
  The backdrop always covers the screen, so it is now tracked that way. Modals styled to fill the
  screen — which is what the demos and the docs show — are unaffected.

- Borders with a per-edge width or color, and dashed or dotted borders, ignored `borderRadius` and
  squared off every corner: they were drawn as four straight rectangles, which then overhung the
  rounded background. They now follow the same corners as the rest of the node, and a dash pattern
  is stepped around the perimeter, so it flows through the corners as one continuous run instead of
  stopping at each one.

- A border with a different color per edge changed color on a hard horizontal step in each corner,
  because the top and bottom edges claimed their full width. Adjacent colors now meet on a miter
  through the corner, the way they do on the web. The seam is anti-aliased like every other edge
  the renderer draws.

- A View with a border and no `backgroundColor` rendered as a solid block of the border color
  instead of an outline. The border was painted by filling the whole shape and covering the middle
  back up with the background — which does nothing when there is no background to paint. Borders are
  now stroked as a ring whenever the background can't hide them, so transparent, translucent, and
  gradient-backed nodes all keep what's behind them. Opaque backgrounds are unaffected.

- Gradient backgrounds are now clipped by `borderRadius`. A gradient painted its full rectangle, so
  its square corners poked out past the node's rounded ones — unnoticeable at a radius of 4, plainly
  visible by 16. It now stops at exactly the edge a solid `backgroundColor` would, anti-aliased
  corner fringe included.

### Added

- Frame instrumentation in the perf overlay (`engine/include/er_perf.h`). Each frame is now split
  into JS/commit, layout, raster, and present, alongside counters for dirty-rect area and vector /
  image slot usage — so a frame that spikes can be blamed on the right subsystem instead of guessed
  at. The worst frame is kept with its full breakdown until you reset it, which is what makes a
  one-off spike diagnosable after the fact. Wired up in the ESP32-S3 example and the desktop
  simulator; gated by `ER_PERF_STATS` (defaults to `ER_PERF_OVERLAY` unless overridden by the build).

### Changed

- The image registry is now sized by `ERUI_IMAGE_REGISTRY_MAX` (`-DERUI_IMAGE_REGISTRY_MAX=n`, or
  appended to `COMPILE_DEFINITIONS` on the ESP-IDF path), and the default rises from 32 to 128. It
  was a bare `#define` with no way to change it from a build, so an icon-heavy app that baked more
  than 32 images simply lost the ones registered last — no crash, no layout change, just a hole
  where the art should be. Slots cost ~80 B each on a 32-bit target, so the new default is ~10 KB of
  `.bss`; nothing scales with it per frame, and the two RAM-tight examples pin it lower rather than
  absorb that. The macro was renamed `IMAGE_REGISTRY_MAX` → `ERUI_IMAGE_REGISTRY_MAX` to match every
  other tunable; it lives in a private engine header, so no public API changes.

- Damage tracking now keeps up to `ER_DAMAGE_RECTS_MAX` disjoint dirty rects per commit instead of
  one bounding box, so two widgets updating in opposite corners repaint two small areas rather than
  the whole span between them. Display drivers that can flush multiple windows can read the rects
  via the new `er_get_dirty_rects()`; `er_get_dirty_rect()` still returns the covering box.

## [0.10.2] - 2026-08-03

### Fixed

- `native_ui_bridge.c`'s `apply_props` no longer probes all ~90 known prop names (`JS_GetPropertyStr`
  per name — a C-string hash + atom intern + lookup) against every `setProps` object regardless of
  how many keys it actually has. It now walks the object's own enumerable keys once via
  `JS_GetOwnPropertyNames` and dispatches each into a pre-interned atom table, so cost scales with
  the object's own key count instead of the full known-prop surface. A host microbenchmark
  (200k calls) measured ~7.6µs → ~3.0µs per `setProps` call for a typical 5-key style object (~2.5x),
  and ~7.1µs → ~3.7µs for an 18-key object (~1.9x) — narrower than the sparse case since the atom
  lookup cost still scales with the object's own key count, not the constant 90-name probe it
  replaced.

- `commitUpdate`'s JS-side prop marshaling no longer flattens a node's `style` redundantly. A
  `<Text>` update used to flatten the same style object up to four times and walk its children tree
  twice (once each in `splitAnimatedStyle`, `buildProps`'s prop bag, `buildProps`'s text-content
  build, and `buildTextSpans`) before a single value ever reached the bridge — costly JS/bytecode
  work on an interpreted MCU target, separate from and in addition to the prop re-serialization
  fixed below. The style is now flattened once per commit and threaded through to every consumer
  that needs it.

- Re-rendering a component no longer re-serializes every host node's props across the JS→C bridge
  when nothing actually changed. The reconciler's `prepareUpdate` used to rubber-stamp every update
  (`return true`), so a single state change re-marshaled the style/props of every re-rendered node —
  the dominant per-node cost of a Flow A update (~10 ms/node on an ESP32-S3) — even when the values
  were identical. It now diffs the old and new props by value and returns `null` when nothing
  observable changed, which makes React skip the commit for that node entirely. When something did
  change, a section-flag payload re-applies only the affected part: a new inline event handler
  re-registers the handler without re-serializing props, a `<Text>` re-uploads spans only when its
  content or style changed, and an `<Svg>` re-uploads its vector op-tape only when the tape's real
  inputs changed (shape children, `viewBox`, `width`/`height`, or the `source` artifact/box) — so a
  position-only style move, the interactive-drag hot path, no longer re-flattens declarative shapes
  every frame.

- Any state change that touched layout (a resized View, new text, a mounted/unmounted node) cost far
  more than a plain repaint, and the gap grew with how deeply nested the UI was. The flex engine
  measures each node's natural content size (a Text node's glyph run, or a container's summed
  children) before laying it out. However, that measurement was neither cached nor skipped when unneeded —
  a node D levels deep in the tree got its content remeasured D times as the layout pass descended one
  level at a time, and even a flat row of auto-sized text siblings was measured twice per commit. The
  layout pass now measures each node's content at most once per pass. It skips the measurement
  entirely when a node's size is already fully pinned (explicit width and height, or driven by
  `flexBasis`/percentage/`aspectRatio`) — for the common case of mostly fixed-size embedded layouts,
  the text-measuring work drops to zero.

## [0.10.1] - 2026-07-31

### Fixed

- Apps running the JavaScript runtime on a bare-metal board could run out of memory over time, even
  when the app itself was correct. QuickJS only cleans up unused JavaScript objects once it believes a
  certain number of bytes are in use, and it works that number out by asking the system how big each
  allocation was. On Mac, Windows, and Linux it gets a real answer; on a bare-metal chip (and inside the
  browser simulator) it silently got zero, so the cleanup never ran and memory use only ever grew —
  on one STM32 board, a few kilobytes per screen redraw until the board ran out. The same gap also
  meant the `memory_limit` setting could not actually cap the JavaScript heap. The bridge now supplies
  its own allocator that always reports real sizes, so cleanup and the memory cap work on every
  board without any host changes. Boards that supply their own allocator are unaffected and are now
  checked at start-up: if theirs cannot report sizes, a clear warning is logged instead of the problem
  going unnoticed.

### Added

- `er_runtime_gc_accounting_ok()`, so firmware can check at boot whether its JavaScript heap
  cleanup and memory cap are working, and refuse to start or show it on screen if not.

## [0.10.0] - 2026-07-30

### Added

- Gradients on hand-written `<Svg>` shapes. Previously only an imported .svg artwork file could carry
  one, so a shape you wrote yourself was always a flat color. A `fillGrad` / `strokeGrad` prop now works
  on `<Arc>`, `<Path>`, `<Circle>` and the rest, in both the JavaScript runtime and the compiled-to-C
  build, and inherits through `<G>`. In the compiled build the gradient may be driven by state — the
  thermostat's Auto band uses that for its warm-to-cool sweep, which follows the two setpoints as you
  drag them — and folds to a constant table when nothing about it changes. It may also be applied
  conditionally (`cond ? { … } : null`), so a shape can be gradient-filled in some states and a flat
  color in others.
- Redesigned the thermostat demo with a new cleaner, fully responsive design
- New example for the Waveshare RP2040-Touch-LCD-1.69, a small round-corner touch board. This is the
  smallest board supported so far: an RP2040 with 264 KB of memory and no PSRAM. It drives the 240 by
  280 screen and the capacitive touch panel, and runs the new watch-face demo. Tested building,
  flashing, and running on real hardware.
- New display backend for small microcontrollers that drive an SPI screen. It keeps one screen-sized
  image in memory and sends only the part that changed to the screen each frame. It is plain, portable
  C, so any board with an SPI display can reuse it by supplying two small functions.
- New watch-face demo with two pages you swipe between: a digital watch face (clock, day and date,
  battery, heart rate, and a live step counter) and a bubble level (a dot that rolls as you tilt the
  board, turning green when the board is level). It compiles ahead of time to C, so it runs on boards
  that have no JavaScript runtime.
- A new way to feed live device data into an app that is compiled ahead of time. You mark a value in
  the app with useHostValue, and the build generates a small setter function your device code calls to
  update it, for example, a step count or a sensor reading. This needs no engine changes and no
  JavaScript runtime.
- Real motion sensing on the RP2040-Touch-LCD-1.69 example. The board's accelerometer now drives a real
  step counter (using a simple step-detection algorithm) and the bubble level (using the direction of
  gravity). Both values reach the screen through useHostValue.
- Start a new project from a demo. `npm create embedded-react@latest my-app -- --template <name>` scaffolds
  a full example app (e.g. `thermostat`, `watch-face`) instead of the minimal starter, so you can build on
  a real UI or try one on your hardware right away; `--list` shows what's available. The demo apps are now
  self-contained projects wired to the `embedded-react` CLI.
- `embedded-react build --aot --screen <WxH>` bakes a target panel size into the ahead-of-time build, so a
  responsive app compiles to the layout that board actually renders (e.g. `--screen 240x320` for a small
  no-PSRAM display).

### Changed

- The Waveshare 7-inch ESP32-S3 example now keeps a single screen buffer instead of rotating three, which
  makes dragging noticeably smoother — on the thermostat dial, 15-16 frames per second before and 20-26
  after. Rotating buffers were costing more than they saved: each one remembers separately what it still
  needs redrawn, so a frame had to repaint its own changes plus the last two frames' as one combined area,
  and it had to rebuild that whole area from scratch rather than blending just what changed. With one
  buffer the area is smaller and the work per pixel is lower. The tradeoff is that drawing now goes into
  the buffer being shown, so a very large, very fast redraw could show a torn edge; dragging, theme
  switches, and opening and closing the settings sheet were all checked on hardware and are clean. A board
  that does tear can set the buffer count back to three, documented where it is set.
- Updated the examples and backends README tables to list what is actually implemented, and added rows
  for the new RP2040 example and its display backend.
- Rewrote the ESP32-2432S028R (Cheap Yellow Display) example README for clarity. A short intro and a
  quick start come first, followed by a plain-language how-it-works section, a tuning table that maps
  symptoms to fixes, and the pin list. The deeper detail moved below the get-it-running steps, and a
  duplicated explanation was merged.

### Removed

- Removed the music-player demo. It was an early bring-up test for the Cheap Yellow Display and never
  grew into a real example. The thermostat and watch-face demos now cover the same ground — dynamic
  layout, animation, and a full app — and there are the two starting templates going forward.
- Removed the old thermostat demo's app code (the arc-dial climate UI, its weather panel, and their
  artwork) to make room for a redesigned thermostat demo.

### Fixed

- Setting a text label's content directly from code (the `updateText` escape hatch) no longer re-measures
  every piece of text on the screen when it cannot possibly change the layout. A label whose width is fixed
  and that is limited to one line always occupies the same space whatever it says, so only that label is
  redrawn now. Live readouts driven this way get cheaper: on the 800 by 480 thermostat, dragging the dial
  updates the center temperature every few pixels, and that was triggering a full re-measure of the screen
  on about nine of every ten frames, roughly 5.7 ms each. Labels that can still change size — content-sized
  ones, or fixed-width ones allowed to wrap onto more lines — are unaffected and re-measure as before. The
  thermostat's readouts were given fixed boxes so they benefit.
- Fixed a permanent slowdown after scrolling. Once a list had been scrolled, every later frame stayed
  expensive for the rest of the run — nothing recovered it except restarting the device, not switching
  screens, not scrolling back. Rows scrolled out of view kept asking to be redrawn where they used to be,
  forever: scrolling moves a row, so it is reported as having moved, but a row that is now out of sight is
  skipped when drawing, and only drawing updates the record of where it was last drawn. So it stayed
  "moved" and kept the changed region of every frame propped open, which in turn defeated the shortcut
  that normally lets the engine skip untouched parts of the screen. A row with nothing left on screen now
  settles after its old area is cleaned up once and is still redrawn normally when scrolled back into view.
  Affects every app with a ScrollView or FlatList.
- Fixed division in apps compiled ahead of time to C. JavaScript always divides as decimals, but the
  compiler emitted plain C division, which discards the fraction when both sides are whole numbers. Any
  ratio built from the whole-number state stayed at 0 until the two sides were equal and then jumped to 1 —
  on the thermostat's small-screen dial, a fill and handle that sat at the bottom of the range until the
  setpoint reached maximum. Affects every ahead-of-time app.
- Fixed vector graphics silently disappearing when a drawing is wider than the buffer the renderer
  reserves for one row of it. It drew nothing and said nothing, because the warning behind that limit is
  compiled out of release builds — the enlarged thermostat dial vanished on the Cheap Yellow Display
  while its drag still worked. The board's buffer now covers the dial, and the limit is documented where
  it is set.
- The Cheap Yellow Display example can now run rotated. A single switch in the board header turns it to
  landscape, swapping the screen size, the panel axes, and the touch axes together so they cannot end up
  disagreeing. The example still ships in the panel's native portrait.
- Fixed a blank screen in the simulator's dev server when a demo or scaffolded app carries its own
  `node_modules`. The app's React and the library's React were resolved from two different places, giving
  two copies of React — every component then failed with "cannot read property 'useRef' of null". The dev
  server now pins React to a single copy, the same way the production bundler already did. Apps installed
  normally, where there is only ever one copy, are unaffected.
- Corrected the ESP32-2432S028R example docs: fixed the display backend description to match the
  current design, fixed the documented pixel-clock speed (40 MHz, was 20), fixed the expected startup
  log line, and replaced the stale music-player description with the thermostat dial the example
  actually builds. Verified the example builds, flashes, and starts cleanly on a real board.
- Fixed the ahead-of-time (AOT) compiler so a repeating timer started from inside an effect that has
  dependencies — or from an event handler — generates C that compiles. The timer's callback is now
  declared before it is used, which the watch-face demo needs for its swipe-to-settle animation.

## [0.9.0] - 2026-07-23

### Added

- Multicore rendering (opt-in). On builds made with `ERUI_RENDER_WORKERS` above 1, a host can
  hand the engine extra render workers (`embedded_renderer_set_workers`) — the engine never
  creates threads itself — and each frame's repaint is then split into horizontal slices
  rendered concurrently, one worker per core. Scenes using vector graphics or shadows fall back
  to single-core automatically, the fade cache keeps working (reads happen in parallel; a
  refresh borrows one single-core frame), and everything else — nested fades, transforms,
  text, gradients, images — renders in parallel. The default build is unchanged and stays
  exactly single-core.

- The ESP32-S3 example renders on both cores, and its memory system now runs PSRAM and flash at
  120 MHz (up from 80). The faster bus matters beyond speed: with both cores drawing, the RGB
  panel's continuous refresh from PSRAM was starved of bandwidth, and the picture visibly
  drifted — at 120 MHz there is headroom for both. 120 MHz PSRAM is an ESP-IDF "experimental"
  feature; the example also enables vsync-based panel-sync recovery.

- Ordered dithering on RGB565 panels (`ER_LCD_DITHER`, on by default with SIMD blending). Fading
  translucent or anti-aliased content used to shimmer as pixels flickered between color levels
  frame to frame; the quantization now lands as a fine, stationary checkerboard instead, which
  also softens gradient banding. The startup self-test covers the dithered math per pixel lane.

- SIMD blending on the ESP32-S3 (`ER_LCD_PIE`, on by default). The hottest drawing operation —
  blending translucent content onto the screen — now uses the chip's 128-bit vector unit, eight
  pixels at a time, roughly halving the cost of fades on a device. A self-test at startup verifies
  the SIMD output against the plain C version and falls back automatically if it ever disagrees.
- The ESP32 LCD backend can now draw directly into the panel's own framebuffers (`ER_LCD_DIRECT`,
  on by default for unrotated RGB565 panels with 2–3 framebuffers when `on_frame_buf_complete` callbacks are available). The intermediate framebuffer
  and the per-frame copy to the panel are gone — pushing a large update dropped from 20–35 ms to
  ~2 ms on the ESP32-S3 example. With three panel framebuffers (the example's new default) there
  is always a free buffer to draw into, so frames never wait on the display. Rotated and
  single-framebuffer panels keep the previous path.

- Fades now work at any size. A translucent group bigger than the scratch buffer used to silently
  render fully opaque; the engine now composites large groups in horizontal strips, so even
  full-screen fades render correctly — using far less reserved RAM than before.
- When a group truly can't be composited (very deep nesting, or a board with compositing turned
  off), each element is now dimmed individually instead of the transparency being dropped entirely.
- New board-tuning flags: `ERUI_SCRATCH_BAND_H` (strip height — smaller means less RAM) and
  `ERUI_XFORM_W`/`ERUI_XFORM_H` (the largest element that can be rotated or scaled). Defaults leave
  existing configurations unchanged.
- A fade cache (`ERUI_FADE_CACHE_W/H`, off by default). During an opacity animation the faded
  content doesn't change — only how transparent it is — so the engine now keeps the composited
  result and re-blends it each frame instead of redrawing everything. Measured 1.3–2.8× fade
  frame rate on device (nested fades gain the most); any change to the content invalidates the
  cache automatically.

### Changed

- Compositing needs much less memory. One of the two full-size transform buffers is gone, and the
  strip pool replaces four full-size opacity buffers — on the ESP32-S3 example the compositing
  buffers shrink from ~1.35 MB to under 300 KB.
- Rendering is faster on microcontrollers: the hottest pixel loops were reworked, and the ESP32-S3
  example keeps its compositing strips in fast internal RAM.

### Fixed

- A rotating or growing element could vanish mid-animation once its on-screen footprint outgrew the
  scratch buffer. Any on-screen size now renders; only the element's own size is limited.

## [0.8.0] - 2026-07-21

### Added

- A lite JavaScript profile. The runtime starts with only the built-ins the React runtime actually
  needs, and the same set runs everywhere — device, desktop, and simulator — so an app that works in
  development works on hardware. Anything extra an app needs (Date, Proxy, typed arrays, …) can be
  opted back in per host.
- Parser-less device builds. Firmware that only runs precompiled bytecode can drop the JavaScript
  parser entirely, saving about 60 KB of flash. The error overlay still works on such builds.
- Smaller release bundles. Built apps no longer embed their source text and debug tables — the
  thermostat demo shrinks from 1.14 MB to 260 KB. Development builds keep debug info so stack traces
  keep their line numbers.
- An optional hard cap on the JS heap: a runaway app fails with a catchable out-of-memory error
  instead of exhausting the shared system heap.
- The ESP32-S3 example uses all of the above: lite profile, no parser, and a 4 MB heap cap.

### Fixed

- Demo bundles no longer break when a demo folder carries its own `node_modules`. A second copy of
  React could sneak into the bundle and make every component throw at mount; the bundler now always
  uses the package's own copy.

## [0.7.0] - 2026-07-04

### Added

- Support for page-flipped / multi-buffer displays. Some panels rotate two or more framebuffers and flip
  between them in hardware, so the buffer being drawn into is a frame or two stale — with the standard
  single-buffer assumption, moved elements ghosted and some changes never appeared. Tell the engine how many
  buffers rotate (`er_set_display_buffer_count`) and signal each hardware flip (`er_display_present`), and it
  repaints enough per buffer to keep every one correct, with no extra full-screen buffer or host-side
  copying. The default is unchanged for single-buffer displays.

## [0.6.0] - 2026-07-01

### Added

- On-device hot reload over USB. Save an edit, and it streams to a connected board and swaps in live — no
  reflashing, no rebooting, and component state is kept across reloads. It's a development feature, turned
  off by default; the web simulator stays the standard way to develop, and release builds are unaffected.
- Automatic device detection for on-device hot reload. You can start it without naming a port: ESP32 boards
  are found automatically, and any other board is given an explicit port. New projects created with the
  scaffolder include a script for it, and the tool clearly explains what to do when it can't connect.

## [0.5.3] - 2026-06-29

### Fixed

- SVG gradients render again. Linear, radial, and conic gradients on vector shapes had regressed to drawing
  as transparent in the simulators; they now paint correctly.
- The simulator dev server no longer crashes when a requested file is missing. It returns a normal
  "not found" response and stays running instead of shutting down.

## [0.5.2] - 2026-06-28

### Fixed

- The simulators now enable every engine feature at full capacity. They previously left some limits at the
  lean device defaults, so features could silently disappear (for example, gradients dropping out past a
  certain count). Real device builds still use the lean defaults.

## [0.5.1] - 2026-06-28

### Changed

- The JavaScript and TypeScript starter templates ship an updated app icon.

## [0.5.0] - 2026-06-28

### Added

- TypeScript support, end to end. You can write apps in TypeScript, scaffold a TypeScript starter, and use
  it across every workflow — the simulator (with state kept across reloads), the static export, and both
  device build paths.
- Bundled type declarations. The package ships its own types for the public API, so imports are typed out
  of the box with no extra type packages to install.

## [0.4.1] - 2026-06-27

### Changed

- Animated scaling and rotation do less work per frame, with no change to how they look.

### Fixed

- Animated 2D and 3D transforms no longer repaint the whole screen every frame; only the area that actually
  changed is redrawn.

## [0.4.0] - 2026-06-26

### Added

- Import an SVG file and render it as a live vector graphic. It works on both device paths and supports the
  common SVG shapes and nesting.
- Gradients for vector shapes — linear, radial, and conic — on both fill and stroke.
- Automatic fallback for SVG features the vector engine can't draw directly. Those files are turned into a
  baked image at build time instead of losing content, with a build warning naming what triggered it.
- Configurable memory limits for vectors, with clearer warnings when a graphic exceeds them.

### Changed

- Conic gradients render faster on the device, with no visible change to output.

## [0.3.0] - 2026-06-16

### Added

- A build command that produces the device artifact from your own project — either a bytecode bundle for
  PSRAM-class boards or ahead-of-time C for boards without PSRAM. It needs no native toolchain, and the
  scaffolder template gains a build script.

### Changed

- The build command compiles device bytecode without needing a native compiler.

## [0.2.3] - 2026-06-15

### Fixed

- Fixed a crash ("maximum call stack size exceeded") that hit newly scaffolded apps on the first run of the
  dev simulator. The state-preservation transform was being applied to the installed library as well as
  your app; it's now limited to your own source.

## [0.2.2] - 2026-06-15

### Fixed

- Hardened looping animations so an animation that finishes instantly can't recurse into its next iteration.

## [0.2.1] - 2026-06-15

Maintenance release — dependency, security, and release-pipeline fixes. No changes to the component API,
the engine, or runtime behavior.

### Security

- Updated the build-time bundler dependency to clear two security advisories. embedded-react doesn't expose
  the affected functionality, so real-world impact was low, but the dependency is now patched.

### Changed

- Pinned and adjusted development dependencies, so security audits report clean and installs are reproducible
  across platforms.

### Fixed

- Fixed the release workflow so automated npm publishing completes reliably.

## [0.2.0] - 2026-06-15

First beta.

### Added

- A browser-based simulator that runs your app with hot reload, so you can develop without any hardware.
  The prebuilt simulator ships in the package, so there's nothing extra to install.
- The embedded-react command-line tool: run your project in the simulator with hot reload, or export a
  self-contained static playground to share.
- The create-embedded-react scaffolder for starting a fresh project, published as a companion package.

### Changed

- Documentation restructured for the beta — the project now carries READMEs plus a single roadmap and a
  contributing guide.

### Fixed

- Fixed looping animations built from a sequence (the ping-pong pattern), which could overflow the stack on
  the second pass; sequences now reset correctly each time they start.

## [0.1.1] - 2026-06-14

### Fixed

- Apps that use Math.PI in the ahead-of-time build now compile on all toolchains.

### Added

- Continuous integration and one-step release automation.
- Distribution through PlatformIO and a finalized ESP-IDF component.
- License and notice files are included in every distributed package, and Install and Releasing sections in the
  README.

### Changed

- Rewrote the npm-facing README and fixed links that broke on the package page.

## [0.1.0] - 2026-06-14

Initial public release.

### Added

- The engine: a React Native-style renderer written in C, with layout, text, images, vector graphics, and
  animation.
- Flow A: run React apps directly on-device for instant iteration on PSRAM-class microcontrollers.
- Flow B: compile apps ahead-of-time to C for microcontrollers without PSRAM.
- Backends for desktop development and for ESP32 SPI displays.
- A desktop hot-reload simulator.
- Versioning foundation with a single source of truth propagated to every artifact.
- The first publish to npm as embedded-react.

[Unreleased]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.31.0...HEAD
[0.31.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.28.0...v0.29.0
[0.28.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.27.0...v0.28.0
[0.27.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.24.1...v0.25.0
[0.24.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.24.0...v0.24.1
[0.24.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.17.0...v0.18.0
[0.17.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.16.0...v0.17.0
[0.16.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.14.1...v0.15.0
[0.14.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.14.0...v0.14.1
[0.14.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.10.2...v0.11.0
[0.10.2]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.5.3...v0.6.0
[0.5.3]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.5.2...v0.5.3
[0.5.2]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.2.3...v0.3.0
[0.2.3]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/TheMasterCoder007/embedded-react/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/TheMasterCoder007/embedded-react/releases/tag/v0.1.0
