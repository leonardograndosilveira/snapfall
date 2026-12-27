// A network of rigid nodes tied together by small elastic pads, solved exactly.
//
// The game uses it twice:
//  - inside a rigid group: nodes are bricks, pads are stud connections. Given
//    the load on every brick it finds how much of it each connection carries.
//  - across axles: nodes are whole bodies, pads are wheels, hinges and patches
//    of friction. Given the motion of every body it finds the joint forces.
//
// Each node has six unknowns (shift u, turn q). The matrix is symmetric and is
// factored once per shape of network with a sparse 6x6-block Cholesky
// factorisation in minimum-degree order, so repeated solves are cheap.

export class SpringNet {
  // a[i], b[i] = nodes tied by pad i; -1 means solid ground.
  constructor(n, a, b) {
    this.n = n;
    this.a = a; this.b = b;
    const adj = Array.from({ length: n }, () => new Set());
    for (let i = 0; i < a.length; i++) if (a[i] >= 0 && b[i] >= 0 && a[i] !== b[i]) { adj[a[i]].add(b[i]); adj[b[i]].add(a[i]); }
    // minimum-degree elimination order; the sets left at elimination are the
    // columns of the factor
    const order = this.order = new Int32Array(n), rank = this.rank = new Int32Array(n).fill(-1), cols = new Array(n);
    const buckets = [];
    const put = v => { const d = adj[v].size; (buckets[d] ||= new Set()).add(v); };
    const deg = new Int32Array(n);
    for (let v = 0; v < n; v++) { deg[v] = adj[v].size; put(v); }
    let low = 0;
    for (let k = 0; k < n; k++) {
      while (!buckets[low] || buckets[low].size === 0) low++;
      const v = buckets[low].values().next().value;
      buckets[low].delete(v);
      order[k] = v; rank[v] = k;
      const nb = cols[k] = [...adj[v]];
      for (const p of nb) { buckets[deg[p]].delete(p); adj[p].delete(v); }
      for (let i = 0; i < nb.length; i++) for (let j = i + 1; j < nb.length; j++) { adj[nb[i]].add(nb[j]); adj[nb[j]].add(nb[i]); }
      for (const p of nb) { deg[p] = adj[p].size; put(p); if (deg[p] < low) low = deg[p]; }
      adj[v] = null;
    }
    const ptr = this.ptr = new Int32Array(n + 1);
    for (let k = 0; k < n; k++) ptr[k + 1] = ptr[k] + cols[k].length;
    const row = this.row = new Int32Array(ptr[n]);
    for (let k = 0; k < n; k++) {
      const r = cols[k].map(v => rank[v]).sort((x, y) => x - y);
      for (let i = 0; i < r.length; i++) row[ptr[k] + i] = r[i];
    }
    this.D = new Float64Array(36 * n);
    this.L = new Float64Array(36 * ptr[n]);
    this.y = new Float64Array(6 * n);
  }

  begin(ridge = 0) {
    this.D.fill(0); this.L.fill(0);
    if (ridge) for (let k = 0; k < this.n; k++) for (let i = 0; i < 6; i++) this.D[36 * k + 7 * i] = ridge;
  }

  // Add pad i: stiffness F (3, along the axes) against shift and T (3x3, row
  // major) against turn, both at a point ra from node a and rb from node b.
  pad(i, F, T, rax, ray, raz, rbx, rby, rbz) {
    const a = this.a[i], b = this.b[i], D = this.D;
    if (a >= 0) gram(D, 36 * this.rank[a], 1, F, T, rax, ray, raz, rax, ray, raz);
    if (b >= 0) gram(D, 36 * this.rank[b], 1, F, T, rbx, rby, rbz, rbx, rby, rbz);
    if (a >= 0 && b >= 0) {
      const ka = this.rank[a], kb = this.rank[b];
      if (ka > kb) gram(this.L, 36 * this.find(ka, kb), -1, F, T, rax, ray, raz, rbx, rby, rbz);
      else gram(this.L, 36 * this.find(kb, ka), -1, F, T, rbx, rby, rbz, rax, ray, raz);
    }
  }

