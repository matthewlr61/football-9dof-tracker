"""
Wireless BLE 5.0 Test, QSPI Flash Browser & Throw-Sync Client for Football-9DOF

Usage:
  python ble_test.py              # Full verification: 20 Hz live, 2.5s 416 Hz throw -> QSPI -> list -> sync
  python ble_test.py --live       # Continuous 20 Hz live 9-DOF wireless monitor
  python ble_test.py --list       # List all throws saved in 2 MB QSPI flash
  python ble_test.py --sync 0     # Download throw from QSPI slot 0 (or omit slot for latest)
  python ble_test.py --arm        # Arm auto-trigger, wait for throw, save to QSPI, sync & export CSV
  python ble_test.py --erase      # Erase all throw slots in QSPI flash (keeps calibration)
  python ble_test.py --sleep      # Command immediate Deep Sleep (test INT1 wake-on-motion!)
"""
import argparse
import asyncio
import csv
import struct
import sys
import time
from bleak import BleakClient, BleakScanner

DEVICE_NAME = "Football-9DOF"
UUID_SVC  = "9d0f0001-5b1e-4c7a-a921-1f8e4a3b0000"
UUID_LIVE = "9d0f0002-5b1e-4c7a-a921-1f8e4a3b0000"
UUID_BULK = "9d0f0003-5b1e-4c7a-a921-1f8e4a3b0000"
UUID_CTRL = "9d0f0004-5b1e-4c7a-a921-1f8e4a3b0000"

STATES = {0: "LIVE", 1: "ARMED", 2: "RECORDING", 3: "THROW_READY", 4: "SYNCING"}

ACCEL_G_PER_LSB  = 0.000488
GYRO_DPS_PER_LSB = 0.140
MAG_G_PER_LSB    = 8.0 / 32768.0


def parse_live(data: bytearray):
    state, batt_pct, batt_mv, throw_cnt, sample_cnt, ax, ay, az, gx, gy, gz, mx, my, mz = struct.unpack(
        "<BBHHHhhhhhhhhh", data[:26]
    )
    return {
        "state": STATES.get(state, str(state)),
        "state_id": state,
        "batt_pct": batt_pct,
        "batt_mv": batt_mv,
        "throw_cnt": throw_cnt,
        "sample_cnt": sample_cnt,
        "acc": (ax * ACCEL_G_PER_LSB, ay * ACCEL_G_PER_LSB, az * ACCEL_G_PER_LSB),
        "gyr": (gx * GYRO_DPS_PER_LSB, gy * GYRO_DPS_PER_LSB, gz * GYRO_DPS_PER_LSB),
        "mag": (mx * MAG_G_PER_LSB, my * MAG_G_PER_LSB, mz * MAG_G_PER_LSB),
    }


