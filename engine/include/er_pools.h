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

#ifndef EMBEDDED_REACT_ER_POOLS_H
#define EMBEDDED_REACT_ER_POOLS_H

/*----------------------------------------------------------------------------------------------------------------------
 - The engine's pool sizes, chosen by a build profile.
 *
 * A build defines exactly one profile, and gets that profile's size for every pool it doesn't set itself:
 *
 *   ERUI_PROFILE_MCU=1        no external RAM (RP2040, a plain ESP32)
 *   ERUI_PROFILE_MCU_PSRAM=1  external RAM for the big pools (ESP32-S3, ESP32-P4, an STM32 with SDRAM)
 *   ERUI_PROFILE_DESKTOP=1    the simulators, Linux and Raspberry Pi-class boards
 *
 * The engine CMake takes ERUI_PROFILE=MCU|MCU_PSRAM|DESKTOP and defines the matching macro. Any pool flag set
 * on the command line wins over its profile's value. Feature flags (shadows, gradients, transforms) are not
 * part of a profile.
 ---------------------------------------------------------------------------------------------------------------------*/

#if defined(ERUI_PROFILE_MCU) + defined(ERUI_PROFILE_MCU_PSRAM) + defined(ERUI_PROFILE_DESKTOP) != 1
#error                                                                                                                 \
    "Define exactly one engine profile: ERUI_PROFILE_MCU, ERUI_PROFILE_MCU_PSRAM or ERUI_PROFILE_DESKTOP (CMake: -DERUI_PROFILE=MCU|MCU_PSRAM|DESKTOP)"
#endif

#if defined(ERUI_PROFILE_MCU)

#ifndef ERUI_MAX_NODES
#define ERUI_MAX_NODES 32
#endif
/* TextInput nodes at once: each holds its text, 256 B. */
#ifndef ERUI_MAX_TEXT_INPUTS
#define ERUI_MAX_TEXT_INPUTS 2
#endif
#ifndef ERUI_MAX_OPACITY_DEPTH
#define ERUI_MAX_OPACITY_DEPTH 1
#endif
#ifndef ERUI_SCRATCH_WIDTH
#define ERUI_SCRATCH_WIDTH 8
#endif
#ifndef ERUI_SCRATCH_HEIGHT
#define ERUI_SCRATCH_HEIGHT 8
#endif
#ifndef ERUI_MAX_IMAGE_ROW_PIXELS
#define ERUI_MAX_IMAGE_ROW_PIXELS 240
#endif
#ifndef ERUI_MAX_IMAGE_REGISTRY
#define ERUI_MAX_IMAGE_REGISTRY 8U
#endif
#ifndef ERUI_MAX_DAMAGE_RECTS
#define ERUI_MAX_DAMAGE_RECTS 4
#endif
#ifndef ERUI_MAX_ANIMATIONS
#define ERUI_MAX_ANIMATIONS 16
#endif
#ifndef ERUI_MAX_ANIMATION_VALUES
#define ERUI_MAX_ANIMATION_VALUES 8
#endif
#ifndef ERUI_MAX_ANIMATION_GROUPS
#define ERUI_MAX_ANIMATION_GROUPS 4
#endif
#ifndef ERUI_MAX_VALUE_BINDINGS
#define ERUI_MAX_VALUE_BINDINGS 4
#endif
/* Imported font families, and the sizes of each: families x (36 + 4 x sizes) B. */
#ifndef ERUI_MAX_FONT_FAMILIES
#define ERUI_MAX_FONT_FAMILIES 8
#endif
#ifndef ERUI_MAX_FONT_SIZES
#define ERUI_MAX_FONT_SIZES 16
#endif
#ifndef ERUI_FONT_POOL_BYTES
#define ERUI_FONT_POOL_BYTES 0
#endif
#ifndef ERUI_MAX_VECTOR_NODES
#define ERUI_MAX_VECTOR_NODES 2
#endif
#ifndef ERUI_MAX_VECTOR_POINTS
#define ERUI_MAX_VECTOR_POINTS 256
#endif
#ifndef ERUI_MAX_VECTOR_SUBPATHS
#define ERUI_MAX_VECTOR_SUBPATHS 8
#endif
#ifndef ERUI_MAX_VECTOR_EDGES
#define ERUI_MAX_VECTOR_EDGES 512
#endif
#ifndef ERUI_MAX_VECTOR_ROW
#define ERUI_MAX_VECTOR_ROW 240
#endif
#ifndef ERUI_VECTOR_MASK_EDGES
#define ERUI_VECTOR_MASK_EDGES 64
#endif
#ifndef ERUI_MAX_VECTOR_TAPE
#define ERUI_MAX_VECTOR_TAPE 256
#endif
#ifndef ERUI_MAX_VECTOR_PAINTS
#define ERUI_MAX_VECTOR_PAINTS 16
#endif
#ifndef ERUI_MAX_VECTOR_GRADIENTS
#define ERUI_MAX_VECTOR_GRADIENTS 2
#endif
/* 0 compiles the vector cache out: each cached node costs about 85 KB, plus its coverage runs. */
#ifndef ERUI_VECTOR_CACHE_NODES
#define ERUI_VECTOR_CACHE_NODES 0
#endif
/* Coverage runs kept per cached node; 0 keeps edges only. */
#ifndef ERUI_VECTOR_CACHE_RUN_BYTES
#define ERUI_VECTOR_CACHE_RUN_BYTES 0
#endif

