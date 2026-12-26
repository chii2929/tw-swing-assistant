// 3D Milky Way of Industry Galaxies — dense, explorable multi-galaxy supply-chain universe.
// Inspired by Google "100,000 Stars" and NASA Eyes: each industry cluster is its own
// tilted mini spiral/elliptical galaxy embedded in a cohesive 3D Milky Way cosmos.
import * as THREE from "three";
import { OrbitControls } from "./orbit.js";

// Taiwan market convention: up = red, down = green
const UP = new THREE.Color("#e86464");
const DOWN = new THREE.Color("#34c794");
const FLAT = new THREE.Color("#a8b8cc");
const DIM_STAR = new THREE.Color("#1b2538");
const WHITE = new THREE.Color("#ffffff");
const CYAN_UP = new THREE.Color("#38bdf8");
const AMBER_DOWN = new THREE.Color("#f59e0b");
const GOLD_WATCH = new THREE.Color("#fde68a");
const SAPPHIRE_HELD = new THREE.Color("#93c5fd");

// Subtle low-saturation spectral palette for mini-galaxies (ice blue, soft teal,
// silver-violet, warm ivory, muted coral, pale sapphire, mist lavender, cool pearl).
const SPECTRAL_PALETTE = [
  "#93c5fd", // ice blue
  "#7dd3c8", // soft teal
  "#b8b5e8", // silver-violet
  "#e4d7be", // warm ivory
  "#d9a094", // muted coral
  "#8ab4e8", // pale sapphire
  "#a9c8b4", // sage mist
  "#c4b5e6", // mist lavender
  "#cbd5e1", // cool pearl
  "#94c9d8", // glacier cyan
];

// Grand Milky Way spiral arm skeleton; unknown/dynamic clusters are slotted automatically.
const ARMS = [
  ["晶圓代工", "IC設計", "封測", "半導體設備", "記憶體"],
  ["AI伺服器", "散熱機殼", "PCB載板", "網通光通訊", "資安軟體"],
  ["蘋果光學", "面板", "電源重電", "機器人軍工"],
  ["原料藥", "新藥研發", "生技代工", "製藥", "醫藥通路", "生技醫療"],
  ["航運", "金融", "傳產內需"],
];

// Explicit cluster-name filter sets
const FILTER_CLUSTERS = {
  pharma: ["原料藥", "新藥研發", "生技代工", "製藥", "醫藥通路", "生技醫療"],
};

// Dynamic cluster filter matchers (supports both built-in and runtime dashboard.graph clusters)
const FILTER_RE = {
  semi: /晶圓|IC|封測|半導體|記憶/i,
  ai: /AI|伺服器|散熱|機殼|PCB|載板|網通|光通訊/i,
  cyber: /資安/i,
  pharma: /原料藥|新藥|生技|製藥|醫藥|醫療/i,
  elec: /晶圓|IC|封測|半導體|記憶|AI|伺服器|散熱|機殼|PCB|載板|網通|光通訊|蘋果|光學|面板|資安|軟體|電子/i,
  trad: /電源|重電|機器人|軍工|航運|金融|傳產|內需|生技|醫療|原料藥|新藥|製藥|醫藥|鋼鐵|塑化|食品|紡織/i,
};

