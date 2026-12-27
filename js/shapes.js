// Brick shapes. Everything is modelled here from scratch: rounded edges, hollow
// undersides with tubes, dimpled studs, gear teeth, tyres. Vertex colours carry
// soft shading (dark inside the cavity, at the foot of a stud) and the parts
// that are never painted, such as rubber.
import * as THREE from 'three';
import { PLATE, STUD_R, STUD_H, PARTS } from './parts.js';

const WALL = 0.16, ROOF = 0.14, BEVEL = 0.05, GAP = 0.012;
const RUBBER = [0.035, 0.037, 0.042], STEEL = [0.5, 0.52, 0.55], DARK = [0.09, 0.1, 0.115];
const T_BLACK = [0.14, 0.15, 0.17], T_GREY = [0.68, 0.71, 0.74], T_MGREY = [0.56, 0.6, 0.64];
const T_TAN = [0.86, 0.73, 0.42], T_BLUE = [0.14, 0.44, 0.92], T_RED = [0.88, 0.16, 0.12], T_SILVER = [0.76, 0.79, 0.83], T_GOLD = [1.5, 1.05, 0.08];
export const detail = { stud: 16, tube: 10, round: 40 };

class Shape {
  constructor() { this.p = []; this.n = []; this.c = []; }
  vert(p, n, c) { this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2]); this.c.push(c[0], c[1], c[2]); }
  // Triangle or quad; winding is fixed up to agree with the normals.
  face(ps, ns, cs) {
    const flat = typeof ns[0] === 'number', one = typeof cs === 'number' || (typeof cs[0] === 'number' && cs.length === 3);
    const N = i => (flat ? ns : ns[i]), C = i => { const c = one ? cs : cs[i]; return typeof c === 'number' ? [c, c, c] : c; };
    const [a, b, d] = ps, u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const g = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let m = [0, 0, 0]; for (let i = 0; i < ps.length; i++) { const k = N(i); m = [m[0] + k[0], m[1] + k[1], m[2] + k[2]]; }
    const idx = g[0] * m[0] + g[1] * m[1] + g[2] * m[2] >= 0 ? ps.map((_, i) => i) : ps.map((_, i) => ps.length - 1 - i);
    for (let i = 1; i + 1 < idx.length; i++) for (const k of [idx[0], idx[i], idx[i + 1]]) this.vert(ps[k], N(k), C(k));
  }
  // A side profile [z, y] (convex, any winding) extruded from x0 to x1 with
  // rounded edges. `skip(n)` leaves faces out.
  prism(profile, x0, x1, { r = BEVEL, c = 1, skip = null } = {}) {
    let area = 0; const k = profile.length;
    for (let i = 0; i < k; i++) { const a = profile[i], b = profile[(i + 1) % k]; area += a[0] * b[1] - b[0] * a[1]; }
    const P = area > 0 ? profile : [...profile].reverse();
    const nor = P.map((a, i) => { const b = P[(i + 1) % k], dz = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dz, dy); return [dy / l, -dz / l]; });
    // inset corner of the two edges that meet at vertex i
    const q = P.map((p, i) => {
      const a = nor[(i + k - 1) % k], b = nor[i], det = a[0] * b[1] - a[1] * b[0];
      const da = a[0] * p[0] + a[1] * p[1] - r, db = b[0] * p[0] + b[1] * p[1] - r;
      return [(da * b[1] - db * a[1]) / det, (a[0] * db - b[0] * da) / det];
    });
    const X = [[x0 + r, -1], [x1 - r, 1]];
    const at = (x, v, n) => [x + r * n[0], v[1] + r * n[1], v[0] + r * n[2]];
    const edge = i => [0, nor[i][1], nor[i][0]];
    for (let i = 0; i < k; i++) {
      const j = (i + 1) % k, n = edge(i);
      if (!skip || !skip(n)) this.face([at(X[0][0], q[i], n), at(X[1][0], q[i], n), at(X[1][0], q[j], n), at(X[0][0], q[j], n)], n, c);
      const m = edge(j);                                   // rounding along x at vertex j
      this.face([at(X[0][0], q[j], n), at(X[1][0], q[j], n), at(X[1][0], q[j], m), at(X[0][0], q[j], m)], [n, n, m, m], c);
      for (const [x, s] of X) {
        const e = [s, 0, 0];
        this.face([at(x, q[i], n), at(x, q[j], n), at(x, q[j], e), at(x, q[i], e)], [n, n, e, e], c);
        this.face([at(x, q[j], n), at(x, q[j], m), at(x, q[j], e)], [n, m, e], c);
      }
    }
    for (const [x, s] of X) this.face(q.map(v => at(x, v, [s, 0, 0])), [s, 0, 0], c);
  }
  box(x0, y0, z0, x1, y1, z1, o) { this.prism([[z0, y0], [z1, y0], [z1, y1], [z0, y1]], x0, x1, o); }

  // Turned shape: profile [radius, height] pairs, bottom to top, outside facing
  // away from the axis. Segments listed in `soft` blend into their neighbours.
  lathe(profile, seg, { at = [0, 0, 0], axis = 'y', soft = [], c = 1, cs = null, from = 0 } = {}) {
    const map = axis === 'y' ? (r, h, a, b) => [at[0] + r * a, at[1] + h, at[2] + r * b]
      : axis === 'x' ? (r, h, a, b) => [at[0] + h, at[1] + r * a, at[2] + r * b] : (r, h, a, b) => [at[0] + r * a, at[1] + r * b, at[2] + h];
    const dir = axis === 'y' ? (r, h, a, b) => [r * a, h, r * b] : axis === 'x' ? (r, h, a, b) => [h, r * a, r * b] : (r, h, a, b) => [r * a, r * b, h];
    const N = [];
    for (let i = 0; i + 1 < profile.length; i++) { const dr = profile[i + 1][0] - profile[i][0], dh = profile[i + 1][1] - profile[i][1], l = Math.hypot(dr, dh) || 1; N.push([dh / l, -dr / l]); }
    const col = i => (cs ? cs[i] : c);                      // one colour, or one shade per profile point
    for (let i = 0; i < N.length; i++) {
      const s = soft.includes(i), n0 = s && N[i - 1] ? N[i - 1] : N[i], n1 = s && N[i + 1] ? N[i + 1] : N[i];
      const [r0, h0] = profile[i], [r1, h1] = profile[i + 1];
      for (let k = 0; k < seg; k++) {
        const t0 = from + 2 * Math.PI * k / seg, t1 = from + 2 * Math.PI * (k + 1) / seg;
        const a = Math.cos(t0), b = Math.sin(t0), d = Math.cos(t1), e = Math.sin(t1);
        const ps = [], ns = [], cs = [];
        const add = (r, h, n, A, B, q) => { ps.push(map(r, h, A, B)); ns.push(dir(n[0], n[1], A, B)); const v = col(q); cs.push(typeof v === 'number' ? [v, v, v] : v); };
        add(r0, h0, n0, a, b, i); if (r0 > 1e-6) add(r0, h0, n0, d, e, i);
        add(r1, h1, n1, d, e, i + 1); if (r1 > 1e-6) add(r1, h1, n1, a, b, i + 1);
        if (ps.length > 2) this.face(ps, ns, cs);
      }
    }
  }
  // Round stud with a softened rim and a shallow dimple.
  stud(x, y, z) {
    this.lathe([[STUD_R, 0], [STUD_R, 0.03], [STUD_R, STUD_H - 0.045], [STUD_R - 0.045, STUD_H], [0.17, STUD_H], [0.14, STUD_H - 0.022], [0, STUD_H - 0.022]],
      detail.stud, { at: [x, y, z], soft: [2, 4], cs: [0.62, 0.9, 1, 1, 1, 0.9, 0.92] });
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

// Open underside: rim, dark cavity and the tubes that grip the studs below.
function cavity(s, x0, z0, x1, z1, y0, y1, tubes) {
  const r = BEVEL, w = WALL, a = [x0 + w, z0 + w, x1 - w, z1 - w], top = y1 - ROOF, dn = [0, -1, 0], lip = 0.72, deep = 0.2;
  const o = [x0 + r, z0 + r, x1 - r, z1 - r];
  s.face([[o[0], y0, o[1]], [o[2], y0, o[1]], [a[2], y0, a[1]], [a[0], y0, a[1]]], dn, lip);
  s.face([[o[0], y0, o[3]], [o[2], y0, o[3]], [a[2], y0, a[3]], [a[0], y0, a[3]]], dn, lip);
  s.face([[o[0], y0, o[1]], [o[0], y0, o[3]], [a[0], y0, a[3]], [a[0], y0, a[1]]], dn, lip);
  s.face([[o[2], y0, o[1]], [o[2], y0, o[3]], [a[2], y0, a[3]], [a[2], y0, a[1]]], dn, lip);
  const wall = (p, q, n) => s.face([[p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], top, q[1]], [p[0], top, p[1]]], n, [lip * 0.8, lip * 0.8, deep, deep]);
  wall([a[0], a[1]], [a[2], a[1]], [0, 0, 1]); wall([a[0], a[3]], [a[2], a[3]], [0, 0, -1]);
  wall([a[0], a[1]], [a[0], a[3]], [1, 0, 0]); wall([a[2], a[1]], [a[2], a[3]], [-1, 0, 0]);
  s.face([[a[0], top, a[1]], [a[2], top, a[1]], [a[2], top, a[3]], [a[0], top, a[3]]], dn, deep);
  for (const [x, z, R] of tubes) {
    const inner = R - 0.1;
    if (R > 0.3) s.lathe([[inner, top - y0], [inner, 0], [R, 0], [R, top - y0]], detail.tube, { at: [x, y0, z], cs: [deep * 0.6, lip * 0.5, lip * 0.9, deep] });
    else s.lathe([[0, 0], [R, 0], [R, top - y0]], detail.tube, { at: [x, y0, z], cs: [lip, lip * 0.9, deep] });
  }
}
function tubesFor(w, d, x, z) {
  const t = [];
  if (w > 1 && d > 1) for (let i = 1; i < w; i++) for (let k = 1; k < d; k++) t.push([x + i, z + k, 0.405]);
  else if (w > 1) for (let i = 1; i < w; i++) t.push([x + i, z + 0.5, 0.19]);
  else for (let k = 1; k < d; k++) t.push([x + 0.5, z + k, 0.19]);
  return t;
}
function hollowBlock(s, w, d, plates, { x = 0, y = 0, z = 0, c = 1 } = {}) {
  const y0 = y * PLATE, y1 = y0 + plates * PLATE - 0.004, g = GAP;
  s.box(x + g, y0, z + g, x + w - g, y1, z + d - g, { skip: n => n[1] < -0.9, c });
  cavity(s, x + g, z + g, x + w - g, z + d - g, y0, y1, tubesFor(w, d, x, z));
}
const studs = (s, list) => { for (const [x, y, z] of list) s.stud(x, y * PLATE, z); };

