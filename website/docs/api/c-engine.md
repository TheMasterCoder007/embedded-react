---
title: 'C engine'
description: "The engine's public headers: er_scene.h for nodes, props, commit, events, animation and assets, and er_host.h for the backend and input."
---

`er_scene.h` is the API both flows end at. Flow A reaches it through the bridge; Flow B's runtime
calls it directly; a firmware author calls a handful of it from the host loop. This page is a map
of the header, not a replacement for it: the header's doc comments are the reference for each
function's exact contract.

## Public headers

Everything in `engine/include` is public, and nothing else in the engine is. Every function starts with
`er_`, every type with `ER` and every constant with `ER_`; build flags start with `ERUI_`.

| Header                | Holds                                                                         |
| --------------------- | ----------------------------------------------------------------------------- |
| `er_scene.h`          | Nodes, props, commit, events, animation, images and fonts                     |
| `er_host.h`           | What a host gives the engine: the backend, render workers, the tick and input |
| `er_font.h`           | The baked font format, `ERBitmapFont`. `er_scene.h` includes it               |
| `er_pools.h`          | Pool sizes and the `ERUI_PROFILE` sets. `er_scene.h` includes it              |
| `er_perf.h`           | Frame timing, pool counters and the perf overlay                              |
| `er_error_screen.h`   | The error screen and the fault record                                         |
| `er_fault_cortex_m.h` | The Cortex-M fault handler                                                    |
| `er_debug.h`          | The descriptor a debugger reads from a halted board                           |
| `er_version.h`        | The engine's version                                                          |

## A host in miniature

```c
#include "er_scene.h"
#include "er_host.h"

er_set_backend(&my_backend);   /* fill/copy/blend/wait/frame_ready */

ERNode* root = er_node_create(ER_NODE_VIEW);
ERProps p;
er_props_default(&p);
p.width = 240; p.height = 320; p.background_color = 0xFF07111F;
er_node_set_props(root, &p);
er_tree_set_root(root);

for (;;) {
    er_touch(id, phase, x, y);  /* from the panel driver */
    er_commit();                               /* layout + paint the dirty region */
    my_backend_present();                      /* flush it */
    er_tick(dt_ms);             /* advance the clock, run animations */
}
```

A Flow B firmware replaces the node building with `erb_load()`, which verifies a package and builds its
tree, and adds `erb_tick(dt)` for the app's timers. A Flow A firmware replaces it with `er_runtime`, which
builds the tree from JavaScript.

## Nodes and the tree

| Function                                                                                    | Purpose                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `er_node_create(type)`                                                                      | Allocate a node from the fixed pool (`ERUI_MAX_NODES`). Types: view, text, image, scroll view, flat list, pressable, text input, activity indicator, switch, modal, vector (`Svg`), arc (`Dial`) |
| `er_node_destroy(node)`                                                                     | Return it to the pool, cancelling its animations                                                                                                                                                 |
| `er_node_ref(node)`, `er_node_deref(ref)`                                                   | A reference that stops resolving once the node is destroyed, even after its slot is reused. Hold one of these across app code, not an `ERNode*`                                                  |
| `er_tree_set_root`, `er_tree_append_child`, `er_tree_insert_before`, `er_tree_remove_child` | The tree                                                                                                                                                                                         |
| `er_node_first_child`, `er_node_next_sibling`, `er_node_get_type`                           | Traversal                                                                                                                                                                                        |
| `er_node_in_use_count()`                                                                    | Live nodes, for watching the pool                                                                                                                                                                |
| `er_reset()`                                                                                | Free every node and clear the root: a fresh scene                                                                                                                                                |
| `er_set_log(log, context)`                                                                  | Where the engine's warnings go: one line each, when a pool or buffer turns something away                                                                                                        |
| `er_limit_hits(limit)`                                                                      | How often a pool or buffer has turned something away since `er_reset()`                                                                                                                          |
| `er_set_screen_bounds(w, h)`                                                                | Limit the scene to the panel, for a scene you don't trust to fit it. Flow B sets it from the panel it loads                                                                                      |

