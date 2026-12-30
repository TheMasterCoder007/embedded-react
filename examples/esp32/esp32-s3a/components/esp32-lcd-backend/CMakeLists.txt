# The board-agnostic ESP32 LCD render backend (backends/esp32-lcd) as an ESP-IDF component, compiled
# from EMBEDDED_REACT_SRC_DIR (local monorepo or fetched). It implements ERBackend over an
# esp_lcd panel handle (canonical framebuffer + RGB565 flush), so it needs the engine + esp_lcd.
set(BK "${EMBEDDED_REACT_SRC_DIR}/backends/esp32-lcd")

idf_component_register(
    SRCS "${BK}/renderer_backend.c" "${BK}/pie_blend.c"
    INCLUDE_DIRS "${BK}"
    REQUIRES engine esp_lcd
)

include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")

# Canonical framebuffer pixel format: 1 = RGB565 (default — no per-frame ARGB→565 convert pass, half
# the bandwidth/footprint), 0 = ARGB8888 (full-precision reference). Override with -DER_BACKEND_FB_RGB565=0.
er_flags(${COMPONENT_LIB} PRIVATE ER_BACKEND_FB_RGB565=1)

# PIE SIMD blend routines (ESP32-S3): 1 = on (default), 0 = scalar C loops. Override with
# -DER_BACKEND_PIE=0 for an A/B comparison; the alive trace's pie= field shows which is active.
er_flags(${COMPONENT_LIB} PRIVATE ER_BACKEND_PIE=1)

# Ordered dithering in the SIMD blend paths: 1 = on (default), 0 = uniform rounding.
# Override with -DER_BACKEND_DITHER=0 for an A/B comparison.
er_flags(${COMPONENT_LIB} PRIVATE ER_BACKEND_DITHER=1)

# The backend's other flags keep their defaults in its source unless set with -D.
er_flags(
    ${COMPONENT_LIB}
    PRIVATE ER_BACKEND_DIRECT ER_BACKEND_BUFFER_SYNC ER_BACKEND_BUFFER_SCROLL ER_BACKEND_PPA ER_BACKEND_PPA_MIN_PIXELS)

# Banded mode: `idf.py -DER_BACKEND_BANDED=1` draws through a band of ER_BACKEND_BANDED_ROWS rows in internal RAM
# and copies each strip into the panel's one framebuffer. ER_BACKEND_BANDED_WIDTH=800 makes the band a static
# buffer, for one larger than any free block of the heap.
er_flags(${COMPONENT_LIB} PRIVATE ER_BACKEND_BANDED ER_BACKEND_BANDED_ROWS ER_BACKEND_BANDED_WIDTH)
