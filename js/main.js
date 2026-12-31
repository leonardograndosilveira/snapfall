// Start-up, the frame loop, and the few actions that touch several parts.
import { Color } from 'three';
import { Stage, BrickView, SeamView, Ghost, thumbnailer } from './scene.js';
import { compile, gearPhases, PARTS, COLORS, decodeBuild, encodeBuild } from './parts.js';
import { Editor } from './editor.js';
import { Build } from './build.js';
import { Play } from './play.js';
import { useRapier } from './sim.js';
import { gestures } from './input.js';
import { makeModel } from './models.js';
import { Store } from './store.js';
import { UI } from './ui.js';
import * as audio from './audio.js';

// The engine is WebAssembly; the SIMD build is faster where the browser has it.
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
async function engine(progress) {
  const kind = WebAssembly.validate(SIMD) ? 'simd' : 'base', SIZE = { simd: 3290000, base: 3080000 }[kind];
  const [mod, bytes] = await Promise.all([import(`../vendor/rapier-${kind}.js`), (async () => {
    const res = await fetch(new URL(`../vendor/rapier-${kind}.wasm`, import.meta.url));
    if (!res.ok) throw new Error('engine file: ' + res.status);
    if (!res.body) return new Uint8Array(await res.arrayBuffer());
    const rd = res.body.getReader(), got = []; let n = 0;
    for (;;) { const { done, value } = await rd.read(); if (done) break; got.push(value); n += value.length; progress(n, Math.max(n, SIZE)); }
    const all = new Uint8Array(n); let at = 0; for (const c of got) { all.set(c, at); at += c.length; }
    return all;
  })()]);
  await mod.init(bytes); useRapier(mod);
}

export async function boot(progress) {
  await engine(progress);
  if (document.fonts?.load) await Promise.race([document.fonts.load('600 16px Rubik').catch(() => {}), new Promise(r => setTimeout(r, 1200))]);
  const app = new App();
  document.getElementById('app').hidden = false;
  app.begin();
  document.getElementById('boot').classList.add('done');
  setTimeout(() => document.getElementById('boot').remove(), 500);
  window.snapfall = app;                                   // handy in the console, used by the tests
}

const DEFAULTS = { tool: 'build', play: 'grab', part: 'b2x4', cat: 'bricks', rot: 0, color: 2, scope: 'one', motor: { rpm: null, dir: 1 }, grip: 1, speed: 1, stress: false, weight: 10, dropHeight: 0, power: 4, quake: 0.4, height: 30, sound: true };
const KEEP = ['part', 'color', 'scope', 'grip', 'stress', 'weight', 'dropHeight', 'power', 'quake', 'height', 'sound', 'cat'];

