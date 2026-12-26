/* ------------------------------------------------------------------
   math.js -- tiny vector / matrix / noise library (global DD namespace)
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';

  const PI = Math.PI, TAU = Math.PI * 2;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }
  function fract(v) { return v - Math.floor(v); }
  function mod(a, b) { return a - Math.floor(a / b) * b; }

  // ---- deterministic hashes -----------------------------------------
  function hash1(n) {
    n = (n << 13) ^ n;
    return 1.0 - ((n * (n * n * 15731 + 789221) + 1376312589) & 0x7fffffff) / 1073741824.0;
  }
  function hash2i(x, y) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967295;
  }
  function hash3i(x, y, z) {
    let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967295;
  }

  // ---- 2D value noise with quintic interpolation ---------------------
  function vnoise2(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * xf * (xf * (xf * 6 - 15) + 10);
    const v = yf * yf * yf * (yf * (yf * 6 - 15) + 10);
    const a = hash2i(xi, yi);
    const b = hash2i(xi + 1, yi);
    const c = hash2i(xi, yi + 1);
    const d = hash2i(xi + 1, yi + 1);
    return lerp(lerp(a, b, u), lerp(c, d, u), v) * 2 - 1;
  }

  function fbm2(x, y, oct, lac, gain) {
    lac = lac || 2.03; gain = gain || 0.5;
    let s = 0, a = 0.5, f = 1, norm = 0;
    for (let i = 0; i < oct; i++) {
      s += a * vnoise2(x * f, y * f);
      norm += a; a *= gain; f *= lac;
    }
    return s / norm;
  }

  // ridged multifractal, good for mountain crests
  function ridged2(x, y, oct) {
    let s = 0, a = 0.5, f = 1, norm = 0;
    for (let i = 0; i < oct; i++) {
      const n = 1 - Math.abs(vnoise2(x * f, y * f));
      s += a * n * n;
      norm += a; a *= 0.5; f *= 2.07;
    }
    return s / norm;
  }

  // ---- seeded RNG ----------------------------------------------------
  function rng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // ---- session seed --------------------------------------------------
  // One random 32-bit seed per page load drives the road shape, biome slice,
  // structures, forks, cities, props, traffic and Hatsune's chatter, so each
  // run starts on a different course. ?seed=12345 in the URL replays a run.
  function mixSeed(seed, salt) {
    let h = ((seed >>> 0) ^ (salt >>> 0)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 2246822519);
    h = Math.imul(h ^ (h >>> 13), 3266489917);
    return (h ^ (h >>> 16)) >>> 0;
  }
  function makeSeed() {
    try {
      const q = new URLSearchParams(window.location.search || '').get('seed');
      if (q !== null && q !== '' && isFinite(+q)) return (+q) >>> 0;
    } catch (e) {}
    try {
      const c = window.crypto;
      if (c && c.getRandomValues) {
        const b = new Uint32Array(1);
        c.getRandomValues(b);
        return b[0] >>> 0;
      }
    } catch (e) {}
    return (Math.random() * 4294967296) >>> 0;
  }
  DD.seed = makeSeed();
  DD.mixSeed = mixSeed;

  // ---- Vec3 ----------------------------------------------------------
  function v3(x, y, z) { return { x: x, y: y, z: z }; }
  function add(a, b) { return v3(a.x + b.x, a.y + b.y, a.z + b.z); }
  function sub(a, b) { return v3(a.x - b.x, a.y - b.y, a.z - b.z); }
  function mul(a, s) { return v3(a.x * s, a.y * s, a.z * s); }
  function mulv(a, b) { return v3(a.x * b.x, a.y * b.y, a.z * b.z); }
  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function cross(a, b) {
    return v3(a.y * b.z - a.z * b.y,
              a.z * b.x - a.x * b.z,
              a.x * b.y - a.y * b.x);
  }
  function len(a) { return Math.sqrt(dot(a, a)); }
  function norm(a) {
    const l = len(a);
    return l > 1e-8 ? mul(a, 1 / l) : v3(0, 0, 0);
  }
  function lerpv(a, b, t) { return v3(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.z, b.z, t)); }

  // ---- Mat4 (column major) -------------------------------------------
  function mat4() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  function identity(o) {
    o[0] = 1; o[1] = 0; o[2] = 0; o[3] = 0;
    o[4] = 0; o[5] = 1; o[6] = 0; o[7] = 0;
    o[8] = 0; o[9] = 0; o[10] = 1; o[11] = 0;
    o[12] = 0; o[13] = 0; o[14] = 0; o[15] = 1;
    return o;
  }
  function multiply(out, a, b) {
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      out[c * 4]     = a[0] * b0 + a[4] * b1 + a[8]  * b2 + a[12] * b3;
      out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9]  * b2 + a[13] * b3;
      out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return out;
  }
  function perspective(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    identity(out);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[14] = (2 * far * near) / (near - far);
    out[15] = 0;
    return out;
  }
  function lookAt(out, eye, center, up) {
    let z = norm(sub(eye, center));
    let x = norm(cross(up, z));
    let y = cross(z, x);
    out[0] = x.x; out[1] = y.x; out[2] = z.x; out[3] = 0;
    out[4] = x.y; out[5] = y.y; out[6] = z.y; out[7] = 0;
    out[8] = x.z; out[9] = y.z; out[10] = z.z; out[11] = 0;
    out[12] = -dot(x, eye);
    out[13] = -dot(y, eye);
    out[14] = -dot(z, eye);
    out[15] = 1;
    return out;
  }
  function fromRotationTranslationScale(out, yaw, pitch, roll, pos, sx, sy, sz) {
    const cy = Math.cos(yaw), sy2 = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);
    // R = Ry * Rx * Rz
    const m00 = cy * cr + sy2 * sp * sr;
    const m01 = -cy * sr + sy2 * sp * cr;
    const m02 = sy2 * cp;
    const m10 = cp * sr;
    const m11 = cp * cr;
    const m12 = -sp;
    const m20 = -sy2 * cr + cy * sp * sr;
    const m21 = sy2 * sr + cy * sp * cr;
    const m22 = cy * cp;
    out[0] = m00 * sx; out[1] = m10 * sx; out[2] = m20 * sx; out[3] = 0;
    out[4] = m01 * sy; out[5] = m11 * sy; out[6] = m21 * sy; out[7] = 0;
    out[8] = m02 * sz; out[9] = m12 * sz; out[10] = m22 * sz; out[11] = 0;
    out[12] = pos.x; out[13] = pos.y; out[14] = pos.z; out[15] = 1;
    return out;
  }

  DD.M = {
    PI: PI, TAU: TAU, clamp: clamp, lerp: lerp, smoothstep: smoothstep,
    fract: fract, mod: mod, hash1: hash1, hash2i: hash2i, hash3i: hash3i,
    vnoise2: vnoise2, fbm2: fbm2, ridged2: ridged2, rng: rng,
    v3: v3, add: add, sub: sub, mul: mul, mulv: mulv, dot: dot, cross: cross,
    len: len, norm: norm, lerpv: lerpv,
    mat4: mat4, identity: identity, multiply: multiply, perspective: perspective,
    lookAt: lookAt, fromRotationTranslationScale: fromRotationTranslationScale
  };
})(window.DD = window.DD || {});
