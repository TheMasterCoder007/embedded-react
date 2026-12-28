/*
 * Copyright 2026 Cory Lamming
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

#ifndef ER_RUNTIME_H
#define ER_RUNTIME_H

/*
 * er_runtime — the portable QuickJS host core for Flow A.
 *
 * Wraps the lifecycle every embedded-react host shares: create a QuickJS runtime + context, install
 * the NativeUI bridge and host globals (console, screen, optional persist), evaluate an app bundle
 * (bytecode or source), pump the job queue/timers, reset for a reload, and report errors. It is
 * backend-agnostic and platform-neutral (no SDL, no ESP-IDF, no filesystem) — the caller owns the
 * window/display backend, where the app bytes come from, and the frame loop.
 *
 * This is what lets embedded-react drop into any firmware with a few lines of glue:
 *
 *     ErRuntimeConfig config = { .screen_width = W, .screen_height = H, .log = my_log };
 *     // (optional) config.install_host_globals = my_bindings;   // custom device-API globals
 *     // (optional) config.natives = my_natives;                 // native modules, as Flow B registers them
 *     er_runtime_init(&config);
 *     er_register_assets();                 // baked images/fonts (or load a pack)
 *     er_runtime_load_bytecode(qbc, len);   // your app — a pointer into flash/RAM
 *     for (;;) { er_runtime_pump(); er_commit(); my_present(); er_tick(dt); }
 *
 * The engine + bridge are single-instance (static state), so this runtime is a singleton too.
 */

#include "er_container.h" /* ErContainerStatus, er_crc32 (the container reader in runtime/) */
#include "erb_native.h"   /* ErbNative, the firmware's native functions */
#include "quickjs.h"

#include <stdbool.h>
#include <stddef.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Optional intrinsics beyond the lite profile (OR into ErRuntimeConfig.extra_intrinsics).
 *
 * The runtime creates its context with JS_NewContextRaw and installs only what the React runtime
 * needs: base objects, RegExp, JSON, Map/Set, Promise, plus `performance.now()` (React's scheduler
 * clock) and `Date.now()`, both on the engine clock (see er_runtime_set_wall_clock), with `new Date()` and
 * `new Date(ms)` read through getHours, getMinutes, getSeconds, getDay, getDate, getMonth and getFullYear. Full Date
 * objects, Proxy, typed arrays, WeakRef/FinalizationRegistry, BigInt and JS-level eval() are NOT available
 * unless requested here — each one linked back in costs flash, which is the point of the lite
 * profile. The same set runs everywhere (device, desktop, simulator, runtest), so an app that works
 * in dev works on hardware.
 */
enum
{
    ER_JS_INTRINSIC_DATE = 1u << 0,         /**< Full Date, on the platform clock (Date.now() and the getters that
                                                 read a part exist without it). */
    ER_JS_INTRINSIC_PROXY = 1u << 1,        /**< Proxy. */
    ER_JS_INTRINSIC_TYPED_ARRAYS = 1u << 2, /**< TypedArrays / ArrayBuffer / DataView. */
    ER_JS_INTRINSIC_WEAK_REF = 1u << 3,     /**< WeakRef / FinalizationRegistry. */
    ER_JS_INTRINSIC_BIGINT = 1u << 4,       /**< BigInt. */
    ER_JS_INTRINSIC_EVAL = 1u << 5,         /**< JS-level eval()/Function — requires a parser build
                                                 (unavailable when QuickJS is built with QJS_DISABLE_PARSER). */
};