## Props

`ERProps` is one flat struct covering every node type; `er_props_default()` initialises it and
`er_node_set_props(node, &props)` applies it, marking the node dirty. Its fields follow the
header's groups: layout (the Yoga properties, with `_pct` companions for percentage width, height and
insets, plus `display`), view visuals (background, borders, radii, opacity), interaction
(`pointer_events`, `hit_slop_*`, `long_press_ms`), text (`text`, `font_size`, `font_weight`, colour,
alignment, ellipsis), image (name, resize mode, tint), transform (`transform_translate_x/y`,
`_scale_x/y`, `_rotate_z`, `_rotate_x/y`, `_perspective`, `_origin_x/y`), shadow, and the per-widget
groups for activity indicator, switch, text input, modal, arc and gradient.

The engine does not copy a text node's strings. `text`, `font_family` and each span's `text` are pointers it
reads when it lays out and draws, so each must stay valid, and unchanged, until the node is given other props
or destroyed. Change a string's contents only just before the `er_node_set_props()` that tells the engine about
it. A string literal or a buffer that lives as long as the node needs nothing more; before freeing one a node
may still show, call `er_drop_text(string)`. A TextInput copies its strings.

Two calls set what a prop bag cannot hold: `er_node_set_text_spans(node, spans, count)` for
per-run text styling, and
`er_node_set_vector_ops(node, ops, n_ops, paints, n_paints, grads, n_grads)` for an `Svg` node's
shape tape, with `er_node_set_vector_dirty_rect` to limit its next repaint to a sub-region.

## Commit and damage

`er_commit()` runs the layout pass and paints every dirty node through the backend. Afterwards,
`er_get_dirty_rect()` returns the bounding box of what was repainted and `er_get_dirty_rects(out,
max)` the up-to-16 disjoint rectangles, both reporting the last commit that actually painted, so a
host can flush one transfer window per region. `er_layout_pass_count()` and
`er_text_measure_count()` count work done, for tests and tuning.

A page-flipping display tells the engine how many buffers it rotates with
`er_set_display_buffer_count(n)` (read back with `er_get_display_buffer_count()`) and reports each
flip with `er_display_present()`; the engine then replays damage into every buffer so none is stale.
With the backend's `buffer_sync` hook the missed damage is copied from the buffer shown last, not
rendered again. With its `buffer_scroll` hook a scroll moves the pixels of the last frame, and only
the strip that came into view is rendered.

A host that draws something of its own on top of the app, such as the perf overlay, can leave its
rect to itself with `er_set_reserved_rect(x, y, width, height)`: a commit that paints by damage rect
skips it, so the app is not drawn there only to be drawn over. A full repaint, a commit whose rects
cannot be cut and a full-width strip backend still paint it, so the host puts its pixels back wherever
the backend was asked to draw over it. Moving or clearing the rect repaints the old area on the next
commit. A rect on a screen edge costs the fewest extra passes.

A panel mounted against its scan direction sets `er_set_display_rotation(rotation, panel_w,
panel_h)` once at init, with `ER_ROTATION_0`, `_90`, `_180` or `_270`. The app then runs at
`er_get_display_size()`, the panel size swapped at 90 and 270. Touches and dirty rects are in panel
coordinates, and `er_rotate_copy()` presents a rect from a logical-shape buffer, turned;
`er_display_rect_to_panel()` turns a logical rect for a backend that tracks its own damage. Flow A's
`ErRuntimeConfig` and Flow B's `ErbConfig` take their screen size from `er_get_display_size()` when
it is left at 0.

`er_set_display_rotation()` can be called again while the app runs. A half turn (0 to 180) keeps the
app's size, so nothing else is needed. A quarter turn swaps it: in Flow A, call
`er_runtime_set_screen_size(0, 0)` next and the app lays out at the new size with its state kept. In
Flow B, call `erb_set_screen_size(0, 0)`, and `erb_load()` again when it returns false: the new size
picks another of the package's layouts, which starts over. The
backend has to follow too, since its logical buffer changes shape: esp32-lcd does on
`er_esp32_lcd_backend_rotation_changed()`, called between the two. A board that turns live sizes
`ERUI_SCRATCH_WIDTH`, `ERUI_MAX_IMAGE_ROW_PIXELS` and `ERUI_MAX_VECTOR_ROW` for the panel's longer
side.

