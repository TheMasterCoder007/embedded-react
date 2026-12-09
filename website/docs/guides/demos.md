---
title: 'The demo apps'
sidebar_label: 'Demo apps'
description: 'The thermostat and the watch face: what each exercises, how it is put together, and what it took to keep both compiling under Flow B.'
---

Two complete apps live in the repository's `demos/` folder, written against the public API exactly
as your app would be. They are the `create-embedded-react` templates, the apps the board examples
flash, and the inputs to the parity harness, so each compiles through both flows from one source.

```bash
npm create embedded-react@latest my-thermostat -- --template thermostat
npm create embedded-react@latest my-watch -- --template watch-face
```

A scaffolded copy has `npm run dev` (the browser simulator), `npm run dev:device` (hot reload on a
board), `npm run build` (Flow A, `dist/app.erpkg`) and `npm run build:aot` (Flow B, `dist/app.erpkg` for
every panel size). Inside the repository, `npm run sim -- thermostat` and
`npm run pack -- …` from `packages/embedded-react` build a demo against the in-repo library with no
install. `npm run aot -- thermostat` does too, writing a Flow B package, and `--screen 240x320` keeps only the
layouts that size picks.

## Thermostat

A climate control around a 240° dial: touch the ring to set the target, with HEAT, COOL, AUTO, and
OFF modes (AUTO is a two-handle low/high band), a settings sheet for theme, units, and the clock, and
a 14-day weather panel. It exercises the native `<Dial>`, baked images, `<Modal>` and responsive
layout.

**One component, three layouts**, chosen from `screen.width`/`screen.height`, so one source runs
from a 1280×800 tablet down to the 240×320 panel on a no-PSRAM ESP32:

| Layout  | When                            | Contents                                                                          |
| ------- | ------------------------------- | --------------------------------------------------------------------------------- |
| `split` | ≥ 760 px wide and landscape     | dial and weather, side by side                                                    |
| `stack` | ≥ 600 px tall and ≥ 330 px wide | the two cards stacked                                                             |
| `solo`  | anything smaller                | the dial alone; buttons in a row on a portrait panel, a column on a landscape one |

**How it is put together:**

- `App.jsx` owns the model, and with `layout.js` is the whole app in Flow B. `layout.js` picks the layout and
  works out its sizes, and both apps import it. COOL and HEAT each keep their
  own setpoint; AUTO's pair is held 4 °F apart by pushing the far end along.
- `RichApp.jsx` (Flow A only) is the `split` and `stack` layouts with the imperative drag dial, the 14-day
  weather panel, and the theme switch. `index.jsx` picks it on those panels.
- `components/dial.jsx` is one `<Dial>` node. The engine tracks the finger, quantises to `step`,
  latches the nearer setpoint in AUTO, and repaints only what moved. The centre number is updated
  imperatively with `updateText`, so a move costs no React work; state is committed on release.
- `components/weather.jsx` is static, so it never re-renders during a drag.
- `components/clock.jsx` and `components/network.jsx` (Flow A only) are the clock and the WI-FI and
  TIME ZONE pages. The latter drive the `__erWifi` and `__erClock` objects the
  [ESP32-S3 WiFi build](./boards/esp32-s3.md#wifi) installs, and appear only where those exist.
- `components/clock-flow-b.jsx` and `components/settings-flow-b.jsx` are Flow B's header clock and settings sheet.
  They call the optional `wifi` [native module](./native-modules.md) of `example-device`, which the
  [ESP32-P4 example](./boards/esp32-p4.md#native-modules) registers, and appear only where `Wifi.available`.
  `components/network-views.jsx` holds the Wi-Fi and time-zone views both flows draw, and `theme.js` the colours.

**Where the two flows differ.** One Flow B package holds all three layouts, and the panel picks at boot. Its
`split` and `stack` show the same dial and 14-day weather panel, and it keeps every layout simpler:

- The settings sheet offers units, and the WI-FI and TIME ZONE pages on a board with the `wifi` module. A live theme
  switch would require every colour in the tree to be a ternary of literals, so the theme is baked at build time.
- The header clock shows the network time only; there is no page to set it by hand.
- AUTO's pair renders as one `<Text>` (`59°-76°`) rather than two tappable numbers: a `<Text>` lowers
  to a single formatted string, so that is one node against four, and the CYD has little node headroom (41
  of 42).
- The centre readout is state-driven rather than imperative. The drag itself is native in both
  flows.

The dial, its band, and its conic gradient are not differences; `<Dial>` lowers to the same engine
node in both flows.

## Watch face

A two-page swipe pager for a small portrait display, built for the
[RP2040-Touch-LCD-1.69](./boards/rp2040.md) (240×280): a watch face with a 12-hour clock, date, the
chip's name and free memory, and TEMP and STEPS cards; and a bubble level whose dot rolls with the
board's tilt. Swipe right-to-left, or flick, to change page. Its pages are the screen's size, so it also
runs on the S3 and the CYD.

**What it shows is real.** The demo is in TypeScript, and its data comes from three
[native modules](./native-modules.md) it imports from the boards' device package, `example-device`: `chip`, whose
event each second drives the clock (with no RTC, it shows the time since boot from 12:00 AM), and the optional
`thermometer` and `motion`. The S3, the CYD and the RP2040 each register the ones they have, and a board without one
shows `--` in its place. In the simulator they run on the package's mocks. A project started from the template has
the package in its `device/` folder.

**The swipe** is a `<ScrollView horizontal pagingEnabled>` around the two pages. The engine follows the
drag and eases to a page on release, a long enough drag or a flick turning it, so no app code runs during a
swipe in either flow.

**The AOT house rules** the demo is written to:

- The compiler inlines the app's components, from `App.tsx` or a file it imports, and reads the native
  modules it imports from the device package.
- Pure `View` and `Text`, no `<Svg>`, so the RP2040 build trims the vector pools to the floor.
- `left` and `top` cannot be state-driven, while margins can, which is why the level dot moves with
  `marginLeft`/`marginTop`.
- Module-scope constants fold to literals; `Math.*` is only available inside dynamic expressions,
  so the clock digits are computed inline from the `seconds` state.
- An optional module's `available` is read where it is used, not kept in a const.
- Font sizes come from the built-in font's baked set; the clock uses the largest, 48.

[The AOT subset](./aot-subset.md) is the full list of rules.

## Adding a demo

```bash
cd packages/embedded-react
npm run create -- my-app     # creates demos/my-app, wired to the in-repo build tools
cd ../../demos/my-app
npm run sim
```

To ship it as a `create-embedded-react` template too, give it the consumer-form `package.json` the
other demos have and re-run `npm run sync-templates` in `create-embedded-react/`.
