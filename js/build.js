// Build mode: what the pointer does with each tool, the selection, and the preview piece.
import { PARTS, PLATE, MAX_PARTS, connectedTo, joinedTo } from './parts.js';
import { extent, normalise, turnSet, mirrorSet } from './editor.js';
import { Net, union, hidden } from './select.js';
import * as audio from './audio.js';

const FINGER = 34;                                         // a dragged piece rides this far above the fingertip
const STRIP = 66;                                          // height of the Place strip above the panels
const PICKED = '#35d6ff';
const same = (a, b) => a.t === b.t && a.r === b.r;
const move = (list, x, y, z) => list.map(p => ({ ...p, x: p.x + x, y: p.y + y, z: p.z + z }));
const count = n => (n === 1 ? '1 part' : `${n} parts`);
const low = (list, k) => Math.min(...list.map(p => p[k]));

export class Build {
  constructor({ stage, view, ghost, editor, state, ui }) {
    Object.assign(this, { stage, view, ghost, editor, state, ui });
    this.held = null;                                      // { kind: new, move or copy, list, ids, from, grip } in hand
    this.spot = null;                                      // { list, fits, held } where it would go
    this.over = null; this.cursor = null; this.mouse = null; this.pin = null; this.dragging = null; this.lifted = null; this.pops = [];
    this.boxing = false;                                   // the next drag draws a box
    this.box = null;                                       // what the last box took, and what stood behind it
    this.fresh = false;                                    // the selection was just put down: the next tap starts a new one
    this.laid = false;                                     // and it is a copy, which nobody chose
    this.lost = null; this.run = null; this.clip = [];
    this.red = false;                                      // what is in the way is outlined, and Swap out is on offer
    this.hoverClash = false;                               // live red outline of blocking bricks during hover
    this.eyedrop = false;                                  // one-shot pick part & colour mode
    try { this.placedAny = localStorage.getItem('snapfall_tip_seen') === '1'; } catch { this.placedAny = false; }
  }
  get tool() { return this.state.tool; }
  get picked() { return this.editor.picked; }
  get ok() { return !!this.spot && this.spot.fits && this.spot.held; }
  color() { return this.state.color; }

  // ------------------------------------------------------------- in the hand
  takeNew() {
    const s = this.state, P = PARTS[s.part];
    this.held = { kind: 'new', list: [{ t: s.part, x: 0, y: 0, z: 0, r: s.rot, c: s.color, ...(P.motor ? { p: { rpm: s.motor.rpm ?? P.rpm, dir: s.motor.dir } } : {}) }], ids: null, grip: null, stamps: [], last: this.held?.kind === 'new' ? this.held.last : null };
  }
  setTool(t) {
    this.eyedrop = false;
    this.land(); this.state.tool = t; this.boxing = false;
    if (t !== 'select') { this.lost = null; if (this.picked.size) this.pick([]); }
    if (t === 'build') { this.takeNew(); if (this.ui.touch) this.offer(); }
    this.over = null; this.hoverClash = false; this.view.glow(null); this.view.outline(null); this.stage.canvas.style.cursor = ''; this.remark(); this.refresh();
  }
  choose(part) { this.eyedrop = false; this.state.part = part; if (this.state.tool !== 'build') this.setTool('build'); else { this.takeNew(); if (this.ui.touch && !this.spot) this.offer(); this.refresh(); } }
  eyedropNow() {
    if (this.mouse && !this.ui.touch) {
      const hit = this.target(this.mouse);
      if (hit) { this.pickSample(hit.part); return; }
    }
    this.eyedrop = !this.eyedrop;
    if (this.eyedrop) { this.ghost.hide(); this.spot = null; this.stage.canvas.style.cursor = 'crosshair'; }
    else { this.stage.canvas.style.cursor = ''; if (this.state.tool === 'build' && !this.held) this.takeNew(); }
    audio.tick(); this.ui.sync();
  }
  pickSample(p) {
    const s = this.state; this.eyedrop = false; this.stage.canvas.style.cursor = '';
    s.rot = p.r; s.color = p.c; if (p.p) s.motor = { ...p.p };
    this.ui.app.choose(p.t); this.ui.category(PARTS[p.t].cat, true);
    this.ui.paintStrip(); this.ui.sync();
    this.ui.say(`Picked ${PARTS[p.t].name} (${this.ui.colorName(p.c)})`);
    audio.tick();
  }
  // Put a held model back and empty the hand.
  drop() {
    this.calm(); if (this.dragging?.box) this.ui.frame(null);
    if (this.lifted) { this.view.nudge(this.lifted, 0); this.lifted = null; }
    this.held = null; this.spot = null; this.dragging = null; this.pin = null; this.ghost.hide(); this.remark(); this.ui.context();
  }
  // Leaving with something in the hand: a moved group stays where it is shown if it can.
  land() { if (this.held?.kind === 'move' && this.ok) this.commit(); else this.drop(); }
  // Before a command on the selection: a group nudged with the keys goes down where it is shown. False when the hand stays full.
  free() {
    const h = this.held; if (!h || h.kind === 'new') return true;
    if (h.kind === 'move' && this.ok) return this.commit();
    if (h.kind === 'move' && this.spot) this.refuse(this.spot, h); else { audio.deny(); this.ui.say('Put it down first, or press Esc'); }
    return false;
  }
  // The group has moved on or is down: no red outline and no Swap out any more.
  calm() {
    if (this.hoverClash && !this.red) { this.hoverClash = false; this.view.outline(null); this.stage.dirty = true; }
    if (!this.red) return;
    this.red = false; this.hoverClash = false; this.view.outline(null); this.stage.dirty = true; this.ui.hush('swap');
  }
  // Esc and the cross: one step back at a time.
  cancel() {
    if (this.eyedrop) { this.eyedrop = false; this.stage.canvas.style.cursor = ''; audio.tick(); this.ui.sync(); return; }
    if (this.dragging?.box) { this.abort(); this.dragging = null; }
    else if (this.held && this.held.kind !== 'new') {
      const last = this.held.stamps.at(-1); this.drop(); audio.tick();
      if (last) { this.pick(last.made); this.fresh = this.laid = true; }
    } else if (this.tool === 'select') { if (this.boxing) { this.boxing = false; this.ui.context(); } else this.clear(); }
    else if (this.spot) { this.calm(); this.spot = null; this.cursor = null; this.pin = null; this.ghost.hide(); this.stage.dirty = true; this.ui.context(); }
  }
  scope(id) { return this.state.scope === 'all' ? connectedTo(this.editor.parts, id) : new Set([id]); }

