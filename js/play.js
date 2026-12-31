// Play mode: the running physics, the hand, weights, cannon, quake and drops.
import * as THREE from 'three';
import { Sim, world, corners } from './sim.js';
import { GRAVITY } from './parts.js';
import { bodyMatrix } from './scene.js';
import { weightShape } from './shapes.js';
import * as audio from './audio.js';

export const WEIGHTS = [5, 10, 20, 50, 100, 500];
const SKY = 400;                                          // above anything that can be built
const CM = 1.25;                                           // studs in a centimetre
const weightSize = g => { const r = Math.cbrt(0.235 * g / (1.3 * Math.PI)); return { r, h: 1.3 * r }; };

export class Play {
  constructor({ stage, view, seams, editor, state, ui }) {
    Object.assign(this, { stage, view, seams, editor, state, ui });
    this.sim = null; this.paused = false;
    const s = stage.scene;
    this.brass = new THREE.MeshStandardMaterial({ color: '#c8922e', roughness: 0.28, metalness: 0.75, vertexColors: true });
    this.iron = new THREE.MeshStandardMaterial({ color: '#30343c', roughness: 0.42, metalness: 0.55 });
    this.sphere = new THREE.SphereGeometry(1, 40, 24);
    this.props = new Map(); this.shapes = new Map(); this.labels = new Map();
    const band = this.band = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 1, 10), new THREE.MeshBasicMaterial({ toneMapped: false, depthTest: false, transparent: true }));
    const tip = this.tip = new THREE.Mesh(new THREE.SphereGeometry(0.24, 16, 12), band.material);
    band.renderOrder = tip.renderOrder = 9; band.visible = tip.visible = false; s.add(band, tip);
    this.plane = new THREE.Plane(); this.hud = 0; this.lifted = null;
  }

  // ------------------------------------------------------------- run control
  start() {
    this.stop();
    const parts = this.editor.parts, sim = this.sim = new Sim({ parts, base: this.editor.base }, { grip: this.state.grip });
    sim.timeScale = this.state.speed;
    this.paused = false; this.breaks = 0;
    sim.onBreak = n => { audio.crack(n); this.busy = 1; };
    sim.onGearSkip = () => { audio.gearSkip(); };
    sim.onImpact = (f, a, b) => {
      if (f < 0.35) return;
      const ma = a?.material || 'plastic', mb = b?.material || 'plastic';
      const mat = (ma === 'brass' || mb === 'brass') ? 'brass'
        : (ma === 'iron' || mb === 'iron') ? 'iron'
        : (ma === 'rubber' || mb === 'rubber') ? 'rubber' : 'plastic';
      const mass = Math.min(a?.rec?.ground ? Infinity : (a?.rec?.mass || 6), b?.rec?.ground ? Infinity : (b?.rec?.mass || 6));
      audio.knock(f, mat, Number.isFinite(mass) ? mass : 6);
    };
    this.seams.show(sim, this.state.stress); this.view.setStress(this.state.stress);
    this.seams.update(sim); this.showHud(true);
  }
  stop() {
    this.release(); audio.quake(0);
    for (const m of this.props.values()) this.stage.scene.remove(m);
    this.props.clear();
    if (this.sim) { this.sim.dispose(); this.sim = null; }
    this.seams.hide(); this.view.setStress(false); this.stage.table.position.set(0, 0, 0);
    this.lifted = null; this.hold = 0; this.lookBack(); this.ui.tag(null); this.ui.diffHud(null);
  }
  reset() { const p = this.paused; this.start(); this.paused = p; this.view.layoutAgain(); this.stage.dirty = true; }
  setPaused(on) { this.paused = on; if (on) { this.release(); audio.quake(0); } }
  stepOnce() {
    if (!this.sim || this.lifted) return;
    if (!this.paused) this.setPaused(true);
    this.sim.advance(1 / 60); this.sim.relax(1 / 60);
    this.view.follow(this.sim); this.drawProps();
    if (this.state.stress) this.seams.update(this.sim);
    const g = this.sim.ground; this.stage.table.position.set(g.pos.x, g.pos.y, g.pos.z);
    this.showHud(); this.stage.dirty = true;
  }
  clearProps() {
    if (!this.sim) return 0;
    const n = this.sim.clearProps();
    if (n) { this.drawProps(); this.stage.dirty = true; this.ui.context(); audio.tick(); }
    return n;
  }
  setSpeed(k) { this.state.speed = k; if (this.sim) this.sim.timeScale = k; }
  setGrip(v) { this.state.grip = v; if (this.sim) { this.sim.grip = v; this.wakeAll(); } }
  wakeAll() { for (const r of this.sim.recs) if (!r.ground && r.rb.isSleeping()) r.rb.wakeUp(); }
  setStress(on) { this.state.stress = on; if (this.sim) { this.seams.show(this.sim, on); this.seams.update(this.sim); this.view.setStress(on); } this.stage.dirty = true; }

  // ------------------------------------------------------------------- tools
  hit(at) { const r = this.stage.ray(at.x, at.y); return this.sim.raycast(r.origin, r.direction); }
  down(at) {
    if (!this.sim) return false;
    const h = this.hit(at), t = this.state.play;
    if (!h) return false;
    const loose = h.inf.el >= 0 || h.inf.rec.prop;
    if (t === 'grab' && loose) {
      if (this.paused) { this.ui.say('Paused. Press play to pull things'); return false; }
      if (!this.sim.startGrab(h.inf, h.point)) return false;
      this.plane.setFromNormalAndCoplanarPoint(this.stage.camera.getWorldDirection(new THREE.Vector3()).negate(), new THREE.Vector3(h.point.x, h.point.y, h.point.z));
      return true;
    }
    if (t === 'drop' && h.inf.el >= 0) { this.raise(h.inf.el, at); return true; }
    return false;
  }
  drag(at) {
    if (this.lifted) {
      this.setHeight(this.lifted.h0 + (this.lifted.y0 - at.y) / this.lifted.px); return;
    }
    const g = this.sim?.grab; if (!g) return;
    const p = this.stage.ray(at.x, at.y).intersectPlane(this.plane, new THREE.Vector3());
    if (p) { g.target.x = Math.max(-150, Math.min(150, p.x)); g.target.y = Math.max(0.15, Math.min(200, p.y)); g.target.z = Math.max(-150, Math.min(150, p.z)); }
    this.finger = at;
  }
  up() {
    // a quick press still shows the model up there for a moment
    if (this.lifted) { const t = (performance.now() - this.lifted.at) / 1000; if (t < 0.35) this.hold = 0.35 - t; else this.letGo(); }
    this.release();
  }
  // A second finger came down: that was the start of a pinch, not a drop.
  abort() {
    if (this.lifted) { this.sim.putBack(this.lifted.recs); this.lifted = null; this.hold = 0; this.lookBack(); }
    this.release();
  }
  release() { this.sim?.endGrab(); if (this.band) this.band.visible = this.tip.visible = false; this.ui.tag(null); this.stage.dirty = true; }
  hover() { /* nothing to preview while playing */ }
  leave() { /* nothing to put away */ }

  tap(at) {
    if (!this.sim) return;
    const t = this.state.play, h = this.hit(at);
    if (!h) {
      const last = this.emptyTap; this.emptyTap = at;
      if (last && at.t - last.t < 360 && Math.hypot(at.x - last.x, at.y - last.y) < 24) { this.ui.app.frameAll(); this.emptyTap = null; audio.tick(); }
      return;
    }
    this.emptyTap = null;
    this.at = at;
    if (t === 'weight') this.addWeight(h);
    else if (t === 'cannon') this.fire(h);
    else if (t === 'drop') { if (h.inf.el < 0) this.ui.say('Tap a model to lift it'); else { this.raise(h.inf.el, null); this.hold = 0.35; } }
    this.stage.dirty = true;
  }
  addWeight(h) {
    const g = this.state.weight, s = weightSize(g), p = { ...h.point }, rec = h.inf.rec;
    if (rec.prop?.kind === 'weight') {                     // stack neatly on another weight
      const top = world(rec, [0, rec.prop.size.h / 2, 0]), c = world(rec, [0, 0, 0]);
      if (top[1] - c[1] > rec.prop.size.h * 0.45) { p.x = top[0]; p.y = top[1]; p.z = top[2]; }
    } else if (h.inf.el >= 0) this.seat(p, h, s.r);
    const gap = this.state.dropHeight * CM + 0.03;
    this.makeRoom(p, s, gap);
    this.sim.addProp('weight', s, g, { x: p.x, y: p.y + s.h / 2 + gap, z: p.z });
    this.ui.context();
    audio.tick();
  }
  // Height of the first thing straight below a point; -Infinity from inside a brick.
  below(x, y, z) { const q = this.sim.raycast({ x, y, z }, { x: 0, y: -1, z: 0 }, 600); return q && q.t > 1e-6 && (q.inf.el >= 0 || q.inf.rec.prop) ? q.point.y : -Infinity; }
  // Find the flat top nearest the tap and centre the weight on what is there,
  // so it does not slide off a narrow beam. A tap on a side means the top above.
  seat(p, h, r) {
    const d = this.look(), y = h.point.y;
    let from = y + 9;
    const top0 = this.below(p.x - d.x * 0.02, y + 0.05, p.z - d.z * 0.02) > y - 0.05 && this.below(p.x, y + 0.05, p.z) > y - 0.05;
    if (top0) {                                            // look only as far up as it is open
      const q = this.sim.raycast({ x: p.x, y: y + 0.05, z: p.z }, { x: 0, y: 1, z: 0 }, 9);
      if (q) from = Math.max(y + 0.06, y + 0.04 + q.t);
    } else {
      p.x += d.x * 0.5; p.z += d.z * 0.5;
      if (this.below(p.x, from, p.z) === -Infinity) from = SKY;       // still inside the wall up there
    }
    this.rest(p, r, from);
  }
  rest(p, r, from) {
    for (let pass = 0; pass < 4; pass++) {
      const seen = [];
      for (let i = -3; i <= 3; i++) for (let k = -3; k <= 3; k++) if (i * i + k * k <= 10) seen.push([p.x + i * r / 3.1, p.z + k * r / 3.1, this.below(p.x + i * r / 3.1, from, p.z + k * r / 3.1)]);
      const top = Math.max(...seen.map(q => q[2])); if (top === -Infinity) return;
      const on = seen.filter(q => q[2] > top - 0.25);
      p.x = on.reduce((a, q) => a + q[0], 0) / on.length; p.z = on.reduce((a, q) => a + q[1], 0) / on.length; p.y = top;
    }
  }
  // Which way the viewer looks, along the table.
  look() { const d = this.stage.camera.getWorldDirection(new THREE.Vector3()), l = Math.hypot(d.x, d.z) || 1; return { x: d.x / l, z: d.z / l }; }
  // Never start a weight inside a brick: slide it toward the viewer while there
  // is still something under its middle, and failing that set it on top of it all.
  makeRoom(p, s, gap) {
    const d = this.look(), free = (x, y, z) => this.sim.roomFor(x, y + gap + 0.25 + (s.h - 0.3) / 2, z, s.r, s.h - 0.3);
    const flat = p.y < 0.4;                                // on the table there is always something under it
    for (let k = 0; k < (flat ? 24 : 12); k++) {
      const x = p.x - d.x * k * 0.5, z = p.z - d.z * k * 0.5;
      if (k && !flat && this.below(x, p.y + 0.3, z) < p.y - 0.3) break;
      if (free(x, p.y, z)) { p.x = x; p.z = z; return; }
    }
    this.rest(p, s.r, SKY);
  }
  fire(h) {
    const v = this.state.power * 125, r = 1.5, cam = this.stage.camera, to = h.point;
    const back = cam.position.clone().sub(to), far = back.length(); back.normalize();
    let run = Math.min(far - 2, Math.max(8, v * 0.1), 70), from;
    for (;; run += 1.5) {                                   // never start inside a brick
      from = back.clone().multiplyScalar(run).add(to); from.y = Math.max(r + (this.editor.base ? 0.35 : 0.1), from.y);
      if (run > far - 2 || this.sim.roomFor(from.x, from.y, from.z, r, 2 * r - 0.1)) break;
    }
    const d = new THREE.Vector3().subVectors(to, from), time = d.length() / v;
    d.divideScalar(time); d.y += GRAVITY * time / 2;
    this.sim.addProp('ball', { r }, 57, { x: from.x, y: from.y, z: from.z }, { x: d.x, y: d.y, z: d.z });
    this.ui.context();
    audio.cannon();
  }
  shake() { if (this.sim && !this.paused) this.sim.quake(this.state.quake, 4); }

  // Lift a whole model, hold it while the pointer is down, let it fall.
  raise(el, at) {
    const h = this.state.height * CM, recs = this.sim.lift(el, h); if (!recs) return;
    const rig = this.stage.rig;
    if (!this.eye) { const { x, y, z, dist } = rig.goal; this.eye = { x, y, z, dist }; }       // where to look again once it is down
    this.eyeIn = 0;
    const one = Math.abs(this.stage.project([rig.now.x, 0, rig.now.z]).y - this.stage.project([rig.now.x, 1, rig.now.z]).y);
    this.lifted = { recs, h, h0: h, y0: at ? at.y : 0, at: performance.now(), px: Math.max(1.2, Math.min(one, this.stage.h * 0.5 / (100 * CM))) };
    audio.unsnap(); this.stage.dirty = true; this.frameLift();
  }
  setHeight(h) {
    h = Math.max(2 * CM, Math.min(100 * CM, h)); const L = this.lifted, dy = h - L.h;
    for (const r of L.recs) { r.pos.y += dy; r.prevPos.y = r.pos.y; r.rb.setTranslation(r.pos, true); }
    L.h = h; this.state.height = Math.round(h / CM); this.stage.dirty = true;
    this.ui.heightChanged(); this.frameLift();
  }
  // Step back until the table and the top of the lifted model are both in view.
  frameLift() {
    const rig = this.stage.rig, b = this.bounds(this.lifted.recs), e = this.eye;
    rig.frame({ ...b, y0: 0, y1: b.y1 + 2 }, 620);
    if (rig.goal.dist < e.dist) Object.assign(rig.goal, e);
  }
  // The box round some bodies, or round what is still together on the table.
  bounds(recs = null) {
    const box = { x0: Infinity, x1: -Infinity, y0: 0, y1: 1, z0: Infinity, z1: -Infinity }, all = !recs;
    if (all) recs = this.sim.recs.filter(r => r.els.length && !r.gone);
    const one = r => { const b = [Infinity, -Infinity, 0, Infinity, -Infinity]; for (const e of r.els) for (const c of corners(e)) { const p = world(r, c); b[0] = Math.min(b[0], p[0]); b[1] = Math.max(b[1], p[0]); b[2] = Math.max(b[2], p[1]); b[3] = Math.min(b[3], p[2]); b[4] = Math.max(b[4], p[2]); } return b; };
    const list = recs.filter(r => r.els.length).map(r => ({ n: r.els.length, b: one(r) })).sort((p, q) => q.n - p.n);
    if (!list.length) return this.editor.bounds();
    const m = list[0].b, cx = (m[0] + m[1]) / 2, cz = (m[3] + m[4]) / 2;
    for (const { b } of list) {
      if (all && Math.hypot((b[0] + b[1]) / 2 - cx, (b[3] + b[4]) / 2 - cz) > 45) continue;     // rolled away
      box.x0 = Math.min(box.x0, b[0]); box.x1 = Math.max(box.x1, b[1]); box.y1 = Math.max(box.y1, b[2]); box.z0 = Math.min(box.z0, b[3]); box.z1 = Math.max(box.z1, b[4]);
    }
    return box;
  }
  letGo() {
    const L = this.lifted; this.lifted = null; this.ui.tag(null);
    if (L) this.eyeIn = Math.sqrt(2 * L.h / GRAVITY) + 0.3;  // watch it land first
  }
  lookBack() { if (this.eye) { Object.assign(this.stage.rig.goal, this.eye); this.eye = null; } this.eyeIn = 0; }
  dropAll() {
    if (!this.sim || !this.sim.elements.length) return;
    let best = null; for (const r of this.sim.recs) if (!r.prop && r.els.length && (!best || r.els.length > best.els.length)) best = r;
    if (best) { this.raise(best.els[0].i, null); this.hold = 0.35; }
  }

  // ------------------------------------------------------------------ a frame
  frame(dt) {
    const sim = this.sim; if (!sim) return false;
    let live = false;
    if (this.hold > 0) { this.hold -= dt; if (this.hold <= 0) this.letGo(); live = true; }
    if (!this.paused && !this.lifted) {
      sim.advance(dt); sim.relax(dt * this.state.speed);
      live = sim.recs.some(r => !r.ground && !r.asleep && !r.gone) || sim.quakeAmp > 0 || !!sim.grab;
      audio.quake(sim.quakeAmp);
      if (this.eyeIn > 0 && (this.eyeIn -= dt * this.state.speed) <= 0) this.lookBack();
    }
    if (live) this.still = 0; else this.still = (this.still || 0) + 1;
    if (this.still < 20 || this.stage.dirty) {
      this.view.follow(sim); this.drawProps(); if (this.state.stress) this.seams.update(sim);
      const g = sim.ground; this.stage.table.position.set(g.pos.x, g.pos.y, g.pos.z);
      live = true;
    }
    this.drawHand();
    if ((this.hud += dt) > 0.12) this.showHud();
    return live;
  }
  drawProps() {
    const sim = this.sim, a = sim.alpha, seen = new Set(sim.props);
    for (const [r, m] of this.props) if (!seen.has(r)) { this.stage.scene.remove(m); this.props.delete(r); }
    for (const r of sim.props) {
      let m = this.props.get(r);
      if (!m) {
        const { kind, size, mass } = r.prop;
        if (kind === 'ball') { m = new THREE.Mesh(this.sphere, this.iron); m.userData.s = size.r; }
        else {
          if (!this.shapes.has(mass)) this.shapes.set(mass, weightShape(size.r, size.h));
          m = new THREE.Mesh(this.shapes.get(mass), this.brass); m.userData.s = 1; m.add(this.label(mass, size));
        }
        m.castShadow = m.receiveShadow = true; m.matrixAutoUpdate = false; this.stage.scene.add(m); this.props.set(r, m);
      }
      m.visible = !r.gone; bodyMatrix(r, a, m.matrix); if (m.userData.s !== 1) m.matrix.multiply(_s.makeScale(m.userData.s, m.userData.s, m.userData.s));
      m.matrixWorldNeedsUpdate = true;
    }
  }
  // The mass in big figures wrapped round the weight.
  label(mass, { r, h }) {
    let k = this.labels.get(mass);
    if (!k) {
      const c = document.createElement('canvas'); c.width = 1024; c.height = 128; const x = c.getContext('2d');
      x.font = '700 84px Rubik, system-ui, sans-serif'; x.fillStyle = '#3b2404'; x.textAlign = 'center'; x.textBaseline = 'middle';
      for (let i = 0; i < 3; i++) x.fillText(mass + ' g', (i + 0.5) * 1024 / 3, 66);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      const band = 2 * Math.PI * r / 8;
      k = { g: new THREE.CylinderGeometry(r * 1.004, r * 1.004, Math.min(h * 0.6, band), 48, 1, true), m: new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: 0.6, metalness: 0.2, depthWrite: false }) };
      this.labels.set(mass, k);
    }
    const m = new THREE.Mesh(k.g, k.m); m.position.y = -h * 0.15; return m;
  }
  drawHand() {
    const g = this.sim.grab, L = this.lifted;
    if (L) { const s = this.stage.project([L.recs[0].pos.x + L.recs[0].com[0], L.h, L.recs[0].pos.z + L.recs[0].com[2]]); this.ui.tag(`${Math.round(L.h / CM)} cm`, s.x + 60, s.y, ''); return; }
    if (!g || !g.at) { if (this.band.visible) this.release(); return; }
    const a = _a.set(...g.at), b = _b.set(g.target.x, g.target.y, g.target.z), len = a.distanceTo(b);
    this.band.visible = len > 0.05; this.tip.visible = true;
    this.band.position.copy(a).add(b).multiplyScalar(0.5); this.band.scale.set(1, len, 1);
    this.band.quaternion.setFromUnitVectors(_y, b.clone().sub(a).normalize());
    this.tip.position.copy(a);
    this.seams.color(g.force / 8, this.band.material.color);
    const w = g.rec && !g.rec.ground ? g.rec.rb.angvel() : null;
    const wmag = w ? Math.hypot(w.x, w.y, w.z) : 0;
    const label = wmag > 0.35 ? `${g.force.toFixed(1)} N · ${Math.round(wmag * 30 / Math.PI)} rpm` : `${g.force.toFixed(1)} N`;
    const s = this.stage.project(g.at); this.ui.tag(label, s.x + 14, s.y - 34, '#' + this.band.material.color.getHexString());
    this.stage.dirty = true;
  }
  showHud() {
    this.hud = 0;
    if (!this.sim) return;
    this.ui.hud(this.sim.stats(), this.seams);
    if (this.sim.diffs.length) {
      const rpmOf = (elIdx, axis) => {
        const rec = this.sim.elements[elIdx]?.rec;
        if (!rec || rec.ground) return 0;
        const M = rec.R, nx = M[0] * axis[0] + M[1] * axis[1] + M[2] * axis[2], ny = M[3] * axis[0] + M[4] * axis[1] + M[5] * axis[2], nz = M[6] * axis[0] + M[7] * axis[1] + M[8] * axis[2];
        const w = rec.rb.angvel();
        return Math.round(Math.abs(w.x * nx + w.y * ny + w.z * nz) * 30 / Math.PI);
      };
      this.ui.diffHud(this.sim.diffs.map(d => {
        const l = rpmOf(d.left, d.axis), r = rpmOf(d.right, d.axis), c = rpmOf(d.carrier, d.axis);
        return { kind: d.kind, l, r, c, slip: Math.abs(l - r) };
      }));
    } else this.ui.diffHud(null);
  }
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0), _s = new THREE.Matrix4();
