---
title: 'Introduction'
description: 'What Embedded React is and is not, the two flows and which to start with, and the current status.'
slug: /intro
---

**Embedded React is React Native for embedded MCUs.** You write a React app, build it, and flash it
onto a microcontroller. The UI runs _on the device_: no browser, no phone, and no operating system
required.

```jsx title="App.jsx"
import {useState} from 'react';
import {View, Text, Pressable} from 'embedded-react';

export function App() {
  const [taps, setTaps] = useState(0);
  return (
    <View style={{flex: 1, padding: 20, backgroundColor: '#1a1a2e'}}>
      <Text style={{color: '#fff', fontSize: 24}}>Hello from an ESP32.</Text>
      <Pressable onPress={() => setTaps(taps + 1)}>
        <Text style={{color: '#e94560', marginTop: 12}}>
          Tapped {taps} times
        </Text>
      </Pressable>
    </View>
  );
}
```

That component runs natively on a microcontroller driving a raw SPI or RGB display.

## What it is, and what it isn't

Most projects that pair "React" with an "ESP32" run React **in a web browser** on your phone or
laptop, talking to the microcontroller over REST or BLE. The MCU is only a backend; the component
tree, layout, and rendering all live somewhere else.

Embedded React is the opposite. It takes React Native's approach: React is a _component and
reconciliation model_, not a DOM thing. React Native swapped the browser's host primitives (div,
CSS, the browser layout engine) for native ones (View, Yoga, native draw calls). Embedded React
does that swap again, one level deeper. The host primitives are a **pure C99 engine drawing straight
into a framebuffer or SPI display**.

You write the same JSX components, the same Animated API, and the same flexbox styles you would
use on iOS or Android. Your app runs on an ESP32, STM32, or RP2040 instead of a phone.

## One app, two flows

The same JSX reaches the device through one of two flows. Both target the same C engine; the
difference is _when_ the dynamism is resolved.

**Flow B is the flow for every microcontroller.** Your app is compiled ahead of time to a
package, and a small fixed runtime on the chip checks it and runs it. There is no JavaScript engine
and no heap, a package is checked whole before it runs, and every fault has a defined outcome.

**Flow A is full React for Linux-class devices.** A real React reconciler runs on
[QuickJS](https://bellard.org/quickjs/) on the device. It is meant for a board such as a Raspberry
Pi, where there is RAM to spare for a JavaScript heap.

|             | Flow B: ahead of time                                                 | Flow A: runtime                                                              |
| ----------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| How it runs | JSX compiled to a package that a small runtime checks and runs        | A real React reconciler on QuickJS, on the device                            |
| You get     | No JavaScript engine, no heap, less work per frame, bounded behaviour | Everything React and JavaScript can express, and hot reload that keeps state |
| Needs       | Nothing extra: runs in internal RAM on MCUs with no external memory   | Megabytes of RAM for the JavaScript heap                                     |
| Trade-off   | A [subset of the API](./guides/aot-subset.md)                         | RAM, a garbage collector, and more time per frame                            |

Choosing between them is a build flag, not a rewrite. [The two flows](./concepts/two-flows.md) goes
deeper, and lists what Flow B is [designed for](./concepts/two-flows.md#what-flow-b-is-designed-for). Embedded React
is not certified to any safety standard.

## Status

Embedded React is in **beta**. The engine, both flows, the hardware backends below, and the
simulators are built and verified on real hardware; from here the work is fixes and features,
tracked in the [roadmap](./roadmap.md).

| Target                                       | Flow    | Status                                                   |
| -------------------------------------------- | ------- | -------------------------------------------------------- |
| ESP32-S3 with an 800×480 RGB panel           | B or A  | Verified on hardware                                     |
| ESP32-P4 with a 1024×600 MIPI-DSI panel      | B       | Verified on hardware                                     |
| ESP32 "Cheap Yellow Display" (no PSRAM, SPI) | B       | Verified on hardware                                     |
| RP2040 with a 240×280 SPI display            | B       | Verified on hardware                                     |
| Linux, macOS or Windows desktop (SDL)        | B and A | Working                                                  |
| Browser simulator (WebAssembly)              | B and A | Working                                                  |
| STM32H7 (Chrom-ART backend)                  | B       | Running on hardware; a public example project is planned |

## Where to go next

- [Getting started](./getting-started/index.md): create a project, see it running in your browser in a
  couple of minutes with no hardware, then put it on a board with Flow B.
- [Playground](/playground): try it without installing anything.
- [Concepts](./concepts/index.md): how the engine, the flows, and the rendering pipeline fit together.
