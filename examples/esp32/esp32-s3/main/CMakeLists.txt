# ESP32-S3 host (uploaded-config model): brings up the Waveshare 7" RGB panel (board.c) + the portable
# QuickJS host core (er_runtime, JS heap in PSRAM), then loads the app as a config container (app.erpkg)
# memory-mapped from the 'config' flash partition (see ../partitions.csv) — NOT embedded in the
# firmware image. The container carries its own bytecode + assets, so neither is compiled in here.
#
# The firmware builds standalone (no app needed at build time, just like real firmware). Flash a config
# to the 'config' partition separately, then reboot:
#   (in packages/embedded-react)  npm run pack            # → dist/app.erpkg
#   parttool.py write_partition --partition-name=config \
#       --input dist/app.erpkg
# Until a config is flashed, the device shows a "No config loaded" panel.

# On-device hot reload over USB-Serial-JTAG (DEV ONLY) — `embedded-react dev --device <port>` streams a
# fresh app.erpkg on every save and the frame loop swaps it in live. OFF by default: the standard dev
# workflow is the web simulator (`npx embedded-react dev`), and a release firmware should not carry the
# receiver. Opt a board in at build time with `idf.py -DER_HOTRELOAD=1 build` (or flip the default below).
# When off, the firmware only runs the config flashed to the 'config' partition.
option(ER_HOTRELOAD "Enable on-device hot reload over USB (dev only)" OFF)

# The receiver source (hotreload_usb.c) compiles ONLY when hot reload is enabled — a default/release
# firmware carries none of the receiver code. It gates on the normal CMake pass, which sees this option.

# fault_record.c is shared with the other ESP32 example: it records a panic for the next boot.
set(fault_srcs "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common/fault_record.c")

set(host_srcs "main.c" "board.c" "host_common.c" "native_modules.c" ${fault_srcs})
if(ER_HOTRELOAD)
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
    set(host_srcs "main_flow_b.c" "board.c" "host_common.c" "native_modules.c" ${fault_srcs})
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

# Enable the on-screen performance overlay (FPS / CPU / free memory). main.c gates its host-side
# metric gathering on ER_PERF_OVERLAY; the engine component sets the same flag so the renderer draws
# the panel. Set here too so the host wiring is enabled regardless of requirement propagation order.
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_PERF_OVERLAY=1)

# Engine frame diagnostics (timing split + resource counters) on the overlay — a debugging aid, OFF
# by default: the everyday overlay shows only FPS / CPU / PSRAM / IRAM. Build with
# `idf.py -DER_PERF_DETAIL=1` when hunting a spike; components/engine/CMakeLists.txt keys the
# engine's ER_PERF_STATS instrumentation off the same switch.
if(NOT DEFINED ER_PERF_DETAIL)
    set(ER_PERF_DETAIL 0)
endif()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_PERF_DETAIL=${ER_PERF_DETAIL})

# Pass the hot-reload switch through to the C (main.c gates the receiver start + persist install on it).
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_HOTRELOAD=$<BOOL:${ER_HOTRELOAD}>)

# Whole-screen rotation (clockwise): 0 / 90 / 180 / 270. Change this for a differently-mounted panel;
# 0 (the default) is the fast path (the engine draws straight into the panel framebuffers). 90/270 give
# a portrait UI on the landscape panel; the thermostat demo stacks its layout for the narrower width.
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_DISPLAY_ROTATION=0)

# A forced failure, to check the error screen on hardware (see main_flow_b.c): 1 = a panic, 2 = a hang, and
# 3 = a panic when an app calls Chip.freeMemory() (see native_modules.c).
if(DEFINED ER_BOARD_CRASH_TEST)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_BOARD_CRASH_TEST=${ER_BOARD_CRASH_TEST})
endif()
