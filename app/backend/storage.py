"""
Complete Throw Archive Storage:
Every synced or simulated throw is saved under app/data/throws/<timestamp>_throw_<id>/:
  - raw_imu.csv        (all 416 Hz raw LSBs + calibrated physical 9-DOF channels)
  - flight_derived.csv (full reconstructed Rae 6-DOF kinematics at every time step)
  - metadata.json      (release conditions, summary KPIs, calibration snapshot, tags)
"""
from __future__ import annotations

import csv
import datetime as dt
import json
import os
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, List, Optional

from .calibration import CalibrationData


class ThrowStorage:
    def __init__(self, base_dir: Path):
        self.base_dir = base_dir
        self.base_dir.mkdir(parents=True, exist_ok=True)

    def save_throw(
        self,
        throw_result: Dict[str, Any],
        cal: CalibrationData,
        qspi_slot: Optional[int] = None,
        throw_id: int = 0,
        checksum: Optional[int] = None,
        batt_mv: Optional[int] = None,
        notes: str = "",
    ) -> str:
        stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
        folder_name = f"{stamp}_throw_{throw_id:03d}"
        folder = self.base_dir / folder_name
        folder.mkdir(parents=True, exist_ok=True)

        # 1. raw_imu.csv (when real IMU data exists)
        arch = throw_result.get("_archive_raw")
        if arch is not None:
            raw_path = folder / "raw_imu.csv"
            with raw_path.open("w", newline="", encoding="utf-8") as f:
                w = csv.writer(f)
                w.writerow([
                    "t_us", "t_s", "phase",
                    "ax_raw", "ay_raw", "az_raw",
                    "gx_raw", "gy_raw", "gz_raw",
                    "mx_raw", "my_raw", "mz_raw",
                    "ax_g", "ay_g", "az_g", "a_mag_g",
                    "gx_dps", "gy_dps", "gz_dps", "g_mag_dps",
                    "mx_G", "my_G", "mz_G", "b_mag_G",
                ])
                raw_s = arch["raw_samples"]
                t_s = arch["t_s"]
                acc, a_mag = arch["acc"], arch["a_mag"]
                gyr, g_mag = arch["gyr"], arch["g_mag"]
                mag, b_mag = arch["mag"], arch["b_mag"]
                phases = arch["phases"]
                for i in range(len(raw_s)):
                    r = raw_s[i]
                    w.writerow([
                        int(r[0]), f"{t_s[i]:.6f}", phases[i],
                        int(r[1]), int(r[2]), int(r[3]),
                        int(r[4]), int(r[5]), int(r[6]),
                        int(r[7]), int(r[8]), int(r[9]),
                        f"{acc[i,0]:.5f}", f"{acc[i,1]:.5f}", f"{acc[i,2]:.5f}", f"{a_mag[i]:.5f}",
                        f"{gyr[i,0]:.3f}", f"{gyr[i,1]:.3f}", f"{gyr[i,2]:.3f}", f"{g_mag[i]:.3f}",
                        f"{mag[i,0]:.5f}", f"{mag[i,1]:.5f}", f"{mag[i,2]:.5f}", f"{b_mag[i]:.5f}",
                    ])

        # 2. flight_derived.csv
        derived_path = folder / "flight_derived.csv"
        frames = throw_result.get("frames", [])
        cols = [
            "t_s", "phase", "x_ft", "y_drift_ft", "z_alt_ft",
            "vx_fps", "vy_fps", "vz_fps", "speed_mph",
            "qx", "qy", "qz", "qw",
            "yaw_deg", "pitch_deg", "roll_deg",
            "spin_rpm", "theta_wt_deg", "alpha_tilde_deg", "beta_tilde_deg",
            "gx_dps", "gy_dps", "gz_dps",
        ]
        with derived_path.open("w", newline="", encoding="utf-8") as f:
            w = csv.DictWriter(f, fieldnames=cols, extrasaction="ignore")
            w.writeheader()
            for fr in frames:
                w.writerow(fr)

        # 3. metadata.json + replay cache
        meta = {
            "id": folder_name,
            "created_at": dt.datetime.now().isoformat(timespec="seconds"),
            "throw_id": throw_id,
            "qspi_slot": qspi_slot,
            "checksum_hex": f"0x{checksum:08X}" if checksum is not None else None,
            "batt_mv": batt_mv,
            "notes": notes,
            "has_raw_csv": arch is not None,
            "release": throw_result["release"],
            "summary": throw_result["summary"],
            "calibration": asdict(cal),
        }
        (folder / "metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")

        # Save lightweight replay JSON for instant reload in UI
        replay = {
            "id": folder_name,
            "release": throw_result["release"],
            "summary": throw_result["summary"],
            "frames": frames,
            "raw_plot": throw_result.get("raw_plot"),
        }
        (folder / "replay.json").write_text(json.dumps(replay), encoding="utf-8")
        return folder_name

    def list_throws(self) -> List[Dict[str, Any]]:
        out = []
        for sub in sorted(self.base_dir.iterdir(), reverse=True):
            meta_f = sub / "metadata.json"
            if sub.is_dir() and meta_f.exists():
                try:
                    m = json.loads(meta_f.read_text(encoding="utf-8"))
                    out.append({
                        "id": m.get("id", sub.name),
                        "created_at": m.get("created_at", ""),
                        "label": m.get("summary", {}).get("label", sub.name),
                        "source": m.get("summary", {}).get("source", ""),
                        "distance_yds": m.get("summary", {}).get("distance_yds", 0),
                        "drift_ft": m.get("summary", {}).get("drift_ft", 0),
                        "spin_rpm": m.get("summary", {}).get("spin_rpm", 0),
                        "hang_time_s": m.get("summary", {}).get("hang_time_s", 0),
                        "speed_mph": m.get("release", {}).get("speed_mph", 0),
                        "has_raw_csv": m.get("has_raw_csv", False),
                        "folder": str(sub),
                    })
                except Exception:
                    continue
        return out

    def load_throw(self, folder_id: str) -> Dict[str, Any]:
        replay_f = self.base_dir / folder_id / "replay.json"
        if not replay_f.exists():
            raise FileNotFoundError(f"Throw '{folder_id}' not found.")
        return json.loads(replay_f.read_text(encoding="utf-8"))

    def load_raw_tuples(self, folder_id: str) -> Optional[List[tuple]]:
        raw_f = self.base_dir / folder_id / "raw_imu.csv"
        if not raw_f.exists():
            return None
        rows = []
        with raw_f.open("r", encoding="utf-8") as f:
            r = csv.DictReader(f)
            for row in r:
                rows.append((
                    int(row["t_us"]),
                    int(row["ax_raw"]), int(row["ay_raw"]), int(row["az_raw"]),
                    int(row["gx_raw"]), int(row["gy_raw"]), int(row["gz_raw"]),
                    int(row["mx_raw"]), int(row["my_raw"]), int(row["mz_raw"]),
                ))
        return rows

    def open_folder(self, folder_id: Optional[str] = None) -> str:
        target = (self.base_dir / folder_id) if folder_id else self.base_dir
        target.mkdir(parents=True, exist_ok=True)
        os.startfile(str(target))
        return str(target)
