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

/*
 * Waveshare ESP32-S3-Touch-LCD-7 display bring-up.
 *
 * Board-specific: the 800x480 RGB panel pins/timings and the CH422G I2C IO-expander that drives the
 * LCD reset (EXIO3) and the DISP/backlight line (EXIO2). Pin map is from the Waveshare schematic
 * (docs.waveshare.com/ESP32-S3-Touch-LCD-7). RGB timings are the standard Waveshare-7" set (PCLK
 * ~21 MHz) — tune the porches here if the image is shifted/rolling.
 *
 * The CH422G is hand-driven (no maintained standalone IDF component exists): its "registers" are
 * distinct I2C addresses — WR_SET (0x24) sets the IO mode, WR_IO (0x38) latches the 8 output bits.
 * If the backlight stays off, the CH422G config byte / output mask below are the things to tune.
 */

#include "board.h"

#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "esp_check.h"
#include "esp_lcd_panel_ops.h"
#include "esp_lcd_panel_rgb.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

#include "esp_heap_caps.h"

#include <stdio.h>
#include <string.h>

/* sdkconfig.defaults turns this off, but a generated sdkconfig made before that keeps it on. With it on, a flash write
 * or a debugger halt can leave lines on the panel until a reset. */
#if CONFIG_LCD_RGB_RESTART_IN_VSYNC
#error "CONFIG_LCD_RGB_RESTART_IN_VSYNC must be off: delete this build's sdkconfig file and build again"
#endif

/* The same for quad I/O flash: in DIO, images read from flash starve the panel and it shakes on a repaint. */
#if !CONFIG_ESPTOOLPY_FLASHMODE_QIO
#error "CONFIG_ESPTOOLPY_FLASHMODE_QIO must be on: delete this build's sdkconfig file and build again"
#endif

static const char* TAG = "board";

/* --- I2C (shared bus for the CH422G + GT911 touch) --- */
#define BOARD_I2C_PORT I2C_NUM_0
#define BOARD_I2C_SDA 8
#define BOARD_I2C_SCL 9
#define I2C_TIMEOUT_MS 100
#define I2C_GLITCH_IGNORE_COUNT 7

/* Panel framebuffers. With three, the backend draws into one that isn't on screen and flips at vsync,
   so a moving node is never shown half drawn, at any rotation. */
#define BOARD_LCD_FRAMEBUFFERS 3

/* --- CH422G (7-bit I2C addresses of its command registers) --- */
#define CH422G_ADDRESS_WR_SET 0x24 /* system setting: IO mode */
#define CH422G_ADDRESS_WR_IO 0x38  /* latch for output bits IO0..IO7 (= EXIO0..EXIO7) */
#define CH422G_MODE_OUTPUT 0x01    /* enable push-pull output on the IO pins */
#define CH422G_SCL_HZ 100000

/* CH422G output-bit assignments (Waveshare ESP32-S3-Touch-LCD-7). */
#define EXIO_TOUCH_RST_BIT (1U << 1)      /* touch reset (GT911) */
#define EXIO_DISP_BACKLIGHT_BIT (1U << 2) /* DISP / backlight enable */
#define EXIO_LCD_RST_BIT (1U << 3)        /* LCD reset (active low) */
#define EXIO_USB_SEL_BIT (1U << 5)        /* USB_SEL: LOW = native USB (GPIO19/20 → main USB-C); HIGH = CAN */

/* --- GT911 capacitive touch (shares the I2C bus; INT=GPIO4, RST=CH422G EXIO1) --- */
#define BOARD_TOUCH_INT_GPIO 4 /* TP_IRQ — driven during reset to latch the I2C address, then input */
#define GT911_ADDRESS 0x5D     /* default address when INT is held low across the reset rising edge */
#define GT911_REG_PRODUCT_ID 0x8140
#define GT911_REG_STATUS 0x814E /* bit7 = buffer ready, bits0..3 = number of touch points */
#define GT911_REG_POINT1 0x8150 /* first point coords: [xL, xH, yL, yH] (track id is the prior reg, 0x814F) */
#define GT911_STATUS_READY 0x80
#define GT911_POINT_COUNT_MASK 0x0F
#define GT911_PRODUCT_ID_BYTES 4
#define GT911_POINT_BYTES 4 /* x, y: 16 bits each, little-endian */
#define GT911_SCL_HZ 400000
#define GT911_RESET_MS 10
#define GT911_ADDRESS_SETUP_MS 1
#define GT911_BOOT_MS 50

