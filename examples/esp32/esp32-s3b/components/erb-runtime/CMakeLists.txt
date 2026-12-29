# The Flow B runtime as an ESP-IDF component: it checks a package and runs it, with no QuickJS and no heap.
# Compiled from EMBEDDED_REACT_SRC_DIR (set by the top-level CMakeLists).
set(R "${EMBEDDED_REACT_SRC_DIR}/runtime")

idf_component_register(
        SRCS
        "${R}/er_container.c"
        "${R}/erb_native.c"
        "${R}/er_assets.c"
        "${R}/erb_props.c"
        "${R}/erb_verify.c"
        "${R}/erb_vm.c"
        "${R}/erb_float.c"
        "${R}/erb_runtime.c"
        "${R}/erb_package_slot_io.c"
        "${R}/erb_package_slots.c"
        "${R}/erb_package_reload.c"
        "${R}/er_hotreload.c"
        "${R}/port/erb_package_slots_esp32.c"
        INCLUDE_DIRS "${R}" "${R}/port"
        REQUIRES engine esp_partition spi_flash
        LDFRAGMENTS "linker_psram.lf"
)

target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error)

include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")
er_runtime_flags(${COMPONENT_LIB})