  // -------------------------------------------------------------- selection
  pick(ids, box = null) {
    this.editor.picked = new Set(ids); this.box = box; this.fresh = this.laid = false; this.lost = null; this.run = null;
    if (this.picked.size) this.ui.hush('cleared');
    this.remark(); this.ui.context();
  }
  // Draw the outline round what is selected; called again after every change to the build.
  remark() {
    const on = this.tool === 'select' && this.picked.size && !this.lifted && !this.held?.stamps.length && this.ui.app.mode === 'build' ? this.picked : null;
    this.view.mark(on, PICKED, this.stage, on && hidden(on, this.editor.parts, this.view, this.stage)); this.stage.dirty = true;
  }
  group() { return this.editor.parts.filter(p => this.picked.has(p.id)); }
  clear(slip = false) {
    const was = this.picked; if (!was.size) return;
    this.pick([]); audio.tick();
    if (slip && was.size > 1) this.lost = { ids: was, parts: this.editor.parts };
    if (was.size > 2) this.ui.say('Selection cleared', false, ['Bring back', () => { if (this.tool === 'select' && !this.held) this.pick([...was].filter(id => this.editor.get(id))); }], 'cleared');
  }
  joined() { if (this.free() && this.picked.size) { this.pick(joinedTo(this.editor.parts, this.picked)); audio.tick(); } }
  alike() {
    if (!this.free()) return;
    const k = p => p.t + '/' + p.c, want = new Set(this.group().map(k)); if (!want.size) return;
    this.pick(this.editor.parts.filter(p => want.has(k(p))).map(p => p.id)); audio.tick();
  }
  all() {
    if (!this.free()) return;
    if (this.tool !== 'select') this.ui.app.setTool('select');
    this.boxing = false; this.pick(this.editor.parts.map(p => p.id)); audio.tick();
  }
  arm() { if (!this.free()) return; this.boxing = !this.boxing; this.ui.hush('cleared'); this.ui.context(); audio.tick(); }
  // Add or leave out what stood hidden behind the last box.
  behind(on) { const b = this.box; if (b) this.pick(union(b.base, b.seen, on ? b.behind : []), { ...b, on }); audio.tick(); }
  // A click (one part, Shift or Ctrl adds) or a tap (in or out).
  click(at, hit = this.target(at)) {
    const id = hit ? hit.id : null, had = this.picked, add = at.shift || at.ctrl, last = this.clicked;
    this.clicked = { id, t: at.t, x: at.x, y: at.y };
    if (id === null) { if (!at.touch && !add) this.clear(true); return; }
    audio.tick();
    const flip = () => { const s = new Set(had); if (!s.delete(id)) s.add(id); this.pick(s); };
    if (at.touch) { if (this.fresh && !had.has(id)) this.pick([id]); else flip(); return; }
    if (last && last.id === id && at.t - last.t < 380 && Math.hypot(at.x - last.x, at.y - last.y) < 6) { const j = connectedTo(this.editor.parts, id); this.pick(add ? union(had, j) : j); this.clicked = null; } else if (add) flip();
    else { this.pick([id]); if (had.size > 1) this.lost = { ids: had, parts: this.editor.parts }; }
  }