/* LCD reset pulse, and the panel's recovery time after it. */
#define LCD_RESET_MS 20
#define LCD_RESET_RECOVERY_MS 120

/* Bring-up messages kept for after the console comes back. */
#define DISPLAY_ERROR_BYTES 160
#define DISPLAY_NOTE_BYTES 64

static i2c_master_bus_handle_t s_i2c_bus;    /* shared bus (CH422G + GT911 touch) */
static i2c_master_dev_handle_t s_ch422g_io;  /* device at WR_IO  (0x38) */
static i2c_master_dev_handle_t s_ch422g_set; /* device at WR_SET (0x24) */
/* Tracked output state. High de-asserts the resets. USB_SEL starts low: high would switch GPIO19/20 from the native
   USB to CAN, and the USB-Serial-JTAG would leave the bus at every boot while the CH422G is set up, taking a debugger's
   link with it (#696). */
static uint8_t s_ch422g_latch = (uint8_t)~EXIO_USB_SEL_BIT;

/** @brief Writes the tracked CH422G output latch to the chip. */
static esp_err_t ch422g_flush(void)
{
    return i2c_master_transmit(s_ch422g_io, &s_ch422g_latch, 1, I2C_TIMEOUT_MS);
}

/** @brief Sets/clears CH422G output bit(s) (by mask) and latches. */
static esp_err_t ch422g_set(uint8_t mask, bool high)
{
    if (high)
        s_ch422g_latch |= mask;
    else
        s_ch422g_latch &= (uint8_t)~mask;
    return ch422g_flush();
}

/**
 * @brief Creates the shared I2C bus + CH422G, sequences LCD reset, and enables DISP/backlight.
 *
 * @return ESP_OK on success.
 */
static esp_err_t board_io_init(void)
{
    i2c_master_bus_config_t bus_config = {
        .i2c_port = BOARD_I2C_PORT,
        .sda_io_num = BOARD_I2C_SDA,
        .scl_io_num = BOARD_I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = I2C_GLITCH_IGNORE_COUNT,
        .flags.enable_internal_pullup = true,
    };
    ESP_RETURN_ON_ERROR(i2c_new_master_bus(&bus_config, &s_i2c_bus), TAG, "i2c bus");

    const i2c_device_config_t set_config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = CH422G_ADDRESS_WR_SET, .scl_speed_hz = CH422G_SCL_HZ};
    const i2c_device_config_t io_config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = CH422G_ADDRESS_WR_IO, .scl_speed_hz = CH422G_SCL_HZ};
    ESP_RETURN_ON_ERROR(i2c_master_bus_add_device(s_i2c_bus, &set_config, &s_ch422g_set), TAG, "ch422g set");
    ESP_RETURN_ON_ERROR(i2c_master_bus_add_device(s_i2c_bus, &io_config, &s_ch422g_io), TAG, "ch422g io");

    /* Put the IO pins in push-pull output mode, then drive the default latch. Its USB_SEL is low, which routes
       GPIO19/20 to the chip's native USB on the main USB-C port through the on-board FSUSB42UMX mux (high selects
       CAN). The CH422G keeps its latch across a chip reset, so after the first boot the native USB stays connected
       the whole way through: hot reload and the built-in JTAG both use it. */
    const uint8_t mode = CH422G_MODE_OUTPUT;
    ESP_RETURN_ON_ERROR(i2c_master_transmit(s_ch422g_set, &mode, 1, I2C_TIMEOUT_MS), TAG, "ch422g mode");
    ESP_RETURN_ON_ERROR(ch422g_flush(), TAG, "ch422g latch");

    /* Pulse the LCD reset low->high (active low), keep touch out of reset, enable DISP/backlight. */
    ESP_RETURN_ON_ERROR(ch422g_set(EXIO_LCD_RST_BIT, false), TAG, "lcd rst low");
    vTaskDelay(pdMS_TO_TICKS(LCD_RESET_MS));
    ESP_RETURN_ON_ERROR(ch422g_set(EXIO_LCD_RST_BIT, true), TAG, "lcd rst high");
    vTaskDelay(pdMS_TO_TICKS(LCD_RESET_RECOVERY_MS));
    ESP_RETURN_ON_ERROR(ch422g_set(EXIO_DISP_BACKLIGHT_BIT | EXIO_TOUCH_RST_BIT, true), TAG, "backlight");
    return ESP_OK;
}

