/* ------------------------------------------------------------------
   mesh.js -- procedural primitives, detailed props and the car
   vertex format: position(3) normal(3) colour(3), indexed uint16
   vertex colours are authored in sRGB-ish space (converted in shaders)
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const M = DD.M;

  function Mesh() { this.pos = []; this.nrm = []; this.col = []; this.idx = []; }
  Mesh.prototype.vertex = function (p, n, c) {
    this.pos.push(p.x, p.y, p.z);
    this.nrm.push(n.x, n.y, n.z);
    this.col.push(c[0], c[1], c[2]);
    return (this.pos.length / 3) - 1;
  };
  Mesh.prototype.add = function (other, xf) {
    const base = this.pos.length / 3;
    for (let i = 0; i < other.pos.length; i += 3) {
      let p = M.v3(other.pos[i], other.pos[i + 1], other.pos[i + 2]);
      let n = M.v3(other.nrm[i], other.nrm[i + 1], other.nrm[i + 2]);
      if (xf) { p = xf(p); n = M.norm(M.sub(xf(M.add(p, n)), xf(p))); }
      this.pos.push(p.x, p.y, p.z);
      this.nrm.push(n.x, n.y, n.z);
      this.col.push(other.col[i], other.col[i + 1], other.col[i + 2]);
    }
    for (let i = 0; i < other.idx.length; i++) this.idx.push(other.idx[i] + base);
    return this;
  };
  Mesh.prototype.build = function () {
    const vc = this.pos.length / 3;
    const data = new Float32Array(vc * 9);
    for (let i = 0; i < vc; i++) {
      data[i * 9]     = this.pos[i * 3];
      data[i * 9 + 1] = this.pos[i * 3 + 1];
      data[i * 9 + 2] = this.pos[i * 3 + 2];
      data[i * 9 + 3] = this.nrm[i * 3];
      data[i * 9 + 4] = this.nrm[i * 3 + 1];
      data[i * 9 + 5] = this.nrm[i * 3 + 2];
      data[i * 9 + 6] = this.col[i * 3];
      data[i * 9 + 7] = this.col[i * 3 + 1];
      data[i * 9 + 8] = this.col[i * 3 + 2];
    }
    return { data: data, index: new Uint16Array(this.idx), count: this.idx.length };
  };

  function colMix(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function colMul(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

  // ---------------- generic grid helpers ----------------------------
  // pts[r][c]: rows along the length, columns closed around (wrapped).
  // smooth normals are derived from neighbours and oriented outwards
  // from `center` (or follow a hint vector).
  function addSmoothGrid(m, pts, colFn, center) {
    const R = pts.length, C = pts[0].length;
    const nrm = [];
    let cx = 0, cy = 0, cz = 0, cnt = 0;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      const p = pts[r][c]; cx += p.x; cy += p.y; cz += p.z; cnt++;
    }
    const ctr = center || M.v3(cx / cnt, cy / cnt, cz / cnt);
    let outward = 0;
    const grid = [];
    for (let r = 0; r < R; r++) {
      const row = [];
      for (let c = 0; c < C; c++) {
        const pL = pts[r][(c - 1 + C) % C], pR = pts[r][(c + 1) % C];
        const pD = pts[Math.max(0, r - 1)][c], pU = pts[Math.min(R - 1, r + 1)][c];
        let n = M.cross(M.sub(pR, pL), M.sub(pU, pD));
        if (M.len(n) < 1e-9) n = M.sub(pts[r][c], ctr);
        if (r === 0) n = M.add(n, M.sub(pts[r][c], pts[r + 1][c]));
        if (r === R - 1) n = M.add(n, M.sub(pts[r][c], pts[r - 1][c]));
        n = M.norm(n);
        row.push(n);
        outward += M.dot(n, M.sub(pts[r][c], ctr));
      }
      grid.push(row);
    }
    const sgn = outward < 0 ? -1 : 1;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) grid[r][c] = M.mul(grid[r][c], sgn);

    const base = m.pos.length / 3;
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      const p = pts[r][c], n = grid[r][c];
      const col = colFn ? colFn(r, c, p, n) : [1, 1, 1];
      m.vertex(p, n, col);
    }
    for (let r = 0; r < R - 1; r++) {
      for (let c = 0; c < C; c++) {
        const c1 = (c + 1) % C;
        const a = base + r * C + c, b = base + r * C + c1;
        const d = base + (r + 1) * C + c, e = base + (r + 1) * C + c1;
        // orient each quad so its geometric normal agrees with the smooth normals
        const pa = pts[r][c], pb = pts[r][c1], pd = pts[r + 1][c];
        const fn = M.cross(M.sub(pb, pa), M.sub(pd, pa));
        const nn = M.add(M.add(grid[r][c], grid[r][c1]), grid[r + 1][c]);
        if (M.dot(fn, nn) >= 0) m.idx.push(a, b, d, b, e, d);
        else m.idx.push(a, d, b, b, d, e);
      }
    }
  }

  // flat-shaded grid (for foliage clumps, rocks, fronds)
  function addFlatGrid(m, pts, colFn, center, wrapC) {
    const R = pts.length, C = pts[0].length;
    const ctr = center || M.v3(0, 0, 0);
    function put(p, n, c) { m.vertex(p, n, c); }
    const lim = wrapC ? C : C - 1;
    for (let r = 0; r < R - 1; r++) {
      for (let c = 0; c < lim; c++) {
        const c1 = (c + 1) % C;
        const a = pts[r][c], b = pts[r][c1], d = pts[r + 1][c], e = pts[r + 1][c1];
        const tri = function (p, q, s) {
          let fn = M.cross(M.sub(q, p), M.sub(s, p));
          const l = M.len(fn);
          if (l < 1e-9) return;
          fn = M.mul(fn, 1 / l);
          const mid = M.v3((p.x + q.x + s.x) / 3, (p.y + q.y + s.y) / 3, (p.z + q.z + s.z) / 3);
          if (M.dot(fn, M.sub(mid, ctr)) < 0) {
            fn = M.mul(fn, -1);
            const t = q; q = s; s = t;
          }
          const col = colFn(fn, mid, r, c);
          const i0 = m.vertex(p, fn, col);
          m.vertex(q, fn, col); m.vertex(s, fn, col);
          m.idx.push(i0, i0 + 1, i0 + 2);
        };
        if (M.len(M.sub(b, a)) + M.len(M.sub(e, a)) > 1e-6) tri(a, b, e);
        if (M.len(M.sub(d, a)) + M.len(M.sub(e, b)) > 1e-6) tri(a, e, d);
      }
    }
  }

  // ---------------- primitives --------------------------------------
  function cylinder(r0, r1, h, seg, col, y0, capTop) {
    const m = new Mesh();
    y0 = y0 || 0;
    for (let i = 0; i <= seg; i++) {
      const a = i / seg * M.TAU;
      const ca = Math.cos(a), sa = Math.sin(a);
      const dr = r1 - r0;
      const n = M.norm(M.v3(ca * h, dr, sa * h));
      m.vertex(M.v3(ca * r0, y0, sa * r0), n, col);
      m.vertex(M.v3(ca * r1, y0 + h, sa * r1), n, col);
    }
    for (let i = 0; i < seg; i++) {
      const a = i * 2;
      m.idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    if (capTop && r1 > 0.001) {
      const c = m.vertex(M.v3(0, y0 + h, 0), M.v3(0, 1, 0), col);
      const start = m.vertex(M.v3(r1, y0 + h, 0), M.v3(0, 1, 0), col);
      let prev = start;
      for (let i = 1; i <= seg; i++) {
        const a = i / seg * M.TAU;
        const cur = m.vertex(M.v3(Math.cos(a) * r1, y0 + h, Math.sin(a) * r1), M.v3(0, 1, 0), col);
        m.idx.push(c, cur, prev);
        prev = cur;
      }
    }
    return m;
  }

  function sphere(r, seg, rings, col, sy) {
    const m = new Mesh();
    sy = sy === undefined ? 1 : sy;
    const grid = [];
    for (let y = 0; y <= rings; y++) {
      const v = y / rings;
      const phi = v * M.PI;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      const row = [];
      for (let x = 0; x <= seg; x++) {
        const a = x / seg * M.TAU;
        const n = M.v3(sp * Math.cos(a), cp, sp * Math.sin(a));
        const p = M.v3(n.x * r, n.y * r * sy, n.z * r);
        row.push(m.vertex(p, n, col));
      }
      grid.push(row);
    }
    for (let y = 0; y < rings; y++) {
      for (let x = 0; x < seg; x++) {
        const a = grid[y][x], b = grid[y][x + 1], c = grid[y + 1][x], d = grid[y + 1][x + 1];
        if (y !== 0) m.idx.push(a, b, c);
        if (y !== rings - 1) m.idx.push(b, d, c);
      }
    }
    return m;
  }

  function box(w, h, d, col, cx, cy, cz) {
    const m = new Mesh();
    const hw = w / 2, hh = h / 2, hd = d / 2;
    const faces = [
      { n: [1, 0, 0], v: [[hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd], [hw, -hh, hd]] },
      { n: [-1, 0, 0], v: [[-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd], [-hw, -hh, -hd]] },
      { n: [0, 1, 0], v: [[-hw, hh, -hd], [-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd]] },
      { n: [0, -1, 0], v: [[-hw, -hh, hd], [-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd]] },
      { n: [0, 0, 1], v: [[-hw, -hh, hd], [hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd]] },
      { n: [0, 0, -1], v: [[hw, -hh, -hd], [-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd]] }
    ];
    for (const f of faces) {
      const n = M.v3(f.n[0], f.n[1], f.n[2]);
      const b = m.vertex(M.v3(f.v[0][0] + cx, f.v[0][1] + cy, f.v[0][2] + cz), n, col);
      for (let i = 1; i < 3; i++) {
        m.vertex(M.v3(f.v[i][0] + cx, f.v[i][1] + cy, f.v[i][2] + cz), n, col);
      }
      const d2 = m.vertex(M.v3(f.v[3][0] + cx, f.v[3][1] + cy, f.v[3][2] + cz), n, col);
      m.idx.push(b, b + 1, b + 2, b, b + 2, d2);
    }
    return m;
  }

  // organic blob: noise-displaced sphere, delivered as a flat-shaded grid
  function blobPts(r, seg, rings, amp, freq, seed, sy) {
    sy = sy === undefined ? 1 : sy;
    const pts = [];
    for (let y = 0; y <= rings; y++) {
      const phi = y / rings * Math.PI;
      const sp = Math.sin(phi), cp = Math.cos(phi);
      const row = [];
      for (let c = 0; c < seg; c++) {
        const a = c / seg * M.TAU;
        const dx = sp * Math.cos(a), dy = cp, dz = sp * Math.sin(a);
        const n1 = M.vnoise2(dx * freq + seed * 1.31 + dy * 0.8, dz * freq - seed * 0.77 + dy * 1.2);
        const n2 = M.vnoise2(dy * freq * 1.9 - seed * 0.41, (dx - dz) * freq * 1.3 + seed);
        const k = 1 + amp * ((n1 * 0.62 + n2 * 0.38) - 0.5) * 2;
        const rr = r * k;
        row.push(M.v3(dx * rr * (sp < 1e-5 ? 0.015 : 1), dy * rr * sy, dz * rr * (sp < 1e-5 ? 0.015 : 1)));
      }
      pts.push(row);
    }
    return pts;
  }

  // curved tube swept along a polyline; colFn(t, angle, r, c)
  function tubePts(path, radii, seg, ribs, ribAmp) {
    const pts = [];
    const n = path.length;
    let N = null;
    for (let i = 0; i < n; i++) {
      const p0 = path[Math.max(0, i - 1)], p1 = path[Math.min(n - 1, i + 1)];
      let t = M.norm(M.sub(p1, p0));
      if (M.len(t) < 1e-6) t = M.v3(0, 1, 0);
      if (!N) {
        const ref = Math.abs(t.y) > 0.92 ? M.v3(1, 0, 0) : M.v3(0, 1, 0);
        N = M.norm(M.cross(M.cross(t, ref), t));
      } else {
        N = M.norm(M.sub(N, M.mul(t, M.dot(N, t))));
        if (M.len(N) < 1e-5) N = M.v3(1, 0, 0);
      }
      const B = M.norm(M.cross(t, N));
      const row = [];
      const rad = radii[Math.min(i, radii.length - 1)];
      for (let c = 0; c < seg; c++) {
        const a = c / seg * M.TAU;
        let k = 1;
        if (ribs) k = 1 + ribAmp * Math.cos(ribs * a);
        const rr = rad * k;
        row.push(M.v3(path[i][0] + (N.x * Math.cos(a) + B.x * Math.sin(a)) * rr,
                      path[i][1] + (N.y * Math.cos(a) + B.y * Math.sin(a)) * rr,
                      path[i][2] + (N.z * Math.cos(a) + B.z * Math.sin(a)) * rr));
      }
      pts.push(row);
    }
    return pts;
  }
  function addTube(m, path, radii, seg, colFn, center, ribs, ribAmp) {
    const pts = tubePts(path, radii, seg, ribs, ribAmp || 0);
    const R = pts.length;
    const ctr = center || M.v3(path[0][0], path[0][1], path[0][2]);
    addSmoothGrid(m, pts, function (r, c, p, n) {
      return colFn(r / (R - 1), c / seg * M.TAU, r, c, p, n);
    }, ctr);
  }

  // ---------------- prop meshes -------------------------------------
  // spruce / pine: tapered trunk + layered jagged needle skirts
  function makePine() {
    const m = new Mesh();
    const barkA = [0.22, 0.15, 0.10], barkB = [0.34, 0.24, 0.15];
    addTube(m, [[0, 0, 0], [0.04, 1.5, 0.02], [-0.03, 3.2, 0], [0.02, 5.2, 0], [0, 7.4, 0]],
      [0.30, 0.22, 0.15, 0.09, 0.03], 7,
      function (t) { return colMix(barkA, barkB, t); });

    const dark = [0.17, 0.31, 0.18], mid = [0.25, 0.44, 0.22], tip = [0.37, 0.55, 0.26];
    const tiers = 6;
    for (let t = 0; t < tiers; t++) {
      const f = t / (tiers - 1);
      const y0 = 1.55 + t * 1.02 + (t === tiers - 1 ? 0.15 : 0);
      const Rt = 2.75 - f * 1.72;
      const Ht = 2.65 - f * 0.95 + (t === tiers - 1 ? 0.9 : 0);
      const lobes = t < 2 ? 10 : (t < 4 ? 9 : 7);
      const seed = t * 3.7 + 1.3;
      const ox = Math.sin(seed) * 0.10, oz = Math.cos(seed * 1.7) * 0.10;
      const n = lobes * 2;
      const apex = M.v3(ox * 0.4, y0 + Ht, oz * 0.4);
      const ring = function (rad, yBase, drop) {
        const row = [];
        for (let k = 0; k < n; k++) {
          const a = k / n * M.TAU + seed * 0.4;
          const isTip = (k & 1) === 1;
          const jit = 1 + (M.vnoise2(Math.cos(a) * 2.3 + seed, Math.sin(a) * 2.3 - seed) - 0.5) * 0.34;
          const rr = rad * (isTip ? 0.68 : 1.0) * jit;
          const yy = yBase - drop * (isTip ? 0.05 : 1.0) * (0.8 + 0.4 * M.vnoise2(seed, k * 0.7));
          row.push(M.v3(ox + Math.cos(a) * rr, yy, oz + Math.sin(a) * rr));
        }
        return row;
      };
      const top = [];
      for (let k = 0; k < n; k++) top.push(apex);
      const shoulder = ring(Rt * 0.60, y0 + Ht * 0.40, 0.05);
      const rim = ring(Rt, y0, 0.44);
      const under = ring(Rt * 0.30, y0 - 0.10, 0.12);
      const ctr = M.v3(ox, y0 + Ht * 0.3, oz);
      addFlatGrid(m, [top, shoulder, rim, under], function (fn, mid, r, c) {
        const hv = (mid.y - y0) / Ht;
        const up = Math.max(0, fn.y);
        const nz = M.vnoise2(mid.x * 1.9 + seed, mid.z * 1.9 - t);
        let col = colMix(dark, mid, M.clamp(hv * 0.7 + nz * 0.5, 0, 1));
        col = colMix(col, tip, M.clamp(0.20 + up * 0.5 + (nz - 0.5) * 0.5, 0, 1) * (r === 1 ? 0.95 : 0.55));
        if (r >= 2) col = colMul(col, 0.78);
        if (r >= 3) col = colMul(col, 0.70);
        return col;
      }, ctr, true);
    }
    return m.build();
  }

  // broadleaf: bent trunk with limbs carrying several irregular clumps
  function makeBroadleaf() {
    const m = new Mesh();
    const barkA = [0.23, 0.17, 0.12], barkB = [0.36, 0.29, 0.21];
    addTube(m, [[0, 0, 0], [0.06, 1.3, 0.03], [-0.05, 2.5, 0], [0.03, 3.7, -0.02]],
      [0.38, 0.27, 0.20, 0.15], 7, function (t) { return colMix(barkA, barkB, t); });
    const limbs = [
      [[0.0, 2.8, 0.0], [0.65, 3.6, 0.25], [1.25, 4.35, 0.35]],
      [[0.0, 2.9, 0.0], [-0.6, 3.7, -0.2], [-1.15, 4.45, -0.3]],
      [[0.0, 3.0, 0.0], [0.15, 3.9, -0.6], [0.3, 4.5, -1.1]],
      [[0.0, 3.1, 0.0], [-0.1, 3.9, 0.65], [-0.25, 4.5, 1.15]]
    ];
    for (const l of limbs) {
      addTube(m, l, [0.13, 0.09, 0.05], 5, function (t) { return colMix(barkA, barkB, 0.4 + t * 0.4); });
    }
    const blobs = [
      [0.0, 5.25, 0.0, 2.0, 0.86, 0.30, 7.1, 1.1],
      [1.40, 4.45, 0.38, 1.50, 0.82, 0.36, 9.2, 2.3],
      [-1.32, 4.55, -0.30, 1.48, 0.88, 0.34, 8.3, 4.1],
      [0.35, 4.50, -1.15, 1.36, 0.80, 0.36, 10.4, 3.3],
      [-0.30, 4.45, 1.15, 1.40, 0.84, 0.34, 9.7, 5.8],
      [0.72, 6.02, 0.25, 1.28, 0.78, 0.38, 11.2, 6.4],
      [-0.68, 5.85, -0.38, 1.25, 0.80, 0.38, 10.8, 7.9]
    ];
    const lo = [0.15, 0.30, 0.12], midC = [0.25, 0.42, 0.18], hi = [0.39, 0.54, 0.24];
    for (const b of blobs) {
      const pts = blobPts(1, 8, 5, b[5], 1.45, b[6], b[4]);
      const ctr = M.v3(0, 0, 0);
      const shifted = pts.map(function (row) {
        return row.map(function (p) { return M.v3(p.x * b[3] + b[0], p.y * b[3] + b[1], p.z * b[3] + b[2]); });
      });
      addFlatGrid(m, shifted, function (fn, mid) {
        const hn = M.clamp((mid.y - b[1]) / (b[3] * b[4]) * 0.55 + 0.5, 0, 1);
        const nz = M.vnoise2(mid.x * 2.6 + b[6], mid.z * 2.6 - b[6]);
        const up = M.clamp(fn.y * 0.5 + 0.5, 0, 1);
        let col = colMix(lo, midC, M.clamp(hn * 0.8 + nz * 0.4, 0, 1));
        col = colMix(col, hi, M.clamp(up * 0.55 + nz * 0.45 - 0.15, 0, 1) * (0.55 + b[5]));
        return col;
      }, ctr, true);
    }
    return m.build();
  }

  // palm: ringed curving trunk, arched V-folded fronds, coconut cluster
  function makePalm() {
    const m = new Mesh();
    const path = [], radii = [];
    for (let i = 0; i <= 9; i++) {
      const t = i / 9;
      path.push([Math.sin(t * 2.0) * 0.62 * t + Math.sin(t * 5.0) * 0.03, t * 7.1, Math.sin(t * 2.7 + 0.5) * 0.16 * t]);
      radii.push(0.31 - 0.13 * t + (i === 0 ? 0.05 : 0));
    }
    addTube(m, path, radii, 8, function (t, a, r) {
      const ring = (r & 1) ? 0.0 : 1.0;
      const c = colMix([0.29, 0.22, 0.15], [0.43, 0.35, 0.24], 0.35 + 0.4 * M.vnoise2(r * 0.9, a * 0.5));
      return colMul(c, 0.84 + 0.16 * ring + 0.10 * Math.cos(a * 2));
    });
    const top = path[path.length - 1];
    const crown = M.v3(top[0], top[1], top[2]);
    // coconuts
    for (let i = 0; i < 3; i++) {
      const a = i / 3 * M.TAU + 0.4;
      m.add(sphere(0.19, 6, 4, [0.25, 0.17, 0.09]),
        function (p) { return M.v3(p.x + crown.x + Math.cos(a) * 0.24, p.y + crown.y - 0.22, p.z + crown.z + Math.sin(a) * 0.24); });
    }
    // fronds
    const FR = 11, SEG = 6;
    const fDark = [0.14, 0.31, 0.13], fMid = [0.25, 0.45, 0.18], fTip = [0.42, 0.60, 0.26];
    for (let fi = 0; fi < FR; fi++) {
      const a = fi / FR * M.TAU + (fi % 2) * 0.16 + 0.2;
      const L = 3.7 + ((fi * 37) % 7) * 0.11;
      const lift = 0.95 + ((fi * 13) % 5) * 0.08;
      const droop = 1.0 + ((fi * 17) % 4) * 0.12;
      const rows = [];
      for (let s = 0; s <= SEG; s++) {
        const u = s / SEG;
        const along = u * L;
        const yC = 0.25 + Math.sin(u * 2.05) * lift - u * u * droop * 1.55;
        const halfW = 0.62 * Math.pow(Math.max(0, Math.sin(Math.min(1, u * 1.04) * Math.PI * 0.94 + 0.06)), 0.72) * (1 - u * 0.30);
        const yE = yC - halfW * 0.42 - u * u * 0.35;
        rows.push([
          M.v3(-halfW, yE, along),
          M.v3(0, yC, along),
          M.v3(halfW, yE, along)
        ]);
      }
      const ca = Math.cos(a), sa = Math.sin(a);
      const world = rows.map(function (row) {
        return row.map(function (p) {
          return M.v3(crown.x + p.x * ca - p.z * sa, crown.y + p.y, crown.z + p.x * sa + p.z * ca);
        });
      });
      // upper surface
      addFlatGrid(m, world, function (fn, mid, r, c) {
        const u = r / (SEG - 1);
        const nz = M.vnoise2(mid.x * 2.1 + fi, mid.z * 2.1 + fi * 0.7);
        let col = colMix(fDark, fMid, M.clamp(u * 0.9 + nz * 0.3, 0, 1));
        col = colMix(col, fTip, M.clamp(u * 0.8 + nz * 0.3 - 0.2, 0, 1) * 0.8);
        if (fn.y < 0.05) col = colMul(col, 0.72);
        return col;
      }, M.v3(crown.x, crown.y - 1.0, crown.z), false);
      // underside (single-sided renderer -> second surface facing down)
      const flipRows = world.map(function (row) {
        return row.map(function (p) { return M.v3(p.x, p.y - 0.035, p.z); });
      });
      const underC = M.v3(crown.x, crown.y + 2.2, crown.z);
      addFlatGrid(m, flipRows, function (fn, mid, r, c) {
        if (fn.y > -0.02) return [0, 0, 0];
        const u = r / (SEG - 1);
        return colMul(colMix([0.09, 0.20, 0.10], [0.24, 0.38, 0.17], u), 0.92);
      }, underC, false);
    }
    return m.build();
  }

  // saguaro: ribbed columns with elbow arms, rounded crowns, a few blooms
  function makeCactus() {
    const m = new Mesh();
    const groove = [0.12, 0.26, 0.16], ridge = [0.30, 0.48, 0.28], blush = [0.38, 0.52, 0.30];
    function skin(t, a, r) {
      const k = 0.5 + 0.5 * Math.cos(a * 10);
      const nz = M.vnoise2(t * 3.1 + r, a * 1.7);
      let c = colMix(groove, ridge, M.clamp(k * 0.85 + nz * 0.25, 0, 1));
      return colMix(c, blush, M.clamp(t * 0.35 + nz * 0.2, 0, 1));
    }
    // main column with rounded crown
    addTube(m, [[0, 0, 0], [0, 1.4, 0], [0, 2.8, 0], [0, 3.72, 0], [0, 4.02, 0], [0, 4.22, 0], [0, 4.32, 0]],
      [0.48, 0.47, 0.46, 0.45, 0.40, 0.28, 0.10], 18, skin, null, 10, 0.085);
    // right arm
    addTube(m, [[0.30, 1.42, 0], [0.72, 1.44, 0], [0.96, 1.62, 0], [1.00, 2.05, 0], [1.00, 2.75, 0], [1.00, 3.08, 0], [1.00, 3.24, 0]],
      [0.24, 0.24, 0.245, 0.245, 0.235, 0.17, 0.06], 12, skin, null, 8, 0.08);
    // left arm (shorter, sits a bit higher)
    addTube(m, [[-0.30, 1.88, 0.04], [-0.66, 1.92, 0.04], [-0.88, 2.10, 0.04], [-0.92, 2.45, 0.04], [-0.92, 2.95, 0.04], [-0.92, 3.17, 0.04], [-0.92, 3.28, 0.04]],
      [0.215, 0.215, 0.22, 0.22, 0.21, 0.15, 0.055], 12, skin, null, 8, 0.08);
    // blooms on the crowns
    const bloom = [[0.85, 0.44, 0.36], [0.93, 0.72, 0.32]];
    const tops = [[0, 4.36, 0], [1.0, 3.28, 0], [-0.92, 3.32, 0.04]];
    for (let i = 0; i < tops.length; i++) {
      const b = bloom[i % 2], t = tops[i];
      m.add(sphere(0.085, 6, 3, b, 0.75), function (p) { return M.v3(p.x + t[0] + 0.06, p.y + t[1], p.z + t[2] + 0.03); });
      m.add(sphere(0.05, 5, 3, [0.95, 0.86, 0.48], 0.8), function (p) { return M.v3(p.x + t[0] - 0.04, p.y + t[1] + 0.05, p.z + t[2] - 0.03); });
    }
    return m.build();
  }

  // boulder: flat-shaded noisy rock with stratified colour
  function makeRock() {
    const m = new Mesh();
    const pts = blobPts(1.22, 13, 8, 0.42, 1.25, 4.7, 0.72);
    const shifted = pts.map(function (row) {
      return row.map(function (p) { return M.v3(p.x, p.y + 0.42, p.z); });
    });
    addFlatGrid(m, shifted, function (fn, mid) {
      const strata = 0.5 + 0.5 * Math.sin(mid.y * 7.5 + mid.x * 1.9 + mid.z * 1.3);
      const nz = M.vnoise2(mid.x * 3.1 + 4.0, mid.z * 3.1 - mid.y * 2.0);
      let c = colMix([0.30, 0.27, 0.24], [0.54, 0.48, 0.41], M.clamp(strata * 0.55 + nz * 0.5, 0, 1));
      if (fn.y > 0.55) c = colMul(c, 1.10);
      return c;
    }, M.v3(0, 0.25, 0), true);
    return m.build();
  }

  // dead tree: twisted trunk and secondary twigs
  function makeDeadTree() {
    const m = new Mesh();
    const cA = [0.24, 0.20, 0.16], cB = [0.44, 0.38, 0.31];
    addTube(m, [[0, 0, 0], [0.10, 1.3, 0.04], [-0.08, 2.5, 0.0], [0.08, 3.5, 0.06], [0.02, 4.35, 0]],
      [0.33, 0.25, 0.18, 0.12, 0.05], 7, function (t) { return colMix(cA, cB, 0.25 + t * 0.55); });
    const limbs = [
      [[0.04, 2.2, 0], [0.75, 2.85, 0.2], [1.35, 3.55, 0.35], [1.75, 4.15, 0.25]],
      [[0.04, 2.5, 0], [-0.65, 3.15, -0.2], [-1.25, 3.85, -0.25], [-1.50, 4.55, -0.15]],
      [[0.02, 3.1, 0], [0.15, 3.9, -0.65], [0.42, 4.55, -1.25]],
      [[0.00, 3.0, 0], [-0.15, 3.85, 0.66], [-0.28, 4.5, 1.1]],
      [[0.05, 3.7, 0], [0.45, 4.35, 0.25], [0.88, 4.75, 0.18]]
    ];
    for (let i = 0; i < limbs.length; i++) {
      addTube(m, limbs[i], [0.11, 0.075, 0.045, 0.018], 5,
        function (t) { return colMix(cA, cB, 0.35 + t * 0.5); });
    }
    // twigs on the two big limbs
    const twigs = [
      [[0.80, 2.95, 0.22], [1.0, 3.45, 0.60], [1.12, 3.85, 0.72]],
      [[-0.72, 3.22, -0.22], [-0.92, 3.72, -0.55], [-1.02, 4.12, -0.62]],
      [[1.38, 3.60, 0.34], [1.32, 3.98, 0.62], [1.46, 4.30, 0.78]],
      [[-1.28, 3.90, -0.25], [-1.42, 4.22, 0.02], [-1.36, 4.56, 0.16]]
    ];
    for (const tw of twigs) {
      addTube(m, tw, [0.05, 0.035, 0.014], 4, function (t) { return colMix(cA, cB, 0.45 + t * 0.4); });
    }
    return m.build();
  }

  // bush: low cluster of leaf clumps
  function makeBush() {
    const m = new Mesh();
    const blobs = [
      [0.0, 0.62, 0.0, 0.95, 0.72, 0.34, 5.2, 1.4],
      [0.78, 0.48, 0.22, 0.68, 0.70, 0.36, 6.7, 2.8],
      [-0.62, 0.46, -0.30, 0.66, 0.72, 0.34, 7.9, 4.1]
    ];
    const lo = [0.10, 0.22, 0.09], hi = [0.33, 0.47, 0.20];
    for (const b of blobs) {
      const pts = blobPts(1, 7, 4, b[5], 1.6, b[6], b[4]);
      const shifted = pts.map(function (row) {
        return row.map(function (p) { return M.v3(p.x * b[3] + b[0], p.y * b[3] + b[1], p.z * b[3] + b[2]); });
      });
      addFlatGrid(m, shifted, function (fn, mid) {
        const hn = M.clamp((mid.y - (b[1] - b[3] * b[4])) / (b[3] * b[4] * 2), 0, 1);
        const nz = M.vnoise2(mid.x * 4.1 + b[6], mid.z * 4.1 - b[6]);
        let c = colMix(lo, hi, M.clamp(hn * 0.85 + nz * 0.35, 0, 1));
        c = colMix(c, colMul(hi, 1.12), M.clamp(fn.y * 0.5 + nz * 0.3 - 0.1, 0, 1));
        return c;
      }, M.v3(b[0], b[1] - 0.2, b[2]), true);
    }
    return m.build();
  }

  // roadside delineator post with reflector band and rubber foot
  function makePost() {
    const m = new Mesh();
    m.add(cylinder(0.075, 0.065, 0.10, 8, [0.11, 0.11, 0.12], 0, true));
    m.add(cylinder(0.058, 0.052, 1.02, 8, [0.82, 0.83, 0.80], 0.04, true));
    m.add(cylinder(0.060, 0.059, 0.15, 8, [0.88, 0.20, 0.10], 0.80, false));
    m.add(cylinder(0.053, 0.048, 0.06, 8, [0.86, 0.86, 0.84], 1.04, true));
    return m.build();
  }

  // W-beam guardrail segment (4 m along local Z, centred on a post)
  function makeRail() {
    const m = new Mesh();
    const steelA = [0.38, 0.40, 0.42], steelB = [0.66, 0.68, 0.70];
    // corrugated profile closed loop in XY, extruded along Z
    const prof = [
      [-0.012, 0.46], [0.040, 0.52], [0.064, 0.585], [0.040, 0.65],
      [0.064, 0.715], [0.040, 0.78], [-0.012, 0.82], [-0.040, 0.78],
      [-0.056, 0.715], [-0.040, 0.65], [-0.056, 0.585], [-0.040, 0.52]
    ];
    const R = 6, C = prof.length, pts = [];
    for (let r = 0; r < R; r++) {
      const z = -2.0 + r * (4.0 / (R - 1));
      const row = [];
      for (let c = 0; c < C; c++) row.push(M.v3(prof[c][0], prof[c][1], z));
      pts.push(row);
    }
    addSmoothGrid(m, pts, function (r, c, p, n) {
      const wave = 0.5 + 0.5 * Math.cos(c * 1.05);
      const nz = M.vnoise2(p.z * 1.7 + 3.0, c * 0.8);
      return colMix(steelA, steelB, M.clamp(wave * 0.65 + n * 0.25 + nz * 0.2, 0, 1));
    }, M.v3(0, 0.64, 0));
    // support post (I-beam-ish)
    m.add(box(0.09, 0.78, 0.11, [0.33, 0.34, 0.36], -0.085, 0.39, 0));
    m.add(box(0.14, 0.04, 0.16, [0.30, 0.31, 0.33], -0.085, 0.80, 0));
    // bolt heads
    for (const z of [-0.22, 0.22]) {
      m.add(box(0.03, 0.05, 0.05, [0.24, 0.25, 0.26], 0.066, 0.65, z));
    }
    return m.build();
  }

  // grass tuft: few tapered curved blades (double-sided)
  function makeGrass() {
    const m = new Mesh();
    const base = [0.25, 0.40, 0.17], tip = [0.54, 0.67, 0.31];
    const blades = 7;
    for (let i = 0; i < blades; i++) {
      const a = i / blades * M.TAU + i * 0.7;
      const lean = 0.10 + (i % 3) * 0.075;
      const h = 0.36 + ((i * 29) % 5) * 0.055;
      const w0 = 0.042, w1 = 0.022;
      const ca = Math.cos(a), sa = Math.sin(a);
      const px = -sa, pz = ca; // width direction
      const p0 = M.v3(ca * 0.05, 0, sa * 0.05);
      const p1 = M.v3(ca * (0.05 + lean * 0.35), h * 0.55, sa * (0.05 + lean * 0.35));
      const p2 = M.v3(ca * (0.05 + lean), h, sa * (0.05 + lean));
      const rows = [
        [M.v3(p0.x - px * w0, p0.y, p0.z - pz * w0), M.v3(p0.x + px * w0, p0.y, p0.z + pz * w0)],
        [M.v3(p1.x - px * w1, p1.y, p1.z - pz * w1), M.v3(p1.x + px * w1, p1.y, p1.z + pz * w1)],
        [p2, M.v3(p2.x + px * 0.002, p2.y, p2.z + pz * 0.002)]
      ];
      const mid = M.v3((p1.x) * 0.7, h * 0.45, (p1.z) * 0.7);
      const fn = function (normal, m2, r) {
        const nz = M.vnoise2(m2.x * 5 + i, m2.z * 5 - i);
        let c = colMix(base, tip, M.clamp(r * 0.55 + nz * 0.25, 0, 1));
        return c;
      };
      // front face
      addFlatGrid(m, rows.map(function (rw) { return [rw[0], rw[1]]; }), fn, mid, false);
      // back face (reverse column order)
      addFlatGrid(m, rows.map(function (rw) { return [rw[1], rw[0]]; }), function (n, mm, r) {
        return colMul(fn(n, mm, r), 0.92);
      }, mid, false);
    }
    return m.build();
  }

  // little cluster of wildflowers
  function makeFlower() {
    const m = new Mesh();
    const stem = [0.22, 0.36, 0.16];
    const spots = [[0, 0.46, 0, 0], [0.17, 0.36, 0.08, 1.3], [-0.11, 0.32, -0.12, 2.6]];
    for (const s of spots) {
      m.add(cylinder(0.018, 0.012, s[1], 4, stem, 0), function (p) {
        return M.v3(p.x + s[0], p.y, p.z + s[2]);
      });
      // flattened blossom (tinted per instance) and golden centre
      m.add(sphere(0.115, 7, 4, [0.93, 0.92, 0.86], 0.42), function (p) {
        const a = s[3], ca = Math.cos(a), sa = Math.sin(a);
        // five-petal scallop using angular ripple
        const ang = Math.atan2(p.z, p.x);
        const k = 1 + 0.28 * Math.cos(ang * 5);
        return M.v3((p.x * ca - p.z * sa) * k + s[0], p.y + s[1] + 0.02, (p.x * sa + p.z * ca) * k + s[2]);
      });
      m.add(sphere(0.042, 5, 3, [0.95, 0.72, 0.20], 0.8), function (p) {
        return M.v3(p.x + s[0], p.y + s[1] + 0.065, p.z + s[2]);
      });
    }
    return m.build();
  }

  // =================== structures: tunnels & bridges =================
  const TW = 9.4, TSPR = 3.6, TARCH = 4.8;   // tunnel clear half-width / spring / arch rise

  // flat-shaded quad with explicit normal and per-vertex or constant colour
  function addQuadN(m, p0, p1, p2, p3, n, col) {
    const fn = M.cross(M.sub(p1, p0), M.sub(p2, p0));
    const flip = M.dot(fn, n) < 0;
    const pts = flip ? [p0, p2, p1, p0, p3, p2] : [p0, p1, p2, p0, p2, p3];
    let i0 = -1;
    for (let i = 0; i < 6; i++) {
      const p = pts[i];
      const c = typeof col === 'function' ? col(p) : col;
      const idx = m.vertex(p, n, c);
      if (i === 0) i0 = idx;
    }
    m.idx.push(i0, i0 + 1, i0 + 2, i0 + 3, i0 + 4, i0 + 5);
  }

  function tunnelProfile() {
    // left wall (bottom -> spring), elliptical arch, right wall (spring -> bottom)
    const list = [];
    list.push({ x: -TW, y: -0.6, nx: 1, ny: 0 });
    list.push({ x: -TW, y: 0.25, nx: 1, ny: 0 });
    list.push({ x: -TW, y: TSPR, nx: 1, ny: 0 });
    const SEG = 16;
    for (let i = 1; i < SEG; i++) {
      const a = Math.PI * (1 - i / SEG);
      const x = TW * Math.cos(a), y = TSPR + TARCH * Math.sin(a);
      let nx = x / (TW * TW), ny = (y - TSPR) / (TARCH * TARCH);
      const l = Math.sqrt(nx * nx + ny * ny) || 1;
      list.push({ x: x, y: y, nx: -nx / l, ny: -ny / l });  // inward normals
    }
    list.push({ x: TW, y: TSPR, nx: -1, ny: 0 });
    list.push({ x: TW, y: 0.25, nx: -1, ny: 0 });
    list.push({ x: TW, y: -0.6, nx: -1, ny: 0 });
    return list;
  }

  // 8 m tunnel lining segment, origin on the road centreline, z in [-4, 4]
  function makeTunnelSegment() {
    const m = new Mesh();
    const prof = tunnelProfile();
    const C = prof.length;
    const zs = [-4.0, -3.86, -2.0, 0.0, 2.0, 3.86, 4.0];
    const R = zs.length;
    const base = m.pos.length / 3;
    function segCol(x, y, z) {
      const hK = M.clamp((y + 0.2) / 8.7, 0, 1);
      let c = colMix([0.34, 0.33, 0.32], [0.64, 0.62, 0.58], 0.15 + 0.75 * hK);
      const nz = 0.5 + 0.5 * M.vnoise2(x * 0.9 + 11.0, z * 0.8 + y * 0.5);
      c = colMul(c, 0.84 + 0.28 * nz);
      // cast concrete vault ribs across the section
      const rib = 1 - 0.22 * M.smoothstep(0.06, 0.0, Math.abs(M.fract(x * 0.222 + 0.5) - 0.5));
      c = colMul(c, rib);
      // warm pools around the lamp strips
      const pool = Math.exp(-Math.pow((Math.abs(x) - 4.2) / 2.9, 2) - Math.pow(z / 3.1, 2))
                 * M.smoothstep(4.4, 7.4, y);
      c = [c[0] * (1 + 0.62 * pool), c[1] * (1 + 0.42 * pool), c[2] * (1 + 0.21 * pool)];
      return c;
    }
    for (let r = 0; r < R; r++) {
      for (let c = 0; c < C; c++) {
        const pr = prof[c];
        m.vertex(M.v3(pr.x, pr.y, zs[r]), M.v3(pr.nx, pr.ny, 0), segCol(pr.x, pr.y, zs[r]));
      }
    }
    for (let r = 0; r < R - 1; r++) {
      for (let c = 0; c < C - 1; c++) {
        const a = base + r * C + c, b = a + 1, d = a + C, e = d + 1;
        const pa = m.pos, ia = a * 3, ib = b * 3, id = d * 3;
        const ux = pa[ib] - pa[ia], uy = pa[ib + 1] - pa[ia + 1], uz = pa[ib + 2] - pa[ia + 2];
        const vx = pa[id] - pa[ia], vy = pa[id + 1] - pa[ia + 1], vz = pa[id + 2] - pa[ia + 2];
        const n0 = m.nrm;
        const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
        const dot = fx * n0[ia + 3] + fy * n0[ia + 4] + fz * n0[ia + 5];
        if (dot >= 0) m.idx.push(a, b, d, b, e, d);
        else m.idx.push(a, d, b, b, d, e);
      }
    }
    // kerbs and cable ducts along both walls
    for (const sx of [-1, 1]) {
      m.add(box(0.56, 0.56, 8.0, [0.50, 0.48, 0.46], sx * (TW - 0.26), -0.29, 0));
      m.add(box(0.14, 0.26, 8.0, [0.27, 0.28, 0.30], sx * (TW - 0.065), 1.35, 0));
      m.add(box(0.10, 0.10, 8.0, [0.62, 0.48, 0.20], sx * (TW - 0.075), 1.62, 0));
    }
    return m.build();
  }

  // glowing light strip mounted near the upper corners of each lining segment
  function makeTunnelLamp() {
    const m = new Mesh();
    m.add(box(0.46, 0.085, 2.7, [1.0, 0.88, 0.68], 0, 0, 0));
    return m.build();
  }

  // tunnel portal headwall; exterior face looks toward local -Z
  function makePortal() {
    const m = new Mesh();
    const yBot = -7.0, yTop = 12.3, hw = 19.5, hd = 0.95;
    function archY(x) {
      const u = M.clamp(x / TW, -1, 1);
      return TSPR + TARCH * Math.sqrt(Math.max(0, 1 - u * u));
    }
    function portalCol(x, y) {
      const n1 = 0.5 + 0.5 * M.vnoise2(x * 0.33 + 3.1, y * 0.27 - 1.7);
      const streak = 0.5 + 0.5 * M.vnoise2(x * 1.15 + 7.0, y * 0.085 + 2.0);
      let c = colMix([0.43, 0.41, 0.38], [0.67, 0.64, 0.58], M.clamp(n1 * 0.62 + streak * 0.38, 0, 1));
      const dirt = 1 - M.smoothstep(-0.5, 4.8, y);
      c = colMul(c, 1 - 0.24 * dirt * (0.55 + 0.45 * streak));
      const line = Math.abs(M.fract(y * 1.35) - 0.5);
      c = colMul(c, 0.95 + 0.08 * M.smoothstep(0.40, 0.5, line));
      return c;
    }
    function ringCol(x, y) {
      const n = 0.5 + 0.5 * M.vnoise2(x * 0.7 + 9.0, y * 0.6 - 4.0);
      return colMix([0.54, 0.52, 0.47], [0.74, 0.71, 0.64], n);
    }
    function wallQuad(x0, x1, y0a, y0b, z, nz) {
      addQuadN(m,
        M.v3(x0, y0a, z), M.v3(x1, y0b, z), M.v3(x1, yTop, z), M.v3(x0, yTop, z),
        M.v3(0, 0, nz), function (p) { return portalCol(p.x, p.y); });
    }
    const xsSideL = [-hw, -16.6, -13.8, -11.2, -TW];
    const xsSideR = [TW, 11.2, 13.8, 16.6, hw];
    const A_SEG = 16;
    const xsArch = [];
    for (let i = 0; i <= A_SEG; i++) xsArch.push(TW * Math.cos(Math.PI * (1 - i / A_SEG)));

    for (const xs of [xsSideL, xsSideR]) {
      for (let i = 0; i < xs.length - 1; i++) {
        for (const z of [-hd, hd]) {
          wallQuad(xs[i], xs[i + 1], yBot, yBot, z, z < 0 ? -1 : 1);
        }
      }
    }
    for (let i = 0; i < A_SEG; i++) {
      const x0 = xsArch[i], x1 = xsArch[i + 1];
      for (const z of [-hd, hd]) {
        wallQuad(x0, x1, archY(x0), archY(x1), z, z < 0 ? -1 : 1);
      }
    }
    // rim faces (top and sides of the headwall slab)
    addQuadN(m, M.v3(-hw, yTop, -hd), M.v3(hw, yTop, -hd), M.v3(hw, yTop, hd), M.v3(-hw, yTop, hd),
      M.v3(0, 1, 0), [0.55, 0.53, 0.49]);
    addQuadN(m, M.v3(-hw, yBot, -hd), M.v3(-hw, yTop, -hd), M.v3(-hw, yTop, hd), M.v3(-hw, yBot, hd),
      M.v3(-1, 0, 0), [0.47, 0.45, 0.42]);
    addQuadN(m, M.v3(hw, yBot, -hd), M.v3(hw, yTop, -hd), M.v3(hw, yTop, hd), M.v3(hw, yBot, hd),
      M.v3(1, 0, 0), [0.47, 0.45, 0.42]);

    // protruding decorative arch ring with reveal and outer flank
    const band = 0.92, zF = -hd - 0.58;
    const prof = [];
    const WS = 4;
    for (let i = 0; i <= WS; i++) {
      const y = -0.30 + (TSPR + 0.30) * i / WS;
      prof.push({ x: -TW, y: y, nx: -1, ny: 0 });
    }
    for (let i = 1; i < A_SEG; i++) {
      const a = Math.PI * (1 - i / A_SEG);
      const x = TW * Math.cos(a), y = TSPR + TARCH * Math.sin(a);
      let nx = x / (TW * TW), ny = (y - TSPR) / (TARCH * TARCH);
      const l = Math.sqrt(nx * nx + ny * ny) || 1;
      prof.push({ x: x, y: y, nx: nx / l, ny: ny / l });
    }
    for (let i = 0; i <= WS; i++) {
      const y = TSPR - (TSPR + 0.30) * i / WS;
      prof.push({ x: TW, y: y, nx: 1, ny: 0 });
    }
    for (let i = 0; i < prof.length - 1; i++) {
      const a = prof[i], b = prof[i + 1];
      const ax = a.x + a.nx * band, ay = a.y + a.ny * band;
      const bx = b.x + b.nx * band, by = b.y + b.ny * band;
      // front face
      addQuadN(m, M.v3(a.x, a.y, zF), M.v3(b.x, b.y, zF), M.v3(bx, by, zF), M.v3(ax, ay, zF),
        M.v3(0, 0, -1), function (p) { return ringCol(p.x, p.y); });
      // outer flank
      let ox = a.nx + b.nx, oy = a.ny + b.ny;
      const ol = Math.sqrt(ox * ox + oy * oy) || 1;
      ox /= ol; oy /= ol;
      addQuadN(m, M.v3(ax, ay, zF), M.v3(bx, by, zF), M.v3(bx, by, -hd), M.v3(ax, ay, -hd),
        M.v3(ox, oy, 0), function (p) { return colMul(ringCol(p.x, p.y), 0.84); });
      // inner reveal facing the opening
      addQuadN(m, M.v3(a.x, a.y, zF), M.v3(b.x, b.y, zF), M.v3(b.x, b.y, -hd), M.v3(a.x, a.y, -hd),
        M.v3(-ox, -oy, 0), function (p) { return colMul(ringCol(p.x, p.y), 0.62); });
    }

    // buttress blocks, cornice and name plaque
    for (const sx of [-1, 1]) {
      m.add(box(5.2, 15.8, 3.2, [0.55, 0.53, 0.49], sx * 14.8, 0.8, -0.35));
      m.add(box(5.7, 0.5, 3.6, [0.63, 0.60, 0.55], sx * 14.8, 8.9, -0.35));
      m.add(box(0.55, 15.2, 0.35, [0.48, 0.46, 0.43], sx * 12.55, 0.7, -1.98));
    }
    m.add(box(39.4, 0.34, 2.7, [0.50, 0.48, 0.43], 0, 12.42, -0.15));
    m.add(box(40.2, 0.9, 3.4, [0.64, 0.61, 0.55], 0, 13.0, -0.30));
    m.add(box(6.4, 0.95, 0.30, [0.07, 0.15, 0.20], 0, 10.30, -1.32));
    m.add(box(6.8, 0.12, 0.36, [0.74, 0.72, 0.66], 0, 10.86, -1.33));
    m.add(box(6.8, 0.12, 0.36, [0.74, 0.72, 0.66], 0, 9.74, -1.33));
    m.add(box(0.14, 1.24, 0.36, [0.74, 0.72, 0.66], -3.33, 10.30, -1.33));
    m.add(box(0.14, 1.24, 0.36, [0.74, 0.72, 0.66], 3.33, 10.30, -1.33));
    // painted route chevron on the plaque face
    m.add(box(1.9, 0.20, 0.04, [0.86, 0.84, 0.78], 0, 10.30, -1.48));
    m.add(box(3.6, 0.12, 0.04, [0.86, 0.84, 0.78], 0, 10.02, -1.48));
    return m.build();
  }

  // 4 m bridge deck + parapets segment (local origin on the road centreline)
  function makeBridgeDeck() {
    const m = new Mesh();
    m.add(box(21.0, 0.72, 4.0, [0.50, 0.49, 0.47], 0, -0.78, 0));       // slab top -0.42
    m.add(box(1.1, 0.55, 4.0, [0.43, 0.42, 0.40], -5.6, -1.38, 0));     // longitudinal ribs
    m.add(box(1.1, 0.55, 4.0, [0.43, 0.42, 0.40], 5.6, -1.38, 0));
    for (const sx of [-1, 1]) {
      m.add(box(0.58, 1.12, 4.0, [0.56, 0.54, 0.50], sx * 10.02, 0.14, 0));   // parapet
      m.add(box(0.76, 0.13, 4.0, [0.70, 0.68, 0.63], sx * 10.02, 0.765, 0)); // cap
      m.add(box(0.24, 0.16, 4.0, [0.62, 0.60, 0.56], sx * 9.66, -0.34, 0));  // inner kerb lip
      for (const zz of [-2.0, 0.0, 2.0]) {
        m.add(box(0.61, 1.08, 0.10, [0.46, 0.45, 0.43], sx * 10.02, 0.14, zz + 0.03));
      }
      // scuppers along the slab edge
      for (const zz of [-1.0, 1.0]) {
        m.add(box(0.16, 0.20, 0.36, [0.16, 0.17, 0.18], sx * 9.55, -0.52, zz));
      }
    }
    return m.build();
  }

  // tall bridge pier; origin at road elevation, supports deck at y ~ -1.15
  function makeBridgePier() {
    const m = new Mesh();
    const cCol = [0.55, 0.54, 0.51], cTop = [0.64, 0.62, 0.58];
    m.add(box(20.2, 1.35, 2.5, cCol, 0, -1.82, 0));    // cap beam top -1.145
    m.add(box(20.6, 0.22, 2.8, cTop, 0, -1.24, 0));    // bearing seat
    for (const sx of [-1, 1]) {
      m.add(cylinder(1.62, 1.14, 43.5, 12, cCol, -46.0), function (p) {
        return M.v3(p.x + sx * 5.6, p.y, p.z);
      });
      m.add(cylinder(1.28, 1.28, 0.42, 12, cTop, -3.0), function (p) {
        return M.v3(p.x + sx * 5.6, p.y, p.z);
      });
      m.add(box(3.9, 0.5, 3.9, [0.40, 0.40, 0.39], sx * 5.6, -2.9, 0));
    }
    return m.build();
  }

  function makeAbutment() {
    const m = new Mesh();
    m.add(box(21.3, 31.0, 2.8, [0.48, 0.47, 0.45], 0, -16.7, 0));   // top -1.2
    m.add(box(21.8, 0.42, 3.3, [0.60, 0.58, 0.54], 0, -1.08, 0));
    for (const sx of [-1, 1]) {
      m.add(box(3.8, 14.0, 3.6, [0.46, 0.45, 0.43], sx * 11.6, -8.4, 0));
      m.add(box(4.2, 0.42, 4.0, [0.60, 0.58, 0.54], sx * 11.6, -1.62, 0));
    }
    return m.build();
  }

  // viaduct lamp post; arm points toward local -X
  function makeLampPost() {
    const m = new Mesh();
    const steel = [0.24, 0.26, 0.28], steelL = [0.38, 0.40, 0.42];
    m.add(cylinder(0.20, 0.16, 0.24, 8, steel, 0, false));
    m.add(cylinder(0.105, 0.062, 5.0, 8, steel, 0.14, false));
    m.add(cylinder(0.15, 0.12, 0.16, 8, steelL, 4.72, false));
    m.add(box(1.28, 0.10, 0.10, steel, -0.58, 5.14, 0));
    m.add(box(0.15, 0.36, 0.15, steel, -0.05, 5.04, 0));
    m.add(box(0.74, 0.17, 0.36, [0.19, 0.21, 0.23], -1.0, 5.05, 0));
    m.add(cylinder(0.07, 0.025, 0.26, 6, steelL, 5.22, true));
    return m.build();
  }

  // emissive lamp bar (bridge lamps, flag -2)
  function makeLampOrb() {
    const m = new Mesh();
    m.add(sphere(0.17, 8, 5, [1.0, 0.88, 0.66], 0.62), function (p) {
      return M.v3(p.x * 2.25, p.y, p.z);
    });
    return m.build();
  }

  // ---------------- car ---------------------------------------------
  // Smooth superellipse loft: stations = [z, halfWidth, yBottom, yTop, exponent]
  function loftPts(stations, COLS) {
    const pts = [];
    for (const st of stations) {
      const z = st[0], w = st[1], yb = st[2], yt = st[3], pe = st[4];
      const cy = (yb + yt) / 2, hh = (yt - yb) / 2, e = 2 / pe;
      const row = [];
      for (let c = 0; c < COLS; c++) {
        const a = c / COLS * M.TAU;
        const cs = Math.cos(a), sn = Math.sin(a);
        const x = w * (cs < 0 ? -1 : 1) * Math.pow(Math.abs(cs), e);
        const y = cy + hh * (sn < 0 ? -1 : 1) * Math.pow(Math.abs(sn), e);
        row.push(M.v3(x, y, z));
      }
      pts.push(row);
    }
    return pts;
  }

  function makeCarBody() {
    const m = new Mesh();
    const paint = [0.62, 0.10, 0.075];
    const dark = [0.045, 0.048, 0.055];
    const glass = [0.03, 0.085, 0.17];
    const chrome = [0.56, 0.58, 0.61];
    const tail = [0.75, 0.045, 0.03];
    const lamp = [1.0, 0.94, 0.80];

    // lower body shell
    const bodySt = [
      [-2.26, 0.70, 0.42, 0.62, 2.6],
      [-2.15, 0.86, 0.33, 0.72, 3.0],
      [-1.88, 0.925, 0.28, 0.80, 3.3],
      [-1.35, 0.955, 0.26, 0.90, 3.5],
      [-0.80, 0.94, 0.25, 0.92, 3.5],
      [-0.20, 0.94, 0.25, 0.935, 3.5],
      [0.45, 0.95, 0.25, 0.95, 3.5],
      [1.35, 0.965, 0.26, 0.97, 3.5],
      [1.80, 0.935, 0.28, 0.955, 3.4],
      [2.06, 0.875, 0.33, 0.92, 3.1],
      [2.21, 0.80, 0.40, 0.86, 2.8],
      [2.26, 0.70, 0.45, 0.80, 2.6]
    ];
    const bodyPts = loftPts(bodySt, 18);
    addSmoothGrid(m, bodyPts, function (r, c, p, n) {
      const low = p.y < 0.325;
      const bumper = Math.abs(p.z) > 2.02 && p.y < 0.48;
      const under = p.y < 0.31;
      if (low || bumper || under) return p.y < 0.4 ? dark : colMul(dark, 1.25);
      // satin highlight gradient baked in sRGB space
      return paint;
    }, M.v3(0, 0.55, 0));

    // glasshouse
    const ghSt = [
      [-0.90, 0.775, 0.83, 0.905, 2.6],
      [-0.58, 0.80, 0.83, 1.10, 2.8],
      [-0.18, 0.785, 0.83, 1.29, 2.9],
      [0.35, 0.775, 0.83, 1.34, 2.9],
      [0.86, 0.755, 0.83, 1.305, 2.9],
      [1.22, 0.72, 0.83, 1.13, 2.8],
      [1.52, 0.68, 0.83, 0.91, 2.6]
    ];
    addSmoothGrid(m, loftPts(ghSt, 18), function (r, c, p, n) {
      return n.y > 0.72 ? colMul(glass, 0.72) : glass;
    }, M.v3(0, 0.95, 0.3));

    // roof skin (painted)
    const roofSt = [
      [-0.34, 0.60, 1.235, 1.275, 2.2],
      [0.02, 0.69, 1.265, 1.325, 2.4],
      [0.45, 0.70, 1.29, 1.35, 2.4],
      [0.88, 0.68, 1.265, 1.325, 2.4],
      [1.14, 0.60, 1.19, 1.24, 2.2]
    ];
    addSmoothGrid(m, loftPts(roofSt, 14), function () { return paint; }, M.v3(0, 1.18, 0.4));

    // pillars
    for (const sx of [-1, 1]) {
      // A pillar (windscreen edge)
      addTube(m, [[sx * 0.795, 0.90, -0.88], [sx * 0.76, 1.08, -0.60], [sx * 0.705, 1.245, -0.30], [sx * 0.66, 1.30, -0.08]],
        [0.040, 0.038, 0.036, 0.033], 5, function () { return paint; });
      // C pillar (rear screen edge)
      addTube(m, [[sx * 0.715, 0.92, 1.50], [sx * 0.745, 1.10, 1.22], [sx * 0.735, 1.26, 0.95], [sx * 0.705, 1.305, 0.82]],
        [0.046, 0.042, 0.040, 0.036], 5, function () { return paint; });
      // B pillar
      m.add(box(0.05, 0.42, 0.11, paint, sx * 0.785, 1.10, 0.42));
      // fender flares around both axles
      for (const az of [-1.35, 1.35]) {
        const pathR = [], radR = [];
        for (let i = 0; i <= 8; i++) {
          const th = -0.12 + i / 8 * (Math.PI + 0.24);
          pathR.push([sx * 0.982, 0.42 + Math.sin(th) * 0.505, az + Math.cos(th) * 0.505]);
          radR.push(0.060);
        }
        addTube(m, pathR, radR, 6, function () { return paint; });
      }
      // side skirt
      m.add(box(0.055, 0.105, 1.72, dark, sx * 0.925, 0.272, 0));
      // door mirror
      m.add(box(0.07, 0.045, 0.07, dark, sx * 0.96, 0.985, -0.58));
      m.add(box(0.20, 0.105, 0.12, paint, sx * 1.065, 1.01, -0.585));
      m.add(box(0.16, 0.066, 0.02, [0.12, 0.14, 0.17], sx * 1.065, 1.01, -0.648));
      // side indicator
      m.add(box(0.025, 0.035, 0.10, [0.95, 0.55, 0.15], sx * 0.952, 0.74, -1.02));
    }

    // front end -------------------------------------------------------
    m.add(box(1.72, 0.055, 0.20, dark, 0, 0.345, -2.17));          // splitter
    m.add(box(1.06, 0.16, 0.07, dark, 0, 0.555, -2.255));          // grille
    m.add(box(1.16, 0.035, 0.035, chrome, 0, 0.625, -2.27));       // grille bar
    for (const sx of [-1, 1]) {
      m.add(box(0.44, 0.085, 0.085, lamp, sx * 0.60, 0.705, -2.235));  // headlamp
      m.add(box(0.30, 0.030, 0.06, [0.98, 0.97, 0.92], sx * 0.53, 0.765, -2.225)); // DRL
      m.add(box(0.34, 0.11, 0.07, dark, sx * 0.68, 0.48, -2.235));     // brake duct
    }

    // rear end --------------------------------------------------------
    m.add(box(1.46, 0.050, 0.055, tail, 0, 0.845, 2.245));         // light bar
    for (const sx of [-1, 1]) {
      m.add(box(0.30, 0.105, 0.065, tail, sx * 0.665, 0.848, 2.242)); // tail cluster
      m.add(box(0.13, 0.04, 0.035, tail, sx * 0.845, 0.46, 2.215));   // bumper reflector
    }
    m.add(box(1.62, 0.05, 0.17, paint, 0, 1.0, 2.07));             // ducktail lip
    m.add(box(1.68, 0.15, 0.16, dark, 0, 0.405, 2.19));            // diffuser
    for (let i = -2; i <= 2; i++) {
      m.add(box(0.035, 0.15, 0.20, colMul(dark, 1.35), i * 0.24, 0.40, 2.215));
    }
    m.add(box(0.38, 0.115, 0.025, [0.80, 0.82, 0.78], 0, 0.62, 2.262)); // plate
    m.add(box(0.42, 0.145, 0.02, dark, 0, 0.62, 2.252));              // plate recess
    // twin exhaust tips
    const tip = cylinder(0.062, 0.068, 0.20, 9, chrome, 0, true);
    for (const sx of [-1, 1]) {
      m.add(tip, function (p) { return M.v3(p.x + sx * 0.44, p.y + 0.385, -p.z + 2.20); });
    }
    // small roof aerial
    m.add(cylinder(0.016, 0.010, 0.22, 5, dark, 0, true), function (p) { return M.v3(p.x, p.y + 1.33, p.z + 1.02); });
    return m.build();
  }

  // wheel: torus tyre, rim barrel, lip rings, twin-face spokes, brake disc
  function makeWheel() {
    const m = new Mesh();
    // --- tyre torus around Y axis (radius 0.44, width 0.25) ---
    const tPts = [];
    const RM = 0.315, rm = 0.125, SEG = 16, RINGS = 8;
    for (let r = 0; r <= RINGS; r++) {
      const b = r / RINGS * M.TAU;
      const row = [];
      for (let c = 0; c < SEG; c++) {
        const a = c / SEG * M.TAU;
        const rad = RM + rm * Math.cos(b);
        row.push(M.v3(rad * Math.cos(a), rm * Math.sin(b) * 1.06, rad * Math.sin(a)));
      }
      tPts.push(row);
    }
    addSmoothGrid(m, tPts, function (r, c, p, n) {
      // sidewall (|n.y| large) slightly lighter, tread dark
      const side = Math.abs(n.y);
      const nz = M.vnoise2(p.x * 9 + p.z * 9, p.y * 9 + 3);
      const base = colMix([0.028, 0.028, 0.032], [0.055, 0.055, 0.060], M.clamp(side * 0.85 + nz * 0.18, 0, 1));
      return base;
    }, M.v3(0, 0, 0));

    // --- rim ---
    const inDark = [0.085, 0.088, 0.095];
    // inner barrel wall
    m.add(cylinder(0.272, 0.272, 0.20, 16, inDark, -0.10));
    // rim lips both sides
    m.add(cylinder(0.295, 0.285, 0.028, 16, [0.64, 0.66, 0.69], -0.112));
    m.add(cylinder(0.285, 0.295, 0.028, 16, [0.60, 0.62, 0.65], 0.084));
    // brake disc
    m.add(cylinder(0.225, 0.225, 0.026, 16, [0.34, 0.34, 0.36], -0.013));
    // spokes (6 on each face)
    for (const sy of [-1, 1]) {
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * M.TAU;
        const ca = Math.cos(a), sa = Math.sin(a);
        const spoke = box(0.056, 0.034, 0.255, [0.58, 0.60, 0.63], 0, 0, 0.135);
        m.add(spoke, function (p) {
          return M.v3(p.x * ca - p.z * sa, p.y + sy * 0.103, p.x * sa + p.z * ca);
        });
        const spoke2 = box(0.032, 0.030, 0.252, [0.50, 0.52, 0.55], 0, 0, 0.130);
        m.add(spoke2, function (p) {
          const a2 = a + 0.18;
          const c2 = Math.cos(a2), s2 = Math.sin(a2);
          return M.v3(p.x * c2 - p.z * s2, p.y + sy * 0.099, p.x * s2 + p.z * c2);
        });
      }
    }
    // centre cap
    m.add(cylinder(0.082, 0.070, 0.23, 10, [0.66, 0.68, 0.71], -0.115));
    m.add(cylinder(0.042, 0.042, 0.24, 8, [0.20, 0.21, 0.23], -0.12));
    // caliper (painted: red-dominant + r<=0.70 passes the paint override)
    for (const sy of [-1, 1]) {
      const cal = box(0.075, 0.052, 0.16, [0.66, 0.075, 0.055], 0, 0, 0.185);
      m.add(cal, function (p) {
        const a = 0.75;
        const ca = Math.cos(a), sa = Math.sin(a);
        return M.v3(p.x * ca - p.z * sa, p.y + sy * 0.095, p.x * sa + p.z * ca);
      });
    }

    // lay the wheel on its side: cylinder axis Y -> X
    const out = new Mesh();
    out.add(m, function (p) { return M.v3(-p.y, p.x, p.z); });
    return out.build();
  }

  // ---------------- passenger: Hatsune (front-left seat) --------------
  // Upper body only, placed at the front-left seat (forward = -z, right = +x).
  // Geometry is split into groups that main.js animates with per-part matrices:
  //   seat  : car-local (cushion + backrest)
  //   body  : car-local (blouse, bodice, collar, neck, sleeves, arms, chest ribbon)
  //   head  : head-local, origin at the head centre (skin, hair, headdress, bow, spade)
  //   eyes  : head-local, both eyes (scaled on y together for blinking)
  //   tailL / tailR : root at origin, hanging down -y (rotated about the root)
  const HATSUNE = {
    x: -0.36, z: -0.22,
    hipY: 0.60,                              // model-space hip height (before scaling)
    seatY: 0.93, scale: 0.50,                // car-local seat height / uniform scale
    head: [-0.36, 1.078, -0.105],
    pivot: [-0.36, 0.983, -0.087],           // neck base the head turns around
    eyeY: 0.006,                             // eye line height (head-local)
    tailL: [-0.108, 0.052, 0.045],           // twin-tail roots (head-local)
    tailR: [0.108, 0.052, 0.045]
  };

  // flat-shaded triangle oriented outwards from ctr (for the tiny spade ornament)
  function addOutTri(m, a, b, c, ctr, col) {
    let n = M.cross(M.sub(b, a), M.sub(c, a));
    if (M.len(n) < 1e-9) return;
    n = M.norm(n);
    const cen = M.v3((a.x + b.x + c.x) / 3, (a.y + b.y + c.y) / 3, (a.z + b.z + c.z) / 3);
    let q = b, r = c;
    if (M.dot(n, M.sub(cen, ctr)) < 0) { q = c; r = b; n = M.mul(n, -1); }
    const i0 = m.vertex(a, n, col);
    m.vertex(q, n, col); m.vertex(r, n, col);
    m.idx.push(i0, i0 + 1, i0 + 2);
  }

  function makeHatsune() {
    // vertex colours stay clear of the car shader's paint / glass / lamp / tail ranges
    const skin = [0.93, 0.81, 0.72];
    const hair = [0.27, 0.11, 0.43], hairD = [0.22, 0.09, 0.36], hairHi = [0.292, 0.135, 0.475];
    const white = [0.92, 0.92, 0.95];
    const black = [0.075, 0.072, 0.095];
    const gold = [0.88, 0.70, 0.22];
    const eyeC = [0.27, 0.11, 0.46];
    const matC = [0.19, 0.175, 0.215];
    const seatC = [0.22, 0.18, 0.26], seatC2 = [0.16, 0.135, 0.19];
    const HX = HATSUNE.x, HZ = HATSUNE.z;

    // ---- car-local: cabin floor mat + passenger seat (unscaled) ----
    // the car body loft has no cabin cut-out, so this dark mat covers its red
    // top surface inside the greenhouse (the red hood ahead stays visible)
    const seat = new Mesh();
    // cabin mat hides the painted body top inside the greenhouse (no cut-out
    // in the car hull); its front edge stops at the windscreen base
    seat.add(box(1.30, 0.09, 1.82, matC, 0, 0.913, 0.04));            // top 0.958
    seat.add(box(0.26, 0.04, 0.26, seatC, HX, 0.955, HZ + 0.04));    // cushion top 0.975
    seat.add(box(0.23, 0.13, 0.065, seatC2, HX, 1.02, HZ + 0.12));    // backrest 0.955..1.085

    // ---- body (model space: hip point at HX, 0.60, HZ; scaled in main.js) ----
    // NOTE: every part below is authored in car-local metres as if Hatsune
    // were full size, then drawn at HATSUNE.scale around the hip point.
    const body = new Mesh();
    // white blouse (waist -> shoulders)
    body.add(cylinder(0.105, 0.152, 0.36, 6, white, 0, true), function (p) {
      return M.v3(HX + p.x * 1.12, 0.60 + p.y, HZ + 0.08 + p.z * 0.72);
    });
    // black bodice / corset over the lower torso
    body.add(cylinder(0.113, 0.150, 0.16, 6, black, 0, false), function (p) {
      return M.v3(HX + p.x * 1.17, 0.598 + p.y, HZ + 0.08 + p.z * 0.79);
    });
    // black collar
    body.add(cylinder(0.078, 0.052, 0.05, 6, black, 0, false), function (p) {
      return M.v3(HX + p.x * 1.08, 0.93 + p.y, HZ + 0.085 + p.z * 0.9);
    });
    // neck
    body.add(cylinder(0.034, 0.032, 0.105, 5, skin, 0, false), function (p) {
      return M.v3(HX + p.x, 0.945 + p.y, HZ + 0.10 + p.z);
    });
    // black ribbon at the chest
    body.add(box(0.09, 0.042, 0.03, black, HX, 0.835, HZ - 0.018));
    // puff sleeves, arms resting on the lap, hands
    for (const sx of [-1, 1]) {
      const shx = HX + sx * 0.165;
      body.add(sphere(0.078, 5, 2, white, 0.85), function (p) {
        return M.v3(shx + p.x, 0.885 + p.y, HZ + 0.075 + p.z);
      });
      addTube(body, [[shx, 0.865, HZ + 0.085], [HX + sx * 0.108, 0.685, HZ - 0.10]], [0.036, 0.028], 4,
        function () { return skin; });
      body.add(sphere(0.032, 4, 2, skin, 0.85), function (p) {
        return M.v3(HX + sx * 0.104 + p.x, 0.678 + p.y, HZ - 0.118 + p.z);
      });
    }

    // ---- head (head-local, origin at the head centre) ----
    const head = new Mesh();
    head.add(sphere(0.100, 8, 4, skin, 1.0));                    // face / skull
    head.add(sphere(0.112, 7, 4, hair, 1.0), function (p) {      // hair cap over top + back
      return M.v3(p.x, p.y + 0.018, p.z + 0.036);
    });
    head.add(box(0.17, 0.05, 0.04, hair, 0, 0.076, -0.086));     // bangs over the forehead
    for (const sx of [-1, 1]) {
      head.add(box(0.032, 0.16, 0.048, hair, sx * 0.1, -0.008, -0.028));   // side locks
    }
    // white headdress band with small frill puffs at both ends
    head.add(box(0.205, 0.048, 0.115, white, 0, 0.112, 0.018));
    for (const sx of [-1, 1]) {
      head.add(sphere(0.03, 4, 2, white, 1.0), function (p) {
        return M.v3(sx * 0.104 + p.x, 0.108 + p.y, 0.018 + p.z);
      });
    }
    // black ribbon bow on top of the headdress (two angled loops + knot)
    for (const sx of [-1, 1]) {
      const a = sx * 0.5, ca = Math.cos(a), sa = Math.sin(a);
      head.add(box(0.07, 0.038, 0.026, black, 0, 0, 0), function (p) {
        return M.v3(0.02 + sx * 0.036 + p.x * ca - p.y * sa, 0.138 + p.x * sa + p.y * ca, 0.022 + p.z);
      });
    }
    head.add(box(0.03, 0.036, 0.032, black, 0.02, 0.138, 0.022));
    // gold spade hair ornament on the right side (+x), facing outwards
    (function () {
      const cx = 0.108, cy = 0.07, cz = -0.03, ry = 0.036, rz = 0.028, th = 0.007;
      const T = M.v3(cx, cy + ry, cz), B = M.v3(cx, cy - ry, cz);
      const F = M.v3(cx, cy, cz - rz), K = M.v3(cx, cy, cz + rz);
      const O = M.v3(cx + th, cy, cz), I = M.v3(cx - th, cy, cz);
      const ctr = M.v3(cx, cy, cz);
      addOutTri(head, O, T, F, ctr, gold); addOutTri(head, O, F, B, ctr, gold);
      addOutTri(head, O, B, K, ctr, gold); addOutTri(head, O, K, T, ctr, gold);
      addOutTri(head, I, F, T, ctr, gold); addOutTri(head, I, B, F, ctr, gold);
      addOutTri(head, I, K, B, ctr, gold); addOutTri(head, I, T, K, ctr, gold);
      // little stem: inverted 3-sided cone below the diamond
      head.add(cylinder(0.011, 0.0006, 0.022, 3, gold, 0, false), function (p) {
        return M.v3(cx + p.x, cy - ry - p.y, cz - p.z);
      });
    })();

    // ---- eyes (head-local, both in one mesh so one y-scale blinks them) ----
    const eyes = new Mesh();
    for (const sx of [-1, 1]) {
      eyes.add(sphere(0.024, 5, 3, eyeC, 1.3), function (p) {
        return M.v3(sx * 0.044 + p.x * 0.82, HATSUNE.eyeY + p.y, -0.094 + p.z * 0.55);
      });
    }

    // ---- twin tails (root at origin, hanging down with a slight back curve) ----
    function makeTail() {
      const m = new Mesh();
      addTube(m, [[0, 0, 0], [0, -0.27, 0.024], [0, -0.50, 0.078]], [0.056, 0.050, 0.012], 6,
        function (t) { return colMix(hairD, hairHi, M.smoothstep(0.0, 1.0, t)); }, M.v3(0, -0.25, 0.025));
      return m.build();
    }

    return {
      seat: seat.build(), body: body.build(), head: head.build(), eyes: eyes.build(),
      tailL: makeTail(), tailR: makeTail()
    };
  }

  DD.MeshLib = {
    makeHatsune: makeHatsune, HATSUNE: HATSUNE,
    makePine: makePine, makeBroadleaf: makeBroadleaf, makePalm: makePalm,
    makeCactus: makeCactus, makeRock: makeRock, makeDeadTree: makeDeadTree,
    makeBush: makeBush, makePost: makePost, makeRail: makeRail,
    makeGrass: makeGrass, makeFlower: makeFlower,
    makeTunnelSegment: makeTunnelSegment, makeTunnelLamp: makeTunnelLamp,
    makePortal: makePortal, makeBridgeDeck: makeBridgeDeck,
    makeBridgePier: makeBridgePier, makeAbutment: makeAbutment,
    makeLampPost: makeLampPost, makeLampOrb: makeLampOrb,
    makeCarBody: makeCarBody, makeWheel: makeWheel
  };
})(window.DD = window.DD || {});