  // A pad straight to the ground that is not in the fixed pattern.
  padGround(node, F, T, rx, ry, rz) { gram(this.D, 36 * this.rank[node], 1, F, T, rx, ry, rz, rx, ry, rz); }

  // A spring to the ground along one direction t, at an arm r from the node.
  tie(node, w, rx, ry, rz, tx, ty, tz) {
    const D = this.D, o = 36 * this.rank[node], g = this._g ||= new Float64Array(6);
    g[0] = tx; g[1] = ty; g[2] = tz; g[3] = ry * tz - rz * ty; g[4] = rz * tx - rx * tz; g[5] = rx * ty - ry * tx;
    for (let i = 0; i < 6; i++) for (let j = 0; j <= i; j++) D[o + 6 * i + j] += w * g[i] * g[j];
  }

  // Friction on a contact of a node: stiffness w across the contact's normal n,
  // nothing along it. r = arm from the node to the contact.
  slide(node, w, rx, ry, rz, nx, ny, nz) {
    let ax = Math.abs(nx) < 0.6 ? 1 : 0, ay = ax ? 0 : 1;             // any direction well off the normal
    let tx = -ay * nz, ty = ax * nz, tz = ay * nx - ax * ny;          // n x a, up to sign
    const l = 1 / Math.hypot(tx, ty, tz); tx *= l; ty *= l; tz *= l;
    for (let k = 0; k < 2; k++) {
      this.tie(node, w, rx, ry, rz, tx, ty, tz);
      const ux = ny * tz - nz * ty, uy = nz * tx - nx * tz, uz = nx * ty - ny * tx;
      tx = ux; ty = uy; tz = uz;
    }
  }

  find(r, c) {
    let lo = this.ptr[c], hi = this.ptr[c + 1] - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.row[m] < r) lo = m + 1; else hi = m; }
    return lo;
  }

  factor() {
    const { n, ptr, row, D, L } = this;
    for (let k = 0; k < n; k++) {
      const dk = 36 * k;
      chol6(D, dk);
      const s = ptr[k], e = ptr[k + 1];
      for (let i = s; i < e; i++) solveRight(L, 36 * i, D, dk);
      for (let j = s; j < e; j++) {
        const c = row[j];
        mulSub(D, 36 * c, L, 36 * j, L, 36 * j);
        let p = ptr[c];
        for (let i = j + 1; i < e; i++) {
          const r = row[i];
          while (row[p] !== r) p++;
          mulSub(L, 36 * p, L, 36 * i, L, 36 * j);
        }
      }
    }
  }

  // Solve for x given load f (6 per node, node order).
  solve(f, x) {
    const { n, ptr, row, D, L, y, order } = this;
    for (let k = 0; k < n; k++) { const v = 6 * order[k], o = 6 * k; for (let i = 0; i < 6; i++) y[o + i] = f[v + i]; }
    for (let k = 0; k < n; k++) {
      const o = 6 * k, d = 36 * k;
      for (let i = 0; i < 6; i++) {
        let s = y[o + i];
        for (let j = 0; j < i; j++) s -= D[d + 6 * i + j] * y[o + j];
        y[o + i] = s * D[d + 7 * i];
      }
      const y0 = y[o], y1 = y[o + 1], y2 = y[o + 2], y3 = y[o + 3], y4 = y[o + 4], y5 = y[o + 5];
      for (let p = ptr[k]; p < ptr[k + 1]; p++) {
        let l = 36 * p; const q = 6 * row[p];
        for (let i = 0; i < 6; i++, l += 6)
          y[q + i] -= L[l] * y0 + L[l + 1] * y1 + L[l + 2] * y2 + L[l + 3] * y3 + L[l + 4] * y4 + L[l + 5] * y5;
      }
    }
    for (let k = n - 1; k >= 0; k--) {
      const o = 6 * k, d = 36 * k;
      for (let p = ptr[k]; p < ptr[k + 1]; p++) {
        const l = 36 * p, q = 6 * row[p];
        const y0 = y[q], y1 = y[q + 1], y2 = y[q + 2], y3 = y[q + 3], y4 = y[q + 4], y5 = y[q + 5];
        for (let i = 0; i < 6; i++)
          y[o + i] -= L[l + i] * y0 + L[l + 6 + i] * y1 + L[l + 12 + i] * y2 + L[l + 18 + i] * y3 + L[l + 24 + i] * y4 + L[l + 30 + i] * y5;
      }
      for (let i = 5; i >= 0; i--) {
        let s = y[o + i];
        for (let j = i + 1; j < 6; j++) s -= D[d + 6 * j + i] * y[o + j];
        y[o + i] = s * D[d + 7 * i];
      }
    }
    for (let k = 0; k < n; k++) { const v = 6 * order[k], o = 6 * k; for (let i = 0; i < 6; i++) x[v + i] = y[o + i]; }
  }
}

