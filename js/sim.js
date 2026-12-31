// The physics of Play mode.
//
// Every connected group of bricks is ONE rigid body. Rapier moves the bodies
// and works out collisions; this file works out what each collision, axle, hand
// or gust of gravity does to the stud connections inside a group, and splits
// the group where a connection is asked for more than it can hold.
//
// How a connection's load is found, each 1/240 s:
//   1. Read the push of every contact on every brick from Rapier. Friction and
//      axle forces are recovered from how the bodies' motion changed.
//   2. The group's own acceleration follows from the sum of those pushes. Each
//      brick needs its share of force to keep up with the group; the difference
//      between what it needs and what touches it must come through its studs.
//   3. SpringNet shares those forces among all connections (exact, no joints).
//      Where a brick only lies on another (on tiles, on the table) it is carried
//      but not held: those supports push, never pull.
//   4. A connection lets go when, about any edge of its contact patch, the
//      prying moment beats what its studs can resist: studs x grip x distance
//      from that edge. Straight pull is the same rule. Sideways never lets go.
//
// All bodies keep the build's own coordinates as their local frame, so a piece
// that splits off starts exactly where it was.

import { compile, PLATE, NEWTON, GRAVITY, STUD_H, HALF_FIELD, cellKey } from './parts.js';
import { SpringNet } from './springnet.js';

export const DT = 1 / 240;
const SETTLE = DT / 0.03;        // steady loads are tracked over 30 ms
const FADE = Math.exp(-DT / 0.008);
const KICK = 1.75;               // sudden loading amplifies strain; unloading relaxes gently
const UNLOAD_REBOUND = 0.1;      // mild elastic springback on sudden unloading
const SKIN = 0.02;               // side clearance of a brick, 0.16 mm
const ANG_DAMP = 0.04;           // subtle rotational air damping, accounted for in force recovery
const KNOCK = 0.05 * NEWTON * DT;// impulses below this carry no energy worth counting
const MAT_FRICTION = 0.62;       // PVC cutting mat friction
const MAT_RESTITUTION = 0.30;    // PVC cutting mat restitution
const BASE_FRICTION = 0.46;      // hard ABS baseplate friction
const BASE_RESTITUTION = 0.46;   // hard ABS baseplate restitution
const CALM = 30;                 // below 24 cm/s a body on the table counts as standing on it
const GIVE = 1.2e-4;             // gear teeth yield a little under load
const WORM_EFF = 0.45;           // forward mechanical efficiency of a self-locking ABS worm gear
const DRAG = 0.012;              // realistic rubber tyre rolling resistance, N·stud per N carried
const BEARING_DRAG = 0.004;      // radial-load friction of a Technic pinhole bearing
const MOTOR_RAMP_TIME = 0.06;    // DC motor armature current rise time (60 ms soft-start)
// Collision groups. With the baseplate on, pieces that have come clear of it
// rest on top of its studs; pieces still sunk among the studs rest on the plate.
const LOW = 0x0001ffff, HIGH = 0x0002ffff, FLOOR = 0x00040003, STUDS = 0x00080002;
const RAISE_EVERY = 6;

let R = null;                    // the Rapier module
export const useRapier = mod => { R = mod; };

let recId = 1;
class Rec {                      // one rigid body and what we know about it
  constructor(rb) {
    this.id = recId++;
    this.rb = rb;
    this.els = []; this.bonds = []; this.joints = [];
    this.prop = null; this.ground = false;
    this.mass = 0; this.com = [0, 0, 0]; this.I = new Float64Array(9); this.Iinv = new Float64Array(9);
    this.net = null; this.pin = -1; this.pads = null; this.dirty = true; this.weak = false;
    this.asleep = false;
    this.v0 = { x: 0, y: 0, z: 0 }; this.w0 = { x: 0, y: 0, z: 0 };
    this.v1 = { x: 0, y: 0, z: 0 }; this.w1 = { x: 0, y: 0, z: 0 };
    this.pos = { x: 0, y: 0, z: 0 }; this.quat = { x: 0, y: 0, z: 0, w: 1 };
    this.prevPos = { x: 0, y: 0, z: 0 }; this.prevQuat = { x: 0, y: 0, z: 0, w: 1 };
    this.R = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    this.sumJ = new Float64Array(6);      // known impulse and its moment about com, body frame
    this.contacts = [];
    this.hits = new Map();
    this.node = -1;
    this.table = [];                      // where it touches the table: element, spot (body frame)
    this.high = false;                    // clear of the baseplate's studs
    this.pushed = false;                  // a lasting force was set for this step
    this.sinceSolve = 0; this.gone = false; this.alive = true;
    this.energy = 0; this.assembly = null;
  }
  get tracked() { return this.bonds.length > 0 || this.joints.length > 0; }
}

export class Sim {
  constructor(build, opts = {}) {
    this.grip = opts.grip ?? 1;             // N per stud
    this.unbreakable = false;
    this.time = 0; this.acc = 0; this.timeScale = 1; this.steps = 0;
    this.throttle = 1; this.motorRamp = 0;
    this.onBreak = null; this.onImpact = null; this.onGearSkip = null;
    this.lastGearSkip = -1;
    const W = this.world = new R.World({ x: 0, y: -GRAVITY, z: 0 });
    W.timestep = DT;
    const ip = W.integrationParameters;
    ip.numSolverIterations = 4;
    // The engine caps speeds at 400 lengthUnits a second. 5 allows 16 m/s; the
    // two tolerances scale with it, so they are taken back to what they were.
    ip.lengthUnit = 5;
    ip.normalizedAllowedLinearError /= 5; ip.normalizedPredictionDistance /= 5;
    ip.contact_natural_frequency = 400;     // gravity is 125 g in these units: keep contacts stiff
    this.events = new R.EventQueue(true);
    this.info = new Map();                  // collider handle -> { rec, el, prop, pairs, ... }
    this.pairs = new Map();
    this.recs = []; this.props = [];
    this.brokenBonds = 0;
    this.quakeAmp = 0; this.quakeRate = 0; this.quakeGoal = 0; this.quakeEnd = 0;
    this.quakeVel = [0, 0, 0]; this.quakeAcc = [0, 0, 0];
    this.stale = true;                      // bodies moved or added since the engine last looked
    this.grab = null;

    const c = compile(build.parts, build.base);
    this.elements = c.elements; this.bonds = c.bonds; this.joints = c.joints; this.meshes = c.mesh; this.rests = c.rests;
    this.diffs = (c.diffs || []).map(d => ({ ...d, err: 0, lastDiff: 0, lastBias: 0 }));
    const E = this.elements.length;
    this.load = new Float64Array(6 * E); this.prevLoad = new Float64Array(6 * E); this.steady = new Float64Array(6 * E);
    this.fresh = new Float64Array(6 * E); this.freshT = new Float64Array(6 * E); this.steadyT = new Float64Array(6 * E); this.loadT = new Float64Array(6 * E);
    this.solved = new Float64Array(6 * E).fill(NaN);
    this.f = new Float64Array(6 * E + 6); this.x = new Float64Array(6 * E + 6);

    this.ground = new Rec(W.createRigidBody(R.RigidBodyDesc.kinematicPositionBased()));
    this.ground.ground = true;
    this.recs.push(this.ground);
    const gFric = build.base ? BASE_FRICTION : MAT_FRICTION;
    const gRest = build.base ? BASE_RESTITUTION : MAT_RESTITUTION;
    const gc = W.createCollider(R.ColliderDesc.cuboid(600, 20, 600).setTranslation(0, -20, 0)
      .setFriction(gFric).setRestitution(gRest).setCollisionGroups(build.base ? FLOOR : 0xffffffff), this.ground.rb);
    this.info.set(gc.handle, { h: gc.handle, col: gc, rec: this.ground, el: -1, pairs: new Set(), c: [0, -20, 0], q: null, friction: gFric, material: build.base ? 'plastic' : 'mat' });
    this.base = !!build.base;
    if (this.base) {
      const sc = W.createCollider(R.ColliderDesc.cuboid(HALF_FIELD, 2, HALF_FIELD).setTranslation(0, STUD_H - 2, 0)
        .setFriction(BASE_FRICTION).setRestitution(BASE_RESTITUTION).setCollisionGroups(STUDS), this.ground.rb);
      this.info.set(sc.handle, { h: sc.handle, col: sc, rec: this.ground, el: -1, pairs: new Set(), c: [0, STUD_H - 2, 0], q: null, friction: BASE_FRICTION, material: 'plastic' });
    }

    this.elements.forEach((e, i) => { e.i = i; e.rec = null; e.bonds = []; e.cols = []; e.studCols = []; e.raised = false; e.pending = e.studs.length > 0; });
    this.bonds.forEach((b, i) => {
      b.i = i; b.alive = true; b.r = b.rs = b.vis = 0;
      b.k = b.technic ? 4 : b.studs;
      if (b.a >= 0) this.elements[b.a].bonds.push(b);
      this.elements[b.b].bonds.push(b);
    });
    this.pendingStuds = this.elements.filter(e => e.pending);
    for (const r of this.rests) r.on = 15;

    const seen = new Uint8Array(E);
    for (let i = 0; i < E; i++) {
      if (seen[i]) continue;
      const { els, grounded } = this.component(this.elements[i], seen);
      let rec;
      if (grounded) rec = this.ground;
      else { rec = new Rec(W.createRigidBody(this.bodyDesc())); this.recs.push(rec); }
      for (const e of els) { e.rec = rec; rec.els.push(e); this.makeCollider(e, rec); }
      if (!grounded) this.refresh(rec);
    }
    this.refresh(this.ground);
    this.syncJoints();
    this.meshes = this.meshes.map(m => ({ ...m, kind: m.kind || 'spur', err: 0, last: 0, on: true }));
    for (const m of this.meshes) for (const g of [m.a, m.b]) {
      const e = this.elements[g.el];
      g.c = g.c || [g.x, (g.y + 0.5) * PLATE, g.z];
      g.axis = g.axis || [0, 1, 0];
      g.e = e;
    }
    this.syncPoses(); this.syncPoses();
    if (this.base) this.standOnStuds();
  }

  dispose() { this.events.free(); this.world.free(); this.world = null; }

  bodyDesc() { return R.RigidBodyDesc.dynamic().setSoftCcdPrediction(1.5).setAngularDamping(ANG_DAMP); }

  // -------------------------------------------------------------- topology
  component(start, seen) {
    const els = [start]; let grounded = false;
    seen[start.i] = 1;
    for (let k = 0; k < els.length; k++) for (const b of els[k].bonds) {
      if (b.a < 0) { grounded = true; continue; }
      const o = b.a === els[k].i ? this.elements[b.b] : this.elements[b.a];
      if (!seen[o.i]) { seen[o.i] = 1; els.push(o); }
    }
    return { els, grounded };
  }

