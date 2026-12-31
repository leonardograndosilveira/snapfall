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
function block(w, d, plates, { studs = true, x = 0, y = 0, z = 0, geo, friction } = {}) {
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
    friction: friction ?? (studs ? 0.42 : 0.24),
    restitution: 0.48,
    material: 'plastic',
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
    friction: 0.42,
    restitution: 0.48,
    material: 'plastic',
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
  { id: 'technic', name: 'Technic' },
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
    shapes: xs.map(x => ({ k: 'cylX', c: [x, axleY, cz], r: wr, hh: hw, round: 0.08 })),
    friction: 1.25,
    restitution: 0.5,
    material: 'rubber',
    geo: { k: 'wheels', r, d, hw },
  };
  def(type, 'moving', name, 4, d, h, [base, rotor], {
    motor, rpm: 150,
    joint: { p: [2, axleY, cz], axis: [1, 0, 0], friction: 0.0004, offFriction: motor ? 0.002 : 0.0004, motor, torque: 6 },
  });
}
wheels('ws', 'Wheels, small', 1, 2, false);
wheels('wl', 'Wheels, big', 1.8, 4, false);
wheels('ds', 'Drive axle, small', 1, 2, true);
wheels('dl', 'Drive axle, big', 1.8, 4, true);

// A round deck that spins on a square base.
function turntable(type, name, n, basePlates, motor) {
  const base = block(n, n, basePlates, { studs: false, friction: 0.42 });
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
    friction: 0.42,
    restitution: 0.38,
    material: 'plastic',
    geo: { k: 'deck', n, y: basePlates, studs },
  };
  def(type, 'moving', name, n, n, basePlates + 1, [base, deck], {
    motor, rpm: 60,
    joint: { p: [n / 2, y0, n / 2], axis: [0, 1, 0], friction: 0.001, offFriction: motor ? 0.03 : 0.001, motor, torque: 8 },
  });
}
turntable('tt2', 'Turntable 2×2', 2, 1, false);
turntable('tt4', 'Turntable 4×4', 4, 1, false);
turntable('mo', 'Motor', 2, 3, true);

// Two plates that open like a book, on an axis along the back edge.
{
  const base = block(2, 2, 1, { studs: false, friction: 0.42, geo: { k: 'hingebase' } });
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
    restitution: 0.34,
    material: 'plastic',
    gear: { kind: 'spur', axis: [0, 1, 0], c: [r, PLATE / 2, r], r, teeth: 16 * r },
    geo: { k: 'gear', r },
  }], { gear: r });
}
gear('g16', 'Gear, 16 teeth', 1);
gear('g32', 'Gear, 32 teeth', 2);
gear('g48', 'Gear, 48 teeth', 3);

// ------------------------------------------------------------- technic parts
// Horizontal axes sit at half-integer stud coords (i + 0.5) and half-integer
// plate heights (y + 1.5 for 3-plate, y + 2.5 for 5-plate, y + 4.5 for 9-plate).
const hole = (x, y, z, axis, kind = 'pin') => ({ pos: [x, y, z], axis, kind });
const rodCell = (x, y, z, axis, kind = 'axle') => ({ pos: [x, y, z], axis, kind });
const cylInertia = (m, r, len, axis = 'x') => {
  const Ia = 0.5 * m * r * r, It = m * (3 * r * r + len * len) / 12;
  return axis === 'x' ? [Ia, It, It] : axis === 'y' ? [It, Ia, It] : [It, It, Ia];
};
const discSpaceX = (x0, x1, cy, cz, r) => ({
  k: 'discX', c: [(x0 + x1) / 2, cy * PLATE, cz], hx: (x1 - x0) / 2, r,
  a: [x0, cy - r / PLATE, cz - r], b: [x1, cy + r / PLATE, cz + r],
});
const rodSpace = (axis, kind, cells) => {
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  const rx = axis === 'x' ? 0.5 : 0.28, ry = axis === 'y' ? 0.5 : 0.28 / PLATE, rz = axis === 'z' ? 0.5 : 0.28;
  for (const [x, y, z] of cells) {
    x0 = Math.min(x0, x - rx); x1 = Math.max(x1, x + rx);
    y0 = Math.min(y0, y - ry); y1 = Math.max(y1, y + ry);
    z0 = Math.min(z0, z - rz); z1 = Math.max(z1, z + rz);
  }
  return { k: 'rod', axis, kind, cells: cells.map(c => [...c]), a: [x0, y0, z0], b: [x1, y1, z1] };
};
const xHoles = (len, y = 1.5, z = 0.5, axis = 'z', kind = 'pin') => Array.from({ length: len }, (_, i) => hole(i + 0.5, y, z, axis, kind));

// Technic bricks with studs, sockets, and Z-axis pinholes
for (const len of [3, 5]) {
  const b = block(len, 1, 3);
  b.holes = xHoles(len, 1.5, 0.5, 'z', 'pin');
  b.geo = { k: 'tbrick', len };
  b.mass *= 0.94;
  def(`tb1x${len}`, 'technic', `Technic brick 1×${len}`, len, 1, 3, [b]);
}

// Studless liftarms with Z-axis pinholes
for (const len of [3, 5, 7]) {
  const H = 3 * PLATE, m = shellMass(len, 1, 3, 0) * 0.78;
  def(`tl1x${len}`, 'technic', `Liftarm 1×${len}`, len, 1, 3, [{
    space: [{ k: 'box', a: [0, 0, 0], b: [len, 3, 1] }],
    studs: [], sockets: [],
    holes: xHoles(len, 1.5, 0.5, 'z', 'pin'),
    mass: m,
    com: [len / 2, H / 2, 0.5],
    inertia: boxInertia(m, len, H, 1),
    shapes: [{ k: 'box', c: [len / 2, H / 2, 0.5], h: [len / 2, H / 2, 0.5] }],
    friction: 0.42,
    restitution: 0.38,
    material: 'plastic',
    geo: { k: 'liftarm', len },
  }]);
}

