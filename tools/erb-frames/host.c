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
 * The headless frame host: the Flow B runtime loading a package, or, given a .js bundle, Flow A's QuickJS runtime
 * running it. It renders through the software backend into a framebuffer in RAM, runs scripted taps, and writes the
 * final frame, so packages/embedded-react/test/erb-frames/erb-frames.mts can compare it with a golden image.
 *
 *   erb-frames <out.raw> <width> <height> <package.erpkg | app.js> [taps [settle_ms [no-storage]]]
 *
 * taps is "x,y x,y ...": each is a press and release, with a 16 ms tick after each half. "x,y>x2,y2" is a drag
 * instead: a press at x,y, DRAG_STEPS moves to x2,y2 with a tick after each, and a release there. "x,y>x2,y2/N"
 * takes N moves, for a drag slower or faster than that. "x,y_" is a press that is never released. "~N" runs the app
 * for N ms. "#" starts a count of the pixels repainted from there to the final frame, printed as "damage N".
 * "%" starts a count of the drawings built and replayed from the vector cache, printed as "vector N built, N replayed".
 * "^" starts a count of the layout passes run from there to the final frame, printed as "layout N".
 * "@WxH" gives the running app a new screen size, and the frame is then that size. The frame is written as width *
 * height ARGB8888 words, little-endian, after the taps and a settle of settle_ms (SETTLE_MS when it is left out), so a
 * scenario can take its frame in the middle of an animation. Both flows get the same probe native module, which the
 * native-calls and native-events scenarios call. Its events are posted at the start of a frame, as a board's frame loop
 * posts them. Both also get the storage module an app's saved data is kept in, here in RAM, unless "no-storage" is
 * given. "!restart" loads the app again, as a power cycle does: what is stored stays.
 */

#include "er_host.h"
#include "er_perf.h"
#include "er_runtime.h"
#include "er_scene.h"
#include "erb_runtime.h"
#include "font_registry.h"
#include "probe_module.h"
#include "software_backend.h"
#include "storage_ram.h"
#include "vector.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/** @brief Each tick, in ms, as a 60 Hz display loop runs. */
#define FRAME_MS 16u

/** @brief The moves a drag takes from its press to its release. */
#define DRAG_STEPS 8

/** @brief How long the app runs after the last tap before the frame is taken, unless the scenario says. */
#define SETTLE_MS 500u

/** @brief Date.now() as the app sees it, so a run doesn't depend on the host's clock. */
#define WALL_CLOCK_MS 1767225600000LL

/** @brief The time zone the app's Date getters read in: one with a half hour, so the minutes move too. */
#define TIME_ZONE_MINUTES 330

/** @brief The finger every tap and drag uses. */
#define TOUCH_FINGER 0

/** @brief Room for an error's message. */
#define ERROR_MESSAGE_BYTES 256

/** @brief A package's alignment in memory, as a board places it. */
#define PACKAGE_ALIGNMENT 4u

/** @brief Exit codes: the app failed, or the host couldn't run it. */
#define EXIT_APP_FAILED 1
#define EXIT_HOST_FAILED 2

/** @brief The firmware's arena. */
#define ARENA_BYTES (64u * 1024u)
static uint32_t s_arena[ARENA_BYTES / sizeof(uint32_t)];

/** @brief The app is a Flow A bundle rather than a Flow B package. */
static bool s_flow_a;

/** @brief The app's size, which an "@WxH" changes. */
static int s_width;
static int s_height;

/** @brief An "@WxH" the app didn't take. */
static bool s_resize_refused;

/** @brief The app, kept for a "!restart". */
static const uint32_t* s_app;
static size_t s_app_bytes;

/** @brief A Flow A bundle's asset pack, "<app>.pack" beside it, or NULL when it has none. */
static uint32_t* s_asset_pack;
static size_t s_asset_pack_bytes;

/** @brief Room for a path. */
#define PATH_BYTES 1024

/** @brief The fonts an app may import, one for each family at each size: all the engine holds. */
#define APP_FONTS (FONT_REGISTRY_MAX * FONT_FAMILY_MAX_SIZES)
static ERBitmapFont s_fonts[APP_FONTS];
static ErAssetsStorage s_font_storage = {.fonts = s_fonts, .font_count = APP_FONTS};

/** @brief The firmware has no storage module. */
static bool s_no_storage;

/** @brief A "!restart" that didn't load the app again. */
static bool s_restart_failed;

