add_executable(test_rrect test_rrect.c)
target_link_libraries(test_rrect PRIVATE embedded-react)
# test_rrect needs engine/core for renderer_internal.h (the clip-stack API) and engine/rendering for rrect.h.
target_include_directories(test_rrect PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core
                                              ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering)
add_test(NAME rendering_rrect COMMAND test_rrect)

add_executable(test_image test_image.c)
target_link_libraries(test_image PRIVATE embedded-react)
add_test(NAME rendering_image COMMAND test_image)

add_executable(test_image_radius test_image_radius.c)
target_link_libraries(test_image_radius PRIVATE embedded-react)
add_test(NAME rendering_image_radius COMMAND test_image_radius)

add_executable(test_opacity test_opacity.c)
target_link_libraries(test_opacity PRIVATE embedded-react)
add_test(NAME rendering_opacity COMMAND test_opacity)

find_package(Threads REQUIRED)
add_executable(test_opacity_equiv test_opacity_equiv.c)
target_link_libraries(test_opacity_equiv PRIVATE embedded-react)
# test_opacity_equiv needs engine/core for renderer_internal.h (er_force_full_repaint, the reference frame).
target_include_directories(test_opacity_equiv PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_opacity_equiv COMMAND test_opacity_equiv)

add_executable(test_anim_transform_damage test_anim_transform_damage.c)
target_link_libraries(test_anim_transform_damage PRIVATE embedded-react)
# test_anim_transform_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the
# reference frame it compares each animated frame against) and engine/scene for er_node_internal.h.
target_include_directories(test_anim_transform_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_anim_transform_damage COMMAND test_anim_transform_damage)

add_executable(test_parallel test_parallel.c)
target_link_libraries(test_parallel PRIVATE embedded-react Threads::Threads)
# test_parallel needs engine/core for renderer_internal.h (er_parallel_for / worker contexts).
target_include_directories(test_parallel PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_parallel COMMAND test_parallel)

add_executable(test_scratch_copy test_scratch_copy.c)
target_link_libraries(test_scratch_copy PRIVATE embedded-react)
# test_scratch_copy needs engine/core for renderer_internal.h (er_scratch_begin / er_blit_copy).
target_include_directories(test_scratch_copy PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_scratch_copy COMMAND test_scratch_copy)

add_executable(test_reflow_damage test_reflow_damage.c)
target_link_libraries(test_reflow_damage PRIVATE embedded-react)
# test_reflow_damage needs engine/core for renderer_internal.h (er_force_full_repaint).
target_include_directories(test_reflow_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_reflow_damage COMMAND test_reflow_damage)

add_executable(test_translate_subtree test_translate_subtree.c)
target_link_libraries(test_translate_subtree PRIVATE embedded-react)
# test_translate_subtree needs engine/core for renderer_internal.h (er_force_full_repaint, the reference frame).
target_include_directories(test_translate_subtree PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_translate_subtree COMMAND test_translate_subtree)

add_executable(test_clean_subtrees test_clean_subtrees.c)
target_link_libraries(test_clean_subtrees PRIVATE embedded-react)
# test_clean_subtrees needs engine/scene for er_node_internal.h (the dirty flags).
target_include_directories(test_clean_subtrees PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_clean_subtrees COMMAND test_clean_subtrees)

add_executable(test_next_frame test_next_frame.c)
target_link_libraries(test_next_frame PRIVATE embedded-react)
add_test(NAME rendering_next_frame COMMAND test_next_frame)

add_executable(test_occlusion test_occlusion.c)
target_link_libraries(test_occlusion PRIVATE embedded-react)
# test_occlusion needs engine/core for renderer_internal.h (er_force_full_repaint).
target_include_directories(test_occlusion PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_occlusion COMMAND test_occlusion)

add_executable(test_transform test_transform.c)
target_link_libraries(test_transform PRIVATE embedded-react)
add_test(NAME rendering_transform COMMAND test_transform)

add_executable(test_transform_damage test_transform_damage.c)
target_link_libraries(test_transform_damage PRIVATE embedded-react)
# test_transform_damage needs engine/rendering (transform.h, er_transform_source_fits — it asserts which
# path each case takes) and engine/scene (er_node_internal.h, pulled in by transform.h).
target_include_directories(test_transform_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_transform_damage COMMAND test_transform_damage)

add_executable(test_transform_extremes test_transform_extremes.c)
target_link_libraries(test_transform_extremes PRIVATE embedded-react)
# test_transform_extremes needs engine/rendering (transform.h — it calls the matrix helpers directly) and
# engine/scene (er_node_internal.h, pulled in by transform.h).
target_include_directories(test_transform_extremes PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_transform_extremes COMMAND test_transform_extremes)

