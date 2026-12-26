/* ------------------------------------------------------------------
   road.js -- analytic endless road, terrain height field, biome palettes
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const M = DD.M;
  const sin = Math.sin, cos = Math.cos;
  const WATER = 3.0;      // global water plane height (also exported as DD.Terrain.WATER)

  // ---- per-run layout seed -------------------------------------------
  // Random harmonic phases bend/elevate the road differently each run, and a
  // random world offset samples a fresh slice of the terrain/biome fields.
  const TAU = Math.PI * 2;
  const SEED = DD.seed >>> 0;
  const lrnd = M.rng(DD.mixSeed(SEED, 0x0ad5eed1));
  const PX0 = lrnd() * TAU, PX1 = lrnd() * TAU, PX2 = lrnd() * TAU;
  const PY0 = lrnd() * TAU, PY1 = lrnd() * TAU;
  const PCS = lrnd() * TAU;
  const WOX = (lrnd() - 0.5) * 40000, WOZ = (lrnd() - 0.5) * 40000;

  // ======================= road centerline ============================
  // s = distance travelled (metres). The car moves towards -Z.
  const Road = {
    HALF: 7.2,          // paved half width (two lanes + shoulder)
    LANE: 3.4,
    SHOULDER: 2.0,

    x: function (s) {
      return 46 * sin(s * 0.0042 + PX0) +
             18 * sin(s * 0.0110 + 1.9 + PX1) +
             5 * sin(s * 0.0270 + 0.6 + PX2);
    },
    y: function (s) {
      return 16 +
             7 * sin(s * 0.0060 + 0.3 + PY0) +
             3 * sin(s * 0.0170 + 2.0 + PY1);
    },
    dx: function (s) {
      return 46 * 0.0042 * cos(s * 0.0042 + PX0) +
             18 * 0.0110 * cos(s * 0.0110 + 1.9 + PX1) +
             5 * 0.0270 * cos(s * 0.0270 + 0.6 + PX2);
    },
    dy: function (s) {
      return 7 * 0.0060 * cos(s * 0.0060 + 0.3 + PY0) +
             3 * 0.0170 * cos(s * 0.0170 + 2.0 + PY1);
    },

    // orthonormal frame: forward (down the road), right, up
    frame: function (s, out) {
      const f = M.norm(M.v3(this.dx(s), this.dy(s), -1));
      const r = M.norm(M.v3(-f.z, 0, f.x));
      const u = M.cross(r, f);
      out = out || {};
      out.f = f; out.r = r; out.u = u;
      out.p = M.v3(this.x(s), this.y(s), -s);
      return out;
    },
    point: function (s, t, lift) {
      const fr = this.frame(s, this._tmp || (this._tmp = {}));
      return M.v3(fr.p.x + fr.r.x * t,
                  fr.p.y + fr.r.y * t + (lift || 0),
                  fr.p.z + fr.r.z * t);
    }
  };

  // coast field: long stretches where the road runs beside the sea.
  // Lower spatial frequencies than the other biome fields give coast runs of
  // roughly 0.6-4 km (median around 1 km) while keeping the overall share ~22%.
  function coastField(wx, wz) {
    return M.fbm2(wx * 0.00048 + 1.7, wz * 0.00048 + 19.0, 3) +
           0.40 * M.fbm2(wx * 0.00019 + 33.0, wz * 0.00019 - 26.7, 2);
  }
  // which side is the sea on along the road (slowly varying, +1 = right).
  // The long wavelength keeps a whole coast stretch on one side; the phase
  // places the zero crossings in the inland gaps between coast regions.
  function coastSide(s) {
    return Math.sin(s * 0.00060 + 3.64 + PCS) + 0.32 * Math.sin(s * 0.00024 + 5.57 + PCS * 0.7);
  }

  // ======================= biome field ================================
  function biomeAt(wx, wz) {
    wx += WOX; wz += WOZ;
    const temp = M.fbm2(wx * 0.00110 + 11.3, wz * 0.00110 - 4.7, 3) +
                 0.35 * M.fbm2(wx * 0.00045 - 8.1, wz * 0.00045 + 3.3, 2);
    const moist = M.fbm2(wx * 0.00090 - 21.7, wz * 0.00090 + 13.9, 3) +
                  0.3 * M.fbm2(wx * 0.00310 + 5.5, wz * 0.00310 + 9.1, 2);
    const autumn = M.fbm2(wx * 0.00230 + 41.0, wz * 0.00230 - 27.0, 2);
    const volc = M.smoothstep(0.42, 0.62, M.fbm2(wx * 0.00060 + 70.0, wz * 0.00060 + 55.0, 2));
    let coast = M.smoothstep(0.19, 0.36, coastField(wx, wz));

    let snow = M.smoothstep(-0.02, -0.42, temp);
    let desert = M.smoothstep(0.02, -0.30, moist) * (1 - snow);
    let forest = M.smoothstep(-0.12, 0.25, moist) * (1 - snow) * (1 - desert);
    let meadow = Math.max(0, 1 - snow - desert - forest);
    // coastal stretches take over a share of whatever biome is there
    const keepC = 1 - coast;
    snow *= keepC; desert *= keepC; forest *= keepC; meadow *= keepC;
    // volcanic terrain replaces whatever is there
    const keep = 1 - volc;
    snow *= keep; desert *= keep; forest *= keep; meadow *= keep; coast *= keep;

    return { snow: snow, desert: desert, forest: forest, meadow: meadow,
             volc: volc, coast: coast, autumn: M.clamp(autumn * 1.4 + 0.15, 0, 1),
             temp: temp, moist: moist };
  }

  // palette entries are linear-ish sRGB triples 0..1
  const PAL = {
    snow:    { g: [0.80, 0.84, 0.90], g2: [0.90, 0.93, 0.97], rock: [0.50, 0.52, 0.56] },
    desert:  { g: [0.72, 0.52, 0.30], g2: [0.84, 0.66, 0.40], rock: [0.66, 0.47, 0.32] },
    forest:  { g: [0.23, 0.35, 0.15], g2: [0.34, 0.42, 0.20], rock: [0.46, 0.43, 0.38] },
    meadow:  { g: [0.30, 0.41, 0.17], g2: [0.44, 0.50, 0.23], rock: [0.50, 0.47, 0.40] },
    coast:   { g: [0.36, 0.42, 0.24], g2: [0.50, 0.51, 0.31], rock: [0.52, 0.49, 0.42] },
    volc:    { g: [0.21, 0.18, 0.18], g2: [0.33, 0.26, 0.24], rock: [0.20, 0.17, 0.17] }
  };

  function mix3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t,
            a[1] + (b[1] - a[1]) * t,
            a[2] + (b[2] - a[2]) * t];
  }

  // ground colour (0..1 rgb) for a point, before lighting
  function groundColor(wx, wz, slope, h, b) {
    b = b || biomeAt(wx, wz);
    const wsum = b.snow + b.desert + b.forest + b.meadow + b.coast + b.volc + 1e-5;
    let c = [0, 0, 0];
    const keys = ['snow', 'desert', 'forest', 'meadow', 'coast', 'volc'];
    const ws = [b.snow, b.desert, b.forest, b.meadow, b.coast, b.volc];
    for (let i = 0; i < keys.length; i++) {
      const p = PAL[keys[i]];
      const w = ws[i] / wsum;
      // two-tone variation inside the biome
      const n = M.fbm2(wx * 0.055 + i * 3.1, wz * 0.055 - i * 2.7, 2) * 0.5 + 0.5;
      const pc = mix3(p.g, p.g2, n);
      c[0] += pc[0] * w; c[1] += pc[1] * w; c[2] += pc[2] * w;
    }

    // rock on steep faces
    const rock = M.smoothstep(0.32, 0.62, slope);
    if (rock > 0) {
      const rk = mix3([0.42, 0.39, 0.35], [0.54, 0.50, 0.44],
                      M.fbm2(wx * 0.08, wz * 0.08, 2) * 0.5 + 0.5);
      c = mix3(c, rk, rock * 0.8);
    }
    // snow caps high up (never in desert lowlands)
    const alt = M.smoothstep(46, 90, h) * M.smoothstep(-0.55, 0.05, b.temp);
    if (alt > 0) c = mix3(c, [0.93, 0.95, 0.98], alt);
    // dark volcanic ash streaks
    if (b.volc > 0.05) c = mix3(c, [0.20, 0.17, 0.16], b.volc * 0.55);
    // sandy beach strip around the waterline on coastal stretches
    if (b.coast > 0.04) {
      const sandK = M.smoothstep(WATER + 3.1, WATER + 0.25, h) * M.smoothstep(0.06, 0.42, b.coast);
      if (sandK > 0) {
        const sn = M.fbm2(wx * 0.09 + 5.0, wz * 0.09 + 1.0, 2) * 0.5 + 0.5;
        c = mix3(c, mix3([0.76, 0.68, 0.50], [0.90, 0.82, 0.62], sn), sandK);
      }
    }
    return c;
  }

  function biomeName(wx, wz) {
    const b = biomeAt(wx, wz);
    // report the dominant weight, so blends never flash a third biome
    let name = 'VOLCANIC WASTE', best = b.volc;
    if (b.coast > best) { name = 'COAST'; best = b.coast; }
    if (b.snow > best) { name = 'SNOWFIELDS'; best = b.snow; }
    if (b.desert > best) { name = 'DESERT'; best = b.desert; }
    if (b.forest > best) { name = 'FOREST'; best = b.forest; }
    if (b.meadow > best) { name = 'MEADOW'; best = b.meadow; }
    return name;
  }

  // linear-light aerial haze per biome (matches sky horizon)
  const HAZE = {
    snow: [0.42, 0.56, 0.76], desert: [0.56, 0.48, 0.36], forest: [0.34, 0.50, 0.66],
    meadow: [0.34, 0.50, 0.64], coast: [0.40, 0.56, 0.74], volc: [0.30, 0.25, 0.24]
  };
  function hazeColor(wx, wz) {
    const b = biomeAt(wx, wz);
    const ws = [b.snow, b.desert, b.forest, b.meadow, b.coast, b.volc];
    const keys = ['snow', 'desert', 'forest', 'meadow', 'coast', 'volc'];
    const sum = b.snow + b.desert + b.forest + b.meadow + b.coast + b.volc + 1e-5;
    let c = [0, 0, 0];
    for (let i = 0; i < keys.length; i++) {
      const h = HAZE[keys[i]], w = ws[i] / sum;
      c[0] += h[0] * w; c[1] += h[1] * w; c[2] += h[2] * w;
    }
    return c;
  }

  // ======================= terrain height =============================
  // Base ground before bridges/tunnels/forks/cities modify it. Also used by
  // the fork planner to test a candidate branch against the natural terrain
  // without recursing into the structure modifiers.
  function terrainBase(s, t) {
    const fr = Road.frame(s, Road._hf || (Road._hf = {}));
    const wx = fr.p.x + fr.r.x * t;
    const wz = fr.p.z + fr.r.z * t;
    const ry = fr.p.y;
    const d = Math.abs(t);

    // rolling ground (sampled through the per-run world offset)
    const nx = wx + WOX, nz = wz + WOZ;
    let h = M.fbm2(nx * 0.0040 + 3.1, nz * 0.0040 - 7.7, 4) * 30;
    h += M.fbm2(nx * 0.0160 - 9.0, nz * 0.0160 + 4.0, 3) * 3.2;
    h += M.fbm2(nx * 0.0550, nz * 0.0550, 2) * 0.55;

    // mountain ranges, only in some regions
    const mask = M.smoothstep(0.05, 0.62,
      M.fbm2(nx * 0.00110 + 31.0, nz * 0.00110 - 17.0, 3));
    const ridge = M.ridged2(nx * 0.00240, nz * 0.00240, 4);
    h += mask * ridge * 165 * M.smoothstep(20, 130, d);

    // flatten to a bench around the road
    const w = M.smoothstep(8.5, 55.0, d);
    let y = M.lerp(ry - 0.28, ry + h, w);
    // shallow drainage ditch beside the shoulder
    const ditch = Math.exp(-Math.pow((d - 10.5) / 4.0, 2));
    y -= ditch * 1.1 * (1 - w);

    // lake basins: pull some low ground further down
    const lake = M.smoothstep(0.30, 0.62,
      M.fbm2(nx * 0.0022 + 61.0, nz * 0.0022 - 44.0, 3)) * M.smoothstep(30, 90, d);
    y -= lake * 12;

    // coast: on the seaward side the ground shelves gently down into the sea
    const cw = biomeAt(wx, wz).coast;
    if (cw > 0.002) {
      const sr = M.smoothstep(-0.25, 0.25, coastSide(s));
      const seaSide = t >= 0 ? sr : 1 - sr;
      if (seaSide > 0.001) {
        // the shoreline sits 25-45 m out, falling away from the road shoulder
        const shoreD = Math.max(22, 17 + (ry - WATER) * 1.15 + 8 * Math.sin(s * 0.013 + 1.3));
        const k = M.smoothstep(10.2, shoreD, d) * seaSide * cw;
        const ty = Math.min(y, WATER - 3.4);   // gentle seabed below the water plane
        y += (ty - y) * k;
      }
    }

    return y;
  }

  function terrainHeight(s, t) {
    const y = terrainBase(s, t);
    // bridges carve a lake gorge, tunnels raise a hill over the road,
    // forks flatten their branch corridors, cities level a plateau
    return DD.Structs ? DD.Structs.modify(s, t, y, Road.y(s)) : y;
  }

  DD.Road = Road;
  DD.Biome = {
    at: biomeAt, groundColor: groundColor, name: biomeName,
    haze: hazeColor, palettes: PAL, coastSide: coastSide
  };
  DD.Terrain = { height: terrainHeight, baseHeight: terrainBase, WATER: WATER };
})(window.DD = window.DD || {});