async def run(args):
    print(f"Scanning for '{DEVICE_NAME}' over Bluetooth LE...")
    device = await BleakScanner.find_device_by_name(DEVICE_NAME, timeout=8.0)
    if not device:
        print(f"ERROR: Could not find '{DEVICE_NAME}'. Check Bluetooth & power (pick up ball if asleep).")
        sys.exit(1)

    print(f"Found {device.name} [{device.address}] — connecting...")
    async with BleakClient(device) as client:
        print(f"Connected! MTU={client.mtu_size}")

        live_packets = []
        latest_state = {"state_id": 0, "sample_cnt": 0, "throw_cnt": 0}

        def on_live(_sender, data: bytearray):
            if len(data) < 26:
                return
            pkt = parse_live(data)
            latest_state.update(state_id=pkt["state_id"], sample_cnt=pkt["sample_cnt"], throw_cnt=pkt["throw_cnt"])
            live_packets.append(pkt)
            if args.live or len(live_packets) <= 4:
                ax, ay, az = pkt["acc"]
                gx, gy, gz = pkt["gyr"]
                mx, my, mz = pkt["mag"]
                print(
                    f"[{pkt['state']:11s}] {pkt['batt_mv']}mV ({pkt['batt_pct']:3d}%) QSPI:{pkt['throw_cnt']:2d} | "
                    f"ACC: {ax:+.3f} {ay:+.3f} {az:+.3f}g | "
                    f"GYR: {gx:+6.1f} {gy:+6.1f} {gz:+6.1f}dps | "
                    f"MAG: {mx:+.3f} {my:+.3f} {mz:+.3f}G"
                )

        list_done = asyncio.Event()
        flash_list = []

        sync_done = asyncio.Event()
        sync_hdr = {}
        sync_samples = []
        sync_checksum_calc = 0
        sync_checksum_rx = None
        sync_t0 = 0.0

        def on_bulk(_sender, data: bytearray):
            nonlocal sync_checksum_calc, sync_checksum_rx, sync_t0
            if len(data) >= 6 and data[:4] == b"LIST":
                cnt, latest = data[4], data[5]
                flash_list.clear()
                for off in range(6, len(data) - 7, 8):
                    slot, _, tid, scnt, dur = struct.unpack_from("<BBHHH", data, off)
                    flash_list.append((slot, tid, scnt, dur))
                print(f"[QSPI] {cnt} stored throw(s) (latest slot={latest if latest != 255 else 'none'}):")
                for slot, tid, scnt, dur in flash_list:
                    print(f"       slot {slot:2d} -> throw #{tid}, {scnt} samples, {dur} ms")
                list_done.set()
                return
            if len(data) == 20 and data[:4] == b"F9DF":
                _, tid, scnt, pre, rate, dur_ms, flags = struct.unpack("<4sHHHHII", data)
                slot = (flags >> 8) & 0xFF
                sync_hdr.update(throw_id=tid, sample_count=scnt, pre=pre, rate_hz=rate, duration_ms=dur_ms, slot=slot)
                sync_samples.clear()
                sync_checksum_calc = 0
                sync_t0 = time.perf_counter()
                print(f"[SYNC] Header: throw #{tid} (QSPI slot {slot}), {scnt} samples ({dur_ms} ms @ {rate} Hz)")
                return
            if len(data) == 8 and data[:4] == b"DONE":
                _, sync_checksum_rx = struct.unpack("<4sI", data)
                sync_done.set()
                return
            for b in data:
                sync_checksum_calc = ((sync_checksum_calc * 31) + b) & 0xFFFFFFFF
            for off in range(0, len(data) - 21, 22):
                sync_samples.append(struct.unpack_from("<Ihhhhhhhhh", data, off))

        await client.start_notify(UUID_LIVE, on_live)
        await client.start_notify(UUID_BULK, on_bulk)

        async def do_sync(slot_arg=None):
            sync_done.clear()
            payload = b"S" if slot_arg is None else bytes([ord("S"), slot_arg])
            await client.write_gatt_char(UUID_CTRL, payload)
            await asyncio.wait_for(sync_done.wait(), timeout=15.0)
            elapsed = time.perf_counter() - sync_t0
            kb = (len(sync_samples) * 22) / 1024.0
            chk_ok = sync_checksum_calc == sync_checksum_rx
            print(
                f"   Synced {len(sync_samples)}/{sync_hdr.get('sample_count')} samples ({kb:.1f} KB) "
                f"in {elapsed:.2f} s ({kb / max(elapsed, 0.01):.1f} KB/s)"
            )
            print(
                f"   Checksum: calc=0x{sync_checksum_calc:08X} rx=0x{sync_checksum_rx:08X} -> "
                f"{'PASS' if chk_ok else 'MISMATCH'}"
            )
            if len(sync_samples) >= 2:
                dt_s = (sync_samples[-1][0] - sync_samples[0][0]) / 1e6
                eff_hz = (len(sync_samples) - 1) / max(dt_s, 1e-6)
                print(f"   Measured sample rate: {eff_hz:.1f} Hz over {dt_s:.2f} s")

        if args.live:
            print("Streaming live 20 Hz over BLE (Ctrl+C to stop)...")
            await client.write_gatt_char(UUID_CTRL, b"L")
            try:
                while True:
                    await asyncio.sleep(0.5)
            except KeyboardInterrupt:
                return
        elif args.list:
            list_done.clear()
            await client.write_gatt_char(UUID_CTRL, b"Q")
            await asyncio.wait_for(list_done.wait(), timeout=5.0)
        elif args.sync is not None:
            await do_sync(None if args.sync < 0 else args.sync)
        elif args.erase:
            await client.write_gatt_char(UUID_CTRL, b"E")
            await asyncio.sleep(0.5)
            print("Erased all QSPI throw slots.")
        elif args.sleep:
            print("Sending Deep Sleep ('Z') — board will power down now (pick up/tap to wake on INT1)...")
            await client.write_gatt_char(UUID_CTRL, b"Z")
            await asyncio.sleep(0.3)
        elif args.arm:
            print("Arming throw auto-trigger ('A') — throw/snap sensor to capture!")
            await client.write_gatt_char(UUID_CTRL, b"A")
            while latest_state["state_id"] != 3:
                await asyncio.sleep(0.1)
            print("Throw recorded & saved to QSPI! Syncing...")
            await do_sync(None)
            out_csv = f"throw_{sync_hdr.get('throw_id', 0)}.csv"
            with open(out_csv, "w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["t_us", "ax_g", "ay_g", "az_g", "gx_dps", "gy_dps", "gz_dps", "mx_G", "my_G", "mz_G"])
                for s in sync_samples:
                    w.writerow([
                        s[0],
                        round(s[1] * ACCEL_G_PER_LSB, 5), round(s[2] * ACCEL_G_PER_LSB, 5), round(s[3] * ACCEL_G_PER_LSB, 5),
                        round(s[4] * GYRO_DPS_PER_LSB, 3), round(s[5] * GYRO_DPS_PER_LSB, 3), round(s[6] * GYRO_DPS_PER_LSB, 3),
                        round(s[7] * MAG_G_PER_LSB, 5), round(s[8] * MAG_G_PER_LSB, 5), round(s[9] * MAG_G_PER_LSB, 5),
                    ])
            print(f"Saved CSV to {out_csv}")
        else:
            print("\n1) Testing 20 Hz live wireless stream (1.0 s)...")
            await client.write_gatt_char(UUID_CTRL, b"L")
            await asyncio.sleep(1.0)
            print(f"   Received {len(live_packets)} live BLE packets in 1.0 s")

            print("\n2) Triggering 2.5 s 416 Hz test throw -> auto-save to 2 MB QSPI Flash ('T')...")
            await client.write_gatt_char(UUID_CTRL, b"T")
            await asyncio.sleep(2.9)

            print("\n3) Listing throws stored in QSPI Flash ('Q')...")
            list_done.clear()
            await client.write_gatt_char(UUID_CTRL, b"Q")
            await asyncio.wait_for(list_done.wait(), timeout=5.0)

            print("\n4) Syncing throw back out of QSPI Flash over BLE ('S')...")
            await do_sync(None)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--live", action="store_true")
    p.add_argument("--list", action="store_true")
    p.add_argument("--sync", type=int, nargs="?", const=-1, default=None)
    p.add_argument("--arm", action="store_true")
    p.add_argument("--erase", action="store_true")
    p.add_argument("--sleep", action="store_true")
    asyncio.run(run(p.parse_args()))
