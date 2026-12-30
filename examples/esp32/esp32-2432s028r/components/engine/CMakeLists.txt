# embedded-react engine as an ESP-IDF component for the no-PSRAM CYD (ESP32-WROOM-32).
#
# Unlike the ESP32-S3 example, there is NO linker_psram.lf and NO PSRAM: every static pool must fit
# internal DRAM alongside the 150 KB RGB565 framebuffer. It takes the MCU profile
# (engine/include/er_pools.h), and these flags matter most:
#   - ERUI_MAX_NODES sizes the node pool (sizeof(ERNode) is about 0.7 KB). Must cover
#     the thermostat (41 with the root). It is the tightest budget on any supported board: until app_main,
#     FreeRTOS allocates its first tasks from the DRAM that static data leaves, and too little of it
#     boot-loops on `assert failed: vApplicationGetIdleTaskMemory`.
#   - The opacity/transform SCRATCH pool is DEPTH x W x H x 4 bytes; kept tiny (8x8x1). A node with
#     opacity < 255 that doesn't fit the scratch simply renders OPAQUE (graceful — no crash), so an
#     app's art-dim effect is skipped here but everything else works.
#   - Shadows / 3D transforms are off (code + RAM). GRADIENTS are ON (linear + conic)
#   - Bilinear <Image> scaling is ON (it reuses the existing scaler row buffer — no extra RAM — so icons don't alias).
set(E "${EMBEDDED_REACT_SRC_DIR}/engine")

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
)

# Feature flags, the MCU profile and the pools this board sizes past it. PUBLIC so dependents (main) agree on
# struct layout (er_scene.h)
# The frame timing log (../../../common/frame_log.h) needs the engine's frame instrumentation, and its blits
# flag the timing of every draw call.
set(board_perf_stats 0)
set(board_perf_blit_time 0)
if(ER_BOARD_FRAME_LOG OR ER_BOARD_FRAME_LOG_BLITS)
    set(board_perf_stats 1)
endif()
if(ER_BOARD_FRAME_LOG_BLITS)
    set(board_perf_blit_time 1)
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
    ERUI_ONSCREEN_KEYBOARD=1
    ERUI_TRANSFORMS=TRANSLATE_ONLY
    ERUI_PROFILE=MCU
    ERUI_MAX_NODES=70           # the thermostat uses 48; each slot is ~0.7 KB of .bss
    ERUI_MAX_IMAGE_REGISTRY=16  # ~80 B a slot; DRAM here is 93% full

    # The SVG/vector rasterizer's static pools, past the profile's for the thermostat's arcs
    ERUI_MAX_VECTOR_POINTS=512   # flattened vertices per shape (a 270° wide-stroke arc bakes to cubics → ~200+ pts)
    ERUI_MAX_VECTOR_EDGES=1376   # stroke-outline edges for the largest single shape. A wide-stroke 240° arc
                                 # tessellates to >600, and 600 truncated on HW (ERUI_MAX_VECTOR_EDGES
                                 # exhausted warning), so keep this well clear of the arc's edge count.
    ERUI_MAX_VECTOR_ROW=224      # coverage row buffer in px. MUST be >= the widest vector node.
    ERUI_VECTOR_MASK_EDGES=128   # clips and masks on an <Svg>: ~3.8 KB of DRAM, taken out of
                                 # ERUI_MAX_VECTOR_EDGES above (1536 before), since this board boot-loops
                                 # with any more static data. The keyboard's key colors and icons took
                                 # another 32 edges

    # The built-in font sizes the thermostat and the starter use on this panel, beside 16 px, which is on by default.
    ERUI_FONT_INTER_10=1
    ERUI_FONT_INTER_12=1
    ERUI_FONT_INTER_20=1
    ERUI_FONT_INTER_24=1
    ERUI_FONT_INTER_32=1

    # Perf overlay off (saves code/RAM); the host doesn't gather metrics either.
    ERUI_PERF_OVERLAY=0
    # Engine frame instrumentation, on with the frame timing log.
    ERUI_PERF_STATS=${board_perf_stats}
    ERUI_PERF_BLIT_TIME=${board_perf_blit_time}
)

# Engine is platform-neutral C99 vs stricter xtensa GCC + IDF -Werror — keep its diagnostics warnings.
target_compile_options(${COMPONENT_LIB} PRIVATE -Wno-error)
