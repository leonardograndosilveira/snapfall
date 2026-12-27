// Ready-made builds, made by small generators rather than stored lists.
import { footprint } from './parts.js';

const C = { red: 0, orange: 1, yellow: 2, lime: 3, green: 4, teal: 5, blue: 6, sky: 7, purple: 8, pink: 9, tan: 10, brown: 11, white: 12, grey: 13, black: 14 };

const b = (n, m) => `b${Math.min(n, m)}x${Math.max(n, m)}`;
// A brick n wide along x and m deep along z, turned as needed.
const block = (kind, x, y, z, nx, nz, c) => ({ t: kind + Math.min(nx, nz) + 'x' + Math.max(nx, nz), x, y, z, r: nx >= nz ? 0 : 1, c });
const brick = (x, y, z, nx, nz, c) => block('b', x, y, z, nx, nz, c);
const plate = (x, y, z, nx, nz, c) => block('p', x, y, z, nx, nz, c);
const tile = (x, y, z, nx, nz, c) => block('t', x, y, z, nx, nz, c);

// Cut a run of cells into bricks, staggered from layer to layer.
function cut(len, shift, sizes = [4, 3, 2, 1]) {
  const out = []; let at = 0;
  if (shift && len > 3) { out.push([0, 2]); at = 2; }
  while (at < len) { let s = sizes.find(v => v <= len - at); if (len - at - s === 1 && s > 2 && sizes.includes(s - 1)) s -= 1; out.push([at, s]); at += s; }
  return out;
}
// Four walls one stud thick. open(side, i, layer) leaves a hole.
function ring(parts, X, Y, Z, W, D, layers, color, open = () => false, first = 0) {
  for (let l = 0; l < layers; l++) {
    const y = Y + l * 3, odd = (l + first) % 2;
    for (const [side, x0, z0, len, along] of [['front', odd ? 1 : 0, D - 1, odd ? W - 2 : W, 'x'], ['back', odd ? 1 : 0, 0, odd ? W - 2 : W, 'x'], ['left', 0, odd ? 0 : 1, odd ? D : D - 2, 'z'], ['right', W - 1, odd ? 0 : 1, odd ? D : D - 2, 'z']]) {
      const start = along === 'x' ? x0 : z0; let run = -1;
      for (let i = 0; i <= len; i++) {
        const hole = i === len || open(side, start + i, l);
        if (!hole && run < 0) run = i;
        if (hole && run >= 0) {
          for (const [a, s] of cut(i - run, (l + first) % 4 > 1)) {
            const k = run + a;
            parts.push(along === 'x' ? brick(X + x0 + k, y, Z + z0, s, 1, color(l, side, start + k)) : brick(X + x0, y, Z + z0 + k, 1, s, color(l, side, start + k)));
          }
          run = -1;
        }
      }
    }
  }
}

function tower(n = 20) {
  const c = [C.red, C.orange, C.yellow, C.lime, C.teal, C.blue, C.purple, C.pink];
  return Array.from({ length: n }, (_, i) => brick(-2, i * 3, -1, 4, 2, c[i % c.length]));
}

function overhang() {
  const p = [];
  for (let i = 0; i < 6; i++) p.push(brick(-6, i * 3, -1, 4, 2, i % 2 ? C.white : C.blue), brick(-10, i * 3, -1, 4, 2, i % 2 ? C.blue : C.white));
  p.push(plate(-10, 18, -1, 8, 2, C.blue));
  let x = -4;
  for (let i = 0; i < 4; i++, x += 4) p.push(brick(x, 19, -1, 4, 2, [C.yellow, C.orange][i % 2]));
  for (let i = 0, q = -6; i < 5; i++, q += 4) p.push(i === 4 ? plate(q, 22, -1, 2, 2, C.red) : plate(q, 22, -1, 4, 2, C.red));
  return p;
}

