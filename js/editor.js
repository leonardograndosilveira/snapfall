// Build mode: the parts on the table, history, and where a new piece would go.
import { PARTS, PLATE, STUD_H, HALF_FIELD, MAX_PARTS, oriented, footprint, turn, partsOverlap, cellKey, connectedTo, compile } from './parts.js';

const TOP = 260;                                           // plates; about 83 cm
const HISTORY = 300;

export class Editor {
  constructor() {
    this.parts = []; this.base = false;
    this.past = []; this.future = [];
    // Which build this is: its name and, once saved, the record it came from.
    // Steps of one build share this object, so naming it names them all.
    this.title = { name: '', id: null };
    this.nextId = 1; this.onChange = null;
    this.picked = new Set();                               // ids of the selected parts; every step in the history keeps its own
  }
  load({ parts, base }, keepHistory = false, name = '', id = null) {
    if (keepHistory) this.remember(`Open ${name || 'build'}`); else { this.past = []; this.future = []; }
    this.parts = parts.map(p => Object.freeze({ ...p, id: this.nextId++ })); this.base = !!base; this.title = { name, id }; this.picked = new Set();
    this.changed('load');
  }
  // Parts are never edited in place, so a snapshot is just the list.
  state(label = '') { return { parts: this.parts, base: this.base, title: this.title, picked: this.picked, label }; }
  remember(label = '') { this.past.push(this.state(label)); if (this.past.length > HISTORY) this.past.shift(); this.future = []; }
  get undoLabel() { return this.past.at(-1)?.label || ''; }
  get redoLabel() { return this.future.at(-1)?.label || ''; }
  changed(why) {
    this.maps = null;
    if (this.picked.size) { const here = new Set(this.parts.map(p => p.id)); if ([...this.picked].some(id => !here.has(id))) this.picked = new Set([...this.picked].filter(id => here.has(id))); }
    if (this.onChange) this.onChange(why);
  }
  undo() { return this.travel(this.past, this.future, 'undo'); }
  redo() { return this.travel(this.future, this.past, 'redo'); }
  travel(from, to, why) {
    const s = from.pop(); if (!s) return false;
    to.push(this.state(s.label)); this.parts = s.parts; this.base = s.base; this.title = s.title; this.picked = s.picked;
    this.changed(why); return true;
  }
  get(id) { return this.parts.find(p => p.id === id); }
  // join: one more of the same run, undone together with the ones before it.
  add(list, join = false) {
    if (join) this.future = [];
    else this.remember(list.length === 1 ? `Place ${PARTS[list[0].t].name}` : `Place ${list.length} parts`);
    const made = list.map(p => Object.freeze({ ...p, id: this.nextId++ }));
    this.parts = [...this.parts, ...made]; this.changed('add'); return made;
  }
  remove(ids) {
    const s = new Set(ids); const n = this.parts.filter(p => s.has(p.id)).length; if (!n) return false;
    this.remember(n === 1 ? 'Delete part' : `Delete ${n} parts`); this.parts = this.parts.filter(p => !s.has(p.id)); this.changed('remove'); return true;
  }
  // Move: the lifted pieces keep their identity; one undo step for the whole trip.
  replace(ids, list) {
    const s = new Set(ids);
    this.remember(s.size === 1 ? 'Move part' : `Move ${s.size} parts`);
    this.parts = [...this.parts.filter(p => !s.has(p.id)), ...list.map(p => Object.freeze({ ...p }))]; this.changed('move');
  }
  // Put a group where other parts are: those make way. ids = the group's own
  // parts when it is moved, null when it is a copy. One undo step.
  swap(away, list, ids = null) {
    this.remember('Swap parts'); const out = new Set([...away, ...(ids || [])]), made = list.map(p => Object.freeze({ ...p, id: ids ? p.id : this.nextId++ }));
    this.parts = [...this.parts.filter(p => !out.has(p.id)), ...made]; this.changed('move'); return made;
  }
  paint(ids, c) {
    const s = new Set(ids); const n = this.parts.filter(p => s.has(p.id) && p.c !== c).length; if (!n) return false;
    this.remember(n === 1 ? 'Paint part' : `Paint ${n} parts`); this.parts = this.parts.map(p => (s.has(p.id) ? Object.freeze({ ...p, c }) : p)); this.changed('paint'); return true;
  }
  tune(id, settings) {
    this.remember('Tune motor'); this.parts = this.parts.map(p => (p.id === id ? Object.freeze({ ...p, p: { ...settings } }) : p)); this.changed('tune');
  }
  setBase(on) { if (on === this.base) return; this.remember(on ? 'Baseplate on' : 'Baseplate off'); this.base = on; this.changed('base'); }
  clear() { if (this.parts.length) this.remember('Clear table'); this.parts = []; this.title = { name: '', id: null }; this.picked = new Set(); this.changed('clear'); }
  connected(id) { return [...connectedTo(this.parts, id)]; }