void board_display_set_backlight(bool on)
{
    const esp_err_t error = ch422g_set(EXIO_DISP_BACKLIGHT_BIT, on);
    if (error != ESP_OK)
    {
        ESP_LOGW(TAG, "backlight: %s", esp_err_to_name(error));
    }
}

/** @brief Latched reason for the last board_display_init() failure (see board_display_last_error). */
static char s_display_error[DISPLAY_ERROR_BYTES] = "";

/** @brief Latched detail for a SUCCESSFUL bring-up (see board_display_last_note). */
static char s_display_note[DISPLAY_NOTE_BYTES] = "";

const char* board_display_last_error(void)
{
    return s_display_error;
}

const char* board_display_last_note(void)
{
    return s_display_note;
}

/** @brief Logs a bring-up failure AND latches it, since the console is down while this runs. */
static void display_fail(const char* step, esp_err_t error)
{
    snprintf(s_display_error, sizeof(s_display_error), "%s: %s", step, esp_err_to_name(error));
    ESP_LOGE(TAG, "%s", s_display_error);
}

bool board_display_init(esp_lcd_panel_handle_t* out_panel)
{
    if (out_panel == NULL)
    {
        ESP_LOGE(TAG, "board_display_init: out_panel is NULL");
        return false;
    }

    *out_panel = NULL;
    s_display_error[0] = '\0';
    s_display_note[0] = '\0';
    const esp_err_t io_err = board_io_init();
    if (io_err != ESP_OK)
    {
        display_fail("CH422G / I2C init failed", io_err);
        return false;
    }

    esp_lcd_rgb_panel_config_t panel_config = {
        .clk_src = LCD_CLK_SRC_DEFAULT,
        .data_width = 16, /* RGB565 */
        .num_fbs = BOARD_LCD_FRAMEBUFFERS,
        /* .bounce_buffer_size_px is chosen by the sizing ladder below. */
        .dma_burst_size = 64,
        .hsync_gpio_num = 46,
        .vsync_gpio_num = 3,
        .de_gpio_num = 5,
        .pclk_gpio_num = 7,
        .disp_gpio_num = -1, /* DISP is on the CH422G (EXIO2), enabled above */
        .data_gpio_nums =
            {
                14,
                38,
                18,
                17,
                10, /* B3..B7 (blue,  5 bits) */
                39,
                0,
                45,
                48,
                47,
                21, /* G2..G7 (green, 6 bits) */
                1,
                2,
                42,
                41,
                40, /* R3..R7 (red,   5 bits) */
            },
        .timings =
            {
                .pclk_hz = 21 * 1000 * 1000,
                .h_res = BOARD_LCD_WIDTH,
                .v_res = BOARD_LCD_HEIGHT,
                .hsync_back_porch = 8,
                .hsync_front_porch = 8,
                .hsync_pulse_width = 4,
                .vsync_back_porch = 8,
                .vsync_front_porch = 8,
                .vsync_pulse_width = 4,
                .flags.pclk_active_neg = true,
            },
        .flags.fb_in_psram = true,
    };

    /* Bounce-buffer sizes to try, in scanlines, largest first. They are DMA-capable INTERNAL RAM —
       the framebuffer living in PSRAM does nothing to relieve that — and internal RAM is both scarce
       and fragmented by the time the panel comes up (the main-task stack, the opacity strips and the
       vector rasterizer's buffers are the big tenants). 10 lines is what this panel wants for a
       smooth PSRAM-fb DMA; the smaller sizes refill
       more often and a slow bus can underrun, but a slightly flickery panel beats the headless
       fallback a single failed allocation used to cause. */
    static const int k_bounce_lines[] = {10, 6, 4};
    const size_t k_bounce_count = sizeof(k_bounce_lines) / sizeof(k_bounce_lines[0]);

    esp_lcd_panel_handle_t panel = NULL;
    esp_err_t error = ESP_ERR_NO_MEM;
    for (size_t attempt = 0; attempt < k_bounce_count; attempt++)
    {
        panel_config.bounce_buffer_size_px = (size_t)k_bounce_lines[attempt] * BOARD_LCD_WIDTH;
        error = esp_lcd_new_rgb_panel(&panel_config, &panel);
        if (error == ESP_OK)
        {
            /* Latched, not just logged: a downgrade here is invisible on the console (see
               board_display_last_error) and a silently flickery panel is a bad thing to hide. */
            snprintf(s_display_note,
                     sizeof(s_display_note),
                     "bounce %d lines%s",
                     k_bounce_lines[attempt],
                     (attempt > 0) ? " (reduced to fit internal DMA RAM)" : "");
            break;
        }
        if (error != ESP_ERR_NO_MEM)
        {
            break; /* not a sizing problem — a smaller buffer will not help */
        }
    }
    if (error != ESP_OK)
    {
        display_fail("esp_lcd_new_rgb_panel failed", error);
        if (error == ESP_ERR_NO_MEM)
        {
            snprintf(s_display_error + strlen(s_display_error),
                     sizeof(s_display_error) - strlen(s_display_error),
                     " (even %d bounce lines; DMA free %u, largest %u)",
                     k_bounce_lines[k_bounce_count - 1],
                     (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA),
                     (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL | MALLOC_CAP_DMA));
        }
        return false;
    }
    error = esp_lcd_panel_reset(panel);
    if (error == ESP_OK)
    {
        error = esp_lcd_panel_init(panel);
    }
    if (error != ESP_OK)
    {
        /* The panel object was created, so it owns the bounce buffers and DMA descriptors the
           sizing ladder just fought for — release them rather than leaving them held by a handle
           nobody will ever use again. The note the ladder latched described a bring-up that has
           not happened, so it goes too. */
        esp_lcd_panel_del(panel);
        s_display_note[0] = '\0';
        display_fail("panel reset/init failed", error);
        return false;
    }

    ESP_LOGI(TAG, "RGB panel up: %dx%d", BOARD_LCD_WIDTH, BOARD_LCD_HEIGHT);

    *out_panel = panel;
    return true;
}

