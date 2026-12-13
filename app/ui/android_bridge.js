/**
 * Android Capacitor Native BLE + Storage + Rae Physics Bridge.
 * Automatically activates when running inside Capacitor (Android/iOS) where window.pywebview
 * is absent, exposing the EXACT same window.pywebview.api contract so app.js runs unchanged!
 */
(function () {
  if (window.pywebview && window.pywebview.api) return; // Running on Windows Desktop
  if (!window.Capacitor) return; // Not in Capacitor

  const DEVICE_NAME = 'Football-9DOF';
  const UUID_SVC  = '9d0f0001-5b1e-4c7a-a921-1f8e4a3b0000';
  const UUID_LIVE = '9d0f0002-5b1e-4c7a-a921-1f8e4a3b0000';
  const UUID_BULK = '9d0f0003-5b1e-4c7a-a921-1f8e4a3b0000';
  const UUID_CTRL = '9d0f0004-5b1e-4c7a-a921-1f8e4a3b0000';
  const STATES = { 0: 'LIVE', 1: 'ARMED', 2: 'RECORDING', 3: 'THROW_READY', 4: 'SYNCING' };

  const CAL_KEY = 'spirallab_cal_v1';
  const LIB_KEY = 'spirallab_throws_v1';

  const getBle = () => window.Capacitor.Plugins.BluetoothLe;

  let cal = {
    gyro_bias_dps: [0, 0, 0],
    mag_offset_G: [0, 0, 0],
    mag_scale: [1, 1, 1],
    earth_field_G: 0.50,
    gyro_calibrated: false,
    mag_calibrated: false,
    gyro_rms_dps: 0,
    mag_fit_rms_G: 0,
    axis_signs: [1, 1, 1],
  };
  try {
    const saved = JSON.parse(localStorage.getItem(CAL_KEY) || 'null');
    if (saved) cal = { ...cal, ...saved };
  } catch (_) {}

  const attitude = new RaePhysics.LiveAttitudeFilter();
  let bleInited = false;
  let deviceId = null;
  let lastLiveTs = performance.now();

  let latestLive = {
    connected: false, state: 'DISCONNECTED', state_id: -1,
    batt_pct: 0, batt_mv: 0, qspi_throws: 0, sample_count: 0,
    acc: [0, 0, -1], gyr: [0, 0, 0], mag: [0, 0, 0.5],
    quat: [0, 0, 0, 1], euler: [0, 0, 0], rpm_x: 0,
  };

  let calMode = null;
  let calSamples = [];

  let listResolve = null;
  let syncResolve = null;
  let syncHdr = {}, syncSamples = [], syncChkCalc = 0, syncT0 = 0;

  function loadLibrary() {
    try { return JSON.parse(localStorage.getItem(LIB_KEY) || '{}'); } catch (_) { return {}; }
  }
  function saveLibrary(lib) {
    try { localStorage.setItem(LIB_KEY, JSON.stringify(lib)); } catch (_) {}
  }

  function decodeDataView(val) {
    if (val instanceof DataView) return val;
    if (typeof val === 'string') {
      // Capacitor BluetoothLe returns hex or base64 depending on version
      const clean = val.replace(/\s+/g, '');
      const bytes = new Uint8Array(clean.length / 2);
      for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.substr(i * 2, 2), 16);
      return new DataView(bytes.buffer);
    }
    return new DataView(new Uint8Array(val).buffer);
  }

  function bytesToHex(arr) {
    return Array.from(arr).map(b => b.toString(16).padStart(2, '0')).join(' ');
  }

  function onLiveNotify(res) {
    const dv = decodeDataView(res.value || res);
    if (dv.byteLength < 26) return;
    const state     = dv.getUint8(0);
    const battPct   = dv.getUint8(1);
    const battMv    = dv.getUint16(2, true);
    const throwCnt  = dv.getUint16(4, true);
    const sampleCnt = dv.getUint16(6, true);
    const axU = dv.getInt16(8, true)  * 0.000488;
    const ayU = dv.getInt16(10, true) * 0.000488;
    const azU = dv.getInt16(12, true) * 0.000488;
    const gxU = dv.getInt16(14, true) * 0.140;
    const gyU = dv.getInt16(16, true) * 0.140;
    const gzU = dv.getInt16(18, true) * 0.140;
    const mxU = dv.getInt16(20, true) * (8.0 / 32768.0);
    const myU = dv.getInt16(22, true) * (8.0 / 32768.0);
    const mzU = dv.getInt16(24, true) * (8.0 / 32768.0);

    if (calMode === 'gyro') calSamples.push([gxU, gyU, gzU]);
    if (calMode === 'mag')  calSamples.push([mxU, myU, mzU]);

    const [sx, sy, sz] = cal.axis_signs;
    const acc = [axU*sx, ayU*sy, azU*sz];
    const gyr = [(gxU - cal.gyro_bias_dps[0])*sx, (gyU - cal.gyro_bias_dps[1])*sy, (gzU - cal.gyro_bias_dps[2])*sz];
    const mag = [
      (mxU - cal.mag_offset_G[0])*cal.mag_scale[0]*sx,
      (myU - cal.mag_offset_G[1])*cal.mag_scale[1]*sy,
      (mzU - cal.mag_offset_G[2])*cal.mag_scale[2]*sz,
    ];

    const now = performance.now();
    const dt = Math.max(0.005, Math.min(0.15, (now - lastLiveTs) / 1000));
    lastLiveTs = now;
    const att = attitude.update(acc, gyr, mag, dt);

    latestLive = {
      connected: true, state: STATES[state] || String(state), state_id: state,
      batt_pct: battPct, batt_mv: battMv, qspi_throws: throwCnt, sample_count: sampleCnt,
      acc: acc.map(v => +v.toFixed(3)),
      gyr: gyr.map(v => +v.toFixed(1)),
      mag: mag.map(v => +v.toFixed(3)),
      quat: att.q.map(v => +v.toFixed(5)),
      euler: att.euler.map(v => +v.toFixed(1)),
      rpm_x: +(gyr[0] / 6).toFixed(1),
    };
  }

  function onBulkNotify(res) {
    const dv = decodeDataView(res.value || res);
    const len = dv.byteLength;
    const bytes = new Uint8Array(dv.buffer, dv.byteOffset, len);
    const magic = len >= 4 ? String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) : '';

    if (len >= 6 && magic === 'LIST') {
      const latest = bytes[5];
      const slots = [];
      for (let off = 6; off <= len - 8; off += 8) {
        const slot = dv.getUint8(off);
        const tid  = dv.getUint16(off + 2, true);
        const scnt = dv.getUint16(off + 4, true);
        const dur  = dv.getUint16(off + 6, true);
        slots.push({ slot, throw_id: tid, sample_count: scnt, duration_ms: dur, is_latest: slot === latest });
      }
      if (listResolve) { listResolve({ ok: true, slots }); listResolve = null; }
      return;
    }

    if (len === 20 && magic === 'F9DF') {
      const flags = dv.getUint32(16, true);
      syncHdr = {
        throw_id: dv.getUint16(4, true),
        sample_count: dv.getUint16(6, true),
        pre_trigger: dv.getUint16(8, true),
        sample_rate_hz: dv.getUint16(10, true),
        duration_ms: dv.getUint32(12, true),
        slot: (flags >> 8) & 0xFF,
      };
      syncSamples = [];
      syncChkCalc = 0;
      syncT0 = performance.now();
      return;
    }

    if (len === 8 && magic === 'DONE') {
      const rxChk = dv.getUint32(4, true);
      const elapsed = +((performance.now() - syncT0) / 1000).toFixed(2);
      if (syncResolve) {
        syncResolve({ ok: true, header: syncHdr, samples: syncSamples, checksum: rxChk, checksum_ok: (syncChkCalc >>> 0) === rxChk, elapsed_s: elapsed });
        syncResolve = null;
      }
      return;
    }

    for (let i = 0; i < len; i++) syncChkCalc = (Math.imul(syncChkCalc, 31) + bytes[i]) >>> 0;
    for (let off = 0; off <= len - 22; off += 22) {
      syncSamples.push([
        dv.getUint32(off, true),
        dv.getInt16(off + 4, true),  dv.getInt16(off + 6, true),  dv.getInt16(off + 8, true),
        dv.getInt16(off + 10, true), dv.getInt16(off + 12, true), dv.getInt16(off + 14, true),
        dv.getInt16(off + 16, true), dv.getInt16(off + 18, true), dv.getInt16(off + 20, true),
      ]);
    }
  }

  async function writeCtrl(byteArr) {
    if (!deviceId) return { ok: false, error: 'Not connected to Football-9DOF.' };
    try {
      await getBle().write({
        deviceId, service: UUID_SVC, characteristic: UUID_CTRL,
        value: bytesToHex(byteArr),
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }

  const isIOS = () => window.Capacitor && window.Capacitor.getPlatform && window.Capacitor.getPlatform() === 'ios';

  const androidApi = {
    async simulate_throw(speed_mph, gamma_deg, spin_rpm, alpha_deg, beta_deg, label) {
      return RaePhysics.simulateThrow(speed_mph, gamma_deg, spin_rpm, alpha_deg, beta_deg, label);
    },
    async save_current_sim(throwData) {
      const id = 'sim_' + new Date().toISOString().replace(/[:.T-]/g, '').slice(0, 14);
      const lib = loadLibrary();
      lib[id] = { id, created_at: new Date().toISOString(), throw: throwData };
      saveLibrary(lib);
      return id;
    },
    async get_live_status() { return latestLive; },
    async ble_connect() {
      try {
        const Ble = getBle();
        if (!bleInited) {
          await Ble.initialize(isIOS() ? {} : { androidNeverForLocation: true });
          bleInited = true;
        }
        // iOS CoreBluetooth matches advertised service UUID cleanly; namePrefix works on both
        const reqOpts = isIOS()
          ? { services: [UUID_SVC] }
          : { namePrefix: 'Football', optionalServices: [UUID_SVC] };
        const dev = await Ble.requestDevice(reqOpts);
        deviceId = dev.deviceId;
        await Ble.connect({ deviceId, timeout: 10000 });
        if (!isIOS()) {
          try { await Ble.requestMtu({ deviceId, mtu: 247 }); } catch (_) {}
          try { await Ble.requestConnectionPriority({ deviceId, connectionPriority: 1 }); } catch (_) {}
        }
        attitude.reset();

        await Ble.addListener(`notification|${deviceId}|${UUID_SVC}|${UUID_LIVE}`, onLiveNotify);
        await Ble.addListener(`notification|${deviceId}|${UUID_SVC}|${UUID_BULK}`, onBulkNotify);
        await Ble.startNotifications({ deviceId, service: UUID_SVC, characteristic: UUID_LIVE });
        await Ble.startNotifications({ deviceId, service: UUID_SVC, characteristic: UUID_BULK });
        await writeCtrl([0x4C]); // 'L'
        return { ok: true, address: deviceId, mtu: 247 };
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
    },
    async ble_disconnect() {
      if (deviceId) {
        try { await getBle().disconnect({ deviceId }); } catch (_) {}
      }
      deviceId = null;
      latestLive = { ...latestLive, connected: false, state: 'DISCONNECTED', state_id: -1 };
      return { ok: true };
    },
    async ble_command(cmd) { return writeCtrl([cmd.charCodeAt(0)]); },
    async ble_list_qspi() {
      if (!deviceId) return { ok: false, error: 'Not connected.' };
      const p = new Promise(resolve => {
        listResolve = resolve;
        setTimeout(() => { if (listResolve) { listResolve({ ok: false, error: 'Timed out waiting for QSPI list.' }); listResolve = null; } }, 5000);
      });
      await writeCtrl([0x51]); // 'Q'
      return p;
    },
    async ble_sync_and_analyze(slot = -1) {
      if (!deviceId) return { ok: false, error: 'Not connected.' };
      const p = new Promise(resolve => {
        syncResolve = resolve;
        setTimeout(() => { if (syncResolve) { syncResolve({ ok: false, error: 'Sync timed out.' }); syncResolve = null; } }, 18000);
      });
      await writeCtrl(slot < 0 ? [0x53] : [0x53, slot & 0xFF]);
      const res = await p;
      if (!res.ok) return res;
      if (res.samples.length < 20) return { ok: false, error: 'Too few samples in buffer.' };

      const label = `Throw #${res.header.throw_id} (Slot ${res.header.slot})`;
      const reconstructed = RaePhysics.reconstructFromImu(res.samples, cal, null, label);
      const folderId = `throw_${res.header.throw_id}_${Date.now()}`;
      const lib = loadLibrary();
      lib[folderId] = { id: folderId, created_at: new Date().toISOString(), throw: reconstructed, raw: res.samples };
      saveLibrary(lib);
      return { ok: true, folder_id: folderId, elapsed_s: res.elapsed_s, checksum_ok: res.checksum_ok, throw: reconstructed };
    },
    async get_calibration() { return cal; },
    async calibrate_gyro(durS = 3) {
      if (!deviceId) return { ok: false, error: 'Connect to Football-9DOF first.' };
      await writeCtrl([0x4C]);
      calSamples = []; calMode = 'gyro';
      await new Promise(r => setTimeout(r, durS * 1000));
      calMode = null;
      if (calSamples.length < 10) return { ok: false, error: 'Too few gyro samples.' };
      const m = [0, 0, 0];
      calSamples.forEach(s => { m[0]+=s[0]; m[1]+=s[1]; m[2]+=s[2]; });
      const bias = m.map(v => +(v / calSamples.length).toFixed(4));
      const rms = Math.sqrt(calSamples.reduce((a, s) => a + (s[0]-bias[0])**2 + (s[1]-bias[1])**2 + (s[2]-bias[2])**2, 0) / calSamples.length);
      cal.gyro_bias_dps = bias; cal.gyro_rms_dps = +rms.toFixed(4); cal.gyro_calibrated = true;
      localStorage.setItem(CAL_KEY, JSON.stringify(cal));
      return { ok: true, result: { gyro_bias_dps: bias, gyro_rms_dps: cal.gyro_rms_dps } };
    },
    async calibrate_mag(durS = 12) {
      if (!deviceId) return { ok: false, error: 'Connect to Football-9DOF first.' };
      await writeCtrl([0x4C]);
      calSamples = []; calMode = 'mag';
      await new Promise(r => setTimeout(r, durS * 1000));
      calMode = null;
      try {
        const res = RaePhysics.fitMagSphere(calSamples);
        Object.assign(cal, res, { mag_calibrated: true });
        localStorage.setItem(CAL_KEY, JSON.stringify(cal));
        return { ok: true, result: res };
      } catch (e) {
        return { ok: false, error: String(e.message || e) };
      }
    },
    async list_local_throws() {
      const lib = loadLibrary();
      return Object.values(lib).reverse().map(item => ({
        id: item.id, created_at: item.created_at,
        label: item.throw.summary.label,
        distance_yds: item.throw.summary.distance_yds,
        speed_mph: item.throw.release.speed_mph,
        spin_rpm: item.throw.summary.spin_rpm,
      }));
    },
    async load_local_throw(id) {
      const item = loadLibrary()[id];
      return item ? item.throw : null;
    },
    async refit_throw_yardage(id, yds) {
      const lib = loadLibrary();
      const item = lib[id];
      if (!item || !item.raw) return { ok: false, error: 'No raw IMU data stored for this throw.' };
      const recon = RaePhysics.reconstructFromImu(item.raw, cal, yds, `${item.throw.summary.label} (${yds} yd fit)`);
      item.throw = recon;
      saveLibrary(lib);
      return { ok: true, throw: recon };
    },
    async open_csv_folder() {
      // On Android, export latest active throw CSVs cleanly via browser download / share
      const lib = loadLibrary();
      const items = Object.values(lib);
      if (!items.length) return 'No throws saved yet.';
      const last = items[items.length - 1];
      const frames = last.throw.frames || [];
      const header = 't_s,x_ft,y_drift_ft,z_alt_ft,speed_mph,spin_rpm,theta_wt_deg,alpha_tilde_deg,beta_tilde_deg\n';
      const csvText = header + frames.map(f => `${f.t_s},${f.x_ft},${f.y_drift_ft},${f.z_alt_ft},${f.speed_mph},${f.spin_rpm},${f.theta_wt_deg},${f.alpha_tilde_deg},${f.beta_tilde_deg}`).join('\n');
      const blob = new Blob([csvText], { type: 'text/csv' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${last.id}_flight.csv`;
      a.click();
      return a.download;
    },
    async log_js() {},
  };

  window.pywebview = { api: androidApi };
  window.dispatchEvent(new Event('pywebviewready'));
})();