  bounds(parts = this.parts) {
    if (!parts.length) return { x0: -4, x1: 4, y0: 0, y1: 4, z0: -4, z1: 4 };
    const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: 0, z0: Infinity, z1: -Infinity };
    for (const p of parts) {
      const [w, d] = footprint(p.t, p.r);
      b.x0 = Math.min(b.x0, p.x); b.x1 = Math.max(b.x1, p.x + w); b.z0 = Math.min(b.z0, p.z); b.z1 = Math.max(b.z1, p.z + d);
      b.y0 = Math.min(b.y0, p.y * PLATE); b.y1 = Math.max(b.y1, (p.y + PARTS[p.t].h) * PLATE);
    }
    return b;
  }

  // ----------------------------------------------------------------- picking
  // Nearest brick face or table point under a ray. skip: ids to look through.
  pick(ray, skip = null) {
    const o = [ray.origin.x, ray.origin.y, ray.origin.z], d = [ray.direction.x, ray.direction.y, ray.direction.z];
    let best = null;
    for (const p of this.parts) {
      if (skip && skip.has(p.id)) continue;
      const off = [p.x, p.y * PLATE, p.z], O = oriented(p.t, p.r);
      if (!rayBox(o, d, [off[0] - 0.01, off[1] - 0.01, off[2] - 0.01], [off[0] + O.w + 0.01, off[1] + O.h * PLATE + STUD_H, off[2] + O.d + 0.01], true)) continue;
      const see = (hit, stud) => { if (hit && (!best || hit.t < best.t)) best = { ...hit, id: p.id, part: p, stud }; };
      for (const e of O.elements) {
        if (e.shapes.every(s => s.k.startsWith('cyl'))) for (const s of e.shapes) see(rayCylinder(o, d, [s.c[0] + off[0], s.c[1] + off[1], s.c[2] + off[2]], 'XYZ'.indexOf(s.k[3]), s.r, s.hh));
        else for (const s of e.space) {
          if (s.k === 'discX' || s.k === 'discZ') see(rayCylinder(o, d, [s.c[0] + off[0], s.c[1] + off[1], s.c[2] + off[2]], s.k === 'discX' ? 0 : 2, s.r, s.hx));
          else see(rayBox(o, d, [s.a[0] + off[0], s.a[1] * PLATE + off[1], s.a[2] + off[2]], [s.b[0] + off[0], s.b[1] * PLATE + off[1], s.b[2] + off[2]]));
        }
        // a stud counts as the top it stands on, so its side does not let the pointer slip past
        for (const s of e.studs) see(rayBox(o, d, [s[0] - 0.3 + off[0], s[1] * PLATE + off[1], s[2] - 0.3 + off[2]], [s[0] + 0.3 + off[0], s[1] * PLATE + STUD_H + off[1], s[2] + 0.3 + off[2]]), s[1]);
      }
    }
    if (d[1] < -1e-6) {
      const t = -o[1] / d[1], x = o[0] + d[0] * t, z = o[2] + d[2] * t;
      if (t > 0 && (!best || t < best.t) && Math.max(Math.abs(x), Math.abs(z)) < HALF_FIELD + 14) best = { t, n: [0, 1, 0], id: null, part: null };
    }
    if (best) best.p = [o[0] + d[0] * best.t, o[1] + d[1] * best.t, o[2] + d[2] * best.t];
    if (best && best.stud !== undefined) { best.n = [0, 1, 0]; best.p[1] = (best.part.y + best.stud) * PLATE; }
    return best;
  }
  // Does a ray meet any of these parts?
  meets(list, ray) {
    const o = [ray.origin.x, ray.origin.y, ray.origin.z], d = [ray.direction.x, ray.direction.y, ray.direction.z];
    return list.some(p => oriented(p.t, p.r).elements.some(e => e.space.some(s => rayBox(o, d, [s.a[0] + p.x, (s.a[1] + p.y) * PLATE, s.a[2] + p.z], [s.b[0] + p.x, (s.b[1] + p.y) * PLATE + STUD_H, s.b[2] + p.z], true))));
  }

  // ---------------------------------------------------------------- snapping
  lookup(skip = null) {
    if (this.maps && this.maps.skip === skip) return this.maps;
    const studs = new Set(), sockets = new Set(), holes = new Map(), rods = new Map(), rest = [];
    const addMap = (m, k, v) => { let s = m.get(k); if (!s) { s = new Set(); m.set(k, s); } s.add(v); };
    for (const p of this.parts) {
      if (skip && skip.has(p.id)) continue;
      rest.push(p);
      for (const e of oriented(p.t, p.r).elements) {
        for (const s of e.studs) studs.add(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z));
        for (const s of e.sockets) sockets.add(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z));
        for (const h of e.holes) addMap(holes, cellKey(h.pos[0] + p.x, h.pos[1] + p.y, h.pos[2] + p.z) + '|' + h.axis, h.kind);
        for (const rd of e.rods) addMap(rods, cellKey(rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z) + '|' + rd.axis, rd.kind);
      }
    }
    return (this.maps = { skip, studs, sockets, holes, rods, rest });
  }
  // fits: nothing overlaps and it is on the mat. held: on the table, on studs, or via coaxial Technic rod/hole.
  // full: the build has as many parts as one can hold.
  test(list, skip = null) {
    const { studs, sockets, holes, rods, rest } = this.lookup(skip);
    if (rest.length + list.length > MAX_PARTS) return { fits: false, held: false, full: true };
    let fits = true, held = false, near = rest;
    if (list.length > 3) {                                 // only what is inside the box round the whole set can clash
      const b = extent(list), x = Math.min(...list.map(p => p.x)), y = Math.min(...list.map(p => p.y)), z = Math.min(...list.map(p => p.z));
      near = rest.filter(q => { const [w, d] = footprint(q.t, q.r); return q.x < b.w && q.x + w > x && q.z < b.d && q.z + d > z && q.y < b.h && q.y + PARTS[q.t].h > y; });
    }
    for (const p of list) {
      const [w, d] = footprint(p.t, p.r);
      if (p.y < 0 || p.y + PARTS[p.t].h > TOP || p.x < -HALF_FIELD || p.z < -HALF_FIELD || p.x + w > HALF_FIELD || p.z + d > HALF_FIELD) { fits = false; break; }
      if (p.y === 0) held = true;
      for (const q of near) if (partsOverlap(p, q)) { fits = false; break; }
      if (!fits) break;
      if (!held) for (const e of oriented(p.t, p.r).elements) {
        if (e.sockets.some(s => studs.has(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z))) || e.studs.some(s => sockets.has(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z)))) { held = true; break; }
        if (e.holes.some(h => rods.has(cellKey(h.pos[0] + p.x, h.pos[1] + p.y, h.pos[2] + p.z) + '|' + h.axis))) { held = true; break; }
        if (e.rods.some(rd => {
          const k = cellKey(rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z) + '|' + rd.axis;
          if (holes.has(k)) return true;
          const rk = rods.get(k);
          return rk && ((rd.kind === 'hub' && rk.has('axle')) || (rd.kind === 'axle' && rk.has('hub')));
        })) { held = true; break; }
      }
    }
    return { fits, held };
  }
  // The parts that are in the way of a set, and whether it would stay on the table.
  clashes(list, skip = null) { return new Set(this.lookup(skip).rest.filter(q => list.some(p => partsOverlap(p, q))).map(q => q.id)); }
  onTable(list) { return list.every(p => { const [w, d] = footprint(p.t, p.r); return p.y >= 0 && p.y + PARTS[p.t].h <= TOP && p.x >= -HALF_FIELD && p.z >= -HALF_FIELD && p.x + w <= HALF_FIELD && p.z + d <= HALF_FIELD; }); }
  // How many of these parts hang in the air: nothing joins or carries them down to the table.
  hanging(ids) {
    const c = compile(this.parts, this.base), up = c.elements.map((_, i) => i), top = i => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
    for (const l of [c.bonds, c.rests, c.joints]) for (const { a, b } of l) if (a >= 0) up[top(a)] = top(b);
    const firm = new Set(c.elements.flatMap((e, i) => (this.parts[e.part].y === 0 ? [top(i)] : []))), loose = new Set();
    c.elements.forEach((e, i) => { if (ids.has(this.parts[e.part].id) && !firm.has(top(i))) loose.add(e.part); });
    return loose.size;
  }
  // Analyze how a valid candidate placement connects to existing parts.
  analyzeSnap(list, skip = null) {
    const { studs, sockets, holes, rods, rest } = this.lookup(skip);
    let studCount = 0, onTable = false, locks = 0, bearings = 0, lockKind = '';
    const meshes = [];
    const seenMesh = new Set();
    const fmtRatio = (a, b) => {
      const hi = Math.max(a, b), lo = Math.max(1, Math.min(a, b)), r = hi / lo;
      const s = Math.abs(r - Math.round(r)) < 0.05 ? String(Math.round(r)) : r.toFixed(1);
      return a >= b ? `${s}:1` : `1:${s}`;
    };
    for (const p of list) {
      if (p.y === 0) onTable = true;
      const o = oriented(p.t, p.r), oy = p.y * PLATE;
      for (const e of o.elements) {
        for (const s of e.sockets) if (studs.has(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z))) studCount++;
        for (const s of e.studs) if (sockets.has(cellKey(s[0] + p.x, s[1] + p.y, s[2] + p.z))) studCount++;
        for (const h of e.holes) {
          const k = cellKey(h.pos[0] + p.x, h.pos[1] + p.y, h.pos[2] + p.z) + '|' + h.axis;
          const rk = rods.get(k);
          if (!rk) continue;
          if (h.kind === 'axle' && (rk.has('axle') || rk.has('hub'))) { locks++; lockKind = 'axle'; }
          else if (h.kind === 'pin' && rk.has('pin')) { locks++; if (!lockKind) lockKind = 'pin'; }
          else if (h.kind === 'pin' && (rk.has('axle') || rk.has('hub'))) bearings++;
        }
        for (const rd of e.rods) {
          const k = cellKey(rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z) + '|' + rd.axis;
          const hk = holes.get(k);
          if (hk) {
            if (rd.kind === 'pin' && hk.has('pin')) { locks++; if (!lockKind) lockKind = 'pin'; }
            else if ((rd.kind === 'axle' || rd.kind === 'hub') && hk.has('axle')) { locks++; lockKind = 'axle'; }
            else if ((rd.kind === 'axle' || rd.kind === 'hub') && hk.has('pin')) bearings++;
          }
          const rk = rods.get(k);
          if (rk && ((rd.kind === 'hub' && rk.has('axle')) || (rd.kind === 'axle' && rk.has('hub')))) { locks++; lockKind = 'axle'; }
        }
        if (e.gear) {
          const g = e.gear, gc = [g.c[0] + p.x, g.c[1] + oy, g.c[2] + p.z];
          for (const q of rest) {
            const Q = oriented(q.t, q.r);
            for (const f of Q.elements) {
              if (!f.gear) continue;
              const h = f.gear, hc = [h.c[0] + q.x, h.c[1] + q.y * PLATE, h.c[2] + q.z];
              const dd = Math.abs(g.axis[0] * h.axis[0] + g.axis[1] * h.axis[1] + g.axis[2] * h.axis[2]);
              const d = [hc[0] - gc[0], hc[1] - gc[1], hc[2] - gc[2]];
              if (g.kind === 'spur' && h.kind === 'spur' && dd > 0.99) {
                const ax = Math.abs(d[0] * g.axis[0] + d[1] * g.axis[1] + d[2] * g.axis[2]);
                const perp = Math.hypot(d[0] - ax * g.axis[0], d[1] - ax * g.axis[1], d[2] - ax * g.axis[2]);
                if (ax < 0.35 && Math.abs(perp - (g.r + h.r)) < 0.08) {
                  const key = `s${q.id},${Math.round(gc[0]*2)},${Math.round(gc[1]*2)},${Math.round(gc[2]*2)}`;
                  if (seenMesh.has(key)) continue; seenMesh.add(key);
                  const t = g.r / (g.r + h.r);
                  meshes.push({ kind: 'spur', p: [gc[0] + d[0] * t, gc[1] + d[1] * t, gc[2] + d[2] * t], axis: g.axis, aTeeth: g.teeth, bTeeth: h.teeth, ratio: fmtRatio(h.teeth, g.teeth) });
                }
              } else if (g.kind === 'bevel' && h.kind === 'bevel' && dd < 0.05) {
                const pa = [gc[0] + g.axis[0] * (g.faceOff + h.r), gc[1] + g.axis[1] * (g.faceOff + h.r), gc[2] + g.axis[2] * (g.faceOff + h.r)];
                const pb = [hc[0] + h.axis[0] * (h.faceOff + g.r), hc[1] + h.axis[1] * (h.faceOff + g.r), hc[2] + h.axis[2] * (h.faceOff + g.r)];
                if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) < 0.15) {
                  const key = `b${q.id},${Math.round(gc[0]*2)},${Math.round(gc[1]*2)},${Math.round(gc[2]*2)}`;
                  if (seenMesh.has(key)) continue; seenMesh.add(key);
                  const mp = [(gc[0] + g.axis[0] * g.faceOff - h.axis[0] * g.r + hc[0] + h.axis[0] * h.faceOff - g.axis[0] * h.r) * 0.5,
                    (gc[1] + g.axis[1] * g.faceOff - h.axis[1] * g.r + hc[1] + h.axis[1] * h.faceOff - g.axis[1] * h.r) * 0.5,
                    (gc[2] + g.axis[2] * g.faceOff - h.axis[2] * g.r + hc[2] + h.axis[2] * h.faceOff - g.axis[2] * h.r) * 0.5];
                  meshes.push({ kind: 'bevel', p: mp, axis: g.axis, aTeeth: g.teeth, bTeeth: h.teeth, ratio: fmtRatio(h.teeth, g.teeth) });
                }
              } else if (((g.kind === 'worm' && h.kind === 'spur') || (g.kind === 'spur' && h.kind === 'worm')) && dd < 0.05) {
                const w = g.kind === 'worm' ? g : h, sp = g.kind === 'worm' ? h : g;
                const dw = g.kind === 'worm' ? d : [-d[0], -d[1], -d[2]];
                const alongW = dw[0] * w.axis[0] + dw[1] * w.axis[1] + dw[2] * w.axis[2];
                const alongS = dw[0] * sp.axis[0] + dw[1] * sp.axis[1] + dw[2] * sp.axis[2];
                const ux = dw[0] - alongW * w.axis[0] - alongS * sp.axis[0], uy = dw[1] - alongW * w.axis[1] - alongS * sp.axis[1], uz = dw[2] - alongW * w.axis[2] - alongS * sp.axis[2];
                const sep = Math.hypot(ux, uy, uz);
                if (Math.abs(alongW) <= w.len + 0.15 && Math.abs(alongS) < 0.35 && Math.abs(sep - (w.r + sp.r)) < 0.12) {
                  const key = `w${q.id},${Math.round(gc[0]*2)},${Math.round(gc[1]*2)},${Math.round(gc[2]*2)}`;
                  if (seenMesh.has(key)) continue; seenMesh.add(key);
                  const spC = g.kind === 'worm' ? hc : gc;
                  const inv = 1 / (sep || 1);
                  meshes.push({ kind: 'worm', p: [spC[0] - ux * inv * sp.r, spC[1] - uy * inv * sp.r, spC[2] - uz * inv * sp.r], axis: sp.axis, aTeeth: w.teeth, bTeeth: sp.teeth, ratio: `${sp.teeth}:1` });
                }
              }
            }
          }
        }
      }
    }
    return { studs: studCount, onTable, locks, lockKind, bearings, meshes };
  }
  // Where a held set of parts lands for a pick. `list` has its lowest corner at
  // 0,0,0; grip = the point of the footprint that follows the pointer.
  place(list, hit, skip = null, grip = null, allowAutoRot = true) {
    if (!hit) return null;
    const origR = list[0].r;
    const s = this.spotFor(list, hit, skip, grip), b = extent(list), gear = list.length === 1 && PARTS[list[0].t].gear;
    const tech = list.length === 1 && oriented(list[0].t, list[0].r).elements.some(e => e.holes.length || e.rods.length);
    if (!gear && !tech && s.fits && s.held) return { ...s, snap: this.analyzeSnap(s.list, skip) };
    const { holes, rods } = this.lookup(skip);
    const hasPortSnap = p => oriented(p.t, p.r).elements.some(e =>
      e.holes.some(h => rods.has(cellKey(h.pos[0] + p.x, h.pos[1] + p.y, h.pos[2] + p.z) + '|' + h.axis)) ||
      e.rods.some(rd => {
        const k = cellKey(rd.pos[0] + p.x, rd.pos[1] + p.y, rd.pos[2] + p.z) + '|' + rd.axis;
        return holes.has(k) || (rods.get(k) && ((rd.kind === 'hub' && rods.get(k).has('axle')) || (rd.kind === 'axle' && rods.get(k).has('hub'))));
      })
    );
    const searchForRot = (candList, rotGrip) => {
      const sb = this.spotFor(candList, hit, skip, rotGrip), cb = extent(candList);
      const gx = rotGrip ? rotGrip[0] : cb.w / 2, gz = rotGrip ? rotGrip[1] : cb.d / 2;
      const x0 = Math.min(...sb.list.map(p => p.x)), z0 = Math.min(...sb.list.map(p => p.z));
      const far = (x, z, dy = 0) => Math.hypot(x + gx - hit.p[0], z + gz - hit.p[2]) + Math.abs(dy) * 0.15;
      const scOf = p => (tech && hasPortSnap(p) ? 2 : 0) + (gear && this.meshes(p, skip) ? 1 : 0);
      let best = sb.fits && sb.held ? sb : null;
      let score = best ? scOf(sb.list[0]) : -1;
      let least = best ? far(x0, z0, 0) : Infinity;
      const rx = cb.w >= 4 && !gear ? 2 : 1, rz = cb.d >= 4 && !gear ? 2 : 1;
      const dys = tech ? [0, -1, 1, -2, 2, -3, 3] : [0];
      for (const dy of dys) for (let dx = -rx; dx <= rx; dx++) for (let dz = -rz; dz <= rz; dz++) {
        if ((!dx && !dz && !dy) || (dx && dz && !gear && !tech)) continue;
        const l = sb.list.map(p => ({ ...p, x: p.x + dx, y: p.y + dy, z: p.z + dz })), t = this.test(l, skip);
        if (!t.fits || !t.held) continue;
        const sc = scOf(l[0]), f = far(x0 + dx, z0 + dz, dy);
        if (best && (sc < score || (sc === score && f >= least))) continue;
        best = { list: l, ...t }; score = sc; least = f;
      }
      return { best, score, least, fallback: sb };
    };
    const first = searchForRot(list, grip);
    let chosen = first.best, chosenScore = first.score, chosenLeast = first.least;
    // Magnetic Snap-Orient: if a single Technic part didn't port-snap or mesh at the user's current rotation, try the other 3 quarter turns.
    if (allowAutoRot && list.length === 1 && (tech || gear) && chosenScore < 1) {
      for (let k = 1; k < 4; k++) {
        const nr = (origR + k) & 3;
        const [nw, nd] = footprint(list[0].t, nr);
        if (nw === b.w && nd === b.d && !gear && !tech) continue;
        const alt = searchForRot([{ ...list[0], r: nr }], null);
        if (!alt.best) continue;
        if (alt.score > chosenScore || (alt.score === chosenScore && !chosen)) {
          chosen = alt.best; chosenScore = alt.score; chosenLeast = alt.least;
          if (chosenScore >= 2) break;
        }
      }
    }
    const out = chosen || first.fallback;
    if (out.fits && out.held) out.snap = this.analyzeSnap(out.list, skip);
    return out;
  }
  meshes(p, skip) {
    const o = oriented(p.t, p.r), gears = o.elements.filter(e => e.gear).map(e => e.gear);
    if (!gears.length) return false;
    const oy = p.y * PLATE;
    return this.lookup(skip).rest.some(q => {
      const Q = oriented(q.t, q.r);
      return Q.elements.some(f => {
        if (!f.gear) return false;
        const h = f.gear, hc = [h.c[0] + q.x, h.c[1] + q.y * PLATE, h.c[2] + q.z];
        return gears.some(g => {
          const gc = [g.c[0] + p.x, g.c[1] + oy, g.c[2] + p.z];
          const dd = Math.abs(g.axis[0] * h.axis[0] + g.axis[1] * h.axis[1] + g.axis[2] * h.axis[2]);
          const d = [hc[0] - gc[0], hc[1] - gc[1], hc[2] - gc[2]];
          if (g.kind === 'spur' && h.kind === 'spur' && dd > 0.99) {
            const ax = Math.abs(d[0] * g.axis[0] + d[1] * g.axis[1] + d[2] * g.axis[2]);
            const perp = Math.hypot(d[0] - ax * g.axis[0], d[1] - ax * g.axis[1], d[2] - ax * g.axis[2]);
            return ax < 0.35 && Math.abs(perp - (g.r + h.r)) < 0.08;
          }
          if (g.kind === 'bevel' && h.kind === 'bevel' && dd < 0.05) {
            const pa = [gc[0] + g.axis[0] * (g.faceOff + h.r), gc[1] + g.axis[1] * (g.faceOff + h.r), gc[2] + g.axis[2] * (g.faceOff + h.r)];
            const pb = [hc[0] + h.axis[0] * (h.faceOff + g.r), hc[1] + h.axis[1] * (h.faceOff + g.r), hc[2] + h.axis[2] * (h.faceOff + g.r)];
            return Math.hypot(pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]) < 0.15;
          }
          if (((g.kind === 'worm' && h.kind === 'spur') || (g.kind === 'spur' && h.kind === 'worm')) && dd < 0.05) {
            const w = g.kind === 'worm' ? g : h, sp = g.kind === 'worm' ? h : g;
            const dw = g.kind === 'worm' ? d : [-d[0], -d[1], -d[2]];
            const alongW = dw[0] * w.axis[0] + dw[1] * w.axis[1] + dw[2] * w.axis[2];
            const alongS = dw[0] * sp.axis[0] + dw[1] * sp.axis[1] + dw[2] * sp.axis[2];
            const sep = Math.hypot(dw[0] - alongW * w.axis[0] - alongS * sp.axis[0], dw[1] - alongW * w.axis[1] - alongS * sp.axis[1], dw[2] - alongW * w.axis[2] - alongS * sp.axis[2]);
            return Math.abs(alongW) <= w.len + 0.15 && Math.abs(alongS) < 0.35 && Math.abs(sep - (w.r + sp.r)) < 0.12;
          }
          return false;
        });
      });
    });
  }
  spotFor(list, hit, skip, grip) {
    const b = extent(list), at = (x, y, z) => list.map(p => ({ ...p, x: p.x + x, y: p.y + y, z: p.z + z }));
    const gx = grip ? grip[0] : b.w / 2, gz = grip ? grip[1] : b.d / 2, [px, py, pz] = hit.p, n = hit.n;
    const clamp = (v, s) => Math.max(-HALF_FIELD, Math.min(HALF_FIELD - s, v));
    let x = Math.round(px - gx), z = Math.round(pz - gz);
    const done = (y) => { const l = at(x, y, z); return { list: l, ...this.test(l, skip) }; };
    if (n[1] > 0.5) {
      const level = Math.round(py / PLATE);
      if (!hit.part) { x = clamp(x, b.w); z = clamp(z, b.d); return this.settle(done(0), at, x, z, skip, 0); }
      // on top: its sockets go on the studs; if the spot is blocked by a taller
      // neighbour the preview shows it in red
      const first = done(level - b.sock);
      if (first.fits || b.sock === 0) return first;
      const flat = done(level); return flat.fits && flat.held ? flat : first;
    }
    if (n[1] < -0.5) return done(Math.round(py / PLATE) - b.top);
    // against a side: next to it, at the height pointed at, down to where it holds
    if (n[0] > 0.5) x = Math.round(px); else if (n[0] < -0.5) x = Math.round(px) - b.w;
    if (n[2] > 0.5) z = Math.round(pz); else if (n[2] < -0.5) z = Math.round(pz) - b.d;
    const level = Math.max(0, Math.floor(py / PLATE + 1e-3));
    const rel = hit.part ? hit.part.y + Math.floor((level - hit.part.y) / 3) * 3 : level;   // whole bricks line up first
    let first = null;
    for (const y0 of b.h >= 3 ? [Math.max(0, rel), level] : [level]) {
      const r = done(Math.max(0, y0 - b.sock)); first ||= r;
      if (r.fits && r.held) return r;
    }
    return this.settle(first, at, x, z, skip, level);
  }
  // Drop to the first height at or below `from` where the piece fits and holds.
  settle(first, at, x, z, skip, from) {
    if (first.fits && first.held) return first;
    for (let y = from; y >= 0; y--) { const l = at(x, y, z), t = this.test(l, skip); if (t.fits && t.held) return { list: l, ...t }; }
    return first;
  }
}

