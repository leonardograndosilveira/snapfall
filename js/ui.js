// Everything that is not the 3D picture: bars, trays, sliders, popovers, the menu.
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
    else if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k in n && k !== 'role' && k !== 'list' && k !== 'popover' && k !== 'popovertarget') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  if (tag === 'button' && !props.type) n.type = 'button';
  n.append(...kids.filter(Boolean));
  return n;
};
const icon = name => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const u = document.createElementNS(s.namespaceURI, 'use');
  u.setAttribute('href', '#i-' + name);
  s.append(u); s.setAttribute('aria-hidden', 'true');
  return s;
};
const setIcon = (b, name) => b?.querySelector('use')?.setAttribute('href', '#i-' + name);
const plural = (n, one, many = one + 's') => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const HAS_POPOVER = Object.hasOwn(HTMLElement.prototype, 'popover');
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
const PART_NOTE = {
  worm: '24:1 self-locking reduction',
  diff_open: 'Splits speed freely (L + R = 2× input)',
  diff_torsen: 'Torque-biasing limited slip (~4.7:1)',
  bv12: 'Turns axle drive 90°',
  bv36: '90° bevel gear, 36 teeth',
  pin: '1 pin pivots freely; 2+ pins lock rigid',
};
const MODEL_TAG = {
  diffs: 'Technic',
  gearbox: 'Technic',
  town: 'Vehicle',
  carousel: 'Motorized',
  overhang: 'Physics',
  arch: 'Structure',
  tower: 'Structure',
  house: 'Drop test',
  castle: 'Mega build',
};
const GRIP_PRESETS = [[0.25, 'Fragile'], [1, 'Real'], [4, 'Tough'], [8, 'Super']];
const STRIP_GROUPS = new Set(['ax3', 'tg8', 'tm']);
const POP_IDS = ['examplesPop', 'viewPop', 'keysPop', 'colorPop', 'optsPop'];
const fmtGrip = v => `${v.toFixed(2)} N`;
const gripValueText = v => `${v.toFixed(2)} newtons${Math.abs(v - 1) < 0.06 ? ' (real stud grip)' : v < 0.4 ? ' (fragile)' : v > 3 ? ' (tough)' : ''}`;

export class UI {
  constructor(app) {
    this.app = app; this.state = app.state;
    this.touch = matchMedia('(pointer: coarse)').matches;
    this.toastAt = 0; this.toast = $('toast');
    this.query = '';
    this.gripControls = [];
  }
  hex(i) { return COLORS[i].hex; }
  colorName(i) { return COLORS[i]?.name || ''; }
  get isCompact() { return this.touch || innerWidth < 760; }

  // ------------------------------------------------------------ fixed panels
  init() {
    const a = this.app;
    $('undo').onclick = () => a.undo(); $('redo').onclick = () => a.redo();
    $('go').onclick = () => (a.mode === 'build' ? a.play() : a.edit());
    $('pause').onclick = () => a.togglePause();
    $('step').onclick = () => a.stepOnce();
    $('reset').onclick = () => a.reset();
    $('sound').onclick = () => a.toggleSound();
    $('frame').onclick = () => a.frameAll();
    $('themeBtn').onclick = () => a.toggleThemeQuick();
    $('menu').onclick = () => {
      this.closePopovers();
      if (a.mode === 'build' && a.build.held?.kind === 'move' && a.build.ok) a.build.land();
      this.sheet('builds');
    };

    // Desktop color rail: 15 swatches + 16th Eyedropper tile for a symmetric 2×8 grid
    $('colors').append(
      ...COLORS.map((c, i) => el('button', { title: c.name, 'aria-label': c.name, on: { click: () => a.setColor(i) } }, this.swatch(c.hex))),
      this.eyeRailBtn = el('button', { class: 'eye-btn', title: 'Pick part & colour from model (I)', 'aria-label': 'Pick part and colour from model', 'aria-pressed': 'false', on: { click: () => a.build.eyedropNow() } }, icon('pipette'))
    );

    // Tabs + part search + strip scroll cues
    $('tabs').append(...CATEGORIES.map(c => el('button', { role: 'tab', text: c.name, on: { click: () => { this.clearSearch(false); this.category(c.id); } } })));
    this.initSearch();
    this.initStripScroll();

    // Build popovers and options bar, then wire popover toggle/fallback hooks
    this.buildExamplesPop();
    this.buildViewPop();
    this.buildKeysPop();
    this.buildColorPop();

    $('opts').append(...this.optRows());
    this.buildOptsPop();
    this.initPopovers();
    this.picker();
    this.tools();
    this.initToolbarKeys();
    this.sync();
    this.holdPlace();

    // Light-dismiss dialog fallback when closedby is unsupported (per Modern Web Guidance)
    const d = $('sheet');
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = e => {
        const r = d.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let downOut = false;
      d.addEventListener('pointerdown', e => { downOut = outside(e); });
      d.addEventListener('pointerup', e => { if (downOut && outside(e)) d.close(); downOut = false; });
    }
    d.addEventListener('close', () => { $('app').append(this.toast); $('view').focus({ preventScroll: true }); });

    // Return keyboard focus to the 3D table after clicking toolbar buttons (not inputs/popovers)
    $('app').addEventListener('click', e => {
      if (e.detail && e.target.closest('button') && !e.target.closest('#searchWrap') && !e.target.closest('[popovertarget]')) {
        $('view').focus({ preventScroll: true });
      }
    });
    addEventListener('pointerdown', e => {
      const t = e.pointerType !== 'mouse';
      if (t !== this.touch && e.target.id === 'view') { this.touch = t; this.context(); }
    }, true);
    addEventListener('resize', () => {
      this.updateStripFade(); this.syncToolbarOrientation();
      if (this.app.mode === 'build' && !this.query) this.reveal();
    });
  }

  swatch(hex) { const i = el('i'); i.style.background = hex; return i; }

