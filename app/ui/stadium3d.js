/**
 * Bright Daylight Stadium Three.js Renderer (Fixed Orthographic Views + Realistic Football)
 * World Coordinates in Three.js (Y-up, units = feet):
 *   +X = Downfield (0 ft = launch line of scrimmage at 20-yd line)
 *   +Y = Altitude UP (ft)
 *   +Z = Lateral Right (ft, passer's right; right-handed ballistic drift goes +Z)
 */

// ============================================================================
// Procedural Textures: Mowed Green Football Turf with Yard Lines & Numbers
// ============================================================================
function createTurfTexture() {
  const c = document.createElement('canvas');
  c.width = 2400;
  c.height = 1066; // 120 yards (incl. end zones) x 53.33 yards
  const ctx = c.getContext('2d');
  const W = c.width, H = c.height;
  const pxPerYd = W / 120; // 20 px per yard

  // 1. Alternating mowed 5-yard rich NFL emerald turf stripes (deep, high-contrast!)
  for (let yd = 0; yd < 120; yd += 5) {
    const isEndzone = yd < 10 || yd >= 110;
    if (isEndzone) {
      ctx.fillStyle = yd < 10 ? '#0f3d1e' : '#123254';
    } else {
      ctx.fillStyle = ((yd / 5) % 2 === 0) ? '#1b6b2b' : '#227e35';
    }
    ctx.fillRect(yd * pxPerYd, 0, 5 * pxPerYd + 1, H);
  }

  // Fine turf grass grain
  ctx.fillStyle = 'rgba(255,255,255,0.03)';
  for (let i = 0; i < 4500; i++) {
    ctx.fillRect(Math.random() * W, Math.random() * H, 2, 1);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.05)';
  for (let i = 0; i < 4500; i++) {
    ctx.fillRect(Math.random() * W, Math.random() * H, 2, 1);
  }

  // 2. White Sidelines & Endlines
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, W - 10, H - 10);

  // 3. Yard lines every 5 yards (from goal line yd=10 to yd=110)
  for (let yd = 10; yd <= 110; yd += 5) {
    const x = yd * pxPerYd;
    ctx.strokeStyle = 'rgba(255,255,255,0.94)';
    ctx.lineWidth = (yd === 10 || yd === 110 || yd === 60) ? 7 : 4;
    ctx.beginPath();
    ctx.moveTo(x, 8);
    ctx.lineTo(x, H - 8);
    ctx.stroke();
  }

  // 4. 1-yard hash marks (sidelines + NFL inner hashes ~70.75 ft from each sideline)
  const hashTop = H * 0.44;
  const hashBot = H * 0.56;
  ctx.strokeStyle = 'rgba(255,255,255,0.88)';
  ctx.lineWidth = 2.5;
  for (let yd = 11; yd < 110; yd++) {
    if (yd % 5 === 0) continue;
    const x = yd * pxPerYd;
    // Top & bottom sideline ticks
    ctx.beginPath();
    ctx.moveTo(x, 14); ctx.lineTo(x, 28);
    ctx.moveTo(x, H - 14); ctx.lineTo(x, H - 28);
    // Inner hash marks
    ctx.moveTo(x, hashTop - 7); ctx.lineTo(x, hashTop + 7);
    ctx.moveTo(x, hashBot - 7); ctx.lineTo(x, hashBot + 7);
    ctx.stroke();
  }

  // 5. Bold Painted Field Numbers (10, 20, 30, 40, 50, 40, 30, 20, 10)
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.font = 'bold 54px "Segoe UI", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let fieldYd = 10; fieldYd <= 90; fieldYd += 10) {
    const displayNum = fieldYd <= 50 ? fieldYd : (100 - fieldYd);
    const x = (10 + fieldYd) * pxPerYd;

    // Bottom numbers (upright)
    ctx.fillText(String(displayNum), x, H * 0.80);

    // Top numbers (rotated 180° like a real stadium)
    ctx.save();
    ctx.translate(x, H * 0.20);
    ctx.rotate(Math.PI);
    ctx.fillText(String(displayNum), 0, 0);
    ctx.restore();
  }

  // End zone lettering
  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.font = 'bold 76px "Segoe UI", Arial, sans-serif';
  ctx.save();
  ctx.translate(5 * pxPerYd, H * 0.5);
  ctx.rotate(-Math.PI / 2);
  ctx.fillText('SPIRALLAB', 0, 0);
  ctx.restore();

  ctx.save();
  ctx.translate(115 * pxPerYd, H * 0.5);
  ctx.rotate(Math.PI / 2);
  ctx.fillText('END ZONE', 0, 0);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding; // Prevents double-gamma washout!
  tex.anisotropy = 8;
  return tex;
}