## Events and input

`er_event_set(node, type, fn, user_data)` registers a handler for one event type on a node: press,
long press, press in/out, touch start/move/end/cancel, the responder lifecycle, layout, scroll,
value change (`Switch`, `Dial`), text input events. `er_responder_query_set(node, ...)` registers
the should-set predicate the engine asks during gesture negotiation. Touches arrive from the host
through `er_touch(id, phase, x, y)`; `er_touch_active_count()` reports fingers down.
Moves are coalesced to the newest one per finger per frame;
`er_set_touch_coalescing(false)` dispatches every sample instead, and `er_flush_touch()` /
`er_has_pending_touch()` let a host dispatch them before its own commit. A physical
keyboard feeds the focused text input through `er_key(keycode, utf8)`: a character goes in at
the cursor, `ER_KEY_BACKSPACE` and `ER_KEY_DELETE` remove the character before and after it, and `ER_KEY_LEFT`,
`ER_KEY_RIGHT`, `ER_KEY_HOME` and `ER_KEY_END` move it.
`er_scroll_view_set_offset` scrolls programmatically; `er_text_input_focus`/`blur`/`get_text`/
`set_text` drive a text input; `er_keyboard_set_config` swaps the on-screen keyboard, whose keys may each carry a `fill_color`, a `label_color` and an `icon` (`ER_KEYBOARD_ICON_*`) drawn in place of the label, and whose layer keys may be `one_shot` (back to the layer they were pressed on after the next character), and an input's `keyboard_type` prop picks which of its layouts it brings up (`ER_KEYBOARD_TYPE_DEFAULT`, `ER_KEYBOARD_TYPE_NUMERIC`, or `ER_KEYBOARD_TYPE_CUSTOM` plus an index into the config's `layouts`), its `max_length` prop the most characters typing may leave in it, its `return_key_type` prop (`ER_RETURN_KEY_*`) what the done keys read while it has the focus, its `multiline` prop wraps its text and has `ER_KEY_RETURN` add a line break, its `submit_behavior` prop (`ER_SUBMIT_BEHAVIOR_*`) has the key submit instead, and its `text` prop is its controlled text (an edit is undone unless the `ER_EVENT_CHANGE_TEXT` handler sets the text again), or with `text_is_default` only the text it starts with; `er_keyboard_set_listener` reports when it shows and hides, and `er_keyboard_get_frame` reads the strip it covers;
`er_arc_get_value(node)` reads a `Dial`'s current value.