class App {
  constructor() {
    this.store = new Store(); this.mode = 'build'; this.throttle = 1;
    const s = this.state = { ...DEFAULTS }, old = this.store.settings();
    for (const k of KEEP) if (typeof old[k] === typeof DEFAULTS[k]) s[k] = old[k];
    if (!Object.hasOwn(PARTS, s.part)) s.part = DEFAULTS.part;
    s.cat = PARTS[s.part].cat; s.color = Math.min(14, Math.max(0, s.color | 0)); s.grip = Math.min(8, Math.max(0.125, s.grip || 1));
    const canvas = this.canvas = document.getElementById('view');
    const stage = this.stage = new Stage(canvas);
    this.view = new BrickView(stage.scene); this.seams = new SeamView(stage.scene); this.ghost = new Ghost(stage.scene);
    this.thumb = thumbnailer(stage); this.editor = new Editor();
    this.ui = new UI(this);
    this.play_ = new Play({ stage, view: this.view, seams: this.seams, editor: this.editor, state: s, ui: this.ui });
    this.build = new Build({ stage, view: this.view, ghost: this.ghost, editor: this.editor, state: s, ui: this.ui });
    this.build.clip = this.store.clip();
    this.editor.onChange = why => this.changed(why);
    audio.setMuted(!s.sound);
  }
  get name() { return this.editor.title.name; }
  begin() {
    const hot = window.claude?.hot, last = this.store.last(), { stage } = this;
    try { this.themeChoice = localStorage.getItem('snapfall_theme') || 'auto'; } catch { this.themeChoice = 'auto'; }
    this.setThemeChoice(this.themeChoice, false); this.ui.init(); this.ui.category(this.state.cat, true);
    if (last && last.build.parts.length) this.open(last.build, last.name, true, last.id); else { const m = makeModel('town'); this.open(m, m.name, true); }
    this.build.setTool('build'); this.build.cancel();
    this.wire(); this.measure(); stage.rig.goal.yaw = 0.55; stage.rig.goal.pitch = 0.42; this.frameAll(); stage.rig.snap();
    stage.rig.goal.yaw = 0.62;
    const hold = () => ({ build: encodeBuild(this.editor), ...this.editor.title });
    if (hot?.snapshot) { try { hot.snapshot(hold); hot.ready?.(st => { if (st?.build) this.open(decodeBuild(st.build), String(st.name || ''), true, st.id || null); }); } catch (e) { console.warn(e); } }
    this.store.onChange = () => { if (this.ui.openTab === 'builds' && document.getElementById('sheet').open) this.ui.sheet('builds'); };
    let was = performance.now();
    const loop = now => {
      requestAnimationFrame(loop);
      const dt = Math.min(0.1, Math.max(0, (now - was) / 1000)); was = now;   // the first stamp can lie in the past
      this.frame(dt, now);
    };
    requestAnimationFrame(loop);
    addEventListener('pagehide', () => { if (this.build.held?.kind === 'move') this.build.land(); this.keepBuild(); });
    document.addEventListener('visibilitychange', () => { was = performance.now(); if (document.hidden) { this.keepBuild(); if (this.mode === 'play') audio.quake(0); } });
  }
  frame(dt) {
    const { stage, build } = this, moved = stage.rig.step(dt);
    // the view slid under a resting mouse: what it points at has changed
    if ((moved || this.slid) && this.mode === 'build' && build.cursor && !this.ui.touch && !build.dragging && !this.hands.busy()) build.hover(build.cursor);
    this.slid = false;
    const live = this.mode === 'play' ? this.play_.frame(dt) : this.build.frame(dt);
    if (this.mode === 'build') {                           // the outline keeps its width; once the view rests, what is hidden may have changed
      if (moved) this.view.refit(stage); else if (this.glided && build.picked.size && !build.dragging) build.remark();
      this.glided = moved;
    }
    if (moved || live || stage.dirty) {
      stage.dirty = false; stage.render();
      if (dt < 0.09) stage.pace(dt * 1000);
      this.drawn = (this.drawn || 0) + 1;
    }
  }