/** @brief Configuration for er_runtime_init (and re-applied on er_runtime_reset). */
typedef struct
{
    int screen_width;                          /**< `screen.width` exposed to JS (framebuffer pixels); 0 takes
                                                    er_get_display_size(). */
    int screen_height;                         /**< `screen.height`. */
    float screen_scale;                        /**< `screen.scale` (DPI); <= 0 is treated as 1.0. */
    bool install_persist;                      /**< Expose `__erPersist` so usePersistentState survives a reload
                                                    (dev/simulator). Off on devices, where it falls back to useState. */
    void (*log)(const char* line);             /**< console.log/warn/error, engine warnings + error sink (one
                                                    line, no newline). NULL → stdout. On a device, point this at your UART logger. */
    const JSMallocFunctions* malloc_functions; /**< Custom JS-heap allocator, or NULL for the bridge default.
                                        On an MCU with external RAM, point the JS heap at PSRAM (JS_NewRuntime2).
                                        Must outlive the runtime.

                                        If you supply one, js_malloc_usable_size MUST return the real byte size
                                        of a block (e.g. heap_caps_get_allocated_size, tlsf_block_size,
                                        malloc_usable_size). QuickJS drives BOTH its garbage collector and
                                        `memory_limit` off that number: a stub returning 0 disables the GC
                                        entirely, and JS garbage then grows until the heap is exhausted — a
                                        silent failure that looks exactly like a leak in the app or engine.
                                        er_runtime_init probes for this at boot and warns through `log`; see also
                                        er_runtime_gc_accounting_ok(). Leaving this NULL is always safe: the
                                        bridge default accounts correctly on every platform, including bare-metal
                                        newlib and Emscripten (er_js_alloc.h). */
    size_t max_stack_size;                     /**< JS_SetMaxStackSize value (stack-overflow guard); 0 leaves the
                                                QuickJS default. Set below the host/task stack on an MCU.
                    
                                                QuickJS has no separate JS stack: the interpreter recurses
                                                on the C stack of whatever task calls into JS, so every JS
                                                call frame, local and argument lives on YOUR task's stack,
                                                in whatever memory you gave it — which is why the JS heap
                                                moving to external RAM does not drag the interpreter's
                                                working set with it. FreeRTOS task stacks (and an STM32's
                                                main stack in DTCM) are internal RAM by default, so this is
                                                already the fast case; keep it that way, and set this guard
                                                below the real stack size so deep React recursion raises a
                                                JS error instead of running off the end of it. */
    size_t memory_limit;                       /**< JS_SetMemoryLimit value: hard cap on the JS heap so a runaway
                                                app fails with a JS out-of-memory error (shown on the error
                                                screen) instead of exhausting the shared system heap. 0 = no cap.
                                                On an MCU, set to your JS arena size. Counted in the same bytes
                                                as the GC, so it depends on a working `malloc_functions`
                                                js_malloc_usable_size (see above). */
    size_t gc_threshold;                       /**< Floor for QuickJS's automatic GC trigger, in tracked heap
                                                bytes; 0 = leave QuickJS's schedule alone.
                      
                                                QuickJS collects when the tracked heap passes a threshold
                                                that starts at 256 KB and is RECOMPUTED to live x 1.5 after
                                                every collection — so on a host whose live set is small but
                                                whose heap is a multi-MB external-RAM arena, mark-sweep runs
                                                far more often than it needs to, walking the whole object
                                                graph over a slow bus each time. This raises the floor: the
                                                threshold is set here at init and pushed back up on each
                                                er_runtime_pump if the recompute dropped below it, so the
                                                collector runs at most once per `gc_threshold` bytes of
                                                allocation. Bigger = fewer, longer pauses and a higher peak
                                                heap. SIZE_MAX effectively disables the automatic GC — then
                                                you own collection via er_runtime_run_gc() and should call it
                                                somewhere the pause does not show (a screen change, an idle
                                                frame). Keep it well under `memory_limit`, or the app hits
                                                the cap before the automatic collector ever gets a chance
                                                to run; er_runtime_init (and er_runtime_set_gc_threshold)
                                                warn when it is not.
                      
                                                LIMIT: the floor is re-asserted per pump, so it holds across
                                                FRAMES — which is how a React app allocates — but not inside
                                                one synchronous JS call that allocates past it. After the
                                                first collection in such a call the trigger is back at
                                                live x 1.5 until the next pump. A compute-heavy call that
                                                churns megabytes without yielding will still collect often;
                                                split it across frames, or call er_runtime_run_gc() around
                                                it yourself. */
    uint32_t extra_intrinsics;                 /**< ER_JS_INTRINSIC_* flags for features beyond the lite profile;
                                                0 = the lite set only (what the React runtime needs). */
    /** Installs the host's own globals (device-API bindings) into every context the app runs in: the one
        er_runtime_init creates and each one er_runtime_reset replaces it with. Runs after the runtime's
        globals and before any app code. NULL = none. */
    void (*install_host_globals)(JSContext* ctx);
    const ErbNative* natives; /**< Native functions and events of the app's native modules: the table
                                   ErbConfig::natives takes, so both flows share it. NULL = none. */
    uint16_t native_count;
    void* native_context; /**< Passed to natives. */
    /** Checks a container's signature, before anything else in it is read; NULL loads any container. */
    ErContainerVerify verify;
    void* verify_context; /**< Passed to verify. */
} ErRuntimeConfig;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Creates the QuickJS runtime + context and installs the NativeUI bridge and host globals.
 *
 * Call once after the render backend is set. Does not load an app — call er_runtime_load_* next.
 *
 * @param[in] config  Runtime configuration (copied; re-applied on reset).
 *
 * @return true on success; false if the runtime/context could not be created.
 */
