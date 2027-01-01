---
title: 'Assets'
description: 'How images and fonts are baked into an ERPK pack and loaded on the device.'
---

There is no image decoder and no font rasterize on the device. Everything an app draws that is
not a rectangle or text from the built-in font is prepared on your computer at build time, in the
exact form the engine reads from flash.

## Import-driven

An app imports a file and uses what the import returns. That is the whole API.

```jsx
import logo from './assets/logo.png';   // the baked image's name: "logo"
import Inter from './assets/Inter.ttf';  // the baked font family: "Inter"

<Image source={logo} style={{width: 64, height: 64}} />
<Text style={{fontFamily: Inter, fontSize: 18}}>Hi</Text>
```

The bundler sees each import, bakes the file, and hands the app the asset's name, which is the
file's basename. At runtime `<Image>` and `fontFamily` look the name up in the engine's registry.

**Images** are baked from PNG to the engine's premultiplied ARGB8888. Opaque art, full-screen
backgrounds especially, can opt into an RGB565 bake per image: half the flash, half the memory
traffic on every repaint, and the engine copies it through its opaque fast path with no per-pixel
blending. The baker refuses to bake a non-opaque PNG as RGB565 rather than silently dropping its
transparency.

The build warns about an image with no transparent pixels that is left at the default, because a
16-bit panel draws it slower than an RGB565 bake: the source is twice the size to read on every
repaint. Set `format: 'rgb565'` for a 16-bit panel, or `format: 'argb8888'` to keep full colour on a
24-bit one. Either setting silences the warning.

**Fonts** are baked from TTF or OTF into bitmap glyphs, pre-rasterised at specific pixel sizes.
Because the device cannot rasterise, the baker has to know every `fontSize` the app will use. It
reads them from the source, folding constants, so a type scale like `const TYPE = {body: 14,
title: 22}` bakes what it means, and both arms of a `screen.width` ternary are covered. A size it
cannot see, one computed at runtime, gets a warning naming the expression, because on the device
that text silently snaps to the nearest baked size.

A font can be baked at up to **500 px**. A larger size is baked at 500, and the build says which line asks for it:

```text
embedded-react: 1 font size(s) are past the 500px limit and will render at 500px:
  App.tsx:12:5  fontSize: 600
  fix: use 500 or less
```

A size past 500 pinned in `assets.config.js` (below) stops the build instead.

Only the glyphs an app needs are baked: printable ASCII, every other character the build finds in
the app's strings, and whatever `assets.config.js` adds. Each imported font gets all of them, so
Chinese, Japanese or Korean text needs nothing beyond importing a font that has the characters.

The build cannot see text that arrives at runtime, such as a name read from a sensor or a server.
List those characters in `glyphs` or `extraGlyphs` (below).

The build warns about a character the font file itself has no glyph for, since the engine draws
`?` for it and nothing else would tell you:

```text
embedded-react: 1 character(s) in the app's text have no baked glyph and will render as '?':
  U+6F22 '漢'  missing from Inter (the font file itself has no glyph for it — pick a font that covers it)   in "漢字"
  fix: draw this text with a font that has them
```

The check covers every imported font, because the build does not know which font draws which
string. An app that draws Latin text in one font and Chinese in another gets this warning for the
first font, and can ignore it.

## The built-in font

