// Saved builds. They live with the person's account when the page offers a
// database, and in this browser otherwise. Every read is treated as untrusted.
import { decodeBuild, encodeBuild } from './parts.js';

const KEY = 'snapfall.builds', AUTO = 'snapfall.auto', SET = 'snapfall.settings', CLIP = 'snapfall.clip';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const parse = t => { try { return JSON.parse(t); } catch { return null; } };
const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timed out')), ms))]);

const clean = r => (r && typeof r.id === 'string' && r.build ? { id: r.id, name: String(r.name || 'Untitled').slice(0, 60), at: Number(r.at) || 0, build: decodeBuild(typeof r.build === 'string' ? parse(r.build) : r.build) } : null);
const pack = r => ({ id: r.id, name: r.name, at: r.at, build: JSON.stringify(encodeBuild(r.build)) });

export class Store {
  constructor() {
    const raw = read(KEY, []);
    this.items = (Array.isArray(raw) ? raw : []).map(clean).filter(Boolean);
    this.cloud = null; this.where = 'browser'; this.onChange = null;
    this.ready = this.connect();
  }
  async connect() {
    try {
      if (!window.claude?.use) return;
      const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);   // may answer late
      if (!db || !user) return;
      const col = db.collection('data/users/' + await user.id()), snap = await col.get(), far = new Map();
      for (const d of snap.docs) { const v = clean(d.data()); if (v) far.set(v.id, v); }
      this.cloud = col; this.where = 'account';
      const mine = this.items; this.items = [...far.values()];
      // builds saved while the account was out of reach move over once
      for (const r of mine) if (!far.has(r.id)) { this.items.push(r); await col.doc(r.id).set(pack(r)); }
      this.keep(); if (this.onChange) this.onChange();
    } catch (e) { console.warn('Saving in this browser only:', e.message); }
  }
  keep() { return write(KEY, this.cloud ? [] : this.items.map(pack)); }
  list() { return [...this.items].sort((a, b) => b.at - a.at); }
  named(name) { return this.items.find(r => r.name === name) || null; }
  // The first of "Build 1", "Build 2"… that is not taken.
  free(word) { for (let n = 1; ; n++) if (!this.named(`${word} ${n}`)) return `${word} ${n}`; }
  // `id` = the record being saved again; without one a new record is made.
  async save(name, build, id = null) {
    const rec = { id: id || 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name, at: Date.now(), build: { parts: [...build.parts], base: build.base } };
    return { ok: await this.put(rec), rec };
  }
  async put(rec) {
    this.items = [...this.items.filter(r => r.id !== rec.id), rec];
    if (this.cloud) { try { await within(this.cloud.doc(rec.id).set(pack(rec)), 10000); return true; } catch (e) { console.warn(e); this.cloud = null; this.where = 'browser'; } }
    return this.keep();
  }
  async remove(id) {
    const rec = this.items.find(r => r.id === id); this.items = this.items.filter(r => r.id !== id);
    if (this.cloud) { try { await within(this.cloud.doc(id).delete(), 10000); } catch (e) { console.warn(e); } }
    this.keep(); return rec;
  }
  auto(build, { name, id }) { write(AUTO, { name, id, build: encodeBuild(build) }); }
  last() { const a = read(AUTO, null); return a?.build ? { name: typeof a.name === 'string' ? a.name.slice(0, 60) : '', id: typeof a.id === 'string' ? a.id : null, build: decodeBuild(a.build) } : null; }
  settings() { const s = read(SET, {}); return s && typeof s === 'object' && !Array.isArray(s) ? s : {}; }
  keepSettings(s) { write(SET, s); }
  // The copied group, so it can be pasted into another build or after a reload.
  clip() { return decodeBuild(read(CLIP, null)).parts; }
  keepClip(parts) { write(CLIP, encodeBuild({ parts, base: false })); }
}

// A build as one line of text: "SF1." + base64url of deflated JSON.
const b64 = u => { let s = ''; for (const b of u) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const un64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
export async function toCode(build) {
  const raw = new TextEncoder().encode(JSON.stringify(encodeBuild(build)));
  return typeof CompressionStream === 'function' ? 'SF1.' + b64(await pipe(raw, new CompressionStream('deflate-raw'))) : 'SF0.' + b64(raw);
}
export async function fromCode(text) {
  const m = /SF([01])\.([\w-]+)/.exec(text.replace(/\s+/g, ''));
  if (!m || m[2].length > 400000) return null;
  try {
    let raw = un64(m[2]); if (m[1] === '1') raw = await pipe(raw, new DecompressionStream('deflate-raw'));
    if (raw.length > 2e6) return null;
    const b = decodeBuild(JSON.parse(new TextDecoder().decode(raw)));
    return b.parts.length ? b : null;
  } catch { return null; }
}