bool er_runtime_init(const ErRuntimeConfig* config);

/**
 * @brief Creates a context with the lite intrinsic profile (JS_NewContextRaw + base objects, RegExp,
 *        JSON, Map/Set, Promise, `performance.now`, `Date.now`) plus any requested extras.
 *
 * The building block er_runtime uses internally, exposed so standalone hosts/harnesses (e.g. the
 * runtest tool) run the SAME intrinsic surface as a device — a bundle that works there works on
 * hardware. Most callers want er_runtime_init instead.
 *
 * @param[in] rt               Runtime to create the context in.
 * @param[in] extra_intrinsics ER_JS_INTRINSIC_* flags beyond the lite set (0 = lite only).
 *
 * @return The new context, or NULL on failure.
 */
JSContext* er_js_new_context(JSRuntime* rt, uint32_t extra_intrinsics);

/**
 * @brief Returns the live QuickJS context.
 *
 * Valid after er_runtime_init; the pointer changes across er_runtime_reset. Install custom globals
 * (device-API bindings) through ErRuntimeConfig.install_host_globals, which runs on every new context.
 *
 * @return The current JSContext, or NULL before init / after shutdown.
 */
JSContext* er_runtime_context(void);

/**
 * @brief Tells the runtime the current wall-clock time, which `Date.now()` then counts on from.
 *
 * `Date.now()` is the engine clock plus an offset, so it advances with the frames you tick and needs no
 * platform clock. Until this is called it reads as uptime: right for measuring elapsed time, but 1970
 * as a date. Call it whenever you learn the real time (an RTC read at boot, an SNTP sync); a later call
 * re-anchors it, and it survives er_runtime_reset. `performance.now()` never moves with it, so it stays
 * the clock for durations.
 *
 * No effect with ER_JS_INTRINSIC_DATE, whose full Date reads the platform clock instead.
 *
 * @param[in] epoch_ms  Current time, in milliseconds since the Unix epoch.
 */
void er_runtime_set_wall_clock(int64_t epoch_ms);

/**
 * @brief Tells the runtime the time zone, which the Date getters (`new Date().getHours()` …) read in. UTC until
 *        it is called; it survives er_runtime_reset.
 *
 * No effect with ER_JS_INTRINSIC_DATE, whose full Date reads the platform's time zone instead.
 *
 * @param[in] offset_minutes  Local time minus UTC, in minutes: 60 for UTC+1, -420 for UTC-7. Set it again when
 *                            daylight saving starts or ends.
 */
void er_runtime_set_time_zone(int32_t offset_minutes);

