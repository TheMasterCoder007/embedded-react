add_executable(test_resources test_resources.c)
target_link_libraries(test_resources PRIVATE embedded-react)
# test_resources reaches into the font and image registry internals to verify replace/reuse.
target_include_directories(test_resources PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/../../font
        ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering)
add_test(NAME resources COMMAND test_resources)

# The font registry with room for more sizes of a family than a byte counts.
add_executable(test_font_registry_sizes test_font_registry_sizes.c ../../font/font_registry.c)
target_link_libraries(test_font_registry_sizes PRIVATE embedded-react)
target_include_directories(test_font_registry_sizes PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core
        ${CMAKE_CURRENT_SOURCE_DIR}/../../font)
target_compile_definitions(test_font_registry_sizes PRIVATE ERUI_MAX_FONT_SIZES=ER_FONT_SIZE_MAX)
add_test(NAME resources_font_registry_sizes COMMAND test_font_registry_sizes)

# The built-in font with one size, with none, and with no flag set, as a firmware that doesn't use CMake builds it.
foreach (variant one none default)
    add_executable(test_font_sizes_${variant} test_font_sizes.c)
    target_link_libraries(test_font_sizes_${variant} PRIVATE embedded-react)
    target_include_directories(test_font_sizes_${variant} PRIVATE
            ${CMAKE_CURRENT_SOURCE_DIR}/../../font
            ${CMAKE_CURRENT_SOURCE_DIR}/../../text)
    add_test(NAME resources_font_sizes_${variant} COMMAND test_font_sizes_${variant})
endforeach ()
erui_test_font_sizes(test_font_sizes_one 24)
target_compile_definitions(test_font_sizes_one PRIVATE BUILT_SIZE=24)
erui_test_font_sizes(test_font_sizes_none)
target_compile_definitions(test_font_sizes_none PRIVATE BUILT_SIZE=0)
target_sources(test_font_sizes_default PRIVATE ../../font/font_data.c)
target_compile_definitions(test_font_sizes_default PRIVATE BUILT_SIZE=16)