  // --------------------------------------------------- copy, paste, repeat
  copy() {
    const l = this.group(); if (!l.length) { this.ui.say('Select some parts first'); return false; }
    this.clip = l; this.ui.app.store.keepClip(l); return true;
  }
  cut() { if (!this.free()) return; if (this.copy()) { const n = this.picked.size; this.remove(); this.ui.say(`${count(n)} cut. Paste puts ${n === 1 ? 'it' : 'them'} back`); } }
  // Ctrl C only remembers; the button also puts a copy in the hand.
  remember() { if (!this.free()) return; if (this.copy()) { audio.tick(); this.ui.context(); this.ui.say(`${count(this.clip.length)} copied`); } }
  copyNow() { if (!this.free()) return; if (this.copy()) this.paste(); }
  paste() {
    if (!this.free()) return;
    if (!this.clip.length) { this.ui.say('Nothing copied yet'); return; }
    if (this.tool !== 'select') this.ui.app.setTool('select');
    this.take(this.clip); audio.unsnap();
  }
  // Put copies in the hand. `list` = where the originals are or were. A mirrored
  // one stays where it is offered and goes down once.
  take(list, still = false) {
    this.drop(); this.boxing = false; this.view.glow(null); this.view.outline(null);
    this.held = { kind: 'copy', list: normalise(list), ids: null, from: list, grip: null, stamps: [], still, once: still };
    if (this.mouse && !this.ui.touch && !still) this.aim(this.mouse);
    else { const s = this.beside(list, !still); if (s) { this.held.first = s; this.show(s); } else this.offer(); }
    this.ui.context();
  }
  mirror() {
    if (this.held?.kind === 'move' && !this.ui.touch && !this.free()) return;
    const h = this.held, q = this.seen(1, 0)[0] !== 0;
    if (h && h.kind !== 'new') {
      this.calm();
      if (h.once && h.first && h.first === this.spot) {    // still where it was offered: try the other side
        const s = this.beside(h.from, false, !h.left); if (!s) { audio.deny(); return; }
        h.left = !h.left; h.first = s; this.show(s); this.ui.context(); audio.tick(); return;
      }
      h.list = mirrorSet(h.list, q); h.grip = null; h.offer = null; audio.tick(); this.refresh(); return;
    }
    const l = this.group(); if (!l.length) { this.ui.say('Select some parts first'); return; }
    this.take(move(mirrorSet(normalise(l), q), low(l, 'x'), low(l, 'y'), low(l, 'z')), true); audio.unsnap();
  }
  remove() {
    if (this.held?.kind === 'copy') { this.cancel(); return; }
    const ids = this.held?.ids || this.picked; if (!ids.size) { this.ui.say('Nothing selected'); return; }
    this.drop(); this.view.outline(null); this.over = null; if (this.editor.remove(ids)) audio.unsnap();
  }
  // Places for a copy, best first: where it came from if that is free, flush to
  // the right, left, front and back as seen, on top, a little further, the table.
  beside(list, back = true, left = false) {
    const b = extent(normalise(list)), sides = [[left ? -1 : 1, 0], [left ? 1 : -1, 0], [0, 1], [0, -1]].map(v => this.seen(...v)), y0 = low(list, 'y');
    const tries = [...(back ? [[0, 0, 0]] : []), ...sides.map(([x, z]) => [x * b.w, 0, z * b.d]), [0, b.top - b.sock, 0]];
    for (const k of [1, 2]) tries.push(...sides.map(([x, z]) => [x * (b.w + k), 0, z * (b.d + k)]));
    const B = this.editor.bounds(), x0 = low(list, 'x'), z0 = low(list, 'z');
    tries.push(...sides.map(([x, z]) => [x > 0 ? B.x1 + 1 - x0 : x < 0 ? B.x0 - 1 - b.w - x0 : 0, -y0, z > 0 ? B.z1 + 1 - z0 : z < 0 ? B.z0 - 1 - b.d - z0 : 0]));
    for (const [x, y, z] of tries) { const l = move(list, x, y, z), t = this.editor.test(l); if (t.fits && t.held) return { list: l, ...t }; }
    return null;
  }
  // One step further than the last two: the same shift once more. Null when that place is taken or holds nothing.
  further(was, now, touching = false) {
    if (!was || !now || was.length !== now.length) return null;
    const d = ['x', 'y', 'z'].map(k => now[0][k] - was[0][k]); if (!d.some(Boolean)) return null;
    if (!now.every((p, i) => same(p, was[i]) && p.x - was[i].x === d[0] && p.y - was[i].y === d[1] && p.z - was[i].z === d[2])) return null;
    if (touching) { const b = extent(normalise(now)); if (Math.abs(d[0]) > b.w || Math.abs(d[2]) > b.d || Math.abs(d[1]) > b.h) return null; }
    const l = move(now, ...d), t = this.editor.test(l); return t.fits && t.held ? { list: l, ...t } : null;
  }
  // Ctrl D: a copy next to the original at once; again and again repeats the step.
  again() {
    if (!this.free()) return;
    const l = this.group(), r = this.run; if (!l.length) { this.ui.say('Select some parts first'); return; }
    const on = r && r.ids.size === this.picked.size && [...r.ids].every(id => this.picked.has(id)), from = on && l.map(p => r.from.get(p.id));
    const turned = on && l.some((p, i) => !same(p, from[i])), moved = on && l.some((p, i) => ['x', 'y', 'z'].some(k => p[k] !== r.at[i][k])), row = on && !turned;
    // the same step again; if the copy was taken elsewhere and that step leads nowhere, alongside
    const s = (row && this.further(from, l)) || (row && !moved && !r.far ? null : this.beside(l));
    if (!s) { if (this.editor.test(l).full) this.full(); else if (row && !moved && !r.far) { audio.deny(); this.ui.say('No room for the next one'); } else this.take(l); return; }
    this.stamp(l, s.list);
  }
  // Shift and an arrow: a copy that touches the group on that side.
  grow(dx, dy, dz, more = false) {
    if (!this.free()) return;
    const l = this.group(); if (!l.length) return;
    const b = extent(normalise(l)), [x, z] = this.seen(dx, dz), n = move(l, x * b.w, dy * (b.top - b.sock), z * b.d), t = this.editor.test(n);
    if (t.fits && t.held) this.stamp(l, n, more); else if (t.full) this.full(); else if (!more) { audio.deny(); this.ui.say(t.fits ? 'It would have nothing to hold on to' : 'No room on that side'); }
  }
  full() { audio.deny(); this.ui.say(`A build holds up to ${MAX_PARTS} parts`); }
  stamp(from, list, more = false) { const made = this.editor.add(list, more); this.settled(made, from); this.follow(from, made); }
  // A group was put down as `made`; `from` = the positions it was copied from; far = by hand, so not a step to insist on.
  settled(made, from, far = false) {
    const ids = new Set(made.map(p => p.id));
    audio.snap(made.reduce((m, p) => m + PARTS[p.t].mass, 0)); this.pops.push({ ids, t: 0 });
    this.pick(ids); this.fresh = true; this.laid = !!from;
    this.run = from ? { from: new Map(made.map((p, i) => [p.id, from[i]])), at: made, ids, far } : null;
    this.loose(ids);
  }
  loose(ids) {
    if (ids.size < 2) return; const n = this.editor.hanging(ids);
    if (n) this.ui.say(n === 1 ? '1 part hangs in the air and will fall' : `${n} parts hang in the air and will fall`);
  }

