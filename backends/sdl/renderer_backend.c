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

#include "er_host.h"
#include "er_scene.h"
#include "sdl_backend.h"
#include <SDL2/SDL.h>
#include <stdlib.h>

/*----------------------------------------------------------------------------------------------------------------------
 - Configuration
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Banded rendering (desktop mirror of the no-full-framebuffer path).
 *
 * When ER_BACKEND_BANDED is set the backend advertises a band height to the engine, which then renders each
 * commit's damage region in horizontal strips through a small band texture — exactly as a RAM-constrained
 * LCD backend does — instead of compositing into a full persistent framebuffer. The persistent `framebuffer`
 * texture stands in for the panel's own GRAM: it retains the pixels outside the strips. This lets the
 * engine's banded driver be validated on desktop with screenshots. 0 = classic full-framebuffer path.
 */
#ifndef ER_BACKEND_BANDED
#define ER_BACKEND_BANDED 0
#endif

/** @brief Rows per band buffer when ER_BACKEND_BANDED is enabled. */
#ifndef ER_BACKEND_BANDED_ROWS
#define ER_BACKEND_BANDED_ROWS 40
#endif

/** @brief Full scale of an 8-bit color channel; as a color or alpha mod it leaves a texture unchanged. */
#define CHANNEL_MAX 255

/** @brief An alpha of this value is fully opaque. */
#define ALPHA_OPAQUE 255

/** @brief The dirty-rect overlay's outline color (yellow). */
#define DIRTY_OVERLAY_RED 255
#define DIRTY_OVERLAY_GREEN 220
#define DIRTY_OVERLAY_BLUE 0

/** @brief Dirty rects a rotated present asks for; more collapse to their bounds. */
#define PRESENT_RECTS_MAX 16

/** @brief Bytes per ARGB8888 pixel. */
#define BYTES_PER_PIXEL 4

/** @brief A quarter turn in degrees, for SDL_RenderCopyEx() to show the panel as it is mounted. */
#define MOUNT_ANGLE_QUARTER 90.0

/*----------------------------------------------------------------------------------------------------------------------
 - Types: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Internal state for the SDL2 render backend.
 */
typedef struct
{
    SDL_Renderer* renderer;            /**< SDL2 renderer owned by the caller. */
    SDL_Texture* framebuffer;          /**< Render-target texture used as a persistent framebuffer. */
    SDL_Texture* scratch;              /**< Streaming ARGB8888 texture for copy/blend ops. */
    SDL_Texture* scratch565;           /**< Streaming RGB565 texture for opaque native-format blits. */
    int scratch_width;                 /**< Width of the scratch texture in pixels. */
    int scratch_height;                /**< Height of the scratch texture in pixels. */
    SDL_BlendMode premultiplied_blend; /**< Custom blend mode for premultiplied ARGB sources. */
    ERDisplayRotation rotation;        /**< The display rotation at init. */
    SDL_Texture* panel;                /**< The panel as it scans; NULL at 0 degrees, where it is the framebuffer. */
    uint32_t* logical_pixels;          /**< CPU copy of the framebuffer, read back for er_rotate_copy(). */
    uint32_t* panel_pixels;            /**< CPU copy of the panel, what er_rotate_copy() writes. */
    int panel_width;                   /**< Panel width as it scans. */
    int panel_height;                  /**< Panel height as it scans. */
    bool painted;                      /**< Something was drawn since the last present. */
#if ER_BACKEND_BANDED
    SDL_Texture* band; /**< Small render-target strip buffer (framebuffer_width × ER_BACKEND_BANDED_ROWS). */
    SDL_Rect strip;    /**< Screen-space rect of the strip currently being rendered. */
#endif
} SDLCtx;

/*----------------------------------------------------------------------------------------------------------------------
 - Variables: Private
 ---------------------------------------------------------------------------------------------------------------------*/

static SDLCtx s_ctx;
static ERBackend s_backend;
static bool s_show_dirty_overlay = false;
static float s_dirty_scale = 1.0f;

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Private
 ---------------------------------------------------------------------------------------------------------------------*/

