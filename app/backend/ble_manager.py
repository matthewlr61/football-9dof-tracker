"""
Background Async WinRT BLE Manager for Football-9DOF (using bleak).
Runs an asyncio event loop on a dedicated daemon thread so the pywebview UI never blocks.
"""
from __future__ import annotations

import asyncio
import ctypes
import struct
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple
from bleak import BleakClient, BleakScanner

from .calibration import CalibrationData
from .physics_rae import LiveAttitudeFilter

DEVICE_NAME = "Football-9DOF"
UUID_SVC  = "9d0f0001-5b1e-4c7a-a921-1f8e4a3b0000"
UUID_LIVE = "9d0f0002-5b1e-4c7a-a921-1f8e4a3b0000"
UUID_BULK = "9d0f0003-5b1e-4c7a-a921-1f8e4a3b0000"
UUID_CTRL = "9d0f0004-5b1e-4c7a-a921-1f8e4a3b0000"

STATES = {0: "LIVE", 1: "ARMED", 2: "RECORDING", 3: "THROW_READY", 4: "SYNCING"}

ACCEL_G_PER_LSB  = 0.000488
GYRO_DPS_PER_LSB = 0.140
MAG_G_PER_LSB    = 8.0 / 32768.0


class BLEManager:
    def __init__(self, cal: CalibrationData):
        self.cal = cal
        self.attitude = LiveAttitudeFilter()

        self._loop = asyncio.new_event_loop()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

        self._client: Optional[BleakClient] = None
        self.connected = False
        self.address = ""
        self.mtu = 0
        self.last_error = ""

        # Latest live telemetry snapshot (thread-safe read via dict replacement)
        self.latest_live: Dict[str, Any] = {
            "connected": False,
            "state": "DISCONNECTED",
            "state_id": -1,
            "batt_pct": 0,
            "batt_mv": 0,
            "qspi_throws": 0,
            "sample_count": 0,
            "acc": [0.0, 0.0, -1.0],
            "gyr": [0.0, 0.0, 0.0],
            "mag": [0.0, 0.0, 0.5],
            "quat": [0.0, 0.0, 0.0, 1.0],
            "euler": [0.0, 0.0, 0.0],
            "rpm_x": 0.0,
        }
        self._last_live_ts = time.perf_counter()

        # Calibration capture buffers
        self._cal_mode: Optional[str] = None  # "gyro" or "mag"
        self._cal_samples: List[Tuple[float, float, float]] = []

        # Bulk sync / flash list coordination
        self._list_event: Optional[asyncio.Event] = None
        self._flash_slots: List[Dict[str, Any]] = []
        self._sync_event: Optional[asyncio.Event] = None
        self._sync_hdr: Dict[str, Any] = {}
        self._sync_samples: List[Tuple[int, ...]] = []
        self._sync_chk_calc = 0
        self._sync_chk_rx: Optional[int] = None

    def _run_loop(self):
        # Ensure Windows COM MTA apartment on BLE thread (avoids conflict with WinForms STA thread)
        try:
            ctypes.windll.ole32.CoInitializeEx(0, 0)
        except Exception:
            pass
        asyncio.set_event_loop(self._loop)
        self._loop.run_forever()

    def _submit(self, coro, timeout: float = 20.0):
        fut = asyncio.run_coroutine_threadsafe(coro, self._loop)
        return fut.result(timeout=timeout)

    # ------------------------------------------------------------------
    # Public Synchronous API (called from pywebview JS bridge)
    # ------------------------------------------------------------------
    def connect(self) -> Dict[str, Any]:
        return self._submit(self._connect_async(), timeout=15.0)

    def disconnect(self) -> Dict[str, Any]:
        return self._submit(self._disconnect_async(), timeout=8.0)

    def send_command(self, cmd: str, arg: Optional[int] = None) -> Dict[str, Any]:
        payload = bytes([ord(cmd[0])]) if arg is None else bytes([ord(cmd[0]), arg & 0xFF])
        return self._submit(self._write_ctrl(payload), timeout=6.0)

    def list_qspi_throws(self) -> Dict[str, Any]:
        return self._submit(self._list_qspi_async(), timeout=8.0)

    def sync_throw(self, slot: Optional[int] = None) -> Dict[str, Any]:
        return self._submit(self._sync_throw_async(slot), timeout=20.0)

    def start_cal_capture(self, kind: str) -> None:
        self._cal_samples = []
        self._cal_mode = kind

    def stop_cal_capture(self) -> List[Tuple[float, float, float]]:
        self._cal_mode = None
        return list(self._cal_samples)

    def get_cal_count(self) -> int:
        return len(self._cal_samples)

    # ------------------------------------------------------------------
    # Async Internals
    # ------------------------------------------------------------------
    async def _connect_async(self) -> Dict[str, Any]:
        if self._client and self._client.is_connected:
            return {"ok": True, "address": self.address, "mtu": self.mtu}

        self.last_error = ""
        try:
            device = await BleakScanner.find_device_by_name(DEVICE_NAME, timeout=7.0)
        except Exception as e:
            self.last_error = str(e)
            return {"ok": False, "error": self.last_error}

        if not device:
            self.last_error = f"Could not find '{DEVICE_NAME}'. Check power/Bluetooth or pick up ball to wake."
            return {"ok": False, "error": self.last_error}

        def on_disc(_c):
            self.connected = False
            self.latest_live = {**self.latest_live, "connected": False, "state": "DISCONNECTED", "state_id": -1}

        client = BleakClient(device, disconnected_callback=on_disc)
        try:
            await client.connect(timeout=10.0)
            self._client = client
            self.connected = True
            self.address = device.address
            self.mtu = getattr(client, "mtu_size", 247)
            self.attitude.reset()
            self._last_live_ts = time.perf_counter()

            await client.start_notify(UUID_LIVE, self._on_live)
            await client.start_notify(UUID_BULK, self._on_bulk)
            await client.write_gatt_char(UUID_CTRL, b"L")
            return {"ok": True, "address": self.address, "mtu": self.mtu}
        except Exception as e:
            self.last_error = str(e)
            self.connected = False
            return {"ok": False, "error": self.last_error}

    async def _disconnect_async(self) -> Dict[str, Any]:
        if self._client:
            try:
                await self._client.disconnect()
            except Exception:
                pass
        self._client = None
        self.connected = False
        self.latest_live = {**self.latest_live, "connected": False, "state": "DISCONNECTED", "state_id": -1}
        return {"ok": True}

    async def _write_ctrl(self, payload: bytes) -> Dict[str, Any]:
        if not self._client or not self._client.is_connected:
            return {"ok": False, "error": "Not connected to Football-9DOF."}
        try:
            await self._client.write_gatt_char(UUID_CTRL, payload)
            return {"ok": True}
        except Exception as e:
            return {"ok": False, "error": str(e)}

    async def _list_qspi_async(self) -> Dict[str, Any]:
        if not self._client or not self._client.is_connected:
            return {"ok": False, "error": "Not connected."}
        self._list_event = asyncio.Event()
        self._flash_slots = []
        await self._client.write_gatt_char(UUID_CTRL, b"Q")
        try:
            await asyncio.wait_for(self._list_event.wait(), timeout=5.0)
            return {"ok": True, "slots": list(self._flash_slots)}
        except asyncio.TimeoutError:
            return {"ok": False, "error": "Timed out waiting for QSPI flash list."}

    async def _sync_throw_async(self, slot: Optional[int]) -> Dict[str, Any]:
        if not self._client or not self._client.is_connected:
            return {"ok": False, "error": "Not connected."}
        self._sync_event = asyncio.Event()
        self._sync_hdr = {}
        self._sync_samples = []
        self._sync_chk_calc = 0
        self._sync_chk_rx = None

        payload = b"S" if slot is None else bytes([ord("S"), slot & 0xFF])
        t0 = time.perf_counter()
        await self._client.write_gatt_char(UUID_CTRL, payload)
        try:
            await asyncio.wait_for(self._sync_event.wait(), timeout=18.0)
        except asyncio.TimeoutError:
            return {"ok": False, "error": "Timed out syncing throw buffer over BLE."}

        elapsed = time.perf_counter() - t0
        chk_ok = self._sync_chk_calc == self._sync_chk_rx
        return {
            "ok": True,
            "header": dict(self._sync_hdr),
            "samples": list(self._sync_samples),
            "checksum": self._sync_chk_rx,
            "checksum_ok": chk_ok,
            "elapsed_s": round(elapsed, 2),
        }

    def _on_live(self, _sender, data: bytearray):
        if len(data) < 26:
            return
        state, batt_pct, batt_mv, throw_cnt, sample_cnt, ax_r, ay_r, az_r, gx_r, gy_r, gz_r, mx_r, my_r, mz_r = (
            struct.unpack("<BBHHHhhhhhhhhh", data[:26])
        )
        ax_u, ay_u, az_u = ax_r * ACCEL_G_PER_LSB, ay_r * ACCEL_G_PER_LSB, az_r * ACCEL_G_PER_LSB
        gx_u, gy_u, gz_u = gx_r * GYRO_DPS_PER_LSB, gy_r * GYRO_DPS_PER_LSB, gz_r * GYRO_DPS_PER_LSB
        mx_u, my_u, mz_u = mx_r * MAG_G_PER_LSB, my_r * MAG_G_PER_LSB, mz_r * MAG_G_PER_LSB

        if self._cal_mode == "gyro":
            self._cal_samples.append((gx_u, gy_u, gz_u))
        elif self._cal_mode == "mag":
            self._cal_samples.append((mx_u, my_u, mz_u))

        ax, ay, az, gx, gy, gz, mx, my, mz = self.cal.apply_single(
            ax_u, ay_u, az_u, gx_u, gy_u, gz_u, mx_u, my_u, mz_u
        )

        now = time.perf_counter()
        dt = max(0.005, min(0.15, now - self._last_live_ts))
        self._last_live_ts = now

        q, euler = self.attitude.update((ax, ay, az), (gx, gy, gz), (mx, my, mz), dt)
        self.latest_live = {
            "connected": True,
            "state": STATES.get(state, str(state)),
            "state_id": state,
            "batt_pct": batt_pct,
            "batt_mv": batt_mv,
            "qspi_throws": throw_cnt,
            "sample_count": sample_cnt,
            "acc": [round(ax, 3), round(ay, 3), round(az, 3)],
            "gyr": [round(gx, 1), round(gy, 1), round(gz, 1)],
            "mag": [round(mx, 3), round(my, 3), round(mz, 3)],
            "quat": [round(float(q[0]), 5), round(float(q[1]), 5), round(float(q[2]), 5), round(float(q[3]), 5)],
            "euler": [round(euler[0], 1), round(euler[1], 1), round(euler[2], 1)],
            "rpm_x": round(gx / 6.0, 1),
        }

    def _on_bulk(self, _sender, data: bytearray):
        if len(data) >= 6 and data[:4] == b"LIST":
            cnt, latest = data[4], data[5]
            slots = []
            for off in range(6, len(data) - 7, 8):
                slot, _, tid, scnt, dur = struct.unpack_from("<BBHHH", data, off)
                slots.append({
                    "slot": slot,
                    "throw_id": tid,
                    "sample_count": scnt,
                    "duration_ms": dur,
                    "is_latest": (slot == latest),
                })
            self._flash_slots = slots
            if self._list_event:
                self._list_event.set()
            return

        if len(data) == 20 and data[:4] == b"F9DF":
            _, tid, scnt, pre, rate, dur_ms, flags = struct.unpack("<4sHHHHII", data)
            self._sync_hdr = {
                "throw_id": tid,
                "sample_count": scnt,
                "pre_trigger": pre,
                "sample_rate_hz": rate,
                "duration_ms": dur_ms,
                "slot": (flags >> 8) & 0xFF,
            }
            self._sync_samples = []
            self._sync_chk_calc = 0
            return

        if len(data) == 8 and data[:4] == b"DONE":
            _, self._sync_chk_rx = struct.unpack("<4sI", data)
            if self._sync_event:
                self._sync_event.set()
            return

        for b in data:
            self._sync_chk_calc = ((self._sync_chk_calc * 31) + b) & 0xFFFFFFFF
        for off in range(0, len(data) - 21, 22):
            self._sync_samples.append(struct.unpack_from("<Ihhhhhhhhh", data, off))