function gearShape(s, g, el) {
  const { r } = g, T = 16 * r, tip = r + 0.055, root = r - 0.075, y0 = 0.012, y1 = PLATE - 0.012, out = [];
  // tooth 0 is centred on angle 0
  for (let i = 0; i < T; i++) {
    const a = 2 * Math.PI * i / T, p = 2 * Math.PI / T;
    for (const [q, R] of [[-0.29, root], [-0.12, tip], [0.12, tip], [0.29, root]]) out.push([R * Math.cos(a + q * p), R * Math.sin(a + q * p)]);
  }
  const n = out.length, rim = r > 1 ? root - 0.16 : 0, hub = 1.02;
  const P = (q, y) => [r + q[0], y, r - q[1]], S = (q, R) => { const l = Math.hypot(q[0], q[1]); return [q[0] / l * R, q[1] / l * R]; };
  for (let i = 0; i < n; i++) {
    const a = out[i], b = out[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz), shade = i % 4 === 3 ? 0.6 : 1;
    s.face([P(a, y0), P(b, y0), P(b, y1), P(a, y1)], [dz / l, 0, dx / l], shade);
    for (const [y, u, web] of [[y1, 1, y1 - 0.09], [y0, -1, y0 + 0.09]]) {
      const up = [0, u, 0];
      if (!rim) { s.face([P(a, y), P(b, y), P([0, 0], y)], up, 1); continue; }
      const ra = S(a, rim), rb = S(b, rim), ha = S(a, hub), hb = S(b, hub), m = [ra[0] / rim, 0, -ra[1] / rim];
      s.face([P(a, y), P(b, y), P(rb, y), P(ra, y)], up, 1);
      s.face([P(ra, y), P(rb, y), P(rb, web), P(ra, web)], [-m[0], 0, -m[2]], [0.9, 0.9, 0.5, 0.5]);
      const sector = Math.floor((i / n) * 6 * 2) % 2;      // alternate light and dark panels read as spokes
      s.face([P(ra, web), P(rb, web), P(hb, web), P(ha, web)], up, sector ? 0.42 : 0.86);
      s.face([P(ha, web), P(hb, web), P(hb, y), P(ha, y)], m, [0.5, 0.5, 1, 1]);
      s.face([P(ha, y), P(hb, y), P([0, 0], y)], up, 1);
    }
  }
  studs(s, el.studs);
}