/*----------------------------------------------------------------------------------------------------------------------
 - The probe module, which the native-calls, native-events, native-strings and native-records scenarios call. It packs
 - with probe_module.h, generated from the scenarios' fixtures/native-probe-module.ts
 ---------------------------------------------------------------------------------------------------------------------*/

/** @brief The probe's events, by their index in s_natives. */
#define PROBE_DONE 9
#define PROBE_IDLE 10
#define PROBE_NAMED 15
#define PROBE_LOCATED 19

static int32_t s_probe_count;
static float s_probe_stored;
static int32_t s_probe_refused;
static bool s_probe_pending;
static int32_t s_probe_pending_value;
static bool s_probe_announced;
static int32_t s_probe_announced_id;
static bool s_probe_locating;
static int32_t s_probe_locating_id;

/** @brief Posts one of the probe's events through the flow that runs the app. */
static bool probe_post(int native, const int32_t* arguments)
{
    return s_flow_a ? er_runtime_native_post(native, arguments) : erb_native_post(native, arguments);
}

/** @brief Posts done with the pending value, its half and whether it is even, once it is taken. */
static void probe_post_done(void)
{
    if (!s_probe_pending)
    {
        return;
    }
    int32_t values[PROBE_DONE_ARG_CELLS];
    values[PROBE_DONE_ARG_VALUE] = s_probe_pending_value;
    erb_native_set_float(&values[PROBE_DONE_ARG_HALF], (float)s_probe_pending_value / 2.0f);
    values[PROBE_DONE_ARG_EVEN] = s_probe_pending_value % 2 == 0;
    if (probe_post(PROBE_DONE, values))
    {
        s_probe_pending = false;
    }
    else
    {
        s_probe_refused++;
    }
}

/** @brief Posts named with the announced id's name and stamp, once it is taken. */
static void probe_post_named(void)
{
    if (!s_probe_announced)
    {
        return;
    }
    static char name[32];
    snprintf(name, sizeof(name), "probe-%d", (int)s_probe_announced_id);
    int32_t values[PROBE_NAMED_ARG_CELLS];
    values[PROBE_NAMED_ARG_NAME] = erb_native_text(name);
    erb_native_set_int64(&values[PROBE_NAMED_ARG_STAMP], 5000000000LL + s_probe_announced_id);
    if (probe_post(PROBE_NAMED, values))
    {
        s_probe_announced = false;
    }
}

/** @brief fix(id), its label written into @p label: "fix-<id>", the id, 6000000000 plus it, half of it and minus a
 *         quarter, and whether it is even. */
static ProbeFix probe_fix_of(int32_t id, char* label, size_t label_size)
{
    snprintf(label, label_size, "fix-%d", (int)id);
    const ProbeFix fix = {
        .label = label,
        .id = id,
        .at = 6000000000LL + id,
        .place = {.lat = (float)id / 2.0f, .lon = -(float)id / 4.0f},
        .ok = id % 2 == 0,
    };
    return fix;
}

/** @brief Posts located with fix(id) and the point (id, 2 * id), once it is taken. */
static void probe_post_located(void)
{
    if (!s_probe_locating)
    {
        return;
    }
    char label[24];
    int32_t values[PROBE_LOCATED_ARG_CELLS];
    const ProbeFix where = probe_fix_of(s_probe_locating_id, label, sizeof(label));
    const ProbePoint from = {.x = s_probe_locating_id, .y = 2 * s_probe_locating_id};
    probe_fix_pack(&values[PROBE_LOCATED_ARG_WHERE], &where);
    probe_point_pack(&values[PROBE_LOCATED_ARG_FROM], &from);
    if (probe_post(PROBE_LOCATED, values))
    {
        s_probe_locating = false;
    }
}

static bool probe_add(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = arguments[0] + arguments[1];
    return true;
}

static bool probe_half(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    erb_native_set_float(result, (float)arguments[0] / 2.0f);
    return true;
}

static bool probe_even(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = arguments[0] % 2 == 0;
    return true;
}

static bool probe_flip(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = !arguments[0];
    return true;
}

static bool probe_next(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;
    *result = ++s_probe_count;
    return true;
}

static bool probe_store(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    s_probe_stored = erb_native_float(arguments[0]);
    return true;
}

static bool probe_stored(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;
    erb_native_set_float(result, s_probe_stored);
    return true;
}

/** @brief Posts done on the next frame. The post from inside this call is refused, since the app's code runs. */
static bool probe_start(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    s_probe_pending = true;
    s_probe_pending_value = arguments[0];
    probe_post_done();
    return true;
}

