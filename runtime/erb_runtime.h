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

#ifndef ERB_RUNTIME_H
#define ERB_RUNTIME_H

/*
 * erb_runtime — loads, verifies and runs a Flow B package (website/docs/internals/flow-b-packages.md).
 *
 * erb_load() checks the whole package before it builds anything, then lays out the firmware's arena, runs
 * the boot function and builds the root template. After that the runtime runs the app's functions from
 * the engine's callbacks and from erb_tick(). Nothing here allocates: mutable app state lives in the arena
 * the firmware reserves, and the runtime keeps a few fixed statics of its own.
 *
 * Single-threaded: call everything from the thread that drives the engine.
 */

#include "er_assets.h"
#include "er_error_screen.h"
#include "er_scene.h"
#include "erb_native.h"

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Configuration
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Instructions one run of an entry point may execute, unless ErbConfig::budget says otherwise. */
#ifndef ERB_EVENT_BUDGET
#define ERB_EVENT_BUDGET 100000u
#endif

/** @brief Most functions a package may have. Sizes the verifier's per-function scratch (8 bytes each). */
#ifndef ERB_MAX_FUNCTIONS
#define ERB_MAX_FUNCTIONS 256u
#endif

/** @brief Most words one function may have. Sizes the verifier's instruction map (1 bit each). */
#ifndef ERB_MAX_FUNCTION_WORDS
#define ERB_MAX_FUNCTION_WORDS 16384u
#endif

/** @brief Most loops one function may have. */
#ifndef ERB_MAX_LOOPS
#define ERB_MAX_LOOPS 32u
#endif

/** @brief Most native imports a package may have. */
#ifndef ERB_MAX_IMPORTS
#define ERB_MAX_IMPORTS 32u
#endif

/** @brief Most native events a package may subscribe to: one handler function each. */
#ifndef ERB_MAX_NATIVE_EVENTS
#define ERB_MAX_NATIVE_EVENTS 32u
#endif

/**
 * @brief Most images a package's asset pack may have: as many as the engine's image registry holds. Sizes the
 *        verifier's image name index (4 bytes each). It follows ERUI_MAX_IMAGE_REGISTRY; set that, not this.
 */
#define ERB_MAX_IMAGES ERUI_MAX_IMAGE_REGISTRY

/** @brief Most keys a package's keyboard layouts may have, in all their layers. Sizes the runtime's copy of the layout
 *         when the engine has its on-screen keyboard (24 bytes a key on a 32-bit MCU). */
#ifndef ERB_MAX_KEYBOARD_KEYS
#define ERB_MAX_KEYBOARD_KEYS 128u
#endif

/** @brief Most rows and layers a package's keyboard layouts may have, in all, and most named layouts. */
#define ERB_MAX_KEYBOARD_ROWS 32u
#define ERB_MAX_KEYBOARD_LAYERS 8u
#define ERB_MAX_KEYBOARD_LAYOUTS 4u

/** @brief Deepest a template's tree may nest. */
#ifndef ERB_MAX_TEMPLATE_DEPTH
#define ERB_MAX_TEMPLATE_DEPTH 32u
#endif

/** @brief Places a limit is reported from before the runtime stops remembering which it reported. */
#ifndef ERB_REPORT_PLACES
#define ERB_REPORT_PLACES 32u
#endif

/** @brief Update passes one event may take before it is an update loop. */
#define ERB_MAX_UPDATE_PASSES 50u

