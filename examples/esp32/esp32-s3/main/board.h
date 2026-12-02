/*
 * Copyright 2026 Cory Lamming
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#ifndef BOARD_H
#define BOARD_H

#include "esp_lcd_panel_ops.h"

#include <stdbool.h>

/* Waveshare ESP32-S3-Touch-LCD-7 panel resolution. */
#define BOARD_LCD_WIDTH 800
#define BOARD_LCD_HEIGHT 480

#ifdef __cplusplus
extern "C"
{
#endif

    /**
     * @brief Brings up the Waveshare 7" RGB panel and returns its esp_lcd handle.
     *
     * Inits I2C + the CH422G IO expander (releases LCD reset, enables the DISP/backlight line), then
     * creates and initialises the 800x480 RGB panel (pins/timings per the board). The framebuffer
     * lives in PSRAM. Pass the returned handle to er_esp32_lcd_backend_init().
     *
     * @param[out] out_panel  Receives the initialised panel handle on success.
     *
     * @return true on success; false on any init failure (logged).
     */
    bool board_display_init(esp_lcd_panel_handle_t* out_panel);

    /**
     * @brief Why the last board_display_init() failed, or "" if it succeeded / has not run.
     *
     * After a reset the host may not have the native-USB console open again yet while the panel
     * errors are logged, and at the first boot after power-up the CH422G's USB_SEL mux may connect it
     * only during bring-up, so those ESP_LOGEs can reach nobody. The reason is latched here as well
     * so the host can print it once the console is back.
     *
     * @return Static NUL-terminated string owned by the board layer.
     */
    const char* board_display_last_error(void);

    /**
     * @brief Detail about the last SUCCESSFUL bring-up (e.g. the bounce-buffer size settled on),
     *        or "" if none. Latched for the same reason as board_display_last_error().
     *
     * @return Static NUL-terminated string owned by the board layer.
     */
    const char* board_display_last_note(void);

    /**
     * @brief Turns the backlight on or off. Call it after board_display_init().
     *
     * @param[in] on  Whether it's on.
     */
    void board_display_set_backlight(bool on);

    /**
     * @brief Brings up the GT911 capacitive touch controller on the shared I2C bus.
     *
     * Must be called after board_display_init() (which creates the I2C bus + CH422G). Runs the GT911
     * reset sequence (TP_RST on CH422G EXIO1, INT on GPIO4) to latch the I2C address, then probes the
     * controller. Single-touch is all the engine needs.
     *
     * @return true on success; false if the controller did not respond (logged).
     */
    bool board_touch_init(void);

    /**
     * @brief Polls the GT911 for the latest touch state.
     *
     * Reads the controller's buffer-status register; only reports when a fresh sample is ready (so the
     * caller's press/release state machine holds between updates). Coordinates are in panel pixels.
     *
     * @param[out] x        Receives the touch X (panel pixels) when pressed.
     * @param[out] y        Receives the touch Y (panel pixels) when pressed.
     * @param[out] pressed  Receives true if a finger is in contact, false on release.
     *
     * @return true if a fresh sample was read (x/y/pressed valid); false if no new data this poll.
     */
    bool board_touch_read(int* x, int* y, bool* pressed);

#ifdef __cplusplus
}
#endif

#endif