// Open Technic frames (perimeter bars with Z-axis holes front/back & X-axis holes left/right)
function tframe(type, name, w, d) {
  const H = 3 * PLATE, m = shellMass(w, d, 3, 0) * 0.45;
  const holes = [];
  for (let i = 0; i < w; i++) { holes.push(hole(i + 0.5, 1.5, 0.5, 'z', 'pin')); holes.push(hole(i + 0.5, 1.5, d - 0.5, 'z', 'pin')); }
  for (let k = 1; k < d - 1; k++) { holes.push(hole(0.5, 1.5, k + 0.5, 'x', 'pin')); holes.push(hole(w - 0.5, 1.5, k + 0.5, 'x', 'pin')); }
  const space = [
    { k: 'box', a: [0, 0, 0], b: [w, 3, 1] },
    { k: 'box', a: [0, 0, d - 1], b: [w, 3, d] },
    { k: 'box', a: [0, 0, 1], b: [1, 3, d - 1] },
    { k: 'box', a: [w - 1, 0, 1], b: [w, 3, d - 1] },
  ];
  const shapes = space.map(s => ({
    k: 'box',
    c: [(s.a[0] + s.b[0]) / 2, H / 2, (s.a[2] + s.b[2]) / 2],
    h: [(s.b[0] - s.a[0]) / 2, H / 2, (s.b[2] - s.a[2]) / 2],
  }));
  const sockets = [[0.5, 0, 0.5], [w - 0.5, 0, 0.5], [0.5, 0, d - 0.5], [w - 0.5, 0, d - 0.5]];
  def(type, 'technic', name, w, d, 3, [{
    space, studs: [], sockets, holes, mass: m,
    com: [w / 2, H / 2, d / 2],
    inertia: boxInertia(m, w, H, d),
    shapes, friction: 0.42, restitution: 0.38, material: 'plastic',
    geo: { k: 'tframe', w, d },
  }]);
}
tframe('tf3x5', 'Technic frame 3×5', 5, 3);
tframe('tf5x7', 'Technic frame 5×7', 7, 5);

// Axles (X-axis rod, centered at y=1.5 plates, z=0.5)
for (const len of [3, 5, 7]) {
  const m = 0.22 * len, cells = Array.from({ length: len }, (_, i) => [i + 0.5, 1.5, 0.5]);
  def(`ax${len}`, 'technic', `Axle ${len}`, len, 1, 3, [{
    space: [rodSpace('x', 'axle', cells)],
    studs: [], sockets: [],
    rods: cells.map(([x, y, z]) => rodCell(x, y, z, 'x', 'axle')),
    mass: m,
    com: [len / 2, 1.5 * PLATE, 0.5],
    inertia: cylInertia(m, 0.22, len, 'x'),
    shapes: [{ k: 'cylX', c: [len / 2, 1.5 * PLATE, 0.5], r: 0.21, hh: len / 2 - 0.04 }],
    friction: 0.34, restitution: 0.34, material: 'plastic',
    geo: { k: 'axle', len },
  }]);
}

// Technic friction pin (Z-axis, joins 2 holes)
{
  const m = 0.28, cells = [[0.5, 1.5, 0.5], [0.5, 1.5, 1.5]];
  def('pin', 'technic', 'Technic pin', 1, 2, 3, [{
    space: [rodSpace('z', 'pin', cells)],
    studs: [], sockets: [],
    rods: cells.map(([x, y, z]) => rodCell(x, y, z, 'z', 'pin')),
    mass: m,
    com: [0.5, 1.5 * PLATE, 1.0],
    inertia: cylInertia(m, 0.22, 1.9, 'z'),
    shapes: [{ k: 'cylZ', c: [0.5, 1.5 * PLATE, 1.0], r: 0.22, hh: 0.92 }],
    friction: 0.4, restitution: 0.34, material: 'plastic',
    geo: { k: 'tpin' },
  }]);
}

// Axle bush
{
  const m = 0.32, cy = 1.5 * PLATE;
  def('bush', 'technic', 'Axle bush', 1, 1, 3, [{
    space: [discSpaceX(0.12, 0.88, 1.5, 0.5, 0.4)],
    studs: [], sockets: [],
    holes: [hole(0.5, 1.5, 0.5, 'x', 'axle')],
    mass: m, com: [0.5, cy, 0.5],
    inertia: cylInertia(m, 0.38, 0.72, 'x'),
    shapes: [{ k: 'cylX', c: [0.5, cy, 0.5], r: 0.38, hh: 0.34 }],
    friction: 0.35, restitution: 0.34, material: 'plastic',
    geo: { k: 'bush' },
  }]);
}

// Horizontal-axis Technic spur gears (odd d & h so center sits on half-integer parity)
function tgear(type, name, teeth, r, d, h) {
  const cyP = h / 2, cz = d / 2, cy = cyP * PLATE, R = r - 0.07;
  const m = Math.max(0.45, 0.85 * r * r);
  def(type, 'technic', name, 1, d, h, [{
    space: [discSpaceX(0.08, 0.92, cyP, cz, R)],
    studs: [], sockets: [],
    holes: [hole(0.5, cyP, cz, 'x', 'axle')],
    mass: m, com: [0.5, cy, cz],
    inertia: cylInertia(m, R, 0.76, 'x'),
    shapes: [{ k: 'cylX', c: [0.5, cy, cz], r: R, hh: 0.38 }],
    friction: 0.3, restitution: 0.34, material: 'plastic',
    gear: { kind: 'spur', axis: [1, 0, 0], c: [0.5, cy, cz], r, teeth },
    geo: { k: 'tgear', teeth, r, cy, cz },
  }], { gear: r });
}
tgear('tg8', 'Spur gear 8T', 8, 0.5, 1, 3);
tgear('tg16', 'Spur gear 16T', 16, 1.0, 3, 5);
tgear('tg24', 'Spur gear 24T', 24, 1.5, 3, 9);

