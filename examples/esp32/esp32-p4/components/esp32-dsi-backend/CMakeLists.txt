set(BK "${EMBEDDED_REACT_SRC_DIR}/backends/esp32-dsi")

idf_component_register(
        SRCS "${BK}/renderer_backend.c"
        INCLUDE_DIRS "${BK}"
        REQUIRES engine esp_lcd esp_driver_ppa esp_mm
)

# PPA fills and framebuffer copies: on by default, -DER_DSI_PPA=0 to draw with the CPU only.
if (NOT DEFINED ER_DSI_PPA)
    set(ER_DSI_PPA 1)
endif ()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_DSI_PPA=${ER_DSI_PPA})
