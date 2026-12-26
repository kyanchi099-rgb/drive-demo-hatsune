/* ------------------------------------------------------------------
   terrain.js -- road-aligned terrain chunks, prop scattering, road ribbon
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const M = DD.M, Road = DD.Road, Biome = DD.Biome;
  const Forks = DD.Forks, Cities = DD.Cities;

  const CHUNK_LEN = 64;       // metres per terrain chunk
  const ROWS = 16;            // quads along the road
  const SEG = CHUNK_LEN / ROWS;
  const SIDES = 30;           // lateral columns per side
  const FAR_T = 780;          // lateral extent of terrain
  const WATER = DD.Terrain.WATER;

  // lateral sample offsets: dense next to the road, sparse far away.
  // fixed near columns give a clean corridor for tunnel bores / bridge decks.
  const TCOLS = (function () {
    const right = [7.0, 7.285, 9.8, 12.8, 16.5];
    const rest = SIDES - right.length;
    for (let i = 1; i <= rest; i++) {
      const u = i / rest;
      right.push(16.5 + Math.pow(u, 2.05) * (FAR_T - 16.5));
    }
    const left = right.slice().reverse().map(function (v) { return -v; });
    return left.concat(right);
  })();
  const NCOL = TCOLS.length;

  // shared grid index buffer for every chunk
  const GRID_IDX = (function () {
    const idx = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < NCOL - 1; c++) {
        const a = r * NCOL + c, b = a + 1, d = a + NCOL, e = d + 1;
        idx.push(a, b, d, b, e, d);
      }
    }
    return new Uint16Array(idx);
  })();

  function terrainAt(s, t, f) {
    // returns world position + elevation (f is the road frame at s)
    const wx = f.p.x + f.r.x * t, wz = f.p.z + f.r.z * t;
    const y = DD.Terrain.height(s, t);
    return { x: wx, y: y, z: wz };
  }

  // ---------------- prop selection -----------------------------------
  const TYPES = ['pine', 'broadleaf', 'palm', 'cactus', 'rock', 'deadtree', 'bush', 'post'];
  // weights per biome: pine broadleaf palm cactus rock deadtree bush
  const MIX = {
    snow:    [0.46, 0.00, 0.00, 0.00, 0.34, 0.14, 0.06],
    desert:  [0.00, 0.00, 0.22, 0.34, 0.36, 0.08, 0.00],
    forest:  [0.32, 0.38, 0.00, 0.00, 0.07, 0.06, 0.17],
    meadow:  [0.10, 0.30, 0.00, 0.00, 0.12, 0.06, 0.42],
    volc:    [0.00, 0.00, 0.00, 0.00, 0.52, 0.42, 0.06],
    coast:   [0.03, 0.05, 0.64, 0.00, 0.20, 0.02, 0.06]
  };
  // wind sway amplitude per prop type (stored in the instance tint alpha)
  const SWAY = {
    pine: 0.055, broadleaf: 0.075, palm: 0.14, bush: 0.07,
    cactus: 0, rock: 0, deadtree: 0, post: 0, rail: 0, grass: 1.15, flower: 1.0
  };

  function pickType(r, b) {
    const keys = ['snow', 'desert', 'forest', 'meadow', 'volc', 'coast'];
    const ws = [b.snow, b.desert, b.forest, b.meadow, b.volc, b.coast];
    let total = 0;
    const acc = [];
    for (let i = 0; i < keys.length; i++) {
      const mix = MIX[keys[i]];
      for (let j = 0; j < mix.length; j++) {
        const w = ws[i] * mix[j];
        total += w; acc.push(w);
      }
    }
    let x = r() * total;
    for (let i = 0; i < acc.length; i++) {
      x -= acc[i];
      if (x <= 0) return TYPES[i % 7];
    }
    return 'bush';
  }

  // ---------------- structure placement helpers ----------------------
  const TUN_W = 9.4, TUN_SPR = 3.6, TUN_ARCH = 4.8;

  // local basis (right-handed): X = -right, Y = up, Z = forward along the road.
  // flip rotates 180 degrees about the road axis (X = +right, Z = backward).
  function instMat(s, lat, up, flip, sz) {
    const f = Road.frame(s, {});
    const sx = flip ? 1 : -1;
    const mat = M.mat4();
    mat[0] = f.r.x * sx; mat[1] = f.r.y * sx; mat[2] = f.r.z * sx; mat[3] = 0;
    mat[4] = f.u.x;      mat[5] = f.u.y;      mat[6] = f.u.z;      mat[7] = 0;
    mat[8] = -f.f.x * sx * sz; mat[9] = -f.f.y * sx * sz; mat[10] = -f.f.z * sx * sz; mat[11] = 0;
    mat[12] = f.p.x + f.r.x * lat + f.u.x * up;
    mat[13] = f.p.y + f.r.y * lat + f.u.y * up;
    mat[14] = f.p.z + f.r.z * lat + f.u.z * up;
    mat[15] = 1;
    return mat;
  }
  function ownerKey(s) { return Math.floor(s / CHUNK_LEN); }
  function identMatAt(x, y, z) {
    const mat = M.mat4();
    M.fromRotationTranslationScale(mat, 0, 0, 0, M.v3(x, y, z), 1, 1, 1);
    return mat;
  }
  // road-aligned building / slab matrix: local X = lateral, Y = up (road grade),
  // Z = along the road; yaw rotates about the local up axis, then non-uniform scale
  function cityMat(s, lat, up, yaw, sx, sy, sz) {
    const f = Road.frame(s, {});
    const cy = Math.cos(yaw), syw = Math.sin(yaw);
    // X0 = -right, Z0 = forward  (same right-handed basis as instMat)
    const x0 = -f.r.x, x1 = -f.r.y, x2 = -f.r.z;
    const ax = x0 * cy + f.f.x * syw, ay = x1 * cy + f.f.y * syw, az = x2 * cy + f.f.z * syw;
    const bx = f.f.x * cy - x0 * syw, by = f.f.y * cy - x1 * syw, bz = f.f.z * cy - x2 * syw;
    const mat = M.mat4();
    mat[0] = ax * sx; mat[1] = ay * sx; mat[2] = az * sx; mat[3] = 0;
    mat[4] = f.u.x * sy; mat[5] = f.u.y * sy; mat[6] = f.u.z * sy; mat[7] = 0;
    mat[8] = bx * sz; mat[9] = by * sz; mat[10] = bz * sz; mat[11] = 0;
    mat[12] = f.p.x + f.r.x * lat + f.u.x * up;
    mat[13] = f.p.y + f.r.y * lat + f.u.y * up;
    mat[14] = f.p.z + f.r.z * lat + f.u.z * up;
    mat[15] = 1;
    return mat;
  }

  function addBridgeParts(st, key, push) {
    const len = st.s1 - st.s0;
    // deck + parapet segments (scaled along z to meet exactly)
    const nSeg = Math.max(1, Math.round(len / 4.0));
    const segLen = len / nSeg;
    for (let i = 0; i < nSeg; i++) {
      const sc = st.s0 + (i + 0.5) * segLen;
      if (ownerKey(sc) !== key) continue;
      push('bridgeDeck', instMat(sc, 0, 0, false, segLen / 4.0), [1, 1, 1], 0);
    }
    // abutments at both ends
    for (const sa of [st.s0 + 1.1, st.s1 - 1.1]) {
      if (ownerKey(sa) === key) push('abutment', instMat(sa, 0, 0, false, 1), [1, 1, 1], 0);
    }
    // piers + lamps
    const nP = Math.max(2, Math.round(len / 26.0));
    for (let i = 0; i < nP; i++) {
      const sc = st.s0 + len * (i + 0.5) / nP;
      if (ownerKey(sc) !== key) continue;
      push('bridgePier', instMat(sc, 0, 0, false, 1), [1, 1, 1], 0);
      if (i % 2 === 0) {
        for (const side of [-1, 1]) {
          const lat = side * 10.02;
          const flip = side > 0;   // arm (local -X) always points toward the road
          push('lampPost', instMat(sc, lat, 0.70, flip, 1), [1, 1, 1], 0);
          const f = Road.frame(sc, {});
          const dx = flip ? -1.0 : 1.0;   // lamp head is 1 m inward of the pole
          const hh = 0.70 + 4.95;
          const ox = f.p.x + f.r.x * (lat + dx) + f.u.x * hh;
          const oy = f.p.y + f.r.y * (lat + dx) + f.u.y * hh;
          const oz = f.p.z + f.r.z * (lat + dx) + f.u.z * hh;
          push('lampOrb', identMatAt(ox, oy, oz), [1, 1, 1], -2);
        }
      }
    }
  }

  function addTunnelParts(st, key, push) {
    const len = st.s1 - st.s0;
    const nSeg = Math.max(1, Math.ceil(len / 8.0 - 1e-6));
    const segLen = len / nSeg;
    const lampY = TUN_SPR + TUN_ARCH * Math.sqrt(1 - (4.2 / TUN_W) * (4.2 / TUN_W)) - 0.22;
    for (let i = 0; i < nSeg; i++) {
      const sc = st.s0 + (i + 0.5) * segLen;
      if (ownerKey(sc) !== key) continue;
      const sz = segLen / 8.0;
      // overlap neighbours slightly so curved joints stay closed
      push('tunnelSeg', instMat(sc, 0, 0, false, (segLen + 1.3) / 8.0), [1, 1, 1], -3);
      for (const sx of [-1, 1]) {
        push('tunnelLamp', instMat(sc, sx * 4.2, lampY, false, sz), [1, 1, 1], -2);
      }
    }
    if (ownerKey(st.s0) === key) push('portal', instMat(st.s0, 0, 0, false, 1), [1, 1, 1], 0);
    if (ownerKey(st.s1) === key) push('portal', instMat(st.s1, 0, 0, true, 1), [1, 1, 1], 0);
  }

  // ---------------- chunk generation ---------------------------------
  function makeChunk(key) {
    const s0 = key * CHUNK_LEN;
    const vcount = (ROWS + 1) * NCOL;
    const data = new Float32Array(vcount * 9);
    const frames = [];

    // positions
    for (let r = 0; r <= ROWS; r++) {
      const s = s0 + r * SEG;
      const f = Road.frame(s);
      frames.push(f);
      for (let c = 0; c < NCOL; c++) {
        const t = TCOLS[c];
        const wx = f.p.x + f.r.x * t, wz = f.p.z + f.r.z * t;
        const y = DD.Terrain.height(s, t);
        const o = (r * NCOL + c) * 9;
        data[o] = wx; data[o + 1] = y; data[o + 2] = wz;
      }
    }
    // normals + colours
    for (let r = 0; r <= ROWS; r++) {
      const s = s0 + r * SEG;
      const r0 = Math.max(0, r - 1), r1 = Math.min(ROWS, r + 1);
      for (let c = 0; c < NCOL; c++) {
        const c0 = Math.max(0, c - 1), c1 = Math.min(NCOL - 1, c + 1);
        const oa = (r * NCOL + c0) * 9, ob = (r * NCOL + c1) * 9;
        const oc = (r0 * NCOL + c) * 9, od = (r1 * NCOL + c) * 9;
        const a = M.v3(data[oa], data[oa + 1], data[oa + 2]);
        const b = M.v3(data[ob], data[ob + 1], data[ob + 2]);
        const cc = M.v3(data[oc], data[oc + 1], data[oc + 2]);
        const d = M.v3(data[od], data[od + 1], data[od + 2]);
        let n = M.norm(M.cross(M.sub(b, a), M.sub(d, cc)));
        if (n.y < 0) n = M.mul(n, -1);
        const o = (r * NCOL + c) * 9;
        data[o + 3] = n.x; data[o + 4] = n.y; data[o + 5] = n.z;
        const wx = data[o], y = data[o + 1], wz = data[o + 2];
        let col = Biome.groundColor(wx, wz, 1 - n.y, y);
        // urban plateau: blend the ground toward dry pavement / packed earth
        const cp = Cities ? Cities.plateau(s, TCOLS[c]) : 0;
        if (cp > 0.002) {
          const uv = 0.5 + 0.5 * M.vnoise2(wx * 0.045 + 4.0, wz * 0.045 - 2.0);
          const k = cp * 0.70;
          col = [col[0] + (0.42 + 0.10 * uv - col[0]) * k,
                 col[1] + (0.41 + 0.09 * uv - col[1]) * k,
                 col[2] + (0.39 + 0.08 * uv - col[2]) * k];
        }
        data[o + 6] = col[0]; data[o + 7] = col[1]; data[o + 8] = col[2];
      }
    }

    // ---- props ------------------------------------------------------
    const rnd = M.rng(DD.mixSeed(((key * 2654435761) ^ 0x9e3779b9) >>> 0, DD.seed >>> 0));
    const buckets = {};
    function push(type, mat, tint, sway) {
      const arr = buckets[type] || (buckets[type] = []);
      for (let i = 0; i < 16; i++) arr.push(mat[i]);
      arr.push(tint[0], tint[1], tint[2], sway === undefined ? (SWAY[type] || 0) : sway);
    }
    function makeMat(wx, wy, wz, yaw, tiltX, tiltZ, scale) {
      const mat = M.mat4();
      M.fromRotationTranslationScale(mat, yaw, tiltX, tiltZ, M.v3(wx, wy, wz), scale, scale, scale);
      return mat;
    }

    const ATTEMPTS = 62;
    for (let i = 0; i < ATTEMPTS; i++) {
      const s = s0 + 2 + rnd() * (CHUNK_LEN - 4);
      const side = rnd() < 0.5 ? -1 : 1;
      const tr = rnd();
      const t = side * (11 + Math.pow(tr, 1.9) * 230);
      const f = Road.frame(s, {});
      const wx = f.p.x + f.r.x * t, wz = f.p.z + f.r.z * t;
      const y = DD.Terrain.height(s, t);
      if (y < WATER + 0.35) continue;
      if (DD.Structs && DD.Structs.blocked(s, t)) continue;

      const b = Biome.at(wx, wz);
      // thin out inside the volcanic core a little
      let type = pickType(rnd, b);
      // palms only grow near water (oases / lakesides / coasts).
      // elsewhere they fall back to dry scrub or rock.
      if (type === 'palm' && y > WATER + 6.5) {
        type = b.coast > 0.35 ? (rnd() < 0.55 ? 'bush' : 'rock')
                              : (rnd() < 0.5 ? 'cactus' : 'rock');
      }
      let scale = 0.8 + rnd() * 0.9;
      if (type === 'rock') scale = 0.5 + rnd() * 1.9 + Math.min(1.2, Math.abs(t) / 120);
      else if (type === 'cactus') scale = 0.65 + rnd() * 0.75;
      else if (type === 'bush') scale = 0.65 + rnd() * 0.8;
      else if (type === 'palm') scale = 0.8 + rnd() * 0.65;
      else scale *= (0.85 + Math.min(0.9, Math.abs(t) / 150));

      const yaw = rnd() * M.TAU;
      const tiltX = (rnd() - 0.5) * 0.10, tiltZ = (rnd() - 0.5) * 0.10;
      // snow-dusted / sun-bleached / autumn tint
      let tint = [0.92 + rnd() * 0.16, 0.92 + rnd() * 0.16, 0.90 + rnd() * 0.16];
      const wsum = b.snow + b.desert + b.forest + b.meadow + b.volc + b.coast + 1e-4;
      const snowK = b.snow / wsum, volcK = b.volc / wsum, desK = b.desert / wsum;
      tint = [tint[0] * (1 - 0.35 * snowK + 0.08 * desK) * (1 - 0.55 * volcK),
              tint[1] * (1 - 0.18 * snowK + 0.02 * desK) * (1 - 0.58 * volcK),
              tint[2] * (1 + 0.18 * snowK - 0.12 * desK) * (1 - 0.56 * volcK)];
      if ((type === 'broadleaf' || type === 'bush' || type === 'pine') && b.autumn > 0.62) {
        const k = M.smoothstep(0.62, 0.85, b.autumn);
        tint = [tint[0] * (1 + 0.35 * k), tint[1] * (1 - 0.05 * k), tint[2] * (1 - 0.45 * k)];
      }
      // distant trees are generated slightly larger for a fuller silhouette
      push(type, makeMat(wx, y - 0.18 * scale, wz, yaw, tiltX, tiltZ, scale), tint);
    }

    // ---- ground cover: meadow / forest grass tufts and wildflowers -----
    const FLOWER_HUES = [[1.0, 1.0, 1.0], [1.0, 0.93, 0.64], [1.0, 0.72, 0.84],
                         [0.82, 0.78, 1.0], [1.0, 0.86, 0.52]];
    const GRASS_TRIES = 120, FLOWER_TRIES = 24;
    for (let i = 0; i < GRASS_TRIES + FLOWER_TRIES; i++) {
      const isFlower = i >= GRASS_TRIES;
      const s = s0 + rnd() * CHUNK_LEN;
      const side = rnd() < 0.5 ? -1 : 1;
      const t = side * (9.9 + Math.pow(rnd(), 1.5) * (isFlower ? 22 : 30));
      const f = Road.frame(s, {});
      const wx = f.p.x + f.r.x * t, wz = f.p.z + f.r.z * t;
      const y = DD.Terrain.height(s, t);
      if (y < WATER + 0.35) continue;
      if (DD.Structs && DD.Structs.blocked(s, t)) continue;
      const b = Biome.at(wx, wz);
      // sandy beach strip: no grass or flowers on the sand
      if (b.coast > 0.30 && y < WATER + 3.3) continue;
      const wsum = b.snow + b.desert + b.forest + b.meadow + b.volc + b.coast + 1e-4;
      const lush = (b.meadow + b.forest * 0.58) / wsum;
      const dry = b.desert / wsum;
      if (isFlower) {
        // wildflowers in drifts: clumped by a low-frequency field
        const drift = 0.5 + 0.5 * Math.sin(wx * 0.085 + 1.3) * Math.sin(wz * 0.075 - 0.7);
        if (rnd() > lush * (0.30 + 0.95 * drift)) continue;
        const hue = FLOWER_HUES[(rnd() * FLOWER_HUES.length) | 0];
        const tint = [hue[0] * (0.88 + rnd() * 0.2), hue[1] * (0.88 + rnd() * 0.2), hue[2] * (0.88 + rnd() * 0.2)];
        const sc = 0.85 + rnd() * 0.6;
        push('flower', makeMat(wx, y - 0.02, wz, rnd() * M.TAU, 0, 0, sc), tint, 1.0);
      } else {
        const p = lush + dry * 0.22 + (b.volc / wsum) * 0.04 + (b.snow / wsum) * 0.05;
        if (rnd() > p) continue;
        const g = 0.78 + rnd() * 0.34;
        const tint = dry > 0.35
          ? [g * 1.16, g * 0.95, g * 0.58]
          : (b.meadow / wsum > 0.5 ? [g * 0.94, g * 1.04, g * 0.80] : [g * 0.86, g * 1.0, g * 0.78]);
        const sc = 0.72 + rnd() * 0.95;
        push('grass', makeMat(wx, y - 0.02, wz, rnd() * M.TAU,
          (rnd() - 0.5) * 0.14, (rnd() - 0.5) * 0.14, sc), tint, 1.15);
      }
    }

    // ---- W-beam guardrails along the outside of tighter bends ---------
    function headingAt(s) {
      const f = Road.frame(s, {});
      return Math.atan2(-f.f.x, -f.f.z);
    }
    function curvAt(s) {
      let a = headingAt(s + 2) - headingAt(s - 2);
      while (a > Math.PI) a -= M.TAU;
      while (a < -Math.PI) a += M.TAU;
      return a / 4;
    }
    for (let s = s0; s < s0 + CHUNK_LEN - 0.01; s += 4) {
      const c0 = curvAt(s - 4), c1 = curvAt(s), c2 = curvAt(s + 4);
      if (Math.min(Math.abs(c0), Math.abs(c1), Math.abs(c2)) < 0.0016) continue;
      const side = c1 > 0 ? 1 : -1;            // outside of the bend
      if (DD.Structs && DD.Structs.blocked(s + 2, side * 9.3)) continue;
      if (Forks && Forks.inSplit && Forks.inSplit(s + 2)) continue;
      // on the outside of a bend the 4 m centreline step maps to a longer arc
      const stretch = 1 + Math.abs(c1) * 9.22;
      const f = Road.frame(s + 2, {});
      const bx = M.mul(f.r, -side), by = f.u, bz = M.mul(f.f, side * stretch);
      const mat = M.mat4();
      mat[0] = bx.x; mat[1] = bx.y; mat[2] = bx.z; mat[3] = 0;
      mat[4] = by.x; mat[5] = by.y; mat[6] = by.z; mat[7] = 0;
      mat[8] = bz.x; mat[9] = bz.y; mat[10] = bz.z; mat[11] = 0;
      mat[12] = f.p.x + f.r.x * side * 9.22;
      mat[13] = f.p.y - 0.30;
      mat[14] = f.p.z + f.r.z * side * 9.22;
      mat[15] = 1;
      push('rail', mat, [1, 1, 1], -1);
    }

    // roadside marker posts, placed analytically so they form an even rhythm
    for (let s = Math.ceil(s0 / 12) * 12; s < s0 + CHUNK_LEN; s += 12) {
      if (s < s0) continue;
      if (Forks && Forks.inSplit && Forks.inSplit(s)) continue;
      const f = Road.frame(s, {});
      for (let side = -1; side <= 1; side += 2) {
        const t = side * 9.85;
        if (DD.Structs && DD.Structs.blocked(s, t)) continue;
        const wx = f.p.x + f.r.x * t, wz = f.p.z + f.r.z * t;
        const y = Road.y(s) - 0.34;
        const mat = M.mat4();
        M.fromRotationTranslationScale(mat, 0, 0, 0, M.v3(wx, y, wz), 1, 1, 1);
        push('post', mat, [1, 1, 1], 0);
      }
    }

    // ---- city districts: buildings, sidewalks, street lamps ----------
    if (Cities) {
      // sidewalk segments follow the chunk grid (8 m pieces, both sides)
      for (let ss = s0; ss < s0 + CHUNK_LEN - 0.01; ss += 8) {
        const sm = ss + 4;
        if (!Cities.near(sm, 6).length) continue;
        for (const side of [-1, 1]) {
          push('cityWalk', cityMat(sm, side * 12.5, -0.36, 0, 5.6, 0.42, 8.05), [1, 1, 1], 0);
        }
      }
      const CITY_LAMP = Cities.LAMP;
      const cityList = Cities.near(s0 + CHUNK_LEN * 0.5, 90);
      for (let ci = 0; ci < cityList.length; ci++) {
        const c = cityList[ci];
        // lamp posts along both sidewalks
        for (let sc = c.s0 + 14; sc < c.s1 - 8; sc += CITY_LAMP) {
          if (ownerKey(sc) !== key) continue;
          const fr = Road.frame(sc, {});
          const WALK_TOP = 0.06;   // sidewalk top = -0.36 + 0.42
          for (const side of [-1, 1]) {
            const lat = side * 10.5;
            const flip = side > 0;
            push('lampPost', instMat(sc, lat, WALK_TOP, flip, 1), [1, 1, 1], 0);
            const dx = flip ? -1.0 : 1.0;
            const hh = WALK_TOP + 4.95;   // orb hangs just under the lamp head
            push('lampOrb', identMatAt(fr.p.x + fr.r.x * (lat + dx) + fr.u.x * hh,
                                       fr.p.y + fr.r.y * (lat + dx) + fr.u.y * hh,
                                       fr.p.z + fr.r.z * (lat + dx) + fr.u.z * hh), [1, 1, 1], -2);
          }
        }
        // buildings owned by this chunk (with a concrete apron under each)
        const blds = Cities.buildings(c);
        for (let bi = 0; bi < blds.length; bi++) {
          const b = blds[bi];
          if (ownerKey(b.s) !== key) continue;
          const meta = Cities.META[b.type];
          push('bldPad', cityMat(b.s, b.lat, -0.30, b.yaw,
            meta.hw * 2 * b.sx + 2.4, 0.20, meta.hd * 2 * b.sz + 2.4), [1, 1, 1], 0);
          push(b.type, cityMat(b.s, b.lat, -0.28, b.yaw, b.sx, b.sy, b.sz), b.tint, -4);
        }
      }
    }

    // ---- structures: bridges and tunnels owned by this chunk ---------
    const ST = DD.Structs;
    const kLo = Math.floor((s0 - 220) / ST.SITE), kHi = Math.floor((s0 + CHUNK_LEN + 220) / ST.SITE);
    for (let k = kLo; k <= kHi; k++) {
      const st = ST.site(k);
      if (!st) continue;
      if (st.s1 + 30 < s0 || st.s0 - 30 > s0 + CHUNK_LEN) continue;
      if (st.type === 'bridge') addBridgeParts(st, key, push);
      else addTunnelParts(st, key, push);
    }

    const groups = [];
    for (const type in buckets) {
      const arr = buckets[type];
      groups.push({ type: type, data: new Float32Array(arr), count: arr.length / 20 });
    }
    return { key: key, data: data, vcount: vcount, groups: groups };
  }

  // ---------------- road ribbon (rebuilt every frame) ----------------
  // Outside forks the ribbon follows the centreline. At a fork the road
  // splits into two branches: the chosen branch swings to one side and
  // rejoins the centreline at f.s1, while the unchosen branch peels off to
  // the opposite side and keeps drifting towards the horizon (f.sExt).
  // Near the split (centre separation < 2*9.5 m) both branches overlap and
  // are drawn as one widened ribbon; once they are apart each branch gets
  // its own ribbon. Past s1 the centreline ribbon resumes alongside the far
  // unchosen branch.
  const ROAD_T = [-9.5, -7.2, -3.6, 0, 3.6, 7.2, 9.5];
  const ROAD_COLS = ROAD_T.length;
  const MERGE_COLS = 11;          // columns across the widened split ribbon
  const ROAD_STEP = 2.0;
  const ROAD_BEHIND = 48;
  const ROAD_AHEAD = 560;
  const ROAD_CAP_VERTS = 12000;
  const ROAD_CAP_INDEX = 65536;

  function roadLift(at) {
    if (at <= 7.2) return 0.075 - 0.045 * (at / 7.2) * (at / 7.2);
    return 0.030 - 0.165 * (at - 7.2);
  }

  function buildRoad(carS) {
    const s0 = Math.floor((carS - ROAD_BEHIND) / ROAD_STEP) * ROAD_STEP;
    const rows = Math.ceil((ROAD_BEHIND + ROAD_AHEAD) / ROAD_STEP) + 1;
    const sEnd = s0 + (rows - 1) * ROAD_STEP;
    const forks = (Forks && Forks.range) ? Forks.range(s0, sEnd) : [];
    const SEP = 19.0;               // centre separation at which ribbons part

    function forkOfRow(sa, sb) {
      for (let i = 0; i < forks.length; i++) {
        const f = forks[i];
        if (sa >= f.s0 - 1e-6 && sb <= f.sExt + 1e-6) return f;
      }
      return null;
    }

    // Quad runs by topology:
    //   flat  -- single centreline ribbon
    //   merge -- widened ribbon covering both overlapping branches; the
    //            shader picks the nearer branch centre from aM / aM2
    //   pair  -- two separate ribbons: the first follows the chosen branch
    //            (or the resumed centreline past s1), the second the far
    //            unchosen branch
    const strips = [];
    for (let r = 0; r < rows - 1; r++) {
      const sa = s0 + r * ROAD_STEP, sb = sa + ROAD_STEP;
      const fk = forkOfRow(sa, sb);
      let kind = 'flat';
      if (fk && Forks) {
        const sepMid = Math.abs(Forks.chosenAt(fk, sa + 1) - Forks.otherAt(fk, sa + 1));
        kind = sepMid < SEP ? 'merge' : 'pair';
      }
      const last = strips.length ? strips[strips.length - 1] : null;
      if (last && last.fork === fk && last.kind === kind && last.r1 === r) last.r1 = r + 1;
      else strips.push({ fork: fk, kind: kind, r0: r, r1: r + 1 });
    }

    let vcount = 0;
    for (let i = 0; i < strips.length; i++) {
      const st = strips[i];
      const nCols = st.kind === 'merge' ? MERGE_COLS : ROAD_COLS;
      const nRibbon = st.kind === 'pair' ? 2 : 1;
      vcount += (st.r1 - st.r0 + 1) * nCols * nRibbon;
    }
    const data = new Float32Array(vcount * 10);
    const idx = [];
    let vo = 0;   // vertex index cursor

    function putVert(f, tw, y, s, aT, aM, aM2) {
      const o = vo * 10;
      data[o]     = f.p.x + f.r.x * tw;
      data[o + 1] = y;
      data[o + 2] = f.p.z + f.r.z * tw;
      data[o + 3] = f.u.x; data[o + 4] = f.u.y; data[o + 5] = f.u.z;
      data[o + 6] = aT;   // lateral coordinate (local on branch strips, world on merged)
      data[o + 7] = s;    // distance along the road
      data[o + 8] = aM;   // first branch centre (world lateral, 0 on plain strips)
      data[o + 9] = aM2;  // second branch centre (world lateral, 0 on plain strips)
    }

    function emitStrip(st) {
      const nRows = st.r1 - st.r0 + 1;
      const cols = st.kind === 'merge' ? MERGE_COLS : ROAD_COLS;
      const nRibbon = st.kind === 'pair' ? 2 : 1;
      const base = vo;
      for (let br = 0; br < nRibbon; br++) {
        for (let rr = 0; rr < nRows; rr++) {
          const s = s0 + (st.r0 + rr) * ROAD_STEP;
          const f = Road.frame(s);
          const fk = st.fork;
          if (st.kind === 'merge') {
            const oc = Forks.chosenAt(fk, s), oo = Forks.otherAt(fk, s);
            const lo = Math.min(oc, oo) - 9.5, hi = Math.max(oc, oo) + 9.5;
            const mid = 0.5 * (lo + hi), half = 0.5 * (hi - lo);
            for (let c = 0; c < cols; c++) {
              const q = -1 + 2 * c / (cols - 1);
              const tw = mid + half * q;
              const lc = tw - oc, lO = tw - oo;
              const useChosen = Math.abs(lc) <= Math.abs(lO);
              const local = useChosen ? lc : lO;
              const at = Math.min(9.5, Math.abs(local));
              const baseY = useChosen ? f.p.y : Forks.otherY(fk, s);
              putVert(f, tw, baseY + roadLift(at), s, tw, oc, oo);
              vo++;
            }
          } else if (st.kind === 'pair') {
            const off = br === 0 ? Forks.chosenAt(fk, s) : Forks.otherAt(fk, s);
            const baseY = br === 0 ? f.p.y : Forks.otherY(fk, s);
            for (let c = 0; c < cols; c++) {
              const tCol = ROAD_T[c];
              putVert(f, off + tCol, baseY + roadLift(Math.abs(tCol)), s, tCol, 0, 0);
              vo++;
            }
          } else {
            for (let c = 0; c < cols; c++) {
              const tCol = ROAD_T[c];
              putVert(f, tCol, f.p.y + roadLift(Math.abs(tCol)), s, tCol, 0, 0);
              vo++;
            }
          }
        }
      }
      for (let br = 0; br < nRibbon; br++) {
        const bbase = base + br * nRows * cols;
        for (let rr = 0; rr < nRows - 1; rr++) {
          for (let c = 0; c < cols - 1; c++) {
            const a = bbase + rr * cols + c, b = a + 1;
            const d = a + cols, e = d + 1;
            idx.push(a, b, d, b, e, d);
          }
        }
      }
    }

    for (let i = 0; i < strips.length; i++) emitStrip(strips[i]);
    return { data: data, index: new Uint16Array(idx), count: idx.length, rows: rows, vcount: vo };
  }

  DD.TerrainSys = {
    CHUNK_LEN: CHUNK_LEN, GRID_IDX: GRID_IDX, makeChunk: makeChunk,
    buildRoad: buildRoad, WATER: WATER, ROAD_T: ROAD_T,
    ROAD_STEP: ROAD_STEP, ROAD_BEHIND: ROAD_BEHIND, ROAD_AHEAD: ROAD_AHEAD,
    ROAD_CAP_VERTS: ROAD_CAP_VERTS, ROAD_CAP_INDEX: ROAD_CAP_INDEX
  };
})(window.DD = window.DD || {});