  // ------------------------------------------------------------ picking up
  // Take hold of a part by the point pointed at; the whole selection if it is one of them.
  grab(hit, copy, touch) {
    const ids = this.picked.has(hit.id) ? new Set(this.picked) : new Set([hit.id]);
    if (!touch && !this.picked.has(hit.id)) this.pick(ids);
    const list = this.lift(ids, copy), x = low(list, 'x'), z = low(list, 'z');
    this.held.grip = [hit.p[0] - x, hit.p[2] - z]; this.held.rise = hit.p[1] - low(list, 'y') * PLATE; this.hang(list);
  }
  // The selection goes in the hand but stays where it is until moved.
  lift(ids, copy = false, still = false) {
    const list = this.editor.parts.filter(p => ids.has(p.id)); this.boxing = false;
    this.held = { kind: copy ? 'copy' : 'move', list: normalise(list), ids: copy ? null : ids, from: list, grip: null, stamps: [], still };
    if (!copy) { this.lifted = ids; this.view.nudge(ids, null); }
    this.view.glow(null); this.view.outline(null); this.over = null; this.remark();
    this.setSpot({ list, fits: true, held: true }); audio.unsnap(); return list;
  }
  // With touch there is no hover, so show the piece somewhere sensible at once.
  offer() {
    const s = this.stage, p = s.pad || { top: 0, bottom: 0, left: 0, right: 0 }, x = (p.left + s.w - p.right) / 2, y = (p.top + s.h - p.bottom) / 2, touch = this.ui.touch;
    let first = null;
    for (const [dx, dy] of touch ? [[0, 30], [0, -30], [-70, 0], [70, 0], [0, -90]] : [[0, 30]]) {
      this.aim({ x: x + dx, y: y + dy }); first ||= this.spot;
      if (!touch || (this.ok && s.shows(this.editor.bounds(this.spot.list), STRIP))) { first = null; break; }
    }
    if (first) { this.setSpot(first); s.reach(this.editor.bounds(first.list), STRIP); }      // nowhere in sight: go and look
    this.cursor = null;
  }
  // Set the preview down somewhere the pointer did not choose, and bring it into view.
  show(s) {
    const h = this.held, by = h?.kind === 'copy' && !h.stamps.length ? h.from.filter(p => this.editor.get(p.id)) : [];      // the first copy together with its original
    const was = this.spot?.list; this.cursor = null; this.pin = this.mouse; if (h) h.pivot = null;
    this.setSpot(s); if (h?.stamps.length && was) this.follow(was, s.list); else this.reach([...by, ...s.list]);
  }
  // The preview went from one place to another: bring it into view. Zoomed in
  // so far that it never fitted, the view only slides along.
  follow(was, list) {
    const g = this.stage.rig.goal, by = k => low(list, k) - low(was, k);
    if (this.stage.rest(this.editor.bounds(was), this.ui.touch ? STRIP : 0).big <= 1) { this.reach(list); return; }
    g.x += by('x'); g.z += by('z'); g.y = Math.max(0, g.y + by('y') * PLATE); this.stage.dirty = true;
  }
  reach(list) { this.stage.reach(this.editor.bounds(list), this.ui.touch ? STRIP : 0); }
  // A step to the right or towards the viewer, in table directions.
  seen(dx, dz) { return [[dx, dz], [dz, -dx], [-dx, -dz], [-dz, dx]][Math.round(this.stage.rig.goal.yaw / (Math.PI / 2)) & 3]; }

