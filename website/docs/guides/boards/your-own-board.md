---
title: 'Your own board'
description: 'Flash and pack a board that has no example: describe it with --chip on the command line, or declare it once in boards.config.js.'
---

`embedded-react flash` and `pack` know the boards that have an example by name. A board of your own works with
either command as soon as its firmware keeps two [package slots](../../internals/flow-b-packages.md#package-slots).
Describe it on the command line, or declare it once in your project and use its name.

## With options

`--chip` takes the place of `--board`. It names the chip, and the chip picks the tool: `rp2040` for `picotool`, or
an ESP chip as `esptool` names it, such as `esp32`, `esp32s3`, `esp32c6` or `esp32p4`.

**An ESP32.** `flash` reads the board's partition table and finds the `erb_a` and `erb_b` partitions in it, so the
chip is all it needs:

```bash
npx embedded-react flash --chip esp32c6 --port PORT
```

`pack` runs with no board attached, so it has no table to read. Point it at the firmware's `partitions.csv`, or
give the two slots' addresses and the size of each:

```bash
npx embedded-react pack --chip esp32c6 --partitions ../firmware/partitions.csv
npx embedded-react pack --chip esp32c6 --slot-a 0x210000 --slot-b 0x290000 --slot-bytes 512K
```

The `erb_a` and `erb_b` rows need an offset in `partitions.csv`, since nothing here runs the build that would
place them.

**An RP2040.** It has no partition table, so `flash` and `pack` both take the slots. Their addresses are memory
addresses: the offset in flash plus `0x10000000`, where the chip maps its flash.

```bash
npx embedded-react flash --chip rp2040 --slot-a 0x10200000 --slot-b 0x10240000 --slot-bytes 256K
npx embedded-react pack --chip rp2040 --slot-a 0x10200000 --slot-b 0x10240000 --slot-bytes 256K
```

| Option                                    | What it gives                                                    |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `--chip <chip>`                           | The chip, and with it the tool                                   |
| `--partitions <csv>`                      | The slots, from the `erb_a` and `erb_b` rows of a partitions.csv |
| `--slot-a`, `--slot-b` and `--slot-bytes` | The slots, as two addresses and the size of each                 |
| `--flow-a`                                | The firmware runs Flow A, so the board takes a Flow A container  |

Numbers are decimal or hex, and a size takes `K` or `M`. A slot starts on a 4 KB erase sector and is a whole
number of them.

## In the project

Declare the board in a `boards.config.js` beside your `package.json`, and `--board` finds it next to the built-in
ones:

```js title="boards.config.js"
export default {
  'my-panel': {
    chip: 'esp32s3',
    partitions: '../firmware/partitions.csv',
  },
  'my-watch': {
    chip: 'rp2040',
    slots: [
      {address: 0x10200000, bytes: 0x40000},
      {address: 0x10240000, bytes: 0x40000},
    ],
  },
};
```

In a project whose `package.json` sets `"type": "commonjs"`, write `module.exports = {...}` in place of
`export default`.

```bash
npx embedded-react flash --board my-panel --port PORT
npx embedded-react pack --board my-watch
```

| Key          | What it gives                                                                             |
| ------------ | ----------------------------------------------------------------------------------------- |
| `chip`       | The chip, as `--chip` takes it                                                            |
| `partitions` | The firmware's `partitions.csv`, from the project's folder                                |
| `slots`      | Slot a, then slot b, in place of `partitions`                                             |
| `flowA`      | `true` when the firmware runs Flow A                                                      |
| `resetAfter` | How `esptool` resets the board after a command (its `--after`), when its default won't do |

An ESP32 needs `partitions` or `slots` only for `pack`: `flash` never opens the partitions file. A name can't be one a built-in board has.

The VS Code tasks that `create-embedded-react --board` writes pass a built-in board's name to `flash`. To flash
your own board from them, change that name in `.vscode/tasks.json` to the one in `boards.config.js`.
