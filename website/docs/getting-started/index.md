---
title: 'Getting started'
description: 'Install the tooling, run an app in the browser simulator, then flash it to a board as a Flow B package.'
---

You do not need any hardware to start. The engine also compiles to WebAssembly, so the first thing
you will see is your app running in a browser tab, pixel for pixel as a device would draw it.

1. **[Installation](./installation.mdx).** Scaffold a project with one command. All you
   need is Node.js.
2. **[Run it in the simulator](./simulator.md).** Edit `App.jsx`, save, and watch it
   hot-reload at your panel's exact resolution. Then run it as a Flow B package, the way a
   microcontroller runs it.
3. **[Your first board](./first-board.md).** Compile the app to a Flow B package and flash
   it. This is where you install a firmware toolchain.

These pages take a microcontroller's path, which is Flow B: the app is compiled ahead of time, and the
board runs it with no JavaScript engine and no heap. Flow A, full React for Linux-class devices, is
covered where the two part ways. [The two flows](../concepts/two-flows.md) says how to choose.

```bash
npm create embedded-react@latest my-app
cd my-app
npm install
npm run dev
```

If you would rather look before installing anything, open the [playground](/playground).
