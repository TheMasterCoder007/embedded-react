set(BK "${EMBEDDED_REACT_SRC_DIR}/backends/esp32-dsi")

idf_component_register(
        SRCS "${BK}/renderer_backend.c"
        INCLUDE_DIRS "${BK}"
        REQUIRES engine esp_lcd esp_driver_ppa esp_mm
)

# PPA fills and framebuffer copies: on by default, -DER_BACKEND_PPA=0 to draw with the CPU only.
include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")
er_flags(${COMPONENT_LIB} PRIVATE ER_BACKEND_PPA=1 ER_BACKEND_PPA_FILL_MIN_PIXELS ER_BACKEND_PPA_COPY_MIN_PIXELS
        ER_BACKEND_BUFFER_SYNC)
