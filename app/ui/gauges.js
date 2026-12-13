/**
 * Crisp Daylight Live Telemetry Gauges for Tab 2 (20 Hz BLE):
 *  1. Spin Rate Tachometer (-700..+700 RPM, RH/LH + Peak Hold)
 *  2. G-Force Meter (0..16 g, 3.5g throw-trigger tick + Peak Hold)
 *  3. Magnetic Compass & |B| Field Health Gauge (N/E/S/W + 0.40-0.65 G Earth band)
 *  4. Pitch / Roll Artificial Horizon (Sky/Turf attitude indicator)
 */

function prepGauge(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(10, Math.round(rect.width * dpr));
  const h = Math.max(10, Math.round(rect.height * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, W: rect.width, H: rect.height };
}

// 1. Center-Zero Spin Tachometer (-700 to +700 RPM)
function drawSpinGauge(canvasId, rpm, peakRpm) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  const { ctx, W, H } = prepGauge(c);
  ctx.clearRect(0, 0, W, H);

  const cx = W * 0.5, cy = H * 0.72;
  const R = Math.min(W * 0.42, H * 0.58);
  const startA = Math.PI * 0.88;
  const endA   = Math.PI * 2.12;
  const midA   = Math.PI * 1.50; // 0 RPM straight up
  const maxRpm = 700;

  // Background track
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath();
  ctx.arc(cx, cy, R, startA, endA);
  ctx.stroke();

  // Pro spiral target zones (+450..650 RH green, -650..-450 LH purple)
  const valToAng = v => midA + (Math.max(-maxRpm, Math.min(maxRpm, v)) / maxRpm) * (endA - midA);
  ctx.lineWidth = 11;
  ctx.strokeStyle = 'rgba(22, 163, 74, 0.28)';
  ctx.beginPath(); ctx.arc(cx, cy, R, valToAng(450), valToAng(650)); ctx.stroke();
  ctx.strokeStyle = 'rgba(124, 58, 237, 0.25)';
  ctx.beginPath(); ctx.arc(cx, cy, R, valToAng(-650), valToAng(-450)); ctx.stroke();

  // Active sweep from 0 to current RPM
  const curA = valToAng(rpm);
  ctx.strokeStyle = rpm >= 0 ? '#15803d' : '#7c3aed';
  ctx.lineWidth = 11;
  ctx.beginPath();
  ctx.arc(cx, cy, R, Math.min(midA, curA), Math.max(midA, curA));
  ctx.stroke();

  // Scale ticks & labels
  ctx.lineCap = 'butt';
  ctx.font = '10px Consolas, monospace';
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'center';
  for (const v of [-600, -300, 0, 300, 600]) {
    const a = valToAng(v);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (R - 9), cy + Math.sin(a) * (R - 9));
    ctx.lineTo(cx + Math.cos(a) * (R + 2), cy + Math.sin(a) * (R + 2));
    ctx.stroke();
    ctx.fillText(v === 0 ? '0' : (v > 0 ? `+${v}` : `${v}`), cx + Math.cos(a) * (R - 20), cy + Math.sin(a) * (R - 20) + 3);
  }

  // Peak-hold tick marker (amber triangle)
  if (Math.abs(peakRpm) > 5) {
    const pa = valToAng(peakRpm);
    ctx.fillStyle = '#d97706';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(pa) * (R + 8), cy + Math.sin(pa) * (R + 8), 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Needle
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(curA) * (R - 12), cy + Math.sin(curA) * (R - 12));
  ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();

  // Readout
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 17px Consolas, monospace';
  ctx.fillText(`${rpm >= 0 ? '+' : ''}${Math.round(rpm)} RPM`, cx, H - 18);
  ctx.fillStyle = '#64748b';
  ctx.font = '10.5px "Segoe UI", sans-serif';
  ctx.fillText(`Peak: ${peakRpm >= 0 ? '+' : ''}${Math.round(peakRpm)} RPM`, cx, H - 4);
}

