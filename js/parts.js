// Part catalogue and the compiler that turns a build into physics elements.
//
// Units used everywhere in the game:
//   1 unit = 1 stud pitch = 8 mm      mass = gram      time = second
// so gravity is 9.81 m/s² = 1226.25 units/s² and 1 N = 125 000 g·unit/s².
//
// A build is a list of placed parts: { id, t: type, x, y, z, r, c, p? }
//   x, z = lowest corner in studs after rotation, y = bottom in plates,
//   r = quarter turns about +Y, c = colour index, p = settings (motors).

export const PLATE = 0.4;          // 3.2 mm
export const STUD_R = 0.3;         // 2.4 mm
export const STUD_H = 0.2;         // 1.6 mm
export const NEWTON = 125000;      // 1 N in g·unit/s²
export const GRAVITY = 1226.25;    // 9.81 m/s² in unit/s²
export const HALF_FIELD = 24;      // the mat is 48 x 48 studs, 38 cm square

export const COLORS = [
  { name: 'Poppy',     hex: '#e2231a' },
  { name: 'Tangerine', hex: '#ff7a12' },
  { name: 'Sunflower', hex: '#ffc20a' },
  { name: 'Lime',      hex: '#8fcb22' },
  { name: 'Clover',    hex: '#0d9444' },
  { name: 'Lagoon',    hex: '#0fb3b0' },
  { name: 'Cobalt',    hex: '#1557d6' },
  { name: 'Sky',       hex: '#6cbcf2' },
  { name: 'Grape',     hex: '#7a3fc4' },
  { name: 'Bubblegum', hex: '#ff7fb6' },
  { name: 'Biscuit',   hex: '#dcb67c' },
  { name: 'Cocoa',     hex: '#6d3b1f' },
  { name: 'Chalk',     hex: '#f6f5f0' },
  { name: 'Pebble',    hex: '#9ba3a8' },
  { name: 'Coal',      hex: '#25282d' },
];

// ---------------------------------------------------------------- mass model
// Hollow shell: 1 mm roof, 1.2 mm walls, solid studs, clutch tubes underneath.
// The formula alone gives 2.2 g for a 2x4 brick; it is scaled so that brick is
// exactly 2.3 g and every other part follows from it.
function shellVolume(w, d, plates, studs) {
  const W = w * 8 - 0.2, D = d * 8 - 0.2, H = plates * 3.2, t = 1.2;
  return W * D * 1.0
    + 2 * (W + D - 2 * t) * t * (H - 1)
    + studs * Math.PI * 2.4 * 2.4 * 1.6
    + Math.max(0, w - 1) * Math.max(0, d - 1) * Math.PI * (3.25 ** 2 - 2.4 ** 2) * (H - 1);
}
const MASS_SCALE = 2.3 / shellVolume(4, 2, 3, 8);
const shellMass = (w, d, plates, studs) => MASS_SCALE * shellVolume(w, d, plates, studs);

// ---------------------------------------------------------- element builders
const grid = (w, d, y, x0 = 0, z0 = 0) => {
  const out = [];
  for (let i = 0; i < w; i++) for (let k = 0; k < d; k++) out.push([x0 + i + 0.5, y, z0 + k + 0.5]);
  return out;
};
const boxInertia = (m, w, h, d) => [m * (h * h + d * d) / 12, m * (w * w + d * d) / 12, m * (w * w + h * h) / 12];

