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
 * erb_runtime — loading and running a verified Flow B program: the arena, templates, events and update
 * passes, timers, the animation runner, host inputs, teardown and the error screen.
 *
 * The VM is never re-entered. An engine callback that arrives while it runs (a focus event, an animation
 * stopped by the handler) is queued in the arena and run when the current event is done.
 *
 * A fault inside an engine callback is only recorded; the next erb_tick() tears the app down and shows the
 * error screen, so the engine is never reset from inside its own dispatch.
 */

#include "er_error_screen.h"
#include "er_host.h"
#include "erb_debug.h"
#include "erb_internal.h"
#include "erb_props.h"

#include <stddef.h>
#include <stdio.h>
#include <string.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Constants
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Longest report line, with its NUL. */
#define REPORT_LINE_SIZE 160u

/** @brief Timer generations cycle 1 to this, so a timer id (generation * timers + slot) stays positive. */
#define TIMER_GENERATIONS 0x7FFFu

/** @brief s_tree_parent of a tree's root. */
#define TREE_NO_PARENT UINT8_MAX

/** @brief The error screen's titles. */
#define ERROR_TITLE_LOAD "App didn't load"
#define ERROR_TITLE_RUN "App stopped"

/** @brief Longest reason, amounts or location line, with its NUL. */
#define ERROR_LINE_SIZE 128u

/** @brief Longest amount written with its separators and unit, with its NUL. */
#define AMOUNT_SIZE 24u

/** @brief An amount's digits are grouped in threes. */
#define AMOUNT_GROUP_DIGITS 3u

/* The parts of a float's bits, and the bits in the magnitude of an int16. */
#define FLOAT_SIGN_SHIFT 31u
#define FLOAT_FRACTION_BITS 23
#define FLOAT_FRACTION_MASK 0x7FFFFFu
#define FLOAT_EXPONENT_MASK 0xFFu
#define FLOAT_EXPONENT_BIAS 127
#define INT16_MAGNITUDE_BITS 15

/*----------------------------------------------------------------------------------------------------------------------
 - State
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Running-animation entry states. */
enum
{
    ANIM_FREE = 0,
    ANIM_RUNNING = 1, /**< A leaf the engine is animating, or a group whose children run. */
    ANIM_DELAY = 2,   /**< A delay leaf counting down `value` ms. */
    ANIM_WAIT = 3,    /**< A staggered child waiting `value` ms to start. */
    ANIM_DONE = 4,
    ANIM_STOPPED = 5,   /**< Its tree is being stopped; engine callbacks for it are ignored. */
    ANIM_DELAY_DUE = 6, /**< A delay leaf whose time ran out this tick. */
    ANIM_WAIT_DUE = 7,  /**< A staggered child whose wait ran out this tick. */
};

ErbRuntime g_erb;
ERProps g_erb_props;

static ErbProgram s_candidate;
static ERVectorPaint s_paints[ERUI_MAX_VECTOR_PAINTS];
static ERVectorGradient s_gradients[ERUI_MAX_VECTOR_GRADIENTS];
#if ERUI_ONSCREEN_KEYBOARD
static ERKeyboardKey s_keyboard_keys[ERB_MAX_KEYBOARD_KEYS];
static ERKeyboardRow s_keyboard_rows[ERB_MAX_KEYBOARD_ROWS];
static ERKeyboardLayer s_keyboard_layers[ERB_MAX_KEYBOARD_LAYERS];
static ERKeyboardLayout s_keyboard_layouts[ERB_MAX_KEYBOARD_LAYOUTS];
static ERKeyboardConfig s_keyboard;
#endif
static uint32_t s_queue_head;
static uint32_t s_queue_count;
static uint32_t s_queue_effects; /**< Effects at the front of the queue, run before any other event. */
static bool s_fault_pending;
static bool s_effect_running;
static ErbVmPlace s_effect_change; /**< Where the running effect first changed a state; ERB_NONE with none. */
static uint16_t s_screen_width;    /**< The panel size from the last erb_load(), for the error screen. */
static uint16_t s_screen_height;
static ERNode* s_root; /**< The running app's root node. */
static uint16_t s_anim_generation;
static uint16_t s_tree[ERB_MAX_ANIM_TREE];
static uint8_t s_tree_parent[ERB_MAX_ANIM_TREE];
static volatile bool s_debug_update; /**< A debugger wrote state: the next erb_tick() runs the update. */
static volatile bool s_debug_halted; /**< The board was halted: the next erb_tick() counts no time. */

#if ERB_DEBUG_LOG_BYTES
#if ERB_DEBUG_LOG_BYTES < 64u
#error "ERB_DEBUG_LOG_BYTES is 0 or at least 64"
#endif
static uint8_t s_debug_log_data[ERB_DEBUG_LOG_BYTES];
static ErbDebugLog s_debug_log = {.capacity = ERB_DEBUG_LOG_BYTES, .data = s_debug_log_data};
#endif

#if ERB_DEBUG_TRACE_ENTRIES
#if ERB_DEBUG_TRACE_ENTRIES < 8u
#error "ERB_DEBUG_TRACE_ENTRIES is 0 or at least 8"
#endif
static ErbDebugTraceEntry s_debug_trace_entries[ERB_DEBUG_TRACE_ENTRIES];
static ErbDebugTrace s_debug_trace = {
    .capacity = ERB_DEBUG_TRACE_ENTRIES,
    .entry_bytes = sizeof(ErbDebugTraceEntry),
    .entries = s_debug_trace_entries,
};
static bool s_trace_event_said; /**< The next event's entry was written by what raised it. */
#endif

const ErbDebug erb_debug = {
    .magic = ERB_DEBUG_MAGIC,
    .version = ERB_DEBUG_VERSION,
    .frame_cells = ERB_FRAME_CELLS,
    .engine = &er_debug,
    .reasons = erb_status_reasons,
    .reason_count = ERB_STATUS_COUNT_,
    .error = &g_erb.error,
    .error_fields =
        {
            .status_at = offsetof(ErbError, status),
            .status_bytes = sizeof(ErbStatus),
            .detail_at = offsetof(ErbError, detail),
            .needed_at = offsetof(ErbError, needed),
            .available_at = offsetof(ErbError, available),
            .resource_at = offsetof(ErbError, resource),
            .function_at = offsetof(ErbError, function),
            .offset_at = offsetof(ErbError, offset),
            .name_at = offsetof(ErbError, name),
            .build_id_at = offsetof(ErbError, build_id),
        },
    .loaded = &g_erb.loaded,
    .faulted = &g_erb.faulted,
    .in_vm = &g_erb.in_vm,
    .build_id = &g_erb.program.build_id,
    .panel = &g_erb.program.panel,
    .arena = &g_erb.arena,
    .stack_offset = &g_erb.program.regions[ERB_REGION_STACK].offset,
    .function = &g_erb_vm.function,
    .program_counter = &g_erb_vm.program_counter,
    .frame_base = &g_erb_vm.frame_base,
    .update = &s_debug_update,
    .halted = &s_debug_halted,
#if ERB_DEBUG_HOOK
    .control = &erb_debug_control,
    .stop_capacity = ERB_DEBUG_STOPS,
#endif
#if ERB_DEBUG_LOG_BYTES
    .log = &s_debug_log,
#endif
#if ERB_DEBUG_TRACE_ENTRIES
    .trace = &s_debug_trace,
#endif
};

typedef struct
{
    uint16_t function;
    uint32_t offset;
} Place;

static Place s_reported[ERB_REPORT_PLACES];
static uint32_t s_reported_count;

/*----------------------------------------------------------------------------------------------------------------------
 - Arena regions
 ---------------------------------------------------------------------------------------------------------------------*/

static uint8_t* region(uint8_t kind)
{
    return g_erb.arena + g_erb.program.regions[kind].offset;
}

static uint32_t* dirty_words(void)
{
    return (uint32_t*)region(ERB_REGION_DIRTY);
}

static ErbTimer* timers(void)
{
    return (ErbTimer*)region(ERB_REGION_TIMERS);
}

static ErbAnimEntry* anim_entries(void)
{
    return (ErbAnimEntry*)region(ERB_REGION_ANIMATIONS);
}

static ErbEvent* queue_record(uint32_t position)
{
    const uint32_t capacity = g_erb.program.regions[ERB_REGION_EVENTS].count;
    return (ErbEvent*)region(ERB_REGION_EVENTS) + (s_queue_head + position) % capacity;
}

