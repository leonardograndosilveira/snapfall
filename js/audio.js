// All sounds are synthesised: plastic clicks, knocks, a cannon, a rumble.
let ctx = null, out = null, noise = null, muted = false, last = 0, rumble = null;

export function unlock() {                                  // must first run inside a tap or key press
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const A = window.AudioContext || window.webkitAudioContext;
  if (!A) return;
  try {
    ctx = new A();
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 5;
    out = ctx.createGain(); out.gain.value = 0.9; out.connect(comp); comp.connect(ctx.destination);
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  } catch { ctx = null; }
}
export const setMuted = m => { muted = m; if (m) quake(0); };
export const isMuted = () => muted;
const ready = () => ctx && ctx.state === 'running' && !muted;

function hiss(t, freq, q, gain, len) {
  const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  s.buffer = noise; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(1e-4, t + len);
  s.connect(f); f.connect(g); g.connect(out); s.start(t, Math.random() * 0.8, len + 0.02);
}
function ping(t, f0, f1, gain, len, type = 'sine') {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + len);
  g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(1e-4, t + len);
  o.connect(g); g.connect(out); o.start(t); o.stop(t + len + 0.02);
}

// The snap of studs going home: a light touch, then the click.
export function snap(size = 1) {
  if (!ready()) return;
  const t = ctx.currentTime + 0.002, k = Math.pow(Math.max(0.3, size), -0.22), v = 0.94 + Math.random() * 0.12;
  hiss(t, 5200 * k * v, 1.4, 0.16, 0.012);
  hiss(t + 0.022, 3300 * k * v, 2.2, 0.75, 0.022);
  ping(t + 0.022, 1750 * k * v, 1150 * k, 0.26, 0.045);
  ping(t + 0.022, 420 * k * v, 210 * k, 0.4, 0.055);
}
export function unsnap() {
  if (!ready()) return;
  const t = ctx.currentTime + 0.002, v = 0.93 + Math.random() * 0.14;
  hiss(t, 2500 * v, 2, 0.5, 0.025); ping(t, 900 * v, 1500 * v, 0.14, 0.035);
}
export function deny() { if (ready()) { const t = ctx.currentTime; ping(t, 190, 150, 0.22, 0.09, 'triangle'); } }
export function tick() { if (ready()) hiss(ctx.currentTime, 4200, 3, 0.18, 0.01); }

// Connections tearing apart: a crackle whose length follows the count.
export function crack(n) {
  if (!ready()) return;
  const t = ctx.currentTime, k = Math.min(9, 1 + Math.round(Math.sqrt(n) * 1.4));
  for (let i = 0; i < k; i++) {
    const s = t + i * (0.008 + Math.random() * 0.02), v = 0.75 + Math.random() * 0.6;
    hiss(s, 2700 * v, 1.8, 0.5 / Math.sqrt(k) + 0.1, 0.03); ping(s, 1000 * v, 520 * v, 0.2 / Math.sqrt(k) + 0.03, 0.05);
  }
}
// Something hits something, force in newtons.
export function knock(force, hard = false) {
  if (!ready()) return;
  const t = ctx.currentTime;
  if (t - last < 0.018) return;
  last = t;
  const g = Math.min(0.55, 0.05 * Math.pow(force, 0.6)), v = 0.8 + Math.random() * 0.45;
  hiss(t, (hard ? 3800 : 1900) * v, 1.3, g, 0.03); ping(t, (hard ? 760 : 330) * v, (hard ? 620 : 170) * v, g * 0.9, hard ? 0.14 : 0.07);
}
export function cannon() {
  if (!ready()) return;
  const t = ctx.currentTime; ping(t, 170, 42, 0.95, 0.24); hiss(t, 700, 0.7, 0.8, 0.12); hiss(t + 0.02, 260, 0.6, 0.5, 0.3);
}
export function quake(level) {
  if (!ctx) return;
  if (level > 0 && ready() && !rumble) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(), l = ctx.createOscillator(), lg = ctx.createGain();
    s.buffer = noise; s.loop = true; f.type = 'lowpass'; f.frequency.value = 95; g.gain.value = 0; l.frequency.value = 5.3; lg.gain.value = 0.3;
    l.connect(lg); lg.connect(g.gain); s.connect(f); f.connect(g); g.connect(out); s.start(); l.start();
    rumble = { s, g, l };
  }
  if (!rumble) return;
  rumble.g.gain.setTargetAtTime(level * 1.5, ctx.currentTime, 0.12);
  if (!level) { const r = rumble; rumble = null; r.s.stop(ctx.currentTime + 0.7); r.l.stop(ctx.currentTime + 0.7); }
}