static bool probe_refused(const int32_t* arguments, int32_t* result, void* context)
{
    (void)arguments;
    (void)context;
    *result = s_probe_refused;
    return true;
}

static bool probe_greet(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    static char greeting[64];
    snprintf(greeting, sizeof(greeting), "hi %s", erb_native_string(arguments[0]));
    *result = erb_native_text(greeting);
    return true;
}

static bool probe_length(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    *result = (int32_t)strlen(erb_native_string(arguments[0]));
    return true;
}

static bool probe_shift(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    erb_native_set_int64(result,
                         erb_native_int64(&arguments[PROBE_SHIFT_ARG_STAMP])
                             + (int64_t)arguments[PROBE_SHIFT_ARG_SECONDS] * 1000);
    return true;
}

/** @brief Posts named on the next frame. */
static bool probe_announce(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    s_probe_announced = true;
    s_probe_announced_id = arguments[0];
    return true;
}

/** @brief The point, step to the right and twice the step down. */
static bool probe_move(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    const ProbePoint from = probe_point_unpack(&arguments[PROBE_MOVE_ARG_FROM]);
    const int32_t step = arguments[PROBE_MOVE_ARG_STEP];
    const ProbePoint moved = {.x = from.x + step, .y = from.y + 2 * step};
    probe_point_pack(result, &moved);
    return true;
}

static bool probe_fix(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    /* Held until the call returns, as a result's text must be. */
    static char label[24];
    const ProbeFix fix = probe_fix_of(arguments[PROBE_FIX_ARG_ID], label, sizeof(label));
    probe_fix_pack(result, &fix);
    return true;
}

/** @brief Posts located on the next frame. */
static bool probe_locate(const int32_t* arguments, int32_t* result, void* context)
{
    (void)result;
    (void)context;
    s_probe_locating = true;
    s_probe_locating_id = arguments[0];
    return true;
}

/* The storage module is last, so that a firmware without it leaves its entries off. */
static const ErbNative s_natives[] = {
    {PROBE_ADD_ENTRY, probe_add},
    {PROBE_HALF_ENTRY, probe_half},
    {PROBE_EVEN_ENTRY, probe_even},
    {PROBE_FLIP_ENTRY, probe_flip},
    {PROBE_NEXT_ENTRY, probe_next},
    {PROBE_STORE_ENTRY, probe_store},
    {PROBE_STORED_ENTRY, probe_stored},
    {PROBE_START_ENTRY, probe_start},
    {PROBE_REFUSED_ENTRY, probe_refused},
    [PROBE_DONE] = {PROBE_DONE_ENTRY, NULL},
    [PROBE_IDLE] = {PROBE_IDLE_ENTRY, NULL},
    {PROBE_GREET_ENTRY, probe_greet},
    {PROBE_LENGTH_ENTRY, probe_length},
    {PROBE_SHIFT_ENTRY, probe_shift},
    {PROBE_ANNOUNCE_ENTRY, probe_announce},
    [PROBE_NAMED] = {PROBE_NAMED_ENTRY, NULL},
    {PROBE_MOVE_ENTRY, probe_move},
    {PROBE_FIX_ENTRY, probe_fix},
    {PROBE_LOCATE_ENTRY, probe_locate},
    [PROBE_LOCATED] = {PROBE_LOCATED_ENTRY, NULL},
    STORAGE_RAM_NATIVES,
};

/** @brief How many natives the firmware has. */
static size_t native_count(void)
{
    return sizeof(s_natives) / sizeof(s_natives[0]) - (s_no_storage ? STORAGE_RAM_NATIVE_COUNT : 0u);
}

static void log_line(const char* line, void* context)
{
    (void)context;
    fprintf(stderr, "ERB: %s\n", line);
}

/** @brief Reads a file into a 4-aligned buffer, as a board places a package, with a NUL after it for a bundle. */
static uint32_t* read_package(const char* path, size_t* package_bytes)
{
    FILE* file = fopen(path, "rb");
    if (!file)
    {
        return NULL;
    }
    fseek(file, 0, SEEK_END);
    const long length = ftell(file);
    fseek(file, 0, SEEK_SET);
    uint32_t* words = calloc(((size_t)length + PACKAGE_ALIGNMENT) & ~(size_t)(PACKAGE_ALIGNMENT - 1u), 1);
    if (words && fread(words, 1, (size_t)length, file) != (size_t)length)
    {
        free(words);
        words = NULL;
    }
    fclose(file);
    *package_bytes = (size_t)length;
    return words;
}