/**
 * @brief Loads an ERCF config container: verifies its CRC + QuickJS version, registers its asset pack,
 *        then evaluates its bytecode (and pumps).
 *
 * The universal "load a config" path — desktop, embedded bin, or a flash/config region on a device.
 * The buffer is referenced (image pixels / font bitmaps point into it) and must outlive use. Call
 * er_runtime_reset first if replacing a running app.
 *
 * An asset pack that is malformed, uses a format this firmware doesn't know, or (loaded in place) has RGB565
 * pixels on an odd address fails the load with ER_CONTAINER_BAD_ASSETS, as do packs that together hold more
 * images or fonts than the registries do. Those checks, and the CRC, QuickJS and
 * missing-bytecode checks, run before anything is registered, so they leave the engine as it was. Running out
 * of memory for a pack also returns ER_CONTAINER_BAD_ASSETS, but packs before it stay registered, as they do
 * when the app throws.
 *
 * An app that loads but never calls AppRegistry.registerComponent still returns ER_CONTAINER_OK, and the error
 * screen says so (see er_runtime_check_app_registered).
 *
 * @p length may be an UPPER BOUND, not the exact byte count: the loader walks the container's
 * self-describing sections (bounds-checked against @p length) to find its true end, then verifies the CRC
 * over exactly that payload. So you can pass the full size of a memory-mapped flash/config partition
 * without knowing the stored container's length.
 *
 * @param[in] buffer  Container bytes (ERCF; caller-owned, must stay live — e.g. a partition mmap).
 * @param[in] length  Buffer length, or an upper bound (e.g. the config partition size).
 *
 * @return ER_CONTAINER_OK, or a specific failure the caller can log/show.
 */
ErContainerStatus er_runtime_load_container(const void* buffer, size_t length);

/**
 * @brief Like er_runtime_load_container, but optionally copies the asset pack so @p buffer need not stay live.
 *
 * Same as er_runtime_load_container when @p copy_assets is false (the bytes are referenced in place — use
 * that for a config mmap'd from flash or a kept file buffer; it costs no RAM for the asset pixels). Pass
 * true when @p buffer is VOLATILE — a hot-reload staging buffer you want to reuse for the next upload: the
 * asset pack is copied into a persistent (reused) block and the engine is pointed at the copy, so @p buffer
 * is free the moment this returns. The bytecode is always consumed in place during the call, so it never
 * needs to outlive it either way.
 *
 * @param[in] buffer       Container bytes (ERCF).
 * @param[in] length       Buffer length, or an upper bound.
 * @param[in] copy_assets  true → own the asset bytes (volatile source); false → reference in place.
 *
 * @return ER_CONTAINER_OK, or a specific failure the caller can log/show.
 */
ErContainerStatus er_runtime_load_container_ex(const void* buffer, size_t length, bool copy_assets);

/**
 * @brief Reports whether a container carries a vendor bytecode section (the framework half of the
 *        incremental-hot-reload split).
 *
 * A structural-only scan (er_container_scan: no CRC or QuickJS check) used to choose a reload strategy: a
 * container WITH a vendor section is a full boot/reload (reset first, then load); one WITHOUT is an app-only frame that
 * reloads incrementally against the resident vendor (load with no reset — see er_hotreload_apply). Safe on
 * malformed input (returns false); the real validation happens in er_runtime_load_container.
 *
 * @param[in] buffer  Container bytes (ERCF).
 * @param[in] length  Buffer length, or an upper bound.
 *
 * @return true if a vendor section is present, false otherwise (including not-a-container).
 */
bool er_runtime_container_has_vendor(const void* buffer, size_t length);

/** @brief Returns a short human-readable string for an ErContainerStatus (for logging). */
const char* er_runtime_container_status_name(ErContainerStatus status);

/**
 * @brief Loads a container received over hot reload, painting the on-screen error panel on failure (so a
 *        bad hot reload is visible, like a bad boot config).
 *
 * Picks the reload mode from the container: one carrying a vendor section is a full reload (resets the
 * runtime and drops every registered image and font first, once the container passes the checks
 * er_runtime_load_container makes before touching the engine, so one that fails them keeps the resident context); an
 * app-only frame reloads incrementally against the
 * resident vendor with no reset (see er_runtime_container_has_vendor). Shared by every board's shim so they stay thin.
 * MUST be called from the task that owns the runtime and frame loop. It loads with copy_assets=true, so @p erpkg does
 * NOT need to stay live afterward — the receiver may immediately reuse the staging buffer for the next upload (which is
 * what lets the old UI stay on screen during a reload, no teardown).
 *
 * A container may carry an assets reference (ER_SECTION_ASSETS_REFERENCE) in place of its asset pack, so a save that
 * leaves the assets as they were doesn't resend them. It loads when the last pack this runtime registered has the
 * reference's length and CRC, and otherwise fails with ER_CONTAINER_OTHER_ASSETS, with no panel and the app still
 * running, so the host can send the whole container instead. So does an app-only frame when no vendor section has run
 * in this context (ER_CONTAINER_NO_VENDOR), as on a board with no app yet.
 *
 * @param[in] erpkg         Container bytes received in a frame (the er_hotreload parser's staging buffer).
 * @param[in] erpkg_length  Payload length from er_hotreload_feed.
 *
 * @return ER_CONTAINER_OK, or the specific load failure (already shown on-screen + returned for logging).
 */
