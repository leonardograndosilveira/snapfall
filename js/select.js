// What a box drawn on the screen takes: the parts whose visible face lies inside
// it. Parts hidden behind others are kept apart, so the player decides about
// them, except when the box goes round a whole model: then all of it is meant.
import { PLATE, PARTS, footprint, neighbours } from './parts.js';

// Every part as it shows from here: its place on the screen, how many pixels of
// it can be seen, and whether that is enough to say you see it.
function look(parts, view, stage, scale) {
  const pic = view.sight(stage, scale), whole = new Uint32Array(pic.ids.length + 1), byId = new Map(parts.map(p => [p.id, p]));
  for (const i of pic.at) whole[i]++;
  const info = pic.ids.map((id, k) => {
    const p = byId.get(id), [w, d] = footprint(p.t, p.r), pts = [];
    for (const x of [p.x, p.x + w]) for (const y of [p.y * PLATE, (p.y + PARTS[p.t].h) * PLATE]) for (const z of [p.z, p.z + d]) pts.push(stage.project([x, y, z]));
    const X = pts.map(q => q.x), Y = pts.map(q => q.y), area = hull(pts) * scale * scale;
    return { id, x0: Math.min(...X), x1: Math.max(...X), y0: Math.min(...Y), y1: Math.max(...Y), front: pts.every(q => q.front), seen: whole[k + 1] > 0 && (whole[k + 1] >= 0.2 * area || area < 14) };
  });
  return { pic, whole, info };
}
// Which of these parts stand hidden behind others?
export function hidden(ids, parts, view, stage) {
  if (!ids.size || ids.size === parts.length) return null;
  return new Set(look(parts, view, stage, 0.4).info.filter(q => !q.seen && ids.has(q.id)).map(q => q.id));
}

export class Net {
  constructor(parts, view, stage) {
    Object.assign(this, look(parts, view, stage, 0.5));
    const nb = neighbours(parts), group = new Map(); this.groups = 0;
    for (const p of parts) if (!group.has(p.id)) { const todo = [p.id], g = this.groups++; group.set(p.id, g); while (todo.length) for (const q of nb.get(todo.pop())) if (!group.has(q)) { group.set(q, g); todo.push(q); } }
    for (const q of this.info) q.group = group.get(q.id);
    this.hidden = new Set(this.info.filter(q => !q.seen).map(q => q.id));
  }
  // rect in screen pixels -> { seen, behind }: two sets of ids
  inside({ x0, y0, x1, y1 }) {
    const { W, H, k, at } = this.pic, n = new Uint32Array(this.whole.length), seen = new Set(), behind = new Set();
    const a = Math.max(0, Math.round(x0 * k)), b = Math.min(W, Math.round(x1 * k)), c = Math.max(0, Math.round(y0 * k)), d = Math.min(H, Math.round(y1 * k));
    for (let y = c; y < d; y++) for (let i = y * W + a, e = y * W + b; i < e; i++) n[at[i]]++;
    const left = new Uint32Array(this.groups), some = new Uint8Array(this.groups);
    this.info.forEach((q, i) => {
      let got = false;
      if (q.seen) { got = n[i + 1] >= 0.85 * this.whole[i + 1]; if (got) { seen.add(q.id); some[q.group] = 1; } }
      else if (q.front) {
        const w = Math.min(x1, q.x1) - Math.max(x0, q.x0), h = Math.min(y1, q.y1) - Math.max(y0, q.y0);
        got = w > 0 && h > 0 && w * h >= 0.75 * (q.x1 - q.x0) * (q.y1 - q.y0); if (got) behind.add(q.id);
      }
      if (!got) left[q.group]++;
    });
    for (const q of this.info) if (behind.has(q.id) && some[q.group] && !left[q.group]) { behind.delete(q.id); seen.add(q.id); }
    return { seen, behind };
  }
}

// Area of the outline round a few points.
function hull(pts) {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y), turn = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = list => { const h = []; for (const q of list) { while (h.length > 1 && turn(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
  const h = [...half(p), ...half(p.reverse())]; let s = 0;
  h.forEach((a, i) => { const b = h[(i + 1) % h.length]; s += a.x * b.y - b.x * a.y; });
  return Math.abs(s) / 2;
}
export const union = (...sets) => new Set(sets.flatMap(s => [...s]));