/**
 * @brief Fills a solid-color rectangle using the SDL2 renderer.
 *
 * Switches between SDL_BLENDMODE_NONE (fully opaque) and SDL_BLENDMODE_BLEND
 * (semi-transparent) based on the alpha channel of argb.
 *
 * @param[in] argb  Straight-alpha ARGB8888 color.
 * @param[in] x     Left edge of the rectangle.
 * @param[in] y     Top edge of the rectangle.
 * @param[in] width     Width in pixels.
 * @param[in] height     Height in pixels.
 * @param[in] ctx   Pointer to the SDLCtx.
 */
static void fill_rect_cb(uint32_t argb, int x, int y, int width, int height, void* ctx)
{
    SDLCtx* context = ctx;
    uint8_t alpha = (uint8_t)(argb >> 24);
    uint8_t red = (uint8_t)(argb >> 16);
    uint8_t green = (uint8_t)(argb >> 8);
    uint8_t blue = (uint8_t)(argb);
    SDL_Rect rect = {x, y, width, height};

    context->painted = true;
    SDL_SetRenderDrawBlendMode(context->renderer, alpha == ALPHA_OPAQUE ? SDL_BLENDMODE_NONE : SDL_BLENDMODE_BLEND);
    SDL_SetRenderDrawColor(context->renderer, red, green, blue, alpha);
    SDL_RenderFillRect(context->renderer, &rect);
}

/**
 * @brief Copies a premultiplied ARGB8888 buffer to the framebuffer.
 *
 * Uploads source into the scratch texture then renders it at (x, y) using the
 * premultiplied-alpha blend mode so the engine's composite model is preserved.
 *
 * @param[in] source              Source pixel buffer (premultiplied ARGB8888).
 * @param[in] source_stride_bytes Row stride of source in bytes.
 * @param[in] x                Destination X coordinate.
 * @param[in] y                Destination Y coordinate.
 * @param[in] width                Width of the region in pixels.
 * @param[in] height                Height of the region in pixels.
 * @param[in] ctx              Pointer to the SDLCtx.
 */
static void copy_rect_cb(const void* source, int source_stride_bytes, int x, int y, int width, int height, void* ctx)
{
    SDLCtx* context = ctx;
    SDL_Rect source_rect = {0, 0, width, height};
    SDL_Rect destination_rect = {x, y, width, height};

    context->painted = true;
    SDL_UpdateTexture(context->scratch, &source_rect, source, source_stride_bytes);
    SDL_SetTextureColorMod(context->scratch, CHANNEL_MAX, CHANNEL_MAX, CHANNEL_MAX);
    SDL_SetTextureAlphaMod(context->scratch, ALPHA_OPAQUE);
    SDL_RenderCopy(context->renderer, context->scratch, &source_rect, &destination_rect);
}

/**
 * @brief Blends a premultiplied ARGB8888 buffer onto the framebuffer at global alpha.
 *
 * Scales the premultiplied source uniformly by alpha/255 using SDL texture color and
 * alpha modulation before rendering with the premultiplied blend mode. This preserves
 * the engine's blend formula: out.C = src.C*(a/255) + dst.C*(1 - src.A*(a/255)).
 *
 * @param[in] source              Source pixel buffer (premultiplied ARGB8888).
 * @param[in] source_stride_bytes Row stride of source in bytes.
 * @param[in] alpha            Global opacity (0 = transparent, 255 = opaque).
 * @param[in] x                Destination X coordinate.
 * @param[in] y                Destination Y coordinate.
 * @param[in] width                Width of the region in pixels.
 * @param[in] height                Height of the region in pixels.
 * @param[in] ctx              Pointer to the SDLCtx.
 */
