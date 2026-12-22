# The QuickJS bridge as an ESP-IDF component — the same sources the desktop links, compiled from
# EMBEDDED_REACT_SRC_DIR (set by the top-level CMakeLists):
#   native_ui_bridge.c — the NativeUI surface over er_scene.h
#   er_runtime.c       — the portable QuickJS host core (context/globals/load/pump/reset/error screen +
#                        the config-container loader main.c uses, and the hot-reload apply step)
#   er_js_alloc.c      — default JS-heap allocator with working GC size accounting (unused here: main.c
#                        supplies its own PSRAM allocator, but er_runtime's boot-time probe lives with it)
# plus the parts from runtime/ that no JS engine owns:
#   er_container.c     — the ERCF container reader and CRC
#   erb_native.c       — the strings native module calls and events pass, shared with Flow B
#   er_assets.c        — the portable ERPK asset-pack parser (the container's asset section)
#   er_assets_heap.c   — its heap-backed loader (er_assets_load_pack)
#   er_hotreload.c     — the portable ERHR transport-frame parser for on-device hot reload
#   er_slot_reload.c   — boot from the newer package slot, and hot reload into the other (hotreload_usb.c
#                        feeds it the USB bytes)
#   erb_package_slot_io.c, port/erb_package_slots_esp32.c — the package slots' format, and the erb_a and erb_b
#                        partitions mapped, shared with Flow B
# They need er_scene.h (engine) and quickjs.h (quickjs).
# The Flow B build (main/CMakeLists.txt) has no QuickJS, so nothing compiles here. This can't be left to main's
# REQUIRES, which ESP-IDF expands before it reads the configuration.
if(CONFIG_ER_FLOW_B)
    idf_component_register()
    return()
endif()

set(BRIDGE_DIR "${EMBEDDED_REACT_SRC_DIR}/bridges/quickjs")
set(RUNTIME_DIR "${EMBEDDED_REACT_SRC_DIR}/runtime")

idf_component_register(
    SRCS "${BRIDGE_DIR}/native_ui_bridge.c"
         "${BRIDGE_DIR}/er_runtime.c"
         "${BRIDGE_DIR}/er_js_alloc.c"
         "${RUNTIME_DIR}/er_container.c"
         "${RUNTIME_DIR}/erb_native.c"
         "${RUNTIME_DIR}/er_assets.c"
         "${RUNTIME_DIR}/er_assets_heap.c"
         "${RUNTIME_DIR}/er_hotreload.c"
         "${BRIDGE_DIR}/er_slot_reload.c"
         "${RUNTIME_DIR}/erb_package_slot_io.c"
         "${RUNTIME_DIR}/port/erb_package_slots_esp32.c"
    INCLUDE_DIRS "${BRIDGE_DIR}" "${RUNTIME_DIR}" "${RUNTIME_DIR}/port"
    REQUIRES engine quickjs esp_partition spi_flash
    LDFRAGMENTS "linker_psram.lf" # the bridge's tables live in PSRAM (see the file)
)

# Same rationale as the engine component: don't let IDF's -Werror fail on the bridge's
# (warning-level) diagnostics under the stricter xtensa GCC 14.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error)

# The bridge marks the JS phase's own split (dispatch / reconcile / marshalling / commit, er_perf.h),
# and those marks compile out unless ERUI_PERF_STATS reaches THIS component too — the engine component
# sets it only on itself. Same ER_BOARD_PERF_DETAIL switch, so `idf.py -DER_BOARD_PERF_DETAIL=1` lights up the
# whole frame split at once and the default build carries none of it.
if(NOT DEFINED ER_BOARD_PERF_DETAIL)
    set(ER_BOARD_PERF_DETAIL 0)
endif()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ERUI_PERF_STATS=${ER_BOARD_PERF_DETAIL})

# The bridge's own flags, as bridges/quickjs/CMakeLists.txt takes them.
include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")
er_flags(${COMPONENT_LIB} PRIVATE ER_BRIDGE_MAX_TIMERS)
if(DEFINED ER_BRIDGE_JS_USABLE_SIZE)
    if(ER_BRIDGE_JS_USABLE_SIZE STREQUAL "native")
        target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_BRIDGE_JS_USABLE_SIZE_NATIVE=1)
    elseif(ER_BRIDGE_JS_USABLE_SIZE STREQUAL "shim")
        target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_BRIDGE_JS_USABLE_SIZE_SHIM=1)
    elseif(NOT ER_BRIDGE_JS_USABLE_SIZE STREQUAL "auto")
        message(FATAL_ERROR "ER_BRIDGE_JS_USABLE_SIZE must be auto, native or shim (got '${ER_BRIDGE_JS_USABLE_SIZE}')")
    endif()
endif()
