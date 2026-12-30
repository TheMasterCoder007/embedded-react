# Where the engine's static pools live on an ESP32-S3 with PSRAM: internal RAM or PSRAM.
#
# The engine reserves about 1.3 MB of pools as static arrays, and the S3 has about 416 KB of internal RAM for
# code, data, stacks and the heap together. So the engine's .bss goes to PSRAM, and the pools the frame loop
# works hardest stay internal. Three of those are a build choice, for a firmware that needs the internal RAM
# more than the speed:
#
#   idf.py -DER_BOARD_PSRAM_SCRATCH=1   the opacity bands (scratch_pool.c), 64 KB
#   idf.py -DER_BOARD_PSRAM_VECTOR=1    the <Svg> rasterizer's lists and rows (vector.c), 82 KB
#   idf.py -DER_BOARD_PSRAM_ARC=1       the Dial's span cache and rows (arc.c), 11.5 KB
#
# What each costs in PSRAM, timed on the Waveshare ESP32-S3-Touch-LCD-7 in Flow B with both cores drawing
# (render time of a frame, internal against PSRAM):
#
#   opacity bands   a 760x440 translucent group redrawn 18.5 -> 31.2 ms, a 320x200 one 5.3 -> 8.4 ms. Every
#                   pixel of a translucent group is written to a band and read back, which is more than the
#                   cache in front of PSRAM holds.
#   vector          a 420x420 <Svg> rasterized again every frame 113.9 -> 116.7 ms, one that fills the
#                   1,024-edge list 468.7 -> 500.0 ms, a masked one 548.6 -> 565.8 ms. An <Svg> that does not
#                   change is drawn from its cache (vector_cache.c, always in PSRAM).
#   arc             twelve Dials sweeping 11.37 -> 11.46 ms.
#
# The clip stack and fill row (native_renderer.c) are small and stay internal, and so do the backend's row
# staging buffers, 12 KB: in PSRAM they cost 4 to 5% on every blend.
#
# Requires CONFIG_SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY=y (sdkconfig.defaults).

foreach(pool SCRATCH VECTOR ARC)
    if(NOT DEFINED ER_BOARD_PSRAM_${pool})
        set(ER_BOARD_PSRAM_${pool} 0)
    endif()
endforeach()

# er_engine_psram_fragment(<variable>): writes the engine's linker fragment and sets <variable> to its path.
function(er_engine_psram_fragment fragment_variable)
    set(fragment_path "${CMAKE_CURRENT_BINARY_DIR}/engine_psram.lf")
    set(${fragment_variable} "${fragment_path}" PARENT_SCOPE)
    # ESP-IDF reads every component once in script mode to collect requirements: nothing is built there
    if(CMAKE_BUILD_EARLY_EXPANSION)
        return()
    endif()

    set(internal_entries "")
    if(NOT ER_BOARD_PSRAM_SCRATCH)
        string(APPEND internal_entries "    scratch_pool (default)\n")
    endif()
    if(NOT ER_BOARD_PSRAM_VECTOR)
        string(APPEND internal_entries "    vector (default)\n")
    endif()
    if(NOT ER_BOARD_PSRAM_ARC)
        string(APPEND internal_entries "    arc (default)\n")
    endif()

    # An object named here stays in internal RAM; the rest of the archive goes to PSRAM
    set(fragment
"[mapping:engine_psram_bss]
archive: libengine.a
entries:
${internal_entries}    native_renderer (default)
    * (extram_bss)
")
    # Written only when it changes, so configuring again does not relink
    set(written "")
    if(EXISTS "${fragment_path}")
        file(READ "${fragment_path}" written)
    endif()
    if(NOT written STREQUAL fragment)
        file(WRITE "${fragment_path}" "${fragment}")
    endif()
endfunction()