static void blend_rect_cb(
    const void* source, int source_stride_bytes, uint8_t alpha, int x, int y, int width, int height, void* ctx)
{
    SDLCtx* context = ctx;
    SDL_Rect source_rect = {0, 0, width, height};
    SDL_Rect destination_rect = {x, y, width, height};

    context->painted = true;
    SDL_UpdateTexture(context->scratch, &source_rect, source, source_stride_bytes);
    /* Scaling both color and alpha channels by the same factor preserves premultiplied invariant. */
    SDL_SetTextureColorMod(context->scratch, alpha, alpha, alpha);
    SDL_SetTextureAlphaMod(context->scratch, alpha);
    SDL_RenderCopy(context->renderer, context->scratch, &source_rect, &destination_rect);
}

/**
 * @brief Copies a KNOWN-FULLY-OPAQUE source in its native format to the framebuffer (replace).
 *
 * The engine only routes buffers its registration-time opacity scan proved opaque (RGB565 is opaque
 * by construction), so the strip renders with blending disabled — a straight replace. RGB565 sources
 * upload to a dedicated RGB565 streaming texture and the GPU does the format conversion; ARGB sources
 * reuse the regular scratch texture with its premultiplied blend mode temporarily bypassed.
 *
 * @param[in] source              Source pixel buffer (fully opaque, in format's layout).
 * @param[in] source_stride_bytes Row stride of source in bytes.
 * @param[in] format              Pixel format of source (ER_IMAGE_ARGB8888 or ER_IMAGE_RGB565).
 * @param[in] x                Destination X coordinate.
 * @param[in] y                Destination Y coordinate.
 * @param[in] width                Width of the region in pixels.
 * @param[in] height                Height of the region in pixels.
 * @param[in] ctx              Pointer to the SDLCtx.
 */
static void copy_rect_fmt_cb(
    const void* source, int source_stride_bytes, ERImageFormat format, int x, int y, int width, int height, void* ctx)
{
    SDLCtx* context = ctx;
    SDL_Rect source_rect = {0, 0, width, height};
    SDL_Rect destination_rect = {x, y, width, height};

    context->painted = true;
    if (format == ER_IMAGE_RGB565)
    {
        SDL_UpdateTexture(context->scratch565, &source_rect, source, source_stride_bytes);
        SDL_RenderCopy(context->renderer, context->scratch565, &source_rect, &destination_rect);
        return;
    }
    SDL_UpdateTexture(context->scratch, &source_rect, source, source_stride_bytes);
    SDL_SetTextureColorMod(context->scratch, CHANNEL_MAX, CHANNEL_MAX, CHANNEL_MAX);
    SDL_SetTextureAlphaMod(context->scratch, ALPHA_OPAQUE);
    SDL_SetTextureBlendMode(context->scratch, SDL_BLENDMODE_NONE); /* opaque contract: replace, no blend */
    SDL_RenderCopy(context->renderer, context->scratch, &source_rect, &destination_rect);
    SDL_SetTextureBlendMode(context->scratch, context->premultiplied_blend);
}

#if ER_BACKEND_BANDED
/**
 * @brief Begins a strip: targets the band texture and clears its used region to opaque black.
 *
 * The engine emits the strip's fill/copy/blend ops with band-local Y (the strip top is subtracted
 * upstream), so they land in the band texture; band_flush_cb then copies the strip into `framebuffer`.
 *
 * @param[in] x    Strip left edge in screen space.
 * @param[in] y    Strip top edge in screen space.
 * @param[in] width    Strip width in pixels.
 * @param[in] height    Strip height in pixels.
 * @param[in] ctx  Pointer to the SDLCtx.
 */
static void band_begin_cb(int x, int y, int width, int height, void* ctx)
{
    SDLCtx* context = ctx;
    context->painted = true;
    context->strip.x = x;
    context->strip.y = y;
    context->strip.w = width;
    context->strip.h = height;
    /* X stays absolute (band texture is full screen width); only Y is band-local, so clear [x, 0, width, height]. */
    const SDL_Rect local = {x, 0, width, height};
    SDL_SetRenderTarget(context->renderer, context->band);
    SDL_SetRenderDrawBlendMode(context->renderer, SDL_BLENDMODE_NONE);
    SDL_SetRenderDrawColor(
        context->renderer, 0, 0, 0, ALPHA_OPAQUE); /* matches a RAM backend's zeroed (opaque black) framebuffer */
    SDL_RenderFillRect(context->renderer, &local);
}

