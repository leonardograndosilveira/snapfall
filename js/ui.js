// Everything that is not the 3D picture: bars, trays, sliders, the menu.
import { PARTS, CATEGORIES, COLORS, buildMass } from './parts.js';
import { MODELS, makeModel } from './models.js';
import { WEIGHTS } from './play.js';
import { toCode, fromCode } from './store.js';
import * as audio from './audio.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'on') for (const [e, f] of Object.entries(v)) n.addEventListener(e, f);
    else if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k in n && k !== 'role' && k !== 'list') n[k] = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.filter(Boolean)); return n;
};
const icon = name => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS(s.namespaceURI, 'use'); u.setAttribute('href', '#i-' + name); s.append(u); s.setAttribute('aria-hidden', 'true'); return s; };
const setIcon = (b, name) => b.querySelector('use').setAttribute('href', '#i-' + name);
const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const BUILD_TOOLS = [['build', 'brick', 'Build', 'B'], ['select', 'select', 'Select', 'V'], ['paint', 'paint', 'Paint', 'P'], ['delete', 'trash', 'Delete', 'X']];
const CTRL = /Mac|iP/.test(navigator.platform || '') ? '⌘' : 'Ctrl ';
// The buttons under the picture while selecting: first what to pick, then what to do with it.
const PICK_TOOLS = [
  ['box', 'box', 'Box', 'Draw a box round parts', 'Drag'],
  ['joined', 'joined', 'Joined', 'Add everything joined to the selected parts', 'Double click'],
  ['same', 'same', 'Same', 'Add every part of the same kind and colour', ''],
  ['all', 'all', 'All', 'Select every part', CTRL + 'A'],
  ['clear', 'close', 'Clear', 'Select nothing', 'Esc'],
  ['copy', 'copy', 'Copy', 'Copy the selected parts', CTRL + 'C'],
  ['paste', 'paste', 'Paste', 'Put down what was copied', CTRL + 'V'],
  ['mirror', 'mirror', 'Mirror', 'Put a mirrored copy next to the selected parts', 'Left to right'],
  ['turn', 'rotate', 'Turn', 'Turn the selected parts', 'R'],
  ['remove', 'trash', 'Delete', 'Delete the selected parts', 'Del'],
];
// With a group in the hand a finger has no arrow keys, so six of these make room for steps of one stud.
const STEPS = { box: ['left', 'Left', 'One stud to the left', -1, 0, 0], joined: ['right', 'Right', 'One stud to the right', 1, 0, 0], same: ['far', 'Back', 'One stud away from you', 0, 0, -1], all: ['near', 'Front', 'One stud towards you', 0, 0, 1], copy: ['up', 'Up', 'One plate up', 0, 1, 0], paste: ['down', 'Down', 'One plate down', 0, -1, 0] };
const PLAY_TOOLS = [['grab', 'hand', 'Pull', 'G'], ['weight', 'weight', 'Weight', 'W'], ['cannon', 'cannon', 'Cannon', 'C'], ['quake', 'quake', 'Quake', 'Q'], ['drop', 'drop', 'Drop', 'D']];
const PART_BADGE = {
  tb1x3: '1×3', tb1x5: '1×5', tl1x3: '1×3', tl1x5: '1×5', tl1x7: '1×7',
  tf3x5: '3×5', tf5x7: '5×7', ax3: '3', ax5: '5', ax7: '7',
  tg8: '8T', tg16: '16T', tg24: '24T', bv12: '12T 90°', bv36: '36T 90°',
  worm: '24:1', diff_open: 'OPEN', diff_torsen: 'TORSEN',
};
const STRIP_GROUPS = new Set(['ax3', 'tg8', 'tm']);

export class UI {
  constructor(app) {
    this.app = app; this.state = app.state;
    this.touch = matchMedia('(pointer: coarse)').matches;
    this.toastAt = 0; this.toast = $('toast');
  }
  hex(i) { return COLORS[i].hex; }