// 2. G-Force Meter (0..16 g with 3.5g throw-trigger threshold + Peak Hold)
function drawGForceGauge(canvasId, gMag, peakG) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  const { ctx, W, H } = prepGauge(c);
  ctx.clearRect(0, 0, W, H);

  const cx = W * 0.5, cy = H * 0.72;
  const R = Math.min(W * 0.42, H * 0.58);
  const startA = Math.PI * 0.88;
  const endA   = Math.PI * 2.12;
  const maxG   = 16.0;
  const valToAng = v => startA + (Math.max(0, Math.min(maxG, v)) / maxG) * (endA - startA);

  // Track + high-G zone
  ctx.lineWidth = 11;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#e2e8f0';
  ctx.beginPath(); ctx.arc(cx, cy, R, startA, endA); ctx.stroke();

  ctx.strokeStyle = 'rgba(220, 38, 38, 0.24)';
  ctx.beginPath(); ctx.arc(cx, cy, R, valToAng(10), endA); ctx.stroke();

  // Active sweep
  const curA = valToAng(gMag);
  ctx.strokeStyle = gMag >= 10 ? '#dc2626' : gMag >= 3.5 ? '#d97706' : '#0284c7';
  ctx.beginPath(); ctx.arc(cx, cy, R, startA, curA); ctx.stroke();

  // Throw-trigger threshold tick at 3.5g
  const trigA = valToAng(3.5);
  ctx.lineCap = 'butt';
  ctx.strokeStyle = '#d97706';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.moveTo(cx + Math.cos(trigA) * (R - 10), cy + Math.sin(trigA) * (R - 10));
  ctx.lineTo(cx + Math.cos(trigA) * (R + 7), cy + Math.sin(trigA) * (R + 7));
  ctx.stroke();

  // Scale ticks
  ctx.font = '10px Consolas, monospace';
  ctx.fillStyle = '#64748b';
  ctx.textAlign = 'center';
  for (const v of [0, 4, 8, 12, 16]) {
    const a = valToAng(v);
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * (R - 9), cy + Math.sin(a) * (R - 9));
    ctx.lineTo(cx + Math.cos(a) * (R + 2), cy + Math.sin(a) * (R + 2));
    ctx.stroke();
    ctx.fillText(`${v}g`, cx + Math.cos(a) * (R - 20), cy + Math.sin(a) * (R - 20) + 3);
  }

  // Peak hold marker
  if (peakG > 0.2) {
    const pa = valToAng(peakG);
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(pa) * (R + 8), cy + Math.sin(pa) * (R + 8), 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // Needle
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(curA) * (R - 12), cy + Math.sin(curA) * (R - 12));
  ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 17px Consolas, monospace';
  ctx.fillText(`${gMag.toFixed(2)} g`, cx, H - 18);
  ctx.fillStyle = '#64748b';
  ctx.font = '10.5px "Segoe UI", sans-serif';
  ctx.fillText(`Peak: ${peakG.toFixed(2)} g  (Trig: 3.5g)`, cx, H - 4);
}

