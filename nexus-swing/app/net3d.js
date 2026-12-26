// 3D Galaxy supply-chain network: overseas anchors form the galactic core,
// Taiwan industry clusters radiate along 3D spiral arms with glowing orbital filaments.
import * as THREE from "three";
import { OrbitControls } from "./orbit.js";

const UP = new THREE.Color("#e05a5a");
const DOWN = new THREE.Color("#2eb886");
const FLAT = new THREE.Color("#94a3b8");
const DIM = new THREE.Color("#1e293b");

// Spiral arm assignment so related ecosystems sit naturally along cosmic arms.
const ARMS = [
  ["晶圓代工", "IC設計", "封測", "半導體設備", "記憶體"],
  ["AI伺服器", "散熱機殼", "PCB載板", "網通光通訊"],
  ["蘋果光學", "面板", "電源重電", "機器人軍工"],
  ["航運", "金融", "傳產內需"],
];

const FILTER_CLUSTERS = {
  semi: new Set(["晶圓代工", "IC設計", "封測", "半導體設備", "記憶體"]),
  ai: new Set(["AI伺服器", "散熱機殼", "PCB載板", "網通光通訊"]),
  elec: new Set(["晶圓代工", "IC設計", "封測", "半導體設備", "記憶體", "AI伺服器", "散熱機殼", "PCB載板", "網通光通訊", "蘋果光學", "面板"]),
  trad: new Set(["電源重電", "機器人軍工", "航運", "金融", "傳產內需"]),
};

function makeGlowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const ctx = c.getContext("2d");
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,0.95)");
  g.addColorStop(0.25, "rgba(220,235,255,0.45)");
  g.addColorStop(0.6, "rgba(147,197,253,0.12)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

// Distribute stars in a compact 3D spherical cluster with golden-angle spacing.
function packCluster(items, spread = 1.0) {
  const sorted = [...items].sort((a, b) => b.r - a.r);
  const n = sorted.length;
  const put = [];
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const it = sorted[i];
    if (i === 0 && n > 1) {
      put.push(Object.assign(it, { x: 0, y: 0, z: 0 }));
      continue;
    }
    const rad = (4.5 + Math.sqrt(i) * 3.0) * spread;
    const theta = golden * i * 2.1;
    const y = Math.sin(i * 1.7) * 0.52 * rad * 0.5;
    const horiz = Math.sqrt(Math.max(1, rad * rad - y * y));
    put.push(Object.assign(it, { x: Math.cos(theta) * horiz, y, z: Math.sin(theta) * horiz }));
  }
  return Math.max(6, ...put.map((o) => Math.hypot(o.x, o.y, o.z) + o.r));
}