/**
 * @brief Flushes the current strip from the band texture into the persistent framebuffer.
 *
 * Mirrors a hardware backend's per-band DMA: the band buffer is pushed to the panel (here, the `framebuffer`
 * texture that stands in for panel GRAM) at the strip's screen position.
 *
 * @param[in] ctx  Pointer to the SDLCtx.
 */
static void band_flush_cb(void* ctx)
{
    SDLCtx* context = ctx;
    const SDL_Rect source_rect = {context->strip.x, 0, context->strip.w, context->strip.h};
    SDL_SetRenderTarget(context->renderer, context->framebuffer);
    SDL_SetTextureBlendMode(context->band, SDL_BLENDMODE_NONE);
    SDL_RenderCopy(context->renderer, context->band, &source_rect, &context->strip);
}
#endif /* ER_BACKEND_BANDED */

/**
 * @brief Turns a panel rect into the window rect that shows it, undoing the display rotation.
 *
 * @param[in] panel  Rect in panel coordinates.
 *
 * @return The same pixels in window (logical) coordinates.
 */
static SDL_Rect panel_rect_to_window(const ERRect* panel)
{
    SDL_Rect window = {panel->x, panel->y, panel->width, panel->height};
    switch (s_ctx.rotation)
    {
        case ER_ROTATION_90:
            window.x = panel->y;
            window.y = s_ctx.panel_width - (panel->x + panel->width);
            window.w = panel->height;
            window.h = panel->width;
            break;
        case ER_ROTATION_180:
            window.x = s_ctx.panel_width - (panel->x + panel->width);
            window.y = s_ctx.panel_height - (panel->y + panel->height);
            break;
        case ER_ROTATION_270:
            window.x = s_ctx.panel_height - (panel->y + panel->height);
            window.y = panel->x;
            window.w = panel->height;
            window.h = panel->width;
            break;
        default:
            break;
    }
    return window;
}

/**
 * @brief Brings the panel texture up to date with what the last commit painted, through er_rotate_copy().
 *
 * Each dirty rect (panel space) is read back from the framebuffer texture as the logical rect that shows it,
 * copied turned into the panel buffer, then uploaded. Must run while the framebuffer is the render target.
 */
static void update_panel(void)
{
    if (!s_ctx.painted)
        return;
    s_ctx.painted = false;

    const int logical_stride = s_ctx.scratch_width * BYTES_PER_PIXEL;
    const int panel_stride = s_ctx.panel_width * BYTES_PER_PIXEL;
    ERRect rects[PRESENT_RECTS_MAX];
    const int rect_count = er_get_dirty_rects(rects, PRESENT_RECTS_MAX);
    for (int rect_index = 0; rect_index < rect_count; rect_index++)
    {
        ERRect rect = rects[rect_index];
        const int right = SDL_min(rect.x + rect.width, s_ctx.panel_width);
        const int bottom = SDL_min(rect.y + rect.height, s_ctx.panel_height);
        rect.x = SDL_max(rect.x, 0);
        rect.y = SDL_max(rect.y, 0);
        rect.width = right - rect.x;
        rect.height = bottom - rect.y;
        if (rect.width <= 0 || rect.height <= 0)
            continue;

        const SDL_Rect logical = panel_rect_to_window(&rect);
        SDL_RenderReadPixels(s_ctx.renderer,
                             &logical,
                             SDL_PIXELFORMAT_ARGB8888,
                             s_ctx.logical_pixels + (size_t)logical.y * (size_t)s_ctx.scratch_width + logical.x,
                             logical_stride);
        er_rotate_copy(s_ctx.logical_pixels, logical_stride, s_ctx.panel_pixels, panel_stride, BYTES_PER_PIXEL, &rect);
        const SDL_Rect upload = {rect.x, rect.y, rect.width, rect.height};
        SDL_UpdateTexture(s_ctx.panel,
                          &upload,
                          s_ctx.panel_pixels + (size_t)rect.y * (size_t)s_ctx.panel_width + rect.x,
                          panel_stride);
    }
}

