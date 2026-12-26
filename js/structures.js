/* ------------------------------------------------------------------
   structures.js -- deterministic road-side sites:
   bridge / tunnel structures, splitting forks and city districts
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const M = DD.M, Road = DD.Road, Biome = DD.Biome, Terrain = DD.Terrain;

  // ======================= bridges & tunnels ==========================
  const SITE = 560;            // metres between candidate sites
  const cache = new Map();
  const SEED = DD.seed >>> 0;  // per-run seed: sites/forks/cities move each load

  function hashSite(k) {
    return DD.mixSeed(Math.imul(k | 0, 2246822519) >>> 0, (SEED ^ 0x9e3779b9) >>> 0);
  }

  function hashKey(k, salt) {
    let h = (Math.imul(k | 0, 2246822519) ^ salt) | 0;
    h = Math.imul(h ^ (h >>> 15), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    h = h ^ (h >>> 16);
    return DD.mixSeed(h >>> 0, SEED);
  }

  // deterministic description of site k (or null when the site is empty)
  function makeSite(k) {
    const rnd = M.rng(hashSite(k));
    const a = rnd(), b = rnd(), c = rnd(), d = rnd(), e = rnd();
    let type = null;
    if (a < 0.44) type = 'bridge';
    else if (a < 0.76) type = 'tunnel';
    if (!type) return null;

    const jit = (b - 0.5) * 150;
    const center = k * SITE + jit;
    let len;
    if (type === 'bridge') len = 94 + c * 88;
    else len = 132 + c * 112;
    const s0 = center - len * 0.5, s1 = center + len * 0.5;
    return {
      k: k, type: type, c: center, s0: s0, s1: s1, len: len,
      seed: d, seed2: e,
      y0: Road.y(s0), y1: Road.y(s1)
    };
  }

  function site(k) {
    if (cache.has(k)) return cache.get(k);
    const st = makeSite(k);
    cache.set(k, st);
    return st;
  }

  // all sites whose influence may reach s (spans + fade margin)
  function near(s, margin) {
    margin = margin === undefined ? 40 : margin;
    const lo = Math.floor((s - 170 - margin) / SITE);
    const hi = Math.floor((s + 170 + margin) / SITE);
    const out = [];
    for (let k = lo; k <= hi; k++) {
      const st = site(k);
      if (!st) continue;
      if (s < st.s0 - margin || s > st.s1 + margin) continue;
      out.push(st);
    }
    return out;
  }

  // structure at s (with margin), or null
  function at(s, margin) {
    margin = margin || 0;
    const list = near(s, margin);
    for (let i = 0; i < list.length; i++) {
      if (s >= list[i].s0 - margin && s <= list[i].s1 + margin) return list[i];
    }
    return null;
  }

  // true when ground-level props / rails / posts would intersect a structure
  function structBlocked(s, d) {
    const list = near(s, 6);
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (st.type === 'tunnel') {
        if (s > st.s0 - 4 && s < st.s1 + 4 && d < 15.0) return true;
      } else {
        if (s > st.s0 - 3 && s < st.s1 + 3 && d < 12.2) return true;
      }
    }
    return false;
  }

  // ======================= fork & city plan ==========================
  // Forks and city districts are laid out deterministically in one forward
  // pass over the road. Every event is slid forward in 20 m steps until it
  // clears the bridge/tunnel sites (and, for cities, coastal ground); the
  // resulting lists are cached so every subsystem sees the same sites.
  const FORK_LEN_MIN = 360, FORK_LEN_SPAN = 140;        // chosen branch: split -> rejoin
  const FORK_EXT_MIN = 1000, FORK_EXT_SPAN = 150;      // unchosen branch: split -> horizon run
  const CITY_LEN_MIN = 360, CITY_LEN_SPAN = 150;
  const FORK_GAP_MIN = 900, FORK_GAP_SPAN = 700;       // fork rejoin (s1) -> next fork start
  const CITY_GAP_MIN = 1700, CITY_GAP_SPAN = 1100;     // city end -> next city start
  const SCAN_STEP = 20;
  const forkList = [], cityList = [], eventList = [];
  const forkCache = new Map(), cityCache = new Map();
  const planRndF = M.rng(DD.mixSeed(SEED, 0x4f2a91c3)), planRndC = M.rng(DD.mixSeed(SEED, 0x91c3f2a4));
  let forkCursor = 850, cityCursor = 1450;
  let planLimit = -1;

  function forkParams(j) {
    const rnd = M.rng(hashKey(j, 0x1f3a5c7d));
    return {
      len: Math.round((FORK_LEN_MIN + rnd() * FORK_LEN_SPAN) / 4) * 4,
      extLen: Math.round((FORK_EXT_MIN + rnd() * FORK_EXT_SPAN) / 4) * 4,
      A: 18.0 + rnd() * 8.0,             // chosen branch peak lateral swing (m)
      V: 0.45 + rnd() * 0.08,            // unchosen branch steady sideways drift
      ramp: 95 + rnd() * 20,             // unchosen branch ease-in length (m)
      pick: rnd() < 0.5 ? -1 : 1,        // pre-rolled branch, fixed when planned
      seed: rnd(), seed2: rnd()
    };
  }
  function cityParams(k) {
    const rnd = M.rng(hashKey(k, 0x6c8e9cf5));
    return {
      len: Math.round((CITY_LEN_MIN + rnd() * CITY_LEN_SPAN) / 4) * 4,
      seed: rnd(), seed2: rnd()
    };
  }

  function forkClear(s0, s1) {
    return near((s0 + s1) * 0.5, (s1 - s0) * 0.5 + 62).length === 0;
  }

  // ---- fork branch shapes (pure functions of the fork parameters) ----
  // Chosen branch: swings wide to one side, runs parallel, then merges back
  // into the centreline at f.s1. Unchosen branch: eases out to the opposite
  // side, then keeps drifting away towards the horizon until f.sExt.
  const FORK_STEP_UP = 0.30, FORK_STEP_DOWN = 0.68;
  const FORK_CLEAR_STRUCT = 270;   // min unchosen-branch lateral distance beside bridges (tunnel hills are followed)
  const FORK_CLEAR_CITY = 220;     // ... beside city plateaus

  function forkChosenShape(u) {
    return M.smoothstep(0, FORK_STEP_UP, u) * (1 - M.smoothstep(FORK_STEP_DOWN, 1, u));
  }
  function forkChosenMagP(p, ds) {
    if (ds <= 0 || ds >= p.len) return 0;
    return p.A * forkChosenShape(ds / p.len);
  }
  function forkOtherMagP(p, ds) {
    if (ds <= 0 || ds > p.extLen) return 0;
    return p.V * (ds - p.ramp * (1 - Math.exp(-ds / p.ramp)));
  }

  // The chosen branch stays at the mainline grade, so it only has to avoid
  // water and big cuts/fills inside its wide swing beside the road.
  function forkChosenOk(s0, p, pick) {
    const water = Terrain.WATER;
    for (let ds = 0; ds <= p.len; ds += 20) {
      const s = s0 + ds;
      const t = pick * forkChosenMagP(p, ds);
      const ry = Road.y(s) - 0.28;
      const y = Terrain.baseHeight(s, t);
      if (y < water + 0.8) return false;
      if (Math.abs(y - ry) > 12.0) return false;
    }
    return true;
  }

  // natural ground plus tunnel hills only (bridges are avoided by planning;
  // the unchosen branch may naturally climb the shoulder of a tunnel hill)
  function forkProfileGround(s, t) {
    let y = Terrain.baseHeight(s, t);
    const d = Math.abs(t);
    const list = near(s, 36);
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (st.type !== 'tunnel') continue;
      const alongIn = M.smoothstep(st.s0 - 1.5, st.s0 + 15.0, s);
      const alongOut = 1 - M.smoothstep(st.s1 - 15.0, st.s1 + 1.5, s);
      const along = alongIn * alongOut;
      if (along <= 0.0005) continue;
      const lat = M.smoothstep(9.75, 13.0, d);
      if (lat <= 0.0005) continue;
      const hillH = 21.0 + st.seed * 11.0;
      const taper = 1 - 0.55 * M.smoothstep(95.0, 430.0, d);
      const nz = 0.80 + 0.40 * (0.5 + 0.5 * M.vnoise2(s * 0.021 + st.seed * 17.0, t * 0.016 - st.seed * 5.0));
      y += hillH * along * lat * taper * nz;
    }
    return y;
  }

  // The unchosen branch runs off into the landscape for ~1 km, so its road
  // elevation is planned from the natural ground along its own centreline: a
  // triangular smoothing window turns the terrain profile into a gentle grade
  // that blends out of the mainline grade after the gore. Returns the planned
  // vertical profile (road surface base y at 8 m steps) or null when the route
  // crosses deep water or would need an unnaturally steep climb.
  const FORK_PROF_STEP = 8;
  function forkBuildProfile(s0, p, pick) {
    const n = Math.round(p.extLen / FORK_PROF_STEP) + 1;
    const raw = new Float32Array(n);
    const water = Terrain.WATER;
    let wet = 0;
    for (let k = 0; k < n; k++) {
      const ds = k * FORK_PROF_STEP;
      const s = s0 + ds;
      const t = -pick * forkOtherMagP(p, ds);
      const y = forkProfileGround(s, t);
      if (y < water - 1.2) return null;    // deep water / sea bed
      if (y < water) wet++;
      raw[k] = Math.max(y, water + 0.65);  // keep the road bed above the water plane
    }
    if (wet > 14) return null;             // long flooded stretch -> avoid
    const R = 28;   // triangular half-window: 28 samples = 224 m
    const prof = new Float32Array(n);
    for (let k = 0; k < n; k++) {
      let sum = 0, wsum = 0;
      const a = Math.max(0, k - R), b = Math.min(n - 1, k + R);
      for (let q = a; q <= b; q++) {
        const w = 1 - Math.abs(q - k) / (R + 1);
        sum += raw[q] * w; wsum += w;
      }
      const ds = k * FORK_PROF_STEP;
      const s = s0 + ds;
      const wb = M.smoothstep(96, 300, ds);
      prof[k] = Road.y(s) * (1 - wb) + (sum / wsum + 0.28) * wb;
    }
    let maxG = 0;
    for (let k = 1; k < n; k++) {
      const g = Math.abs(prof[k] - prof[k - 1]) / FORK_PROF_STEP;
      if (g > maxG) maxG = g;
    }
    if (maxG > 0.20) return null;
    return prof;
  }
  function forkOtherBaseY(f, s) {
    if (!f || !f.prof) return Road.y(s);
    const x = (s - f.s0) / FORK_PROF_STEP;
    const n = f.prof.length;
    if (x <= 0) return f.prof[0];
    if (x >= n - 1) return f.prof[n - 1];
    const i = Math.floor(x), fr = x - i;
    return f.prof[i] * (1 - fr) + f.prof[i + 1] * fr;
  }

  // the unchosen branch also has to stay clear of bridge/tunnel influence
  function forkExtClearStruct(s0, p) {
    const sExt = s0 + p.extLen;
    const lo = Math.floor((s0 - 400) / SITE), hi = Math.floor((sExt + 400) / SITE);
    for (let k = lo; k <= hi; k++) {
      const st = site(k);
      if (!st || st.type !== 'bridge') continue;
      const a = Math.max(s0, st.s0 - 62), b = Math.min(sExt, st.s1 + 62);
      if (a > b) continue;
      if (forkOtherMagP(p, Math.max(0, a - s0)) < FORK_CLEAR_STRUCT) return false;
    }
    return true;
  }

  function forkHitsCity(s0, s1, p) {
    const sExt = s0 + p.extLen;
    for (let i = 0; i < cityList.length; i++) {
      const c = cityList[i];
      if (s0 < c.s1 + 100 && s1 > c.s0 - 100) return true;
      const a = Math.max(s0, c.s0 - 30), b = Math.min(sExt, c.s1 + 30);
      if (a <= b && forkOtherMagP(p, Math.max(0, a - s0)) < FORK_CLEAR_CITY) return true;
    }
    return false;
  }
  function cityClearStruct(s0, s1) {
    return near((s0 + s1) * 0.5, (s1 - s0) * 0.5 + 76).length === 0;
  }
  function cityHitsFork(s0, s1) {
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (s0 < f.s1 + 108 && s1 > f.s0 - 108) return true;
      const a = Math.max(f.s0, s0 - 30), b = Math.min(f.sExt, s1 + 30);
      if (a <= b && forkOtherMagP(f, Math.max(0, a - f.s0)) < FORK_CLEAR_CITY) return true;
    }
    return false;
  }
  // cities need dry, non-coastal land across their whole plateau
  function cityLandOk(s0, len) {
    const N = 4;
    for (let i = 0; i < N; i++) {
      const s = s0 + 12 + (len - 24) * i / (N - 1);
      const f = Road.frame(s, {});
      for (let q = 0; q < 3; q++) {
        const lat = q === 0 ? 0 : (q === 1 ? -100 : 100);
        const b = Biome.at(f.p.x + f.r.x * lat, f.p.z + f.r.z * lat);
        if (b.coast > 0.115) return false;
        if (q === 0 && b.volc > 0.5) return false;
      }
    }
    return true;
  }

  function ensurePlan(sMax) {
    const limit = sMax + 900;
    if (limit <= planLimit) return;
    let guard = 0;
    while ((forkCursor < limit || cityCursor < limit) && guard++ < 600) {
      const doFork = (cityCursor >= limit) || (forkCursor < limit && forkCursor <= cityCursor);
      if (doFork) {
        const j = forkList.length;
        const p = forkParams(j);
        let s0 = Math.ceil(Math.max(forkCursor, 0) / SCAN_STEP) * SCAN_STEP;
        let placed = null;
        for (let t = 0; t < 450; t++, s0 += SCAN_STEP) {
          const s1 = s0 + p.len, sExt = s0 + p.extLen;
          if (!forkClear(s0, s1)) continue;
          if (!forkExtClearStruct(s0, p)) continue;
          let pick = 0, prof = null;
          if (forkForced.length) {
            const want = forkForced[0] < 0 ? -1 : 1;
            if (forkChosenOk(s0, p, want) && !forkHitsCity(s0, s1, p)) {
              const pr = forkBuildProfile(s0, p, want);
              if (pr) { pick = want; prof = pr; }
            }
          } else {
            const first = p.pick;
            for (let ci = 0; ci < 2 && !pick; ci++) {
              const side = ci === 0 ? first : -first;
              if (!forkChosenOk(s0, p, side) || forkHitsCity(s0, s1, p)) continue;
              const pr = forkBuildProfile(s0, p, side);
              if (pr) { pick = side; prof = pr; }
            }
          }
          if (!pick) continue;
          if (forkForced.length) forkForced.shift();
          placed = {
            j: j, k: -1, type: 'fork', c: (s0 + s1) * 0.5, s0: s0, s1: s1, sExt: sExt,
            len: p.len, extLen: p.extLen, A: p.A, V: p.V, ramp: p.ramp,
            pick: pick, pick0: pick, prof: prof, seed: p.seed, seed2: p.seed2
          };
          break;
        }
        if (!placed) { forkCursor = s0 + 300; continue; }
        forkList.push(placed); eventList.push(placed);
        forkCursor = Math.ceil((placed.s1 + FORK_GAP_MIN + planRndF() * FORK_GAP_SPAN) / SCAN_STEP) * SCAN_STEP;
      } else {
        const k = cityList.length;
        const p = cityParams(k);
        let s0 = Math.ceil(Math.max(cityCursor, 0) / SCAN_STEP) * SCAN_STEP;
        let placed = null;
        for (let t = 0; t < 260; t++, s0 += SCAN_STEP) {
          const s1 = s0 + p.len;
          if (!cityLandOk(s0, p.len)) continue;
          if (!cityClearStruct(s0, s1)) continue;
          if (cityHitsFork(s0, s1)) continue;
          placed = {
            j: -1, k: k, type: 'city', c: (s0 + s1) * 0.5, s0: s0, s1: s1,
            len: p.len, seed: p.seed, seed2: p.seed2
          };
          break;
        }
        if (!placed) { cityCursor = s0 + 400; continue; }
        cityList.push(placed); eventList.push(placed);
        cityCursor = Math.ceil((placed.s1 + CITY_GAP_MIN + planRndC() * CITY_GAP_SPAN) / SCAN_STEP) * SCAN_STEP;
      }
    }
    planLimit = limit;
  }

  // ============================ forks =================================
  const FORK_ROAD = 9.5;          // full ribbon half width (asphalt + gravel shoulder)
  const forkChoice = new Map();
  const forkForced = [];

  function forkSite(j) {
    if (j < 0) return null;
    if (forkCache.has(j)) return forkCache.get(j);
    let f = forkList[j];
    for (let g = 0; !f && g < 8; g++) ensurePlan(2000 + j * 2400 + g * 4000);
    f = forkList[j] || null;
    if (f) forkCache.set(j, f);
    return f;
  }

  // all forks whose span (plus margin) reaches s
  function forkNear(s, margin) {
    margin = margin || 0;
    ensurePlan(Math.max(s, 0) + margin + 2500);
    const out = [];
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (s < f.s0 - margin || s > f.s1 + margin) continue;
      out.push(f);
    }
    return out;
  }

  // fork containing s, or null
  function forkAt(s) {
    ensurePlan(Math.max(s, 0) + 2500);
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (s >= f.s0 && s <= f.s1) return f;
    }
    return null;
  }

  // fork geometry intersecting the window (a, b), sorted by start. Covers
  // the whole geometric span including the far unchosen branch (sExt).
  function forkRange(a, b) {
    ensurePlan(Math.max(b, 0) + 2500);
    const out = [];
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (f.sExt <= a || f.s0 >= b) continue;
      out.push(f);
    }
    return out;
  }

  function forkNext(s) {
    ensurePlan(Math.max(s, 0) + 2500);
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (f.s1 > s + 0.5) return f;
    }
    return null;
  }

  // chosen branch at fork f: -1 = left, +1 = right. The side is pre-rolled
  // deterministically when the fork is planned (before any terrain is built)
  // so the whole fork geometry can be designed against the landscape.
  function forkPickOf(f) {
    if (!f) return 0;
    return forkChoice.has(f.j) ? forkChoice.get(f.j) : f.pick;
  }
  function forkSideAt(f) { return f ? forkPickOf(f) : 0; }

  function forkChosenMag(f, s) { return forkChosenMagP(f, s - f.s0); }
  function forkOtherMag(f, s) { return forkOtherMagP(f, s - f.s0); }
  // signed lateral offsets from the centreline: chosen branch [s0, s1],
  // unchosen branch [s0, sExt] peeling off to the opposite side and beyond
  function forkChosenAt(f, s) {
    if (!f || s <= f.s0 || s >= f.s1) return 0;
    return forkPickOf(f) * forkChosenMagP(f, s - f.s0);
  }
  function forkOtherAt(f, s) {
    if (!f || s <= f.s0 || s > f.sExt) return 0;
    return -forkPickOf(f) * forkOtherMagP(f, s - f.s0);
  }
  // signed lateral offset of the branch the player follows (0 outside [s0, s1])
  function forkOffsetAt(f, s) { return forkChosenAt(f, s); }
  function forkOffset(s) {
    const f = forkAt(s);
    return f ? forkChosenAt(f, s) : 0;
  }
  function forkLaneShift(s) { return forkOffset(s); }
  function forkSideFor(s) {
    const f = forkAt(s);
    return f ? forkPickOf(f) : 0;
  }

  // terrain: flatten both branch corridors. The chosen branch stays close to
  // the mainline; the unchosen branch runs far into the sparsely tessellated
  // part of the terrain grid, so its fully flattened core and outer falloff
  // widen with lateral distance and its graded shelf eases back to natural
  // ground just beyond the visible road tip (sExt).
  function forkModify(s, t, y, ry) {
    ensurePlan(Math.max(s, 0) + 2500);
    let best = 0, target = 0;
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (f.s0 > s) break;
      if (s > f.sExt + 40) continue;
      if (s <= f.s1) {
        const oc = forkChosenAt(f, s);
        const along = M.smoothstep(f.s0, f.s0 + 24, s) * (1 - M.smoothstep(f.s1 - 24, f.s1, s));
        if (along > 0.0005) {
          const lat = 1 - M.smoothstep(FORK_ROAD, FORK_ROAD + 45, Math.abs(t - oc));
          const k = along * lat;
          if (k > best) { best = k; target = ry - 0.28; }
        }
      }
      if (s >= f.s0 && s <= f.sExt + 40) {
        const dsO = Math.min(s - f.s0, f.extLen);
        const oo = dsO > 0 ? -forkPickOf(f) * forkOtherMagP(f, dsO) : 0;
        if (oo !== 0) {
          const alongO = M.smoothstep(f.s0, f.s0 + 24, s) * (1 - M.smoothstep(f.sExt, f.sExt + 40, s));
          const ao = Math.abs(oo);
          // lateral terrain grid spacing grows with distance from the
          // mainline (~2.1 * (d-15)^0.512 m); keep one full grid cell beside
          // the road bed fully levelled, then blend back over the next cells
          const core = FORK_ROAD + 2.1 * Math.pow(Math.max(0, ao - 15), 0.512);
          const fall = 35 + 0.04 * Math.max(0, ao - 150);
          const lat = 1 - M.smoothstep(core, core + fall, Math.abs(t - oo));
          const k = alongO * lat;
          if (k > best) { best = k; target = forkOtherBaseY(f, s) - 0.28; }
        }
      }
    }
    if (best <= 0.0005) return y;
    return y + (target - y) * best;
  }

  // ground-level props / rails / posts are cleared along both branch ribbons
  // (t is signed: positive = right of the main centreline)
  function forkBlocked(s, t) {
    ensurePlan(Math.max(s, 0) + 2500);
    for (let i = 0; i < forkList.length; i++) {
      const f = forkList[i];
      if (f.s0 > s) break;
      if (s < f.s0 + 0.01) continue;
      if (s <= f.s1) {
        const oc = forkChosenAt(f, s), oo = forkOtherAt(f, s);
        if (Math.abs(t - oc) < 12.8 || Math.abs(t - oo) < 12.8) return true;
      } else if (s <= f.sExt) {
        if (Math.abs(t - forkOtherAt(f, s)) < 12.8) return true;
      }
    }
    return false;
  }

  // ============================ cities ================================
  const CITY_TINT = {
    bldTower:  [[0.84, 0.92, 1.04], [0.91, 0.95, 1.03], [1.00, 0.95, 0.90], [0.86, 0.88, 0.98], [0.96, 0.98, 1.00]],
    bldOffice: [[0.98, 0.94, 0.88], [0.88, 0.93, 1.00], [1.00, 0.91, 0.83], [0.92, 0.92, 0.90], [0.86, 0.95, 0.93]],
    bldMid:    [[1.00, 0.93, 0.85], [0.96, 0.88, 0.82], [0.88, 0.92, 0.98], [0.98, 0.97, 0.91], [0.92, 0.84, 0.80], [0.90, 0.96, 0.90]],
    bldLow:    [[1.00, 0.92, 0.83], [0.90, 0.95, 1.00], [1.00, 0.90, 0.86], [0.95, 0.90, 1.00], [0.93, 0.98, 0.90]]
  };
  // footprint half extents and nominal height of each building template (mesh.js)
  const CITY_META = {
    bldTower:  { hw: 4.8, hd: 4.8, h: 44.0 },
    bldOffice: { hw: 7.0, hd: 10.0, h: 23.0 },
    bldMid:    { hw: 6.0, hd: 7.5, h: 15.2 },
    bldLow:    { hw: 7.5, hd: 5.0, h: 6.8 }
  };
  const CITY_ROWS = [
    { base: 15.5, jitter: 3.5, spacing: 33, prob: 0.88, syMin: 0.82, syMax: 1.12,
      mix: [['bldLow', 0.36], ['bldMid', 0.38], ['bldOffice', 0.23], ['bldTower', 0.03]] },
    { base: 46.0, jitter: 14, spacing: 46, prob: 0.76, syMin: 0.80, syMax: 1.25,
      mix: [['bldOffice', 0.38], ['bldMid', 0.26], ['bldTower', 0.35], ['bldLow', 0.01]] },
    { base: 84.0, jitter: 22, spacing: 60, prob: 0.66, syMin: 0.90, syMax: 1.38,
      mix: [['bldTower', 0.64], ['bldOffice', 0.33], ['bldMid', 0.03]] }
  ];
  const CITY_PLATEAU = 126;       // flat radius; fades to natural ground by 164 m
  const CITY_LAMP = 38;           // street lamp pitch

  function citySite(k) {
    if (k < 0) return null;
    if (cityCache.has(k)) return cityCache.get(k);
    let c = cityList[k];
    for (let g = 0; !c && g < 8; g++) ensurePlan(2600 + k * 3400 + g * 4500);
    c = cityList[k] || null;
    if (c) cityCache.set(k, c);
    return c;
  }

  function cityNear(s, margin) {
    margin = margin || 0;
    ensurePlan(Math.max(s, 0) + margin + 3800);
    const out = [];
    for (let i = 0; i < cityList.length; i++) {
      const c = cityList[i];
      if (s < c.s0 - margin || s > c.s1 + margin) continue;
      out.push(c);
    }
    return out;
  }

  function cityAt(s) {
    ensurePlan(Math.max(s, 0) + 3800);
    for (let i = 0; i < cityList.length; i++) {
      const c = cityList[i];
      if (s >= c.s0 && s <= c.s1) return c;
    }
    return null;
  }

  function cityNext(s) {
    ensurePlan(Math.max(s, 0) + 3800);
    for (let i = 0; i < cityList.length; i++) {
      const c = cityList[i];
      if (c.s1 > s + 0.5) return c;
    }
    return null;
  }

  // flat urban plateau (also used by terrain.js to tint the ground)
  function cityPlateau(s, t) {
    const list = cityNear(s, 42);
    if (!list.length) return 0;
    const d = Math.abs(t);
    const lat = 1 - M.smoothstep(CITY_PLATEAU, CITY_PLATEAU + 38, d);
    if (lat <= 0) return 0;
    let k = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const along = M.smoothstep(c.s0 - 16, c.s0 + 14, s) * (1 - M.smoothstep(c.s1 - 14, c.s1 + 16, s));
      if (along * lat > k) k = along * lat;
    }
    return k;
  }

  function cityModify(s, t, y, ry) {
    const k = cityPlateau(s, t);
    if (k <= 0.0005) return y;
    return y + ((ry - 0.28) - y) * k;
  }

  function cityBlocks(s, d) {
    if (d >= 131) return false;
    const list = cityNear(s, 20);
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (s > c.s0 - 18 && s < c.s1 + 18) return true;
    }
    return false;
  }

  function pickMix(x, mix) {
    let acc = 0;
    for (let i = 0; i < mix.length; i++) {
      acc += mix[i][1];
      if (x <= acc) return mix[i][0];
    }
    return mix[mix.length - 1][0];
  }

  // deterministic list of building instances for a city district.
  // all buildings stay inside the fully flat part of the plateau.
  function cityBuildings(city) {
    if (city.blds) return city.blds;
    const rnd = M.rng((city.seed * 0xffffffff) >>> 0);
    const out = [];
    for (let r = 0; r < CITY_ROWS.length; r++) {
      const row = CITY_ROWS[r];
      const n = Math.max(1, Math.floor((city.len - 34) / row.spacing));
      const used = n * row.spacing;
      const start = city.s0 + (city.len - used) * 0.5 + row.spacing * 0.5;
      for (let side = -1; side <= 1; side += 2) {
        for (let i = 0; i < n; i++) {
          const skip = rnd() > row.prob;
          const roll = rnd(), rr = rnd(), rr2 = rnd(), rr3 = rnd();
          const latJ = rnd(), sJ = rnd(), tintJ = rnd(), yawJ = rnd();
          if (skip) continue;
          const s = start + i * row.spacing + (sJ - 0.5) * row.spacing * 0.18;
          if (s < city.s0 + 22 || s > city.s1 - 22) continue;
          const type = pickMix(roll, row.mix);
          const meta = CITY_META[type];
          const sx = 0.86 + rr * 0.26;
          const sz = 0.86 + rr2 * 0.24;
          let sy = row.syMin + rr3 * (row.syMax - row.syMin);
          if (type === 'bldTower' && Math.abs(s - city.c) < city.len * 0.24) sy *= 1.12;
          const halfW = meta.hw * sx;
          const latAbs = row.base + halfW + latJ * row.jitter;
          if (latAbs + halfW > CITY_PLATEAU - 1) continue;
          const pal = CITY_TINT[type];
          const tint = pal[(tintJ * pal.length) | 0];
          out.push({
            type: type, s: s, lat: side * latAbs, sx: sx, sy: sy, sz: sz,
            yaw: (yawJ - 0.5) * 0.18, tint: tint
          });
        }
      }
    }
    city.blds = out;
    return out;
  }

  // true when ground-level props / rails / posts would intersect a structure.
  // t is signed (metres right of the main centreline); fork corridors use it.
  function blocked(s, t) {
    const d = Math.abs(t);
    if (structBlocked(s, d)) return true;
    if (forkBlocked(s, t)) return true;
    if (cityBlocks(s, d)) return true;
    return false;
  }

  // terrain height adjustment for bridges (gorge/lake), tunnels (hill),
  // fork fans (flattened corridor) and cities (flat urban plateau)
  function modify(s, t, y, ry) {
    const d = Math.abs(t);
    const list = near(s, 36);
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (st.type === 'bridge') {
        const hl = st.len * 0.5;
        const ds = Math.abs(s - st.c);
        if (ds < hl + 34) {
          const along = 1 - M.smoothstep(hl - 3.0, hl + 30.0, ds);
          const lat = 1 - M.smoothstep(66.0, 215.0, d);
          if (along * lat > 0.0005) {
            y -= Math.max(0, y - 0.55) * along * lat * 0.965;
          }
        }
      } else {
        const alongIn = M.smoothstep(st.s0 - 1.5, st.s0 + 15.0, s);
        const alongOut = 1 - M.smoothstep(st.s1 - 15.0, st.s1 + 1.5, s);
        const along = alongIn * alongOut;
        if (along > 0.0005) {
          const lat = M.smoothstep(9.75, 13.0, d);
          if (lat > 0.0005) {
            const hillH = 21.0 + st.seed * 11.0;
            const taper = 1 - 0.55 * M.smoothstep(95.0, 430.0, d);
            const nz = 0.80 + 0.40 * (0.5 + 0.5 * M.vnoise2(s * 0.021 + st.seed * 17.0, t * 0.016 - st.seed * 5.0));
            y += hillH * along * lat * taper * nz;
          }
        }
      }
    }
    y = forkModify(s, t, y, ry);
    y = cityModify(s, t, y, ry);
    return y;
  }

  // tunnels intersecting [s - 80, s + range], nearest first, max 2
  function tunnelsAround(s, behind, ahead) {
    behind = behind === undefined ? 70 : behind;
    ahead = ahead === undefined ? 580 : ahead;
    const lo = Math.floor((s - behind - 170) / SITE);
    const hi = Math.floor((s + ahead + 170) / SITE);
    const out = [];
    for (let k = lo; k <= hi; k++) {
      const st = site(k);
      if (!st || st.type !== 'tunnel') continue;
      if (st.s1 < s - behind || st.s0 > s + ahead) continue;
      out.push(st);
    }
    out.sort(function (a, b) { return Math.abs(a.c - s) - Math.abs(b.c - s); });
    return out.slice(0, 2);
  }

  // smooth 0..1 tunnel coverage at s (soft 12 m fade at the portals)
  function tunnelAt(s) {
    const list = near(s, 16);
    let k = 0;
    for (let i = 0; i < list.length; i++) {
      const st = list[i];
      if (st.type !== 'tunnel') continue;
      const a = M.smoothstep(st.s0 - 10.0, st.s0 + 8.0, s) * (1.0 - M.smoothstep(st.s1 - 8.0, st.s1 + 10.0, s));
      if (a > k) k = a;
    }
    return k;
  }

  DD.Structs = {
    SITE: SITE, site: site, near: near, at: at, blocked: blocked,
    modify: modify, tunnelsAround: tunnelsAround, tunnelAt: tunnelAt
  };

  // fork API used by the road ribbon, terrain props, vehicle path & HUD/speech
  DD.Forks = {
    ROAD: FORK_ROAD,
    all: function () { ensurePlan(60000); return forkList.slice(); },
    site: forkSite, near: forkNear, at: forkAt, range: forkRange, next: forkNext,
    offsetAt: forkOffsetAt, offset: forkOffset,
    chosenAt: forkChosenAt, otherAt: forkOtherAt, otherY: forkOtherBaseY,
    laneShift: forkLaneShift, sideAt: forkSideAt, sideFor: forkSideFor,
    // true strictly between the split and the rejoin on the chosen branch
    // (the centreline road does not exist there; only the two branch ribbons)
    inSplit: function (s) {
      const f = forkAt(s);
      return !!(f && s > f.s0 + 0.01 && s < f.s1 - 0.01);
    },
    choose: function (j, side) {
      if (!forkList[j]) return false;
      forkChoice.set(j, side < 0 ? -1 : 1);
      return true;
    },
    forceNext: function (side) { forkForced.push(side < 0 ? -1 : 1); },
    resetChoices: function () {
      forkChoice.clear(); forkForced.length = 0;
      for (let i = 0; i < forkList.length; i++) forkList[i].pick = forkList[i].pick0;
    }
  };

  // city API used by terrain generation, HUD and debug hooks
  DD.Cities = {
    PLATEAU: CITY_PLATEAU, META: CITY_META, LAMP: CITY_LAMP,
    all: function () { ensurePlan(60000); return cityList.slice(); },
    site: citySite, near: cityNear, at: cityAt, next: cityNext,
    plateau: cityPlateau, buildings: cityBuildings
  };
})(window.DD = window.DD || {});
