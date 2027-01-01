# embedded-react engine as an ESP-IDF component, compiled from EMBEDDED_REACT_SRC_DIR (set by the
# top-level CMakeLists — the local monorepo checkout in-tree, else the FetchContent'd GitHub copy).
# The engine is platform-neutral C99. Source list mirrors engine/CMakeLists.txt; keep the ERUI_*
# flags in sync — they affect public struct layout (er_scene.h), so the bridge + main must see
# identical values (hence PUBLIC).
set(E "${EMBEDDED_REACT_SRC_DIR}/engine")

# Which pools stay in internal RAM and which go to PSRAM (ER_BOARD_PSRAM_SCRATCH, _VECTOR and _ARC).
set(engine_psram_fragment "")
if(NOT CMAKE_BUILD_EARLY_EXPANSION)
    include("${EMBEDDED_REACT_SRC_DIR}/examples/esp32/common/engine_psram.cmake")
    er_engine_psram_fragment(engine_psram_fragment)
endif()

idf_component_register(
    SRCS
        "${E}/core/native_renderer.c"
        "${E}/core/er_parallel.c"
        "${E}/core/er_display.c"
        "${E}/core/er_diagnostics.c"
        "${E}/core/er_fault_record.c"
        "${E}/scene/arc_widget.c"
        "${E}/scene/compositor.c"
        "${E}/scene/damage.c"
        "${E}/scene/focus.c"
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
    LDFRAGMENTS ${engine_psram_fragment}
)

# Feature flags and the pool profile — PUBLIC so dependents (bridge, main) agree on struct layout.
#
# The MCU_PSRAM profile (engine/include/er_pools.h) sizes the pools for this board: 512 nodes, 800-wide
# compositing strips 10 rows tall (in internal RAM, see common/engine_psram.cmake) and a 240x240 transform
# source. The fade cache below is this board's own, in PSRAM.
# ERUI_TRANSFORMS=FULL enables the 2D affine path (scale/rotate) the starter's
# Animated.timing(scale) logo pulse needs; under TRANSLATE_ONLY that pulse silently does
# nothing.
# The frame timing log (../../../common/frame_log.h) needs the engine's frame instrumentation, and its blits
# flag the timing of every draw call.
set(board_perf_stats 0)
set(board_perf_blit_time 0)
if(ER_BOARD_PERF_DETAIL OR ER_BOARD_FRAME_LOG OR ER_BOARD_FRAME_LOG_BLITS)
    set(board_perf_stats 1)
endif()
if(ER_BOARD_PERF_DETAIL OR ER_BOARD_FRAME_LOG_BLITS)
    set(board_perf_blit_time 1)
endif()
# In internal RAM the edge list is the largest of the rasterizer's pools and Wi-Fi needs about 36 KB there, so
# the list is half the profile's. With -DER_BOARD_PSRAM_VECTOR=1 it is the profile's. An <Svg> with more edges
# than the list holds is not painted.
set(board_vector_edges "")
if(NOT ER_BOARD_PSRAM_VECTOR)
    set(board_vector_edges ERUI_MAX_VECTOR_EDGES=1024)
endif()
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

    # Vector (SVG) pools. Each <Svg>'s stored drawing (vector_store.c) is in PSRAM, so ERUI_MAX_VECTOR_NODES
    # can be raised well past the profile's 8, handy for icon- or vector-heavy screens.
    ERUI_MAX_VECTOR_NODES=32
    ${board_vector_edges}
    # The widest <Svg> row, 10 B a pixel: past the panel's 800 px for a chart that scrolls sideways. A wider
    # drawing is not painted.
    ERUI_MAX_VECTOR_ROW=1536
    # Edge cache (vector_cache.c): the edges and coverage of a static <Svg>, so repainting or moving it skips
    # the rasterizer. One entry for each <Svg> on a busy screen. The pool is in PSRAM, ~135 KB per node.
    ERUI_VECTOR_CACHE_NODES=12
    # Arc half-chord tables, ~0.5 KB each. A dial uses four, and a screen of three animating dials needs 12.
    ERUI_ARC_SPAN_CACHE=16

    # The built-in font sizes the demos and the starter use, beside 16 px, which is on by default.
    ERUI_FONT_INTER_10=1
    ERUI_FONT_INTER_12=1
    ERUI_FONT_INTER_20=1
    ERUI_FONT_INTER_24=1
    ERUI_FONT_INTER_32=1
    ERUI_FONT_INTER_48=1

    # Performance overlay (FPS/CPU/memory, bottom-right): `idf.py -DERUI_PERF_OVERLAY=0` compiles it out.
    # main/perf_overlay.c gathers the host-side metrics on the same switch.
    ERUI_PERF_OVERLAY=1
    # Engine frame instrumentation (perf_stats.c, and the compositor's and bridge's marks). Left to itself
    # it would follow ERUI_PERF_OVERLAY (see er_perf.h); the board keys it off ER_BOARD_PERF_DETAIL instead, so
    # the everyday overlay carries no per-frame instrumentation cost. `idf.py -DER_BOARD_PERF_DETAIL=1` turns it
    # on with the overlay's extra lines, `-DER_BOARD_FRAME_LOG=1` with the frame timing log, and
    # `-DERUI_PERF_STATS=1` turns it on alone.
    ERUI_PERF_STATS=${board_perf_stats}
    ERUI_PERF_BLIT_TIME=${board_perf_blit_time}
)
# target_compile_definitions(${COMPONENT_LIB} PRIVATE ER_PROF=1) # on-device compositor phase profiling (ERPROF lines)

# The engine is platform-neutral C99 developed against desktop GCC; the xtensa GCC 14 toolchain is
# stricter and IDF builds with -Werror. Don't let IDF's policy fail the build on the engine's
# (warning-level) diagnostics — keep them as warnings rather than escalate engine code here.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error)
