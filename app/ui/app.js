/**
 * SpiralLab Desktop Frontend Controller (bridges Three.js + Charts <-> Python pywebview API)
 */
const PRESETS = {
  rae_benchmark: { speed_mph: 61.4, gamma_deg: 30, spin_rpm: 600,  alpha_deg: 10, beta_deg: 0,  label: 'Rae Fig. 4 Benchmark' },
  tight_spiral:  { speed_mph: 58.0, gamma_deg: 24, spin_rpm: 640,  alpha_deg: 1,  beta_deg: -2, label: 'Tight Spiral' },
  wobbly_duck:   { speed_mph: 46.0, gamma_deg: 32, spin_rpm: 340,  alpha_deg: 16, beta_deg: 6,  label: 'Wobbly Pass' },
  lefty_bomb:    { speed_mph: 60.0, gamma_deg: 30, spin_rpm: -580, alpha_deg: 8,  beta_deg: 0,  label: 'Lefty Deep Bomb' },
};

let stadiumView = null;
let wobbleView  = null;
let liveBallView = null;

let activeThrow = null;
let compareThrow = null;
let activeFolderId = null;

let playhead = 0;
let isPlaying = true;
let speedMul = 0.5;
let lastAnimTs = performance.now();

function toast(msg, ms = 3200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), ms);
}

function api() {
  return window.pywebview && window.pywebview.api;
}

// ============================================================================
// Throw Display & Playback
// ============================================================================
function loadThrowIntoUI(data, folderId = null) {
  activeThrow = data;
  activeFolderId = folderId;
  playhead = 0;
  isPlaying = true;
  document.getElementById('btnPlay').textContent = 'Pause';

  const r = data.release;
  const s = data.summary;

  document.getElementById('activeThrowTitle').textContent = `Stadium View — ${s.label || 'Throw'}`;
  document.getElementById('sourceTag').textContent = s.source === 'simulation' ? 'Rae Simulation' : 'Real 9-DOF BLE Throw';

  // Prominent Release Conditions Card
  document.getElementById('relHandBadge').textContent = `${r.handedness} SPIRAL`;
  document.getElementById('relSpeed').textContent = `${r.speed_mph.toFixed(1)} mph`;
  document.getElementById('relSpeedFps').textContent = `${r.speed_fps.toFixed(1)} ft/s`;
  document.getElementById('relGamma').textContent = `${r.launch_angle_deg.toFixed(1)}°`;
  document.getElementById('relHeading').textContent = `Heading: ${r.heading_deg.toFixed(1)}°`;
  document.getElementById('relSpin').textContent = `${r.spin_rpm >= 0 ? '+' : ''}${Math.round(r.spin_rpm)} RPM`;
  document.getElementById('relQR').textContent = `q/r: ${r.q_dps.toFixed(0)} / ${r.r_dps.toFixed(0)} dps`;
  document.getElementById('relAlphaBeta').textContent = `${r.alpha_i_deg.toFixed(1)}° / ${r.beta_i_deg.toFixed(1)}°`;
  document.getElementById('relPitchRoll').textContent = `Pitch/Roll: ${r.pitch_deg.toFixed(0)}° / ${r.roll_deg.toFixed(0)}°`;
  document.getElementById('relPeakG').textContent = r.peak_accel_g > 0 ? `${r.peak_accel_g.toFixed(1)} g` : 'Sim';
  document.getElementById('relHeight').textContent = `${r.release_height_ft.toFixed(1)} ft`;

  // Show manual yardage re-fit box for real archived throws
  document.getElementById('refitRow').style.display = (folderId && s.source !== 'simulation') ? 'flex' : 'none';
  if (s.manual_yardage) document.getElementById('manualYardInput').value = s.manual_yardage;

  // Summary KPIs
  document.getElementById('kpiDist').textContent = `${s.distance_yds.toFixed(1)} yds`;
  document.getElementById('kpiApex').textContent = `Apex: ${s.apex_ft.toFixed(1)} ft`;
  document.getElementById('kpiDrift').textContent = `${Math.abs(s.drift_ft).toFixed(1)} ft ${s.drift_dir}`;
  document.getElementById('kpiHang').textContent = `Hang: ${s.hang_time_s.toFixed(2)} s`;
  document.getElementById('kpiSW').textContent = `${s.sw_ratio.toFixed(2)} : 1`;
  document.getElementById('kpiMaxWobble').textContent = `Peak θWT: ${s.max_wobble_deg.toFixed(1)}°`;
  document.getElementById('kpiEff').textContent = `${Math.round(s.spiral_efficiency_pct)}%`;
  document.getElementById('kpiSpinSub').textContent = `Spin: ${s.spin_rpm >= 0 ? '+' : ''}${Math.round(s.spin_rpm)} RPM`;

  document.getElementById('compareLegend').style.display = compareThrow ? 'inline' : 'none';
  stadiumView.setThrow(activeThrow, compareThrow);
  renderCurrentFrame();
  drawRawCharts();
}

