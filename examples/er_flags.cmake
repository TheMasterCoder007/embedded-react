# Build flags for the example firmwares, which compile the engine and runtime sources into their own targets.
# A flag set with -D<FLAG>=<value> wins over the board's own value, and one with neither keeps the default in
# the source.

# Flags the public headers read, so everything that includes them must see the same values.
set(ER_ENGINE_PUBLIC_FLAGS
    ERUI_SHADOWS ERUI_BORDER_AA ERUI_OCCLUSION_CULLING ERUI_3D_TRANSFORMS ERUI_BILINEAR_SCALE ERUI_GRADIENT
    ERUI_GRADIENT_RADIAL ERUI_GRADIENT_CONIC ERUI_ONSCREEN_KEYBOARD ERUI_RENDER_WORKERS ERUI_FADE_CACHE_WIDTH
    ERUI_FADE_CACHE_HEIGHT ERUI_MAX_NODES ERUI_MAX_ANIMATIONS ERUI_MAX_OPACITY_DEPTH ERUI_MAX_DAMAGE_RECTS
    ERUI_MAX_IMAGE_REGISTRY ERUI_SCRATCH_WIDTH ERUI_SCRATCH_HEIGHT ERUI_SCRATCH_BAND_HEIGHT ERUI_TRANSFORM_WIDTH
    ERUI_TRANSFORM_HEIGHT ERUI_MAX_VECTOR_TAPE ERUI_MAX_VECTOR_PAINTS ERUI_MAX_VECTOR_GRADIENTS
    ERUI_VECTOR_CACHE_NODES ERUI_VECTOR_CACHE_RUN_BYTES ERUI_PERF_OVERLAY ERUI_PERF_STATS ERUI_PERF_BLIT_TIME
    ERUI_MAX_DISPLAY_BUFFERS ERUI_ERROR_SCREEN_LINE_BYTES ERUI_ERROR_SCREEN_DETAIL_BYTES
    ERUI_FAULT_STACK_WORDS ERUI_CORTEX_M_FAULT_STACK_BYTES ERUI_MAX_FONT_FAMILIES)

set(ER_ENGINE_PRIVATE_FLAGS
    ERUI_MAX_IMAGE_ROW_PIXELS ERUI_FONT_POOL_BYTES ERUI_MAX_TEXT_INPUTS ERUI_MAX_ANIMATION_VALUES
    ERUI_MAX_ANIMATION_GROUPS ERUI_MAX_VALUE_BINDINGS ERUI_MAX_VECTOR_NODES ERUI_MAX_VECTOR_POINTS
    ERUI_MAX_VECTOR_SUBPATHS ERUI_MAX_VECTOR_EDGES ERUI_MAX_VECTOR_ROW ERUI_VECTOR_MASK_EDGES
    ERUI_VECTOR_GRAD_LUT ERUI_VECTOR_CACHE_EDGES ERUI_VECTOR_CACHE_PASSES ERUI_VECTOR_SORT_BUCKETS
    ERUI_VECTOR_ANALYTIC_ARC ERUI_ARC_SPAN_CACHE ERUI_MAX_ARC_RADIUS ERUI_DIAGNOSTICS ERUI_MAX_GROUP_ENTRIES
    ERUI_MAX_LAYOUT_ANIMATIONS ERUI_LAYOUT_VERIFY ERUI_MAX_FONT_SIZES ERUI_MAX_CLIP_DEPTH)
foreach(font_size RANGE 8 48 2)
    list(APPEND ER_ENGINE_PRIVATE_FLAGS ERUI_FONT_INTER_${font_size})
endforeach()

set(ER_RUNTIME_FLAGS
    ERB_EVENT_BUDGET ERB_MAX_FUNCTIONS ERB_MAX_FUNCTION_WORDS ERB_MAX_LOOPS ERB_MAX_IMPORTS ERB_MAX_NATIVE_EVENTS
    ERB_MAX_KEYBOARD_KEYS ERB_MAX_TEMPLATE_DEPTH ERB_REPORT_PLACES ERB_DEBUG_HOOK ERB_DEBUG_STOPS
    ERB_DEBUG_LOG_BYTES ERB_DEBUG_TRACE_ENTRIES ERB_DEBUG_HOST)

# er_flags(<target> <PUBLIC|PRIVATE> <FLAG>[=<the board's value>]...)
function(er_flags target scope)
    foreach(flag IN LISTS ARGN)
        if(flag MATCHES "^([A-Za-z0-9_]+)=(.*)$")
            set(flag_name "${CMAKE_MATCH_1}")
            set(flag_value "${CMAKE_MATCH_2}")
        else()
            set(flag_name "${flag}")
            set(flag_value "")
        endif()
        if(DEFINED ${flag_name})
            set(flag_value "${${flag_name}}")
        endif()
        # The sources test a switch with #if, which reads ON as 0.
        if(flag_value MATCHES "^(ON|TRUE|YES)$")
            set(flag_value 1)
        elseif(flag_value MATCHES "^(OFF|FALSE|NO)$")
            set(flag_value 0)
        endif()
        if(NOT flag_value STREQUAL "")
            target_compile_definitions(${target} ${scope} ${flag_name}=${flag_value})
        endif()
    endforeach()
endfunction()