// A rectangular block. Origin of every part is its lowest corner.
function block(w, d, plates, { studs = true, x = 0, y = 0, z = 0, geo } = {}) {
  const st = studs ? grid(w, d, y + plates, x, z) : [];
  const mass = shellMass(w, d, plates, st.length);
  const H = plates * PLATE;
  return {
    space: [{ k: 'box', a: [x, y, z], b: [x + w, y + plates, z + d] }],
    studs: st,
    sockets: grid(w, d, y, x, z),
    lid: studs ? null : { a: [x, y + plates, z], b: [x + w, y + plates, z + d] },   // smooth top that parts can lie on
    mass,
    com: [x + w / 2, y * PLATE + H / 2, z + d / 2],
    inertia: boxInertia(mass, w, H, d),
    shapes: [{ k: 'box', c: [x + w / 2, y * PLATE + H / 2, z + d / 2], h: [w / 2, H / 2, d / 2] }],
    friction: 0.45,
    geo: geo || { k: 'block', w, d, plates, studs, x, y, z },
  };
}

// A prism: a side profile in the z-y plane, extruded along x.
function prism(w, d, plates, profile, studs, sockets, geoKind) {
  const H = plates * PLATE;
  // mass centre and inertia of the profile by midpoint sampling
  let n = 0, sy = 0, sz = 0, syy = 0, szz = 0;
  const N = 60;
  const inside = (z, y) => {
    let c = false;
    for (let i = 0, j = profile.length - 1; i < profile.length; j = i++) {
      const [zi, yi] = profile[i], [zj, yj] = profile[j];
      if (yi > y !== yj > y && z < (zj - zi) * (y - yi) / (yj - yi) + zi) c = !c;
    }
    return c;
  };
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
    const z = (i + 0.5) / N * d, y = (j + 0.5) / N * H;
    if (inside(z, y)) { n++; sy += y; sz += z; syy += y * y; szz += z * z; }
  }
  const fill = n / (N * N), cy = sy / n, cz = sz / n, vy = syy / n - cy * cy, vz = szz / n - cz * cz;
  const mass = shellMass(w, d, plates, studs.length) * (0.35 + 0.65 * fill);
  const vx = w * w / 12;
  const pts = [];
  for (const [z, y] of profile) pts.push([0, y, z], [w, y, z]);
  return {
    space: [{ k: 'box', a: [0, 0, 0], b: [w, plates, d] }],
    studs, sockets, mass,
    com: [w / 2, cy, cz],
    inertia: [mass * (vy + vz), mass * (vx + vz), mass * (vx + vy)],
    shapes: [{ k: 'hull', pts }],
    friction: 0.45,
    geo: { k: geoKind, w, d, plates, profile },
  };
}

const T = {};           // type -> definition
export const PARTS = T;
export const CATEGORIES = [
  { id: 'bricks', name: 'Bricks' },
  { id: 'plates', name: 'Plates' },
  { id: 'tiles', name: 'Tiles' },
  { id: 'slopes', name: 'Slopes' },
  { id: 'moving', name: 'Moving' },
];

function def(type, cat, name, w, d, h, elements, extra = {}) {
  let sock = Infinity, top = 0;
  for (const e of elements) {
    for (const s of e.sockets) sock = Math.min(sock, s[1]);
    for (const s of e.studs) top = Math.max(top, s[1]);
  }
  T[type] = {
    type, cat, name, w, d, h, elements,
    joint: null, motor: false,
    socketPlane: sock === Infinity ? 0 : sock,   // plates from origin to its lowest sockets
    studPlane: top || h,                         // plates from origin to its highest studs
    mass: elements.reduce((m, e) => m + e.mass, 0),
    ...extra,
  };
}

for (const [n, m] of [[1, 1], [1, 2], [1, 3], [1, 4], [1, 6], [1, 8], [2, 2], [2, 3], [2, 4], [2, 6], [2, 8]])
  def(`b${n}x${m}`, 'bricks', `Brick ${n}×${m}`, m, n, 3, [block(m, n, 3)]);
for (const [n, m] of [[1, 1], [1, 2], [1, 3], [1, 4], [1, 6], [1, 8], [2, 2], [2, 3], [2, 4], [2, 6], [2, 8], [4, 4], [4, 6], [4, 8], [6, 8], [8, 8]])
  def(`p${n}x${m}`, 'plates', `Plate ${n}×${m}`, m, n, 1, [block(m, n, 1)]);