  // ------------------------------------------------------------ fixed panels
  init() {
    const a = this.app;
    $('undo').onclick = () => a.undo(); $('redo').onclick = () => a.redo();
    $('go').onclick = () => (a.mode === 'build' ? a.play() : a.edit());
    $('pause').onclick = () => a.togglePause(); $('reset').onclick = () => a.reset();
    $('sound').onclick = () => a.toggleSound(); $('frame').onclick = () => a.frameAll();
    $('menu').onclick = () => { if (a.mode === 'build' && a.build.held?.kind === 'move' && a.build.ok) a.build.land(); this.sheet('builds'); };      // what is saved is what is shown
    $('colors').append(...COLORS.map((c, i) => el('button', { title: c.name, 'aria-label': c.name, on: { click: () => a.setColor(i) } }, this.swatch(c.hex))));
    $('colorPop').append(...COLORS.map((c, i) => el('button', { 'aria-label': c.name, title: c.name, on: { click: () => { a.setColor(i); this.toggleColorPop(false); } } }, this.swatch(c.hex), el('span', { text: c.name }))));
    $('colorBtn').onclick = e => { e.stopPropagation(); this.toggleColorPop(); };
    addEventListener('pointerdown', e => {
      const pop = $('colorPop');
      if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('#colorBtn')) this.toggleColorPop(false);
    }, true);
    $('tabs').append(...CATEGORIES.map(c => el('button', { role: 'tab', text: c.name, on: { click: () => this.category(c.id) } })));
    $('opts').append(...this.optRows());
    this.picker(); this.tools(); this.sync(); this.holdPlace();
    const d = $('sheet');
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
    d.addEventListener('close', () => { $('app').append(this.toast); $('view').focus({ preventScroll: true }); });
    // after a mouse or finger press the keys belong to the table again
    $('app').addEventListener('click', e => { if (e.detail && e.target.closest('button')) $('view').focus({ preventScroll: true }); });
    addEventListener('pointerdown', e => { const t = e.pointerType !== 'mouse'; if (t !== this.touch && e.target.id === 'view') { this.touch = t; this.context(); } }, true);
  }
  swatch(hex) { const i = el('i'); i.style.background = hex; return i; }
  tools() {
    const a = this.app, box = $('tools'), play = a.mode === 'play'; box.replaceChildren();
    const list = play ? [...PLAY_TOOLS] : [...BUILD_TOOLS];
    if (!play && a.editor.parts.some(p => PARTS[p.t].motor)) list.push(['motors', 'motor', 'Motors', 'M']);
    this.toolList = list.map(t => t[0]).join();
    for (const [id, ic, name, key] of list) box.append(el('button', { 'aria-pressed': String((play ? this.state.play : this.state.tool) === id), title: `${name} (${key})`, 'data-tool': id, on: { click: () => (play ? a.setPlayTool(id) : a.setTool(id)) } }, icon(ic), el('span', { text: name })));
    if (!play) box.append(el('span', { class: 'sep' }), el('button', { class: 'flag', id: 'base', title: 'Baseplate: bottom bricks lock to the table (L)', 'aria-pressed': String(a.editor.base), on: { click: () => a.toggleBase() } }, icon('plate'), el('span', {}, 'Base', el('em', { text: 'plate' }))));
  }
  picker() {
    const b = this.app.build, act = { box: () => b.arm(), joined: () => b.joined(), same: () => b.alike(), all: () => b.all(), clear: () => b.cancel(), copy: () => b.copyNow(), paste: () => b.paste(), mirror: () => b.mirror(), turn: () => b.rotate(), remove: () => b.remove() };
    this.picks = {}; this.steps = {}; this.stepsAt = 0;
    let timer = 0, ran = false; const stop = () => clearTimeout(timer);
    for (const e of ['pointerup', 'pointercancel']) addEventListener(e, stop, true);
    const step = ([ic, name, title, ...by]) => {           // a tap is one step, a finger that stays keeps going
      const go = () => { ran = true; b.shift(...by); timer = setTimeout(go, 120); };
      return el('button', { title, 'aria-label': title, hidden: true, on: { pointerdown: () => { ran = false; stop(); timer = setTimeout(go, 400); }, click: () => { if (!ran && performance.now() - this.stepsAt > 350) { b.shift(...by); audio.tick(); } ran = false; } } }, icon(ic), el('span', { text: name }));
    };
    for (const [id, ic, name, title, key] of PICK_TOOLS) {
      $('picks').append(this.picks[id] = el('button', { title, 'data-pick': id, on: { click: act[id] } }, icon(ic), el('span', { text: name }), el('small', { text: key })));
      if (STEPS[id]) $('picks').append(this.steps[id] = step(STEPS[id]));
    }
    $('behind').onclick = () => b.behind(!b.box?.on);
  }
  // Say what is selected and which buttons apply.
  pickState() {
    const a = this.app, b = a.build, n = b.picked.size, h = b.held, p = this.picks, set = (id, on) => { p[id].disabled = !on; };
    $('picker').classList.toggle('keys', !this.touch); p.box.setAttribute('aria-pressed', String(b.boxing));
    const t = this.touch, x = b.box, k = h ? h.list.length : n, parts = plural(k, 'part'), walk = t && !!h, free = !h || h.kind === 'move';
    if (this.picks.box.hidden !== walk) this.stepsAt = performance.now();                      // the second half of a double tap is not a step
    for (const id in STEPS) { p[id].hidden = walk; this.steps[id].hidden = !walk; this.steps[id].disabled = !b.spot; }
    set('box', free); set('joined', n && free); set('same', n && free); set('all', a.editor.parts.length && free); set('clear', n || h || b.boxing);
    set('copy', n && free); set('paste', b.clip.length && free); set('mirror', n || h); set('turn', n || h); set('remove', n || h);
    const word = h?.stamps.length ? 'Done' : h || b.boxing ? 'Cancel' : 'Clear'; if (p.clear.children[1].textContent !== word) p.clear.children[1].textContent = word;
    $('behind').hidden = !x || !!h; if (x) { $('behind').textContent = x.on ? 'Only visible' : `Add ${x.behind.size} hidden`; $('behind').classList.toggle('on', !x.on); }
    this.note(h ? (h.kind === 'copy' ? `Copy of ${parts}` : `Moving ${parts}`) : n ? `${parts} selected` : b.boxing ? 'Draw a box round the parts' : t ? 'Tap parts to select them' : 'Drag a box, or Shift click parts',
      h ? (b.spot && !b.ok ? (b.spot.fits ? 'Needs studs or the table' : t ? 'Tap Blocked to see why' : 'Not free here') : h.once && h.first === b.spot ? 'Mirror again: other side' : t ? (h.kind === 'copy' && !h.once ? 'Hold Place for a row' : 'Drag it, turn it, place it') : !h.still && h.offer && h.offer === b.spot ? 'Enter, or a click on it, puts it there' : h.still ? 'Enter or a click puts it down' : 'Click puts it down, R turns, Esc stops')
        : n && b.boxing ? 'Draw a box to add more' : n ? (t ? 'Drag to move' : n === 1 ? 'Shift click adds more' : `${CTRL}D puts a copy alongside`) : '');
  }
  note(text, more = '') { const a = $('pickText'), b = $('pickMore'); if (a.textContent !== text) a.textContent = text; if (b.textContent !== more) b.textContent = more; }
  count(n) { this.note(n ? `${plural(n, 'part')} selected` : 'Draw a box round the parts'); $('behind').hidden = true; }
  // The box being drawn, or null.
  frame(r) {
    const f = $('frameBox'); f.hidden = !r; if (!r) return;
    f.style.transform = `translate(${r.x0}px, ${r.y0}px)`; f.style.width = r.x1 - r.x0 + 'px'; f.style.height = r.y1 - r.y0 + 'px';
  }
  // Keep a finger on Place and it lays a whole row, one step after the other.
  holdPlace() {
    const box = $('context'), b = this.app.build; let timer = 0;
    const more = (n, wait) => { timer = setTimeout(() => {
      this.row = n; if (!b.ok || !b.commit('row')) { stop(true); return; }
      const t = box.querySelector('[data-act=place] span'); if (t) t.textContent = `× ${n}`;
      if (b.ok) more(n + 1, n === 1 ? 380 : 210); else stop(true);
    }, wait); };
    const stop = done => { clearTimeout(timer); timer = 0; if (b.held) b.held.rowing = false; if (!this.row) return; this.rowed = !done; this.row = 0; this.context(); if (this.rowed) setTimeout(() => { this.rowed = false; }, 60); };
    box.addEventListener('pointerdown', e => { clearTimeout(timer); if (e.target.closest('[data-act=place]') && b.ok) more(1, 460); });
    for (const e of ['pointerup', 'pointercancel']) addEventListener(e, () => { if (timer || this.row) stop(false); }, true);
  }
  toggleColorPop(force = undefined) {
    const pop = $('colorPop'), btn = $('colorBtn');
    const open = force !== undefined ? !!force : pop.hidden;
    pop.hidden = !open;
    btn.setAttribute('aria-expanded', String(open));
    if (open) audio.tick();
  }
  // Make every control show the present state.
  sync() {
    const a = this.app, s = this.state, app = $('app');
    app.dataset.mode = a.mode; app.dataset.tool = s.tool;
    if (a.mode !== 'build') this.toggleColorPop(false);
    $('undo').disabled = !a.editor.past.length; $('redo').disabled = !a.editor.future.length;
    const want = a.mode === 'play' ? 'grab,weight,cannon,quake,drop' : 'build,select,paint,delete' + (a.editor.parts.some(p => PARTS[p.t].motor) ? ',motors' : '');
    if (this.toolList !== want) this.tools();
    for (const b of $('tools').querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === (a.mode === 'play' ? s.play : s.tool)));
    $('base')?.setAttribute('aria-pressed', String(a.editor.base));
    [...$('colors').children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === s.color)));
    [...$('colorPop').children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === s.color)));
    const cb = $('colorBtn'); cb.querySelector('i').style.background = COLORS[s.color].hex; cb.setAttribute('aria-label', `Colour: ${COLORS[s.color].name}`); cb.title = `Colour: ${COLORS[s.color].name}`;
    $('title').textContent = a.name || 'Snapfall';
    $('go').querySelector('span').textContent = a.mode === 'build' ? 'Play' : 'Build'; setIcon($('go'), a.mode === 'build' ? 'play' : 'back');
    $('go').title = a.mode === 'build' ? 'Play (space)' : 'Back to building (Esc)';
    const p = a.play_.paused; setIcon($('pause'), p ? 'play' : 'pause'); $('pause').setAttribute('aria-label', p ? 'Go on' : 'Pause');
    setIcon($('sound'), s.sound ? 'sound' : 'mute'); $('sound').setAttribute('aria-pressed', String(s.sound));
    this.stressBox.setAttribute('aria-checked', String(s.stress)); this.rampRow.hidden = !s.stress;
    for (const b of this.speedSeg.children) b.setAttribute('aria-pressed', String(+b.value === s.speed));
    this.motorRow.hidden = !(a.mode === 'play' && a.play_.sim?.hasMotors);
    for (const b of this.motorSeg.children) b.setAttribute('aria-pressed', String(+b.value === a.throttle));
    this.gripSet(s.grip);
    this.context();
  }
  seg(list, now, pick, label) { return el('div', { class: 'seg', role: 'group', 'aria-label': label }, ...list.map(([v, t]) => el('button', { value: v, text: t, 'aria-pressed': String(v === now), on: { click: () => pick(v) } }))); }
  slider({ label, min, max, step, value, show, input }) {
    const out = el('output', { text: show(value) });
    const r = el('input', { type: 'range', min, max, step, value, 'aria-label': label, on: { input: () => { const v = +r.value; out.textContent = show(v); input(v); } } });
    r.setAttribute('value', value); r.value = value;
    const row = el('label', { class: 'slide' }, el('span', { text: label }), r, out);
    row.set = v => { r.value = v; out.textContent = show(v); };
    return row;
  }
  optRows() {
    const a = this.app, s = this.state;
    this.stressBox = el('button', { class: 'toggle', role: 'switch', 'aria-checked': String(s.stress), title: 'Stress view (S)', on: { click: () => a.setStress(!s.stress) } }, el('i'), el('span', { text: 'Stress view' }));
    this.rampRow = el('div', { class: 'ramp' }, el('span', { text: 'Relaxed' }), el('i'), el('span', { text: 'Letting go' }));
    // the slider is stretched so that 1 N, the real figure, sits in the middle
    const grip = this.slider({ label: 'Stud grip', min: -1, max: 1, step: 0.02, value: Math.log(s.grip) / Math.log(8), show: v => `${Math.pow(8, v).toFixed(2)} N`, input: v => a.setGrip(+Math.pow(8, v).toFixed(3)) });
    this.gripSet = v => grip.set(Math.log(v) / Math.log(8));
    this.speedSeg = this.seg([[1, '1×'], [0.5, '½×'], [0.2, '⅕×'], [0.05, '¹⁄₂₀×']], s.speed, v => a.setSpeed(v), 'Speed');
    this.motorSeg = this.seg([[-1, 'Back'], [0, 'Off'], [1, 'Run']], 1, v => a.setThrottle(v), 'Motors');
    this.motorRow = el('div', { class: 'row' }, el('span', { text: 'Motors' }), this.motorSeg);
    return [el('div', { class: 'row' }, this.stressBox), el('div', { class: 'row' }, el('span', { class: 'speedName', text: 'Speed' }), this.speedSeg), this.motorRow, grip, this.rampRow];
  }

  // -------------------------------------------------------------- parts tray
  category(id, pick = false) {
    this.state.cat = id;
    [...$('tabs').children].forEach((b, i) => {
      const on = CATEGORIES[i].id === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    const box = $('strip'); box.replaceChildren(); box.scrollLeft = 0;
    for (const P of Object.values(PARTS)) if (P.cat === id) {
      if (id === 'technic' && STRIP_GROUPS.has(P.type)) box.append(el('span', { class: 'strip-sep', 'aria-hidden': 'true' }));
      const c = el('canvas', { width: 148, height: 100 });
      const badge = PART_BADGE[P.type] ? el('em', { class: 'badge' + (P.type.startsWith('diff_') ? ' accent' : ''), text: PART_BADGE[P.type] }) : null;
      const b = el('button', { 'aria-pressed': String(this.state.part === P.type), 'data-part': P.type, title: `${P.name}, ${P.mass.toFixed(1)} g`, on: { click: () => this.app.choose(P.type) } }, badge, c, el('span', { text: P.name }));
      this.dragOut(b, P.type); box.append(b);
    }
    this.paintStrip(); if (pick) this.reveal();
  }
  paintStrip() { for (const b of $('strip').children) if (b.dataset.part) this.app.thumb([{ t: b.dataset.part, x: 0, y: 0, z: 0, r: 0, c: this.state.color }], b.querySelector('canvas'), 148, 100, 0.55, 0.52, 0.2); }
  reveal() { for (const b of $('strip').children) { if (!b.dataset.part) continue; const on = b.dataset.part === this.state.part; b.setAttribute('aria-pressed', String(on)); if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } }
  // Pull a part straight out of the tray and onto the table.
  dragOut(b, type) {
    let from = null, out = false;
    b.addEventListener('pointerdown', e => { from = { x: e.clientX, y: e.clientY, id: e.pointerId }; out = false; });
    b.addEventListener('pointermove', e => {
      if (!from || e.pointerId !== from.id) return;
      const dx = e.clientX - from.x, dy = e.clientY - from.y;
      if (!out && dy < -18 && Math.abs(dy) > Math.abs(dx)) { out = true; try { b.setPointerCapture(e.pointerId); } catch { /* gone */ } this.app.choose(type); }
      if (out) this.app.build.aim({ x: e.clientX, y: e.clientY - (e.pointerType === 'mouse' ? 0 : 40) });
    });
    const stop = e => { if (!from) return; from = null; if (out) { if (e.pointerType === 'mouse') { if (e.type === 'pointerup') this.app.build.commit(); b.addEventListener('click', x => { x.stopImmediatePropagation(); }, { capture: true, once: true }); } setTimeout(() => { out = false; }, 0); } };
    b.addEventListener('pointerup', stop); b.addEventListener('pointercancel', stop);
  }

  // ----------------------------------------- the strip of options for a tool
  snapPill(s) {
    if (!s) return null;
    const ok = s.fits && s.held;
    if (!ok) {
      const msg = s.fits ? 'Needs studs or hole' : (this.touch ? 'Blocked — tap ↺ or ▲' : 'Blocked — press R to rotate');
      return el('div', { class: 'snap-pill bad', text: `✕ ${msg}` });
    }
    const sn = s.snap;
    if (sn?.meshes?.length) {
      const m = sn.meshes[0];
      const lbl = m.kind === 'worm' ? `Worm ${m.ratio}` : m.kind === 'bevel' ? `90° Bevel ${m.ratio}` : `Meshes ${m.ratio}`;
      return el('div', { class: 'snap-pill mesh' }, icon('gear'), el('span', { text: lbl }));
    }
    if (sn?.bearings > 0) return el('div', { class: 'snap-pill ok', text: '◎ Free bearing' });
    if (sn?.locks > 0) return el('div', { class: 'snap-pill ok', text: sn.lockKind === 'axle' ? '⬡ Locks to axle' : '⬡ Pinned' });
    if (sn?.studs > 0) return el('div', { class: 'snap-pill ok', text: `● ${plural(sn.studs, 'stud')}` });
    if (sn?.onTable) return el('div', { class: 'snap-pill ok', text: '● On table' });
    return null;
  }
  context() {
    const a = this.app, s = this.state, box = $('context'), b = a.build, out = [];
    if (!b || !this.picks) return;
    if (a.mode === 'build' && s.tool === 'select') this.pickState();
    if (this.row) return;                                  // the button under the finger has to stay
    const big = (cls, ic, text, fn, label) => el('button', { class: 'big ' + cls, 'aria-label': label || text, title: label || text, on: { click: fn } }, icon(ic), text ? el('span', { text }) : null);
    const hint = (text, extra) => el('div', { class: 'hint' + (extra ? ' extra' : ''), text });
    if (a.mode === 'build') {
      const t = s.tool, held = b.held, ok = b.spot && b.spot.fits && b.spot.held;
      const place = () => {
        const p = big(ok ? 'ok' : 'no', ok ? 'check' : 'close', ok ? 'Place' : b.spot?.fits ? 'Not held' : 'Blocked', () => { if (!this.rowed) b.commit(); }, ok ? 'Place. Hold to lay a row' : null);
        p.dataset.act = 'place'; return [big('square', 'rotate', '', () => b.rotate(), 'Rotate'), p];
      };
      const placeCapsule = () => {
        const down = el('button', { class: 'cap-btn', 'aria-label': 'One plate down', title: 'Down', disabled: (b.spot?.list[0]?.y ?? 0) <= 0, on: { click: () => { b.shift(0, -1, 0); audio.tick(); } } }, icon('down'));
        const up = el('button', { class: 'cap-btn', 'aria-label': 'One plate up', title: 'Up', on: { click: () => { b.shift(0, 1, 0); audio.tick(); } } }, icon('up'));
        const rot = el('button', { class: 'cap-btn', 'aria-label': 'Rotate', title: 'Rotate', on: { click: () => b.rotate() } }, icon('rotate'));
        const go = el('button', { class: 'cap-go ' + (ok ? 'ok' : 'no'), 'data-act': 'place', 'aria-label': ok ? 'Place. Hold to lay a row' : 'Blocked', on: { click: () => { if (!this.rowed) b.commit(); } } }, icon(ok ? 'check' : 'close'), el('span', { text: ok ? 'Place' : b.spot?.fits ? 'Not held' : 'Blocked' }));
        return el('div', { class: 'place-capsule' }, rot, down, up, go);
      };
      if (t === 'build') {
        const pill = b.spot ? this.snapPill(b.spot) : null;
        if (pill) out.push(pill);
        if (PARTS[s.part].motor) out.push(this.motorCard(s.motor.rpm ?? PARTS[s.part].rpm, s.motor.dir, (rpm, dir) => { s.motor = { rpm, dir }; b.takeNew(); b.refresh(); a.keep(); }));
        if (this.touch) { if (b.spot) out.push(placeCapsule()); else if (!b.placedAny) out.push(hint('Tap where the piece should go')); }
        else if (!b.spot && !b.placedAny) out.push(hint('Click to place · R to rotate · drag to orbit'));
      } else if (t === 'motors') {
        const p = s.tuned && a.editor.get(s.tuned);
        if (p) out.push(this.motorCard(p.p?.rpm ?? PARTS[p.t].rpm, p.p?.dir ?? 1, (rpm, dir, done) => { if (done) a.editor.tune(p.id, { rpm, dir }); }));
        else out.push(hint(`${this.touch ? 'Tap' : 'Click'} a motor to set its speed`));
      } else if (t === 'select') {
        if (held && this.touch) { if (b.spot) out.push(...place()); else out.push(hint('Tap where it should go')); out.push(big('square', 'close', '', () => b.cancel(), held.stamps.length ? 'Done' : 'Cancel')); }
      } else {
        out.push(el('div', { class: 'card' }, this.seg([['one', 'One part'], ['all', 'Whole model']], s.scope, v => { s.scope = v; a.keep(); this.context(); }, 'What to pick')));
        out.push(hint(`${this.touch ? 'Tap' : 'Click'} a part to ${t} ${s.scope === 'all' ? 'all that is joined to it' : 'it'}`));
      }
    } else {
      const t = s.play;
      if (t === 'grab') out.push(hint('Drag any part to pull or brake it'));
      if (t === 'weight') {
        out.push(el('div', { class: 'card' }, this.seg(WEIGHTS.map(w => [w, `${w} g`]), s.weight, v => { s.weight = v; a.keep(); this.context(); }, 'Weight')));
        out.push(el('div', { class: 'card' }, this.seg([[0, 'Set down'], [10, 'Drop 10 cm']], s.dropHeight, v => { s.dropHeight = v; a.keep(); this.context(); }, 'How')));
        out.push(hint(`${this.touch ? 'Tap' : 'Click'} where it should go`, true));
      }
      if (t === 'cannon') { out.push(el('div', { class: 'card' }, this.slider({ label: 'Power', min: 1, max: 12, step: 0.5, value: s.power, show: v => `${v.toFixed(1)} m/s`, input: v => { s.power = v; a.keep(); } }))); out.push(hint(`${this.touch ? 'Tap' : 'Click'} a target to fire`)); }
      if (t === 'quake') { out.push(el('div', { class: 'card' }, this.slider({ label: 'Strength', min: 0.05, max: 1, step: 0.05, value: s.quake, show: v => `${Math.round(v * 100)}%`, input: v => { s.quake = v; a.keep(); } }))); out.push(big('act', 'quake', 'Shake', () => a.play_.shake())); }
      if (t === 'drop') {
        this.heightRow = this.slider({ label: 'Height', min: 2, max: 100, step: 1, value: s.height, show: v => `${v} cm`, input: v => { s.height = v; a.keep(); } });
        out.push(el('div', { class: 'card' }, this.heightRow)); out.push(big('act', 'drop', 'Lift and drop', () => a.play_.dropAll())); out.push(hint('Or hold a model, slide up or down, let go'));
      }
    }
    // keep the slider someone is holding; rebuild the rest
    if (box.contains(document.activeElement) && document.activeElement.type === 'range' && this.holding) return;
    const back = box.contains(document.activeElement) ? [...box.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    box.replaceChildren(...out);
    if (back >= 0) box.querySelectorAll('button')[back]?.focus({ preventScroll: true });
    box.onpointerdown = () => { this.holding = true; }; box.onpointerup = box.onpointercancel = () => { this.holding = false; };
    this.app.fit?.();
  }
  heightChanged() { this.heightRow?.set(this.state.height); }
  motorCard(rpm, dir, set) {
    const row = this.slider({ label: 'Speed', min: 10, max: 400, step: 10, value: rpm, show: v => `${v} rpm`, input: v => { rpm = v; set(rpm, dir, false); } });
    row.querySelector('input').addEventListener('change', () => { this.holding = false; set(rpm, dir, true); });
    const flip = el('button', { class: 'icon', 'aria-label': 'Turn the other way', title: 'Turn the other way', on: { click: () => { dir = -dir; set(rpm, dir, true); this.say(dir > 0 ? 'Turns forwards' : 'Turns backwards'); } } }, icon(dir > 0 ? 'redo' : 'undo'));
    return el('div', { class: 'card' }, row, flip);
  }

  // ------------------------------------------------------------- live figures
  hud(st, seams) {
    const n = $('hudPieces'), m = $('hudStrain');
    const pieces = plural(st.pieces, 'chunk') + (st.broken ? (innerWidth < 600 ? `, ${st.broken} broken` : `, ${st.broken} of ${st.bonds} connections broken`) : '');
    if (n.textContent !== pieces) n.textContent = pieces;
    const pct = Math.min(100, Math.round(st.worst * 100));
    if (this.pct !== pct || !m.firstChild) {
      this.pct = pct; const d = el('i', { class: 'dot' }); d.style.background = seams.color(st.worst, (this._c ||= this.app.newColor())).getStyle();
      m.replaceChildren(d, 'Stress ', el('b', { text: pct + '%' }));
    }
  }
  diffHud(rows) {
    const box = $('diffHud');
    if (!rows || !rows.length) { if (!box.hidden) { box.hidden = true; box.replaceChildren(); this.app.fit?.(); } return; }
    const wasHidden = box.hidden;
    box.hidden = false;
    const scale = 130;
    const cards = rows.map(d => {
      const name = d.kind === 'torsen' ? 'Torsen' : 'Open';
      const bar = v => { const b = el('b'); b.style.width = `${Math.min(100, Math.round(v / scale * 100))}%`; return el('i', { class: 'dbar' }, b); };
      return el('div', { class: 'diff-card ' + d.kind },
        el('em', { text: name }),
        el('span', { class: 'dr' }, 'L ', el('strong', { text: String(d.l) }), bar(d.l)),
        el('span', { class: 'dr' }, 'R ', el('strong', { text: String(d.r) }), bar(d.r)),
        el('small', { text: 'rpm' })
      );
    });
    box.replaceChildren(...cards);
    if (wasHidden) this.app.fit?.();
  }
  tag(text, x, y, color) {
    const t = $('tag'); if (text === null) { t.hidden = true; return; }
    t.hidden = false; t.textContent = text; t.style.transform = `translate(${Math.round(Math.max(4, Math.min(innerWidth - 80, x)))}px, ${Math.round(Math.max(4, y))}px)`;
    t.style.boxShadow = color ? `inset 0 -3px 0 ${color}` : '';
  }
  hush(kind = null) { if (!kind || this.said === kind) this.toast.classList.remove('on'); }
  say(text, bad = false, act = null, kind = '') {
    if (kind !== 'swap') this.app.build?.calm();
    const t = this.toast, d = $('sheet'), home = d.open ? d : $('app'); if (t.parentElement !== home) home.append(t);   // an open dialog covers the rest
    this.said = kind; t.replaceChildren(el('span', { text }));
    if (act) t.append(el('button', { text: act[0], on: { click: () => { t.classList.remove('on'); act[1](); } } }));
    t.classList.add('on'); clearTimeout(this.toastAt); this.toastAt = setTimeout(() => { t.classList.remove('on'); if (kind === 'swap') this.app.build.calm(); }, act ? 6000 : 2600); void bad;
  }

  // ------------------------------------------------------------------- menu
  sheet(tab = 'builds') {
    const d = $('sheet'), a = this.app, body = el('div', { class: 'body' });
    const tabs = [['builds', 'My builds'], ['models', 'Examples'], ['help', 'How to play'], ['settings', 'Settings']];
    const bar = el('div', { class: 'sheetTabs', role: 'tablist' }, ...tabs.map(([id, t]) => el('button', { role: 'tab', text: t, 'aria-selected': String(id === tab), on: { click: () => this.sheet(id) } })));
    d.replaceChildren(el('div', { class: 'head' }, el('h2', { id: 'sheetTitle', text: 'Snapfall' }), el('button', { class: 'icon', 'aria-label': 'Close', on: { click: () => d.close() } }, icon('close'))), bar, body);
    this[tab + 'Tab'](body, d);
    if (!d.open) d.showModal();
    d.append(this.toast);
    this.openTab = tab;
  }
  picture(parts) { const c = el('canvas', { width: 320, height: 240 }); if (parts.length) this.app.thumb(parts, c, 320, 240, 0.65, 0.42); return c; }
  buildsTab(body, d) {
    const a = this.app, box = el('div', { class: 'cards' });
    const name = el('input', { type: 'text', maxLength: 60, placeholder: 'Name this build', 'aria-label': 'Name', value: a.name && !MODELS.some(m => m.name === a.name) ? a.name : '', enterKeyHint: 'done' });
    const save = async () => {
      if (!a.editor.parts.length) { this.say('Place a part first'); return; }
      const n = name.value.trim() || a.store.free('Build'), { ok, old } = await a.save(n), again = () => { if (d.open && this.openTab === 'builds') this.sheet('builds'); };
      again();
      if (!ok) this.say('Could not save. This browser is blocking storage');
      else if (old) this.say(`Replaced the saved ${n}`, false, ['Undo', async () => { await a.giveBack(old); again(); this.say(`The earlier ${n} is back`); }]);
      else this.say(`Saved as ${n}`);
    };
    const form = el('form', { class: 'line', on: { submit: e => { e.preventDefault(); save(); } } }, name, el('button', { class: 'btn main', type: 'submit', text: 'Save' }), el('button', { class: 'btn', type: 'button', text: 'New, empty table', on: { click: () => { a.blank(); d.close(); } } }));
    body.append(form);
    const list = a.store.list();
    for (const r of list) {
      box.append(el('div', { class: 'saved' },
        el('button', { class: 'pic', on: { click: () => { a.open(r.build, r.name, false, r.id); d.close(); } } }, this.picture(r.build.parts), el('b', { text: r.name }), el('small', { text: plural(r.build.parts.length, 'part') })),
        el('button', { class: 'icon', 'aria-label': `Delete ${r.name}`, title: 'Delete', on: { click: async () => { await a.store.remove(r.id); this.sheet('builds'); this.say(`Deleted ${r.name}`, false, ['Undo', async () => { await a.store.put(r); if (d.open) this.sheet('builds'); }]); } } }, icon('trash'))));
    }
    body.append(list.length ? box : el('p', { class: 'note', text: 'Nothing saved yet. Your table is also kept as you work, so closing the page loses nothing.' }));
    if (list.length) body.append(el('p', { class: 'note', text: a.store.where === 'account' ? 'Builds are saved with your Claude account, private to you.' : 'Builds are saved in this browser.' }));
    // share as text
    const code = el('input', { type: 'text', placeholder: 'Paste a build code', 'aria-label': 'Build code', autocomplete: 'off', spellcheck: false });
    body.append(el('h3', { text: 'Send a build as text' }), el('div', { class: 'line' },
      el('button', { class: 'btn', text: 'Copy code of this build', on: { click: async () => { const t = await toCode(a.editor); try { await navigator.clipboard.writeText(t); this.say('Copied. Paste it anywhere'); } catch { code.value = t; code.select(); this.say('Select and copy the code below'); } } } }), code,
      el('button', { class: 'btn', text: 'Open', on: { click: async () => { const b = await fromCode(code.value); if (b) { a.open(b, a.store.free('Shared build')); d.close(); } else this.say('That is not a build code'); } } })));
  }
  modelsTab(body, d) {
    const box = el('div', { class: 'cards' }); body.append(box);
    for (const m of MODELS) { const b = makeModel(m.id); box.append(el('button', { class: 'pic', on: { click: () => { this.app.open(b, m.name); d.close(); } } }, this.picture(b.parts), el('b', { text: m.name }), el('small', { text: `${plural(b.parts.length, 'part')}. ${m.hint}` }))); }
  }
  helpTab(body) {
    const rows = this.touch
      ? [['Place', 'Pick a part, tap the table, drag the preview to fine tune, then tap Place. Green fits, red does not. Hold Place to lay a whole row.'],
        ['Pick up a part', 'Hold a finger on any brick to build on with the same part and colour.'],
        ['Look around', 'Drag with one finger. Two fingers zoom, slide and turn.'],
        ['Select a group', 'Choose Select, then tap parts one by one, or tap Box and draw round them. Joined adds the whole model, Same adds every part of that kind and colour.'],
        ['Copy a group', 'Tap Copy. The copy waits next to the original: drag it, nudge it with the arrows, turn it, then tap Place. The next copy is offered one step further. If parts are in the way, tap Blocked, then Swap out. Paste also works in another build.'],
        ['Change a group', 'Drag it to move it. Turn, Mirror and Delete are under the picture, and a tap on a colour paints it.']]
      : [['Place', 'Pick a part and click. Green fits, red does not. Right click a brick to build on with the same part and colour.'],
        ['Look around', 'Right drag to turn, wheel to zoom, middle drag or Shift with right drag to slide. In Build, a left drag turns too.'],
        ['Select a group', `Choose Select. Drag a box round parts, or click them one by one with Shift. A double click takes everything joined, ${CTRL}A takes all.`],
        ['Copy a group', `${CTRL}C, ${CTRL}V, then click where it goes, as often as you like. If parts are in the way, Swap out takes them away. ${CTRL}D puts a copy next to the original at once, and again repeats the step. Alt drag pulls off a copy. Shift with an arrow key adds one on that side.`],
        ['Change a group', 'Drag it to move it, or nudge it with the arrows, Page Up and Page Down. R turns it, Delete removes it, a click on a colour paints it.'],
        ['Keys', `B build, V select, P paint, X delete, M motors. ${CTRL}Z and ${CTRL}Y undo and redo, Enter places, Space plays and pauses. F frames the model. S stress view. T reset.`]];
    const dl = el('dl'); for (const [t, x] of [...rows,
      ['Play', 'Real gravity at real size. Pull, load, shoot, shake or drop your model. Reset puts it back brick for brick.'],
      ['Stress view', 'Each connection goes from green to red as it gets close to letting go.'],
      ['Stud grip', 'One stud holds about 1 N, the weight of 100 g. Lower it for a fragile model, raise it for a tough one.'],
      ['Baseplate', 'On: the bottom bricks lock to the table. Off: models stand free and can tip over.'],
      ['Gears', 'Two gears mesh when they sit at the same height with their rims touching.'],
      ['Technic & differentials', 'Pin liftarms and frames together, slide axles through pinholes to spin freely or through cross-holes to lock gears and wheels. Bevel gears turn a drive 90°, worm gears give high-torque self-locking reduction, and Open vs Torsen differentials split torque between two wheels (Torsen resists one wheel spinning away).'],
      ['Wheels and motors', 'Drive axles turn on their own. Set speed and direction with the Motors tool.']]) dl.append(el('dt', { text: t }), el('dd', { text: x }));
    body.append(dl);
  }
  settingsTab(body) {
    const a = this.app, s = this.state;
    const tog = (label, on, fn) => { const b = el('button', { class: 'toggle', role: 'switch', 'aria-checked': String(on), on: { click: () => { on = !on; b.setAttribute('aria-checked', String(on)); fn(on); } } }, el('i'), el('span', { text: label })); return b; };
    body.append(tog('Sound', s.sound, () => a.toggleSound()), tog('Baseplate: bottom bricks lock to the table', a.editor.base, () => a.toggleBase()));
    body.append(el('h3', { text: 'Appearance' }), this.seg([['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], a.themeChoice || 'auto', v => { a.setThemeChoice(v); this.sheet('settings'); }, 'Theme'));
    const b = a.editor, m = buildMass(b.parts), x = b.bounds();
    body.append(el('h3', { text: 'This build' }), el('p', { class: 'note', text: b.parts.length ? `${plural(b.parts.length, 'part')}, ${m.toFixed(1)} g, ${((x.x1 - x.x0) * 0.8).toFixed(1)} × ${((x.z1 - x.z0) * 0.8).toFixed(1)} cm, ${(x.y1 * 0.8).toFixed(1)} cm tall` : 'The table is empty.' }));
    if (window.claude) body.append(el('h3', { text: 'Share the game' }), document.createElement('claude-share'));
  }
}
