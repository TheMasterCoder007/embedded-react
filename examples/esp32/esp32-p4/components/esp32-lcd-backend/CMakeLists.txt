set(BK "${EMBEDDED_REACT_SRC_DIR}/backends/esp32-lcd")

idf_component_register(
        SRCS "${BK}/renderer_backend.c"
        INCLUDE_DIRS "${BK}"
        REQUIRES engine esp_lcd esp_driver_ppa esp_mm
)

# PPA drawing: off by default, -DER_LCD_PPA=1 to turn it on.
if (NOT DEFINED ER_LCD_PPA)
    set(ER_LCD_PPA 0)
endif ()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_LCD_PPA=${ER_LCD_PPA})