  // ----------------------------------------------------------------- aiming
  // What is picked up hangs from the point it was taken by. The pointer holds
  // that point, and what is under the model's foot decides where it goes.
  hang(list) {
    const h = this.held; if (!h?.rise) return;
    const f = this.foot(list), a = this.stage.project(f), b = this.stage.project([f[0], f[1] + h.rise, f[2]]), off = [a.x - b.x, a.y - b.y];
    if (!h.off || Math.hypot(off[0] - h.off[0], off[1] - h.off[1]) > 3) h.off = off;
  }
  aim(at, carried = !at.touch, square = false) {
    const h = this.held; if (!h) return;
    this.cursor = at; this.pin = null; h.pivot = null;
    if (h.offer && !at.touch) {                            // it waits where it was offered until the pointer has been there
      if (this.onto(h.offer.list, at)) { h.offer.met = true; this.setSpot(h.offer); return; }
      if (h.offer.met) h.offer = null;
    }
    const look = (x, y) => this.editor.pick(this.stage.ray(x, y), h.ids), top = q => q && q.id !== null && q.n[1] > 0.5;
    let hit = look(at.x, at.y);
    if (carried && h.rise) {
      if (this.spot) this.hang(this.spot.list);
      const under = look(at.x + h.off[0], at.y + h.off[1]);
      if (top(under) || !top(hit) || h.rise > 3.3) hit = under;      // pointing straight at the top of a brick means that brick
    }
    // a group tapped onto something of its own size goes squarely on it
    if (square && top(hit) && h.list.length > 1) {
      const b = extent(h.list), o = this.editor.bounds([hit.part]);
      if (o.x1 - o.x0 === b.w && o.z1 - o.z0 === b.d) { hit = { ...hit, p: [(o.x0 + o.x1) / 2, hit.p[1], (o.z0 + o.z1) / 2] }; this.setSpot(this.editor.place(h.list, hit, h.ids)); return; }
    }
    const hid = hit ? (hit.id ?? -1) : null;
    if (hid !== h.lastHitId) { h.lastHitId = hid; h.manualRot = false; }
    this.setSpot(hit ? this.editor.place(h.list, hit, h.ids, h.grip, !h.manualRot) : null);
  }
  setSpot(s) {
    const h = this.held, was = this.spot, on = !!was && was === h?.offer; this.spot = s; this.stage.dirty = true; this.seenIn = this.editor.parts;
    if (h?.kind === 'copy' && !this.ui.touch && !this.cursor && !this.mouse) h.offer = s;      // the pointer is elsewhere, on the panel: a click on it will do
    if (this.ui.touch || !this.cursor) this.calm();        // one that hangs on the mouse may be on its way to the button
    if (s && s.fits && s.held && !s.snap) s.snap = this.editor.analyzeSnap(s.list, h?.ids);
    let clashIds = null;
    if (s && !s.fits && this.editor.onTable(s.list)) {
      clashIds = this.editor.clashes(s.list, h?.ids);
      s.clashes = clashIds.size;
    } else if (s) {
      s.clashes = 0;
    }
    if (!this.red) {
      if (clashIds && clashIds.size) { this.view.outline(clashIds, '#ff3b2a', this.stage); this.hoverClash = true; }
      else if (this.hoverClash) { this.view.outline(null); this.hoverClash = false; }
    }
    const snapKey = s?.snap ? `${s.snap.studs},${s.snap.locks},${s.snap.bearings},${s.snap.onTable},${s.snap.meshes.map(m => m.kind + m.ratio).join()}` : '';
    const yNow = s?.list[0]?.y, rNow = s?.list[0]?.r, cNow = s?.clashes || 0;
    if (!s) this.ghost.hide(); else this.ghost.set(s.list, s.fits && s.held, s.snap);
    if (!was !== !s || (s && was && (s.fits && s.held) !== (was.fits && was.held)) || on !== (!!s && s === h?.offer) || snapKey !== this.lastSnapKey || yNow !== this.lastSpotY || rNow !== this.lastSpotR || cNow !== this.lastSpotC) {
      this.lastSnapKey = snapKey; this.lastSpotY = yNow; this.lastSpotR = rNow; this.lastSpotC = cNow;
      this.ui.context();
    }
  }
  refresh() {
    const h = this.held;
    if (h && this.spot) {
      if (this.cursor && !this.ui.touch && !h.still) this.aim(this.cursor);
      else {                                               // same middle, new shape; four turns end where they began
        const n = h.list, o = this.spot.list, b = extent(n), e = extent(normalise(o)), pin = this.pin;
        const c = h.pivot || [low(o, 'x') + e.w / 2, low(o, 'y'), low(o, 'z') + e.d / 2], x = Math.floor(c[0] - b.w / 2 + 0.25), z = Math.floor(c[2] - b.d / 2 + 0.25);
        let best = null;
        for (const dy of [0, 1, 2, 3, -1, -2, -3]) { const l = move(n, x, c[1] + dy, z), t = this.editor.test(l, h.ids); best ||= { list: l, ...t }; if (t.fits && t.held) { best = { list: l, ...t }; break; } }
        this.setSpot(best); h.pivot = c; this.pin = pin;
      }
    }
    this.ui.context(); this.stage.dirty = true;
  }
  rotate() {
    this.calm(); if (this.held) this.held.offer = null;
    if (this.held?.kind === 'new') {
      const p = this.held.pivot;
      this.state.rot = ((this.spot?.list[0]?.r ?? this.state.rot) + 1) & 3;
      this.takeNew();
      this.held.pivot = p;
      this.held.manualRot = true;
    }
    else if (!this.held && this.tool === 'select') { if (!this.picked.size) return; this.lift(new Set(this.picked), false, true); }
    if (this.held && this.held.kind !== 'new') { this.held.list = turnSet(this.held.list); this.held.grip = null; }
    else if (!this.held) { this.state.rot = (this.state.rot + 1) & 3; return; }
    audio.tick(); if (this.ui.touch) this.buzz(6); this.refresh();
  }
  // Arrow keys and buttons: shift the preview one stud, seen from the camera.
  shift(dx, dy, dz) {
    if (this.tool === 'select' && !this.held) { if (!this.picked.size) return; this.lift(new Set(this.picked), false, true); }
    if (!this.held) return;
    if (!this.spot) { this.offer(); return; }
    const [x, z] = this.seen(dx, dz), l = move(this.spot.list, x, dy, z), h = this.held;
    if (!this.editor.onTable(l) && this.editor.onTable(this.spot.list)) { const t = performance.now(); if (t - (this.stopped || 0) > 500) audio.deny(); this.stopped = t; return; }      // the edge of the mat, or the table
    if (h.pivot) h.pivot = [h.pivot[0] + x, h.pivot[1] + dy, h.pivot[2] + z];
    const was = this.spot.list; this.cursor = null; this.pin = this.mouse; h.offer = null; this.setSpot({ list: l, ...this.editor.test(l, h.ids) });
    if (this.ui.touch || h.still) this.follow(was, l);
  }