add_executable(test_transform_inner_damage test_transform_inner_damage.c)
target_link_libraries(test_transform_inner_damage PRIVATE embedded-react)
# test_transform_inner_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the
# reference frame), plus engine/rendering + engine/scene for transform.h (er_transform_source_fits —
# it asserts the outer node really takes the capture path).
target_include_directories(test_transform_inner_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_transform_inner_damage COMMAND test_transform_inner_damage)

add_executable(test_transform_shadow_damage test_transform_shadow_damage.c)
target_link_libraries(test_transform_shadow_damage PRIVATE embedded-react)
# test_transform_shadow_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the
# reference frame it compares each damage-clipped frame against).
target_include_directories(test_transform_shadow_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_transform_shadow_damage COMMAND test_transform_shadow_damage)

add_executable(test_shadow_retire_damage test_shadow_retire_damage.c)
target_link_libraries(test_shadow_retire_damage PRIVATE embedded-react)
# test_shadow_retire_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the
# reference frame it compares each damage-clipped frame against).
target_include_directories(test_shadow_retire_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_shadow_retire_damage COMMAND test_shadow_retire_damage)

add_executable(test_error_screen test_error_screen.c)
target_link_libraries(test_error_screen PRIVATE embedded-react)
add_test(NAME rendering_error_screen COMMAND test_error_screen)

add_executable(test_multibuffer test_multibuffer.c)
target_link_libraries(test_multibuffer PRIVATE embedded-react)
add_test(NAME rendering_multibuffer COMMAND test_multibuffer)

add_executable(test_shadow test_shadow.c)
target_link_libraries(test_shadow PRIVATE embedded-react)
add_test(NAME rendering_shadow COMMAND test_shadow)

add_executable(test_components test_components.c)
target_link_libraries(test_components PRIVATE embedded-react)
target_include_directories(test_components PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_components COMMAND test_components)

add_executable(test_gradient test_gradient.c)
target_link_libraries(test_gradient PRIVATE embedded-react)
add_test(NAME rendering_gradient COMMAND test_gradient)

add_executable(test_damage_rects test_damage_rects.c)
target_link_libraries(test_damage_rects PRIVATE embedded-react)
# test_damage_rects needs engine/core for renderer_internal.h (er_force_full_repaint, the reference frame).
target_include_directories(test_damage_rects PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_damage_rects COMMAND test_damage_rects)

add_executable(test_modal_damage test_modal_damage.c)
target_link_libraries(test_modal_damage PRIVATE embedded-react)
# test_modal_damage needs engine/rendering (transform.h, er_transform_source_fits — the transformed-modal
# case asserts the modal really is too big to capture) and engine/scene (er_node_internal.h, pulled in by it).
target_include_directories(test_modal_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_modal_damage COMMAND test_modal_damage)

add_executable(test_perf test_perf.c)
target_link_libraries(test_perf PRIVATE embedded-react)
add_test(NAME rendering_perf COMMAND test_perf)

add_executable(test_vector test_vector.c)
target_link_libraries(test_vector PRIVATE embedded-react)
# test_vector needs engine/rendering for vector.h (a private engine header), and engine/core for the
# er_diagnostics.h it pulls in.
target_include_directories(test_vector PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector COMMAND test_vector)

add_executable(test_vector_damage test_vector_damage.c)
target_link_libraries(test_vector_damage PRIVATE embedded-react)
# test_vector_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the reference frame).
target_include_directories(test_vector_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_damage COMMAND test_vector_damage)

add_executable(test_vector_cache test_vector_cache.c)
target_link_libraries(test_vector_cache PRIVATE embedded-react)
# test_vector_cache needs engine/rendering for vector.h (a private engine header), and engine/core for the
# er_diagnostics.h it pulls in.
target_include_directories(test_vector_cache PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_cache COMMAND test_vector_cache)

add_executable(test_vector_prepare test_vector_prepare.c)
target_link_libraries(test_vector_prepare PRIVATE embedded-react)
# test_vector_prepare needs engine/rendering for vector.h (a private engine header), and engine/core for
# renderer_internal.h (er_force_full_repaint) and the er_diagnostics.h vector.h pulls in.
target_include_directories(test_vector_prepare PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_prepare COMMAND test_vector_prepare)

add_executable(test_vector_transform test_vector_transform.c)
target_link_libraries(test_vector_transform PRIVATE embedded-react)
# test_vector_transform needs engine/rendering for vector.h (a private engine header), and engine/core for
# renderer_internal.h (er_force_full_repaint) and the er_diagnostics.h vector.h pulls in.
target_include_directories(test_vector_transform PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_transform COMMAND test_vector_transform)

