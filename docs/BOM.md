# Bill of Materials (BOM)

## DigiKey Order

| Qty | Part | Mfr / DigiKey Part # | Est. Price | Weight | Notes |
|---:|---|---|---:|---:|---|
| 1 | **Adafruit Feather nRF52840 Express** | Mfr `4062` | \$24.95 | ~6 g | Cortex-M4F, BLE 5.0, 2 MB QSPI flash, built-in 200 mA LiPo charger (Micro-USB) |
| 1 | **SparkFun 9DoF IMU Breakout (ISM330DHCX, MMC5983MA)** | Mfr `19895` (`SEN-19895`) | \$45.74 | ~3 g | ±4000 °/s gyro (handles 667 RPM), ±16 g accel, 18-bit mag |
| 1 | **Adafruit 3.7 V 350 mAh LiPo Battery** | Mfr `2750` (`1528-2750-ND`) or short-cable `4237` (`1528-4237-ND`) | \$6.95 | ~8 g | Safely matches the Feather's 200 mA onboard charge rate (≤ 0.6C) |
| 1 | **Adafruit Mini SPDT Slide Switch** | Mfr `805` | \$0.95 | <1 g | Hard battery power cutoff on `EN` → `GND` (non-magnetic; avoids disturbing magnetometer) |
| 1 | **30 AWG Silicone Hookup Wire** *(optional if on hand)* | Mfr `3164` (`1528-3164-ND`) | \$4.95 | ~1 g used | Flexible soldered SPI/I²C interconnect (shock-proof vs. Qwiic plugs) |

- **Estimated DigiKey Subtotal:** ~\$78.59 (~\$83.54 with wire spool)
- **Estimated Installed Pod Weight:** ~18–22 g (< 5% of a 411 g football, including foam)

## Mechanical & Bench Supplies (On-Hand / Local)
- **Closed-cell EVA foam** (5–10 mm sheets) — central shock capsule + 12–18 mm spacer between LiPo and magnetometer
- **Kapton or electrical tape** — insulate PCB backs from the LiPo pouch
- **Hot glue or neutral-cure RTV silicone** — solder-joint strain relief *(avoid acetic-cure silicone, which corrodes copper/solder)*
- **Micro-USB data cable** — must carry data (not charge-only) for flashing and USB Serial debugging
- **Optional remote charge port:** 2-pin pigtail or flush charge pads wired to Feather `USB` (5 V) + `GND` under the laces