  // --------------------------------------------------- popovers & fallbacks
  initPopovers() {
    for (const id of POP_IDS) {
      const pop = $(id);
      if (!pop) continue;
      if (HAS_POPOVER) {
        pop.addEventListener('toggle', e => {
          const open = e.newState === 'open';
          if (open) {
            if (id === 'examplesPop') this.buildExamplesPop();
            if (id === 'viewPop') this.buildViewPop();
            if (id === 'colorPop') this.syncColorPop();
            if (id === 'optsPop') this.syncOptsPop();
            audio.tick();
          }
          document.querySelectorAll(`[popovertarget="${id}"]`).forEach(b => b.setAttribute('aria-expanded', String(open)));
        });
      } else {
        document.querySelectorAll(`[popovertarget="${id}"]`).forEach(b => {
          b.addEventListener('click', e => { e.stopPropagation(); this.togglePopover(id); });
        });
      }
    }
    if (!HAS_POPOVER) {
      addEventListener('pointerdown', e => {
        if (!e.target.closest('.pop-card') && !e.target.closest('[popovertarget]')) this.closePopovers();
      }, true);
    }
  }
  isPopoverOpen(pop) {
    if (!pop) return false;
    return HAS_POPOVER ? pop.matches(':popover-open') : pop.classList.contains(':popover-open');
  }
  togglePopover(id, force = undefined) {
    const pop = $(id);
    if (!pop) return;
    if (HAS_POPOVER) {
      const open = this.isPopoverOpen(pop);
      if (force === true && !open) pop.showPopover();
      else if (force === false && open) pop.hidePopover();
      else if (force === undefined) pop.togglePopover();
    } else {
      const open = force !== undefined ? !!force : !pop.classList.contains(':popover-open');
      if (open) this.closePopovers(id);
      pop.classList.toggle(':popover-open', open);
      document.querySelectorAll(`[popovertarget="${id}"]`).forEach(b => b.setAttribute('aria-expanded', String(open)));
      if (open) {
        if (id === 'examplesPop') this.buildExamplesPop();
        if (id === 'viewPop') this.buildViewPop();
        if (id === 'colorPop') this.syncColorPop();
        if (id === 'optsPop') this.syncOptsPop();
        audio.tick();
      }
    }
  }
  closePopovers(except = null) {
    let closed = false;
    for (const id of POP_IDS) {
      if (id === except) continue;
      const pop = $(id);
      if (this.isPopoverOpen(pop)) { this.togglePopover(id, false); closed = true; }
    }
    return closed;
  }

  buildExamplesPop() {
    const box = $('examplesPop'), a = this.app;
    box.replaceChildren(
      el('div', { class: 'pop-head' }, el('h3', { text: 'Example models' }), el('span', { class: 'pop-sub', text: 'Click to load' })),
      el('div', { class: 'ex-grid' }, ...MODELS.map(m => el('button', {
        class: 'ex-item' + (a.name === m.name ? ' active' : ''),
        on: { click: () => { a.open(makeModel(m.id), m.name); this.togglePopover('examplesPop', false); } },
      },
        el('b', {}, el('span', { text: m.name }), el('span', { class: 'ex-tag', text: MODEL_TAG[m.id] || 'Demo' })),
        el('small', { text: m.hint })
      )))
    );
  }

  buildViewPop() {
    const box = $('viewPop'), a = this.app;
    const isDark = document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    const preset = (id, label, key) => el('button', { class: 'cam-btn', on: { click: () => { a.setViewPreset(id); this.togglePopover('viewPop', false); } } }, el('span', { text: label }), el('kbd', { text: key }));
    box.replaceChildren(
      el('div', { class: 'pop-head' }, el('h3', { text: 'Camera view' }), el('span', { class: 'pop-sub', text: 'Keys 1–4' })),
      el('div', { class: 'cam-grid' },
        preset('iso', '3/4 View', '1'),
        preset('front', 'Front', '2'),
        preset('side', 'Side', '3'),
        preset('top', 'Top', '4')
      ),
      el('div', { class: 'cam-row' },
        el('button', { title: 'Zoom out (-)', 'aria-label': 'Zoom out', on: { click: () => a.setViewPreset('zoomOut') } }, icon('minus'), el('span', { text: 'Out' })),
        el('button', { title: 'Frame model (F)', 'aria-label': 'Frame model', on: { click: () => { a.frameAll(); this.togglePopover('viewPop', false); } } }, icon('frame'), el('span', { text: 'Fit' })),
        el('button', { title: 'Zoom in (+)', 'aria-label': 'Zoom in', on: { click: () => a.setViewPreset('zoomIn') } }, icon('plus'), el('span', { text: 'In' }))
      ),
      el('div', { class: 'cam-extras' },
        el('button', { on: { click: () => { a.toggleThemeQuick(); this.buildViewPop(); } } }, icon(isDark ? 'sun' : 'moon'), el('span', { text: isDark ? 'Light' : 'Dark' })),
        el('button', { on: { click: () => { a.toggleSound(); this.buildViewPop(); } } }, icon(this.state.sound ? 'sound' : 'mute'), el('span', { text: this.state.sound ? 'Sound on' : 'Muted' }))
      )
    );
  }

  buildKeysPop() {
    const row = (label, ...keys) => el('div', { class: 'keys-row' }, el('span', { text: label }), el('span', { class: 'kbd-pair' }, ...keys.map(k => el('kbd', { text: k }))));
    $('keysPop').replaceChildren(
      el('div', { class: 'pop-head' }, el('h3', { text: 'Shortcuts & controls' }), el('span', { class: 'pop-sub', text: 'Press ? anytime' })),
      el('div', { class: 'keys-cols' },
        el('div', { class: 'keys-group' }, el('h4', { text: 'Build mode' }), el('div', { class: 'keys-list' },
          row('Rotate part', 'R'),
          row('Height up / down', 'PgUp', 'PgDn'),
          row('Nudge 1 stud', 'Arrows'),
          row('Pick part & colour', 'I'),
          row('Search parts', '/'),
          row('Build / Sel / Paint / Del', 'B', 'V', 'P', 'X'),
          row('Duplicate / Undo', `${CTRL}D`, `${CTRL}Z`),
          row('Toggle baseplate', 'L')
        )),
        el('div', { class: 'keys-group' }, el('h4', { text: 'Play & Camera' }), el('div', { class: 'keys-list' },
          row('Play / Pause', 'Space'),
          row('Step 1 frame', '.'),
          row('Stress heatmap', 'S'),
          row('Reset build', 'T'),
          row('Play tools', 'G', 'W', 'C', 'Q', 'D'),
          row('Frame all', 'F'),
          row('Camera views', '1', '2', '3', '4'),
          row('Zoom in / out', '+', '−')
        ))
      )
    );
  }

  buildColorPop() {
    const a = this.app;
    this.colorPopLabel = el('span', { class: 'pop-sub' });
    this.colorPopEye = el('button', {
      class: 'pop-eye',
      'aria-pressed': 'false',
      on: { click: () => { this.togglePopover('colorPop', false); a.build.eyedropNow(); } },
    }, icon('pipette'), el('span', { text: 'Pick' }));
    this.colorPopGrid = el('div', { class: 'color-grid' }, ...COLORS.map((c, i) =>
      el('button', {
        'aria-label': c.name,
        title: c.name,
        on: { click: () => { a.setColor(i); this.togglePopover('colorPop', false); } },
      }, this.swatch(c.hex), el('span', { text: c.name }))
    ));
    $('colorPop').replaceChildren(
      el('div', { class: 'pop-head' }, el('h3', { text: 'Colour' }), this.colorPopLabel, this.colorPopEye),
      this.colorPopGrid
    );
  }
  syncColorPop() {
    if (!this.colorPopGrid) return;
    const s = this.state;
    this.colorPopLabel.textContent = COLORS[s.color].name;
    this.colorPopEye.setAttribute('aria-pressed', String(!!this.app.build?.eyedrop));
    [...this.colorPopGrid.children].forEach((b, i) => b.setAttribute('aria-pressed', String(i === s.color)));
  }