#elif defined(ERUI_PROFILE_MCU_PSRAM)

#ifndef ERUI_MAX_NODES
#define ERUI_MAX_NODES 512
#endif
#ifndef ERUI_MAX_TEXT_INPUTS
#define ERUI_MAX_TEXT_INPUTS 8
#endif
#ifndef ERUI_MAX_OPACITY_DEPTH
#define ERUI_MAX_OPACITY_DEPTH 2
#endif
/* Screen-wide strips 10 rows tall, and a transform source for widgets up to 240 square. */
#ifndef ERUI_SCRATCH_WIDTH
#define ERUI_SCRATCH_WIDTH 800
#endif
#ifndef ERUI_SCRATCH_HEIGHT
#define ERUI_SCRATCH_HEIGHT 240
#endif
#ifndef ERUI_SCRATCH_BAND_HEIGHT
#define ERUI_SCRATCH_BAND_HEIGHT 10
#endif
#ifndef ERUI_TRANSFORM_WIDTH
#define ERUI_TRANSFORM_WIDTH 240
#endif
#ifndef ERUI_TRANSFORM_HEIGHT
#define ERUI_TRANSFORM_HEIGHT 240
#endif
#ifndef ERUI_MAX_IMAGE_ROW_PIXELS
#define ERUI_MAX_IMAGE_ROW_PIXELS 800
#endif
#ifndef ERUI_MAX_IMAGE_REGISTRY
#define ERUI_MAX_IMAGE_REGISTRY 128U
#endif
#ifndef ERUI_MAX_DAMAGE_RECTS
#define ERUI_MAX_DAMAGE_RECTS 16
#endif
#ifndef ERUI_MAX_ANIMATIONS
#define ERUI_MAX_ANIMATIONS 64
#endif
#ifndef ERUI_MAX_ANIMATION_VALUES
#define ERUI_MAX_ANIMATION_VALUES 16
#endif
#ifndef ERUI_MAX_ANIMATION_GROUPS
#define ERUI_MAX_ANIMATION_GROUPS 8
#endif
#ifndef ERUI_MAX_VALUE_BINDINGS
#define ERUI_MAX_VALUE_BINDINGS 4
#endif
#ifndef ERUI_MAX_FONT_FAMILIES
#define ERUI_MAX_FONT_FAMILIES 16
#endif
#ifndef ERUI_MAX_FONT_SIZES
#define ERUI_MAX_FONT_SIZES 64
#endif
#ifndef ERUI_FONT_POOL_BYTES
#define ERUI_FONT_POOL_BYTES 0
#endif
#ifndef ERUI_MAX_VECTOR_NODES
#define ERUI_MAX_VECTOR_NODES 8
#endif
#ifndef ERUI_MAX_VECTOR_POINTS
#define ERUI_MAX_VECTOR_POINTS 2048
#endif
#ifndef ERUI_MAX_VECTOR_SUBPATHS
#define ERUI_MAX_VECTOR_SUBPATHS 256
#endif
#ifndef ERUI_MAX_VECTOR_EDGES
#define ERUI_MAX_VECTOR_EDGES 2048
#endif
#ifndef ERUI_MAX_VECTOR_ROW
#define ERUI_MAX_VECTOR_ROW 1024
#endif
#ifndef ERUI_VECTOR_MASK_EDGES
#define ERUI_VECTOR_MASK_EDGES 512
#endif
#ifndef ERUI_MAX_VECTOR_TAPE
#define ERUI_MAX_VECTOR_TAPE 1024
#endif
#ifndef ERUI_MAX_VECTOR_PAINTS
#define ERUI_MAX_VECTOR_PAINTS 16
#endif
#ifndef ERUI_MAX_VECTOR_GRADIENTS
#define ERUI_MAX_VECTOR_GRADIENTS 8
#endif
#ifndef ERUI_VECTOR_CACHE_NODES
#define ERUI_VECTOR_CACHE_NODES 2
#endif
#ifndef ERUI_VECTOR_CACHE_RUN_BYTES
#define ERUI_VECTOR_CACHE_RUN_BYTES 49152
#endif