ErContainerStatus er_hotreload_apply(const void* erpkg, size_t erpkg_length);

/**
 * @brief Like er_hotreload_apply, for a container that stays where it is, such as one in a package slot: its assets
 *        are read in place, with no copy.
 *
 * @param[in]  erpkg         Container bytes; must stay live while the app runs.
 * @param[in]  erpkg_length  Its length, or an upper bound.
 * @param[out] replaced      Set when the container passed its checks and the running app was let go, so the runtime
 *                           reads from @p erpkg even if the load then failed; else the running app reads where it did.
 *                           May be NULL.
 *
 * @return As for er_hotreload_apply.
 */
ErContainerStatus er_hotreload_apply_in_place(const void* erpkg, size_t erpkg_length, bool* replaced);

/**
 * @brief Evaluates an app from a compiled QuickJS bytecode blob (JS_ReadObject), then pumps once.
 *
 * @param[in] buffer  Bytecode bytes (caller-owned; may point into flash).
 * @param[in] length  Byte length.
 *
 * @return true on clean evaluation; false if a JS exception propagated (see er_runtime_last_error).
 */
bool er_runtime_load_bytecode(const void* buffer, size_t length);

/**
 * @brief Compiles JS source to a QuickJS bytecode blob (the build-time `qjsc` step, without the native
 *        tool). Uses a throwaway runtime so it never touches the app runtime; the bytecode targets the
 *        same QuickJS version `er_runtime_load_bytecode` expects. COMPILE_ONLY — the bundle's references
 *        to NativeUI/screen/console are resolved only at load time, not here.
 *
 * Unavailable (always returns NULL) when QuickJS is built with QJS_DISABLE_PARSER — precompile on
 * the host instead.
 *
 * @param[in]  source      Source text (UTF-8; need not be NUL-terminated).
 * @param[in]  length      Byte length of @p source.
 * @param[out] out_length  Receives the bytecode byte length (0 on failure).
 *
 * @return malloc'd bytecode buffer the caller must release with er_runtime_free(), or NULL on a compile
 *         error (see er_runtime_last_error).
 */
uint8_t* er_runtime_compile_bytecode(const char* source, size_t length, size_t* out_length);

/**
 * @brief Like er_runtime_compile_bytecode, with control over debug info.
 *
 * @param[in]  source      Source text (UTF-8; need not be NUL-terminated).
 * @param[in]  length      Byte length of @p source.
 * @param[out] out_length  Receives the bytecode byte length (0 on failure).
 * @param[in]  strip       true → omit the embedded source text + debug tables (device/release: ~8x
 *                         smaller blob, but stack traces lose line numbers). false → keep them (dev
 *                         hot-reload, where the error screen's stack wants line numbers).
 *
 * @return malloc'd bytecode buffer (er_runtime_free), or NULL on a compile error.
 */
uint8_t* er_runtime_compile_bytecode_ex(const char* source, size_t length, size_t* out_length, bool strip);

/** @brief Frees a buffer returned by er_runtime_compile_bytecode (plain free; safe on NULL). */
void er_runtime_free(void* buffer);

/**
 * @brief Evaluates an app from JS source text, then pumps once.
 *
 * Unavailable (always returns false) when QuickJS is built with QJS_DISABLE_PARSER — load bytecode
 * or a container instead.
 *
 * @param[in] source  Source text.
 * @param[in] length  Byte length.
 * @param[in] name    Display name for stack traces (NULL → "<app>").
 *
 * @return true on clean evaluation; false if a JS exception propagated.
 */