Text with no `fontFamily` uses the engine's built-in font, a bake of Inter that ships inside the
engine at every even size from **8 to 48** pixels. The firmware picks which of them it carries, with a build flag for
each, and only **16 px** is on by default. Turn on the sizes your app uses, such as `ERUI_FONT_INTER_24=1`;
[Memory](../guides/memory.md#the-built-in-font) lists what each one costs in flash.

Text at a size the firmware does not have draws at the nearest one it does. The app's build cannot see the
firmware, so list the sizes it has in `assets.config.js`:

```js
export default {
  builtinFont: {sizes: [12, 16, 24]},
};
```

The build then warns about any other size. Without the list it assumes 16 px alone:

```text
embedded-react: 1 font size(s) the app uses are not baked and will render on the device at the nearest baked size:
  24px → renders at 16px in the built-in font (baked: 16)
  fix: build the firmware with ERUI_FONT_INTER_24=1 and list the sizes it has:
       assets.config.js → builtinFont: {sizes: [16, 24]}
```

The simulators carry every size, so there the text is drawn at the size you asked for.

For a size the built-in font does not come in, import your own font and bake the sizes you need.

## Configuring the bake

Per-app overrides live in `assets.config.js` in the project root, the directory you run the build
from:

```js
export default {
  fonts: {
    Inter: {
      sizes: [14, 18, 24], // pin the sizes instead of relying on discovery
      bpp: 4, // 1, 2, 4 or 8 bits of anti-aliasing per pixel
      glyphs: 'common', // 'ascii' | 'minimal' | 'common' | 'greek' | 'common-greek' | [codepoints]
      extraGlyphs: '⌘⏻№', // characters only runtime text uses, on top of the set
    },
  },
  builtinFont: {sizes: [16, 24]}, // the built-in sizes your firmware has
  images: {
    bg: {format: 'rgb565'}, // 16-bit bake for opaque art; the default is 'argb8888'
  },
};
```

## Chinese, Japanese and Korean text

A hanzi, kanji or hangul glyph fills its box, so it costs more than a Latin letter: about **140 B**
at 16 px and `bpp: 4`, plus 20 B for its table entry. That is paid once per baked size, in every
imported font that has the character. These are bitmap bytes for one hanzi, which vary a little
with the font:

| Size  | `bpp: 4` (default) | `bpp: 1` |
| ----- | ------------------ | -------- |
| 16 px | 120 to 140 B       | 30 B     |
| 24 px | 235 B              | 65 B     |
| 32 px | 365 B              | 115 B    |

An app with 500 distinct characters at 16 px carries about 80 KB of glyphs, and the same again for each
further size. To keep it down, draw the text at few sizes, lower `bpp`, and keep the font's
`glyphs` and `extraGlyphs` lists to what runtime text needs.

## Large text

A large glyph is mostly empty and solid pixels, so the baker stores it as runs, and the engine skips or fills a run
instead of blending it. A glyph that runs would hardly shrink, as in small text, is stored as plain pixels. Every
baked size holds the whole glyph set. These are Inter Regular's printable ASCII bitmaps:

| Size   | `bpp: 4` (default) | `bpp: 2` | `bpp: 1` |
| ------ | ------------------ | -------- | -------- |
| 48 px  | 27 KB              | 17 KB    | 9 KB     |
| 96 px  | 63 KB              | 44 KB    | 25 KB    |
| 250 px | 149 KB             | 127 KB   | 69 KB    |
| 500 px | 317 KB             | 275 KB   | 153 KB   |

To keep a large size affordable:

- **Lower `bpp`.** At 1 bit a large size takes half the flash, with hard edges. 2 bits saves little at large sizes.
- **Give the readout its own font file.** `bpp` and `sizes` are set per family, so a copy of the file imported under
  another name, such as `InterReadout.ttf`, can be 1 bit at 250 px while the rest of the app stays at 4 bits.
- **Pin `sizes` in Flow A.** It bakes every imported font at every size the app uses, so one 250 px readout bakes
  each font at 250. Flow B bakes a font only at the sizes its own text uses.
- **Use few large sizes.** Two sizes close together cost twice as much as one.
- **Draw fixed text as a shape.** A word or a unit that never changes can be an [`<SvgText>`](../api/components.md#text-1),
  which is stored as outlines.

## Where assets go

The same baked bytes ship two ways, and the flow decides which.

**Flow A packs them into the container.** `npx embedded-react build` writes `dist/app.erpkg`,
which holds the app's bytecode, the vendor bytecode (React and the library) it runs on, and an ERPK
asset pack, with a CRC32 and the QuickJS version it was
built for. The firmware loads the container, registers the assets, then mounts the app. Assets
update together with the app and never need a firmware rebuild.

```text
app.erpkg:  "ERCF" | format version | crc32 | QuickJS tag | section count | sections

sections:   vendor bytecode | alignment pad (optional) | ERPK asset pack | app bytecode
```

**Flow B carries them in its package too.** `npx embedded-react build --aot` puts an asset pack in
`app.erpkg`, and the runtime registers every image and font straight from flash when it loads the
package. Image pixels, glyph tables and glyph bitmaps take no RAM, since the engine reads the bytes in
place.

The compiler knows which family draws each text, so Flow B bakes a font only at the sizes its own
text uses, and leaves out a font no text reaches. A size picked by `screen.width` or by state, such as
`fontSize: wide ? 40 : 24`, is baked at each one it can pick. A size the compiler can't know, such as a number
held in state, bakes its font at every `fontSize` in the source. Each family and size takes one small struct (about
24 bytes) in storage the firmware reserves, `ErbConfig::fonts`. The board examples size it with
`ER_BOARD_FONT_COUNT`: 64 on the ESP32-S3 and ESP32-P4, 16 on the smaller boards. A package with more fonts is
rejected at boot, with both counts on the error screen.

How many imported fonts a firmware holds, and how many sizes of each, comes from its
[profile](../guides/memory.md#the-engines-pools): 8 and 16 on `MCU`, 16 and 64 on `MCU_PSRAM`, 32 and 128 on
`DESKTOP`. Raise `ERUI_MAX_FONT_FAMILIES` and `ERUI_MAX_FONT_SIZES` to hold more. An app past the `MCU` numbers
still builds, in both flows, with a warning that names the flags to raise. Flow B's `--limits` checks the app against what
[your firmware has](../guides/memory.md#checking-an-app-against-a-firmware) instead. The simulators hold 64 fonts at
every size.

Either way the engine holds each image in a registry slot (`ERUI_MAX_IMAGE_REGISTRY`, 128 by
default, about 80 bytes each). Past the limit, registration is refused and the image simply does not
draw, so a board that shrinks the registry should keep it at or above its asset count.

## SVG

An `.svg` import is baked at build time into a compact vector op-tape the engine's rasterize
draws directly, with a raster fallback for files that use features it cannot represent. Text in
the file is baked to outlines from a font file named after its `font-family`; `clip-path`,
`mask`, dashed strokes, `<use>`, `<symbol>` and `<pattern>` are drawn by the rasteriser; and an
embedded `<image>` becomes an image asset drawn among the shapes. Pass it to
`<Svg source={…}>`. Shapes that change at runtime use the `<Svg>` element's own children
(`<Path>`, `<Circle>`, `<Arc>`) instead, and dials, gauges, and progress rings have their own native
`<Dial>` node that is far cheaper than a re-tessellated arc. The [components reference](../api/components.md)
covers all three.
