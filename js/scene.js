// The table, the light, the camera, and the pools that draw every brick.
import * as THREE from 'three';
import { PLATE, HALF_FIELD, COLORS, PARTS, footprint } from './parts.js';
import { shapeOf, baseStud, detail } from './shapes.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const LOOK = {
  light: { back: '#f3b48c', mat: '#14555c', line: '#4fa3a4', bold: '#8fd0cb', key: '#fff1df', keyI: 2.5, sky: '#fff3e6', ground: '#dcb8a4', hemi: 0.95, env: 0.68, shine: 1, base: '#4a9a92' },
  dark: { back: '#241a2e', mat: '#0f3f47', line: '#2c787c', bold: '#58a9a7', key: '#ffd9a8', keyI: 2.7, sky: '#8f86c9', ground: '#1d1424', hemi: 0.6, env: 0.42, shine: 0.6, base: '#2a6a6d' },
};

// A photographer's softboxes; this is what the glossy plastic reflects.
function studio(renderer) {
  const s = new THREE.Scene(), box = new THREE.BoxGeometry();
  s.add(new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(0.34, 0.33, 0.33), side: THREE.BackSide })));
  s.children[0].scale.set(40, 26, 40); s.children[0].position.y = 8;
  const lamp = (x, y, z, sx, sy, sz, k, tint = [1, 1, 1]) => {
    const m = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ color: new THREE.Color(k * tint[0], k * tint[1], k * tint[2]) }));
    m.position.set(x, y, z); m.scale.set(sx, sy, sz); s.add(m);
  };
  lamp(-2, 19, 2, 15, 0.2, 11, 4.6);
  lamp(-18, 9, 5, 0.2, 11, 7, 6, [1, 0.96, 0.9]);
  lamp(17, 8, -6, 0.2, 9, 4, 4.5, [0.9, 0.95, 1]);
  lamp(4, 8, 18, 9, 5, 0.2, 2.4);
  lamp(-5, 9, -18, 12, 4, 0.2, 2.6, [1, 0.92, 0.86]);
  lamp(0, -4.8, 0, 38, 0.2, 38, 0.42, [1, 0.8, 0.66]);
  const g = new THREE.PMREMGenerator(renderer), t = g.fromScene(s, 0.02).texture;
  g.dispose(); box.dispose();
  return t;
}