# Passes every flag in `known` to er_flags, with the board's value where `board_flags` gives one.
function(_er_known_flags target scope known board_flags)
    set(flags "")
    foreach(flag_name IN LISTS known)
        set(entry "${flag_name}")
        foreach(board_flag IN LISTS board_flags)
            if(board_flag MATCHES "^${flag_name}=")
                set(entry "${board_flag}")
            endif()
        endforeach()
        list(APPEND flags "${entry}")
    endforeach()
    er_flags(${target} ${scope} ${flags})
endfunction()

# Stops on a board value for a flag that is not in `known`: a misspelt name would otherwise be defined and unread.
function(_er_check_flags known board_flags)
    foreach(board_flag IN LISTS board_flags)
        string(REGEX REPLACE "=.*$" "" flag_name "${board_flag}")
        if(NOT flag_name IN_LIST known)
            message(FATAL_ERROR "${flag_name} is not a flag this layer reads (examples/er_flags.cmake lists them)")
        endif()
    endforeach()
endfunction()

# er_engine_flags(<target> ERUI_PROFILE=<profile> [ERUI_TRANSFORMS=<mode>] [<FLAG>=<the board's value>]...)
# Every engine flag, each in the scope its headers need.
function(er_engine_flags target)
    _er_check_flags("${ER_ENGINE_PUBLIC_FLAGS};${ER_ENGINE_PRIVATE_FLAGS};ERUI_PROFILE;ERUI_TRANSFORMS" "${ARGN}")
    set(profile "")
    set(transforms "TRANSLATE_ONLY")
    foreach(board_flag IN LISTS ARGN)
        if(board_flag MATCHES "^ERUI_PROFILE=(.*)$")
            set(profile "${CMAKE_MATCH_1}")
        elseif(board_flag MATCHES "^ERUI_TRANSFORMS=(.*)$")
            set(transforms "${CMAKE_MATCH_1}")
        endif()
    endforeach()
    if(DEFINED ERUI_PROFILE)
        set(profile "${ERUI_PROFILE}")
    endif()
    if(DEFINED ERUI_TRANSFORMS)
        set(transforms "${ERUI_TRANSFORMS}")
    endif()
    if(NOT profile MATCHES "^(MCU|MCU_PSRAM|DESKTOP)$")
        message(FATAL_ERROR "Set ERUI_PROFILE to MCU, MCU_PSRAM or DESKTOP (got '${profile}')")
    endif()
    if(NOT transforms MATCHES "^(FULL|TRANSLATE_ONLY)$")
        message(FATAL_ERROR "Set ERUI_TRANSFORMS to FULL or TRANSLATE_ONLY (got '${transforms}')")
    endif()
    target_compile_definitions(${target} PUBLIC ERUI_PROFILE_${profile}=1 ERUI_TRANSFORMS_${transforms}=1)
    _er_known_flags(${target} PUBLIC "${ER_ENGINE_PUBLIC_FLAGS}" "${ARGN}")
    _er_known_flags(${target} PRIVATE "${ER_ENGINE_PRIVATE_FLAGS}" "${ARGN}")
endfunction()

# er_board_limits(<firmware target> <engine target> <runtime target>
#     ARENA_BYTES <bytes> FONT_COUNT <fonts> [SCREEN <width>x<height>])
# Gives the firmware its Flow B arena and font table sizes, as ER_BOARD_ARENA_BYTES and ER_BOARD_FONT_COUNT, and
# writes the build's limits to er_limits.json in the build folder, for
# `embedded-react build --aot --limits <file>` to check an app against. SCREEN is for a panel that never turns.
set_property(GLOBAL PROPERTY ER_FLAGS_SOURCE_DIR "${CMAKE_CURRENT_LIST_DIR}/..")
function(er_board_limits target engine runtime)
    cmake_parse_arguments(PARSE_ARGV 3 board "" "ARENA_BYTES;FONT_COUNT;SCREEN" "")
    if(DEFINED ER_BOARD_ARENA_BYTES)
        set(board_ARENA_BYTES "${ER_BOARD_ARENA_BYTES}")
    endif()
    if(DEFINED ER_BOARD_FONT_COUNT)
        set(board_FONT_COUNT "${ER_BOARD_FONT_COUNT}")
    endif()
    target_compile_definitions(${target} PRIVATE
        ER_BOARD_ARENA_BYTES=${board_ARENA_BYTES} ER_BOARD_FONT_COUNT=${board_FONT_COUNT})
    set(screen "")
    if(board_SCREEN)
        set(screen SCREEN ${board_SCREEN})
    endif()
    get_property(source_dir GLOBAL PROPERTY ER_FLAGS_SOURCE_DIR)
    include("${source_dir}/runtime/erb_limits.cmake")
    erb_write_limits("${CMAKE_BINARY_DIR}/er_limits.json"
        TARGETS ${engine} ${runtime}
        ARENA_BYTES ${board_ARENA_BYTES}
        FONT_COUNT ${board_FONT_COUNT}
        ${screen})
endfunction()

# er_runtime_flags(<target> [<FLAG>=<the board's value>]...)
# Every Flow B runtime flag. PUBLIC: erb_internal.h sizes structs by them.
function(er_runtime_flags target)
    _er_check_flags("${ER_RUNTIME_FLAGS}" "${ARGN}")
    _er_known_flags(${target} PUBLIC "${ER_RUNTIME_FLAGS}" "${ARGN}")
endfunction()