  makeCollider(e, rec) {
    e.cols.length = 0;
    e.shapes.forEach((s, k) => {
      let d, c = s.c || [0, 0, 0], q = null;
      if (s.k === 'box') d = R.ColliderDesc.cuboid(s.h[0] - SKIN, s.h[1], s.h[2] - SKIN);
      else if (s.k === 'hull') {
        const cx = e.com[0], cz = e.com[2], pts = new Float32Array(s.pts.length * 3);
        s.pts.forEach((p, i) => { pts[3 * i] = p[0] - Math.sign(p[0] - cx) * SKIN; pts[3 * i + 1] = p[1]; pts[3 * i + 2] = p[2] - Math.sign(p[2] - cz) * SKIN; });
        d = R.ColliderDesc.convexHull(pts);
      } else {
        const rnd = s.round || 0;
        if (rnd > 0 && s.hh > rnd && s.r > rnd && R.ColliderDesc.roundCylinder) {
          d = R.ColliderDesc.roundCylinder(s.hh - rnd, s.r - rnd, rnd);
        } else {
          d = R.ColliderDesc.cylinder(s.hh, s.r);
        }
        if (s.k === 'cylX') q = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
        if (s.k === 'cylZ') q = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };
      }
      if (q) d.setRotation(q);
      if (k === 0) {
        // mass data come from the catalogue, not from the collider's shape;
        // permute inertia into collider-local axes with identity principal frame
        // to avoid Rapier's multi-collider non-identity frame bug on cylX/cylZ.
        const m = [e.com[0] - c[0], e.com[1] - c[1], e.com[2] - c[2]];
        const lc = q ? rotInv(q, m) : m;
        const I = s.k === 'cylX' ? { x: e.inertia[1], y: e.inertia[0], z: e.inertia[2] }
          : s.k === 'cylZ' ? { x: e.inertia[0], y: e.inertia[2], z: e.inertia[1] }
          : { x: e.inertia[0], y: e.inertia[1], z: e.inertia[2] };
        d.setMassProperties(e.mass, { x: lc[0], y: lc[1], z: lc[2] }, I, { x: 0, y: 0, z: 0, w: 1 });
      } else d.setMass(0);
      d.setTranslation(c[0], c[1], c[2]);
      this.addCollider(d, rec, e, c, q, e.cols, e.friction, e.restitution ?? 0.38, e.material || 'plastic');
    });
    if (e.raised) { e.raised = false; if (!e.pending) { e.pending = true; this.pendingStuds.push(e); } }
    for (const c of e.studCols) this.dropCollider(c);
    e.studCols.length = 0;
  }

  addCollider(desc, rec, e, c, q, list, friction, restitution = 0.38, material = 'plastic', restRule = null) {
    desc.setFriction(friction).setRestitution(restitution)
      .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS | R.ActiveEvents.CONTACT_FORCE_EVENTS)
      .setContactForceEventThreshold(0.35 * NEWTON);
    if (material === 'rubber' && R.CoefficientCombineRule) desc.setFrictionCombineRule(R.CoefficientCombineRule.Max);
    if (restRule !== null && R.CoefficientCombineRule) desc.setRestitutionCombineRule(restRule);
    if (this.base) desc.setCollisionGroups(rec.high ? HIGH : LOW);
    const col = this.world.createCollider(desc, rec.rb);
    const inf = { h: col.handle, col, rec, el: e ? e.i : -1, pairs: new Set(), c, q, friction, material };
    this.info.set(col.handle, inf);
    list.push(inf);
    return inf;
  }
  dropCollider(inf) {
    for (const key of inf.pairs) {
      const p = this.pairs.get(key);
      if (p) { this.pairs.delete(key); (p.a === inf ? p.b : p.a).pairs.delete(key); }
    }
    this.info.delete(inf.h);
    this.world.removeCollider(inf.col, true);
  }

  // Mass, centre, inertia and bond list of a body from its elements.
  refresh(rec) {
    rec.dirty = true;
    const set = new Set();
    let m = 0; const c = rec.com; c[0] = c[1] = c[2] = 0;
    for (const e of rec.els) {
      m += e.mass; c[0] += e.mass * e.com[0]; c[1] += e.mass * e.com[1]; c[2] += e.mass * e.com[2];
      for (const b of e.bonds) set.add(b);
    }
    rec.bonds = [...set];
    rec.rests = this.rests.length ? this.rests.filter(r => this.elements[r.a].rec === rec && this.elements[r.b].rec === rec) : this.rests;
    rec.mass = m;
    if (m > 0) { c[0] /= m; c[1] /= m; c[2] /= m; }
    const I = rec.I.fill(0);
    for (const e of rec.els) {
      const x = e.com[0] - c[0], y = e.com[1] - c[1], z = e.com[2] - c[2];
      I[0] += e.inertia[0] + e.mass * (y * y + z * z);
      I[4] += e.inertia[1] + e.mass * (x * x + z * z);
      I[8] += e.inertia[2] + e.mass * (x * x + y * y);
      I[1] -= e.mass * x * y; I[2] -= e.mass * x * z; I[5] -= e.mass * y * z;
    }
    I[3] = I[1]; I[6] = I[2]; I[7] = I[5];
    if (m > 0) inv3(I, rec.Iinv);
  }

  // Anything that starts at the height of the baseplate without being locked to
  // it (a car, in practice) is set on top of the studs, if there is room above.
  standOnStuds() {
    const free = this.recs.filter(r => !r.ground);
    const groups = this.assemblies.filter(a => !a.onGround).map(a => a.recs).concat(free.filter(r => !r.assembly).map(r => [r]));
    const over = (e, f) => { for (const p of boxes(e)) for (const q of boxes(f)) if (p[0] < q[3] - 0.03 && q[0] < p[3] - 0.03 && p[2] < q[5] - 0.03 && q[2] < p[5] - 0.03 && p[1] + STUD_H < q[4] && q[1] < p[4] + STUD_H) return true; return false; };
    for (const g of groups) {
      if (!g.some(r => this.lowest(r) < STUD_H)) continue;
      const mine = new Set(g), els = g.flatMap(r => r.els);
      if (this.elements.some(f => !mine.has(f.rec) && els.some(e => over(e, f)))) continue;
      for (const r of g) { r.pos.y += STUD_H; copyV(r.prevPos, r.pos); r.rb.setTranslation(r.pos, true); }
    }
    this.clearStuds();
  }
  clearStuds() {
    for (const r of this.recs) if (!r.ground && !r.high && !r.gone && (r.prop || this.lowest(r) > STUD_H - 0.01)) {
      r.high = true;
      for (const c of r.cols || r.els.flatMap(e => e.cols.concat(e.studCols))) c.col.setCollisionGroups(HIGH);
    }
  }
  lowest(r) {
    let low = Infinity; const q = r.quat;
    // height of a point is row 2 of the rotation times it
    const a = 2 * (q.x * q.y + q.w * q.z), b = 1 - 2 * (q.x * q.x + q.z * q.z), c = 2 * (q.y * q.z - q.w * q.x);
    for (const e of r.els) for (const p of corners(e)) { const y = a * p[0] + b * p[1] + c * p[2]; if (y < low) low = y; }
    return low + r.pos.y;
  }

  // The engine's contacts are soft for a light piece, and a weight a hundred
  // times heavier would press it into the table. Lift both back out.
  bearUp() {
    for (const w of this.props) {
      if (w.asleep || w.gone || w.mass < 40 || w.prop.kind === 'ball') continue;
      for (const c of w.cols) for (const key of c.pairs) {
        const p = this.pairs.get(key), r = (p.a.rec === w ? p.b : p.a).rec;
        if (r.ground || r.prop || r.gone || r.mass * 6 > w.mass || r.els.length > 8) continue;
        const up = (r.high ? STUD_H : 0) - 0.03 - this.lowest(r);
        if (up <= 0) continue;
        for (const b of [r, w]) { b.pos.y += up * 0.5; b.rb.setTranslation(b.pos, false); }
      }
    }
  }

  // Make sure every axle is a joint between the bodies its two halves are in.
  syncJoints() {
    for (const rec of this.recs) rec.joints.length = 0;
    const active = [];
    for (const j of this.joints) {
      const A = this.elements[j.a].rec, B = this.elements[j.b].rec;
      if (j.A !== A || j.B !== B) {
        if (j.raw) { this.world.removeImpulseJoint(j.raw, true); j.raw = null; }
        j.A = A; j.B = B; j.held = null; j.pull = 0;
      }
      j.bearings = null;
      if (A === B) continue;
      // Deduplicate coaxial joints between the same two rigid bodies (e.g. 2 bearings on one axle)
      // while recording all sibling bearings so structural loads share across every support stanchion.
      const dup = active.find(k => {
        if (!((k.A === A && k.B === B) || (k.A === B && k.B === A))) return false;
        const dd = Math.abs(k.axis[0] * j.axis[0] + k.axis[1] * j.axis[1] + k.axis[2] * j.axis[2]);
        if (dd < 0.99) return false;
        const dx = j.p[0] - k.p[0], dy = j.p[1] - k.p[1], dz = j.p[2] - k.p[2];
        const along = dx * k.axis[0] + dy * k.axis[1] + dz * k.axis[2];
        return Math.hypot(dx - along * k.axis[0], dy - along * k.axis[1], dz - along * k.axis[2]) < 0.12;
      });
      if (dup) {
        if (j.raw) { this.world.removeImpulseJoint(j.raw, true); j.raw = null; }
        dup.bearings.push(j);
        continue;
      }
      j.bearings = [j];
      if (!j.raw) {
        const p = { x: j.p[0], y: j.p[1], z: j.p[2] }, ax = { x: j.axis[0], y: j.axis[1], z: j.axis[2] };
        j.raw = this.world.createImpulseJoint(R.JointData.revolute(p, p, ax), A.rb, B.rb, true);
        j.raw.setContactsEnabled(!j.technic);
        if (j.limits) j.raw.setLimits(j.limits[0], j.limits[1]);
        j.raw.configureMotorModel(R.MotorModel.ForceBased);
        this.driveJoint(j);
      }
      active.push(j);
      A.joints.push(j); B.joints.push(j);
    }
    for (const j of active) {
      const n = j.bearings.length;
      j.pAvg = [0, 0, 0];
      for (const b of j.bearings) for (let i = 0; i < 3; i++) j.pAvg[i] += b.p[i] / n;
    }
    // groups of bodies linked by axles, for the joint-force solve
    this.assemblies = [];
    const seen = new Set();
    for (const rec of this.recs) {
      if (rec.ground || rec.prop || seen.has(rec)) continue;
      const list = [rec], joints = new Set(); seen.add(rec);
      for (let k = 0; k < list.length; k++) for (const j of list[k].joints) {
        joints.add(j);
        for (const o of [j.A, j.B]) if (!o.ground && !seen.has(o)) { seen.add(o); list.push(o); }
      }
      if (!joints.size) { rec.assembly = null; continue; }
      const js = [...joints];
      list.forEach((r, i) => { r.node = i; });
      const asm = { recs: list, joints: js, energy: 0, onGround: js.some(j => j.A.ground || j.B.ground), net: new SpringNet(list.length, js.map(j => (j.A.ground ? -1 : j.A.node)), js.map(j => (j.B.ground ? -1 : j.B.node))) };
      // a heavy load on a light wheel or deck needs more rounds to come to rest
      for (const r of list) { r.assembly = asm; r.rb.setAdditionalSolverIterations(12); }
      this.assemblies.push(asm);
    }
    this.world.integrationParameters.numInternalPgsIterations = this.joints.some(j => j.raw) ? 4 : 1;
  }

  driveJoint(j) {
    if (!j.raw) return;
    if (j.motor && this.throttle !== 0) {
      const wGoal = j.rpm * (this.throttle ?? 1) * Math.PI / 30;
      const ramp = Math.max(0.15, this.motorRamp);
      // Realistic linear DC motor torque-speed curve (back-EMF): full stall
      // torque at zero speed, tapering smoothly to zero at no-load speed.
      const km = 1.8 * j.torque * NEWTON / Math.max(1, Math.abs(wGoal));
      j.raw.setMotorMaxForce(j.torque * ramp * NEWTON);
      j.raw.configureMotorVelocity(wGoal, km);
    } else {
      const fric = j.motor ? (j.offFriction ?? j.friction) : j.friction;
      j.raw.setMotorMaxForce(fric * NEWTON);
      j.raw.configureMotorVelocity(0, 1e5);
    }
  }
  // Wheels and Technic bearings: rolling/bearing drag scales gently with carried load.
  dragWheels() {
    for (const j of this.joints) {
      if (!j.raw || j.limits || (j.motor && this.throttle !== 0) || (j.A.asleep && j.B.asleep)) continue;
      if (!j.technic && Math.abs(j.axis[1]) < 0.5) {
        const baseF = j.motor ? (j.offFriction ?? j.friction) : j.friction;
        j.raw.setMotorMaxForce((baseF + DRAG * (j.pull || 0)) * NEWTON);
      } else if (j.technic && !j.frictionPin && !j.diffInternal && !j.motor) {
        j.raw.setMotorMaxForce((j.friction + BEARING_DRAG * (j.pull || 0)) * NEWTON);
      }
    }
  }
  // -1 reverse, 0 off, 1 forward
  setThrottle(t) {
    const wasOff = this.throttle === 0;
    this.throttle = t;
    if (t !== 0 && wasOff) this.motorRamp = 0;
    for (const j of this.joints) if (j.motor) { this.driveJoint(j); if (j.raw) { wake(j.A.rb); wake(j.B.rb); } }
  }
  get hasMotors() { return this.joints.some(j => j.motor); }

  // ---------------------------------------------------------------- stepping
  advance(real, budgetMs = 14) {
    this.acc = Math.min(this.acc + real * this.timeScale, 0.1);
    const t0 = performance.now();
    let n = 0;
    while (this.acc >= DT) {
      if (n && performance.now() - t0 > budgetMs) { this.acc = Math.min(this.acc, DT); break; }
      this.step(); n++;
      this.acc -= DT;
    }
    return n;
  }
  get alpha() { return Math.min(1, this.acc / DT); }

  syncPoses() {
    for (const rec of this.recs) {
      copyV(rec.prevPos, rec.pos); copyQ(rec.prevQuat, rec.quat);
      if (rec.asleep) continue;
      rec.rb.translation(rec.pos); rec.rb.rotation(rec.quat);
    }
  }

  ensureAwake(rec) {
    if (rec.ground || !rec.asleep || rec.gone) return;
    rec.asleep = false;
    wake(rec.rb);
    rec.rb.linvel(rec.v0); rec.rb.angvel(rec.w0);
    if (rec.pushed) { rec.rb.resetForces(false); rec.rb.resetTorques(false); rec.pushed = false; }
    if (rec.tracked || rec.prop) {
      toMat(rec.quat, rec.R);
      rec.sumJ.fill(0); rec.contacts.length = 0; rec.table.length = 0; rec.hits.clear();
    }
  }

  // Gentle air drag on fast-flying hollow bricks and rolling resistance on round
  // loose bodies (cannonballs, tipped weights, detached wheels) touching a surface.
  applyAmbientDrag() {
    for (const rec of this.recs) {
      if (rec.ground || rec.asleep || rec.gone) continue;
      if (!rec.prop) {
        const vx = rec.v0.x, vy = rec.v0.y, vz = rec.v0.z;
        const spd = Math.hypot(vx, vy, vz);
        if (spd > 35) {
          // Hollow ABS brick terminal velocity ~11 m/s (~1375 studs/s)
          const area = Math.pow(Math.max(0.5, rec.mass), 2 / 3);
          const k = 1.6e-3 * area * spd;
          rec.rb.addForce({ x: -k * vx, y: -k * vy, z: -k * vz }, false);
          rec.pushed = true;
        }
      } else {
        // Rolling resistance for props resting/rolling on the table or bricks
        let touching = false;
        for (const c of rec.cols) if (c.pairs.size) { touching = true; break; }
        if (!touching) continue;
        const wx = rec.w0.x, wy = rec.w0.y, wz = rec.w0.z, wmag = Math.hypot(wx, wy, wz);
        if (wmag > 0.05) {
          const r = rec.prop.size.r || 1;
          const crr = rec.prop.kind === 'ball' ? 0.015 : 0.03;
          const tq = Math.min(crr * rec.mass * GRAVITY * r, wmag * rec.I[0] / (4 * DT));
          rec.rb.addTorque({ x: -tq * wx / wmag, y: -tq * wy / wmag, z: -tq * wz / wmag }, false);
          rec.pushed = true;
        }
      }
    }
  }

  step() {
    this.time += DT; this.steps++;
    if (this.throttle !== 0 && this.motorRamp < 1) {
      this.motorRamp = Math.min(1, this.motorRamp + DT / MOTOR_RAMP_TIME);
      for (const j of this.joints) if (j.motor && j.raw) this.driveJoint(j);
    }
    this.shakeGround();
    if (this.grab && !this.grab.rec.ground) wake(this.grab.rec.rb);
    for (const rec of this.recs) {
      if (rec.ground) continue;
      rec.asleep = rec.rb.isSleeping();
      if (rec.asleep) continue;
      rec.rb.linvel(rec.v0); rec.rb.angvel(rec.w0);
      if (rec.pushed) { rec.rb.resetForces(false); rec.rb.resetTorques(false); rec.pushed = false; }
      if (rec.tracked || rec.prop) {
        toMat(rec.quat, rec.R);
        rec.sumJ.fill(0); rec.contacts.length = 0; rec.table.length = 0; rec.hits.clear();
      }
    }
    this.ground.contacts.length = 0; this.ground.hits.clear();
    if (this.grab) this.pullGrab();
    if (this.joints.length) this.dragWheels();
    this.applyAmbientDrag();
    if (this.meshes.length || this.diffs.length) this.solveDrivetrain();

    this.world.step(this.events);
    this.stale = false;

    this.events.drainCollisionEvents((h1, h2, started) => {
      const key = h1 + '|' + h2;
      if (started) {
        const a = this.info.get(h1), b = this.info.get(h2);
        if (!a || !b) return;
        this.pairs.set(key, { a, b }); a.pairs.add(key); b.pairs.add(key);
      } else {
        const p = this.pairs.get(key) || this.pairs.get(h2 + '|' + h1);
        const k = this.pairs.has(key) ? key : h2 + '|' + h1;
        if (p) { this.pairs.delete(k); p.a.pairs.delete(k); p.b.pairs.delete(k); }
      }
    });
    if (this.onImpact) this.events.drainContactForceEvents(ev => {
      const a = this.info.get(ev.collider1()), b = this.info.get(ev.collider2());
      this.onImpact(ev.totalForceMagnitude() / NEWTON, a, b);
    });

    this.syncPoses();
    for (const rec of this.recs) if (!rec.ground && !rec.asleep) toMat(rec.quat, rec.R);
    if (this.props.length) this.bearUp();
    for (const rec of this.recs) rec.energy *= FADE;
    for (const a of this.assemblies) a.energy *= FADE;
    this.readContacts();
    this.recoverForces();
    for (let i = 0, n = this.recs.length; i < n; i++) {
      const rec = this.recs[i];
      if (rec.asleep || !rec.tracked) continue;
      this.soak(rec);
      if (rec.bonds.length) this.judge(rec);
    }
    if (this.changed) { this.changed = false; this.recs = this.recs.filter(r => r.alive); this.syncJoints(); }
    if (this.pendingStuds.length && this.steps % RAISE_EVERY === 1) this.raiseStuds();
    if (this.base && this.steps % RAISE_EVERY === 3) this.clearStuds();
    if (this.steps % 60 === 0) this.sweep();
  }

  // An impulse j on element e at point p, both in the body's own frame.
  push(rec, e, px, py, pz, jx, jy, jz) {
    const o = 6 * e.i, f = this.fresh, c = e.com;
    const x = px - c[0], y = py - c[1], z = pz - c[2];
    f[o] += jx; f[o + 1] += jy; f[o + 2] += jz;
    f[o + 3] += y * jz - z * jy; f[o + 4] += z * jx - x * jz; f[o + 5] += x * jy - y * jx;
    const s = rec.sumJ, X = px - rec.com[0], Y = py - rec.com[1], Z = pz - rec.com[2];
    s[0] += jx; s[1] += jy; s[2] += jz;
    s[3] += Y * jz - Z * jy; s[4] += Z * jx - X * jz; s[5] += X * jy - Y * jx;
  }

  // The same push noted a second time as coming from the table.
  onTable(rec, e, x, y, z, jx, jy, jz) {
    rec.table.push(e, x, y, z);
    const o = 6 * e.i, f = this.freshT, X = x - e.com[0], Y = y - e.com[1], Z = z - e.com[2];
    f[o] += jx; f[o + 1] += jy; f[o + 2] += jz;
    f[o + 3] += Y * jz - Z * jy; f[o + 4] += Z * jx - X * jz; f[o + 5] += X * jy - Y * jx;
  }

  readContacts() {
    const np = this.world.narrowPhase, bodies = this.world.bodies;
    const pt = this._pt ||= { x: 0, y: 0, z: 0 }, nn = this._nn ||= { x: 0, y: 0, z: 0 };
    let A, B, ta, tb, last;
    const side = (inf, other, m, k, first, J, share) => {
      const p = first ? m.localContactPoint1(k, pt) : m.localContactPoint2(k, pt);
      const n = first ? m.localNormal1(nn) : m.localNormal2(nn);
      if (!p) return;
      const rec = inf.rec, e = this.elements[inf.el];
      let x = p.x, y = p.y, z = p.z, nx = n.x, ny = n.y, nz = n.z;
      if (inf.q) { [x, y, z] = rot(inf.q, x, y, z); [nx, ny, nz] = rot(inf.q, nx, ny, nz); }
      x += inf.c[0]; y += inf.c[1]; z += inf.c[2];
      this.push(rec, e, x, y, z, -nx * J, -ny * J, -nz * J);
      if (rec.ground) last.push(e, x, y, z, -nx * J, -ny * J, -nz * J);
      const fa = inf.friction ?? 0.42, fb = other.friction ?? 0.42;
      const mu = (inf.material === 'rubber' || other.material === 'rubber') ? Math.max(fa, fb) : 0.5 * (fa + fb);
      rec.contacts.push(e, x, y, z, J, nx, ny, nz, mu);
      if (other.el < 0 && other.rec.ground && rec.bonds.length) this.onTable(rec, e, x, y, z, -nx * J, -ny * J, -nz * J);
      if (J > KNOCK) this.knock(rec, other.rec, x, y, z, -nx, -ny, -nz, J, share);
      rec.hits.set(other.rec, (rec.hits.get(other.rec) || 0) + J);
    };
    // resting on the table without pressing right now: still a place to stand
    const near = (m, k, flipped) => {
      const inf = ta ? A : B, o = ta ? B : A;
      if (o.el >= 0 || !o.rec.ground || !inf.rec.bonds.length) return;
      const p = ta !== flipped ? m.localContactPoint1(k, pt) : m.localContactPoint2(k, pt);
      if (!p) return;
      let v = [p.x, p.y, p.z]; if (inf.q) v = rot(inf.q, v[0], v[1], v[2]);
      inf.rec.table.push(this.elements[inf.el], v[0] + inf.c[0], v[1] + inf.c[1], v[2] + inf.c[2]);
    };
    const read = (m, flipped) => {
      const both = ta && tb;
      const mA = A.rec.ground ? Infinity : A.rec.mass, mB = B.rec.ground ? Infinity : B.rec.mass;
      const sA = !both ? 1 : (A.rec.ground ? 0 : B.rec.ground ? 1 : mB / Math.max(1e-6, mA + mB));
      const sB = !both ? 1 : (B.rec.ground ? 0 : A.rec.ground ? 1 : mA / Math.max(1e-6, mA + mB));
      for (let k = 0, n = m.numContacts(); k < n; k++) {
        const J = m.contactImpulse(k);
        if (!(J > 0)) { if (ta !== tb && m.contactDist(k) < 0.05) near(m, k, flipped); continue; }
        if (ta) side(A, B, m, k, !flipped, J, sA);
        if (tb) side(B, A, m, k, flipped, J, sB);
      }
    };
    for (const p of this.pairs.values()) {
      A = p.a; B = p.b;
      const ra = A.rec, rb = B.rec;
      ta = A.el >= 0 && ra.tracked && !ra.asleep; tb = B.el >= 0 && rb.tracked && !rb.asleep;
      if (!ta && !tb) continue;
      if ((ra.asleep || ra.ground) && (rb.asleep || rb.ground)) {
        // something lies still on a fixed model: it goes on pressing as before
        const q = p.last;
        if (q) for (let i = 0; i < q.length; i += 7) this.push(this.ground, q[i], q[i + 1], q[i + 2], q[i + 3], q[i + 4], q[i + 5], q[i + 6]);
        continue;
      }
      last = p.last ||= []; last.length = 0;
      np.contactPair(A.h, B.h, bodies, read);
    }
  }

  // Energy a hit takes out of the motion: push x mean closing speed. Studs that
  // give way to a knock have to be paid for with it (see judge).
  knock(rec, other, x, y, z, nx, ny, nz, J, share = 1) {
    if (share <= 0) return;
    const M = rec.R, c = rec.com;
    const n = [M[0] * nx + M[1] * ny + M[2] * nz, M[3] * nx + M[4] * ny + M[5] * nz, M[6] * nx + M[7] * ny + M[8] * nz];
    const X = x - c[0], Y = y - c[1], Z = z - c[2];
    const r = [M[0] * X + M[1] * Y + M[2] * Z, M[3] * X + M[4] * Y + M[5] * Z, M[6] * X + M[7] * Y + M[8] * Z];
    let u = 0;
    if (!rec.ground) u += along(rec.v0, rec.w0, r, n) + along(rec.rb.linvel(rec.v1), rec.rb.angvel(rec.w1), r, n);
    if (!other.ground) {
      const p = world(rec, [x, y, z]), q = world(other, other.com), s = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
      const b = along(other.rb.linvel(other.v1), other.rb.angvel(other.w1), s, n);
      u -= b + along(other.v0, other.w0, s, n);
    }
    const E = -0.5 * J * u * share;
    if (E > 0) this.addEnergy(rec, E);
  }
  addEnergy(rec, E) {
    if (rec.assembly) { rec.assembly.energy += E; if (rec.assembly.onGround) this.ground.energy += E; } else rec.energy += E;
  }

  // Friction and axle forces are not reported by the engine. They are whatever
  // is left of each body's change of motion once the known pushes are removed.
  recoverForces() {
    const G = GRAVITY * DT, r6 = this._r6 ||= new Float64Array(6), damp = 1 + ANG_DAMP * DT;
    const leftover = (rec, out, o) => {
      rec.rb.linvel(rec.v1); rec.rb.angvel(rec.w1);
      const { R: M, I, sumJ: s, v0, v1, w0, w1, mass } = rec;
      const jx = mass * (v1.x - v0.x), jy = mass * (v1.y - v0.y + G), jz = mass * (v1.z - v0.z);
      // Undo known angular air-damping and account for Euler gyroscopic term w x (I w) * DT
      const dx = w1.x * damp - w0.x, dy = w1.y * damp - w0.y, dz = w1.z * damp - w0.z;
      const a = M[0] * dx + M[3] * dy + M[6] * dz, b = M[1] * dx + M[4] * dy + M[7] * dz, c = M[2] * dx + M[5] * dy + M[8] * dz;
      const wx = M[0] * w1.x + M[3] * w1.y + M[6] * w1.z, wy = M[1] * w1.x + M[4] * w1.y + M[7] * w1.z, wz = M[2] * w1.x + M[5] * w1.y + M[8] * w1.z;
      const lx = I[0] * wx + I[1] * wy + I[2] * wz, ly = I[3] * wx + I[4] * wy + I[5] * wz, lz = I[6] * wx + I[7] * wy + I[8] * wz;
      const gx = (wy * lz - wz * ly) * DT, gy = (wz * lx - wx * lz) * DT, gz = (wx * ly - wy * lx) * DT;
      const hx = I[0] * a + I[1] * b + I[2] * c + gx - s[3], hy = I[3] * a + I[4] * b + I[5] * c + gy - s[4], hz = I[6] * a + I[7] * b + I[8] * c + gz - s[5];
      out[o] = jx - (M[0] * s[0] + M[1] * s[1] + M[2] * s[2]);
      out[o + 1] = jy - (M[3] * s[0] + M[4] * s[1] + M[5] * s[2]);
      out[o + 2] = jz - (M[6] * s[0] + M[7] * s[1] + M[8] * s[2]);
      out[o + 3] = M[0] * hx + M[1] * hy + M[2] * hz;
      out[o + 4] = M[3] * hx + M[4] * hy + M[5] * hz;
      out[o + 5] = M[6] * hx + M[7] * hy + M[8] * hz;
    };
    const F = this._F ||= new Float64Array(3);
    // Friction acts along the contact surface only; the push across it is known.
    const frictionPads = (net, node, rec) => {
      const q = rec.contacts, M = rec.R, c = rec.com;
      for (let i = 0; i < q.length; i += 9) {
        const x = q[i + 1] - c[0], y = q[i + 2] - c[1], z = q[i + 3] - c[2], a = q[i + 5], b = q[i + 6], d = q[i + 7], mu = q[i + 8];
        net.slide(node, mu * q[i + 4], M[0] * x + M[1] * y + M[2] * z, M[3] * x + M[4] * y + M[5] * z, M[6] * x + M[7] * y + M[8] * z,
          M[0] * a + M[1] * b + M[2] * d, M[3] * a + M[4] * b + M[5] * d, M[6] * a + M[7] * b + M[8] * d);
      }
    };
    const frictionPush = (rec, y, o) => {
      const q = rec.contacts, M = rec.R, c = rec.com;
      for (let i = 0; i < q.length; i += 9) {
        const x = q[i + 1] - c[0], yy = q[i + 2] - c[1], z = q[i + 3] - c[2], w = q[i + 8] * q[i + 4], a = q[i + 5], b = q[i + 6], d = q[i + 7];
        const rx = M[0] * x + M[1] * yy + M[2] * z, ry = M[3] * x + M[4] * yy + M[5] * z, rz = M[6] * x + M[7] * yy + M[8] * z;
        const nx = M[0] * a + M[1] * b + M[2] * d, ny = M[3] * a + M[4] * b + M[5] * d, nz = M[6] * a + M[7] * b + M[8] * d;
        const ux = y[o] + y[o + 4] * rz - y[o + 5] * ry, uy = y[o + 1] + y[o + 5] * rx - y[o + 3] * rz, uz = y[o + 2] + y[o + 3] * ry - y[o + 4] * rx, un = ux * nx + uy * ny + uz * nz;
        const jx = w * (ux - un * nx), jy = w * (uy - un * ny), jz = w * (uz - un * nz);
        this.push(rec, q[i], q[i + 1], q[i + 2], q[i + 3],
          M[0] * jx + M[3] * jy + M[6] * jz, M[1] * jx + M[4] * jy + M[7] * jz, M[2] * jx + M[5] * jy + M[8] * jz);
      }
    };
    for (const rec of this.recs) {
      if (rec.ground || rec.prop || rec.asleep || !rec.tracked || rec.assembly) continue;
      if (!rec.contacts.length) { rec.rb.linvel(rec.v1); rec.rb.angvel(rec.w1); continue; }
      const net = this._one ||= new SpringNet(1, [], []), W = rec.mass * G, y = this._y6 ||= new Float64Array(6);
      leftover(rec, r6, 0);
      let size = 0; for (let i = 0; i < 6; i++) size += Math.abs(r6[i]);
      if (size < 1e-3 * W) continue;
      net.begin(1e-6 * W);
      frictionPads(net, 0, rec);
      net.factor(); net.solve(r6, y);
      frictionPush(rec, y, 0);
    }
    for (const asm of this.assemblies) {
      const { recs, joints, net } = asm;
      if (recs.every(r => r.asleep)) {
        // nothing moves, but the axles go on pressing on whatever is fixed
        for (const j of joints) if (j.held) {
          for (const h of j.held) {
            this.push(this.ground, h.e, h.p[0], h.p[1], h.p[2], h.J[0], h.J[1], h.J[2]);
            for (let i = 0; i < 3; i++) { this.fresh[6 * h.e.i + 3 + i] += h.T[i]; this.ground.sumJ[3 + i] += h.T[i]; }
          }
        }
        continue;
      }
      const n = recs.length;
      const f = asm.f ||= new Float64Array(6 * n), y = asm.y ||= new Float64Array(6 * n);
      // axles are far stiffer than any grip of friction, so they get their due
      let W = 0; for (const r of recs) { W += r.mass * G; for (let i = 4; i < r.contacts.length; i += 9) W += r.contacts[i]; } W *= 200;
      net.begin(1e-9 * W);
      recs.forEach((r, i) => { leftover(r, f, 6 * i); frictionPads(net, i, r); });
      F[0] = F[1] = F[2] = W;
      joints.forEach((j, k) => {
        const ra = j.ra ||= new Float64Array(3), rb = j.rb ||= new Float64Array(3), T = j.T ||= new Float64Array(9), ax = j.ax ||= new Float64Array(3);
        const jp = j.pAvg || j.p;
        arm(j.A, jp, ra); arm(j.B, jp, rb);
        const M = j.B.ground ? j.A.R : j.B.R;
        for (let i = 0; i < 3; i++) ax[i] = M[3 * i] * j.axis[0] + M[3 * i + 1] * j.axis[1] + M[3 * i + 2] * j.axis[2];
        const effFric = j.motor && this.throttle === 0 ? (j.offFriction ?? j.friction) : j.friction;
        const free = (j.motor && this.throttle !== 0) || effFric > 0.01 ? 0 : 0.999;
        for (let i = 0; i < 3; i++) for (let l = 0; l < 3; l++) T[3 * i + l] = W * ((i === l ? 1 : 0) - free * ax[i] * ax[l]);
        net.pad(k, F, T, ra[0], ra[1], ra[2], rb[0], rb[1], rb[2]);
      });
      net.factor(); net.solve(f, y);
      recs.forEach((r, i) => frictionPush(r, y, 6 * i));
      joints.forEach(j => {
        const s = [0, 0, 0], q = [0, 0, 0];
        for (const [rec, r, g] of [[j.B, j.rb, 1], [j.A, j.ra, -1]]) {
          if (rec.ground) continue;
          const o = 6 * rec.node;
          s[0] += g * (y[o] + y[o + 4] * r[2] - y[o + 5] * r[1]);
          s[1] += g * (y[o + 1] + y[o + 5] * r[0] - y[o + 3] * r[2]);
          s[2] += g * (y[o + 2] + y[o + 3] * r[1] - y[o + 4] * r[0]);
          q[0] += g * y[o + 3]; q[1] += g * y[o + 4]; q[2] += g * y[o + 5];
        }
        const T = j.T, t = [0, 1, 2].map(i => T[3 * i] * q[0] + T[3 * i + 1] * q[1] + T[3 * i + 2] * q[2]);
        const list = j.bearings || [j], inv = 1 / list.length;
        j.held = null;
        for (const br of list) {
          const bA = this.elements[br.a], bB = this.elements[br.b];
          const pairs = bA.rec === j.A ? [[j.B, bB, 1], [j.A, bA, -1]] : [[j.B, bA, 1], [j.A, bB, -1]];
          for (const [rec, e, g] of pairs) {
            const M = rec.R;
            const loc = (v, i) => g * inv * (M[i] * v[0] + M[3 + i] * v[1] + M[6 + i] * v[2]);
            const J = [W * loc(s, 0), W * loc(s, 1), W * loc(s, 2)], Q = [loc(t, 0), loc(t, 1), loc(t, 2)];
            this.push(rec, e, br.p[0], br.p[1], br.p[2], J[0], J[1], J[2]);
            const o = 6 * e.i + 3;
            for (let i = 0; i < 3; i++) { this.fresh[o + i] += Q[i]; rec.sumJ[3 + i] += Q[i]; }
            if (rec.ground) { (j.held ||= []).push({ e, p: br.p, J, T: Q }); }
          }
        }
        j.pull = Math.hypot(s[0], s[1], s[2]) * W / DT / NEWTON;
      });
    }
  }

  // Turn this step's pushes into the load on each element: sudden loading
  // amplifies strain dynamically, while sudden unloading relaxes gently without
  // creating phantom opposite-sign snapping.
  soak(rec) {
    const { load, prevLoad, fresh, steady, freshT, steadyT, loadT } = this, flat = !rec.ground && rec.bonds.length > 0;
    const dyn = (now, st) => {
      const sudden = now - st;
      // Unloading back toward zero from a steady load: gentle elastic springback only
      if (st * sudden < 0 && Math.abs(now) < Math.abs(st) && now * st >= 0) return now + UNLOAD_REBOUND * sudden;
      return st + KICK * sudden;
    };
    for (const e of rec.els) for (let o = 6 * e.i, k = 0; k < 6; k++, o++) {
      prevLoad[o] = load[o];
      const now = fresh[o] / DT, st = steady[o];
      load[o] = dyn(now, st);
      steady[o] = st + SETTLE * (now - st);
      fresh[o] = 0;
      if (flat) {
        const nowT = freshT[o] / DT, stT = steadyT[o];
        loadT[o] = dyn(nowT, stT);
        steadyT[o] = stT + SETTLE * (nowT - stT);
        freshT[o] = 0;
      }
    }
  }

  // ------------------------------------------------- loads on connections
  makeNet(rec) {
    const els = rec.els, bonds = rec.bonds;
    let pin = null;
    if (!rec.ground) for (const e of els) if (!pin || e.bonds.length > pin.bonds.length) pin = e;
    let n = 0;
    for (const e of els) e.node = e === pin ? -1 : n++;
    rec.n = n;
    if (!n) { rec.net = null; rec.dirty = false; return; }
    const at = i => (i < 0 ? -1 : this.elements[i].node), pads = bonds.concat(rec.rests);
    rec.net = new SpringNet(n, pads.map(b => at(b.a)), pads.map(b => at(b.b)));
    rec.pads = bonds.slice();
    this.stiffen(rec);
  }

  // Fill in the stiffness of every live connection and factor. When bonds break
  // but the group stays whole, the pattern is reused and only this runs again.
  stiffen(rec) {
    rec.net.begin();
    this.fillNet(rec.net, rec);
    rec.net.factor();
    rec.dirty = rec.weak = false; rec.stand = null;
  }
  fillNet(net, rec) {
    const F = [0, 0, 0], T = new Float64Array(9), E = this.elements, ZERO = [0, 0, 0];
    rec.pads.forEach((b, i) => {
      if (!b.alive) return;
      T.fill(0);
      if (b.technic) {
        const a = b.axis || [1, 0, 0];
        const kAx = 3.5, kRad = 6.0, kTor = b.techKind === 'axle' ? 8.0 : 2.5, kBend = 5.0;
        for (let r = 0; r < 3; r++) {
          F[r] = kRad + (kAx - kRad) * a[r] * a[r];
          for (let c = 0; c < 3; c++) T[3 * r + c] = (r === c ? kBend : 0) + (kTor - kBend) * a[r] * a[c];
        }
      } else {
        const k = b.k, ks = 0.6 * k;
        F[0] = F[2] = ks; F[1] = k;
        T[0] = b.Ixx; T[4] = b.Iyy; T[8] = b.Izz;
        T[2] = T[6] = b.Ixz || 0;
      }
      const ca = b.a < 0 ? ZERO : E[b.a].com, cb = E[b.b].com, p = b.p;
      net.pad(i, F, T, p[0] - ca[0], p[1] - ca[1], p[2] - ca[2], p[0] - cb[0], p[1] - cb[1], p[2] - cb[2]);
    });
    // a part lying on a tile is carried at the corners of the patch they share
    if (!rec.rests.length) return;
    T.fill(0); F[0] = F[2] = 0;
    rec.rests.forEach((r, i) => {
      const ca = E[r.a].com, cb = E[r.b].com; F[1] = (r.x1 - r.x0) * (r.z1 - r.z0) / 4;
      for (let k = 0; k < 4; k++) if (r.on & 1 << k) {
        const x = k & 1 ? r.x1 : r.x0, z = k & 2 ? r.z1 : r.z0;
        net.pad(rec.pads.length + i, F, T, x - ca[0], r.y - ca[1], z - ca[2], x - cb[0], r.y - cb[1], z - cb[2]);
      }
    });
  }
  // Supports that came out pulling are let go; while `back`, those pressed again
  // return. Without returns it always ends, in a state that is in balance.
  flipRests(rec, x, node, back) {
    const E = this.elements; let flips = 0;
    const rise = (e, px, pz) => { const o = 6 * e[node]; return o < 0 ? 0 : x[o + 1] + x[o + 5] * (px - e.com[0]) - x[o + 3] * (pz - e.com[2]); };
    for (const r of rec.rests) {
      let on = 0;
      for (let k = 0; k < 4; k++) { const px = k & 1 ? r.x1 : r.x0, pz = k & 2 ? r.z1 : r.z0; if ((back || r.on & 1 << k) && rise(E[r.b], px, pz) < rise(E[r.a], px, pz)) on |= 1 << k; }
      if (on !== r.on) { r.on = on; flips++; }
    }
    return flips;
  }

  // Load on every connection of a group, as a fraction of what it can hold,
  // under the pushes in `load`; stored in each bond's field `key`.
  solveBonds(rec, load = this.load, key = 'r', tableLoad = this.loadT) {
    if (rec.dirty) this.makeNet(rec); else if (rec.weak) this.stiffen(rec);
    const { f, x } = this, els = rec.els;
    if (rec.ground) {
      const [ax, ay, az] = this.quakeAcc;
      for (const e of els) {
        const o = 6 * e.i, q = 6 * e.node;
        f[q] = load[o] - e.mass * ax; f[q + 1] = load[o + 1] - e.mass * (GRAVITY + ay); f[q + 2] = load[o + 2] - e.mass * az;
        f[q + 3] = load[o + 3]; f[q + 4] = load[o + 4]; f[q + 5] = load[o + 5];
      }
    } else {
      const c = rec.com, I = rec.I, V = rec.Iinv, M = rec.R, w = rec.w1;
      let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0;
      for (const e of els) {
        const o = 6 * e.i, X = e.com[0] - c[0], Y = e.com[1] - c[1], Z = e.com[2] - c[2], a = load[o], b = load[o + 1], d = load[o + 2];
        fx += a; fy += b; fz += d;
        tx += load[o + 3] + Y * d - Z * b; ty += load[o + 4] + Z * a - X * d; tz += load[o + 5] + X * b - Y * a;
      }
      const wx = M[0] * w.x + M[3] * w.y + M[6] * w.z, wy = M[1] * w.x + M[4] * w.y + M[7] * w.z, wz = M[2] * w.x + M[5] * w.y + M[8] * w.z;
      const lx = I[0] * wx + I[1] * wy + I[2] * wz, ly = I[3] * wx + I[4] * wy + I[5] * wz, lz = I[6] * wx + I[7] * wy + I[8] * wz;
      tx -= wy * lz - wz * ly; ty -= wz * lx - wx * lz; tz -= wx * ly - wy * lx;
      const ax = fx / rec.mass, ay = fy / rec.mass, az = fz / rec.mass;
      const bx = V[0] * tx + V[1] * ty + V[2] * tz, by = V[3] * tx + V[4] * ty + V[5] * tz, bz = V[6] * tx + V[7] * ty + V[8] * tz;
      for (const e of els) {
        if (e.node < 0) continue;
        const o = 6 * e.i, q = 6 * e.node, m = e.mass, J = e.inertia;
        const X = e.com[0] - c[0], Y = e.com[1] - c[1], Z = e.com[2] - c[2];
        const wd = wx * X + wy * Y + wz * Z, ww = wx * wx + wy * wy + wz * wz;
        f[q] = load[o] - m * (ax + by * Z - bz * Y + wx * wd - X * ww);
        f[q + 1] = load[o + 1] - m * (ay + bz * X - bx * Z + wy * wd - Y * ww);
        f[q + 2] = load[o + 2] - m * (az + bx * Y - by * X + wz * wd - Z * ww);
        f[q + 3] = load[o + 3] - (J[0] * bx + (J[2] - J[1]) * wy * wz);
        f[q + 4] = load[o + 4] - (J[1] * by + (J[0] - J[2]) * wz * wx);
        f[q + 5] = load[o + 5] - (J[2] * bz + (J[1] - J[0]) * wx * wy);
      }
    }
    if (rec.net) {
      rec.net.solve(f, x);
      for (let pass = 0; pass < 9 && rec.rests.length && this.flipRests(rec, x, 'node', pass < 3); pass++) { this.stiffen(rec); rec.net.solve(f, x); }
    }
    const worst = this.strain(rec, x, 'node', key);
    // Lying on the table, the engine shares the table's push out evenly, which
    // would bend a low wide model for no reason. See how it can really rest.
    if (worst > (key === 'r' ? 0.12 : 1) && rec.table.length && !rec.assembly && (rec.els.length < 120 || rec.energy < this.toll1())
      && Math.hypot(rec.v1.x, rec.v1.y, rec.v1.z) < CALM && Math.hypot(rec.w1.x, rec.w1.y, rec.w1.z) < CALM / 8) {
      const other = this.standOnTable(rec, tableLoad);
      if (other < worst) { for (const b of rec.bonds) b[key] = b.rt; return other; }
    }
    return worst;
  }

  // Strain of each bond from the shifts x of the elements, `node` naming the
  // field that holds each element's place in x.
  strain(rec, x, node, key) {
    const lim = this.grip * NEWTON, E = this.elements;
    let worst = 0;
    for (const b of rec.bonds) {
      let sx = 0, sy = 0, sz = 0, qx = 0, qy = 0, qz = 0;
      const eb = E[b.b], p = b.p;
      if (eb[node] >= 0) {
        const o = 6 * eb[node];
        qx = x[o + 3]; qy = x[o + 4]; qz = x[o + 5];
        const rx = p[0] - eb.com[0], ry = p[1] - eb.com[1], rz = p[2] - eb.com[2];
        sx = x[o] + qy * rz - qz * ry;
        sy = x[o + 1] + qz * rx - qx * rz;
        sz = x[o + 2] + qx * ry - qy * rx;
      }
      if (b.a >= 0) {
        const ea = E[b.a];
        if (ea[node] >= 0) {
          const o = 6 * ea[node], ux = x[o + 3], uy = x[o + 4], uz = x[o + 5];
          const rx = p[0] - ea.com[0], ry = p[1] - ea.com[1], rz = p[2] - ea.com[2];
          sx -= x[o] + uy * rz - uz * ry;
          sy -= x[o + 1] + uz * rx - ux * rz;
          sz -= x[o + 2] + ux * ry - uy * rx;
          qx -= ux; qy -= uy; qz -= uz;
        }
      }
      let v;
      if (b.technic) {
        const a = b.axis || [1, 0, 0];
        const kAx = 3.5, kRad = 6.0, kTor = b.techKind === 'axle' ? 8.0 : 2.5, kBend = 5.0;
        const uAx = sx * a[0] + sy * a[1] + sz * a[2];
        const uRad = Math.hypot(sx - uAx * a[0], sy - uAx * a[1], sz - uAx * a[2]);
        const qAx = qx * a[0] + qy * a[1] + qz * a[2];
        const qBend = Math.hypot(qx - qAx * a[0], qy - qAx * a[1], qz - qAx * a[2]);
        const vAx = Math.abs(kAx * uAx) / ((b.techKind === 'axle' ? 3.2 : 4.0) * lim);
        const vRad = (kRad * uRad) / (9.0 * lim);
        const vBend = (kBend * qBend) / (7.5 * lim);
        const vTor = Math.abs(kTor * qAx) / ((b.techKind === 'axle' ? 22.0 : 2.5) * lim);
        v = Math.max(vAx, vRad, vBend, vTor);
      } else {
        const N = b.k * sy;
        const mx = b.Izz * qz + (b.Ixz || 0) * qx;
        const mz = -(b.Ixx * qx + (b.Ixz || 0) * qz);
        const l = b.lever;
        const hx0 = p[0] - b.x0, hx1 = b.x1 - p[0], hz0 = p[2] - b.z0, hz1 = b.z1 - p[2];
        v = Math.max((N * hx0 + mx) / l[0], (N * hx1 - mx) / l[1], (N * hz0 + mz) / l[2], (N * hz1 - mz) / l[3], 0);
        // Combined 360° biaxial prying so diagonal moments don't get artificially 41% stronger
        const Mmag = Math.hypot(mx, mz);
        if (Mmag > 1e-6 && Math.abs(mx) > 1e-6 && Math.abs(mz) > 1e-6) {
          const ux = Math.abs(mx) / Mmag, uz = Math.abs(mz) / Mmag;
          const lx = mx >= 0 ? l[0] : l[1], lz = mz >= 0 ? l[2] : l[3];
          const hx = mx >= 0 ? hx0 : hx1, hz = mz >= 0 ? hz0 : hz1;
          const Lu = Math.hypot(lx * ux, lz * uz), hu = Math.hypot(hx * ux, hz * uz);
          const vDiag = (N * hu + Mmag) / Lu;
          if (vDiag > v) v = vDiag;
        }
        v /= lim;
        // In-plane yaw twist about vertical stud axis (single 1x1 studs twist free easily)
        const vTwist = Math.abs(b.Iyy * qy) / (b.twistArm * (b.studs === 1 ? 1.5 : 2.2) * lim);
        // Extreme flush horizontal shear
        const vShear = (0.6 * b.k * Math.hypot(sx, sz)) / (4.5 * b.studs * lim);
        if (vTwist > v) v = vTwist;
        if (vShear > v) v = vShear;
      }
      b[key] = v;
      if (v > worst) worst = v;
    }
    return worst;
  }

  // The same loads, but the table carries each touching spot like a stiff
  // spring that can push and not pull. Both ways of sharing the load are in
  // balance, and a structure stands if any balanced way within its strength
  // exists, so the caller may keep the milder one. Call right after f is set.
  standOnTable(rec, tableLoad) {
    const { f } = this, els = rec.els, E = this.elements, n = els.length, M = rec.R, ux = M[3], uy = M[4], uz = M[5];
    const g = this.g ||= new Float64Array(this.f.length), x = this.xt ||= new Float64Array(this.f.length);
    let S = rec.stand;
    if (!S) {
      els.forEach((e, i) => { e.tn = i; });
      const at = i => (i < 0 ? -1 : E[i].tn), pads = rec.pads.concat(rec.rests);
      S = rec.stand = { net: rec.standNet?.n === n && rec.standOf === rec.pads ? rec.standNet : new SpringNet(n, pads.map(b => at(b.a)), pads.map(b => at(b.b))), on: new Map(), key: '' };
      rec.standNet = S.net; rec.standOf = rec.pads;
    }
    // every element's load without the table's push; the one held still in the
    // other solve carries what is left, so that the whole stays in balance
    let pin = -1; const s = [0, 0, 0, 0, 0, 0];
    els.forEach((e, i) => { if (e.node < 0) pin = i; else for (let k = 0; k < 6; k++) g[6 * i + k] = f[6 * e.node + k]; });
    const c = els[pin].com;
    els.forEach((e, i) => {
      if (i === pin) return;
      const o = 6 * i, X = e.com[0] - c[0], Y = e.com[1] - c[1], Z = e.com[2] - c[2], a = g[o], b = g[o + 1], d = g[o + 2];
      s[0] += a; s[1] += b; s[2] += d; s[3] += g[o + 3] + Y * d - Z * b; s[4] += g[o + 4] + Z * a - X * d; s[5] += g[o + 5] + X * b - Y * a;
    });
    for (let k = 0; k < 6; k++) g[6 * pin + k] = -s[k];
    els.forEach((e, i) => { for (let k = 0; k < 6; k++) g[6 * i + k] -= tableLoad[6 * e.i + k]; });
    // touching spots, rounded so that a body at rest keeps the same ones
    const spots = [], names = new Set(), q = v => Math.round(v * 8) / 8;
    for (let i = 0; i < rec.table.length; i += 4) {
      const e = rec.table[i], a = q(rec.table[i + 1]), b = q(rec.table[i + 2]), d = q(rec.table[i + 3]), name = e.i + ',' + a + ',' + b + ',' + d;
      if (!names.has(name)) { names.add(name); spots.push({ name, node: e.tn, x: a - e.com[0], y: b - e.com[1], z: d - e.com[2] }); }
    }
    for (let pass = 0; pass < 16; pass++) {
      let key = ''; for (const p of spots) if (S.on.get(p.name) !== 0) key += p.name + ';';
      if (!key) { S.on.clear(); return Infinity; }
      if (key !== S.key) {
        S.net.begin(1e-7); this.fillNet(S.net, rec);
        for (const p of spots) if (S.on.get(p.name) !== 0) { S.net.tie(p.node, 20, p.x, p.y, p.z, ux, uy, uz); S.net.slide(p.node, 0.2, p.x, p.y, p.z, ux, uy, uz); }
        S.net.factor(); S.key = key;
      }
      S.net.solve(g, x);
      let flips = 0;
      for (const p of spots) {
        const o = 6 * p.node, a = x[o + 3], b = x[o + 4], d = x[o + 5];
        const rise = (x[o] + b * p.z - d * p.y) * ux + (x[o + 1] + d * p.x - a * p.z) * uy + (x[o + 2] + a * p.y - b * p.x) * uz, was = S.on.get(p.name) ?? 1, on = rise < 0 && (was || pass < 4) ? 1 : 0;
        if (was !== on) { S.on.set(p.name, on); flips++; }
      }
      if (rec.rests.length && this.flipRests(rec, x, 'tn', pass < 4)) { flips++; S.key = ''; rec.weak = true; }
      if (!flips) return this.strain(rec, x, 'tn', 'rt');
    }
    return Infinity;
  }

  // Solve if the loads moved, break what is overloaded, split what came apart.
  judge(rec) {
    const { load, solved } = this;
    let move = 0;
    for (const e of rec.els) for (let o = 6 * e.i, k = 0; k < 6; k++, o++) { const d = Math.abs(load[o] - solved[o]); if (!(d <= move)) move = d; }
    if (move < 0.0015 * NEWTON * Math.max(0.3, this.grip) && !rec.dirty && !rec.weak && !(rec.ground && this.quakeAmp > 0) && rec.grip === this.grip && ++rec.sinceSolve < 24) return;
    rec.sinceSolve = 0; rec.grip = this.grip;
    for (const e of rec.els) for (let o = 6 * e.i, k = 0; k < 6; k++, o++) solved[o] = load[o];

    let worst = this.solveBonds(rec);
    if (worst < 0.9) { for (const b of rec.bonds) if (b.r > b.vis) b.vis = b.r; return; }

    // Strong enough on paper to let go. A steady pull always finishes the job,
    // but a knock is over in milliseconds: it must also bring enough energy to
    // drag the studs out of their grip (force x distance).
    const pool = rec.assembly || rec;
    this.solveBonds(rec, this.steady, 'rs', this.steadyT);
    for (const b of rec.bonds) {
      const v = Math.min(b.r, Math.max(b.rs, Math.sqrt(pool.energy / this.toll(b))));
      if (v > b.vis) b.vis = v;
    }
    if (this.unbreakable) return;

    // The load grew from nothing to its full size within this step. The first
    // connection to reach its limit goes at that fraction of the step, the load
    // is shared again among the rest, and so on until the group holds or parts.
    let when = 0, count = 0;
    const t0 = performance.now(), near = rec.bonds.length > 200 ? 0.8 : 0.97;   // big models: cut near-equals together
    for (let round = 0; round < 40; round++) {
      worst = 0;
      for (const b of rec.bonds) if (b.r > 1 && b.r > worst && (b.rs > 1 || pool.energy >= this.toll(b))) worst = b.r;
      if (!worst) break;
      when = Math.max(when, 1 / worst);
      const gone = [];
      for (const b of rec.bonds) {
        if (b.r < worst * near || b.r <= 1) continue;
        const pay = this.toll(b);
        if (b.rs <= 1) { if (pool.energy < pay) continue; pool.energy -= pay; }
        gone.push(b);
      }
      for (const b of gone) this.cut(b);
      count += gone.length;
      rec.bonds = rec.bonds.filter(b => b.alive);
      rec.weak = true;
      const parts = this.pieces(rec);
      if (parts) { this.split(rec, parts, Math.min(1, when)); break; }
      if (performance.now() - t0 > 12) break;       // carry on next step
      this.solveBonds(rec); this.solveBonds(rec, this.steady, 'rs', this.steadyT);
    }
    if (!count) return;
    this.brokenBonds += count;
    if (this.onBreak) this.onBreak(count, rec);
  }
  // Work needed to pull a connection apart: grip on each stud over its height,
  // halved because a pried joint opens like a jaw.
  toll1() { return 0.5 * this.grip * NEWTON * STUD_H; }
  toll(b) { return 0.5 * b.studs * this.grip * NEWTON * STUD_H; }

  cut(b) {
    b.alive = false; b.r = 0;
    const eb = this.elements[b.b];
    eb.bonds.splice(eb.bonds.indexOf(b), 1);
    if (b.a >= 0) {
      const ea = this.elements[b.a];
      ea.bonds.splice(ea.bonds.indexOf(b), 1);
      if (!b.technic) {
        const at = new Set(b.pts.map(([x, z]) => cellKey(x, b.y / PLATE, z)));
        ea.studs.forEach((s, k) => { if (at.has(cellKey(s[0], s[1], s[2]))) ea.covered[k] = 0; });
        if (!ea.pending) { ea.pending = true; this.pendingStuds.push(ea); }
      }
    }
  }

  pieces(rec) {
    const seen = this._seen ||= new Uint8Array(this.elements.length);
    for (const e of rec.els) seen[e.i] = 0;
    const out = [];
    for (const e of rec.els) if (!seen[e.i]) out.push(this.component(e, seen));
    if (out.length === 1 && (!rec.ground || out[0].grounded)) return null;
    if (rec.ground && out.every(p => p.grounded)) return null;
    return out;
  }

  // The group is no longer one piece. Rewind it, and whatever hit it, to the
  // moment it gave way; every piece carries on with the speed and spin that its
  // own spot had, and the rest of the blow is dealt to the pieces separately.
  split(rec, parts, when) {
    let keep;
    if (rec.ground) keep = parts.filter(p => p.grounded).flatMap(p => p.els);
    else keep = parts.reduce((a, b) => (b.els.length > a.els.length ? b : a)).els;
    const { load, prevLoad, steady, steadyT } = this;
    for (const e of rec.els) for (let o = 6 * e.i, k = 0; k < 6; k++, o++) {
      load[o] = prevLoad[o] + when * (load[o] - prevLoad[o]);
      steady[o] *= when; steadyT[o] *= when;
    }

    let v = { x: 0, y: 0, z: 0 }, w = { x: 0, y: 0, z: 0 };
    const com0 = [...rec.com], M = toMat(rec.quat, new Float64Array(9));
    if (rec.ground) v = { x: this.quakeVel?.[0] || 0, y: this.quakeVel?.[1] || 0, z: this.quakeVel?.[2] || 0 };
    else { mix(v, rec.v0, rec.v1, when); mix(w, rec.w0, rec.w1, when); }
    for (const [o, J] of rec.hits) {
      if (o.ground || o.asleep || J < 0.02 * NEWTON * DT) continue;
      o.rb.linvel(o.v1); o.rb.angvel(o.w1);
      const a = mix({}, o.v0, o.v1, when), b = mix({}, o.w0, o.w1, when);
      o.rb.setLinvel(a, true); o.rb.setAngvel(b, true);
      copyV(o.v1, a); copyV(o.w1, b);
    }
    const E0 = rec.energy, m0 = rec.mass;
    const speedAt = c => {
      const x = c[0] - com0[0], y = c[1] - com0[1], z = c[2] - com0[2];
      const X = M[0] * x + M[1] * y + M[2] * z, Y = M[3] * x + M[4] * y + M[5] * z, Z = M[6] * x + M[7] * y + M[8] * z;
      return { x: v.x + w.y * Z - w.z * Y, y: v.y + w.z * X - w.x * Z, z: v.z + w.x * Y - w.y * X };
    };
    const adopt = (r, vel) => {
      r.v1 = { ...vel }; r.w1 = { ...w }; r.v0 = { ...vel }; r.w0 = { ...w };
      r.rb.setLinvel(vel, true); r.rb.setAngvel(w, true);
    };
    for (const p of parts) {
      if (p.els === keep || (rec.ground && p.grounded)) continue;
      for (const e of p.els) for (const c of e.cols.concat(e.studCols)) this.dropCollider(c);
      const d = this.bodyDesc().setTranslation(rec.pos.x, rec.pos.y, rec.pos.z).setRotation(rec.quat);
      const n = new Rec(this.world.createRigidBody(d));
      n.high = !rec.ground && rec.high;
      for (const e of p.els) { e.studCols.length = 0; e.rec = n; n.els.push(e); this.makeCollider(e, n); }
      copyV(n.pos, rec.pos); copyQ(n.quat, rec.quat); copyV(n.prevPos, rec.prevPos); copyQ(n.prevQuat, rec.prevQuat);
      n.R.set(M);
      this.refresh(n);
      adopt(n, speedAt(n.com));
      if (!rec.ground) n.energy = E0 * n.mass / m0;
      this.recs.push(n);
    }
    rec.els = keep;
    this.refresh(rec);
    if (!rec.ground) { adopt(rec, speedAt(rec.com)); rec.energy = E0 * rec.mass / m0; }
    if (this.grab && this.grab.rec === rec) this.grab.rec = this.elements[this.grab.el].rec;
    this.changed = true;
  }

  // A brick with bare studs gets a taller collider so loose bricks rest on top
  // of the studs, but only once nothing is still sitting around them.
  raiseStuds() {
    const later = [];
    for (const e of this.pendingStuds) {
      if (!e.rec.alive) continue;
      const free = [];
      e.studs.forEach((s, k) => { if (!e.covered[k]) free.push(s); });
      const rects = free.length ? mergeCells(free) : [];
      let clear = true;
      for (const r of rects) {
        const h = [(r.x1 - r.x0) / 2 - 0.22, 0.07, (r.z1 - r.z0) / 2 - 0.22];
        const [x, y, z] = [(r.x0 + r.x1) / 2, r.y * PLATE + 0.11, (r.z0 + r.z1) / 2];
        const q = e.rec.quat, t = e.rec.pos, w = rot(q, x, y, z);
        r.c = [x, y, z];
        if (this.world.intersectionWithShape({ x: w[0] + t.x, y: w[1] + t.y, z: w[2] + t.z }, q, new R.Cuboid(h[0], h[1], h[2]), undefined, undefined, undefined, e.rec.rb)) { clear = false; break; }
      }
      if (!clear) { later.push(e); continue; }
      e.pending = false;
      for (const c of e.studCols) this.dropCollider(c);
      e.studCols.length = 0;
      e.raised = true;
      for (const r of rects) {
        const c = [r.c[0], r.y * PLATE + STUD_H / 2, r.c[2]];
        const d = R.ColliderDesc.cuboid((r.x1 - r.x0) / 2 - 0.2, STUD_H / 2 - 0.005, (r.z1 - r.z0) / 2 - 0.2).setMass(0).setTranslation(c[0], c[1] , c[2]);
        this.addCollider(d, e.rec, e, c, null, e.studCols, 0.4);
      }
    }
    this.pendingStuds = later;
  }

  sweep() {
    for (const rec of this.recs) {
      if (rec.ground || rec.gone) continue;
      const p = rec.pos;
      if (p.y < -80 || Math.abs(p.x) > 900 || Math.abs(p.z) > 900 || !Number.isFinite(p.x + p.y + p.z)) { rec.gone = true; rec.rb.setEnabled(false); }
    }
  }

  // --------------------------------------------------- unified drivetrain
  // Solves ALL meshed gears (3D spur, 90° bevel, direction-dependent
  // self-locking worm) AND Open/Torsen differentials simultaneously in one
  // coupled Sequential Impulse (PGS) loop so full motor torque flows cleanly
  // through gear trains into differential outputs without phase lag.
  solveDrivetrain() {
    // 1. Propagate wakefulness across coupled meshes & differentials BEFORE
    // reading v0/w0/R so no woken body is ever skipped by syncPoses/recoverForces.
    const motorRunning = this.throttle !== 0;
    for (let pass = 0; pass < 3; pass++) {
      let woke = false;
      for (const m of this.meshes) {
        const A = m.a.e.rec, B = m.b.e.rec;
        if (A === B || (A.ground && B.ground)) continue;
        const aOn = (!A.ground && !A.asleep) || (motorRunning && A.joints.some(j => j.motor));
        const bOn = (!B.ground && !B.asleep) || (motorRunning && B.joints.some(j => j.motor));
        if (aOn && B.asleep && !B.ground) { this.ensureAwake(B); woke = true; }
        if (bOn && A.asleep && !A.ground) { this.ensureAwake(A); woke = true; }
      }
      for (const d of this.diffs) {
        const C = this.elements[d.carrier].rec, L = this.elements[d.left].rec, R = this.elements[d.right].rec;
        const any = (!C.ground && !C.asleep) || (!L.ground && !L.asleep) || (!R.ground && !R.asleep);
        if (!any) continue;
        for (const r of [C, L, R]) if (!r.ground && r.asleep) { this.ensureAwake(r); woke = true; }
      }
      if (!woke) break;
    }

    const gearList = this._gl ||= [];
    const diffList = this._dl ||= [];
    gearList.length = 0; diffList.length = 0;
    for (const rec of this.recs) rec.spins = null;

    // Closed-form shaft angular velocity under external torque impulse Q,
    // matching Rapier's ForceBased linear DC motor torque-speed curve.
    const spinVel = (s, Q) => {
      const free = s.w + s.ii * Q;
      if (!s.cap) return free;
      const denom = s.alpha > 1e8 ? (s.ii + s.bii) : (1 + s.alpha * (s.ii + s.bii));
      let jm = s.alpha > 1e8 ? (s.goal - free) / denom : (s.alpha * (s.goal - free)) / denom;
      if (jm > s.cap) jm = s.cap;
      else if (jm < -s.cap) jm = -s.cap;
      return free + s.ii * jm;
    };

    // Build gear mesh constraints
    for (const m of this.meshes) {
      const A = m.a.e.rec, B = m.b.e.rec;
      if (A === B || (A.ground && B.ground)) continue;
      if (A.asleep && B.asleep) continue;
      const na = rotVec(A.R, m.a.axis), nb = rotVec(B.R, m.b.axis);
      let p, t, armW = null, armS = null, worm = false;
      if (m.kind === 'spur') {
        const pa = world(A, m.a.c), pb = world(B, m.b.c);
        const d = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
        const up = d[0] * na[0] + d[1] * na[1] + d[2] * na[2];
        const dp = [d[0] - up * na[0], d[1] - up * na[1], d[2] - up * na[2]];
        const dist = Math.hypot(dp[0], dp[1], dp[2]);
        if (Math.abs(na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) < 0.95 || Math.abs(up) > 0.35 || dist < 1e-4 || dist > m.a.r + m.b.r + 0.16) { m.last = 0; m.on = false; continue; }
        const inv = 1 / dist, u = [dp[0] * inv, dp[1] * inv, dp[2] * inv];
        t = [na[1] * u[2] - na[2] * u[1], na[2] * u[0] - na[0] * u[2], na[0] * u[1] - na[1] * u[0]];
        p = [pa[0] + u[0] * m.a.r, pa[1] + u[1] * m.a.r, pa[2] + u[2] * m.a.r];
      } else if (m.kind === 'bevel') {
        if (Math.abs(na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) > 0.28) { m.last = 0; m.on = false; continue; }
        const pa = world(A, m.a.c), pb = world(B, m.b.c);
        const pA = [pa[0] + na[0] * m.a.faceOff - nb[0] * m.a.r, pa[1] + na[1] * m.a.faceOff - nb[1] * m.a.r, pa[2] + na[2] * m.a.faceOff - nb[2] * m.a.r];
        const pB = [pb[0] + nb[0] * m.b.faceOff - na[0] * m.b.r, pb[1] + nb[1] * m.b.faceOff - na[1] * m.b.r, pb[2] + nb[2] * m.b.faceOff - na[2] * m.b.r];
        if (Math.hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2]) > 0.35) { m.last = 0; m.on = false; continue; }
        p = [(pA[0] + pB[0]) * 0.5, (pA[1] + pB[1]) * 0.5, (pA[2] + pB[2]) * 0.5];
        const tx = na[1] * nb[2] - na[2] * nb[1], ty = na[2] * nb[0] - na[0] * nb[2], tz = na[0] * nb[1] - na[1] * nb[0];
        const tl = Math.hypot(tx, ty, tz) || 1;
        t = [tx / tl, ty / tl, tz / tl];
      } else {
        // worm (m.a) driving spur (m.b)
        if (Math.abs(na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2]) > 0.28) { m.last = 0; m.on = false; continue; }
        const pw = world(A, m.a.c), ps = world(B, m.b.c);
        const dw = [ps[0] - pw[0], ps[1] - pw[1], ps[2] - pw[2]];
        const alongW = dw[0] * na[0] + dw[1] * na[1] + dw[2] * na[2];
        const alongS = dw[0] * nb[0] + dw[1] * nb[1] + dw[2] * nb[2];
        const ux = dw[0] - alongW * na[0] - alongS * nb[0], uy = dw[1] - alongW * na[1] - alongS * nb[1], uz = dw[2] - alongW * na[2] - alongS * nb[2];
        const dist = Math.hypot(ux, uy, uz);
        if (Math.abs(alongW) > m.a.len + 0.25 || Math.abs(alongS) > 0.4 || dist < 1e-4 || Math.abs(dist - (m.a.r + m.b.r)) > 0.22) { m.last = 0; m.on = false; continue; }
        const u = [ux / dist, uy / dist, uz / dist];
        t = [nb[1] * u[2] - nb[2] * u[1], nb[2] * u[0] - nb[0] * u[2], nb[0] * u[1] - nb[1] * u[0]];
        p = [ps[0] - u[0] * m.b.r, ps[1] - u[1] * m.b.r, ps[2] - u[2] * m.b.r];
        const cx = na[1] * nb[2] - na[2] * nb[1], cy = na[2] * nb[0] - na[0] * nb[2], cz = na[0] * nb[1] - na[1] * nb[0];
        const sgn = cx * u[0] + cy * u[1] + cz * u[2] >= 0 ? 1 : -1;
        armW = sgn * m.b.r * (m.a.teeth || 1) / (m.b.teeth || 24);
        armS = m.b.r;
        worm = true;
      }
      if (!m.on) { m.on = true; m.err = 0; }
      const ga = this.gearSide(A, m.a, na, p, t, armW), gb = this.gearSide(B, m.b, nb, p, t, armS);
      if (ga.k + gb.k < 1e-9) continue;
      let cap = (worm ? 24 : 14) * NEWTON * DT;
      const ha = ga.base || A, hb = gb.base || B;
      if (ha !== hb) for (const h of [ha, hb]) if (!h.ground) cap = Math.min(cap, 0.5 * GRAVITY * DT * (h.assembly ? h.assembly.recs.reduce((q, r) => q + r.mass, 0) : h.mass));
      gearList.push({ m, ga, gb, t, p, cap, worm, j: 0, wq: 0 });
    }

    // Build differential constraints sharing the exact same canonical spin objects!
    for (const d of this.diffs) {
      const eC = this.elements[d.carrier], eL = this.elements[d.left], eR = this.elements[d.right];
      const C = eC.rec, L = eL.rec, R = eR.rec;
      if (C === L && C === R) continue;
      if (C.asleep && L.asleep && R.asleep) continue;
      if (C.ground && L.ground && R.ground) continue;
      const spC = this.shaftSpin(C, d.axis, d.p);
      const spL = this.shaftSpin(L, d.axis, d.p);
      const spR = this.shaftSpin(R, d.axis, d.p);
      if (spC.s.ii + spL.s.ii + spR.s.ii < 1e-9) continue;
      const maxJ = 24 * NEWTON * DT;
      diffList.push({ d, eC, eL, eR, C, L, R, spC, spL, spR, maxJ, jDiff: 0, jBias: 0 });
    }

    if (!gearList.length && !diffList.length) return;

    // Helper: direction-dependent worm torque reaction on worm shaft.
    // Forward drive (worm drives spur): reaction amplified by 1/WORM_EFF (sliding friction).
    // Reverse backdrive (spur tries to push worm): self-locking thread absorbs it (0 torque on worm).
    const wormTorque = (g, j, a0) => {
      const ideal = j * g.ga.arm;
      if (!ideal) return 0;
      const wDrive = spinVel(g.ga.s, a0);
      if (Math.abs(wDrive) < 1e-4) return 0;
      // Forward driving when spur reaction opposes the worm's motion
      return ideal * wDrive < 0 ? ideal / WORM_EFF : 0;
    };

    // Warm-start accumulated impulses for fast convergence
    for (const g of gearList) {
      g.j = Math.max(-g.cap, Math.min(g.cap, g.m.last * 0.9));
      g.wq = g.worm ? wormTorque(g, g.j, g.ga.s.Q) : g.j * g.ga.arm;
      g.ga.s.Q += g.wq;
      g.gb.s.Q -= g.j * g.gb.arm;
    }
    for (const df of diffList) {
      df.jDiff = Math.max(-df.maxJ, Math.min(df.maxJ, (df.d.lastDiff || 0) * 0.9));
      const jbCap = df.d.preload * NEWTON * DT + df.d.bias * Math.abs(df.jDiff);
      df.jBias = Math.max(-jbCap, Math.min(jbCap, (df.d.lastBias || 0) * 0.9));
      df.spC.s.Q += 2 * df.jDiff * df.spC.sign;
      df.spL.s.Q += (-df.jDiff - df.jBias) * df.spL.sign;
      df.spR.s.Q += (-df.jDiff + df.jBias) * df.spR.sign;
    }

    // Coupled Projected Gauss-Seidel loop across gears + differentials + Torsen clutches
    const ITERS = diffList.length ? 24 : 16;
    for (let it = 0; it < ITERS; it++) {
      for (const g of gearList) {
        const { ga, gb } = g;
        const a0 = ga.s.Q - g.wq, b0 = gb.s.Q + g.j * gb.arm;
        const bias = ga.lin - gb.lin + (g.worm ? 0.08 : 0.15) / DT * g.m.err;
        const give = g.worm ? 0.4 * GIVE : GIVE;
        const off = j => {
          const wq = g.worm ? wormTorque(g, j, a0) : j * ga.arm;
          return (ga.k ? spinVel(ga.s, a0 + wq) * ga.arm : 0) - (gb.k ? spinVel(gb.s, b0 - j * gb.arm) * gb.arm : 0) + bias + give * j;
        };
        let lo = -g.cap, hi = g.cap;
        if (off(lo) >= 0) hi = lo;
        else if (off(hi) <= 0) lo = hi;
        else if (Math.abs(off(g.j)) >= 1e-7) {
          for (let k = 0; k < 36 && hi - lo > 1e-7; k++) {
            const mid = (lo + hi) * 0.5;
            if (off(mid) > 0) hi = mid; else lo = mid;
          }
          g.j = (lo + hi) * 0.5;
        }
        if (lo === hi) g.j = lo;
        g.wq = g.worm ? wormTorque(g, g.j, a0) : g.j * ga.arm;
        ga.s.Q = a0 + g.wq;
        gb.s.Q = b0 - g.j * gb.arm;
      }

      for (const df of diffList) {
        const { d, spC, spL, spR, maxJ } = df;
        // (a) Kinematic constraint: wL + wR - 2*wC = 0
        const qC0 = spC.s.Q - 2 * df.jDiff * spC.sign;
        const qL0 = spL.s.Q + df.jDiff * spL.sign;
        const qR0 = spR.s.Q + df.jDiff * spR.sign;
        const baum = (0.1 / DT) * (d.err || 0);
        const fDiff = jd => (
          spinVel(spL.s, qL0 - jd * spL.sign) * spL.sign +
          spinVel(spR.s, qR0 - jd * spR.sign) * spR.sign -
          2 * spinVel(spC.s, qC0 + 2 * jd * spC.sign) * spC.sign + baum
        );
        let lo = -maxJ, hi = maxJ;
        // fDiff is strictly decreasing in jd
        if (fDiff(lo) <= 0) hi = lo;
        else if (fDiff(hi) >= 0) lo = hi;
        else if (Math.abs(fDiff(df.jDiff)) >= 1e-7) {
          for (let k = 0; k < 32 && hi - lo > 1e-7; k++) {
            const mid = (lo + hi) * 0.5;
            if (fDiff(mid) > 0) lo = mid; else hi = mid;
          }
          df.jDiff = (lo + hi) * 0.5;
        }
        if (lo === hi) df.jDiff = lo;
        spC.s.Q = qC0 + 2 * df.jDiff * spC.sign;
        spL.s.Q = qL0 - df.jDiff * spL.sign;
        spR.s.Q = qR0 - df.jDiff * spR.sign;

        // (b) Torsen torque-biasing clutch between L and R (zero net torque on carrier)
        if (d.bias > 0 || d.preload > 0) {
          const jBiasMax = d.preload * NEWTON * DT + d.bias * Math.abs(df.jDiff);
          const qLb = spL.s.Q + df.jBias * spL.sign;
          const qRb = spR.s.Q - df.jBias * spR.sign;
          const fBias = jb => (
            spinVel(spL.s, qLb - jb * spL.sign) * spL.sign -
            spinVel(spR.s, qRb + jb * spR.sign) * spR.sign
          );
          let blo = -jBiasMax, bhi = jBiasMax;
          if (jBiasMax <= 1e-9) { blo = bhi = 0; }
          else if (fBias(blo) <= 0) bhi = blo;
          else if (fBias(bhi) >= 0) blo = bhi;
          else if (Math.abs(fBias(df.jBias)) >= 1e-7) {
            for (let k = 0; k < 28 && bhi - blo > 1e-7; k++) {
              const mid = (blo + bhi) * 0.5;
              if (fBias(mid) > 0) blo = mid; else bhi = mid;
            }
            df.jBias = (blo + bhi) * 0.5;
          }
          if (blo === bhi) df.jBias = blo;
          spL.s.Q = qLb - df.jBias * spL.sign;
          spR.s.Q = qRb + df.jBias * spR.sign;
        }
      }
    }

    // Apply converged gear tooth impulses & update position error
    for (const g of gearList) {
      g.m.last = g.j;
      const vA = g.ga.lin + spinVel(g.ga.s, g.ga.s.Q) * g.ga.arm;
      const vB = g.gb.lin + spinVel(g.gb.s, g.gb.s.Q) * g.gb.arm;
      if (Math.abs(g.j) >= g.cap * 0.995) {
        g.m.err = 0;
        if (this.onGearSkip && Math.abs(vA - vB) > 2.0 && this.time - this.lastGearSkip > 0.055) {
          this.lastGearSkip = this.time;
          this.onGearSkip(Math.abs(g.j) / (NEWTON * DT));
        }
      } else {
        g.m.err = Math.max(-0.04, Math.min(0.04, g.m.err + (vA - vB) * DT));
      }
      this.applyTooth(g.ga, g.p, g.t, g.j, g.worm ? g.wq : null);
      this.applyTooth(g.gb, g.p, g.t, -g.j, null);
    }

    // Apply converged differential impulses & update kinematic error
    const applyAxTq = (rec, el, nc, ca, tq) => {
      if (rec.ground || !tq) return;
      rec.rb.addTorque({ x: nc[0] * tq / DT, y: nc[1] * tq / DT, z: nc[2] * tq / DT }, true);
      rec.pushed = true;
      const o = 6 * el.i + 3;
      for (let i = 0; i < 3; i++) { const v = tq * ca[i]; this.fresh[o + i] += v; rec.sumJ[3 + i] += v; }
    };
    for (const df of diffList) {
      const { d, eC, eL, eR, C, L, R, spC, spL, spR } = df;
      d.lastDiff = df.jDiff;
      d.lastBias = df.jBias;
      const wC = spinVel(spC.s, spC.s.Q) * spC.sign;
      const wL = spinVel(spL.s, spL.s.Q) * spL.sign;
      const wR = spinVel(spR.s, spR.s.Q) * spR.sign;
      d.err = Math.max(-0.04, Math.min(0.04, (d.err || 0) + (wL + wR - 2 * wC) * DT));
      applyAxTq(C, eC, spC.nc, spC.ca, 2 * df.jDiff * spC.sign);
      applyAxTq(L, eL, spL.nc, spL.ca, (-df.jDiff - df.jBias) * spL.sign);
      applyAxTq(R, eR, spR.nc, spR.ca, (-df.jDiff + df.jBias) * spR.sign);
    }

    for (const rec of this.recs) rec.spins = null;
  }

  // Canonical axial spin state for a body about a local axis through `pt`.
  // Canonicalizes axis sign so opposite-facing gears on the same shaft share
  // one spin state without sign-flip bugs.
  shaftSpin(rec, localAxis, pt) {
    const a = localAxis;
    const sign = Math.abs(a[0]) > 0.1 ? (a[0] >= 0 ? 1 : -1) : Math.abs(a[1]) > 0.1 ? (a[1] >= 0 ? 1 : -1) : (a[2] >= 0 ? 1 : -1);
    const ca = [a[0] * sign, a[1] * sign, a[2] * sign];
    const nc = rotVec(rec.R, ca);
    if (rec.ground) return { sign, ca, nc, joint: null, base: null, s: { w: 0, ii: 0, bii: 0, cap: 0, alpha: 1e9, goal: 0, Q: 0 } };
    // Pick the best coaxial support joint (prefer motorized > external/ground > non-diffInternal)
    let joint = null, bestRank = -1;
    for (const j of rec.joints) {
      const dd = Math.abs(j.axis[0] * ca[0] + j.axis[1] * ca[1] + j.axis[2] * ca[2]);
      if (dd < 0.9) continue;
      const dx = pt[0] - j.p[0], dy = pt[1] - j.p[1], dz = pt[2] - j.p[2];
      const along = dx * j.axis[0] + dy * j.axis[1] + dz * j.axis[2];
      if (Math.hypot(dx - along * j.axis[0], dy - along * j.axis[1], dz - along * j.axis[2]) >= 0.15) continue;
      const other = j.A === rec ? j.B : j.A;
      const rank = (j.motor ? 8 : 0) + (other.ground ? 4 : 0) + (j.diffInternal ? 0 : 2);
      if (rank > bestRank) { bestRank = rank; joint = j; }
    }
    rec.spins ||= new Map();
    const key = `${Math.round(ca[0] * 10)},${Math.round(ca[1] * 10)},${Math.round(ca[2] * 10)}`;
    let spin = rec.spins.get(key);
    if (!spin) {
      const I = rec.I, om = rec.w0;
      const Iax = Math.max(1e-4, I[0] * ca[0] * ca[0] + I[4] * ca[1] * ca[1] + I[8] * ca[2] * ca[2] + 2 * (I[1] * ca[0] * ca[1] + I[2] * ca[0] * ca[2] + I[5] * ca[1] * ca[2]));
      const dx = pt[0] - rec.com[0], dy = pt[1] - rec.com[1], dz = pt[2] - rec.com[2];
      const along = dx * ca[0] + dy * ca[1] + dz * ca[2];
      const dPerpSq = (dx - along * ca[0]) ** 2 + (dy - along * ca[1]) ** 2 + (dz - along * ca[2]) ** 2;
      const Iy = Iax + (joint ? rec.mass * dPerpSq : 0);
      spin = { w: om.x * nc[0] + om.y * nc[1] + om.z * nc[2], ii: joint ? 1 / Iy : 1 / (Iax + rec.mass * 50), bii: 0, cap: 0, alpha: 1e9, goal: 0, Q: 0 };
      if (joint && !joint.diffInternal) {
        const on = !!(joint.motor && this.throttle !== 0);
        const base = joint.A === rec ? joint.B : joint.A, b = base.ground ? null : base.w0;
        const jSign = (joint.axis[0] * ca[0] + joint.axis[1] * ca[1] + joint.axis[2] * ca[2]) >= 0 ? 1 : -1;
        const wBase = b ? b.x * nc[0] + b.y * nc[1] + b.z * nc[2] : 0;
        if (!base.ground) {
          // Rotate world axis nc into base's local frame for exact axial inertia
          const ba = local(base, nc), bI = base.I;
          const bIax = Math.max(1e-4, bI[0] * ba[0] * ba[0] + bI[4] * ba[1] * ba[1] + bI[8] * ba[2] * ba[2] + 2 * (bI[1] * ba[0] * ba[1] + bI[2] * ba[0] * ba[2] + bI[5] * ba[1] * ba[2]));
          spin.bii = 1 / bIax;
        }
        if (on) {
          const wNoLoad = joint.rpm * (this.throttle ?? 1) * Math.PI / 30 * jSign * (joint.A === rec ? -1 : 1);
          const ramp = Math.max(0.15, this.motorRamp);
          spin.cap = joint.torque * ramp * NEWTON * DT;
          spin.alpha = (1.8 * joint.torque * NEWTON / Math.max(1, Math.abs(wNoLoad))) * DT;
          spin.goal = wBase + wNoLoad;
        } else {
          const fric = joint.motor ? (joint.offFriction ?? joint.friction) : joint.friction;
          spin.cap = fric * NEWTON * DT;
          spin.alpha = 1e9;
          spin.goal = wBase;
        }
      }
      rec.spins.set(key, spin);
    }
    const base = joint && !joint.diffInternal ? (joint.A === rec ? joint.B : joint.A) : null;
    return { sign, ca, nc, joint: joint && !joint.diffInternal ? joint : null, base, s: spin };
  }

  // How one gear answers a push along the teeth about its own 3D axis.
  gearSide(rec, gear, n, p, t, armOverride = null) {
    const c = world(rec, gear.c), r = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
    const geomArm = armOverride !== null ? armOverride : n[0] * (r[1] * t[2] - r[2] * t[1]) + n[1] * (r[2] * t[0] - r[0] * t[2]) + n[2] * (r[0] * t[1] - r[1] * t[0]);
    const sp = this.shaftSpin(rec, gear.axis, gear.c);
    const arm = geomArm * sp.sign;
    if (rec.ground) return { rec, gear, nc: sp.nc, ca: sp.ca, arm, k: 0, s: sp.s, lin: 0, joint: null, base: null };
    const wv = rec.v0, om = rec.w0;
    const cm = world(rec, rec.com), q = [c[0] - cm[0], c[1] - cm[1], c[2] - cm[2]];
    const lin = armOverride !== null ? 0 : (wv.x + om.y * q[2] - om.z * q[1]) * t[0] + (wv.y + om.z * q[0] - om.x * q[2]) * t[1] + (wv.z + om.x * q[1] - om.y * q[0]) * t[2];
    return { rec, gear, nc: sp.nc, ca: sp.ca, arm, k: arm * arm * sp.s.ii, s: sp.s, lin, joint: sp.joint, base: sp.base };
  }

  // The push is spread over the step, so that a motor can work against it.
  // For a worm gear, `tqOverride` applies the direction-dependent worm shaft
  // torque while preserving full linear thrust reaction on the support frame.
  applyTooth(g, p, t, j, tqOverride = null) {
    if (!j && !tqOverride) return;
    const { rec, gear, base } = g, e = gear.e, J = [t[0] * j, t[1] * j, t[2] * j];
    const F = { x: J[0] / DT, y: J[1] / DT, z: J[2] / DT };
    if (base) {
      const tq = tqOverride !== null ? tqOverride : j * g.arm;
      if (tq) {
        const wx = g.nc[0] * tq, wy = g.nc[1] * tq, wz = g.nc[2] * tq;
        rec.rb.addTorque({ x: wx / DT, y: wy / DT, z: wz / DT }, true); rec.pushed = true;
        const o = 6 * e.i + 3;
        for (let i = 0; i < 3; i++) { const v = tq * g.ca[i]; this.fresh[o + i] += v; rec.sumJ[3 + i] += v; }
      }
      if (j) {
        const be = this.elements[g.joint.A === rec ? g.joint.b : g.joint.a];
        const at = g.joint.pAvg || g.joint.p, wp = world(base, at), l = local(base, J);
        if (!base.ground) { base.rb.addForceAtPoint(F, { x: wp[0], y: wp[1], z: wp[2] }, true); base.pushed = true; }
        this.push(base, be, at[0], at[1], at[2], l[0], l[1], l[2]);
      }
    } else if (j) {
      if (!rec.ground) { rec.rb.addForceAtPoint(F, { x: p[0], y: p[1], z: p[2] }, true); rec.pushed = true; }
      const l = local(rec, J), q = unworld(rec, p);
      this.push(rec, e, q[0], q[1], q[2], l[0], l[1], l[2]);
    }
  }

  // --------------------------------------------------------------- the hand
  startGrab(inf, point) {
    const rec = inf.rec;
    if (inf.el < 0 && !rec.prop) return false;
    this.grab = { rec, el: inf.el, p: unworld(rec, [point.x, point.y, point.z]), target: { ...point }, force: 0, max: 30 };
    if (!rec.ground) wake(rec.rb);
    return true;
  }
  endGrab() { this.grab = null; }
  // A stiff elastic band from the grabbed spot to the pointer, solved ahead so
  // it cannot overshoot whatever the weight or rotational leverage of the piece.
  pullGrab() {
    const g = this.grab, rec = g.rec;
    const p = world(rec, g.p), d = [g.target.x - p[0], g.target.y - p[1], g.target.z - p[2]];
    const dlen = Math.hypot(d[0], d[1], d[2]);
    const K = (0.25 + 0.035 * dlen) * NEWTON;
    let J;
    if (rec.ground) J = d.map(v => K * v * DT);
    else {
      wake(rec.rb);
      const cm = world(rec, rec.com), r = [p[0] - cm[0], p[1] - cm[1], p[2] - cm[2]];
      const v = rec.rb.linvel(), w = rec.rb.angvel();
      const u = [v.x + w.y * r[2] - w.z * r[1], v.y + w.z * r[0] - w.x * r[2], v.z + w.x * r[1] - w.y * r[0]];
      // effective mass at the grabbed point (3x3)
      const M = rec.R, V = rec.Iinv, im = 1 / rec.mass;
      const rl = [M[0] * r[0] + M[3] * r[1] + M[6] * r[2], M[1] * r[0] + M[4] * r[1] + M[7] * r[2], M[2] * r[0] + M[5] * r[1] + M[8] * r[2]];
      const ul = [M[0] * u[0] + M[3] * u[1] + M[6] * u[2], M[1] * u[0] + M[4] * u[1] + M[7] * u[2], M[2] * u[0] + M[5] * u[1] + M[8] * u[2]];
      const dl = [M[0] * d[0] + M[3] * d[1] + M[6] * d[2], M[1] * d[0] + M[4] * d[1] + M[7] * d[2], M[2] * d[0] + M[5] * d[1] + M[8] * d[2]];
      const X = [0, -rl[2], rl[1], rl[2], 0, -rl[0], -rl[1], rl[0], 0];
      const A = new Float64Array(9), B = new Float64Array(9);
      const XV = mul3(X, V), Q = mul3(XV, X);
      // Directional effective mass at the grabbed point (handles wheel rims & long beams cleanly)
      let invMeff = im - (Q[0] + Q[4] + Q[8]) / 3;
      if (dlen > 1e-4) {
        const dx = dl[0] / dlen, dy = dl[1] / dlen, dz = dl[2] / dlen;
        const qd = dx * (Q[0] * dx + Q[1] * dy + Q[2] * dz) + dy * (Q[3] * dx + Q[4] * dy + Q[5] * dz) + dz * (Q[6] * dx + Q[7] * dy + Q[8] * dz);
        invMeff = im - qd;
      }
      const meff = Math.max(0.05 * rec.mass, Math.min(rec.mass, 1 / Math.max(im, invMeff)));
      const C = 2 * 0.9 * Math.sqrt(K * meff), h = DT * (K * DT + C);
      for (let i = 0; i < 9; i++) A[i] = h * ((i % 4 === 0 ? im : 0) - Q[i]);
      A[0] += 1; A[4] += 1; A[8] += 1;
      inv3(A, B);
      const s = [0, 1, 2].map(i => DT * (K * (dl[i] - DT * ul[i]) - C * ul[i]));
      const jl = [B[0] * s[0] + B[1] * s[1] + B[2] * s[2], B[3] * s[0] + B[4] * s[1] + B[5] * s[2], B[6] * s[0] + B[7] * s[1] + B[8] * s[2]];
      J = [M[0] * jl[0] + M[1] * jl[1] + M[2] * jl[2], M[3] * jl[0] + M[4] * jl[1] + M[5] * jl[2], M[6] * jl[0] + M[7] * jl[1] + M[8] * jl[2]];
      const lift = Math.min(rec.mass * GRAVITY * DT, g.max * NEWTON * DT);
      J[1] += lift * Math.max(0, Math.min(1, d[1]));        // carry the weight of a free piece once pulled upwards
    }
    const cap = g.max * NEWTON * DT, len = Math.hypot(J[0], J[1], J[2]);
    if (len > cap) for (let i = 0; i < 3; i++) J[i] *= cap / len;
    g.force += (Math.min(len, cap) / DT / NEWTON - g.force) * 0.08;
    g.at = p;
    if (!rec.ground) {
      rec.rb.applyImpulseAtPoint({ x: J[0], y: J[1], z: J[2] }, { x: p[0], y: p[1], z: p[2] }, true);
      const w = rec.rb.angvel(), k = 1 - 6 * DT;            // the hand steadies the spin a little
      rec.rb.setAngvel({ x: w.x * k, y: w.y * k, z: w.z * k }, true);
    }
    if (rec.tracked && g.el >= 0) {
      const l = local(rec, J);
      this.push(rec, this.elements[g.el], g.p[0], g.p[1], g.p[2], l[0], l[1], l[2]);
      if (!rec.ground) {
        // w0 was read after the pull, so leave the pull out of what it must explain
        rec.rb.linvel(rec.v0); rec.rb.angvel(rec.w0);
        const s = rec.sumJ, X = g.p[0] - rec.com[0], Y = g.p[1] - rec.com[1], Z = g.p[2] - rec.com[2];
        s[0] -= l[0]; s[1] -= l[1]; s[2] -= l[2];
        s[3] -= Y * l[2] - Z * l[1]; s[4] -= Z * l[0] - X * l[2]; s[5] -= X * l[1] - Y * l[0];
      }
    }
  }

  // -------------------------------------------------------- things to throw
  addProp(kind, size, mass, pos, vel, spin) {
    const ball = kind === 'ball';
    const d = R.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y, pos.z).setCcdEnabled(true).setSoftCcdPrediction(2);
    if (vel) d.setLinvel(vel.x, vel.y, vel.z);
    if (!ball) d.setAdditionalSolverIterations(Math.min(16, Math.ceil(mass / 6)));   // heavy on light: takes more rounds to settle
    if (spin) d.setAngvel(spin);
    const rec = new Rec(this.world.createRigidBody(d));
    rec.prop = { kind, size, mass }; rec.high = this.base; this.stale = true;
    rec.mass = mass;
    const cd = ball ? R.ColliderDesc.ball(size.r) : R.ColliderDesc.cylinder(size.h / 2, size.r);
    cd.setMass(mass);
    const list = [];
    this.addCollider(
      cd, rec, null, [0, 0, 0], null, list,
      ball ? 0.28 : 0.38,
      ball ? 0.32 : 0.14,
      ball ? 'iron' : 'brass',
      ball ? null : (R.CoefficientCombineRule ? R.CoefficientCombineRule.Min : null)
    );
    rec.cols = list;
    const I = ball ? [0.4, 0.4, 0.4].map(k => k * mass * size.r ** 2)
      : [mass * (3 * size.r ** 2 + size.h ** 2) / 12, mass * size.r ** 2 / 2, mass * (3 * size.r ** 2 + size.h ** 2) / 12];
    rec.I.set([I[0], 0, 0, 0, I[1], 0, 0, 0, I[2]]); inv3(rec.I, rec.Iinv);
    copyV(rec.pos, pos); copyV(rec.prevPos, pos);
    this.recs.push(rec); this.props.push(rec);
    if (this.props.length > 40) this.removeProp(this.props[0]);
    return rec;
  }
  removeProp(rec) {
    this.props.splice(this.props.indexOf(rec), 1); this.stale = true;
    for (const c of rec.cols) this.dropCollider(c);
    this.world.removeRigidBody(rec.rb);
    rec.alive = false;
    if (this.grab?.rec === rec) this.grab = null;
    this.recs = this.recs.filter(r => r.alive);
  }
  clearProps() {
    if (!this.props.length) return 0;
    const n = this.props.length;
    for (const rec of [...this.props]) this.removeProp(rec);
    for (const r of this.recs) if (!r.ground && !r.gone) wake(r.rb);
    return n;
  }

  // strength 0..1; runs for `seconds`, easing in and out. Asked again while it
  // runs, it just goes on longer, at the new strength.
  quake(strength, seconds = 5) { if (!this.quakeAmp) this.quakeStart = this.time; this.quakeGoal = strength; this.quakeEnd = this.time + seconds; }
  shakeGround() {
    const goal = this.time < this.quakeEnd ? this.quakeGoal : 0;
    if (!goal && this.quakeAmp < 0.004) {
      if (this.quakeAmp || this.shift) { this.quakeAmp = this.quakeRate = 0; this.quakeAcc = [0, 0, 0]; this.quakeVel = [0, 0, 0]; this.shift = null; this.ground.rb.setNextKinematicTranslation({ x: 0, y: 0, z: 0 }); }
      return;
    }
    // the strength follows its goal like a damped spring, without jerks
    this.quakeRate += DT * (81 * (goal - this.quakeAmp) - 18 * this.quakeRate);
    this.quakeAmp = Math.max(1e-6, this.quakeAmp + DT * this.quakeRate);
    const t = this.time - this.quakeStart, peak = this.quakeAmp * 1.3 * GRAVITY;
    // Subtract initial phase offset so the table starts smoothly at (0, 0, 0)
    const wave = list => { let x = 0; for (const [a, f, ph] of list) { const w = 2 * Math.PI * f; x += a * peak / (w * w) * (Math.sin(w * t + ph) - Math.sin(ph)); } return x; };
    const next = [
      wave([[0.55, 3.1, 0], [0.45, 5.3, 1], [0.3, 8.9, 2]]),
      wave([[0.18, 6.7, 0.3], [0.14, 11.3, 1.9]]),
      wave([[0.45, 3.7, 0.5], [0.4, 6.1, 2], [0.3, 9.7, 4]]),
    ];
    // where the table is, was and will be, one step apart
    const [was, is] = this.shift || [[0, 0, 0], [0, 0, 0]];
    this.shift = [is, next];
    this.quakeVel = is.map((v, i) => (v - was[i]) / DT);
    this.quakeAcc = is.map((v, i) => (next[i] - 2 * v + was[i]) / (DT * DT));
    this.ground.rb.setNextKinematicTranslation({ x: is[0], y: is[1], z: is[2] });
    if (t < 2 * DT || this.steps % 30 === 0) for (const r of this.recs) if (!r.ground && !r.gone) r.rb.wakeUp();
  }

  // Raise everything joined to an element (axles included) and let go.
  // height is the gap under the lowest corner, in studs; tilt in radians.
  lift(elIndex, height, tilt = 0.3, turnTo = 0.7) {
    const e0 = this.elements[elIndex];
    if (!e0) return null;
    // off the baseplate first: the model itself, or the stands its axles sit on
    const g = this.ground, asm = e0.rec.assembly;
    const from = e0.rec.ground ? [e0] : asm?.onGround ? asm.joints.flatMap(j => [j.a, j.b]).map(i => this.elements[i]).filter(e => e.rec.ground) : [];
    if (from.length) {
      const seen = new Uint8Array(this.elements.length);
      for (const s of from) if (!seen[s.i]) for (const e of this.component(s, seen).els) for (const b of [...e.bonds]) if (b.a < 0) this.cut(b);
      g.bonds = g.bonds.filter(b => b.alive);
      const parts = this.pieces(g);
      for (const r of this.recs) { copyV(r.v1, r.v0); copyV(r.w1, r.w0); }
      if (parts) this.split(g, parts, 1);
      this.changed = false; this.syncJoints();
    }
    const recs = [...(e0.rec.assembly ? e0.rec.assembly.recs : [e0.rec])];
    // weights standing on it go up with it
    for (let k = 0; k < recs.length; k++) for (const p of this.pairs.values()) for (const [a, b] of [[p.a, p.b], [p.b, p.a]])
      if (a.rec === recs[k] && b.rec.prop && !recs.includes(b.rec) && b.rec.pos.y > 0.4 + (b.rec.prop.size.h / 2 || b.rec.prop.size.r)) recs.push(b.rec);
    let m = 0; const c = [0, 0, 0];
    for (const r of recs) { const w = world(r, r.com); m += r.mass; for (let i = 0; i < 3; i++) c[i] += r.mass * w[i]; }
    for (let i = 0; i < 3; i++) c[i] /= m;
    const s = Math.sin(tilt / 2), q = { x: s * Math.cos(turnTo), y: 0, z: s * Math.sin(turnTo), w: Math.cos(tilt / 2) };
    const next = recs.map(r => {
      const t = rot(q, r.pos.x - c[0], r.pos.y - c[1], r.pos.z - c[2]);
      r.home = [{ ...r.pos }, { ...r.quat }];
      return { r, q: mulQ(q, r.quat), t: [t[0] + c[0], t[1] + c[1], t[2] + c[2]] };
    });
    let low = Infinity;
    for (const { r, q: nq, t } of next) for (const e of r.els) for (const p of corners(e)) low = Math.min(low, rot(nq, p[0], p[1], p[2])[1] + t[1]);
    for (const { r, q: nq, t } of next) {
      const p = { x: t[0], y: t[1] - low + height, z: t[2] };
      r.rb.setTranslation(p, true); r.rb.setRotation(nq, true);
      r.rb.setLinvel({ x: 0, y: 0, z: 0 }, true); r.rb.setAngvel({ x: 0, y: 0, z: 0 }, true);
      r.energy = 0; copyV(r.pos, p); copyV(r.prevPos, p); copyQ(r.quat, nq); copyQ(r.prevQuat, nq); r.asleep = false;
      for (const e of r.els) for (let o = 6 * e.i, k = 0; k < 6; k++, o++) this.load[o] = this.prevLoad[o] = this.steady[o] = this.steadyT[o] = 0;
    }
    this.stale = true;
    if (this.base) this.clearStuds();
    return recs;
  }

  // ----------------------------------------------------------------- queries
  raycast(o, d, max = 2000) {
    if (this.stale) return this.slowRay(o, d, max);
    const hit = this.world.castRay(new R.Ray(o, d), max, true);
    if (!hit) return null;
    const inf = this.info.get(hit.collider.handle);
    const t = hit.timeOfImpact ?? hit.toi;
    return inf ? { inf, t, point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t } } : null;
  }
  // The engine's search tree is only brought up to date by a step. While paused
  // on something new, ask every collider in turn.
  slowRay(o, d, max) {
    const ray = new R.Ray(o, d); let best = null, t = max;
    for (const inf of this.info.values()) { const k = inf.col.castRay(ray, t, true); if (k >= 0 && k < t) { t = k; best = inf; } }
    return best ? { inf: best, t, point: { x: o.x + d.x * t, y: o.y + d.y * t, z: o.z + d.z * t } } : null;
  }
  // Is there room for an upright cylinder here? Returns true when it is clear.
  // Undo a lift that has not been let go: everything back where it stood.
  putBack(recs) {
    for (const r of recs) if (r.home) {
      const [p, q] = r.home; r.home = null;
      r.rb.setTranslation(p, true); r.rb.setRotation(q, true);
      copyV(r.pos, p); copyV(r.prevPos, p); copyQ(r.quat, q); copyQ(r.prevQuat, q);
    }
    this.stale = true;
    // it is off the baseplate for good, so it now stands on the studs
    const up = this.base ? STUD_H - Math.min(...recs.filter(r => r.els.length).map(r => this.lowest(r))) : 0;
    if (up > 0) for (const r of recs) { r.pos.y += up; copyV(r.prevPos, r.pos); r.rb.setTranslation(r.pos, true); }
    if (this.base) this.clearStuds();
  }
  // Is there room for a round thing, r wide and h high, centred here?
  roomFor(x, y, z, r, h) {
    const shape = new R.Cylinder(h / 2, r), q = { x: 0, y: 0, z: 0, w: 1 }, p = { x, y, z };
    if (!this.stale) return !this.world.intersectionWithShape(p, q, shape);
    for (const inf of this.info.values()) if (inf.col.intersectsShape(shape, p, q)) return false;
    return true;
  }
  stats() {
    let pieces = 0, worst = 0;
    for (const r of this.recs) { if (r.ground) { pieces += r.els.length ? 1 : 0; } else if (!r.prop) pieces++; }
    for (const b of this.bonds) if (b.alive && b.vis > worst) worst = b.vis;
    return { pieces, worst, broken: this.brokenBonds, bonds: this.bonds.length };
  }
  relax(dt) {                                   // let the shown strain fade after a knock
    const k = Math.exp(-dt / 0.35);
    for (const b of this.bonds) b.vis = Math.max(Math.min(1, b.r), Math.min(1, b.vis) * k);
  }
}

