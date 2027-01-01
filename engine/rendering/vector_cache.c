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
 * Per-node EDGE CACHE for ER_NODE_VECTOR nodes — the pool ERUI_VECTOR_CACHE_NODES sizes. A static
 * <Svg> that keeps getting repainted (a moving sibling's damage rect crossing it, or the same damage
 * replayed into each buffer of a multi-buffer display) used to re-parse, re-flatten and re-stroke its
 * whole tape every time; this pool keeps the finished edge lists so those repaints go straight to the
 * scanline rasterize. vector.c records into and replays from these entries (er_vector_render_slot);
 * this file owns only the storage, the (slot, detail) keying and the LRU.
 *
 * A separate translation unit — like vector_store.c — so a target can place the pool independently of
 * vector.c's hot scratch. NOTE the trade-off is different from the store's: cached edges are read in
 * the rasterizer's per-scanline crossing loop during a replay, so placing this pool in far memory
 * (e.g. ESP32 PSRAM) trades some replay speed for internal RAM. That is usually still a large win over
 * re-tessellating, but a target with the internal RAM to spare should keep this pool there.
 *
 * Footprint: ERUI_VECTOR_CACHE_NODES x (ERUI_VECTOR_CACHE_EDGES x sizeof(ERVecEdge)
 *            + ERUI_VECTOR_CACHE_PASSES x sizeof(ERVecPass) + ERUI_VECTOR_CACHE_RUN_BYTES); zero when
 *            ERUI_VECTOR_CACHE_NODES=0.
 *
 * Invalidation is eager and lives with the store's mutators: er_vector_store()/er_vector_free() call
 * er_vector_cache_invalidate_slot(), er_vector_reset() calls er_vector_cache_reset(). An entry is
 * additionally keyed on its detail: 0 for screen-space edges, or a transformed node's flattening detail, whose
 * edges stay in layout space and take the matrix on replay. The node origin is not part of the key: an entry
 * records the origin its edges were built at, and replay moves the drawing from there.
 */

#include "vector_cache.h" /* the entry layout + pool-size tunables (shared with vector.c only) */

#include <stdbool.h>

#if ERUI_VECTOR_CACHE_NODES > 0

static ERVecCache s_entries[ERUI_VECTOR_CACHE_NODES];

/**
 * @brief Per-storage-slot promotion state for the two-touch rule (see er_vector_cache_begin in
 *        vector.h): a key must MISS once and come back unchanged before a recording is allowed, so an
 *        animated node — whose tape update invalidates this state every frame — never pays the
 *        record-mode geometry build. `blocked` latches a recording that overflowed the entry: the
 *        node's geometry does not fit, so stop re-trying every frame until the slot is re-stored.
 */
typedef struct
{
    bool armed;        /**< A previous render already missed on this detail and no store has intervened since. */
    bool blocked;      /**< Geometry overflowed the entry; do not record again for this tape. */
    bool ahead_unused; /**< An entry recorded ahead was dropped by a store before a render used it. */
    int detail;
} VecCachePending;

static VecCachePending s_pending[ERUI_MAX_VECTOR_NODES > 0 ? ERUI_MAX_VECTOR_NODES : 1];

static uint32_t s_tick;             /* LRU clock: bumped on every hit/claim */
static uint32_t s_hits, s_builds;   /* stats for tests + tuning */
static ERVecCache* s_recording = 0; /* entry claimed by an in-flight recording (at most one) */

/** @brief Marks every entry empty on first use — .bss zeroing leaves slot 0, which is a real slot. */
static void ensure_init(void)
{
    static bool done = false;
    if (done)
        return;
    done = true;
    for (int entry_index = 0; entry_index < ERUI_VECTOR_CACHE_NODES; entry_index++)
        s_entries[entry_index].slot = -1;
}

/** @brief The entry currently caching @p slot, valid or not (NULL when none). */
static ERVecCache* entry_for_slot(int slot)
{
    for (int entry_index = 0; entry_index < ERUI_VECTOR_CACHE_NODES; entry_index++)
        if (s_entries[entry_index].slot == slot)
            return &s_entries[entry_index];
    return 0;
}

const ERVecCache* er_vector_cache_lookup(int slot, int detail)
{
    if (slot < 0)
        return 0;
    ensure_init();
    ERVecCache* entry = entry_for_slot(slot);
    if (entry && entry->valid && entry->detail == detail)
    {
        entry->stamp = ++s_tick;
        entry->ahead = false;
        s_hits++;
        return entry;
    }
    return 0;
}

ERVecCache* er_vector_cache_begin(int slot, int origin_x, int origin_y, int detail)
{
    if (slot < 0 || slot >= ERUI_MAX_VECTOR_NODES || s_recording)
        return 0;
    ensure_init();
    VecCachePending* pending = &s_pending[slot];
    if (pending->blocked)
        return 0;
    if (!pending->armed || pending->detail != detail)
    {
        /* First touch of this key: arm it and decline. Recording is only granted on the NEXT render —
         * if the tape changes in between, the store's invalidate disarms, so an animated node (whose
         * tape updates every frame) never reaches a recording. This is the two-touch promotion. */
        pending->armed = true;
        pending->detail = detail;
        return 0;
    }

    /* Prefer the entry already tied to this slot (it is stale), then an empty one, then evict LRU. */
    ERVecCache* entry = entry_for_slot(slot);
    if (!entry)
        entry = entry_for_slot(-1);
    if (!entry)
    {
        entry = &s_entries[0];
        for (int entry_index = 1; entry_index < ERUI_VECTOR_CACHE_NODES; entry_index++)
            if (s_entries[entry_index].stamp < entry->stamp)
                entry = &s_entries[entry_index];
    }
    entry->slot = slot;
    entry->valid = false;
    entry->origin_x = origin_x;
    entry->origin_y = origin_y;
    entry->detail = detail;
    entry->stamp = ++s_tick;
    entry->pass_count = 0;
    entry->edge_count = 0;
    entry->runs_tried = false;
    entry->runs_open = false;
    entry->runs_pass = 0;
    entry->run_bytes = 0;
    entry->ahead = false;
    pending->ahead_unused = false; /* static by the usual rule */
    s_recording = entry;
    return entry;
}

