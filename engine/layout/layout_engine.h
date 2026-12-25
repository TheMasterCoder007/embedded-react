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

#ifndef EMBEDDED_REACT_LAYOUT_ENGINE_H
#define EMBEDDED_REACT_LAYOUT_ENGINE_H

#include "er_node_internal.h"

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Runs the Yoga-compatible flexbox layout pass on the subtree rooted at root_tag.
 *
 * Recursively resolves all flex-grow, flex-shrink, wrapping, alignment, justify-content,
 * and absolute-position constraints, writing computed x/y/width/height into each node's
 * ERLayoutRect. The root node is given screen origin (0, 0).
 *
 * @param[in] root_tag  Tag of the root node to start the layout pass from.
 * @param[in] width     Width allocated to the root node in pixels.
 * @param[in] height    Height allocated to the root node in pixels.
 */
void er_layout_compute(uint16_t root_tag, int16_t width, int16_t height);

/**
 * @brief Re-solves the subtree rooted at tag inside the box it already has.
 *
 * Only for a node er_layout_solve_root() returned: its box is still the one a whole pass would give it.
 *
 * @param[in] tag  Tag of the node whose children to lay out again.
 */
void er_layout_compute_subtree(uint16_t tag);

/**
 * @brief Finds the nearest node, at or above the given one, whose box cannot change with what is inside it.
 *
 * A change at or below the given node moves nothing outside the returned node, so laying that
 * subtree out again in its current box gives what a whole pass would.
 *
 * @param[in] node  Node the change is at. For a change to a node's own style, pass its parent.
 *
 * @return The node to re-solve from. A node with no parent is returned when nothing nearer qualifies.
 */
ERNode* er_layout_solve_root(ERNode* node);

/**
 * @brief Drops the measurements kept for a tag, for a new node that takes the slot.
 *
 * @param[in] tag  Tag of the node.
 */
void er_layout_forget_node(uint16_t tag);

/**
 * @brief Narrows each subtree to re-solve to the lowest node, from its change up, that still measures as it did.
 *
 * A parent sizes a child from what the child measures at the widths it offers it. A node between a
 * change and its root that measures now what it measured the last time its parent asked takes the same
 * box again, so nothing outside it moves: a figure that changes inside a card re-solves the card and
 * not the page. A node with no earlier measurement to compare with is passed over.
 *
 * @param[in,out] roots    For each change, what er_layout_solve_root() returned; receives the node to re-solve from.
 * @param[in]     origins  For each change, the node it is at: at or below its root, or ER_INVALID_TAG to leave the root.
 * @param[in]     count    Number of changes.
 */
void er_layout_settle_roots(uint16_t* roots, const uint16_t* origins, uint8_t count);

#endif