// Bevel gears (conical face pointing along +X)
function bevelGear(type, name, teeth, r, d, h, faceOff = 0.5) {
  const cyP = h / 2, cz = d / 2, cy = cyP * PLATE, R = r - 0.06;
  const m = Math.max(0.55, 0.95 * r * r);
  def(type, 'technic', name, 1, d, h, [{
    space: [discSpaceX(0.1, 0.9, cyP, cz, Math.min(R, r - 0.04))],
    studs: [], sockets: [],
    holes: [hole(0.5, cyP, cz, 'x', 'axle')],
    mass: m, com: [0.5, cy, cz],
    inertia: cylInertia(m, R, 0.68, 'x'),
    shapes: [{ k: 'cylX', c: [0.5, cy, cz], r: R, hh: 0.34 }],
    friction: 0.3, restitution: 0.34, material: 'plastic',
    gear: { kind: 'bevel', axis: [1, 0, 0], c: [0.5, cy, cz], r, teeth, faceOff },
    geo: { k: 'bevel', teeth, r, cy, cz },
  }], { gear: r });
}
bevelGear('bv12', 'Bevel gear 12T', 12, 0.5, 1, 3, 0.5);
bevelGear('bv36', 'Bevel gear 36T', 36, 1.5, 3, 9, 0.5);

// Worm gear (2 studs long along X, single-start self-locking thread)
{
  const cyP = 1.5, cy = cyP * PLATE, m = 0.9;
  def('worm', 'technic', 'Worm gear', 2, 1, 3, [{
    space: [discSpaceX(0.08, 1.92, cyP, 0.5, 0.44)],
    studs: [], sockets: [],
    holes: [hole(0.5, cyP, 0.5, 'x', 'axle'), hole(1.5, cyP, 0.5, 'x', 'axle')],
    mass: m, com: [1.0, cy, 0.5],
    inertia: cylInertia(m, 0.44, 1.84, 'x'),
    shapes: [{ k: 'cylX', c: [1.0, cy, 0.5], r: 0.44, hh: 0.9 }],
    friction: 0.3, restitution: 0.34, material: 'plastic',
    gear: { kind: 'worm', axis: [1, 0, 0], c: [1.0, cy, 0.5], r: 0.5, teeth: 1, len: 0.85 },
    geo: { k: 'worm', cy },
  }], { gear: 0.5 });
}

// Technic horizontal motor: 2x1x3 housing + spinning X-axis hub stub
{
  const base = block(2, 1, 3);
  base.holes = [hole(0.5, 1.5, 0.5, 'z', 'pin'), hole(1.5, 1.5, 0.5, 'z', 'pin')];
  base.mass += 5.5;
  base.geo = { k: 'tmotor_base' };
  const cy = 1.5 * PLATE, m = 0.55;
  const shaft = {
    space: [rodSpace('x', 'hub', [[2.5, 1.5, 0.5]])],
    studs: [], sockets: [],
    rods: [rodCell(2.5, 1.5, 0.5, 'x', 'hub')],
    mass: m, com: [2.5, cy, 0.5],
    inertia: cylInertia(m, 0.24, 0.95, 'x'),
    shapes: [{ k: 'cylX', c: [2.5, cy, 0.5], r: 0.21, hh: 0.44 }],
    friction: 0.35, restitution: 0.34, material: 'plastic',
    geo: { k: 'tmotor_shaft', cy },
  };
  def('tm', 'technic', 'Technic motor', 3, 1, 3, [base, shaft], {
    motor: true, rpm: 120,
    joints: [{ a: 0, b: 1, p: [2.0, cy, 0.5], axis: [1, 0, 0], friction: 0.002, offFriction: 0.035, motor: true, torque: 10, technic: true }],
  });
}

// Technic wheel (odd d=5, h=9 so axle bore lands at (0.5, 4.5, 2.5))
{
  const r = 1.78, cyP = 4.5, cz = 2.5, cy = cyP * PLATE, m = 5.4;
  def('tw', 'technic', 'Technic wheel', 1, 5, 9, [{
    space: [discSpaceX(0.05, 0.95, cyP, cz, r)],
    studs: [], sockets: [],
    holes: [hole(0.5, cyP, cz, 'x', 'axle')],
    mass: m, com: [0.5, cy, cz],
    inertia: cylInertia(m, r, 0.86, 'x'),
    shapes: [{ k: 'cylX', c: [0.5, cy, cz], r, hh: 0.43, round: 0.08 }],
    friction: 1.25, restitution: 0.5, material: 'rubber',
    geo: { k: 'twheel', r, cy, cz },
  }]);
}