ERVecCache* er_vector_cache_begin_ahead(int slot, int origin_x, int origin_y)
{
    if (slot < 0 || slot >= ERUI_MAX_VECTOR_NODES || s_recording)
        return 0;
    ensure_init();
    VecCachePending* pending = &s_pending[slot];
    if (pending->blocked || pending->ahead_unused || entry_for_slot(slot) || !entry_for_slot(-1))
        return 0;
    pending->armed = true;
    pending->detail = 0;
    ERVecCache* entry = er_vector_cache_begin(slot, origin_x, origin_y, 0);
    if (entry)
    {
        entry->stamp = 0; /* older than any entry a render has used */
        entry->ahead = true;
    }
    return entry;
}

ERVecCache* er_vector_cache_peek(int slot)
{
    if (slot < 0)
        return 0;
    ensure_init();
    ERVecCache* entry = entry_for_slot(slot);
    return (entry && entry->valid && entry->detail == 0) ? entry : 0;
}

void er_vector_cache_finish(ERVecCache* entry, bool success)
{
    if (!entry)
        return;
    if (entry == s_recording)
        s_recording = 0;
    if (success)
    {
        entry->valid = true;
        s_builds++;
        return;
    }
    /* The geometry did not fit (or the build truncated): free the entry and stop re-trying this tape —
     * a recording that always fails would otherwise add its full-geometry build to every frame. A
     * re-store of the slot clears the block (the new tape may fit). */
    if (entry->slot >= 0 && entry->slot < ERUI_MAX_VECTOR_NODES)
    {
        s_pending[entry->slot].armed = false;
        s_pending[entry->slot].blocked = true;
    }
    entry->slot = -1;
    entry->valid = false;
    entry->stamp = 0; /* evict first */
}

void er_vector_cache_invalidate_slot(int slot)
{
    if (slot < 0)
        return;
    ensure_init();
    ERVecCache* entry = entry_for_slot(slot);
    /* A drawing that changes between pauses is recorded ahead once, not after every change. */
    const bool ahead_unused = entry && entry->valid && entry->ahead;
    if (entry)
    {
        entry->slot = -1;
        entry->valid = false;
        entry->stamp = 0;
        if (entry == s_recording)
            s_recording = 0;
    }
    if (slot < ERUI_MAX_VECTOR_NODES)
    {
        s_pending[slot].armed = false;
        s_pending[slot].blocked = false;
        if (ahead_unused)
            s_pending[slot].ahead_unused = true;
    }
}

void er_vector_cache_free_slot(int slot)
{
    er_vector_cache_invalidate_slot(slot);
    if (slot >= 0 && slot < ERUI_MAX_VECTOR_NODES)
        s_pending[slot].ahead_unused = false;
}

void er_vector_cache_reset(void)
{
    ensure_init();
    for (int entry_index = 0; entry_index < ERUI_VECTOR_CACHE_NODES; entry_index++)
    {
        s_entries[entry_index].slot = -1;
        s_entries[entry_index].valid = false;
        s_entries[entry_index].stamp = 0;
    }
    for (int entry_index = 0; entry_index < ERUI_MAX_VECTOR_NODES; entry_index++)
    {
        s_pending[entry_index].armed = false;
        s_pending[entry_index].blocked = false;
        s_pending[entry_index].ahead_unused = false;
    }
    s_recording = 0;
    /* Stats are per process (like the warn-once latches), not per scene: not cleared here. */
}

uint32_t er_vector_cache_hits(void)
{
    return s_hits;
}

uint32_t er_vector_cache_builds(void)
{
    return s_builds;
}

void er_vector_cache_stats_reset(void)
{
    s_hits = 0;
    s_builds = 0;
}

#else /* ERUI_VECTOR_CACHE_NODES == 0 — no pool, no state; every call is a cheap no-op */

const ERVecCache* er_vector_cache_lookup(int slot, int detail)
{
    (void)slot;
    (void)detail;
    return 0;
}

ERVecCache* er_vector_cache_begin(int slot, int origin_x, int origin_y, int detail)
{
    (void)slot;
    (void)origin_x;
    (void)origin_y;
    (void)detail;
    return 0;
}

ERVecCache* er_vector_cache_begin_ahead(int slot, int origin_x, int origin_y)
{
    (void)slot;
    (void)origin_x;
    (void)origin_y;
    return 0;
}

ERVecCache* er_vector_cache_peek(int slot)
{
    (void)slot;
    return 0;
}

void er_vector_cache_finish(ERVecCache* entry, bool success)
{
    (void)entry;
    (void)success;
}

void er_vector_cache_invalidate_slot(int slot)
{
    (void)slot;
}

void er_vector_cache_free_slot(int slot)
{
    (void)slot;
}

void er_vector_cache_reset(void)
{
}

uint32_t er_vector_cache_hits(void)
{
    return 0;
}

uint32_t er_vector_cache_builds(void)
{
    return 0;
}

void er_vector_cache_stats_reset(void)
{
}

#endif /* ERUI_VECTOR_CACHE_NODES > 0 */
