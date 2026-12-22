# embedded-react engine as an ESP-IDF component, compiled from EMBEDDED_REACT_SRC_DIR
#(set by the top-level CMakeLists — the local monorepo checkout in-tree, else the FetchContent GitHub copy).
set(E "${EMBEDDED_REACT_SRC_DIR}/engine")

idf_component_register(
        SRCS
        "${E}/core/native_renderer.c"
        "${E}/core/er_parallel.c"
        "${E}/core/er_display.c"
        "${E}/core/er_fault_record.c"
        "${E}/scene/arc_widget.c"
        "${E}/scene/compositor.c"
        "${E}/scene/damage.c"
        "${E}/scene/hit_test.c"
        "${E}/layout/layout_engine.c"
        "${E}/rendering/arc.c"
        "${E}/rendering/canvas_bindings.c"
        "${E}/rendering/error_screen.c"
        "${E}/rendering/gradient.c"
        "${E}/rendering/image_registry.c"
        "${E}/rendering/image_scaler.c"
        "${E}/rendering/perf_overlay.c"
        "${E}/rendering/perf_stats.c"
        "${E}/rendering/rrect.c"
        "${E}/rendering/scratch_pool.c"
        "${E}/rendering/shadow.c"
        "${E}/rendering/transform.c"
        "${E}/rendering/vector.c"
        "${E}/rendering/vector_cache.c"
        "${E}/rendering/vector_store.c"
        "${E}/text/text_renderer.c"
        "${E}/animation/animation.c"
        "${E}/animation/layout_anim.c"
        "${E}/font/font_bitmap.c"
        "${E}/font/font_blob.c"
        "${E}/font/font_data.c"
        "${E}/font/font_registry.c"
        INCLUDE_DIRS
        "${E}/include"
        PRIV_INCLUDE_DIRS
        "${E}/core"
        "${E}/scene"
        "${E}/layout"
        "${E}/rendering"
        "${E}/text"
        "${E}/animation"
        "${E}/font"
        LDFRAGMENTS "linker_psram.lf"
)

# Feature flags, the MCU_PSRAM profile (engine/include/er_pools.h) and the pools this board's 1024x600 panel
# sizes past it — PUBLIC so dependents (bridge, main) agree on struct layout.
target_compile_definitions(${COMPONENT_LIB} PUBLIC
        ERUI_SHADOWS=1
        ERUI_BORDER_AA=1
        ERUI_3D_TRANSFORMS=1
        ERUI_BILINEAR_SCALE=1
        ERUI_GRADIENT=1
        ERUI_GRADIENT_RADIAL=1
        ERUI_GRADIENT_CONIC=1
        ERUI_TRANSFORMS_FULL=1
        ERUI_PROFILE_MCU_PSRAM=1
        ERUI_MAX_NODES=1024
        ERUI_RENDER_WORKERS=2
        ERUI_SCRATCH_WIDTH=1024
        ERUI_TRANSFORM_WIDTH=500
        ERUI_TRANSFORM_HEIGHT=500
        ERUI_FADE_CACHE_WIDTH=1024
        ERUI_FADE_CACHE_HEIGHT=600
        ERUI_MAX_IMAGE_ROW_PIXELS=1024
        ERUI_ONSCREEN_KEYBOARD=1
)

# Vector (SVG) pools — PRIVATE (internal to vector.c / vector_store.c; no public struct impact).

# NOTE: the per-node STORAGE caps (ERUI_MAX_VECTOR_TAPE / _PAINTS_MAX / _GRADS_MAX) are NOT in this list,
# and if you add them they must go in the PUBLIC block above:
#
# The per-node op-tape STORAGE pool (vector_store.o) is mapped to PSRAM by linker_psram.lf, so
# ERUI_MAX_VECTOR_NODES can be raised well past the profile's 8 — handy for icon- or vector-heavy
# screens. The hot rasterize scratch (vector.o) stays in internal DRAM, so its caps
# (MAX_PTS / MAX_EDGES / MAX_ROW) keep the profile's sizes. The profile turns the edge cache on.
target_compile_definitions(${COMPONENT_LIB} PRIVATE
        ERUI_MAX_VECTOR_NODES=50   # storage lives in PSRAM (see linker_psram.lf); raise as needed for many <Svg> nodes
        ERUI_VECTOR_CACHE_NODES=2
        # ER_PROF=1                # uncomment for on-device compositor phase profiling (prints ERPROF lines)
)

# The built-in font sizes the demos and the starter use, beside 16 px, which is on by default.
target_compile_definitions(${COMPONENT_LIB} PRIVATE
        ERUI_FONT_INTER_10=1
        ERUI_FONT_INTER_12=1
        ERUI_FONT_INTER_20=1
        ERUI_FONT_INTER_24=1
        ERUI_FONT_INTER_32=1
        ERUI_FONT_INTER_48=1
)

# Performance overlay (FPS/CPU/memory, bottom-right)
if (NOT DEFINED ERUI_PERF_OVERLAY)
    set(ERUI_PERF_OVERLAY 0)
endif ()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ERUI_PERF_OVERLAY=${ERUI_PERF_OVERLAY})

# Engine frame instrumentation (perf_stats.c + the compositor's layout/raster marks)
if (NOT DEFINED ER_BOARD_PERF_DETAIL)
    set(ER_BOARD_PERF_DETAIL 0)
endif ()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ERUI_PERF_STATS=${ER_BOARD_PERF_DETAIL})

# The engine is platform-neutral C99 developed against desktop GCC; the xtensa GCC 14 toolchain is
# stricter and IDF builds with -Werror. Don't let IDF's policy fail the build on the engine's
# (warning-level) diagnostics — keep them as warnings rather than escalate engine code here.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error)