function house(X = -6, Z = -4) {
  const p = [], W = 12, D = 8;
  p.push(plate(X, 0, Z, 6, 8, C.grey), plate(X + 6, 0, Z, 6, 8, C.grey));
  const win = (s, i, l) => (s === 'front' ? (i >= 5 && i < 7 && l < 3) || (l > 0 && l < 3 && ((i >= 2 && i < 4) || (i >= 8 && i < 10))) : s === 'back' ? l > 0 && l < 3 && i >= 4 && i < 8 : l > 0 && l < 3 && i >= 3 && i < 5);
  ring(p, X, 1, Z, W, D, 5, l => (l === 0 ? C.tan : l === 4 ? C.sky : C.white), win);
  for (let k = 0; k < 3; k++) {
    const y = 16 + 3 * k;
    for (let i = 0; i < W; i += 4) p.push({ t: 's4', x: X + i, y, z: Z + D - 2 - k, r: 0, c: C.red }, { t: 's4', x: X + i, y, z: Z + k, r: 2, c: C.red });
    if (k < 2) for (const x of [0, W - 1]) p.push(brick(X + x, y, Z + 2 + k, 1, 4 - 2 * k, C.sky));
  }
  for (let i = 0; i < W; i += 4) p.push({ t: 'r4', x: X + i, y: 25, z: Z + 3, r: 0, c: C.red });
  return p;
}

// A finished piece of build turned a quarter turn: its +z side ends up facing +x.
const quarter = parts => parts.map(p => { const [w] = footprint(p.t, p.r); return { ...p, x: p.z, z: -p.x - w, r: (p.r + 1) % 4 }; });
const moved = (parts, x, z) => parts.map(p => ({ ...p, x: p.x + x, z: p.z + z }));

function tree(x, z, h = 3) {
  const p = [];
  for (let i = 0; i < h; i++) p.push(brick(x + 1, i * 3, z + 1, 2, 2, C.brown));
  let y = h * 3;
  p.push(plate(x, y, z, 4, 4, C.green), brick(x, y + 1, z, 4, 2, C.green), brick(x, y + 1, z + 2, 4, 2, C.green), plate(x, y + 4, z, 4, 4, C.lime), brick(x + 1, y + 5, z + 1, 2, 2, C.lime));
  return p;
}

function rover(x = -2, z = -4, body = C.orange) {
  return [
    { t: 'ds', x, y: 0, z, r: 0, c: C.grey, p: { rpm: 45, dir: 1 } }, { t: 'ws', x, y: 0, z: z + 6, r: 0, c: C.grey },
    plate(x + 1, 3, z, 2, 8, C.black), plate(x + 1, 4, z, 2, 8, C.black),
    plate(x, 5, z, 4, 8, body),
    brick(x, 6, z, 4, 2, body), { t: 's4', x, y: 6, z: z + 6, r: 0, c: body },
    brick(x, 6, z + 2, 1, 4, body), brick(x + 3, 6, z + 2, 1, 4, body),
    brick(x + 1, 6, z + 2, 2, 2, C.black), { t: 's4', x, y: 9, z: z + 5, r: 0, c: C.sky }, brick(x, 9, z + 1, 4, 2, C.sky), brick(x, 9, z + 3, 4, 2, C.white),
    plate(x, 12, z + 1, 4, 4, C.white), tile(x + 1, 13, z + 2, 2, 2, C.yellow), { t: 't1x4', x, y: 9, z, r: 0, c: C.black },
  ];
}

