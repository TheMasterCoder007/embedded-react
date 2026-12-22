# The desktop Flow B host's engine features, so a build draws everything the demos use. Include it before adding
# the engine. tools/erb-frames and tools/erb-fuzz both use it.
set(ERUI_SHADOWS         ON     CACHE BOOL   "" FORCE)
set(ERUI_BORDER_AA       ON     CACHE BOOL   "" FORCE)
set(ERUI_3D_TRANSFORMS   ON     CACHE BOOL   "" FORCE)
set(ERUI_BILINEAR_SCALE  ON     CACHE BOOL   "" FORCE)
set(ERUI_GRADIENT        ON     CACHE BOOL   "" FORCE)
set(ERUI_GRADIENT_RADIAL ON     CACHE BOOL   "" FORCE)
set(ERUI_GRADIENT_CONIC  ON     CACHE BOOL   "" FORCE)
set(ERUI_ONSCREEN_KEYBOARD ON   CACHE BOOL   "" FORCE)
set(ERUI_TRANSFORMS      "FULL" CACHE STRING "" FORCE)
set(ERUI_PROFILE      "DESKTOP" CACHE STRING "" FORCE)
# A Flow B package with more paints than the firmware allows fails to load, so take a baked <Svg source>
# with many shapes. Gradients stay at 8 so a vector node's storage stays under 64 KB.
set(ERUI_VECTOR_PAINTS_MAX    "1024" CACHE STRING "" FORCE)
set(ERUI_VECTOR_GRADIENTS_MAX "8"    CACHE STRING "" FORCE)
# The golden images are drawn with these sizes of the built-in font.
foreach (size 10 12 16 20 24 32 48)
    set(ERUI_FONT_INTER_${size} ON CACHE BOOL "" FORCE)
endforeach ()
