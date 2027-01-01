---
title: 'Flow B packages'
description: 'The package the Flow B compiler emits and the runtime that verifies and runs it: container, program tables, memory, VM, verifier rules and fault policy.'
---

This page is the spec for Flow B's package: the file the compiler emits, and the fixed runtime in the firmware that
checks it and runs it. It is written for the people working on the loader, the VM, and the compiler's package backend.

The loader, verifier, and VM are in `runtime/` (`erb_*.c`; the wire format and opcode list are in `erb_format.h`).
`embedded-react build --aot` writes a package, with a layout for every panel size, its debug table, and a
[debug file](#the-debug-file) beside it. It takes state,
handlers, timers, effects, lists, animations, PanResponder, `<Svg>`, `setKeyboardConfig` and values worked out from the
screen size. `--release` and `--bake` build the package too, and `embedded-react flash` writes it to a
[slot](#package-slots).

## In one picture

```text
JSX ─► AOT compiler ─► typed IR ─► app.erpkg ──────────────────────────────┐
                                    tag "erb"                              │ flash slot, baked
                                    section 2: asset pack (ERPK)           │ array, or a copy
                                    section 4: program                     │ in RAM
                                    section 5: debug table (optional)      │
                                                                           ▼
             firmware:  erb_load()  ─►  verify everything  ─►  arena  ─►  VM  ─►  er_scene.h
                                        (once, at load)       (fixed)
```

The goals that shape every choice below:

- **One firmware, many apps.** The UI is data. Changing it needs no firmware rebuild.
- **No heap.** The firmware reserves one arena at compile time, and the package states exactly how
  much of it, and of each engine pool, it needs.
- **Read in place.** Code, tables, strings, and assets stay in memory-mapped flash. Only mutable state
  takes RAM.
- **Check once.** Everything that can be checked is checked at load, before a node is built. What is
  left for run time is a short, fixed list (see [Run-time checks](#run-time-checks)).
- **Nothing in a package can crash the device.** A failure shows the error screen with the reason,
  never a hard fault, a freeze, or a silent drop.
- **One set of semantics.** Every board runs the same rules: saturating arithmetic, the fixed limits, and how
  they are reported.

## The container

A package is an ERCF container, the same `.erpkg` format Flow A uses, read by the same
`er_container_read()` in `runtime/`. Everything is little-endian.

| Offset | Type  | Field            | Meaning                                                       |
| ------ | ----- | ---------------- | ------------------------------------------------------------- |
| 0      | 4     | magic            | `ERCF`                                                        |
| 4      | `u32` | `format_version` | 1                                                             |
| 8      | `u32` | `crc32`          | CRC-32/IEEE over every byte after this field                  |
| 12     | `u16` | `tag_length`     | The tag's bytes                                               |
| 14     |       | tag              | What the container was built for. A Flow B package's is `erb` |
|        | `u32` | `section_count`  | At most 8                                                     |
|        |       | sections         | Each `type u32`, `length u32`, then `length` bytes            |

| Section | Holds               | In a Flow B package                                                                                                                    |
| ------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| 0       | Padding, zero bytes | Before a section that would not start on a 4-byte boundary                                                                             |
| 1, 3    | QuickJS bytecode    | Never. They are Flow A's                                                                                                               |
| 2       | The ERPK asset pack | At most one, registered in place                                                                                                       |
| 4       | The program         | Exactly one, described below                                                                                                           |
| 5       | The debug tables    | Optional: bytecode offsets to source lines, for each panel. `--release` leaves it out                                                  |
| 6       | An assets reference | Optional, in place of section 2: `crc32 u32`, `bytes u32` of the asset pack the package was built against, which the firmware supplies |
| 7       | A signature         | Optional and last. See [Signed packages](#signed-packages)                                                                             |

A Flow A firmware rejects the `erb` tag, and the Flow B runtime rejects any other. The emitter writes the asset
pack, then the program, then the debug tables.

**A section type the loader doesn't know refuses the package**, with "not a Flow B package". So a later
section type needs no new container version: a firmware from before it says so cleanly.

**A package without its assets.** [Hot reload](#hot-reload) sends a package with section 6 in place of section 2
when the firmware already keeps the pack it was built against, so a save that changes only code doesn't send the
fonts and images again. The loader takes the firmware's pack (`ErbConfig::assets`) when its length and CRC-32 are
the section's, and uses it as it would the package's own. Any other pack, or none, refuses the package with
"built against an asset pack this firmware doesn't keep". A package has section 2 or section 6, never both.
`embedded-react build` always writes the whole package.

**Alignment.** Every section starts on a 4-byte boundary relative to the container, and the emitter inserts
padding sections to get there. The host places the container at a 4-byte-aligned address. Inside the program section,
every table starts 4-aligned and every record is a multiple of 4 bytes. This is not a nicety: the
RP2040's Cortex-M0+ faults on an unaligned word load, and the VM reads words straight from flash.
A 64-bit value is stored as two 32-bit words, low word first, so it never needs 8-byte alignment.

### Signed packages

The CRC catches a corrupt package, not one from someone else. A firmware that must run only its maker's
packages gives the runtime a verify hook, `ErbConfig::verify`, and the loader calls it once the CRC has passed,
before it reads anything else in the package:

```c
static bool verify(const uint8_t* signed_bytes, size_t signed_length,
                   const uint8_t* signature, size_t signature_length, void* context)
{
    return signature && my_ed25519_verify(MY_PUBLIC_KEY, signed_bytes, signed_length, signature, signature_length);
}
```

`signed_bytes` runs from the tag's length (offset 12) to the header of the signature section, so it covers the
tag, the section count and every other section. `signature` is section 7's bytes, or `NULL` for a package with
none, and the hook decides whether that loads. A hook that returns false refuses the package with "not signed for
this firmware". The scheme, the key and the signature's layout are the firmware's: the runtime ships no
cryptography. A signature section that isn't the last section is refused as corrupt, and with no hook a
signature is carried and not looked at. Flow A's loader takes the same hook in `ErRuntimeConfig::verify`.

`embedded-react sign` adds the section with a signature your own tool makes:

```bash
embedded-react sign dist/app.erpkg --payload dist/app.payload
my-signing-tool dist/app.payload > dist/app.sig
embedded-react sign dist/app.erpkg --signature dist/app.sig
```

`--payload` writes exactly the bytes the hook is given as `signed_bytes`. `signaturePayload()` and
`attachSignature()` in `assets/emit-container.mts` do the same from a script. A hot reload's package goes through
the same hook, so a firmware that takes only signed packages leaves the receiver out or signs what it sends.
So does a package whose asset pack another one reads: `erb_package_assets()` finds no pack in a package the hook
refuses.

## The program section

The program section starts with a fixed header, then three arrays: the declared panels, the
resources the package needs, and a directory of tables. Offsets are from the first byte of the
section.

### Header

| Offset | Type  | Field          | Meaning                                                                                      |
| ------ | ----- | -------------- | -------------------------------------------------------------------------------------------- |
| 0      | `u16` | `format_major` | Package format and instruction set: 2. The runtime accepts only its own major                |
| 2      | `u16` | `format_minor` | Additions within the major, from 0. The runtime accepts a minor up to its own                |
| 4      | `u16` | `engine_abi`   | The engine ABI level the package was built against (see below)                               |
| 6      | `u16` | `flags`        | Bit 0: debug build (decides the stale-handle policy). Other bits must be 0                   |
| 8      | `u32` | `build_id`     | CRC-32 of the program section with this field as 0. The debug section carries the same value |
| 12     | `u32` | `arena_bytes`  | Arena bytes needed: the largest of any panel                                                 |
| 16     | `u16` | `node_count`   | Engine nodes needed: the largest of any panel                                                |
| 18     | `u16` | `panel_count`  | Entries in the panel array, at least 1                                                       |
| 20     | `u16` | `need_count`   | Entries in the needs array                                                                   |
| 22     | `u16` | `table_count`  | Entries in the table directory                                                               |

Then, in order:

- **Panels**, 16 bytes each: `check u32`, `arena_bytes u32`, `node_count u16`, `root_template u16`,
  `boot_function u16`, `update_function u16` (`0xFFFF` for none). One entry per layout, the first whose
  [check](#layout-checks) passes being the one the panel runs. `check` is that check's first word in the
  `checks` table, or `0xFFFFFFFF` for a layout that takes any screen. Tables that are the same for every panel are stored
  once and shared; one that differs, such as a panel's templates, is stored per panel. Every panel's
  functions point into one `code` and one `types` table, so a function body that is the same in several
  panels is stored once.
- **Needs**, 8 bytes each: `resource u16`, `panel u16`, `amount u32`. `panel` is the panel
  the need is for, or `0xFFFF` for every panel, since only the chosen layout's needs have to fit. The engine pools the package uses besides nodes: vector nodes (1), animation values (2), concurrent animations (3), animation
  groups (4), registered images (5), fonts (6), the most node properties one animated value drives at
  once (7) and TextInputs (8). Then the sizes one element sets: the most translucent groups one inside another (9), the
  width (10) and height (11) of the largest node that rotates or scales through the transform source, the floats in the
  longest vector tape (12), and the most paints (13) and gradients (14) in one drawing. Each is named at most once.
  The firmware checks them against `er_pool_limits()`. A node counts toward 9 to 11 when it could fade or turn at any
  time, and toward 10 and 11 only when its style fixes its size in pixels; a size layout works out is left to the
  engine. An `<Svg>` or `<Image>` that draws its own transform does not count, and a firmware built without rotation
  and scale takes any size.
  A firmware that doesn't know a resource id rejects the package, so a later pool can be added
  without a format change.
- **Table directory**, 12 bytes each: `id u16`, `panel u16`, `offset u32`, `length u32`. `panel`
  is the panel the table is for, or `0xFFFF` for every panel. A panel sees at most one
  table of each id, its own or the shared one, and the runtime skips the rest. Panels whose copies of a
  table are the same list one entry each, at the same bytes. A table id the runtime doesn't know refuses the
  package, as a resource id does.

**Versions.** Format 2.0 is the format this page describes, and the one frozen at the 1.0 release. A minor adds
to it: an instruction, a table, a resource, a flag bit, a meaning for a reserved field. A firmware runs every
package of its major with a minor up to its own, and refuses a newer one with "built for a newer runtime". Anything
that changes what an existing package means is a new major.

**Reserved fields** are written as 0, and so is padding inside a record. The verifier refuses a package with
anything else there, so a later minor can give one a meaning. The zeros that pad a section or a table are checked
the same way: a padding section, the end of a `strings`, `enums` or `callbacks` table, and the end of a debug
table's function names. The `types` table is the exception, since its last bytes can be another panel's.

**The engine ABI level** is a number the engine bumps when it adds a prop, node type, event, animated
property, or enum value, and it raises its oldest supported level when one is removed or changes
meaning. A package is accepted when `ER_ABI_MIN <= engine_abi <= ER_ABI`. The level is a fast,
nameable rejection ("built for engine ABI 9, this firmware runs 6 to 8"); the verifier still checks
every id the package uses against the firmware's own tables.

The package never encodes a struct layout from `er_scene.h`. Props are named by ABI id, and the
runtime maps each id to its `ERProps` field with a table built from `offsetof`. So a firmware built
with a reordered `ERProps` runs the same package.

### Layout checks

A check says whether a layout takes a screen. It is what the compile folded at the size it compiled the layout
at: a breakpoint's outcome, say. The compiler finds the layouts by compiling one, finding a size its check rejects,
and compiling again until every size from 1 to 32767 on each side has a layout. It runs the check over ranges of
sizes, so that is a proof rather than a sample. A breakpoint that only changes values stays one layout.

The loader runs checks before it reads anything else in the package, so a check can't use the VM: it is its own
small program in table 20, `checks`, for every panel. Words are `op` in the low byte and a signed 24-bit argument above
it. It is a stack machine over doubles with no jumps, 16 values of stack and 48 locals, and it ends at `END`, which
passes when the value on top is true. Every word is bounds-checked as it runs, and all the panels' checks share a
budget of 65536 words, so a hostile check can do no more than fail the load. Every check runs, even after one passes,
so a malformed one fails the load on every screen.

| Op                                 | What it does                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| `WIDTH`, `HEIGHT`                  | Push the screen's size                                                               |
| `PUSHI`, `PUSHK`                   | Push the argument, or the double in the next two words                               |
| `LOAD`, `STORE`                    | Read or write local `arg`, which starts at 0                                         |
| `ADD`, `SUB`, `MUL`, `DIV`, `NEG`  | Arithmetic on doubles                                                                |
| `MATH`                             | An `ERB_MATH_` function by `arg`, as `DMATH` works it out                            |
| `TOINT`                            | To a whole number, as `DTOI` converts one                                            |
| `IDIV`                             | Whole-number division by `arg` (trunc, floor, ceil, round, mod), with the VM's rules |
| `LT`, `GT`, `LE`, `GE`, `EQ`, `NE` | Compare, giving 0 or 1                                                               |
| `NOT`, `AND`, `OR`                 | On truth: 0 and NaN are false                                                        |
| `SELECT`                           | Pop the alternate, the consequent and the test, and push the one the test picks      |
| `END`                              | Pass when the value on top is true                                                   |

A string a boot value can hold is one of the app's literals, so a check compares them as numbers the compiler
interned. A value boot can't work out makes the check take only the exact size the layout was compiled at, and so does
a check past 4096 steps, the budget's share for each of a package's 16 layouts at most.

### Tables

Each table is an array of fixed-size records unless it says otherwise. Fields are listed in order.
An index into another table is a `u16`, and `0xFFFF` means none.

Every record's size is a multiple of 4. A table with a header array starts with the array's length,
`count u32`, and its records follow the array. A table whose bytes don't end on a multiple of 4
(`strings`, `types`) is padded with zeros.

| Id  | Table       | Records                                                                                                                                                                                                                                                                                                        |
| --- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `strings`   | `count u32`, then `count` offsets (`u32`), then the bytes. Each string is UTF-8 and NUL-terminated, so it can be handed to the engine in place                                                                                                                                                                 |
| 2   | `const32`   | 32-bit constants, int or float bits. The instruction that loads one says which                                                                                                                                                                                                                                 |
| 3   | `const64`   | 64-bit constants, two words each                                                                                                                                                                                                                                                                               |
| 4   | `arena`     | The arena's regions: `kind u16`, `count u16`, `offset u32`, `bytes u32`. See [The arena](#the-arena)                                                                                                                                                                                                           |
| 5   | `slots`     | One per state value, ref, boot value and runtime bookkeeping value: `type u8`, `flags u8`, `dirty_bit u16`, `offset u32`, `init u32`, `cap u16`, `aux u16`. `init` is an immediate, a constant index or a string index, by type. `aux` names an enum set, a row layout or, for a function slot, a callback set |
| 6   | `enums`     | Interned string sets: a header array of `first u16`, `count u16`, then the sets' string indices (`u16`), padded to a multiple of 4                                                                                                                                                                             |
| 7   | `rows`      | List row layouts: a header array of `size u16`, `first u16`, `field_count u16`, `reserved u16`, then 8-byte fields: `type u8`, `reserved u8`, `cap u16`, `offset u32`                                                                                                                                          |
| 8   | `props`     | Constant prop sets: a header array of `first u16`, `count u16`, then 8-byte entries: `prop u16`, `kind u8`, `reserved u8`, `value u32`                                                                                                                                                                         |
| 9   | `templates` | Tree templates: a header array of `first_node u16`, `node_count u16`, `kind u16` (root, branch or list row), `reserved u16`, then 12-byte node records                                                                                                                                                         |
| 10  | `bindings`  | What a template node is wired to: `kind u8`, `event u8`, `target u16`. An event to a function, a responder query to a predicate, an animated value to a prop, a vector tape                                                                                                                                    |
| 11  | `functions` | `code u32` (word offset into `code`), `words u32`, `types u32` (offset into `types`), `registers u8`, `params u8`, `result u8`, `kind u8`                                                                                                                                                                      |
| 12  | `types`     | Register types, one byte per register, for every function                                                                                                                                                                                                                                                      |
| 13  | `code`      | The bytecode, 32-bit words                                                                                                                                                                                                                                                                                     |
| 14  | `anims`     | Animation descriptors, 40 bytes each. See [Animations and vector tapes](#animations-and-vector-tapes)                                                                                                                                                                                                          |
| 15  | `tapes`     | A tape directory, then the op-tape floats, paints, gradients and stops. See [Animations and vector tapes](#animations-and-vector-tapes)                                                                                                                                                                        |
| 16  | `imports`   | Native functions the package calls: `name u16`, `version u16`, `signature u16` (string indices and a version number), `module u16` (its optional module, or `0xFFFF`)                                                                                                                                          |
| 17  | `inputs`    | Host-fed values (`useHostValue`): `name u16`, `slot u16`                                                                                                                                                                                                                                                       |
| 18  | `interps`   | Interpolations an animated value is bound through, 72 bytes each. See [Animations and vector tapes](#animations-and-vector-tapes)                                                                                                                                                                              |
| 19  | `keyboard`  | The on-screen keyboard's look and layout. See [The keyboard](#the-keyboard)                                                                                                                                                                                                                                    |
| 21  | `events`    | Native events the package subscribes to: `name u16`, `version u16`, `signature u16` (the event, as the firmware registers it), `function u16` (its handler, or `0xFFFF` for an optional module's event nothing subscribes to), `module u16` (as an import's) and `reserved u16`                                |
| 22  | `callbacks` | Callback sets: a `u32` count, then a `first u16`, `count u16` header for each set, then every set's functions, `u16` each. A function slot, row field or register holds a callback's place in its set, or `0xFFFF` for none                                                                                    |

A template node record is `type u8`, `flags u8`, `children u16`, `props u16`, `handle u16`,
`bindings u16`, `binding_count u8`, `reserved u8`. Nodes are listed in pre-order with a child count,
so the builder needs no recursion and no pointers. `props` is the node's constant prop set and
`handle` the slot that keeps the node's handle when code needs to reach it later. In a row template
that slot is an array (`cap` handles), and each instance's handle goes in the element `BUILD` names.
Each branch of a conditional on state is a branch template. The update first `DESTROY`s every branch
whose test now picks another, then `BUILD`s each branch picked that isn't built, before the first
sibling after it that is. So a panel's `node_count` is the most nodes any one state of the app shows.
A conditional in a list row is built with its row instead, every branch toggled by `display`.

**The update is split by branch.** The code that builds a branch and sets its props runs only while its
conditional picks it, so a page or popup that isn't shown costs a test. A branch with more than 512 words of that
code is a helper the update calls, and the conditionals inside it split the same way. The longest function then
follows the largest single branch, not the whole app. A smaller branch stays in the function around it, so an app
with many small conditionals doesn't use up `ERB_MAX_FUNCTIONS`. The helpers come after the update in the function
table, as a `CALL` goes to a later function.

**A branch's components start again.** What the components in a branch own is the branch's: their state, refs, lists
and animated values, their effects, and the timers their code starts. A branch that owns something has an int slot:
0 while it isn't built, 1 once it is, and 2 once its mount effects have run. Before the update `BUILD`s the branch it
sets those slots back to the values they load with and queues the branch's mount effects, one function for all of
them. As it `DESTROY`s the branch it queues one function that ends it: the cleanups whose effects ran, then the
branch's timers stopped with `TSTOP` and its animated values set back, which ends what animates them. That function
waits in line behind the mount effects, so a branch destroyed before they ran still runs them, then ends what they
started. A dep-driven effect in a
branch checks its deps only while the slot holds 2, so it runs first from the mount effects and never while its
component is gone. Two branches of one conditional that sit in the same outer branch share that branch's slot, so
what a component around them owns is kept while the conditional swaps them. A component in a list row is built once
and keeps what it owns.
No node flags are defined yet, so `flags` is 0.

The codes these records hold, as `runtime/erb_format.h` defines them:

- **Strings** are in order: each starts after the previous one's NUL, so checking them is one pass.
- **Value types**, for slots and registers: int (1), bool (2), float (3), int64 (4), double (5),
  string (6), enum (7), node (8), anim (9), function (12: a stored callback); slots also have animated value (10) and list (11). In the
  `types` table, 0 marks the second cell of a 64-bit register.
- **Slot flags**: bit 0 tracked (has a dirty bit), bit 1 written only by the boot function and the resize
  function.
- **Arena regions** (`kind`, and what `count` is): slots (1), dirty bits (2, the bit count; kept twice,
  live and the pass's copy), string buffers (3), list pools (4), node handles (5), timers (6, 16 bytes
  each), running animations (7, 20 bytes each), register stack (8, cells), tape scratch (9, floats),
  event queue (10, 32 bytes each). Each kind at most once, in ascending order.
- **Bindings**: an event (1; `event` is the `EREventType`), a responder query (2), an animated value
  (3; `event` is the prop id, `target` the value's slot), a tape committed when the node is built (4),
  and an animated value through an interpolation (5; `event` is the prop id, `target` the
  interpolation). A color prop takes only an interpolation onto colors, as the engine binds one.
- **Function kinds**: below `0x40`, a handler for that `EREventType`; `0x40` plus an
  `ERResponderQuery`, a query (returns a bool); then timer (`0x80`), effect (`0x81`), update
  (`0x82`), boot (`0x83`), helper (`0x84`), animation done (`0x85`), native event (`0x86`), resize (`0x87`; a panel has at most one) and callback (`0x88`: a
  function a callback set names, which takes what its set's calls pass and gives nothing back). Only a helper can be called by `CALL`, and only a callback by `CALLI`. An entry point takes no parameters, except a handler's or
  query's one int, the row instance it was built for, and a native event handler's values, in its
  event's types. `params` counts register cells.
- **Inputs** are sorted by name, so names are unique, and the runtime can search them.
- **Prop ids** are the engine ABI's, listed in `runtime/erb_props.c`. Ids 160 to 191 are the span props, and
  the props added since ABI 13 follow them from 192.

**What is data and what is code.** The tree's shape, every constant prop, the animation configs, the
static vector tapes, and the strings are data, applied by the runtime in tight C loops. Only what
depends on state is bytecode: handlers, effects, updates, boot-time values and the props and tape
points they compute. The [performance spike](#performance) is why: constant props as a table are a
large part of what keeps the VM fast.

**Interned enums.** A string state whose every write is one of a closed set of literals (`page`,
`mode`) is an int slot holding an index into an `enums` set. Comparing two of them is an int compare,
and a `display` or `flexDirection` it drives is a table lookup. Only a string that is built at run
time, or read from data, takes a string buffer.

### Animations and vector tapes

An animation descriptor is `kind u8`, `easing u8`, `flags u8`, `reserved u8`, `target u16`, `prop u16`,
`first u16`, `count u16`, `amount u32`, `delay_ms u32`, `to u32`, then four parameters `param0`–`param3` (`f32`).

- `kind` is timing, spring or decay for a leaf, and sequence, parallel, stagger, or loop for a group.
- `target` is the slot holding the node or animated value, and `prop` the animated prop's ABI id
  (unused for an animated value). `easing` is the engine's `ERAnimationEasing`.
- A group's children are `count` records starting at `first`, all after the group itself, so the
  descriptors form trees. A leaf has none.
- `amount` is the duration in ms for timing, the gap in ms for stagger, and the iterations for loop (0
  repeats forever). A timing leaf with no target (`0xFFFF`) is a delay of `amount` ms.
- Groups' child ranges are in ascending order and don't overlap, so no descriptor has two parents.
  A tree `ASTART` starts has at most 32 descriptors, laid out in a block of running-animation entries.
- A loop over an animated value's leaf sets the value back to where the loop started before each pass.
- `to` is the target value (`f32`). Flag bit 2 means it comes from a register instead: `ASTART` passes
  those in leaf order. Bits 0 and 1 are the engine's `loop` and `loop_reverse`.
- `param0`–`param3` are stiffness, damping, mass and velocity for spring, velocity and deceleration for decay,
  and the four control points for a bezier easing.
- A parallel or stagger group is done when every child is, and done as not finished as soon as one child
  stops. A parallel then stops its other children. A stagger's run on: a stagger at the root runs the
  tree's function at once and keeps its entries until its other children end, dropping its own delay
  leaves. A stagger with no gap starts every child at once. This is how a completion waits on several
  animations, or on one beside a longer delay, and how a `parallel` stops together.
- A sequence inside a `parallel` or `stagger` is a sequence group in that tree, so a step that stops ends
  it and nothing after it starts. The start keeps the tree's handle, and stops the run before it first.
- Delay leaves and staggered waits count down in `erb_tick()` before the timers, and every one counts down
  before any that ran out moves on, so a wait a completion starts there waits its full time.

An interpolation is `slot u16` (the animated value), `point_count u8` (2 to `ER_INTERPOLATE_MAX_POINTS`),
`flags u8` (bit 0: the outputs are ARGB colors), `extrapolate_left u8` and `extrapolate_right u8` (the
engine's `ERExtrapolate`), `reserved u16`, then 8 inputs (`f32`) and 8 outputs (`f32`, or `u32` colors). The
runtime copies it into an `ERInterpolation` or `ERColorInterpolation` when it binds the node.

The `tapes` table starts with `count u32` and the byte offsets of its paints, gradients, and stops
(`u32` each), then `count` 16-byte tape records: `floats u32` (byte offset), `float_count u16`,
`paint_first u16`, `paint_count u16`, `grad_first u16`, `grad_count u16`, `reserved u16`.

- The floats are an op-tape exactly as `er_node_set_vector_ops` takes it.
- A paint is 24 bytes: `fill u32`, `stroke u32`, `stroke_width f32`, `miter f32`, `cap u8`, `join u8`,
  `fill_rule u8`, `reserved u8`, `fill_gradient i16`, `stroke_gradient i16`.
- A gradient is 24 bytes: `type u8`, `stop_count u8`, `stop_first u16`, then `ax`, `ay`, `bx`, `by`
  and `radius` (`f32`). A stop is `color u32`, `position f32`.

The runtime copies paints and gradients into the engine's `ERVectorPaint` and `ERVectorGradient` when it
commits a tape, so the package doesn't depend on how the firmware lays those structs out.

A drawing state drives is a tape too, its constant floats, paints and gradients in place, and the rest 0. The
update copies it into the scratch with `VTAPE`, writes each float state drives with `VSET`, and commits it.
When state drives a paint or a gradient too, it sets those fields of the scratch's copy and
commits with `VCOMMITP`, which keeps them:

- `VPAINT A, B, C` sets field `C` of paint `B` to register `A`: the fill (0) and stroke (1) colors, the stroke
  width (2, a float), and the fill (3) and stroke (4) gradients, 1-based or 0 for none.
- `VGRAD A, B, C` sets field `C` of gradient `B`: `ax`, `ay`, `bx`, `by` and `radius` (0 to 4, floats), then
  stop _k_'s color at `8 + 2k` and its position (a float) after it.

### The keyboard

The `keyboard` table is `setKeyboardConfig`: a 48-byte header, `layer_count u16`, `row_count u16`,
`key_count u16`, `row_height u16`, `grid_columns u8`, `key_gap u8`, `key_radius u8`, a reserved byte, then the
panel, key, active key, label and pressed key colors (`u32` each), `key_repeat_delay u16` and
`key_repeat_interval u16` in milliseconds, `layout_count u16` and `layout_layer_count u16`, and
`font_family u16` (a string, or `0xFFFF` for the built-in font) and `slide_duration u16` in milliseconds
(`0xFFFF` for no slide), and `font_size u16` and two reserved bytes. A 0 size, color or time is the engine's default.

`layer_count` is the default layout's layers, and 0 keeps the engine's built-in layout. `layout_count` is the
named layouts, in `setKeyboardConfig`'s order, and `layout_layer_count` the layers they have in all. After the
header come `layout_count` layouts, `layer_count + layout_layer_count` layers and `row_count` rows, each
`first u16`, `count u16` naming a run of the layers, rows or keys after the ones before it: the default layout's
layers are first, so the first named layout starts at `layer_count`. Then `key_count` 20-byte keys:
`label u16` and `text u16` (strings, or `0xFFFF` for none), `type u8` (the engine's `ERKeyboardKeyType`),
`layer u8` (counted within the key's own layout), `span u8`, `highlight u8` (`0xFF` for never), `fill_color u32`
and `label_color u32` (0 for the keyboard's), `icon u8` (the engine's `ERKeyboardIcon`, 0 for the label),
`one_shot u8` (1 on a layer key that returns after the next character) and two reserved bytes.

A `<TextInput keyboardType>` is the input's `keyboard_type` prop: 0 for the default layout, 1 for the engine's
number pad, and 2 plus the layout's index (`ER_KEYBOARD_TYPE_CUSTOM`) for a named layout. Its `maxLength` is the
`max_length` prop, 0 for no limit, and its `returnKeyType` the `return_key_type` prop, an `ER_RETURN_KEY_*` value.
Its `multiline` is the `multiline` prop and its `submitBehavior` the `submit_behavior` prop, an
`ER_SUBMIT_BEHAVIOR_*` value.

The runtime copies the layout into the engine's structs, the strings left in place, and hands it to
`er_keyboard_set_config()` once the root is built. It hands the
engine back its own keyboard when the app is torn down.

### The debug section

Section 5 holds debug tables, one after another. Panels can have their own `functions` tables, so a table is
for every panel, or for one panel when the panels' tables differ. Each table has four parts, in order:

1. A 20-byte header: `build_id u32`, which must match the program's, `entry_count u32`,
   `function_count u16`, `panel u16` (`0xFFFF` for every panel), `strings u32`, the byte offset of the
   string table from the table's start, and `length u32`, the table's bytes, a multiple of 4.
2. `entry_count` 16-byte entries, sorted by function and offset: `function u16`, `reserved u16`,
   `offset u32` (in words), `file u16`, `column u16` (1-based), `line u32`. An entry marks where the code
   lowered from one statement or element starts. An entry with `function` `0xFFFF` says where a need comes from
   instead: its `offset` is the resource id, and its line the element that needs the most, such as the largest
   `<Svg>`. These are the last entries.
3. One name per program function, in the `functions` table's order (`u16` each), padded to a multiple
   of 4.
4. The string table, laid out like the program's `strings` table. `file` and the function names are
   0-based indices into it. A file is named by its path from the entry's folder: `App.tsx`, or
   `components/Card.tsx` for a file the entry imports.

The error screen uses the panel's table to turn a fault's function and offset into `App.jsx:41`, or
`components/Card.jsx:12` in a file the entry imports. A package refused over a need that one element sets is
shown with that element's line. Without
one, the screen shows the function index, the offset, and the `build_id`. `--release` leaves the section out
and clears the debug flag; the [debug file](#the-debug-file) still maps a fault back to the source.

A debug table that doesn't match its program, or is malformed, fails the load like any other
section: a package is checked whole.

### The debug file

Every `build --aot` and `dev --aot` writes `app.erdbg` beside the package (`dev --aot` in `dist/`), release or
not. It is for host tools, not the board: the package doesn't change, and nothing on the board reads it. It
holds what the debug section holds, and what the package leaves out: each state's name, each node's source
line, and each function's parameters and locals.

It is JSON. The top level has `format` (3), `buildId`, the program's `build_id`, so a tool can refuse a file
from another build, `files`, the app's source files by their paths from the entry's folder, the entry first,
`nodeTypes`, the engine's node types by number, and `panels`, one
per layout in the package's order. Each panel has:

- `width` and `height`, the size the layout was compiled at, and `arenaBytes`.
- `regions`, the arena's regions by name (`slots`, `dirty`, `strings`, `lists`, `handles`, `timers`,
  `animations`, `stack`, `tape`, `events`), each with its `offset`, `bytes` and `count`.
- `functions`, in the `functions` table's order: each one's `name`, and `lines`, its debug entries as
  `offset` (in words), `line` and `column` (1-based), and `file`, an index into `files`, left out for the entry. A handler is named as the source writes it: a callback's
  own name, or the event prop an arrow is written in (`onPress`). `locals` names the values the app names in it,
  in the order the code names them. Each has its `name` (`point.x` for a field of an object the compiler took
  apart), `from` and `to`, the words it holds its value in (from `from` up to `to`), and `parameter` for one the
  function is entered with: a list row's item, a native event's values, an animation completion's `finished`.
  Its `type` is a value type, `row` for a list's row, or `list` for a split. A value is in a `register` of the
  function's frame, or at an `offset` in the arena (a string's buffer, with its `cap`, or an effect's local its
  cleanup reads). A row's `register` holds its row number in `list` (a state's `slot`), or for a row of a filtered
  or sorted list, in `through`, whose rows hold the row of `list`. A name with no `type` holds no value of its own:
  an animation, or an inlined helper's parameter, which stands for the value the helper is called with. One that
  is a constant, a field of an object a handler declares, has it in `value`. The
  package doesn't change: the compiler only notes where each value is as it assigns registers.
- `states`, in the app's order. Each has its `name`, its `storage` name (the name, prefixed for an inlined
  component's instance), and for an instance's state, `component`: the component's `name` and the `line` of
  the instance's element, with its `file` when that isn't the entry. `hidden` marks state the compiler made: a filtered or sorted list, a split, a
  constant array, a memo's loop, an alert. `slot` is its index in the `slots` table, `type` its value type
  (`int`, `bool`, `float`, `int64`, `string`, `enum` or `list`), `offset` its byte offset in the arena, and
  `dirtyBit` its bit in the dirty words, for state a node or an effect reads. A string has its `cap`, an enum its `values` by number, and a list its `cap`, `rowBytes` and `fields`, each
  with its `name` (`key?` for an optional field's flag), `type`, `offset` in the row, and a string's `cap`.
- `templates`, in the `templates` table's order: each one's `kind` (`root`, `branch` or `row`) and `nodes`,
  each with its `type` (an `ER_NODE_*` name), its `children` (which follow it, each after the one before and
  everything under that), the `line` and `column` of its element (`null` for the root template's own node), its `file` when that isn't
  the entry, and
  for a node code reaches, `handle`: its `slot`, and the `offset` in the arena of its `count` handles, one per
  row for a row's node, each the engine tag plus 1 and the serial (`u32` each). Rows of the same shape share a
  template, which keeps the first row's lines.

`embedded-react where <function> <offset>` reads it to print the source line of a fault, from the numbers
the error screen or the log shows. It reads `dist/app.erdbg` unless `--debug` names another, and
`--build <id>` refuses a file of another build. When the layouts number their functions apart, it prints a
line for each.

## Memory

### Read-only, in place

The program section, the debug section, and the asset pack are used where they sit. On a board with
memory-mapped flash (the ESP32 family, the RP2040, an STM32H7 with QSPI in memory-mapped mode) that is
flash; the VM fetches instructions and constants through the cache, and the engine reads pixels and
glyphs the same way it does for Flow A today.

On a board whose flash can't be mapped (an external SPI flash without XIP, an SD card), the firmware
reserves a second static region and the board copies the container into it before calling the
loader. The loader doesn't know the difference: it gets a pointer and a length. The CRC is checked
over the copy, which is what runs.

**Baked mode.** A board with no spare partition links the package into the firmware as a const array:
`embedded-react build --aot --bake` writes `app.erpkg.c` with the bytes as `const uint32_t app_erpkg[]`,
so they are 4-aligned with any compiler, and their length as `app_erpkg_bytes`. It goes through
the same loader and the same verifier, so there is one set of semantics, not two.

### The arena

Everything mutable that belongs to the app lives in one block the firmware reserves at compile time:

```c
#define ER_BOARD_ARENA_BYTES (24 * 1024)
static uint32_t s_arena[ER_BOARD_ARENA_BYTES / 4];
```

The compiler lays the arena out completely: every region's offset and size is in the `arena` table,
and every slot's offset is in `slots`. The runtime never allocates; at load it checks the layout,
zeroes the arena, and writes the initial values. Every record the arena holds has a size fixed by the
package format, not by the firmware's structs, so `arena_bytes` is exact on every board.

| Region            | Holds                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Slots             | State, refs, boot-time values, effect dependencies and armed flags, gesture state, timer ids |
| Dirty bits        | One bit per tracked slot                                                                     |
| String buffers    | One per string slot or row field, each its own cap plus a NUL                                |
| List pools        | Per list: a row count, then `cap` rows of its row layout                                     |
| Node handles      | A handle per node that code reaches, and per row and branch instance                         |
| Timers            | The timer table, 16 bytes a timer, sized by a compiler option                                |
| Animation handles | Running animations and animated values the app owns, and completion waits                    |
| Register stack    | VM frames. Its size is the deepest call path the verifier finds, so it can't overflow        |
| Tape scratch      | One buffer the size of the largest state-driven vector tape                                  |
| Event queue       | Events that arrive while the VM is running (see [Running an event](#running-an-event))       |

Limits like `ER_AOT_MAX_TIMERS` and `ER_AOT_LIST_CAP` are compiler options: they size arena regions, so
raising one needs no firmware rebuild, only a package whose `arena_bytes` still fits.

**What is not in the arena.** The engine's pools (nodes, vector nodes, animations, the image registry,
fonts) stay where they are, sized by the firmware's `ERUI_*` flags; the package's needs are checked
against them. The runtime also keeps a few fixed statics of its own, the same size for every package:
one `ERProps` scratch, one paint table for a vector update, the current event's data, and, with the
engine's on-screen keyboard, a copy of a package's keyboard layout. They are part of the runtime's
footprint, not the package's.

A font's glyph tables and bitmaps are read from the pack in place: a glyph record in the pack is the
engine's `ERGlyphInfo`, byte for byte (16 bytes since pack version 4), on a 4-byte boundary. Since pack version 5 it
says whether the glyph's bitmap is plain pixels or runs (`ER_GLYPH_RLE` in `er_font.h`), which the engine draws
from a row at a time without unpacking the glyph. The loader checks every row of runs. Only the `ERBitmapFont` that
points at the tables needs RAM, one per family and size. `er_assets_load_pack()` takes those from `calloc`, and the Flow B
runtime has no heap, so it uses a variant that takes them from an array the firmware sizes
(`ErbConfig::fonts`). The heap path lives in its own file (`er_assets_heap.c`), so a Flow B firmware
never links the allocator. The struct holds pointers, so it can't live in the arena.

### The RP2040

On the slowest board the [spike](#performance) settled two placement rules:

- **The VM's dispatch loop runs from SRAM when it fits.** In flash, it and the engine evict each other from the
  16 KB XIP cache, which cost the spike's 2.1 KB loop about 6 points. The runtime marks the loop with
  `ERB_VM_HOT`, for a port to define to its RAM section. The whole instruction set makes it about 12 KB, more
  than the watch-face board has beside its framebuffer, so that example leaves it empty and the loop in flash.
- **Bytecode stays in mapped flash.** It is small and read once per instruction.

The interpreter doesn't recurse in C: a call pushes a frame on the register stack in the arena. So the
VM adds one fixed C frame to the stack, whatever the app does. That matters here: the main stack already
reaches about 7.5 KB, and `SCRATCH_X` is not free for code.

## The VM

### Values and registers

The VM is register-based. Each function declares how many registers it has and the type of each one, in
the `types` table, and a register keeps that type for the whole function. Registers are 32-bit cells; a
64-bit value or a node handle takes two adjacent cells, the first even.

| Type     | Holds                                                                                             |
| -------- | ------------------------------------------------------------------------------------------------- |
| `int`    | A 32-bit signed integer                                                                           |
| `bool`   | 0 or 1                                                                                            |
| `float`  | An IEEE single                                                                                    |
| `int64`  | A 64-bit integer: times from `Date.now()` and `performance.now()`, and numbers past the int range |
| `double` | An IEEE double, only for values worked out at boot                                                |
| `string` | A string reference: a constant's index, or a string buffer in the arena. Never a pointer          |
| `enum`   | An index into an interned set                                                                     |
| `node`   | A node handle: the engine's `ERNodeRef`, a pool tag and a creation serial                         |
| `anim`   | An animation or animated-value handle the app owns                                                |

There are no pointers anywhere in the VM's values. A string, a node, a list row, and a function are all
reached by index, through tables the verifier has checked or handles the runtime checks.

### Instructions

Every instruction is one 32-bit word, little-endian: the opcode in bits 0–7, `A` in 8–15, then either
`B` in 16–23 and `C` in 24–31, or a 16-bit `Bx` in 16–31. `Bx` is unsigned for an index and two's
complement for a branch offset, which counts words from the next instruction. An instruction that needs
more takes one extension word after it.

Each opcode has one fixed form and length, from one opcode list the compiler and the runtime share:
`ERB_OPCODES` in `runtime/erb_format.h`, which also gives each opcode's operands and extension word.
So the verifier walks a function from its first word and knows where every instruction starts; an
extension word is never an instruction, and a branch into one is rejected. The families:

| Family        | Instructions                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Moves         | `MOVE`, `LOADI` (signed 16-bit immediate), `LOADK`, `LOADK64`, `LOADS` (a string constant), `LOADE` (an enum value)                                                                                                                                                                                                                                                                           |
| Slots         | `GET`, `SET` per slot type. `SET` on a tracked slot sets its dirty bit when the value changes                                                                                                                                                                                                                                                                                                 |
| Lists         | `LEN`, `ROWGET`, `ROWSET`, `APPEND` (a row from consecutive registers), `CLEAR`, `POP`, `KEEP`, `SLICE`, `REMOVE` (one row), `SPLIT` (a string's pieces)                                                                                                                                                                                                                                      |
| Whole numbers | `ADD`, `SUB`, `MUL`, `NEG`, `ABS`, `MIN`, `MAX`, `DIV`, `FLOORDIV`, `CEILDIV`, `ROUNDDIV`, `MOD`, each in 32 and 64 bits                                                                                                                                                                                                                                                                      |
| Floats        | `FADD`, `FSUB`, `FMUL`, `FDIV`, `FNEG`, and `FMATH` with a function: `sin`, `cos`, `tan`, `sqrt`, `abs`, `round`, `floor`, `ceil`, `min`, `max`, `atan2`, `pow`, `mod`; the same set on `double`                                                                                                                                                                                              |
| Conversions   | `ITOF`, `FTOI`, `LTOF`, `ITOL`, `LTOI`, `DTOI`, `FTOD`, `DTOF`                                                                                                                                                                                                                                                                                                                                |
| Comparisons   | `EQ`, `LT`, `LE` per numeric type, `SEQ` for strings, `NOT`, giving a `bool`; `SHAS` (a string includes another), `SCMP` (two strings' order); `SSTART` and `SEND` (a string starts or ends with another), `SFIND` (where one is in another), `SLEN` (a string's length as JS counts it), `SNUM` (the number a string spells, as `Number`, `parseInt` or `parseFloat` reads it, into a float) |
| Control       | `JMP`, `JT`, `JF` (forward only), `JDIRTY` (any bit of a dirty set), `LOOPSET`, `LOOP` (the only backward branch), `RET`                                                                                                                                                                                                                                                                      |
| Calls         | `CALL` a package function, `CALLN` a native import, `AVAIL` (whether an optional module is there), `CALLNS` (a native import whose string result it copies into a string slot), `LOADFN` (a callback of a set, or none, into a function register) and `CALLI` (the callback a function register names, with its arguments in consecutive registers; a fault when it holds none)               |
| Text          | `FMT` into a string buffer or a text node's slot: literal, int, int64, float (as JS prints it), string, boolean word; `toFixed`, `padStart`, `slice`, `toUpperCase`, `toLowerCase` and the trims                                                                                                                                                                                              |
| Logging       | `FMTLOG` (the text built so far, as one line to `ErbConfig::log`: a `console.*` call)                                                                                                                                                                                                                                                                                                         |
| Props         | `PROPS` (start the scratch from a constant prop set), `PSET` per value kind, `SPANS`, `COMMIT` (to a node)                                                                                                                                                                                                                                                                                    |
| Nodes         | `BUILD` (a branch or row template), `DESTROY`, `SCROLL`, `FOCUS` (give a node the focus), `BLUR` (take it from the focused input, or with A set from any node), `INPUT` (read a text input), `SCROLLAT` (a scroll position and its range), `SCROLLE` (a scroll that eases there)                                                                                                              |
| Timers        | `TSTART` (function, ms, repeat; gives an id), `TCLEAR`, `TSTOP` (every timer that runs a function)                                                                                                                                                                                                                                                                                            |
| Animation     | `ASTART` (a descriptor, with `toValue`s from registers), `ASTOP`, `AVSET`, `AVGET`                                                                                                                                                                                                                                                                                                            |
| Vectors       | `VTAPE` (a tape and its paints into the scratch), `VSET` (a float of it), `VCOMMIT` (to a node, with the tape's paints), `VDIRTY`, `VPAINT`, `VGRAD`, `VCOMMITP`                                                                                                                                                                                                                              |
| The panel     | `SCREEN` (the real width or height)                                                                                                                                                                                                                                                                                                                                                           |
| Event data    | `EVT` (`x`, `y`, `dx`, `dy`, `vx`, `vy`, the fingers down, a layout field, where a press is on its node), `NOW`, `DATENOW`, `DATEPART` (a part of the local date at a time: hours, minutes, seconds, weekday, day, month or year), `RANDOM` (a float from 0 up to 1)                                                                                                                          |
| Faults        | `TRAP`, with a reason: what a lowered `throw` or an unreachable branch becomes                                                                                                                                                                                                                                                                                                                |
| Effects       | `EFFECT` (queue an effect to run after this update pass)                                                                                                                                                                                                                                                                                                                                      |

A new instruction is a minor version bump; an old runtime rejects a package that uses one at its version check.

`PSET` converts: a float dimension to a whole pixel, an opacity to the engine's byte, a color as ARGB. The engine's own range checks still apply on top.

### Arithmetic

The rules are JavaScript's wherever an int can hold the answer:

| Operation                                | Rule                                                                                                                                            |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `+`, `-`, `*`, negation, `Math.abs`      | Saturate at the int range (the int64 range in 64 bits). `-INT_MIN` and `abs(INT_MIN)` are `INT_MAX`                                             |
| `a / b` kept whole                       | Truncates toward zero. `b == 0` saturates by the sign of `a`, and `0 / 0` is 0. `INT_MIN / -1` is `INT_MAX`                                     |
| `Math.floor`, `ceil`, `round` of `a / b` | Exact, from a 64-bit quotient. Halves round up. The zero divisor and range as above                                                             |
| `a % b`                                  | The dividend's sign, as JS and C agree. `b == 0` and `b == -1` give 0                                                                           |
| Float to int                             | Truncates toward zero, NaN is 0, out of range saturates                                                                                         |
| Float `Math.round`                       | Halves up, as JS rounds, not away from zero as C's `roundf` does                                                                                |
| Float maths                              | IEEE single, through the C library's float functions. Division by zero gives an infinity or NaN, and the conversion rules handle it at the edge |
| A dimension prop                         | Rounded half up to a whole pixel, clamped to the `int16` range, NaN as 0                                                                        |
| Comparisons with NaN                     | False                                                                                                                                           |

None of these is a fault. An app's arithmetic always has an answer, so it can't stop the app.

### Calls and the stack

`CALL` takes its arguments from consecutive registers, which become the callee's first registers; the
callee's other registers start at zero, and its result comes back in the first argument register. Calls
go only to package functions by index, or to native imports by index. There are no function values, so
the call graph is known at load.

The call graph must be acyclic; the compiler already rejects recursion. The package lists a callee after
every function that calls it, so a call to an earlier function, or to itself, is rejected at once, and
the verifier works out each function's deepest path in one pass from the last function back. It checks
the register stack holds the deepest path from any function; a frame is its registers plus three cells
of bookkeeping. A stack overflow can't happen at run time.

A native import is called with its arguments as 32-bit cells from consecutive registers, and its result
goes in the register after them, so it can be of another type. A record is its fields one by one,
in order, as an argument and as a result, whose fields go in the registers after the arguments. An int64 starts on
an even register, as every 64-bit register does, so the registers may have a gap the cells don't. A string argument
goes as a cell that holds it in place. A string result is copied into the string slot `CALLNS` names, which the
result register then reads, and only `CALLNS` calls an import that returns one. A record's strings are copied into
that slot and the ones after it, one each. A native event's handler is entered with its values laid out the
same way, and reads a string in place while it runs. A native can't call back into the VM. Work that takes time
reports back later by posting an input or an event, which the runtime delivers like any other.

An import or event that names an optional module doesn't have to be there. The package lists every method and
event of an optional module, and the module is there when the firmware has them all; when it isn't, none of them
is matched. The boot function reads each module with `AVAIL` into a slot the app reads. A `CALLN` to a module that
isn't there stops the app, naming the method, and its events never run a handler.

### Loops and the instruction budget

`LOOP` is the only backward branch. Its counter register is set by a `LOOPSET` with a constant bound and
written by nothing else, so every loop runs at most a known number of times. With an acyclic call graph
that makes the worst case of every entry point a number the verifier works out at load.

Each run of an entry point has an instruction budget, the firmware's `ERB_EVENT_BUDGET` (a CMake
option, 100,000 by default), counted in instructions executed. A run is one call from the runtime: a handler, one update
pass, one effect, or one queued event. An event as a whole is bounded by the pass limit in
[Running an event](#running-an-event), not by the budget.

The verifier works out each entry point's worst case in the same unit:
the longest path through the function's branches, a loop its costliest pass times its bound, a call its callee's
worst case, and a `BUILD` the nodes its template creates. Of the branches a test picks between only the costliest
counts, so an update's worst case holds its largest page, not every page. Branches go forward, so one pass over
the code is enough: it keeps the most any path has run on arriving at each branch target still ahead, up to 16 of
them at once. A function with more is summed instead, every instruction once for each pass of the loops around
it, which is never less.

When an entry point's worst case fits the budget, it runs with no counting at all. Otherwise the VM
counts exactly: at every branch, `LOOP`, `CALL` and `RET` it charges the instructions run since the
last one, and `BUILD` charges its nodes. Between those, code runs straight through, so the count costs a
subtraction per branch rather than per instruction. Running out is a fault: the app stops with the
error screen, and the log names the line it ran out at.

The unit is an instruction, not time. A native import counts as one; its own time is the firmware's.

The build works out the same worst cases, and warns of an entry point past the budget: the default one, or
the firmware's with `--limits`. See [the instruction budget](../guides/memory.md#the-instruction-budget).

### Running an event

An event is anything the host or the engine delivers: a touch callback, a responder query, a timer
firing, an animation finishing, a host input changing, the wall clock being set, or the boot itself. One
event runs like this:

1. The runtime enters the function bound to it, with the event's data readable through `EVT`.
2. When it returns, if any dirty bit is set, the runtime runs the panel's update function. Updates test
   their dirty sets with `JDIRTY` and re-set only the nodes that read a changed slot, then check effect
   dependencies and run the effects whose dependencies changed.
3. If the effects set state, the update runs again. More than 50 passes is a fault, the same limit at
   which React reports an update loop. The fault carries the function and offset where an effect last changed a
   state, or none when no effect did.
4. Events that arrived while the VM was running (an animation stopped by the handler finishing at once,
   a layout callback) were queued; each now runs in turn, with its own budget.
5. Control goes back to the host, which commits the frame as it does now.

The VM is never re-entered. That is what keeps the stack bound in the arena exact. A full event queue is
a fault: it only happens when events keep raising each other. A responder query must answer at once, so
one that arrives while the VM runs says no.

A native event the firmware posts with `erb_native_post()` runs its handler, entered with the event's values,
then the update, as one event. It is never queued: one posted while the VM runs is refused, and the firmware
posts it again next frame, so a burst of them can't fill the queue. The handler runs each `useNativeEvent` of the
event whose component is mounted: from the conditions it is built under and its list row being in use, all read
before any of them runs, as Flow A calls the subscribers it had when the event came.

An effect is queued by `EFFECT` from the update (or from the boot function, for a mount effect) and runs
after the pass, as its own run with its own budget, before any other queued event. The mount effects of the
components in a branch run when the branch is built, not at load.

### Strings and text

A string register is 0 (the empty string), a constant's index plus 1, or the top bit and a buffer's offset
in the arena; only the VM makes one, so it never points anywhere else. A string is a constant or a buffer.
Building one (a template literal, `toFixed`, a text node's content)
goes through `FMT` into a string buffer, and each buffer has a cap. Past the cap
the string is cut short and reported. A constant string is never copied:
the engine gets a pointer to it in flash.

The engine keeps no text of its own, so a node's text is one of two pointers. A constant
text is a string prop, and the node points at it in the package. A text the update builds has a string slot
of its own in the arena, sized by the compiler to the most it can hold: `FMTTEXT` writes it there and
points the props at the slot. Each row of a list has its own. A span's text is constant, and `SPANTEXT`
points the span at it. A register's string never becomes a node's text or a span's, since it would be gone
before the engine draws; a font family set by code is looked up, and the node is given the font registry's
own copy of the name.

Floats print as JavaScript prints them where it matters: `Infinity`, `-Infinity`, `NaN`, and `0` for
negative zero.

### Nodes and handles

The VM never holds an `ERNode*`. A node is reached through the engine's `ERNodeRef`: the 16-bit pool tag
and the 32-bit serial the node got when it was created, so a slot reused by a newer node no longer
matches. The engine's touch state holds nodes the same way, through `er_node_ref` and `er_node_deref` in
`er_scene.h`. A handle takes two register cells, or 8 bytes in a slot.

Every instruction that touches a node resolves its handle first, and so does an animation leaf when it
starts. An empty handle, on a node not built yet, only stops the leaf. A template's nodes get their handles
as they are built; a node that code reaches later (a ref, an updated prop, a row) keeps its handle in a
slot.

## Loading and booting

`erb_load()` does everything below in order, and builds nothing until every check has passed. Steps 1
to 6 only read the new package, so a reload that fails there leaves the running app exactly as it was.

1. Read the container: magic, version, section bounds, CRC (`er_container_read`). Then ask the firmware's
   [verify hook](#signed-packages), if it has one.
2. Check the tag, that every section is of a known type, and that there is exactly one program section and at most
   one asset pack and debug section. A package with an assets reference in the pack's place takes the firmware's pack, once its
   length and CRC match.
3. Check the header: format, ABI level, flags.
4. Pick the first panel whose [check](#layout-checks) passes for the size the firmware passes. A size no
   check takes fails here.
5. Compare `arena_bytes`, `node_count` and every need with what the firmware reserved.
6. Verify every table and every function (the [rules](#verifier-rules) below), check the asset pack
   without registering anything, and resolve every import and input.
7. On a reload, tear down the running app (below). Then register the asset pack in place; it was
   checked whole in step 6, so registering it can't fail part way.
8. Zero the arena and write each slot's initial value.
9. Run the panel's boot function: the values worked out from the real screen size (`SCREEN` reads it), and the
   states that start at one.
10. Build the root template: create the nodes, apply each constant prop set, wire the bindings. The root node
    takes the real screen size.
11. Run the update with every dirty bit set, so every state-driven prop gets its first value.
12. Run the mount effects, then set the root.

A failure at any step stops the load, with a reason the error screen shows. From step 7 on, the old
app is gone. A failure there (a `TRAP` in the boot function, or nodes the engine couldn't give, which
step 5 should prevent) tears down what was built and shows the error screen; it doesn't bring the old
app back.

### A new screen size

`erb_set_screen_size(width, height)` gives the running app a new size with its state kept, for a panel that
rotates live or a window that is resized. It runs the layout checks for the new size first. When they pick the
panel that is running:

1. `SCREEN` reads the new size, and `er_set_screen_bounds()` and the root node take it.
2. The panel's resize function runs, if it has one. It works the values `SCREEN` gives out again, as the boot
   function did, and toggles a tracked slot of its own. It appends no list items, sets no state that starts at a
   boot value and reads no `AVAIL`.
3. The update runs. That slot's dirty bit guards the props and drawings that read only boot values, and is
   one of the bits that guard everything else the update sets, so all of it is set again. A dep-driven effect
   whose deps changed runs, and mount effects don't.

An app that reads no screen size has no resize function, and only step 1 happens. When the checks pick another
panel, or none, the call returns false and changes nothing, and the
firmware loads the package again with `erb_load()`, which starts the app over at the new size.

**Teardown**, for a reload or a failed load: cancel the timers, stop the animations, destroy the
animated values and the nodes (`er_reset`), clear the image and font registries, and clear the arena.
Two pieces this needed from the engine and asset loader:

- **Clearing the image registry.** `er_reset` keeps registered images, and registering a pack only
  replaces images by name. So images the old pack had and the new one doesn't would still point at the
  old pack.
- **Checking a pack without registering it.** `er_assets_load_pack` changes the registries as it parses,
  so step 6 needs a check-only pass, as `er_container_scan` is for the container.

Both are in now: `er_image_clear()` and `er_font_clear()`, and `er_assets_check_pack()`. A pack whose
image pixels aren't word-aligned (only a version 1 pack can have them) is rejected, since the engine
reads them in place as words.

## Verifier rules

Every rule here is checked once, at load. Each has a reason the error screen shows; the runtime's tests
build a package that breaks one rule and check it is rejected with that reason.

| Area      | Rule                                                                                                                                                                                                                                                                                         | Reason shown                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Container | `ERCF` magic, version 1, every section in bounds, the CRC matches; padding sections are zeros; a signature section is the last                                                                                                                                                               | not a package / corrupt                                                                            |
| Container | The firmware's verify hook, when it has one, takes the package                                                                                                                                                                                                                               | not signed for this firmware                                                                       |
| Container | The tag is `erb`; one program section; at most one asset pack and one debug section; each of them, and a signature section, 4-aligned; no section of an unknown type                                                                                                                         | not a Flow B package                                                                               |
| Header    | `format_major` equal, `format_minor` not newer, flag bits known                                                                                                                                                                                                                              | built for a newer runtime                                                                          |
| Header    | `engine_abi` within the firmware's range                                                                                                                                                                                                                                                     | built for engine ABI _n_                                                                           |
| Header    | A check passes for the real size, and every check run is well formed                                                                                                                                                                                                                         | no layout for _w_ × _h_                                                                            |
| Header    | The panel's arena bytes, nodes and each need fit what the firmware reserves; every resource id is known and named once                                                                                                                                                                       | needs _n_ B, firmware reserves _m_                                                                 |
| Tables    | Every table in the section's bounds, 4-aligned, for a declared panel or every panel; none of the panel's tables overlapping another or listed twice; a length that is a whole number of records                                                                                              | malformed table                                                                                    |
| Tables    | The required tables are present (`arena`, `slots`, `templates`, `functions`, `types`, `code`); no unknown table id; every reserved field 0 (reported with its record's reason)                                                                                                               | malformed table                                                                                    |
| Strings   | Every offset in bounds and in order; every string NUL-terminated inside the table and valid UTF-8                                                                                                                                                                                            | malformed string                                                                                   |
| Arena     | Regions inside `arena_bytes`, aligned, not overlapping; their sum is what the panel declares                                                                                                                                                                                                 | bad arena layout                                                                                   |
| Slots     | A known type; inside its region, aligned to its type; not overlapping; a dirty bit in range for tracked slots; a valid `init` for the type; an enum set or row layout that exists; no more animated values than the needs declare                                                            | bad state layout                                                                                   |
| Lists     | Row fields inside the row size, a known type, a cap for each string field; the pool holds `cap` rows                                                                                                                                                                                         | bad state layout                                                                                   |
| Props     | Every prop id is in the firmware's ABI table; the value's kind matches the prop's; an enum value in range; a string index valid and, for a text prop, not past the firmware's cap; an image name in the asset pack or built in                                                               | bad prop                                                                                           |
| Templates | Known node types; child counts consistent, so the pre-order list is one tree; a node count within the panel's; handle slots of type `node`; an element's children allowed for its type                                                                                                       | bad template                                                                                       |
| Bindings  | Each event bound to a function of the matching kind; each animated binding to an animated-value slot and an animatable prop that isn't a color; each interpolated one to an interpolation onto colors exactly when its prop is a color; each tape index valid                                | bad binding                                                                                        |
| Interps   | An animated-value slot; 2 to `ER_INTERPOLATE_MAX_POINTS` points; known flags and extrapolation modes                                                                                                                                                                                         | bad animation                                                                                      |
| Anims     | A known kind and easing; a group's children are later records and no child has two parents; at most `ERUI_MAX_GROUP_ENTRIES` children; the target a `node` or `anim` slot; the prop animatable                                                                                               | bad animation                                                                                      |
| Tapes     | Each tape's floats parse as ops with their argument counts; its floats, paints and gradients are within what the needs declare; every paint, gradient and stop index in range; 2 to `ER_VECTOR_GRADIENT_MAX_STOPS` stops                                                                     | bad vector tape                                                                                    |
| Functions | Code in bounds; register count and types valid; parameters and result typed; ends in `RET` or `TRAP`, so it can't run off its end; at most one resize function                                                                                                                               | bad function                                                                                       |
| Code      | Every opcode known to this format; every register operand below the frame size and of the type the opcode takes; `int64`, `double` and `node` registers on an even cell                                                                                                                      | bad bytecode                                                                                       |
| Code      | Every slot, constant, string, enum, prop, template, animation, tape and import index in range, and of the kind the opcode takes; `SET` only to writable slots; an enum write from the slot's own set                                                                                         | bad bytecode                                                                                       |
| Code      | Branch targets inside the function, on an instruction; only `LOOP` branches backward, on a counter set by `LOOPSET` with a constant bound and written by nothing else                                                                                                                        | bad control flow                                                                                   |
| Code      | `EVT` only in a function the runtime enters with an event of that kind                                                                                                                                                                                                                       | bad bytecode                                                                                       |
| Calls     | `CALL` targets a helper later in the table, with matching parameter and result types, so the call graph has no cycle                                                                                                                                                                         | recursive call                                                                                     |
| Calls     | The deepest frame sum from any entry point fits the register stack region                                                                                                                                                                                                                    | stack too deep                                                                                     |
| Calls     | Every function of a callback set is a callback, later in the table than each function that calls through the set, and all take the same parameters; `CALLI` passes those types, and counts as its set's deepest and costliest function; a function slot or row field names a set that exists |
| Imports   | Every import resolves to a native function the firmware registered with the same name, version and signature, unless it names an optional module, below `ERB_MAX_OPTIONAL_MODULES`                                                                                                           | missing native module _name_                                                                       |
| Events    | Every native event handler is a native event function whose parameters are its event's, and the event resolves to one the firmware registered (with no callback) with the same name, version and signature. Only an optional module's event has no handler, or may be missing                | missing native module _name_                                                                       |
| Inputs    | Unique names, sorted, each on a slot of a type the host can set                                                                                                                                                                                                                              | bad input                                                                                          |
| Keyboard  | Whole records; each layout, layer and row names the runs after the ones before it, with 1 to 255 layers, rows or keys; every key a known type with valid strings, one that types something has its text, and one that switches layer stays in its layout                                     | malformed table                                                                                    |
| Keyboard  | No more layouts, layers, rows and keys than `ERB_MAX_KEYBOARD_LAYOUTS`, `ERB_MAX_KEYBOARD_LAYERS`, `ERB_MAX_KEYBOARD_ROWS` and `ERB_MAX_KEYBOARD_KEYS`                                                                                                                                       | needs more than firmware reserves                                                                  |
| Debug     | Each table for a declared panel or all; one at most for this panel. Its `build_id` matches; parts in order, not overlapping; `function_count` is the program's; entries sorted, each on an instruction; each `file` and name an index into its strings, checked like `strings`               | debug table does not match                                                                         |
| Assets    | The pack passes the check-only pass (images have a size and word-aligned pixels, fonts are drawable, with word-aligned glyph tables); its fonts fit the firmware's font storage and the font registry                                                                                        | asset pack failed to load                                                                          |
| Assets    | A package with an assets reference: the section is 8 bytes and there is no asset pack beside it; the firmware keeps a pack, word-aligned, with the section's length and CRC-32                                                                                                               | built against an asset pack this firmware doesn't keep (a malformed section: not a Flow B package) |

### Run-time checks

Because of the rules above, the VM never re-checks an opcode, a register index or type, a branch target,
a table index from an operand, a call target, or the stack depth. What it does check, because it depends
on values only known at run time:

- a node handle's serial, on every node instruction;
- a list row index that comes from data, against the list's current length;
- a string's length against its target's cap, when it is built at run time;
- room in a list pool, the timer table and the completion waits;
- the instruction budget, only for entry points whose worst case exceeds it;
- the update pass limit and the event queue.

## Fault policy

There is one error screen for every failure an app can cause. It draws on its own path, with no
dependency on the app's tree and no allocation, and shows the reason, the source line when the package
has a debug table, and the amounts involved where they apply. Everything a package can do wrong ends in
one of three ways: the error screen, a reported skip that the app runs on past, or nothing at all.

| Failure                                                                        | When     | Effect                                                                                              |
| ------------------------------------------------------------------------------ | -------- | --------------------------------------------------------------------------------------------------- |
| No package installed                                                           | Boot     | Error screen                                                                                        |
| Any verifier rule, a size that doesn't fit, a missing import                   | Load     | Error screen. Nothing is built, and a reload leaves the running app as it was                       |
| A fault while booting (steps 9 to 12)                                          | Load     | Error screen. On a reload the old app is already gone                                               |
| Instruction budget exceeded                                                    | Run      | Error screen. The app's state can't be trusted after a handler stopped part way                     |
| More than 50 update passes, or a full event queue                              | Run      | Error screen: the app is in a loop                                                                  |
| A list read past the list's end                                                | Run      | Error screen, as the `TypeError` would be in Flow A                                                 |
| `TRAP`                                                                         | Run      | Error screen with the trap's reason                                                                 |
| A native import reports failure                                                | Run      | Error screen, naming the module                                                                     |
| A call to an optional module the firmware doesn't have                         | Run      | Error screen, naming the method                                                                     |
| A stale node handle                                                            | Run      | Debug package: error screen. Release package: the instruction does nothing, and it is reported once |
| A full list, a string cut short, a full timer table, too many completion waits | Run      | Skipped or cut short and reported once per place                                                    |
| A node the engine can't give (a branch or row being built)                     | Run      | Error screen. The load-time node check makes this a firmware bug, not an app one                    |
| An image name that isn't registered                                            | Run      | The image doesn't draw, and it is reported once                                                     |
| Arithmetic of any kind                                                         | Never    | Always has a defined answer                                                                         |
| A fault in native code: an engine or firmware bug, a watchdog reset            | Hardware | Recorded in no-init RAM, shown on the error screen after the reset, traced with `decode-fault`      |

"Reported" means one line through the runtime's log hook, once for each place in the app that can hit
it, naming the limit to raise.

A fault inside an engine callback (a touch handler, an animation finishing) is recorded at once, and the
next `erb_tick()` tears the app down and shows the error screen, so the engine is never reset from inside
its own dispatch.

The release/debug split for stale handles comes from the package's debug flag, not the firmware's, so
the same firmware runs a strict development package and a forgiving release one.

## Performance

Measured on hardware on 2026-11-01, with scripted taps. Frame work is the app's share of a frame in a tap phase: input,
commit, present and tick.

| Board and app           | Frame work    | Worst frame | Load at boot | Flash, with the package | RAM left                       |
| ----------------------- | ------------- | ----------- | ------------ | ----------------------- | ------------------------------ |
| CYD (ESP32), thermostat | 1.5 to 5.7 ms | 134.4 ms    | 34.7 ms      | 570 KB                  | 12.6 KB static DRAM            |
| RP2040, watch face      |               | 57.0 ms     | 12.0 ms      | 480 KB                  | 5.0 KB heap beside framebuffer |
| RP2040, thermostat      |               | 301.8 ms    | 45.1 ms      | 533 KB                  | 5.0 KB heap beside framebuffer |

A handler peaks at 126 instructions in the watch face and 613 in the thermostat, of the budget's 100,000. The runtime
doesn't use the heap, and a board's link fails if its framebuffer stops fitting. Nearly all of a slow frame is software
rendering in `er_commit`, not the VM.

What the design takes from an early spike that hand-translated the thermostat's update and handlers to bytecode:

- **Constant props are a table, not code,** and **string state with a closed set of literals is an
  interned int slot.**
- **The dispatch loop goes in SRAM on the RP2040,** and bytecode stays in mapped flash.
- **The engine dominates.** `set_props` takes most of a dial drag's step, mostly hashing a
  1,120-byte `ERProps` for 19 nodes that rarely change. Cutting that engine work helps more than any VM tuning could.
- The budget check is charged only where a worst case can exceed the budget.

## The firmware's side

```c
#include "erb_runtime.h"

static uint32_t s_arena[ER_BOARD_ARENA_BYTES / 4];

static bool sensors_read(const int32_t* args, int32_t* result, void* context)
{
    *result = read_sensor(args[0]);
    return true; /* false stops the app, naming the module */
}

static const ErbNative s_natives[] = {
    {"sensors.read", 1, "i:i", sensors_read},
};

void app_start(const void* package, size_t package_bytes)
{
    const ErbConfig config = {
        .arena = s_arena,
        .arena_bytes = sizeof(s_arena),
        .screen_width = PANEL_W,
        .screen_height = PANEL_H,
        .natives = s_natives,
        .native_count = sizeof(s_natives) / sizeof(s_natives[0]),
    };
    ErbError error;
    if (!erb_load(package, package_bytes, &config, &error))
    {
        erb_show_error(&error); /* the error screen, with the reason */
    }
}

/* Each frame, from the loop that polls touch: */
erb_tick(elapsed_ms);
er_commit();
```

A native's signature is its result, a colon, then its parameters, each `i` (int), `b` (bool), `f` (float), `l`
(int64, two cells, low word first) or `s` (string, a cell that `erb_native_string()` reads and `erb_native_text()`
makes), or a record of them that names its fields in order, `{x:i,y:i}`; `v` as the result means none.
`erb_native_codes()` reads one into its values, a record's one by one. An entry with no callback is an event the
firmware posts with `erb_native_post(index, values)`, from the frame loop. Firmware with fonts in its packages gives the runtime room
for them (`ErbConfig::fonts`): an array of `ERBitmapFont`, one per family and size its apps
need. `on_fault` replaces the error screen when the firmware wants to handle a fault itself, and `log`
receives the reported limits and the fault that stops a running app
(`ERB: fault: instruction budget exceeded at App.tsx:13`). The error screen is the engine's (`er_error_screen.h`): it shows the
reason, the amounts (`arena: needs 41,210 B, firmware reserves 32,768 B`) and the source line. A refusal over an
engine limit names its build flag:
`values in one drawing (ERUI_MAX_VECTOR_TAPE): needs 1,412, firmware reserves 1,024 at App.tsx:41`.
`erb_error_message()` writes the same line for the firmware's log. A
package that fails to load leaves a running app under it until the next good load.

**Limits.** How large an app the firmware accepts is set by CMake options in `runtime/CMakeLists.txt`:
`ERB_EVENT_BUDGET`, `ERB_MAX_FUNCTIONS`, `ERB_MAX_FUNCTION_WORDS`, `ERB_MAX_LOOPS`, `ERB_MAX_IMPORTS`, `ERB_MAX_NATIVE_EVENTS`,
`ERB_MAX_KEYBOARD_KEYS`, `ERB_MAX_TEMPLATE_DEPTH` and `ERB_REPORT_PLACES`. The defaults suit most apps,
and a package past one is rejected with the reason. The engine's pool sizes stay the engine's `ERUI_*`
options. The runtime reads them at load time, so each is set once; its image name index follows
`ERUI_MAX_IMAGE_REGISTRY`.

A firmware with a package built into its image can keep that package's asset pack for hot reload, so
[code-only saves](#hot-reload) leave the pack out:

```c
const void* assets;
uint32_t assets_bytes;
if (erb_package_assets(built_in_package, built_in_bytes, &config, &assets, &assets_bytes))
{
    config.assets = assets;
    config.assets_bytes = assets_bytes;
}
```

`erb_input_find("steps")` looks an input up once, and `erb_input_set_int()` (or `_bool`, `_float`,
`_string`) sets it after that. `erb_set_wall_clock()` sets the time `Date.now()` starts from,
`erb_set_time_zone()` the minutes local time is ahead of UTC, which the `Date` getters add, and
`erb_seed_random()` seeds `Math.random()`, which otherwise gives the same numbers every boot.
`erb_set_screen_size()` gives the running app [a new screen size](#a-new-screen-size).

### The debugger's descriptors

The runtime exports `erb_debug` (`erb_debug.h`) and the engine `er_debug` (`er_debug.h`), so a debugger can read a
halted app by these two symbols alone, whatever the runtime's and engine's private names and struct layouts. Each
starts with a magic number and a version, raised when a field changes. Nothing on the board reads them; `erb_load()`
reads the magic once, so a link that drops unused data keeps them.

- `erb_debug` points at the running app: whether one is loaded, faulted, or in the VM; its `build_id` and layout;
  the arena; where the VM is (its function, instruction, and frame on the register stack, which the VM sets on each
  call and return); the last error, with each field's offset; each status's reason; and the engine's descriptor. A
  frame's first three cells are its caller (-1 for none), where the caller resumes, and the caller's frame. Its
  `update` flag, set by a debugger after it writes state, has the next `erb_tick()` run the update.
- `er_debug` points at the engine's pools (nodes, vector nodes, animations, animation groups, animated values,
  images, font families and TextInput texts), each an array of records with an in-use flag at an offset, the offsets of a node's
  fields, and the root's tag.

Each also has a `halted` flag a debugger sets whenever the board halts. The next `erb_tick()` and
`er_tick()` then count no time, so the app doesn't see the time it was halted as elapsed.
`gdb/erb.py` sets them on every stop, and on `erb file` when the board is halted, since attaching halts it without
a stop.

`gdb/erb.py`, in the npm package, reads them with an app's `app.erdbg` to show its source line, state, locals, pools
and nodes, and refuses a descriptor version or a `build_id` it doesn't match. A local is read from its frame on the
register stack: `erb where` walks the frames, and each frame's base gives its registers. CI runs it against the Linux host
(`npm run erb:gdb`). [Debugging on a board](../guides/debugging.md) is the guide to using it.

### The breakpoint hook

Testing the VM's place on every instruction from a debugger takes seconds per handler over a probe, so a firmware
built with `ERB_DEBUG_HOOK=1` has the VM test it instead. Without the option the VM has no code for it, and
`erb_debug.control` is NULL.

With it, `erb_debug.control` points at a table the debugger writes while the board is halted: up to
`ERB_DEBUG_STOPS` places (a function and an instruction, 16 by default), and a step (into, over, or out of a frame,
or to the next instruction the app runs). The VM tests one flag before each instruction; when it is set and the
instruction is a place in the table or ends the step, the VM calls `erb_debug_break()`, an empty function the
debugger keeps a breakpoint on. A step that reaches the return to the runtime stops there too, and the runtime also
calls it after each load, before any of the package's code runs, so the debugger writes its breakpoints for the
package that loaded.

The runtime calls it once more when the app faults, before the fault is handled, and when a load is refused.
`control.event` says which of these a call is. At a fault the handler that faulted is still on the register stack,
so the debugger reads its call chain and locals, and `erb_debug.error` has the reason. The stop needs no place in
the table and no breakpoint beyond the one on `erb_debug_break()`.

The debugger works out the places from `app.erdbg`: a breakpoint's line is each place a statement on it starts, and
a step's range is the statement it is in. A step that returns partway through a statement is run on to the next one
by the debugger, without stopping.

The hook stops at a place and tests nothing else. A breakpoint's condition, hit count and log message are the
debugger's: at each stop the script evaluates them on the host, from the frame's registers and the arena, and
resumes the board when the breakpoint doesn't stop. A pass costs a halt, a few reads over the probe and a resume.
The expressions are parsed and evaluated in the script, which runs no code on the board.

Code that runs from flash needs a hardware breakpoint on `erb_debug_break()`. GDB uses one where the debug server's
memory map says flash, so the map has to cover every bank the code is in. On a dual-bank STM32H7, OpenOCD's
`target/stm32h7x.cfg` declares the second bank only with `-c "set DUAL_BANK 1"` before it. Without it, code in the
second bank gets software breakpoints, which never fire.

### The debug adapter

`embedded-react debug-adapter` lets an editor debug the app in its own source. It speaks the Debug Adapter Protocol
on stdin and stdout, and runs GDB with GDB's own adapter (`gdb -i dap`, so GDB 14 or later with Python) and
`gdb/erb.py` loaded. A request about C goes to GDB as it came. A request about the app is answered from the script:

- A breakpoint in the app's source file goes to the hook, with its condition, hit count and log message. One on a
  line with no code moves to the next line that has some.
- A stop the hook made is shown as a stop on the app's line, and step in, over and out step the app. At any other
  stop they step C.
- A fault or a refused load is shown as an exception with the reason as its text, on the app's line when the app's
  code faulted. The adapter offers it as an exception filter, "Stop on app faults", which is on by default.
- The call stack has the app's frames inside the VM's frame, under whatever C the app called.
- An app frame's variables are its locals and the app's state, and every C frame has the state too. A list, a row
  and an object open to what they hold: the script says where each is, a scope or an expression and a path of
  names and row numbers, and the adapter hands that back to open it or to set a value in it.
- Hover and Watch in an app frame evaluate an expression over them, and `erb print` in the Debug Console reads the
  frame the editor has selected.
- A data breakpoint on a state is a hardware watchpoint, as `erb watch` sets. GDB's adapter has no data
  breakpoints, so these are the only ones. GDB places a watchpoint only as the board resumes, and one too many
  fails the resume, so the script asks the probe to place each one as it is set and refuses those it can't.

The script's commands need the board halted, so a breakpoint set while it runs halts it and resumes it.

Before a session starts GDB or the server, the adapter runs the GDB once to read its version and its Python. One
that is missing, older than 14, built without Python or linked against a Python that isn't installed fails the
session with a message that says which, and what to use. Espressif's GDB is a launcher beside one build per Python
version: it runs the build for the first Python on `PATH`, or a build with no Python when it has none for that
version. For that GDB the adapter looks for a Python it has a build for, first the ones ESP-IDF's installer made
and then `PATH`, and starts GDB with that one first on `PATH`.

GDB's own adapter runs on a thread, so a GDB built without threading refuses to start it. The check starts it once
to find out. For such a GDB the adapter runs `gdb -i=mi3`, and `gdb-mi.mts` stands where GDB's adapter does: it
answers the same requests from MI commands and turns MI's records into the same events, so the rest of the adapter
doesn't change. Requests about the app still go to the script, through MI's console command. It turns `mi-async`
on, so GDB reads commands while the board runs and a pause is a command. It answers breakpoints on C lines and
functions, the call stack, a frame's locals and registers, values that open and set, expressions, the step
buttons, pause and threads. It has no disassembly, no memory read and no log message on a C line. GDB prints a
logpoint's line of the app's among its own console output there, so the script starts it with a mark the adapter
gives it.

An editor starts the adapter with a configuration. `program` (the firmware's ELF) and `debugFile` (`app.erdbg`) are
needed, and `target` to attach to a board, as GDB's `target remote` takes it. The rest are optional:

| Field                                                       | What it does                                                                                                                                            |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gdb`                                                       | The GDB to run. `gdb` when left out.                                                                                                                    |
| `gdbInterpreter`                                            | `mi` runs GDB with GDB/MI, as a GDB built without threading is run without it.                                                                          |
| `server`, `serverReady`, `serverTimeout`                    | A GDB server to start and end with the session (its program and arguments), the text it prints when GDB can connect, and how long to wait for it in ms. |
| `setupCommands`, `postAttachCommands`, `disconnectCommands` | GDB commands to run before the ELF loads, once connected, and before the session ends.                                                                  |
| `environment`                                               | Environment variables for GDB and the GDB server, over the editor's own.                                                                                |
| `live`, `liveTcl`, `liveHalt`, `liveInterval`               | How the app's log and state are read while it runs: [While the app runs](../guides/debugging.md#while-the-app-runs).                                    |
| `args`                                                      | For a launch: the arguments of a Flow B host program `program` names, run under GDB.                                                                    |
| `stopOnAttach`                                              | Leaves the board halted once attached. It runs on when left out.                                                                                        |
| `source`                                                    | The app's entry file, when it isn't beside the debug file. The files it imports are found from its folder.                                              |
| `request`                                                   | `attach` or `launch`, for an editor that sends one request for both. Without it, the request the editor sent decides.                                   |
| `cli`                                                       | For the VS Code extension: the `embedded-react` CLI to run the adapter from, when it isn't the one in the project's `node_modules`.                     |

GDB leaves a board halted when it disconnects, so a configuration for OpenOCD ends with
`"disconnectCommands": ["monitor resume"]`. An attached board is never killed: the adapter detaches whether the
editor disconnects or terminates, and whatever it asks for the debuggee.

Some editors end a session by killing the adapter and every process it started, which gives it no time to resume
a halted board. So on macOS and Linux the adapter starts a small guard outside its own process tree, and the guard
runs the GDB server. When the adapter goes without having left the board, the guard connects a GDB of its own,
runs `disconnectCommands` and disconnects, and then ends the server, by force if it must.

Some editors show where a stop is and not why, so the adapter also prints a fault's reason and a watched state's
change to the console.

The script compares the debug file's build with the loaded app's after an attach and at each load, where it first
reads the file again in case a build rewrote it. On a mismatch the adapter refuses the session: it fails the
attach, or ends a session that has started with an `important` output event, and resumes the board. It also
deletes the stamp `flash --changed` goes by (`app.erpkg.flashed`, beside the package), so the next flash writes.

#### The simulator in GDB's place

With `"simulator"` in the configuration the adapter runs no GDB. It connects to the Flow B simulator
(`embedded-react dev --aot`), which answers the requests about the app that the script answers on a board, so the
editor's side is the same code. A launch starts the simulator and ends it with the session, and an attach takes one
that runs. `simulator` is `true` or where it listens (`localhost:3333`), `port` its port, `entry` the app's
component file, `screen` the panel's size, and `cwd` the app's project.

The simulator is the Flow B runtime built to WebAssembly with the hook and `ERB_DEBUG_HOST=1`, which has
`erb_debug_break()` call the host's `erb_debug_host_break()`. It runs in a thread of the dev server, and the page
only draws the panel the server sends. At the hook's call the thread decides what GDB's breakpoint on
`erb_debug_break()` decides on a board: a condition, a hit count, a log message, where a step ends. When the app
stops, the call doesn't return. The thread waits inside it and answers the debugger from the simulator's memory,
through the same descriptor and debug file, until the debugger resumes the app.

A probe has hardware watchpoints for a data breakpoint, and the simulator has none. While a state is watched it
arms the hook at every instruction and compares the state at each, so the stop names the statement that wrote it.

On an ESP32-S3's built-in JTAG, OpenOCD reads the flash mapping when GDB connects. On a chip that has already had a
debug session since its last power-on reset, that read fails. GDB then takes the code in flash for RAM and its
breakpoints never fire. Resetting the chip before GDB connects avoids it: the server's arguments end with `-c "init;
reset halt"`. Espressif's GDB picks its Python from the first `python3` on `PATH` and has none for a version it
wasn't built for, so `environment` sets a `PATH` with one it has.

The VS Code extension in `editors/vscode` registers the adapter as the `embedded-react` debug type and runs it from
the project's own `embedded-react` package. It is published with each release, at the same version. Any editor that hosts a debug adapter can run the same command. CI plays
an editor's session against the Linux host (`npm run erb:dap`).

### A hard fault with no probe attached

An app can't cause a hard fault, but firmware, a driver or a native module can. The firmware keeps an
`ERFaultRecord` (`er_error_screen.h`) in RAM the boot leaves alone, and its fault handler fills it:

- the program counter, the link register, the stack pointer and the address the fault touched,
- the core's fault status registers (CFSR, HFSR, MMFAR and BFAR on a Cortex-M3 or later),
- `ERUI_FAULT_STACK_WORDS` words of the stack (32 by default),
- and, when the fault came while the app's code ran, its function, offset, layout and `build_id`, with its
  source line when the package has a debug table. `erb_fault_record_app()` adds these.

The record is a fixed 268 bytes with the default stack words, and nothing in the handler allocates.

On a Cortex-M board, `er_fault_cortex_m.h` is the handler. `ER_CORTEX_M_FAULT_VECTOR(HardFault_Handler)` defines
the vector, and `er_cortex_m_fault_install()` takes the record, each region of RAM that holds a stack and a function to call
once the record is filled, which is `erb_fault_record_app` as it stands. The handler runs on a stack of its own,
reads stack words only inside the RAM it was given, and resets the core. The RP2040 example uses it. The ESP32
examples fill the record from ESP-IDF's panic handler, with the callers its unwinder finds in place of raw stack
words.

At the next boot the firmware logs the record as one line of hex (`er_fault_text()`), or sends it wherever it
reports faults, and `er_fault_show_recorded()` puts it on the error screen: the reason, the app's source line
beside the fault address, the address it touched and the link register.

`embedded-react decode-fault` traces it on the host, from the record, the firmware's ELF and the app's debug file:

```text
$ npx embedded-react decode-fault "fault record: 544652450101..." --elf build/firmware.elf
hard fault: bus error
  pc      0x0801a3c4
  address 0x00000024
  lr      0x0801a3b9
  sp      0x2001ff58
  CFSR 0x00008200
    PRECISERR: bus error at the faulting instruction
    BFARVALID: BFAR holds the address
  HFSR 0x40000000
    FORCED: another fault, raised to a hard fault

C call chain, rebuilt from 32 saved stack words:
  #0  0x0801a3c4  sensor_read+0x18          Src/sensor.c:88            [the faulting instruction]
  #1  0x0801a51e  thermometer_measure+0xa   Src/native_modules.c:41    [sure: calls sensor_read]
  #2  0x08032a10  erb_vm_run+0x8f4          runtime/erb_vm.c:1702      [likely: a call through a pointer]
  #3  0x0802f1c6  run_function+0x52         runtime/erb_runtime.c:759  [sure: calls erb_vm_run]
  The chain stops 128 bytes up the stack: callers past that aren't in the record.

App: App.tsx:41:7  onPress  (build 1a2b3c4d)
```

The record can be the hex alone, a line of the log, or a file that holds either. A firmware built as several
images, such as a bootloader and an application or a base firmware and a module it loads, takes `--elf` once for
each: a frame is then named whichever image it is in, and the chain is followed from one into the other. File and line come from the
toolchain's `addr2line`, found on `PATH` or named with `--addr2line`; without one the chain has function names
only. The app's line comes from `dist/app.erdbg`, or the file `--debug` names, when its `build_id` is the record's,
and otherwise from the line the board's own debug table gave.

#### How sure the call chain is

The board has no unwinder in its fault handler, so on a Cortex-M core the chain is rebuilt on the host from the
saved stack words. A word is taken as a frame only when it is a return address: it points into a function, with
the Thumb bit set, just past a call instruction. Each frame then says how well it fits the one below it:

| Frame    | What it means                                                                                                                                                                         |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sure`   | The call before the return address calls the function in the frame below                                                                                                              |
| `likely` | The call goes through a pointer, so it can't be checked against the frame below. A native module's function and a backend's callback are reached this way                             |
| `unsure` | The call is to some other function. Either the function it called jumped to the frame below (a tail call), or the word was left on the stack by an earlier call and never overwritten |

The first frame is the program counter itself and is exact, except after an imprecise bus error, where the
status line says the fault came some instructions earlier. The link register is used as the first caller only when
the call before it leads to the faulting function. A program counter outside the firmware's code means a call
through a bad pointer, and the chain starts from the callers.

What the chain can miss: a function that was inlined has no frame of its own, though `addr2line` names the inlined
line; callers further up than the saved words are not in the record; and a frame that keeps no return address on
the stack leaves no word to find. Read `sure` frames as fact, `likely` ones as very probably right, and an `unsure`
one as a hint to check against the source.

A stack overflow that faults while the core stacks its registers locks the core up before the handler runs, and
leaves no record. A watchdog resets the board, and the firmware reports a watchdog reset, as the RP2040 example
does.

### Package slots

A board keeps two packages in flash, each in a slot the firmware memory-maps. A slot is a header in a 4 KB erase
sector of its own, then the package, read in place:

| Offset | Type  | Field           | Meaning                          |
| ------ | ----- | --------------- | -------------------------------- |
| 0      | `u32` | `magic`         | `ERBS`                           |
| 4      | `u32` | `sequence`      | One more than the newest slot's  |
| 8      | `u32` | `package_bytes` | The package's length             |
| 12     | `u32` | `crc`           | CRC-32 of the 12 bytes before it |
| 16     |       |                 | `0xFF` to the end of the page    |
| 256    |       |                 | The rejection record, or `0xFF`  |
| 512    |       |                 | `0xFF` to the end of the sector  |

Flow A firmware on the ESP32-S3 boots a Flow A container from the same slots, in the same way, through
`bridges/quickjs/er_slot_reload.h`. Each flow reads the container tag (`erb_package_flow()`) and treats a slot holding
the other flow's package as empty, so switching firmware leaves it there. Its hot reload writes a whole app into staging as described below, and keeps a
code-only save in staging too: a container with the bytecode and a reference to the other slot's asset pack. At boot
that code runs on the whole app in the other slot, or the whole app runs alone if it doesn't load, and the slot with
the assets isn't written until a whole app replaces them. A whole app that throws as it starts stays active until the
next one, which goes into its slot rather than over the last app that loaded. `flash` refuses a Flow A container
without its framework section, since code saves run on the framework a slot holds.

There is no separate record of which slot is which. The valid slot with the newest sequence is **active**, and
the other is **staging**. A new package goes in staging with the next sequence, so writing one never touches the
package that is running. The package is written first and the header last, so a write cut short leaves the slot
with its older sequence or none, and it is still the one to write over.

`erb_package_slots_boot()` runs at boot, in place of `erb_load()`:

- The newest package loads: it is running.
- It fails, for any reason `erb_load()` gives, and the other loads: the other is running, and the failed slot's
  header is programmed to zeros, which takes no erase. The last good package is the newest again, so the next
  package is written over the failed one. The firmware shows the reason on the error screen for a few seconds
  first, saying the last good package is running. The reason is also kept in the failed slot, in a rejection
  record, so every later boot logs it too, until a package is written there.
- Neither loads: the error screen shows the newest one's reason. Both are kept, since a later firmware may run
  them.
- Neither slot has a valid header: the error screen says no package is installed, and how to install one.

The rejection record is the header sector's second page. `flash` and `pack` write the whole header sector, erased
past the header, so the page is erased when the header is cleared, and the firmware writes the record only then:

| Offset | Type  | Field        | Meaning                                  |
| ------ | ----- | ------------ | ---------------------------------------- |
| 0      | `u32` | `magic`      | `ERBR`                                   |
| 4      | `u32` | `text_bytes` | The reason's length with its NUL, to 244 |
| 8      | `u32` | `crc`        | CRC-32 of the reason                     |
| 12     |       | `text`       | The reason, as the error screen words it |

The firmware gives it the mapped slots, a function that clears a header, and one that programs pages, which
writes the record. Without that one, the record isn't kept. `runtime/port/erb_package_slots_esp32.c`
does this on ESP-IDF, and the RP2040 example does it in `main.c`.

`embedded-react flash` reads both headers from the board and writes staging, through `esptool` or `picotool`, then
resets it. That boot clears a package that fails, so the next `flash` doesn't take it for the last good one. That
`flash` prints the slot's rejection record, if it has one, before it writes over it. If the
header won't clear, the error screen says so. `flash` also checks the newest slot's package before it writes the
other, and a partial one, as a `pack` image cut short can leave, is written over first. On an
ESP32 it finds the slots in the board's partition table, as the partitions labelled `erb_a` and `erb_b`.
`embedded-react pack` writes a slot's image to a file instead, as a UF2 on the RP2040, for a factory line or a
board that isn't attached.

A package can still fail after it has loaded. That shows the error screen, and it stays the active package: it
passed verification, and rolling back would hide the fault.

## Hot reload

`embedded-react dev --device --aot` sends a package to a running board, using the Flow A reload transport's ERHR
frames. The firmware feeds `erb_package_reload_feed()` what its serial channel receives, between frames.

Two message types carry a package, one frame at a time:

| `message_type` | Name            | Payload                                 |
| -------------- | --------------- | --------------------------------------- |
| 2              | `PACKAGE_BEGIN` | `package_bytes` (`u32`)                 |
| 3              | `PACKAGE_CHUNK` | `offset` (`u32`), then the package data |

The host waits for a reply to each frame, one line in the board's log, before it sends the next. Writing flash stalls
the chip, and this way nothing arrives while it does, so a UART with no flow control loses nothing, and no board needs
the RAM for a whole package. The chunk size is the board's, stated in its first reply:

| Reply                             | Meaning                                                        |
| --------------------------------- | -------------------------------------------------------------- |
| `erb reload: ready <chunk_bytes>` | Send chunks of this size. All but the last are whole pages.    |
| `erb reload: got <bytes>`         | Send from this offset, which a repeated or lost frame can move |
| `dropped frame: <reason>`         | Send that frame again                                          |
| `hot reload: ok (...)`            | The new app is running                                         |
| `hot reload: <reason>`            | It isn't, and why                                              |

`PACKAGE_BEGIN` erases the staging slot's header and the room the package takes, 64 KB at a time so flash can use its
larger erase, and the chunks are then only written. Then the whole package
goes through `erb_load()`, in place:

- Verification fails: the running app is untouched, and the error screen shows the reason over it until a tap or the
  next good load. The slots stay as they were.
- It starts: the slot gets its header, with the next sequence, and becomes the active one. The other slot's package is
  the one to fall back on.
- It faults while starting: the old app is gone by then, so the error screen stays up. The slot gets no header, as a
  boot would have given up on it, so a reset runs the last package that started.

A slot's header is written only after its package has loaded, so a transfer cut short, or a reset at any point, leaves
the board with the last package that did. The receiver keeps which slot is staging from the boot's result rather than
reading the headers again, since a rejected package whose header wouldn't clear can read as the newest.

**Code-only saves.** When the board holds an asset pack, the `ready` reply names it:

```
erb reload: ready <chunk_bytes> assets <crc32, 8 hex digits> <bytes>
```

The host begins each save with the package [without its assets](#the-container). If the reply names the pack that
package was built against, it sends that one. If not, it begins again with the whole package, as it does for a
firmware that names no pack. So a save that changes a font or an image sends everything, and one that changes only
code sends the program and debug sections. The slots then only need room for those.

The pack on offer is the firmware's own (`ErbConfig::assets`) when it sits outside the slots, such as the one in a
package built into the image. Otherwise it is the pack in the slot of the last package sent whole, and that slot is
kept: a package without its pack goes into the other slot, and so does the next one, and the next package sent whole
too, after which its own slot is the one kept. Boot does the same: a newest package without its pack loads against
the pack in the other slot (`ErbPackageSlotBoot::assets`), and one that fails falls back to that slot's package alone.

The app runs in place from the slot those saves go into, so the receiver stops it before erasing that slot. A package
that then doesn't load, or a transfer that fails, leaves the package in the slot with the pack running, and the
reply and the error screen say so. A package written to the other slot that faults as it starts has torn the app down
too, so the same happens. A transfer cut short with nothing after it leaves the app stopped until the next save or a
reset.

The firmware gives `ErbPackageSlots` the `erase` and `program` functions, which only hot reload uses, and a buffer for
one chunk. After a reload, anything it looked up in the old app, such as `erb_input_find()`, needs looking up again.
The receiver is compiled in with `ER_BOARD_HOTRELOAD`, and is off in a release firmware.

## Left for later

- **Keeping state across a reload** when the slot layout hasn't changed. The `build_id` and a hash of
  the slot table are enough to tell.
- **The ESP32's placement rules.** Its flash cache behaves like the RP2040's, but the dispatch loop only
  moves to IRAM once that is measured.
