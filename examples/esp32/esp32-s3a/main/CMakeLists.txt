# Hot reload over the native USB port, for development: `idf.py -DER_BOARD_HOTRELOAD=1 build flash`, then
# `npx embedded-react dev --device`. Off by default, so a release firmware carries no receiver.
option(ER_BOARD_HOTRELOAD "Enable hot reload over USB (dev only)" OFF)

set(common_dir "${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common")

set(host_srcs "main.c" "display.c" "io_expander.c" "touch.c" "render_worker.c" "fault_screen.c"
        "headless_backend.c" "js_heap.c" "perf_overlay.c" "perf_trace.c"
        "native_modules.c" "native_chip.c" "network_js.c"
        "${common_dir}/network.c" "${common_dir}/fault_record.c" "${common_dir}/storage_nvs.c")
if (ER_BOARD_HOTRELOAD)
    list(APPEND host_srcs "hot_reload.c")
endif ()

idf_component_register(SRCS ${host_srcs}
        INCLUDE_DIRS "." "${common_dir}" "${EMBEDDED_REACT_SRC_DIR}/examples/device/include"
        PRIV_REQUIRES engine er-bridge-quickjs quickjs esp32-lcd-backend
        esp_psram esp_lcd esp_timer esp_driver_gpio esp_driver_i2c esp_driver_tsens esp_driver_usb_serial_jtag
        esp_partition esp_wifi esp_netif esp_event nvs_flash)

# fault_record.c's panic handler runs ahead of ESP-IDF's, which it then calls.
target_link_libraries(${COMPONENT_LIB} INTERFACE "-Wl,--wrap=esp_panic_handler")

target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_BOARD_HOTRELOAD=$<BOOL:${ER_BOARD_HOTRELOAD}>)

include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")

# The largest code-only hot reload taken in RAM: the default is in hot_reload.c.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_HOTRELOAD_MAX_BYTES)

# Whole-screen rotation, clockwise: 0, 90, 180 or 270. 90 and 270 give a portrait UI on the landscape panel.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_ROTATION=0)

# The engine's frame timings on the on-panel metrics, and an `alive:` line in the log (perf_trace.h):
# `idf.py -DER_BOARD_PERF_DETAIL=1`. components/engine/CMakeLists.txt turns the engine's instrumentation on with it.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_PERF_DETAIL=0)

# A log line for each drawn frame saying where its time went (../../common/frame_log.h):
# `idf.py -DER_BOARD_FRAME_LOG=1`, or `-DER_BOARD_FRAME_LOG_BLITS=1` to time the backend's draw calls too.
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_FRAME_LOG=0 ER_BOARD_FRAME_LOG_BLITS=0)

# A forced failure, to check a debugger's stop: 3 = a panic when an app calls Chip.freeMemory().
er_flags(${COMPONENT_LIB} PRIVATE ER_BOARD_CRASH_TEST)

# `idf.py -DER_BACKEND_BANDED=1` draws through a band in internal RAM into one panel framebuffer (see the
# backend), so the panel is made with one.
if(ER_BACKEND_BANDED)
    target_compile_definitions(${COMPONENT_LIB} PRIVATE LCD_FRAMEBUFFERS=1)
endif()