add_executable(test_vector_mask test_vector_mask.c)
target_link_libraries(test_vector_mask PRIVATE embedded-react)
# test_vector_mask needs engine/rendering for vector.h (a private engine header), and engine/core for the
# er_diagnostics.h it pulls in.
target_include_directories(test_vector_mask PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_mask COMMAND test_vector_mask)

add_executable(test_vector_image test_vector_image.c)
target_link_libraries(test_vector_image PRIVATE embedded-react)
# test_vector_image needs engine/rendering for vector.h (a private engine header), and engine/core for the
# er_diagnostics.h it pulls in.
target_include_directories(test_vector_image PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_image COMMAND test_vector_image)

add_executable(test_vector_repeat test_vector_repeat.c)
target_link_libraries(test_vector_repeat PRIVATE embedded-react)
# test_vector_repeat needs engine/rendering for vector.h (a private engine header), and engine/core for the
# er_diagnostics.h it pulls in.
target_include_directories(test_vector_repeat PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_repeat COMMAND test_vector_repeat)

add_executable(test_vector_dash test_vector_dash.c)
target_link_libraries(test_vector_dash PRIVATE embedded-react)
# test_vector_dash needs engine/rendering for vector.h (a private engine header), and engine/core for the
# er_diagnostics.h it pulls in.
target_include_directories(test_vector_dash PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_vector_dash COMMAND test_vector_dash)

add_executable(test_image_transform test_image_transform.c)
target_link_libraries(test_image_transform PRIVATE embedded-react)
# test_image_transform needs engine/rendering for image_scaler.h (a private engine header), engine/scene for the
# er_node_internal.h it pulls in, and engine/core for renderer_internal.h (er_force_full_repaint).
target_include_directories(test_image_transform PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering
        ${CMAKE_CURRENT_SOURCE_DIR}/../../scene ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_image_transform COMMAND test_image_transform)

add_executable(test_display_none test_display_none.c)
target_link_libraries(test_display_none PRIVATE embedded-react)
add_test(NAME rendering_display_none COMMAND test_display_none)

add_executable(test_arc test_arc.c)
target_link_libraries(test_arc PRIVATE embedded-react)
# test_arc needs engine/rendering (arc.h), engine/scene (er_node_internal.h) and engine/core (er_force_full_repaint).
target_include_directories(test_arc PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_arc COMMAND test_arc)

add_executable(test_overflow_damage test_overflow_damage.c)
target_link_libraries(test_overflow_damage PRIVATE embedded-react)
# test_overflow_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the reference frame).
target_include_directories(test_overflow_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_overflow_damage COMMAND test_overflow_damage)

add_executable(test_clip_stack_overflow test_clip_stack_overflow.c)
target_link_libraries(test_clip_stack_overflow PRIVATE embedded-react)
# test_clip_stack_overflow needs engine/core for renderer_internal.h (the clip-stack API, er_force_full_repaint).
target_include_directories(test_clip_stack_overflow PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_clip_stack_overflow COMMAND test_clip_stack_overflow)

add_executable(test_rounded_clip test_rounded_clip.c)
target_link_libraries(test_rounded_clip PRIVATE embedded-react)
# test_rounded_clip needs engine/core for renderer_internal.h (the clip-stack API) and engine/rendering for rrect.h.
target_include_directories(test_rounded_clip PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core
                                                     ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering)
add_test(NAME rendering_rounded_clip COMMAND test_rounded_clip)

add_executable(test_transform_ancestor_flip test_transform_ancestor_flip.c)
target_link_libraries(test_transform_ancestor_flip PRIVATE embedded-react)
# test_transform_ancestor_flip needs engine/core for renderer_internal.h (er_force_full_repaint, the
# reference frame), plus engine/rendering + engine/scene for transform.h and er_node_internal.h — it
# asserts the outer really captures and that the inner starts on the fallback flag the bug turns stale.
target_include_directories(test_transform_ancestor_flip PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_transform_ancestor_flip COMMAND test_transform_ancestor_flip)

add_executable(test_transform_singular_damage test_transform_singular_damage.c)
target_link_libraries(test_transform_singular_damage PRIVATE embedded-react)
# test_transform_singular_damage needs engine/core for renderer_internal.h (er_force_full_repaint, the
# reference frame), plus engine/rendering + engine/scene for transform.h and er_node_internal.h — it
# asserts each case really straddles the invert epsilon and that the paint took the fallback path.
target_include_directories(test_transform_singular_damage PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_transform_singular_damage COMMAND test_transform_singular_damage)

add_executable(test_text_padding test_text_padding.c)
target_link_libraries(test_text_padding PRIVATE embedded-react)
add_test(NAME rendering_text_padding COMMAND test_text_padding)