/** @brief Draws the panel texture turned the way the panel is mounted, so the window shows the app upright. */
static void draw_panel_mounted(void)
{
    /* Each turn is about the destination's top-left corner, placed so the panel lands exactly on the
     * window's pixel grid. */
    const SDL_Point corner = {0, 0};
    SDL_Rect destination = {0, 0, s_ctx.panel_width, s_ctx.panel_height};
    switch (s_ctx.rotation)
    {
        case ER_ROTATION_90:
            destination.y = s_ctx.panel_width;
            SDL_RenderCopyEx(
                s_ctx.renderer, s_ctx.panel, NULL, &destination, -MOUNT_ANGLE_QUARTER, &corner, SDL_FLIP_NONE);
            break;
        case ER_ROTATION_180:
            SDL_RenderCopyEx(s_ctx.renderer,
                             s_ctx.panel,
                             NULL,
                             &destination,
                             0.0,
                             NULL,
                             (SDL_RendererFlip)(SDL_FLIP_HORIZONTAL | SDL_FLIP_VERTICAL));
            break;
        case ER_ROTATION_270:
            destination.x = s_ctx.panel_height;
            SDL_RenderCopyEx(
                s_ctx.renderer, s_ctx.panel, NULL, &destination, MOUNT_ANGLE_QUARTER, &corner, SDL_FLIP_NONE);
            break;
        default:
            break;
    }
}

/** @brief Frees the panel texture and buffers. */
static void destroy_panel(void)
{
    if (s_ctx.panel)
    {
        SDL_DestroyTexture(s_ctx.panel);
        s_ctx.panel = NULL;
    }
    free(s_ctx.logical_pixels);
    s_ctx.logical_pixels = NULL;
    free(s_ctx.panel_pixels);
    s_ctx.panel_pixels = NULL;
}

/**
 * @brief Sets up the panel texture and buffers when the display is rotated.
 *
 * @return true at 0 degrees or once set up; false on a failed allocation.
 */
static bool create_panel(void)
{
    s_ctx.rotation = er_get_display_rotation();
    const bool swapped = s_ctx.rotation == ER_ROTATION_90 || s_ctx.rotation == ER_ROTATION_270;
    s_ctx.panel_width = swapped ? s_ctx.scratch_height : s_ctx.scratch_width;
    s_ctx.panel_height = swapped ? s_ctx.scratch_width : s_ctx.scratch_height;
    if (s_ctx.rotation == ER_ROTATION_0)
        return true;

    const size_t pixel_count = (size_t)s_ctx.scratch_width * (size_t)s_ctx.scratch_height;
    s_ctx.logical_pixels = malloc(pixel_count * sizeof(uint32_t));
    s_ctx.panel_pixels = malloc(pixel_count * sizeof(uint32_t));
    s_ctx.panel = SDL_CreateTexture(
        s_ctx.renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, s_ctx.panel_width, s_ctx.panel_height);
    if (!s_ctx.logical_pixels || !s_ctx.panel_pixels || !s_ctx.panel)
    {
        destroy_panel();
        return false;
    }
    SDL_SetTextureBlendMode(s_ctx.panel, SDL_BLENDMODE_NONE);
    for (size_t index = 0; index < pixel_count; index++)
        s_ctx.panel_pixels[index] = 0xFF000000U; /* opaque black, like the cleared framebuffer */
    SDL_UpdateTexture(s_ctx.panel, NULL, s_ctx.panel_pixels, s_ctx.panel_width * BYTES_PER_PIXEL);
    return true;
}

