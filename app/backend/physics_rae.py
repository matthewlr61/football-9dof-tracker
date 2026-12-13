"""
William J. Rae (2003) 6-DOF Nonlinear American Football Flight Dynamics Engine,
Free-Flight Quaternion Attitude Fusion, Release Condition Extractor, and Trajectory Solver.

Reference: W. J. Rae, "Flight dynamics of an American football in a forward pass",
Sports Engineering (2003) 6, 149-164.
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional, Tuple
import numpy as np
from scipy.optimize import least_squares

from .calibration import CalibrationData

# Exact SI physical constants from Rae (2003), p. 6
BALL_MASS_STD = 0.411     # kg (standard NFL ball; add ~0.020 kg for installed pod)
BALL_IX       = 0.00194   # kg m^2 (longitudinal spin axis xB)
BALL_IT       = 0.00321   # kg m^2 (transverse axes yB, zB)
BALL_S        = 0.0233    # m^2 (reference cross-sectional area pi*d^2/4)
BALL_D        = 0.1725    # m (max transverse diameter)
AIR_RHO       = 1.226     # kg/m^3
GRAV_G        = 9.80665   # m/s^2
P_600_RAD     = 600.0 * 2.0 * math.pi / 60.0

M_TO_FT       = 3.2808399
M_TO_YD       = 1.0936133
MPS_TO_MPH    = 2.2369363
MPH_TO_MPS    = 0.44704


# ============================================================================
# Quaternion & Rotation Utilities (Rae Eq. 4 & 6: q = [qx, qy, qz, qw])
# ============================================================================
def quat_to_mat(q: np.ndarray) -> np.ndarray:
    x, y, z, w = q
    return np.array([
        [1.0 - 2.0*(y*y + z*z), 2.0*(x*y - z*w),       2.0*(x*z + y*w)],
        [2.0*(x*y + z*w),       1.0 - 2.0*(x*x + z*z), 2.0*(y*z - x*w)],
        [2.0*(x*z - y*w),       2.0*(y*z + x*w),       1.0 - 2.0*(x*x + y*y)],
    ], dtype=float)


def euler_to_quat(psi: float, theta: float, phi: float) -> np.ndarray:
    """Z-Y-X order: yaw(psi), pitch(theta), roll(phi) per Rae p. 5."""
    cy, sy = math.cos(psi * 0.5), math.sin(psi * 0.5)
    cp, sp = math.cos(theta * 0.5), math.sin(theta * 0.5)
    cr, sr = math.cos(phi * 0.5), math.sin(phi * 0.5)
    q = np.array([
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
        cr * cp * cy + sr * sp * sy,
    ], dtype=float)
    n = np.linalg.norm(q)
    return q / n if n > 1e-12 else np.array([0.0, 0.0, 0.0, 1.0])


def mat_to_euler(E: np.ndarray) -> Tuple[float, float, float]:
    """Returns (psi_yaw, theta_pitch, phi_roll) in radians."""
    theta = -math.asin(max(-1.0, min(1.0, float(E[2, 0]))))
    phi = math.atan2(float(E[2, 1]), float(E[2, 2]))
    psi = math.atan2(float(E[1, 0]), float(E[0, 0]))
    return psi, theta, phi


def quat_from_acc_mag(acc: np.ndarray, mag: np.ndarray) -> np.ndarray:
    """
    Computes initial body->NED attitude quaternion from static gravity + magnetometer.
    In NED body frame at level attitude, accelerometer specific force points UP (-zF),
    so gravity vector in body frame is g_B = -acc / |acc| (or +acc depending on sign).
    Wait: on ISM330DHCX sitting chips-up (+zB up), az = +1g; sitting chips-down (+zB down), az = -1g.
    Specific force = a_inertial - g, so at rest a_meas = -g_B -> down_B = -acc / |acc|.
    """
    a_norm = np.linalg.norm(acc)
    if a_norm < 0.2:
        return np.array([0.0, 0.0, 0.0, 1.0])
    down = -acc / a_norm
    pitch = -math.asin(max(-1.0, min(1.0, float(down[0]))))
    roll = math.atan2(float(down[1]), float(down[2]))

    m_norm = np.linalg.norm(mag)
    yaw = 0.0
    if m_norm > 0.1:
        m = mag / m_norm
        cp, sp = math.cos(pitch), math.sin(pitch)
        cr, sr = math.cos(roll), math.sin(roll)
        mx_h = m[0] * cp + m[1] * sr * sp + m[2] * cr * sp
        my_h = m[1] * cr - m[2] * sr
        yaw = math.atan2(-my_h, mx_h)
    return euler_to_quat(yaw, pitch, roll)


def quat_step_rk4(q: np.ndarray, omega: np.ndarray, dt: float) -> np.ndarray:
    """Integrates Rae Eq. (6) quaternion kinematics over dt with body rates omega=(p,q,r) rad/s."""
    p, qy, r = omega

    def qdot(qv):
        qx, qy_, qz, qw = qv
        return 0.5 * np.array([
             qw * p - qz * qy + qy_ * r,
             qz * p + qw * qy - qx * r,
            -qy_ * p + qx * qy + qw * r,
            -qx * p - qy_ * qy - qz * r,
        ], dtype=float)

    k1 = qdot(q)
    k2 = qdot(q + 0.5 * dt * k1)
    k3 = qdot(q + 0.5 * dt * k2)
    k4 = qdot(q + dt * k3)
    qn = q + (dt / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4)
    norm = np.linalg.norm(qn)
    return qn / norm if norm > 1e-12 else np.array([0.0, 0.0, 0.0, 1.0])


# ============================================================================
# Live 20 Hz Complementary 9-DOF Attitude Filter (for Bench Live View)
# ============================================================================
class LiveAttitudeFilter:
    def __init__(self):
        self.q = np.array([0.0, 0.0, 0.0, 1.0], dtype=float)
        self.initialized = False

    def reset(self):
        self.initialized = False
        self.q = np.array([0.0, 0.0, 0.0, 1.0], dtype=float)

    def update(self, acc_g: Tuple[float, float, float], gyr_dps: Tuple[float, float, float],
               mag_G: Tuple[float, float, float], dt: float = 0.05) -> Tuple[np.ndarray, Tuple[float, float, float]]:
        acc = np.array(acc_g, dtype=float)
        gyr = np.deg2rad(np.array(gyr_dps, dtype=float))
        mag = np.array(mag_G, dtype=float)

        if not self.initialized:
            self.q = quat_from_acc_mag(acc, mag)
            self.initialized = True
        else:
            q_pred = quat_step_rk4(self.q, gyr, dt)
            a_norm = float(np.linalg.norm(acc))
            # Only blend gravity/mag when near 1g (never corrupt orientation during free-fall!)
            if 0.75 < a_norm < 1.30:
                q_meas = quat_from_acc_mag(acc, mag)
                if float(np.dot(q_pred, q_meas)) < 0.0:
                    q_meas = -q_meas
                alpha = 0.08
                q_new = (1.0 - alpha) * q_pred + alpha * q_meas
                self.q = q_new / np.linalg.norm(q_new)
            else:
                self.q = q_pred

        E = quat_to_mat(self.q)
        psi, theta, phi = mat_to_euler(E)
        return self.q.copy(), (math.degrees(psi), math.degrees(theta), math.degrees(phi))


# ============================================================================
# Rae (2003) 6-DOF Nonlinear Forward Simulator (RK4)
# ============================================================================
def _rae_deriv(s: np.ndarray, mass: float) -> np.ndarray:
    xF, yF, zF, u, v, w, p, q, r, qx, qy, qz, qw = s
    nq = math.sqrt(qx*qx + qy*qy + qz*qz + qw*qw) or 1.0
    E = quat_to_mat(np.array([qx/nq, qy/nq, qz/nq, qw/nq]))

    V2 = u*u + v*v + w*w
    Vperp = math.hypot(v, w)
    theta_wt = math.atan2(Vperp, max(abs(u), 1e-6))
    theta_c = min(theta_wt, math.pi / 3.0)
    q_dyn = 0.5 * AIR_RHO * V2

    F_axial  = q_dyn * BALL_S * (0.14 * math.cos(theta_c))
    F_normal = q_dyn * BALL_S * (0.80 * theta_c)
    F_side   = q_dyn * BALL_S * (-0.28 * math.sin(1.5 * theta_c)) * (p / P_600_RAD)
    M_wt     = q_dyn * BALL_S * BALL_D * (0.165 * math.sin(2.0 * theta_c))

    X = -F_axial
    Y = Z = L = M = N = 0.0
    if Vperp > 1e-7:
        Y = (-v * F_normal + w * F_side) / Vperp
        Z = (-w * F_normal - v * F_side) / Vperp
        M =  M_wt * (w / Vperp)
        N = -M_wt * (v / Vperp)

    du = X / mass + GRAV_G * E[2, 0] - q*w + r*v
    dv = Y / mass + GRAV_G * E[2, 1] - r*u + p*w
    dw = Z / mass + GRAV_G * E[2, 2] - p*v + q*u

    dp = L / BALL_IX
    dq = (M - p * r * (BALL_IX - BALL_IT)) / BALL_IT
    dr = (N + p * q * (BALL_IX - BALL_IT)) / BALL_IT

    dxF = E[0, 0]*u + E[0, 1]*v + E[0, 2]*w
    dyF = E[1, 0]*u + E[1, 1]*v + E[1, 2]*w
    dzF = E[2, 0]*u + E[2, 1]*v + E[2, 2]*w

    dqx = 0.5 * ( qw*p - qz*q + qy*r)
    dqy = 0.5 * ( qz*p + qw*q - qx*r)
    dqz = 0.5 * (-qy*p + qx*q + qw*r)
    dqw = 0.5 * (-qx*p - qy*q - qz*r)

    return np.array([dxF, dyF, dzF, du, dv, dw, dp, dq, dr, dqx, dqy, dqz, dqw], dtype=float)


def simulate_rae_throw(
    speed_mph: float = 61.4,
    gamma_deg: float = 30.0,
    spin_rpm: float = 600.0,
    alpha_deg: float = 10.0,
    beta_deg: float = 0.0,
    release_height_ft: float = 6.0,
    catch_height_ft: float = 6.0,
    mass_kg: float = BALL_MASS_STD,
    q0_deg_s: float = 0.0,
    r0_deg_s: float = 0.0,
    label: str = "Rae (2003) Simulation",
) -> dict:
    Vi = speed_mph * MPH_TO_MPS
    gamma = math.radians(gamma_deg)
    alpha0 = math.radians(alpha_deg)
    beta0 = math.radians(beta_deg)
    p0 = spin_rpm * 2.0 * math.pi / 60.0
    q_init_rad = math.radians(q0_deg_s)
    r_init_rad = math.radians(r0_deg_s)

    theta0 = gamma + alpha0
    psi0 = -beta0
    quat0 = euler_to_quat(psi0, theta0, 0.0)
    E0 = quat_to_mat(quat0)

    vF0 = np.array([Vi * math.cos(gamma), 0.0, -Vi * math.sin(gamma)], dtype=float)
    u0, v0, w0 = E0.T @ vF0

    z0_m = -release_height_ft / M_TO_FT  # NED: negative z is above ground
    z_catch_m = -catch_height_ft / M_TO_FT

    s = np.array([0.0, 0.0, z0_m, u0, v0, w0, p0, q_init_rad, r_init_rad,
                  quat0[0], quat0[1], quat0[2], quat0[3]], dtype=float)

    dt = 0.002
    frames = []
    t = 0.0
    max_alt_m = release_height_ft / M_TO_FT
    max_theta_wt = 0.0
    sum_theta_wt = 0.0
    step_count = 0

    for step in range(3200):
        E = quat_to_mat(s[9:13])
        alt_m = -s[2]
        if alt_m > max_alt_m:
            max_alt_m = alt_m

        u, v, w = s[3], s[4], s[5]
        V = math.sqrt(u*u + v*v + w*w)
        Vperp = math.hypot(v, w)
        theta_wt_deg = math.degrees(math.atan2(Vperp, max(abs(u), 1e-6)))
        if theta_wt_deg > max_theta_wt:
            max_theta_wt = theta_wt_deg
        sum_theta_wt += theta_wt_deg
        step_count += 1

        psi, theta, phi = mat_to_euler(E)
        v_tilde = v * math.cos(phi) - w * math.sin(phi)
        w_tilde = v * math.sin(phi) + w * math.cos(phi)
        alpha_tilde = math.degrees(math.atan2(w_tilde, max(u, 1e-6)))
        beta_tilde = math.degrees(math.atan2(v_tilde, max(u, 1e-6)))

        vF = E @ np.array([u, v, w])

        if step % 4 == 0:  # ~125 Hz playback frames
            frames.append({
                "t_s": round(t, 4),
                "phase": "FLIGHT",
                "x_ft": round(float(s[0] * M_TO_FT), 3),
                "y_drift_ft": round(float(s[1] * M_TO_FT), 3),
                "z_alt_ft": round(float(alt_m * M_TO_FT), 3),
                "vx_fps": round(float(vF[0] * M_TO_FT), 2),
                "vy_fps": round(float(vF[1] * M_TO_FT), 2),
                "vz_fps": round(float(-vF[2] * M_TO_FT), 2),
                "speed_mph": round(float(V * MPS_TO_MPH), 2),
                "qx": round(float(s[9]), 5),
                "qy": round(float(s[10]), 5),
                "qz": round(float(s[11]), 5),
                "qw": round(float(s[12]), 5),
                "yaw_deg": round(math.degrees(psi), 2),
                "pitch_deg": round(math.degrees(theta), 2),
                "roll_deg": round(math.degrees(phi), 2),
                "spin_rpm": round(float(s[6] * 60.0 / (2.0 * math.pi)), 1),
                "theta_wt_deg": round(theta_wt_deg, 2),
                "alpha_tilde_deg": round(alpha_tilde, 2),
                "beta_tilde_deg": round(beta_tilde, 2),
                "gx_dps": round(math.degrees(s[6]), 1),
                "gy_dps": round(math.degrees(s[7]), 1),
                "gz_dps": round(math.degrees(s[8]), 1),
            })

        if t > 0.15 and s[2] >= z_catch_m and vF[2] > 0:
            break

        k1 = _rae_deriv(s, mass_kg)
        k2 = _rae_deriv(s + 0.5 * dt * k1, mass_kg)
        k3 = _rae_deriv(s + 0.5 * dt * k2, mass_kg)
        k4 = _rae_deriv(s + dt * k3, mass_kg)
        s = s + (dt / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4)
        s[9:13] /= np.linalg.norm(s[9:13])
        t += dt

    # Compute spin-to-wobble ratio S/W from alpha_tilde peaks
    peak_times = []
    for i in range(1, len(frames) - 1):
        if frames[i]["alpha_tilde_deg"] > frames[i-1]["alpha_tilde_deg"] and frames[i]["alpha_tilde_deg"] >= frames[i+1]["alpha_tilde_deg"]:
            peak_times.append(frames[i]["t_s"])
    sw_ratio = 1.67
    if len(peak_times) >= 2 and abs(spin_rpm) > 30:
        avg_wobble_T = (peak_times[-1] - peak_times[0]) / (len(peak_times) - 1)
        if avg_wobble_T > 0.05:
            sw_ratio = (abs(spin_rpm) / 60.0) * avg_wobble_T

    last = frames[-1]
    avg_wt = sum_theta_wt / max(1, step_count)
    efficiency = max(0.0, min(100.0, 100.0 - avg_wt * 3.2))

    release = {
        "speed_mph": round(speed_mph, 1),
        "speed_fps": round(speed_mph * 1.46667, 1),
        "launch_angle_deg": round(gamma_deg, 1),
        "heading_deg": round(-beta_deg, 1),
        "spin_rpm": round(spin_rpm, 0),
        "handedness": "RH" if spin_rpm >= 0 else "LH",
        "alpha_i_deg": round(alpha_deg, 1),
        "beta_i_deg": round(beta_deg, 1),
        "pitch_deg": round(gamma_deg + alpha_deg, 1),
        "roll_deg": 0.0,
        "q_dps": round(q0_deg_s, 1),
        "r_dps": round(r0_deg_s, 1),
        "peak_accel_g": 0.0,
        "release_height_ft": round(release_height_ft, 1),
    }
    summary = {
        "label": label,
        "source": "simulation",
        "distance_yds": round(last["x_ft"] / 3.0, 1),
        "distance_ft": round(last["x_ft"], 1),
        "apex_ft": round(float(max_alt_m * M_TO_FT), 1),
        "drift_ft": round(last["y_drift_ft"], 2),
        "drift_dir": "R" if last["y_drift_ft"] >= 0 else "L",
        "hang_time_s": round(last["t_s"], 3),
        "spin_rpm": round(spin_rpm, 0),
        "sw_ratio": round(sw_ratio, 2),
        "max_wobble_deg": round(max_theta_wt, 1),
        "spiral_efficiency_pct": round(efficiency, 0),
    }
    return {"release": release, "summary": summary, "frames": frames, "raw_plot": None}


# ============================================================================
# Real 416 Hz 9-DOF IMU Throw Reconstruction (Auto-Segment + Rae Fit)
# ============================================================================
def reconstruct_throw_from_imu(
    raw_samples: List[Tuple[int, int, int, int, int, int, int, int, int, int]],
    cal: CalibrationData,
    manual_yardage: Optional[float] = None,
    release_height_ft: float = 6.0,
    catch_height_ft: float = 6.0,
    mass_kg: float = 0.431,
    label: str = "Synced Throw",
) -> dict:
    """
    Takes raw unpacked tuples (t_us, ax, ay, az, gx, gy, gz, mx, my, mz),
    applies calibration, segments Windup/Release/Flight/Catch, integrates free-flight
    quaternions, extracts Release Conditions, and fits Rae (2003) 6-DOF trajectory.
    """
    if len(raw_samples) < 20:
        raise ValueError("Throw buffer has too few samples.")

    arr = np.asarray(raw_samples, dtype=float)
    t_us = arr[:, 0]
    t_s = (t_us - t_us[0]) / 1e6
    acc_raw = arr[:, 1:4] * 0.000488
    gyr_raw = arr[:, 4:7] * 0.140
    mag_raw = arr[:, 7:10] * (8.0 / 32768.0)

    acc, gyr, mag = cal.apply_arrays(acc_raw, gyr_raw, mag_raw)
    a_mag = np.linalg.norm(acc, axis=1)
    g_mag = np.linalg.norm(gyr, axis=1)

    n = len(t_s)
    peak_a_idx = int(np.argmax(a_mag))
    peak_a_g = float(a_mag[peak_a_idx])

    # Segment release & catch
    # For a real throw, peak_a > 2.8g followed by a low-accel free-flight valley (< 1.8g).
    # For a gentle bench test (holding/twisting on desk), use the entire capture as the flight window.
    is_real_throw = peak_a_g >= 2.5 and float(np.max(np.abs(gyr[:, 0]))) >= 180.0
    if is_real_throw:
        idx_rel = peak_a_idx
        for i in range(peak_a_idx, min(n - 10, peak_a_idx + 120)):
            if a_mag[i] < 1.85:
                idx_rel = i
                break
        idx_catch = n - 1
        min_flight_idx = min(n - 1, idx_rel + 45)  # at least ~0.11 s flight
        for i in range(min_flight_idx, n):
            if a_mag[i] > 3.2:
                idx_catch = i
                break
    else:
        idx_rel = 0
        idx_catch = n - 1

    hang_time = max(0.25, float(t_s[idx_catch] - t_s[idx_rel]))

    # Initial attitude right before release (from pre-release window if still, else idx_rel)
    pre_idx = max(0, idx_rel - 25)
    q_init = quat_from_acc_mag(acc[pre_idx], mag[pre_idx])
    # Propagate through release snap up to idx_rel using gyro
    q_cur = q_init.copy()
    for i in range(pre_idx, idx_rel):
        dt_i = max(1e-4, min(0.02, float(t_s[i + 1] - t_s[i])))
        q_cur = quat_step_rk4(q_cur, np.deg2rad(gyr[i]), dt_i)

    q_rel = q_cur.copy()
    psi_rel, theta_rel, phi_rel = mat_to_euler(quat_to_mat(q_rel))

    # Free-flight quaternion integration (gyro dominant, zero gravity corruption!)
    flight_quats = [q_rel.copy()]
    flight_eulers = [(math.degrees(psi_rel), math.degrees(theta_rel), math.degrees(phi_rel))]
    q_cur = q_rel.copy()
    for i in range(idx_rel, idx_catch):
        dt_i = max(1e-4, min(0.02, float(t_s[i + 1] - t_s[i])))
        q_cur = quat_step_rk4(q_cur, np.deg2rad(gyr[i]), dt_i)
        flight_quats.append(q_cur.copy())
        p_, th_, ph_ = mat_to_euler(quat_to_mat(q_cur))
        flight_eulers.append((math.degrees(p_), math.degrees(th_), math.degrees(ph_)))

    # Measured spin rate during flight
    flight_gx = gyr[idx_rel:idx_catch + 1, 0]
    flight_gy = gyr[idx_rel:idx_catch + 1, 1]
    flight_gz = gyr[idx_rel:idx_catch + 1, 2]
    spin_rpm = float(np.median(flight_gx)) / 6.0

    # Estimate launch elevation gamma & release speed Vi via Rae RK4 fit
    gamma_guess = max(8.0, min(55.0, math.degrees(theta_rel)))
    if not is_real_throw:
        gamma_guess = max(10.0, min(45.0, abs(math.degrees(theta_rel)) if abs(math.degrees(theta_rel)) > 5 else 25.0))

    # Solve ballistic speed from hang_time (and manual_yardage if user entered ground truth!)
    dz_m = (catch_height_ft - release_height_ft) / M_TO_FT
    vz_est = (dz_m + 0.5 * GRAV_G * hang_time * hang_time) / max(hang_time, 0.1)
    if manual_yardage and manual_yardage > 1.0:
        vx_est = (manual_yardage / M_TO_YD) / max(hang_time, 0.1)
        gamma_fit = math.degrees(math.atan2(max(vz_est, 1.0), max(vx_est, 1.0)))
        speed_guess_mph = math.hypot(vx_est, vz_est) * MPS_TO_MPH * 1.04  # small drag compensation

        def resid(x):
            sim_try = simulate_rae_throw(
                speed_mph=float(x[0]),
                gamma_deg=float(x[1]),
                spin_rpm=spin_rpm if abs(spin_rpm) > 20 else 300.0,
                alpha_deg=2.0,
                beta_deg=0.0,
                release_height_ft=release_height_ft,
                catch_height_ft=catch_height_ft,
                mass_kg=mass_kg,
            )
            return [
                sim_try["summary"]["distance_yds"] - manual_yardage,
                (sim_try["summary"]["hang_time_s"] - hang_time) * 15.0,
            ]

        try:
            opt = least_squares(resid, [max(10.0, min(75.0, speed_guess_mph)), max(5.0, min(65.0, gamma_fit))],
                                bounds=([8.0, 5.0], [80.0, 68.0]), max_nfev=18)
            speed_fit_mph, gamma_fit = float(opt.x[0]), float(opt.x[1])
        except Exception:
            speed_fit_mph = max(10.0, min(75.0, speed_guess_mph))
    else:
        sin_g = max(0.18, math.sin(math.radians(gamma_guess)))
        speed_fit_mph = max(12.0, min(72.0, (vz_est / sin_g) * MPS_TO_MPH * 1.03))
        gamma_fit = gamma_guess

    # Initial wobble/attack angle estimate from pitch difference & transverse gyro
    alpha_i = max(-18.0, min(18.0, math.degrees(theta_rel) - gamma_fit))
    q_rel_dps = float(flight_gy[0])
    r_rel_dps = float(flight_gz[0])

    # Run Rae 6-DOF trajectory with fitted launch conditions
    rae_sim = simulate_rae_throw(
        speed_mph=speed_fit_mph,
        gamma_deg=gamma_fit,
        spin_rpm=spin_rpm,
        alpha_deg=alpha_i,
        beta_deg=0.0,
        release_height_ft=release_height_ft,
        catch_height_ft=catch_height_ft,
        mass_kg=mass_kg,
        q0_deg_s=q_rel_dps,
        r0_deg_s=r_rel_dps,
        label=label,
    )

    # Overlay REAL measured free-flight quaternions & gyro onto the Rae trajectory frames!
    t_flight = t_s[idx_rel:idx_catch + 1] - t_s[idx_rel]
    for fr in rae_sim["frames"]:
        idx_m = int(np.searchsorted(t_flight, fr["t_s"]))
        idx_m = min(max(0, idx_m), len(flight_quats) - 1)
        qm = flight_quats[idx_m]
        em = flight_eulers[idx_m]
        fr["qx"] = round(float(qm[0]), 5)
        fr["qy"] = round(float(qm[1]), 5)
        fr["qz"] = round(float(qm[2]), 5)
        fr["qw"] = round(float(qm[3]), 5)
        fr["yaw_deg"] = round(em[0], 2)
        fr["pitch_deg"] = round(em[1], 2)
        fr["roll_deg"] = round(em[2], 2)
        fr["gx_dps"] = round(float(flight_gx[idx_m]), 1)
        fr["gy_dps"] = round(float(flight_gy[idx_m]), 1)
        fr["gz_dps"] = round(float(flight_gz[idx_m]), 1)
        fr["spin_rpm"] = round(float(flight_gx[idx_m]) / 6.0, 1)

    rae_sim["release"]["peak_accel_g"] = round(peak_a_g, 2)
    rae_sim["release"]["pitch_deg"] = round(math.degrees(theta_rel), 1)
    rae_sim["release"]["roll_deg"] = round(math.degrees(phi_rel), 1)
    rae_sim["release"]["heading_deg"] = round(math.degrees(psi_rel), 1)
    rae_sim["summary"]["source"] = "ble_throw" if is_real_throw else "ble_bench_capture"
    rae_sim["summary"]["hang_time_s"] = round(hang_time, 3)
    rae_sim["summary"]["manual_yardage"] = manual_yardage
    rae_sim["summary"]["sample_count"] = n

    # Downsample raw plot series to <= 600 points for crisp UI charts
    stride = max(1, n // 500)
    phases = []
    for i in range(n):
        if i < idx_rel:
            phases.append("WINDUP")
        elif i <= idx_catch:
            phases.append("FLIGHT")
        else:
            phases.append("POST")

    rae_sim["raw_plot"] = {
        "t_s": [round(float(x), 4) for x in t_s[::stride]],
        "ax_g": [round(float(x), 3) for x in acc[::stride, 0]],
        "ay_g": [round(float(x), 3) for x in acc[::stride, 1]],
        "az_g": [round(float(x), 3) for x in acc[::stride, 2]],
        "a_mag_g": [round(float(x), 3) for x in a_mag[::stride]],
        "gx_dps": [round(float(x), 1) for x in gyr[::stride, 0]],
        "gy_dps": [round(float(x), 1) for x in gyr[::stride, 1]],
        "gz_dps": [round(float(x), 1) for x in gyr[::stride, 2]],
        "mx_G": [round(float(x), 3) for x in mag[::stride, 0]],
        "my_G": [round(float(x), 3) for x in mag[::stride, 1]],
        "mz_G": [round(float(x), 3) for x in mag[::stride, 2]],
        "t_rel_s": round(float(t_s[idx_rel]), 4),
        "t_catch_s": round(float(t_s[idx_catch]), 4),
    }

    # Include full calibrated arrays for CSV archiving (stripped before sending over JS bridge)
    rae_sim["_archive_raw"] = {
        "raw_samples": raw_samples,
        "t_s": t_s,
        "acc": acc,
        "a_mag": a_mag,
        "gyr": gyr,
        "g_mag": g_mag,
        "mag": mag,
        "b_mag": np.linalg.norm(mag, axis=1),
        "phases": phases,
    }
    return rae_sim