// out += s * Gi' * diag(F, T) * Gj, where Gj maps (u, q) of a node to the shift
// and turn felt at an offset r from it: shift = u + q x r, turn = q.
function gram(out, o, s, F, T, xi, yi, zi, xj, yj, zj) {
  const f0 = s * F[0], f1 = s * F[1], f2 = s * F[2];
  out[o] += f0; out[o + 7] += f1; out[o + 14] += f2;
  // shift rows, turn columns: F * (q x rj)
  out[o + 4] += f0 * zj; out[o + 5] -= f0 * yj;
  out[o + 9] -= f1 * zj; out[o + 11] += f1 * xj;
  out[o + 15] += f2 * yj; out[o + 16] -= f2 * xj;
  // turn rows, shift columns
  out[o + 24] += f0 * zi; out[o + 30] -= f0 * yi;
  out[o + 19] -= f1 * zi; out[o + 31] += f1 * xi;
  out[o + 20] += f2 * yi; out[o + 26] -= f2 * xi;
  // turn rows, turn columns
  out[o + 21] += f1 * zi * zj + f2 * yi * yj + s * T[0];
  out[o + 22] += -f2 * yi * xj + s * T[1];
  out[o + 23] += -f1 * zi * xj + s * T[2];
  out[o + 27] += -f2 * xi * yj + s * T[3];
  out[o + 28] += f0 * zi * zj + f2 * xi * xj + s * T[4];
  out[o + 29] += -f0 * zi * yj + s * T[5];
  out[o + 33] += -f1 * xi * zj + s * T[6];
  out[o + 34] += -f0 * yi * zj + s * T[7];
  out[o + 35] += f0 * yi * yj + f1 * xi * xj + s * T[8];
}

// In place Cholesky of a 6x6 block; the diagonal is stored inverted.
function chol6(A, o) {
  for (let j = 0; j < 6; j++) {
    const oj = o + 6 * j;
    let d = A[oj + j];
    for (let k = 0; k < j; k++) d -= A[oj + k] * A[oj + k];
    d = 1 / Math.sqrt(d > 1e-12 ? d : 1e-12);
    A[oj + j] = d;
    for (let i = j + 1; i < 6; i++) {
      const oi = o + 6 * i;
      let s = A[oi + j];
      for (let k = 0; k < j; k++) s -= A[oi + k] * A[oj + k];
      A[oi + j] = s * d;
    }
  }
}
// B <- B * L^-T
function solveRight(B, b, L, l) {
  for (let i = 0; i < 6; i++) {
    const r = b + 6 * i;
    for (let j = 0; j < 6; j++) {
      const lj = l + 6 * j;
      let s = B[r + j];
      for (let k = 0; k < j; k++) s -= B[r + k] * L[lj + k];
      B[r + j] = s * L[lj + j];
    }
  }
}
// C <- C - A * B'
function mulSub(C, c, A, a, B, b) {
  for (let i = 0; i < 6; i++) {
    const p = a + 6 * i, a0 = A[p], a1 = A[p + 1], a2 = A[p + 2], a3 = A[p + 3], a4 = A[p + 4], a5 = A[p + 5];
    for (let j = 0, q = b, r = c + 6 * i; j < 6; j++, q += 6, r++)
      C[r] -= a0 * B[q] + a1 * B[q + 1] + a2 * B[q + 2] + a3 * B[q + 3] + a4 * B[q + 4] + a5 * B[q + 5];
  }
}