/*----------------------------------------------------------------------------------------------------------------------
 - GT911 touch
 ---------------------------------------------------------------------------------------------------------------------*/

static i2c_master_dev_handle_t s_gt911; /* GT911 device on the shared bus */

/**
 * @brief Reads a block of GT911 registers (16-bit big-endian register address).
 *
 * @param[in]  register_address  Starting register address.
 * @param[out] buffer  Destination buffer.
 * @param[in]  length    Number of bytes to read.
 *
 * @return ESP_OK on success.
 */
static esp_err_t gt911_read(uint16_t register_address, uint8_t* buffer, size_t length)
{
    const uint8_t address_bytes[2] = {(uint8_t)(register_address >> 8), (uint8_t)(register_address & 0xFFU)};
    return i2c_master_transmit_receive(s_gt911, address_bytes, sizeof(address_bytes), buffer, length, I2C_TIMEOUT_MS);
}

/**
 * @brief Writes a single GT911 register (16-bit big-endian register address).
 *
 * @param[in] register_address  Register address.
 * @param[in] value  Byte to write.
 *
 * @return ESP_OK on success.
 */
static esp_err_t gt911_write_u8(uint16_t register_address, uint8_t value)
{
    const uint8_t buffer[3] = {(uint8_t)(register_address >> 8), (uint8_t)(register_address & 0xFFU), value};
    return i2c_master_transmit(s_gt911, buffer, sizeof(buffer), I2C_TIMEOUT_MS);
}