for (const [n, m] of [[1, 1], [1, 2], [1, 3], [1, 4], [1, 6], [2, 2], [2, 4], [4, 4]])
  def(`t${n}x${m}`, 'tiles', `Tile ${n}×${m}`, m, n, 1, [block(m, n, 1, { studs: false })]);

const LIP = 0.2, BH = 1.2;
const slope45 = [[0, 0], [0, BH], [1, BH], [2, LIP], [2, 0]];
const slope33 = [[0, 0], [0, BH], [1, BH], [3, LIP], [3, 0]];
const ridge = [[0, 0], [0, LIP], [1, BH], [2, LIP], [2, 0]];
const inverted = [[0, 0], [0, BH], [2, BH], [2, BH - LIP], [1, 0]];
for (const w of [1, 2, 3, 4])
  def(`s${w}`, 'slopes', `Slope 2×${w}`, w, 2, 3, [prism(w, 2, 3, slope45, grid(w, 1, 3), grid(w, 2, 0), 'slope')]);
for (const w of [1, 2, 4])
  def(`g${w}`, 'slopes', `Long slope 3×${w}`, w, 3, 3, [prism(w, 3, 3, slope33, grid(w, 1, 3), grid(w, 3, 0), 'slope')]);
for (const w of [1, 2, 4])
  def(`r${w}`, 'slopes', `Roof ridge 2×${w}`, w, 2, 3, [prism(w, 2, 3, ridge, [], grid(w, 2, 0), 'slope')]);
for (const w of [1, 2, 4])
  def(`i${w}`, 'slopes', `Inverted slope 2×${w}`, w, 2, 3, [prism(w, 2, 3, inverted, grid(w, 2, 3), grid(w, 1, 0), 'slope')]);

// ------------------------------------------------------------- moving parts
// Each has a base element and a rotor element joined by one revolute joint.

// Two wheels on one axle under a plate. r = wheel radius in studs.
function wheels(type, name, r, d, motor) {
  const axleY = r, plateY = Math.round((r - 0.2) / PLATE);           // plate bottom, in plates
  const h = Math.round(2 * r / PLATE);
  const base = block(2, d, 1, { x: 1, y: plateY });
  base.geo = { k: 'axlebase', d, plateY, r, motor };
  if (motor) base.mass += 2.4;
  const wr = r - 0.03, hw = 0.38;                                    // 0.03 running clearance
  const m1 = 1.05 * r * r;                                           // one wheel, grams (rubber tyre on a hub)
  const mass = 2 * m1 + 0.4;
  const cz = d / 2, xs = [0.45, 3.55];
  const ax = 0.5 * mass * wr * wr * 0.8, off = 2 * m1 * 1.55 * 1.55;
  const rotor = {
    space: [{ k: 'box', a: [0, 0, cz - r], b: [1, h, cz + r] }, { k: 'box', a: [3, 0, cz - r], b: [4, h, cz + r] }],
    studs: [], sockets: [], mass,
    com: [2, axleY, cz],
    inertia: [ax, off + 0.25 * mass * wr * wr, off + 0.25 * mass * wr * wr],
    shapes: xs.map(x => ({ k: 'cylX', c: [x, axleY, cz], r: wr, hh: hw })),
    friction: 1.15,
    geo: { k: 'wheels', r, d, hw },
  };
  def(type, 'moving', name, 4, d, h, [base, rotor], {
    motor, rpm: 150,
    joint: { p: [2, axleY, cz], axis: [1, 0, 0], friction: 0.0004, motor, torque: 6 },
  });
}
wheels('ws', 'Wheels, small', 1, 2, false);
wheels('wl', 'Wheels, big', 1.8, 4, false);
wheels('ds', 'Drive axle, small', 1, 2, true);
wheels('dl', 'Drive axle, big', 1.8, 4, true);

