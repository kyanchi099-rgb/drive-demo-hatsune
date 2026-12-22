/* ------------------------------------------------------------------
   structures.js -- deterministic bridge / tunnel sites along the road
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const M = DD.M, Road = DD.Road;

  const SITE = 560;            // metres between candidate sites
  const cache = new Map();

  function hashSite(k) {
    return ((Math.imul(k | 0, 2246822519) ^ 0x9e3779b9) >>> 0);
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
      // precomputed world-ish road heights at the ends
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
  function blocked(s, d) {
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

  // terrain height adjustment for bridges (gorge/lake) and tunnels (hill)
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
})(window.DD = window.DD || {});