// ============================================================================
// Procedural Pebbled Leather Football Mesh (Prolate Pointed + White Stripes + Laces)
// ============================================================================
function createLeatherTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');

  // Rich, deep pro Wilson leather base (deep saddle brown)
  ctx.fillStyle = '#5c240c';
  ctx.fillRect(0, 0, 512, 512);

  // Subtle pebble grain
  for (let y = 0; y < 512; y += 4) {
    for (let x = 0; x < 512; x += 4) {
      const n = (Math.sin(x * 0.9) * Math.cos(y * 1.1) + Math.random() * 0.6);
      ctx.fillStyle = n > 0.3 ? 'rgba(210,130,80,0.12)' : 'rgba(25,8,2,0.18)';
      ctx.fillRect(x, y, 2, 2);
    }
  }

  // 4 leather panel seams along longitude
  ctx.strokeStyle = 'rgba(22, 8, 2, 0.85)';
  ctx.lineWidth = 4;
  for (let i = 0; i < 4; i++) {
    const x = i * 128 + 64;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 512); ctx.stroke();
  }

  // Crisp bright white tip stripes near nose and tail
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 68, 512, 26);
  ctx.fillRect(0, 418, 512, 26);

  const tex = new THREE.CanvasTexture(c);
  tex.encoding = THREE.sRGBEncoding; // Prevents double-gamma washout!
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function createFootballMesh(scaleFt = 1.0) {
  // Real NFL ball: length = 0.925 ft (11.1 in), max diameter = 0.566 ft (6.8 in)
  // Built with nose pointing along +X (matching Rae xB), laces on +Y (which is -zB in NED!)
  const group = new THREE.Group();
  const halfLen = 0.4625 * scaleFt;
  const maxRad  = 0.283  * scaleFt;

  // LatheGeometry revolves around Y axis -> rotateZ(-PI/2) puts nose along +X!
  const pts = [];
  const segs = 28;
  for (let i = 0; i <= segs; i++) {
    const u = -Math.PI / 2 + (i / segs) * Math.PI;
    const y = halfLen * Math.sin(u);
    const r = maxRad * Math.pow(Math.max(0.0, Math.cos(u)), 1.15);
    pts.push(new THREE.Vector2(Math.max(0.001, r), y));
  }
  const geom = new THREE.LatheGeometry(pts, 32);
  geom.rotateZ(-Math.PI / 2); // Now +X = nose, -X = tail!

  const leatherMat = new THREE.MeshStandardMaterial({
    map: createLeatherTexture(),
    roughness: 0.48,
    metalness: 0.05,
  });
  const body = new THREE.Mesh(geom, leatherMat);
  body.castShadow = true;
  group.add(body);

  // Raised 3D White Laces on top (+Y = -zB side) so spin is unmistakable!
  const laceMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35 });
  const spine = new THREE.Mesh(
    new THREE.BoxGeometry(0.36 * scaleFt, 0.022 * scaleFt, 0.026 * scaleFt),
    laceMat
  );
  spine.position.set(0, maxRad * 0.99, 0);
  group.add(spine);

  for (let i = -3.5; i <= 3.5; i += 1.0) {
    const xPos = i * 0.044 * scaleFt;
    const u = Math.asin(Math.max(-0.95, Math.min(0.95, xPos / halfLen)));
    const rAtX = maxRad * Math.pow(Math.max(0.0, Math.cos(u)), 1.15);
    const stitch = new THREE.Mesh(
      new THREE.BoxGeometry(0.017 * scaleFt, 0.024 * scaleFt, 0.11 * scaleFt),
      laceMat
    );
    stitch.position.set(xPos, rAtX * 0.995, 0);
    group.add(stitch);
  }

  return group;
}

