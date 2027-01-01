# ---------------------------------------------------------------------------
# Engine sources — grouped by subsystem to match the engine/ folder layout. Shared by BOTH build modes
# below (ESP-IDF component + standalone CMake), so it is defined once, up front.
# ---------------------------------------------------------------------------
set(EMBEDDED_REACT_SOURCES
        # core: backend glue, frame tick
        core/native_renderer.c
        core/er_parallel.c
        core/er_display.c
        core/er_diagnostics.c
        core/er_fault_record.c

        # scene: node pool, tree, render pass, hit-testing, disjoint damage set
        scene/arc_widget.c
        scene/compositor.c
        scene/damage.c
        scene/focus.c
        scene/hit_test.c

        # layout: Yoga 7-pass flexbox
        layout/layout_engine.c

        # rendering: primitives (rounded rects, shadows, transforms, image, gradient, canvas)
        rendering/arc.c
        rendering/canvas_bindings.c
        rendering/error_screen.c
        rendering/gradient.c
        rendering/image_registry.c
        rendering/image_scaler.c
        rendering/perf_overlay.c
        rendering/perf_stats.c
        rendering/rrect.c
        rendering/scratch_pool.c
        rendering/shadow.c
        rendering/transform.c
        rendering/vector.c
        rendering/vector_cache.c
        rendering/vector_store.c

        # text: UTF-8 + glyph blits
        text/text_renderer.c

        # animation: Animated.Value engine + layout transitions
        animation/animation.c
        animation/layout_anim.c

        # resources: fonts (built-in + runtime loader)
        font/font_bitmap.c
        font/font_blob.c
        font/font_data.c
        font/font_registry.c

        # platform: the Cortex-M fault handler, which builds to its portable part elsewhere
        platform/er_fault_cortex_m.c
)

# ---------------------------------------------------------------------------
# ESP-IDF component mode: when built inside ESP-IDF (ESP_PLATFORM is set), register as a component and STOP.
# The consumer picks a profile (include/er_pools.h) and any pool overrides from their own project build, e.g. in
# the app's CMakeLists.txt:
#     idf_build_set_property(COMPILE_DEFINITIONS "ERUI_PROFILE_MCU_PSRAM=1;ERUI_MAX_NODES=256" APPEND)
# and the built-in font sizes past 16 px the same way, e.g. ERUI_FONT_INTER_24=1.
# libm is part of the IDF toolchain, so no extra link is needed here.
# ---------------------------------------------------------------------------
if (ESP_PLATFORM)
    idf_component_register(
            SRCS ${EMBEDDED_REACT_SOURCES}
            INCLUDE_DIRS "include"
            PRIV_INCLUDE_DIRS "core" "scene" "layout" "rendering" "text" "animation" "font" "platform"
    )
    target_compile_options(${COMPONENT_LIB} PRIVATE -Wshadow)
    return()
endif ()

# ---------------------------------------------------------------------------
# Standalone / host CMake (desktop, CMake FetchContent consumers, the host test suite).
# ---------------------------------------------------------------------------
cmake_minimum_required(VERSION 3.14)
project(embedded-react-engine C)
include(CTest)

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)

# ---------------------------------------------------------------------------
# Feature flags ("Compile-time feature flags" — see engine/README.md)
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# Features default off (minimum flash / RAM); see examples/linux/CMakeLists.txt
# for a configuration that enables everything.
# ---------------------------------------------------------------------------
option(ERUI_SHADOWS "Enable box shadow rasterizer (significant flash + scratch RAM)" OFF)
option(ERUI_BORDER_AA "Anti-aliased corner edges on rounded rects" ON)
option(ERUI_OCCLUSION_CULLING "Skip layers an opaque node painted on top of them fully covers" ON)
option(ERUI_3D_TRANSFORMS "Enable rotateX/rotateY/perspective (requires ERUI_TRANSFORMS=FULL)" OFF)
option(ERUI_BILINEAR_SCALE "Bilinear image scaling (vs nearest-neighbor; ~1 KB extra)" OFF)
option(ERUI_GRADIENT "Enable gradient rasterizer (~1 KB extra)" OFF)
option(ERUI_GRADIENT_RADIAL "Enable radial gradients (requires ERUI_GRADIENT)" OFF)
option(ERUI_GRADIENT_CONIC "Enable conic/angular vector gradients (requires ERUI_GRADIENT)" OFF)
option(ERUI_ONSCREEN_KEYBOARD "Built-in on-screen software keyboard for TextInput (touch-only devices)" OFF)
option(ERUI_LAYOUT_VERIFY "Tests: check every subtree layout pass against a whole one, and stop on a difference" OFF)
option(ERUI_PERF_STATS "Force-enable per-frame timing split + resource counters (otherwise follows ERUI_PERF_OVERLAY)" OFF)