// Open & Torsen differentials (4 rigid elements: 0 cradle, 1 carrier+ring gear, 2 left stub, 3 right stub)
function differential(type, name, kind, carrierLen, bias, preload) {
  const w = carrierLen + 4, d = 3, h = 9;
  const cyP = 4.5, cy = cyP * PLATE, cz = 1.5;
  const rx = w - 2; // right stanchion starts here (left stanchion is 1..2)
  const cradleM = 4.8 + carrierLen * 0.4;
  const cradle = {
    space: [
      { k: 'box', a: [1, 0, 1], b: [2, 6, 2] },
      { k: 'box', a: [rx, 0, 1], b: [rx + 1, 6, 2] },
    ],
    studs: [],
    sockets: [[1.5, 0, 1.5], [rx + 0.5, 0, 1.5]],
    holes: [
      hole(1.5, 1.5, 1.5, 'z', 'pin'), hole(1.5, 4.5, 1.5, 'z', 'pin'),
      hole(rx + 0.5, 1.5, 1.5, 'z', 'pin'), hole(rx + 0.5, 4.5, 1.5, 'z', 'pin'),
    ],
    mass: cradleM,
    com: [w / 2, 1.0, cz],
    inertia: boxInertia(cradleM, w - 2, 2.4, 1.2),
    shapes: [
      { k: 'box', c: [1.5, 1.2, cz], h: [0.5, 1.2, 0.5] },
      { k: 'box', c: [rx + 0.5, 1.2, cz], h: [0.5, 1.2, 0.5] },
    ],
    friction: 0.42, restitution: 0.38, material: 'plastic',
    geo: { k: 'diff_cradle', w, rx, cy, cz },
  };
  const carrierM = 2.6 + carrierLen * 0.65;
  const cageX0 = 2.96, cageX1 = rx - 0.08;
  const carrier = {
    space: [
      { k: 'box', a: [2, 3, 1], b: [rx, 6, 2] },
      discSpaceX(2.08, 2.92, cyP, cz, 1.43),
    ],
    studs: [], sockets: [],
    mass: carrierM,
    com: [w / 2, cy, cz],
    inertia: cylInertia(carrierM, 1.25, carrierLen, 'x'),
    shapes: [
      { k: 'cylX', c: [2.5, cy, cz], r: 1.43, hh: 0.4 },
      ...(cageX1 > cageX0 + 0.2 ? [{ k: 'cylX', c: [(cageX0 + cageX1) / 2, cy, cz], r: kind === 'torsen' ? 0.8 : 0.76, hh: (cageX1 - cageX0) / 2 }] : []),
    ],
    friction: 0.3, restitution: 0.34, material: 'plastic',
    gear: { kind: 'spur', axis: [1, 0, 0], c: [2.5, cy, cz], r: 1.5, teeth: 24 },
    geo: { k: kind === 'torsen' ? 'diff_torsen_carrier' : 'diff_open_carrier', carrierLen, x0: 2, cy, cz },
  };
  const outM = 0.85;
  const makeOut = (x, side) => ({
    space: [rodSpace('x', 'hub', [[x + 0.5, cyP, cz]])],
    studs: [], sockets: [],
    rods: [rodCell(x + 0.5, cyP, cz, 'x', 'hub')],
    mass: outM, com: [x + 0.5, cy, cz],
    inertia: cylInertia(outM, 0.36, 0.9, 'x'),
    shapes: [{ k: 'cylX', c: [x + 0.5, cy, cz], r: 0.21, hh: 0.44 }],
    friction: 0.35, restitution: 0.34, material: 'plastic',
    geo: { k: 'diff_output', x, side, cy, cz, kind },
  });
  def(type, 'technic', name, w, d, h, [cradle, carrier, makeOut(0, -1), makeOut(w - 1, 1)], {
    gear: 1.5,
    joints: [
      { a: 0, b: 1, p: [w / 2, cy, cz], axis: [1, 0, 0], friction: 0.0004, technic: true },
      { a: 1, b: 2, p: [1.5, cy, cz], axis: [1, 0, 0], friction: 0.0004, technic: true, diffInternal: true },
      { a: 1, b: 3, p: [w - 1.5, cy, cz], axis: [1, 0, 0], friction: 0.0004, technic: true, diffInternal: true },
    ],
    diff: { kind, carrier: 1, left: 2, right: 3, axis: [1, 0, 0], p: [w / 2, cy, cz], bias, preload },
  });
}
differential('diff_open', 'Open differential', 'open', 3, 0, 0.0015);
differential('diff_torsen', 'Torsen differential', 'torsen', 5, 0.65, 0.16);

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

const flipAxis = (ax, r) => (r & 1 ? (ax === 'x' ? 'z' : ax === 'z' ? 'x' : 'y') : ax);
const axisVec = ax => (ax === 'x' ? [1, 0, 0] : ax === 'z' ? [0, 0, 1] : [0, 1, 0]);
const cache = new Map();
// Part geometry data for one type at one rotation, relative to the part corner.
export function oriented(type, r) {
  const key = type + r;
  let o = cache.get(key);
  if (o) return o;
  const P = T[type], W = P.w, D = P.d;
  const pt = ([x, y, z]) => { const [a, b] = turn(x, z, W, D, r); return [a, y, b]; };
  const dir = ([x, y, z]) => { const [a, b] = turnDir(x, z, r); return [a, y, b]; };
  const box = (a, b) => {
    const p = pt(a), q = pt(b);
    return { a: [Math.min(p[0], q[0]), a[1], Math.min(p[2], q[2])], b: [Math.max(p[0], q[0]), b[1], Math.max(p[2], q[2])] };
  };
  const elements = P.elements.map(e => ({
    src: e,
    space: e.space.map(s => {
      if (s.k === 'box') return { k: 'box', ...box(s.a, s.b) };
      if (s.k === 'disc') {
        const [cx, cz] = turn(s.c[0], s.c[1], W, D, r);
        return { k: 'disc', cx, cz, r: s.r, a: [cx - s.r, s.y0, cz - s.r], b: [cx + s.r, s.y1, cz + s.r] };
      }
      if (s.k === 'discX' || s.k === 'discZ') {
        const c = pt(s.c), nk = r & 1 ? (s.k === 'discX' ? 'discZ' : 'discX') : s.k;
        return { k: nk, c, hx: s.hx, r: s.r, ...box(s.a, s.b) };
      }
      const cells = s.cells.map(pt), b = box(s.a, s.b);
      return { k: 'rod', axis: flipAxis(s.axis, r), kind: s.kind, cells, ...b };
    }),
    studs: e.studs.map(pt),
    sockets: e.sockets.map(pt),
    holes: e.holes ? e.holes.map(h => ({ pos: pt(h.pos), axis: flipAxis(h.axis, r), kind: h.kind })) : [],
    rods: e.rods ? e.rods.map(rd => ({ pos: pt(rd.pos), axis: flipAxis(rd.axis, r), kind: rd.kind })) : [],
    lid: e.lid ? box(e.lid.a, e.lid.b) : null,
    com: pt(e.com),
    inertia: r & 1 ? [e.inertia[2], e.inertia[1], e.inertia[0]] : e.inertia,
    mass: e.mass, friction: e.friction, restitution: e.restitution ?? 0.38, material: e.material || 'plastic',
    gear: e.gear ? {
      kind: e.gear.kind || 'spur',
      axis: dir(e.gear.axis || [0, 1, 0]),
      c: pt(e.gear.c.length === 3 ? e.gear.c : [e.gear.c[0], PLATE / 2, e.gear.c[1]]),
      r: e.gear.r,
      teeth: e.gear.teeth,
      faceOff: e.gear.faceOff || 0,
      len: e.gear.len || 0,
    } : null,
    shapes: e.shapes.map(s => {
      if (s.k === 'box') return { k: 'box', c: pt(s.c), h: r & 1 ? [s.h[2], s.h[1], s.h[0]] : s.h };
      if (s.k === 'hull') return { k: 'hull', pts: s.pts.map(pt) };
      if (s.k === 'cylY') return { k: 'cylY', c: pt(s.c), r: s.r, hh: s.hh, round: s.round || 0 };
      return { k: r & 1 ? (s.k === 'cylX' ? 'cylZ' : 'cylX') : s.k, c: pt(s.c), r: s.r, hh: s.hh, round: s.round || 0 };
    }),
  }));
  const [w, d] = footprint(type, r);
  const rawJoints = P.joints || (P.joint ? [{ a: 0, b: 1, ...P.joint }] : []);
  const joints = rawJoints.map(j => ({ ...j, p: pt(j.p), axis: dir(j.axis) }));
  const joint = joints.length ? joints[0] : null;
  const diff = P.diff ? { ...P.diff, p: pt(P.diff.p), axis: dir(P.diff.axis) } : null;
  o = { w, d, h: P.h, elements, joint, joints, diff, socketPlane: P.socketPlane, studPlane: P.studPlane };
  cache.set(key, o);
  return o;
}

