---
title: 'Run it in the simulator'
sidebar_label: 'Simulator'
description: 'Run your app in the browser with hot reload and a device frame, then as a Flow B package, the way a board runs it.'
---

The simulator is the real C engine, compiled to WebAssembly and drawing into a `<canvas>`. Your app
runs unmodified, pixel-accurate to what a device draws. It is where most development happens, and it
needs no hardware and no native toolchain.

```bash
npm run dev
```

This runs `embedded-react dev`, which serves [http://localhost:3333](http://localhost:3333). Pick
another port with `npm run dev -- --port 4000`.

## Hot reload

Edit `App.jsx` and save. The page updates in place, and **component state survives**: press the
starter's counter a few times, change the title text, save, and the count is still there.

The same goes for assets. Change an imported image or font and it is re-baked and reloaded without
restarting anything.

## Match your panel

The canvas renders 1:1, with no scaling, and by default fills the browser window. To see your app
the way a specific display will show it, open the **gear button** in the bottom-left corner:

- **Size** offers common panel resolutions (1280×800, 1280×480, 1024×600, 800×480, 320×240) or a
  custom width and height. **Lock** pins the canvas to that size.
- **Frame** draws a device bezel around a locked canvas. It is cosmetic only.
- **Rotate** turns the app 90, 180 or 270 degrees on the panel, for a display that scans against the
  way it is installed. The app stays upright, and a quarter turn swaps its width and height: 800×480
  becomes 480×800, and the canvas locks to that size. The engine presents to the panel and takes
  touches in its coordinates, as it does on the board.

You can also set the size and rotation from the URL, which is handy for bookmarks:

```text
http://localhost:3333/?screen=240x320&rotation=90
```

Because the canvas follows the window when it is not locked, the browser's own responsive-design
mode works too.

:::tip[Build responsive layouts]
An app can read the screen size and choose a layout, so one codebase serves an 800×480 panel and a
240×320 one. The `thermostat` template does this. Resize the simulator to watch it switch.
:::

## Baked font sizes

Fonts are baked to bitmaps at build time, so only the sizes that were baked exist on the device. The
built-in font comes in every even size from 8 to 48. The simulator has them all, and a firmware has the ones it was
built with, 16 px alone by default. Use a size the firmware does not have, and the build tells you what will happen
instead:

```text
embedded-react: 1 font size(s) the app uses are not baked and will render on the device at the nearest baked size:
  24px → renders at 16px in the built-in font (baked: 16)
  fix: build the firmware with ERUI_FONT_INTER_24=1 and list the sizes it has:
       assets.config.js → builtinFont: {sizes: [16, 24]}
```

The project's `assets.config.js` lists the sizes the firmware has; the starters list the ones the board examples
build. For any other size up to 500 px, import your own `.ttf`/`.otf`. [Assets](../concepts/assets.md#the-built-in-font)
explains how.

## Share a build

```bash
npm run export
```

This writes `sim-export/`: a self-contained static copy of the simulator with your app bundled in.
It has no server component, so it can go on any static host (GitHub Pages, an S3 bucket, a docs
site). Preview it locally with `npx serve sim-export`.

## Run it as a Flow B package

`npm run dev` runs **Flow A**: React on a JavaScript engine, which accepts everything. A
microcontroller runs **Flow B**, where the app is compiled ahead of time to a package and the
compiler accepts [a subset](../guides/aot-subset.md) of the API. The Flow B simulator runs your app
that way:

```bash
npm run dev:aot
```

This runs `embedded-react dev --aot`. It compiles the app to a package on every save and runs it in the same runtime a board runs, on the
same port. A line outside the subset is a build error with its file and line, so you find it while
it is one line to change. `npm run dev:aot -- --screen 800x480` sets the panel's size.

What differs from `npm run dev`:

- **State starts over on each save**, since a package's state doesn't carry across a reload yet.
- **An editor can debug the app there**, with breakpoints in your source and no board. See
  [Debugging](../guides/debugging.md#in-the-simulator-with-no-board).
- `npm run export` and the rotation setting are Flow A only today.

If you are heading for a microcontroller, use the Flow B simulator from the first day. The starter and
both demo templates compile for it as they are.

## What the simulator does not tell you

Both simulators run on your computer's CPU. They are exact about layout and pixels, and say nothing
about **speed and memory**. A laptop is orders of magnitude faster than a microcontroller. Measure on
the board; see [Performance](../guides/performance.md) and [Memory](../guides/memory.md).
`npx embedded-react build --aot` prints what a Flow B app needs of the firmware's pools and of flash, which is
where [sizing a board](../guides/memory.md#sizing-from-the-build) starts.

When the app looks right, [put it on a board](./first-board.md).