// Deterministic PRNG (Mulberry32) for consistent, balanced cosmic geometry
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Crisp pinpoint star sprite with exponential-like luminous falloff
function makeStarCoreTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0.0, "rgba(255,255,255,1)");
  g.addColorStop(0.12, "rgba(248,252,255,0.92)");
  g.addColorStop(0.28, "rgba(205,228,255,0.42)");
  g.addColorStop(0.56, "rgba(147,197,253,0.10)");
  g.addColorStop(1.0, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

// Astronomical diffraction star flare (pinpoint core + delicate 4-point cross spikes)
function makeStarFlareTexture() {
  const S = 256;
  const mid = S / 2;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d");

  // Soft radial starlight aura
  const aura = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  aura.addColorStop(0.0, "rgba(255,255,255,1)");
  aura.addColorStop(0.08, "rgba(245,250,255,0.88)");
  aura.addColorStop(0.22, "rgba(195,222,255,0.34)");
  aura.addColorStop(0.48, "rgba(147,197,253,0.08)");
  aura.addColorStop(1.0, "rgba(0,0,0,0)");
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, S, S);

  // Primary 4-point optical diffraction spikes (horizontal & vertical)
  const drawSpike = (angle, len, width, alpha) => {
    ctx.save();
    ctx.translate(mid, mid);
    ctx.rotate(angle);
    const lg = ctx.createLinearGradient(-len, 0, len, 0);
    lg.addColorStop(0.0, "rgba(255,255,255,0)");
    lg.addColorStop(0.32, `rgba(220,236,255,${alpha * 0.22})`);
    lg.addColorStop(0.47, `rgba(255,255,255,${alpha * 0.85})`);
    lg.addColorStop(0.5, `rgba(255,255,255,${alpha})`);
    lg.addColorStop(0.53, `rgba(255,255,255,${alpha * 0.85})`);
    lg.addColorStop(0.68, `rgba(220,236,255,${alpha * 0.22})`);
    lg.addColorStop(1.0, "rgba(255,255,255,0)");
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.ellipse(0, 0, len, width, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawSpike(0, mid * 0.94, 1.8, 0.92);
  drawSpike(Math.PI / 2, mid * 0.94, 1.8, 0.92);
  // Faint diagonal secondary diffraction glints
  drawSpike(Math.PI / 4, mid * 0.42, 1.1, 0.32);
  drawSpike(-Math.PI / 4, mid * 0.42, 1.1, 0.32);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

// Volumetric soft radial nebula cloud texture for mini-galaxy cores & galactic bulge
function makeNebulaTexture() {
  const S = 256;
  const mid = S / 2;
  const c = document.createElement("canvas");
  c.width = c.height = S;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(mid, mid, 0, mid, mid, mid);
  g.addColorStop(0.0, "rgba(255,255,255,0.68)");
  g.addColorStop(0.18, "rgba(236,244,255,0.42)");
  g.addColorStop(0.42, "rgba(190,215,255,0.18)");
  g.addColorStop(0.72, "rgba(140,175,235,0.05)");
  g.addColorStop(1.0, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

// Blend raw cluster color toward refined low-saturation astronomical tint
function spectralTint(rawColor, idx) {
  const fallback = new THREE.Color(SPECTRAL_PALETTE[idx % SPECTRAL_PALETTE.length]);
  if (!rawColor) return fallback;
  const c = new THREE.Color(rawColor);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  // Keep hue recognizable, tame oversaturation, elevate luminance for deep-space legibility
  const s = THREE.MathUtils.clamp(hsl.s * 0.62, 0.16, 0.46);
  const l = THREE.MathUtils.clamp(hsl.l * 0.55 + 0.34, 0.62, 0.82);
  return new THREE.Color().setHSL(hsl.h, s, l);
}

// Arrange stocks inside a mini-galaxy's local tilted spiral disk
function packGalaxyStars(items, isCore, seed) {
  const rand = rng(seed);
  const sorted = [...items].sort((a, b) => (b.priority || 0) - (a.priority || 0) || b.r - a.r);
  const n = sorted.length;
  const golden = Math.PI * (3 - Math.sqrt(5));
  let maxDist = isCore ? 12 : 9;

  for (let i = 0; i < n; i++) {
    const it = sorted[i];
    if (i === 0 && n > 2) {
      it.lx = (rand() - 0.5) * 1.4;
      it.ly = (rand() - 0.5) * 0.8;
      it.lz = (rand() - 0.5) * 1.4;
      continue;
    }
    const frac = (i + 0.6) / Math.max(n, 2);
    const arm = i % 2;
    const baseRad = isCore
      ? 5.2 + Math.sqrt(i) * 4.4
      : 3.6 + Math.sqrt(i) * 3.15;
    // Spiral arm angle with golden-angle jitter so stars never stack linearly
    const spiralTheta = arm * Math.PI + frac * 2.45 + golden * i * 0.28 + (rand() - 0.5) * 0.48;
    const diskThickness = (isCore ? 3.8 : 2.5) * (1 - frac * 0.35);
    it.lx = Math.cos(spiralTheta) * baseRad;
    it.ly = (rand() - 0.5) * 2 * diskThickness;
    it.lz = Math.sin(spiralTheta) * baseRad;
    maxDist = Math.max(maxDist, Math.hypot(it.lx, it.ly, it.lz) + 2.5);
  }
  return Math.max(isCore ? 15 : 10.5, maxDist * 1.18);
}

export function mount(el, { groups = [], edges = [], quotes: q0 = {}, watchlist = [], held = [], onSelect = () => {} } = {}) {
  const watchSet = new Set(watchlist || []);
  const heldSet = new Set(held || []);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const labels = document.createElement("div");
  labels.className = "labels";
  el.append(renderer.domElement, labels);

  let W = el.clientWidth || 1;
  let H = el.clientHeight || 1;
  const tall = W < H * 0.9;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, W / H, 0.5, 3200);

  const starCoreTex = makeStarCoreTexture();
  const starFlareTex = makeStarFlareTexture();
  const nebulaTex = makeNebulaTexture();
  const disposableGeos = [];
  const disposableMats = [];
  const trackGeo = (g) => { disposableGeos.push(g); return g; };
  const trackMat = (m) => { disposableMats.push(m); return m; };

  // 1. Deep Background Cosmos (~2,200 spectral stars spanning the celestial sphere)
  {
    const rand = rng(0x57a4f1e1);
    const count = 2200;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const spectral = [
      new THREE.Color("#dbeafe"), // O/B ice-blue
      new THREE.Color("#f8fafc"), // A pure white
      new THREE.Color("#e2e8f0"), // silver-white
      new THREE.Color("#fef3c7"), // F/G warm ivory
      new THREE.Color("#bfdbfe"), // pale blue
      new THREE.Color("#e9d5ff"), // faint violet star
    ];
    for (let i = 0; i < count; i++) {
      const r = 380 + rand() * 880;
      const u = rand();
      const v = rand();
      const th = 2 * Math.PI * u;
      // Slightly denser near the galactic equator for Milky Way realism
      const lat = (rand() < 0.35) ? (rand() - 0.5) * 0.52 : Math.acos(2 * v - 1) - Math.PI / 2;
      const cosLat = Math.cos(lat);
      pos[i * 3] = r * cosLat * Math.cos(th);
      pos[i * 3 + 1] = r * Math.sin(lat);
      pos[i * 3 + 2] = r * cosLat * Math.sin(th);
      const base = spectral[Math.floor(rand() * spectral.length)];
      const lum = 0.38 + Math.pow(rand(), 1.6) * 0.62;
      col[i * 3] = base.r * lum;
      col[i * 3 + 1] = base.g * lum;
      col[i * 3 + 2] = base.b * lum;
    }
    const geo = trackGeo(new THREE.BufferGeometry());
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    const mat = trackMat(new THREE.PointsMaterial({
      size: 2.3,
      map: starCoreTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    scene.add(new THREE.Points(geo, mat));
  }

  // Root container for the rotating Milky Way
  const galaxyGroup = new THREE.Group();
  scene.add(galaxyGroup);

  // 2. Macro Milky Way Galactic Dust Band + Subtle Core Haze
  {
    const rand = rng(0x9a1a4701);
    const dustCount = 1500;
    const dPos = new Float32Array(dustCount * 3);
    const dCol = new Float32Array(dustCount * 3);
    const cCore = new THREE.Color("#dbeafe");
    const cMid = new THREE.Color("#8fa9d1");
    const cOuter = new THREE.Color("#4b5c7d");
    const cWarm = new THREE.Color("#d8ccb8");
    const tmp = new THREE.Color();

    const armCount = ARMS.length;
    for (let i = 0; i < dustCount; i++) {
      const arm = i % armCount;
      const t = Math.pow(rand(), 0.78);
      const r = 8 + t * 228;
      const spread = 0.28 + t * 0.58;
      const angle = (arm * Math.PI * 2) / armCount + 0.2 + t * 2.15 + (rand() - 0.5) * spread * 2;
      const waveY = Math.sin(angle * 2 + arm) * 14 * t;
      const thick = (1 - t * 0.55) * 16 + 3.5;
      dPos[i * 3] = Math.cos(angle) * r;
      dPos[i * 3 + 1] = waveY + (rand() - 0.5) * thick;
      dPos[i * 3 + 2] = Math.sin(angle) * r;

      if (t < 0.22) tmp.copy(cCore).lerp(cWarm, rand() * 0.4);
      else tmp.copy(cMid).lerp(cOuter, (t - 0.22) / 0.78);
      const lum = 0.35 + rand() * 0.65;
      dCol[i * 3] = tmp.r * lum;
      dCol[i * 3 + 1] = tmp.g * lum;
      dCol[i * 3 + 2] = tmp.b * lum;
    }
    const geo = trackGeo(new THREE.BufferGeometry());
    geo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(dCol, 3));
    const mat = trackMat(new THREE.PointsMaterial({
      size: 2.0,
      map: starCoreTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.28,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    galaxyGroup.add(new THREE.Points(geo, mat));

    // Faint central Milky Way atmospheric bulge
    const bulgeMat = trackMat(new THREE.SpriteMaterial({
      map: nebulaTex,
      color: "#a8c5eb",
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    const bulge = new THREE.Sprite(bulgeMat);
    bulge.scale.set(125, 82, 1);
    galaxyGroup.add(bulge);
  }

  // 3. Build Industry Mini-Galaxies & Place Along Grand 3D Spiral Arms
  const nonEmptyGroups = groups.filter((g) => g && Array.isArray(g.members) && g.members.length > 0);
  const all = nonEmptyGroups.map((g, gi) => {
    const tint = g.core ? new THREE.Color("#dbeafe") : spectralTint(g.color, gi);
    return {
      ...g,
      spectral: tint,
      seed: hashStr(g.name || `g${gi}`),
      stars: g.members.map((m) => {
        const watched = watchSet.has(m.code);
        const isHeld = heldSet.has(m.code);
        const tov = q0?.[m.code]?.turnover || 0;
        const sizeBoost = Math.min(0.45, Math.sqrt(tov / 1.4e10) * 0.32);
        // Crisp luminous star radii (~0.7 - 1.35), NOT chunky marbles
        const r = g.core
          ? 1.12
          : THREE.MathUtils.clamp((isHeld ? 1.02 : watched ? 0.96 : 0.72) + sizeBoost, 0.7, 1.35);
        return {
          ...m,
          held: isHeld,
          watched,
          r,
          priority: (isHeld ? 4 : 0) + (watched ? 3 : 0) + sizeBoost * 2,
          isMajor: g.core || isHeld || watched || sizeBoost > 0.24,
        };
      }),
    };
  });

  const byName = new Map(all.map((g) => [g.name, g]));
  const core = all.find((g) => g.core);
  const placedCenters = [];

  const assignTilt = (g, armIdx, isCore) => {
    const rand = rng(g.seed ^ 0x2f6e2b1);
    if (isCore) {
      g.tilt = new THREE.Euler(0.22, 0.15, -0.14);
    } else {
      // Natural 3D inclination so mini-galaxies show varied perspectives in space
      const tx = (rand() - 0.5) * 1.05 + (armIdx % 2 === 0 ? 0.22 : -0.22);
      const ty = rand() * Math.PI * 2;
      const tz = (rand() - 0.5) * 0.78;
      g.tilt = new THREE.Euler(tx, ty, tz);
    }
    g.quat = new THREE.Quaternion().setFromEuler(g.tilt);
  };

  if (core) {
    core.radius = packGalaxyStars(core.stars, true, core.seed);
    core.center = new THREE.Vector3(0, 0, 0);
    assignTilt(core, 0, true);
    placedCenters.push({ center: core.center, radius: core.radius });
  }

  const placed = new Set(core ? [core.name] : []);

  // Build arm lists: known clusters first, then distribute any new/dynamic clusters across arms
  const armBuckets = ARMS.map((names) => names.map((n) => byName.get(n)).filter(Boolean));
  armBuckets.flat().forEach((g) => placed.add(g.name));

  let dynIdx = 0;
  for (const g of all) {
    if (placed.has(g.name)) continue;
    placed.add(g.name);
    // Slot cyber/tech clusters toward arm 1, pharma toward arm 3, trad toward arm 4, else balance shortest arm
    let targetArm = dynIdx++ % armBuckets.length;
    if (FILTER_RE.cyber.test(g.name)) targetArm = 1;
    else if (FILTER_RE.semi.test(g.name)) targetArm = 0;
    else if (FILTER_RE.pharma.test(g.name)) targetArm = 3;
    else if (FILTER_RE.trad.test(g.name)) targetArm = 4;
    else {
      let minLen = Infinity;
      armBuckets.forEach((b, i) => { if (b.length < minLen) { minLen = b.length; targetArm = i; } });
    }
    armBuckets[targetArm].push(g);
  }

  // Place each mini-galaxy along its grand spiral arm with collision-safe separation
  armBuckets.forEach((bucket, armIdx) => {
    const count = bucket.length;
    bucket.forEach((g, idx) => {
      g.radius = packGalaxyStars(g.stars, false, g.seed);
      assignTilt(g, armIdx, false);
      const frac = (idx + 0.85) / (count + 0.35);
      let r = 52 + frac * 145;
      const baseAngle = (armIdx * Math.PI * 2) / Math.max(1, armBuckets.length) + 0.24;
      let angle = baseAngle + frac * 1.72;
      let y = Math.sin(angle * 2.1 + armIdx * 1.3) * (14 + frac * 15);
      const cand = new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r);

      // Ensure generous breathing room between mini-galaxies
      for (let tries = 0; tries < 14; tries++) {
        const hit = placedCenters.some((p) => p.center.distanceTo(cand) < p.radius + g.radius + 16);
        if (!hit) break;
        angle += 0.16;
        r += 7;
        y += (tries % 2 === 0 ? 5 : -5);
        cand.set(Math.cos(angle) * r, y, Math.sin(angle) * r);
      }
      g.center = cand;
      placedCenters.push({ center: g.center, radius: g.radius });
    });
  });

  // 4. Merged GPU-Efficient Micro-Starfield Clouds for ALL Mini-Galaxies (Single Draw Call!)
  const PARTICLES_PER_GALAXY = 120;
  const totalMiniPts = all.length * PARTICLES_PER_GALAXY;
  const miniPos = new Float32Array(totalMiniPts * 3);
  const miniCol = new Float32Array(totalMiniPts * 3);
  const miniBaseCol = new Float32Array(totalMiniPts * 3);
  const localVec = new THREE.Vector3();
  const tmpColor = new THREE.Color();

  all.forEach((g, gi) => {
    const rand = rng(g.seed ^ 0x71b3c9d);
    const startIdx = gi * PARTICLES_PER_GALAXY;
    g.cloudRange = [startIdx, PARTICLES_PER_GALAXY];

    // Mini-galaxy core volumetric nebula glow (2 subtle layered sprites)
    const outerNebMat = trackMat(new THREE.SpriteMaterial({
      map: nebulaTex,
      color: g.spectral,
      transparent: true,
      opacity: g.core ? 0.34 : 0.26,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    const outerNeb = new THREE.Sprite(outerNebMat);
    outerNeb.position.copy(g.center);
    outerNeb.scale.set(g.radius * 2.75, g.radius * 2.35, 1);
    galaxyGroup.add(outerNeb);

    const innerNebMat = trackMat(new THREE.SpriteMaterial({
      map: starCoreTex,
      color: g.spectral.clone().lerp(WHITE, 0.55),
      transparent: true,
      opacity: g.core ? 0.42 : 0.30,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    const innerNeb = new THREE.Sprite(innerNebMat);
    innerNeb.position.copy(g.center);
    innerNeb.scale.setScalar(g.radius * 1.05);
    galaxyGroup.add(innerNeb);

    g.nebulaSprites = [
      { sprite: outerNeb, baseOpacity: outerNebMat.opacity },
      { sprite: innerNeb, baseOpacity: innerNebMat.opacity },
    ];

    // Generate swirling 2-arm micro-starfield cloud in the mini-galaxy's tilted 3D plane
    const coreWarm = g.spectral.clone().lerp(WHITE, 0.62);
    for (let i = 0; i < PARTICLES_PER_GALAXY; i++) {
      const idx = startIdx + i;
      const t = Math.pow(rand(), 1.35); // denser near galaxy nucleus
      const rad = t * g.radius * 1.48;
      const arm = i % 2;
      const swirl = arm * Math.PI + t * 3.25 + (rand() - 0.5) * (0.62 + t * 0.72);
      const thickness = (1 - t * 0.72) * (g.radius * 0.24) + 0.55;
      localVec.set(
        Math.cos(swirl) * rad,
        (rand() - 0.5) * 2 * thickness,
        Math.sin(swirl) * rad
      ).applyQuaternion(g.quat).add(g.center);

      miniPos[idx * 3] = localVec.x;
      miniPos[idx * 3 + 1] = localVec.y;
      miniPos[idx * 3 + 2] = localVec.z;

      tmpColor.copy(coreWarm).lerp(g.spectral, Math.min(1, t * 1.25));
      const lum = (1 - t * 0.45) * (0.42 + rand() * 0.58);
      miniBaseCol[idx * 3] = miniCol[idx * 3] = tmpColor.r * lum;
      miniBaseCol[idx * 3 + 1] = miniCol[idx * 3 + 1] = tmpColor.g * lum;
      miniBaseCol[idx * 3 + 2] = miniCol[idx * 3 + 2] = tmpColor.b * lum;
    }
  });

  const miniCloudGeo = trackGeo(new THREE.BufferGeometry());
  miniCloudGeo.setAttribute("position", new THREE.BufferAttribute(miniPos, 3));
  const miniColAttr = new THREE.BufferAttribute(miniCol, 3);
  miniCloudGeo.setAttribute("color", miniColAttr);
  const miniCloudMat = trackMat(new THREE.PointsMaterial({
    size: 1.85,
    map: starCoreTex,
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  }));
  galaxyGroup.add(new THREE.Points(miniCloudGeo, miniCloudMat));

  // 5. Create Stock Nodes as Crisp Luminous Stars + Reticle Rings
  const sphereGeo = trackGeo(new THREE.SphereGeometry(1, 16, 12));
  const heldRingGeo = trackGeo(new THREE.RingGeometry(1.55, 1.76, 48));
  const watchRingGeo = trackGeo(new THREE.RingGeometry(2.12, 2.34, 48));

  const nodes = new Map();
  const tags = [];
  const reticleRings = [];

  const addTag = (text, cls, pos, node, groupRef = null) => {
    const d = document.createElement("span");
    d.className = cls;
    d.textContent = text;
    labels.append(d);
    const entry = {
      d,
      pos,
      node,
      group: groupRef,
      w: text.length * (cls === "g" ? 13 : 11.5) + 14,
    };
    tags.push(entry);
    return entry;
  };

  for (const g of all) {
    for (const s of g.stars) {
      // Transform star's local spiral coordinate into the tilted mini-galaxy 3D space
      localVec.set(s.lx, s.ly, s.lz).applyQuaternion(g.quat).add(g.center);

      // Luminous self-lit star core (bright center tinted by spectral hue)
      const coreColor = g.spectral.clone().lerp(WHITE, 0.58);
      const mat = trackMat(new THREE.MeshBasicMaterial({
        color: coreColor,
        transparent: true,
        opacity: 0.98,
      }));
      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.position.copy(localVec);
      mesh.scale.setScalar(s.r);
      galaxyGroup.add(mesh);

      // Primary additive star glow / diffraction flare sprite
      const flareMat = trackMat(new THREE.SpriteMaterial({
        map: s.isMajor ? starFlareTex : starCoreTex,
        color: s.watched ? GOLD_WATCH : s.held ? SAPPHIRE_HELD : g.spectral,
        transparent: true,
        opacity: s.isMajor ? 0.86 : 0.66,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }));
      const flare = new THREE.Sprite(flareMat);
      const baseFlareScale = s.isMajor ? 8.2 : 5.6;
      flare.scale.setScalar(baseFlareScale);
      mesh.add(flare);

      // Refined tilted orbital reticle ring for held stocks (sapphire inner ring)
      let heldRing = null;
      if (s.held) {
        heldRing = new THREE.Mesh(
          heldRingGeo,
          trackMat(new THREE.MeshBasicMaterial({
            color: SAPPHIRE_HELD,
            transparent: true,
            opacity: 0.85,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }))
        );
        heldRing.rotation.set(Math.PI / 2.35, 0.35, 0);
        mesh.add(heldRing);
        reticleRings.push({ ring: heldRing, speed: 0.008 });
      }

      // Refined tilted orbital reticle ring for tracked/watchlist stocks (pale-gold outer ring)
      let watchRing = null;
      if (s.watched) {
        watchRing = new THREE.Mesh(
          watchRingGeo,
          trackMat(new THREE.MeshBasicMaterial({
            color: GOLD_WATCH,
            transparent: true,
            opacity: 0.82,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }))
        );
        watchRing.rotation.set(Math.PI / 2.75, -0.45, 0.25);
        mesh.add(watchRing);
        reticleRings.push({ ring: watchRing, speed: -0.006 });
      }

      const labelCls = s.watched ? "n w" : "n";
      nodes.set(s.code, {
        ...s,
        group: g,
        mesh,
        flare,
        baseFlareScale,
        heldRing,
        watchRing,
        base: g.spectral,
        tag: addTag(s.name, labelCls, mesh.position, s.code, g),
      });
    }

    // Galaxy cluster title positioned softly above the mini-galaxy's top rim
    const labelPos = g.center.clone().add(new THREE.Vector3(0, g.radius * 0.55 + 4.8, 0));
    g.labelTag = addTag(g.name, "g", labelPos, null, g);
  }

  // 6. Constellation Supply-Chain Arcs (supports [a, b, w] and [a, b, w, kind, note])
  const seenEdge = new Set();
  const validEdges = [];
  for (const e of edges || []) {
    if (!Array.isArray(e) || e.length < 2) continue;
    const a = e[0];
    const b = e[1];
    if (!a || !b || a === b || !nodes.has(a) || !nodes.has(b)) continue;
    const key = `${a}\0${b}`;
    if (seenEdge.has(key)) continue;
    seenEdge.add(key);
    validEdges.push([a, b, Number(e[2]) || 0.65, e[3] || "", e[4] || ""]);
  }

  const makeCurve = (a, b) => {
    const p = nodes.get(a).mesh.position;
    const q = nodes.get(b).mesh.position;
    const dist = p.distanceTo(q);
    const mid = p.clone().add(q).multiplyScalar(0.5);
    // Arch gracefully upward/outward in 3D space
    mid.y += Math.min(28, 3.5 + dist * 0.18);
    return new THREE.QuadraticBezierCurve3(p, mid, q);
  };

  const webPts = [];
  for (const [a, b] of validEdges) {
    const segs = makeCurve(a, b).getPoints(20);
    for (let i = 0; i < 20; i++) webPts.push(segs[i], segs[i + 1]);
  }
  const webGeo = trackGeo(new THREE.BufferGeometry().setFromPoints(webPts));
  const webMat = trackMat(new THREE.LineBasicMaterial({
    color: "#93c5fd",
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  }));
  const web = new THREE.LineSegments(webGeo, webMat);
  const lit = new THREE.Group();
  const pulses = [];
  galaxyGroup.add(web, lit);

  // 7. Silky-Smooth 360° OrbitControls
  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, {
    enableDamping: true,
    dampingFactor: 0.075,
    enablePan: true,
    enableZoom: true,
    enableRotate: true,
    minDistance: 14,
    maxDistance: 1000,
    minPolarAngle: 0.05,
    maxPolarAngle: Math.PI - 0.05,
    rotateSpeed: 0.65,
    zoomSpeed: 1.15,
    panSpeed: 0.85,
  });

  let selected = null;
  let filterKind = "all";
  let fly = null;
  let mode = "sector";
  let quotes = q0 || {};
  let dead = false;
  let idleRotate = true;

  controls.addEventListener("start", () => {
    fly = null;
    idleRotate = false;
  });

  const tiltAngle = tall ? 0.86 : 0.94;
  const camFrom = (target, dist, t = tiltAngle) =>
    target.clone().add(new THREE.Vector3(0, Math.cos(t), Math.sin(t)).multiplyScalar(dist));
  const home = () => [new THREE.Vector3(0, 0, 0), tall ? 430 : 345];
  const warpTo = (target, position) => {
    fly = { t: 0, a: controls.target.clone(), b: target, c: camera.position.clone(), d: position };
  };

  function matchesFilter(n) {
    if (filterKind === "all") return true;
    if (filterKind === "watch") return n.watched;
    const gname = n.group.name || "";
    if (FILTER_CLUSTERS[filterKind] && FILTER_CLUSTERS[filterKind].includes(gname)) {
      return true;
    }
    if (FILTER_RE[filterKind]) {
      if (filterKind === "trad") {
        return !n.group.core && (FILTER_RE.trad.test(gname) || !FILTER_RE.elec.test(gname));
      }
      return FILTER_RE[filterKind].test(gname);
    }
    return gname === filterKind;
  }

  function clearLit() {
    lit.children.forEach((m) => {
      m.geometry?.dispose();
      m.material?.dispose();
    });
    lit.clear();
    pulses.length = 0;
  }

  function addConstellationArc(a, b, w, isDownstream, subtle = false) {
    const crv = makeCurve(a, b);
    const col = subtle ? new THREE.Color("#60a5fa") : isDownstream ? AMBER_DOWN : CYAN_UP;
    const radius = subtle ? 0.08 + 0.06 * w : 0.11 + 0.09 * w;
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(crv, 36, radius, 6, false),
      new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: subtle ? 0.36 : 0.78,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    lit.add(tube);

    // Animated flowing starlight pulses traveling upstream -> downstream (a -> b)
    const pulseCount = subtle ? 1 : 2;
    const pulseColor = col.clone().lerp(WHITE, 0.55);
    for (let i = 0; i < pulseCount; i++) {
      const dot = new THREE.Sprite(new THREE.SpriteMaterial({
        map: starCoreTex,
        color: pulseColor,
        transparent: true,
        opacity: subtle ? 0.72 : 0.96,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }));
      dot.scale.setScalar(subtle ? 2.2 : 3.2);
      lit.add(dot);
      pulses.push({
        crv,
        dot,
        phase: (i / pulseCount + Math.random() * 0.25) % 1,
        speed: (subtle ? 0.0038 : 0.0058) + w * 0.0035,
      });
    }
  }

  // Dim or illuminate mini-galaxy nebulae and micro-starfield clouds based on active focus
  function paintGalaxyClouds(activeGroups) {
    for (const g of all) {
      const dim = activeGroups !== null && !activeGroups.has(g.name);
      const nebFactor = dim ? 0.16 : 1.0;
      for (const item of g.nebulaSprites) {
        item.sprite.material.opacity = item.baseOpacity * nebFactor;
      }
      const cloudFactor = dim ? 0.15 : 1.0;
      const [start, count] = g.cloudRange;
      for (let i = start; i < start + count; i++) {
        miniCol[i * 3] = miniBaseCol[i * 3] * cloudFactor;
        miniCol[i * 3 + 1] = miniBaseCol[i * 3 + 1] * cloudFactor;
        miniCol[i * 3 + 2] = miniBaseCol[i * 3 + 2] * cloudFactor;
      }
    }
    miniColAttr.needsUpdate = true;
  }

  function paint() {
    let keep = null;
    if (selected) {
      keep = new Set([selected]);
      for (const [a, b] of validEdges) {
        if (a === selected) keep.add(b);
        else if (b === selected) keep.add(a);
      }
    } else if (filterKind !== "all") {
      keep = new Set();
      for (const [c, n] of nodes) if (matchesFilter(n)) keep.add(c);
      if (filterKind === "watch") {
        const watchPrimary = new Set(keep);
        for (const [a, b] of validEdges) {
          if (watchPrimary.has(a)) keep.add(b);
          if (watchPrimary.has(b)) keep.add(a);
        }
      }
    }

    const activeGroups = keep ? new Set() : null;

    for (const [c, n] of nodes) {
      const r = quotes?.[c]?.ret;
      let targetCol = n.base.clone();
      if (mode === "move") {
        const mag = r == null || Math.abs(r) < 0.0005 ? 0 : Math.min(1, 0.35 + Math.abs(r) * 16);
        targetCol.copy(FLAT).lerp(r > 0 ? UP : DOWN, mag);
      }

      n.on = !keep || keep.has(c);
      n.off = !!keep && !n.on;
      if (n.on && activeGroups) activeGroups.add(n.group.name);

      const isSel = c === selected;
      const coreMat = n.mesh.material;
      const flareMat = n.flare.material;

      if (n.off) {
        coreMat.color.copy(targetCol).lerp(DIM_STAR, 0.86);
        coreMat.opacity = 0.22;
        flareMat.opacity = 0.05;
        n.flare.scale.setScalar(n.baseFlareScale * 0.65);
        if (n.heldRing) n.heldRing.material.opacity = 0.1;
        if (n.watchRing) n.watchRing.material.opacity = 0.1;
      } else {
        coreMat.color.copy(targetCol).lerp(WHITE, isSel ? 0.82 : 0.56);
        coreMat.opacity = 0.99;

        const useDiffraction = isSel || n.isMajor || (selected && n.on);
        flareMat.map = useDiffraction ? starFlareTex : starCoreTex;
        flareMat.color.copy(
          isSel
            ? WHITE
            : mode === "move"
              ? targetCol
              : n.watched
                ? GOLD_WATCH
                : n.held
                  ? SAPPHIRE_HELD
                  : targetCol
        );
        flareMat.opacity = isSel ? 1.0 : selected ? 0.88 : n.isMajor ? 0.86 : 0.66;
        n.flare.scale.setScalar(isSel ? n.baseFlareScale * 1.65 : n.baseFlareScale);
        if (n.heldRing) n.heldRing.material.opacity = isSel ? 0.96 : 0.85;
        if (n.watchRing) n.watchRing.material.opacity = isSel ? 0.96 : 0.82;
      }
    }

    paintGalaxyClouds(activeGroups);

    clearLit();
    web.visible = !selected && filterKind === "all";
    if (selected) {
      for (const [a, b, w] of validEdges) {
        if (a === selected || b === selected) {
          // a -> selected is upstream (cyan-blue), selected -> b is downstream (amber)
          addConstellationArc(a, b, w, a === selected, false);
        }
      }
    } else if (filterKind === "watch" && keep) {
      for (const [a, b, w] of validEdges) {
        const aWatch = nodes.get(a)?.watched;
        const bWatch = nodes.get(b)?.watched;
        if (aWatch || bWatch) {
          addConstellationArc(a, b, w * 0.85, !!aWatch, false);
        }
      }
    } else if (filterKind !== "all" && keep) {
      for (const [a, b, w] of validEdges) {
        if (keep.has(a) && keep.has(b)) {
          addConstellationArc(a, b, w * 0.8, false, true);
        }
      }
    }
    view();
  }

  // Projection & semantic zoom LOD label layout
  const projV = new THREE.Vector3();
  const worldV = new THREE.Vector3();
  const project = (p) => {
    projV.copy(p).applyMatrix4(galaxyGroup.matrixWorld).project(camera);
    return [((projV.x + 1) / 2) * W, ((1 - projV.y) / 2) * H, projV.z];
  };
  const screenRad = (r, d) => (r * H) / (2 * Math.tan((camera.fov * Math.PI) / 360) * Math.max(1, d));

  function layoutLabels() {
    const boxes = [];
    const camPos = camera.position;
    const camDistOrigin = camPos.distanceTo(controls.target);

    const items = [];
    for (const t of tags) {
      worldV.copy(t.pos).applyMatrix4(galaxyGroup.matrixWorld);
      const [x, y, z] = project(t.pos);
      const d = camPos.distanceTo(worldV);
      let pr = -1;
      let yOut = y;

      const n = t.node ? nodes.get(t.node) : null;
      const isWatchNode = filterKind === "watch" && n?.watched;
      const inBounds = isWatchNode
        ? z < 1 && x > 4 && x < W - 4 && y > 54 && y < H - 14
        : z < 1 && x > 14 && x < W - 14 && y > 64 && y < H - 18;

      if (inBounds) {
        if (n) {
          const s = screenRad(n.r, d);
          yOut = y + Math.max(9, s + 8);
          if (t.node === selected) {
            pr = 1e6;
          } else if (selected && n.on) {
            pr = 1e5 - d;
          } else if (n.off) {
            pr = -1;
          } else if (filterKind === "watch" && n.watched) {
            // Always show all tracked stocks clearly in watch filter (no minimum size/distance cutoff)
            pr = 9.5e4 - d;
          } else if (filterKind === "watch" && n.on) {
            // 1-hop neighbors stay below tracked stock labels
            if (d < 240) pr = 1.5e4 - d;
          } else if (filterKind !== "all" && n.on) {
            // In filtered view, show matching stars once reasonably close or watched/held
            if (n.watched || n.held || d < 260) pr = (n.watched ? 5e4 : 2.5e4) - d;
          } else {
            // Semantic Zoom LOD: fade in individual star names as user zooms in
            const zoomRevealDist = n.watched ? 260 : n.held ? 240 : n.group.core ? 210 : 165;
            if (d < zoomRevealDist) {
              const boost = n.watched ? 4.2e4 : n.held ? 3.8e4 : n.isMajor ? 2.2e4 : 1.4e4;
              pr = boost - d * 60;
            }
          }
        } else if (t.group) {
          // Galaxy cluster title: crisp when zoomed out, steps aside when zoomed deep inside a single galaxy
          if (selected) {
            pr = -1;
          } else if (filterKind === "watch") {
            const hasWatched = t.group.stars.some((st) => nodes.get(st.code)?.watched);
            if (hasWatched && d > 58) pr = 2e4 - d;
          } else if (filterKind !== "all") {
            const hasActive = t.group.stars.some((st) => nodes.get(st.code)?.on);
            if (hasActive && d > 58) pr = 3e4 - d;
          } else if (d > 62 || camDistOrigin > 150) {
            pr = (t.group.core ? 9500 : 8000) - d;
          }
        }
      }
      items.push({ t, x, y: yOut, pr });
    }

    items.sort((a, b) => b.pr - a.pr);

    const rightSafe = !selected && tall ? 62 : 12;
    const bottomSafe = !selected && filterKind === "watch" ? 72 : 20;
    const STAGGER_Y = [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75];
    const collides = (b) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);

    for (const { t, x, y, pr } of items) {
      const isWatchFocus = filterKind === "watch" && t.node && nodes.get(t.node)?.watched;
      const hw = (isWatchFocus ? t.w * 0.78 : t.w) / 2;
      const hh = isWatchFocus ? 7 : 9;
      let lx = isWatchFocus ? THREE.MathUtils.clamp(x, hw + 8, W - rightSafe - hw) : x;
      let ly = isWatchFocus ? THREE.MathUtils.clamp(y, 96, H - bottomSafe) : y;
      let placedBox = [lx - hw, ly - hh, lx + hw, ly + hh];
      let show = pr >= 0 && !collides(placedBox);

      if (!show && pr >= 0 && isWatchFocus) {
        // Stagger vertically (and lightly horizontally if dense) so all tracked stocks in the same galaxy remain legible
        const xTries = [0, hw * 1.45, -hw * 1.45];
        outer: for (const dx of xTries) {
          const cx = THREE.MathUtils.clamp(x + dx, hw + 8, W - rightSafe - hw);
          for (const dy of STAGGER_Y) {
            const cy = THREE.MathUtils.clamp(y + dy, 96, H - bottomSafe);
            const cand = [cx - hw, cy - hh, cx + hw, cy + hh];
            if (!collides(cand)) {
              lx = cx;
              ly = cy;
              placedBox = cand;
              show = true;
              break outer;
            }
          }
        }
      }

      if (show) {
        boxes.push(placedBox);
        t.d.style.transform = `translate(${lx.toFixed(1)}px,${ly.toFixed(1)}px) translate(-50%,-50%)`;
      }
      t.d.style.opacity = show ? "1" : "0";
      t.d.classList.toggle("sel", !!selected && t.node === selected);
    }
  }

  function frame() {
    if (dead) return;
    requestAnimationFrame(frame);

    if (idleRotate && !selected && !fly && filterKind !== "watch") {      // turning would carry tracked stocks out of the frame
      galaxyGroup.rotation.y += 0.00038;
    }

    // Subtle orbital rotation for tracked/held reticle rings
    for (const item of reticleRings) {
      item.ring.rotation.z += item.speed;
    }

    // Smooth warp-fly camera transition
    if (fly) {
      fly.t = Math.min(1, fly.t + 1 / 38);
      const k = 1 - Math.pow(1 - fly.t, 3.4);
      controls.target.lerpVectors(fly.a, fly.b, k);
      camera.position.lerpVectors(fly.c, fly.d, k);
      if (fly.t === 1) fly = null;
    }

    // Flowing starlight pulses along active supply-chain arcs
    for (const p of pulses) {
      p.phase = (p.phase + p.speed) % 1;
      p.crv.getPointAt(p.phase, p.dot.position);
    }

    controls.update();
    galaxyGroup.updateMatrixWorld();
    renderer.render(scene, camera);
    layoutLabels();
  }

  const view = () => {
    const xOff = !selected && filterKind === "watch" && tall ? W * 0.07 : 0;
    const yOff = selected && tall ? H * 0.14 : tall ? H * 0.02 : -H * 0.02;
    camera.setViewOffset(W, H, xOff, yOff, W, H);
  };

  // Project the points for real and move the camera until all of them sit inside the free area
  // (below the filter chips, above the watch bar, left of the zoom buttons).
  const fitAll = (pts, t) => {
    const probe = camera.clone();
    const area = { l: -1 + 36 / W, r: 1 - (tall ? 130 : 72) / W, b: -1 + 170 / H, t: 1 - 270 / H };
    const center = new THREE.Box3().setFromPoints(pts).getCenter(new THREE.Vector3());
    let dist = 200;
    for (let i = 0; i < 24; i++) {
      probe.position.copy(camFrom(center, dist, t));
      probe.lookAt(center);
      probe.updateMatrixWorld();
      const q = pts.map((p) => p.clone().project(probe));
      const xs = q.map((p) => p.x), ys = q.map((p) => p.y);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const k = Math.max((x1 - x0) / (area.r - area.l), (y1 - y0) / (area.t - area.b));
      const c = center.clone().project(probe);
      center.copy(new THREE.Vector3(c.x + (x0 + x1 - area.l - area.r) / 2, c.y + (y0 + y1 - area.b - area.t) / 2, c.z).unproject(probe));
      dist = THREE.MathUtils.clamp(dist * (0.4 + 0.6 * k), 120, 1000);
    }
    return [center, dist];
  };

  const resize = () => {
    W = el.clientWidth || 1;
    H = el.clientHeight || 1;
    renderer.setSize(W, H);
    camera.aspect = W / H;
    view();
    camera.updateProjectionMatrix();
  };

  const ro = new ResizeObserver(resize);
  ro.observe(el);
  resize();

  {
    const [t, d] = home();
    controls.target.copy(t);
    camera.position.copy(camFrom(t, d));
  }

  // Pointer picking with generous touch/click tolerance for small crisp stars
  let down = null;
  const cv = renderer.domElement;
  const onPointerDown = (e) => {
    down = e.isPrimary ? [e.clientX, e.clientY, e.timeStamp] : null;
  };
  const onPointerUp = (e) => {
    const s = down;
    down = null;
    if (!s || Math.hypot(e.clientX - s[0], e.clientY - s[1]) > 8 || e.timeStamp - s[2] > 500) return;
    const rect = el.getBoundingClientRect();
    const X = e.clientX - rect.left;
    const Y = e.clientY - rect.top;
    let best = null;
    let bestScore = 1e9;
    const wp = new THREE.Vector3();

    galaxyGroup.updateMatrixWorld();
    for (const [c, n] of nodes) {
      const [x, y, zz] = project(n.mesh.position);
      if (zz > 1) continue;
      wp.copy(n.mesh.position).applyMatrix4(galaxyGroup.matrixWorld);
      const hitRad = Math.max(6, screenRad(n.r * 2.2, camera.position.distanceTo(wp)));
      const miss = Math.hypot(x - X, y - Y) - hitRad;
      const sc = miss + (n.off ? 36 : 0);
      if (miss < 16 && sc < bestScore) {
        bestScore = sc;
        best = c;
      }
    }
    api.select(best);
  };
  cv.addEventListener("pointerdown", onPointerDown);
  cv.addEventListener("pointerup", onPointerUp);

  const api = {
    select(code) {
      const had = selected;
      selected = code && nodes.has(code) ? code : null;
      if (!selected && !had) return;
      idleRotate = false;
      paint();
      onSelect(selected);

      if (selected) {
        galaxyGroup.updateMatrixWorld();
        const wp = nodes.get(selected).mesh.position.clone().applyMatrix4(galaxyGroup.matrixWorld);
        let far = 16;
        const np = new THREE.Vector3();
        for (const [a, b] of validEdges) {
          if (a === selected || b === selected) {
            const peer = a === selected ? b : a;
            np.copy(nodes.get(peer).mesh.position).applyMatrix4(galaxyGroup.matrixWorld);
            far = Math.max(far, wp.distanceTo(np));
          }
        }
        const maxDist = home()[1] * 0.82;
        const dist = THREE.MathUtils.clamp(38 + far * (tall ? 1.18 : 0.96), 34, maxDist);
        warpTo(wp, camFrom(wp, dist, 0.9));
      }
    },

    filter(kind) {
      const nextKind = kind || "all";
      if (nextKind === "all") {
        filterKind = "all";
        selected = null;
        onSelect(null);
        paint();
        const [t, d] = home();
        warpTo(t, camFrom(t, d));
        return nodes.size;
      }

      const prevKind = filterKind;
      filterKind = nextKind;
      galaxyGroup.updateMatrixWorld();
      const pts = [];
      const wp = new THREE.Vector3();
      for (const [, n] of nodes) {
        if (matchesFilter(n)) {
          wp.copy(n.mesh.position).applyMatrix4(galaxyGroup.matrixWorld);
          pts.push(wp.clone());
        }
      }
      const matchedCount = pts.length;
      if (matchedCount === 0) {
        filterKind = prevKind;
        return 0;
      }

      selected = null;
      onSelect(null);
      paint();

      if (filterKind === "watch") {
        view();
        const [center, dist] = fitAll(pts, 0.9);
        warpTo(center, camFrom(center, dist, 0.9));
      } else {
        const center = pts.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(pts.length);
        const span = Math.max(24, ...pts.map((p) => p.distanceTo(center)));
        const dist = THREE.MathUtils.clamp(span * (tall ? 2.35 : 1.85), 42, home()[1]);
        warpTo(center, camFrom(center, dist, 0.9));
      }
      return matchedCount;
    },

    zoom(k) {
      const t = controls.target.clone();
      const d = camera.position.clone().sub(t);
      const nextLen = THREE.MathUtils.clamp(d.length() * k, 14, 1000);
      warpTo(t, t.clone().add(d.setLength(nextLen)));
    },

    reset() {
      selected = null;
      filterKind = "all";
      idleRotate = true;
      paint();
      onSelect(null);
      const [t, d] = home();
      warpTo(t, camFrom(t, d));
    },

    update(q, m) {
      quotes = q || {};
      mode = m || "sector";
      paint();
    },

    destroy() {
      dead = true;
      ro.disconnect();
      cv.removeEventListener("pointerdown", onPointerDown);
      cv.removeEventListener("pointerup", onPointerUp);
      clearLit();
      for (const g of disposableGeos) g.dispose();
      for (const m of disposableMats) m.dispose();
      starCoreTex.dispose();
      starFlareTex.dispose();
      nebulaTex.dispose();
      controls.dispose();
      renderer.dispose();
      el.replaceChildren();
    },
  };

  paint();
  frame();
  return api;
}