/*----------------------------------------------------------------------------------------------------------------------
 - Types
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Why a load failed or an app stopped. erb_status_name() gives each one's reason. */
typedef enum
{
    ERB_OK = 0,
    /* Load */
    ERB_ERROR_NO_PACKAGE,   /**< No package installed. */
    ERB_ERROR_CORRUPT,      /**< Not a package, or corrupt. */
    ERB_ERROR_NOT_FLOW_B,   /**< Not a Flow B package. */
    ERB_ERROR_NEWER_FORMAT, /**< Built for a newer runtime. */
    ERB_ERROR_ENGINE_ABI,   /**< Built for an engine ABI this firmware doesn't run. */
    ERB_ERROR_NO_PANEL,     /**< No layout for the screen size. */
    ERB_ERROR_TOO_BIG,      /**< Needs more than the firmware reserves. */
    ERB_ERROR_TABLE,        /**< Malformed table. */
    ERB_ERROR_STRING,       /**< Malformed string. */
    ERB_ERROR_ARENA,        /**< Bad arena layout. */
    ERB_ERROR_STATE,        /**< Bad state layout. */
    ERB_ERROR_PROP,         /**< Bad prop. */
    ERB_ERROR_TEMPLATE,     /**< Bad template. */
    ERB_ERROR_BINDING,      /**< Bad binding. */
    ERB_ERROR_ANIMATION,    /**< Bad animation. */
    ERB_ERROR_TAPE,         /**< Bad vector tape. */
    ERB_ERROR_FUNCTION,     /**< Bad function. */
    ERB_ERROR_BYTECODE,     /**< Bad bytecode. */
    ERB_ERROR_CONTROL_FLOW, /**< Bad control flow. */
    ERB_ERROR_RECURSION,    /**< Recursive call. */
    ERB_ERROR_STACK,        /**< Stack too deep. */
    ERB_ERROR_IMPORT,       /**< Missing native module: a function or event the firmware doesn't offer. */
    ERB_ERROR_INPUT,        /**< Bad input. */
    ERB_ERROR_DEBUG,        /**< Debug table does not match. */
    ERB_ERROR_ASSETS,       /**< Asset pack failed to load. */
    ERB_ERROR_SLOT,         /**< Flash wouldn't take a hot reload's package. */
    /* Run */
    ERB_ERROR_BUDGET,       /**< Instruction budget exceeded. */
    ERB_ERROR_UPDATE_LOOP,  /**< More than ERB_MAX_UPDATE_PASSES update passes. */
    ERB_ERROR_QUEUE_FULL,   /**< The event queue filled. */
    ERB_ERROR_LIST_INDEX,   /**< A list read past its end. */
    ERB_ERROR_TRAP,         /**< The app stopped itself (a TRAP). */
    ERB_ERROR_NATIVE,       /**< A native import reported failure. */
    ERB_ERROR_STALE_NODE,   /**< A node handle outlived its node (debug packages only). */
    ERB_ERROR_OUT_OF_NODES, /**< The engine couldn't give a node. */
    /* Load, added after the debugger's tools took the numbers above */
    ERB_ERROR_OTHER_ASSETS, /**< Sent without its asset pack, and the firmware doesn't keep that pack. */
    /* Run, added later too */
    ERB_ERROR_NO_FUNCTION, /**< A call through a function reference that names no function. */
    /* Load */
    ERB_ERROR_SIGNATURE, /**< The firmware's verify hook refused the package. */
    ERB_STATUS_COUNT_,
} ErbStatus;

/** @brief ErbError::resource for ERB_ERROR_TOO_BIG, besides the ERB_RESOURCE_ resource ids. */
#define ERB_RESOURCE_ARENA 0u
#define ERB_RESOURCE_NODES 0x100u
#define ERB_RESOURCE_SLOT 0x101u
#define ERB_RESOURCE_IMPORTS 0x102u
#define ERB_RESOURCE_NATIVE_EVENTS 0x103u

/** @brief A failure, with what is known about it. */
typedef struct
{
    ErbStatus status;
    const char* detail; /**< Which check failed, for a developer; static text. */
    uint32_t needed;    /**< TOO_BIG: amount needed. ENGINE_ABI: the package's level. NO_PANEL: width. */
    uint32_t available; /**< TOO_BIG: amount reserved. NO_PANEL: height. */
    uint16_t resource;  /**< TOO_BIG: an ERB_RESOURCE_ value or an ERB_RESOURCE_ id. */
    uint16_t function;  /**< The function running, or 0xFFFF. */
    uint32_t offset;    /**< Its word offset when it failed. */
    const char* name;   /**< IMPORT and NATIVE: the module. TRAP: its message. Else NULL. */
    const char* file;   /**< From the debug table: the source file, or NULL. */
    uint32_t line;      /**< From the debug table: the line, or 0. */
    uint32_t build_id;  /**< The package's build id, when its header was read. */
} ErbError;

