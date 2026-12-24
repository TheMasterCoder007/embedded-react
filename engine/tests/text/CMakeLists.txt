add_executable(test_text test_text.c)
target_link_libraries(test_text PRIVATE embedded-react)
# test_text needs engine/text for text_renderer.h and engine/core for renderer_internal.h (the clip stack),
# both private engine headers.
target_include_directories(test_text PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../text
                                             ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME text COMMAND test_text)