function getFrameIdxForTime(t) {
  const frames = activeThrow?.frames || [];
  if (!frames.length) return 0;
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t_s < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function renderCurrentFrame() {
  if (!activeThrow || !activeThrow.frames.length) return;
  const frames = activeThrow.frames;
  const dur = frames[frames.length - 1].t_s || 0.01;
  const idx = getFrameIdxForTime(playhead);
  const f = frames[idx];

  document.getElementById('timeSlider').value = Math.round((playhead / dur) * 1000);
  document.getElementById('timeReadout').textContent = `${playhead.toFixed(2)} / ${dur.toFixed(2)}s`;
  document.getElementById('wobbleLiveBadge').textContent = `θWT: ${f.theta_wt_deg.toFixed(1)}° | ${Math.round(f.spin_rpm)} RPM`;

  stadiumView.setFrame(f);
  wobbleView.setFlightFrame(frames, idx);
  drawWindPhasePlot('windCanvas', frames, idx);
}

function drawRawCharts() {
  if (!activeThrow) return;
  const rp = activeThrow.raw_plot;
  if (rp && rp.t_s && rp.t_s.length > 2) {
    document.getElementById('rawPlotMeta').textContent =
      `Real 416 Hz capture (${activeThrow.summary.sample_count || rp.t_s.length} samples) • Flight: ${rp.t_rel_s.toFixed(2)}s → ${rp.t_catch_s.toFixed(2)}s`;
    const opts = { tRel: rp.t_rel_s, tCatch: rp.t_catch_s };
    drawMultiSeriesChart('rawAccCanvas', rp.t_s, [
      { label: 'ax [g]', data: rp.ax_g, color: '#ef4444' },
      { label: 'ay [g]', data: rp.ay_g, color: '#16a34a' },
      { label: 'az [g]', data: rp.az_g, color: '#0284c7' },
      { label: '|a| [g]', data: rp.a_mag_g, color: '#0f172a', width: 2 },
    ], opts);
    drawMultiSeriesChart('rawGyrCanvas', rp.t_s, [
      { label: 'gx (spin) [dps]', data: rp.gx_dps, color: '#0284c7', width: 2 },
      { label: 'gy [dps]', data: rp.gy_dps, color: '#16a34a' },
      { label: 'gz [dps]', data: rp.gz_dps, color: '#d97706' },
    ], opts);
    drawMultiSeriesChart('rawMagCanvas', rp.t_s, [
      { label: 'mx [G]', data: rp.mx_G, color: '#ef4444' },
      { label: 'my [G]', data: rp.my_G, color: '#16a34a' },
      { label: 'mz [G]', data: rp.mz_G, color: '#7c3aed' },
    ], opts);
  } else {
    // Plot simulated flight gyro + speed/altitude if no raw IMU buffer
    const fr = activeThrow.frames;
    const tArr = fr.map(f => f.t_s);
    document.getElementById('rawPlotMeta').textContent = 'Simulated Rae (2003) derived flight curves (sync a real throw for 416 Hz raw IMU plots)';
    drawMultiSeriesChart('rawAccCanvas', tArr, [
      { label: 'Speed [mph]', data: fr.map(f => f.speed_mph), color: '#0284c7', width: 2 },
      { label: 'Altitude [ft]', data: fr.map(f => f.z_alt_ft), color: '#16a34a', width: 2 },
    ]);
    drawMultiSeriesChart('rawGyrCanvas', tArr, [
      { label: 'p (spin) [dps]', data: fr.map(f => f.gx_dps), color: '#0284c7', width: 2 },
      { label: 'q (pitch) [dps]', data: fr.map(f => f.gy_dps), color: '#16a34a' },
      { label: 'r (yaw) [dps]', data: fr.map(f => f.gz_dps), color: '#d97706' },
    ]);
    drawMultiSeriesChart('rawMagCanvas', tArr, [
      { label: 'Lateral Drift [ft]', data: fr.map(f => f.y_drift_ft), color: '#d97706', width: 2 },
      { label: 'Wobble θWT [deg]', data: fr.map(f => f.theta_wt_deg), color: '#7c3aed', width: 2 },
    ]);
  }
}

// ============================================================================
// Simulator Triggers
// ============================================================================
async function runSimFromSliders(customLabel = 'Custom Rae Simulation') {
  const speed_mph = parseFloat(document.getElementById('slSpeed').value);
  const gamma_deg = parseFloat(document.getElementById('slGamma').value);
  const spin_rpm  = parseFloat(document.getElementById('slSpin').value);
  const alpha_deg = parseFloat(document.getElementById('slAlpha').value);
  const beta_deg  = parseFloat(document.getElementById('slBeta').value);

  document.getElementById('valSpeed').textContent = `${speed_mph.toFixed(1)} mph`;
  document.getElementById('valGamma').textContent = `${gamma_deg}°`;
  document.getElementById('valSpin').textContent  = `${spin_rpm >= 0 ? '+' : ''}${spin_rpm} RPM`;
  document.getElementById('valAlpha').textContent = `${alpha_deg}°`;
  document.getElementById('valBeta').textContent  = `${beta_deg}°`;

  if (!api()) return;
  const res = await api().simulate_throw(speed_mph, gamma_deg, spin_rpm, alpha_deg, beta_deg, customLabel);
  loadThrowIntoUI(res, null);
}

// ============================================================================
// Live BLE Polling & Actions
// ============================================================================
let pollInFlight = false;
let bleBusy = false;
let peakLiveRpm = 0;
let peakLiveG   = 0;
let prevLiveStateId = -1;
let lastLiveSnap = { acc: [0, 0, -1], gyr: [0, 0, 0], mag: [0, 0, 0.5], euler: [0, 0, 0], rpm_x: 0 };

function renderLiveGauges(live) {
  const aMag = Math.hypot(live.acc[0], live.acc[1], live.acc[2]);
  const bMag = Math.hypot(live.mag[0], live.mag[1], live.mag[2]);
  const rpm  = live.rpm_x || 0;
  if (Math.abs(rpm) > Math.abs(peakLiveRpm)) peakLiveRpm = rpm;
  if (aMag > peakLiveG) peakLiveG = aMag;

  drawSpinGauge('gaugeSpin', rpm, peakLiveRpm);
  drawGForceGauge('gaugeGForce', aMag, peakLiveG);
  drawMagCompassGauge('gaugeMag', live.euler[0] || 0, bMag);
  drawHorizonGauge('gaugeHorizon', live.euler[1] || 0, live.euler[2] || 0);
}

async function pollLive() {
  if (!api() || pollInFlight || bleBusy) return;
  pollInFlight = true;
  try {
    const live = await api().get_live_status();
    lastLiveSnap = live;
    const dot = document.getElementById('bleDot');
    const txt = document.getElementById('bleStatusText');
    if (live.connected) {
      dot.className = 'dot ' + (live.state_id === 2 || live.state_id === 4 ? 'busy' : 'on');
      txt.textContent = `${live.state} • ${live.batt_pct}% • QSPI:${live.qspi_throws}`;
      document.getElementById('btnConnectTop').textContent = 'Disconnect';
    } else {
      dot.className = 'dot';
      txt.textContent = 'Disconnected';
      document.getElementById('btnConnectTop').textContent = 'Connect BLE';
    }

    document.getElementById('liveStateBadge').textContent = live.state;
    document.getElementById('liveBattText').textContent = live.connected
      ? `Batt: ${live.batt_mv} mV (${live.batt_pct}%) • QSPI: ${live.qspi_throws}/30`
      : 'Batt: -- mV (--)';
    document.getElementById('liveAcc').textContent = live.acc.map(v => v.toFixed(2)).join(', ');
    document.getElementById('liveGyr').textContent = `${live.gyr.map(v => v.toFixed(0)).join(', ')} (${Math.round(live.rpm_x)} RPM)`;
    const bMag = Math.hypot(live.mag[0], live.mag[1], live.mag[2]);
    document.getElementById('liveMag').textContent = `${live.mag.map(v => v.toFixed(2)).join(', ')} (|B|=${bMag.toFixed(2)})`;
    document.getElementById('liveEulerBadge').textContent =
      `Yaw: ${live.euler[0].toFixed(1)}° • Pitch: ${live.euler[1].toFixed(1)}° • Roll: ${live.euler[2].toFixed(1)}°`;

    if (live.connected && liveBallView) {
      liveBallView.setQuaternion(live.quat[0], live.quat[1], live.quat[2], live.quat[3]);
    }
    if (document.getElementById('tab-live').classList.contains('active')) {
      renderLiveGauges(live);
    }

    // Auto-Sync Instant Replay: detect transition ARMED/RECORDING (1 or 2) -> THROW_READY (3)
    const autoSyncOn = document.getElementById('chkAutoSync')?.checked;
    if (autoSyncOn && live.connected && live.state_id === 3 && (prevLiveStateId === 1 || prevLiveStateId === 2)) {
      prevLiveStateId = live.state_id;
      pollInFlight = false;
      await triggerAutoSync();
      return;
    }
    prevLiveStateId = live.state_id;
  } catch (e) {} finally {
    pollInFlight = false;
  }
}

async function triggerAutoSync() {
  if (bleBusy) return;
  bleBusy = true;
  try {
    toast('Catch detected! Auto-syncing 416 Hz throw over BLE...');
    const res = await api().ble_sync_and_analyze(-1);
    if (res.ok) {
      toast(`Instant Replay ready (${res.throw.summary.sample_count} samples in ${res.elapsed_s}s)!`);
      loadThrowIntoUI(res.throw, res.folder_id);
      refreshLocalTable();
      switchTab('replay');
    } else {
      toast(`Auto-sync error: ${res.error}`, 4500);
    }
  } finally {
    bleBusy = false;
  }
}

async function toggleConnect() {
  if (bleBusy) return;
  bleBusy = true;
  const topBtn = document.getElementById('btnConnectTop');
  try {
    const live = await api().get_live_status();
    if (live.connected) {
      topBtn.textContent = 'Disconnecting...';
      await api().ble_disconnect();
      toast('Disconnected from Football-9DOF.');
    } else {
      topBtn.textContent = 'Scanning...';
      toast('Scanning for Football-9DOF over BLE (up to 7s)...', 5000);
      const res = await api().ble_connect();
      reportLog('BLE_CONNECT: ' + JSON.stringify(res));
      if (res.ok) {
        toast(`Connected to Football-9DOF (MTU=${res.mtu})!`);
        bleBusy = false;
        await refreshQspiTable();
      } else {
        toast(`BLE Error: ${res.error}`, 5500);
      }
    }
  } catch (err) {
    reportLog('BLE_ERR: ' + String(err));
    toast('BLE Error: ' + err, 5500);
  } finally {
    bleBusy = false;
    pollLive();
  }
}

async function refreshCalibrationDisplay() {
  const c = await api().get_calibration();
  const status = (c.gyro_calibrated && c.mag_calibrated) ? 'Gyro + Mag OK'
    : c.gyro_calibrated ? 'Gyro OK (Mag uncal)'
    : c.mag_calibrated ? 'Mag OK (Gyro uncal)' : 'Uncalibrated';
  document.getElementById('calStatusBadge').textContent = status;
  document.getElementById('calReadout').innerHTML =
    `Gyro Bias: [${c.gyro_bias_dps.map(v => v.toFixed(2)).join(', ')}] dps (RMS ${c.gyro_rms_dps.toFixed(2)})<br/>` +
    `Mag Offset: [${c.mag_offset_G.map(v => v.toFixed(3)).join(', ')}] G | Scale: [${c.mag_scale.map(v => v.toFixed(2)).join(', ')}] (|B|≈${c.earth_field_G.toFixed(2)} G)`;
}

async function refreshQspiTable() {
  const res = await api().ble_list_qspi();
  const tb = document.getElementById('qspiTableBody');
  if (!res.ok) {
    tb.innerHTML = `<tr><td colspan="5" class="muted">${res.error}</td></tr>`;
    return;
  }
  if (!res.slots.length) {
    tb.innerHTML = '<tr><td colspan="5" class="muted">QSPI Flash is empty (0 stored throws).</td></tr>';
    return;
  }
  tb.innerHTML = res.slots.map(sl => `
    <tr>
      <td class="mono">${sl.slot}${sl.is_latest ? ' ★' : ''}</td>
      <td class="mono">#${sl.throw_id}</td>
      <td class="mono">${sl.sample_count}</td>
      <td class="mono">${(sl.duration_ms / 1000).toFixed(2)}s</td>
      <td><button class="btn sm primary" onclick="syncQspiSlot(${sl.slot})">Sync &amp; Replay</button></td>
    </tr>
  `).join('');
}

window.syncQspiSlot = async function(slot) {
  toast(`Syncing QSPI slot ${slot} over BLE...`);
  const res = await api().ble_sync_and_analyze(slot);
  if (!res.ok) {
    toast(`Sync failed: ${res.error}`, 4500);
    return;
  }
  toast(`Synced ${res.throw.summary.sample_count} samples in ${res.elapsed_s}s (Saved CSV)!`);
  loadThrowIntoUI(res.throw, res.folder_id);
  refreshLocalTable();
  switchTab('replay');
};

async function refreshLocalTable() {
  const list = await api().list_local_throws();
  const tb = document.getElementById('localTableBody');
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="5" class="muted">No archived throws yet.</td></tr>';
    return;
  }
  tb.innerHTML = list.map(t => `
    <tr>
      <td><strong>${t.label}</strong><div class="muted mono" style="font-size:10.5px;">${t.id}</div></td>
      <td class="mono">${Number(t.distance_yds).toFixed(1)} yd</td>
      <td class="mono">${Number(t.speed_mph).toFixed(1)} mph</td>
      <td class="mono">${Math.round(t.spin_rpm)} RPM</td>
      <td class="btn-group">
        <button class="btn sm primary" onclick="openLocalThrow('${t.id}')">Load</button>
        <button class="btn sm" onclick="compareLocalThrow('${t.id}')">Compare B</button>
      </td>
    </tr>
  `).join('');
}

