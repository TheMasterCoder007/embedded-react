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

/*
 * Where the Flow B runtime keeps the running app, for a debugger reading the board's memory. Nothing reads it on the
 * board: the GDB script finds it by its symbol, so it doesn't depend on the runtime's private names or structs.
 */

#ifndef ERB_DEBUG_H
#define ERB_DEBUG_H

#include "er_debug.h"
#include "erb_runtime.h"

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C"
{
#endif

/** @brief ErbDebug::magic: "ERBD". */
#define ERB_DEBUG_MAGIC 0x44425245u

/** @brief Raised when a field of ErbDebug or ErbDebugControl changes, or an event is added. */
#define ERB_DEBUG_VERSION 5u

/**
 * @brief Set to 1 to build the VM's breakpoint hook, for breakpoints, stepping and a stop at a fault from GDB. Off,
 *        the VM has no code for it. A debug build's option: on, the VM tests one flag on every instruction.
 */
#ifndef ERB_DEBUG_HOOK
#define ERB_DEBUG_HOOK 0
#endif

/**
 * @brief Set to 1 on a host that serves a debugger itself, such as the simulator: erb_debug_break() calls
 *        erb_debug_host_break(), which the host defines and returns from when the app is to run on.
 */
#ifndef ERB_DEBUG_HOST
#define ERB_DEBUG_HOST 0
#endif

/** @brief Places the hook can stop at, for breakpoints: 8 bytes each. */
#ifndef ERB_DEBUG_STOPS
#define ERB_DEBUG_STOPS 16u
#endif

/**
 * @brief Bytes of console lines and reports the runtime keeps for a debugger to read while the board runs. 0 keeps
 *        none. A build with the hook keeps 1 KiB unless it says otherwise.
 */
#ifndef ERB_DEBUG_LOG_BYTES
#define ERB_DEBUG_LOG_BYTES (ERB_DEBUG_HOOK ? 1024u : 0u)
#endif

/** @brief Bytes of a line's header in ErbDebugLog::data. */
#define ERB_DEBUG_LOG_HEADER 8u

/** @brief ErbDebugLog line flag: a report of the runtime's, not a line the app logged. */
#define ERB_DEBUG_LOG_REPORT 0x8000u

    /**
     * @brief The lines the app logged, oldest first, in a ring the runtime writes and a debugger reads without
     *        halting the board. A line is a header and its text, and wraps at the end of data. The header is the
     *        function that logged it (uint16_t, ERB_NONE for none), the text's length in bytes with
     *        ERB_DEBUG_LOG_REPORT (uint16_t) and the instruction (uint32_t, a word offset).
     *
     * The counts only grow, and a byte counted n is at data[n % capacity]. The runtime moves first past the lines
     * it is about to overwrite before it writes, and written after: a reader takes written, reads from first or
     * where it left off, and drops what it read if first has passed its start.
     */
    typedef struct
    {
        volatile uint32_t written; /**< Bytes written since boot. */
        volatile uint32_t first;   /**< Where the oldest whole line starts. */
        uint32_t capacity;
        uint8_t* data;
    } ErbDebugLog;

/**
 * @brief Entries of what each event did the runtime keeps for a debugger, 32 bytes each. 0 keeps none. A build with
 *        the hook keeps 64 unless it says otherwise.
 */
#ifndef ERB_DEBUG_TRACE_ENTRIES
#define ERB_DEBUG_TRACE_ENTRIES (ERB_DEBUG_HOOK ? 64u : 0u)
#endif

    /** @brief What a trace entry says, in ErbDebugTraceEntry::kind. */
    typedef enum
    {
        ERB_DEBUG_TRACE_EVENT = 1,  /**< An event starts: subject is an ErbDebugTraceCause, function its handler. */
        ERB_DEBUG_TRACE_PASS,       /**< An update pass starts: subject is its number in the event, from 1. */
        ERB_DEBUG_TRACE_EFFECT,     /**< An effect runs: function is the effect. */
        ERB_DEBUG_TRACE_STATE,      /**< A state changed: subject is its slot, before and after its values. */
        ERB_DEBUG_TRACE_NODE,       /**< A node changed: subject is its tag, row an ErbDebugTraceChange. */
        ERB_DEBUG_TRACE_FAULT,      /**< The app faulted: subject is the ErbStatus. */
        ERB_DEBUG_TRACE_SUBSCRIBER, /**< Another handler of the same native event runs: function is the handler. */
    } ErbDebugTraceKind;

    /** @brief Why an event ran, in an ERB_DEBUG_TRACE_EVENT entry's subject. */
    typedef enum
    {
        ERB_DEBUG_TRACE_HANDLER = 0, /**< A handler, a timer or a callback ran. */
        ERB_DEBUG_TRACE_UPDATE,      /**< The update alone: the clock, the screen or a debugger changed something. */
        ERB_DEBUG_TRACE_INPUT,       /**< The firmware set an input: the state entry follows. */
        ERB_DEBUG_TRACE_LOAD,        /**< The package loaded. */
    } ErbDebugTraceCause;

    /** @brief How a node changed, in an ERB_DEBUG_TRACE_NODE entry's row. */
    typedef enum
    {
        ERB_DEBUG_TRACE_PROPS = 0, /**< Its props changed. */
        ERB_DEBUG_TRACE_BUILT,     /**< It was built, with what is under it. */
        ERB_DEBUG_TRACE_REMOVED,   /**< It was removed, with what is under it. */
        ERB_DEBUG_TRACE_DRAWN,     /**< Its drawing changed. */
    } ErbDebugTraceChange;

/** @brief A state entry's detail: before and after are a list's row counts. */
#define ERB_DEBUG_TRACE_COUNT 0x01u
/** @brief A state entry's detail: the string before was longer than its 8 bytes. */
#define ERB_DEBUG_TRACE_CUT_BEFORE 0x02u
/** @brief A state entry's detail: the string after was longer than its 8 bytes. */
#define ERB_DEBUG_TRACE_CUT_AFTER 0x04u

    /** @brief One thing an event did. */
    typedef struct
    {
        uint8_t kind;      /**< An ErbDebugTraceKind. */
        uint8_t detail;    /**< A state's ERB_DEBUG_TRACE_COUNT and _CUT_ flags; a node's ERNodeType. */
        uint16_t function; /**< The function, or ERB_NONE for the runtime or the firmware. */
        uint32_t offset;   /**< The instruction that did it, a word offset. */
        uint16_t subject;  /**< Says what the kind is about. */
        uint16_t row;      /**< A state's row, ERB_NONE for the whole state; a node's change; an event's instance. */
        uint32_t extra;    /**< A row's field; a node's serial. */
        uint8_t before[8]; /**< A state's value, a list's row count or a string's first bytes, before and after. */
        uint8_t after[8];
    } ErbDebugTraceEntry;

    /**
     * @brief What the events did since the package loaded, oldest first, in a ring the runtime writes and a debugger
     *        reads. Entry n is at entries[n % capacity]. The runtime counts an entry in writing, writes it, then counts
     *        it in written. A reader takes written, reads the entries, then takes writing: those from
     *        writing - capacity on are whole.
     */
    typedef struct
    {
        volatile uint32_t written; /**< Entries written since the package loaded. */
        volatile uint32_t writing; /**< Entries started: one more than written while one is being written. */
        uint32_t capacity;         /**< Entries the ring holds. */
        uint32_t build_id;         /**< The package the entries are of: it stays after a fault. */
        uint16_t panel;            /**< Its layout. */
        uint16_t entry_bytes;      /**< sizeof(ErbDebugTraceEntry). */
        ErbDebugTraceEntry* entries;
    } ErbDebugTrace;

    /** @brief When a step ends, in ErbDebugControl::step. */
    typedef enum
    {
        ERB_DEBUG_STEP_NONE = 0,
        ERB_DEBUG_STEP_INTO, /**< Outside the range, or in another function. */
        ERB_DEBUG_STEP_OVER, /**< Outside the range in step_base's frame, or back in its caller. */
        ERB_DEBUG_STEP_OUT,  /**< Back in the caller of step_base's frame. */
        ERB_DEBUG_STEP_ANY,  /**< At the next instruction the app runs. */
    } ErbDebugStep;

    /** @brief Why the runtime called erb_debug_break(), in ErbDebugControl::event. */
    typedef enum
    {
        ERB_DEBUG_AT_STOP = 0, /**< At a stop, or where a step ends. */
        ERB_DEBUG_AT_RETURN,   /**< A step reached the return to the runtime. */
        ERB_DEBUG_AT_LOAD,     /**< A package loaded and none of its code has run: a debugger writes its stops. */
        ERB_DEBUG_AT_FAULT,    /**< The app faulted and nothing has handled it yet: ErbDebug::error says why. */
        ERB_DEBUG_AT_REFUSED,  /**< A load was refused: ErbDebug::error says why. */
    } ErbDebugEvent;

    /** @brief A place to stop: a function and an instruction in it. */
    typedef struct
    {
        uint16_t function;
        uint16_t reserved;
        uint32_t offset; /**< A word offset. */
    } ErbDebugStop;

    /**
     * @brief Where the hook stops. A debugger writes it while the board is halted; the VM tests armed before each
     *        instruction, and calls erb_debug_break() at a stop or at the end of a step. The runtime also calls it
     *        after each load, when the app faults and when a load is refused.
     */
    typedef struct
    {
        uint8_t armed; /**< Set while there are stops or a step. */
        uint8_t step;  /**< An ErbDebugStep. */
        uint8_t event; /**< An ErbDebugEvent, set by the runtime before it calls erb_debug_break(). */
        uint8_t reserved;
        uint16_t step_function;
        uint16_t stop_count;
        uint32_t step_from; /**< The step's instructions in step_function: [from, to). */
        uint32_t step_to;
        uint32_t step_base; /**< The frame the step started in, in cells. */
        ErbDebugStop stops[ERB_DEBUG_STOPS];
    } ErbDebugControl;

    /** @brief Offsets in ErbError. */
    typedef struct
    {
        uint16_t status_at; /**< An ErbStatus, status_bytes long. */
        uint16_t status_bytes;
        uint16_t detail_at; /**< const char*. */
        uint16_t needed_at; /**< uint32_t. */
        uint16_t available_at;
        uint16_t resource_at; /**< uint16_t. */
        uint16_t function_at; /**< uint16_t. */
        uint16_t offset_at;   /**< uint32_t. */
        uint16_t name_at;     /**< const char*. */
        uint16_t build_id_at; /**< uint32_t. */
    } ErbDebugErrorFields;

    /** @brief The descriptor. */
    typedef struct
    {
        uint32_t magic;
        uint16_t version;
        uint16_t frame_cells;       /**< Cells of a VM call frame before its registers. */
        const ERDebug* engine;      /**< The engine's pools and nodes. */
        const char* const* reasons; /**< Each ErbStatus's reason, as erb_status_name() gives it. */
        uint16_t reason_count;
        uint16_t reserved;
        const ErbError* error; /**< The last fault or refused load. */
        ErbDebugErrorFields error_fields;
        const bool* loaded;              /**< A package is running. */
        const bool* faulted;             /**< It stopped on a fault. */
        const bool* in_vm;               /**< The VM is running one of its functions. */
        const uint32_t* build_id;        /**< The running package's build_id. */
        const uint16_t* panel;           /**< Its layout, by index. */
        uint8_t* const* arena;           /**< The arena's address. */
        const uint32_t* stack_offset;    /**< The register stack's offset in the arena, in bytes. */
        const uint16_t* function;        /**< The function the VM is running. */
        const uint32_t* program_counter; /**< Its instruction, as a word offset. */
        const uint32_t* frame_base;      /**< Its frame on the register stack, in cells. */
        volatile bool* update;           /**< Set by a debugger after it writes state: erb_tick() runs the update. */
        volatile bool* halted; /**< Set by a debugger when the board halts: the next erb_tick() counts no time. */
        volatile ErbDebugControl* control; /**< The hook's, or NULL when the firmware is built without it. */
        uint16_t stop_capacity;            /**< ERB_DEBUG_STOPS, or 0 without the hook. */
        uint16_t reserved_log;
        const ErbDebugLog* log;     /**< The logged lines, or NULL when ERB_DEBUG_LOG_BYTES is 0. */
        const ErbDebugTrace* trace; /**< What the events did, or NULL when ERB_DEBUG_TRACE_ENTRIES is 0. */
    } ErbDebug;

    extern const ErbDebug erb_debug;

#if ERB_DEBUG_HOOK
    extern volatile ErbDebugControl erb_debug_control;

    /** @brief Does nothing: a debugger's breakpoint on it is where the hook stops the app. */
    void erb_debug_break(void);

#if ERB_DEBUG_HOST
    /** @brief The host's own stop, called from erb_debug_break(). */
    void erb_debug_host_break(void);
#endif
#endif

#ifdef __cplusplus
}
#endif

#endif /* ERB_DEBUG_H */
