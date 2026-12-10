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

#ifndef EMBEDDED_REACT_ER_LIMITS_H
#define EMBEDDED_REACT_ER_LIMITS_H

/*----------------------------------------------------------------------------------------------------------------------
 - Build-time pool and buffer sizes that more than one module must agree on.
 *
 * Their values come from the build's profile, in er_pools.h (included through er_scene.h). They are listed
 * here because the modules that read them index the SAME arrays: a value set per-file would drift silently
 * the moment one copy is bumped.
 *
 * - ERUI_MAX_NODES: the node pool (scene/compositor.c), the layout scratch arrays (layout/layout_engine.c) and
 *   the hit-test walks (scene/hit_test.c) all index nodes by tag over the same range.
 * - ERUI_SCRATCH_WIDTH / _HEIGHT: the opacity-composite scratch (rendering/scratch_pool.c owns it), the widest
 *   node that can be captured offscreen; rendering/shadow.c and rendering/transform.c size their working
 *   buffers to match and refuse anything larger.
 * - ERUI_SCRATCH_BAND_HEIGHT: the strip height; smaller trades RAM for extra banded passes over a tall subtree.
 * - ERUI_MAX_OPACITY_DEPTH: nested offscreen-composite layers the scratch pool holds at once.
 * - ERUI_TRANSFORM_WIDTH / _HEIGHT: the transform source, the largest node that can rotate or scale.
 * - ERUI_MAX_IMAGE_ROW_PIXELS: the row buffer rendering/image_scaler.c and rendering/gradient.c assemble one
 *   row in; both draw a wider row a buffer at a time, so it sizes scratch memory and not what can be drawn.
 *
 * Every width is in the app's (logical) frame, which is the panel's height on a panel mounted at 90 or 270.
 ---------------------------------------------------------------------------------------------------------------------*/

#include "er_scene.h"

/**
 * @brief How far from the origin a recorded paint or damage rect reaches, in pixels.
 *
 * A node's last paint rect and a vector node's dirty rect are kept in int16 fields. A rect is half-open,
 * [x, x + w), and each of its edges is clipped to ±ER_PAINT_RECT_MAX (clip_rect_axis() in scene/compositor.c), so
 * the widest is 32766 wide, from -16383 to 16383: it still holds every screen, and its width still fits an int16,
 * where edges clipped to ±32767 would allow 65534. Shared by the transformed-box clip (rendering/transform.c)
 * and every rect scene/compositor.c records: a node's last paint, with its shadow bleed, and a vector dirty
 * rect. Fixed by that storage, so not a build knob.
 */
#define ER_PAINT_RECT_MAX 16383

#endif
