# Writes a firmware's limits to a file, for `embedded-react build --aot --limits <file>` to check an app against:
# the engine's pools and the Flow B runtime's limits, as the firmware's flags and the headers' defaults set them.
#
#   include(<embedded-react>/runtime/erb_limits.cmake)
#   erb_write_limits(<file>
#       TARGETS <target>...      the targets the engine and the runtime are compiled in, for their flags
#       [ARENA_BYTES <bytes>]    ErbConfig::arena_bytes
#       [FONT_COUNT <fonts>]     ErbConfig::fonts' font_count
#       [SCREEN <width>x<height>]  the panel, so only the layout it picks is checked
#       [ENGINE_DIR <dir>])      the engine's sources, when they are not beside the runtime's
#
# The file is written with the firmware, by the `erb_limits` target. It is one JSON object of numbers by flag name,
# which a build with no CMake can write by hand. It needs a compiler that takes -E, -P and -x c, as GCC and Clang do.

# As a script: turns the preprocessor's output into the limits file.
if(CMAKE_SCRIPT_MODE_FILE AND DEFINED ERB_LIMITS_INPUT)
    file(READ "${ERB_LIMITS_INPUT}" preprocessed)
    string(REGEX MATCHALL "er_limit \"[A-Z0-9_]+\" [^\n\r]*" limit_lines "${preprocessed}")
    set(entries "")
    foreach(limit_line IN LISTS limit_lines)
        string(REGEX MATCH "^er_limit \"([A-Z0-9_]+)\" (.*)$" matched "${limit_line}")
        set(limit_name "${CMAKE_MATCH_1}")
        # A C integer's suffix means nothing to math().
        string(REGEX REPLACE "(0[xX][0-9a-fA-F]+|[0-9]+)[uUlL]+" "\\1" expression "${CMAKE_MATCH_2}")
        if(NOT expression MATCHES "^[-+*/%() 0-9a-fA-FxX]+$")
            message(FATAL_ERROR "${limit_name} is not a whole number in this build: ${CMAKE_MATCH_2}")
        endif()
        math(EXPR limit_value "${expression}")
        list(APPEND entries "  \"${limit_name}\": ${limit_value}")
    endforeach()
    if(NOT entries)
        message(FATAL_ERROR "No limits in ${ERB_LIMITS_INPUT}: the preprocessor did not expand erb_limits.def")
    endif()
    foreach(extra IN ITEMS ARENA_BYTES FONT_COUNT SCREEN_WIDTH SCREEN_HEIGHT)
        if(DEFINED ERB_LIMITS_${extra} AND NOT "${ERB_LIMITS_${extra}}" STREQUAL "")
            math(EXPR limit_value "${ERB_LIMITS_${extra}}")
            list(APPEND entries "  \"${extra}\": ${limit_value}")
        endif()
    endforeach()
    list(JOIN entries ",\n" body)
    file(WRITE "${ERB_LIMITS_OUTPUT}" "{\n${body}\n}\n")
    return()
endif()

set_property(GLOBAL PROPERTY ERB_LIMITS_RUNTIME_DIR "${CMAKE_CURRENT_LIST_DIR}")

function(erb_write_limits output)
    cmake_parse_arguments(PARSE_ARGV 1 limits "" "ARENA_BYTES;FONT_COUNT;SCREEN;ENGINE_DIR" "TARGETS")
    if(limits_UNPARSED_ARGUMENTS)
        message(FATAL_ERROR "erb_write_limits: unknown arguments: ${limits_UNPARSED_ARGUMENTS}")
    endif()
    if(NOT limits_TARGETS)
        message(FATAL_ERROR "erb_write_limits: name the engine's and the runtime's targets with TARGETS")
    endif()
    get_property(runtime_dir GLOBAL PROPERTY ERB_LIMITS_RUNTIME_DIR)
    if(NOT limits_ENGINE_DIR)
        set(limits_ENGINE_DIR "${runtime_dir}/../engine")
    endif()
    if(NOT EXISTS "${limits_ENGINE_DIR}/include/er_pools.h")
        message(FATAL_ERROR "erb_write_limits: no engine at ${limits_ENGINE_DIR}, name its folder with ENGINE_DIR")
    endif()
    set(screen_width "")
    set(screen_height "")
    if(limits_SCREEN)
        if(NOT limits_SCREEN MATCHES "^([1-9][0-9]*)x([1-9][0-9]*)$")
            message(FATAL_ERROR "erb_write_limits: SCREEN is <width>x<height>, got '${limits_SCREEN}'")
        endif()
        set(screen_width "${CMAKE_MATCH_1}")
        set(screen_height "${CMAKE_MATCH_2}")
    endif()

    # Each target's own flags, as its sources are compiled with them.
    set(definitions "")
    foreach(target IN LISTS limits_TARGETS)
        set(target_definitions "$<TARGET_PROPERTY:${target},COMPILE_DEFINITIONS>")
        list(APPEND definitions "$<$<BOOL:${target_definitions}>:-D$<JOIN:${target_definitions},$<SEMICOLON>-D>>")
    endforeach()

    get_filename_component(output "${output}" ABSOLUTE BASE_DIR "${CMAKE_CURRENT_BINARY_DIR}")
    set(preprocessed "${CMAKE_CURRENT_BINARY_DIR}/erb_limits.i")
    add_custom_command(
        OUTPUT "${output}"
        COMMAND "${CMAKE_C_COMPILER}" -E -P -x c ${definitions}
                "-I${runtime_dir}" "-I${limits_ENGINE_DIR}/include" "-I${limits_ENGINE_DIR}/font"
                "${runtime_dir}/erb_limits.def" -o "${preprocessed}"
        COMMAND "${CMAKE_COMMAND}"
                "-DERB_LIMITS_INPUT=${preprocessed}" "-DERB_LIMITS_OUTPUT=${output}"
                "-DERB_LIMITS_ARENA_BYTES=${limits_ARENA_BYTES}" "-DERB_LIMITS_FONT_COUNT=${limits_FONT_COUNT}"
                "-DERB_LIMITS_SCREEN_WIDTH=${screen_width}" "-DERB_LIMITS_SCREEN_HEIGHT=${screen_height}"
                -P "${runtime_dir}/erb_limits.cmake"
        DEPENDS "${runtime_dir}/erb_limits.def" "${runtime_dir}/erb_limits.cmake" "${runtime_dir}/erb_runtime.h"
                "${limits_ENGINE_DIR}/include/er_pools.h" "${limits_ENGINE_DIR}/font/font_registry.h"
        COMMENT "Writing the firmware's limits to ${output}"
        COMMAND_EXPAND_LISTS
        VERBATIM)
    add_custom_target(erb_limits ALL DEPENDS "${output}")
endfunction()