/** @brief True once the taps ask for the damage count. */
static bool s_damage_counted;
/** @brief The pixels repainted since then. */
static uint32_t s_damage_pixels;

/** @brief True once the taps ask for the vector cache's counts. */
static bool s_vector_counted;

/** @brief True once the taps ask for the layout pass count. */
static bool s_layout_counted;
/** @brief The engine's layout pass count when they asked. */
static uint32_t s_layout_passes_before;

/** @brief One frame: the probe's events, the engine's clock and animations, the app's timers, then a commit. */
static void frame(void)
{
    er_perf_frame_begin();
    probe_post_done();
    probe_post_named();
    probe_post_located();
    probe_post(PROBE_IDLE, NULL);
    er_tick(FRAME_MS);
    if (s_flow_a)
    {
        er_runtime_pump();
    }
    else
    {
        erb_tick(FRAME_MS);
    }
    er_commit();
    er_perf_frame_end();
    ERPerfFrame perf_frame;
    if (s_damage_counted && er_perf_get_last(&perf_frame))
    {
        s_damage_pixels += perf_frame.dirty_pixels;
    }
}

/** @brief Gives the framebuffer and the running app a new size. */
static void resize(int width, int height)
{
    if (!er_software_backend_resize(width, height)
        || !(s_flow_a ? er_runtime_set_screen_size(width, height) : erb_set_screen_size(width, height)))
    {
        s_resize_refused = true;
        return;
    }
    s_width = width;
    s_height = height;
    frame();
}

/** @brief Sets the wall clock on the running app, as a board that learns the time after the load does. */
static void set_clock(void)
{
    if (s_flow_a)
    {
        er_runtime_set_wall_clock(WALL_CLOCK_MS);
    }
    else
    {
        erb_set_wall_clock(WALL_CLOCK_MS);
    }
    frame();
}

static void restart(void);

/** @brief A key step's name in a tap script, and what it does. */
typedef struct
{
    const char* name;
    bool activates;
    ERFocusMove move;
} FocusStep;

static const FocusStep FOCUS_STEPS[] = {
    {"!next", false, ER_FOCUS_NEXT},
    {"!previous", false, ER_FOCUS_PREVIOUS},
    {"!up", false, ER_FOCUS_UP},
    {"!down", false, ER_FOCUS_DOWN},
    {"!left", false, ER_FOCUS_LEFT},
    {"!right", false, ER_FOCUS_RIGHT},
    {"!press", true, ER_FOCUS_NEXT},
};

/** @brief Runs the key step a script is at, and moves past it. @return true when it was at one. */
static bool focus_step(const char** cursor)
{
    const char* at = *cursor;
    while (*at == ' ')
    {
        at++;
    }
    for (size_t index = 0; index < sizeof(FOCUS_STEPS) / sizeof(FOCUS_STEPS[0]); index++)
    {
        const FocusStep* step = &FOCUS_STEPS[index];
        const size_t length = strlen(step->name);
        if (strncmp(at, step->name, length) == 0 && (at[length] == ' ' || at[length] == '\0'))
        {
            if (step->activates)
            {
                er_focus_activate();
            }
            else
            {
                er_focus_move(step->move);
            }
            *cursor = at + length;
            return true;
        }
    }
    return false;
}

/** @brief Runs the taps, drags, holds, resizes, counts, clock sets and restarts in @p taps ("x,y x,y>x2,y2 x,y_ @WxH
 * !clock !restart ..."). */