  // ------------------------------------------------ Toolbar & Roving Focus
  tools() {
    const a = this.app, box = $('tools'), play = a.mode === 'play';
    box.replaceChildren();
    const list = play ? [...PLAY_TOOLS] : [...BUILD_TOOLS];
    if (!play && a.editor.parts.some(p => PARTS[p.t].motor)) list.push(['motors', 'motor', 'Motors', 'M']);
    this.toolList = list.map(t => t[0]).join();
    for (const [id, ic, name, key] of list) {
      box.append(el('button', {
        'aria-pressed': String((play ? this.state.play : this.state.tool) === id),
        title: `${name} (${key})`,
        'data-tool': id,
        on: { click: () => (play ? a.setPlayTool(id) : a.setTool(id)) },
      }, icon(ic), el('span', { text: name })));
    }
    if (!play) {
      box.append(
        el('span', { class: 'sep', role: 'separator', 'aria-orientation': innerWidth >= 760 ? 'horizontal' : 'vertical' }),
        el('button', {
          class: 'flag', id: 'base',
          'aria-label': 'Baseplate: lock bottom bricks to the table',
          title: 'Baseplate: bottom bricks lock to the table (L)',
          'aria-pressed': String(a.editor.base),
          on: { click: () => a.toggleBase() },
        }, icon('plate'), el('span', { 'aria-hidden': 'true' }, 'Base', el('em', { text: 'plate' })))
      );
    }
    this.syncToolbarOrientation();
    this.resetToolbarTabIndex();
  }
  syncToolbarOrientation() {
    const bar = $('tools');
    if (!bar) return;
    const vertical = innerWidth >= 760;
    bar.setAttribute('aria-orientation', vertical ? 'vertical' : 'horizontal');
    bar.setAttribute('focusgroup', vertical ? 'toolbar wrap block' : 'toolbar wrap');
    const sep = bar.querySelector('[role="separator"]');
    if (sep) sep.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
  }
  resetToolbarTabIndex() {
    if ('focusGroup' in HTMLElement.prototype) return;
    const items = [...$('tools').querySelectorAll('button')];
    const active = Math.max(0, items.findIndex(b => b.getAttribute('aria-pressed') === 'true'));
    items.forEach((b, i) => { b.tabIndex = i === active ? 0 : -1; });
  }
  initToolbarKeys() {
    if ('focusGroup' in HTMLElement.prototype) return;
    const bar = $('tools');
    bar.addEventListener('focusin', ({ target }) => {
      const items = [...bar.querySelectorAll('button')];
      if (items.includes(target)) items.forEach(b => { b.tabIndex = b === target ? 0 : -1; });
    });
    bar.addEventListener('keydown', e => {
      const items = [...bar.querySelectorAll('button')];
      const idx = items.indexOf(document.activeElement);
      if (idx < 0) return;
      const vertical = bar.getAttribute('aria-orientation') === 'vertical';
      const step = vertical ? { ArrowDown: 1, ArrowUp: -1 }[e.key] : { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (step) { e.preventDefault(); items[(idx + step + items.length) % items.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); items[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); items[items.length - 1].focus(); }
    });
  }

  // -------------------------------------------------------------- Selection
  picker() {
    const b = this.app.build, act = { box: () => b.arm(), joined: () => b.joined(), same: () => b.alike(), all: () => b.all(), clear: () => b.cancel(), copy: () => b.copyNow(), paste: () => b.paste(), mirror: () => b.mirror(), turn: () => b.rotate(), remove: () => b.remove() };
    this.picks = {}; this.steps = {}; this.stepsAt = 0;
    let timer = 0, ran = false; const stop = () => clearTimeout(timer);
    for (const e of ['pointerup', 'pointercancel']) addEventListener(e, stop, true);
    const step = ([ic, name, title, ...by]) => {
      const go = () => { ran = true; b.shift(...by); timer = setTimeout(go, 120); };
      return el('button', { title, 'aria-label': title, hidden: true, on: { pointerdown: () => { ran = false; stop(); timer = setTimeout(go, 400); }, click: () => { if (!ran && performance.now() - this.stepsAt > 350) { b.shift(...by); audio.tick(); } ran = false; } } }, icon(ic), el('span', { text: name }));
    };
    for (const [id, ic, name, title, key] of PICK_TOOLS) {
      $('picks').append(this.picks[id] = el('button', { title, 'data-pick': id, on: { click: act[id] } }, icon(ic), el('span', { text: name }), el('small', { text: key })));
      if (STEPS[id]) $('picks').append(this.steps[id] = step(STEPS[id]));
    }
    $('behind').onclick = () => b.behind(!b.box?.on);
  }
  pickState() {
    const a = this.app, b = a.build, n = b.picked.size, h = b.held, p = this.picks, set = (id, on) => { p[id].disabled = !on; };
    $('picker').classList.toggle('keys', !this.touch); p.box.setAttribute('aria-pressed', String(b.boxing));
    const t = this.touch, x = b.box, k = h ? h.list.length : n, parts = plural(k, 'part'), walk = t && !!h, free = !h || h.kind === 'move';
    if (this.picks.box.hidden !== walk) this.stepsAt = performance.now();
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
  frame(r) {
    const f = $('frameBox'); f.hidden = !r; if (!r) return;
    f.style.transform = `translate(${r.x0}px, ${r.y0}px)`; f.style.width = r.x1 - r.x0 + 'px'; f.style.height = r.y1 - r.y0 + 'px';
  }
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

  // ------------------------------------------------------------------ sync
  syncThemeIcon(isDark) {
    setIcon($('themeBtn'), isDark ? 'sun' : 'moon');
    $('themeBtn')?.setAttribute('title', isDark ? 'Switch to light theme' : 'Switch to dark theme');
  }
  syncGripOnly() {
    const v = this.state.grip;
    for (const c of this.gripControls) c.set(v);
  }
  sync() {
    const a = this.app, s = this.state, app = $('app');
    app.dataset.mode = a.mode; app.dataset.tool = s.tool;
    app.dataset.paused = String(a.mode === 'play' && a.play_.paused);
    if (a.mode !== 'build') this.togglePopover('colorPop', false);

    // Undo/Redo state + descriptive action tooltips
    const uBtn = $('undo'), rBtn = $('redo');
    uBtn.disabled = !a.editor.past.length;
    rBtn.disabled = !a.editor.future.length;
    uBtn.title = a.editor.undoLabel ? `Undo: ${a.editor.undoLabel} (${CTRL}Z)` : `Undo (${CTRL}Z)`;
    rBtn.title = a.editor.redoLabel ? `Redo: ${a.editor.redoLabel} (${CTRL}Y)` : `Redo (${CTRL}Y)`;

    // Live build stats badge
    const meta = $('buildMeta');
    if (meta) {
      const n = a.editor.parts.length, sel = a.build?.picked?.size || 0;
      if (!n) meta.textContent = 'Empty table';
      else if (sel) meta.replaceChildren(el('b', { text: `${sel} selected` }), ` · ${n} parts`);
      else {
        const mass = buildMass(a.editor.parts);
        meta.replaceChildren(el('b', { text: plural(n, 'part') }), ` · ${mass >= 1000 ? (mass / 1000).toFixed(2) + ' kg' : Math.round(mass) + ' g'}`);
      }
    }

    const want = a.mode === 'play' ? 'grab,weight,cannon,quake,drop' : 'build,select,paint,delete' + (a.editor.parts.some(p => PARTS[p.t].motor) ? ',motors' : '');
    if (this.toolList !== want) this.tools();
    for (const b of $('tools').querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === (a.mode === 'play' ? s.play : s.tool)));
    $('base')?.setAttribute('aria-pressed', String(a.editor.base));

    [...$('colors').children].forEach((b, i) => {
      if (i < COLORS.length) b.setAttribute('aria-pressed', String(i === s.color));
    });
    this.eyeRailBtn?.setAttribute('aria-pressed', String(!!a.build?.eyedrop));
    this.syncColorPop();

    const cb = $('colorBtn');
    cb.querySelector('i').style.background = COLORS[s.color].hex;
    cb.setAttribute('aria-label', `Colour: ${COLORS[s.color].name}`);
    cb.title = `Colour: ${COLORS[s.color].name}`;

    $('title').textContent = a.name || 'Snapfall';
    $('go').querySelector('span').textContent = a.mode === 'build' ? 'Play' : 'Build';
    setIcon($('go'), a.mode === 'build' ? 'play' : 'back');
    $('go').title = a.mode === 'build' ? 'Play (Space)' : 'Back to building (Esc)';

    const p = a.play_.paused;
    setIcon($('pause'), p ? 'play' : 'pause');
    $('pause').setAttribute('aria-label', p ? 'Resume' : 'Pause');
    $('pause').title = p ? 'Resume (Space)' : 'Pause (Space)';

    setIcon($('sound'), s.sound ? 'sound' : 'mute');
    $('sound').setAttribute('aria-pressed', String(s.sound));
    $('sound').title = s.sound ? 'Sound on (click to mute)' : 'Sound muted (click to unmute)';

    this.stressBox.setAttribute('aria-checked', String(s.stress));
    this.rampRow.hidden = !s.stress;
    for (const b of this.speedSeg.children) b.setAttribute('aria-pressed', String(+b.value === s.speed));
    this.motorRow.hidden = !(a.mode === 'play' && a.play_.sim?.hasMotors);
    for (const b of this.motorSeg.children) b.setAttribute('aria-pressed', String(+b.value === a.throttle));
    this.syncGripOnly();
    this.syncOptsPop();
    this.context();
  }

  seg(list, now, pick, label) {
    return el('div', { class: 'seg', role: 'group', 'aria-label': label }, ...list.map(([v, t]) =>
      el('button', { value: v, text: t, 'aria-pressed': String(v === now), on: { click: () => pick(v) } })
    ));
  }
  slider({ label, min, max, step, value, show, valueText, input }) {
    const out = el('output', { text: show(value) });
    const r = el('input', {
      type: 'range', min, max, step, value,
      'aria-label': label,
      'aria-valuetext': valueText ? valueText(value) : show(value),
      on: {
        input: () => {
          const v = +r.value;
          out.textContent = show(v);
          r.setAttribute('aria-valuetext', valueText ? valueText(v) : show(v));
          input(v);
        },
      },
    });
    r.setAttribute('value', value); r.value = value;
    const row = el('label', { class: 'slide' }, el('span', { class: 'opts-label', text: label }), r, out);
    row.set = v => {
      r.value = v; out.textContent = show(v);
      r.setAttribute('aria-valuetext', valueText ? valueText(v) : show(v));
    };
    return row;
  }
  makeGripControl(includePresets = true) {
    const a = this.app, s = this.state;
    const toLog = v => Math.log(Math.min(8, Math.max(0.125, v))) / Math.log(8);
    const fromLog = x => +Math.pow(8, x).toFixed(3);
    const sl = this.slider({
      label: 'Stud grip', min: -1, max: 1, step: 0.02, value: toLog(s.grip),
      show: x => fmtGrip(fromLog(x)),
      valueText: x => gripValueText(fromLog(x)),
      input: x => a.setGrip(fromLog(x)),
    });
    const presets = includePresets ? el('div', { class: 'grip-presets', role: 'group', 'aria-label': 'Stud grip presets' }, ...GRIP_PRESETS.map(([v, name]) =>
      el('button', { value: v, text: name, 'aria-pressed': String(Math.abs(s.grip - v) < 0.06), on: { click: () => { a.setGrip(v); audio.tick(); } } })
    )) : null;
    const ctrl = {
      el: el('div', { class: 'row grip-row' }, sl, presets),
      set: v => {
        sl.set(toLog(v));
        if (presets) for (const b of presets.children) b.setAttribute('aria-pressed', String(Math.abs(v - +b.value) < 0.06));
      },
    };
    this.gripControls.push(ctrl);
    return ctrl;
  }
  optRows() {
    const a = this.app, s = this.state;
    this.stressBox = el('button', { class: 'toggle', role: 'switch', 'aria-checked': String(s.stress), title: 'Stress view (S)', on: { click: () => a.setStress(!s.stress) } }, el('i'), el('span', { text: 'Stress' }));
    this.rampRow = el('div', { class: 'ramp' }, el('span', { text: 'Relaxed' }), el('i'), el('span', { text: 'Letting go' }));
    this.speedSeg = this.seg([[1, '1×'], [0.5, '½×'], [0.2, '⅕×'], [0.05, '¹⁄₂₀×']], s.speed, v => a.setSpeed(v), 'Simulation speed');
    this.motorSeg = this.seg([[-1, 'Back'], [0, 'Off'], [1, 'Run']], 1, v => a.setThrottle(v), 'Motors');
    this.motorRow = el('div', { class: 'row motor-row' }, el('span', { class: 'opts-label', text: 'Motors' }), this.motorSeg);
    const gripCtrl = this.makeGripControl(true);
    this.tuneLabel = el('span', { text: 'Tune' });
    const tuneBtn = el('button', { id: 'tuneBtn', class: 'tune-btn', popovertarget: 'optsPop', 'aria-label': 'More physics controls', title: 'Speed, stud grip & settings' }, icon('sliders'), this.tuneLabel);
    return [
      el('div', { class: 'row' }, this.stressBox),
      el('div', { class: 'row speed-row' }, el('span', { class: 'opts-label', text: 'Speed' }), this.speedSeg),
      this.motorRow,
      gripCtrl.el,
      tuneBtn,
      this.rampRow,
    ];
  }
  buildOptsPop() {
    const a = this.app, s = this.state;
    const gripCtrl = this.makeGripControl(true);
    this.popSpeedSeg = this.seg([[1, '1×'], [0.5, '½×'], [0.2, '⅕×'], [0.05, '¹⁄₂₀×']], s.speed, v => a.setSpeed(v), 'Simulation speed');
    this.popRamp = el('div', { class: 'ramp' }, el('span', { text: 'Relaxed' }), el('i'), el('span', { text: 'Letting go' }));
    const stepBtn = el('button', { class: 'btn', text: 'Step 1 frame (.)', on: { click: () => a.stepOnce() } });
    $('optsPop').replaceChildren(
      el('div', { class: 'pop-head' }, el('h3', { text: 'Physics lab' }), el('span', { class: 'pop-sub', text: 'Real-time tuning' })),
      el('div', { class: 'opts-pop-stack' },
        el('div', { class: 'opts-pop-row' }, el('span', { class: 'opts-label', text: 'Speed' }), this.popSpeedSeg),
        gripCtrl.el,
        this.popRamp,
        stepBtn
      )
    );
  }
  syncOptsPop() {
    if (!this.popSpeedSeg) return;
    for (const b of this.popSpeedSeg.children) b.setAttribute('aria-pressed', String(+b.value === this.state.speed));
    this.popRamp.hidden = !this.state.stress;
    if (this.tuneLabel) {
      const sp = { 1: '', 0.5: ' · ½×', 0.2: ' · ⅕×', 0.05: ' · ¹⁄₂₀×' }[this.state.speed] ?? '';
      this.tuneLabel.textContent = 'Tune' + sp;
    }
  }

  // ------------------------------------------------ Parts Tray & Live Search
  initSearch() {
    const input = $('partSearch'), clear = $('searchClear'), toggle = $('searchToggle'), wrap = $('searchWrap'), head = $('trayHead');
    const apply = () => {
      this.query = input.value.trim();
      clear.hidden = !this.query;
      head.classList.toggle('searching', !!this.query || wrap.classList.contains('open'));
      $('tabs').classList.toggle('searching', !!this.query);
      if (this.query) this.renderSearch(this.query);
      else this.category(this.state.cat);
    };
    input.addEventListener('input', apply);
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.preventDefault(); this.clearSearch(true); }
      else if (e.key === 'Enter') {
        const first = $('strip').querySelector('button[data-part]');
        if (first) { e.preventDefault(); this.app.choose(first.dataset.part); $('view').focus({ preventScroll: true }); }
      }
    });
    clear.onclick = () => this.clearSearch(true);
    toggle.onclick = () => {
      const open = !wrap.classList.contains('open');
      wrap.classList.toggle('open', open);
      head.classList.toggle('searching', open);
      toggle.setAttribute('aria-expanded', String(open));
      if (open) { input.focus(); } else { this.clearSearch(false); }
    };
  }
  focusSearch() {
    if (this.app.mode !== 'build') return;
    if (this.state.tool !== 'build') this.app.setTool('build');
    const wrap = $('searchWrap'), head = $('trayHead'), input = $('partSearch');
    wrap.classList.add('open'); head.classList.add('searching');
    input.focus(); input.select();
  }
  clearSearch(refocus = false) {
    const input = $('partSearch'), wrap = $('searchWrap'), head = $('trayHead');
    const had = !!this.query || wrap.classList.contains('open');
    input.value = ''; this.query = '';
    $('searchClear').hidden = true;
    wrap.classList.remove('open'); head.classList.remove('searching');
    $('tabs').classList.remove('searching');
    $('searchToggle').setAttribute('aria-expanded', 'false');
    if (had) this.category(this.state.cat);
    if (refocus) $('view').focus({ preventScroll: true });
  }
  initStripScroll() {
    const strip = $('strip'), prev = $('stripPrev'), next = $('stripNext');
    strip.addEventListener('scroll', () => this.updateStripFade(), { passive: true });
    prev.onclick = () => strip.scrollBy({ left: -260, behavior: 'smooth' });
    next.onclick = () => strip.scrollBy({ left: 260, behavior: 'smooth' });
    new ResizeObserver(() => this.updateStripFade()).observe(strip);
  }
  updateStripFade() {
    const strip = $('strip'), prev = $('stripPrev'), next = $('stripNext');
    if (!strip) return;
    const max = strip.scrollWidth - strip.clientWidth;
    const hasL = strip.scrollLeft > 12;
    const hasR = max > 12 && strip.scrollLeft < max - 12;
    strip.classList.toggle('fade-l', hasL);
    strip.classList.toggle('fade-r', hasR);
    if (prev) prev.hidden = !hasL;
    if (next) next.hidden = !hasR;
  }

  partButton(P) {
    const c = el('canvas', { width: 148, height: 100 });
    const badge = PART_BADGE[P.type] ? el('em', { class: 'badge' + (P.type.startsWith('diff_') ? ' accent' : ''), 'aria-hidden': 'true', text: PART_BADGE[P.type] }) : null;
    const note = PART_NOTE[P.type] ? ` · ${PART_NOTE[P.type]}` : '';
    const b = el('button', {
      'aria-pressed': String(this.state.part === P.type),
      'data-part': P.type,
      title: `${P.name} (${P.mass.toFixed(1)} g)${note}`,
      on: { click: () => this.app.choose(P.type) },
    }, badge, c, el('span', { text: P.name }));
    this.dragOut(b, P.type);
    return b;
  }
  renderSearch(q) {
    const norm = s => s.toLowerCase().replace(/×/g, 'x');
    const tokens = norm(q).split(/\s+/).filter(Boolean);
    const hits = Object.values(PARTS).filter(P => {
      const hay = norm(`${P.name} ${P.type} ${P.cat} ${PART_BADGE[P.type] || ''} ${PART_NOTE[P.type] || ''}`);
      return tokens.every(tk => hay.includes(tk));
    });
    const box = $('strip'); box.replaceChildren(); box.scrollLeft = 0;
    if (!hits.length) {
      box.append(el('div', { class: 'strip-empty' }, el('span', { text: `No parts matching “${q}”` }), el('button', { text: 'Clear filter', on: { click: () => this.clearSearch(true) } })));
      this.updateStripFade();
      return;
    }
    for (const P of hits) box.append(this.partButton(P));
    this.paintStrip();
    requestAnimationFrame(() => { box.scrollLeft = 0; this.updateStripFade(); });
  }
  category(id, pick = false) {
    this.state.cat = id;
    [...$('tabs').children].forEach((b, i) => {
      const on = CATEGORIES[i].id === id;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
    if (this.query) return;
    const box = $('strip'); box.replaceChildren(); box.scrollLeft = 0;
    for (const P of Object.values(PARTS)) if (P.cat === id) {
      if (id === 'technic' && STRIP_GROUPS.has(P.type)) box.append(el('span', { class: 'strip-sep', 'aria-hidden': 'true' }));
      box.append(this.partButton(P));
    }
    this.paintStrip();
    if (pick) requestAnimationFrame(() => { this.reveal(); this.updateStripFade(); });
    else requestAnimationFrame(() => { box.scrollLeft = 0; this.updateStripFade(); });
  }
  paintStrip() {
    for (const b of $('strip').children) if (b.dataset.part) {
      this.app.thumb([{ t: b.dataset.part, x: 0, y: 0, z: 0, r: 0, c: this.state.color }], b.querySelector('canvas'), 148, 100, 0.55, 0.52, 0.2);
    }
  }
  reveal() {
    const strip = $('strip');
    for (const b of strip.children) {
      if (!b.dataset.part) continue;
      const on = b.dataset.part === this.state.part;
      b.setAttribute('aria-pressed', String(on));
      if (on && strip.clientWidth > 0) {
        const target = b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2;
        strip.scrollLeft = Math.max(0, target);
      }
    }
    this.updateStripFade();
  }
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
    const p0 = s.list?.[0];
    const yPlates = p0?.y ?? 0;
    const deg = ((p0?.r ?? 0) * 90) % 360;
    const metaText = `${yPlates > 0 ? `↑ ${yPlates}p` : '0p'}${deg ? ` · ${deg}°` : ''}`;
    const meta = el('span', { class: 'snap-meta', text: metaText });

    const ok = s.fits && s.held;
    if (!ok) {
      let msg;
      if (s.fits) msg = 'Needs studs or hole';
      else if (!this.app.editor.onTable(s.list)) msg = 'Off table';
      else if (s.clashes > 0) msg = `Blocked by ${plural(s.clashes, 'part')}`;
      else msg = 'Blocked';
      const tip = this.isCompact ? '↺ or ▲' : 'R to rotate';
      return el('div', { class: 'snap-pill bad' }, el('span', { text: `✕ ${msg}` }), el('span', { class: 'snap-meta', text: tip }));
    }
    const sn = s.snap;
    if (sn?.meshes?.length) {
      const m = sn.meshes[0];
      const lbl = m.kind === 'worm' ? `Worm ${m.ratio}` : m.kind === 'bevel' ? `90° Bevel ${m.ratio}` : `Meshes ${m.ratio}`;
      return el('div', { class: 'snap-pill mesh' }, icon('gear'), el('span', { text: lbl }), meta);
    }
    if (sn?.bearings > 0) return el('div', { class: 'snap-pill ok' }, el('span', { text: '◎ Free bearing' }), meta);
    if (sn?.locks > 0) return el('div', { class: 'snap-pill ok' }, el('span', { text: sn.lockKind === 'axle' ? '⬡ Locks to axle' : '⬡ Pinned' }), meta);
    if (sn?.studs > 0) return el('div', { class: 'snap-pill ok' }, el('span', { text: `● ${plural(sn.studs, 'stud')}` }), meta);
    if (sn?.onTable) return el('div', { class: 'snap-pill ok' }, el('span', { text: '● On table' }), meta);
    return null;
  }
  context() {
    const a = this.app, s = this.state, box = $('context'), b = a.build, out = [];
    if (!b || !this.picks) return;
    if (a.mode === 'build' && s.tool === 'select') this.pickState();
    if (this.row) return;
    const big = (cls, ic, text, fn, label) => el('button', { class: 'big ' + cls, 'aria-label': label || text, title: label || text, on: { click: fn } }, icon(ic), text ? el('span', { text }) : null);
    const hint = (text, extra) => el('div', { class: 'hint' + (extra ? ' extra' : ''), text });
    const touchLike = this.isCompact;

    if (a.mode === 'build') {
      if (b.eyedrop) {
        out.push(hint(`${touchLike ? 'Tap' : 'Click'} any brick to pick its part & colour`));
        out.push(big('subtle', 'close', 'Cancel', () => b.cancel(), 'Cancel eyedropper'));
      } else {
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
        const desktopNudge = () => el('div', { class: 'nudge-bar', role: 'group', 'aria-label': 'Part transform' },
          el('button', { title: 'Rotate 90° (R)', 'aria-label': 'Rotate 90 degrees', on: { click: () => b.rotate() } }, icon('rotate'), el('span', { text: 'R' })),
          el('button', { title: 'Lower 1 plate (PgDn)', 'aria-label': 'One plate down', disabled: (b.spot?.list[0]?.y ?? 0) <= 0, on: { click: () => { b.shift(0, -1, 0); audio.tick(); } } }, icon('down')),
          el('button', { title: 'Raise 1 plate (PgUp)', 'aria-label': 'One plate up', on: { click: () => { b.shift(0, 1, 0); audio.tick(); } } }, icon('up'))
        );

        if (t === 'build') {
          const pill = b.spot ? this.snapPill(b.spot) : null;
          if (pill) out.push(pill);
          if (b.spot && !this.touch) out.push(desktopNudge());
          if (PARTS[s.part].motor) out.push(this.motorCard(s.motor.rpm ?? PARTS[s.part].rpm, s.motor.dir, (rpm, dir) => { s.motor = { rpm, dir }; b.takeNew(); b.refresh(); a.keep(); }));
          if (this.touch) { if (b.spot) out.push(placeCapsule()); else if (!b.placedAny) out.push(hint('Tap where the piece should go')); }
          else if (!b.spot && !b.placedAny) out.push(hint(touchLike ? 'Tap where the piece should go · two fingers zoom' : 'Click to place · R to rotate · drag to orbit'));
        } else if (t === 'motors') {
          const p = s.tuned && a.editor.get(s.tuned);
          if (p) out.push(this.motorCard(p.p?.rpm ?? PARTS[p.t].rpm, p.p?.dir ?? 1, (rpm, dir, done) => { if (done) a.editor.tune(p.id, { rpm, dir }); }));
          else out.push(hint(`${touchLike ? 'Tap' : 'Click'} a motor to set its speed`));
        } else if (t === 'select') {
          if (held && this.touch) { if (b.spot) out.push(...place()); else out.push(hint('Tap where it should go')); out.push(big('square', 'close', '', () => b.cancel(), held.stamps.length ? 'Done' : 'Cancel')); }
        } else {
          out.push(el('div', { class: 'card' }, this.seg([['one', 'One part'], ['all', 'Whole model']], s.scope, v => { s.scope = v; a.keep(); this.context(); }, 'What to pick')));
          out.push(hint(`${touchLike ? 'Tap' : 'Click'} a part to ${t} ${s.scope === 'all' ? 'all that is joined to it' : 'it'}`));
        }
      }
    } else {
      const t = s.play, propCount = a.play_.sim?.props?.length || 0;
      if (t === 'grab') out.push(hint('Drag any part to pull, spin, or brake it'));
      if (t === 'weight') {
        out.push(el('div', { class: 'card' }, this.seg(WEIGHTS.map(w => [w, `${w} g`]), s.weight, v => { s.weight = v; a.keep(); this.context(); }, 'Weight')));
        out.push(el('div', { class: 'card' }, this.seg([[0, 'Set down'], [10, 'Drop 10 cm']], s.dropHeight, v => { s.dropHeight = v; a.keep(); this.context(); }, 'Drop style')));
        out.push(hint(`${touchLike ? 'Tap' : 'Click'} where it should go`, true));
      }
      if (t === 'cannon') {
        out.push(el('div', { class: 'card' }, this.slider({ label: 'Power', min: 1, max: 12, step: 0.5, value: s.power, show: v => `${v.toFixed(1)} m/s`, input: v => { s.power = v; a.keep(); } })));
        out.push(hint(`${touchLike ? 'Tap' : 'Click'} a target to fire`, true));
      }
      if (t === 'quake') {
        out.push(el('div', { class: 'card' }, this.slider({ label: 'Strength', min: 0.05, max: 1, step: 0.05, value: s.quake, show: v => `${Math.round(v * 100)}%`, input: v => { s.quake = v; a.keep(); } })));
        out.push(big('act', 'quake', 'Shake', () => a.play_.shake()));
      }
      if (t === 'drop') {
        this.heightRow = this.slider({ label: 'Height', min: 2, max: 100, step: 1, value: s.height, show: v => `${v} cm`, input: v => { s.height = v; a.keep(); } });
        out.push(el('div', { class: 'card' }, this.heightRow));
        out.push(big('act', 'drop', 'Lift and drop', () => a.play_.dropAll()));
        out.push(hint('Or hold a model, slide up or down, let go', true));
      }
      if (propCount > 0) {
        out.push(big('subtle', 'trash', `Clear (${propCount})`, () => a.clearProps(), `Remove ${plural(propCount, 'weight or ball')}`));
      }
    }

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
    const flip = el('button', { class: 'icon', 'aria-label': 'Reverse motor direction', title: 'Reverse direction', on: { click: () => { dir = -dir; set(rpm, dir, true); this.say(dir > 0 ? 'Turns forwards' : 'Turns backwards'); } } }, icon(dir > 0 ? 'redo' : 'undo'));
    return el('div', { class: 'card' }, row, flip);
  }

  // ------------------------------------------------------------- live figures
  hud(st, seams) {
    const n = $('hudPieces'), m = $('hudStrain');
    const pieces = plural(st.pieces, 'chunk') + (st.broken ? (innerWidth < 600 ? `, ${st.broken} broken` : `, ${st.broken} of ${st.bonds} broken`) : '');
    if (n.textContent !== pieces) n.textContent = pieces;
    const pct = Math.min(100, Math.round(st.worst * 100));
    if (this.pct !== pct || !m.firstChild) {
      this.pct = pct;
      const d = el('i', { class: 'dot' });
      d.style.background = seams.color(st.worst, (this._c ||= this.app.newColor())).getStyle();
      m.classList.toggle('danger', pct >= 85);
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
      const slip = d.slip ?? Math.abs(d.l - d.r);
      const moving = Math.max(d.c, d.l, d.r) > 6;
      const stateText = !moving ? 'Idle' : slip >= 14 ? 'Slip' : d.kind === 'torsen' ? 'Biased' : 'Sync';
      const stateCls = !moving ? '' : slip >= 14 ? ' slip' : ' lock';
      return el('div', { class: 'diff-card ' + d.kind },
        el('em', { text: name }),
        el('span', { class: 'dc' }, 'In ', el('strong', { text: String(d.c) })),
        el('span', { class: 'dr' }, 'L ', el('strong', { text: String(d.l) }), bar(d.l)),
        el('span', { class: 'dr' }, 'R ', el('strong', { text: String(d.r) }), bar(d.r)),
        el('small', { text: 'rpm' }),
        el('span', { class: 'diff-state' + stateCls, text: stateText })
      );
    });
    box.replaceChildren(...cards);
    if (wasHidden) this.app.fit?.();
  }
  tag(text, x, y, color) {
    const t = $('tag'); if (text === null) { t.hidden = true; return; }
    t.hidden = false; t.textContent = text;
    t.style.transform = `translate(${Math.round(Math.max(4, Math.min(innerWidth - 110, x)))}px, ${Math.round(Math.max(4, y))}px)`;
    t.style.boxShadow = color ? `inset 0 -3px 0 ${color}, var(--shadow)` : 'var(--shadow)';
  }
  hush(kind = null) { if (!kind || this.said === kind) this.toast.classList.remove('on'); }
  say(text, bad = false, act = null, kind = '') {
    if (kind !== 'swap') this.app.build?.calm();
    const t = this.toast, d = $('sheet'), home = d.open ? d : $('app');
    if (t.parentElement !== home) home.append(t);
    this.said = kind; t.replaceChildren(el('span', { text }));
    if (act) t.append(el('button', { text: act[0], on: { click: () => { t.classList.remove('on'); act[1](); } } }));
    t.classList.add('on'); clearTimeout(this.toastAt);
    this.toastAt = setTimeout(() => { t.classList.remove('on'); if (kind === 'swap') this.app.build.calm(); }, act ? 6000 : 2600);
    void bad;
  }

  // ------------------------------------------------------------------- menu
  sheet(tab = 'builds') {
    const d = $('sheet'), body = el('div', { class: 'body' });
    const tabs = [['builds', 'My builds'], ['models', 'Examples'], ['help', 'How to play'], ['settings', 'Settings']];
    const bar = el('div', { class: 'sheetTabs', role: 'tablist' }, ...tabs.map(([id, t]) =>
      el('button', { role: 'tab', text: t, 'aria-selected': String(id === tab), on: { click: () => this.sheet(id) } })
    ));
    d.replaceChildren(
      el('div', { class: 'head' }, el('h1', { id: 'sheetTitle', text: 'Snapfall' }), el('button', { class: 'icon', 'aria-label': 'Close', on: { click: () => d.close() } }, icon('close'))),
      bar, body
    );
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
    if (list.length) body.append(el('p', { class: 'note', text: a.store.where === 'account' ? 'Builds are saved with your account, private to you.' : 'Builds are saved in this browser.' }));
    const code = el('input', { type: 'text', placeholder: 'Paste a build code', 'aria-label': 'Build code', autocomplete: 'off', spellcheck: false });
    body.append(el('h3', { text: 'Share a build as text' }), el('div', { class: 'line' },
      el('button', { class: 'btn', text: 'Copy build code', on: { click: async () => { const t = await toCode(a.editor); try { await navigator.clipboard.writeText(t); this.say('Copied. Paste it anywhere'); } catch { code.value = t; code.select(); this.say('Select and copy the code below'); } } } }), code,
      el('button', { class: 'btn', text: 'Open', on: { click: async () => { const b = await fromCode(code.value); if (b) { a.open(b, a.store.free('Shared build')); d.close(); } else this.say('That is not a build code'); } } })));
  }
  modelsTab(body, d) {
    const box = el('div', { class: 'cards models-grid' }); body.append(box);
    for (const m of MODELS) {
      const b = makeModel(m.id);
      box.append(el('button', { class: 'pic', on: { click: () => { this.app.open(b, m.name); d.close(); } } },
        el('span', { class: 'pic-tag', text: MODEL_TAG[m.id] || 'Demo' }),
        this.picture(b.parts),
        el('b', { text: m.name }),
        el('small', { text: `${plural(b.parts.length, 'part')} · ${m.hint}` })
      ));
    }
  }
  helpTab(body) {
    const rows = this.touch
      ? [['Place', 'Pick a part, tap the table, drag the preview to fine tune, then tap Place. Green fits, red highlights what is in the way. Hold Place to lay a whole row.'],
        ['Pick up a part', 'Hold a finger on any brick—or tap Pick in the colour palette—to copy its part and colour.'],
        ['Look around', 'Drag with one finger. Two fingers zoom, slide and turn. Tap the cube icon for preset angles.'],
        ['Select a group', 'Choose Select, then tap parts one by one, or tap Box and draw round them. Joined adds the whole model, Same adds every part of that kind and colour.'],
        ['Copy a group', 'Tap Copy. Drag, nudge with the arrows, turn, then tap Place. If parts are in the way, tap Blocked, then Swap out.'],
        ['Change a group', 'Drag it to move it. Turn, Mirror and Delete are under the picture, and a tap on a colour paints it.']]
      : [['Place', 'Pick a part and click. Green snaps cleanly; red outlines blocking parts. Right-click a brick or press I to sample its part and colour. Press / to search all parts.'],
        ['Look around', 'Right drag to turn, wheel (or +/-) to zoom, middle drag or Shift + right drag to pan. Keys 1–4 snap to 3/4, Front, Side, and Top views.'],
        ['Select a group', `Choose Select. Drag a box round parts, or click one by one with Shift. Double-click takes everything joined, ${CTRL}A takes all.`],
        ['Copy a group', `${CTRL}C, ${CTRL}V, then click where it goes. ${CTRL}D duplicates alongside and repeats the step. Alt + drag pulls off a copy. Shift + arrow grows a row.`],
        ['Change a group', 'Drag to move, or nudge with Arrows / PageUp / PageDown. R rotates, Delete removes, clicking a colour paints it.'],
        ['Play controls', 'Space plays and pauses. Period (.) advances 1 frame while paused. S toggles Stress view, T resets, F frames the model, ? opens the shortcuts card.']];
    const dl = el('dl');
    for (const [t, x] of [...rows,
      ['Play', 'Real gravity at real LEGO scale. Pull, stack brass weights, fire cannonballs, trigger 3D earthquakes, or drop from any height.'],
      ['Stress view', 'Every stud and Technic joint glows green to red as load approaches its real breaking threshold.'],
      ['Stud grip', 'Real LEGO stud grip is ~1.00 N (100 g). Pick Fragile, Real, Tough, or Super presets—or dial any force smoothly.'],
      ['Baseplate', 'On: bottom bricks lock to the studded baseplate. Off: models stand free on the cutting mat and can tip or roll.'],
      ['Gears & Technic', 'Spur, 90° bevel, and self-locking 24:1 worm gears mesh automatically. One pin creates a smooth friction pivot; two pins lock rigidly. Open vs Torsen differentials split torque realistically.'],
      ['Wheels and motors', 'DC motors ramp up smoothly with realistic back-EMF torque curves. Set speed and direction with the Motors tool.']]) {
      dl.append(el('dt', { text: t }), el('dd', { text: x }));
    }
    body.append(dl);
  }
  settingsTab(body) {
    const a = this.app, s = this.state;
    const tog = (label, on, fn) => {
      const b = el('button', { class: 'toggle', role: 'switch', 'aria-checked': String(on), on: { click: () => { on = !on; b.setAttribute('aria-checked', String(on)); fn(on); } } }, el('i'), el('span', { text: label }));
      return b;
    };
    body.append(tog('Sound effects', s.sound, () => a.toggleSound()), tog('Baseplate: bottom bricks lock to the table', a.editor.base, () => a.toggleBase()));
    body.append(el('h3', { text: 'Appearance' }), this.seg([['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']], a.themeChoice || 'auto', v => { a.setThemeChoice(v); this.sheet('settings'); }, 'Theme'));
    const b = a.editor, m = buildMass(b.parts), x = b.bounds();
    const motors = b.parts.filter(p => PARTS[p.t].motor).length;
    body.append(el('h3', { text: 'This build' }));
    if (b.parts.length) {
      body.append(el('div', { class: 'spec-grid' },
        el('div', { class: 'spec-card' }, el('small', { text: 'Parts' }), el('b', { text: b.parts.length.toLocaleString('en') })),
        el('div', { class: 'spec-card' }, el('small', { text: 'Mass' }), el('b', { text: m >= 1000 ? `${(m / 1000).toFixed(2)} kg` : `${m.toFixed(1)} g` })),
        el('div', { class: 'spec-card' }, el('small', { text: 'Footprint' }), el('b', { text: `${((x.x1 - x.x0) * 0.8).toFixed(1)} × ${((x.z1 - x.z0) * 0.8).toFixed(1)} cm` })),
        el('div', { class: 'spec-card' }, el('small', { text: 'Height' }), el('b', { text: `${(x.y1 * 0.8).toFixed(1)} cm` })),
        motors ? el('div', { class: 'spec-card' }, el('small', { text: 'Motors' }), el('b', { text: String(motors) })) : null
      ));
    } else {
      body.append(el('p', { class: 'note', text: 'The table is empty.' }));
    }
    if (window.claude) body.append(el('h3', { text: 'Share the game' }), document.createElement('claude-share'));
  }
}
