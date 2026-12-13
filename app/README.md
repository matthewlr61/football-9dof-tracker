# SpiralLab Desktop App (Windows Native)

Native Windows desktop application (`pywebview` + Edge WebView2 + Three.js + NumPy/SciPy + `bleak` WinRT BLE) for **Football-9DOF**.

## How to Launch
Double-click [`launch.bat`](launch.bat) or run:
```powershell
C:\Users\matth\AppData\Local\Programs\Python\Python314\python.exe main.py
```

## Features
- **Bright Daylight Fixed-Orthographic 3D Stadium:** Alternating mowed green turf, white yard lines, hash marks, field numbers (`10–50–10`), goalposts, and pebbled leather football with stitched laces & ground shadow.
- **Fixed Ortho Views:** `Isometric Ortho`, `Sideline (X-Z)`, `Top-Down Drift (X-Y)`, `Behind QB (Y-Z)` + zoom controls.
- **Release Conditions Card:** Speed (`mph` & `ft/s`), launch angle ($\gamma_i$), spin rate (`RPM`, RH/LH), attack/sideslip ($\alpha_i, \beta_i$), pitch/roll/heading, peak accel (`g`), and optional ground-truth yardage re-fit.
- **Live BLE 5.0 & Calibration Wizard:** Live 20 Hz 3D rotating football, battery/QSPI status, 3 s Gyro Bias & 12 s Figure-8 Magnetometer calibration, Arm/Test/Sync/Deep-Sleep controls.
- **Complete CSV + JSON Archive (`app/data/throws/`):** Automatically saves `raw_imu.csv` (416 Hz), `flight_derived.csv` (Rae 6-DOF kinematics), and `metadata.json` for every throw, plus Throw A vs. B overlay comparison and raw 9-DOF data plots.