/** @brief What the firmware gives the runtime. */
typedef struct
{
    void* arena;           /**< 4-byte aligned, for the app's mutable state. */
    uint32_t arena_bytes;  /**< Its size. */
    uint16_t screen_width; /**< The app's size, which picks the package's layout; 0 takes er_get_display_size(). */
    uint16_t screen_height;
    uint16_t node_count;      /**< Nodes the app may use; 0 means ERUI_MAX_NODES. */
    const ErbNative* natives; /**< Native functions and events packages may use. */
    uint16_t native_count;
    ErAssetsStorage*
        fonts;       /**< Room for the asset pack's fonts, one per family and size; NULL if packages have none. */
    uint32_t budget; /**< Instructions per run; 0 means ERB_EVENT_BUDGET. */
    /** Reports, console.* lines, engine warnings and the fault that stops the app, one each; may be NULL. */
    void (*log)(const char* line, void* context);
    void (*on_fault)(const ErbError* error, void* context); /**< NULL: erb_show_error(). */
    void* context;                                          /**< Passed to natives, log and on_fault. */
    /** The asset pack a package that left its own out uses, 4-byte aligned and kept while such an app runs; NULL if
        the firmware has none. erb_package_assets() finds the one in a package. */
    const void* assets;
    uint32_t assets_bytes; /**< Its length. */
    /** Checks a package's signature, before anything else in it is read; NULL loads any package. Takes context. */
    ErContainerVerify verify;
} ErbConfig;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Verifies a package and, when it passes, replaces the running app with it.
 *
 * Nothing is built until every check passes, so a package that fails verification leaves a running app
 * exactly as it was. A failure after that (a fault in the boot function) leaves no app running.
 *
 * @param[in]  package        The container, 4-byte aligned, kept live while the app runs.
 * @param[in]  package_bytes  Its length, or an upper bound (a flash partition's size).
 * @param[in]  config         The firmware's side; copied.
 * @param[out] error          Receives the reason on failure; may be NULL.
 *
 * @return true when the app is running.
 */
bool erb_load(const void* package, size_t package_bytes, const ErbConfig* config, ErbError* error);

/** @brief Tears the running app down: timers, animations, nodes, registered assets and the arena. */
void erb_unload(void);

/**
 * @brief Finds a package's asset pack, for ErbConfig::assets: the pack a package sent without one may use.
 *
 * @param[in]  package        The container, 4-byte aligned.
 * @param[in]  package_bytes  Its length, or an upper bound.
 * @param[in]  config         The firmware's config, for its verify hook, which must take the package. NULL for no hook.
 * @param[out] assets         Receives the pack, in place in the package.
 * @param[out] assets_bytes   Receives its length.
 *
 * @return true when @p package is a whole Flow B package with an asset pack.
 */
bool erb_package_assets(
    const void* package, size_t package_bytes, const ErbConfig* config, const void** assets, uint32_t* assets_bytes);

/** @brief Advances the app's timers. Call each frame, before er_commit(). */
void erb_tick(uint32_t elapsed_ms);

/**
 * @brief Reports how long the firmware may wait before its next frame, for a main loop that sleeps between them.
 *
 * It is er_next_frame_ms() with the app's own waits added: its timers (`setTimeout`, `setInterval`) and the
 * delays of its animations. Call it after the frame's er_commit(), er_tick() and erb_tick(). The time is counted
 * from the last erb_tick(), and the tick that follows the wait is given the whole time that passed.
 *
 * A touch, a native event or new package bytes can bring the next frame forward, so ask again after handing one
 * to the app.
 *
 * @return 0 when a frame is due now, ER_NEXT_FRAME_NEVER when nothing is waiting, otherwise the milliseconds
 *         until the next frame is due.
 */
uint32_t erb_next_frame_ms(void);

/**
 * @brief Gives the running app a new screen size with its state kept, after a live rotation
 *        (er_set_display_rotation()) or a window resize.
 *
 * It works for a size that picks the layout already running. `screen` and `useWindowDimensions()` read the new
 * size, the root and er_set_screen_bounds() take it, and what the app worked out from the size is worked out and
 * set again. State, lists, timers and animations are left as they are, and mount effects don't run again.
 *
 * Call it from the frame-loop task, between frames. A hot reload loads at the size in its own ErbConfig, so leave
 * that at 0 on a board that turns.
 *
 * @param[in] width   The app's new width; 0 takes er_get_display_size().
 * @param[in] height  The app's new height.
 *
 * @return false, with the app left as it was, when the size picks another layout: load the package again for the
 *         new size. Also false when no app runs (an error screen
 *         that is up takes the size), when there is no size to take, and from inside a native call.
 */
bool erb_set_screen_size(int width, int height);

/** @brief True while an app is loaded and has not stopped with a fault. */
bool erb_running(void);

/** @brief The last load failure or fault; status ERB_OK when there is none. */
const ErbError* erb_last_error(void);

/**
 * @brief Looks a host input (useHostValue) up by name.
 *
 * @return Its index for the erb_input_set functions, or -1.
 */
int erb_input_find(const char* name);

/** @brief Sets a host input and runs the update. false when the index or type is wrong or no app runs. */
bool erb_input_set_int(int input, int32_t value);
bool erb_input_set_bool(int input, bool value);
bool erb_input_set_float(int input, float value);
bool erb_input_set_string(int input, const char* value);

/**
 * @brief Posts a native event: runs the handlers the app subscribes to it with, then the update.
 *
 * Call it from the frame-loop task, as erb_input_set_int() is called. An event the app doesn't subscribe to is
 * dropped. A handler that faults stops the app as any other would.
 *
 * @param[in] native     The event's index in ErbConfig::natives.
 * @param[in] arguments  Its arguments as 32-bit cells, as its signature lists them; may be NULL when it has none.
 *                       A string is a cell from erb_native_text(), whose text the handlers read in place, so it
 *                       must stay as it is until this returns. Either way, the strings are let go of.
 *
 * @return false when the runtime can't take it now: no app runs, or the app is running code (a native function is
 *         posting from inside a call). Post it again next frame. Also false when @p native isn't an event.
 */
bool erb_native_post(int native, const int32_t* arguments);

/** @brief Sets the wall clock DATENOW reads, in ms since the epoch, and runs the update. */
void erb_set_wall_clock(int64_t epoch_ms);

/**
 * @brief Sets the time zone the Date getters (`getHours()` …) read in, and runs the update. UTC until it is called.
 *
 * Call it from the frame loop, as erb_set_wall_clock() is called, not from inside a native function.
 *
 * @param[in] offset_minutes  Local time minus UTC, in minutes: 60 for UTC+1, -420 for UTC-7. Set it again when
 *                            daylight saving starts or ends.
 */
void erb_set_time_zone(int32_t offset_minutes);

/**
 * @brief Seeds `Math.random()`. Without it every boot gives the same numbers, so seed from a hardware random
 *        source, an ADC's noise or the time, at boot.
 *
 * @param[in] seed  Any value.
 */
void erb_seed_random(uint32_t seed);

/** @brief Replaces the scene with the error screen for @p error. Draws with no app state and no allocation. */
void erb_show_error(const ErbError* error);

/** @brief erb_show_error(), and what to do about it. @p hint may be NULL. */
void erb_show_error_hint(const ErbError* error, const char* hint);

/**
 * @brief Adds where the app was to a native fault's record, when the fault came while the app's code ran: its
 *        function, offset and build_id, and its source line from a debug package. Else it does nothing.
 *
 * Call it from the fault handler, after the record is started: it is ERCortexMFaultConfig::recorded as it stands.
 * It allocates nothing and only reads.
 *
 * @param[in,out] record  The record.
 */
void erb_fault_record_app(ERFaultRecord* record);

/** @brief The short reason for a status. */
const char* erb_status_name(ErbStatus status);

/**
 * @brief Writes a one-line description of @p error: the reason, the amounts and where it happened.
 *
 * @return The length written (excluding the NUL), truncated to fit.
 */
size_t erb_error_message(const ErbError* error, char* buffer, size_t capacity);

#endif