function wheelShape(s, g) {
  const { r, d, hw } = g, R = r - 0.03, cz = d / 2, seg = detail.round, motor = g.motor;
  for (const x of [0.45, 3.55]) {
    const o = { at: [x, r, cz], axis: 'x' }, tr = R * 0.66;
    s.lathe([[tr, -hw], [R - 0.12, -hw], [R - 0.02, -hw + 0.1], [R, -hw + 0.2], [R, -0.1], [R - 0.06, -0.08], [R - 0.06, 0.08], [R, 0.1], [R, hw - 0.2], [R - 0.02, hw - 0.1], [R - 0.12, hw], [tr, hw]], seg, { ...o, soft: [1, 2, 8, 9], c: RUBBER });
    // tread blocks
    const n = Math.round(12 * r);
    for (let i = 0; i < n; i++) for (const b of [-1, 1]) {
      const a = 2 * Math.PI * (i + (b > 0 ? 0.5 : 0)) / n, p = 0.32 / n * Math.PI * 2 / 2, Rt = R + 0.012;
      const q = (t, h, rr) => [x + h, r + rr * Math.cos(t), cz + rr * Math.sin(t)];
      s.face([q(a - p, b * 0.12, Rt), q(a + p, b * 0.12, Rt), q(a + p, b * 0.3, Rt), q(a - p, b * 0.3, Rt)], [0, Math.cos(a), Math.sin(a)], [0.075, 0.078, 0.085]);
    }
    for (const f of [-1, 1]) {
      const h = v => f * v, flip = f < 0;
      const ring = [[tr, h(hw)], [tr - 0.06, h(hw - 0.02)], [tr - 0.1, h(hw - 0.14)], [0.2, h(hw - 0.1)], [0.2, h(hw - 0.02)], [0, h(hw - 0.02)]];
      s.lathe(flip ? [...ring].reverse() : ring, seg, { ...o, cs: flip ? [1, 1, 0.75, 0.55, 0.9, 1] : [1, 0.9, 0.55, 0.75, 1, 1] });
      // five pips make the spin easy to see
      for (let i = 0; i < 5; i++) {
        const a = 2 * Math.PI * i / 5, m = (tr + 0.12) / 2, pr = r > 1.2 ? 0.17 : 0.085;
        const cx = x + h(hw - 0.105), pts = [];
        for (let k = 0; k < 10; k++) { const t = 2 * Math.PI * k / 10; pts.push([cx, r + m * Math.cos(a) + pr * Math.cos(t), cz + m * Math.sin(a) + pr * Math.sin(t)]); }
        s.face(pts, [f, 0, 0], motor ? [1.6, 1.15, 0.1] : DARK);
      }
    }
  }
  s.lathe([[0, 0.7], [0.11, 0.7], [0.11, 3.3], [0, 3.3]], 12, { at: [0, r, cz], axis: 'x', c: STEEL });
}