/**
 * Convert Rae (2003) body->NED quaternion [qx, qy, qz, qw] into Three.js Y-up Quaternion.
 * Mapping NED -> Three.js:
 *   x_3 = +x_NED (downfield)
 *   y_3 = -z_NED (altitude UP)
 *   z_3 = +y_NED (right)
 * Note: R_3 = P * R_NED * P^T where P maps (x, y, z) -> (x, -z, y) (det(P) = +1 proper rotation!).
 */
function raeQuatToThreeQuat(qx, qy, qz, qw) {
  const m = new THREE.Matrix4();
  // Build R_NED from Rae [qx, qy, qz, qw]
  const r00 = 1 - 2*(qy*qy + qz*qz), r01 = 2*(qx*qy - qz*qw),     r02 = 2*(qx*qz + qy*qw);
  const r10 = 2*(qx*qy + qz*qw),     r11 = 1 - 2*(qx*qx + qz*qz), r12 = 2*(qy*qz - qx*qw);
  const r20 = 2*(qx*qz - qy*qw),     r21 = 2*(qy*qz + qx*qw),     r22 = 1 - 2*(qx*qx + qy*qy);

  // Similarity transform P * R_NED * P^T for P = [[1,0,0],[0,0,-1],[0,1,0]]:
  // Row 0 (x): [ r00, -r02,  r01 ]
  // Row 1 (y): [-r20,  r22, -r21 ]
  // Row 2 (z): [ r10, -r12,  r11 ]
  m.set(
     r00, -r02,  r01, 0,
    -r20,  r22, -r21, 0,
     r10, -r12,  r11, 0,
       0,    0,    0, 1
  );
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

// ============================================================================
// 1. Bright Daylight Fixed-Orthographic Stadium Trajectory Renderer
// ============================================================================
class StadiumViewport {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x6fb7ec); // Rich crisp daylight stadium sky blue

    const w = this.container.clientWidth || 720;
    const h = this.container.clientHeight || 390;
    this.camera = new THREE.OrthographicCamera(-100, 100, 50, -50, -500, 1500);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.container.appendChild(this.renderer.domElement);

    // Balanced Daylight Lighting (rich contrast, no blown-out highlights!)
    const hemi = new THREE.HemisphereLight(0xdbeeff, 0x1a4d26, 0.62);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff7e6, 0.95);
    sun.position.set(120, 260, 140);
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0x93c5fd, 0.28);
    fill.position.set(-100, 90, -120);
    this.scene.add(fill);

    // Build 120-yard (360 ft) x 53.33-yard (160 ft) Football Field
    // Launch x=0 sits at the own 20-yard line (so 0..240 ft covers 20->opp 20->end zone cleanly)
    const fieldGeo = new THREE.PlaneGeometry(360, 160);
    fieldGeo.rotateX(-Math.PI / 2);
    const fieldMat = new THREE.MeshStandardMaterial({
      map: createTurfTexture(),
      roughness: 0.88,
      metalness: 0.0,
    });
    const fieldMesh = new THREE.Mesh(fieldGeo, fieldMat);
    // Plane center at x = +90 ft puts own goal line at x=-60 ft, own 20-yd line at x=0 ft!
    fieldMesh.position.set(90, 0, 0);
    this.scene.add(fieldMesh);

    // Yellow Goalposts at both endlines (x = -90 ft and x = +270 ft)
    this._addGoalpost(-90);
    this._addGoalpost(270);

    // Trajectory dynamic group
    this.trajGroup = new THREE.Group();
    this.scene.add(this.trajGroup);

    // Flying Football (scaled 4.5x in stadium view so laces & orientation read clearly!)
    this.ballMesh = createFootballMesh(4.5);
    this.scene.add(this.ballMesh);

    // Soft dark oval ground shadow under the ball
    const shadGeo = new THREE.CircleGeometry(2.2, 24);
    shadGeo.rotateX(-Math.PI / 2);
    this.shadowMesh = new THREE.Mesh(
      shadGeo,
      new THREE.MeshBasicMaterial({ color: 0x0b2e13, transparent: true, opacity: 0.45 })
    );
    this.shadowMesh.position.y = 0.08;
    this.scene.add(this.shadowMesh);

    // Vertical drop-line from ball to shadow
    this.dropLineGeom = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 10, 0)
    ]);
    this.dropLine = new THREE.Line(
      this.dropLineGeom,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 })
    );
    this.scene.add(this.dropLine);

    this.viewMode = 'iso'; // 'iso' | 'side' | 'top' | 'qb'
    this.zoomFactor = 1.0;
    this.throwBounds = { maxX: 190, maxY: 45, maxZ: 20 };

    window.addEventListener('resize', () => this.resize());
  }

  _addGoalpost(xPos) {
    const mat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.3, metalness: 0.25 });
    const g = new THREE.Group();
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 10, 10), mat);
    stem.position.set(0, 5, 0);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 18.5, 10), mat);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(0, 10, 0);
    const upL = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 25, 10), mat);
    upL.position.set(0, 22.5, -9.25);
    const upR = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 25, 10), mat);
    upR.position.set(0, 22.5, 9.25);
    g.add(stem, bar, upL, upR);
    g.position.set(xPos, 0, 0);
    this.scene.add(g);
  }

  setThrow(throwData, compareData = null) {
    while (this.trajGroup.children.length) this.trajGroup.remove(this.trajGroup.children[0]);
    if (!throwData || !throwData.frames.length) return;

    const frames = throwData.frames;
    let maxX = 45, maxY = 18, maxZ = 15;
    const pts3d = [];
    const ptsGround = [];
    for (const f of frames) {
      pts3d.push(new THREE.Vector3(f.x_ft, Math.max(0.2, f.z_alt_ft), f.y_drift_ft));
      ptsGround.push(new THREE.Vector3(f.x_ft, 0.14, f.y_drift_ft));
      if (f.x_ft > maxX) maxX = f.x_ft;
      if (f.z_alt_ft > maxY) maxY = f.z_alt_ft;
      if (Math.abs(f.y_drift_ft) > maxZ) maxZ = Math.abs(f.y_drift_ft);
    }
    this.throwBounds = { maxX, maxY, maxZ };

    // 1. Primary 3D Flight Arc (deep high-contrast cobalt blue tube)
    const curve = new THREE.CatmullRomCurve3(pts3d);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, Math.min(200, pts3d.length), 0.65, 8, false),
      new THREE.MeshStandardMaterial({ color: 0x0353a4, roughness: 0.25 })
    );
    this.trajGroup.add(tube);

    // 2. Ground Drift Shadow Track (vivid gold-orange ribbon on deep green turf!)
    const gCurve = new THREE.CatmullRomCurve3(ptsGround);
    const gTube = new THREE.Mesh(
      new THREE.TubeGeometry(gCurve, Math.min(160, ptsGround.length), 0.42, 6, false),
      new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
    );
    this.trajGroup.add(gTube);

    // 3. Zero-Drift Straight Reference Line on Turf (dashed crisp white)
    const refGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0.16, 0),
      new THREE.Vector3(maxX + 6, 0.16, 0)
    ]);
    const refLine = new THREE.Line(
      refGeo,
      new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 3, gapSize: 2 })
    );
    refLine.computeLineDistances();
    this.trajGroup.add(refLine);

    // 4. Optional Compare Overlay Throw B (magenta)
    if (compareData && compareData.frames && compareData.frames.length > 2) {
      const cPts = compareData.frames.map(f => new THREE.Vector3(f.x_ft, Math.max(0.2, f.z_alt_ft), f.y_drift_ft));
      const cCurve = new THREE.CatmullRomCurve3(cPts);
      const cTube = new THREE.Mesh(
        new THREE.TubeGeometry(cCurve, 140, 0.42, 6, false),
        new THREE.MeshStandardMaterial({ color: 0xd946ef, roughness: 0.35 })
      );
      this.trajGroup.add(cTube);
    }

    this.updateCamera();
    this.setFrame(frames[0]);
  }

  setViewMode(mode) {
    this.viewMode = mode;
    this.zoomFactor = 1.0;
    this.updateCamera();
    this.render();
  }

  adjustZoom(mult) {
    this.zoomFactor = Math.max(0.4, Math.min(2.5, this.zoomFactor * mult));
    this.updateCamera();
    this.render();
  }

  updateCamera() {
    const w = this.container.clientWidth || 720;
    const h = this.container.clientHeight || 390;
    const aspect = w / Math.max(1, h);
    const { maxX, maxY, maxZ } = this.throwBounds;

    const midX = maxX * 0.5;
    let halfH = 60;

    if (this.viewMode === 'side') {
      // Pure Fixed Orthographic Sideline (X-Z elevation: downfield right, altitude up)
      halfH = Math.max(maxY * 0.85 + 14, (maxX * 0.62) / aspect) * this.zoomFactor;
      this.camera.position.set(midX, maxY * 0.45, 220);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(midX, maxY * 0.45, 0);
    } else if (this.viewMode === 'top') {
      // Pure Fixed Orthographic Top-Down Plan (X-Y drift: downfield right, right-drift down)
      halfH = Math.max(maxZ * 1.9 + 26, (maxX * 0.62) / aspect) * this.zoomFactor;
      this.camera.position.set(midX, 300, 0);
      this.camera.up.set(0, 0, -1); // -Z (left sideline) up, +Z (right drift) down!
      this.camera.lookAt(midX, 0, 0);
    } else if (this.viewMode === 'qb') {
      // Pure Fixed Orthographic Behind-QB (Y-Z end-zone: right drift goes right!)
      halfH = Math.max(maxY * 0.72 + 12, maxZ * 1.6 + 18) * this.zoomFactor;
      this.camera.position.set(-140, maxY * 0.45, 0);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(midX, maxY * 0.45, 0);
    } else {
      // Fixed Isometric Orthogonal 3/4 Stadium View (zero perspective distortion, no orbit drift!)
      halfH = Math.max(maxY * 0.9 + 24, (maxX * 0.58) / aspect) * this.zoomFactor;
      this.camera.position.set(midX - 160, 135, 195);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(midX, maxY * 0.25, 0);
    }

    this.camera.left   = -halfH * aspect;
    this.camera.right  =  halfH * aspect;
    this.camera.top    =  halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
  }

  setFrame(f) {
    if (!f) return;
    const x = f.x_ft, y = Math.max(0.3, f.z_alt_ft), z = f.y_drift_ft;
    this.ballMesh.position.set(x, y, z);
    this.ballMesh.quaternion.copy(raeQuatToThreeQuat(f.qx, f.qy, f.qz, f.qw));

    this.shadowMesh.position.set(x, 0.12, z);
    const sScale = Math.max(0.55, 1.1 - y * 0.009);
    this.shadowMesh.scale.set(sScale, sScale, 1);

    const posArr = this.dropLineGeom.attributes.position.array;
    posArr[0] = x; posArr[1] = 0.15; posArr[2] = z;
    posArr[3] = x; posArr[4] = y;    posArr[5] = z;
    this.dropLineGeom.attributes.position.needsUpdate = true;
    this.render();
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w < 10 || h < 10) return;
    this.renderer.setSize(w, h);
    this.updateCamera();
    this.render();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}