  // ------------------------------------------------------------------ actions
  changed(why) {
    this.layout(); this.stage.setBase(this.editor.base);
    if (why !== 'tune' && why !== 'paint') { this.state.tuned = this.editor.get(this.state.tuned) ? this.state.tuned : null; }
    if (this.build.held?.ids && why !== 'move') this.build.drop();
    if (this.state.tool !== 'select') this.editor.picked = new Set();
    this.build.box = null; this.build.over = null; this.build.calm(); this.view.outline(null); this.build.remark();
    if (this.mode === 'play' && why === 'base') { this.play_.reset(); this.play_.sim.setThrottle(this.throttle); }
    if (why !== 'load') this.ui.hush('opened');
    this.ui.sync(); this.stage.dirty = true;
    clearTimeout(this.saver); this.saver = setTimeout(() => this.keepBuild(), 500);
  }
  layout() {
    const c = compile(this.editor.parts, this.editor.base);
    this.view.layout(this.editor.parts, c.mesh.length ? gearPhases(c) : null);
    const b = this.editor.bounds(); this.stage.fitLight(Math.hypot(b.x1 - b.x0, b.z1 - b.z0) / 2 + b.y1 * 0.5 + 7, (b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2);
  }
  keepBuild() { this.store.auto(this.editor, this.editor.title); }
  keep() { const o = {}; for (const k of KEEP) o[k] = this.state[k]; this.store.keepSettings(o); }
  open(build, name = '', first = false, id = null) {
    if (this.mode === 'play') this.edit();
    this.build.drop(); this.editor.load(build, !first, name, id);
    if (this.state.tool === 'build') this.build.takeNew(); this.build.cancel();
    this.frameAll(); this.ui.sync();
    if (!first) this.ui.say(`Opened ${name || 'build'}`, false, ['Undo', () => { this.undoThat(); this.frameAll(); }], 'opened');
  }
  blank() { if (this.mode === 'play') this.edit(); this.editor.clear(); this.setTool('build'); this.frameAll(); this.ui.sync(); }
  // Saving under the name of another build replaces that one; `old` lets the caller offer it back.
  async save(name) {
    const title = this.editor.title, there = this.store.named(name), old = there && there.id !== title.id ? there : null;
    const { ok, rec } = await this.store.save(name, this.editor, there?.id || null);
    if (ok) { title.name = name; title.id = rec.id; }
    this.ui.sync(); this.keepBuild(); return { ok, old };
  }
  async giveBack(old) { if (this.editor.title.id === old.id) this.editor.title.id = null; await this.store.put(old); this.keepBuild(); }
  // The Undo inside a message is about that message, whatever is in the hand by now.
  undoThat() { this.build.drop(); if (this.editor.undo()) audio.tick(); if (this.state.tool === 'build') this.build.takeNew(); this.build.refresh(); }
  undo() { if (this.mode === 'build' && (this.build.takeBack() || this.editor.undo())) { audio.tick(); this.build.refresh(); } }
  redo() { if (this.mode === 'build' && !this.build.dragging && this.editor.future.length) { this.held(); if (this.editor.redo()) { audio.tick(); this.build.refresh(); } } }
  held() { if (this.build.held && this.build.held.kind !== 'new') this.build.drop(); }
  // With parts selected, Paint and Delete are about them and Select stays on.
  // A copy that was only just put down does not count as chosen.
  setTool(t) {
    const b = this.build, n = b.picked.size, these = n === 1 ? 'the part' : `the ${n} parts`;
    if (this.state.tool === 'select' && b.held?.kind === 'copy' && t === 'paint') { this.ui.say('Pick a colour for the copy'); return; }
    if (this.state.tool === 'select' && n && !b.laid && b.held?.kind !== 'copy' && t === 'delete') { b.remove(); this.ui.say(n === 1 ? '1 part deleted' : `${n} parts deleted`, false, ['Undo', () => this.undoThat()], 'opened'); return; }
    if (this.state.tool === 'select' && n && !b.laid && t === 'paint' && this.asked !== b.picked) { this.asked = b.picked; this.ui.say(`Pick a colour to paint ${these}`, false, null, 'paint'); return; }
    b.setTool(t); this.ui.sync(); this.fit();
  }
  paint() { this.build.land(); this.ui.hush('paint'); this.asked = null; if (this.editor.paint(this.build.picked, this.state.color)) audio.tick(); }
  choose(type) { this.state.part = type; this.build.choose(type); this.ui.reveal(); this.ui.sync(); this.keep(); audio.unlock(); audio.tick(); }
  setColor(i) {
    this.state.color = i; const b = this.build;
    if (this.state.tool === 'build') { b.takeNew(); b.refresh(); }
    else if (b.held?.kind === 'copy') { b.recolor(i); this.ui.say(`The copy will be ${COLORS[i].name}`); }
    else if (b.picked.size) this.paint();
    this.ui.paintStrip(); this.ui.sync(); this.keep(); audio.tick();
  }
  toggleBase() { if (this.build.held?.kind !== 'new') this.build.land(); this.editor.setBase(!this.editor.base); this.build.refresh(); this.ui.say(this.editor.base ? 'Baseplate on: bottom bricks lock to the table' : 'Baseplate off: models stand free'); }
  frameAll() {                                             // with what is in the hand
    const p = this.play_, b = this.build; p.eye = null;
    this.stage.rig.frame(this.mode === 'play' && p.sim ? p.bounds() : this.editor.bounds([...this.editor.parts, ...(b.held && b.held.kind !== 'new' && b.spot?.list || [])])); this.stage.dirty = true;
  }
  // Bring the model back into view if none of it is on screen.
  find() {
    const b = this.editor.bounds(), s = this.stage, p = s.pad || { top: 0, bottom: 0, left: 0, right: 0 };
    const c = s.project([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2]);
    if (!c.front || c.x < p.left || c.x > s.w - p.right || c.y < p.top || c.y > s.h - p.bottom) this.frameAll();
  }

  play() {
    if (!this.editor.parts.length) { this.ui.say('Place a part first'); return; }
    this.build.eyedrop = false;
    this.build.land(); this.view.glow(null); this.view.outline(null); this.canvas.style.cursor = ''; this.mode = 'play'; this.build.remark(); this.throttle = 1; this.state.speed = 1;
    this.play_.start(); this.ui.hush(); this.ui.sync(); this.measure(); this.frameAll(); this.stage.dirty = true;
  }
  edit() {
    if (this.mode !== 'play') return;
    this.play_.stop(); this.mode = 'build'; this.view.layoutAgain();
    if (this.state.tool === 'build') this.build.takeNew();
    this.build.remark(); this.ui.sync(); this.fit(); this.find(); this.stage.dirty = true;
  }
  reset() { if (this.mode !== 'play') return; this.play_.reset(); this.play_.sim.setThrottle(this.throttle); this.find(); this.ui.sync(); audio.snap(4); }
  togglePause() { if (this.mode !== 'play') return; this.play_.setPaused(!this.play_.paused); this.ui.sync(); this.stage.dirty = true; }
  stepOnce() { if (this.mode !== 'play') return; this.play_.stepOnce(); this.ui.sync(); audio.tick(); }
  clearProps() { if (this.mode !== 'play') return; const n = this.play_.clearProps(); if (n) this.ui.say(`Cleared ${n === 1 ? '1 prop' : `${n} props`}`); }
  setPlayTool(t) { this.play_.release(); this.state.play = t; this.ui.sync(); }
  setSpeed(v) { this.play_.setSpeed(v); if (this.play_.paused) this.play_.setPaused(false); this.ui.sync(); }
  setGrip(v) { this.play_.setGrip(v); this.keep(); this.ui.syncGripOnly?.(); }
  setStress(on) { this.play_.setStress(on); this.keep(); this.ui.sync(); this.fit(); }
  setThrottle(v) { this.throttle = v; this.play_.sim?.setThrottle(v); this.ui.sync(); }
  toggleSound() { this.state.sound = !this.state.sound; audio.setMuted(!this.state.sound); this.keep(); this.ui.sync(); }
  setViewPreset(kind) {
    const g = this.stage.rig.goal;
    if (kind === 'zoomIn') { this.stage.rig.zoom(0.78); this.stage.dirty = true; audio.tick(); return; }
    if (kind === 'zoomOut') { this.stage.rig.zoom(1.28); this.stage.dirty = true; audio.tick(); return; }
    if (kind === 'iso') { g.yaw = 0.62; g.pitch = 0.48; }
    else if (kind === 'front') { g.yaw = 0; g.pitch = 0.16; }
    else if (kind === 'side') { g.yaw = Math.PI / 2; g.pitch = 0.16; }
    else if (kind === 'top') { g.yaw = 0; g.pitch = 1.46; }
    this.frameAll(); audio.tick();
  }
  toggleThemeQuick() {
    const darkNow = this.stage.look === undefined ? false : document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = darkNow ? 'light' : 'dark';
    this.setThemeChoice(next);
    this.ui.sync();
    this.ui.say(next === 'dark' ? 'Dark theme' : 'Light theme');
    audio.tick();
  }
  newColor() { return new Color(); }

  // ------------------------------------------------------------------- wiring
  wire() {
    const now = () => (this.mode === 'play' ? this.play_ : this.build), c = this.canvas;
    this.hands = gestures(c, this.stage.rig, {
      patient: () => this.mode === 'play' || this.build.patient(), hold: p => (this.mode === 'build' ? this.build.hold(p) : null),
      down: p => now().down(p), drag: (p, d) => now().drag(p, d), up: (p, m) => now().up(p, m), cancel: () => now().abort(),
      tap: p => now().tap(p), hover: (p, turned) => now().hover(p, turned), leave: () => now().leave(),
    });
    const wake = () => audio.unlock();
    for (const e of ['pointerdown', 'pointerup', 'keydown']) addEventListener(e, wake, { capture: true, passive: true });
    new ResizeObserver(() => { this.stage.resize(); this.fit(); }).observe(c);
    addEventListener('keydown', e => this.key(e));
    const dark = matchMedia('(prefers-color-scheme: dark)'); dark.addEventListener('change', () => this.theme());
    new MutationObserver(() => this.theme()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    c.addEventListener('webglcontextlost', e => { e.preventDefault(); this.keepBuild(); });
    c.addEventListener('webglcontextrestored', () => { this.stage.dirty = true; });
  }
  setThemeChoice(mode, save = true) {
    this.themeChoice = mode === 'dark' || mode === 'light' ? mode : 'auto';
    if (save) try { localStorage.setItem('snapfall_theme', this.themeChoice); } catch { /* ignore */ }
    if (this.themeChoice === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = this.themeChoice;
    this.theme();
  }
  theme() {
    const t = document.documentElement.dataset.theme;
    const isDark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    this.stage.setTheme(isDark ? 'dark' : 'light');
    this.ui?.syncThemeIcon?.(isDark);
  }
  // Measure the panels so the model sits in the open part of the screen.
  fit() {
    cancelAnimationFrame(this.fitting); this.fitting = requestAnimationFrame(() => this.measure());
  }
  measure() {
    const box = id => { const r = document.getElementById(id)?.getBoundingClientRect(); return r && r.width && r.height ? r : null; }, W = innerWidth, H = innerHeight;
    const top = Math.max(0, box('top')?.bottom || 0, box('hud')?.bottom || 0, box('diffHud')?.bottom || 0); let bottom = 0, left = 0, right = 0;
    for (const id of ['tools', 'colors', 'tray', 'picker', 'opts']) { const r = box(id); if (!r) continue; if (r.width > W * 0.45) bottom = Math.max(bottom, H - r.top); else if (r.left < W / 2) left = Math.max(left, r.right); else right = Math.max(right, W - r.left); }
    const p = [top, bottom, left, right].map(Math.round).join();
    if (p !== this.padded) { this.padded = p; this.slid = true; this.stage.inset(top, bottom, left, right); }
  }
  key(e) {
    if (e.key === 'Escape' && this.ui.closePopovers?.()) { e.preventDefault(); return; }
    if (document.getElementById('sheet').open || e.altKey) return;
    const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey, on = e.target, b = this.build, playing = this.mode === 'play', walk = k.startsWith('arrow') || k.startsWith('page');
    if (on instanceof HTMLInputElement && (on.type !== 'range' || walk)) return;
    if (mod) {
      const f = { z: () => (e.shiftKey ? this.redo() : this.undo()), y: () => this.redo(), a: () => b.all(), c: () => b.remember(), x: () => b.cut(), v: () => b.paste(), d: () => b.again() }[k];
      if (!f) return;
      e.preventDefault(); if (playing || b.dragging || (e.repeat && k !== 'z' && k !== 'y')) return;
      f(); return;
    }
    if (on instanceof HTMLButtonElement && (k === ' ' || k === 'enter')) return;
    const both = {
      f: () => this.frameAll(),
      ' ': () => (playing ? this.togglePause() : this.play()),
      '?': () => this.ui.togglePopover('keysPop'),
      '=': () => this.setViewPreset('zoomIn'),
      '+': () => this.setViewPreset('zoomIn'),
      '-': () => this.setViewPreset('zoomOut'),
      '1': () => this.setViewPreset('iso'),
      '2': () => this.setViewPreset('front'),
      '3': () => this.setViewPreset('side'),
      '4': () => this.setViewPreset('top'),
    };
    const inPlay = { s: () => this.setStress(!this.state.stress), t: () => this.reset(), '.': () => this.stepOnce(), escape: () => this.edit(), g: () => this.setPlayTool('grab'), w: () => this.setPlayTool('weight'), c: () => this.setPlayTool('cannon'), q: () => this.setPlayTool('quake'), d: () => this.setPlayTool('drop') };
    // Shift and an arrow lay copies for as long as they are held; letting go of Shift first does not turn that into a move
    if (walk && !playing) {
      if (!e.repeat) this.growing = e.shiftKey && b.tool === 'select' && b.held?.kind !== 'copy';
      else if (this.growing && (!e.shiftKey || e.timeStamp - this.grown < 110)) { e.preventDefault(); return; }
      this.grown = e.timeStamp;
    }
    const go = (x, y, z) => () => (this.growing ? b.grow(x, y, z, e.repeat) : b.shift(x, y, z)), wipe = () => { if (b.tool === 'select') b.remove(); };
    const inBuild = { b: () => this.setTool('build'), v: () => this.setTool('select'), c: () => (b.picked.size ? b.copyNow() : this.setTool('select')), p: () => this.setTool('paint'), x: () => this.setTool('delete'), m: () => this.setTool('motors'), l: () => this.toggleBase(), i: () => b.eyedropNow(),
      '/': () => this.ui.focusSearch?.(),
      delete: wipe, backspace: wipe, r: () => b.rotate(), escape: () => b.cancel(), enter: () => b.commit('key'),
      arrowleft: go(-1, 0, 0), arrowright: go(1, 0, 0), arrowup: go(0, 0, -1), arrowdown: go(0, 0, 1), pageup: go(0, 1, 0), pagedown: go(0, -1, 0) };
    const f = (playing ? inPlay : inBuild)[k] || both[k]; if (!f) return;
    e.preventDefault(); if (e.repeat && !walk && k !== '.' && k !== '=' && k !== '+' && k !== '-') return;
    if (!playing && b.dragging && k !== 'escape' && !(k === 'r' && b.dragging.carry)) return;
    f();
  }
}
