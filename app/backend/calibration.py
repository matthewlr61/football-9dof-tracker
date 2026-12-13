"""
Sensor Calibration (Gyro zero-rate bias + Magnetometer hard/soft-iron fit + Axis alignment).
Persisted to app/data/calibration.json.
"""
from __future__ import annotations

import json
import math
from dataclasses import dataclass, field, asdict
from pathlib import Path
from typing import List, Tuple
import numpy as np


@dataclass
class CalibrationData:
    gyro_bias_dps: List[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])
    mag_offset_G: List[float] = field(default_factory=lambda: [0.0, 0.0, 0.0])
    mag_scale: List[float] = field(default_factory=lambda: [1.0, 1.0, 1.0])
    earth_field_G: float = 0.50
    gyro_calibrated: bool = False
    mag_calibrated: bool = False
    gyro_rms_dps: float = 0.0
    mag_fit_rms_G: float = 0.0
    # Mounting orientation: default assumes SEN-19895 +X -> nose, +Z (front chip side) -> down (+zB)
    # Flip signs here if mounted chips-up (e.g. [1, -1, -1])
    axis_signs: List[int] = field(default_factory=lambda: [1, 1, 1])

    def apply_single(
        self,
        ax: float, ay: float, az: float,
        gx: float, gy: float, gz: float,
        mx: float, my: float, mz: float,
    ) -> Tuple[float, float, float, float, float, float, float, float, float]:
        sx, sy, sz = self.axis_signs
        ax, ay, az = ax * sx, ay * sy, az * sz
        gx = (gx - self.gyro_bias_dps[0]) * sx
        gy = (gy - self.gyro_bias_dps[1]) * sy
        gz = (gz - self.gyro_bias_dps[2]) * sz
        mx = ((mx - self.mag_offset_G[0]) * self.mag_scale[0]) * sx
        my = ((my - self.mag_offset_G[1]) * self.mag_scale[1]) * sy
        mz = ((mz - self.mag_offset_G[2]) * self.mag_scale[2]) * sz
        return ax, ay, az, gx, gy, gz, mx, my, mz

    def apply_arrays(self, acc: np.ndarray, gyr: np.ndarray, mag: np.ndarray):
        signs = np.array(self.axis_signs, dtype=float)
        acc_c = acc * signs
        gyr_c = (gyr - np.array(self.gyro_bias_dps, dtype=float)) * signs
        mag_c = ((mag - np.array(self.mag_offset_G, dtype=float)) * np.array(self.mag_scale, dtype=float)) * signs
        return acc_c, gyr_c, mag_c


def load_calibration(path: Path) -> CalibrationData:
    if path.exists():
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            return CalibrationData(**{k: v for k, v in raw.items() if k in CalibrationData.__dataclass_fields__})
        except Exception:
            pass
    return CalibrationData()


def save_calibration(cal: CalibrationData, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(asdict(cal), indent=2), encoding="utf-8")


def fit_gyro_bias(cal: CalibrationData, samples_dps: List[Tuple[float, float, float]]) -> dict:
    if len(samples_dps) < 10:
        raise ValueError("Need at least 10 static gyro samples.")
    arr = np.asarray(samples_dps, dtype=float)
    bias = np.mean(arr, axis=0)
    rms = float(np.sqrt(np.mean(np.sum((arr - bias) ** 2, axis=1))))
    cal.gyro_bias_dps = [round(float(x), 4) for x in bias]
    cal.gyro_rms_dps = round(rms, 4)
    cal.gyro_calibrated = True
    return {
        "gyro_bias_dps": cal.gyro_bias_dps,
        "gyro_rms_dps": cal.gyro_rms_dps,
        "samples": len(samples_dps),
    }


def fit_mag_calibration(cal: CalibrationData, samples_G: List[Tuple[float, float, float]]) -> dict:
    """
    Fits hard-iron offset (sphere center via least-squares) and soft-iron per-axis scale
    from a figure-8 3D rotation sweep.
    """
    if len(samples_G) < 40:
        raise ValueError("Need at least 40 magnetometer samples — wave in a slow figure-8.")
    pts = np.asarray(samples_G, dtype=float)

    # Reject extreme nearby-magnet outliers (> 3.0 G) if present, keeping Earth-scale points
    mags = np.linalg.norm(pts, axis=1)
    med = float(np.median(mags))
    good = pts[mags < max(3.5, med * 2.5)]
    if len(good) < 30:
        good = pts

    # Algebraic sphere fit: x^2 + y^2 + z^2 = 2*cx*x + 2*cy*y + 2*cz*z + (R^2 - cx^2 - cy^2 - cz^2)
    A = np.column_stack([2.0 * good, np.ones(len(good))])
    b = np.sum(good ** 2, axis=1)
    sol, _, _, _ = np.linalg.lstsq(A, b, rcond=None)
    center = sol[:3]

    centered = good - center
    # Soft-iron diagonal scale from per-axis RMS / span
    axis_rms = np.sqrt(np.mean(centered ** 2, axis=0))
    mean_rms = float(np.mean(axis_rms))
    if np.all(axis_rms > 0.05):
        scale = mean_rms / axis_rms
        scale = np.clip(scale, 0.7, 1.4)
    else:
        scale = np.ones(3)

    corrected = centered * scale
    radii = np.linalg.norm(corrected, axis=1)
    mean_r = float(np.mean(radii))
    fit_rms = float(np.std(radii))

    cal.mag_offset_G = [round(float(x), 5) for x in center]
    cal.mag_scale = [round(float(x), 5) for x in scale]
    cal.earth_field_G = round(mean_r, 4)
    cal.mag_fit_rms_G = round(fit_rms, 4)
    cal.mag_calibrated = True

    return {
        "mag_offset_G": cal.mag_offset_G,
        "mag_scale": cal.mag_scale,
        "earth_field_G": cal.earth_field_G,
        "mag_fit_rms_G": cal.mag_fit_rms_G,
        "samples": len(good),
    }
