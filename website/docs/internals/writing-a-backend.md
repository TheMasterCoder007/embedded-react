---
title: 'Writing a backend'
description: 'The five callbacks, the optional extensions, and the conventions learned from the backends that run on hardware.'
---

A backend is the only part of the stack that knows about hardware. It is one folder per rendering
API or peripheral, not per chip: any STM32 with a Chrom-ART blitter uses `dma2d`, any RP2040 with an
SPI panel uses `pico-spi-lcd`. Before writing one, check whether an existing backend already covers
your display; a new board is usually a new `board.c` in an example, not a new backend.

## The contract

```c
#include "er_host.h"

static void fill (uint32_t argb, int x, int y, int w, int h, void *ctx);
static void copy (const void *src, int stride, int x, int y, int w, int h, void *ctx);
static void blend(const void *src, int stride, uint8_t alpha, int x, int y, int w, int h, void *ctx);
static void wait_fn(void *ctx);        /* may be NULL */
static void on_frame(void *ctx);       /* may be NULL */

static const ERBackend backend = {fill, copy, blend, wait_fn, on_frame, &my_state};
er_set_backend(&backend);
```

- **`fill_rect`** (required) paints a solid rectangle. The colour is straight-alpha `0xAARRGGBB`, and an alpha
  below 255 means blend, not replace (anti-aliased rounded corners arrive this way). 1-bit glyphs
  arrive as runs of fills.
- **`copy_rect`** (required) composites a premultiplied ARGB8888 buffer source-over: a pixel with alpha 255
  replaces, a lower alpha blends, 0 leaves the destination alone. `stride` is the source row stride
  in bytes. Images, anti-aliased glyphs and rounded corners arrive here, so a backend that copies
  the bytes verbatim draws text in black boxes.
- **`blend_rect`** composites a premultiplied ARGB8888 buffer at a global `alpha`: scale every source
  channel, alpha included, by `alpha / 255`, then source-over, `out = src + dst * (1 - srcA / 255)`.
  Vector and arc anti-aliasing, gradients, shadows, transformed content and translucent groups
  arrive here. A backend that leaves it NULL draws none of that, and nothing warns.
- **`wait`** blocks until the hardware has finished consuming the previous frame's pixels, for
  DMA-driven panels. NULL for a synchronous backend.
- **`frame_ready`** says a frame is complete. NULL if you present from your own loop.

`er_set_backend()` refuses a backend that leaves `fill_rect` or `copy_rect` NULL. It logs which one
is missing through the function `er_set_log()` set, and the engine draws nothing until a complete
backend is set. A build with `ERUI_DIAGNOSTICS=0` has no logging, so there the refusal is silent.

Coordinates are in framebuffer pixels, already clipped to the screen. The backend converts to the
panel's format (RGB565, RGB888, BGR) inside the callbacks; the engine never knows.

## Presenting

The engine paints; it never presents. After `er_commit()`, the host asks the engine what changed and
pushes that to the panel:

```c
er_commit();
ERRect rects[16];
int n = er_get_dirty_rects(rects, 16);     /* the disjoint rectangles this commit repainted */
for (int i = 0; i < n; i++) panel_flush(rects[i]);   /* one transfer window per region */
```

`er_get_dirty_rect()` returns the covering box if the driver wants one transfer. Both report the
last commit that actually painted, so a Flow A host, where the reconciler already committed inside
the pump, still reads the frame's real damage.

**The dirty-rectangle convention.** Track an accumulated box as **inclusive minimum corner,
exclusive maximum corner**, the same as `ERRect`, and name the fields `dirty_x0/dirty_y0` and
`dirty_x_end/dirty_y_end` so the convention is visible at every use; empty is `dirty_x_end <= dirty_x0`. Backends are exactly where code
gets copied from one board to the next, and an inclusive box lifted into an exclusive flush loop (or
the reverse) leaves a one-pixel column of stale panel that survives every review, because both
versions look right in isolation. Convert at the panel call instead: `esp_lcd_panel_draw_bitmap`
takes exclusive bounds, an ST7789-style `set_window` takes inclusive ones.

## Optional extensions