static uint8_t* slot_data(uint16_t slot)
{
    return g_erb.arena + erb_u32(erb_slot(&g_erb.program, slot) + ERB_SLOT_OFFSET_AT);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Faults and reports
 ---------------------------------------------------------------------------------------------------------------------*/

const char* const erb_status_reasons[ERB_STATUS_COUNT_] = {
    [ERB_OK] = "ok",
    [ERB_ERROR_NO_PACKAGE] = "no package installed",
    [ERB_ERROR_CORRUPT] = "not a package, or corrupt",
    [ERB_ERROR_NOT_FLOW_B] = "not a Flow B package",
    [ERB_ERROR_NEWER_FORMAT] = "built for a newer runtime",
    [ERB_ERROR_ENGINE_ABI] = "built for another engine ABI",
    [ERB_ERROR_NO_PANEL] = "no layout for this screen",
    [ERB_ERROR_TOO_BIG] = "needs more than the firmware reserves",
    [ERB_ERROR_TABLE] = "malformed table",
    [ERB_ERROR_STRING] = "malformed string",
    [ERB_ERROR_ARENA] = "bad arena layout",
    [ERB_ERROR_STATE] = "bad state layout",
    [ERB_ERROR_PROP] = "bad prop",
    [ERB_ERROR_TEMPLATE] = "bad template",
    [ERB_ERROR_BINDING] = "bad binding",
    [ERB_ERROR_ANIMATION] = "bad animation",
    [ERB_ERROR_TAPE] = "bad vector tape",
    [ERB_ERROR_FUNCTION] = "bad function",
    [ERB_ERROR_BYTECODE] = "bad bytecode",
    [ERB_ERROR_CONTROL_FLOW] = "bad control flow",
    [ERB_ERROR_RECURSION] = "recursive call",
    [ERB_ERROR_STACK] = "stack too deep",
    [ERB_ERROR_IMPORT] = "missing native module",
    [ERB_ERROR_INPUT] = "bad input",
    [ERB_ERROR_DEBUG] = "debug table does not match",
    [ERB_ERROR_ASSETS] = "asset pack failed to load",
    [ERB_ERROR_SLOT] = "couldn't write the package slot",
    [ERB_ERROR_BUDGET] = "instruction budget exceeded",
    [ERB_ERROR_UPDATE_LOOP] = "update loop",
    [ERB_ERROR_QUEUE_FULL] = "event queue full",
    [ERB_ERROR_LIST_INDEX] = "list read past its end",
    [ERB_ERROR_TRAP] = "app stopped",
    [ERB_ERROR_NATIVE] = "native module failed",
    [ERB_ERROR_STALE_NODE] = "stale node handle",
    [ERB_ERROR_OUT_OF_NODES] = "out of nodes",
    [ERB_ERROR_OTHER_ASSETS] = "built against an asset pack this firmware doesn't keep",
    [ERB_ERROR_NO_FUNCTION] = "called a function that isn't set",
    [ERB_ERROR_SIGNATURE] = "not signed for this firmware",
};

const char* erb_status_name(ErbStatus status)
{
    return (unsigned)status < ERB_STATUS_COUNT_ ? erb_status_reasons[status] : "unknown";
}

static const char* resource_name(uint16_t resource)
{
    switch (resource)
    {
        case ERB_RESOURCE_ARENA:
            return "arena";
        case ERB_RESOURCE_NODES:
            return "nodes";
        case ERB_RESOURCE_SLOT:
            return "package slot";
        case ERB_RESOURCE_IMPORTS:
            return "native imports (ERB_MAX_IMPORTS)";
        case ERB_RESOURCE_NATIVE_EVENTS:
            return "native events (ERB_MAX_NATIVE_EVENTS)";
        case ERB_RESOURCE_VECTOR_NODES:
            return "vector nodes (ERUI_MAX_VECTOR_NODES)";
        case ERB_RESOURCE_ANIMATION_VALUES:
            return "animated values (ERUI_MAX_ANIMATION_VALUES)";
        case ERB_RESOURCE_ANIMATIONS:
            return "animations (ERUI_MAX_ANIMATIONS)";
        case ERB_RESOURCE_ANIMATION_GROUPS:
            return "animation groups (ERUI_MAX_ANIMATION_GROUPS)";
        case ERB_RESOURCE_IMAGES:
            return "images (ERUI_MAX_IMAGE_REGISTRY)";
        case ERB_RESOURCE_FONTS:
            return "fonts";
        case ERB_RESOURCE_VALUE_BINDINGS:
            return "bindings on one animated value (ERUI_MAX_VALUE_BINDINGS)";
        case ERB_RESOURCE_TEXT_INPUTS:
            return "text inputs (ERUI_MAX_TEXT_INPUTS)";
        case ERB_RESOURCE_OPACITY_DEPTH:
            return "translucent groups one inside another (ERUI_MAX_OPACITY_DEPTH)";
        case ERB_RESOURCE_TRANSFORM_WIDTH:
            return "width of a rotated or scaled node (ERUI_TRANSFORM_WIDTH)";
        case ERB_RESOURCE_TRANSFORM_HEIGHT:
            return "height of a rotated or scaled node (ERUI_TRANSFORM_HEIGHT)";
        case ERB_RESOURCE_VECTOR_TAPE:
            return "values in one drawing (ERUI_MAX_VECTOR_TAPE)";
        case ERB_RESOURCE_VECTOR_PAINTS:
            return "shapes in one drawing (ERUI_MAX_VECTOR_PAINTS)";
        case ERB_RESOURCE_VECTOR_GRADIENTS:
            return "gradients in one drawing (ERUI_MAX_VECTOR_GRADIENTS)";
        default:
            return "an unknown resource";
    }
}

/**
 * @brief The length snprintf() wrote, cut to what fits.
 *
 * @param written   What snprintf() returned.
 * @param capacity  The buffer's size.
 */
static size_t written_length(int written, size_t capacity)
{
    if (written < 0 || capacity == 0u)
    {
        return 0u;
    }
    return (size_t)written < capacity ? (size_t)written : capacity - 1u;
}

/**
 * @brief Writes @p amount with its digits grouped by commas, and " B" when it counts bytes.
 *
 * @param[in]  amount  The amount.
 * @param[in]  bytes   true when it counts bytes.
 * @param[out] buffer  Receives the text; AMOUNT_SIZE bytes.
 */
static void format_amount(uint32_t amount, bool bytes, char* buffer)
{
    char digits[AMOUNT_SIZE];
    const size_t digit_count =
        written_length(snprintf(digits, sizeof(digits), "%lu", (unsigned long)amount), sizeof(digits));
    size_t length = 0u;
    for (size_t digit = 0u; digit < digit_count; digit++)
    {
        if (digit > 0u && (digit_count - digit) % AMOUNT_GROUP_DIGITS == 0u)
        {
            buffer[length++] = ',';
        }
        buffer[length++] = digits[digit];
    }
    buffer[length] = '\0';
    if (bytes)
    {
        strcat(buffer, " B");
    }
}

/**
 * @brief Writes the needed and available amounts of @p error, for the failures that have them.
 *
 * @return The length written, or 0 when @p error has no amounts.
 */
static size_t error_amounts(const ErbError* error, char* buffer, size_t capacity)
{
    char needed[AMOUNT_SIZE];
    char available[AMOUNT_SIZE];
    int written;
    switch (error->status)
    {
        case ERB_ERROR_TOO_BIG:
        {
            const bool bytes = error->resource == ERB_RESOURCE_ARENA || error->resource == ERB_RESOURCE_SLOT;
            format_amount(error->needed, bytes, needed);
            format_amount(error->available, bytes, available);
            written = snprintf(buffer,
                               capacity,
                               "%s: needs %s, firmware reserves %s",
                               resource_name(error->resource),
                               needed,
                               available);
            break;
        }
        case ERB_ERROR_ENGINE_ABI:
            written = snprintf(buffer,
                               capacity,
                               "built for engine ABI %lu, this firmware runs %d to %d",
                               (unsigned long)error->needed,
                               ER_ABI_MIN,
                               ER_ABI);
            break;
        case ERB_ERROR_NO_PANEL:
            written = snprintf(buffer,
                               capacity,
                               "this screen is %lu x %lu",
                               (unsigned long)error->needed,
                               (unsigned long)error->available);
            break;
        case ERB_ERROR_STACK:
            format_amount(error->needed, false, needed);
            format_amount(error->available, false, available);
            written = snprintf(buffer, capacity, "needs %s cells, the arena has %s", needed, available);
            break;
        default:
            written = 0;
            if (capacity > 0u)
            {
                buffer[0] = '\0';
            }
            break;
    }
    return written_length(written, capacity);
}

/**
 * @brief Writes where @p error happened: the source line from the debug table, or the function and offset.
 *
 * @return The length written, or 0 when it happened outside the app's code.
 */
static size_t error_location(const ErbError* error, char* buffer, size_t capacity)
{
    int written = 0;
    if (error->file)
    {
        written = snprintf(buffer, capacity, "%s:%lu", error->file, (unsigned long)error->line);
    }
    else if (error->function != ERB_NONE)
    {
        written = snprintf(buffer,
                           capacity,
                           "function %u at %lu (build %08lx)",
                           (unsigned)error->function,
                           (unsigned long)error->offset,
                           (unsigned long)error->build_id);
    }
    else if (capacity > 0u)
    {
        buffer[0] = '\0';
    }
    return written_length(written, capacity);
}

/** @brief Writes the reason for @p error, with the module or trap message it names. */
static size_t error_reason(const ErbError* error, char* buffer, size_t capacity)
{
    return written_length(snprintf(buffer,
                                   capacity,
                                   "%s%s%s",
                                   erb_status_name(error->status),
                                   error->name ? ": " : "",
                                   error->name ? error->name : ""),
                          capacity);
}

size_t erb_error_message(const ErbError* error, char* buffer, size_t capacity)
{
    if (!buffer || capacity == 0u)
    {
        return 0u;
    }
    size_t length;
    switch (error->status)
    {
        case ERB_ERROR_TOO_BIG:
        case ERB_ERROR_ENGINE_ABI:
            length = error_amounts(error, buffer, capacity);
            break;
        case ERB_ERROR_NO_PANEL:
            length = written_length(snprintf(buffer,
                                             capacity,
                                             "no layout for %lu x %lu",
                                             (unsigned long)error->needed,
                                             (unsigned long)error->available),
                                    capacity);
            break;
        case ERB_ERROR_STACK:
            length = written_length(snprintf(buffer, capacity, "stack too deep: "), capacity);
            length += error_amounts(error, buffer + length, capacity - length);
            break;
        default:
            length = error_reason(error, buffer, capacity);
            break;
    }
    char location[ERROR_LINE_SIZE];
    if (length + 1u < capacity && error_location(error, location, sizeof(location)) > 0u)
    {
        length += written_length(
            snprintf(buffer + length, capacity - length, "%s%s", error->file ? " at " : " in ", location),
            capacity - length);
    }
    return length;
}

#if ERB_DEBUG_TRACE_ENTRIES
void erb_rt_trace(const ErbDebugTraceEntry* entry)
{
    const uint32_t written = s_debug_trace.written;
    /* A board halted from here until written moves has the oldest entry half overwritten. */
    s_debug_trace.writing = written + 1u;
    ((volatile ErbDebugTraceEntry*)s_debug_trace_entries)[written % ERB_DEBUG_TRACE_ENTRIES] = *entry;
    s_debug_trace.written = written + 1u;
}

/** @brief Keeps an entry with no values. */
static void trace(uint8_t kind, uint16_t function, uint32_t offset, uint16_t subject, uint16_t row)
{
    ErbDebugTraceEntry entry;
    memset(&entry, 0, sizeof(entry));
    entry.kind = kind;
    entry.function = function;
    entry.offset = offset;
    entry.subject = subject;
    entry.row = row;
    erb_rt_trace(&entry);
}

void erb_rt_trace_state(
    uint16_t slot, uint16_t row, uint32_t field, uint8_t detail, const void* before, const void* after, uint32_t bytes)
{
    ErbDebugTraceEntry entry;
    memset(&entry, 0, sizeof(entry));
    entry.kind = ERB_DEBUG_TRACE_STATE;
    entry.detail = detail;
    entry.function = g_erb.in_vm ? g_erb_vm.function : ERB_NONE;
    entry.offset = g_erb.in_vm ? g_erb_vm.program_counter : 0u;
    entry.subject = slot;
    entry.row = row;
    entry.extra = field;
    if (bytes > sizeof(entry.before))
    {
        bytes = sizeof(entry.before);
    }
    memcpy(entry.before, before, bytes);
    memcpy(entry.after, after, bytes);
    erb_rt_trace(&entry);
}

/** @brief A text's first bytes, in a value of a trace entry. @return @p cut when it is longer, else 0. */
static uint8_t trace_text_bytes(uint8_t* value, const char* text, uint8_t cut)
{
    const size_t length = strlen(text);
    const size_t take = length < 8u ? length : 8u;
    memcpy(value, text, take);
    return length > take ? cut : 0u;
}

void erb_rt_trace_text(uint16_t slot, uint16_t row, uint32_t field, const char* before, const char* after)
{
    uint8_t before_bytes[8] = {0};
    uint8_t after_bytes[8] = {0};
    const uint8_t detail = (uint8_t)(trace_text_bytes(before_bytes, before, ERB_DEBUG_TRACE_CUT_BEFORE)
                                     | trace_text_bytes(after_bytes, after, ERB_DEBUG_TRACE_CUT_AFTER));
    erb_rt_trace_state(slot, row, field, detail, before_bytes, after_bytes, 8u);
}
#define TRACE(kind, function, offset, subject, row) trace((kind), (function), (offset), (subject), (row))
#else
#define TRACE(kind, function, offset, subject, row) ((void)0)
#endif

ErbStatus erb_rt_fault(ErbStatus status, const char* detail, const char* name, uint16_t function, uint32_t offset)
{
    TRACE(ERB_DEBUG_TRACE_FAULT, function, offset, (uint16_t)status, ERB_NONE);
    ErbError* error = &g_erb.error;
    memset(error, 0, sizeof(*error));
    error->status = status;
    error->detail = detail;
    error->name = name;
    error->function = function;
    error->offset = offset;
    error->build_id = g_erb.program.build_id;
    if (function != ERB_NONE)
    {
        erb_debug_lookup(&g_erb.program, function, offset, &error->file, &error->line);
    }
    g_erb.faulted = true;
#if ERB_DEBUG_HOOK
    if (!s_fault_pending)
    {
        /* A debugger stops here, with the handler that faulted still on the VM's stack. */
        erb_debug_control.event = ERB_DEBUG_AT_FAULT;
        erb_debug_break();
    }
#endif
    s_fault_pending = true;
    return status;
}

void erb_fault_record_app(ERFaultRecord* record)
{
    if (!g_erb.loaded || !g_erb.in_vm)
    {
        return;
    }
    ERFaultApp app = {
        .function = g_erb_vm.function,
        .panel = g_erb.program.panel,
        .offset = g_erb_vm.program_counter,
        .build_id = g_erb.program.build_id,
    };
    /* The numbers first: the lookup reads the package, which a fault may have come from. */
    er_fault_record_app(record, &app);
    erb_debug_lookup(&g_erb.program, app.function, app.offset, &app.file, &app.line);
    if (app.file)
    {
        er_fault_record_app(record, &app);
    }
}

#if ERB_DEBUG_LOG_BYTES
static void debug_log_put(uint32_t at, const void* bytes, uint32_t count)
{
    const uint8_t* from = bytes;
    for (uint32_t index = 0; index < count; index++)
    {
        s_debug_log_data[(at + index) % ERB_DEBUG_LOG_BYTES] = from[index];
    }
}
#endif

/** @brief Keeps a line for a debugger: its text, ERB_DEBUG_LOG_REPORT or 0, and the place that logged it. */
static void debug_log(const char* text, uint16_t flags, uint16_t function, uint32_t offset)
{
#if ERB_DEBUG_LOG_BYTES
    size_t length = strlen(text);
    if (length > ERB_DEBUG_LOG_BYTES - ERB_DEBUG_LOG_HEADER)
    {
        length = ERB_DEBUG_LOG_BYTES - ERB_DEBUG_LOG_HEADER;
    }
    /* The length shares its 16 bits with the report flag. */
    if (length > ERB_DEBUG_LOG_REPORT - 1u)
    {
        length = ERB_DEBUG_LOG_REPORT - 1u;
    }
    const uint32_t line_bytes = ERB_DEBUG_LOG_HEADER + (uint32_t)length;
    const uint32_t written = s_debug_log.written;
    /* The oldest lines make room first, so a reader never takes a line that is half overwritten for a whole one. */
    uint32_t first = s_debug_log.first;
    while (written + line_bytes - first > ERB_DEBUG_LOG_BYTES)
    {
        const uint16_t oldest = (uint16_t)(s_debug_log_data[(first + 2u) % ERB_DEBUG_LOG_BYTES]
                                           | (s_debug_log_data[(first + 3u) % ERB_DEBUG_LOG_BYTES] << 8));
        first += ERB_DEBUG_LOG_HEADER + (oldest & (uint16_t)~ERB_DEBUG_LOG_REPORT);
    }
    s_debug_log.first = first;
    const uint16_t length_and_flags = (uint16_t)(length | flags);
    debug_log_put(written, &function, sizeof(function));
    debug_log_put(written + 2u, &length_and_flags, sizeof(length_and_flags));
    debug_log_put(written + 4u, &offset, sizeof(offset));
    debug_log_put(written + ERB_DEBUG_LOG_HEADER, text, (uint32_t)length);
    s_debug_log.written = written + line_bytes;
#else
    (void)text;
    (void)flags;
    (void)function;
    (void)offset;
#endif
}

void erb_rt_report(const char* what, uint16_t function, uint32_t offset)
{
    for (uint32_t index = 0; index < s_reported_count; index++)
    {
        if (s_reported[index].function == function && s_reported[index].offset == offset)
        {
            return;
        }
    }
    if (s_reported_count < ERB_REPORT_PLACES)
    {
        s_reported[s_reported_count].function = function;
        s_reported[s_reported_count].offset = offset;
        s_reported_count++;
    }
    if (g_erb.config.log)
    {
        char line[REPORT_LINE_SIZE];
        const char* file = NULL;
        uint32_t source_line = 0;
        erb_debug_lookup(&g_erb.program, function, offset, &file, &source_line);
        if (file)
        {
            snprintf(line, sizeof(line), "ERB: %s (%s:%lu)", what, file, (unsigned long)source_line);
        }
        else if (function == ERB_NONE)
        {
            snprintf(line, sizeof(line), "ERB: %s", what);
        }
        else
        {
            snprintf(
                line, sizeof(line), "ERB: %s (function %u at %lu)", what, (unsigned)function, (unsigned long)offset);
        }
        g_erb.config.log(line, g_erb.config.context);
    }
    debug_log(what, ERB_DEBUG_LOG_REPORT, function, offset);
}

/** @brief Passes an engine warning to the firmware's log function. */
static void engine_log(const char* line, void* context)
{
    (void)context;
    if (g_erb.config.log)
    {
        g_erb.config.log(line, g_erb.config.context);
    }
}

void erb_rt_log(const char* line)
{
    if (g_erb.config.log)
    {
        g_erb.config.log(line, g_erb.config.context);
    }
    debug_log(line, 0u, g_erb_vm.function, g_erb_vm.program_counter);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Values the VM keeps
 ---------------------------------------------------------------------------------------------------------------------*/

void erb_rt_set_dirty(uint16_t bit)
{
    erb_bit_set(dirty_words(), bit);
    if (s_effect_running && s_effect_change.function == ERB_NONE)
    {
        s_effect_change = g_erb_vm;
    }
}

ERNode* erb_rt_node(const int32_t* cells)
{
    if (cells[0] == 0)
    {
        return NULL;
    }
    const ERNodeRef ref = {(uint16_t)(cells[0] - 1), (uint32_t)cells[1]};
    return er_node_deref(ref);
}

void erb_rt_set_node(int32_t* cells, ERNode* node)
{
    const ERNodeRef ref = er_node_ref(node);
    cells[0] = node ? ref.tag + 1 : 0;
    cells[1] = node ? (int32_t)ref.serial : 0;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Props
 ---------------------------------------------------------------------------------------------------------------------*/

static void store(const ErbPropInfo* info, uint32_t bits)
{
    uint8_t* field = (uint8_t*)&g_erb_props + info->offset;
    switch (info->kind)
    {
        case ERB_PROP_KIND_I16:
        case ERB_PROP_KIND_U16:
        {
            const uint16_t value = (uint16_t)bits;
            memcpy(field, &value, sizeof(value));
            break;
        }
        case ERB_PROP_KIND_COLOR:
        case ERB_PROP_KIND_FLOAT:
            memcpy(field, &bits, sizeof(bits));
            break;
        default:
            *field = (uint8_t)bits;
            break;
    }
}

static int32_t clamp(int32_t value, int32_t low, int32_t high)
{
    return value < low ? low : value > high ? high : value;
}

void erb_rt_props(uint16_t set)
{
    er_props_default(&g_erb_props);
    if (set == ERB_NONE)
    {
        return;
    }
    const ErbProgram* program = &g_erb.program;
    const uint16_t first = erb_u16(program->prop_sets + set * ERB_SET_SIZE);
    const uint16_t count = erb_u16(program->prop_sets + set * ERB_SET_SIZE + 2u);
    for (uint32_t index = 0; index < count; index++)
    {
        const uint8_t* entry = program->prop_entries + (first + index) * ERB_PROP_SIZE;
        const ErbPropInfo* info = erb_prop_info(erb_u16(entry + ERB_PROP_ID_AT));
        const uint32_t value = erb_u32(entry + ERB_PROP_VALUE_AT);
        if (info->kind == ERB_PROP_KIND_STRING && info->max == ERB_PROP_POINTER)
        {
            /* The engine reads it in the package. */
            const char* text = erb_string(program, value);
            memcpy((char*)&g_erb_props + info->offset, &text, sizeof(text));
        }
        else if (info->kind == ERB_PROP_KIND_STRING || info->kind == ERB_PROP_KIND_IMAGE)
        {
            strcpy((char*)&g_erb_props + info->offset, erb_string(program, value)); /* fits: checked at load */
        }
        else
        {
            store(info, value);
        }
    }
}

void erb_rt_pset_int(uint16_t prop, int32_t value)
{
    const ErbPropInfo* info = erb_prop_info(prop);
    switch (info->kind)
    {
        case ERB_PROP_KIND_I16:
            store(info, (uint32_t)clamp(value, INT16_MIN, INT16_MAX));
            break;
        case ERB_PROP_KIND_U8:
        case ERB_PROP_KIND_OPACITY:
            store(info, (uint32_t)clamp(value, 0, UINT8_MAX));
            break;
        case ERB_PROP_KIND_U16:
            store(info, (uint32_t)clamp(value, 0, UINT16_MAX));
            break;
        case ERB_PROP_KIND_ENUM:
            store(info, (uint32_t)clamp(value, 0, info->max));
            break;
        case ERB_PROP_KIND_BOOL:
            store(info, value != 0);
            break;
        case ERB_PROP_KIND_FLOAT:
        {
            const float as_float = (float)value;
            uint32_t bits;
            memcpy(&bits, &as_float, sizeof(bits));
            store(info, bits);
            break;
        }
        default:
            store(info, (uint32_t)value);
            break;
    }
}

/** @brief A dimension as app_round_dim snaps it: halves up, clamped to int16, NaN as 0. Works on the float's bits,
 * so it costs no float routine on a chip without an FPU. */
static int32_t round_dim(float value)
{
    uint32_t bits;
    memcpy(&bits, &value, sizeof(bits));
    const bool negative = (bits >> FLOAT_SIGN_SHIFT) != 0u;
    const int32_t exponent = (int32_t)((bits >> FLOAT_FRACTION_BITS) & FLOAT_EXPONENT_MASK) - FLOAT_EXPONENT_BIAS;
    const uint32_t fraction = bits & FLOAT_FRACTION_MASK;
    if (exponent > FLOAT_EXPONENT_BIAS)
    {
        if (fraction != 0u)
        {
            return 0; /* NaN */
        }
        return negative ? INT16_MIN : INT16_MAX;
    }
    if (exponent >= INT16_MAGNITUDE_BITS)
    {
        return negative ? INT16_MIN : INT16_MAX;
    }
    if (exponent < -1)
    {
        return 0; /* under a half either way */
    }
    /* The magnitude in fixed point: `shift` bits after the point, 9 to 24 of them. */
    const uint32_t magnitude = fraction | (1u << FLOAT_FRACTION_BITS);
    const uint32_t shift = (uint32_t)(FLOAT_FRACTION_BITS - exponent);
    const uint32_t half = 1u << (shift - 1u);
    if (negative)
    {
        /* floor(half - magnitude): the magnitude is at least a half here. */
        return -(int32_t)((magnitude - half + ((1u << shift) - 1u)) >> shift);
    }
    const int32_t rounded = (int32_t)((magnitude + half) >> shift);
    return rounded > INT16_MAX ? INT16_MAX : rounded;
}

void erb_rt_pset_float(uint16_t prop, float value)
{
    const ErbPropInfo* info = erb_prop_info(prop);
    switch (info->kind)
    {
        case ERB_PROP_KIND_FLOAT:
        {
            uint32_t bits;
            memcpy(&bits, &value, sizeof(bits));
            store(info, bits);
            break;
        }
        case ERB_PROP_KIND_OPACITY:
            /* As app_opacity: 0 at or below 0 (and NaN), 255 at or above 1, else rounded. */
            store(info,
                  !(value > 0.0f) ? 0u
                  : value >= 1.0f ? ERB_OPACITY_OPAQUE
                                  : (uint32_t)(value * ERB_OPACITY_OPAQUE + 0.5f));
            break;
        case ERB_PROP_KIND_U16:
            /* A count or an interval that isn't finite is none, as the bridge and the compiler read it. */
            erb_rt_pset_int(prop, (value - value == 0.0f) ? round_dim(value) : 0);
            break;
        default:
            erb_rt_pset_int(prop, round_dim(value));
            break;
    }
}

bool erb_rt_pset_string(uint16_t prop, const char* value)
{
    const ErbPropInfo* info = erb_prop_info(prop);
    if (info->kind == ERB_PROP_KIND_STRING && info->max == ERB_PROP_POINTER)
    {
        /* A font family: the value may not outlive this run, so the node gets the font registry's copy of the name.
         * A family that isn't registered draws in the built-in font, as no family does. */
        g_erb_props.font_family = er_font_family_name(value);
        return true;
    }
    char* field = (char*)&g_erb_props + info->offset;
    const size_t length = strlen(value);
    const size_t take = length < info->max ? length : info->max;
    memcpy(field, value, take);
    field[take] = '\0';
    return take == length && (info->kind != ERB_PROP_KIND_IMAGE || take == 0u || er_image_exists(field));
}

/*----------------------------------------------------------------------------------------------------------------------
 - Events
 ---------------------------------------------------------------------------------------------------------------------*/

static void on_event(ERNode* node, const EREventData* data, void* user_data);
static bool on_query(ERNode* node, const EREventData* data, void* user_data);
static void dispatch(const ErbEvent* event);

static ErbStatus queue_insert(uint32_t position, const ErbEvent* event)
{
    const uint32_t capacity = g_erb.program.regions[ERB_REGION_EVENTS].count;
    if (s_queue_count >= capacity)
    {
        return erb_rt_fault(ERB_ERROR_QUEUE_FULL, "events keep raising each other", NULL, ERB_NONE, 0u);
    }
    for (uint32_t index = s_queue_count; index > position; index--)
    {
        *queue_record(index) = *queue_record(index - 1u);
    }
    *queue_record(position) = *event;
    s_queue_count++;
    return ERB_OK;
}

/**
 * @brief Gives a waiting scroll event of the same handler the newer offset, so a ScrollView scrolled many times
 * in one run takes one place in the queue. A scroll handler is one function per node.
 *
 * @return true when one was waiting.
 */
static bool queue_replace_scroll(const ErbEvent* event)
{
    if (event->kind != ERB_EVENT_CALL
        || erb_function(&g_erb.program, event->function)[ERB_FUNCTION_KIND_AT] != ER_EVENT_SCROLL)
    {
        return false;
    }
    for (uint32_t index = s_queue_effects; index < s_queue_count; index++)
    {
        ErbEvent* waiting = queue_record(index);
        if (waiting->kind == ERB_EVENT_CALL && waiting->function == event->function
            && waiting->instance == event->instance)
        {
            *waiting = *event;
            return true;
        }
    }
    return false;
}

static ERNodeRef s_focus_given;   /**< The node a focus() gave the focus, until its handler hears of it. */
static ERNodeRef s_focus_waiting; /**< The node of the focus event that waits in the queue. */

static bool is_focus_call(const ErbEvent* event)
{
    return event->kind == ERB_EVENT_CALL
           && erb_function(&g_erb.program, event->function)[ERB_FUNCTION_KIND_AT] == ER_EVENT_FOCUS;
}

/**
 * @brief Decides whether a node's focus or blur event goes on to its handler. A function that moves the focus
 * many times queues only what changed by its end: one blur, of the node that had the focus before, and one
 * focus, of the last node to take it. So a loop of focus() calls needs two places in the queue.
 *
 * @param[in] node     The node that gained or lost the focus.
 * @param[in] focused  true for a focus event, false for a blur.
 *
 * @return false for an event to drop.
 */
static bool focus_event_passes(const ERNode* node, bool focused)
{
    if (!g_erb.in_vm)
    {
        return true;
    }
    /* A focus that waits was lost again, or is replaced by this one. */
    for (uint32_t index = s_queue_effects; index < s_queue_count;)
    {
        if (!is_focus_call(queue_record(index)))
        {
            index++;
            continue;
        }
        for (uint32_t later = index; later + 1u < s_queue_count; later++)
        {
            *queue_record(later) = *queue_record(later + 1u);
        }
        s_queue_count--;
    }
    s_focus_waiting = er_node_ref(focused ? node : NULL);
    /* A node that gained the focus in this run and lost it again has nothing to hear. */
    return focused || er_node_deref(s_focus_given) != node;
}

void erb_rt_focus_given(const ERNode* node)
{
    s_focus_given = er_node_ref(er_focus_get() == node ? node : NULL);
}

static void queue_pop(ErbEvent* event)
{
    *event = *queue_record(0);
    const uint32_t capacity = g_erb.program.regions[ERB_REGION_EVENTS].count;
    s_queue_head = (s_queue_head + 1u) % capacity;
    s_queue_count--;
    if (s_queue_effects)
    {
        s_queue_effects--;
    }
}

ErbStatus erb_rt_queue_effect(uint16_t function)
{
    ErbEvent event;
    memset(&event, 0, sizeof(event));
    event.function = function;
    event.kind = ERB_EVENT_EFFECT;
    const ErbStatus status = queue_insert(s_queue_effects, &event);
    if (status == ERB_OK)
    {
        s_queue_effects++;
    }
    return status;
}

/** @brief Runs one function with the VM, as one run with its own budget. */
static ErbStatus run(uint16_t function, int32_t instance, int32_t* result)
{
    /* With no event waiting, nothing is left of the focus calls of the runs before. */
    if (s_queue_count == s_queue_effects)
    {
        s_focus_given = er_node_ref(NULL);
    }
    g_erb.in_vm = true;
    const ErbStatus status = erb_vm_run(function, &instance, result);
    g_erb.in_vm = false;
    return status;
}

static bool any_dirty(void)
{
    const uint32_t* words = dirty_words();
    for (uint32_t index = 0; index < g_erb.program.dirty_words; index++)
    {
        if (words[index])
        {
            return true;
        }
    }
    return false;
}

/** @brief Update passes until nothing is dirty, running the effects each pass queues. */
static ErbStatus settle(void)
{
    uint32_t passes = 0;
    ErbVmPlace last_change = {.function = ERB_NONE};
    uint32_t passes_alone = 0;   /* Update passes since an effect changed a state. */
    uint32_t effects_alone = 0u; /* Effects since the last update pass. */
    for (;;)
    {
        while (g_erb.program.dirty_words && any_dirty())
        {
            effects_alone = 0u;
            if (++passes > ERB_MAX_UPDATE_PASSES)
            {
                /* An update that ran alone for most of the passes is looping by itself. */
                if (last_change.function == ERB_NONE || passes_alone > ERB_MAX_UPDATE_PASSES / 2u)
                {
                    return erb_rt_fault(ERB_ERROR_UPDATE_LOOP, "state keeps changing in effects", NULL, ERB_NONE, 0u);
                }
                /* Others may be in the loop too. */
                return erb_rt_fault(ERB_ERROR_UPDATE_LOOP,
                                    "state keeps changing in effects; this one changed it last",
                                    NULL,
                                    last_change.function,
                                    last_change.program_counter);
            }
            passes_alone++;
            TRACE(ERB_DEBUG_TRACE_PASS, g_erb.program.update_function, 0u, (uint16_t)passes, ERB_NONE);
            /* The pass reads its own copy, so what it sets lands in the next pass. */
            uint32_t* words = dirty_words();
            memcpy(words + g_erb.program.dirty_words, words, g_erb.program.dirty_words * sizeof(uint32_t));
            memset(words, 0, g_erb.program.dirty_words * sizeof(uint32_t));
            if (g_erb.program.update_function != ERB_NONE)
            {
                const ErbStatus status = run(g_erb.program.update_function, 0, NULL);
                if (status != ERB_OK)
                {
                    return status;
                }
            }
        }
        if (!s_queue_effects)
        {
            return ERB_OK;
        }
        /* Between update passes a program runs each effect at most twice, so past that effects queue each other. */
        if (++effects_alone > 2u * g_erb.program.function_count)
        {
            return erb_rt_fault(ERB_ERROR_UPDATE_LOOP, "effects keep queuing each other", NULL, ERB_NONE, 0u);
        }
        ErbEvent effect;
        queue_pop(&effect);
        TRACE(ERB_DEBUG_TRACE_EFFECT, effect.function, 0u, 0u, ERB_NONE);
        s_effect_change.function = ERB_NONE;
        s_effect_running = true;
        const ErbStatus status = run(effect.function, 0, NULL);
        s_effect_running = false;
        if (s_effect_change.function != ERB_NONE)
        {
            last_change = s_effect_change;
            passes_alone = 0;
        }
        if (status != ERB_OK)
        {
            return status;
        }
    }
}

/** @brief Runs one event to its end: its function, the update passes, and their effects. */
static ErbStatus run_event(const ErbEvent* event)
{
#if ERB_DEBUG_TRACE_ENTRIES
    if (s_trace_event_said)
    {
        s_trace_event_said = false;
    }
    else if (event->kind == ERB_EVENT_UPDATE)
    {
        trace(ERB_DEBUG_TRACE_EVENT, ERB_NONE, 0u, ERB_DEBUG_TRACE_UPDATE, ERB_NONE);
    }
    else
    {
        trace(ERB_DEBUG_TRACE_EVENT, event->function, 0u, ERB_DEBUG_TRACE_HANDLER, (uint16_t)event->instance);
    }
#endif
    ErbStatus status = ERB_OK;
    if (is_focus_call(event) && er_node_deref(s_focus_waiting))
    {
        /* A focus that waited is told only if its node still has it. */
        const ERNode* waited = er_node_deref(s_focus_waiting);
        s_focus_waiting = er_node_ref(NULL);
        if (waited != er_focus_get())
        {
            return ERB_OK;
        }
        s_focus_given = er_node_ref(NULL);
    }
    if (event->kind != ERB_EVENT_UPDATE)
    {
        g_erb.event = *event;
        status = run(event->function, event->instance, NULL);
    }
    return status == ERB_OK ? settle() : status;
}

static void dispatch(const ErbEvent* event)
{
    if (!g_erb.loaded || g_erb.faulted)
    {
        return;
    }
    if (g_erb.in_vm)
    {
        if (!queue_replace_scroll(event))
        {
            queue_insert(s_queue_count, event);
        }
        return;
    }
    if (run_event(event) != ERB_OK)
    {
        return;
    }
    while (s_queue_count && !g_erb.faulted)
    {
        ErbEvent next;
        queue_pop(&next);
        if (run_event(&next) != ERB_OK)
        {
            return;
        }
    }
}

static void on_event(ERNode* node, const EREventData* data, void* user_data)
{
    if (!g_erb.loaded || g_erb.faulted)
    {
        return;
    }
    const uintptr_t packed = (uintptr_t)user_data;
    ErbEvent event;
    memset(&event, 0, sizeof(event));
    event.function = ERB_LOW16(packed);
    event.instance = ERB_HIGH16(packed);
    event.kind = ERB_EVENT_CALL;
    const uint8_t kind = erb_function(&g_erb.program, event.function)[ERB_FUNCTION_KIND_AT];
    if ((kind == ER_EVENT_FOCUS || kind == ER_EVENT_BLUR) && !focus_event_passes(node, kind == ER_EVENT_FOCUS))
    {
        return;
    }
    if (kind == ER_EVENT_LAYOUT)
    {
        event.x = (int16_t)data->layout_rect.x;
        event.y = (int16_t)data->layout_rect.y;
        event.delta_x = (int16_t)data->layout_rect.width;
        event.delta_y = (int16_t)data->layout_rect.height;
    }
    else
    {
        event.x = (int16_t)data->x;
        event.y = (int16_t)data->y;
        event.delta_x = (int16_t)data->dx;
        event.delta_y = (int16_t)data->dy;
    }
    const bool scrolled = kind == ER_EVENT_SCROLL || kind == ER_EVENT_MOMENTUM_SCROLL_END;
    event.motion_x = scrolled ? data->scroll_x : data->vx;
    event.motion_y = scrolled ? data->scroll_y : data->vy;
    const bool pressed = kind == ER_EVENT_PRESS || kind == ER_EVENT_LONG_PRESS || kind == ER_EVENT_PRESS_IN
                         || kind == ER_EVENT_PRESS_OUT;
    event.value = pressed ? (float)data->location_x : data->value;
    event.value_start = pressed ? (float)data->location_y : data->value_start;
    event.touches = (uint16_t)er_touch_active_count();
    dispatch(&event);
}

static bool on_query(ERNode* node, const EREventData* data, void* user_data)
{
    (void)node;
    /* A query answers now or not at all, so one that arrives while the VM runs says no. */
    if (!g_erb.loaded || g_erb.faulted || g_erb.in_vm)
    {
        return false;
    }
    const uintptr_t packed = (uintptr_t)user_data;
    memset(&g_erb.event, 0, sizeof(g_erb.event));
    g_erb.event.function = ERB_LOW16(packed);
    g_erb.event.instance = ERB_HIGH16(packed);
    g_erb.event.x = (int16_t)data->x;
    g_erb.event.y = (int16_t)data->y;
    g_erb.event.delta_x = (int16_t)data->dx;
    g_erb.event.delta_y = (int16_t)data->dy;
    g_erb.event.motion_x = data->vx;
    g_erb.event.motion_y = data->vy;
    g_erb.event.touches = (uint16_t)er_touch_active_count();
    TRACE(ERB_DEBUG_TRACE_EVENT, g_erb.event.function, 0u, ERB_DEBUG_TRACE_HANDLER, (uint16_t)g_erb.event.instance);
    int32_t answer = 0;
    if (run(g_erb.event.function, g_erb.event.instance, &answer) != ERB_OK)
    {
        return false;
    }
    ErbEvent update;
    memset(&update, 0, sizeof(update));
    update.kind = ERB_EVENT_UPDATE;
#if ERB_DEBUG_TRACE_ENTRIES
    /* The handler's entry starts the update's event. */
    s_trace_event_said = true;
#endif
    dispatch(&update);
#if ERB_DEBUG_TRACE_ENTRIES
    s_trace_event_said = false;
#endif
    return answer != 0;
}

/*----------------------------------------------------------------------------------------------------------------------
 - Nodes and templates
 ---------------------------------------------------------------------------------------------------------------------*/

void erb_rt_load_paints(uint16_t tape)
{
    const ErbProgram* program = &g_erb.program;
    const uint8_t* record = erb_tape(program, tape);
    const uint16_t paint_first = erb_u16(record + ERB_TAPE_PAINT_FIRST_AT);
    const uint16_t paint_count = erb_u16(record + ERB_TAPE_PAINT_COUNT_AT);
    const uint16_t gradient_first = erb_u16(record + ERB_TAPE_GRADIENT_FIRST_AT);
    const uint16_t gradient_count = erb_u16(record + ERB_TAPE_GRADIENT_COUNT_AT);
    for (uint32_t index = 0; index < paint_count; index++)
    {
        const uint8_t* paint = program->paints + (paint_first + index) * ERB_PAINT_SIZE;
        ERVectorPaint* out = &s_paints[index];
        out->fill = erb_u32(paint + ERB_PAINT_FILL_AT);
        out->stroke = erb_u32(paint + ERB_PAINT_STROKE_AT);
        out->stroke_width = erb_f32(paint + ERB_PAINT_STROKE_WIDTH_AT);
        out->miter = erb_f32(paint + ERB_PAINT_MITER_AT);
        out->cap = paint[ERB_PAINT_CAP_AT];
        out->join = paint[ERB_PAINT_JOIN_AT];
        out->fill_rule = paint[ERB_PAINT_FILL_RULE_AT];
        out->fill_gradient = (int16_t)erb_u16(paint + ERB_PAINT_FILL_GRADIENT_AT);
        out->stroke_gradient = (int16_t)erb_u16(paint + ERB_PAINT_STROKE_GRADIENT_AT);
    }
    for (uint32_t index = 0; index < gradient_count; index++)
    {
        const uint8_t* gradient = program->gradients + (gradient_first + index) * ERB_GRADIENT_SIZE;
        ERVectorGradient* out = &s_gradients[index];
        memset(out, 0, sizeof(*out));
        out->type = gradient[ERB_GRADIENT_TYPE_AT];
        out->stop_count = gradient[ERB_GRADIENT_STOP_COUNT_AT];
        for (uint32_t stop = 0; stop < out->stop_count; stop++)
        {
            const uint8_t* record_stop =
                program->stops + (erb_u16(gradient + ERB_GRADIENT_STOP_FIRST_AT) + stop) * ERB_STOP_SIZE;
            out->stops[stop].color = erb_u32(record_stop + ERB_STOP_COLOR_AT);
            out->stops[stop].position = erb_f32(record_stop + ERB_STOP_POSITION_AT);
        }
        out->ax = erb_f32(gradient + ERB_GRADIENT_AX_AT);
        out->ay = erb_f32(gradient + ERB_GRADIENT_AY_AT);
        out->bx = erb_f32(gradient + ERB_GRADIENT_BX_AT);
        out->by = erb_f32(gradient + ERB_GRADIENT_BY_AT);
        out->r = erb_f32(gradient + ERB_GRADIENT_RADIUS_AT);
    }
}

void erb_rt_set_paint(uint8_t paint, uint8_t field, const int32_t* cell)
{
    ERVectorPaint* out = &s_paints[paint];
    switch (field)
    {
        case ERB_VECTOR_PAINT_FILL:
            out->fill = (uint32_t)*cell;
            break;
        case ERB_VECTOR_PAINT_STROKE:
            out->stroke = (uint32_t)*cell;
            break;
        case ERB_VECTOR_PAINT_STROKE_WIDTH:
            memcpy(&out->stroke_width, cell, sizeof(out->stroke_width));
            break;
        case ERB_VECTOR_PAINT_FILL_GRADIENT:
            out->fill_gradient = (int16_t)*cell;
            break;
        default:
            out->stroke_gradient = (int16_t)*cell;
            break;
    }
}

void erb_rt_set_gradient(uint8_t gradient, uint8_t field, const int32_t* cell)
{
    ERVectorGradient* out = &s_gradients[gradient];
    float* const geometry[] = {&out->ax, &out->ay, &out->bx, &out->by, &out->r};
    if (field <= ERB_VECTOR_GRADIENT_RADIUS)
    {
        memcpy(geometry[field], cell, sizeof(float));
        return;
    }
    ERGradientStop* stop = &out->stops[(field - ERB_VECTOR_GRADIENT_STOPS) / 2u];
    if ((field - ERB_VECTOR_GRADIENT_STOPS) % 2u)
    {
        memcpy(&stop->position, cell, sizeof(stop->position));
    }
    else
    {
        stop->color = (uint32_t)*cell;
    }
}

void erb_rt_commit_tape(ERNode* node, uint16_t tape, const float* floats, bool own_paints)
{
    const uint8_t* record = erb_tape(&g_erb.program, tape);
    if (!own_paints)
    {
        erb_rt_load_paints(tape);
    }
    er_node_set_vector_ops(node,
                           floats,
                           erb_u16(record + ERB_TAPE_FLOAT_COUNT_AT),
                           s_paints,
                           erb_u16(record + ERB_TAPE_PAINT_COUNT_AT),
                           s_gradients,
                           erb_u16(record + ERB_TAPE_GRADIENT_COUNT_AT));
}

/** @brief Wires one template node's bindings. */
/** @brief Binds an animated value to @p prop through interpolation @p index, copied out of the package. */
static void bind_interpolated(ERNode* node, ERAnimationProp prop, uint16_t index)
{
    const uint8_t* interp = erb_interp(&g_erb.program, index);
    uint32_t handle;
    memcpy(&handle, slot_data(erb_u16(interp + ERB_INTERPOLATION_SLOT_AT)), sizeof(handle));
    const uint8_t points = interp[ERB_INTERPOLATION_POINT_COUNT_AT];
    const ERExtrapolate left = (ERExtrapolate)interp[ERB_INTERPOLATION_EXTRAPOLATE_LEFT_AT];
    const ERExtrapolate right = (ERExtrapolate)interp[ERB_INTERPOLATION_EXTRAPOLATE_RIGHT_AT];
    if (interp[ERB_INTERPOLATION_FLAGS_AT] & ERB_INTERPOLATION_FLAG_COLOR)
    {
        ERColorInterpolation colors;
        memset(&colors, 0, sizeof(colors));
        for (uint8_t point = 0; point < points; point++)
        {
            colors.input_range[point] = erb_f32(interp + ERB_INTERPOLATION_INPUT_AT + point * 4u);
            colors.output_range[point] = erb_u32(interp + ERB_INTERPOLATION_OUTPUT_AT + point * 4u);
        }
        colors.point_count = points;
        colors.extrapolate_left = left;
        colors.extrapolate_right = right;
        er_animation_value_bind_color((ERAnimationValueHandle)handle, node, prop, &colors);
        return;
    }
    ERInterpolation mapping;
    memset(&mapping, 0, sizeof(mapping));
    for (uint8_t point = 0; point < points; point++)
    {
        mapping.input_range[point] = erb_f32(interp + ERB_INTERPOLATION_INPUT_AT + point * 4u);
        mapping.output_range[point] = erb_f32(interp + ERB_INTERPOLATION_OUTPUT_AT + point * 4u);
    }
    mapping.point_count = points;
    mapping.extrapolate_left = left;
    mapping.extrapolate_right = right;
    er_animation_value_bind_interpolated((ERAnimationValueHandle)handle, node, prop, &mapping);
}

static void bind(ERNode* node, const uint8_t* record, uint32_t instance)
{
    const ErbProgram* program = &g_erb.program;
    const uint16_t first = erb_u16(record + ERB_NODE_BINDINGS_AT);
    for (uint32_t index = 0; index < record[ERB_NODE_BINDING_COUNT_AT]; index++)
    {
        const uint8_t* binding = program->bindings + (first + index) * ERB_BINDING_SIZE;
        const uint16_t target = erb_u16(binding + ERB_BINDING_TARGET_AT);
        void* user_data = (void*)(uintptr_t)ERB_PACK16(target, instance);
        switch (binding[ERB_BINDING_KIND_AT])
        {
            case ERB_BIND_EVENT:
                er_event_set(node, (EREventType)binding[ERB_BINDING_EVENT_AT], on_event, user_data);
                break;
            case ERB_BIND_QUERY:
                er_responder_query_set(node, (ERResponderQuery)binding[ERB_BINDING_EVENT_AT], on_query, user_data);
                break;
            case ERB_BIND_ANIMATED:
            {
                uint32_t handle;
                memcpy(&handle, slot_data(target), sizeof(handle));
                er_animation_value_bind((ERAnimationValueHandle)handle,
                                        node,
                                        (ERAnimationProp)erb_prop_info(binding[ERB_BINDING_EVENT_AT])->animation_prop);
                break;
            }
            case ERB_BIND_INTERPOLATED:
                bind_interpolated(
                    node, (ERAnimationProp)erb_prop_info(binding[ERB_BINDING_EVENT_AT])->animation_prop, target);
                break;
            default:
            {
                const uint8_t* tape = erb_tape(program, target);
                erb_rt_commit_tape(
                    node, target, (const float*)(program->tapes + erb_u32(tape + ERB_TAPE_FLOATS_AT)), false);
                break;
            }
        }
    }
}

/** @brief Sets the root's props. It fills the real panel, which the layout was not compiled for. */
static void size_root(ERNode* root)
{
    const ErbProgram* program = &g_erb.program;
    const uint16_t first = erb_u16(erb_template(program, program->root_template) + ERB_TEMPLATE_FIRST_NODE_AT);
    erb_rt_props(erb_u16(program->nodes + first * ERB_NODE_SIZE + ERB_NODE_PROPS_AT));
    g_erb_props.width = (int16_t)g_erb.config.screen_width;
    g_erb_props.height = (int16_t)g_erb.config.screen_height;
    er_node_set_props(root, &g_erb_props);
}

ErbStatus erb_rt_build(uint16_t template_index, ERNode* parent, ERNode* before, int32_t instance, ERNode** out)
{
    const ErbProgram* program = &g_erb.program;
    const uint8_t* template_record = erb_template(program, template_index);
    const uint16_t first = erb_u16(template_record + ERB_TEMPLATE_FIRST_NODE_AT);
    const uint16_t count = erb_u16(template_record + ERB_TEMPLATE_NODE_COUNT_AT);
    ERNode* parents[ERB_MAX_TEMPLATE_DEPTH];
    uint16_t owed[ERB_MAX_TEMPLATE_DEPTH];
    uint32_t depth = 0;
    *out = NULL;
    for (uint32_t index = 0; index < count; index++)
    {
        const uint8_t* record = program->nodes + (first + index) * ERB_NODE_SIZE;
        ERNode* node = er_node_create((ERNodeType)record[ERB_NODE_TYPE_AT]);
        if (!node)
        {
            return erb_rt_fault(ERB_ERROR_OUT_OF_NODES, "the engine's node pool is empty", NULL, ERB_NONE, 0u);
        }
        if (index == 0u && template_index == program->root_template)
        {
            size_root(node);
        }
        else
        {
            erb_rt_props(erb_u16(record + ERB_NODE_PROPS_AT));
            er_node_set_props(node, &g_erb_props);
        }

        const uint16_t handle = erb_u16(record + ERB_NODE_HANDLE_AT);
        if (handle != ERB_NONE)
        {
            const uint16_t capacity = erb_u16(erb_slot(program, handle) + ERB_SLOT_CAP_AT);
            if (capacity && (instance < 0 || (uint32_t)instance >= capacity))
            {
                er_node_destroy(node);
                return erb_rt_fault(ERB_ERROR_LIST_INDEX, "row instance past its handle array", NULL, ERB_NONE, 0u);
            }
            int32_t cells[2];
            erb_rt_set_node(cells, node);
            memcpy(slot_data(handle) + (capacity ? (uint32_t)instance * 8u : 0u), cells, sizeof(cells));
        }
        bind(node, record, ERB_LOW16(instance));

        if (index == 0u)
        {
            *out = node;
            if (parent && before)
            {
                er_tree_insert_before(parent, node, before);
            }
            else if (parent)
            {
                er_tree_append_child(parent, node);
            }
        }
        else
        {
            owed[depth - 1u]--;
            er_tree_append_child(parents[depth - 1u], node);
        }
        const uint16_t children = erb_u16(record + ERB_NODE_CHILDREN_AT);
        if (children)
        {
            parents[depth] = node;
            owed[depth] = children;
            depth++;
        }
        while (depth && owed[depth - 1u] == 0u)
        {
            depth--;
        }
    }
    return ERB_OK;
}

void erb_rt_destroy(ERNode* node)
{
    /* Leaves first, without recursion: walk down to a childless node, unlink it and destroy it, again. */
    for (;;)
    {
        ERNode* parent = NULL;
        ERNode* leaf = node;
        for (ERNode* child = er_node_first_child(leaf); child; child = er_node_first_child(leaf))
        {
            parent = leaf;
            leaf = child;
        }
        if (!parent)
        {
            break;
        }
        er_tree_remove_child(parent, leaf);
        er_node_destroy(leaf);
    }
    ERNode* parent = er_node_parent(node);
    if (parent)
    {
        er_tree_remove_child(parent, node);
    }
    er_node_destroy(node);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Timers
 ---------------------------------------------------------------------------------------------------------------------*/

int32_t erb_rt_timer_start(uint16_t function, int32_t interval_ms, bool repeat)
{
    const uint32_t count = g_erb.program.regions[ERB_REGION_TIMERS].count;
    ErbTimer* table = timers();
    for (uint32_t index = 0; index < count; index++)
    {
        ErbTimer* timer = &table[index];
        if (!timer->active)
        {
            timer->interval_ms = interval_ms < 1 ? 1 : interval_ms;
            timer->remaining_ms = timer->interval_ms;
            /* An id carries the slot and the generation that owns it, so clearing a finished timer's id can't
             * stop whatever took the slot next. */
            timer->generation = (uint16_t)((timer->generation % TIMER_GENERATIONS) + 1u);
            timer->function = function;
            timer->repeat = repeat;
            timer->active = 1u;
            return (int32_t)(timer->generation * count + index);
        }
    }
    return -1;
}

void erb_rt_timer_clear(int32_t timer_id)
{
    const uint32_t count = g_erb.program.regions[ERB_REGION_TIMERS].count;
    if (timer_id < 0 || count == 0u)
    {
        return;
    }
    ErbTimer* timer = &timers()[(uint32_t)timer_id % count];
    if (timer->active && timer->generation == (uint32_t)timer_id / count)
    {
        timer->active = 0u;
    }
}

void erb_rt_timer_stop(uint16_t function)
{
    const uint32_t count = g_erb.program.regions[ERB_REGION_TIMERS].count;
    ErbTimer* table = timers();
    for (uint32_t index = 0; index < count; index++)
    {
        if (table[index].function == function)
        {
            table[index].active = 0u;
        }
    }
}

static void tick_timers(uint32_t elapsed_ms)
{
    const uint32_t count = g_erb.program.regions[ERB_REGION_TIMERS].count;
    ErbTimer* table = timers();
    for (uint32_t index = 0; index < count && g_erb.loaded && !g_erb.faulted; index++)
    {
        ErbTimer* timer = &table[index];
        if (!timer->active)
        {
            continue;
        }
        timer->remaining_ms -= (int32_t)elapsed_ms;
        if (timer->remaining_ms > 0)
        {
            continue;
        }
        if (timer->repeat)
        {
            timer->remaining_ms += timer->interval_ms;
            if (timer->remaining_ms <= 0)
            {
                timer->remaining_ms = timer->interval_ms; /* dt ran long; don't spiral */
            }
        }
        else
        {
            timer->active = 0u;
        }
        ErbEvent event;
        memset(&event, 0, sizeof(event));
        event.function = timer->function;
        event.kind = ERB_EVENT_CALL;
        dispatch(&event);
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - The animation runner
 *
 * ASTART lays a descriptor tree out as one block of entries in the arena, the root first and each group's
 * children after it (the order the verifier walked it in). Leaves run on the engine; groups are run here,
 * from the engine's completion callbacks.
 ---------------------------------------------------------------------------------------------------------------------*/

static void anim_start_entry(uint32_t index);

static uint32_t anim_count(void)
{
    return g_erb.program.regions[ERB_REGION_ANIMATIONS].count;
}

/** @brief The @p nth child entry of entry @p index (children follow their parent in its block). */
static uint32_t anim_child(uint32_t index, uint32_t nth)
{
    ErbAnimEntry* entries = anim_entries();
    for (uint32_t child = index + 1u; child < anim_count() && !entries[child].first; child++)
    {
        if (entries[child].parent == index && nth-- == 0u)
        {
            return child;
        }
    }
    return index; /* unreachable for a verified tree */
}

static void anim_free_block(uint32_t root)
{
    ErbAnimEntry* entries = anim_entries();
    entries[root].state = ANIM_FREE;
    entries[root].first = 0u;
    for (uint32_t index = root + 1u; index < anim_count() && !entries[index].first && entries[index].state != ANIM_FREE;
         index++)
    {
        entries[index].state = ANIM_FREE;
    }
}

/** @brief Stops everything still running under group @p group, without moving the tree on. */
static void anim_stop_under(uint32_t group)
{
    ErbAnimEntry* entries = anim_entries();
    for (uint32_t index = group + 1u;
         index < anim_count() && !entries[index].first && entries[index].state != ANIM_FREE;
         index++)
    {
        uint32_t ancestor = entries[index].parent;
        while (ancestor != ERB_NONE && ancestor > group)
        {
            ancestor = entries[ancestor].parent;
        }
        if (ancestor != group)
        {
            continue;
        }
        /* Marked stopped first, so the callback er_animation_stop makes finds nothing to move on. */
        const bool running = entries[index].state == ANIM_RUNNING;
        entries[index].state = ANIM_STOPPED;
        if (running && entries[index].engine != ER_ANIMATION_HANDLE_INVALID)
        {
            er_animation_stop(entries[index].engine);
        }
    }
}

static void anim_complete(uint32_t index, bool finished)
{
    ErbAnimEntry* entries = anim_entries();
    ErbAnimEntry* entry = &entries[index];
    entry->state = ANIM_DONE;
    if (entry->parent == ERB_NONE)
    {
        const uint16_t done = entry->done_fn;
        anim_free_block(index);
        if (done != ERB_NONE)
        {
            ErbEvent event;
            memset(&event, 0, sizeof(event));
            event.function = done;
            event.kind = ERB_EVENT_CALL;
            event.finished = finished;
            dispatch(&event);
        }
        return;
    }
    const uint32_t parent_index = entry->parent;
    ErbAnimEntry* parent = &entries[parent_index];
    if (parent->state != ANIM_RUNNING)
    {
        return;
    }
    const uint8_t* descriptor = erb_anim(&g_erb.program, parent->descriptor);
    const uint16_t children = erb_u16(descriptor + ERB_ANIMATION_COUNT_AT);
    switch (descriptor[ERB_ANIMATION_KIND_AT])
    {
        case ERB_ANIMATION_SEQUENCE:
            if (!finished)
            {
                anim_complete(parent_index, false);
            }
            else if (++parent->step < children)
            {
                anim_start_entry(anim_child(parent_index, parent->step));
            }
            else
            {
                anim_complete(parent_index, true);
            }
            break;
        case ERB_ANIMATION_LOOP:
        {
            const uint32_t iterations = erb_u32(descriptor + ERB_ANIMATION_AMOUNT_AT);
            if (!finished)
            {
                anim_complete(parent_index, false);
                break;
            }
            parent->passes++;
            if (iterations != 0u && parent->passes >= iterations)
            {
                anim_complete(parent_index, true);
                break;
            }
            /* A loop of an animated value starts each pass from where the first one did. */
            const uint32_t child = anim_child(parent_index, 0u);
            const uint8_t* child_descriptor = erb_anim(&g_erb.program, entries[child].descriptor);
            const uint16_t target = erb_u16(child_descriptor + ERB_ANIMATION_TARGET_AT);
            if (child_descriptor[ERB_ANIMATION_KIND_AT] <= ERB_ANIMATION_DECAY && target != ERB_NONE
                && erb_slot(&g_erb.program, target)[ERB_SLOT_TYPE_AT] == ERB_TYPE_ANIMATED_VALUE)
            {
                uint32_t handle;
                memcpy(&handle, slot_data(target), sizeof(handle));
                er_animation_value_set((ERAnimationValueHandle)handle, parent->value);
            }
            anim_start_entry(child);
            break;
        }
        default:
            /* Parallel and stagger: done when every child is, and not finished as soon as one stops. A parallel
               stops the rest with it. A stagger's run on, so it stays until they end: `passes` marks one stopped. */
            if (finished)
            {
                if (--parent->step == 0u)
                {
                    anim_complete(parent_index, parent->passes == 0u);
                }
                break;
            }
            if (descriptor[ERB_ANIMATION_KIND_AT] == ERB_ANIMATION_PARALLEL)
            {
                anim_stop_under(parent_index);
                anim_complete(parent_index, false);
                break;
            }
            if (parent->passes == 0u)
            {
                parent->passes = 1u;
                /* Its own delays have nothing left to hold back. */
                for (uint32_t child = parent_index + 1u;
                     child < anim_count() && !entries[child].first && entries[child].state != ANIM_FREE;
                     child++)
                {
                    if (entries[child].parent == parent_index && entries[child].state == ANIM_DELAY)
                    {
                        entries[child].state = ANIM_DONE;
                        parent->step--;
                    }
                }
                /* The tree's function runs now, as not finished; the tree then ends without it. */
                const uint16_t done = parent->done_fn;
                if (parent->parent == ERB_NONE && done != ERB_NONE)
                {
                    const uint16_t generation = parent->generation;
                    parent->done_fn = ERB_NONE;
                    ErbEvent event;
                    memset(&event, 0, sizeof(event));
                    event.function = done;
                    event.kind = ERB_EVENT_CALL;
                    event.finished = false;
                    dispatch(&event);
                    /* The function may have stopped the tree, or started another over it. */
                    if (!g_erb.loaded || g_erb.faulted || parent->generation != generation
                        || parent->state != ANIM_RUNNING)
                    {
                        break;
                    }
                }
            }
            if (--parent->step == 0u)
            {
                anim_complete(parent_index, false);
            }
            break;
    }
}

static void anim_leaf_done(bool finished, void* user_data)
{
    if (!g_erb.loaded)
    {
        return;
    }
    const uintptr_t packed = (uintptr_t)user_data;
    const uint32_t index = ERB_LOW16(packed);
    ErbAnimEntry* entry = &anim_entries()[index];
    if (index < anim_count() && entry->generation == ERB_HIGH16(packed) && entry->state == ANIM_RUNNING)
    {
        anim_complete(index, finished);
    }
}

static void anim_start_entry(uint32_t index)
{
    const ErbProgram* program = &g_erb.program;
    ErbAnimEntry* entries = anim_entries();
    ErbAnimEntry* entry = &entries[index];
    const uint8_t* descriptor = erb_anim(program, entry->descriptor);
    const uint8_t kind = descriptor[ERB_ANIMATION_KIND_AT];
    const uint16_t target = erb_u16(descriptor + ERB_ANIMATION_TARGET_AT);
    const uint16_t children = erb_u16(descriptor + ERB_ANIMATION_COUNT_AT);
    entry->state = ANIM_RUNNING;
    entry->step = 0u;
    entry->passes = 0u;

    if (kind <= ERB_ANIMATION_DECAY)
    {
        if (target == ERB_NONE)
        {
            entry->state = ANIM_DELAY;
            entry->value = (float)erb_u32(descriptor + ERB_ANIMATION_AMOUNT_AT);
            return;
        }
        ERAnimationConfig config;
        memset(&config, 0, sizeof(config));
        config.type = (ERAnimationType)(kind - ERB_ANIMATION_TIMING);
        config.easing = (ERAnimationEasing)descriptor[ERB_ANIMATION_EASING_AT];
        config.duration_ms = erb_u32(descriptor + ERB_ANIMATION_AMOUNT_AT);
        config.delay_ms = erb_u32(descriptor + ERB_ANIMATION_DELAY_MS_AT);
        const float param0 = erb_f32(descriptor + ERB_ANIMATION_PARAM0_AT);
        const float param1 = erb_f32(descriptor + ERB_ANIMATION_PARAM1_AT);
        const float param2 = erb_f32(descriptor + ERB_ANIMATION_PARAM2_AT);
        const float param3 = erb_f32(descriptor + ERB_ANIMATION_PARAM3_AT);
        if (kind == ERB_ANIMATION_SPRING)
        {
            config.stiffness = param0;
            config.damping = param1;
            config.mass = param2;
            config.velocity = param3;
        }
        else if (kind == ERB_ANIMATION_DECAY)
        {
            config.velocity = param0;
            config.deceleration = param1;
        }
        else
        {
            config.bezier_x1 = param0;
            config.bezier_y1 = param1;
            config.bezier_x2 = param2;
            config.bezier_y2 = param3;
        }
        config.loop = (descriptor[ERB_ANIMATION_FLAGS_AT] & ERB_ANIMATION_FLAG_LOOP) != 0u;
        config.loop_reverse = (descriptor[ERB_ANIMATION_FLAGS_AT] & ERB_ANIMATION_FLAG_LOOP_REVERSE) != 0u;
        config.on_complete = anim_leaf_done;
        config.on_complete_user_data = (void*)(uintptr_t)ERB_PACK16(index, entry->generation);

        ERAnimationHandle handle = ER_ANIMATION_HANDLE_INVALID;
        const uint8_t* slot = erb_slot(program, target);
        if (slot[ERB_SLOT_TYPE_AT] == ERB_TYPE_ANIMATED_VALUE)
        {
            uint32_t value;
            memcpy(&value, slot_data(target), sizeof(value));
            handle = er_animation_value_animate((ERAnimationValueHandle)value, entry->value, &config);
        }
        else
        {
            int32_t cells[2];
            memcpy(cells, slot_data(target), sizeof(cells));
            ERNode* node = erb_rt_node(cells);
            if (node)
            {
                handle = er_animation_start(
                    node,
                    (ERAnimationProp)erb_prop_info(erb_u16(descriptor + ERB_ANIMATION_PROP_AT))->animation_prop,
                    entry->value,
                    &config);
            }
            else if (cells[0] != 0 && (program->flags & ERB_FLAG_DEBUG))
            {
                /* An empty handle only means the node isn't built yet; this one outlived its node. */
                erb_rt_fault(ERB_ERROR_STALE_NODE, "a node handle outlived its node", NULL, ERB_NONE, 0u);
                return;
            }
        }
        /* An engine that already called back (a 0 ms animation) has moved the entry on. */
        if (entry->state == ANIM_RUNNING)
        {
            entry->engine = handle;
            if (handle == ER_ANIMATION_HANDLE_INVALID)
            {
                erb_rt_report("animation not started: no node, or the engine's pool is full", ERB_NONE, 0u);
                anim_complete(index, false);
            }
        }
        return;
    }

    if (kind == ERB_ANIMATION_SEQUENCE || kind == ERB_ANIMATION_LOOP)
    {
        const uint32_t first = anim_child(index, 0u);
        if (kind == ERB_ANIMATION_LOOP)
        {
            const uint8_t* child_descriptor = erb_anim(program, entries[first].descriptor);
            const uint16_t child_target = erb_u16(child_descriptor + ERB_ANIMATION_TARGET_AT);
            if (child_descriptor[ERB_ANIMATION_KIND_AT] <= ERB_ANIMATION_DECAY && child_target != ERB_NONE
                && erb_slot(program, child_target)[ERB_SLOT_TYPE_AT] == ERB_TYPE_ANIMATED_VALUE)
            {
                uint32_t handle;
                memcpy(&handle, slot_data(child_target), sizeof(handle));
                entry->value = er_animation_value_get((ERAnimationValueHandle)handle);
            }
        }
        anim_start_entry(first);
        return;
    }

    /* Parallel and stagger: every child at once, a stagger's each n ms after the one before. */
    entry->step = children;
    const uint32_t gap = erb_u32(descriptor + ERB_ANIMATION_AMOUNT_AT);
    for (uint32_t nth = 0; nth < children && entry->state == ANIM_RUNNING; nth++)
    {
        const uint32_t child = anim_child(index, nth);
        if (kind == ERB_ANIMATION_STAGGER && nth > 0u && gap > 0u)
        {
            entries[child].state = ANIM_WAIT;
            entries[child].value = (float)(gap * nth);
        }
        else
        {
            anim_start_entry(child);
        }
    }
}

uint32_t erb_rt_anim_start(uint16_t descriptor, uint16_t done_function, const int32_t* to_cells)
{
    const ErbProgram* program = &g_erb.program;
    /* The tree, root first and each group's children after it, as the verifier walked it. */
    uint32_t size = 1;
    s_tree[0] = descriptor;
    s_tree_parent[0] = TREE_NO_PARENT;
    for (uint32_t index = 0; index < size; index++)
    {
        const uint8_t* anim = erb_anim(program, s_tree[index]);
        if (anim[ERB_ANIMATION_KIND_AT] <= ERB_ANIMATION_DECAY)
        {
            continue;
        }
        for (uint16_t child = 0; child < erb_u16(anim + ERB_ANIMATION_COUNT_AT); child++)
        {
            s_tree[size] = (uint16_t)(erb_u16(anim + ERB_ANIMATION_FIRST_AT) + child);
            s_tree_parent[size] = (uint8_t)index;
            size++;
        }
    }
    /* First fit: a free run of entries as long as the tree. */
    ErbAnimEntry* entries = anim_entries();
    uint32_t block = 0;
    uint32_t run_length = 0;
    for (uint32_t index = 0; index < anim_count() && run_length < size; index++)
    {
        run_length = entries[index].state == ANIM_FREE ? run_length + 1u : 0u;
        block = index + 1u - run_length;
    }
    if (run_length < size)
    {
        return 0u;
    }
    s_anim_generation = (uint16_t)(s_anim_generation == UINT16_MAX ? 1u : s_anim_generation + 1u);
    uint32_t to_index = 0;
    for (uint32_t index = 0; index < size; index++)
    {
        const uint8_t* anim = erb_anim(program, s_tree[index]);
        ErbAnimEntry* entry = &entries[block + index];
        memset(entry, 0, sizeof(*entry));
        entry->descriptor = s_tree[index];
        entry->parent = index ? (uint16_t)(block + s_tree_parent[index]) : ERB_NONE;
        entry->generation = s_anim_generation;
        entry->done_fn = index ? ERB_NONE : done_function;
        entry->first = index == 0u;
        entry->state = ANIM_DONE;
        uint32_t to_bits = erb_u32(anim + ERB_ANIMATION_TO_AT);
        if (anim[ERB_ANIMATION_KIND_AT] <= ERB_ANIMATION_DECAY
            && (anim[ERB_ANIMATION_FLAGS_AT] & ERB_ANIMATION_FLAG_TO_REGISTER) && to_cells)
        {
            to_bits = (uint32_t)to_cells[to_index++];
        }
        memcpy(&entry->value, &to_bits, sizeof(to_bits));
    }
    anim_start_entry(block);
    return ERB_PACK16(block, s_anim_generation);
}

void erb_rt_anim_stop(uint32_t handle)
{
    const uint32_t root = ERB_LOW16(handle);
    ErbAnimEntry* entries = anim_entries();
    if (handle == 0u || root >= anim_count() || !entries[root].first || entries[root].generation != ERB_HIGH16(handle)
        || entries[root].state == ANIM_FREE)
    {
        return;
    }
    /* Mark the tree stopped first, so the callbacks er_animation_stop makes find nothing to move on. */
    uint32_t end = root + 1u;
    while (end < anim_count() && !entries[end].first && entries[end].state != ANIM_FREE)
    {
        end++;
    }
    for (uint32_t index = root; index < end; index++)
    {
        const bool running = entries[index].state == ANIM_RUNNING;
        entries[index].state = ANIM_STOPPED;
        if (running && entries[index].engine != ER_ANIMATION_HANDLE_INVALID)
        {
            er_animation_stop(entries[index].engine);
        }
    }
    entries[root].parent = ERB_NONE;
    anim_complete(root, false);
}

static void tick_anims(uint32_t elapsed_ms)
{
    /* Every wait counts down before any that ran out moves on, so a wait one of them starts waits its full time. */
    const uint32_t count = g_erb.program.regions[ERB_REGION_ANIMATIONS].count;
    ErbAnimEntry* entries = anim_entries();
    for (uint32_t index = 0; index < count; index++)
    {
        ErbAnimEntry* entry = &entries[index];
        if (entry->state != ANIM_DELAY && entry->state != ANIM_WAIT)
        {
            continue;
        }
        entry->value -= (float)elapsed_ms;
        if (entry->value <= 0.0f)
        {
            entry->state = entry->state == ANIM_DELAY ? ANIM_DELAY_DUE : ANIM_WAIT_DUE;
        }
    }
    for (uint32_t index = 0; index < count && g_erb.loaded && !g_erb.faulted; index++)
    {
        ErbAnimEntry* entry = &entries[index];
        if (entry->state == ANIM_DELAY_DUE)
        {
            entry->state = ANIM_RUNNING;
            anim_complete(index, true);
        }
        else if (entry->state == ANIM_WAIT_DUE)
        {
            anim_start_entry(index);
        }
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Loading and teardown
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Hands the engine the package's keyboard, copied into its structs with the strings left in place. */
static void apply_keyboard(void)
{
#if ERUI_ONSCREEN_KEYBOARD
    const ErbProgram* program = &g_erb.program;
    const uint8_t* table = program->keyboard;
    if (!table)
    {
        return;
    }
    const ErbKeyboardTable keyboard = erb_keyboard_table(table);
    const uint16_t font_family = erb_u16(table + ERB_KEYBOARD_FONT_FAMILY_AT);
    for (uint32_t index = 0; index < keyboard.keys; index++)
    {
        const uint8_t* key = keyboard.key_records + index * ERB_KEYBOARD_KEY_SIZE;
        const uint16_t label = erb_u16(key + ERB_KEY_LABEL_AT);
        const uint16_t text = erb_u16(key + ERB_KEY_TEXT_AT);
        s_keyboard_keys[index] = (ERKeyboardKey){
            .label = label == ERB_NONE ? NULL : erb_string(program, label),
            .text = text == ERB_NONE ? NULL : erb_string(program, text),
            .type = key[ERB_KEY_TYPE_AT],
            .layer = key[ERB_KEY_LAYER_AT],
            .span = key[ERB_KEY_SPAN_AT],
            .highlight_layer = key[ERB_KEY_HIGHLIGHT_AT],
            .icon = key[ERB_KEY_ICON_AT],
            .one_shot = key[ERB_KEY_ONE_SHOT_AT],
            .fill_color = erb_u32(key + ERB_KEY_FILL_COLOR_AT),
            .label_color = erb_u32(key + ERB_KEY_LABEL_COLOR_AT),
        };
    }
    for (uint32_t index = 0; index < keyboard.rows; index++)
    {
        const uint8_t* group = keyboard.row_groups + index * ERB_KEYBOARD_GROUP_SIZE;
        s_keyboard_rows[index].keys = &s_keyboard_keys[erb_u16(group + ERB_KEYBOARD_FIRST_AT)];
        s_keyboard_rows[index].count = (uint8_t)erb_u16(group + ERB_KEYBOARD_COUNT_AT);
    }
    for (uint32_t index = 0; index < keyboard.layers; index++)
    {
        const uint8_t* group = keyboard.layer_groups + index * ERB_KEYBOARD_GROUP_SIZE;
        s_keyboard_layers[index].rows = &s_keyboard_rows[erb_u16(group + ERB_KEYBOARD_FIRST_AT)];
        s_keyboard_layers[index].count = (uint8_t)erb_u16(group + ERB_KEYBOARD_COUNT_AT);
    }
    for (uint32_t index = 0; index < keyboard.layouts; index++)
    {
        const uint8_t* group = keyboard.layout_groups + index * ERB_KEYBOARD_GROUP_SIZE;
        s_keyboard_layouts[index].layers = &s_keyboard_layers[erb_u16(group + ERB_KEYBOARD_FIRST_AT)];
        s_keyboard_layouts[index].layer_count = (uint8_t)erb_u16(group + ERB_KEYBOARD_COUNT_AT);
    }
    s_keyboard = (ERKeyboardConfig){
        .layers = keyboard.default_layers ? s_keyboard_layers : NULL,
        .layer_count = (uint8_t)keyboard.default_layers,
        .layouts = keyboard.layouts ? s_keyboard_layouts : NULL,
        .layout_count = (uint8_t)keyboard.layouts,
        .grid_columns = table[ERB_KEYBOARD_GRID_COLUMNS_AT],
        .row_height_px = erb_u16(table + ERB_KEYBOARD_ROW_HEIGHT_AT),
        .key_gap_px = table[ERB_KEYBOARD_KEY_GAP_AT],
        .key_radius_px = table[ERB_KEYBOARD_KEY_RADIUS_AT],
        .font_size_px = erb_u16(table + ERB_KEYBOARD_FONT_SIZE_AT),
        .panel_color = erb_u32(table + ERB_KEYBOARD_PANEL_COLOR_AT),
        .key_color = erb_u32(table + ERB_KEYBOARD_KEY_COLOR_AT),
        .key_active_color = erb_u32(table + ERB_KEYBOARD_KEY_ACTIVE_COLOR_AT),
        .label_color = erb_u32(table + ERB_KEYBOARD_LABEL_COLOR_AT),
        .key_pressed_color = erb_u32(table + ERB_KEYBOARD_KEY_PRESSED_COLOR_AT),
        .key_repeat_delay_ms = erb_u16(table + ERB_KEYBOARD_KEY_REPEAT_DELAY_AT),
        .key_repeat_interval_ms = erb_u16(table + ERB_KEYBOARD_KEY_REPEAT_INTERVAL_AT),
        .font_family = font_family == ERB_NONE ? NULL : erb_string(program, font_family),
        .slide_duration_ms = erb_u16(table + ERB_KEYBOARD_SLIDE_DURATION_AT),
    };
    er_keyboard_set_config(&s_keyboard);
#endif
}

/** @brief Tears the app down: the scene, animations, registered assets, the keyboard, the arena and the queue. */
static void teardown(void)
{
    if (g_erb.loaded)
    {
        g_erb.loaded = false;
        er_reset(); /* nodes, animations, animated values, vectors and input */
        er_set_screen_bounds(0, 0);
        if (g_erb.program.keyboard)
        {
            er_keyboard_set_config(NULL);
        }
        er_image_clear();
        er_font_clear();
        memset(g_erb.arena, 0, g_erb.program.arena_bytes);
    }
    s_root = NULL;
    s_queue_head = 0;
    s_queue_count = 0;
    s_queue_effects = 0;
    s_focus_given = er_node_ref(NULL);
    s_focus_waiting = er_node_ref(NULL);
    g_erb.in_vm = false;
}

/** @brief Stops the app after a fault: tears it down and shows the error (or hands it to the firmware). */
static void stop_faulted(void)
{
    s_fault_pending = false;
    teardown();
    if (g_erb.config.on_fault)
    {
        g_erb.config.on_fault(&g_erb.error, g_erb.config.context);
    }
    else
    {
        erb_show_error(&g_erb.error);
    }
}

/** @brief stop_faulted() for a fault in the running app, which no caller is handed: it is logged first. */
static void handle_fault(void)
{
    if (g_erb.config.log)
    {
        char line[REPORT_LINE_SIZE];
        const int prefix = snprintf(line, sizeof(line), "ERB: fault: ");
        erb_error_message(&g_erb.error, line + prefix, sizeof(line) - (size_t)prefix);
        g_erb.config.log(line, g_erb.config.context);
    }
    stop_faulted();
}

/** @brief Step 8: the arena zeroed, each slot's initial value written, animated values created. */
static ErbStatus init_slots(void)
{
    const ErbProgram* program = &g_erb.program;
    memset(g_erb.arena, 0, program->arena_bytes);
    for (uint32_t index = 0; index < program->slot_count; index++)
    {
        const uint8_t* slot = erb_slot(program, index);
        uint8_t* data = slot_data((uint16_t)index);
        const uint32_t initial_bits = erb_u32(slot + ERB_SLOT_INIT_AT);
        switch (slot[ERB_SLOT_TYPE_AT])
        {
            case ERB_TYPE_INT:
            case ERB_TYPE_BOOL:
            case ERB_TYPE_FLOAT:
            case ERB_TYPE_ENUM:
            case ERB_TYPE_FUNCTION:
                memcpy(data, &initial_bits, sizeof(initial_bits));
                break;
            case ERB_TYPE_INT64:
            case ERB_TYPE_DOUBLE:
                if (initial_bits != UINT32_MAX)
                {
                    memcpy(data, program->const64 + initial_bits * sizeof(uint64_t), 8u);
                }
                break;
            case ERB_TYPE_STRING:
                if (initial_bits != UINT32_MAX)
                {
                    strcpy((char*)data, erb_string(program, initial_bits));
                }
                break;
            case ERB_TYPE_ANIMATED_VALUE:
            {
                float initial_value;
                memcpy(&initial_value, &initial_bits, sizeof(initial_value));
                const uint32_t handle = er_animation_value_create(initial_value);
                if (handle == ER_ANIMATION_VALUE_INVALID)
                {
                    return erb_rt_fault(
                        ERB_ERROR_TOO_BIG, "the engine's animated value pool is full", NULL, ERB_NONE, 0u);
                }
                memcpy(data, &handle, sizeof(handle));
                break;
            }
            default:
                break;
        }
    }
    return ERB_OK;
}

/** @brief Steps 7 to 12: everything after verification. */
static ErbStatus start(const ErbConfig* config)
{
    teardown();
    g_erb.program = s_candidate;
    g_erb.config = *config;
    er_set_log(config->log ? engine_log : NULL, NULL);
    g_erb.arena = (uint8_t*)config->arena;
    g_erb.budget = config->budget ? config->budget : ERB_EVENT_BUDGET;
    g_erb.faulted = false;
    s_fault_pending = false;
    s_reported_count = 0;
    memset(&g_erb.error, 0, sizeof(g_erb.error));
    g_erb.error.function = ERB_NONE;
#if ERB_DEBUG_TRACE_ENTRIES
    s_debug_trace.written = 0u;
    s_debug_trace.writing = 0u;
    s_debug_trace.build_id = g_erb.program.build_id;
    s_debug_trace.panel = g_erb.program.panel;
    s_trace_event_said = false;
#endif
    TRACE(ERB_DEBUG_TRACE_EVENT, ERB_NONE, 0u, ERB_DEBUG_TRACE_LOAD, ERB_NONE);

    /* Step 7: an empty scene with no error screen up, then the asset pack, registered in place. It passed its
     * check-only pass, so this can't fail part way. */
    er_error_screen_hide();
    er_reset();
    er_set_screen_bounds(config->screen_width, config->screen_height);
    er_image_clear();
    er_font_clear();
    const ErbProgram* program = &g_erb.program;
    if (program->assets)
    {
        /* A pack with fonts only verifies with room for them, so no storage means no fonts to place. */
        ErAssetsStorage no_fonts;
        memset(&no_fonts, 0, sizeof(no_fonts));
        const bool loaded = er_assets_load_pack_into(
            program->assets, program->assets_length, config->fonts ? config->fonts : &no_fonts);
        if (!loaded)
        {
            return erb_rt_fault(ERB_ERROR_ASSETS, "registering the checked pack failed", NULL, ERB_NONE, 0u);
        }
    }
    g_erb.loaded = true;
#if ERB_DEBUG_HOOK
    /* A debugger writes its stops for this package before any of its code runs. */
    erb_debug_control.event = ERB_DEBUG_AT_LOAD;
    erb_debug_break();
#endif

    /* Step 8 and 9: the arena, then the boot function, which works out values from the real screen. */
    ErbStatus status = init_slots();
    if (status == ERB_OK && program->boot_function != ERB_NONE)
    {
        status = run(program->boot_function, 0, NULL);
    }
    if (status != ERB_OK)
    {
        return status;
    }

    /* Step 10: the root template. */
    ERNode* root = NULL;
    status = erb_rt_build(program->root_template, NULL, NULL, 0, &root);
    if (status != ERB_OK)
    {
        return status;
    }
    apply_keyboard();

    /* Step 11 and 12: every state-driven prop's first value, the mount effects, then the root. */
    memset(dirty_words(), 0xFF, program->dirty_words * sizeof(uint32_t));
    status = settle();
    if (status != ERB_OK)
    {
        return status;
    }
    er_tree_set_root(root);
    s_root = root;
    while (s_queue_count && !g_erb.faulted)
    {
        ErbEvent next;
        queue_pop(&next);
        status = run_event(&next);
    }
    return g_erb.faulted ? g_erb.error.status : ERB_OK;
}

bool erb_package_assets(
    const void* package, size_t package_bytes, const ErbConfig* config, const void** assets, uint32_t* assets_bytes)
{
    ErContainer container;
    if (!package || !erb_aligned4((uintptr_t)package)
        || er_container_read(package, package_bytes, &container) != ER_CONTAINER_OK
        || er_container_verify(package, &container, config ? config->verify : NULL, config ? config->context : NULL)
               != ER_CONTAINER_OK
        || container.tag_length != sizeof(ERB_TAG) - 1u || memcmp(container.tag, ERB_TAG, sizeof(ERB_TAG) - 1u) != 0)
    {
        return false;
    }
    for (uint32_t index = 0; index < container.section_count; index++)
    {
        const ErContainerSection* section = &container.sections[index];
        if (section->type == ER_SECTION_ASSET_PACK && erb_aligned4((uintptr_t)section->data))
        {
            *assets = section->data;
            *assets_bytes = section->length;
            return true;
        }
    }
    return false;
}

bool erb_load(const void* package, size_t package_bytes, const ErbConfig* config, ErbError* error)
{
    ErbError local;
    ErbError* out = error ? error : &local;
    /* Keeps the debugger's descriptor in a build that drops data nothing reads. */
    (void)*(const volatile uint32_t*)&erb_debug.magic;
    /* A size left at 0 comes from the engine's display, turned by its rotation. */
    ErbConfig sized;
    if (config && (config->screen_width == 0 || config->screen_height == 0))
    {
        int display_width = 0;
        int display_height = 0;
        er_get_display_size(&display_width, &display_height);
        sized = *config;
        sized.screen_width = (uint16_t)display_width;
        sized.screen_height = (uint16_t)display_height;
        config = &sized;
    }
    if (config)
    {
        s_screen_width = config->screen_width;
        s_screen_height = config->screen_height;
    }
    if (!config || !erb_verify(package, package_bytes, config ? config : &g_erb.config, &s_candidate, out))
    {
        if (!config)
        {
            memset(out, 0, sizeof(*out));
            out->status = ERB_ERROR_NO_PACKAGE;
            out->function = ERB_NONE;
        }
        /* The running app, if any, is untouched. */
        g_erb.error = *out;
#if ERB_DEBUG_HOOK
        erb_debug_control.event = ERB_DEBUG_AT_REFUSED;
        erb_debug_break();
#endif
        return false;
    }
    if (start(config) != ERB_OK)
    {
        *out = g_erb.error;
        stop_faulted();
        return false;
    }
    return true;
}

void erb_unload(void)
{
    teardown();
    g_erb.faulted = false;
    s_fault_pending = false;
}

bool erb_running(void)
{
    return g_erb.loaded && !g_erb.faulted;
}

const ErbError* erb_last_error(void)
{
    return &g_erb.error;
}

void erb_tick(uint32_t elapsed_ms)
{
    if (s_debug_halted)
    {
        /* The time measured across a halt is the debugger's, not the app's. */
        s_debug_halted = false;
        elapsed_ms = 0;
    }
    if (g_erb.loaded && !g_erb.faulted)
    {
        /* Animation waits first, then timers. */
        tick_anims(elapsed_ms);
        tick_timers(elapsed_ms);
        if (s_debug_update)
        {
            s_debug_update = false;
            ErbEvent event;
            memset(&event, 0, sizeof(event));
            event.kind = ERB_EVENT_UPDATE;
            dispatch(&event);
        }
    }
    if (s_fault_pending)
    {
        handle_fault();
    }
}

uint32_t erb_next_frame_ms(void)
{
    if (s_fault_pending)
    {
        return 0u;
    }
    uint32_t wait_ms = er_next_frame_ms();
    if (!g_erb.loaded || g_erb.faulted)
    {
        return wait_ms;
    }
    if (s_debug_update)
    {
        return 0u;
    }

    const uint32_t timer_count = g_erb.program.regions[ERB_REGION_TIMERS].count;
    const ErbTimer* timer_table = timers();
    for (uint32_t index = 0; index < timer_count; index++)
    {
        const ErbTimer* timer = &timer_table[index];
        if (!timer->active)
        {
            continue;
        }
        if (timer->remaining_ms <= 0)
        {
            return 0u;
        }
        if ((uint32_t)timer->remaining_ms < wait_ms)
        {
            wait_ms = (uint32_t)timer->remaining_ms;
        }
    }

    const uint32_t entry_count = g_erb.program.regions[ERB_REGION_ANIMATIONS].count;
    const ErbAnimEntry* entries = anim_entries();
    for (uint32_t index = 0; index < entry_count; index++)
    {
        const ErbAnimEntry* entry = &entries[index];
        if (entry->state == ANIM_DELAY_DUE || entry->state == ANIM_WAIT_DUE)
        {
            return 0u;
        }
        if (entry->state != ANIM_DELAY && entry->state != ANIM_WAIT)
        {
            continue;
        }
        if (entry->value <= 0.0f)
        {
            return 0u;
        }
        /* Rounded up: a tick a fraction of a millisecond short would leave the wait unfinished. */
        uint32_t entry_wait_ms = (uint32_t)entry->value;
        if ((float)entry_wait_ms < entry->value)
        {
            entry_wait_ms++;
        }
        if (entry_wait_ms < wait_ms)
        {
            wait_ms = entry_wait_ms;
        }
    }
    return wait_ms;
}

bool erb_set_screen_size(int width, int height)
{
    if (width <= 0 || height <= 0)
    {
        er_get_display_size(&width, &height);
    }
    if (width <= 0 || height <= 0 || width > INT16_MAX || height > INT16_MAX)
    {
        return false;
    }
    if (!erb_running())
    {
        /* An error screen that is up takes the size, as the next one will. */
        s_screen_width = (uint16_t)width;
        s_screen_height = (uint16_t)height;
        er_error_screen_resize(width, height);
        return false;
    }
    if (g_erb.in_vm)
    {
        return false;
    }
    if (width == g_erb.config.screen_width && height == g_erb.config.screen_height)
    {
        return true;
    }
    if (!erb_verify_same_panel(&g_erb.program, (uint16_t)width, (uint16_t)height))
    {
        return false;
    }

    g_erb.config.screen_width = (uint16_t)width;
    g_erb.config.screen_height = (uint16_t)height;
    s_screen_width = (uint16_t)width;
    s_screen_height = (uint16_t)height;
    er_set_screen_bounds(width, height);
    size_root(s_root);
    if (g_erb.program.resize_function != ERB_NONE)
    {
        /* The values worked out from the size, then the update sets what reads them. */
        ErbEvent event;
        memset(&event, 0, sizeof(event));
        event.kind = ERB_EVENT_CALL;
        event.function = g_erb.program.resize_function;
        dispatch(&event);
        if (s_fault_pending)
        {
            handle_fault();
        }
    }
    return erb_running();
}

/*----------------------------------------------------------------------------------------------------------------------
 - Host inputs and the wall clock
 ---------------------------------------------------------------------------------------------------------------------*/

int erb_input_find(const char* name)
{
    if (!g_erb.loaded || !name)
    {
        return -1;
    }
    /* Inputs are sorted by name (checked at load). */
    int low = 0;
    int high = (int)g_erb.program.input_count - 1;
    while (low <= high)
    {
        const int middle = (low + high) / 2;
        const int order =
            strcmp(name, erb_string(&g_erb.program, erb_u16(g_erb.program.inputs + middle * ERB_INPUT_SIZE)));
        if (order == 0)
        {
            return middle;
        }
        if (order < 0)
        {
            high = middle - 1;
        }
        else
        {
            low = middle + 1;
        }
    }
    return -1;
}

/** @brief Writes a host input's slot and runs the update. */
static bool input_set(int input, uint8_t type, const void* value, size_t bytes)
{
    if (!erb_running() || input < 0 || (uint32_t)input >= g_erb.program.input_count)
    {
        return false;
    }
    const uint16_t slot_index = erb_u16(g_erb.program.inputs + (uint32_t)input * ERB_INPUT_SIZE + 2u);
    const uint8_t* slot = erb_slot(&g_erb.program, slot_index);
    if (slot[ERB_SLOT_TYPE_AT] != type)
    {
        return false;
    }
    uint8_t* data = slot_data(slot_index);
#if ERB_DEBUG_TRACE_ENTRIES
    ErbDebugTraceEntry said;
    memset(&said, 0, sizeof(said));
    said.kind = ERB_DEBUG_TRACE_EVENT;
    said.function = ERB_NONE;
    said.subject = ERB_DEBUG_TRACE_INPUT;
    said.row = ERB_NONE;
    said.extra = (uint32_t)input;
    erb_rt_trace(&said);
#endif
    bool changed;
    if (type == ERB_TYPE_STRING)
    {
        const uint16_t capacity = erb_u16(slot + ERB_SLOT_CAP_AT);
        changed = strcmp((const char*)data, (const char*)value) != 0;
        if (changed)
        {
#if ERB_DEBUG_TRACE_ENTRIES
            char before[ERB_TRACE_TEXT_KEPT + 1u];
            erb_rt_trace_keep_text(before, (const char*)data);
#endif
            const size_t length = strlen((const char*)value);
            const size_t take = length < capacity ? length : capacity;
            memcpy(data, value, take);
            data[take] = '\0';
#if ERB_DEBUG_TRACE_ENTRIES
            /* What the state holds now, cut at its cap. */
            erb_rt_trace_text(slot_index, ERB_NONE, 0u, before, (const char*)data);
#endif
        }
    }
    else
    {
        changed = memcmp(data, value, bytes) != 0;
#if ERB_DEBUG_TRACE_ENTRIES
        if (changed)
        {
            erb_rt_trace_state(slot_index, ERB_NONE, 0u, 0u, data, value, (uint32_t)bytes);
        }
#endif
        memcpy(data, value, bytes);
    }
    if (changed && (slot[ERB_SLOT_FLAGS_AT] & ERB_SLOT_TRACKED))
    {
        erb_rt_set_dirty(erb_u16(slot + ERB_SLOT_DIRTY_BIT_AT));
    }
    ErbEvent event;
    memset(&event, 0, sizeof(event));
    event.kind = ERB_EVENT_UPDATE;
#if ERB_DEBUG_TRACE_ENTRIES
    s_trace_event_said = true;
#endif
    dispatch(&event);
#if ERB_DEBUG_TRACE_ENTRIES
    s_trace_event_said = false;
#endif
    if (s_fault_pending && !g_erb.in_vm)
    {
        handle_fault();
    }
    return true;
}

bool erb_input_set_int(int input, int32_t value)
{
    return input_set(input, ERB_TYPE_INT, &value, sizeof(value));
}

bool erb_input_set_bool(int input, bool value)
{
    const int32_t cell = value ? 1 : 0;
    return input_set(input, ERB_TYPE_BOOL, &cell, sizeof(cell));
}

bool erb_input_set_float(int input, float value)
{
    return input_set(input, ERB_TYPE_FLOAT, &value, sizeof(value));
}

bool erb_input_set_string(int input, const char* value)
{
    return value && input_set(input, ERB_TYPE_STRING, value, 0u);
}

/*----------------------------------------------------------------------------------------------------------------------
 - Native events
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief Posts an event, once the caller has checked the runtime can take it. */
static bool post_native(int native, const int32_t* arguments)
{
    if (native < 0 || (uint32_t)native >= g_erb.config.native_count)
    {
        return false;
    }
    const ErbNative* event = &g_erb.config.natives[native];
    ErbNativeCodes codes;
    if (event->callback || !erb_native_codes(event->signature, &codes) || event->signature[0] != 'v')
    {
        return false;
    }
    const size_t params = strlen(codes.params);
    if (params && !arguments)
    {
        return false;
    }

    /* The C cells into the handler's registers, a record's fields one by one: a bool is 0 or 1, an int64 starts on an
     * even register, and a string is read in place. */
    int32_t registers[3u * ERB_NATIVE_MAX_PARAMETERS] = {0};
    uint32_t cell = 0;
    uint32_t register_index = 0;
    for (size_t param = 0; param < params; param++)
    {
        register_index = erb_native_register(codes.params[param], register_index);
        switch (codes.params[param])
        {
            case 'b':
                registers[register_index++] = arguments[cell++] != 0;
                break;
            case 's':
                registers[register_index++] =
                    arguments[cell] > 0 ? (int32_t)(ERB_STRING_NATIVE | (uint32_t)arguments[cell]) : 0;
                cell++;
                break;
            case 'l':
                registers[register_index++] = arguments[cell++];
                registers[register_index++] = arguments[cell++];
                break;
            default:
                registers[register_index++] = arguments[cell++];
                break;
        }
    }

    /* Every handler runs before the update, as one event. A handler runs each subscriber whose component is mounted. */
    ErbStatus status = ERB_OK;
    bool ran = false;
    for (uint32_t index = 0; index < g_erb.program.native_event_count && status == ERB_OK; index++)
    {
        const uint8_t* record = g_erb.program.native_events + index * ERB_NATIVE_EVENT_SIZE;
        if (g_erb.program.event_natives[index] != (uint16_t)native
            || erb_u16(record + ERB_NATIVE_EVENT_FUNCTION_AT) == ERB_NONE)
        {
            continue;
        }
        memset(&g_erb.event, 0, sizeof(g_erb.event));
        /* One post is one event: the first subscriber's handler starts it, and the others run inside it. */
        TRACE(ran ? ERB_DEBUG_TRACE_SUBSCRIBER : ERB_DEBUG_TRACE_EVENT,
              erb_u16(record + ERB_NATIVE_EVENT_FUNCTION_AT),
              0u,
              ran ? 0u : ERB_DEBUG_TRACE_HANDLER,
              ERB_NONE);
        g_erb.in_vm = true;
        status = erb_vm_run(erb_u16(record + ERB_NATIVE_EVENT_FUNCTION_AT), registers, NULL);
        g_erb.in_vm = false;
        ran = true;
    }
    if (ran && status == ERB_OK)
    {
        ErbEvent update;
        memset(&update, 0, sizeof(update));
        update.kind = ERB_EVENT_UPDATE;
#if ERB_DEBUG_TRACE_ENTRIES
        /* The first handler's entry starts the update's event. */
        s_trace_event_said = true;
#endif
        dispatch(&update);
#if ERB_DEBUG_TRACE_ENTRIES
        s_trace_event_said = false;
#endif
    }
    if (s_fault_pending && !g_erb.in_vm)
    {
        handle_fault();
    }
    return true;
}

bool erb_native_post(int native, const int32_t* arguments)
{
    /* From inside a native call, the call's strings are still held; it lets go of the post's with its own. */
    if (g_erb.in_vm)
    {
        return false;
    }
    const bool posted = erb_running() && post_native(native, arguments);
    erb_native_texts_release(0);
    return posted;
}

/** @brief Works out everything the date reaches again, after the clock or the time zone moved. */
static void update_for_date(void)
{
    if (!erb_running())
    {
        return;
    }
    /* Whatever reads the date may have changed, so every state-driven prop is worked out again. */
    memset(dirty_words(), 0xFF, g_erb.program.dirty_words * sizeof(uint32_t));
    ErbEvent event;
    memset(&event, 0, sizeof(event));
    event.kind = ERB_EVENT_UPDATE;
    dispatch(&event);
    if (s_fault_pending && !g_erb.in_vm)
    {
        handle_fault();
    }
}

void erb_set_wall_clock(int64_t epoch_ms)
{
    g_erb.wall_clock_base = epoch_ms;
    g_erb.wall_clock_set_ms = er_now_ms64();
    update_for_date();
}

void erb_set_time_zone(int32_t offset_minutes)
{
    if (offset_minutes == g_erb.time_zone_minutes)
    {
        return;
    }
    g_erb.time_zone_minutes = offset_minutes;
    update_for_date();
}

void erb_seed_random(uint32_t seed)
{
    /* The generator would stay at 0, so a 0 seed becomes 1. */
    g_erb.random_state = seed ? seed : 1u;
}

/*----------------------------------------------------------------------------------------------------------------------
 - The error screen
 ---------------------------------------------------------------------------------------------------------------------*/

void erb_show_error(const ErbError* error)
{
    erb_show_error_hint(error, NULL);
}

void erb_show_error_hint(const ErbError* error, const char* hint)
{
    char reason[ERROR_LINE_SIZE];
    char amounts[ERROR_LINE_SIZE];
    char location[ERROR_LINE_SIZE];
    error_reason(error, reason, sizeof(reason));
    error_amounts(error, amounts, sizeof(amounts));
    error_location(error, location, sizeof(location));
    const ERErrorScreen screen = {
        .title = error->status < ERB_ERROR_BUDGET || error->status == ERB_ERROR_OTHER_ASSETS ? ERROR_TITLE_LOAD
                                                                                             : ERROR_TITLE_RUN,
        .reason = reason,
        .amounts = amounts,
        .location = location,
        .hint = hint,
        .detail = error->detail,
    };
    er_error_screen_show(s_screen_width, s_screen_height, &screen);
}