// Polished plastic: on top of the ordinary shading, every face mirrors a row of
// long window lights hung round the table. They are placed in the room, not at
// infinity, so the streaks slide over a wall of bricks as the camera moves.
export const shine = { value: 1 };
function glossy(o) {
  const m = new THREE.MeshStandardMaterial(o);
  m.onBeforeCompile = s => {
    s.uniforms.uShine = shine;
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying float vPolish;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 at_ = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          at_ = instanceMatrix * at_;
        #endif
        vAt = (modelMatrix * at_).xyz; vPolish = smoothstep(0.3, 0.8, max(color.r, max(color.g, color.b)));   // not the rubber, not the hollow underside`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt; varying float vPolish; uniform float uShine;')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        {
          vec3 n_ = inverseTransformDirection(normal, viewMatrix), v_ = normalize(vAt - cameraPosition), r_ = reflect(v_, n_);
          float f_ = 0.045 + 0.955 * pow(1.0 - clamp(dot(-v_, n_), 0.0, 1.0), 5.0);
          float t_ = dot(vAt + r_ * 45.0, vec3(0.074, 0.03, -0.048)), w_ = 0.05 + fwidth(t_), p_ = fract(t_);
          float lamp_ = smoothstep(0.0, w_, p_) * (1.0 - smoothstep(0.34, 0.34 + w_, p_)) + 0.55 * smoothstep(0.46, 0.46 + w_, p_) * (1.0 - smoothstep(0.54, 0.54 + w_, p_));
          reflectedLight.directSpecular += vec3(1.0, 0.97, 0.92) * lamp_ * f_ * vPolish * uShine * 2.1;
        }`);
  };
  return m;
}

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    const coarse = matchMedia('(pointer: coarse)').matches;
    this.small = coarse && Math.min(screen.width, screen.height) < 820;
    if (this.small) { detail.stud = 12; detail.tube = 8; detail.round = 28; }
    const r = this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true, powerPreference: 'high-performance' });
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = 1.02;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    this.maxRatio = Math.min(devicePixelRatio || 1, this.small ? 2 : 2);
    this.ratio = this.maxRatio;
    const s = this.scene = new THREE.Scene();
    s.environment = studio(r);
    this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 900);
    this.key = new THREE.DirectionalLight('#fff', 2.5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.setScalar(this.small ? 1536 : 2048);
    this.key.shadow.radius = 3.2; this.key.shadow.blurSamples = 12;
    this.key.shadow.bias = -0.0004; this.key.shadow.normalBias = 0.035;
    this.hemi = new THREE.HemisphereLight('#fff', '#fff', 0.5);
    s.add(this.key, this.key.target, this.hemi);
    this.table = new THREE.Group(); s.add(this.table);
    this.buildTable();
    this.setTheme('light');
    this.rig = new Rig(this.camera);
    this.fitLight(26);
    this.resize();
  }

  buildTable() {
    const back = this.floorMat = new THREE.MeshBasicMaterial({ toneMapped: false });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(700, 48), back);
    floor.rotation.x = -Math.PI / 2; floor.position.y = -0.075; floor.renderOrder = -3;
    const shade = this.shade = new THREE.Mesh(new THREE.CircleGeometry(140, 48), new THREE.ShadowMaterial({ opacity: 0.26 }));
    shade.rotation.x = -Math.PI / 2; shade.position.y = -0.06; shade.receiveShadow = true; shade.renderOrder = -2;
    this.scene.add(floor, shade);

    // Cutting mat: one square per stud, a bold line every five, a ruler in cm.
    const H = HALF_FIELD + 1.8, R = 1.4, sh = new THREE.Shape();
    sh.moveTo(-H + R, -H); sh.lineTo(H - R, -H); sh.quadraticCurveTo(H, -H, H, -H + R); sh.lineTo(H, H - R); sh.quadraticCurveTo(H, H, H - R, H);
    sh.lineTo(-H + R, H); sh.quadraticCurveTo(-H, H, -H, H - R); sh.lineTo(-H, -H + R); sh.quadraticCurveTo(-H, -H, -H + R, -H);
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.03, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.015, bevelSegments: 1, curveSegments: 8 });
    g.rotateX(-Math.PI / 2); g.translate(0, -0.047, 0);
    const m = this.matMat = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0, envMapIntensity: 0.5 });
    this.matU = { uLine: { value: new THREE.Color() }, uBold: { value: new THREE.Color() }, uGrid: { value: 1 } };
    m.onBeforeCompile = sh2 => {
      Object.assign(sh2.uniforms, this.matU);
      sh2.vertexShader = sh2.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vAt;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvAt = position;');
      sh2.fragmentShader = sh2.fragmentShader.replace('#include <common>', `#include <common>
        varying vec3 vAt; uniform vec3 uLine, uBold; uniform float uGrid;
        float rule(vec2 p, float step, float width) {
          vec2 q = p / step, w = fwidth(q), d = abs(fract(q - 0.5) - 0.5);
          vec2 half_ = max(vec2(width / step * 0.5), w * 0.5), a = 1.0 - smoothstep(half_, half_ + w, d);
          a *= clamp(1.4 - w * 2.2, 0.0, 1.0);
          return max(a.x, a.y);
        }`).replace('#include <color_fragment>', `#include <color_fragment>
        if (vAt.y > -0.01) {
          vec2 p = vAt.xz; float edge = max(abs(p.x), abs(p.y));
          float in_ = 1.0 - step(${HALF_FIELD.toFixed(1)} + 0.04, edge);
          diffuseColor.rgb = mix(diffuseColor.rgb, uLine, rule(p, 1.0, 0.035) * 0.55 * in_ * uGrid);
          diffuseColor.rgb = mix(diffuseColor.rgb, uBold, rule(p, 8.0, 0.07) * 0.75 * in_ * uGrid);
          float w = fwidth(edge), f = 1.0 - smoothstep(0.05, 0.05 + w, abs(edge - ${HALF_FIELD.toFixed(1)}));
          diffuseColor.rgb = mix(diffuseColor.rgb, uBold, f * uGrid);
        }`);
    };
    const mat = this.mat = new THREE.Mesh(g, m); mat.receiveShadow = true;
    this.table.add(mat);
    this.ruler = this.makeRuler(); this.table.add(this.ruler);

    // Studded baseplate, same footprint, shown when models lock to the table.
    const n = 2 * HALF_FIELD, bs = new THREE.InstancedMesh(baseStud(this.small ? 8 : 12), this.baseMat = new THREE.MeshStandardMaterial({ roughness: 0.34, vertexColors: true }), n * n);
    const M = new THREE.Matrix4();
    for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) bs.setMatrixAt(i * n + k, M.makeTranslation(i + 0.5 - HALF_FIELD, 0, k + 0.5 - HALF_FIELD));
    bs.receiveShadow = true; bs.frustumCulled = false;
    this.baseStuds = bs; bs.visible = false; this.table.add(bs);
  }

  makeRuler() {
    const S = 2048, c = document.createElement('canvas'); c.width = S; c.height = 64;
    const x = c.getContext('2d'), cm = S / (2 * HALF_FIELD * 0.8);
    x.strokeStyle = x.fillStyle = '#fff'; x.font = '500 30px Rubik, system-ui, sans-serif'; x.textAlign = 'center'; x.lineWidth = 2.5;
    for (let i = 0; i <= 2 * HALF_FIELD * 0.8; i += 0.5) { x.beginPath(); x.moveTo(i * cm, 0); x.lineTo(i * cm, i % 5 === 0 ? 22 : i % 1 === 0 ? 15 : 8); x.stroke(); if (i % 5 === 0 && i > 0 && i < 38) x.fillText(i + (i === 35 ? ' cm' : ''), i * cm, 54); }
    const t = new THREE.CanvasTexture(c); t.anisotropy = 8; t.colorSpace = THREE.SRGBColorSpace;
    this.rulerMat = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false });
    const g = new THREE.Group(), p = new THREE.PlaneGeometry(2 * HALF_FIELD, 1.5);
    for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      const m = new THREE.Mesh(p, this.rulerMat), h = new THREE.Group();
      m.rotation.x = -Math.PI / 2; m.position.set(0, 0.004, HALF_FIELD + 0.85); m.renderOrder = 1;
      h.add(m); h.rotation.y = a; g.add(h);
    }
    return g;
  }

  setTheme(name) {
    const L = this.look = LOOK[name], c = h => new THREE.Color(h);
    this.scene.background = c(L.back); this.floorMat.color = c(L.back);
    this.renderer.setClearColor(L.back);
    this.matMat.color = c(L.mat); this.matU.uLine.value = c(L.line); this.matU.uBold.value = c(L.bold); this.rulerMat.color = c(L.bold);
    this.key.color = c(L.key); this.key.intensity = L.keyI;
    this.hemi.color = c(L.sky); this.hemi.groundColor = c(L.ground); this.hemi.intensity = L.hemi;
    this.scene.environmentIntensity = L.env; shine.value = L.shine; this.baseMat.color = c(L.base);
    this.shade.material.opacity = name === 'dark' ? 0.5 : 0.24;
    this.setBase(this.baseOn);
  }
  setBase(on) {
    this.baseOn = !!on; this.baseStuds.visible = !!on; this.ruler.visible = !on;
    this.matU.uGrid.value = on ? 0 : 1;
    this.matMat.color.set(on ? this.look.base : this.look.mat); this.matMat.roughness = on ? 0.34 : 0.82;
    this.dirty = true;
  }

  // Fit the shadow map round the model so its edges stay crisp.
  fitLight(r, x = 0, z = 0) {
    r = Math.max(12, Math.min(48, r));
    if (this.lightR && Math.abs(r - this.lightR) < 2 && Math.hypot(x - this.lightX, z - this.lightZ) < 2) return;
    this.lightR = r; this.lightX = x; this.lightZ = z;
    const k = this.key, c = k.shadow.camera;
    k.target.position.set(x, 0, z); k.position.set(x - 34, 72, z + 30);
    c.left = c.bottom = -r * 1.25; c.right = c.top = r * 1.25; c.near = 5; c.far = 190;
    c.updateProjectionMatrix(); k.target.updateMatrixWorld();
    k.shadow.needsUpdate = true;
  }

  resize() {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    this.renderer.setPixelRatio(this.ratio); this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
    this.w = w; this.h = h; this.dirty = true;
    if (this.pad) this.inset(this.pad.top, this.pad.bottom, this.pad.left, this.pad.right);
  }
  // Trade sharpness for speed when frames run long, and back when they do not.
  pace(ms) {
    this.avg = this.avg ? this.avg * 0.95 + ms * 0.05 : ms;
    this.hold = (this.hold || 0) + 1;
    if (this.hold < 50) return;
    if (this.avg > 24 && this.ratio > 0.8) {
      this.ratio = Math.max(0.8, this.ratio * 0.82);
      if (this.raised && this.hold < 300) this.maxRatio = this.ratio;      // tried sharper, too slow: settle here
      this.raised = false; this.hold = 0; this.resize();
    } else if (this.avg < 18 && this.ratio < this.maxRatio && this.hold > 400) { this.ratio = Math.min(this.maxRatio, this.ratio * 1.15); this.raised = true; this.hold = 0; this.resize(); }
  }
  // Centre the picture in the part of the screen the panels leave free.
  inset(top, bottom, left = 0, right = 0) {
    this.pad = { top, bottom, left, right };
    this.camera.setViewOffset(this.w, this.h, (right - left) / 2, (bottom - top) / 2, this.w, this.h);
    this.rig.free = { w: Math.max(0.3, 1 - (left + right) / this.w), h: Math.max(0.3, 1 - (top + bottom) / this.h) };
    this.dirty = true;
  }
  ray(px, py) {
    const n = new THREE.Vector2(px / this.w * 2 - 1, 1 - py / this.h * 2);
    const r = this._rc ||= new THREE.Raycaster();
    r.setFromCamera(n, this.camera);
    return r.ray;
  }
  project(p) { const v = V(p[0], p[1], p[2]).project(this.camera); return { x: (v.x + 1) / 2 * this.w, y: (1 - v.y) / 2 * this.h, front: v.z < 1 }; }
  // How far a box of the build has to slide to lie in the open part of the screen, and how many times too big it is.
  misses(b, below = 0) {
    const p = this.pad || { top: 0, bottom: 0, left: 0, right: 0 }, m = 14, L = p.left + m, R = this.w - p.right - m, T = p.top + m, B = this.h - p.bottom - m - below;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const x of [b.x0, b.x1]) for (const y of [b.y0, b.y1]) for (const z of [b.z0, b.z1]) { const s = this.project([x, y, z]); if (!s.front) return { dx: 0, dy: 0, big: 99 }; x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y); }
    return { dx: x0 < L ? L - x0 : x1 > R ? R - x1 : 0, dy: y0 < T ? T - y0 : y1 > B ? B - y1 : 0, big: Math.max((x1 - x0) / Math.max(60, R - L), (y1 - y0) / Math.max(60, B - T)) };
  }
  rest(b, below = 0) {                                     // the same once the view has come to rest
    const r = this.rig, was = { ...r.now }; Object.assign(r.now, r.goal); r.apply();
    const m = this.misses(b, below); Object.assign(r.now, was); r.apply(); return m;
  }
  shows(b, below = 0) { const m = this.rest(b, below); return !m.dx && !m.dy && m.big <= 1; }
  // Slide the view, and step back if need be, until a box of the build is in the open part of the screen.
  reach(b, below = 0) {
    const r = this.rig, was = { ...r.now };
    for (let k = 0; k < 24; k++) {                         // in small steps: close up, sizes on the screen say little
      Object.assign(r.now, r.goal); r.apply();
      const { dx, dy, big } = this.misses(b, below);
      if (big > 1 && k < 20) { r.zoom(Math.min(1.25, big * 1.03)); r.pan(dx, dy, this.h); continue; }
      if (Math.abs(dx) + Math.abs(dy) < 1) break;
      r.pan(dx, dy, this.h);
    }
    Object.assign(r.now, was); r.apply(); this.dirty = true;
  }
  render() { this.renderer.render(this.scene, this.camera); }
}

// Orbit camera with a little glide.
class Rig {
  constructor(camera) {
    this.cam = camera;
    this.goal = { x: 0, y: 4, z: 0, yaw: 0.62, pitch: 0.5, dist: 62 };
    this.now = { ...this.goal };
    this.lift = 0;                                          // shift the picture up when panels cover the bottom
    this.apply();
  }
  orbit(dx, dy) { this.goal.yaw -= dx * 0.0062; this.goal.pitch = Math.min(1.5, Math.max(-0.12, this.goal.pitch + dy * 0.0055)); }
  pan(dx, dy, h) {
    const g = this.goal, k = 2 * Math.tan(this.cam.fov * Math.PI / 360) * g.dist / h, c = Math.cos(g.yaw), s = Math.sin(g.yaw), up = Math.sin(Math.max(0.15, g.pitch));
    g.x -= dx * k * c + dy * k * s * up; g.z -= -dx * k * s + dy * k * c * up; g.y += dy * k * Math.cos(g.pitch);
    g.y = Math.min(80, Math.max(0, g.y)); g.x = Math.min(60, Math.max(-60, g.x)); g.z = Math.min(60, Math.max(-60, g.z));
  }
  zoom(f) { this.goal.dist = Math.min(Math.max(260, this.goal.dist), Math.max(7, this.goal.dist * f)); }
  frame(b, most = 260) {                                    // b = { x0..z1 } in studs
    const g = this.goal, f = this.free || { w: 1, h: 1 }, t = Math.tan(this.cam.fov * Math.PI / 360);
    const w = b.x1 - b.x0, d = b.z1 - b.z0, h = b.y1 - b.y0, c = Math.abs(Math.cos(g.yaw)), s = Math.abs(Math.sin(g.yaw)), p = Math.max(0.2, g.pitch);
    const wide = w * c + d * s, deep = w * s + d * c, high = h * Math.cos(p) + deep * Math.sin(p);
    Object.assign(g, { x: (b.x0 + b.x1) / 2, y: b.y0 + h * 0.46, z: (b.z0 + b.z1) / 2 });
    g.dist = Math.min(most, Math.max(24, 1.14 * Math.max(high / (2 * t * f.h), wide / (2 * t * this.cam.aspect * f.w)) + deep * 0.45));
  }
  step(dt) {
    const k = 1 - Math.exp(-dt * 14), n = this.now, g = this.goal; let move = 0;
    for (const i in n) { const d = g[i] - n[i]; n[i] += Math.abs(d) < 1e-4 ? d : d * k; move += Math.abs(d); }
    if (move > 1e-3) this.apply();
    return move > 1e-3;
  }
  snap() { Object.assign(this.now, this.goal); this.apply(); }
  apply() {
    const n = this.now, c = Math.cos(n.pitch);
    this.cam.position.set(n.x + n.dist * c * Math.sin(n.yaw), Math.max(0.6, n.y + n.dist * Math.sin(n.pitch)), n.z + n.dist * c * Math.cos(n.yaw));
    this.cam.lookAt(n.x, n.y, n.z);
    this.cam.updateMatrixWorld();
  }
}

// ------------------------------------------------------------------- bricks
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = V(0, 0, 0), _s = V(1, 1, 1), _c = new THREE.Color();
export const tint = COLORS.map(c => new THREE.Color(c.hex));

// Matrix that takes a part's own frame to build coordinates.
export function partMatrix(p, out = new THREE.Matrix4(), phase = 0) {
  const P = PARTS[p.t], [w, d] = footprint(p.t, p.r);
  _q.setFromAxisAngle(V(0, 1, 0), p.r * Math.PI / 2);
  out.compose(V(p.x + w / 2, p.y * PLATE, p.z + d / 2), _q, V(1, 1, 1));
  if (phase) out.multiply(_m.makeRotationY(phase - p.r * Math.PI / 2));
  return out.multiply(_m.makeTranslation(-P.w / 2, 0, -P.d / 2));
}

export class BrickView {
  constructor(scene) {
    this.scene = scene; this.pools = new Map(); this.items = [];
    this.mat = glossy({ roughness: 0.2, metalness: 0, vertexColors: true });
    this.stress = false;
  }
  pool(key, need) {
    let p = this.pools.get(key);
    if (p && p.cap >= need) return p;
    const cap = Math.max(8, Math.ceil(need * 1.5));
    if (p) { this.scene.remove(p.mesh); p.mesh.dispose(); }
    const [t, sub] = key.split('/'), mesh = new THREE.InstancedMesh(shapeOf(t, +sub), this.mat, cap);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3).fill(1), 3);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; mesh.count = 0;
    this.scene.add(mesh);
    p = { mesh, cap }; this.pools.set(key, p);
    return p;
  }
  // One item per rigid element, in the same order as the physics elements.
  layout(parts, phases = null) {
    const count = new Map(); this.items.length = 0;
    for (const p of parts) PARTS[p.t].elements.forEach((e, sub) => {
      const key = p.t + '/' + sub, slot = count.get(key) || 0; count.set(key, slot + 1);
      const yGear = e.gear && e.gear.axis[1] > 0.5;
      const xGear = e.gear && e.gear.kind === 'spur' && Math.abs(e.gear.axis[1]) < 0.5;
      const ph = (yGear || xGear) && phases ? phases.get(this.items.length) || 0 : 0;
      const base = partMatrix(p, new THREE.Matrix4(), yGear ? ph || p.r * Math.PI / 2 : 0);
      if (xGear && ph) {
        const c = e.gear.c;
        base.multiply(_m.makeTranslation(c[0], c[1], c[2]))
          .multiply(_m2.makeRotationX(ph))
          .multiply(_m3.makeTranslation(-c[0], -c[1], -c[2]));
      }
      this.items.push({ key, slot, color: p.c, base, part: p });
    });
    for (const [key, n] of count) this.pool(key, n);
    for (const [key, p] of this.pools) { p.mesh.count = count.get(key) || 0; p.mesh.visible = p.mesh.count > 0; }
    for (const it of this.items) { it.mesh = this.pools.get(it.key).mesh; it.mesh.setMatrixAt(it.slot, it.base); }
    this.recolor();
    for (const p of this.pools.values()) p.mesh.instanceMatrix.needsUpdate = true;
  }
  // Put every piece back exactly where the build has it.
  layoutAgain() { for (const it of this.items) { it.mesh.setMatrixAt(it.slot, it.base); it.mesh.instanceMatrix.needsUpdate = true; } }
  recolor() {
    const pale = _c.set('#cfd3d2');
    for (const it of this.items) it.mesh.setColorAt(it.slot, this.stress ? pale : tint[it.color]);
    for (const p of this.pools.values()) p.mesh.instanceColor.needsUpdate = true;
  }
  setStress(on) { if (this.stress !== on) { this.stress = on; this.recolor(); } }
  // Light up some pieces: colour c, mixed in by k. null puts them back.
  glow(ids, c, k = 0.45) {
    if (!ids && !this.lit) return;
    this.lit = !!ids; const to = ids && _g.set(c);
    for (const it of this.items) { _c.copy(tint[it.color]); if (ids && ids.has(it.part.id)) _c.lerp(to, k); it.mesh.setColorAt(it.slot, _c); }
    for (const p of this.pools.values()) p.mesh.instanceColor.needsUpdate = true;
  }
  // Two outlines can show at once: what the pointer is over, and what is picked.
  outline(ids, color, stage) { this.over ||= new Rim(this.scene, 2, 12); this.over.set(this.items, ids, color, stage); }
  // `hidden`: those of them that stand behind others; they show through as a tint.
  mark(ids, color, stage, hidden = null) { this.picked ||= new Rim(this.scene, 1, 6); this.picked.set(this.items, ids, color, stage, hidden); }
  refit(stage) { this.over?.fit(stage); this.picked?.fit(stage); }
  // What can be seen from here: draws every part small, each in a colour of its
  // own, and returns which part shows at each pixel (0 = none, else place + 1).
  sight(stage, k = 0.5) {
    const W = Math.max(1, Math.round(stage.w * k)), H = Math.max(1, Math.round(stage.h * k)), R = stage.renderer, scene = new THREE.Scene(), of = new Map(), nth = new Map();
    const mat = this.idMat ||= new THREE.MeshBasicMaterial({ toneMapped: false, fog: false });
    for (const p of this.pools.values()) if (p.mesh.count) {
      const m = new THREE.InstancedMesh(p.mesh.geometry, mat, p.mesh.count); m.instanceMatrix = p.mesh.instanceMatrix; m.frustumCulled = false;
      m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(p.mesh.count * 3), 3); of.set(p.mesh, m); scene.add(m);
    }
    for (const it of this.items) {
      if (!nth.has(it.part.id)) nth.set(it.part.id, nth.size + 1);
      const n = nth.get(it.part.id); of.get(it.mesh).instanceColor.setXYZ(it.slot, (n & 255) / 255, ((n >> 8) & 255) / 255, 0);
    }
    const rt = new THREE.WebGLRenderTarget(W, H, { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }), px = new Uint8Array(W * H * 4), at = new Uint16Array(W * H);
    const old = R.getRenderTarget(), alpha = R.getClearAlpha(), col = R.getClearColor(new THREE.Color());
    R.setRenderTarget(rt); R.setClearColor(0, 0); R.clear(); R.render(scene, stage.camera); R.readRenderTargetPixels(rt, 0, 0, W, H, px);
    R.setRenderTarget(old); R.setClearColor(col, alpha); rt.dispose();
    for (const m of of.values()) { m.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(16), 16); m.dispose(); }   // the places belong to the real bricks
    for (let y = 0; y < H; y++) for (let x = 0, a = y * W, b = (H - 1 - y) * W * 4; x < W; x++, a++, b += 4) if (px[b + 3]) at[a] = px[b] | px[b + 1] << 8;
    return { W, H, k, at, ids: [...nth.keys()] };
  }
  // Shift pieces up a little (landing animation) or take them off the table.
  nudge(ids, dy) {
    for (const it of this.items) if (ids.has(it.part.id)) {
      it.mesh.setMatrixAt(it.slot, dy === null ? _hide : _m3.makeTranslation(0, dy, 0).multiply(it.base)); it.mesh.instanceMatrix.needsUpdate = true;
    }
  }
  // Follow the physics bodies, blending between the last two steps.
  follow(sim) {
    const a = sim.alpha;
    for (const rec of sim.recs) {
      if (rec.prop || !rec.els.length) continue;
      if (rec.asleep && rec.drawn > 2 && !rec.ground) continue;
      rec.drawn = rec.asleep ? (rec.drawn || 0) + 1 : 0;
      bodyMatrix(rec, a, _m2);
      for (const e of rec.els) {
        const it = this.items[e.i];
        it.mesh.setMatrixAt(it.slot, rec.gone ? _hide : _m3.multiplyMatrices(_m2, it.base));
        it.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }
}
const _g = new THREE.Color(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4(), _hide = new THREE.Matrix4().makeScale(0, 0, 0), _q2 = new THREE.Quaternion();
export function bodyMatrix(rec, a, out) {
  const p = rec.prevPos, q = rec.pos;
  _p.set(p.x + (q.x - p.x) * a, p.y + (q.y - p.y) * a, p.z + (q.z - p.z) * a);
  _q.set(rec.prevQuat.x, rec.prevQuat.y, rec.prevQuat.z, rec.prevQuat.w); _q2.set(rec.quat.x, rec.quat.y, rec.quat.z, rec.quat.w);
  return out.compose(_p, _q.slerp(_q2, a), _s);
}

// A line round some pieces: mark where they show on screen, then draw them again
// a few pixels fatter everywhere else, dark first and the colour on top.
class Rim {
  constructor(scene, ref, order) {
    this.scene = scene; this.order = order; this.meshes = [];
    this.mats = [0, 1, 2].map(k => {
      const m = new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, depthWrite: false, colorWrite: k > 0, stencilWrite: true, stencilRef: ref, stencilFunc: k ? THREE.NotEqualStencilFunc : THREE.AlwaysStencilFunc, stencilZPass: k ? THREE.KeepStencilOp : THREE.ReplaceStencilOp });
      m.userData.w = { value: 0.004 };
      m.onBeforeCompile = s => { s.uniforms.uGrow = m.userData.w; s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nuniform float uGrow;').replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed += normal * uGrow;'); };
      return m;
    });
    this.mats[1].color.set('#10191c');
    // pieces hidden behind others show through as a flat tint
    this.xray = new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.45, depthWrite: false, depthFunc: THREE.GreaterDepth, stencilWrite: true, stencilRef: ref, stencilFunc: THREE.NotEqualStencilFunc, stencilZPass: THREE.ReplaceStencilOp });
  }
  set(items, ids, color, stage, hidden = null) {
    for (const m of this.meshes) { this.scene.remove(m); m.dispose(); }
    this.meshes = [];
    if (!ids || !ids.size) return;
    this.mats[2].color.set(color); this.xray.color.set(color); this.fit(stage);
    this.lay(items, ids, this.mats, this.order);
    if (hidden?.size) this.lay(items, hidden, [this.xray], this.order + 3);
  }
  lay(items, ids, mats, order) {
    const by = new Map();
    for (const it of items) if (ids.has(it.part.id)) { if (!by.has(it.key)) by.set(it.key, []); by.get(it.key).push(it.base); }
    for (const [key, list] of by) {
      const [t, sub] = key.split('/'), at = new THREE.InstancedBufferAttribute(new Float32Array(16 * list.length), 16);
      list.forEach((b, i) => b.toArray(at.array, 16 * i));
      mats.forEach((mat, k) => {
        const m = new THREE.InstancedMesh(shapeOf(t, +sub), mat, list.length);
        m.instanceMatrix = at; m.frustumCulled = false; m.renderOrder = order + k; this.scene.add(m); this.meshes.push(m);
      });
    }
  }
  // Same width on screen at any distance.
  fit(stage) {
    if (!this.meshes.length && !stage) return;
    const px = 2 * Math.tan(stage.camera.fov * Math.PI / 360) * stage.rig.now.dist / stage.h;
    this.mats[1].userData.w.value = Math.min(0.5, 5 * px); this.mats[2].userData.w.value = Math.min(0.3, 3 * px);
  }
}

// Coloured seams at every stud connection, green to red as they strain.
export class SeamView {
  constructor(scene) {
    this.scene = scene; this.mesh = null; this.on = false;
    const m = this.mat = new THREE.MeshBasicMaterial({ toneMapped: false });
    this.ghost = new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.28, depthTest: false, depthWrite: false });
    this.ramp = [[0, '#12a150'], [0.35, '#7ec91c'], [0.6, '#ffc800'], [0.8, '#ff7a00'], [1, '#e60f1e']].map(([t, h]) => [t, new THREE.Color(h)]);
    void m;
  }
  color(v, out) {
    const R = this.ramp; v = Math.min(1, Math.max(0, v));
    for (let i = 1; i < R.length; i++) if (v <= R[i][0]) return out.lerpColors(R[i - 1][1], R[i][1], (v - R[i - 1][0]) / (R[i][0] - R[i - 1][0]));
    return out.copy(R[R.length - 1][1]);
  }
  show(sim, on) {
    this.hide();
    this.on = on;
    if (!on || !sim) return;
    const n = Math.max(1, sim.bonds.length), g = new THREE.BoxGeometry(1, 1, 1);
    const make = (mat, order) => { const k = new THREE.InstancedMesh(g, mat, n); k.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3); k.frustumCulled = false; k.renderOrder = order; this.scene.add(k); return k; };
    this.mesh = make(this.mat, 0); this.xray = make(this.ghost, 5);
  }
  hide() { for (const k of ['mesh', 'xray']) if (this[k]) { this.scene.remove(this[k]); this[k].geometry.dispose(); this[k].dispose(); this[k] = null; } }
  update(sim) {
    if (!this.mesh) return;
    const a = sim.alpha, E = sim.elements; let rec = null;
    sim.bonds.forEach((b, i) => {
      const r = E[b.b].rec;
      if (!b.alive || r.gone) { this.mesh.setMatrixAt(i, _hide); this.xray.setMatrixAt(i, _hide); return; }
      if (r !== rec) { rec = r; bodyMatrix(r, a, _m2); }
      const v = Math.min(1, b.vis), pt = b.boxP || b.p;
      if (b.technic) {
        const s = 0.44 + 0.16 * v;
        _m3.makeScale(s, s, s).setPosition(pt[0], pt[1], pt[2]).premultiply(_m2);
      } else {
        const h = 0.1 + 0.12 * v;
        _m3.makeScale(b.w + 0.05, h, b.d + 0.05).setPosition(pt[0], pt[1], pt[2]).premultiply(_m2);
      }
      this.mesh.setMatrixAt(i, _m3);
      if (v > 0.25) this.xray.setMatrixAt(i, _m3); else this.xray.setMatrixAt(i, _hide);
      this.color(v, _c); this.mesh.setColorAt(i, _c); this.xray.setColorAt(i, _c);
    });
    for (const k of [this.mesh, this.xray]) { k.instanceMatrix.needsUpdate = true; k.instanceColor.needsUpdate = true; }
  }
}

// ------------------------------------------------------------ preview piece
export class Ghost {
  constructor(scene) {
    this.group = new THREE.Group(); this.group.visible = false; scene.add(this.group);
    this.fill = new THREE.MeshStandardMaterial({ roughness: 0.4, vertexColors: true, transparent: true, opacity: 0.72, depthWrite: true });
    this.first = new THREE.MeshBasicMaterial({ colorWrite: false });      // laid down before the tint, so only the outside shows
    this.line = new THREE.LineBasicMaterial({ toneMapped: false, transparent: true, opacity: 0.95 });
    // Reusable golden halo rings highlighting live gear-mesh contact points
    this.ringGroup = new THREE.Group(); this.ringGroup.visible = false; scene.add(this.ringGroup);
    const rg = new THREE.TorusGeometry(0.42, 0.055, 10, 28);
    const rm = new THREE.MeshBasicMaterial({ color: '#ffb800', toneMapped: false, transparent: true, opacity: 0.92, depthTest: false });
    this.rings = Array.from({ length: 4 }, () => { const m = new THREE.Mesh(rg, rm); m.renderOrder = 8; m.visible = false; this.ringGroup.add(m); return m; });
    this.key = '';
  }
  set(parts, ok, snap = null) {
    if (!parts || !parts.length) { this.hide(); return; }
    const key = parts.map(p => p.t + p.r + ',' + (p.x - parts[0].x) + ',' + (p.y - parts[0].y) + ',' + (p.z - parts[0].z)).join(';');
    if (key !== this.key) {
      this.key = key;
      for (const c of [...this.group.children]) { this.group.remove(c); if (c.isLineSegments) c.geometry.dispose(); else c.dispose(); }
      const o = parts[0], by = new Map();
      for (const p of parts) {
        const M = partMatrix({ ...p, x: p.x - o.x, y: p.y - o.y, z: p.z - o.z });
        PARTS[p.t].elements.forEach((e, sub) => {
          const k = p.t + '/' + sub; if (!by.has(k)) by.set(k, []); by.get(k).push(M);
          if (parts.length < 2 || (parts.length < 60 && e.shapes[0].k !== 'hull')) for (const s of e.space) {
            let geom, c;
            if (s.k === 'disc') {
              geom = new THREE.CylinderGeometry(s.r, s.r, (s.y1 - s.y0) * PLATE + 0.04, 32);
              c = [s.c[0], (s.y0 + s.y1) / 2 * PLATE, s.c[1]];
            } else if (s.k === 'discX') {
              geom = new THREE.CylinderGeometry(s.r, s.r, s.hx * 2 + 0.04, 28);
              geom.rotateZ(Math.PI / 2);
              c = [s.c[0], s.c[1], s.c[2]];
            } else if (s.k === 'discZ') {
              geom = new THREE.CylinderGeometry(s.r, s.r, s.hx * 2 + 0.04, 28);
              geom.rotateX(Math.PI / 2);
              c = [s.c[0], s.c[1], s.c[2]];
            } else {
              geom = new THREE.BoxGeometry(s.b[0] - s.a[0] + 0.04, (s.b[1] - s.a[1]) * PLATE + 0.04, s.b[2] - s.a[2] + 0.04);
              c = [0, 1, 2].map(i => (s.a[i] + s.b[i]) / 2 * (i === 1 ? PLATE : 1));
            }
            const g = new THREE.EdgesGeometry(geom, 30); geom.dispose();
            const l = new THREE.LineSegments(g, this.line);
            l.matrixAutoUpdate = false; l.matrix.multiplyMatrices(M, new THREE.Matrix4().makeTranslation(c[0], c[1], c[2])); this.group.add(l);
          }
        });
      }
      for (const [k, list] of by) {
        const [t, sub] = k.split('/');
        for (const mat of [this.first, this.fill]) { const m = new THREE.InstancedMesh(shapeOf(t, +sub), mat, list.length); list.forEach((M, i) => m.setMatrixAt(i, M)); m.frustumCulled = false; m.renderOrder = 3; this.group.add(m); }
      }
    }
    this.group.position.set(parts[0].x, parts[0].y * PLATE, parts[0].z);
    this.fill.color.set(ok ? '#2fd06a' : '#ff3b30'); this.fill.emissive.set(ok ? '#0a5a26' : '#6b0d08');
    this.line.color.set(ok ? '#0fae4b' : '#e0140a');
    this.group.visible = true;
    const ms = ok && snap?.meshes?.length ? snap.meshes : null;
    this.ringGroup.visible = !!ms;
    this.rings.forEach((ring, i) => {
      if (!ms || i >= ms.length) { ring.visible = false; return; }
      const m = ms[i], ax = m.axis || [0, 0, 1];
      ring.position.set(m.p[0], m.p[1], m.p[2]);
      ring.quaternion.setFromUnitVectors(V(0, 0, 1), V(ax[0], ax[1], ax[2]).normalize());
      ring.visible = true;
    });
  }
  hide() { this.group.visible = false; this.ringGroup.visible = false; }
}

// Small pictures of parts for the tray, and of saved builds.
export function thumbnailer(stage) {
  const scene = new THREE.Scene(); scene.environment = stage.scene.environment; scene.environmentIntensity = 0.75;
  const key = new THREE.DirectionalLight('#fff6ea', 2.2); key.position.set(-3, 8, 5); scene.add(key, new THREE.HemisphereLight('#fff', '#d9c7b8', 0.7));
  const cam = new THREE.PerspectiveCamera(24, 1, 0.1, 800), mat = new THREE.MeshStandardMaterial({ roughness: 0.3, vertexColors: true });
  const mats = tint.map(c => { const m = mat.clone(); m.color = c; return m; });
  return function draw(parts, canvas, W, H, yaw = 0.6, pitch = 0.5, even = 0) {
    const g = new THREE.Group(), box = new THREE.Box3(), b = new THREE.Box3();
    for (const p of parts) {
      const M = partMatrix(p);
      PARTS[p.t].elements.forEach((e, sub) => { const s = shapeOf(p.t, sub), m = new THREE.Mesh(s, mats[p.c]); m.matrixAutoUpdate = false; m.matrix.copy(M); g.add(m); box.union(b.copy(s.boundingBox).applyMatrix4(M)); });
    }
    scene.add(g);
    // stand just far enough back for every corner of the box to be in the picture
    const c = box.getCenter(V(0, 0, 0)), n = V(Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)), t = Math.tan(cam.fov * Math.PI / 360);
    const right = V(Math.cos(yaw), 0, -Math.sin(yaw)), up = V(0, 0, 0).crossVectors(n, right), q = V(0, 0, 0); let dist = 1;
    for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) { q.set(x, y, z).sub(c); dist = Math.max(dist, q.dot(n) + 1.08 * Math.max(Math.abs(q.dot(right)) / (t * W / H), Math.abs(q.dot(up)) / t)); }
    if (even) dist = Math.max(dist, dist ** (1 - even) * 28 ** even);   // small parts look smaller in the tray
    cam.aspect = W / H; cam.updateProjectionMatrix(); cam.position.copy(c).addScaledVector(n, dist); cam.lookAt(c);
    const R = stage.renderer, rt = new THREE.WebGLRenderTarget(W, H, { samples: 4 });
    const old = R.getRenderTarget(), alpha = R.getClearAlpha(), col = R.getClearColor(new THREE.Color());
    R.setRenderTarget(rt); R.setClearColor(0, 0); R.clear(); R.render(scene, cam);
    const px = new Uint8Array(W * H * 4); R.readRenderTargetPixels(rt, 0, 0, W, H, px);
    R.setRenderTarget(old); R.setClearColor(col, alpha); rt.dispose(); scene.remove(g);
    canvas.width = W; canvas.height = H;
    const x = canvas.getContext('2d'), im = x.createImageData(W, H);
    for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) {       // flip, undo premultiply, encode
      const s = ((H - 1 - y) * W + i) * 4, d = (y * W + i) * 4, a = px[s + 3];
      for (let k = 0; k < 3; k++) { const v = a ? Math.min(1, px[s + k] / a) : 0; im.data[d + k] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); }
      im.data[d + 3] = a;
    }
    x.putImageData(im, 0, 0);
  };
}
