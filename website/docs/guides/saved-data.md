---
title: 'Saved data'
description: "Keep an app's settings through a power cycle: declare the fields in the app with savedData(), and implement the firmware's storage module once."
---

Saved data is what an app keeps through a power cycle: a brightness, a set temperature, a name, a unit. The app
declares the fields itself, each with a default, and reads and writes them by name. The firmware only stores
values under keys, through one standard [native module](./native-modules.md) called `storage`. It is written once
and never changes when an app's fields do, so an app can add a setting without a firmware build.

The same app works in both flows and in the simulators. On a firmware without the storage module it still loads, and
its fields hold their defaults.

## In the app

```tsx
import {useState} from 'react';
import {Pressable, Text, View, savedData, clearSavedData} from 'embedded-react';
import type {Int} from 'embedded-react';

interface AppData {
  brightness: Int;
  setTemp: number;
  vesselName: string;
  isFahrenheit: boolean;
}

export const Saved = savedData<AppData>({
  brightness: 80,
  setTemp: 21.5,
  vesselName: 'Boat',
  isFahrenheit: false,
});

export function App() {
  const [brightness, setBrightness] = useState(Saved.brightness);
  const dim = () => {
    const next = Math.max(0, brightness - 10);
    Saved.brightness = next;
    setBrightness(next);
  };
  return (
    <View>
      <Text>{Saved.vesselName}</Text>
      <Pressable onPress={dim}>
        <Text>Brightness {brightness}</Text>
      </Pressable>
      <Pressable onPress={() => clearSavedData(Saved)}>
        <Text>Reset</Text>
      </Pressable>
    </View>
  );
}
```

- **One declaration.** An app declares its saved data once, in a module-level `const`, in any of its files. Every
  field has a default, written as a literal.
- **Four types.** A field is an `Int`, a `number`, a `boolean` or a `string`. An `Int` is a 32-bit whole number, and
  a value with a fraction is cut to its whole part. A `number` is a 32-bit float. A string holds up to 255 bytes of UTF-8, and a longer one is cut there, at a whole character.
  Without an interface the types come from the defaults: `80` is an `Int`, `21.5` and `80.0` are numbers.
- **Reading.** `Saved.brightness` is the stored value, or the default when nothing is stored. The fields are loaded
  before the first frame, so a component can read one as it renders, and a `useState` or a `useRef` can start from
  one.
- **Writing.** `Saved.brightness = 40` stores the value at once. A write that doesn't change the field stores
  nothing.
- **Writing doesn't render.** A saved field is like a module-level `let`: setting it changes no state, so the screen
  shows it when a state changes. Keep a state beside a field the screen shows, as `brightness` above.
- **Clearing.** `clearSavedData(Saved)` removes every declared field from storage and puts each back to its default.

Don't write a field on every frame of a drag or an animation. Flash wears with each write, so store the value when
the gesture ends.

### Changing the fields

The field's name is the key the firmware stores it under. A name is letters, digits and underscores, at most 15
characters, which is the shortest key limit among the common stores.

- **Adding a field** needs nothing from the firmware. The new field reads its default, and the others keep their
  values.
- **Renaming a field** makes it a new field, which starts at its default.
- **Removing a field** leaves its value in storage, unused.
- **Changing a field's type** reads the default until the app next writes the field, which replaces the old value.
  An `Int` and a `boolean` are stored the same way, so a field changed between those two keeps its value: 0 reads
  as `false` and anything else as `true`, and `true` reads as 1.

The store belongs to the device, not to the app. A different app that declares a field of the same name and type
reads the value the last app left.

### Flow B

Flow B compiles the declaration away. Each field is a slot that boot loads from storage, and each write is a call that
stores it. A string field takes 256 bytes of RAM, since its length isn't known at build time.

- A field can't be read or set by code at module level, which runs before the fields are loaded. Read it in a
  component, a handler, an effect or a function.
- A state that starts from a field, `useState(Saved.brightness)`, is set from the field as its component is built,
  before it is shown.