const KIND = {
  block(s, g, el) {
    hollowBlock(s, g.w, g.d, g.plates, g);
    if (g.studs) studs(s, el.studs);
    else {                                                 // a tile has a fine groove round its foot
      const y = g.y * PLATE + 0.03, e = 0.006;
      for (const [a, b, n] of [[[g.x, g.z], [g.x + g.w, g.z], [0, 0, -1]], [[g.x, g.z + g.d], [g.x + g.w, g.z + g.d], [0, 0, 1]], [[g.x, g.z], [g.x, g.z + g.d], [-1, 0, 0]], [[g.x + g.w, g.z], [g.x + g.w, g.z + g.d], [1, 0, 0]]]) {
        const ox = n[0] * (e - GAP), oz = n[2] * (e - GAP), k = 0.05;
        const pa = [a[0] + ox + (n[0] ? 0 : k), a[1] + oz + (n[2] ? 0 : k)], pb = [b[0] + ox - (n[0] ? 0 : k), b[1] + oz - (n[2] ? 0 : k)];
        s.face([[pa[0], y, pa[1]], [pb[0], y, pb[1]], [pb[0], y + 0.05, pb[1]], [pa[0], y + 0.05, pa[1]]], n, 0.55);
      }
    }
  },
  slope(s, g, el) {
    const P = g.profile.map(([z, y]) => [Math.min(g.d - GAP, Math.max(GAP, z)), Math.min(y, g.plates * PLATE - 0.004)]);
    s.prism(P, GAP, g.w - GAP, { skip: n => n[1] < -0.95 });
    const low = g.profile.filter(p => p[1] === 0).map(p => p[0]), z0 = Math.min(...low) + GAP, z1 = Math.max(...low) - (Math.max(...low) === g.d ? GAP : 0.03);
    cavity(s, GAP, z0, g.w - GAP, z1, 0, 0.16 + ROOF, tubesFor(g.w, Math.round(z1 - z0), 0, z0));
    studs(s, el.studs);
  },
  axlebase(s, g, el) {
    hollowBlock(s, 2, g.d, 1, { x: 1, y: g.plateY });
    studs(s, el.studs);
    const y1 = g.plateY * PLATE + 0.02, c = g.d / 2;
    s.box(1.12, g.r - 0.24, c - 0.19, 2.88, y1, c + 0.19, { c: g.motor ? DARK : 0.8, r: 0.04 });
    if (g.motor) s.box(1.3, g.r - 0.36, c - 0.15, 2.7, g.r - 0.2, c + 0.15, { c: [1.5, 1.05, 0.08], r: 0.04 });
  },
  wheels: wheelShape,
  turnbase(s, g) {
    hollowBlock(s, g.n, g.n, 1);
    s.lathe([[g.n / 2 - 0.12, 0], [g.n / 2 - 0.12, 0.05], [0, 0.05]], detail.round, { at: [g.n / 2, PLATE - 0.004, g.n / 2], c: DARK });
  },
  motorbase(s, g) {
    hollowBlock(s, 2, 2, 3);
    for (const k of [0.3, 0.45, 0.6, 0.75]) for (const [z, n] of [[GAP - 0.004, -1], [2 - GAP + 0.004, 1]])
      s.face([[0.35, k, z], [1.65, k, z], [1.65, k + 0.07, z], [0.35, k + 0.07, z]], [0, 0, n], DARK);
    for (const [x, n] of [[GAP - 0.004, -1], [2 - GAP + 0.004, 1]]) {       // a bolt marks the driven part
      const p = [[0.9, 0.98], [1.22, 0.98], [1.05, 0.68], [1.25, 0.68], [0.82, 0.22], [0.95, 0.56], [0.75, 0.56]].map(([z, y]) => [x, y, z]);
      for (const t of [[0, 1, 2], [0, 2, 6], [2, 5, 6], [2, 3, 5], [3, 4, 5]]) s.face(t.map(i => p[i]), [n, 0, 0], [1.8, 1.3, 0.1]);
    }
    s.lathe([[0.9, 0], [0.9, 0.05], [0, 0.05]], detail.round, { at: [1, 3 * PLATE - 0.004, 1], c: DARK });
  },
  deck(s, g) {
    const R = g.n / 2 - 0.03, y0 = g.y * PLATE + 0.06, h = PLATE - 0.064, c = g.n / 2;
    s.lathe([[0, 0], [R - 0.04, 0], [R, 0.04], [R, h - 0.05], [R - 0.05, h], [0, h]], detail.round, { at: [c, y0, c], soft: [1, 3] });
    s.face([[c + R + 0.003, y0 + 0.08, c - 0.09], [c + R + 0.003, y0 + 0.08, c + 0.09], [c + R + 0.003, y0 + h - 0.07, c]], [1, 0, 0], DARK);
    studs(s, g.studs);
  },
  hingebase(s) {
    hollowBlock(s, 2, 2, 1);
    for (const x of [0.2, 1.36]) s.lathe([[0, 0], [0.17, 0], [0.17, 0.44], [0, 0.44]], 16, { at: [x, PLATE, 0.19], axis: 'x', c: 0.85 });
  },
  hingelid(s, g, el) {
    s.box(GAP, PLATE + 0.02, 0.21, 2 - GAP, 2 * PLATE - 0.004, 2 - GAP);
    s.lathe([[0, 0], [0.17, 0], [0.17, 0.66], [0, 0.66]], 16, { at: [0.67, PLATE, 0.19], axis: 'x' });
    s.box(0.7, PLATE + 0.02, 0.1, 1.3, 2 * PLATE - 0.1, 0.3, { r: 0.03 });
    studs(s, el.studs);
  },
  doorhinge(s, g, el) {
    const H = 3 * PLATE - 0.004, a = g.side ? 2.42 : GAP, b = g.side ? 4 - GAP : 1.58, th = H / 3;
    s.box(a, 0, GAP, b, H, 1 - GAP);
    for (const k of g.side ? [1] : [0, 2]) {
      const y0 = k * th + 0.01, y1 = (k + 1) * th - 0.01;
      s.lathe([[0, 0], [0.38, 0], [0.4, 0.02], [0.4, y1 - y0 - 0.02], [0.38, y1 - y0], [0, y1 - y0]], 28, { at: [2, y0, 0.5], c: 0.95 });
      s.box(g.side ? 2 : 1.5, y0, 0.2, g.side ? 2.5 : 2, y1, 0.8, { r: 0.02 });
    }
    s.lathe([[0.1, 0], [0.1, 0.012], [0, 0.012]], 12, { at: [2, H, 0.5], c: STEEL });
    studs(s, el.studs);
  },
  gear: gearShape,
  tbrick(s, g, el) {
    hollowBlock(s, g.len, 1, 3);
    studs(s, el.studs);
    const cy = 1.5 * PLATE;
    for (let i = 0; i < g.len; i++) {
      boreSleeve(s, i + 0.5, cy, 0.5, 'z', 0.5 - GAP, 0.31, 0.24, 0.92);
    }
  },
  liftarm(s, g) {
    const H = 3 * PLATE - 0.004, cy = 1.5 * PLATE, len = g.len;
    const hw = 0.5 - GAP, seg = Math.max(16, Math.round(detail.stud * 1.4));
    // Rounded end caps along Z axis + connecting box body
    if (len > 1) s.box(0.5, GAP, GAP, len - 0.5, H - GAP, 1 - GAP, { r: 0.04 });
    for (const x of [0.5, len - 0.5]) {
      s.lathe([[0, -hw], [H / 2 - 0.03, -hw], [H / 2, -hw + 0.03], [H / 2, hw - 0.03], [H / 2 - 0.03, hw], [0, hw]],
        seg, { at: [x, cy, 0.5], axis: 'z', soft: [1, 3], c: 1 });
    }
    // Slight recessed side channel for authentic Technic beam feel
    if (len > 2) {
      for (const [z, n] of [[GAP - 0.002, -1], [1 - GAP + 0.002, 1]]) {
        s.face([[0.85, cy - 0.28, z], [len - 0.85, cy - 0.28, z], [len - 0.85, cy + 0.28, z], [0.85, cy + 0.28, z]], [0, 0, n], 0.82);
      }
    }
    for (let i = 0; i < len; i++) boreSleeve(s, i + 0.5, cy, 0.5, 'z', hw + 0.002, 0.33, 0.25, 0.95);
  },
  tframe(s, g) {
    const { w, d } = g, H = 3 * PLATE - 0.004, cy = 1.5 * PLATE, hw = 0.5 - GAP;
    const barZ = (z0, z1) => s.box(GAP, GAP, z0 + GAP, w - GAP, H - GAP, z1 - GAP, { r: 0.045 });
    const barX = (x0, x1) => s.box(x0 + GAP, GAP, 1 - GAP * 0.5, x1 - GAP, H - GAP, d - 1 + GAP * 0.5, { r: 0.045 });
    barZ(0, 1); barZ(d - 1, d);
    barX(0, 1); barX(w - 1, w);
    for (let i = 0; i < w; i++) {
      boreSleeve(s, i + 0.5, cy, 0.5, 'z', hw + 0.002, 0.33, 0.25, 0.95);
      boreSleeve(s, i + 0.5, cy, d - 0.5, 'z', hw + 0.002, 0.33, 0.25, 0.95);
    }
    for (let k = 1; k < d - 1; k++) {
      boreSleeve(s, 0.5, cy, k + 0.5, 'x', hw + 0.002, 0.33, 0.25, 0.95);
      boreSleeve(s, w - 0.5, cy, k + 0.5, 'x', hw + 0.002, 0.33, 0.25, 0.95);
    }
  },
  axle(s, g) {
    axleBar(s, 0.05, g.len - 0.05, 1.5 * PLATE, 0.5, 'x', 0.22, 0.085, 0.92);
  },
  tpin(s) {
    const cy = 1.5 * PLATE, seg = Math.max(12, detail.stud);
    s.lathe([
      [0.18, 0.08], [0.24, 0.14], [0.24, 0.22], [0.2, 0.25], [0.2, 0.88],
      [0.29, 0.9], [0.29, 1.1], [0.2, 1.12], [0.2, 1.75], [0.24, 1.78], [0.24, 1.86], [0.18, 1.92], [0, 1.92]
    ], seg, { at: [0.5, cy, 0], axis: 'z', c: 1 });
    // Dark inner bore tips + center friction groove
    s.lathe([[0, 0.075], [0.14, 0.075], [0.14, 0.085], [0, 0.085]], 10, { at: [0.5, cy, 0], axis: 'z', c: DARK });
    s.lathe([[0, 1.925], [0.14, 1.925], [0.14, 1.915], [0, 1.915]], 10, { at: [0.5, cy, 0], axis: 'z', c: DARK });
  },
  bush(s) {
    const cy = 1.5 * PLATE, seg = Math.max(16, detail.stud);
    s.lathe([
      [0, 0.14], [0.32, 0.14], [0.38, 0.2], [0.38, 0.3], [0.32, 0.32],
      [0.32, 0.68], [0.38, 0.7], [0.38, 0.8], [0.32, 0.86], [0, 0.86]
    ], seg, { at: [0, cy, 0.5], axis: 'x', soft: [1, 7], c: 1 });
    crossHole(s, 0.138, cy, 0.5, -1, 0.2, 0.07);
    crossHole(s, 0.862, cy, 0.5, 1, 0.2, 0.07);
  },
  tgear(s, g) {
    spurGearX(s, 0.5, g.cy, g.cz, g.r, g.teeth, 0.36, 1);
  },
  bevel(s, g) {
    bevelGearX(s, 0.5, g.cy, g.cz, g.r, g.teeth, 0.32, 1);
  },
  worm(s, g) {
    const cy = g.cy, seg = Math.max(18, Math.round(detail.round * 0.6));
    // Central core cylinder
    s.lathe([[0, 0.1], [0.3, 0.1], [0.3, 1.9], [0, 1.9]], seg, { at: [0, cy, 0.5], axis: 'x', c: STEEL });
    // Helical thread ridges (6 clean wraps along the 2-stud body)
    const turns = 5, steps = turns * seg, x0 = 0.18, x1 = 1.82, rIn = 0.28, rOut = 0.455, hw = 0.085;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps, t1 = (i + 1) / steps;
      const a0 = t0 * turns * Math.PI * 2, a1 = t1 * turns * Math.PI * 2;
      const xa = x0 + t0 * (x1 - x0), xb = x0 + t1 * (x1 - x0);
      const ca0 = Math.cos(a0), sa0 = Math.sin(a0), ca1 = Math.cos(a1), sa1 = Math.sin(a1);
      const p = (x, r, c, sn) => [x, cy + r * c, 0.5 + r * sn];
      s.face([p(xa - hw, rIn, ca0, sa0), p(xb - hw, rIn, ca1, sa1), p(xb - hw * 0.45, rOut, ca1, sa1), p(xa - hw * 0.45, rOut, ca0, sa0)], [-0.7, 0.7 * ca0, 0.7 * sa0], 0.9);
      s.face([p(xa - hw * 0.45, rOut, ca0, sa0), p(xb - hw * 0.45, rOut, ca1, sa1), p(xb + hw * 0.45, rOut, ca1, sa1), p(xa + hw * 0.45, rOut, ca0, sa0)], [0, ca0, sa0], 1.0);
      s.face([p(xa + hw * 0.45, rOut, ca0, sa0), p(xb + hw * 0.45, rOut, ca1, sa1), p(xb + hw, rIn, ca1, sa1), p(xa + hw, rIn, ca0, sa0)], [0.7, 0.7 * ca0, 0.7 * sa0], 0.68);
    }
    crossHole(s, 0.098, cy, 0.5, -1, 0.2, 0.07);
    crossHole(s, 1.902, cy, 0.5, 1, 0.2, 0.07);
  },
  tmotor_base(s, g, el) {
    hollowBlock(s, 2, 1, 3);
    studs(s, el.studs);
    const cy = 1.5 * PLATE;
    for (const i of [0, 1]) boreSleeve(s, i + 0.5, cy, 0.5, 'z', 0.5 - GAP, 0.29, 0.23, 0.85);
    // Golden collar ring on output end (+X)
    s.lathe([[0, 0], [0.36, 0], [0.36, 0.06], [0, 0.06]], 18, { at: [2 - GAP, cy, 0.5], axis: 'x', c: T_GOLD });
    // Small lightning mark on top between studs or front face
    const bx = 1.0, zf = 1 - GAP + 0.004;
    s.face([[bx - 0.12, 0.2, zf], [bx + 0.14, 0.2, zf], [bx + 0.14, 0.3, zf], [bx - 0.12, 0.3, zf]], [0, 0, 1], T_GOLD);
    s.face([[bx - 0.12, 0.2, GAP - 0.004], [bx + 0.14, 0.2, GAP - 0.004], [bx + 0.14, 0.3, GAP - 0.004], [bx - 0.12, 0.3, GAP - 0.004]], [0, 0, -1], T_GOLD);
  },
  tmotor_shaft(s, g) {
    axleBar(s, 2.0, 2.94, g.cy, 0.5, 'x', 0.21, 0.08, 0.85);
  },
  twheel(s, g) {
    const { r: R, cy, cz } = g, hw = 0.43, tr = R * 0.65, seg = detail.round;
    const o = { at: [0.5, cy, cz], axis: 'x' };
    s.lathe([
      [tr, -hw], [R - 0.12, -hw], [R - 0.02, -hw + 0.1], [R, -hw + 0.2], [R, -0.1],
      [R - 0.06, -0.07], [R - 0.06, 0.07], [R, 0.1], [R, hw - 0.2], [R - 0.02, hw - 0.1], [R - 0.12, hw], [tr, hw]
    ], seg, { ...o, soft: [1, 2, 8, 9], c: RUBBER });
    // Tread blocks
    const n = 22;
    for (let i = 0; i < n; i++) for (const b of [-1, 1]) {
      const a = 2 * Math.PI * (i + (b > 0 ? 0.5 : 0)) / n, p = 0.34 / n * Math.PI, Rt = R + 0.015;
      const q = (t, h, rr) => [0.5 + h, cy + rr * Math.cos(t), cz + rr * Math.sin(t)];
      s.face([q(a - p, b * 0.12, Rt), q(a + p, b * 0.12, Rt), q(a + p, b * 0.32, Rt), q(a - p, b * 0.32, Rt)], [0, Math.cos(a), Math.sin(a)], [0.075, 0.078, 0.085]);
    }
    // Sculpted rim on both sides + 5 bold pips with 1 yellow timing pip so spin is clear
    for (const f of [-1, 1]) {
      const h = v => f * v, flip = f < 0;
      const ring = [[tr, h(hw)], [tr - 0.07, h(hw - 0.03)], [tr - 0.12, h(hw - 0.16)], [0.36, h(hw - 0.12)], [0.36, h(hw - 0.02)], [0, h(hw - 0.02)]];
      s.lathe(flip ? [...ring].reverse() : ring, seg, { ...o, cs: flip ? [1, 1, 0.72, 0.56, 0.9, 1] : [1, 0.9, 0.56, 0.72, 1, 1] });
      crossHole(s, 0.5 + h(hw - 0.018), cy, cz, f, 0.22, 0.08);
      for (let i = 0; i < 5; i++) {
        const a = 2 * Math.PI * i / 5, m = (tr + 0.34) / 2, pr = i === 0 ? 0.21 : 0.15;
        const cx = 0.5 + h(hw - 0.125), pts = [];
        for (let k = 0; k < 10; k++) { const t = 2 * Math.PI * k / 10; pts.push([cx, cy + m * Math.cos(a) + pr * Math.cos(t), cz + m * Math.sin(a) + pr * Math.sin(t)]); }
        s.face(pts, [f, 0, 0], i === 0 ? [1.65, 1.25, 0.12] : DARK);
      }
    }
  },
  diff_cradle(s, g) {
    const { rx, cy, cz } = g, H = 6 * PLATE;
    // Two sturdy stanchions with rounded bearing heads and pinhole bores
    for (const bx of [1, rx]) {
      s.box(bx + GAP, 0, 1 + GAP, bx + 1 - GAP, H - 0.15, 2 - GAP, { r: 0.05, c: T_MGREY });
      s.lathe([[0, 0], [0.58, 0], [0.58, 0.96], [0, 0.96]], 24, { at: [bx + 0.5, cy, cz - 0.48], axis: 'z', c: T_MGREY });
      boreSleeve(s, bx + 0.5, 1.5 * PLATE, cz, 'z', 0.49, 0.31, 0.24, T_MGREY);
      boreSleeve(s, bx + 0.5, cy, cz, 'z', 0.49, 0.31, 0.24, T_MGREY);
      // Coaxial bearing collar facing inward
      s.lathe([[0.32, 0], [0.5, 0], [0.5, 0.96], [0.32, 0.96]], 20, { at: [bx + 0.02, cy, cz], axis: 'x', c: T_BLACK });
    }
    // Lower tie bar beneath carrier so cradle looks unified and crisp
    s.box(1.9, 0.04, 1.22, rx + 0.1, 0.28, 1.78, { r: 0.04, c: T_MGREY });
  },
  diff_open_carrier(s, g) {
    const { carrierLen, x0, cy, cz } = g, x1 = x0 + carrierLen;
    // Black 24T spur ring gear at x0 + 0.5
    spurGearX(s, x0 + 0.5, cy, cz, 1.48, 24, 0.34, T_BLACK);
    // Open light-grey cage bars (top, bottom) + end flanges
    s.lathe([[0.45, 0], [0.85, 0], [0.85, 0.24], [0.45, 0.24]], 24, { at: [x0 + 0.72, cy, cz], axis: 'x', c: T_GREY });
    s.lathe([[0.45, 0], [0.85, 0], [0.85, 0.24], [0.45, 0.24]], 24, { at: [x1 - 0.34, cy, cz], axis: 'x', c: T_GREY });
    // Two visible curved carrier side rails
    for (const [dy, dz] of [[0.78, 0], [-0.78, 0]]) {
      s.box(x0 + 0.75, cy + dy - 0.14, cz + dz - 0.26, x1 - 0.1, cy + dy + 0.14, cz + dz + 0.26, { r: 0.04, c: T_GREY });
    }
    // Steel cross-pin holding TWO visible tan 12T bevel spider gears (just like the photo!)
    const xm = (x0 + 0.8 + x1 - 0.15) / 2;
    s.lathe([[0, -0.78], [0.11, -0.78], [0.11, 0.78], [0, 0.78]], 12, { at: [xm, cy, cz], axis: 'z', c: T_SILVER });
    for (const f of [-1, 1]) {
      smallBevelZ(s, xm, cy, cz + f * 0.48, -f, 0.44, 12, T_TAN);
    }
    // Visible red locking pin accent
    s.lathe([[0, 0], [0.14, 0], [0.14, 0.22], [0, 0.22]], 12, { at: [x0 + 0.72, cy, cz + 0.78], axis: 'z', c: T_RED });
    // Internal grey bevel side gears on left & right
    bevelGearX(s, x0 + 1.05, cy, cz, 0.52, 12, 0.18, T_GREY);
    bevelGearX(s, x1 - 0.48, cy, cz, 0.52, 12, 0.18, T_GREY, -1);
  },
  diff_torsen_carrier(s, g) {
    const { carrierLen, x0, cy, cz } = g, x1 = x0 + carrierLen;
    // Black 24T spur ring gear at x0 + 0.5
    spurGearX(s, x0 + 0.5, cy, cz, 1.48, 24, 0.34, T_BLACK);
    // Black Torsen frame rails (open top AND bottom so worm & planet gears stay visible at every angle!)
    for (const yLo of [cy - 0.88, cy + 0.56]) {
      s.box(x0 + 0.72, yLo, cz - 0.76, x1 - 0.08, yLo + 0.32, cz - 0.44, { r: 0.04, c: T_BLACK });
      s.box(x0 + 0.72, yLo, cz + 0.44, x1 - 0.08, yLo + 0.32, cz + 0.76, { r: 0.04, c: T_BLACK });
    }
    // End collar cap
    s.box(x1 - 0.42, cy - 0.86, cz - 0.78, x1 - 0.06, cy + 0.86, cz + 0.78, { r: 0.05, c: T_BLACK });
    // 4 signature BLUE Technic pins near the ring gear end
    for (const [dy, dz] of [[0.62, -0.58], [0.62, 0.58], [-0.42, -0.58], [-0.42, 0.58]]) {
      s.lathe([[0, 0], [0.16, 0], [0.16, 0.46], [0, 0.46]], 12, { at: [x0 + 0.92, cy + dy, cz + dz], axis: 'x', c: T_BLUE });
    }
    // Signature RED collar bush in the center between blue pins
    s.lathe([[0, 0], [0.3, 0], [0.3, 0.48], [0, 0.48]], 16, { at: [x0 + 0.96, cy + 0.08, cz], axis: 'x', c: T_RED });
    // Signature SILVER worm gear running down the middle of the Torsen housing
    const wx0 = x0 + 1.65, wx1 = x1 - 0.55;
    s.lathe([[0, wx0], [0.24, wx0], [0.24, wx1], [0, wx1]], 14, { at: [0, cy, cz], axis: 'x', c: T_SILVER });
    const turns = 6, steps = turns * 14, rIn = 0.22, rOut = 0.37, hw = 0.065;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps, t1 = (i + 1) / steps;
      const a0 = t0 * turns * Math.PI * 2, a1 = t1 * turns * Math.PI * 2;
      const xa = wx0 + 0.08 + t0 * (wx1 - wx0 - 0.16), xb = wx0 + 0.08 + t1 * (wx1 - wx0 - 0.16);
      const ca0 = Math.cos(a0), sa0 = Math.sin(a0), ca1 = Math.cos(a1), sa1 = Math.sin(a1);
      const p = (x, r, c, sn) => [x, cy + r * c, cz + r * sn];
      s.face([p(xa - hw, rOut, ca0, sa0), p(xb - hw, rOut, ca1, sa1), p(xb + hw, rOut, ca1, sa1), p(xa + hw, rOut, ca0, sa0)], [0, ca0, sa0], T_SILVER);
    }
    // 4 visible GREY 8T planetary gears flanking the silver worm screw
    for (const gx of [x0 + 2.35, x0 + 3.55]) {
      for (const gz of [cz - 0.56, cz + 0.56]) {
        spurGearY(s, gx, cy + 0.1, gz, 0.36, 8, 0.22, T_MGREY);
      }
    }
  },
  diff_output(s, g) {
    const x0 = g.side < 0 ? 0.06 : g.x + 0.04;
    const x1 = g.side < 0 ? g.x + 1.05 : g.x + 0.94;
    // Torsen right stub gets a brass-gold finish like the reference photo; others metallic silver
    const col = g.kind === 'torsen' && g.side > 0 ? T_TAN : T_SILVER;
    axleBar(s, x0, x1, g.cy, g.cz, 'x', 0.21, 0.08, col);
  },
};