#else /* ERUI_PROFILE_DESKTOP */

#ifndef ERUI_MAX_NODES
#define ERUI_MAX_NODES 1024
#endif
#ifndef ERUI_MAX_TEXT_INPUTS
#define ERUI_MAX_TEXT_INPUTS 32
#endif
#ifndef ERUI_MAX_OPACITY_DEPTH
#define ERUI_MAX_OPACITY_DEPTH 8
#endif
#ifndef ERUI_SCRATCH_WIDTH
#define ERUI_SCRATCH_WIDTH 512
#endif
#ifndef ERUI_SCRATCH_HEIGHT
#define ERUI_SCRATCH_HEIGHT 512
#endif
#ifndef ERUI_MAX_IMAGE_ROW_PIXELS
#define ERUI_MAX_IMAGE_ROW_PIXELS 4096
#endif
#ifndef ERUI_MAX_IMAGE_REGISTRY
#define ERUI_MAX_IMAGE_REGISTRY 128U
#endif
#ifndef ERUI_MAX_DAMAGE_RECTS
#define ERUI_MAX_DAMAGE_RECTS 16
#endif
#ifndef ERUI_MAX_ANIMATIONS
#define ERUI_MAX_ANIMATIONS 64
#endif
#ifndef ERUI_MAX_ANIMATION_VALUES
#define ERUI_MAX_ANIMATION_VALUES 64
#endif
#ifndef ERUI_MAX_ANIMATION_GROUPS
#define ERUI_MAX_ANIMATION_GROUPS 8
#endif
#ifndef ERUI_MAX_VALUE_BINDINGS
#define ERUI_MAX_VALUE_BINDINGS 16
#endif
#ifndef ERUI_MAX_FONT_FAMILIES
#define ERUI_MAX_FONT_FAMILIES 32
#endif
#ifndef ERUI_MAX_FONT_SIZES
#define ERUI_MAX_FONT_SIZES 128
#endif
#ifndef ERUI_FONT_POOL_BYTES
#define ERUI_FONT_POOL_BYTES 1048576
#endif
#ifndef ERUI_MAX_VECTOR_NODES
#define ERUI_MAX_VECTOR_NODES 64
#endif
#ifndef ERUI_MAX_VECTOR_POINTS
#define ERUI_MAX_VECTOR_POINTS 4096
#endif
#ifndef ERUI_MAX_VECTOR_SUBPATHS
#define ERUI_MAX_VECTOR_SUBPATHS 1024
#endif
#ifndef ERUI_MAX_VECTOR_EDGES
#define ERUI_MAX_VECTOR_EDGES 4096
#endif
#ifndef ERUI_MAX_VECTOR_ROW
#define ERUI_MAX_VECTOR_ROW 4096
#endif
#ifndef ERUI_VECTOR_MASK_EDGES
#define ERUI_VECTOR_MASK_EDGES 512
#endif
/* A vector node's paints stay under 256, which a Flow B paint index can address. */
#ifndef ERUI_MAX_VECTOR_TAPE
#define ERUI_MAX_VECTOR_TAPE 8192
#endif
#ifndef ERUI_MAX_VECTOR_PAINTS
#define ERUI_MAX_VECTOR_PAINTS 128
#endif
#ifndef ERUI_MAX_VECTOR_GRADIENTS
#define ERUI_MAX_VECTOR_GRADIENTS 128
#endif
#ifndef ERUI_VECTOR_CACHE_NODES
#define ERUI_VECTOR_CACHE_NODES 2
#endif
#ifndef ERUI_VECTOR_CACHE_RUN_BYTES
#define ERUI_VECTOR_CACHE_RUN_BYTES 49152
#endif

#endif

/* Sizes a profile leaves out follow the scratch size. */
#ifndef ERUI_SCRATCH_BAND_HEIGHT
#define ERUI_SCRATCH_BAND_HEIGHT ERUI_SCRATCH_HEIGHT
#endif
#ifndef ERUI_TRANSFORM_WIDTH
#define ERUI_TRANSFORM_WIDTH ERUI_SCRATCH_WIDTH
#endif
#ifndef ERUI_TRANSFORM_HEIGHT
#define ERUI_TRANSFORM_HEIGHT ERUI_SCRATCH_HEIGHT
#endif

#endif