static void run_taps(const char* taps)
{
    const char* cursor = taps;
    while (*cursor)
    {
        int x;
        int y;
        int characters_read;
        if (sscanf(cursor, " @%dx%d%n", &x, &y, &characters_read) == 2)
        {
            cursor += characters_read;
            resize(x, y);
            continue;
        }
        if (sscanf(cursor, " ~%d%n", &x, &characters_read) == 1)
        {
            cursor += characters_read;
            for (int elapsed_ms = 0; elapsed_ms < x; elapsed_ms += (int)FRAME_MS)
            {
                frame();
            }
            continue;
        }
        characters_read = 0;
        if (sscanf(cursor, " #%n", &characters_read) == 0 && characters_read)
        {
            cursor += characters_read;
            s_damage_counted = true;
            s_damage_pixels = 0;
            continue;
        }
        characters_read = 0;
        if (sscanf(cursor, " %%%n", &characters_read) == 0 && characters_read)
        {
            cursor += characters_read;
            s_vector_counted = true;
            er_vector_cache_stats_reset();
            continue;
        }
        characters_read = 0;
        if (sscanf(cursor, " ^%n", &characters_read) == 0 && characters_read)
        {
            cursor += characters_read;
            s_layout_counted = true;
            s_layout_passes_before = er_layout_pass_count();
            continue;
        }
        if (focus_step(&cursor))
        {
            frame();
            continue;
        }
        characters_read = 0;
        if (sscanf(cursor, " !restart%n", &characters_read) == 0 && characters_read)
        {
            cursor += characters_read;
            restart();
            continue;
        }
        characters_read = 0;
        if (sscanf(cursor, " !clock%n", &characters_read) == 0 && characters_read)
        {
            cursor += characters_read;
            set_clock();
            continue;
        }
        if (sscanf(cursor, " %d,%d%n", &x, &y, &characters_read) != 2)
        {
            break;
        }
        cursor += characters_read;
        int end_x = x;
        int end_y = y;
        const bool drag = sscanf(cursor, ">%d,%d%n", &end_x, &end_y, &characters_read) == 2;
        int steps = DRAG_STEPS;
        if (drag)
        {
            cursor += characters_read;
            if (sscanf(cursor, "/%d%n", &steps, &characters_read) == 1)
            {
                cursor += characters_read;
            }
            if (steps < 1)
            {
                steps = 1;
            }
        }
        const bool hold = !drag && *cursor == '_';
        if (hold)
        {
            cursor++;
        }
        er_touch(TOUCH_FINGER, ER_TOUCH_DOWN, x, y);
        frame();
        if (hold)
        {
            continue;
        }
        for (int step = 1; drag && step <= steps; step++)
        {
            er_touch(TOUCH_FINGER, ER_TOUCH_MOVE, x + (end_x - x) * step / steps, y + (end_y - y) * step / steps);
            frame();
        }
        er_touch(TOUCH_FINGER, ER_TOUCH_UP, end_x, end_y);
        frame();
    }
}

/** @brief Lets the app settle after its taps. */
static void settle(uint32_t settle_ms)
{
    for (uint32_t elapsed_ms = 0; elapsed_ms < settle_ms; elapsed_ms += FRAME_MS)
    {
        frame();
    }
}

/** @brief Loads the Flow B package. @return 0, or an exit code. */
static int load_flow_b(void)
{
    erb_set_wall_clock(WALL_CLOCK_MS);
    erb_set_time_zone(TIME_ZONE_MINUTES);
    const ErbConfig config = {
        .arena = s_arena,
        .arena_bytes = sizeof(s_arena),
        .screen_width = (uint16_t)s_width,
        .screen_height = (uint16_t)s_height,
        .natives = s_natives,
        .native_count = native_count(),
        .fonts = &s_font_storage,
        .log = log_line,
    };
    ErbError error;
    if (!erb_load(s_app, s_app_bytes, &config, &error))
    {
        char message[ERROR_MESSAGE_BYTES];
        erb_error_message(&error, message, sizeof(message));
        fprintf(stderr, "the package didn't load: %s\n", message);
        return EXIT_APP_FAILED;
    }
    return 0;
}

/** @brief Loads the Flow A bundle into the runtime. @return 0, or an exit code. */
static int load_flow_a(void)
{
    er_runtime_set_wall_clock(WALL_CLOCK_MS);
    er_runtime_set_time_zone(TIME_ZONE_MINUTES);
    if (s_asset_pack && !er_assets_load_pack(s_asset_pack, s_asset_pack_bytes))
    {
        fprintf(stderr, "the asset pack didn't load\n");
        return EXIT_APP_FAILED;
    }
    if (!er_runtime_load_source((const char*)s_app, s_app_bytes, "app.js"))
    {
        fprintf(stderr, "the bundle didn't load: %s\n", er_runtime_last_error());
        return EXIT_APP_FAILED;
    }
    if (!er_runtime_check_app_registered())
    {
        fprintf(stderr, "the bundle registered no app\n");
        return EXIT_APP_FAILED;
    }
    return 0;
}

/** @brief Loads the app again, as a power cycle does. What the storage module holds stays. */
static void restart(void)
{
    bool loaded;
    if (s_flow_a)
    {
        loaded = er_runtime_reset() && load_flow_a() == 0;
    }
    else
    {
        erb_unload();
        loaded = load_flow_b() == 0;
    }
    if (!loaded)
    {
        s_restart_failed = true;
        return;
    }
    frame();
}