// 3. Magnetic Compass + Earth |B| Field Health Bar
function drawMagCompassGauge(canvasId, headingDeg, bMagG) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  const { ctx, W, H } = prepGauge(c);
  ctx.clearRect(0, 0, W, H);

  const cx = W * 0.5, cy = H * 0.42;
  const R = Math.min(W * 0.34, H * 0.34);

  // Outer compass ring
  ctx.fillStyle = '#f8fafc';
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

  // Cardinal labels
  ctx.font = 'bold 10.5px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#dc2626'; ctx.fillText('N', cx, cy - R + 10);
  ctx.fillStyle = '#475569';
  ctx.fillText('S', cx, cy + R - 10);
  ctx.fillText('E', cx + R - 10, cy);
  ctx.fillText('W', cx - R + 10, cy);

  // Heading pointer arrow (0 deg = North/up, clockwise positive)
  const rad = ((headingDeg - 90) * Math.PI) / 180;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rad + Math.PI / 2);
  // Red north tip
  ctx.fillStyle = '#dc2626';
  ctx.beginPath(); ctx.moveTo(0, -(R - 18)); ctx.lineTo(-5, 0); ctx.lineTo(5, 0); ctx.closePath(); ctx.fill();
  // Slate tail
  ctx.fillStyle = '#94a3b8';
  ctx.beginPath(); ctx.moveTo(0, R - 22); ctx.lineTo(-4, 0); ctx.lineTo(4, 0); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath(); ctx.arc(0, 0, 3.5, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // |B| Field Strength bar at bottom (nominal Earth = 0.35..0.68 G)
  const barX = 18, barW = W - 36, barY = H - 24, barH = 8;
  const maxB = 1.5;
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(barX, barY, barW, barH);
  // Nominal Earth band highlight
  ctx.fillStyle = 'rgba(22, 163, 74, 0.25)';
  ctx.fillRect(barX + (0.35 / maxB) * barW, barY, ((0.68 - 0.35) / maxB) * barW, barH);

  const isHealthy = bMagG >= 0.32 && bMagG <= 0.72;
  const fillW = Math.min(1, bMagG / maxB) * barW;
  ctx.fillStyle = isHealthy ? '#16a34a' : '#d97706';
  ctx.fillRect(barX, barY, fillW, barH);

  const hdgNorm = ((headingDeg % 360) + 360) % 360;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 12px Consolas, monospace';
  ctx.fillText(`HDG ${hdgNorm.toFixed(0).padStart(3, '0')}°  |  |B|=${bMagG.toFixed(2)} G`, cx, barY - 6);
  ctx.fillStyle = isHealthy ? '#15803d' : '#b45309';
  ctx.font = '10px "Segoe UI", sans-serif';
  ctx.fillText(isHealthy ? 'Clean Earth field (0.35–0.68 G)' : 'Magnetic interference / near laptop', cx, H - 3);
}

// 4. Pitch / Roll Artificial Horizon Attitude Indicator
function drawHorizonGauge(canvasId, pitchDeg, rollDeg) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  const { ctx, W, H } = prepGauge(c);
  ctx.clearRect(0, 0, W, H);

  const cx = W * 0.5, cy = H * 0.45;
  const R = Math.min(W * 0.36, H * 0.36);

  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, Math.PI * 2);
  ctx.clip();

  // Translate by pitch and rotate by roll
  ctx.translate(cx, cy);
  ctx.rotate((-rollDeg * Math.PI) / 180);
  const pitchPx = (Math.max(-60, Math.min(60, pitchDeg)) / 60) * R;

  // Sky (top) and Green Turf (bottom)
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(-R * 2, -R * 2 + pitchPx, R * 4, R * 2);
  ctx.fillStyle = '#1b6b2b';
  ctx.fillRect(-R * 2, pitchPx, R * 4, R * 2);

  // White horizon line + pitch ladder ticks
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-R * 1.5, pitchPx); ctx.lineTo(R * 1.5, pitchPx); ctx.stroke();

  ctx.lineWidth = 1.2;
  for (const d of [-30, -15, 15, 30]) {
    const py = pitchPx - (d / 60) * R;
    const hw = Math.abs(d) === 30 ? 18 : 11;
    ctx.beginPath(); ctx.moveTo(-hw, py); ctx.lineTo(hw, py); ctx.stroke();
  }
  ctx.restore();

  // Fixed aircraft/football nose reticle in center
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(cx - 22, cy); ctx.lineTo(cx - 7, cy);
  ctx.moveTo(cx + 7, cy);  ctx.lineTo(cx + 22, cy);
  ctx.stroke();
  ctx.fillStyle = '#facc15';
  ctx.beginPath(); ctx.arc(cx, cy, 3, 0, Math.PI * 2); ctx.fill();

  // Outer bezel
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 2.2;
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();

  // Digital Pitch / Roll footer
  ctx.textAlign = 'center';
  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 12px Consolas, monospace';
  ctx.fillText(`Pitch ${pitchDeg >= 0 ? '+' : ''}${pitchDeg.toFixed(1)}°  |  Roll ${rollDeg >= 0 ? '+' : ''}${rollDeg.toFixed(1)}°`, cx, H - 12);
}