window.openLocalThrow = async function(id) {
  const data = await api().load_local_throw(id);
  loadThrowIntoUI(data, id);
  switchTab('replay');
  toast(`Loaded archived throw ${id}`);
};

window.compareLocalThrow = async function(id) {
  compareThrow = await api().load_local_throw(id);
  document.getElementById('compareLegend').style.display = 'inline';
  stadiumView.setThrow(activeThrow, compareThrow);
  switchTab('replay');
  toast(`Overlaying ${id} in magenta!`);
};

function switchTab(name) {
  document.querySelectorAll('.nav-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `tab-${name}`));
  setTimeout(() => {
    stadiumView?.resize();
    wobbleView?.resize();
    liveBallView?.resize();
    renderCurrentFrame();
    drawRawCharts();
    if (name === 'live') renderLiveGauges(lastLiveSnap);
  }, 40);
}

// ============================================================================
// Wiring & Init
// ============================================================================
function wireUI() {
  document.querySelectorAll('.nav-tab').forEach(b => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  document.querySelectorAll('.view-btn').forEach(b => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.view-btn').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      stadiumView.setViewMode(b.dataset.view);
      const names = { iso: 'Fixed Isometric Ortho', side: 'Sideline Elevation (X-Z Ortho)', top: 'Top-Down Lateral Drift (X-Y Ortho)', qb: 'Behind QB End-Zone (Y-Z Ortho)' };
      document.getElementById('stadiumBadge').textContent = `${names[b.dataset.view]} • Launch @ 20-yd line`;
    });
  });

  document.getElementById('btnZoomIn').addEventListener('click', () => stadiumView.adjustZoom(0.82));
  document.getElementById('btnZoomOut').addEventListener('click', () => stadiumView.adjustZoom(1.22));

  document.getElementById('presetSelect').addEventListener('change', e => {
    const p = PRESETS[e.target.value];
    if (!p) return;
    document.getElementById('slSpeed').value = p.speed_mph;
    document.getElementById('slGamma').value = p.gamma_deg;
    document.getElementById('slSpin').value  = p.spin_rpm;
    document.getElementById('slAlpha').value = p.alpha_deg;
    document.getElementById('slBeta').value  = p.beta_deg;
    compareThrow = null;
    runSimFromSliders(p.label);
  });

  for (const id of ['slSpeed', 'slGamma', 'slSpin', 'slAlpha', 'slBeta']) {
    document.getElementById(id).addEventListener('input', () => runSimFromSliders());
  }

  document.getElementById('btnPlay').addEventListener('click', () => {
    isPlaying = !isPlaying;
    document.getElementById('btnPlay').textContent = isPlaying ? 'Pause' : 'Play';
  });

  document.getElementById('btnReplay').addEventListener('click', () => {
    playhead = 0; isPlaying = true;
    document.getElementById('btnPlay').textContent = 'Pause';
    renderCurrentFrame();
  });

  document.getElementById('timeSlider').addEventListener('input', e => {
    const dur = activeThrow?.frames?.at(-1)?.t_s || 1;
    playhead = (parseFloat(e.target.value) / 1000) * dur;
    isPlaying = false;
    document.getElementById('btnPlay').textContent = 'Play';
    renderCurrentFrame();
  });

  document.querySelectorAll('.spd-btn').forEach(b => {
    b.addEventListener('click', () => {
      document.querySelectorAll('.spd-btn').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      speedMul = parseFloat(b.dataset.speed);
    });
  });

  document.getElementById('btnSaveSim').addEventListener('click', async () => {
    if (!activeThrow) return;
    const id = await api().save_current_sim(activeThrow);
    toast(`Saved CSV + JSON to ${id}`);
    refreshLocalTable();
  });

  document.getElementById('btnRefitYardage').addEventListener('click', async () => {
    const yds = parseFloat(document.getElementById('manualYardInput').value);
    if (!activeFolderId || !(yds > 1)) return toast('Enter a valid field yardage (> 1 yd).');
    toast(`Re-fitting Rae 6-DOF speed to ${yds} yds...`);
    const res = await api().refit_throw_yardage(activeFolderId, yds);
    if (res.ok) {
      loadThrowIntoUI(res.throw, activeFolderId);
      toast(`Anchored to ${yds} yds → ${res.throw.release.speed_mph.toFixed(1)} mph!`);
    } else {
      toast(res.error);
    }
  });

  // Reset Gauge Peaks
  document.getElementById('btnResetPeaks')?.addEventListener('click', () => {
    peakLiveRpm = 0;
    peakLiveG = 0;
    renderLiveGauges(lastLiveSnap);
    toast('Gauge peaks reset.');
  });

  // BLE Buttons
  document.getElementById('btnConnectTop').addEventListener('click', toggleConnect);
  document.getElementById('btnBleConnect').addEventListener('click', toggleConnect);
  document.getElementById('btnBleDisconnect').addEventListener('click', async () => {
    await api().ble_disconnect();
    toast('Disconnected.');
  });
  document.getElementById('btnLiveMode').addEventListener('click', async () => {
    const r = await api().ble_command('L');
    toast(r.ok ? 'Switched to 20 Hz Live Preview.' : r.error);
  });
  document.getElementById('btnArmThrow').addEventListener('click', async () => {
    const r = await api().ble_command('A');
    toast(r.ok ? 'ARMED! Ball will auto-record & save to QSPI on throw.' : r.error);
  });
  document.getElementById('btnTestThrow').addEventListener('click', async () => {
    const r = await api().ble_command('T');
    if (!r.ok) return toast(r.error);
    toast('Recording 2.5s bench test throw @ 416 Hz... move/spin sensor now!');
    setTimeout(() => refreshQspiTable(), 3100);
  });
  document.getElementById('btnSyncLatest').addEventListener('click', async () => {
    toast('Syncing latest QSPI throw over BLE...');
    const res = await api().ble_sync_and_analyze(-1);
    if (!res.ok) return toast(`Sync failed: ${res.error}`, 4500);
    toast(`Synced ${res.throw.summary.sample_count} samples in ${res.elapsed_s}s! Saved raw & derived CSVs.`);
    loadThrowIntoUI(res.throw, res.folder_id);
    refreshLocalTable();
    switchTab('replay');
  });
  document.getElementById('btnDeepSleep').addEventListener('click', async () => {
    const r = await api().ble_command('Z');
    toast(r.ok ? 'Deep Sleep sent — tap or lift sensor to wake on INT1!' : r.error, 4500);
  });

  // Calibration Wizard
  document.getElementById('btnCalGyro').addEventListener('click', async () => {
    toast('Hold sensor completely STILL for 3 seconds...', 3500);
    const res = await api().calibrate_gyro(3.0);
    if (res.ok) {
      toast(`Gyro calibrated! Bias=[${res.result.gyro_bias_dps.map(v=>v.toFixed(2)).join(', ')}] dps`);
      refreshCalibrationDisplay();
    } else toast(res.error, 4500);
  });
  document.getElementById('btnCalMag').addEventListener('click', async () => {
    toast('Wave sensor slowly in a 3D figure-8 away from laptop for 12 seconds...', 12000);
    const res = await api().calibrate_mag(12.0);
    if (res.ok) {
      toast(`Mag calibrated! |B|=${res.result.earth_field_G} G (RMS ${res.result.mag_fit_rms_G} G)`);
      refreshCalibrationDisplay();
    } else toast(res.error, 4500);
  });

  // Library Buttons
  document.getElementById('btnRefreshQspi').addEventListener('click', refreshQspiTable);
  document.getElementById('btnEraseQspi').addEventListener('click', async () => {
    const r = await api().ble_command('E');
    toast(r.ok ? 'Erased all QSPI throw slots (calibration kept).' : r.error);
    setTimeout(refreshQspiTable, 600);
  });
  document.getElementById('btnRefreshLocal').addEventListener('click', refreshLocalTable);
  document.getElementById('btnOpenCsvFolder').addEventListener('click', () => api().open_csv_folder());
}

