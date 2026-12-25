// 3D relationship map: every industry is a cluster of matte balls resting on one tabletop, US leaders in the middle.
import * as THREE from "three";
import { OrbitControls } from "./orbit.js";

const UP = new THREE.Color("#cf6f66"), DOWN = new THREE.Color("#5f9f80"), FLAT = new THREE.Color("#c3c6c9"), BG = "#eceded";

function pack(items) {                 // biggest first, each next ball at the nearest free spot
  const put = [];
  for (const it of items.sort((a, b) => b.r - a.r)) {
    for (let i = 0; ; i++) {
      const a = i * 0.5, d = 0.16 * a, x = Math.cos(a) * d * 2, z = Math.sin(a) * d * 2;
      if (put.every((o) => Math.hypot(o.x - x, o.z - z) >= o.r + it.r + 0.5)) { put.push(Object.assign(it, { x, z })); break; }
    }
  }
  return Math.max(...put.map((o) => Math.hypot(o.x, o.z) + o.r));
}

export function mount(el, { groups, edges, quotes: q0, onSelect }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.shadowMap.autoUpdate = false;
  const labels = document.createElement("div"); labels.className = "labels";
  el.append(renderer.domElement, labels);
  let W = el.clientWidth || 1, H = el.clientHeight || 1;
  const tall = W < H * 0.9, scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, W / H, 1, 1500);
  scene.background = new THREE.Color(BG);

  /* layout: rows of industries, the US leaders take the centre place */
  const all = groups.map((g) => ({ ...g, balls: g.members.map((m) => ({ ...m, r: g.core ? 2.7 : 1.7 + Math.min(3, Math.sqrt((q0[m.code]?.turnover || 0) / 1e10) * 1.7) })) }));
  all.forEach((g) => (g.radius = pack(g.balls)));
  const core = all.find((g) => g.core), rest = all.filter((g) => !g.core);
  rest.splice(tall ? 9 : 8, 0, core);
  const rows = []; for (const n of tall ? [3, 4, 4, 3, 3] : [6, 6, 5]) rows.push(rest.splice(0, n)); if (rest.length) rows.push(rest);
  let z = 0, half = 0;
  for (const row of rows) {
    const depth = Math.max(...row.map((g) => g.radius)), gap = 7, w = row.reduce((s, g) => s + Math.max(g.radius, 6) * 2, 0) + gap * (row.length - 1);
    let x = -w / 2; z += depth;
    for (const g of row) { const r = Math.max(g.radius, 6); g.center = new THREE.Vector3(x + r, 0, z); x += r * 2 + gap; }
    z += depth + 9; half = Math.max(half, w / 2);
  }
  const deep = z - 9; all.forEach((g) => (g.center.z -= deep / 2));

  scene.add(new THREE.HemisphereLight("#ffffff", "#c9c6c0", 2.1));
  const sun = new THREE.DirectionalLight("#fff6ea", 2.3), span = Math.max(half, deep / 2) + 12;
  sun.position.set(-span * 0.7, span * 1.5, -span * 0.55); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); sun.shadow.radius = 7; sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.06;
  Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 1, far: span * 4 });
  scene.add(sun);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000), new THREE.ShadowMaterial({ opacity: 0.2 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

  const ball = new THREE.SphereGeometry(1, 48, 32), nodes = new Map(), tags = [];
  const tag = (text, c, pos, node) => { const d = document.createElement("span"); d.className = c; d.textContent = text; labels.append(d); tags.push({ d, pos, node, w: text.length * (c === "g" ? 15 : 12.5) + 8 }); };
  for (const g of all) {
    for (const b of g.balls) {
      const mesh = new THREE.Mesh(ball, new THREE.MeshStandardMaterial({ color: g.color, roughness: 0.62, metalness: 0, transparent: true }));
      mesh.position.set(g.center.x + b.x, b.r, g.center.z + b.z); mesh.scale.setScalar(b.r); mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh);
      nodes.set(b.code, { ...b, group: g, mesh, base: new THREE.Color(g.color), tag: tag(b.name, "n", mesh.position, b.code) });
    }
    tag(g.name, "g", g.center.clone().add(new THREE.Vector3(0, 0, g.radius + 3)), null);
  }
  renderer.shadowMap.needsUpdate = true;

  const curve = (a, b) => {
    const p = nodes.get(a).mesh.position, q = nodes.get(b).mesh.position, m = p.clone().add(q).multiplyScalar(0.5);
    m.y += 3 + p.distanceTo(q) * 0.42; return new THREE.QuadraticBezierCurve3(p, m, q);
  };
  const pts = [];
  for (const [a, b] of edges) { const s = curve(a, b).getPoints(24); for (let i = 0; i < 24; i++) pts.push(s[i], s[i + 1]); }
  const web = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: "#4a5560", transparent: true, opacity: 0.13, depthWrite: false }));
  const lit = new THREE.Group(); scene.add(web, lit);

  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.1, minDistance: 35, maxDistance: 520, minPolarAngle: 0.15, maxPolarAngle: 1.32, rotateSpeed: 0.6, zoomSpeed: 1.1, screenSpacePanning: false });
  let selected = null, fly = null, dirty = true, mode = "sector", quotes = q0, dead = false;
  controls.addEventListener("change", () => (dirty = true));
  controls.addEventListener("start", () => (fly = null));

  const tilt = tall ? 0.62 : 0.8;          // radians from straight down
  const from = (target, dist, t = tilt) => target.clone().add(new THREE.Vector3(0, Math.cos(t), Math.sin(t)).multiplyScalar(dist));
  const fit = (w, d) => { const k = Math.tan((camera.fov * Math.PI) / 360); return Math.max(w / (k * camera.aspect), (d * Math.cos(tilt)) / k) + 14; };
  const home = () => [new THREE.Vector3(0, 0, 2), fit(half + 3, (deep / 2 + 8) * (tall ? 1.32 : 1.42))];
  const go = (target, position) => (fly = { t: 0, a: controls.target.clone(), b: target, c: camera.position.clone(), d: position });

  function paint() {
    const keep = selected && new Set([selected, ...edges.filter((e) => e.includes(selected)).flatMap(([a, b]) => [a, b])]);
    for (const [c, n] of nodes) {
      const r = quotes[c]?.ret, m = n.mesh.material;
      if (mode === "move") m.color.copy(FLAT).lerp(r > 0 ? UP : DOWN, r == null || Math.abs(r) < 0.0005 ? 0 : Math.min(1, 0.3 + Math.abs(r) * 18)); else m.color.copy(n.base);
      n.on = !!keep && keep.has(c); n.off = !!keep && !n.on;
      if (n.off) m.color.lerp(new THREE.Color("#d3d5d6"), 0.86);
    }
    lit.children.forEach((m) => { m.geometry.dispose(); m.material.dispose(); }); lit.clear();
    web.visible = !selected;
    if (selected) for (const [a, b, w] of edges) if (a === selected || b === selected)
      lit.add(new THREE.Mesh(new THREE.TubeGeometry(curve(a, b), 40, 0.16 + 0.16 * w, 8), new THREE.MeshBasicMaterial({ color: a === selected ? "#2f5d8a" : "#8a6a52" })));
    view(); dirty = true;
  }

  const v = new THREE.Vector3();
  const project = (p) => { v.copy(p).project(camera); return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H, v.z]; };
  const size = (r, d) => (r * H) / (2 * Math.tan((camera.fov * Math.PI) / 360) * d);        // radius in pixels
  function layoutLabels() {
    const boxes = [];
    for (const { t, x, y, pr } of tags.map((t) => {
      const [x, y, z] = project(t.pos), d = camera.position.distanceTo(t.pos), n = t.node && nodes.get(t.node), s = n ? size(n.r, d) : 0;
      let pr = -1;
      if (z < 1 && x > 0 && x < W && y > 56 && y < H) pr = n ? (t.node === selected ? 1e6 : n.on ? 1e5 - d : n.off ? -1 : s > 15 ? s : -1) : selected ? -1 : 5000 - d;
      return { t, x, y: n ? y + s + 9 : y, pr };
    }).sort((a, b) => b.pr - a.pr)) {
      const b = [x - t.w / 2, y - 9, x + t.w / 2, y + 9], show = pr >= 0 && !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
      if (show) { boxes.push(b); t.d.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`; }
      t.d.style.opacity = +show; t.d.classList.toggle("sel", !!selected && t.node === selected);
    }
  }
  function frame() {
    if (dead) return;
    requestAnimationFrame(frame);
    if (fly) {
      fly.t = Math.min(1, fly.t + 1 / 34); const k = 1 - Math.pow(1 - fly.t, 3);
      controls.target.lerpVectors(fly.a, fly.b, k); camera.position.lerpVectors(fly.c, fly.d, k);
      if (fly.t === 1) fly = null; dirty = true;
    }
    controls.update();
    const g = controls.target; g.set(THREE.MathUtils.clamp(g.x, -half, half), 0, THREE.MathUtils.clamp(g.z, -deep / 2, deep / 2));      // never lose the table
    if (!dirty) return;
    dirty = false; renderer.render(scene, camera); layoutLabels();
  }
  // Keep the subject in the free area between the search bar and the info card.
  const view = () => camera.setViewOffset(W, H, 0, selected && tall ? H * 0.14 : tall ? H * 0.02 : -H * 0.03, W, H);
  const resize = () => { W = el.clientWidth || 1; H = el.clientHeight || 1; renderer.setSize(W, H); camera.aspect = W / H; view(); camera.updateProjectionMatrix(); dirty = true; };
  const ro = new ResizeObserver(resize); ro.observe(el); resize();
  { const [t, d] = home(); controls.target.copy(t); camera.position.copy(from(t, d)); }

  // Touch targets are measured on screen, so small balls are still easy to hit.
  let down = null;
  const cv = renderer.domElement;
  cv.addEventListener("pointerdown", (e) => (down = e.isPrimary ? [e.clientX, e.clientY, e.timeStamp] : null));
  cv.addEventListener("pointerup", (e) => {
    const s = down; down = null;
    if (!s || Math.hypot(e.clientX - s[0], e.clientY - s[1]) > 8 || e.timeStamp - s[2] > 500) return;
    const r = el.getBoundingClientRect(), X = e.clientX - r.left, Y = e.clientY - r.top;
    let best = null, score = 1e9;
    for (const [c, n] of nodes) {
      const [x, y, zz] = project(n.mesh.position); if (zz > 1) continue;
      const miss = Math.hypot(x - X, y - Y) - size(n.r, camera.position.distanceTo(n.mesh.position)), sc = miss + (n.off ? 30 : 0);
      if (miss < 14 && sc < score) { score = sc; best = c; }
    }
    api.select(best);
  });

  const api = {
    select(code) {
      const had = selected; selected = nodes.has(code) ? code : null;
      if (!selected && !had) return;
      paint(); onSelect(selected);
      if (selected) {
        const p = nodes.get(selected).mesh.position; let far = 12;
        for (const [a, b] of edges) if (a === selected || b === selected) far = Math.max(far, p.distanceTo(nodes.get(a === selected ? b : a).mesh.position));
        const t = new THREE.Vector3(p.x, 0, p.z); go(t, from(t, Math.min(home()[1], 62 + far * (tall ? 1.7 : 1.3)), 0.85));
      }
    },
    zoom(k) { const t = controls.target.clone(), d = camera.position.clone().sub(t); go(t, t.clone().add(d.setLength(THREE.MathUtils.clamp(d.length() * k, 35, 520)))); },
    reset() { selected = null; paint(); onSelect(null); const [t, d] = home(); go(t, from(t, d)); },
    update(q, m) { quotes = q; mode = m; paint(); },
    destroy() { dead = true; ro.disconnect(); controls.dispose(); renderer.dispose(); el.replaceChildren(); },
  };
  paint(); frame();
  return api;
}
