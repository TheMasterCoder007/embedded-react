# Hot reload over the USB port, for development: `idf.py -DER_BOARD_HOTRELOAD=1 build flash`, then
# `npx embedded-react dev --device --aot`. Off by default, so a release firmware carries no receiver.
option(ER_BOARD_HOTRELOAD "Enable hot reload over USB (dev only)" OFF)

idf_component_register(SRCS "main.c" "touch.c" "display.c" "render_worker.c" "native_modules.c"
        "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common/network.c"
        INCLUDE_DIRS "." "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common" "${EMBEDDED_REACT_SRC_DIR}/examples/device/include"
        PRIV_REQUIRES engine erb-runtime esp32-dsi-backend
        esp_lcd esp_timer esp_driver_gpio esp_driver_i2c esp_driver_ledc esp_driver_usb_serial_jtag
        esp_wifi esp_netif esp_event nvs_flash)

target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_BOARD_HOTRELOAD=$<BOOL:${ER_BOARD_HOTRELOAD}>)

# The Flow B arena and font table: the defaults are in main.c.
include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_ARENA_BYTES ER_BOARD_FONT_COUNT)

# A log line for each drawn frame saying where its time went (../../common/frame_log.h):
# `idf.py -DER_BOARD_FRAME_LOG=1`, or `-DER_BOARD_FRAME_LOG_BLITS=1` to time the backend's draw calls too.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_FRAME_LOG=0 ER_BOARD_FRAME_LOG_BLITS=0)