// A round deck that spins on a square base.
function turntable(type, name, n, basePlates, motor) {
  const base = block(n, n, basePlates, { studs: false });
  base.geo = { k: motor ? 'motorbase' : 'turnbase', n, plates: basePlates };
  if (motor) base.mass += 4;
  const R = n / 2 - 0.03, y0 = basePlates * PLATE;
  const studs = grid(n, n, basePlates + 1).filter(([x, , z]) => Math.hypot(x - n / 2, z - n / 2) + STUD_R < R + 0.05);
  const mass = shellMass(n, n, 1, studs.length) * 0.8;
  const deck = {
    space: [{ k: 'box', a: [0, basePlates, 0], b: [n, basePlates + 1, n] }],
    studs, sockets: [], mass,
    com: [n / 2, y0 + 0.22, n / 2],
    inertia: [mass * R * R / 4, mass * R * R / 2, mass * R * R / 4],
    shapes: [{ k: 'cylY', c: [n / 2, y0 + 0.225, n / 2], r: R, hh: 0.175 }],
    friction: 0.45,
    geo: { k: 'deck', n, y: basePlates, studs },
  };
  def(type, 'moving', name, n, n, basePlates + 1, [base, deck], {
    motor, rpm: 60,
    joint: { p: [n / 2, y0, n / 2], axis: [0, 1, 0], friction: 0.001, motor, torque: 8 },
  });
}
turntable('tt2', 'Turntable 2×2', 2, 1, false);
turntable('tt4', 'Turntable 4×4', 4, 1, false);
turntable('mo', 'Motor', 2, 3, true);

// Two plates that open like a book, on an axis along the back edge.
{
  const base = block(2, 2, 1, { studs: false, geo: { k: 'hingebase' } });
  const lid = block(2, 2, 1, { y: 1, geo: { k: 'hingelid' } });
  lid.sockets = [];
  lid.shapes = [{ k: 'box', c: [1, PLATE * 1.5 + 0.02, 1.1], h: [1, PLATE / 2 - 0.02, 0.9] }];
  def('hi', 'moving', 'Hinge, lid', 2, 2, 2, [base, lid], {
    joint: { p: [1, PLATE, 0.18], axis: [1, 0, 0], friction: 0.12, limits: [-2.9, 0] },
  });
}
// Two half bricks that swing like a door, on an upright axis in the middle.
{
  const half = (x, side) => {
    const e = block(2, 1, 3, { x, geo: { k: 'doorhinge', side } });
    e.shapes = [{ k: 'box', c: [side ? 3.25 : 0.75, 0.6, 0.5], h: [0.75, 0.6, 0.5] }];
    return e;
  };
  def('hd', 'moving', 'Hinge, door', 4, 1, 3, [half(0, 0), half(2, 1)], {
    joint: { p: [2, 0.6, 0.5], axis: [0, 1, 0], friction: 0.03, limits: [-2.4, 2.4] },
  });
}
// Spur gears: 16 teeth per stud of radius, so any two mesh when their centres
// are r1 + r2 studs apart.
function gear(type, name, r) {
  const n = 2 * r, mass = shellMass(n, n, 1, 4) * 0.72, R = r - 0.07;
  const c0 = r - 1;
  def(type, 'moving', name, n, n, 1, [{
    space: [{ k: 'disc', c: [r, r], r, y0: 0, y1: 1 }],
    studs: grid(2, 2, 1, c0, c0), sockets: grid(2, 2, 0, c0, c0), mass,
    com: [r, PLATE / 2, r],
    inertia: [mass * R * R / 4, mass * R * R / 2, mass * R * R / 4],
    shapes: [{ k: 'cylY', c: [r, PLATE / 2, r], r: R, hh: PLATE / 2 }],
    friction: 0.3,
    gear: { r, teeth: 16 * r, c: [r, r] },
    geo: { k: 'gear', r },
  }], { gear: r });
}
gear('g16', 'Gear, 16 teeth', 1);
gear('g32', 'Gear, 32 teeth', 2);
gear('g48', 'Gear, 48 teeth', 3);