// ------------------------------------------------------------ fit and joins
const EPS = 1e-4;
function isDisc(s) { return s.k === 'disc' || s.k === 'discX' || s.k === 'discZ'; }
function discBoxOverlap(d, ox, oy, oz, b, px, py, pz) {
  const bx0 = b.a[0] + px, bx1 = b.b[0] + px, by0 = (b.a[1] + py) * PLATE, by1 = (b.b[1] + py) * PLATE, bz0 = b.a[2] + pz, bz1 = b.b[2] + pz;
  if (d.k === 'disc') {
    const cx = d.cx + ox, cz = d.cz + oz;
    const dx = cx - Math.min(Math.max(cx, bx0), bx1), dz = cz - Math.min(Math.max(cz, bz0), bz1);
    return dx * dx + dz * dz < (d.r - 0.02) ** 2;
  }
  const cx = d.c[0] + ox, cy = d.c[1] + oy * PLATE, cz = d.c[2] + oz;
  if (d.k === 'discX') {
    if (cx - d.hx >= bx1 - EPS || bx0 >= cx + d.hx - EPS) return false;
    const dy = cy - Math.min(Math.max(cy, by0), by1), dz = cz - Math.min(Math.max(cz, bz0), bz1);
    return dy * dy + dz * dz < (d.r - 0.02) ** 2;
  }
  if (cz - d.hx >= bz1 - EPS || bz0 >= cz + d.hx - EPS) return false;
  const dx = cx - Math.min(Math.max(cx, bx0), bx1), dy = cy - Math.min(Math.max(cy, by0), by1);
  return dx * dx + dy * dy < (d.r - 0.02) ** 2;
}
function discDiscOverlap(s, ox, oy, oz, t, px, py, pz) {
  if (s.k === t.k) {
    if (s.k === 'disc') return Math.hypot(s.cx + ox - t.cx - px, s.cz + oz - t.cz - pz) < s.r + t.r - EPS;
    const dx = s.c[0] + ox - (t.c[0] + px), dy = s.c[1] + oy * PLATE - (t.c[1] + py * PLATE), dz = s.c[2] + oz - (t.c[2] + pz);
    if (s.k === 'discX') return Math.abs(dx) < s.hx + t.hx - EPS && Math.hypot(dy, dz) < s.r + t.r - EPS;
    return Math.abs(dz) < s.hx + t.hx - EPS && Math.hypot(dx, dy) < s.r + t.r - EPS;
  }
  return discBoxOverlap(s, ox, oy, oz, t, px, py, pz) && discBoxOverlap(t, px, py, pz, s, ox, oy, oz);
}
export function spaceOverlap(s, ox, oy, oz, t, px, py, pz) {
  if (s.a[1] + oy >= t.b[1] + py - EPS || t.a[1] + py >= s.b[1] + oy - EPS) return false;
  const ax0 = s.a[0] + ox, ax1 = s.b[0] + ox, az0 = s.a[2] + oz, az1 = s.b[2] + oz;
  const bx0 = t.a[0] + px, bx1 = t.b[0] + px, bz0 = t.a[2] + pz, bz1 = t.b[2] + pz;
  if (ax0 >= bx1 - EPS || bx0 >= ax1 - EPS || az0 >= bz1 - EPS || bz0 >= az1 - EPS) return false;
  const sd = isDisc(s), td = isDisc(t);
  if (sd && td) return discDiscOverlap(s, ox, oy, oz, t, px, py, pz);
  if (sd) return discBoxOverlap(s, ox, oy, oz, t, px, py, pz);
  if (td) return discBoxOverlap(t, px, py, pz, s, ox, oy, oz);
  return true;
}
function rodHitsSolid(rod, ro, solid, so, holes) {
  const map = new Map();
  for (const h of holes) map.set(cellKey(h.pos[0] + so[0], h.pos[1] + so[1], h.pos[2] + so[2]) + '|' + h.axis, h);
  const bx0 = solid.a[0] + so[0] - EPS, bx1 = solid.b[0] + so[0] + EPS;
  const by0 = solid.a[1] + so[1] - EPS, by1 = solid.b[1] + so[1] + EPS;
  const bz0 = solid.a[2] + so[2] - EPS, bz1 = solid.b[2] + so[2] + EPS;
  for (const c of rod.cells) {
    const x = c[0] + ro[0], y = c[1] + ro[1], z = c[2] + ro[2];
    if (x >= bx0 && x <= bx1 && y >= by0 && y <= by1 && z >= bz0 && z <= bz1) {
      if (!map.has(cellKey(x, y, z) + '|' + rod.axis)) return true;
    }
  }
  return false;
}
function rodHitsRod(a, ao, b, bo) {
  if (a.axis !== b.axis) return true;
  const okKind = (a.kind === 'hub' && b.kind === 'axle') || (a.kind === 'axle' && b.kind === 'hub');
  if (!okKind) return true;
  const keys = new Set(a.cells.map(c => cellKey(c[0] + ao[0], c[1] + ao[1], c[2] + ao[2])));
  for (const c of b.cells) if (keys.has(cellKey(c[0] + bo[0], c[1] + bo[1], c[2] + bo[2]))) return false;
  return true;
}
export function partsOverlap(a, b) {
  const A = oriented(a.t, a.r), B = oriented(b.t, b.r);
  if (a.y >= b.y + B.h || b.y >= a.y + A.h || a.x >= b.x + B.w || b.x >= a.x + A.w || a.z >= b.z + B.d || b.z >= a.z + A.d) return false;
  const ao = [a.x, a.y, a.z], bo = [b.x, b.y, b.z];
  for (const e of A.elements) for (const s of e.space)
    for (const f of B.elements) for (const t of f.space) {
      if (!spaceOverlap(s, a.x, a.y, a.z, t, b.x, b.y, b.z)) continue;
      if (s.k === 'rod' && t.k === 'rod') { if (rodHitsRod(s, ao, t, bo)) return true; continue; }
      if (s.k === 'rod') { if (rodHitsSolid(s, ao, t, bo, f.holes)) return true; continue; }
      if (t.k === 'rod') { if (rodHitsSolid(t, bo, s, ao, e.holes)) return true; continue; }
      return true;
    }
  return false;
}