# Built-in font sizes, one option each. Text at a size that is not built draws at the nearest one that is.
set(ERUI_FONT_INTER_SIZES 8 10 12 14 16 18 20 22 24 26 28 30 32 34 36 38 40 42 44 46 48)
foreach (size IN LISTS ERUI_FONT_INTER_SIZES)
    if (size EQUAL 16)
        set(size_default ON)
    else ()
        set(size_default OFF)
    endif ()
    option(ERUI_FONT_INTER_${size} "Build the built-in font at ${size} px" ${size_default})
endforeach ()

# TRANSLATE_ONLY: pure-integer pixel shifts, no scratch buffers needed for transforms.
# FULL: full 2D affine (scale/rotate/shear) via scratch-buffer back-projection.
# Set to FULL on desktop or any target that can afford the scratch RAM.
set(ERUI_TRANSFORMS "TRANSLATE_ONLY" CACHE STRING "FULL or TRANSLATE_ONLY")
set(ERUI_RENDER_WORKERS "1" CACHE STRING "Experimental. Max render workers for multi-core rendering; each worker above 1 adds per-worker buffers, and the host must install workers to use them")
set(ERUI_FADE_CACHE_WIDTH "0" CACHE STRING "Fade-cache width: composited-subtree cache reused across frames of an opacity animation; 0 disables")
set(ERUI_FADE_CACHE_HEIGHT "0" CACHE STRING "Fade-cache height; 0 disables")
set(ERUI_VECTOR_GRAD_LUT "256" CACHE STRING "Vector: gradient colour-LUT entries (ERUI_GRADIENT; 1KB internal at 256)")

# ---------------------------------------------------------------------------
# Pool sizes. ERUI_PROFILE picks a set of them (include/er_pools.h); each option
# below left empty takes its profile's value. A parent project may set them as
# plain variables, so the cache entries are only made when nothing set them.
# ---------------------------------------------------------------------------
if (NOT DEFINED ERUI_PROFILE)
    set(ERUI_PROFILE "" CACHE STRING "Pool sizes: MCU, MCU_PSRAM or DESKTOP")
    set_property(CACHE ERUI_PROFILE PROPERTY STRINGS MCU MCU_PSRAM DESKTOP)
endif ()
if (NOT ERUI_PROFILE MATCHES "^(MCU|MCU_PSRAM|DESKTOP)$")
    message(FATAL_ERROR "Set ERUI_PROFILE to MCU, MCU_PSRAM or DESKTOP (got '${ERUI_PROFILE}'): it picks the engine's pool sizes. See include/er_pools.h.")
endif ()

# A build directory configured before the profiles holds every pool's old default in its cache, which
# would override the profile without a word. Those entries carry the old help strings.
get_property(legacy_nodes_help CACHE ERUI_MAX_NODES PROPERTY HELPSTRING)
get_property(legacy_edge_cache_help CACHE ERUI_VECTOR_EDGE_CACHE PROPERTY HELPSTRING)
if (legacy_nodes_help STREQUAL "Scene graph node pool size"
        OR legacy_edge_cache_help STREQUAL "Cache built edge lists for static vector nodes (RAM: see vector pools table)")
    message(FATAL_ERROR "This build directory was configured before ERUI_PROFILE: its cache holds the old pool "
            "defaults, which would override the profile. Delete the build directory (or its CMakeCache.txt) and "
            "configure again.")
endif ()

# Read by the public headers, so a consumer must see the same values.
set(ERUI_PUBLIC_POOLS
        ERUI_MAX_NODES ERUI_MAX_ANIMATIONS ERUI_MAX_OPACITY_DEPTH ERUI_MAX_DAMAGE_RECTS ERUI_MAX_IMAGE_REGISTRY
        ERUI_SCRATCH_WIDTH ERUI_SCRATCH_HEIGHT ERUI_SCRATCH_BAND_HEIGHT ERUI_TRANSFORM_WIDTH ERUI_TRANSFORM_HEIGHT
        ERUI_MAX_VECTOR_TAPE ERUI_MAX_VECTOR_PAINTS ERUI_MAX_VECTOR_GRADIENTS ERUI_VECTOR_CACHE_NODES
        ERUI_VECTOR_CACHE_RUN_BYTES ERUI_MAX_FONT_FAMILIES)