bool er_runtime_load_source(const char* source, size_t length, const char* name);

/**
 * @brief Dispatches pending touch-moves, drains the QuickJS job queue (Promises/microtasks), and fires due timers.
 *
 * Call once per frame before committing so async/timer-driven state lands in the frame. The touch-move
 * flush leads: the engine coalesces a drag's moves to the newest one per frame (see
 * er_touch), and dispatching it here rather than at er_commit() lets whatever the
 * handler schedules settle inside this same pump.
 */
void er_runtime_pump(void);

/**
 * @brief Reports how long the firmware may wait before its next frame, for a main loop that sleeps between them.
 *
 * It is er_next_frame_ms() with the app's JavaScript added: its timers (`setTimeout`, `setInterval`) and any
 * queued job. Call it after the frame's er_runtime_pump(), er_commit() and er_tick(). The time is counted from
 * the last er_tick(), and the tick that follows the wait is given the whole time that passed.
 *
 * A touch, a native event or new package bytes can bring the next frame forward, so ask again after handing one
 * to the app.
 *
 * @return 0 when a frame is due now, ER_NEXT_FRAME_NEVER when nothing is waiting, otherwise the milliseconds
 *         until the next frame is due.
 */
uint32_t er_runtime_next_frame_ms(void);

/**
 * @brief Posts a native event: calls the handlers the app subscribes to it with (useNativeEvent), as one batch.
 *
 * Call it from the frame loop, as Flow B's erb_native_post() is called, with the same index. An event the app
 * doesn't subscribe to is dropped. A handler that throws is reported as any other.
 *
 * @param[in] native     The event's index in ErRuntimeConfig::natives.
 * @param[in] arguments  Its arguments as 32-bit cells, as its signature lists them; may be NULL when it has none.
 *                       A string is a cell from erb_native_text(), copied into a JS string. Either way, the strings
 *                       are let go of.
 *
 * @return false when the runtime can't take it now: no app is loaded, or a native function is posting from inside
 *         its call. Post it again next frame. Also false when @p native isn't an event.
 */
bool er_runtime_native_post(int native, const int32_t* arguments);

/**
 * @brief Gives the running app a new screen size without restarting it, as after a live rotation
 *        (er_set_display_rotation()) or a window resize.
 *
 * Sets `screen`, then tells the app: the root takes the new size, `Dimensions` fires `change`, and components
 * that read `useWindowDimensions()` render again. State is kept. A later er_runtime_reset() keeps the size too.
 * An error screen that is up takes the new size. The runtime sets no er_set_screen_bounds(), so a host that set
 * its own sets them again. Call it from the task that owns the runtime, between frames.
 *
 * @param[in] width   `screen.width`; 0 takes er_get_display_size().
 * @param[in] height  `screen.height`.
 *
 * @return false before er_runtime_init(), or when there is no size to take.
 */
bool er_runtime_set_screen_size(int width, int height);

/**
 * @brief Whether the running app lays out again on er_runtime_set_screen_size(): it listens to `Dimensions` or
 *        reads `useWindowDimensions()`.
 *
 * An app that only read `screen` as it started keeps the layout it picked then. A simulator that changes the
 * size asks this first, and starts such an app again at the new size.
 *
 * @return false for an app that doesn't follow, and before er_runtime_init().
 */
bool er_runtime_follows_screen_size(void);

/**
 * @brief Tears the runtime back to a clean slate for a reload: frees the JS context, resets the engine
 *        scene (er_reset), and brings up a fresh context with the bridge + globals reinstalled.
 *
 * Keeps the render backend and registered images/fonts. After this, re-install any custom globals and
 * call er_runtime_load_* to run the new app. Component state is not preserved (use usePersistentState
 * + install_persist for that).
 *
 * @return true on success.
 */
bool er_runtime_reset(void);

/**
 * @brief Drops every registered image and font, and the asset pack an assets reference matches. Call it before loading
 *        a whole app whose old assets are about to be overwritten, so none stay pointing at them.
 */
