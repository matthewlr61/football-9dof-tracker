# SpiralLab Desktop App — V1 Architecture Plan

## Stack
- **Shell:** Native Windows desktop window via `pywebview` (Windows Edge WebView2)
- **Backend (Python 3.14):**
  - `ble_manager.py` — WinRT BLE (`bleak`) client for `Football-9DOF` (20 Hz live stream, QSPI 30-slot browser, bulk sync, arm/test/erase/sleep)
  - `calibration.py` — 3 s static gyro bias + 15 s figure-8 magnetometer hard/soft-iron ellipsoid fit + board-to-ball axis alignment
  - `physics_rae.py` — NumPy/SciPy implementation of William J. Rae (2003) 6-DOF nonlinear RK4 model, auto phase segmentation (Windup → Release → Free-Flight → Catch), free-flight quaternion attitude fusion (gyro + mag), release-condition extraction, and least-squares 3D trajectory/drift estimator (with optional manual yardage / catch-height override)
  - `storage.py` — Complete local throw archive (`app/data/throws/<timestamp>_throw_<id>/`)
- **Frontend (WebView2 + Three.js Orthographic Daylight Stadium Renderer + Interactive Charts):**
  - **Bright Daylight Stadium Visuals:** Mowed alternating-stripe green turf, crisp white yard lines, hash marks, sideline boundaries, painted field numbers (`10`–`50`–`10`), end zones, sky/hemisphere + warm sunlight 3-point lighting, pebbled leather football with white tip stripes, stitched laces, and turf ground shadow.
  - **Fixed Orthogonal (Orthographic) Field Views** — true-to-scale with zero perspective distortion:
    - **Sideline (X–Z Ortho):** Downfield distance (yds) vs. altitude (ft) + pitch profile
    - **Top-Down Drift (X–Y Ortho):** Downfield distance (yds) vs. lateral ballistic drift (ft R/L) against the straight target line
    - **Behind QB (Y–Z Ortho):** End-zone view showing rise, lateral curve, and drop (Rae Fig. 2)
    - **Fixed Isometric Ortho:** CAD-style 3-axis orthographic stadium overview
    - **Dual Split Ortho:** Simultaneous Sideline (X–Z) + Top-Down Drift (X–Y)

## Release Conditions Panel (Extracted for Every Throw)
- Release Speed (`mph` & `ft/s`)
- Launch Elevation Angle ($\gamma_i$, `deg`) & Heading ($\psi_i$, `deg`)
- Release Spin Rate ($p_i$, `RPM`, RH/LH indicator)
- Initial Angle of Attack ($\alpha_i$) & Initial Sideslip ($\beta_i$) (`deg`, Rae Table 1)
- Release Pitch ($\theta_i$), Roll ($\phi_i$), and Transverse Rates ($q_i, r_i$)
- Peak Throw Acceleration ($|a|_{\max}$, `g`) & Release Height (`ft`)

## Complete Data Capture & CSV Archive (Per Throw)
Every synced throw is automatically persisted under `app/data/throws/<timestamp>_throw_<id>/`:
1. **`raw_imu.csv` (416 Hz raw + calibrated 9-DOF):**
   `t_us, t_s, ax_raw, ay_raw, az_raw, gx_raw, gy_raw, gz_raw, mx_raw, my_raw, mz_raw, ax_g, ay_g, az_g, a_mag_g, gx_dps, gy_dps, gz_dps, g_mag_dps, mx_G, my_G, mz_G, b_mag_G`
2. **`flight_derived.csv` (Reconstructed Rae 6-DOF kinematics at every step):**
   `t_s, phase, x_ft, y_drift_ft, z_alt_ft, vx_fps, vy_fps, vz_fps, speed_mph, qx, qy, qz, qw, yaw_deg, pitch_deg, roll_deg, spin_rpm, theta_wt_deg, alpha_tilde_deg, beta_tilde_deg`
3. **`metadata.json`:** Release conditions, summary KPIs (distance, apex, drift, hang time, $S/W$ ratio, spiral efficiency), calibration parameters used, QSPI slot, checksum, battery mV, and user notes/tags.

## Core Views
1. **Live Bench & Calibration:** Bright 3D rotating football from live 20 Hz BLE feed, battery/QSPI status, guided Gyro Bias & Figure-8 Mag calibration wizard, Arm / Bench-Test / Sync / Deep-Sleep controls.
2. **Flight Replay & Release Conditions:** Fixed orthographic bright-turf stadium views, prominent Release Conditions card, close-up lit 3D football with stitched laces + nose/velocity vectors + wobble cone, and `0.1x–1.0x` slow-mo scrubber.
3. **Telemetry & Throw Library:** QSPI 30-slot manager, local saved history, side-by-side **Throw A vs. Throw B overlay**, Rae Fig. 5 aeroballistic $(\tilde{\alpha}, \tilde{\beta})$ plot, raw 416 Hz Accel/Gyro/Mag charts, and 1-click CSV export/open-folder.

## Build Phases
- **Phase 1:** Native Windows WebView2 shell, `Football-9DOF` BLE integration, bright lit 3D live football, Calibration Wizard, QSPI throw sync, complete CSV/JSON archiving (`raw_imu.csv` + `metadata.json`), and raw 416 Hz telemetry plots.
- **Phase 2:** Rae (2003) free-flight quaternion fusion, release-condition extractor, trajectory/drift optimizer, `flight_derived.csv`, bright-turf fixed orthographic stadium views, wobble inspector, and Throw A vs. B comparison.
