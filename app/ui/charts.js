/**
 * Crisp Daylight 2D Engineering Charts:
 *  - Rae (2003) Fig. 5 Aeroballistic Wind-Angle Phase Plot (alpha-tilde vs beta-tilde)
 *  - Raw / Calibrated 416 Hz 9-DOF Time-Series Charts (Accel, Gyro, Mag) with Flight Phase Shading
 */

function prep2d(canvas) {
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

function drawWindPhasePlot(canvasId, frames, curIdx) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !frames || !frames.length) return;
  const { ctx, W, H } = prep2d(canvas);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  let maxAng = 16;
  for (const f of frames) {
    maxAng = Math.max(maxAng, Math.abs(f.alpha_tilde_deg || 0), Math.abs(f.beta_tilde_deg || 0));
  }
  maxAng = Math.ceil(maxAng / 5) * 5 + 3;

  const cx = W * 0.52, cy = H * 0.50;
  const scale = Math.min(W * 0.41, H * 0.41) / maxAng;

  // Polar wobble rings
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  for (let d = 5; d <= maxAng; d += 5) {
    ctx.beginPath();
    ctx.arc(cx, cy, d * scale, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Axes
  ctx.strokeStyle = '#94a3b8';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(10, cy); ctx.lineTo(W - 10, cy);
  ctx.moveTo(cx, 10); ctx.lineTo(cx, H - 10);
  ctx.stroke();

  ctx.font = '11px Consolas, monospace';
  ctx.fillStyle = '#475569';
  ctx.fillText('α̃ (nose up)', cx + 5, 16);
  ctx.fillText('β̃ (deg)', W - 52, cy - 6);
  ctx.fillText(`-${maxAng}°`, 10, cy + 14);
  ctx.fillText(`+${maxAng}°`, W - 36, cy + 14);

  // Full trace (soft slate)
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  frames.forEach((f, i) => {
    const x = cx + f.beta_tilde_deg * scale;
    const y = cy - f.alpha_tilde_deg * scale;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Active trace up to playhead
  ctx.strokeStyle = '#0284c7';
  ctx.lineWidth = 2.1;
  ctx.beginPath();
  for (let i = 0; i <= Math.min(curIdx, frames.length - 1); i++) {
    const f = frames[i];
    const x = cx + f.beta_tilde_deg * scale;
    const y = cy - f.alpha_tilde_deg * scale;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.stroke();

  // Current playhead marker
  const cf = frames[Math.min(curIdx, frames.length - 1)];
  ctx.fillStyle = '#d97706';
  ctx.beginPath();
  ctx.arc(cx + cf.beta_tilde_deg * scale, cy - cf.alpha_tilde_deg * scale, 4.5, 0, Math.PI * 2);
  ctx.fill();
}

function drawMultiSeriesChart(canvasId, tArr, seriesList, opts = {}) {
  const canvas = document.getElementById(canvasId);
  if (!canvas || !tArr || tArr.length < 2) return;
  const { ctx, W, H } = prep2d(canvas);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  const padL = 46, padR = 12, padT = 22, padB = 22;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  const tMin = tArr[0], tMax = Math.max(tArr[tArr.length - 1], tMin + 0.05);

  let yMin = Infinity, yMax = -Infinity;
  for (const s of seriesList) {
    for (const v of s.data) {
      if (v < yMin) yMin = v;
      if (v > yMax) yMax = v;
    }
  }
  if (opts.yMin !== undefined) yMin = opts.yMin;
  if (opts.yMax !== undefined) yMax = opts.yMax;
  const span = Math.max(yMax - yMin, 0.2);
  yMin -= span * 0.08;
  yMax += span * 0.08;

  const toX = t => padL + ((t - tMin) / (tMax - tMin)) * pw;
  const toY = v => padT + (1 - (v - yMin) / (yMax - yMin)) * ph;

  // Shaded FLIGHT window if provided
  if (opts.tRel !== undefined && opts.tCatch !== undefined && opts.tCatch > opts.tRel) {
    const x1 = toX(opts.tRel), x2 = toX(opts.tCatch);
    ctx.fillStyle = 'rgba(22, 163, 74, 0.08)';
    ctx.fillRect(x1, padT, x2 - x1, ph);
    ctx.fillStyle = '#15803d';
    ctx.font = '10.5px "Segoe UI", sans-serif';
    ctx.fillText('FLIGHT', x1 + 4, padT + 12);
  }

  // Horizontal grid + Y labels
  ctx.strokeStyle = '#e2e8f0';
  ctx.lineWidth = 1;
  ctx.font = '10.5px Consolas, monospace';
  ctx.fillStyle = '#64748b';
  for (let i = 0; i <= 4; i++) {
    const val = yMin + (i / 4) * (yMax - yMin);
    const y = toY(val);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
    ctx.fillText(val.toFixed(Math.abs(val) >= 100 ? 0 : 1), 4, y + 3.5);
  }

  // Plot each series
  for (const s of seriesList) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width || 1.6;
    ctx.beginPath();
    for (let i = 0; i < tArr.length; i++) {
      const x = toX(tArr[i]), y = toY(s.data[i]);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Playhead vertical line
  if (opts.cursorT !== undefined) {
    const cx = toX(opts.cursorT);
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, H - padB); ctx.stroke();
  }

  // Legend
  let lx = padL + 4;
  ctx.font = '11px "Segoe UI", sans-serif';
  for (const s of seriesList) {
    ctx.fillStyle = s.color;
    ctx.fillRect(lx, 6, 9, 9);
    ctx.fillStyle = '#0f172a';
    ctx.fillText(s.label, lx + 13, 14);
    lx += ctx.measureText(s.label).width + 26;
  }

  // X-axis endpoints
  ctx.fillStyle = '#64748b';
  ctx.font = '10.5px Consolas, monospace';
  ctx.fillText(`${tMin.toFixed(2)}s`, padL, H - 6);
  ctx.fillText(`${tMax.toFixed(2)}s`, W - padR - 36, H - 6);
}