// ------------------------------------------------------------ technic helpers
function boreSleeve(s, cx, cy, cz, axis, hh, rOuter, rInner, col) {
  const seg = Math.max(12, detail.stud);
  for (const f of [-1, 1]) {
    const h0 = f * (hh - 0.01), h1 = f * (hh + 0.012);
    const prof = f > 0
      ? [[rInner, h0], [rOuter, h0], [rOuter, h1], [rInner, h1]]
      : [[rInner, h1], [rOuter, h1], [rOuter, h0], [rInner, h0]];
    s.lathe(prof, seg, { at: [cx, cy, cz], axis, c: col });
    // Explicit outward-facing dark hole interior disc
    const hi = f * (hh + 0.011), n = axis === 'x' ? [f, 0, 0] : axis === 'z' ? [0, 0, f] : [0, f, 0];
    const pts = [];
    for (let k = 0; k < seg; k++) {
      const a = 2 * Math.PI * k / seg, ca = Math.cos(a) * rInner, sa = Math.sin(a) * rInner;
      pts.push(axis === 'x' ? [cx + hi, cy + ca, cz + sa] : axis === 'z' ? [cx + ca, cy + sa, cz + hi] : [cx + ca, cy + hi, cz + sa]);
    }
    s.face(pts, n, DARK);
  }
}