// ----------------------------------------------------------------- rotation
// Quarter turn r about +Y, then shifted so the lowest corner is back at 0,0.
export function turn(x, z, W, D, r) {
  switch (r & 3) {
    case 0: return [x, z];
    case 1: return [z, W - x];
    case 2: return [W - x, D - z];
    default: return [D - z, x];
  }
}
export const turnDir = (x, z, r) => [[x, z], [z, -x], [-x, -z], [-z, x]][r & 3];
export const footprint = (t, r) => (r & 1 ? [T[t].d, T[t].w] : [T[t].w, T[t].d]);

const cache = new Map();
// Part geometry data for one type at one rotation, relative to the part corner.
export function oriented(type, r) {
  const key = type + r;
  let o = cache.get(key);
  if (o) return o;
  const P = T[type], W = P.w, D = P.d;
  const pt = ([x, y, z]) => { const [a, b] = turn(x, z, W, D, r); return [a, y, b]; };
  const box = (a, b) => {
    const p = pt(a), q = pt(b);
    return { a: [Math.min(p[0], q[0]), a[1], Math.min(p[2], q[2])], b: [Math.max(p[0], q[0]), b[1], Math.max(p[2], q[2])] };
  };
  const elements = P.elements.map(e => ({
    src: e,
    space: e.space.map(s => {
      if (s.k === 'box') return { k: 'box', ...box(s.a, s.b) };
      const [cx, cz] = turn(s.c[0], s.c[1], W, D, r);
      return { k: 'disc', cx, cz, r: s.r, a: [cx - s.r, s.y0, cz - s.r], b: [cx + s.r, s.y1, cz + s.r] };
    }),
    studs: e.studs.map(pt),
    sockets: e.sockets.map(pt),
    lid: e.lid ? box(e.lid.a, e.lid.b) : null,
    com: pt(e.com),
    inertia: r & 1 ? [e.inertia[2], e.inertia[1], e.inertia[0]] : e.inertia,
    mass: e.mass, friction: e.friction,
    gear: e.gear ? { r: e.gear.r, c: turn(e.gear.c[0], e.gear.c[1], W, D, r) } : null,
    shapes: e.shapes.map(s => {
      if (s.k === 'box') return { k: 'box', c: pt(s.c), h: r & 1 ? [s.h[2], s.h[1], s.h[0]] : s.h };
      if (s.k === 'hull') return { k: 'hull', pts: s.pts.map(pt) };
      if (s.k === 'cylY') return { k: 'cylY', c: pt(s.c), r: s.r, hh: s.hh };
      return { k: r & 1 ? 'cylZ' : 'cylX', c: pt(s.c), r: s.r, hh: s.hh };
    }),
  }));
  const [w, d] = footprint(type, r);
  let joint = null;
  if (P.joint) {
    const [ax, az] = turnDir(P.joint.axis[0], P.joint.axis[2], r);
    joint = { ...P.joint, p: pt(P.joint.p), axis: [ax, P.joint.axis[1], az] };
  }
  o = { w, d, h: P.h, elements, joint, socketPlane: P.socketPlane, studPlane: P.studPlane };
  cache.set(key, o);
  return o;
}