/** @brief Loads a Flow B package and runs it. @return 0, or an exit code. */
static int run_flow_b(const char* taps, uint32_t settle_ms)
{
    const int status = load_flow_b();
    if (status != 0)
    {
        return status;
    }

    er_commit();
    run_taps(taps);
    settle(settle_ms);
    if (!erb_running())
    {
        char message[ERROR_MESSAGE_BYTES];
        erb_error_message(erb_last_error(), message, sizeof(message));
        fprintf(stderr, "the app stopped: %s\n", message);
        return EXIT_APP_FAILED;
    }
    return 0;
}

/** @brief Runs a Flow A bundle. @return 0, or an exit code. */
static int run_flow_a(const char* taps, uint32_t settle_ms)
{
    const ErRuntimeConfig config = {
        .screen_width = s_width,
        .screen_height = s_height,
        .natives = s_natives,
        .native_count = native_count(),
    };
    if (!er_runtime_init(&config))
    {
        fprintf(stderr, "can't start QuickJS\n");
        return EXIT_HOST_FAILED;
    }
    const int status = load_flow_a();
    if (status != 0)
    {
        return status;
    }

    er_commit();
    run_taps(taps);
    settle(settle_ms);
    if (er_runtime_last_error()[0])
    {
        fprintf(stderr, "the app stopped: %s\n", er_runtime_last_error());
        return EXIT_APP_FAILED;
    }
    return 0;
}

int main(int argc, char** argv)
{
    if (argc < 5)
    {
        fprintf(stderr,
                "usage: %s <out.raw> <width> <height> <package | app.js> [taps [settle_ms [no-storage]]]\n",
                argv[0]);
        return EXIT_HOST_FAILED;
    }
    const char* frame_path = argv[1];
    const int width = atoi(argv[2]);
    const int height = atoi(argv[3]);
    const char* taps = argc > 5 ? argv[5] : "";
    const uint32_t settle_ms = argc > 6 ? (uint32_t)atoi(argv[6]) : SETTLE_MS;
    s_no_storage = argc > 7 && strcmp(argv[7], "no-storage") == 0;
    if (!er_software_backend_init(width, height))
    {
        fprintf(stderr, "can't make a %dx%d framebuffer\n", width, height);
        return EXIT_HOST_FAILED;
    }

    size_t package_bytes = 0;
    uint32_t* package = read_package(argv[4], &package_bytes);
    if (!package)
    {
        fprintf(stderr, "can't read %s\n", argv[4]);
        return EXIT_HOST_FAILED;
    }
    const size_t path_length = strlen(argv[4]);
    s_flow_a = path_length > 3 && strcmp(argv[4] + path_length - 3, ".js") == 0;
    if (s_flow_a)
    {
        char pack_path[PATH_BYTES];
        snprintf(pack_path, sizeof(pack_path), "%s.pack", argv[4]);
        s_asset_pack = read_package(pack_path, &s_asset_pack_bytes);
    }
    s_width = width;
    s_height = height;
    s_app = package;
    s_app_bytes = package_bytes;
    const int status = s_flow_a ? run_flow_a(taps, settle_ms) : run_flow_b(taps, settle_ms);
    if (status == EXIT_HOST_FAILED)
    {
        return status;
    }
    if (status == 0 && s_resize_refused)
    {
        fprintf(stderr, "the app didn't take a new size\n");
        return EXIT_APP_FAILED;
    }
    if (status == 0 && s_restart_failed)
    {
        fprintf(stderr, "the app didn't load again\n");
        return EXIT_APP_FAILED;
    }

    if (status != 0)
    {
        /* A stopped app's frame is its error screen. */
        er_commit();
    }
    FILE* frame_file = fopen(frame_path, "wb");
    if (!frame_file)
    {
        fprintf(stderr, "can't write %s\n", frame_path);
        return EXIT_HOST_FAILED;
    }
    fwrite(er_software_framebuffer(), sizeof(uint32_t), (size_t)s_width * (size_t)s_height, frame_file);
    fclose(frame_file);
    if (s_damage_counted)
    {
        printf("damage %u\n", (unsigned)s_damage_pixels);
    }
    if (s_layout_counted)
    {
        printf("layout %u\n", (unsigned)(er_layout_pass_count() - s_layout_passes_before));
    }
    if (s_vector_counted)
    {
        printf("vector %u built, %u replayed\n", (unsigned)er_vector_cache_builds(), (unsigned)er_vector_cache_hits());
    }
    return status;
}