A device with keys or an encoder and no touchscreen drives the [focus](./components.md#focus) from
`er_host.h`:

```c
/* An encoder: a turn steps the focus, the button activates it. */
if (turned_clockwise)
    er_focus_move(ER_FOCUS_NEXT);
if (turned_back)
    er_focus_move(ER_FOCUS_PREVIOUS);
if (button_pressed)
    er_focus_activate();
```

`er_focus_move()` also takes `ER_FOCUS_UP`, `DOWN`, `LEFT` and `RIGHT` for a keypad. Each returns whether
anything changed, for a key click. While a `Dial` or a `ScrollView` is edited (`er_focus_is_editing()`), the
same moves change it, so an encoder needs no second mode in the firmware. The first call after boot or after a
touch shows the ring on the focused node and moves nothing; call `er_focus_move(ER_FOCUS_NEXT)` once at start
on a device with no touch, so the ring is there from the first frame. `er_focus_set_ring(color, width)` sets
the ring (`ER_FOCUS_RING_COLOR`, `ER_FOCUS_RING_WIDTH` by default; width 0 draws none), and
`er_focus_set(node)` / `er_focus_get()` move and read the focus.

## Animation

The engine animates two things: a node property directly, and a standalone value bound to one or
more properties.

- `er_animation_start(node, prop, to, &cfg)` / `er_animation_cancel(node, prop)` animate a property in place.
- `er_animation_value_create()` makes a standalone float; `er_animation_value_bind(v, node, prop)` and
  `er_animation_value_bind_interpolated(v, node, prop, &map)` attach it, and a color prop takes
  `er_animation_value_bind_color(v, node, prop, &colors)` only. `er_animation_value_animate(v, to, &cfg)`
  drives it, `er_animation_value_set`/`get` read and write it, `er_animation_value_unbind_all` and
  `er_animation_unbind_prop` detach, `er_animation_value_destroy` frees it. This is what an `Animated.Value`
  is.
- `er_animation_sequence`, `er_animation_parallel`, `er_animation_stagger` group animations; `er_animation_stop(handle)`
  stops any of them. `er_interpolate` maps a float through a breakpoint table, and
  `er_interpolate_color` maps one onto colors.

`ERAnimationConfig` selects the algorithm (`ER_ANIMATION_TIMING`, `ER_ANIMATION_SPRING`, `ER_ANIMATION_DECAY`), the
easing (`ER_EASE_LINEAR` through `ER_EASE_ELASTIC_OUT`, or `ER_EASE_BEZIER` with four control
points), `duration_ms` and `delay_ms`, the spring's `stiffness`, `damping`, `mass` and `velocity`,
decay's `deceleration`, `loop` and `loop_reverse`, and an `on_complete` callback.

Layout animations take their own `ERLayoutAnimationConfig` (timing or spring, a `uint16_t duration_ms`,
easing and spring constants): `er_layout_animation_configure_next(&cfg)` arms it for the next commit, and
`ER_LAYOUT_ANIMATION_EASE_IN_EASE_OUT`, `ER_LAYOUT_ANIMATION_LINEAR` and `ER_LAYOUT_ANIMATION_SPRING` are ready-made.
`er_layout_animation_has_pending()` reports an armed config the next commit has not consumed yet.

## Assets

`er_image_load(name, argb, w, h)` and `er_image_load_rgb565(name, rgb565, w, h)` register an image
under a name; `er_font_register(family, font)` registers one baked size of a font (a `ERBitmapFont`,
which carries its pixel size, up to `ER_FONT_SIZE_MAX`, 500). These reference the bytes in place, so flash-resident assets cost no
RAM; `er_font_load(name, buf, len)` instead copies a font blob into the `ERUI_FONT_POOL_BYTES` pool.
A Flow B package and a Flow A container register their packs on load.

An image made at runtime, such as a decoded cover or avatar, goes through
`er_image_load_argb8888(name, argb, w, h, opaque)`, which takes the opacity from the caller instead of
scanning every pixel. `er_image_unload(name)` frees the slot, after which the pixels can be freed;
`er_image_clear()` unregisters every image.

## Time

The engine has one clock, advanced by the host: `er_tick(dt_ms)` moves it and runs
due animations. `er_now_ms()` and `er_now_ms64()` read it; JavaScript's `performance.now()` and
`Date.now()` are the 64-bit one.

### Sleeping between frames

`er_next_frame_ms()` reports how long the host may wait before its next frame, counted from the last
`er_tick()`:

| Returns               | Meaning                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| `0`                   | A frame is due now: a change is waiting to be painted, or something is moving                            |
| a time in ms          | Only a delay is counting down: an animation's delay, a held press, a key repeat, the text cursor's blink |
| `ER_NEXT_FRAME_NEVER` | The scene is at rest until the host hands it something new                                               |

A firmware with a runtime asks the runtime instead, which adds the app's timers (`setTimeout`,
`setInterval`) and asks the engine: `erb_next_frame_ms()` in Flow B, `er_runtime_next_frame_ms()` in Flow A.