/** @brief Frees every texture and buffer the context holds. */
static void destroy_textures(void)
{
    destroy_panel();
#if ER_BACKEND_BANDED
    if (s_ctx.band)
    {
        SDL_DestroyTexture(s_ctx.band);
        s_ctx.band = NULL;
    }
#endif
    if (s_ctx.framebuffer)
    {
        SDL_DestroyTexture(s_ctx.framebuffer);
        s_ctx.framebuffer = NULL;
    }
    if (s_ctx.scratch)
    {
        SDL_DestroyTexture(s_ctx.scratch);
        s_ctx.scratch = NULL;
    }
    if (s_ctx.scratch565)
    {
        SDL_DestroyTexture(s_ctx.scratch565);
        s_ctx.scratch565 = NULL;
    }
}

/*----------------------------------------------------------------------------------------------------------------------
 - Functions: Public
 ---------------------------------------------------------------------------------------------------------------------*/

bool er_sdl_backend_init(SDL_Renderer* renderer, int framebuffer_width, int framebuffer_height)
{
    if (!renderer || framebuffer_width <= 0 || framebuffer_height <= 0)
        return false;

    s_ctx.renderer = renderer;
    s_ctx.scratch_width = framebuffer_width;
    s_ctx.scratch_height = framebuffer_height;

    /*
     * Custom blend mode for premultiplied ARGB sources:
     *   out.C = 1 * src.C + (1 - src.A) * dst.C
     * Standard SDL_BLENDMODE_BLEND would expect un-premultiplied src and would
     * double-multiply the alpha channel.
     */
    s_ctx.premultiplied_blend = SDL_ComposeCustomBlendMode(SDL_BLENDFACTOR_ONE,
                                                           SDL_BLENDFACTOR_ONE_MINUS_SRC_ALPHA,
                                                           SDL_BLENDOPERATION_ADD,
                                                           SDL_BLENDFACTOR_ONE,
                                                           SDL_BLENDFACTOR_ONE_MINUS_SRC_ALPHA,
                                                           SDL_BLENDOPERATION_ADD);

    s_ctx.scratch = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, framebuffer_width, framebuffer_height);
    if (!s_ctx.scratch)
        return false;

    SDL_SetTextureBlendMode(s_ctx.scratch, s_ctx.premultiplied_blend);

    /* Persistent framebuffer: all engine draw calls target this texture, so the
     * last rendered frame survives across frames where er_commit() is a no-op. */
    s_ctx.framebuffer = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_TARGET, framebuffer_width, framebuffer_height);
    if (!s_ctx.framebuffer)
    {
        SDL_DestroyTexture(s_ctx.scratch);
        s_ctx.scratch = NULL;
        return false;
    }

    SDL_SetTextureBlendMode(s_ctx.framebuffer, SDL_BLENDMODE_NONE);
    SDL_SetRenderTarget(renderer, s_ctx.framebuffer);
    SDL_SetRenderDrawColor(renderer, 0, 0, 0, ALPHA_OPAQUE);
    SDL_RenderClear(renderer);

    if (!create_panel())
    {
        SDL_DestroyTexture(s_ctx.framebuffer);
        s_ctx.framebuffer = NULL;
        SDL_DestroyTexture(s_ctx.scratch);
        s_ctx.scratch = NULL;
        return false;
    }

    s_backend.fill_rect = fill_rect_cb;
    s_backend.copy_rect = copy_rect_cb;
    s_backend.blend_rect = blend_rect_cb;
    s_backend.wait = NULL;
    s_backend.frame_ready = NULL;
    s_backend.context = &s_ctx;

    /* Opaque native-format blit path. Optional: if the RGB565 texture can't be created the hook stays
     * NULL and the engine falls back to CPU expansion through copy_rect — behaviour is unchanged. */
    s_backend.copy_rect_format = NULL;
    s_ctx.scratch565 = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_RGB565, SDL_TEXTUREACCESS_STREAMING, framebuffer_width, framebuffer_height);
    if (s_ctx.scratch565)
    {
        SDL_SetTextureBlendMode(s_ctx.scratch565, SDL_BLENDMODE_NONE);
        s_backend.copy_rect_format = copy_rect_fmt_cb;
    }

