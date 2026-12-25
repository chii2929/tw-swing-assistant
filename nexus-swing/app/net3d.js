// 3D supply-chain network: overseas leaders at the core, Taiwan clusters orbiting around them.
import * as THREE from "three";
import { OrbitControls } from "./orbit.js";

const UP = new THREE.Color("#c9807a"), DOWN = new THREE.Color("#7fae98"), FLAT = new THREE.Color("#8d8f94");
const fib = (i, n) => {
  const y = n === 1 ? 0 : 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * 2.39996;
  return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
};

export function mount(el, { groups, edges, onSelect }) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.4;
  const labels = document.createElement("div");
  labels.className = "labels";
  el.append(renderer.domElement, labels);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog("#2a2e37", 250, 800);
  const camera = new THREE.PerspectiveCamera(42, 1, 1, 600);
  scene.add(new THREE.HemisphereLight("#f3eee4", "#3a4152", 2.1));
  const key = new THREE.DirectionalLight("#fff4e2", 2.6), rim = new THREE.DirectionalLight("#9db4d6", 1.3);
  camera.add(key, rim); key.position.set(-40, 60, 40); rim.position.set(60, -30, -60);
  scene.add(camera);

  const ball = new THREE.SphereGeometry(1, 40, 28), nodes = new Map(), tags = [];
  const tag = (text, cls, pos, node) => {
    const d = document.createElement("span"); d.className = cls; d.textContent = text; labels.append(d);
    const t = { d, pos, node, w: text.length * (cls === "g" ? 14 : 12) + 14 }; tags.push(t); return t;
  };
  const W0 = el.clientWidth, H0 = el.clientHeight, outer = groups.filter((g) => !g.core);
  for (const g of groups) {
    const n = g.members.length, center = g.core ? new THREE.Vector3() : fib(outer.indexOf(g), outer.length).multiplyScalar(74);
    if (W0 < H0 && !g.core) center.multiply(new THREE.Vector3(0.8, 1.3, 0.8));    // taller cloud on a phone
    g.center = center; g.radius = g.core ? 17 : 7.5 + n * 0.75;
    g.members.forEach((m, i) => {
      const p = fib(i, n).multiplyScalar(g.radius).add(center);
      const mat = new THREE.MeshPhysicalMaterial({ color: g.color, roughness: 0.48, metalness: 0.04, clearcoat: 0.35, clearcoatRoughness: 0.45, transparent: true });
      const mesh = new THREE.Mesh(ball, mat);
      mesh.position.copy(p); scene.add(mesh);
      nodes.set(m.code, { ...m, group: g, mesh, base: new THREE.Color(g.color), size: 2, tag: tag(m.name, "n", p, m.code) });
    });
    if (!g.core) tag(g.name, "g", center.clone().multiplyScalar(1 + (g.radius + 5) / 74), null);
  }

  const curve = (a, b) => {
    const p = nodes.get(a).mesh.position, q = nodes.get(b).mesh.position;
    return new THREE.QuadraticBezierCurve3(p, p.clone().add(q).multiplyScalar(0.5 * (nodes.get(a).group === nodes.get(b).group ? 1 : 0.72)), q);
  };
  const pts = [];
  for (const [a, b] of edges) { const s = curve(a, b).getPoints(20); for (let i = 0; i < 20; i++) pts.push(s[i], s[i + 1]); }
  const web = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: "#b9b3a6", transparent: true, opacity: 0.13, depthWrite: false }));
  scene.add(web);
  const lit = new THREE.Group(); scene.add(lit);
  const halo = new THREE.Mesh(new THREE.RingGeometry(1.35, 1.5, 64), new THREE.MeshBasicMaterial({ color: "#e6d6b0", transparent: true, side: THREE.DoubleSide }));
  halo.visible = false; scene.add(halo);

  const controls = new OrbitControls(camera, renderer.domElement);
  Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, minDistance: 22, maxDistance: 420, rotateSpeed: 0.75, zoomSpeed: 1.1, autoRotateSpeed: 0.35,
    autoRotate: !matchMedia("(prefers-reduced-motion: reduce)").matches });
  let selected = null, fly = null, dirty = true, mode = "sector", quotes = {}, raf = 0, dead = false, W = 1, H = 1;
  controls.addEventListener("change", () => (dirty = true));
  controls.addEventListener("start", () => { controls.autoRotate = false; fly = null; });

  const home = () => new THREE.Vector3(60, 16, 22).normalize().multiplyScalar(W < H ? 330 : 215);
  const go = (target, position) => { fly = { t: 0, a: controls.target.clone(), b: target, c: camera.position.clone(), d: position }; controls.autoRotate = false; };
  const near = (p, dist) => p.clone().add(camera.position.clone().sub(p).normalize().multiplyScalar(dist));

  function paint() {
    const keep = selected && new Set([selected, ...edges.filter((e) => e.includes(selected)).flatMap(([a, b]) => [a, b])]);
    for (const [c, n] of nodes) {
      const r = quotes[c]?.ret;
      if (mode === "move") n.mesh.material.color.copy(FLAT).lerp(r > 0 ? UP : DOWN, r == null ? 0 : Math.min(1, 0.35 + Math.abs(r) * 16) * (Math.abs(r) > 0.0005));
      else n.mesh.material.color.copy(n.base);
      const on = !keep || keep.has(c);
      n.mesh.material.opacity = on ? 1 : 0.13; n.mesh.material.depthWrite = on; n.on = !!keep && on; n.off = !on;
      n.size = n.group.core ? 3.4 : 2.3 + Math.min(2.4, Math.sqrt((quotes[c]?.turnover || 0) / 1e10) * 1.5);
      n.mesh.scale.setScalar(n.size);
    }
    lit.children.forEach((m) => { m.geometry.dispose(); m.material.dispose(); }); lit.clear();
    web.material.opacity = selected ? 0.035 : 0.13;
    shift(); halo.visible = !!selected;
    if (selected) {
      const s = nodes.get(selected);
      halo.position.copy(s.mesh.position); halo.scale.setScalar(s.size);
      for (const [a, b, w] of edges) if (a === selected || b === selected)
        lit.add(new THREE.Mesh(new THREE.TubeGeometry(curve(a, b), 28, 0.13 + 0.14 * w, 8), new THREE.MeshBasicMaterial({ color: a === selected ? "#d9c28f" : "#9db1c9", transparent: true, opacity: 0.8 })));
    }
    dirty = true;
  }

  const v = new THREE.Vector3();
  const project = (p) => { v.copy(p).project(camera); return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H, v.z]; };
  function layoutLabels() {
    const boxes = [], list = tags.map((t) => {
      const [x, y, z] = project(t.pos), d = camera.position.distanceTo(t.pos), n = t.node && nodes.get(t.node);
      let pr = -1;
      if (z < 1 && x > -40 && x < W + 40 && y > -20 && y < H + 20) {
        if (n) pr = t.node === selected ? 1e6 : n.on ? 1e5 - d : n.off ? -1 : d < 95 ? 500 - d : -1;
        else pr = selected ? -1 : 2000 - d;
      }
      return { t, x, y: n ? y + (n.size * H * 1.25) / d + 10 : y, d, pr };
    }).sort((a, b) => b.pr - a.pr);
    for (const { t, x, y, d, pr } of list) {
      const b = [x - t.w / 2, y - 9, x + t.w / 2, y + 9];
      const show = pr >= 0 && !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
      if (show) { boxes.push(b); t.d.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)`; }
      t.d.style.opacity = show ? (t.node ? 1 : Math.max(0.55, Math.min(1, 2.1 - d / 230))) : 0;
      t.d.classList.toggle("sel", t.node === selected && !!selected);
    }
  }
  function frame() {
    if (dead) return;
    raf = requestAnimationFrame(frame);
    if (fly) {
      fly.t = Math.min(1, fly.t + 1 / 38);
      const k = 1 - Math.pow(1 - fly.t, 3);
      controls.target.lerpVectors(fly.a, fly.b, k); camera.position.lerpVectors(fly.c, fly.d, k);
      if (fly.t === 1) fly = null;
      dirty = true;
    }
    controls.update();
    if (!dirty) return;
    dirty = false;
    halo.quaternion.copy(camera.quaternion);
    renderer.render(scene, camera); layoutLabels();
  }
  // Keep the selected ball in the free area between the search bar and the info card.
  const shift = () => (selected ? camera.setViewOffset(W, H, 0, H * 0.13, W, H) : camera.setViewOffset(W, H, 0, -H * 0.05, W, H));
  const resize = () => {
    W = el.clientWidth || 1; H = el.clientHeight || 1;
    renderer.setSize(W, H); camera.aspect = W / H; shift(); camera.updateProjectionMatrix(); dirty = true;
  };
  const ro = new ResizeObserver(resize); ro.observe(el); resize();
  camera.position.copy(home());

  // Touch targets are measured on screen, so small distant balls are still easy to hit.
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => (down = down ? "multi" : [e.clientX, e.clientY, e.timeStamp]));
  addEventListener("pointercancel", () => (down = null));
  renderer.domElement.addEventListener("pointerup", (e) => {
    const s = down; down = null;
    if (!Array.isArray(s) || Math.hypot(e.clientX - s[0], e.clientY - s[1]) > 8 || e.timeStamp - s[2] > 500) return;
    const r = el.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    let best = null, score = 1e9;
    for (const [c, n] of nodes) {
      const [x, y, z] = project(n.mesh.position); if (z > 1) continue;
      const d = camera.position.distanceTo(n.mesh.position), miss = Math.hypot(x - px, y - py) - (n.size * H * 1.3) / d;
      if (miss < 16) { const sc = Math.max(0, miss) * 4 + d * 0.5 + (n.off ? 200 : 0); if (sc < score) { score = sc; best = c; } }
    }
    api.select(best);
  });

  const api = {
    select(code) {
      selected = nodes.has(code) ? code : null; paint(); onSelect(selected);
      if (selected) { const p = nodes.get(selected).mesh.position.clone(), out = p.clone().normalize().multiplyScalar(W < H ? 96 : 74); go(p, p.clone().add(out.lengthSq() ? out : near(p, 74).sub(p))); }
    },
    group(name) { const g = groups.find((x) => x.name === name); if (!g) return; selected = null; paint(); onSelect(null); go(g.center.clone(), g.core ? home().multiplyScalar(0.42) : g.center.clone().multiplyScalar(1 + (W < H ? 82 : 62) / 74)); },
    zoom(k) { const d = camera.position.clone().sub(controls.target); go(controls.target.clone(), controls.target.clone().add(d.setLength(Math.min(420, Math.max(22, d.length() * k))))); },
    reset() { selected = null; paint(); onSelect(null); go(new THREE.Vector3(), home()); },
    update(q, m) { quotes = q; mode = m; paint(); },
    destroy() { dead = true; cancelAnimationFrame(raf); ro.disconnect(); controls.dispose(); renderer.dispose(); el.replaceChildren(); },
  };
  paint(); frame();
  return api;
}