```c
for (;;) {
    const uint32_t wait_ms = erb_next_frame_ms();
    if (wait_ms == ER_NEXT_FRAME_NEVER) {
        sleep_until_woken();             /* no timeout: only the firmware's own wake sources */
    } else if (wait_ms > 0) {
        sleep_until_woken_or(wait_ms);   /* light sleep, stop mode or a blocked task */
    }

    const uint32_t now = now_ms();
    er_tick(now - previous_ms);          /* the time slept, before the touch is handed over */
    erb_tick(now - previous_ms);
    previous_ms = now;

    read_touch();                        /* er_touch() */
    if (erb_next_frame_ms() == 0) {
        er_commit();
        my_backend_present();            /* paces the frames that are drawn */
    }
}
```

- What wakes the firmware early is the firmware's: a touch interrupt, a sensor a native module posts from, package
  bytes arriving for a hot reload.
- Tick before handing a touch over. An animation or timer the touch starts would otherwise be given the time the
  firmware slept.
- Ask again after a touch or a native event: either can make a frame due.
- A firmware that polls its touch controller cannot sleep past the poll. It can still skip `er_commit()` on a
  frame that is not due, which is what the board examples do.

## The backend struct

`er_host.h` declares `ERBackend`: `fill_rect`, `copy_rect`, `blend_rect`,
`wait`, `frame_ready` and a `context` pointer, plus the optional banded rendering (`band_height` or
`band_pixels`, `band_begin`, `band_flush`), format-aware copy (`copy_rect_format`), page-flip copy
(`buffer_sync`) and scroll move (`buffer_scroll`) extensions. `fill_rect` and `copy_rect` are required:
`er_set_backend()` refuses a backend without them and logs which one is missing, unless
`ERUI_DIAGNOSTICS` is 0.
[Engine and backends](../concepts/engine-and-backends.md) explains the contract and
[Writing a backend](../internals/writing-a-backend.md) the conventions.

:::warning[Experimental]

Render workers may change in a minor release. See the [Stability policy](../stability.md#experimental-surfaces).

:::

A multicore host
passes its render threads with `er_set_workers()` and calls
`er_render_worker_execute(k)` on worker `k` when dispatched (only with `ERUI_RENDER_WORKERS` above 1).

## Instrumentation

`er_perf.h` times each frame's layout and raster phases, keeps the worst frame seen with its full
split, and counts repainted pixels and pool usage; its `er_perf_overlay_draw()` draws it on the panel. The
[Performance](../guides/performance.md#measuring-on-the-device) guide shows how to read it.

## The error screen

`er_error_screen.h` draws one full-screen panel for any failure an app causes, in both flows: a title,
the reason, the amounts involved, the source line, a hint, and a detail such as a stack trace.
`er_error_screen_show()` copies the text, and while it is up `er_commit()` paints it with fills and the
built-in font instead of the scene and drops touch input. `er_error_screen_hide()` gives the scene back, and `er_error_screen_resize()` gives a showing one a new
size after the display changes.
Flow A's `er_runtime_show_error()` and Flow B's `erb_show_error()` both use it.

A fault in native code can't draw when it happens. The firmware keeps an `ERFaultRecord` in RAM the
boot leaves alone, fills it from its fault handler with the `er_fault_record` functions, and calls
`er_fault_show_recorded()` at the next boot. The record holds the program counter, the link register,
the fault status registers, words of the stack and where a Flow B app was, and `er_fault_text()` writes
it as a line of hex for `embedded-react decode-fault` to trace on the host. On a Cortex-M board
`er_fault_cortex_m.h` is the handler that fills it. See
[A hard fault with no probe attached](../internals/flow-b-packages.md#a-hard-fault-with-no-probe-attached).

## Building the engine

```bash
cmake -S engine -B build -DBUILD_TESTING=ON -DERUI_PROFILE=DESKTOP
cmake --build build
ctest --test-dir build --output-on-failure
```

The engine is a CMake static library named `embedded-react` and needs only a C99 compiler and
`<math.h>`. Its feature flags are listed in [Memory](../guides/memory.md#the-engines-pools).
