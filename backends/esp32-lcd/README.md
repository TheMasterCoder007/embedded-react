# backends/esp32-lcd

ESP32 backend for `esp_lcd` RGB panels (ESP32-S3, `er_esp32_lcd_backend_init()`) and MIPI-DSI panels
(ESP32-P4, `er_esp32_lcd_backend_init_dsi()`): CPU-side fill / copy / blend (with the S3's PIE SIMD unit
for the blend inner loops), the LCD peripheral DMAs the framebuffer out. Both inits take the panel's
pixel format, `ER_LCD_PIXEL_RGB565` or `ER_LCD_PIXEL_RGB888`. Give a DSI panel `num_fbs = 3` for page
flips, and set `CONFIG_LCD_DSI_ISR_CACHE_SAFE=y`: the DSI DMA restarts from an interrupt every frame, and
without it a flash write stops the panel's refresh and it flashes blue. The host calls
`er_esp32_lcd_present()` after each `er_commit()`. Unless it was built banded (below), it picks direct mode (compositing straight into the
panel's rotating framebuffers, copying what each one missed from the one shown last) or canonical mode (a
separate framebuffer, copied and optionally rotated on present, page flipping when the panel has 2-3
framebuffers) at init.

**Docs:** [ESP32-S3 guide, the backend](https://embedded-react.dev/guides/boards/esp32-s3#the-backend) and
[ESP32-P4 guide, the backend](https://embedded-react.dev/guides/boards/esp32-p4#the-backend).

An RGB888 panel needs the ARGB8888 canonical framebuffer (`ER_BACKEND_FB_RGB565=0`, the ESP32-P4 default):
the engine composites in 8-bit color and present converts the changed region to the panel's format, so
nothing is cut to 16 bits. Direct mode is RGB565 only.

On the ESP32-P4, `ER_BACKEND_PPA=1` sends opaque fills, opaque copies and present's conversion through the
pixel processing accelerator at `ER_BACKEND_PPA_MIN_PIXELS` (default 4096) and up. Blends stay on the CPU:
the engine's sources are premultiplied, and the PPA blends straight alpha only. The PPA writes whole
cache lines and the CPU the columns either side, and a self-test at init turns off any operation whose
pixels differ from the CPU's. RGB565 copies are one: the PPA widens them differently from the engine, so
they stay on the CPU. It's off by default: on a 1024x600 RGB888 test scene it took about 5% off the
commit and 8% off present. The component needs `esp_driver_ppa` and `esp_mm`.

`ER_BACKEND_BANDED=1` is for a panel made with one framebuffer: the engine draws each change through a band
of `ER_BACKEND_BANDED_ROWS` rows (default 60) in internal RAM, in strips as wide as the change, and the
backend copies each strip into the framebuffer. The band comes from the heap, with fewer rows when no block
is large enough, or is a static buffer when `ER_BACKEND_BANDED_WIDTH` is the panel's width. A scroll moves
the pixels in the framebuffer. It needs the RGB565 canonical format, an RGB565 panel and rotation 0;
otherwise the backend logs why and keeps a framebuffer. Strips land in the framebuffer on screen, so a
moving node can tear. There is no frame to snapshot, so `er_esp32_lcd_overlay_begin()` always returns false
and the overlay is drawn whole each time, and `er_esp32_lcd_backend_rotation_changed()` returns false.

Options: `ER_BACKEND_DIRECT` (default 1), `ER_BACKEND_BUFFER_SYNC` (default 1; 0 has the engine redraw what a
framebuffer missed instead of copying it), `ER_BACKEND_BUFFER_SCROLL` (default 1; 0 has the engine redraw a
scrolled area instead of moving its pixels), `ER_BACKEND_FB_RGB565` (default 1, 0 on the ESP32-P4; 0 for an
ARGB8888 canonical build), `ER_BACKEND_PIE` (default 1; an init-time self-test falls back to the scalar path
on any mismatch), `ER_BACKEND_PPA` (default 0).
Used by `examples/esp32/esp32-s3a` and `examples/esp32/esp32-s3b`. An unrotated RGB888 DSI panel draws faster through
[`backends/esp32-dsi`](../esp32-dsi), which `examples/esp32/esp32-p4` uses.
