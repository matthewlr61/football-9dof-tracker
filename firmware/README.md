# Firmware — Feather nRF52840 Express + SparkFun SEN-19895 v10

Planned firmware stack: **Arduino / C++ (PlatformIO + Adafruit nRF52 BSP)**.

## Target Libraries
- `SparkFun_ISM330DHCX` (6-DOF accel/gyro, ±4000 °/s, ±16 g, 9 KB FIFO, Wake-on-Motion FSM)
- `SparkFun_MMC5983MA` (18-bit ±8 G magnetometer)
- `Adafruit_Bluefruit_nRF52` (BLE 5.0 custom telemetry + bulk throw transfer service)
- `Adafruit_SPIFlash` (2 MB onboard QSPI flash circular buffer for throw logs)

## Exact Silkscreen Pinout (Verified Against Board Photos)

### Option A: 4-Wire SPI (Recommended — Fast FIFO Burst Reads)
Requires cutting `ACC` (`0x6B`) and `I2C` back-side jumpers on `SEN-19895`. Leave `SDX` and `SCX` intact!

| Feather Pad (Side) | SEN-19895 Pad (Front / Back) | Signal |
|---|---|---|
| `3V` (Right) | `3V3` | 3.3 V power (never 5 V) |
| `Gnd` (Right) | `GND` | Common ground |
| `SCK` (Right, `P0.14`) | `SCL` | Shared SPI Clock |
| `MO` (Right, `P0.13`) | `SDA` / `PICO` | SPI MOSI → Sensor SDI |
| `MI` (Right, `P0.15`) | `POCI` | SPI MISO ← Sensor SDO |
| `5` (Left, `P1.08`) | `ACS` | ISM330DHCX Chip Select (active low) |
| `6` (Left, `P0.07`) | `MCS` | MMC5983MA Chip Select (active low) |
| `9` (Left) | `INT1` | ISM330DHCX Wake-on-Motion / FIFO Watermark |
| `10` (Left) | `MINT` | MMC5983MA Data-Ready (optional) |
| `En` (Left) + `Gnd` (Right) | SPDT Switch `#805` | Hard battery cutoff (`En` → `Gnd` = OFF) |

### Option B: 400 kHz I²C (5 Wires — Zero Jumper Cuts)
Leave all back-side communication jumpers stock (`I2C`, `ACC 0x6B`, `SDX`, `SCX` intact).

| Feather Pad (Side) | SEN-19895 Pad (Front / Back) | Signal |
|---|---|---|
| `3V` (Right) | `3V3` | 3.3 V power |
| `Gnd` (Right) | `GND` | Common ground |
| `SDA` (Left) | `SDA` / `PICO` | I²C Data (`0x6B` IMU + `0x30` Mag) |
| `SCL` (Left) | `SCL` | I²C Clock (`400 kHz`) |
| `9` (Left) | `INT1` | ISM330DHCX Wake-on-Motion / FIFO |

## Sensor Axis Alignment Note (Printed on SEN-19895 v10 Back)
- **`+X`** points toward the **top Qwiic connector** (`sparkfun` text) → orient toward the football's nose (`+xB`).
- **`ACC-Z` (⊗ into back = out of front)** and **`MAG-Z` (⊙ out of back = into front)** are **opposite**! Negate `mag.z` in firmware so all 9 axes share a single right-handed frame.

## Capture Architecture
1. **Sleep:** nRF52840 in low-power sleep; ISM330DHCX running low-power wake-on-motion on `INT1`.
2. **Pre-trigger ring buffer:** Continuous 416–833 Hz 6-DOF + 200 Hz Mag in RAM to capture pre-release windup & initial attitude.
3. **Throw recording:** Accel/spin trigger latches throw recording into 2 MB QSPI flash until post-catch stillness.
4. **BLE Sync:** Advertise to Windows desktop app and burst-transfer the binary throw packet after catch.