// ------------------------------------------------------------------ helpers
const wake = rb => { if (rb.isSleeping()) rb.wakeUp(); };
const copyV = (a, b) => { a.x = b.x; a.y = b.y; a.z = b.z; return a; };
const copyQ = (a, b) => { a.x = b.x; a.y = b.y; a.z = b.z; a.w = b.w; return a; };
const along = (v, w, r, n) => (v.x + w.y * r[2] - w.z * r[1]) * n[0] + (v.y + w.z * r[0] - w.x * r[2]) * n[1] + (v.z + w.x * r[1] - w.y * r[0]) * n[2];
const mix = (o, a, b, s) => { o.x = a.x + s * (b.x - a.x); o.y = a.y + s * (b.y - a.y); o.z = a.z + s * (b.z - a.z); return o; };
export function rot(q, x, y, z) {
  const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
  return [x + q.w * tx + q.y * tz - q.z * ty, y + q.w * ty + q.z * tx - q.x * tz, z + q.w * tz + q.x * ty - q.y * tx];
}
const rotInv = (q, v) => rot({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v[0], v[1], v[2]);
const mulQ = (a, b) => ({
  x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y, y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
  z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w, w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
});
function toMat(q, m) {
  const { x, y, z, w } = q;
  m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y - w * z); m[2] = 2 * (x * z + w * y);
  m[3] = 2 * (x * y + w * z); m[4] = 1 - 2 * (x * x + z * z); m[5] = 2 * (y * z - w * x);
  m[6] = 2 * (x * z - w * y); m[7] = 2 * (y * z + w * x); m[8] = 1 - 2 * (x * x + y * y);
  return m;
}
function rotVec(M, v) { return [M[0] * v[0] + M[1] * v[1] + M[2] * v[2], M[3] * v[0] + M[4] * v[1] + M[5] * v[2], M[6] * v[0] + M[7] * v[1] + M[8] * v[2]]; }
export const world = (rec, p) => { const v = rot(rec.quat, p[0], p[1], p[2]); return [v[0] + rec.pos.x, v[1] + rec.pos.y, v[2] + rec.pos.z]; };
const unworld = (rec, p) => rotInv(rec.quat, [p[0] - rec.pos.x, p[1] - rec.pos.y, p[2] - rec.pos.z]);
const local = (rec, v) => rotInv(rec.quat, v);
function arm(rec, p, out) {
  const r = rot(rec.quat, p[0] - rec.com[0], p[1] - rec.com[1], p[2] - rec.com[2]);
  out[0] = r[0]; out[1] = r[1]; out[2] = r[2];
}
function mul3(a, b) {
  const o = new Float64Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[3 * i + j] = a[3 * i] * b[j] + a[3 * i + 1] * b[3 + j] + a[3 * i + 2] * b[6 + j];
  return o;
}
function inv3(m, o) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, k = 1 / (a * A + b * B + c * C);
  o[0] = A * k; o[1] = (c * h - b * i) * k; o[2] = (b * f - c * e) * k;
  o[3] = B * k; o[4] = (a * i - c * g) * k; o[5] = (c * d - a * f) * k;
  o[6] = C * k; o[7] = (b * g - a * h) * k; o[8] = (a * e - b * d) * k;
  return o;
}
// Axis-aligned boxes round an element's shapes in build coordinates.
const boxes = e => (e.boxes ||= e.shapes.map(s => {
  const P = [...corners({ shapes: [s] })], pick = (f, k) => f(...P.map(p => p[k]));
  return [pick(Math.min, 0), pick(Math.min, 1), pick(Math.min, 2), pick(Math.max, 0), pick(Math.max, 1), pick(Math.max, 2)];
}));
export function* corners(e) {
  for (const s of e.shapes) {
    if (s.k === 'hull') { yield* s.pts; continue; }
    const h = s.k === 'box' ? s.h : s.k === 'cylY' ? [s.r, s.hh, s.r] : s.k === 'cylX' ? [s.hh, s.r, s.r] : [s.r, s.r, s.hh];
    for (let k = 0; k < 8; k++) yield [s.c[0] + (k & 1 ? h[0] : -h[0]), s.c[1] + (k & 2 ? h[1] : -h[1]), s.c[2] + (k & 4 ? h[2] : -h[2])];
  }
}
// Cover a set of stud cells with a few rectangles.
function mergeCells(cells) {
  const left = new Map(cells.map(s => [cellKey(s[0], s[1], s[2]), s])), out = [];
  const has = (x, y, z) => left.has(cellKey(x, y, z));
  for (const [x, y, z] of cells) {
    if (!has(x, y, z)) continue;
    let a = x, b = z;
    while (has(a + 1, y, z)) a++;
    grow: while (true) { for (let i = x; i <= a; i++) if (!has(i, y, b + 1)) break grow; b++; }
    for (let i = x; i <= a; i++) for (let k = z; k <= b; k++) left.delete(cellKey(i, y, k));
    out.push({ x0: x - 0.5, x1: a + 0.5, z0: z - 0.5, z1: b + 0.5, y });
  }
  return out;
}