function animLoop(now) {
  const dt = Math.min(0.05, (now - lastAnimTs) / 1000);
  lastAnimTs = now;
  if (isPlaying && activeThrow && activeThrow.frames.length) {
    const dur = activeThrow.frames[activeThrow.frames.length - 1].t_s || 1;
    playhead += dt * speedMul;
    if (playhead >= dur) playhead = 0;
    renderCurrentFrame();
  }
  requestAnimationFrame(animLoop);
}

let booted = false;

function reportLog(msg) {
  try { console.log(msg); } catch (_) {}
  try { if (api() && api().log_js) api().log_js(String(msg)); } catch (_) {}
}

window.addEventListener('error', e => {
  reportLog(`JS_ERROR: ${e.message} @ ${e.filename}:${e.lineno}`);
  const b = document.getElementById('stadiumBadge');
  if (b) b.textContent = `UI Error: ${e.message}`;
});
window.addEventListener('unhandledrejection', e => {
  reportLog(`PROMISE_ERR: ${e.reason}`);
});

async function boot() {
  if (booted) return;
  if (!api()) return;
  booted = true;
  try {
    reportLog('BOOT: start, THREE=' + (typeof THREE));
    stadiumView  = new StadiumViewport('stadiumHost');
    wobbleView   = new BallInspectorViewport('wobbleHost', true);
    liveBallView = new BallInspectorViewport('liveBallHost', false);
    wireUI();

    await runSimFromSliders(PRESETS.rae_benchmark.label);
    await refreshCalibrationDisplay();
    await refreshLocalTable();

    setInterval(pollLive, 80);
    requestAnimationFrame(animLoop);
    reportLog('BOOT: complete, frames=' + (activeThrow?.frames?.length || 0));
  } catch (err) {
    reportLog('BOOT_FAIL: ' + (err && err.stack ? err.stack : String(err)));
    const b = document.getElementById('stadiumBadge');
    if (b) b.textContent = 'Boot Error: ' + err;
  }
}

window.addEventListener('pywebviewready', boot);
if (window.pywebview && window.pywebview.api) {
  boot();
} else {
  const bootPoll = setInterval(() => {
    if (booted) { clearInterval(bootPoll); return; }
    if (window.pywebview && window.pywebview.api) {
      clearInterval(bootPoll);
      boot();
    }
  }, 150);
}