function carousel() {
  const p = [], c = 0;
  void c;
  // turntable on a 4x4 pad, gear on its deck; motor beside it with the small gear
  p.push(plate(-2, 0, -2, 4, 4, C.grey), plate(-2, 1, -2, 4, 4, C.grey), { t: 'tt4', x: -2, y: 2, z: -2, r: 0, c: C.grey });
  p.push({ t: 'g48', x: -3, y: 4, z: -3, r: 0, c: C.yellow });
  p.push({ t: 'mo', x: 4, y: 0, z: -1, r: 0, c: C.white, p: { rpm: 90, dir: 1 } }, { t: 'g32', x: 3, y: 4, z: -2, r: 0, c: C.pink });
  // the ride
  p.push(brick(-1, 5, -1, 2, 2, C.white), plate(-4, 8, -4, 8, 8, C.purple));
  p.push(brick(-1, 9, -1, 2, 2, C.pink), brick(-1, 12, -1, 2, 2, C.white), brick(-1, 15, -1, 2, 2, C.pink), brick(-1, 18, -1, 2, 2, C.white));
  p.push(plate(-4, 21, -4, 8, 8, C.yellow), plate(-2, 22, -2, 4, 4, C.pink), brick(-1, 23, -1, 2, 2, C.yellow));
  for (const [x, z, r, k] of [[1, 2, 0, C.red], [2, -3, 1, C.blue], [-3, -4, 2, C.teal], [-4, 1, 3, C.orange]]) {
    const len = r % 2 ? [1, 2] : [2, 1];
    p.push(brick(x, 9, z, len[0], len[1], k), brick(x, 12, z, len[0], len[1], k));
    const h = [[x + 1, z], [x, z], [x, z], [x, z + 1]][r];
    p.push(brick(h[0], 15, h[1], 1, 1, C.white));
  }
  return p;
}

function arch() {
  const p = [], c = [C.teal, C.white];
  for (const s of [-1, 1]) for (let l = 0; l < 9; l++) {
    const reach = l < 3 ? 0 : l - 3, x = s < 0 ? -11 + reach : 7 - reach;
    p.push(brick(x, l * 3, -1, 4, 2, c[l % 2]));
    if (l >= 3) p.push(brick(s < 0 ? x - 2 - (reach > 1 ? reach - 2 : 0) : x + 4 + (reach > 1 ? reach - 2 : 0), l * 3, -1, 2, 2, c[l % 2]));
  }
  p.length = 0;
  // two stepped halves meeting under a keystone, held down by the deck above
  for (const s of [-1, 1]) for (let l = 0; l < 8; l++) {
    const over = Math.max(0, l - 2), w = 4 + over;                    // course grows one stud a layer towards the middle
    let at = 0, first = l % 2 ? 2 : 4;
    while (at < w) { let n = Math.min(at === 0 ? first : 4, w - at); if (n === 5) n = 3; p.push(brick(s < 0 ? -11 + at : 11 - at - n, l * 3, -1, n, 2, c[l % 2])); at += n; }
  }
  for (let x = -11; x < 11; x += 4) p.push(x + 4 <= 11 ? brick(x, 24, -1, 4, 2, C.orange) : brick(x, 24, -1, 2, 2, C.orange));
  for (let x = -9; x < 9; x += 6) p.push(plate(x, 27, -1, 6, 2, C.yellow));
  return p;
}

