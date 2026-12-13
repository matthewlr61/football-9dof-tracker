# 9-DOF Football Flight Tracker

A custom 9-DOF inertial sensor pod installed inside an American football paired with a native Windows desktop application to reconstruct and visualize 3D flight trajectory, ballistic lateral drift, spin rate (RPM), wobble/precession cone, and aeroballistic wind angles using the 6-DOF equations of motion from **William J. Rae (2003), _Flight dynamics of an American football in a forward pass_**.

## Project Structure

```text
football-9dof-tracker/
├── docs/
│   ├── BOM.md                                 # Finalized DigiKey bill of materials & bench supplies
│   ├── RAE_2003_PHYSICS.md                    # 6-DOF equations, aerodynamic fits & IMU fusion plan
│   ├── football_flight_app_preview.html       # Interactive Rae (2003) 6-DOF UI & physics simulator
│   └── sensor_mount_and_wiring_blueprint.html # Mechanical cutaway mount sketch & SPI/I2C schematic
├── firmware/
│   └── README.md                              # nRF52840 + ISM330DHCX/MMC5983MA firmware plan & pinout
└── app/
    └── README.md                              # Windows native desktop app (stack TBD)
```

## Hardware Summary
- **MCU / BLE / Storage:** Adafruit Feather nRF52840 Express (`#4062`) — Cortex-M4F, BLE 5.0, 2 MB QSPI flash, built-in 200 mA LiPo charger
- **9-DOF IMU:** SparkFun 9DoF Breakout (`SEN-19895`) — ST ISM330DHCX (±4000 °/s gyro, ±16 g accel, 9 KB FIFO, FSM) + MEMSIC MMC5983MA (18-bit ±8 G magnetometer)
- **Power:** Adafruit 3.7 V 350 mAh LiPo (`#2750` / `#4237`) + non-magnetic SPDT slide switch (`#805`) on `EN` → `GND`

## Roadmap
1. **Hardware Build:** Order BOM, bench-test SPI/I²C readout over USB Serial, build centered EVA foam shock capsule.
2. **Firmware (`firmware/`):** High-rate throw-triggered FIFO capture to 2 MB QSPI flash + BLE burst sync + ISM330DHCX wake-on-motion sleep.
3. **Physics & Calibration:** Hard/soft-iron magnetometer calibration, lever-arm compensation, and Rae (2003) 6-DOF trajectory/drift estimator.
4. **Windows App (`app/`):** Select native stack (C#/.NET WPF/WinUI vs. Tauri + Three.js), wire WinRT BLE sync, and build 3D replay & telemetry views.