#if ER_BACKEND_BANDED
    /* Band buffer: a strip of the screen the engine recomposites and flushes one row-range at a time. */
    s_ctx.band = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_TARGET, framebuffer_width, ER_BACKEND_BANDED_ROWS);
    if (!s_ctx.band)
    {
        destroy_panel();
        SDL_DestroyTexture(s_ctx.framebuffer);
        s_ctx.framebuffer = NULL;
        SDL_DestroyTexture(s_ctx.scratch);
        s_ctx.scratch = NULL;
        return false;
    }
    SDL_SetTextureBlendMode(s_ctx.band, SDL_BLENDMODE_NONE);
    s_backend.band_height = ER_BACKEND_BANDED_ROWS;
    s_backend.band_begin = band_begin_cb;
    s_backend.band_flush = band_flush_cb;
#endif

    er_set_backend(&s_backend);

    return true;
}

void er_sdl_set_show_dirty_rect(bool enable, float scale)
{
    s_show_dirty_overlay = enable;
    s_dirty_scale = (scale > 0.0f) ? scale : 1.0f;
}

bool er_sdl_focus_key(const SDL_Event* event)
{
    if (event->type != SDL_KEYDOWN)
    {
        return false;
    }
    switch (event->key.keysym.sym)
    {
        case SDLK_TAB:
            er_focus_move((event->key.keysym.mod & KMOD_SHIFT) ? ER_FOCUS_PREVIOUS : ER_FOCUS_NEXT);
            return true;
        case SDLK_UP:
            er_focus_move(ER_FOCUS_UP);
            return true;
        case SDLK_DOWN:
            er_focus_move(ER_FOCUS_DOWN);
            return true;
        case SDLK_LEFT:
            er_focus_move(ER_FOCUS_LEFT);
            return true;
        case SDLK_RIGHT:
            er_focus_move(ER_FOCUS_RIGHT);
            return true;
        case SDLK_RETURN:
        case SDLK_KP_ENTER:
        case SDLK_SPACE:
            /* A held key would press the node over and over. */
            if (!event->key.repeat)
            {
                er_focus_activate();
            }
            return true;
        default:
            return false;
    }
}

void er_sdl_present(void)
{
    if (!s_ctx.renderer)
        return;

    /* Rotated, the panel texture is brought up to date from the framebuffer before the target changes. */
    if (s_ctx.panel)
        update_panel();

    /* Composite the persistent framebuffer (or the panel, as it is mounted) onto the screen, then flip. */
    SDL_SetRenderTarget(s_ctx.renderer, NULL);
    SDL_SetRenderDrawColor(s_ctx.renderer, 0, 0, 0, ALPHA_OPAQUE);
    SDL_RenderClear(s_ctx.renderer);
    if (s_ctx.panel)
        draw_panel_mounted();
    else
        SDL_RenderCopy(s_ctx.renderer, s_ctx.framebuffer, NULL, NULL);

    /* Optional dirty-rect diagnostic overlay: yellow outline of repainted region. */
    if (s_show_dirty_overlay)
    {
        ERRect dirty_rect;
        if (er_get_dirty_rect(&dirty_rect))
        {
            const SDL_Rect window_rect = panel_rect_to_window(&dirty_rect);
            SDL_Rect overlay_rect = {
                (int)((float)window_rect.x / s_dirty_scale),
                (int)((float)window_rect.y / s_dirty_scale),
                (int)((float)window_rect.w / s_dirty_scale),
                (int)((float)window_rect.h / s_dirty_scale),
            };
            SDL_SetRenderDrawBlendMode(s_ctx.renderer, SDL_BLENDMODE_NONE);
            SDL_SetRenderDrawColor(
                s_ctx.renderer, DIRTY_OVERLAY_RED, DIRTY_OVERLAY_GREEN, DIRTY_OVERLAY_BLUE, ALPHA_OPAQUE);
            SDL_RenderDrawRect(s_ctx.renderer, &overlay_rect);
        }
    }

    SDL_RenderPresent(s_ctx.renderer);

    /* Restore the render target so the next er_commit() draws back into the framebuffer. */
    SDL_SetRenderTarget(s_ctx.renderer, s_ctx.framebuffer);
}

