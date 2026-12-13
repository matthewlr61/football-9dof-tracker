"""
SpiralLab Desktop — Native Windows App Entry Point (pywebview + Edge WebView2)
"""
from __future__ import annotations

import time
from dataclasses import asdict
from pathlib import Path
from typing import Any, Dict, Optional

import webview

from backend.ble_manager import BLEManager
from backend.calibration import (
    fit_gyro_bias,
    fit_mag_calibration,
    load_calibration,
    save_calibration,
)
from backend.physics_rae import reconstruct_throw_from_imu, simulate_rae_throw
from backend.storage import ThrowStorage

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = APP_DIR / "data"
CAL_PATH = DATA_DIR / "calibration.json"
THROWS_DIR = DATA_DIR / "throws"
UI_INDEX = APP_DIR / "ui" / "index.html"


class DesktopAPI:
    def __init__(self):
        self.cal = load_calibration(CAL_PATH)
        self.storage = ThrowStorage(THROWS_DIR)
        self.ble = BLEManager(self.cal)

    # --- Physics Simulator ---
    def simulate_throw(
        self,
        speed_mph: float,
        gamma_deg: float,
        spin_rpm: float,
        alpha_deg: float,
        beta_deg: float,
        label: str = "Rae Simulation",
    ) -> Dict[str, Any]:
        return simulate_rae_throw(
            speed_mph=float(speed_mph),
            gamma_deg=float(gamma_deg),
            spin_rpm=float(spin_rpm),
            alpha_deg=float(alpha_deg),
            beta_deg=float(beta_deg),
            label=label,
        )

    def save_current_sim(self, throw_data: Dict[str, Any]) -> str:
        return self.storage.save_throw(throw_data, self.cal, throw_id=0)

    # --- BLE Control & Live Stream ---
    def get_live_status(self) -> Dict[str, Any]:
        return self.ble.latest_live

    def ble_connect(self) -> Dict[str, Any]:
        return self.ble.connect()

    def ble_disconnect(self) -> Dict[str, Any]:
        return self.ble.disconnect()

    def ble_command(self, cmd: str) -> Dict[str, Any]:
        return self.ble.send_command(cmd)

    def ble_list_qspi(self) -> Dict[str, Any]:
        return self.ble.list_qspi_throws()

    def ble_sync_and_analyze(self, slot: int = -1) -> Dict[str, Any]:
        res = self.ble.sync_throw(None if slot < 0 else slot)
        if not res.get("ok"):
            return res
        hdr = res["header"]
        samples = res["samples"]
        if len(samples) < 20:
            return {"ok": False, "error": "Synced buffer had too few samples."}

        label = f"Throw #{hdr.get('throw_id', 0)} (Slot {hdr.get('slot', 0)})"
        reconstructed = reconstruct_throw_from_imu(
            raw_samples=samples,
            cal=self.cal,
            label=label,
        )
        folder_id = self.storage.save_throw(
            reconstructed,
            self.cal,
            qspi_slot=hdr.get("slot"),
            throw_id=hdr.get("throw_id", 0),
            checksum=res.get("checksum"),
            batt_mv=self.ble.latest_live.get("batt_mv"),
        )
        # Strip heavy archive raw arrays before passing over JS bridge
        reconstructed.pop("_archive_raw", None)
        return {
            "ok": True,
            "folder_id": folder_id,
            "elapsed_s": res.get("elapsed_s", 0),
            "checksum_ok": res.get("checksum_ok", False),
            "throw": reconstructed,
        }

    # --- Calibration ---
    def get_calibration(self) -> Dict[str, Any]:
        return asdict(self.cal)

    def calibrate_gyro(self, duration_s: float = 3.0) -> Dict[str, Any]:
        if not self.ble.connected:
            return {"ok": False, "error": "Connect to Football-9DOF first."}
        self.ble.send_command("L")
        self.ble.start_cal_capture("gyro")
        time.sleep(max(1.5, min(6.0, float(duration_s))))
        samples = self.ble.stop_cal_capture()
        try:
            res = fit_gyro_bias(self.cal, samples)
            save_calibration(self.cal, CAL_PATH)
            return {"ok": True, "result": res}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def calibrate_mag(self, duration_s: float = 12.0) -> Dict[str, Any]:
        if not self.ble.connected:
            return {"ok": False, "error": "Connect to Football-9DOF first."}
        self.ble.send_command("L")
        self.ble.start_cal_capture("mag")
        time.sleep(max(5.0, min(20.0, float(duration_s))))
        samples = self.ble.stop_cal_capture()
        try:
            res = fit_mag_calibration(self.cal, samples)
            save_calibration(self.cal, CAL_PATH)
            return {"ok": True, "result": res}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    # --- Local Archive & Re-Fit ---
    def list_local_throws(self):
        return self.storage.list_throws()

    def load_local_throw(self, folder_id: str) -> Dict[str, Any]:
        return self.storage.load_throw(folder_id)

    def refit_throw_yardage(self, folder_id: str, manual_yardage: float) -> Dict[str, Any]:
        raw = self.storage.load_raw_tuples(folder_id)
        if not raw:
            return {"ok": False, "error": "No raw_imu.csv found for this throw."}
        reconstructed = reconstruct_throw_from_imu(
            raw_samples=raw,
            cal=self.cal,
            manual_yardage=float(manual_yardage),
            label=f"{folder_id} ({manual_yardage:.1f} yd fit)",
        )
        # Update derived CSV & replay JSON in place
        self.storage.save_throw(reconstructed, self.cal, throw_id=0, notes=f"Anchored to {manual_yardage} yds")
        reconstructed.pop("_archive_raw", None)
        return {"ok": True, "throw": reconstructed}

    def open_csv_folder(self, folder_id: Optional[str] = None) -> str:
        return self.storage.open_folder(folder_id)

    def log_js(self, msg: str) -> None:
        log_path = DATA_DIR / "ui_debug.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as f:
            f.write(f"{time.strftime('%H:%M:%S')} {msg}\n")


def main():
    api = DesktopAPI()
    profile_dir = DATA_DIR / "webview_profile"
    profile_dir.mkdir(parents=True, exist_ok=True)
    webview.create_window(
        "SpiralLab — 9-DOF Football Flight Telemetry",
        url=str(UI_INDEX),
        js_api=api,
        width=1360,
        height=880,
        min_size=(1060, 700),
        background_color="#eef3f0",
    )
    webview.start(http_server=True, private_mode=False, storage_path=str(profile_dir))


if __name__ == "__main__":
    main()