function crossHole(s, x, cy, cz, nx, arm, thick) {
  const n = [nx, 0, 0];
  s.face([[x, cy - thick, cz - arm], [x, cy - thick, cz + arm], [x, cy + thick, cz + arm], [x, cy + thick, cz - arm]], n, DARK);
  s.face([[x, cy - arm, cz - thick], [x, cy - arm, cz + thick], [x, cy + arm, cz + thick], [x, cy + arm, cz - thick]], n, DARK);
}

function axleBar(s, a0, a1, c1, c2, axis, arm, thick, col) {
  if (axis === 'x') {
    s.box(a0, c1 - thick, c2 - arm, a1, c1 + thick, c2 + arm, { r: 0.018, c: col });
    s.box(a0, c1 - arm, c2 - thick, a1, c1 + arm, c2 + thick, { r: 0.018, c: col });
  } else {
    s.box(c1 - thick, c2 - arm, a0, c1 + thick, c2 + arm, a1, { r: 0.018, c: col });
    s.box(c1 - arm, c2 - thick, a0, c1 + arm, c2 + thick, a1, { r: 0.018, c: col });
  }
}

function spurGearX(s, cx, cy, cz, r, teeth, hw, col) {
  const tip = r + 0.045, root = Math.max(0.28, r - 0.11), out = [];
  for (let i = 0; i < teeth; i++) {
    const a = 2 * Math.PI * i / teeth, p = 2 * Math.PI / teeth;
    for (const [q, R] of [[-0.29, root], [-0.12, tip], [0.12, tip], [0.29, root]]) {
      out.push([R * Math.cos(a + q * p), R * Math.sin(a + q * p)]);
    }
  }
  const n = out.length, x0 = cx - hw, x1 = cx + hw;
  const P = (q, x) => [x, cy + q[0], cz + q[1]];
  const shade = typeof col === 'number' ? v => col * v : v => [col[0] * v, col[1] * v, col[2] * v];
  const rim = r >= 1.0 ? root - 0.16 : 0, hub = 0.4;
  const S = (q, R) => { const l = Math.hypot(q[0], q[1]) || 1; return [q[0] / l * R, q[1] / l * R]; };
  for (let i = 0; i < n; i++) {
    const a = out[i], b = out[(i + 1) % n], dy = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dy, dz) || 1;
    s.face([P(a, x0), P(b, x0), P(b, x1), P(a, x1)], [0, dz / l, -dy / l], i % 4 === 3 ? shade(0.65) : col);
    for (const [x, dir, web] of [[x1, 1, x1 - 0.09], [x0, -1, x0 + 0.09]]) {
      if (!rim) { s.face([P(a, x), P(b, x), [x, cy, cz]], [dir, 0, 0], col); continue; }
      const ra = S(a, rim), rb = S(b, rim), ha = S(a, hub), hb = S(b, hub);
      const m = [0, ra[0] / rim, ra[1] / rim];
      s.face([P(a, x), P(b, x), P(rb, x), P(ra, x)], [dir, 0, 0], col);
      s.face([P(ra, x), P(rb, x), P(rb, web), P(ra, web)], [0, -m[1], -m[2]], shade(0.75));
      const sector = Math.floor((i / n) * 12) % 2;
      s.face([P(ra, web), P(rb, web), P(hb, web), P(ha, web)], [dir, 0, 0], sector ? shade(0.45) : shade(0.88));
      s.face([P(ha, web), P(hb, web), P(hb, x), P(ha, x)], m, shade(0.8));
      s.face([P(ha, x), P(hb, x), [x, cy, cz]], [dir, 0, 0], col);
    }
  }
  crossHole(s, x0 - 0.004, cy, cz, -1, 0.21, 0.075);
  crossHole(s, x1 + 0.004, cy, cz, 1, 0.21, 0.075);
}

