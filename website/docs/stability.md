---
title: 'Stability policy'
description: 'What the 1.0 release freezes, what it leaves free to change, and what a major, minor and patch release may do.'
---

From 1.0.0, Embedded React follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html). This page says what
that covers. Before 1.0.0 nothing here applies: any release may break anything.

Every artifact ships at one version, so one number answers for the npm package, the engine, the runtime, and the
tools. A firmware and an app built from the same major work together under the rules [below](#packages-and-firmware).

## What is frozen

A breaking change to any of these needs a new major release.

| Surface            | What it covers                                                                                                                                                                                                                                                                                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The C API          | Everything in `engine/include` but `er_perf.h`, listed under [Public headers](./api/c-engine.md#public-headers). In the runtime: `erb_runtime.h`, `erb_native.h`, `erb_package_slots.h`, `erb_package_reload.h`, `er_container.h`, `er_hotreload.h` and `er_assets.h`. In the QuickJS bridge: `er_runtime.h` and `er_slot_reload.h`. Each bundled backend's own header |
| The package format | The [container](./internals/flow-b-packages.md#the-container), the Flow B program at format major 2, the asset pack, the baked font format and the signature section                                                                                                                                                                                                   |
| The engine ABI     | The prop, node type, event, animated property and enum ids a Flow B package names                                                                                                                                                                                                                                                                                      |
| The JavaScript API | Everything `embedded-react` exports and its types: the components and their props, the style properties, `Animated`, the hooks, `nativeModule` and `useNativeEvent`. The `screen` and `NativeUI` globals. The keys of `assets.config.js`                                                                                                                               |
| The Flow B subset  | Source that compiles keeps compiling, and keeps its meaning                                                                                                                                                                                                                                                                                                            |
| Build flags        | Every `ERUI_`, `ERB_`, `ER_BACKEND_`, `ER_BRIDGE_` and `ER_AOT_` flag: its name, its meaning and its default, the `ERUI_PROFILE` sets included                                                                                                                                                                                                                         |
| The CLI            | The `embedded-react` and `create-embedded-react` commands, their options, their exit status, and the names of the files they write (`app.erpkg`, `app.erdbg`)                                                                                                                                                                                                          |
| Firmware modules   | How an app's imports are matched to the firmware's table: by name, version and signature                                                                                                                                                                                                                                                                               |

Breaking means a firmware or an app that built and ran on one release of a major does not build, or runs
differently, on a later release of that major. Behavior that goes against these docs is a bug, and fixing it is
not a breaking change.

The C API is frozen as source. A firmware compiles the engine, the runtime, and its own code against one release's
headers, so a struct may grow in a minor release. Linking a library built from one release against the headers of
another is not supported.

## What is not covered

These can change in any release:

- **Internal headers and sources.** Everything in `engine/` outside `engine/include`, `runtime/erb_internal.h`, `runtime/erb_format.h`,
  `runtime/erb_props.h`, `runtime/er_assets_internal.h`, the bridge's `native_ui_bridge.h` and `er_js_alloc.h`, and a
  file under `packages/embedded-react` that the package doesn't export. The layout of a struct in a public header,
  beyond its documented fields.
- **The perf stats.** All of `er_perf.h`: the frame timing, the pool counters, and the overlay. The numbers in a log.
  They follow how the engine is built inside.
- **The simulators' internals.** The SDL and WebAssembly simulators' sources, the wasm's exports, and the dev server's
  protocol. The `dev` and `export` commands themselves are covered.
- **The hot reload wire protocol.** The bytes `dev --device` sends a board. The functions firmware feeds them to,
  in `er_hotreload.h`, `erb_package_reload.h` and `er_slot_reload.h`, are frozen with the rest of the C API, so run
  `dev --device` from the release the firmware was built with.
- **The debugger's files.** `app.erdbg`, the `erb_debug` and `er_debug` descriptors and the GDB script. Use the
  tools from the release the firmware and the app were built with; they refuse a version they don't match.
- **What a build produces, byte for byte.** A package's bytes, a rendered frame's pixels, timing, and memory use
  below the configured pool sizes.
- **Messages.** The wording of compiler errors, CLI output, logs, and the error screen.
- **The examples, demos, and templates.** They show one way to use a release and are rewritten freely.
- **Anything marked experimental.**

## Experimental surfaces

A new surface can ship as experimental while its shape settles. It may change or go in any minor release, and each
change is in the changelog. It is marked wherever a reader meets it:

- **In C**, the doc comment carries `@warning Experimental.`
- **In TypeScript**, the declaration's doc comment carries `@experimental`.
- **A build flag or a CLI option** says "experimental" in its description, and is off by default.
- **In the docs**, the section opens with a warning box titled "Experimental".

A surface with none of these is stable. Dropping the mark is a minor release, and from then on the surface is
frozen.

Experimental at 1.0: the render workers a host passes with `er_set_workers()`, and their `ERUI_RENDER_WORKERS` flag.

## What each release may change

**A patch release** (1.0.x) fixes bugs. It adds no API, changes no default, and leaves the package format, the
engine ABI, and the QuickJS version alone. A firmware and an app from any two patch releases of one minor work
together.

**A minor release** (1.x.0) adds things and breaks nothing that is frozen. It may:

- Add a function, a type or a constant, or a field to a struct that is set up through `er_props_default()` or a
  zeroed initializer.
- Add a component, a prop, a style property, a hook, or an export.
- Widen the Flow B subset. Source the compiler refused may start to compile; that is the plan for the subset, and
  not a break. Code should not depend on something being refused.
- Add a build flag, with a default that keeps today's behavior, or a CLI command or option.
- Raise the package format's minor or the engine ABI level, for an instruction, a table, a prop, or a node type.
- Mark something deprecated. It keeps working until the next major, and the changelog says what replaces it.
- Update QuickJS. Flow A apps are then rebuilt with that release, as [below](#packages-and-firmware).
- Raise the oldest supported Node.js, ESP-IDF, Pico SDK, or compiler version.
- Make the engine faster or smaller, or change a pixel to fix how something draws.

**A major release** (2.0.0) may break anything above. It is planned in an issue first, its breaking changes are
listed in the changelog, and what it removes was deprecated in an earlier minor where that was possible.

## Packages and firmware

The aim is that firmware in the field keeps loading apps built after it shipped, and new firmware keeps loading the
apps already out there. The rules below say when that holds for each flow. A package that can't run is refused with a reason on the screen and in the log. It is never run wrongly.

**Flow B.** A package carries its format version and its engine ABI level. Those two are what firmware checks; a
package doesn't carry the release it was built with.

| Package built with       | Firmware built with | Result                                                                                                                                                     |
| ------------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An older minor, or equal | A newer minor       | Loads and runs as before. Within a major the format's major stays, and the oldest engine ABI level a firmware accepts is never raised                      |
| A newer minor            | An older minor      | Loads if neither the format's minor nor the engine ABI was raised in between. Otherwise refused, with "built for a newer runtime" or the ABI range it runs |
| Another major            | Any                 | Not promised to load. Refused when the format's major differs or the engine ABI is outside the firmware's range                                            |

So build an app with the `embedded-react` version of the oldest firmware it has to run on. The changelog says when
a release raises the format's minor or the engine ABI.

**Flow A.** A package holds QuickJS bytecode, which only the QuickJS version that compiled it can run, and the
loader checks it. Patch releases keep the QuickJS version, so packages and firmware from one minor work together.
Across minors and majors, a package loads when the QuickJS version is the same and is refused when it isn't, in
either direction. Loading is promised only within a major. The changelog says when a release updates QuickJS.

**Firmware modules.** An app's imports and events are matched to the firmware's table by name, version, and
signature. Adding a module, a method, or an event keeps older apps loading; changing a signature needs a new method
or a new module version, with the old entry kept.
[A firmware that is never rebuilt](./guides/native-modules.md#8-a-firmware-that-is-never-rebuilt) has the rules.

**Asset packs and fonts.** Firmware reads every pack and baked font version a release of its major has written.
