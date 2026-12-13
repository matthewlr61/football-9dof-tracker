/**
 * Pure-JS Port of William J. Rae (2003) 6-DOF Nonlinear American Football Physics Engine,
 * Calibration Fitters, Live 9-DOF Attitude Filter, and IMU Throw Reconstruction.
 * Used by the Android Capacitor bridge so Android & Windows run identical physics!
 */

const RaePhysics = (() => {
  const BALL = {
    m: 0.411, Ix: 0.00194, It: 0.00321,
    S: 0.0233, d: 0.1725, rho: 1.226, g: 9.80665,
    p600: (600 * 2 * Math.PI) / 60,
  };
  const M_TO_FT = 3.2808399;
  const M_TO_YD = 1.0936133;
  const MPS_TO_MPH = 2.2369363;
  const MPH_TO_MPS = 0.44704;
  const DEG2RAD = Math.PI / 180;
  const RAD2DEG = 180 / Math.PI;

  function quatToMat(q) {
    const [x, y, z, w] = q;
    return [
      [1 - 2*(y*y + z*z), 2*(x*y - z*w),     2*(x*z + y*w)],
      [2*(x*y + z*w),     1 - 2*(x*x + z*z), 2*(y*z - x*w)],
      [2*(x*z - y*w),     2*(y*z + x*w),     1 - 2*(x*x + y*y)],
    ];
  }

  function eulerToQuat(psi, theta, phi) {
    const cy = Math.cos(psi*0.5), sy = Math.sin(psi*0.5);
    const cp = Math.cos(theta*0.5), sp = Math.sin(theta*0.5);
    const cr = Math.cos(phi*0.5), sr = Math.sin(phi*0.5);
    const q = [
      sr*cp*cy - cr*sp*sy,
      cr*sp*cy + sr*cp*sy,
      cr*cp*sy - sr*sp*cy,
      cr*cp*cy + sr*sp*sy,
    ];
    const n = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
    return [q[0]/n, q[1]/n, q[2]/n, q[3]/n];
  }

  function matToEuler(E) {
    const theta = -Math.asin(Math.max(-1, Math.min(1, E[2][0])));
    const phi = Math.atan2(E[2][1], E[2][2]);
    const psi = Math.atan2(E[1][0], E[0][0]);
    return [psi, theta, phi];
  }

  function quatFromAccMag(acc, mag) {
    const an = Math.hypot(acc[0], acc[1], acc[2]);
    if (an < 0.2) return [0, 0, 0, 1];
    const dx = -acc[0]/an, dy = -acc[1]/an, dz = -acc[2]/an;
    const pitch = -Math.asin(Math.max(-1, Math.min(1, dx)));
    const roll = Math.atan2(dy, dz);
    let yaw = 0;
    const mn = Math.hypot(mag[0], mag[1], mag[2]);
    if (mn > 0.1) {
      const mx = mag[0]/mn, my = mag[1]/mn, mz = mag[2]/mn;
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const cr = Math.cos(roll), sr = Math.sin(roll);
      const mxh = mx*cp + my*sr*sp + mz*cr*sp;
      const myh = my*cr - mz*sr;
      yaw = Math.atan2(-myh, mxh);
    }
    return eulerToQuat(yaw, pitch, roll);
  }

  function quatStepRK4(q, omega, dt) {
    const [p, qy, r] = omega;
    const qdot = v => [
      0.5 * ( v[3]*p - v[2]*qy + v[1]*r),
      0.5 * ( v[2]*p + v[3]*qy - v[0]*r),
      0.5 * (-v[1]*p + v[0]*qy + v[3]*r),
      0.5 * (-v[0]*p - v[1]*qy - v[2]*r),
    ];
    const k1 = qdot(q);
    const k2 = qdot(q.map((v, i) => v + 0.5*dt*k1[i]));
    const k3 = qdot(q.map((v, i) => v + 0.5*dt*k2[i]));
    const k4 = qdot(q.map((v, i) => v + dt*k3[i]));
    const qn = q.map((v, i) => v + (dt/6)*(k1[i] + 2*k2[i] + 2*k3[i] + k4[i]));
    const n = Math.hypot(qn[0], qn[1], qn[2], qn[3]) || 1;
    return [qn[0]/n, qn[1]/n, qn[2]/n, qn[3]/n];
  }

  class LiveAttitudeFilter {
    constructor() { this.q = [0, 0, 0, 1]; this.init = false; }
    reset() { this.q = [0, 0, 0, 1]; this.init = false; }
    update(acc, gyrDps, mag, dt = 0.05) {
      const gyr = [gyrDps[0]*DEG2RAD, gyrDps[1]*DEG2RAD, gyrDps[2]*DEG2RAD];
      if (!this.init) {
        this.q = quatFromAccMag(acc, mag);
        this.init = true;
      } else {
        const qPred = quatStepRK4(this.q, gyr, dt);
        const aNorm = Math.hypot(acc[0], acc[1], acc[2]);
        if (aNorm > 0.75 && aNorm < 1.30) {
          let qMeas = quatFromAccMag(acc, mag);
          const dot = qPred[0]*qMeas[0] + qPred[1]*qMeas[1] + qPred[2]*qMeas[2] + qPred[3]*qMeas[3];
          if (dot < 0) qMeas = qMeas.map(v => -v);
          const a = 0.08;
          const qn = qPred.map((v, i) => (1 - a)*v + a*qMeas[i]);
          const n = Math.hypot(qn[0], qn[1], qn[2], qn[3]) || 1;
          this.q = qn.map(v => v/n);
        } else {
          this.q = qPred;
        }
      }
      const [psi, theta, phi] = matToEuler(quatToMat(this.q));
      return { q: [...this.q], euler: [psi*RAD2DEG, theta*RAD2DEG, phi*RAD2DEG] };
    }
  }

  function raeDeriv(s, mass) {
    const [xF, yF, zF, u, v, w, p, q, r, qx, qy, qz, qw] = s;
    const nq = Math.hypot(qx, qy, qz, qw) || 1;
    const E = quatToMat([qx/nq, qy/nq, qz/nq, qw/nq]);
    const V2 = u*u + v*v + w*w;
    const Vperp = Math.hypot(v, w);
    const thetaWT = Math.atan2(Vperp, Math.max(Math.abs(u), 1e-6));
    const tc = Math.min(thetaWT, Math.PI / 3);
    const qDyn = 0.5 * BALL.rho * V2;

    const Fa = qDyn * BALL.S * (0.14 * Math.cos(tc));
    const Fn = qDyn * BALL.S * (0.80 * tc);
    const Fs = qDyn * BALL.S * (-0.28 * Math.sin(1.5 * tc)) * (p / BALL.p600);
    const Mw = qDyn * BALL.S * BALL.d * (0.165 * Math.sin(2.0 * tc));

    let X = -Fa, Y = 0, Z = 0, L = 0, M = 0, N = 0;
    if (Vperp > 1e-7) {
      Y = (-v * Fn + w * Fs) / Vperp;
      Z = (-w * Fn - v * Fs) / Vperp;
      M =  Mw * (w / Vperp);
      N = -Mw * (v / Vperp);
    }

    const du = X / mass + BALL.g * E[2][0] - q*w + r*v;
    const dv = Y / mass + BALL.g * E[2][1] - r*u + p*w;
    const dw = Z / mass + BALL.g * E[2][2] - p*v + q*u;

    const dp = L / BALL.Ix;
    const dq = (M - p * r * (BALL.Ix - BALL.It)) / BALL.It;
    const dr = (N + p * q * (BALL.Ix - BALL.It)) / BALL.It;

    const dxF = E[0][0]*u + E[0][1]*v + E[0][2]*w;
    const dyF = E[1][0]*u + E[1][1]*v + E[1][2]*w;
    const dzF = E[2][0]*u + E[2][1]*v + E[2][2]*w;

    const dqx = 0.5 * ( qw*p - qz*q + qy*r);
    const dqy = 0.5 * ( qz*p + qw*q - qx*r);
    const dqz = 0.5 * (-qy*p + qx*q + qw*r);
    const dqw = 0.5 * (-qx*p - qy*q - qz*r);
    return [dxF, dyF, dzF, du, dv, dw, dp, dq, dr, dqx, dqy, dqz, dqw];
  }

  function simulateThrow(speedMph = 61.4, gammaDeg = 30, spinRpm = 600, alphaDeg = 10, betaDeg = 0, label = 'Rae Simulation', opts = {}) {
    const releaseHeightFt = opts.releaseHeightFt ?? 6.0;
    const catchHeightFt   = opts.catchHeightFt ?? 6.0;
    const massKg          = opts.massKg ?? BALL.m;
    const q0DegS          = opts.q0DegS ?? 0.0;
    const r0DegS          = opts.r0DegS ?? 0.0;

    const Vi = speedMph * MPH_TO_MPS;
    const gamma = gammaDeg * DEG2RAD;
    const alpha0 = alphaDeg * DEG2RAD;
    const beta0 = betaDeg * DEG2RAD;
    const p0 = (spinRpm * 2 * Math.PI) / 60;

    const quat0 = eulerToQuat(-beta0, gamma + alpha0, 0);
    const E0 = quatToMat(quat0);
    const vFx = Vi * Math.cos(gamma), vFy = 0, vFz = -Vi * Math.sin(gamma);
    const u0 = E0[0][0]*vFx + E0[1][0]*vFy + E0[2][0]*vFz;
    const v0 = E0[0][1]*vFx + E0[1][1]*vFy + E0[2][1]*vFz;
    const w0 = E0[0][2]*vFx + E0[1][2]*vFy + E0[2][2]*vFz;

    const z0M = -releaseHeightFt / M_TO_FT;
    const zCatchM = -catchHeightFt / M_TO_FT;
    let s = [0, 0, z0M, u0, v0, w0, p0, q0DegS*DEG2RAD, r0DegS*DEG2RAD, quat0[0], quat0[1], quat0[2], quat0[3]];

    const dt = 0.002;
    const frames = [];
    let t = 0, maxAltM = releaseHeightFt / M_TO_FT, maxThetaWT = 0, sumThetaWT = 0, stepCount = 0;

    for (let step = 0; step < 3200; step++) {
      const E = quatToMat(s.slice(9, 13));
      const altM = -s[2];
      if (altM > maxAltM) maxAltM = altM;

      const u = s[3], v = s[4], w = s[5];
      const V = Math.hypot(u, v, w);
      const Vperp = Math.hypot(v, w);
      const thetaWT = Math.atan2(Vperp, Math.max(Math.abs(u), 1e-6)) * RAD2DEG;
      if (thetaWT > maxThetaWT) maxThetaWT = thetaWT;
      sumThetaWT += thetaWT;
      stepCount++;

      const [psi, theta, phi] = matToEuler(E);
      const vT = v*Math.cos(phi) - w*Math.sin(phi);
      const wT = v*Math.sin(phi) + w*Math.cos(phi);
      const alphaT = Math.atan2(wT, Math.max(u, 1e-6)) * RAD2DEG;
      const betaT  = Math.atan2(vT, Math.max(u, 1e-6)) * RAD2DEG;

      const vxF = E[0][0]*u + E[0][1]*v + E[0][2]*w;
      const vyF = E[1][0]*u + E[1][1]*v + E[1][2]*w;
      const vzF = E[2][0]*u + E[2][1]*v + E[2][2]*w;

      if (step % 4 === 0) {
        frames.push({
          t_s: +t.toFixed(4), phase: 'FLIGHT',
          x_ft: +(s[0] * M_TO_FT).toFixed(3),
          y_drift_ft: +(s[1] * M_TO_FT).toFixed(3),
          z_alt_ft: +(altM * M_TO_FT).toFixed(3),
          vx_fps: +(vxF * M_TO_FT).toFixed(2),
          vy_fps: +(vyF * M_TO_FT).toFixed(2),
          vz_fps: +(-vzF * M_TO_FT).toFixed(2),
          speed_mph: +(V * MPS_TO_MPH).toFixed(2),
          qx: +s[9].toFixed(5), qy: +s[10].toFixed(5), qz: +s[11].toFixed(5), qw: +s[12].toFixed(5),
          yaw_deg: +(psi * RAD2DEG).toFixed(2),
          pitch_deg: +(theta * RAD2DEG).toFixed(2),
          roll_deg: +(phi * RAD2DEG).toFixed(2),
          spin_rpm: +(s[6] * 60 / (2 * Math.PI)).toFixed(1),
          theta_wt_deg: +thetaWT.toFixed(2),
          alpha_tilde_deg: +alphaT.toFixed(2),
          beta_tilde_deg: +betaT.toFixed(2),
          gx_dps: +(s[6] * RAD2DEG).toFixed(1),
          gy_dps: +(s[7] * RAD2DEG).toFixed(1),
          gz_dps: +(s[8] * RAD2DEG).toFixed(1),
        });
      }

      if (t > 0.15 && s[2] >= zCatchM && vzF > 0) break;

      const k1 = raeDeriv(s, massKg);
      const k2 = raeDeriv(s.map((x, i) => x + 0.5*dt*k1[i]), massKg);
      const k3 = raeDeriv(s.map((x, i) => x + 0.5*dt*k2[i]), massKg);
      const k4 = raeDeriv(s.map((x, i) => x + dt*k3[i]), massKg);
      for (let i = 0; i < 13; i++) s[i] += (dt/6)*(k1[i] + 2*k2[i] + 2*k3[i] + k4[i]);
      const qn = Math.hypot(s[9], s[10], s[11], s[12]) || 1;
      s[9]/=qn; s[10]/=qn; s[11]/=qn; s[12]/=qn;
      t += dt;
    }

    const peaks = [];
    for (let i = 1; i < frames.length - 1; i++) {
      if (frames[i].alpha_tilde_deg > frames[i-1].alpha_tilde_deg && frames[i].alpha_tilde_deg >= frames[i+1].alpha_tilde_deg) {
        peaks.push(frames[i].t_s);
      }
    }
    let swRatio = 1.67;
    if (peaks.length >= 2 && Math.abs(spinRpm) > 30) {
      const avgT = (peaks[peaks.length - 1] - peaks[0]) / (peaks.length - 1);
      if (avgT > 0.05) swRatio = (Math.abs(spinRpm) / 60) * avgT;
    }

    const last = frames[frames.length - 1];
    const eff = Math.max(0, Math.min(100, 100 - (sumThetaWT / Math.max(1, stepCount)) * 3.2));

    return {
      release: {
        speed_mph: +speedMph.toFixed(1), speed_fps: +(speedMph * 1.46667).toFixed(1),
        launch_angle_deg: +gammaDeg.toFixed(1), heading_deg: +(-betaDeg).toFixed(1),
        spin_rpm: Math.round(spinRpm), handedness: spinRpm >= 0 ? 'RH' : 'LH',
        alpha_i_deg: +alphaDeg.toFixed(1), beta_i_deg: +betaDeg.toFixed(1),
        pitch_deg: +(gammaDeg + alphaDeg).toFixed(1), roll_deg: 0.0,
        q_dps: +q0DegS.toFixed(1), r_dps: +r0DegS.toFixed(1),
        peak_accel_g: 0.0, release_height_ft: +releaseHeightFt.toFixed(1),
      },
      summary: {
        label, source: 'simulation',
        distance_yds: +(last.x_ft / 3).toFixed(1), distance_ft: +last.x_ft.toFixed(1),
        apex_ft: +(maxAltM * M_TO_FT).toFixed(1),
        drift_ft: +last.y_drift_ft.toFixed(2), drift_dir: last.y_drift_ft >= 0 ? 'R' : 'L',
        hang_time_s: +last.t_s.toFixed(3), spin_rpm: Math.round(spinRpm),
        sw_ratio: +swRatio.toFixed(2), max_wobble_deg: +maxThetaWT.toFixed(1),
        spiral_efficiency_pct: Math.round(eff),
      },
      frames,
      raw_plot: null,
    };
  }

  function reconstructFromImu(rawSamples, cal, manualYardage = null, label = 'Synced Throw') {
    const n = rawSamples.length;
    const t0 = rawSamples[0][0];
    const tS = new Array(n), acc = new Array(n), gyr = new Array(n), mag = new Array(n), aMag = new Array(n);
    const sx = cal.axis_signs[0], sy = cal.axis_signs[1], sz = cal.axis_signs[2];

    let peakAIdx = 0, peakAG = 0, maxGx = 0;
    for (let i = 0; i < n; i++) {
      const r = rawSamples[i];
      tS[i] = (r[0] - t0) / 1e6;
      const ax = r[1]*0.000488*sx, ay = r[2]*0.000488*sy, az = r[3]*0.000488*sz;
      const gx = (r[4]*0.140 - cal.gyro_bias_dps[0])*sx;
      const gy = (r[5]*0.140 - cal.gyro_bias_dps[1])*sy;
      const gz = (r[6]*0.140 - cal.gyro_bias_dps[2])*sz;
      const mx = ((r[7]*(8/32768) - cal.mag_offset_G[0])*cal.mag_scale[0])*sx;
      const my = ((r[8]*(8/32768) - cal.mag_offset_G[1])*cal.mag_scale[1])*sy;
      const mz = ((r[9]*(8/32768) - cal.mag_offset_G[2])*cal.mag_scale[2])*sz;
      acc[i] = [ax, ay, az]; gyr[i] = [gx, gy, gz]; mag[i] = [mx, my, mz];
      aMag[i] = Math.hypot(ax, ay, az);
      if (aMag[i] > peakAG) { peakAG = aMag[i]; peakAIdx = i; }
      if (Math.abs(gx) > maxGx) maxGx = Math.abs(gx);
    }

    const isRealThrow = peakAG >= 2.5 && maxGx >= 180;
    let idxRel = 0, idxCatch = n - 1;
    if (isRealThrow) {
      idxRel = peakAIdx;
      for (let i = peakAIdx; i < Math.min(n - 10, peakAIdx + 120); i++) {
        if (aMag[i] < 1.85) { idxRel = i; break; }
      }
      for (let i = Math.min(n - 1, idxRel + 45); i < n; i++) {
        if (aMag[i] > 3.2) { idxCatch = i; break; }
      }
    }
    const hangTime = Math.max(0.25, tS[idxCatch] - tS[idxRel]);

    const preIdx = Math.max(0, idxRel - 25);
    let qCur = quatFromAccMag(acc[preIdx], mag[preIdx]);
    for (let i = preIdx; i < idxRel; i++) {
      const dt = Math.max(1e-4, Math.min(0.02, tS[i+1] - tS[i]));
      qCur = quatStepRK4(qCur, [gyr[i][0]*DEG2RAD, gyr[i][1]*DEG2RAD, gyr[i][2]*DEG2RAD], dt);
    }
    const qRel = [...qCur];
    const [psiRel, thetaRel, phiRel] = matToEuler(quatToMat(qRel));

    const fQuats = [qRel], fEulers = [[psiRel*RAD2DEG, thetaRel*RAD2DEG, phiRel*RAD2DEG]];
    for (let i = idxRel; i < idxCatch; i++) {
      const dt = Math.max(1e-4, Math.min(0.02, tS[i+1] - tS[i]));
      qCur = quatStepRK4(qCur, [gyr[i][0]*DEG2RAD, gyr[i][1]*DEG2RAD, gyr[i][2]*DEG2RAD], dt);
      fQuats.push([...qCur]);
      const [p_, th_, ph_] = matToEuler(quatToMat(qCur));
      fEulers.push([p_*RAD2DEG, th_*RAD2DEG, ph_*RAD2DEG]);
    }

    const gxSlice = [];
    for (let i = idxRel; i <= idxCatch; i++) gxSlice.push(gyr[i][0]);
    gxSlice.sort((a, b) => a - b);
    const spinRpm = gxSlice[gxSlice.length >> 1] / 6.0;

    let gammaFit = Math.max(8, Math.min(55, thetaRel * RAD2DEG));
    if (!isRealThrow) gammaFit = Math.max(10, Math.min(45, Math.abs(thetaRel * RAD2DEG) > 5 ? Math.abs(thetaRel * RAD2DEG) : 25));
    const vzEst = (0.5 * BALL.g * hangTime * hangTime) / hangTime;
    let speedFit = 35;
    if (manualYardage && manualYardage > 1) {
      const vxEst = (manualYardage / M_TO_YD) / hangTime;
      gammaFit = Math.max(5, Math.min(68, Math.atan2(vzEst, vxEst) * RAD2DEG));
      speedFit = Math.max(10, Math.min(75, Math.hypot(vxEst, vzEst) * MPS_TO_MPH * 1.04));
    } else {
      speedFit = Math.max(12, Math.min(72, (vzEst / Math.max(0.18, Math.sin(gammaFit * DEG2RAD))) * MPS_TO_MPH * 1.03));
    }

    const alphaI = Math.max(-18, Math.min(18, thetaRel * RAD2DEG - gammaFit));
    const sim = simulateThrow(speedFit, gammaFit, spinRpm, alphaI, 0, label, {
      massKg: 0.431, q0DegS: gyr[idxRel][1], r0DegS: gyr[idxRel][2],
    });

    // Overlay real measured free-flight quaternions & gyro
    const tRel0 = tS[idxRel];
    let cursor = 0;
    const fLen = fQuats.length;
    for (const fr of sim.frames) {
      while (cursor + 1 < fLen && (tS[idxRel + cursor] - tRel0) < fr.t_s) cursor++;
      const qm = fQuats[cursor], em = fEulers[cursor], gm = gyr[idxRel + cursor];
      fr.qx = +qm[0].toFixed(5); fr.qy = +qm[1].toFixed(5); fr.qz = +qm[2].toFixed(5); fr.qw = +qm[3].toFixed(5);
      fr.yaw_deg = +em[0].toFixed(2); fr.pitch_deg = +em[1].toFixed(2); fr.roll_deg = +em[2].toFixed(2);
      fr.gx_dps = +gm[0].toFixed(1); fr.gy_dps = +gm[1].toFixed(1); fr.gz_dps = +gm[2].toFixed(1);
      fr.spin_rpm = +(gm[0] / 6).toFixed(1);
    }

    sim.release.peak_accel_g = +peakAG.toFixed(2);
    sim.release.pitch_deg = +(thetaRel * RAD2DEG).toFixed(1);
    sim.release.roll_deg = +(phiRel * RAD2DEG).toFixed(1);
    sim.release.heading_deg = +(psiRel * RAD2DEG).toFixed(1);
    sim.summary.source = isRealThrow ? 'ble_throw' : 'ble_bench_capture';
    sim.summary.hang_time_s = +hangTime.toFixed(3);
    sim.summary.manual_yardage = manualYardage;
    sim.summary.sample_count = n;

    const stride = Math.max(1, Math.floor(n / 500));
    const rp = { t_s: [], ax_g: [], ay_g: [], az_g: [], a_mag_g: [], gx_dps: [], gy_dps: [], gz_dps: [], mx_G: [], my_G: [], mz_G: [], t_rel_s: +tS[idxRel].toFixed(4), t_catch_s: +tS[idxCatch].toFixed(4) };
    for (let i = 0; i < n; i += stride) {
      rp.t_s.push(+tS[i].toFixed(4));
      rp.ax_g.push(+acc[i][0].toFixed(3)); rp.ay_g.push(+acc[i][1].toFixed(3)); rp.az_g.push(+acc[i][2].toFixed(3)); rp.a_mag_g.push(+aMag[i].toFixed(3));
      rp.gx_dps.push(+gyr[i][0].toFixed(1)); rp.gy_dps.push(+gyr[i][1].toFixed(1)); rp.gz_dps.push(+gyr[i][2].toFixed(1));
      rp.mx_G.push(+mag[i][0].toFixed(3)); rp.my_G.push(+mag[i][1].toFixed(3)); rp.mz_G.push(+mag[i][2].toFixed(3));
    }
    sim.raw_plot = rp;
    return sim;
  }

  // Fit 4x4 sphere center via Gaussian elimination for magnetometer figure-8 calibration
  function fitMagSphere(samplesG) {
    const n = samplesG.length;
    if (n < 30) throw new Error('Need at least 30 mag samples.');
    const M = [[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]];
    const B = [0,0,0,0];
    for (const [x, y, z] of samplesG) {
      const row = [2*x, 2*y, 2*z, 1];
      const rhs = x*x + y*y + z*z;
      for (let i = 0; i < 4; i++) {
        B[i] += row[i] * rhs;
        for (let j = 0; j < 4; j++) M[i][j] += row[i] * row[j];
      }
    }
    // Solve 4x4 linear system
    for (let i = 0; i < 4; i++) {
      let piv = i;
      for (let r = i + 1; r < 4; r++) if (Math.abs(M[r][i]) > Math.abs(M[piv][i])) piv = r;
      [M[i], M[piv]] = [M[piv], M[i]]; [B[i], B[piv]] = [B[piv], B[i]];
      const div = M[i][i] || 1e-9;
      for (let j = i; j < 4; j++) M[i][j] /= div;
      B[i] /= div;
      for (let r = 0; r < 4; r++) {
        if (r === i) continue;
        const f = M[r][i];
        for (let j = i; j < 4; j++) M[r][j] -= f * M[i][j];
        B[r] -= f * B[i];
      }
    }
    const center = [B[0], B[1], B[2]];
    let sx2 = 0, sy2 = 0, sz2 = 0;
    for (const [x, y, z] of samplesG) {
      sx2 += (x - center[0])**2; sy2 += (y - center[1])**2; sz2 += (z - center[2])**2;
    }
    const rms = [Math.sqrt(sx2/n), Math.sqrt(sy2/n), Math.sqrt(sz2/n)];
    const mRms = (rms[0] + rms[1] + rms[2]) / 3;
    const scale = rms.map(r => r > 0.05 ? Math.max(0.7, Math.min(1.4, mRms / r)) : 1.0);
    const radii = samplesG.map(([x,y,z]) => Math.hypot((x-center[0])*scale[0], (y-center[1])*scale[1], (z-center[2])*scale[2]));
    const meanR = radii.reduce((a,b)=>a+b, 0) / n;
    const stdR = Math.sqrt(radii.reduce((a,r)=>a+(r-meanR)**2, 0) / n);
    return {
      mag_offset_G: center.map(v => +v.toFixed(5)),
      mag_scale: scale.map(v => +v.toFixed(5)),
      earth_field_G: +meanR.toFixed(4),
      mag_fit_rms_G: +stdR.toFixed(4),
    };
  }

  return { LiveAttitudeFilter, simulateThrow, reconstructFromImu, fitMagSphere };
})();
