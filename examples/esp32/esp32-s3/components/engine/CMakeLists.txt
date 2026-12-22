# embedded-react engine as an ESP-IDF component, compiled from EMBEDDED_REACT_SRC_DIR (set by the
# top-level CMakeLists — the local monorepo checkout in-tree, else the FetchContent'd GitHub copy).
# The engine is platform-neutral C99. Source list mirrors engine/CMakeLists.txt; keep the ERUI_*
# flags in sync — they affect public struct layout (er_scene.h), so the bridge + main must see
# identical values (hence PUBLIC).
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

# Feature flags and the pool profile — PUBLIC so dependents (bridge, main) agree on struct layout.
#
# The MCU_PSRAM profile (engine/include/er_pools.h) sizes the pools for this board: 512 nodes, 800-wide
# compositing strips 10 rows tall (kept in internal DRAM, see linker_psram.lf) and a 240x240 transform
# source. The fade cache below is this board's own, in PSRAM.
# ERUI_TRANSFORMS=FULL enables the 2D affine path (scale/rotate) the starter's
# Animated.timing(scale) logo pulse needs; under TRANSLATE_ONLY that pulse silently does
# nothing.
include("${EMBEDDED_REACT_SRC_DIR}/examples/er_flags.cmake")
er_engine_flags(${COMPONENT_LIB}
    ERUI_SHADOWS=0
    ERUI_BORDER_AA=1
    ERUI_3D_TRANSFORMS=0
    ERUI_BILINEAR_SCALE=1
    ERUI_GRADIENT=1
    ERUI_GRADIENT_RADIAL=0
    ERUI_GRADIENT_CONIC=1
    ERUI_TRANSFORMS=FULL
    ERUI_PROFILE=MCU_PSRAM
    ERUI_RENDER_WORKERS=2
    ERUI_FADE_CACHE_WIDTH=800
    ERUI_FADE_CACHE_HEIGHT=480
    ERUI_ONSCREEN_KEYBOARD=1

    # Vector (SVG) pools. The per-node op-tape storage pool (vector_store.o) is mapped to PSRAM by
    # linker_psram.lf, so ERUI_MAX_VECTOR_NODES can be raised well past the profile's 8, handy for icon- or
    # vector-heavy screens. The hot rasterize scratch (vector.o) stays in internal DRAM, so its caps keep
    # the profile's sizes.
    ERUI_MAX_VECTOR_NODES=32
    # Edge cache (vector_cache.c): cached rasterizer geometry so a static <Svg> repainted under a moving
    # sibling's damage skips re-tessellation. The pool also lives in PSRAM (linker_psram.lf). ~85 KB per node.
    ERUI_VECTOR_CACHE_NODES=2

    # The built-in font sizes the demos and the starter use, beside 16 px, which is on by default.
    ERUI_FONT_INTER_10=1
    ERUI_FONT_INTER_12=1
    ERUI_FONT_INTER_20=1
    ERUI_FONT_INTER_24=1
    ERUI_FONT_INTER_32=1
    ERUI_FONT_INTER_48=1

    # Performance overlay (FPS/CPU/memory, bottom-right): `idf.py -DERUI_PERF_OVERLAY=0` compiles it out.
    # main.c gathers the host-side metrics on the same switch.
    ERUI_PERF_OVERLAY=1
)
# target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_PROF=1) # on-device compositor phase profiling (ERPROF lines)

# Engine frame instrumentation (perf_stats.c + the compositor's layout/raster marks). Left to itself
# ERUI_PERF_STATS would follow ERUI_PERF_OVERLAY (see er_perf.h); key it off ER_BOARD_PERF_DETAIL instead so the
# everyday overlay carries no per-frame instrumentation cost and shows no engine diagnostic lines —
# just FPS / CPU / PSRAM / IRAM. Build with `idf.py -DER_BOARD_PERF_DETAIL=1` when debugging a spike;
# main/CMakeLists.txt passes the same switch to main.c, which appends the engine's overlay lines
# (FRM/PK split, PKDRT, VEC/IMG slots) only then.
if(NOT DEFINED ER_BOARD_PERF_DETAIL)
    set(ER_BOARD_PERF_DETAIL 0)
endif()
target_compile_definitions(${COMPONENT_LIB} PRIVATE ERUI_PERF_STATS=${ER_BOARD_PERF_DETAIL})

# The engine is platform-neutral C99 developed against desktop GCC; the xtensa GCC 14 toolchain is
# stricter and IDF builds with -Werror. Don't let IDF's policy fail the build on the engine's
# (warning-level) diagnostics — keep them as warnings rather than escalate engine code here.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error)
