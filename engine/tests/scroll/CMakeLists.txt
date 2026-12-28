add_executable(test_scroll test_scroll.c)
target_link_libraries(test_scroll PRIVATE embedded-react)
add_test(NAME scroll COMMAND test_scroll)

# test_scroll_move needs engine/core for renderer_internal.h (er_force_full_repaint).
add_executable(test_scroll_move test_scroll_move.c)
target_link_libraries(test_scroll_move PRIVATE embedded-react)
target_include_directories(test_scroll_move PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME scroll_move COMMAND test_scroll_move)

# test_scroll_border needs engine/core for renderer_internal.h (er_force_full_repaint).
add_executable(test_scroll_border test_scroll_border.c)
target_link_libraries(test_scroll_border PRIVATE embedded-react)
target_include_directories(test_scroll_border PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME scroll_border COMMAND test_scroll_border)