export function extent(list) {
  let w = 0, d = 0, h = 0, sock = Infinity, top = 0;
  for (const p of list) {
    const [a, b] = footprint(p.t, p.r), P = PARTS[p.t];
    w = Math.max(w, p.x + a); d = Math.max(d, p.z + b); h = Math.max(h, p.y + P.h);
    sock = Math.min(sock, p.y + P.socketPlane); top = Math.max(top, p.y + P.studPlane);
  }
  return { w, d, h, sock, top };
}
// Shift a set of parts so its lowest corner is at 0,0,0.
export function normalise(list) {
  const x = Math.min(...list.map(p => p.x)), y = Math.min(...list.map(p => p.y)), z = Math.min(...list.map(p => p.z));
  return list.map(p => ({ ...p, x: p.x - x, y: p.y - y, z: p.z - z }));
}
// A quarter turn of a normalised set about the vertical.
export function turnSet(list) {
  const { w, d } = extent(list);
  return normalise(list.map(p => {
    const [a, b] = footprint(p.t, p.r), c = turn(p.x + a / 2, p.z + b / 2, w, d, 1);
    return { ...p, r: (p.r + 1) & 3, x: Math.round(c[0] - b / 2), z: Math.round(c[1] - a / 2) };
  }));
}

// The mirror image of a normalised set, left and right swapped along x (or along
// z). Every part is even about its own middle, so its image is the same part
// with another turn; only what spins about the vertical runs the other way.
export function mirrorSet(list, alongX) {
  const { w, d } = extent(list);
  return normalise(list.map(p => {
    const [a, b] = footprint(p.t, p.r), q = { ...p, r: ((alongX ? 4 : 6) - p.r) & 3 };
    if (alongX) q.x = w - p.x - a; else q.z = d - p.z - b;
    if (PARTS[p.t].motor && upright(p.t)) q.p = { rpm: p.p?.rpm ?? PARTS[p.t].rpm, dir: -(p.p?.dir ?? 1) };
    return q;
  }));
}
const upright = t => Math.abs(PARTS[t].joint?.axis[1] ?? 0) > 0.5;

