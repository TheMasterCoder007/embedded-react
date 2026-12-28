# ESP32-S3 host (uploaded-app model): brings up the Waveshare 7" RGB panel (board.c) + the portable
# QuickJS host core (er_runtime, JS heap in PSRAM), then loads the app as a container (app.erpkg)
# memory-mapped from the newer of the erb_a and erb_b package slots (see ../partitions.csv) — NOT embedded
# in the firmware image. The container carries its own bytecode + assets, so neither is compiled in here.
#
# The firmware builds standalone (no app needed at build time, just like real firmware). Install an app
# separately:
#   npx embedded-react build && npx embedded-react flash --board esp32-s3
# Until one is installed, the device shows a "No app installed" panel.

# On-device hot reload over USB-Serial-JTAG (DEV ONLY) — `embedded-react dev --device <port>` sends each
# save, and the frame loop swaps it in live. OFF by default: the standard dev
# workflow is the web simulator (`npx embedded-react dev`), and a release firmware should not carry the
# receiver. Opt a board in at build time with `idf.py -DER_BOARD_HOTRELOAD=1 build` (or flip the default below).
# When off, the firmware only runs the app installed in a package slot.
option(ER_BOARD_HOTRELOAD "Enable on-device hot reload over USB (dev only)" OFF)

# The receiver source (hotreload_usb.c) compiles ONLY when hot reload is enabled — a default/release
# firmware carries none of the receiver code. It gates on the normal CMake pass, which sees this option.

# fault_record.c is shared with the other ESP32 example: it records a panic for the next boot.
set(fault_srcs "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common/fault_record.c")

# storage_nvs.c keeps an app's saved data in NVS, in both flows.
set(storage_srcs "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common/storage_nvs.c")

set(host_srcs "main.c" "board.c" "host_common.c" "native_modules.c" ${fault_srcs} ${storage_srcs})
if(ER_BOARD_HOTRELOAD)
    list(APPEND host_srcs "hotreload_usb.c")
endif()

# WiFi: a station the app points at a network, plus SNTP for its clock (menuconfig → "embedded-react:
# WiFi"; off by default). The WiFi stack links in only with these sources, so a build without them pays
# none of its RAM.
if(CONFIG_ER_WIFI)
    list(APPEND host_srcs "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common/network.c" "network_js.c")
endif()

# The Flow B build (sdkconfig.defaults.flow-b): loads a compiled package from a slot, in place of the QuickJS host
# above. The REQUIRES below can't depend on this, so the QuickJS components compile nothing in that build.
if(CONFIG_ER_FLOW_B)
    set(host_srcs "main_flow_b.c" "board.c" "host_common.c" "native_modules.c" ${fault_srcs} ${storage_srcs})
endif()

idf_component_register(
    SRCS ${host_srcs}
    INCLUDE_DIRS "." "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common"
                 "${EMBEDDED_REACT_SRC_DIR}/examples/device/include" # the device package's generated headers
    REQUIRES engine er-bridge-quickjs quickjs erb-runtime esp32-lcd-backend
             esp_psram esp_timer esp_lcd esp_driver_i2c esp_driver_gpio
             esp_partition spi_flash esp_driver_usb_serial_jtag esp_driver_tsens
             esp_wifi esp_netif esp_event nvs_flash
)

# fault_record.c's panic handler runs ahead of ESP-IDF's, which it then calls.
target_link_libraries(${COMPONENT_LIB} INTERFACE "-Wl,--wrap=esp_panic_handler")

# The on-screen performance overlay (FPS / CPU / free memory): main.c gathers its host-side metrics on
# ERUI_PERF_OVERLAY, which the engine component sets for both.

include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")
# Engine frame diagnostics (timing split + resource counters) on the overlay — a debugging aid, OFF
# by default: the everyday overlay shows only FPS / CPU / PSRAM / IRAM. Build with
# `idf.py -DER_BOARD_PERF_DETAIL=1` when hunting a spike; components/engine/CMakeLists.txt keys the
# engine's ERUI_PERF_STATS instrumentation off the same switch.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_PERF_DETAIL=0)

# A log line for each drawn frame saying where its time went (../../common/frame_log.h):
# `idf.py -DER_BOARD_FRAME_LOG=1`, or `-DER_BOARD_FRAME_LOG_BLITS=1` to time the backend's draw calls too.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_FRAME_LOG=0 ER_BOARD_FRAME_LOG_BLITS=0)

# Pass the hot-reload switch through to the C (main.c gates the receiver start + persist install on it).
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_BOARD_HOTRELOAD=$<BOOL:${ER_BOARD_HOTRELOAD}>)

# Whole-screen rotation (clockwise): 0 / 90 / 180 / 270. Set it for a differently-mounted panel;
# 0 (the default) is the fast path (the engine draws straight into the panel framebuffers). 90/270 give
# a portrait UI on the landscape panel; the thermostat demo stacks its layout for the narrower width.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_ROTATION=0)

# The largest hot-reload upload: the default is in main.c.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_HOTRELOAD_MAX_BYTES)

# The Flow B arena and font table, and the build's limits in er_limits.json.
if(CONFIG_ER_FLOW_B)
    idf_component_get_property(engine_lib engine COMPONENT_LIB)
    idf_component_get_property(runtime_lib erb-runtime COMPONENT_LIB)
    er_board_limits(${COMPONENT_LIB} ${engine_lib} ${runtime_lib} ARENA_BYTES 32768 FONT_COUNT 16)
endif()

# A forced failure, to check the error screen on hardware (see main_flow_b.c): 1 = a panic, 2 = a hang, and
# 3 = a panic when an app calls Chip.freeMemory() (see native_modules.c).
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_CRASH_TEST)