// ============================================================================
// 2. Close-Up Daylight 3D Spin & Wobble Inspector (Fixed Orthographic)
// ============================================================================
class BallInspectorViewport {
  constructor(containerId, showVectors = true) {
    this.container = document.getElementById(containerId);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xe6eff6);

    const w = this.container.clientWidth || 320;
    const h = this.container.clientHeight || 245;
    const aspect = w / Math.max(1, h);
    const halfH = 0.92;
    this.camera = new THREE.OrthographicCamera(-halfH * aspect, halfH * aspect, halfH, -halfH, -20, 50);
    // Clean fixed 3/4 studio angle
    this.camera.position.set(0.65, 0.55, 2.2);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputEncoding = THREE.sRGBEncoding;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.container.appendChild(this.renderer.domElement);

    this.scene.add(new THREE.HemisphereLight(0xf0f8ff, 0x2d6a3e, 0.60));
    const key = new THREE.DirectionalLight(0xfff8eb, 0.95);
    key.position.set(4, 6, 5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0x93c5fd, 0.35);
    rim.position.set(-4, -2, -4);
    this.scene.add(rim);

    // Subtle reference floor ring
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.58, 0.60, 48),
      new THREE.MeshBasicMaterial({ color: 0xcbd5e1, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.52;
    this.scene.add(ring);

    this.ball = createFootballMesh(1.35);
    this.scene.add(this.ball);

    this.showVectors = showVectors;
    if (showVectors) {
      // Nose Axis Arrow (+xB, blue)
      this.noseArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 0.92, 0x0284c7, 0.14, 0.08);
      this.scene.add(this.noseArrow);
      // Velocity Vector Arrow (emerald green)
      this.velArrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 0), 0.88, 0x16a34a, 0.13, 0.07);
      this.scene.add(this.velArrow);
      // Wobble Precession Trail (amber)
      this.trailGeom = new THREE.BufferGeometry();
      this.trailLine = new THREE.Line(this.trailGeom, new THREE.LineBasicMaterial({ color: 0xd97706, linewidth: 2 }));
      this.scene.add(this.trailLine);
    }

    window.addEventListener('resize', () => this.resize());
    this.render();
  }

  setQuaternion(qx, qy, qz, qw) {
    const q = raeQuatToThreeQuat(qx, qy, qz, qw);
    this.ball.quaternion.copy(q);
    if (this.showVectors) {
      const nose = new THREE.Vector3(1, 0, 0).applyQuaternion(q).normalize();
      this.noseArrow.setDirection(nose);
    }
    this.render();
  }

  setFlightFrame(frames, idx) {
    if (!frames || !frames.length) return;
    const f = frames[idx];
    const q = raeQuatToThreeQuat(f.qx, f.qy, f.qz, f.qw);
    this.ball.quaternion.copy(q);

    if (this.showVectors) {
      const nose = new THREE.Vector3(1, 0, 0).applyQuaternion(q).normalize();
      this.noseArrow.setDirection(nose);

      const vel = new THREE.Vector3(f.vx_fps, f.vz_fps, f.vy_fps);
      if (vel.length() > 0.1) this.velArrow.setDirection(vel.normalize());

      // Nose-tip wobble trail over last 0.6s
      const pts = [];
      const start = Math.max(0, idx - 75);
      for (let i = start; i <= idx; i++) {
        const fi = frames[i];
        const qi = raeQuatToThreeQuat(fi.qx, fi.qy, fi.qz, fi.qw);
        pts.push(new THREE.Vector3(0.86, 0, 0).applyQuaternion(qi));
      }
      this.trailGeom.setFromPoints(pts);
    }
    this.render();
  }

  resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (w < 10 || h < 10) return;
    const aspect = w / h;
    const halfH = 0.92;
    this.camera.left   = -halfH * aspect;
    this.camera.right  =  halfH * aspect;
    this.camera.top    =  halfH;
    this.camera.bottom = -halfH;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.render();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