**Banded rendering**, for a board with no RAM for a framebuffer. Set `band_height` and provide
`band_begin(x, y, w, h)` and `band_flush()`. The engine then renders each commit's damaged rows as
full-width horizontal strips of at most `band_height` rows: for each strip it calls `band_begin`,
emits fill/copy/blend calls with **band-local** Y (already offset by the strip's top) into a
`screen_width × band_height` buffer, then calls `band_flush` to push it to the panel, whose own memory
retains the rest of the picture. Band tiling is applied when ops are emitted, not as a clip, so
transform and opacity scratch sources do not truncate at a seam. `esp32-spi-lcd` keeps two band
buffers and ping-pongs them, compositing the next strip while the panel DMAs the previous one;
without that overlap a large repaint shows as a stepped top-to-bottom wave.

**Banded rendering by pixel budget**, for a backend whose strips can be any shape, such as one that
copies them into a framebuffer. Set `band_pixels` in place of `band_height`. The engine then bands
each damage rect on its own: a strip is as wide as its rect and as tall as fits in `band_pixels`, so
a small change costs its own area and a narrow rect takes few strips. `band_begin` gets the strip's
rect, and the blit calls arrive strip-local in **both** axes, so the band buffer is a plain `w × h`
surface with a row pitch of `w`. `band_begin` need not clear it: the engine draws every pixel of
each strip. `band_pixels` must be at least the screen width, and both `band_begin` and `band_flush`
are required: without them it is ignored. `dma2d` uses this
to page-flip a rotated panel.

**Format-aware copy.** Provide `copy_rect_format(src, stride, fmt, x, y, w, h)` and the engine hands
you images it has proved fully opaque, in their baked format (`ER_IMAGE_ARGB8888` or
`ER_IMAGE_RGB565`), as one call for the whole rectangle: replace destination pixels outright, no
per-pixel alpha, no read-modify-write. On DMA2D this is a single M2M/PFC transfer; on an RGB565
framebuffer a 565 source is a row `memcpy`. Leave it NULL and the engine expands non-ARGB sources on
the CPU and goes through `copy_rect`.

**Multiple display buffers.** A page-flipping panel renders into a buffer that was last shown one
or two presents ago, so plain incremental damage would leave the rest of it stale. Call
`er_set_display_buffer_count(2)` (or 3) once at init and `er_display_present()` after each flip; the
engine keeps a damage debt per buffer and repaints enough each commit that whichever buffer is the
target ends up fully correct, with no canonical third buffer and no host-side convergence copy. Base
the flip decision on a box the backend accumulates across every paint since the last flip, as
`er_dma2d_backend_present()` does in the `dma2d` backend, not on `er_get_dirty_rect()`, which covers
only the most recent commit: in Flow A the reconciler commits inside the pump, so by the host's own
commit that damage is already consumed.

**Page-flip copy.** Repainting the debt renders every change once per buffer. A backend that can
read its buffers provides `buffer_sync(rects, count, ctx)` instead: copy those rects from the buffer
presented last (the target before the last `er_display_present()`) into the buffer about to be
drawn. The engine calls it at the start of the buffer's first commit, then renders only that
commit's own damage. A commit that changes nothing copies and paints nothing, so a one-off change
costs one render and one flip. The rects are logical and never overlap. What the commit is about to
repaint is left out of them, so an animation that changes the same area every frame is not copied
and then repainted.

- Do not count the copy as painting: it must not grow the box the flip decision reads, or every
  change causes a second flip.
- The flip must have taken effect before the next commit, as it must without the hook: the copy
  reads the buffer on screen and writes the one that just left it.
- `er_get_dirty_rect()` and `er_get_dirty_rects()` report the commit's own damage, not what was
  copied.
- Anything drawn outside a commit, such as the perf overlay, is not in the debt. Redraw it into each
  buffer, as before. If its rect is left to the host with `er_set_reserved_rect()`, commits that
  paint by damage rect leave it alone. Put it back wherever the backend is asked to draw over it: a
  full repaint, a commit whose rects cannot be cut, and every commit on a full-width strip backend
  all paint it.

Without the hook the engine re-renders the debt, as above.

**Scroll by moving pixels.** A scroll or a page slide leaves most of the viewport as it was, a few
pixels over. A backend that can read the last frame provides `buffer_scroll(area, dx, dy, ctx)`:
every pixel of `area` whose source, `(dx, dy)` back, is also in `area` takes that pixel of the last
frame. The engine then draws only the strip the move exposed and whatever changed in its own right.

- With one buffer the source is the buffer itself, so copy in an order that is safe for the overlap.
  With page flipping it is the buffer presented last, as for `buffer_sync`, which must be set too.
- Leave the exposed strip alone. The engine draws it after the call.
- Count the area as painted. Unlike `buffer_sync`, the move changes what is on screen.
  `er_get_dirty_rect()` and `er_get_dirty_rects()` report it with the commit's damage.
- The area can take in the rect left to the host with `er_set_reserved_rect()`. Put the host's pixels
  back after the move. The engine repaints wherever the move carried them.
- The engine asks only when one ScrollView's offset is all that moved its content and the move is
  safe: the area sits on a flat opaque background with no border, rounded corner or gradient reaching
  into it, nothing above it has a transform or a group opacity, no modal, keyboard or layout animation
  is on screen, and what floats over the list covers under a quarter of it. A banded backend is never
  asked. Any other scroll is repainted.

**A panel mounted against its scan direction.** `er_set_display_rotation(ER_ROTATION_90, panel_w,
panel_h)` at init, before the backend comes up, runs the app in the turned (logical) size: a 480×1280
panel at 90 runs a 1280×480 app, and `er_get_display_size()` gives the size to hand the app. The
engine still draws in logical coordinates, so render into a buffer of the logical shape and present
each dirty rect with `er_rotate_copy()`, which copies it into the panel's buffer turned, in strips
that keep both buffers in cache. `er_get_dirty_rects()` reports panel coordinates, so the same rects
feed the copy and the flush. A backend that keeps its own logical damage box turns it with
`er_display_rect_to_panel()`. `er_touch()` takes panel coordinates too, so the touch
driver passes points through as it reads them. 180 keeps the panel's shape and stride. An SPI
controller that can turn its own address window (MADCTL) needs none of this.

## Lessons from the four that run on hardware

- **Premultiplied sources and hardware blenders.** DMA2D's blender takes straight-alpha foregrounds;
  the engine emits premultiplied ones. Blending in hardware would multiply the colour channels by
  alpha a second time and darken every anti-aliased edge. The `dma2d` backend therefore sends opaque
  work to the peripheral and does translucent work on the CPU, deciding with one read-only alpha
  scan of the source. Ops below a size threshold skip the peripheral entirely; register setup costs
  more than a tiny blit.
- **Cache coherency on a Cortex-M7.** When the framebuffer is cacheable, DMA bypasses the D-cache.
  Clean before the peripheral reads CPU-written pixels, clean-and-invalidate before it overwrites
  rows (`SCB_CleanDCache_by_Addr` and friends). Leave the hooks NULL for a non-cacheable or
  write-through region.
- **Panel pixel order.** Some SPI panels want the two colour bytes swapped and red/blue in BGR
  order; the Cheap Yellow Display's ST7789 is one. The telltale is grey rendering pastel green and
  blue rendering pink while red and white look fine. `esp32-spi-lcd` pre-compensates behind a flag.
- **Only one DMA outstanding.** With ping-pong band buffers, wait on a bank before reusing it and a
  plain binary done-semaphore stays correct.
- **The caller owns the panel.** The backends take an initialised panel handle and register their
  transfer-done callback; bring-up (SPI bus, reset, inversion, MADCTL orientation, backlight) is the
  board's job, in `board.c`.
- **Log what you can see.** Both ESP32 examples log free RAM at boot and after start-up, and the
  RP2040 example has a colour-bar test pattern behind a build flag: clean bands prove the driver end
  to end, so anything wrong after that is upstream.

## Build integration

A backend is its own small CMake library that links the engine:

```cmake
set(ERUI_PROFILE MCU_PSRAM) # the engine's pool sizes: MCU, MCU_PSRAM or DESKTOP
add_subdirectory(path/to/embedded-react/engine          ${CMAKE_BINARY_DIR}/embedded-react)
add_subdirectory(path/to/embedded-react/backends/dma2d  ${CMAKE_BINARY_DIR}/backends/dma2d)
target_link_libraries(my_firmware PRIVATE er-backend-dma2d)
```

On ESP-IDF the examples wrap each backend as a component whose `CMakeLists.txt` compiles the
fetched sources. Keep the backend free of the engine's internals: `er_host.h` and
`er_scene.h` are the only headers it should need.

## Testing a backend

The engine's CTest suites paint through their own in-test callbacks, so they verify the engine, not
yours. For a backend, the useful checks are: a solid `fill_rect` of the whole screen in each primary
(byte order and inversion), a `copy_rect` of a baked image (stride and format), text and a
translucent `blend_rect` over a color (premultiplied maths), and a dirty-rect flush of a
one-pixel-wide change at each screen edge (the inclusive/exclusive convention). Then compile the engine and your host with
`ERUI_PERF_OVERLAY=1` (it turns on `ERUI_PERF_STATS` too), mark the present phase, and the perf overlay shows what present costs per frame.
