# examples/esp32

ESP32-family hosts, one self-contained ESP-IDF project per board. Each fetches its dependencies at
configure time, so it can be copied out of the repository and built on its own.

| Folder | Board | Flow | Guide |
|---|---|---|---|
| `esp32-s3b/` | Waveshare ESP32-S3-Touch-LCD-7 (800×480 RGB, PSRAM, Wi-Fi) | B, compiled package | [ESP32-S3](https://embedded-react.dev/guides/boards/esp32-s3) |
| `esp32-s3a/` | The same board | A, QuickJS runtime | [ESP32-S3](https://embedded-react.dev/guides/boards/esp32-s3) |
| `esp32-p4/` | Waveshare ESP32-P4-WIFI6-Touch-LCD-7B (1024×600 MIPI-DSI, PSRAM, Wi-Fi) | B, compiled package | [ESP32-P4](https://embedded-react.dev/guides/boards/esp32-p4) |
| `esp32-2432s028r/` | "Cheap Yellow Display" (240×320 SPI, no PSRAM) | B, compiled package | [ESP32 CYD](https://embedded-react.dev/guides/boards/esp32-cyd) |

`common/` holds the code more than one board builds: the Wi-Fi station and SNTP (`network.c`), the fault record
(`fault_record.c`) and saved data on NVS (`storage_nvs.c`).

Build and flash from inside the board's folder:

```bash
cd examples/esp32/esp32-s3b
idf.py set-target esp32s3
idf.py build flash monitor
```