function castle() {
  const p = [], stone = (l, s, i) => ((l * 7 + i * 3 + s.length) % 9 === 0 ? C.white : l % 5 === 4 ? C.tan : C.grey);
  const T = 6, S = 26, o = -S / 2;
  const spots = [[0, 0], [S - T, 0], [0, S - T], [S - T, S - T]];
  for (const [x, z] of spots) {
    ring(p, o + x, 0, o + z, T, T, 9, stone, (side, i, l) => l > 4 && l < 7 && i >= 2 && i < 4);
    p.push(plate(o + x, 27, o + z, 6, 4, C.brown), plate(o + x, 27, o + z + 4, 6, 2, C.brown));
    for (const [i, k] of [[0, 0], [2, 0], [4, 0], [0, 2], [4, 2], [0, 4], [2, 4], [4, 4]]) if ((i + k) % 4 === 0 || i === 2 || k === 2) p.push(brick(o + x + i + (i === 4 ? 1 : 0), 28, o + z + k + (k === 4 ? 1 : 0), 1, 1, C.grey));
  }
  // a lantern on every tower
  for (const [x, z] of spots) p.push(brick(o + x + 2, 28, o + z + 2, 2, 2, C.white), brick(o + x + 2, 31, o + z + 2, 2, 2, C.red));
  const L = S - 2 * T;
  for (const side of ['front', 'back', 'left', 'right']) for (let l = 0; l < 6; l++) {
    const gate = side === 'front' && l < 4;
    for (const [a, n] of cut(L, l % 2, [4, 2])) {
      if (gate && a + n > 5 && a < 9) { continue; }
      const k = T + a, c = stone(l, side, a);
      p.push(side === 'front' ? brick(o + k, l * 3, o + S - 3, n, 2, c) : side === 'back' ? brick(o + k, l * 3, o + 1, n, 2, c) : side === 'left' ? brick(o + 1, l * 3, o + k, 2, n, c) : brick(o + S - 3, l * 3, o + k, 2, n, c));
    }
  }
  for (let i = 0; i < L; i += 2) for (const [x, z] of [[T + i, S - 2], [T + i, 1], [1, T + i], [S - 2, T + i]]) p.push(brick(o + x, 18, o + z, 1, 1, C.white));
  // keep in the middle
  ring(p, o + 9, 0, o + 9, 8, 8, 9, (l, s, i) => (l % 3 === 2 ? C.blue : C.tan), (side, i, l) => (side === 'front' && i >= 3 && i < 5 && l < 3) || (l > 4 && l < 7 && i >= 3 && i < 5));
  p.push(plate(o + 9, 27, o + 9, 8, 4, C.blue), plate(o + 9, 27, o + 13, 8, 4, C.blue), brick(o + 12, 28, o + 12, 2, 2, C.white), brick(o + 12, 31, o + 12, 2, 2, C.red), brick(o + 12, 34, o + 12, 2, 2, C.white), brick(o + 12, 37, o + 12, 2, 2, C.red));
  return p;
}

// The rover sets off along the front of the house and runs into the signpost.
const post = (x, z) => [...Array.from({ length: 9 }, (_, i) => brick(x, i * 3, z, 1, 2, i % 2 ? C.white : C.red)), plate(x - 1, 27, z - 1, 4, 4, C.yellow)];
const town = () => [...house(-12, -8), ...moved(quarter(rover()), -9, 5), ...tree(3, -9), ...tree(9, -5, 2), ...post(9, 4)];

function diffsDemo() {
  return [
    // Front rig: OPEN differential (grey cage, tan spider bevel gears) on a brick riser
    brick(-3, 0, 3, 6, 1, C.grey),
    { t: 'diff_open', x: -4, y: 3, z: 2, r: 0, c: C.white },
    { t: 'tw', x: -4, y: 3, z: 1, r: 0, c: C.yellow },
    { t: 'tw', x: 2, y: 3, z: 1, r: 0, c: C.yellow },
    brick(-1, 0, 5, 2, 1, C.grey), brick(-1, 3, 5, 2, 1, C.grey),
    { t: 'tm', x: -2, y: 6, z: 5, r: 2, c: C.blue, p: { rpm: 180, dir: 1 } },
    { t: 'tg8', x: -2, y: 6, z: 5, r: 0, c: C.orange },

    // Back rig: TORSEN differential (black frame, blue pins, red bush, silver worm)
    brick(-4, 0, -5, 8, 1, C.black),
    { t: 'diff_torsen', x: -5, y: 3, z: -6, r: 0, c: C.white },
    { t: 'tw', x: -5, y: 3, z: -7, r: 0, c: C.red },
    { t: 'tw', x: 3, y: 3, z: -7, r: 0, c: C.red },
    brick(-2, 0, -3, 2, 1, C.black), brick(-2, 3, -3, 2, 1, C.black),
    { t: 'tm', x: -3, y: 6, z: -3, r: 2, c: C.blue, p: { rpm: 180, dir: 1 } },
    { t: 'tg8', x: -3, y: 6, z: -3, r: 0, c: C.orange },
  ];
}