// ------------------------------------------------------------ fit and joins
const EPS = 1e-4;
export function spaceOverlap(s, ox, oy, oz, t, px, py, pz) {
  if (s.a[1] + oy >= t.b[1] + py || t.a[1] + py >= s.b[1] + oy) return false;
  const ax0 = s.a[0] + ox, ax1 = s.b[0] + ox, az0 = s.a[2] + oz, az1 = s.b[2] + oz;
  const bx0 = t.a[0] + px, bx1 = t.b[0] + px, bz0 = t.a[2] + pz, bz1 = t.b[2] + pz;
  if (ax0 >= bx1 - EPS || bx0 >= ax1 - EPS || az0 >= bz1 - EPS || bz0 >= az1 - EPS) return false;
  if (s.k === 'disc' && t.k === 'disc')
    return Math.hypot(s.cx + ox - t.cx - px, s.cz + oz - t.cz - pz) < s.r + t.r - EPS;
  if (s.k === 'disc' || t.k === 'disc') {
    const c = s.k === 'disc' ? { x: s.cx + ox, z: s.cz + oz, r: s.r } : { x: t.cx + px, z: t.cz + pz, r: t.r };
    const [x0, x1, z0, z1] = s.k === 'disc' ? [bx0, bx1, bz0, bz1] : [ax0, ax1, az0, az1];
    const dx = c.x - Math.min(Math.max(c.x, x0), x1), dz = c.z - Math.min(Math.max(c.z, z0), z1);
    return dx * dx + dz * dz < (c.r - 0.02) ** 2;
  }
  return true;
}
export function partsOverlap(a, b) {
  const A = oriented(a.t, a.r), B = oriented(b.t, b.r);
  if (a.y >= b.y + B.h || b.y >= a.y + A.h || a.x >= b.x + B.w || b.x >= a.x + A.w || a.z >= b.z + B.d || b.z >= a.z + A.d) return false;
  for (const e of A.elements) for (const s of e.space)
    for (const f of B.elements) for (const t of f.space)
      if (spaceOverlap(s, a.x, a.y, a.z, t, b.x, b.y, b.z)) return true;
  return false;
}

// Integer key for a stud or socket position (half studs, plates).
export const cellKey = (x, y, z) => ((Math.round(x * 2) + 2048) * 4096 + Math.round(z * 2) + 2048) * 4096 + Math.round(y);

// Which parts hold on to which. Returns Map id -> Set of ids. Parts whose two
// halves are joined by an axle count as connected to themselves only.
export function neighbours(parts) {
  const studs = new Map(), out = new Map(parts.map(p => [p.id, new Set()]));
  for (const p of parts) for (const e of oriented(p.t, p.r).elements)
    for (const s of e.studs) studs.set(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z), p.id);
  for (const p of parts) for (const e of oriented(p.t, p.r).elements)
    for (const s of e.sockets) {
      const q = studs.get(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z));
      if (q !== undefined && q !== p.id) { out.get(p.id).add(q); out.get(q).add(p.id); }
    }
  return out;
}

// Everything joined to these parts, directly or through others.
export function joinedTo(parts, ids) {
  const nb = neighbours(parts), seen = new Set(ids), todo = [...seen];
  while (todo.length) for (const n of nb.get(todo.pop()) || []) if (!seen.has(n)) { seen.add(n); todo.push(n); }
  return seen;
}
export const connectedTo = (parts, id) => joinedTo(parts, [id]);

