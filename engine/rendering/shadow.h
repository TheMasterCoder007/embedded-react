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

#ifndef EMBEDDED_REACT_SHADOW_H
#define EMBEDDED_REACT_SHADOW_H

#include "er_node_internal.h"

#ifdef __cplusplus
extern "C"
{
#endif

    /*----------------------------------------------------------------------------------------------------------------------
     - Functions: Public
     ---------------------------------------------------------------------------------------------------------------------*/

    /**
     * @brief Renders a box shadow behind a View-type node.
     *
     * The shadow is blended directly into the current render destination before the node's
     * own background is drawn, so it appears underneath the node.  A two-pass separable box
     * blur (horizontal then vertical) approximates a soft Gaussian shadow.  The blur radius
     * is automatically clamped so the working buffer stays within ERUI_SCRATCH_WIDTH ×
     * ERUI_SCRATCH_HEIGHT pixels.  When the node is larger than the scratch buffer the shadow is
     * silently skipped.
     *
     * When ERUI_SHADOWS is 0 this function compiles to a no-op and adds zero code size.
     *
     * @param[in] view_props  View props carrying shadow_color, shadow_offset_x, shadow_offset_y,
     *                shadow_opacity, shadow_radius, and elevation.
     * @param[in] x       Node left edge in framebuffer pixels (after any translate transform).
     * @param[in] y       Node top edge in framebuffer pixels (after any translate transform).
     * @param[in] width   Node width in pixels.
     * @param[in] height  Node height in pixels.
     */
    void er_shadow_render(const ERViewProps* view_props, int x, int y, int width, int height);

    /**
     * @brief How far a view's shadow paints past its box, on any side.
     *
     * @param[in] view_props  View props carrying the shadow props and elevation.
     *
     * @return Reach in pixels; 0 when the view casts no shadow or ERUI_SHADOWS is 0.
     */
    int er_shadow_reach(const ERViewProps* view_props);

#ifdef __cplusplus
}
#endif

#endif /* EMBEDDED_REACT_SHADOW_H */
