# BLE 5.0 GATT Protocol — `Football-9DOF` (v2.0)

- **Device Name:** `Football-9DOF`
- **TX Power:** `+8 dBm` (BLE 5.0 2M PHY, 247-byte ATT MTU, 7.5 ms connection interval)
- **Primary Service UUID:** `9d0f0001-5b1e-4c7a-a921-1f8e4a3b0000`
- **Standard Services:** Device Information (`0x180A`) & Battery Service (`0x180F`)
- **Onboard Storage:** 2 MB QSPI Flash (30 × 64 KB throw slots + persistent calibration/config sector)
- **Auto-Power-Off:** 5 minutes idle → nRF52840 System OFF + ISM330DHCX `INT1` (`D9`) Wake-on-Motion (~0.19 g pickup/tap wakes instantly)

## Characteristics

### 1. Live Telemetry (`9d0f0002-5b1e-4c7a-a921-1f8e4a3b0000` — `NOTIFY`, 26 bytes @ 20 Hz)
| Offset | Type | Field | Scale / Meaning |
|---:|---|---|---|
| 0 | `uint8` | `state` | `0`=LIVE, `1`=ARMED, `2`=RECORDING, `3`=THROW_READY, `4`=SYNCING |
| 1 | `uint8` | `battPct` | `0–100%` |
| 2 | `uint16` | `battMv` | Battery voltage in mV |
| 4 | `uint16` | `throwCount` | Throws currently stored in 2 MB QSPI Flash (`0–30`) |
| 6 | `uint16` | `sampleCount` | Samples in latest throw |
| 8..13 | `int16[3]` | `ax, ay, az` | `0.000488 g/LSB` (±16 g) |
| 14..19 | `int16[3]` | `gx, gy, gz` | `0.140 dps/LSB` (±4,000 °/s) |
| 20..25 | `int16[3]` | `mx, my, mz` | `8.0 / 32768 G/LSB` (±8 G; `mz` aligned with `az`) |

### 2. Throw Buffer Bulk Sync & Flash List (`9d0f0003-5b1e-4c7a-a921-1f8e4a3b0000` — `NOTIFY`)
- **Flash List Response (`'Q'`):** `"LIST"` (4B) + `uint8 count` + `uint8 latestSlot` + repeated 8-byte entries (`uint8 slot, uint8 rsv, uint16 throwId, uint16 sampleCount, uint16 durationMs`).
- **Throw Sync (`'S'` / `'S'<slot>`):**
  1. **Header (20B):** `"F9DF"`, `throwId`, `sampleCount`, `preTriggerSamples`, `sampleRateHz` (416), `durationMs`, `flags` (bits 8..15 = QSPI slot).
  2. **Data Chunks:** Up to 10 × 22-byte `ImuSample` (`uint32 t_us`, `int16 ax,ay,az,gx,gy,gz,mx,my,mz`).
  3. **Footer (8B):** `"DONE"`, `uint32 checksum`.

### 3. Control (`9d0f0004-5b1e-4c7a-a921-1f8e4a3b0000` — `WRITE` / `WRITE_WO_RESP`)
| Bytes | Command |
|---|---|
| `'A'` | Arm throw auto-trigger (`|a| >= 3.5g` or `|gyro| >= 400 dps`, auto-saves to QSPI flash) |
| `'T'` | Force 2.5 s bench test throw (auto-saves to QSPI flash) |
| `'S'` or `'S'<slot>` | Sync latest throw (or specific QSPI slot `0..29`) over BLE |
| `'Q'` | List all throws currently stored in QSPI flash |
| `'E'` | Erase all throw slots in QSPI flash (keeps calibration) |
| `'Z'` | Enter Deep Sleep immediately (wake by moving/tapping ball on `INT1` or `UserSw`) |
| `'L'` | Return to 20 Hz Live Preview |
| `'B'` | Print battery + QSPI status to USB Serial |
