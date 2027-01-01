cmake_minimum_required(VERSION 3.16)
project(embedded-react-quickjs-bridge C)

# ---------------------------------------------------------------------------
# er-bridge-quickjs — QuickJS host config bridge (Flow A)
#
# Publishes the NativeUI surface into a QuickJS context and forwards it to the
# engine's er_scene.h API. QuickJS-ng is pulled in via FetchContent, pinned to
# a release tag.
#
# Configure standalone (link smoke test):
#   cmake -S bridges/quickjs -B build-bridge -G "MinGW Makefiles"
#   cmake --build build-bridge
#   ./build-bridge/er-bridge-quickjs-smoke
#
# Or add_subdirectory() this folder from an example that already defines the
# embedded-react engine target.
# ---------------------------------------------------------------------------

set(CMAKE_C_STANDARD 99)
set(CMAKE_C_STANDARD_REQUIRED ON)

# When configured standalone (not add_subdirectory'd by an example), pull in the
# engine so the embedded-react target exists for linking.
if (NOT TARGET embedded-react)
    # A standalone build (CI) is the test harness: it draws gradients, as the simulators do, so the runtime
    # tests can read a backgroundImage's pixels. It has the built-in font's larger sizes for the same reason.
    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        set(ERUI_GRADIENT ON CACHE BOOL "" FORCE)
        set(ERUI_GRADIENT_RADIAL ON CACHE BOOL "" FORCE)
        foreach (size RANGE 8 48 2)
            set(ERUI_FONT_INTER_${size} ON CACHE BOOL "" FORCE)
        endforeach ()
    endif ()
    set(ERUI_PROFILE DESKTOP CACHE STRING "Engine pool sizes")
    add_subdirectory(
            ${CMAKE_CURRENT_SOURCE_DIR}/../../engine
            ${CMAKE_CURRENT_BINARY_DIR}/engine
    )
endif ()

# The container reader, asset-pack loader and hot-reload frame parser live in runtime/, shared with
# Flow B. A standalone bridge build (CI) also runs its tests.
if (NOT TARGET er-runtime)
    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        set(ERB_TESTS ON CACHE BOOL "" FORCE)
    endif ()
    add_subdirectory(
            ${CMAKE_CURRENT_SOURCE_DIR}/../../runtime
            ${CMAKE_CURRENT_BINARY_DIR}/runtime
    )
endif ()

# ---------------------------------------------------------------------------
# Lite (device/release) profile — drops the JS source parser from QuickJS
# (upstream QJS_DISABLE_PARSER): the firmware runs precompiled bytecode only,
# saving ~60 KB of flash. eval()/Function and the source-eval helpers
# (er_runtime_load_source / er_runtime_compile_bytecode) fail gracefully at
# runtime. The intrinsic set is NOT affected by this switch — the runtime
# always uses the lite profile (see er_js_new_context in er_runtime.h), so dev
# and device run the same JS surface; this only removes on-device compilation.
# Host/dev builds keep the parser so the runtest harness can eval .js bundles.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_LITE "Parser-less device build: run precompiled bytecode only" OFF)

# ---------------------------------------------------------------------------
# QuickJS-ng — pinned release. Keep the upstream build lean: we only need the
# library, not its CLI, examples, or test262 harness.
# ---------------------------------------------------------------------------
include(FetchContent)

set(BUILD_SHARED_LIBS    OFF CACHE BOOL "" FORCE)
set(QJS_BUILD_EXAMPLES   OFF CACHE BOOL "" FORCE)
set(QJS_BUILD_CLI_STATIC OFF CACHE BOOL "" FORCE)
set(QJS_ENABLE_INSTALL   OFF CACHE BOOL "" FORCE)
if (ER_BRIDGE_QUICKJS_LITE)
    set(QJS_DISABLE_PARSER ON CACHE BOOL "" FORCE)
endif ()

FetchContent_Declare(
        quickjs
        GIT_REPOSITORY https://github.com/quickjs-ng/quickjs.git
        GIT_TAG        v0.15.0
        GIT_SHALLOW    TRUE
)
FetchContent_MakeAvailable(quickjs)