  // --------------------------------------------------------------- committing
  // by = '' for a click where the pointer is, 'key' or 'row' when the next piece should wait one step on
  commit(by = '') {
    const s = this.spot, h = this.held;
    if (!s || !h) return false;
    if (this.seenIn !== this.editor.parts) { Object.assign(s, { full: false }, this.editor.test(s.list, h.ids)); this.setSpot({ ...s }); return this.commit(by); }      // the build changed under it
    if (!s.fits || !s.held) { this.refuse(s, h); return false; }
    this.calm(); h.offer = null;
    const list = s.list;
    if (h.kind === 'move') {
      const still = list.every((p, i) => ['x', 'y', 'z', 'r'].every(k => p[k] === h.from[i][k])), group = h.ids.size > 1 || this.picked.has(h.from[0].id);
      if (still) { this.drop(); audio.tick(); this.fresh = group; return true; }
      this.release(); this.editor.replace(h.ids, list); this.put(list); this.after(h, list, group); return true;
    }
    const row = by === 'row' && h.rowing, made = this.editor.add(list, row);
    this.put(made);
    if (row) { const t = h.stamps.at(-1); t.parts = this.editor.parts; t.made = [...t.made, ...made.map(p => p.id)]; } else h.stamps.push({ first: list, parts: this.editor.parts, made: made.map(p => p.id), was: h.last || null });
    h.rowing = by === 'row'; this.remark();
    const was = h.last || (h.kind === 'copy' ? h.from : null); h.last = list;
    if (h.kind === 'copy') this.loose(new Set(made.map(p => p.id)));
    if (h.once) { this.finish(made, h.from); return true; }
    if (this.ui.touch || by) {
      const next = this.further(was, list, h.kind === 'new');
      if (next) this.show(next); else if (h.kind === 'copy') this.finish(made, was); else this.stack(made);
    } else this.setSpot(null);
    if (h.stamps.length > 200) h.stamps.shift();
    this.ui.context(); this.stage.dirty = true;
    return true;
  }
  // The hand is empty again and the parts are on the table.
  release() { this.calm(); this.lifted = null; this.held = null; this.spot = null; this.pin = null; this.ghost.hide(); }
  put(made) {
    audio.snap(made.reduce((m, p) => m + PARTS[p.t].mass, 0));
    this.pops.push({ ids: new Set(made.map(p => p.id)), t: 0 });
    if (this.ui.touch) this.buzz(6);
    if (!this.placedAny) { this.placedAny = true; try { localStorage.setItem('snapfall_tip_seen', '1'); } catch { /* ignore */ } }
  }
  after(h, list, group) {
    if (group) { this.fresh = true; this.laid = false; this.loose(new Set(list.map(p => p.id))); }
    this.remark(); this.ui.context();
  }
  // No sensible next place: the last copy stays selected, ready for whatever comes next.
  finish(made, from) {
    const ids = new Set(made.map(p => p.id)); this.release(); this.pick(ids); this.fresh = this.laid = true;
    if (from && from.length === made.length) this.run = { from: new Map(made.map((p, i) => [p.id, from[i]])), at: made, ids };
  }
  refuse(s, h) {
    if (s.full) { this.full(); return; }
    audio.deny();
    if (s.fits) { this.ui.say('It needs studs or the table to hold on to', true); return; }
    const gone = this.editor.clashes(s.list, h.ids);
    if (!this.editor.onTable(s.list)) this.ui.say('That is off the table', true);
    else if (h.kind === 'new' || !gone.size) this.ui.say('Something is in the way', true);
    else {
      const parts = this.editor.parts; this.ui.say(gone.size === 1 ? '1 part is in the way' : `${gone.size} parts are in the way`, true, ['Swap out', () => { if (this.editor.parts === parts) this.swap(s, h, gone); }], 'swap');
      this.view.outline(gone, '#ff3b2a', this.stage); this.stage.dirty = this.red = true;
    }
  }
  // Take out what is in the way and put the group where it was refused, even if it followed the mouse since.
  swap(s, h, gone) {
    const on = this.red; this.calm(); if (this.held !== h || !on) return;
    if (!this.editor.test(s.list, union(gone, h.ids || [])).held) { audio.deny(); this.ui.say('It would have nothing to hold on to', true); return; }
    this.release(); const made = this.editor.swap(gone, s.list, h.ids); this.settled(made, h.kind === 'copy' ? h.from : null, true);
  }
  // Touch: leave the next piece waiting on top of the one just placed.
  stack(made) {
    const b = this.editor.bounds(made), top = made.reduce((a, p) => (p.y + PARTS[p.t].h > a.y + PARTS[a.t].h ? p : a));
    const hit = { p: [(b.x0 + b.x1) / 2, (top.y + PARTS[top.t].studPlane) * PLATE, (b.z0 + b.z1) / 2], n: [0, 1, 0], part: top, id: top.id };
    this.held.grip = null; this.cursor = null; this.pin = this.mouse; this.held.pivot = null; this.setSpot(this.editor.place(this.held.list, hit));
    if (this.ui.touch && this.spot) this.reach(this.spot.list);
  }
  // Undo while something is in the hand, or right after a selection slipped away. True if that was all.
  takeBack() {
    const h = this.held, l = this.lost;
    if (this.dragging) return true;
    if (h && h.stamps.length && h.stamps.at(-1).parts === this.editor.parts && (h.kind === 'copy' || !this.cursor)) {
      const t = h.stamps.pop(); h.last = t.was; h.rowing = false; this.editor.undo();
      if (this.cursor && !this.ui.touch) this.aim(this.cursor); else { h.list = normalise(t.first); this.show({ list: t.first, ...this.editor.test(t.first) }); }
      return true;
    }
    if (h && h.kind !== 'new') { this.drop(); return true; }
    if (l && l.parts === this.editor.parts && this.tool === 'select') { this.pick(l.ids); return true; }
    return false;
  }
  recolor(c) {
    const h = this.held; if (h?.kind !== 'copy') return;
    for (const k of ['list', 'from', 'last']) if (h[k]) h[k] = h[k].map(p => ({ ...p, c }));
    for (const s of new Set([this.spot, h.offer])) if (s) s.list = s.list.map(p => ({ ...p, c }));
  }
  apply(id) {
    const ids = this.scope(id);
    if (this.tool === 'paint') { if (this.editor.paint(ids, this.state.color)) audio.tick(); }
    else if (this.tool === 'delete') { this.view.glow(null); if (this.editor.remove(ids)) audio.unsnap(); }
    else if (this.tool === 'motors') { const p = this.editor.get(id); this.view.outline(null); this.state.tuned = p && PARTS[p.t].motor ? id : null; audio.tick(); this.mark(); this.ui.context(); }
    this.over = null; if (this.tool !== 'motors') this.view.outline(null);
  }
  mark() { const p = this.state.tuned && this.editor.get(this.state.tuned); if (this.tool === 'motors') this.view.glow(p ? new Set([p.id]) : null, '#ffffff', 0.6); this.stage.dirty = true; }