function gearboxDemo() {
  const p = [];
  // Output Z-axis shaft carrying 24T spur (driven by worm above) + 12T bevel gear
  p.push(brick(0, 0, -1, 3, 1, C.grey), plate(0, 3, -1, 3, 1, C.grey), plate(0, 4, -1, 3, 1, C.grey));
  p.push({ t: 'tb1x3', x: 0, y: 5, z: -1, r: 0, c: C.black });
  p.push(brick(0, 0, 1, 3, 1, C.grey), plate(0, 3, 1, 3, 1, C.grey), plate(0, 4, 1, 3, 1, C.grey));
  p.push({ t: 'tb1x3', x: 0, y: 5, z: 1, r: 0, c: C.black });
  p.push({ t: 'ax5', x: 1, y: 5, z: -2, r: 1, c: C.grey });
  p.push({ t: 'tg24', x: 0, y: 2, z: 0, r: 1, c: C.yellow });
  p.push({ t: 'bv12', x: 1, y: 5, z: 2, r: 3, c: C.orange });

  // Upper X-axis worm shaft (motor -> axle 5 -> worm gear -> bearing support)
  p.push(brick(-3, 0, 0, 2, 1, C.grey), brick(-3, 3, 0, 2, 1, C.grey), brick(-3, 6, 0, 2, 1, C.grey), plate(-3, 9, 0, 2, 1, C.grey));
  p.push({ t: 'tm', x: -3, y: 10, z: 0, r: 0, c: C.red, p: { rpm: 240, dir: 1 } });
  p.push({ t: 'ax5', x: -1, y: 10, z: 0, r: 0, c: C.grey });
  p.push({ t: 'worm', x: 1, y: 10, z: 0, r: 0, c: C.grey });
  p.push(brick(3, 0, -1, 1, 3, C.grey), brick(3, 3, -1, 1, 3, C.grey), brick(3, 6, -1, 1, 3, C.grey), plate(3, 9, -1, 1, 3, C.grey));
  p.push({ t: 'tb1x3', x: 3, y: 10, z: -1, r: 1, c: C.black });

  // 90° bevel output shaft (bevel 12T -> axle 3 -> bearing support -> lime wheel)
  p.push(brick(3, 0, 2, 1, 3, C.grey), plate(3, 3, 2, 1, 3, C.grey), plate(3, 4, 2, 1, 3, C.grey));
  p.push({ t: 'tb1x3', x: 3, y: 5, z: 2, r: 1, c: C.black });
  p.push({ t: 'ax3', x: 2, y: 5, z: 3, r: 0, c: C.grey });
  p.push({ t: 'bv12', x: 2, y: 5, z: 3, r: 2, c: C.blue });
  p.push({ t: 'tw', x: 4, y: 2, z: 1, r: 0, c: C.lime });
  return p;
}

export const MODELS = [
  { id: 'diffs', name: 'Open vs Torsen diff', hint: 'Pull one wheel to feel Open vs Torsen torque split', make: diffsDemo, base: true },
  { id: 'gearbox', name: 'Worm & bevel drive', hint: 'Self-locking worm reduction and 90° bevel drive', make: gearboxDemo, base: true },
  { id: 'town', name: 'Tiny town', hint: 'Watch the rover, then drop the house', make: town, base: false },
  { id: 'tower', name: 'Tower of 20', hint: 'Stands still until you shake the table', make: () => tower(20), base: false },
  { id: 'overhang', name: 'Overhang', hint: 'Set weights on the tip until it snaps', make: overhang, base: true },
  { id: 'arch', name: 'Stepped arch', hint: 'Try the cannon on one leg', make: arch, base: true },
  { id: 'carousel', name: 'Carousel', hint: 'A motor and two gears do the work', make: carousel, base: true },
  { id: 'house', name: 'House to drop', hint: 'Lift it, let go, watch it come apart', make: () => house(), base: false },
  { id: 'castle', name: '500-brick castle', hint: 'Bring the cannon', make: castle, base: false },
];
export const makeModel = id => { const m = MODELS.find(v => v.id === id); return { parts: m.make().map((p, i) => ({ id: i + 1, ...p })), base: m.base, name: m.name }; };