# ---------------------------------------------------------------------------
# QuickJS-ng defines its CLI + test executables unconditionally (no upstream option
# disables them). We only need the `qjs` library. Drop the rest from the default build
# so a normal build doesn't compile them and the IDE doesn't surface them as targets.
# EXCLUDE_FROM_ALL keeps each target buildable on demand (e.g. `--target qjsc` when §4
# needs the bytecode compiler) — it just removes them from the `all` target.
# ---------------------------------------------------------------------------
foreach (qjs_aux qjs_exe qjsc run-test262 api-test lre-test function_source unicode_gen)
    if (TARGET ${qjs_aux})
        set_target_properties(${qjs_aux} PROPERTIES EXCLUDE_FROM_ALL TRUE)
    endif ()
endforeach ()

# quickjs.c passes a uint32_t through an int*. Where int32_t is `long` (32-bit newlib targets) those may not
# alias, and an optimized build then loops forever on a for...of over a string.
if (CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    target_compile_options(qjs PRIVATE -fno-strict-aliasing)
endif ()

# A rename that collides with a local can still compile and pass the plain build, so a shadow has to warn.
# CI makes it an error with ER_BRIDGE_WERROR_SHADOW. CFLAGS can't, as it would reach QuickJS's own shadows.
option(ER_BRIDGE_WERROR_SHADOW "Make a shadow in the bridge an error" OFF)
if (CMAKE_C_COMPILER_ID MATCHES "GNU|Clang")
    add_compile_options(-Wshadow)
    if (ER_BRIDGE_WERROR_SHADOW)
        add_compile_options(-Werror=shadow)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Bridge library — thin adapter over er_scene.h (native_ui_bridge.c), plus the portable QuickJS host
# core (er_runtime.c: context lifecycle, console/screen/persist globals, container load, pump/reset/error,
# and the hot-reload apply step). Hosts (desktop, MCU firmware) build on er_runtime with a few lines of
# glue — see er_runtime.h. er_slot_reload.c boots from the package slots and hot reloads into them.
# ---------------------------------------------------------------------------
add_library(er-bridge-quickjs STATIC
        native_ui_bridge.c
        er_runtime.c
        er_js_alloc.c
        er_slot_reload.c
)

# ---------------------------------------------------------------------------
# JS-heap size accounting. QuickJS runs its GC (and enforces memory_limit) purely off
# js_malloc_usable_size(); its own default returns 0 outside Apple/Win32/glibc, which silently
# disables both. The bridge therefore ships its own default allocator (er_js_alloc.c):
#
#   auto   — the platform's usable-size call on Apple/Win32/glibc/Emscripten, size-prefix shim
#            elsewhere (bare metal). The right answer for almost everyone.
#   native — force the platform call. Use on a bare-metal target whose libc malloc is NOT replaced
#            and whose malloc_usable_size is known good; saves one word per JS allocation.
#   shim   — force the size-prefix shim (e.g. to reproduce device behaviour on a desktop build).
# ---------------------------------------------------------------------------
set(ER_BRIDGE_JS_USABLE_SIZE "auto" CACHE STRING "JS heap size accounting: auto | native | shim")
set_property(CACHE ER_BRIDGE_JS_USABLE_SIZE PROPERTY STRINGS auto native shim)

if (ER_BRIDGE_JS_USABLE_SIZE STREQUAL "native")
    target_compile_definitions(er-bridge-quickjs PRIVATE ER_BRIDGE_JS_USABLE_SIZE_NATIVE=1)
elseif (ER_BRIDGE_JS_USABLE_SIZE STREQUAL "shim")
    target_compile_definitions(er-bridge-quickjs PRIVATE ER_BRIDGE_JS_USABLE_SIZE_SHIM=1)
elseif (NOT ER_BRIDGE_JS_USABLE_SIZE STREQUAL "auto")
    message(FATAL_ERROR "ER_BRIDGE_JS_USABLE_SIZE must be auto, native or shim (got '${ER_BRIDGE_JS_USABLE_SIZE}')")
endif ()

set(ER_BRIDGE_MAX_TIMERS "" CACHE STRING "Timers the bridge holds at once (empty: 64)")
if (NOT ER_BRIDGE_MAX_TIMERS STREQUAL "")
    target_compile_definitions(er-bridge-quickjs PRIVATE ER_BRIDGE_MAX_TIMERS=${ER_BRIDGE_MAX_TIMERS})
endif ()

target_link_libraries(er-bridge-quickjs
        PUBLIC
        embedded-react
        er-runtime
        qjs
)

target_include_directories(er-bridge-quickjs
        PUBLIC
        ${CMAKE_CURRENT_SOURCE_DIR}
)

# ---------------------------------------------------------------------------
# Smoke-test executable — the §0 vertical-slice link check. Proves QuickJS
# compiles, links against the engine, runs JS, and reaches the NativeUI global.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_SMOKE "Build the QuickJS bridge smoke-test executable" ON)

if (ER_BRIDGE_QUICKJS_SMOKE)
    add_executable(er-bridge-quickjs-smoke smoke_main.c)
    target_link_libraries(er-bridge-quickjs-smoke PRIVATE er-bridge-quickjs)
endif ()

# ---------------------------------------------------------------------------
# Headless runtime-test harness — loads a bundled JS test (esbuild output) and runs it under the
# bridge + engine with a no-op backend, no window. Driven by `npm run test:runtime` in packages/embedded-react.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_RUNTEST "Build the headless runtime-test harness" ON)

if (ER_BRIDGE_QUICKJS_RUNTEST)
    add_executable(er-bridge-quickjs-runtest runtest_main.c)
    target_link_libraries(er-bridge-quickjs-runtest PRIVATE er-bridge-quickjs)
endif ()

# ---------------------------------------------------------------------------
# Split round-trip harness — loads a vendor/app SPLIT boot container then an app-only frame (no reset),
# verifying the resident vendor is reused and usePersistentState survives. The desktop proof of the device
# hot-reload mechanism. Driven by `node test/runtime/split-roundtrip.mts` in packages/embedded-react.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_SPLITTEST "Build the vendor/app split round-trip harness" ON)

if (ER_BRIDGE_QUICKJS_SPLITTEST)
    add_executable(er-bridge-quickjs-splittest splittest_main.c)
    target_link_libraries(er-bridge-quickjs-splittest PRIVATE er-bridge-quickjs)
endif ()

# ---------------------------------------------------------------------------
# Container load test — a container whose asset pack fails to load fails with its own status, before
# anything is registered or run. No JS is evaluated, so it builds for ER_BRIDGE_QUICKJS_LITE too.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_CONTAINERTEST "Build the container load test" ON)

if (ER_BRIDGE_QUICKJS_CONTAINERTEST)
    add_executable(er-bridge-quickjs-containertest containertest_main.c)
    target_link_libraries(er-bridge-quickjs-containertest PRIVATE er-bridge-quickjs)
    target_include_directories(er-bridge-quickjs-containertest PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../runtime/tests)

    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME container-load COMMAND er-bridge-quickjs-containertest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Slot reload test: boot from the package slots, and hot reload into RAM or the other slot. Compiles its
# apps, so it needs the parser.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_SLOTTEST "Build the slot reload test" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_SLOTTEST)
    message(STATUS "er-bridge-quickjs-slottest skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_SLOTTEST OFF)
endif ()

if (ER_BRIDGE_QUICKJS_SLOTTEST)
    add_executable(er-bridge-quickjs-slottest slottest_main.c)
    target_link_libraries(er-bridge-quickjs-slottest PRIVATE er-bridge-quickjs)
    target_include_directories(er-bridge-quickjs-slottest PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../runtime/tests)

    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME slot-reload COMMAND er-bridge-quickjs-slottest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Node handle test: a handle whose node was destroyed never reaches the node that reused its slot. Needs
# the parser.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_HANDLETEST "Build the node handle test" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_HANDLETEST)
    message(STATUS "er-bridge-quickjs-handletest skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_HANDLETEST OFF)
endif ()

if (ER_BRIDGE_QUICKJS_HANDLETEST)
    add_executable(er-bridge-quickjs-handletest handletest_main.c)
    target_link_libraries(er-bridge-quickjs-handletest PRIVATE er-bridge-quickjs)
    target_include_directories(er-bridge-quickjs-handletest PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../engine/scene
        ${CMAKE_CURRENT_SOURCE_DIR}/../../engine/core)

    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME node-handles COMMAND er-bridge-quickjs-handletest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Screen test: a size the host leaves unset comes from the engine's display. Needs the parser.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_SCREENTEST "Build the screen test" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_SCREENTEST)
    message(STATUS "er-bridge-quickjs-screentest skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_SCREENTEST OFF)
endif ()

if (ER_BRIDGE_QUICKJS_SCREENTEST)
    add_executable(er-bridge-quickjs-screentest screentest_main.c)
    target_link_libraries(er-bridge-quickjs-screentest PRIVATE er-bridge-quickjs)

    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME screen-size COMMAND er-bridge-quickjs-screentest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Error screen test: a JS exception nothing caught shows the engine's error screen. Needs the parser.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_ERRORTEST "Build the error screen test" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_ERRORTEST)
    message(STATUS "er-bridge-quickjs-errortest skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_ERRORTEST OFF)
endif ()

if (ER_BRIDGE_QUICKJS_ERRORTEST)
    add_executable(er-bridge-quickjs-errortest errortest_main.c)
    target_link_libraries(er-bridge-quickjs-errortest PRIVATE er-bridge-quickjs)

    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME error-screen COMMAND er-bridge-quickjs-errortest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Native module test: __erNative finds the firmware's natives and converts by signature. Needs the parser.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_NATIVETEST "Build the native module test" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_NATIVETEST)
    message(STATUS "er-bridge-quickjs-nativetest skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_NATIVETEST OFF)
endif ()

if (ER_BRIDGE_QUICKJS_NATIVETEST)
    add_executable(er-bridge-quickjs-nativetest nativetest_main.c)
    target_link_libraries(er-bridge-quickjs-nativetest PRIVATE er-bridge-quickjs)

    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME native-modules COMMAND er-bridge-quickjs-nativetest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# JS heap-accounting test — guards the GC trigger itself. QuickJS runs its GC (and enforces
# memory_limit) purely off js_malloc_usable_size(); when that reports 0 the collector never fires and
# the app grows until the heap is exhausted. Platform-dependent in the wild, but reproducible anywhere
# with a stub allocator, so it runs on the CI runner. Needs the parser (evaluates JS source).
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_GCTEST "Build the JS heap-accounting / GC regression test" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_GCTEST)
    message(STATUS "er-bridge-quickjs-gctest skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_GCTEST OFF)
endif ()

if (ER_BRIDGE_QUICKJS_GCTEST)
    add_executable(er-bridge-quickjs-gctest gctest_main.c)
    target_link_libraries(er-bridge-quickjs-gctest PRIVATE er-bridge-quickjs)

    # Register with ctest only when this folder is the top-level project (standalone bridge build / CI);
    # when an example add_subdirectory's us, its own test setup owns that.
    if (CMAKE_SOURCE_DIR STREQUAL CMAKE_CURRENT_SOURCE_DIR)
        enable_testing()
        add_test(NAME js-heap-accounting COMMAND er-bridge-quickjs-gctest)
    endif ()
endif ()

# ---------------------------------------------------------------------------
# Bytecode precompiler — turns the esbuild bundle into a QuickJS bytecode blob (or a C array for
# embedding in MCU flash). Links only `qjs` (no engine/bridge needed to compile). Hosts load the
# blob with JS_ReadObject instead of parsing source — the §4 boot/RAM lever for ESP32-S3 / STM32H7.
# NOTE: this is a parse-time optimization for Flow A; the QuickJS VM still runs the bytecode. It is
# NOT the Flow B AOT compiler (which compiles JSX to C and removes QuickJS) — see packages/embedded-react/aot/.
# ---------------------------------------------------------------------------
option(ER_BRIDGE_QUICKJS_COMPILE "Build the QuickJS bytecode precompiler tool" ON)

if (ER_BRIDGE_QUICKJS_LITE AND ER_BRIDGE_QUICKJS_COMPILE)
    # A parser-less QuickJS cannot compile source; the tool would build but always fail.
    message(STATUS "er-bridge-quickjs-compile skipped (ER_BRIDGE_QUICKJS_LITE build has no parser)")
    set(ER_BRIDGE_QUICKJS_COMPILE OFF)
endif ()

if (ER_BRIDGE_QUICKJS_COMPILE)
    add_executable(er-bridge-quickjs-compile compile_main.c)
    target_link_libraries(er-bridge-quickjs-compile PRIVATE qjs)
    target_include_directories(er-bridge-quickjs-compile PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
endif ()