  // ---------------------------------------------------------------- gestures
  target(at) { const h = this.editor.pick(this.stage.ray(at.x, at.y)); return h && h.id !== null ? h : null; }
  // Is the pointer on (or, for a finger, near) the preview piece?
  onGhost(at, slack) {
    if (!this.spot) return false;
    if (this.spot.list.length > 1) return [0, 0.5, 1].some(k => [0, 1, 2, 3, 4, 5, 6, 7].some(i => this.editor.meets(this.spot.list, this.stage.ray(at.x + slack * k * Math.cos(i * Math.PI / 4), at.y + slack * k * Math.sin(i * Math.PI / 4)))));
    const b = this.editor.bounds(this.spot.list); let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const x of [b.x0, b.x1]) for (const y of [b.y0, b.y1]) for (const z of [b.z0, b.z1]) { const s = this.stage.project([x, y, z]); x0 = Math.min(x0, s.x); x1 = Math.max(x1, s.x); y0 = Math.min(y0, s.y); y1 = Math.max(y1, s.y); }
    return at.x > x0 - slack && at.x < x1 + slack && at.y > y0 - slack && at.y < y1 + slack;
  }
  // Right on it, give or take a few pixels.
  onto(list, at) { return [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]].some(([x, y]) => this.editor.meets(list, this.stage.ray(at.x + x, at.y + y))); }
  // The point of the table (or brick) a set of parts is placed by.
  foot(l) {
    const b = this.editor.bounds(l), g = this.held.grip;
    return g ? [b.x0 + g[0], b.y0, b.z0 + g[1]] : [(b.x0 + b.x1) / 2, b.y0, (b.z0 + b.z1) / 2];
  }
  // A finger that is about to draw may be the first of two.
  patient() { return this.tool === 'select' && this.boxing && !this.held; }
  down(at) {
    if (this.held && this.spot && at.touch && this.onGhost(at, 26)) {
      const c = this.stage.project(this.foot(this.spot.list)); this.dragging = { dx: c.x - at.x, dy: c.y - at.y, from: this.spot }; return true;
    }
    let put = false;                                       // a group nudged with the keys goes down first, then the press counts as usual
    if (this.held?.kind === 'move' && !at.touch && this.tool === 'select' && this.spot) {
      if (this.ok) { this.commit(); put = true; }
      else if (this.onto(this.spot.list, at)) { const c = this.stage.project(this.foot(this.spot.list)); this.dragging = { dx: c.x - at.x, dy: c.y - at.y, red: true }; return true; }
    }
    if (this.held || this.tool !== 'select') return false;
    if (this.boxing || (!at.touch && at.shift)) return this.draw(at, put);
    // a finger only drags what is selected; from any other part it turns the view
    const hit = this.target(at); if (hit && (!at.touch || this.picked.has(hit.id))) { this.dragging = { hit, copy: at.alt && !at.touch, put }; return true; }
    return at.touch ? false : this.draw(at, put);
  }
  draw(at, put = false) { this.dragging = { put, box: at, base: at.shift || at.ctrl || (at.touch && !this.fresh) ? new Set(this.picked) : new Set(), got: null }; return true; }
  drag(at, dist) {
    const d = this.dragging; if (!d || (dist < (at.touch ? 9 : 10) && !d.got && !d.carry)) return;      // a quick click may slip a little
    if (d.box) {
      const a = d.box, r = { x0: Math.min(a.x, at.x), y0: Math.min(a.y, at.y), x1: Math.max(a.x, at.x), y1: Math.max(a.y, at.y) };
      if (!d.got) { this.view.outline(null); this.view.glow(null); this.over = null; }
      d.net ||= new Net(this.editor.parts, this.view, this.stage); d.got = d.net.inside(r);
      const ids = union(d.base, d.got.seen), key = [...ids].join();
      if (key !== d.key) { d.key = key; this.view.mark(ids, PICKED, this.stage, new Set([...d.net.hidden].filter(id => ids.has(id)))); this.stage.dirty = true; this.ui.count(ids.size); }
      this.ui.frame(r); return;
    }
    if (d.hit) { this.grab(d.hit, d.copy, at.touch); this.dragging = { dx: 0, dy: 0, carry: true }; return this.drag(at, dist); }
    if (d.red) { d.carry = true; this.held.still = false; }
    this.aim({ ...at, x: at.x + d.dx, y: at.y + d.dy - (at.touch && this.held.list.length === 1 ? FINGER * Math.min(1, dist / 60) : 0) }, !!d.carry);
  }
  up(at, moved) {
    const d = this.dragging; this.dragging = null;
    if (!d) return;
    const click = (hit = this.target(at)) => { if (!d.put || (hit && !this.picked.has(hit.id))) this.click(at, hit); };
    if (d.box) {
      this.ui.frame(null);
      if (!d.got) { click(); return; }
      const { seen } = d.got, behind = new Set([...d.got.behind].filter(id => !d.base.has(id))), was = this.picked;
      if (!seen.size && at.touch) { this.remark(); this.ui.context(); this.ui.say('Nothing was all the way inside the box'); return; }
      this.boxing = false;
      this.pick(union(d.base, seen), behind.size && seen.size ? { base: d.base, seen, behind, on: false } : null);
      if (!d.base.size && was.size > 1) this.lost = { ids: was, parts: this.editor.parts };
      if (seen.size) audio.tick();
      return;
    }
    if (d.hit) { click(d.hit); return; }
    if (d.carry) { this.letGo(at); return; }
    if (d.red) { this.refuse(this.spot, this.held); return; }
    if (moved) { if (this.spot) this.follow(d.from.list, this.spot.list); else { this.setSpot(d.from); audio.deny(); } return; }      // off the mat: back to where it was
    // a tap on the preview sets a new part down; a group has the Place button, so a small push cannot drop it
    if (!this.onto(this.spot.list, at)) { this.aim(at, false, true); audio.tick(); } else if (this.held.kind === 'new') this.commit();
  }
  // The end of a drag. With a mouse it is down or back; a finger may still
  // want to turn or shift a group, so that stays in the hand.
  letGo(at) {
    const h = this.held; if (!h) return;
    if (at.touch && this.spot && (h.list.length > 1 || !this.ok)) { this.cursor = null; this.follow(h.from, this.spot.list); this.ui.context(); return; }
    if (!this.ok) { const s = this.spot; this.drop(); audio.deny(); this.ui.say(s?.fits ? 'Nothing to hold on to there' : 'No room there', true); return; }
    if (h.kind === 'move') { this.commit(); return; }
    const l = this.spot.list; this.drop(); this.settled(this.editor.add(l), h.from, true);
  }
  abort() {
    const d = this.dragging; this.dragging = null; if (!d) return;
    if (d.box) { this.ui.frame(null); this.remark(); this.ui.context(); }
    else if (d.from) this.setSpot(d.from);
    else if (d.carry) this.drop();                         // a second finger means zoom: what this one had lifted goes back
  }
  tap(at) {
    if (this.eyedrop) {
      const hit = this.target(at);
      if (hit) this.pickSample(hit.part);
      else { this.eyedrop = false; this.stage.canvas.style.cursor = ''; this.ui.sync(); }
      return;
    }
    const h = this.held;
    if (!h) {
      if (this.tool === 'select') { this.click(at); return; }
      const hit = this.target(at); if (hit) this.apply(hit.id);
      else if (this.tool === 'motors') { this.state.tuned = null; this.mark(); this.ui.context(); }
      return;
    }
    if (at.touch) {
      const hit = this.editor.pick(this.stage.ray(at.x, at.y));
      if (!hit) {
        const last = this.emptyTap; this.emptyTap = at;
        if (last && at.t - last.t < 360 && Math.hypot(at.x - last.x, at.y - last.y) < 24) { this.ui.app.frameAll(); this.emptyTap = null; audio.tick(); return; }
      } else this.emptyTap = null;
      const had = this.spot; this.aim(at, false, true); if (!had !== !this.spot) this.ui.context(); audio.tick(); return;
    }
    if (h.kind === 'new' && (at.shift || at.ctrl)) {       // straight from building to selecting
      const hit = this.target(at); if (hit) { this.ui.app.setTool('select'); this.click(at, hit); return; }
    }
    if (h.kind === 'move') {                               // lifted with the keys: any click ends the trip
      if (this.ok) this.commit(); else { this.drop(); audio.deny(); this.ui.say('No room there, so it went back', true); }
      return;
    }
    const last = h.clicked; if (h.kind === 'copy' && last && at.t - last.t < 320 && Math.hypot(at.x - last.x, at.y - last.y) < 6) return;   // the second half of a double click
    const c = this.pin || (this.spot && this.cursor), near = this.pin ? 12 : 2;                                    // what was on show is what gets placed
    if (!h.still && (!c || Math.hypot(at.x - c.x, at.y - c.y) > near)) this.aim(at);
    if (!this.commit()) return;
    if (this.held) { h.clicked = at; this.aim(at); }
  }
  // A long press, or a right click: take the part pointed at. While selecting, a long press on the table starts a box.
  hold(at) {
    if (this.tool === 'select' && at.touch && !this.held && !this.dragging) { this.buzz(); return this.draw(at) && 'tool'; }
    if (this.tool !== 'build' || (at.touch && this.dragging)) return null;
    const hit = this.target(at); if (!hit) return null;
    this.dragging = null; this.buzz();
    this.pickSample(hit.part);
    return 'done';
  }
  buzz(ms = 12) { try { navigator.vibrate?.(ms); } catch { /* not allowed here */ } }
  // turned: the pointer only moved to turn or slide the view, so what was set with the arrows stays.
  hover(at, turned = false) {
    this.mouse = at; if (turned && this.pin) this.pin = at;
    if (this.pin && Math.hypot(at.x - this.pin.x, at.y - this.pin.y) < 12) return;
    if (this.eyedrop) {
      const hit = this.target(at), id = hit ? hit.id : null;
      this.stage.canvas.style.cursor = hit ? 'crosshair' : 'default';
      if (id !== this.over) {
        this.over = id; this.stage.dirty = true;
        this.view.outline(hit ? new Set([id]) : null, '#ffffff', this.stage);
      }
      return;
    }
    if (this.held?.still) return;
    this.pin = null; this.cursor = at;
    if (this.held) { this.aim(at); return; }
    const hit = this.target(at), id = hit ? hit.id : null, sel = this.tool === 'select';
    if (sel) this.stage.canvas.style.cursor = this.boxing || at.shift ? 'crosshair' : hit ? 'grab' : 'crosshair';
    const how = this.tool + this.state.scope + this.state.color;
    if (id === this.over && this.glowTool === how) return;
    this.over = id; this.glowTool = how; this.stage.dirty = true;
    if (this.tool === 'motors') { const on = hit && PARTS[hit.part.t].motor ? new Set([id]) : null; this.view.outline(on, '#ffffff', this.stage); if (!this.state.tuned) this.view.glow(on, '#ffffff', 0.45); return; }
    if (!hit) { this.view.glow(null); this.view.outline(null); return; }
    const c = this.tool === 'delete' ? ['#ff3b2a', 0.55] : this.tool === 'paint' ? [this.ui.hex(this.state.color), 0.8] : ['#ffffff', 0.22];
    const ids = sel ? new Set([id]) : this.scope(id); this.view.glow(ids, c[0], c[1]); this.view.outline(ids, c[0], this.stage);
  }
  leave() {
    this.mouse = null; this.pin = null;
    if (this.held && this.held.kind === 'new' && !this.ui.touch) this.setSpot(null);
    if (!this.held) { this.over = null; this.view.glow(null); this.view.outline(null); this.mark(); }
    this.cursor = null;
  }

  frame(dt) {                                              // pieces settle the last hair onto their studs
    if (!this.pops.length) return false;
    for (const p of this.pops) { p.t += dt / 0.085; const k = Math.min(1, p.t); this.view.nudge(p.ids, 0.42 * (1 - k * k)); }
    this.pops = this.pops.filter(p => p.t < 1);
    if (this.lifted) this.view.nudge(this.lifted, null);   // picked up again before it had landed
    return true;
  }
}