// Integer key for a stud or socket position (half studs, plates).
export const cellKey = (x, y, z) => ((Math.round(x * 2) + 2048) * 4096 + Math.round(z * 2) + 2048) * 4096 + Math.round(y);

// Which parts hold on to which. Returns Map id -> Set of ids. Parts whose two
// halves are joined by an axle count as connected to themselves only.
export function neighbours(parts) {
  const studs = new Map(), holes = new Map(), rods = new Map();
  const out = new Map(parts.map(p => [p.id, new Set()]));
  const link = (a, b) => { if (a !== b) { out.get(a).add(b); out.get(b).add(a); } };
  const push = (m, k, v) => { let a = m.get(k); if (!a) { a = []; m.set(k, a); } a.push(v); };
  for (const p of parts) for (const e of oriented(p.t, p.r).elements) {
    for (const s of e.studs) studs.set(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z), p.id);
    for (const h of e.holes) push(holes, cellKey(h.pos[0] + p.x, h.pos[1] + p.y, h.pos[2] + p.z) + '|' + h.axis, p.id);
    for (const rd of e.rods) push(rods, cellKey(rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z) + '|' + rd.axis, { id: p.id, kind: rd.kind });
  }
  for (const p of parts) for (const e of oriented(p.t, p.r).elements) {
    for (const s of e.sockets) {
      const q = studs.get(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z));
      if (q !== undefined) link(p.id, q);
    }
    for (const rd of e.rods) {
      const k = cellKey(rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z) + '|' + rd.axis;
      for (const hid of holes.get(k) || []) link(p.id, hid);
      if (rd.kind === 'hub') for (const o of rods.get(k) || []) if (o.kind === 'axle') link(p.id, o.id);
    }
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
// elements: rigid pieces in build coordinates; bonds: stud/technic joints between
// two elements (a below, b above, a = -1 for the baseplate); joints: axles.
export function compile(parts, onBaseplate) {
  const elements = [], bonds = [], joints = [], gears = [], diffs = [];
  parts.forEach((p, pi) => {
    const o = oriented(p.t, p.r), base = elements.length, oy = p.y * PLATE;
    for (const e of o.elements) {
      elements.push({
        part: pi, id: p.id, type: p.t, sub: elements.length - base, color: p.c,
        mass: e.mass, inertia: e.inertia, friction: e.friction, restitution: e.restitution, material: e.material,
        com: [e.com[0] + p.x, e.com[1] + oy, e.com[2] + p.z],
        shapes: e.shapes.map(s => s.k === 'hull'
          ? { k: 'hull', pts: s.pts.map(q => [q[0] + p.x, q[1] + oy, q[2] + p.z]) }
          : { ...s, c: [s.c[0] + p.x, s.c[1] + oy, s.c[2] + p.z] }),
        studs: e.studs.map(s => [s[0] + p.x, s[1] + p.y, s[2] + p.z]),
        sockets: e.sockets.map(s => [s[0] + p.x, s[1] + p.y, s[2] + p.z]),
        holes: e.holes.map(h => ({ pos: [h.pos[0] + p.x, h.pos[1] + p.y, h.pos[2] + p.z], axis: h.axis, kind: h.kind })),
        rods: e.rods.map(rd => ({ pos: [rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z], axis: rd.axis, kind: rd.kind })),
        lid: e.lid ? { x0: e.lid.a[0] + p.x, x1: e.lid.b[0] + p.x, z0: e.lid.a[2] + p.z, z1: e.lid.b[2] + p.z, y: e.lid.a[1] + p.y } : null,
      });
      if (e.gear) gears.push({
        el: elements.length - 1,
        type: p.t,
        kind: e.gear.kind,
        axis: e.gear.axis,
        c: [e.gear.c[0] + p.x, e.gear.c[1] + oy, e.gear.c[2] + p.z],
        r: e.gear.r,
        teeth: e.gear.teeth,
        faceOff: e.gear.faceOff || 0,
        len: e.gear.len || 0,
        x: e.gear.c[0] + p.x, z: e.gear.c[2] + p.z, y: p.y,
      });
    }
    for (const j of o.joints) joints.push({
      part: pi, a: base + (j.a ?? 0), b: base + (j.b ?? 1),
      p: [j.p[0] + p.x, j.p[1] + oy, j.p[2] + p.z],
      axis: j.axis, friction: j.friction, offFriction: j.offFriction, limits: j.limits || null,
      motor: !!j.motor, torque: j.torque || 0, technic: !!j.technic, diffInternal: !!j.diffInternal,
      rpm: j.motor ? (p.p?.rpm ?? T[p.t].rpm) * (p.p?.dir ?? 1) : 0,
    });
    if (o.diff) diffs.push({
      part: pi, kind: o.diff.kind,
      carrier: base + o.diff.carrier, left: base + o.diff.left, right: base + o.diff.right,
      axis: o.diff.axis, p: [o.diff.p[0] + p.x, o.diff.p[1] + oy, o.diff.p[2] + p.z],
      bias: o.diff.bias, preload: o.diff.preload,
    });
  });

  const studAt = new Map();
  elements.forEach((e, i) => e.studs.forEach((s, k) => studAt.set(cellKey(s[0], s[1], s[2]), [i, k])));
  const byPair = new Map();
  const studPairSet = new Set();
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
      if (a >= 0) studPairSet.add(Math.min(a, i) * 100000 + Math.max(a, i));
      let b = byPair.get(key);
      if (!b) { b = { a, b: i, y: s[1] * PLATE, pts: [] }; byPair.set(key, b); bonds.push(b); }
      b.pts.push([s[0], s[2]]);
    }
  });
  for (const e of elements) e.studs.forEach((s, k) => { e.covered[k] = 0; });
  for (const b of bonds) {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    let sx = 0, sz = 0;
    for (const [x, z] of b.pts) {
      x0 = Math.min(x0, x); x1 = Math.max(x1, x);
      z0 = Math.min(z0, z); z1 = Math.max(z1, z);
      sx += x; sz += z;
    }
    x0 -= 0.5; x1 += 0.5; z0 -= 0.5; z1 += 0.5;
    b.x0 = x0; b.x1 = x1; b.z0 = z0; b.z1 = z1;
    b.w = x1 - x0; b.d = z1 - z0;
    b.boxP = [(x0 + x1) / 2, b.y, (z0 + z1) / 2];
    b.studs = b.pts.length;
    const cx = sx / b.studs, cz = sz / b.studs;
    b.p = [cx, b.y, cz];
    // Exact discrete stud area moments & lever sums about each edge of the contact patch.
    let Ixx = 0, Izz = 0, Ixz = 0, rSum = 0;
    b.lever = [0, 0, 0, 0];
    for (const [x, z] of b.pts) {
      const dx = x - cx, dz = z - cz;
      Ixx += dz * dz + 1 / 12;
      Izz += dx * dx + 1 / 12;
      Ixz -= dx * dz;
      rSum += Math.hypot(dx, dz);
      b.lever[0] += x - x0; b.lever[1] += x1 - x; b.lever[2] += z - z0; b.lever[3] += z1 - z;
    }
    b.Ixx = Ixx; b.Izz = Izz; b.Ixz = Ixz;
    b.Iyy = 0.6 * (Ixx + Izz);
    b.twistArm = b.studs === 1 ? STUD_R : rSum;
    if (b.a >= 0) for (const [x, z] of b.pts) {
      const hit = studAt.get(cellKey(x, b.y / PLATE, z));
      if (hit) elements[b.a].covered[hit[1]] = 1;
    }
  }

  // Technic connections: coaxial rod↔hole and hub↔axle pairs.
  // A single Technic friction pin joining two otherwise unbonded parts acts as
  // a friction pivot; two or more pins between the same two parts lock rigidly.
  const holeAt = new Map(), rodAt = new Map();
  const push = (m, k, v) => { let a = m.get(k); if (!a) { a = []; m.set(k, a); } a.push(v); };
  elements.forEach((e, i) => {
    for (const h of e.holes) push(holeAt, cellKey(h.pos[0], h.pos[1], h.pos[2]) + '|' + h.axis, { el: i, ...h });
    for (const rd of e.rods) push(rodAt, cellKey(rd.pos[0], rd.pos[1], rd.pos[2]) + '|' + rd.axis, { el: i, ...rd });
  });
  const techBonded = new Set();
  const addTechBond = (a, b, pos, axisStr, techKind) => {
    if (a === b) return;
    const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * 100000 + hi;
    if (techBonded.has(key)) return;
    techBonded.add(key);
    const p = [pos[0], pos[1] * PLATE, pos[2]];
    bonds.push({
      a: lo, b: hi, y: p[1],
      pts: [[pos[0], pos[2]]],
      w: 1, d: 1, p, boxP: p,
      studs: techKind === 'axle' ? 3 : 4,
      lever: [1.5, 1.5, 1.5, 1.5],
      technic: true,
      axis: axisVec(axisStr),
      techKind,
    });
  };
  const pinMatches = new Map();
  const pinPairCounts = new Map();
  elements.forEach((e, i) => {
    if (!e.rods.some(rd => rd.kind === 'pin')) return;
    const seenEl = new Set(), hits = [];
    for (const rd of e.rods) {
      if (rd.kind !== 'pin') continue;
      const k = cellKey(rd.pos[0], rd.pos[1], rd.pos[2]) + '|' + rd.axis;
      for (const h of holeAt.get(k) || []) {
        if (h.el === i || h.kind !== 'pin' || seenEl.has(h.el)) continue;
        seenEl.add(h.el);
        hits.push({ el: h.el, pos: rd.pos, axis: rd.axis });
      }
    }
    pinMatches.set(i, hits);
    if (hits.length === 2) {
      const pk = Math.min(hits[0].el, hits[1].el) * 100000 + Math.max(hits[0].el, hits[1].el);
      pinPairCounts.set(pk, (pinPairCounts.get(pk) || 0) + 1);
    }
  });
  const techJointed = new Set();
  elements.forEach((e, i) => {
    const pm = pinMatches.get(i);
    if (pm) {
      if (pm.length === 2) {
        const pk = Math.min(pm[0].el, pm[1].el) * 100000 + Math.max(pm[0].el, pm[1].el);
        if (pinPairCounts.get(pk) === 1 && !studPairSet.has(pk)) {
          addTechBond(pm[0].el, i, pm[0].pos, pm[0].axis, 'pin');
          const jk = Math.min(pm[1].el, i) * 100000 + Math.max(pm[1].el, i);
          if (!techJointed.has(jk)) {
            techJointed.add(jk);
            joints.push({
              part: e.part, a: i, b: pm[1].el,
              p: [pm[1].pos[0], pm[1].pos[1] * PLATE, pm[1].pos[2]],
              axis: axisVec(pm[1].axis), friction: 0.25, limits: null,
              motor: false, torque: 0, rpm: 0, technic: true, frictionPin: true,
            });
          }
        } else {
          for (const h of pm) addTechBond(h.el, i, h.pos, h.axis, 'pin');
        }
      } else {
        for (const h of pm) addTechBond(h.el, i, h.pos, h.axis, 'pin');
      }
    }
    for (const rd of e.rods) {
      if (rd.kind === 'pin') continue;
      const k = cellKey(rd.pos[0], rd.pos[1], rd.pos[2]) + '|' + rd.axis;
      for (const h of holeAt.get(k) || []) {
        if (h.el === i) continue;
        if ((rd.kind === 'axle' || rd.kind === 'hub') && h.kind === 'axle') addTechBond(h.el, i, rd.pos, rd.axis, 'axle');
        else if ((rd.kind === 'axle' || rd.kind === 'hub') && h.kind === 'pin') {
          const jk = Math.min(h.el, i) * 100000 + Math.max(h.el, i);
          if (!techJointed.has(jk)) {
            techJointed.add(jk);
            joints.push({
              part: e.part, a: h.el, b: i,
              p: [rd.pos[0], rd.pos[1] * PLATE, rd.pos[2]],
              axis: axisVec(rd.axis), friction: 0.0005, limits: null,
              motor: false, torque: 0, rpm: 0, technic: true,
            });
          }
        }
      }
      if (rd.kind === 'hub') {
        for (const o of rodAt.get(k) || []) {
          if (o.el !== i && o.kind === 'axle') addTechBond(i, o.el, rd.pos, rd.axis, 'axle');
        }
      }
    }
  });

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

  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
  const mesh = [];
  for (let i = 0; i < gears.length; i++) for (let j = i + 1; j < gears.length; j++) {
    const g = gears[i], h = gears[j];
    if (elements[g.el].part === elements[h.el].part) continue;
    const dd = Math.abs(dot(g.axis, h.axis)), d = sub(h.c, g.c);
    if (g.kind === 'spur' && h.kind === 'spur' && dd > 0.99) {
      const axial = Math.abs(dot(d, g.axis));
      const perp = Math.hypot(d[0] - dot(d, g.axis) * g.axis[0], d[1] - dot(d, g.axis) * g.axis[1], d[2] - dot(d, g.axis) * g.axis[2]);
      if (axial < 0.35 && Math.abs(perp - (g.r + h.r)) < 0.08) mesh.push({ kind: 'spur', a: g, b: h });
    } else if (g.kind === 'bevel' && h.kind === 'bevel' && dd < 0.05) {
      // Intersecting 90° bevel gears: pitch point lies at c_a + axis_a*(faceOff_a + r_b) == c_b + axis_b*(faceOff_b + r_a)
      const pa = [g.c[0] + g.axis[0] * (g.faceOff + h.r), g.c[1] + g.axis[1] * (g.faceOff + h.r), g.c[2] + g.axis[2] * (g.faceOff + h.r)];
      const pb = [h.c[0] + h.axis[0] * (h.faceOff + g.r), h.c[1] + h.axis[1] * (h.faceOff + g.r), h.c[2] + h.axis[2] * (h.faceOff + g.r)];
      if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) < 0.15) mesh.push({ kind: 'bevel', a: g, b: h, p: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2, (pa[2] + pb[2]) / 2] });
    } else if (((g.kind === 'worm' && h.kind === 'spur') || (g.kind === 'spur' && h.kind === 'worm')) && dd < 0.05) {
      const w = g.kind === 'worm' ? g : h, s = g.kind === 'worm' ? h : g;
      const dw = sub(s.c, w.c), alongW = dot(dw, w.axis), alongS = dot(dw, s.axis);
      const u = [dw[0] - alongW * w.axis[0] - alongS * s.axis[0], dw[1] - alongW * w.axis[1] - alongS * s.axis[1], dw[2] - alongW * w.axis[2] - alongS * s.axis[2]];
      const sep = Math.hypot(u[0], u[1], u[2]);
      if (Math.abs(alongW) <= w.len + 0.15 && Math.abs(alongS) < 0.35 && Math.abs(sep - (w.r + s.r)) < 0.12) {
        mesh.push({ kind: 'worm', a: w, b: s });
      }
    }
  }
  return { elements, bonds, rests, joints, gears, mesh, diffs };
}