void er_runtime_forget_assets(void);

/**
 * @brief Reports whether the JS heap can account for bytes — i.e. whether the GC and
 *        ErRuntimeConfig.memory_limit actually work.
 *
 * false means the runtime's js_malloc_usable_size does not report real block sizes, so QuickJS never
 * crosses its GC threshold and never enforces the memory limit: the app will grow until the heap is
 * exhausted. Only possible with a host-supplied `malloc_functions` (the bridge default always accounts);
 * er_runtime_init already logs a warning in that case. Exposed so firmware can refuse to boot, fall back,
 * or surface it on screen instead of shipping a slow leak.
 *
 * @return true when byte accounting works (also before init, when nothing has been probed).
 */
bool er_runtime_gc_accounting_ok(void);

/**
 * @brief Returns the JS heap's current automatic-GC trigger point, in tracked bytes.
 *
 * The live value, not the configured floor: QuickJS recomputes it after every collection, so reading it
 * across frames shows the schedule the app is actually getting. Pair it with ErRuntimeConfig.gc_threshold
 * to see whether the floor is doing anything.
 *
 * @return Threshold in bytes, or 0 before init.
 */
size_t er_runtime_gc_threshold(void);

/**
 * @brief Changes the automatic-GC floor at runtime (see ErRuntimeConfig.gc_threshold).
 *
 * Applies immediately and becomes the floor re-applied by er_runtime_pump, so it survives the collector's
 * own recompute. Useful for phase-dependent tuning — a high floor while an animation runs, back down when
 * the screen is idle. Survives er_runtime_reset; a fresh er_runtime_init replaces it with the config value.
 *
 * @param[in] bytes  New floor in tracked heap bytes; 0 hands the schedule back to QuickJS (its own
 *                   starting threshold, so coming back from a disabled collector actually resumes).
 */
void er_runtime_set_gc_threshold(size_t bytes);

/**
 * @brief Runs a full garbage collection now.
 *
 * The other half of raising `gc_threshold`: it moves the mark-sweep pause off the allocation path so the
 * host can spend it somewhere invisible — after a screen transition, on an idle frame, before starting an
 * animation. Cost scales with the live object graph, and on a JS heap in external RAM that walk is the
 * expensive part. No-op before init.
 */
void er_runtime_run_gc(void);

/**
 * @brief Returns the last uncaught JS error (message + stack), or "" if none.
 *
 * @return A read-only string owned by the runtime.
 */
const char* er_runtime_last_error(void);

/**
 * @brief Puts the engine's error screen up with a `title` / `body` / optional `hint`.
 *
 * The caller's next commit paints it. It needs no JS context, so it works when the context is broken.
 * Used for both JS errors and config-load failures; a successful load or er_runtime_reset() takes it down.
 *
 * @param[in] title  Heading (NULL → "Error").
 * @param[in] body   Detail text (NULL → empty).
 * @param[in] hint   Optional smaller hint line below the body (NULL/empty → omitted).
 */
void er_runtime_show_message(const char* title, const char* body, const char* hint);

/**
 * @brief Puts the error screen up for the last JS error: its message, then its stack.
 *
 * A JS exception nothing caught (a handler, timer, promise job, animation callback or render that threw)
 * shows it by itself. Call it after a failed load or reload.
 */
void er_runtime_show_error(void);

/**
 * @brief Checks that the app just loaded registered a root component with AppRegistry.registerComponent.
 *
 * When it didn't, nothing would mount and the panel would stay black, so this logs a line and puts the error
 * screen up, both naming AppRegistry.registerComponent. Container loads check by themselves. A host that loads
 * an app's source or bytecode calls it after a load into a fresh context succeeds.
 *
 * @return true when the app registered one.
 */
bool er_runtime_check_app_registered(void);

/**
 * @brief Clears the persisted-state store backing usePersistentState (no-op if persistence is off).
 */
void er_runtime_clear_persist(void);

/**
 * @brief Frees the QuickJS context and runtime. The engine/backend are left untouched.
 */
void er_runtime_shutdown(void);

#endif