// Any distance counts as a hit from inside only when `within` is set.
function rayBox(o, d, lo, hi, within = false) {
  let t0 = -Infinity, t1 = Infinity, ax = 0, sg = 1;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(d[i]) < 1e-9) { if (o[i] < lo[i] || o[i] > hi[i]) return null; continue; }
    let a = (lo[i] - o[i]) / d[i], b = (hi[i] - o[i]) / d[i], s = -1;
    if (a > b) { [a, b] = [b, a]; s = 1; }
    if (a > t0) { t0 = a; ax = i; sg = s; }
    if (b < t1) t1 = b;
    if (t0 > t1) return null;
  }
  if (t0 < 0) return within && t1 > 0 ? { t: 0, n: [0, 1, 0] } : null;
  const n = [0, 0, 0]; n[ax] = sg;
  return { t: t0, n };
}
// A cylinder with its axis along coordinate `ax`; the normal is the nearest axis direction.
function rayCylinder(o, d, c, ax, r, hh) {
  const u = (ax + 1) % 3, v = (ax + 2) % 3, ou = o[u] - c[u], ov = o[v] - c[v], oa = o[ax] - c[ax];
  const A = d[u] * d[u] + d[v] * d[v], B = ou * d[u] + ov * d[v], D = B * B - A * (ou * ou + ov * ov - r * r);
  let best = null;
  if (A > 1e-12 && D >= 0) {
    const t = (-B - Math.sqrt(D)) / A, a = oa + d[ax] * t;
    if (t > 0 && Math.abs(a) <= hh) { const n = [0, 0, 0], nu = ou + d[u] * t, nv = ov + d[v] * t; if (Math.abs(nu) > Math.abs(nv)) n[u] = Math.sign(nu); else n[v] = Math.sign(nv); best = { t, n }; }
  }
  if (Math.abs(d[ax]) > 1e-9) {
    const s = -Math.sign(d[ax]), t = (s * hh - oa) / d[ax], pu = ou + d[u] * t, pv = ov + d[v] * t;
    if (t > 0 && pu * pu + pv * pv <= r * r && (!best || t < best.t)) { const n = [0, 0, 0]; n[ax] = s; best = { t, n }; }
  }
  return best;
}