/**
 * @brief Runs the GT911 reset sequence so it latches the I2C address GT911_ADDRESS.
 *
 * The GT911 samples its INT pin on the rising edge of RST to choose its address (INT low -> 0x5D).
 * RST is the CH422G EXIO1 line, INT is GPIO4. After the sequence INT is reconfigured as an input.
 */
static void gt911_reset_sequence(void)
{
    /* Drive INT (GPIO4) low. */
    gpio_config_t int_output_config = {
        .pin_bit_mask = 1ULL << BOARD_TOUCH_INT_GPIO,
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&int_output_config);
    gpio_set_level(BOARD_TOUCH_INT_GPIO, 0);

    /* Hold RST low, keep INT low to select address 0x5D, then release RST (latches the address). */
    ch422g_set(EXIO_TOUCH_RST_BIT, false);
    vTaskDelay(pdMS_TO_TICKS(GT911_RESET_MS));
    gpio_set_level(BOARD_TOUCH_INT_GPIO, 0);
    vTaskDelay(pdMS_TO_TICKS(GT911_ADDRESS_SETUP_MS));
    ch422g_set(EXIO_TOUCH_RST_BIT, true);
    vTaskDelay(pdMS_TO_TICKS(GT911_BOOT_MS));

    /* Release INT so the controller can use it as its data-ready interrupt line. */
    gpio_config_t int_input_config = {
        .pin_bit_mask = 1ULL << BOARD_TOUCH_INT_GPIO,
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&int_input_config);
    vTaskDelay(pdMS_TO_TICKS(GT911_BOOT_MS));
}

bool board_touch_init(void)
{
    if (!s_i2c_bus)
    {
        ESP_LOGE(TAG, "touch init before display init (no I2C bus)");
        return false;
    }

    gt911_reset_sequence();

    const i2c_device_config_t gt911_config = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7, .device_address = GT911_ADDRESS, .scl_speed_hz = GT911_SCL_HZ};
    if (i2c_master_bus_add_device(s_i2c_bus, &gt911_config, &s_gt911) != ESP_OK)
    {
        ESP_LOGE(TAG, "GT911 add-device failed");
        return false;
    }

    uint8_t product_id[GT911_PRODUCT_ID_BYTES] = {0};
    if (gt911_read(GT911_REG_PRODUCT_ID, product_id, sizeof(product_id)) != ESP_OK)
    {
        ESP_LOGE(TAG, "GT911 not responding at 0x%02X", GT911_ADDRESS);
        return false;
    }
    ESP_LOGI(TAG, "GT911 up: product id '%c%c%c%c'", product_id[0], product_id[1], product_id[2], product_id[3]);
    return true;
}

bool board_touch_read(int* x, int* y, bool* pressed)
{
    uint8_t status = 0;
    if (gt911_read(GT911_REG_STATUS, &status, 1) != ESP_OK)
    {
        return false;
    }
    if (!(status & GT911_STATUS_READY))
    {
        return false; /* no fresh sample since the last poll */
    }

    bool ok = false;
    const int points = status & GT911_POINT_COUNT_MASK;
    if (points > 0)
    {
        uint8_t point[GT911_POINT_BYTES];
        if (gt911_read(GT911_REG_POINT1, point, sizeof(point)) == ESP_OK)
        {
            *x = (int)(point[0] | (point[1] << 8));
            *y = (int)(point[2] | (point[3] << 8));
            *pressed = true;
            ok = true;
        }
    }
    else
    {
        *pressed = false; /* finger lifted */
        ok = true;
    }

    /* The controller latches the buffer until the status register is cleared. */
    gt911_write_u8(GT911_REG_STATUS, 0);
    return ok;
}