# Padding on a content-painting leaf (Image / Svg / ActivityIndicator / Switch / Arc / TextInput) has to
# inset what it DRAWS, not just the box layout reserved — #180. Records the bounding box of a commit's
# draw calls and asserts the content landed inside the content box.
add_executable(test_content_padding test_content_padding.c)
target_link_libraries(test_content_padding PRIVATE embedded-react)
add_test(NAME rendering_content_padding COMMAND test_content_padding)

add_executable(test_screen_bounds test_screen_bounds.c)
target_link_libraries(test_screen_bounds PRIVATE embedded-react)
target_include_directories(test_screen_bounds PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_screen_bounds COMMAND test_screen_bounds)

add_executable(test_display_rotation test_display_rotation.c)
target_link_libraries(test_display_rotation PRIVATE embedded-react)
add_test(NAME rendering_display_rotation COMMAND test_display_rotation)

add_executable(test_dma2d_band test_dma2d_band.c ${CMAKE_CURRENT_SOURCE_DIR}/../../../backends/dma2d/renderer_backend.c)
target_link_libraries(test_dma2d_band PRIVATE embedded-react)
# test_dma2d_band builds the DMA2D backend for the host and needs engine/core for renderer_internal.h (er_backend).
target_include_directories(test_dma2d_band PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../backends/dma2d ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_dma2d_band COMMAND test_dma2d_band)

# test_pico_spi_lcd_band builds the pico-spi-lcd backend four times for the host, each under its own names: with a
# framebuffer and banded, with the dither off and on. It needs engine/core for renderer_internal.h
# (er_force_full_repaint).
set(PICO_SPI_LCD_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../backends/pico-spi-lcd)
add_executable(test_pico_spi_lcd_band test_pico_spi_lcd_band.c)
foreach(build IN ITEMS framebuffer banded framebuffer_dither banded_dither)
    string(FIND ${build} banded banded_at)
    string(FIND ${build} dither dither_at)
    add_library(pico_spi_lcd_${build} OBJECT ${PICO_SPI_LCD_DIR}/renderer_backend.c)
    target_compile_definitions(pico_spi_lcd_${build} PRIVATE
            er_pico_spi_lcd_backend_init=pico_${build}_init
            er_pico_spi_lcd_present=pico_${build}_present
            ER_BACKEND_BANDED=$<IF:$<EQUAL:${banded_at},-1>,0,1>
            ER_BACKEND_BANDED_ROWS=6
            ER_BACKEND_DITHER=$<IF:$<EQUAL:${dither_at},-1>,0,1>)
    target_link_libraries(pico_spi_lcd_${build} PRIVATE embedded-react)
    target_sources(test_pico_spi_lcd_band PRIVATE $<TARGET_OBJECTS:pico_spi_lcd_${build}>)
endforeach()
target_link_libraries(test_pico_spi_lcd_band PRIVATE embedded-react)
target_include_directories(test_pico_spi_lcd_band PRIVATE ${PICO_SPI_LCD_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_pico_spi_lcd_band COMMAND test_pico_spi_lcd_band)

# test_buffer_sync needs engine/core for renderer_internal.h (er_force_full_repaint).
add_executable(test_buffer_sync test_buffer_sync.c)
target_link_libraries(test_buffer_sync PRIVATE embedded-react)
target_include_directories(test_buffer_sync PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core)
add_test(NAME rendering_buffer_sync COMMAND test_buffer_sync)

add_executable(test_reserved_rect test_reserved_rect.c)
target_link_libraries(test_reserved_rect PRIVATE embedded-react)
# test_reserved_rect needs engine/scene for er_node_internal.h (the dirty flags).
target_include_directories(test_reserved_rect PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core ${CMAKE_CURRENT_SOURCE_DIR}/../../scene)
add_test(NAME rendering_reserved_rect COMMAND test_reserved_rect)

# test_band_strips needs engine/core for renderer_internal.h (er_force_full_repaint) and engine/text for
# text_renderer.h (er_text_measure_lines).
add_executable(test_band_strips test_band_strips.c)
target_link_libraries(test_band_strips PRIVATE embedded-react)
target_include_directories(test_band_strips PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core
        ${CMAKE_CURRENT_SOURCE_DIR}/../../text)
add_test(NAME rendering_band_strips COMMAND test_band_strips)

# test_perf_overlay_band builds the overlay itself, switched on, whatever the engine was built with.
add_executable(test_perf_overlay_band test_perf_overlay_band.c ${CMAKE_CURRENT_SOURCE_DIR}/../../rendering/perf_overlay.c)
target_compile_definitions(test_perf_overlay_band PRIVATE ERUI_PERF_OVERLAY=1)
target_link_libraries(test_perf_overlay_band PRIVATE embedded-react)
target_include_directories(test_perf_overlay_band PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../core
        ${CMAKE_CURRENT_SOURCE_DIR}/../../text)
add_test(NAME rendering_perf_overlay_band COMMAND test_perf_overlay_band)
