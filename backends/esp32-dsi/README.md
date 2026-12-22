# backends/esp32-dsi

ESP32-P4 backend for MIPI-DSI panels in RGB888. The engine draws straight into the panel's framebuffers: there
is no separate drawing framebuffer and present converts nothing. Give the panel `num_fbs = 3` (or 2) and each
frame goes into a framebuffer that is off screen, shown at the next frame boundary. The host calls
`er_esp32_dsi_backend_init(panel)` once and `er_esp32_dsi_present()` after each `er_commit()`.

**Docs:** [ESP32-P4 guide, the backend](https://embedded-react.dev/guides/boards/esp32-p4#the-backend).

Set `CONFIG_LCD_DSI_ISR_CACHE_SAFE=y`: the DSI DMA restarts from an interrupt every frame, and without it a
flash write stops the panel's refresh and it flashes blue.

The framebuffers are in PSRAM, and what a frame costs is the bytes the CPU moves through the cache to reach
them, on a bus both cores share. So pixels are 3 bytes, opaque rows are written without reading the
destination, and blends take each row through internal RAM once. Opaque fills of
`ER_BACKEND_PPA_FILL_MIN_PIXELS` (default 4096) and up and framebuffer copies of `ER_BACKEND_PPA_COPY_MIN_PIXELS`
(default 16384) and up go through the PPA, whose DMA writes PSRAM about seven times faster than the CPU.
Below those sizes the CPU is faster. Blends stay on the CPU: the engine's sources are premultiplied, and the
PPA blends straight alpha only. A self-test at init turns off any PPA operation whose pixels differ from the
CPU's.

Rotation 0 only. A rotated DSI panel, or one in RGB565, uses [`backends/esp32-lcd`](../esp32-lcd).

Options: `ER_BACKEND_PPA` (default 1), `ER_BACKEND_BUFFER_SYNC` (default 1; 0 has the engine redraw what a
framebuffer missed instead of copying it). The component needs `esp_lcd`, `esp_driver_ppa` and `esp_mm`.
Used by `examples/esp32/esp32-p4`.