set(ERUI_PRIVATE_POOLS
        ERUI_MAX_IMAGE_ROW_PIXELS ERUI_MAX_FONT_SIZES ERUI_FONT_POOL_BYTES ERUI_MAX_TEXT_INPUTS
        ERUI_MAX_ANIMATION_VALUES ERUI_MAX_ANIMATION_GROUPS ERUI_MAX_VALUE_BINDINGS
        ERUI_MAX_VECTOR_NODES ERUI_MAX_VECTOR_POINTS ERUI_MAX_VECTOR_SUBPATHS ERUI_MAX_VECTOR_EDGES
        ERUI_MAX_VECTOR_ROW ERUI_VECTOR_MASK_EDGES)
foreach (pool IN LISTS ERUI_PUBLIC_POOLS ERUI_PRIVATE_POOLS)
    if (NOT DEFINED ${pool})
        set(${pool} "" CACHE STRING "Empty: the profile's size (include/er_pools.h)")
    endif ()
endforeach ()

# Sizes and switches with their default in the source. Each left empty takes that default.
set(ERUI_PUBLIC_TUNABLES
        ERUI_PERF_OVERLAY ERUI_MAX_DISPLAY_BUFFERS ERUI_ERROR_SCREEN_LINE_BYTES ERUI_ERROR_SCREEN_DETAIL_BYTES
        ERUI_FAULT_STACK_WORDS ERUI_CORTEX_M_FAULT_STACK_BYTES ERUI_PERF_BLIT_TIME)
set(ERUI_PRIVATE_TUNABLES
        ERUI_DIAGNOSTICS ERUI_MAX_GROUP_ENTRIES ERUI_MAX_LAYOUT_ANIMATIONS ERUI_VECTOR_SORT_BUCKETS
        ERUI_VECTOR_ANALYTIC_ARC ERUI_MAX_CLIP_DEPTH)
foreach (tunable IN LISTS ERUI_PUBLIC_TUNABLES ERUI_PRIVATE_TUNABLES)
    if (NOT DEFINED ${tunable})
        set(${tunable} "" CACHE STRING "Empty: the default in the source")
    endif ()
endforeach ()

# Vector edge cache (vector_cache.c): keeps rasterizer geometry for static <Svg> nodes so repainting one
# under a moving sibling's damage skips the tape parse / flatten / stroke-outline every frame. How many
# nodes it holds, ERUI_VECTOR_CACHE_NODES, is a profile pool (0 compiles it out); these size each entry.
# An entry also keeps the coverage its passes rasterize to, so a replay skips the scanline pass too; that
# pool, ERUI_VECTOR_CACHE_RUN_BYTES, is a profile pool as well.
# ~NODES x (EDGES x 20 + PASSES x 92 + RUN_BYTES) B of .bss.
set(ERUI_VECTOR_CACHE_EDGES "4096" CACHE STRING "Vector cache: edges per cached node (sum over its passes)")
set(ERUI_VECTOR_CACHE_PASSES "48" CACHE STRING "Vector cache: rasterize passes per cached node")

# Arc widget (ER_NODE_ARC) row-span cache — see engine/README.md "Arc widget". Private to rendering/arc.c.
set(ERUI_ARC_SPAN_CACHE "8" CACHE STRING "Arc: per-radius row-span cache entries (~2 B per px of radius each)")
set(ERUI_MAX_ARC_RADIUS "255" CACHE STRING "Arc: largest radius (px) the row-span cache serves; larger falls back to sqrt")