// ----------------------------------------------------- build -> physics input
// elements: rigid pieces in build coordinates; bonds: stud joints between two
// elements (a below, b above, a = -1 for the baseplate); joints: axles.
export function compile(parts, onBaseplate) {
  const elements = [], bonds = [], joints = [], gears = [];
  parts.forEach((p, pi) => {
    const o = oriented(p.t, p.r), base = elements.length, oy = p.y * PLATE;
    for (const e of o.elements) {
      elements.push({
        part: pi, id: p.id, type: p.t, sub: elements.length - base, color: p.c,
        mass: e.mass, inertia: e.inertia, friction: e.friction,
        com: [e.com[0] + p.x, e.com[1] + oy, e.com[2] + p.z],
        shapes: e.shapes.map(s => s.k === 'hull'
          ? { k: 'hull', pts: s.pts.map(q => [q[0] + p.x, q[1] + oy, q[2] + p.z]) }
          : { ...s, c: [s.c[0] + p.x, s.c[1] + oy, s.c[2] + p.z] }),
        studs: e.studs.map(s => [s[0] + p.x, s[1] + p.y, s[2] + p.z]),
        sockets: e.sockets.map(s => [s[0] + p.x, s[1] + p.y, s[2] + p.z]),
        lid: e.lid ? { x0: e.lid.a[0] + p.x, x1: e.lid.b[0] + p.x, z0: e.lid.a[2] + p.z, z1: e.lid.b[2] + p.z, y: e.lid.a[1] + p.y } : null,
      });
      if (e.gear) gears.push({ el: elements.length - 1, r: e.gear.r, x: e.gear.c[0] + p.x, z: e.gear.c[1] + p.z, y: p.y });
    }
    if (o.joint) joints.push({
      part: pi, a: base, b: base + 1,
      p: [o.joint.p[0] + p.x, o.joint.p[1] + oy, o.joint.p[2] + p.z],
      axis: o.joint.axis, friction: o.joint.friction, limits: o.joint.limits || null,
      motor: !!o.joint.motor, torque: o.joint.torque || 0,
      rpm: o.joint.motor ? (p.p?.rpm ?? T[p.t].rpm) * (p.p?.dir ?? 1) : 0,
    });
  });

  const studAt = new Map();
  elements.forEach((e, i) => e.studs.forEach((s, k) => studAt.set(cellKey(s[0], s[1], s[2]), [i, k])));
  const byPair = new Map();
  elements.forEach((e, i) => {
    e.covered = new Uint8Array(e.studs.length);
    for (const s of e.sockets) {
      let a;
      if (onBaseplate && s[1] === 0) a = -1;
      else {
        const hit = studAt.get(cellKey(s[0], s[1], s[2]));
        if (!hit || hit[0] === i) continue;
        a = hit[0];
      }
      const key = (a + 1) * 100000 + i;
      let b = byPair.get(key);
      if (!b) { b = { a, b: i, y: s[1] * PLATE, pts: [] }; byPair.set(key, b); bonds.push(b); }
      b.pts.push([s[0], s[2]]);
    }
  });
  for (const e of elements) e.studs.forEach((s, k) => { e.covered[k] = 0; });
  for (const b of bonds) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of b.pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    x0 -= 0.5; x1 += 0.5; z0 -= 0.5; z1 += 0.5;
    b.w = x1 - x0; b.d = z1 - z0;
    b.p = [(x0 + x1) / 2, b.y, (z0 + z1) / 2];
    b.studs = b.pts.length;
    // Lever sums: total distance of the studs from each edge of the contact patch.
    b.lever = [0, 0, 0, 0];
    for (const [x, z] of b.pts) { b.lever[0] += x - x0; b.lever[1] += x1 - x; b.lever[2] += z - z0; b.lever[3] += z1 - z; }
    if (b.a >= 0) for (const [x, z] of b.pts) {
      const hit = studAt.get(cellKey(x, b.y / PLATE, z));
      if (hit) elements[b.a].covered[hit[1]] = 1;
    }
  }

  // Where a part lies on a tile there are no studs to hold it, but the tile
  // still carries it: a = tile, b = the part on top, with the patch they share.
  const rests = [], lids = new Map();
  elements.forEach((e, i) => { if (e.lid) { if (!lids.has(e.lid.y)) lids.set(e.lid.y, []); lids.get(e.lid.y).push(i); } });
  if (lids.size) elements.forEach((e, i) => {
    if (!e.sockets.length) return;
    const y = Math.min(...e.sockets.map(s => s[1])), under = lids.get(y);
    if (!under) return;
    const low = e.sockets.filter(s => s[1] === y), X = low.map(s => s[0]), Z = low.map(s => s[2]);
    const bx0 = Math.min(...X) - 0.5, bx1 = Math.max(...X) + 0.5, bz0 = Math.min(...Z) - 0.5, bz1 = Math.max(...Z) + 0.5;
    for (const a of under) {
      const l = elements[a].lid;
      if (elements[a].part === e.part) continue;
      const x0 = Math.max(l.x0, bx0), x1 = Math.min(l.x1, bx1), z0 = Math.max(l.z0, bz0), z1 = Math.min(l.z1, bz1);
      if (x1 - x0 > 0.1 && z1 - z0 > 0.1) rests.push({ a, b: i, y: y * PLATE, x0, x1, z0, z1 });
    }
  });

  const mesh = [];
  for (let i = 0; i < gears.length; i++) for (let j = i + 1; j < gears.length; j++) {
    const g = gears[i], h = gears[j];
    if (g.y === h.y && Math.abs(Math.hypot(g.x - h.x, g.z - h.z) - g.r - h.r) < 0.03) mesh.push({ a: g, b: h });
  }
  return { elements, bonds, rests, joints, gears, mesh };
}