### Simulators

The simulators have no firmware, so the values are kept in memory: they last through a hot reload and are gone when
the simulator closes. The Flow B browser simulator keeps them until the app is loaded again.

## In the firmware

The firmware implements the `storage` module: seven functions, in
[`runtime/storage_module.h`](https://github.com/TheMasterCoder007/embedded-react/blob/master/runtime/storage_module.h).

| Function                   | What it does                                                               |
| -------------------------- | -------------------------------------------------------------------------- |
| `getInt(key, fallback)`    | The integer stored under the key, or `fallback`                            |
| `setInt(key, value)`       | Stores an integer. An `Int` field and a `boolean` field (as 0 or 1) use it |
| `getFloat(key, fallback)`  | The float stored under the key, or `fallback`                              |
| `setFloat(key, value)`     | Stores a float                                                             |
| `getString(key, fallback)` | The string stored under the key, or `fallback`                             |
| `setString(key, value)`    | Stores a string of up to 255 bytes                                         |
| `remove(key)`              | Removes what is stored under the key, whatever its type                    |

The rules each function keeps:

- A get returns `fallback` when nothing is stored under the key, when what is stored has another type, and when the
  store failed to start.
- A set replaces what is stored under the key, a value of another type included.
- A key is at most 15 characters.
- The app reads its fields as it loads, so start the store before loading an app.

The ESP32 examples keep the values in NVS, in
[`examples/esp32/common/storage_nvs.c`](https://github.com/TheMasterCoder007/embedded-react/blob/master/examples/esp32/common/storage_nvs.c).
One function of it:

```c
#include "storage_module.h"

bool storage_nvs_get_int(const int32_t* arguments, int32_t* result, void* context)
{
    (void)context;
    int32_t value;
    const char* key = erb_native_string(arguments[STORAGE_GET_INT_ARG_KEY]);
    *result = s_open && nvs_get_i32(s_handle, key, &value) == ESP_OK ? value : arguments[STORAGE_GET_INT_ARG_FALLBACK];
    return true;
}
```

The functions go in the board's native table beside its other modules, the same table for both flows:

```c
static const ErbNative s_natives[] = {
    {CHIP_NAME_ENTRY, chip_name},
    /* ... */
    {STORAGE_GET_INT_ENTRY, storage_nvs_get_int},
    {STORAGE_SET_INT_ENTRY, storage_nvs_set_int},
    {STORAGE_GET_FLOAT_ENTRY, storage_nvs_get_float},
    {STORAGE_SET_FLOAT_ENTRY, storage_nvs_set_float},
    {STORAGE_GET_STRING_ENTRY, storage_nvs_get_string},
    {STORAGE_SET_STRING_ENTRY, storage_nvs_set_string},
    {STORAGE_REMOVE_ENTRY, storage_nvs_remove},
};
```

- **Floats.** A float argument is a cell holding the float's bits. `erb_native_float()` reads it and
  `erb_native_set_float()` writes a result. A store that keeps 32-bit values can keep the cell as it is.
- **Strings.** `erb_native_string()` reads a string argument, which is valid until the function returns.
  `erb_native_text()` returns one: the bytes must stay as they are until the call returns, so a static buffer does.
  When there is nothing stored, return the fallback's cell as it came.
- **Writes.** The app stores a value as soon as it changes. A firmware whose flash writes are slow, or that wants
  fewer of them, can queue the writes and flush them later. A get must still return the queued value.
- **Keep the app's data apart.** Give it its own namespace, partition or file, so an app's field can't take a key
  the firmware uses for itself.

The module is optional to the app. A firmware that leaves all seven functions out still runs every app: the fields
hold their defaults, and a write changes the value in memory until the power goes.

Of the board examples, the [ESP32-S3](./boards/esp32-s3.md) and the [CYD](./boards/esp32-cyd.md) have the module,
and the [desktop hosts](./boards/linux.md) keep the values in memory.

## Not supported

Lists and nested records as fields, and data kept apart for each app.