function spurGearY(s, cx, cy, cz, r, teeth, hh, col) {
  const tip = r + 0.04, root = Math.max(0.18, r - 0.09), out = [];
  for (let i = 0; i < teeth; i++) {
    const a = 2 * Math.PI * i / teeth, p = 2 * Math.PI / teeth;
    for (const [q, R] of [[-0.28, root], [-0.12, tip], [0.12, tip], [0.28, root]]) {
      out.push([R * Math.cos(a + q * p), R * Math.sin(a + q * p)]);
    }
  }
  const n = out.length, y0 = cy - hh, y1 = cy + hh;
  const P = (q, y) => [cx + q[0], y, cz + q[1]];
  const shade = typeof col === 'number' ? v => col * v : v => [col[0] * v, col[1] * v, col[2] * v];
  for (let i = 0; i < n; i++) {
    const a = out[i], b = out[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
    s.face([P(a, y0), P(b, y0), P(b, y1), P(a, y1)], [dz / l, 0, -dx / l], i % 4 === 3 ? shade(0.65) : col);
    s.face([P(a, y1), P(b, y1), [cx, y1, cz]], [0, 1, 0], col);
    s.face([P(b, y0), P(a, y0), [cx, y0, cz]], [0, -1, 0], shade(0.75));
  }
}

function bevelGearX(s, cx, cy, cz, r, teeth, hw, col, dir = 1) {
  const tipBack = r + 0.02, tipFront = r * 0.72, rootBack = r - 0.09, rootFront = r * 0.56;
  const xBack = cx - dir * hw, xFront = cx + dir * hw;
  const shade = typeof col === 'number' ? v => col * v : v => [col[0] * v, col[1] * v, col[2] * v];
  const n = teeth * 4;
  const ptsB = [], ptsF = [];
  for (let i = 0; i < teeth; i++) {
    const a = 2 * Math.PI * i / teeth, p = 2 * Math.PI / teeth;
    for (const [q, f] of [[-0.29, 0], [-0.12, 1], [0.12, 1], [0.29, 0]]) {
      const ang = a + q * p, ca = Math.cos(ang), sa = Math.sin(ang);
      const rb = f ? tipBack : rootBack, rf = f ? tipFront : rootFront;
      ptsB.push([xBack, cy + rb * ca, cz + rb * sa]);
      ptsF.push([xFront, cy + rf * ca, cz + rf * sa]);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, a = ptsB[i], b = ptsB[j], c = ptsF[j], d = ptsF[i];
    const dy = (b[1] + c[1] - a[1] - d[1]) / 2, dz = (b[2] + c[2] - a[2] - d[2]) / 2;
    const l = Math.hypot(dy, dz) || 1;
    s.face([a, b, c, d], [dir * 0.35, dz / l, -dy / l], i % 4 === 3 ? shade(0.65) : col);
    s.face([a, b, [xBack, cy, cz]], [-dir, 0, 0], shade(0.85));
    s.face([d, c, [xFront, cy, cz]], [dir, 0, 0], shade(0.95));
  }
  crossHole(s, xBack - dir * 0.004, cy, cz, -dir, Math.min(0.2, r * 0.38), 0.068);
  crossHole(s, xFront + dir * 0.004, cy, cz, dir, Math.min(0.2, r * 0.38), 0.068);
}

function smallBevelZ(s, cx, cy, cz, dir, r, teeth, col) {
  const shade = typeof col === 'number' ? v => col * v : v => [col[0] * v, col[1] * v, col[2] * v];
  const zB = cz - dir * 0.14, zF = cz + dir * 0.14, n = teeth * 4;
  const ptsB = [], ptsF = [];
  for (let i = 0; i < teeth; i++) {
    const a = 2 * Math.PI * i / teeth, p = 2 * Math.PI / teeth;
    for (const [q, f] of [[-0.28, 0], [-0.12, 1], [0.12, 1], [0.28, 0]]) {
      const ang = a + q * p, ca = Math.cos(ang), sa = Math.sin(ang);
      const rb = f ? r : r * 0.8, rf = f ? r * 0.72 : r * 0.56;
      ptsB.push([cx + rb * ca, cy + rb * sa, zB]);
      ptsF.push([cx + rf * ca, cy + rf * sa, zF]);
    }
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    s.face([ptsB[i], ptsB[j], ptsF[j], ptsF[i]], [Math.cos((i / n) * 2 * Math.PI), Math.sin((i / n) * 2 * Math.PI), dir * 0.3], i % 4 === 3 ? shade(0.65) : col);
    s.face([ptsB[i], ptsB[j], [cx, cy, zB]], [0, 0, -dir], shade(0.85));
    s.face([ptsF[i], ptsF[j], [cx, cy, zF]], [0, 0, dir], shade(0.95));
  }
}

const cache = new Map();
// Geometry of element `sub` of a part, in the part's own unturned frame.
export function shapeOf(type, sub) {
  const key = type + '/' + sub;
  let g = cache.get(key);
  if (!g) {
    const el = PARTS[type].elements[sub], s = new Shape();
    const geo = el.geo.k === 'wheels' ? { ...el.geo, motor: PARTS[type].motor } : el.geo;
    KIND[geo.k](s, geo, el);
    g = s.geometry();
    cache.set(key, g);
  }
  return g;
}

// Low, plain studs for the big baseplate.
export function baseStud(seg) {
  const s = new Shape();
  s.lathe([[STUD_R, 0], [STUD_R, STUD_H - 0.04], [STUD_R - 0.04, STUD_H], [0, STUD_H]], seg, { soft: [1], cs: [0.6, 1, 1, 1] });
  return s.geometry();
}
export function weightShape(r, h) {
  const s = new Shape();
  const y = -h / 2;
  s.lathe([[0, y], [r - 0.06, y], [r, y + 0.06], [r, y + h * 0.7 - 0.08], [r - 0.08, y + h * 0.7], [r * 0.34, y + h * 0.7], [r * 0.26, y + h * 0.78], [r * 0.4, y + h * 0.88], [r * 0.4, y + h * 0.96], [r * 0.34, y + h], [0, y + h]],
    detail.round, { soft: [1, 3, 6, 8] });
  return s.geometry();
}