# A rename that collides with a local can still compile and pass the plain build, so a shadow has to warn.
if (CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    add_compile_options(-Wshadow)
endif ()

add_library(embedded-react STATIC ${EMBEDDED_REACT_SOURCES})

target_include_directories(embedded-react
        PUBLIC
        $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
        $<INSTALL_INTERFACE:include>
        PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/core
        ${CMAKE_CURRENT_SOURCE_DIR}/scene
        ${CMAKE_CURRENT_SOURCE_DIR}/layout
        ${CMAKE_CURRENT_SOURCE_DIR}/rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/text
        ${CMAKE_CURRENT_SOURCE_DIR}/animation
        ${CMAKE_CURRENT_SOURCE_DIR}/font
        ${CMAKE_CURRENT_SOURCE_DIR}/platform
)

target_compile_definitions(embedded-react PUBLIC
        ERUI_SHADOWS=$<BOOL:${ERUI_SHADOWS}>
        ERUI_BORDER_AA=$<BOOL:${ERUI_BORDER_AA}>
        ERUI_OCCLUSION_CULLING=$<BOOL:${ERUI_OCCLUSION_CULLING}>
        ERUI_3D_TRANSFORMS=$<BOOL:${ERUI_3D_TRANSFORMS}>
        ERUI_BILINEAR_SCALE=$<BOOL:${ERUI_BILINEAR_SCALE}>
        ERUI_GRADIENT=$<BOOL:${ERUI_GRADIENT}>
        ERUI_GRADIENT_RADIAL=$<BOOL:${ERUI_GRADIENT_RADIAL}>
        ERUI_GRADIENT_CONIC=$<BOOL:${ERUI_GRADIENT_CONIC}>
        ERUI_ONSCREEN_KEYBOARD=$<BOOL:${ERUI_ONSCREEN_KEYBOARD}>
        ERUI_TRANSFORMS_${ERUI_TRANSFORMS}=1
        ERUI_PROFILE_${ERUI_PROFILE}=1
        ERUI_RENDER_WORKERS=${ERUI_RENDER_WORKERS}
        ERUI_FADE_CACHE_WIDTH=${ERUI_FADE_CACHE_WIDTH}
        ERUI_FADE_CACHE_HEIGHT=${ERUI_FADE_CACHE_HEIGHT}
        $<$<BOOL:${ERUI_PERF_STATS}>:ERUI_PERF_STATS=1>
        $<$<BOOL:${ERUI_LAYOUT_VERIFY}>:ERUI_LAYOUT_VERIFY=1>
)

foreach (pool IN LISTS ERUI_PUBLIC_POOLS ERUI_PUBLIC_TUNABLES)
    if (NOT "${${pool}}" STREQUAL "")
        target_compile_definitions(embedded-react PUBLIC ${pool}=${${pool}})
    endif ()
endforeach ()
foreach (pool IN LISTS ERUI_PRIVATE_POOLS ERUI_PRIVATE_TUNABLES)
    if (NOT "${${pool}}" STREQUAL "")
        target_compile_definitions(embedded-react PRIVATE ${pool}=${${pool}})
    endif ()
endforeach ()

target_compile_definitions(embedded-react PRIVATE
        ERUI_VECTOR_GRAD_LUT=${ERUI_VECTOR_GRAD_LUT}
        ERUI_VECTOR_CACHE_EDGES=${ERUI_VECTOR_CACHE_EDGES}
        ERUI_VECTOR_CACHE_PASSES=${ERUI_VECTOR_CACHE_PASSES}
        ERUI_ARC_SPAN_CACHE=${ERUI_ARC_SPAN_CACHE}
        ERUI_MAX_ARC_RADIUS=${ERUI_MAX_ARC_RADIUS}
)

foreach (size IN LISTS ERUI_FONT_INTER_SIZES)
    target_compile_definitions(embedded-react PRIVATE
            ERUI_FONT_INTER_${size}=$<BOOL:${ERUI_FONT_INTER_${size}}>)
endforeach ()

target_link_libraries(embedded-react PUBLIC m)

# ---------------------------------------------------------------------------
# Tests (host-side, no MCU toolchain required)
# ---------------------------------------------------------------------------
if (BUILD_TESTING AND CMAKE_PROJECT_NAME STREQUAL PROJECT_NAME)
    # Gives one test its own built-in font sizes: its font_data.c is linked in place of the engine's. With no
    # sizes listed, none are built.
    function(erui_test_font_sizes test_target)
        target_sources(${test_target} PRIVATE ${PROJECT_SOURCE_DIR}/font/font_data.c)
        foreach (size IN LISTS ERUI_FONT_INTER_SIZES)
            if (size IN_LIST ARGN)
                target_compile_definitions(${test_target} PRIVATE ERUI_FONT_INTER_${size}=1)
            else ()
                target_compile_definitions(${test_target} PRIVATE ERUI_FONT_INTER_${size}=0)
            endif ()
        endforeach ()
    endfunction()

    add_test(NAME api_public_names
            COMMAND ${CMAKE_COMMAND}
            -DINCLUDE_DIR=${CMAKE_CURRENT_SOURCE_DIR}/include
            -DLIBRARY=$<TARGET_FILE:embedded-react>
            -DNM=${CMAKE_NM}
            -P ${CMAKE_CURRENT_SOURCE_DIR}/tests/api/check_public_names.cmake)
    add_subdirectory(tests/animation)
    add_subdirectory(tests/input)
    add_subdirectory(tests/layout)
    add_subdirectory(tests/rendering)
    add_subdirectory(tests/resources)
    add_subdirectory(tests/scene)
    add_subdirectory(tests/scroll)
    add_subdirectory(tests/text)
endif ()