// Turn each meshed gear by a fraction of a tooth so the teeth interleave.
// Returns Map element index -> angle about +Y (drawing only).
export function gearPhases(compiled) {
  const phase = new Map(), adj = new Map();
  for (const m of compiled.mesh) for (const [p, q] of [[m.a, m.b], [m.b, m.a]]) {
    if (!adj.has(p.el)) adj.set(p.el, []);
    adj.get(p.el).push([p, q]);
  }
  for (const g of compiled.gears) {
    if (phase.has(g.el)) continue;
    phase.set(g.el, 0);
    const todo = [g.el];
    while (todo.length) {
      const el = todo.pop();
      for (const [p, q] of adj.get(el) || []) {
        if (phase.has(q.el)) continue;
        // angles measured from +x towards -z, the sense of a positive turn about +Y
        const dir = Math.atan2(-(q.z - p.z), q.x - p.x);
        const pitchA = 2 * Math.PI / (16 * p.r), pitchB = 2 * Math.PI / (16 * q.r);
        const fa = ((dir - phase.get(p.el)) / pitchA) % 1;
        // the partner sees the same teeth mirrored, half a pitch out
        let ph = dir + Math.PI + (fa + 0.5) * pitchB;
        phase.set(q.el, ph % (2 * Math.PI));
        todo.push(q.el);
      }
    }
  }
  return phase;
}

export const buildMass = parts => parts.reduce((m, p) => m + T[p.t].mass, 0);

// ----------------------------------------------------------- save format
// Compact and forgiving: unknown or damaged entries are dropped, never thrown.
export const MAX_PARTS = 10000;                          // more than this and a phone would crawl
export function encodeBuild({ parts, base }) {
  return { v: 1, base: base ? 1 : 0, parts: parts.map(p => (p.p ? [p.t, p.x, p.y, p.z, p.r, p.c, p.p.rpm ?? T[p.t].rpm, p.p.dir ?? 1] : [p.t, p.x, p.y, p.z, p.r, p.c])) };
}
export function decodeBuild(data) {
  const out = [], raw = Array.isArray(data?.parts) ? data.parts.slice(0, MAX_PARTS) : [];
  let id = 1;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  for (const q of raw) {
    if (!Array.isArray(q) || !Object.hasOwn(T, q[0])) continue;
    const [t, x, y, z, r, c, rpm, dir] = q;
    if (!int(x, -200, 200) || !int(y, 0, 1500) || !int(z, -200, 200) || !int(r, 0, 3)) continue;
    const p = { id: id++, t, x, y, z, r, c: int(c, 0, COLORS.length - 1) ? c : 0 };
    if (T[t].motor && Number.isFinite(rpm)) p.p = { rpm: Math.min(600, Math.max(0, rpm)), dir: dir === -1 ? -1 : 1 };
    out.push(p);
  }
  return { parts: out, base: !!data?.base };
}