// Turn each meshed spur gear (X, Y, or Z axis) by a fraction of a tooth so its
// teeth interleave cleanly with its neighbour (drawing only).
export function gearPhases(compiled) {
  const phase = new Map(), adj = new Map();
  for (const m of compiled.mesh) {
    if (m.kind !== 'spur') continue;
    for (const [p, q] of [[m.a, m.b], [m.b, m.a]]) {
      if (!adj.has(p.el)) adj.set(p.el, []);
      adj.get(p.el).push([p, q]);
    }
  }
  const basis = ax => {
    if (Math.abs(ax[1]) > 0.5) return [[1, 0, 0], [0, 0, -Math.sign(ax[1])]];
    const e1 = [0, 1, 0];
    // right-handed e2 = ax x e1 matches spurGearX tooth angle (+Y toward +Z for ax=[1,0,0])
    const e2 = [ax[1] * e1[2] - ax[2] * e1[1], ax[2] * e1[0] - ax[0] * e1[2], ax[0] * e1[1] - ax[1] * e1[0]];
    return [e1, e2];
  };
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  // Seed from differential carriers first so pinions adjust to ring gears instead of tilting diff cages
  const ordered = [...compiled.gears].filter(g => g.kind === 'spur').sort((a, b) => (b.type?.startsWith('diff_') ? 1 : 0) - (a.type?.startsWith('diff_') ? 1 : 0));
  for (const g of ordered) {
    if (phase.has(g.el)) continue;
    phase.set(g.el, 0);
    const todo = [g.el];
    while (todo.length) {
      const el = todo.pop();
      for (const [p, q] of adj.get(el) || []) {
        if (phase.has(q.el)) continue;
        const d = [q.c[0] - p.c[0], q.c[1] - p.c[1], q.c[2] - p.c[2]];
        const [e1p, e2p] = basis(p.axis), [e1q, e2q] = basis(q.axis);
        const dirP = Math.atan2(dot(d, e2p), dot(d, e1p));
        const dirQ = Math.atan2(-dot(d, e2q), -dot(d, e1q));
        const pitchA = 2 * Math.PI / (p.teeth || 16 * p.r), pitchB = 2 * Math.PI / (q.teeth || 16 * q.r);
        const s = dot(p.axis, q.axis) >= 0 ? 1 : -1;
        const fa = ((dirP - phase.get(p.el)) / pitchA) % 1;
        const ph = dirQ + s * (fa + 0.5) * pitchB;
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