export function mount(el, { groups, edges, quotes: q0, held = [], onSelect }) {
  const heldSet = new Set(held);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const labels = document.createElement("div");
  labels.className = "labels";
  el.append(renderer.domElement, labels);

  let W = el.clientWidth || 1, H = el.clientHeight || 1;
  const tall = W < H * 0.9;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, W / H, 1, 2400);

  // Cosmic lighting
  scene.add(new THREE.AmbientLight("#cbd5e1", 0.85));
  const coreLight = new THREE.PointLight("#dbeafe", 3.2, 420, 1.1);
  coreLight.position.set(0, 16, 0);
  scene.add(coreLight);
  const rimLight = new THREE.DirectionalLight("#93c5fd", 1.35);
  rimLight.position.set(140, 180, 110);
  scene.add(rimLight);
  const warmFill = new THREE.DirectionalLight("#e2e8f0", 0.45);
  warmFill.position.set(-140, -90, -120);
  scene.add(warmFill);

  const glowTex = makeGlowTexture();

  // Background deep starfield
  {
    const count = 1350;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const palette = [new THREE.Color("#e2e8f0"), new THREE.Color("#bfdbfe"), new THREE.Color("#cbd5e1"), new THREE.Color("#93c5fd")];
    for (let i = 0; i < count; i++) {
      const r = 240 + Math.random() * 680;
      const u = Math.random(), v = Math.random();
      const th = 2 * Math.PI * u, ph = Math.acos(2 * v - 1);
      pos[i * 3] = r * Math.sin(ph) * Math.cos(th);
      pos[i * 3 + 1] = r * Math.cos(ph) * 0.72;
      pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
      const c = palette[i % palette.length];
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
    scene.add(new THREE.Points(geo, new THREE.PointsMaterial({
      size: 2.5, map: glowTex, vertexColors: true, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending,
    })));
  }

  // Subtle galactic dust spiral & orbital guide rings
  const galaxyGroup = new THREE.Group();
  scene.add(galaxyGroup);
  for (const rad of [34, 72, 110, 146]) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(rad - 0.14, rad + 0.14, 128),
      new THREE.MeshBasicMaterial({ color: "#64748b", transparent: true, opacity: 0.14, side: THREE.DoubleSide, depthWrite: false })
    );
    ring.rotation.x = -Math.PI / 2;
    galaxyGroup.add(ring);
  }
  {
    const dustCount = 850;
    const dPos = new Float32Array(dustCount * 3);
    const dCol = new Float32Array(dustCount * 3);
    const cIn = new THREE.Color("#93c5fd"), cOut = new THREE.Color("#475569");
    for (let i = 0; i < dustCount; i++) {
      const arm = i % 4;
      const t = Math.pow(Math.random(), 0.85);
      const r = 14 + t * 144;
      const angle = (arm * Math.PI) / 2 + t * 2.1 + (Math.random() - 0.5) * (0.45 + t * 0.35);
      dPos[i * 3] = Math.cos(angle) * r;
      dPos[i * 3 + 1] = (Math.random() - 0.5) * (14 * (1 - t * 0.5));
      dPos[i * 3 + 2] = Math.sin(angle) * r;
      const c = cIn.clone().lerp(cOut, t);
      dCol[i * 3] = c.r; dCol[i * 3 + 1] = c.g; dCol[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(dPos, 3));
    geo.setAttribute("color", new THREE.BufferAttribute(dCol, 3));
    galaxyGroup.add(new THREE.Points(geo, new THREE.PointsMaterial({
      size: 2.0, map: glowTex, vertexColors: true, transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending,
    })));
  }

  // Position clusters along the galactic core + 4 spiral arms
  const all = groups.map((g) => ({
    ...g,
    balls: g.members.map((m) => ({
      ...m,
      held: heldSet.has(m.code),
      r: g.core
        ? 2.45
        : (heldSet.has(m.code) ? 2.2 : 1.55) + Math.min(2.1, Math.sqrt((q0[m.code]?.turnover || 0) / 1.2e10) * 1.4),
    })),
  }));

  const byName = new Map(all.map((g) => [g.name, g]));
  const core = all.find((g) => g.core);
  if (core) {
    core.radius = packCluster(core.balls, 1.3);
    core.center = new THREE.Vector3(0, 2, 0);
  }

  const placed = new Set(core ? [core.name] : []);
  ARMS.forEach((armNames, armIdx) => {
    const present = armNames.map((n) => byName.get(n)).filter(Boolean);
    present.forEach((g, idx) => {
      placed.add(g.name);
      g.radius = packCluster(g.balls, 1.0);
      const frac = (idx + 1) / (present.length + 0.35);
      const r = 38 + frac * 112;
      const baseAngle = (armIdx * Math.PI) / 2 + 0.25;
      const angle = baseAngle + frac * 1.55;
      const y = Math.sin(angle * 2 + armIdx) * 14 * (0.4 + frac * 0.6);
      g.center = new THREE.Vector3(Math.cos(angle) * r, y, Math.sin(angle) * r);
    });
  });

  let extraIdx = 0;
  for (const g of all) {
    if (placed.has(g.name)) continue;
    g.radius = packCluster(g.balls, 1.0);
    const angle = extraIdx++ * 1.1;
    g.center = new THREE.Vector3(Math.cos(angle) * 142, 6, Math.sin(angle) * 142);
  }

  // Create star spheres, subtle glow halos, and orbital rings for current engine holdings
  const sphereGeo = new THREE.SphereGeometry(1, 32, 24);
  const ringGeo = new THREE.RingGeometry(1.42, 1.66, 40);
  const nodes = new Map();
  const tags = [];
  const tag = (text, c, pos, node) => {
    const d = document.createElement("span");
    d.className = c;
    d.textContent = text;
    labels.append(d);
    tags.push({ d, pos, node, w: text.length * (c === "g" ? 13 : 11.5) + 14 });
  };

  for (const g of all) {
    for (const b of g.balls) {
      const baseColor = new THREE.Color(g.color);
      const mat = new THREE.MeshStandardMaterial({
        color: baseColor,
        emissive: baseColor.clone().multiplyScalar(b.held || g.core ? 0.42 : 0.24),
        roughness: 0.38,
        metalness: 0.12,
        transparent: true,
        opacity: 0.96,
      });
      const mesh = new THREE.Mesh(sphereGeo, mat);
      mesh.position.set(g.center.x + b.x, g.center.y + b.y, g.center.z + b.z);
      mesh.scale.setScalar(b.r);
      galaxyGroup.add(mesh);

      const haloMat = new THREE.SpriteMaterial({
        map: glowTex,
        color: b.held ? "#93c5fd" : g.color,
        transparent: true,
        opacity: b.held ? 0.54 : g.core ? 0.42 : 0.22,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.setScalar(b.r * (b.held ? 4.4 : 3.2));
      mesh.add(halo);

      let hRing = null;
      if (b.held) {
        hRing = new THREE.Mesh(
          ringGeo,
          new THREE.MeshBasicMaterial({ color: "#93c5fd", transparent: true, opacity: 0.72, side: THREE.DoubleSide, depthWrite: false })
        );
        hRing.rotation.set(Math.PI / 2.4, 0.3, 0);
        mesh.add(hRing);
      }

      nodes.set(b.code, {
        ...b,
        group: g,
        mesh,
        halo,
        hRing,
        base: baseColor,
        tag: tag(b.name, b.held ? "n w" : "n", mesh.position, b.code),
      });
    }
    tag(g.name, "g", g.center.clone().add(new THREE.Vector3(0, g.radius * 0.65 + 4.5, 0)), null);
  }

  // Curved 3D Bezier supply-chain filaments
  const curve = (a, b) => {
    const p = nodes.get(a).mesh.position;
    const q = nodes.get(b).mesh.position;
    const m = p.clone().add(q).multiplyScalar(0.5);
    m.y += Math.min(26, 4 + p.distanceTo(q) * 0.22);
    return new THREE.QuadraticBezierCurve3(p, m, q);
  };

  const validEdges = edges.filter(([a, b]) => nodes.has(a) && nodes.has(b));
  const pts = [];
  for (const [a, b] of validEdges) {
    const s = curve(a, b).getPoints(20);
    for (let i = 0; i < 20; i++) pts.push(s[i], s[i + 1]);
  }
  const web = new THREE.LineSegments(
    new THREE.BufferGeometry().setFromPoints(pts),
    new THREE.LineBasicMaterial({ color: "#93c5fd", transparent: true, opacity: 0.11, depthWrite: false, blending: THREE.AdditiveBlending })
  );
  const lit = new THREE.Group();
  const pulses = [];
  galaxyGroup.add(web, lit);

  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, {
    enableDamping: true,
    dampingFactor: 0.08,
    minDistance: 28,
    maxDistance: 560,
    minPolarAngle: 0.08,
    maxPolarAngle: Math.PI - 0.12,
    rotateSpeed: 0.65,
    zoomSpeed: 1.15,
    panSpeed: 0.85,
  });

  let selected = null, filterKind = "all", fly = null, mode = "sector", quotes = q0, dead = false, idleRotate = true;
  controls.addEventListener("start", () => { fly = null; idleRotate = false; });

  const tilt = tall ? 0.88 : 0.96;
  const from = (target, dist, t = tilt) => target.clone().add(new THREE.Vector3(0, Math.cos(t), Math.sin(t)).multiplyScalar(dist));
  const home = () => [new THREE.Vector3(0, 0, 0), tall ? 345 : 285];
  const go = (target, position) => (fly = { t: 0, a: controls.target.clone(), b: target, c: camera.position.clone(), d: position });

  function matchesFilter(n) {
    if (filterKind === "all") return true;
    if (FILTER_CLUSTERS[filterKind]) return FILTER_CLUSTERS[filterKind].has(n.group.name);
    return true;
  }

  function clearLit() {
    lit.children.forEach((m) => { m.geometry?.dispose(); m.material?.dispose(); });
    lit.clear();
    pulses.length = 0;
  }

  function addEdgeBeam(a, b, w, isDownstream) {
    const crv = curve(a, b);
    const color = isDownstream ? "#f59e0b" : "#60a5fa";
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(crv, 32, 0.14 + 0.14 * w, 6),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.78 })
    );
    lit.add(tube);
    const dot = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: "#ffffff", transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    dot.scale.setScalar(2.6);
    lit.add(dot);
    pulses.push({ crv, dot, phase: Math.random(), speed: 0.0055 + w * 0.004 });
  }

  function paint() {
    let keep = null;
    if (selected) {
      keep = new Set([selected, ...validEdges.filter((e) => e[0] === selected || e[1] === selected).flatMap(([a, b]) => [a, b])]);
    } else if (filterKind !== "all") {
      keep = new Set();
      for (const [c, n] of nodes) if (matchesFilter(n)) keep.add(c);
    }

    for (const [c, n] of nodes) {
      const r = quotes[c]?.ret;
      const m = n.mesh.material;
      let targetCol = n.base.clone();
      if (mode === "move") {
        targetCol.copy(FLAT).lerp(r > 0 ? UP : DOWN, r == null || Math.abs(r) < 0.0005 ? 0 : Math.min(1, 0.35 + Math.abs(r) * 16));
      }
      n.on = !keep || keep.has(c);
      n.off = !!keep && !n.on;
      if (n.off) {
        m.color.copy(targetCol).lerp(DIM, 0.84);
        m.emissive.copy(DIM).multiplyScalar(0.1);
        m.opacity = 0.26;
        n.halo.material.opacity = 0.04;
        if (n.hRing) n.hRing.material.opacity = 0.12;
      } else {
        m.color.copy(targetCol);
        m.emissive.copy(targetCol).multiplyScalar(c === selected ? 0.72 : n.held ? 0.45 : 0.28);
        m.opacity = 0.98;
        n.halo.material.color.copy(mode === "move" ? targetCol : n.held ? new THREE.Color("#93c5fd") : n.base);
        n.halo.material.opacity = c === selected ? 0.85 : n.held ? 0.56 : n.group.core ? 0.42 : 0.24;
        if (n.hRing) n.hRing.material.opacity = 0.78;
      }
    }

    clearLit();
    web.visible = !selected && filterKind === "all";
    if (selected) {
      for (const [a, b, w] of validEdges) {
        if (a === selected || b === selected) addEdgeBeam(a, b, w, a === selected);
      }
    } else if (filterKind !== "all") {
      for (const [a, b, w] of validEdges) {
        if (keep.has(a) && keep.has(b)) addEdgeBeam(a, b, w * 0.75, false);
      }
    }
    view();
  }

  const v = new THREE.Vector3();
  const project = (p) => {
    v.copy(p).applyMatrix4(galaxyGroup.matrixWorld).project(camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H, v.z];
  };
  const size = (r, d) => (r * H) / (2 * Math.tan((camera.fov * Math.PI) / 360) * d);

  function layoutLabels() {
    const boxes = [];
    const camPos = camera.position;
    const worldPos = new THREE.Vector3();
    for (const { t, x, y, pr } of tags.map((t) => {
      worldPos.copy(t.pos).applyMatrix4(galaxyGroup.matrixWorld);
      const [x, y, z] = project(t.pos);
      const d = camPos.distanceTo(worldPos);
      const n = t.node && nodes.get(t.node);
      const s = n ? size(n.r, d) : 0;
      let pr = -1;
      if (z < 1 && x > 10 && x < W - 10 && y > 68 && y < H - 16) {
        if (n) {
          if (t.node === selected) pr = 1e6;
          else if (selected && n.on) pr = 1e5 - d;
          else if (n.off) pr = -1;
          else if (filterKind !== "all" && n.on && s > 7) pr = 2e4 - d;
          else if (n.held && s > 5.5) pr = 4e4 - d;
          else if (s > 11) pr = s * 100 - d;
        } else {
          pr = selected ? -1 : (filterKind === "all" ? 6000 - d : -1);
        }
      }
      return { t, x, y: n ? y + s + 10 : y, pr };
    }).sort((a, b) => b.pr - a.pr)) {
      const b = [x - t.w / 2, y - 9, x + t.w / 2, y + 9];
      const show = pr >= 0 && !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
      if (show) {
        boxes.push(b);
        t.d.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`;
      }
      t.d.style.opacity = +show;
      t.d.classList.toggle("sel", !!selected && t.node === selected);
    }
  }

  function frame() {
    if (dead) return;
    requestAnimationFrame(frame);
    if (idleRotate && !selected && !fly) {
      galaxyGroup.rotation.y += 0.00055;
    }
    if (fly) {
      fly.t = Math.min(1, fly.t + 1 / 34);
      const k = 1 - Math.pow(1 - fly.t, 3);
      controls.target.lerpVectors(fly.a, fly.b, k);
      camera.position.lerpVectors(fly.c, fly.d, k);
      if (fly.t === 1) fly = null;
    }
    for (const p of pulses) {
      p.phase = (p.phase + p.speed) % 1;
      p.crv.getPointAt(p.phase, p.dot.position);
    }
    controls.update();
    galaxyGroup.updateMatrixWorld();
    renderer.render(scene, camera);
    layoutLabels();
  }

  const view = () => camera.setViewOffset(W, H, 0, selected && tall ? H * 0.14 : tall ? H * 0.02 : -H * 0.02, W, H);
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
    camera.position.copy(from(t, d));
  }

  let down = null;
  const cv = renderer.domElement;
  cv.addEventListener("pointerdown", (e) => (down = e.isPrimary ? [e.clientX, e.clientY, e.timeStamp] : null));
  cv.addEventListener("pointerup", (e) => {
    const s = down;
    down = null;
    if (!s || Math.hypot(e.clientX - s[0], e.clientY - s[1]) > 8 || e.timeStamp - s[2] > 500) return;
    const r = el.getBoundingClientRect(), X = e.clientX - r.left, Y = e.clientY - r.top;
    let best = null, score = 1e9;
    const wp = new THREE.Vector3();
    for (const [c, n] of nodes) {
      const [x, y, zz] = project(n.mesh.position);
      if (zz > 1) continue;
      wp.copy(n.mesh.position).applyMatrix4(galaxyGroup.matrixWorld);
      const miss = Math.hypot(x - X, y - Y) - size(n.r, camera.position.distanceTo(wp));
      const sc = miss + (n.off ? 36 : 0);
      if (miss < 16 && sc < score) { score = sc; best = c; }
    }
    api.select(best);
  });

  const api = {
    select(code) {
      const had = selected;
      selected = nodes.has(code) ? code : null;
      if (!selected && !had) return;
      idleRotate = false;
      paint();
      onSelect(selected);
      if (selected) {
        const wp = nodes.get(selected).mesh.position.clone().applyMatrix4(galaxyGroup.matrixWorld);
        let far = 18;
        const np = new THREE.Vector3();
        for (const [a, b] of validEdges) {
          if (a === selected || b === selected) {
            np.copy(nodes.get(a === selected ? b : a).mesh.position).applyMatrix4(galaxyGroup.matrixWorld);
            far = Math.max(far, wp.distanceTo(np));
          }
        }
        const dist = Math.min(home()[1] * 0.9, 58 + far * (tall ? 1.35 : 1.1));
        go(wp, from(wp, dist, 0.92));
      }
    },
    filter(kind) {
      filterKind = kind || "all";
      selected = null;
      onSelect(null);
      paint();
      if (filterKind === "all") {
        const [t, d] = home();
        go(t, from(t, d));
      } else {
        const pts = [];
        const wp = new THREE.Vector3();
        for (const [, n] of nodes) {
          if (matchesFilter(n)) {
            wp.copy(n.mesh.position).applyMatrix4(galaxyGroup.matrixWorld);
            pts.push(wp.clone());
          }
        }
        if (pts.length) {
          const center = pts.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(pts.length);
          const span = Math.max(35, ...pts.map((p) => p.distanceTo(center)));
          go(center, from(center, Math.min(home()[1], span * (tall ? 2.4 : 1.95)), 0.92));
        }
      }
    },
    zoom(k) {
      const t = controls.target.clone(), d = camera.position.clone().sub(t);
      go(t, t.clone().add(d.setLength(THREE.MathUtils.clamp(d.length() * k, 28, 560))));
    },
    reset() {
      selected = null;
      filterKind = "all";
      idleRotate = true;
      paint();
      onSelect(null);
      const [t, d] = home();
      go(t, from(t, d));
    },
    update(q, m) { quotes = q; mode = m; paint(); },
    destroy() { dead = true; ro.disconnect(); controls.dispose(); renderer.dispose(); el.replaceChildren(); },
  };
  paint();
  frame();
  return api;
}