void er_sdl_window_point_to_panel(int* x, int* y)
{
    const int window_x = *x;
    const int window_y = *y;
    switch (s_ctx.rotation)
    {
        case ER_ROTATION_90:
            *x = s_ctx.panel_width - 1 - window_y;
            *y = window_x;
            break;
        case ER_ROTATION_180:
            *x = s_ctx.panel_width - 1 - window_x;
            *y = s_ctx.panel_height - 1 - window_y;
            break;
        case ER_ROTATION_270:
            *x = window_y;
            *y = s_ctx.panel_height - 1 - window_x;
            break;
        default:
            break;
    }
}

bool er_sdl_backend_resize(int framebuffer_width, int framebuffer_height)
{
    SDL_Renderer* renderer = s_ctx.renderer;
    if (!renderer || framebuffer_width <= 0 || framebuffer_height <= 0)
        return false;

    /* The new textures are made before the old ones go, so a failure leaves the backend as it was. The target is
       let go of first: SDL's software renderer draws to the window after a window resize until it is set again. */
    const SDLCtx old = s_ctx;
    SDL_SetRenderTarget(renderer, NULL);
    s_ctx.framebuffer = NULL;
    s_ctx.scratch = NULL;
    s_ctx.scratch565 = NULL;
    s_ctx.panel = NULL;
    s_ctx.logical_pixels = NULL;
    s_ctx.panel_pixels = NULL;
    s_ctx.scratch_width = framebuffer_width;
    s_ctx.scratch_height = framebuffer_height;
#if ER_BACKEND_BANDED
    s_ctx.band = NULL;
#endif

    s_ctx.scratch = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_STREAMING, framebuffer_width, framebuffer_height);
    s_ctx.framebuffer = SDL_CreateTexture(
        renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_TARGET, framebuffer_width, framebuffer_height);
    bool created = s_ctx.scratch && s_ctx.framebuffer && create_panel();
#if ER_BACKEND_BANDED
    if (created)
    {
        s_ctx.band = SDL_CreateTexture(
            renderer, SDL_PIXELFORMAT_ARGB8888, SDL_TEXTUREACCESS_TARGET, framebuffer_width, ER_BACKEND_BANDED_ROWS);
        created = s_ctx.band != NULL;
    }
#endif
    if (!created)
    {
        destroy_textures();
        s_ctx = old;
        SDL_SetRenderTarget(renderer, s_ctx.framebuffer);
        return false;
    }
    SDL_SetTextureBlendMode(s_ctx.scratch, s_ctx.premultiplied_blend);
    SDL_SetTextureBlendMode(s_ctx.framebuffer, SDL_BLENDMODE_NONE);
#if ER_BACKEND_BANDED
    SDL_SetTextureBlendMode(s_ctx.band, SDL_BLENDMODE_NONE);
#endif

    /* As at init, the RGB565 path is optional. */
    s_backend.copy_rect_format = NULL;
    if (old.scratch565)
    {
        s_ctx.scratch565 = SDL_CreateTexture(
            renderer, SDL_PIXELFORMAT_RGB565, SDL_TEXTUREACCESS_STREAMING, framebuffer_width, framebuffer_height);
        if (s_ctx.scratch565)
        {
            SDL_SetTextureBlendMode(s_ctx.scratch565, SDL_BLENDMODE_NONE);
            s_backend.copy_rect_format = copy_rect_fmt_cb;
        }
    }

    const SDLCtx resized = s_ctx;
    s_ctx = old;
    destroy_textures();
    s_ctx = resized;

    SDL_SetRenderTarget(renderer, s_ctx.framebuffer);
    SDL_SetRenderDrawColor(renderer, 0, 0, 0, ALPHA_OPAQUE);
    SDL_RenderClear(renderer);
    return true;
}

void er_sdl_backend_destroy(void)
{
    destroy_textures();
    s_ctx.rotation = ER_ROTATION_0;
    s_ctx.renderer = NULL;
}
