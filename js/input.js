// Turns raw mouse, pen and touch events into a few plain gestures:
//   tap, hold (long press, or a right click), tool drag (when the active tool
//   wants it), orbit, pan, zoom. `hold` may answer 'done' (that was all) or
//   'tool' (what follows is a tool drag).
export function gestures(canvas, rig, tool) {
  const pts = new Map();
  let mode = '', at = null, start = null, pair = null, timer = 0, rest = 0, strayed = false, right = false;
  const pos = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top, touch: e.pointerType !== 'mouse', shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, t: e.timeStamp }; };
  const spread = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y), a: Math.atan2(b.y - a.y, b.x - a.x) }; };

  canvas.addEventListener('pointerdown', e => {
    const p = pos(e); pts.set(e.pointerId, p);
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    if (pts.size === 1) {
      start = at = p; strayed = false; right = e.button === 2; clearTimeout(rest);
      if (e.button === 1 || right) mode = right && !p.shift ? 'orbit' : 'pan';
      else if (p.touch && tool.patient()) {
        // this finger may be the first of two: hold back until it moves or stays
        mode = 'wait'; clearTimeout(timer); timer = setTimeout(() => { if (mode === 'wait') mode = tool.down(start) ? 'tool' : 'maybe'; }, 150);
      } else {
        mode = tool.down(p) ? 'tool' : 'maybe';
        if (p.touch) rest = setTimeout(() => { if (!strayed && (mode === 'maybe' || mode === 'tool')) mode = tool.hold(start) || mode; }, 420);
      }
    } else {
      clearTimeout(rest);
      if (mode === 'tool') tool.cancel();
      if (pts.size === 2) { mode = 'pinch'; pair = spread(); } else mode = 'dead';
    }
  });
  canvas.addEventListener('pointermove', e => {
    const p = pos(e);
    if (!pts.has(e.pointerId)) { if (!p.touch) tool.hover(p); return; }
    pts.set(e.pointerId, p);
    if (Math.hypot(p.x - start.x, p.y - start.y) > (p.touch ? 9 : 10)) strayed = true;
    if (mode === 'pinch') {
      const q = spread();
      if (pair.d > 10 && q.d > 10) rig.zoom(pair.d / q.d);
      rig.pan(q.x - pair.x, q.y - pair.y, canvas.clientHeight);
      let turn = q.a - pair.a; if (turn > Math.PI) turn -= 2 * Math.PI; if (turn < -Math.PI) turn += 2 * Math.PI;
      if (Math.abs(turn) < 0.5) rig.goal.yaw += turn;
      pair = q; return;
    }
    if (mode === 'wait' && Math.hypot(p.x - start.x, p.y - start.y) > 9) mode = tool.down(start) ? 'tool' : 'maybe';
    if (mode === 'maybe' && Math.hypot(p.x - start.x, p.y - start.y) > (p.touch ? 9 : 10)) { mode = 'orbit'; at = p; return; }
    if (mode === 'orbit') { if (p.shift && !right) rig.pan(p.x - at.x, p.y - at.y, canvas.clientHeight); else rig.orbit(p.x - at.x, p.y - at.y); }
    if (mode === 'pan') rig.pan(p.x - at.x, p.y - at.y, canvas.clientHeight);
    if (mode === 'tool') tool.drag(p, Math.hypot(p.x - start.x, p.y - start.y));
    at = p;
  });
  const end = (e, lost) => {
    if (!pts.has(e.pointerId)) return;
    const p = pos(e); pts.delete(e.pointerId); clearTimeout(rest);
    if (right && !strayed && !lost && pts.size === 0 && (mode === 'pan' || mode === 'orbit')) tool.hold(p);
    if (lost) { if (mode === 'tool') tool.cancel(); }
    else if (mode === 'maybe' || mode === 'wait') tool.tap(p.touch ? p : { ...p, x: start.x, y: start.y });      // a click counts where the button went down
    else if (mode === 'tool') tool.up(p, strayed);
    const turned = mode === 'orbit' || mode === 'pan';
    if (pts.size === 0) { mode = ''; if (!p.touch && !lost) tool.hover(p, turned); } else mode = 'dead';
  };
  canvas.addEventListener('pointerup', e => end(e, false));
  canvas.addEventListener('pointercancel', e => end(e, true));
  canvas.addEventListener('pointerleave', e => { if (!pts.size) tool.leave(); });
  canvas.addEventListener('contextmenu', e => e.preventDefault());
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaY;
    rig.zoom(Math.exp(Math.max(-120, Math.min(120, d)) * (e.ctrlKey ? 0.009 : 0.0016)));
  }, { passive: false });
  return { busy: () => pts.size > 0 };
}
