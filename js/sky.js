/* ------------------------------------------------------------------
   sky.js -- procedural sky dome (sun / moon / clouds / stars) and post
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';

  const skyVS = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.9999, 1.0);
}`;

  const skyFS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 oColor;

uniform vec3 uRight, uUp, uFwd;
uniform float uTanHalf, uAspect, uTime, uNight;
uniform vec3 uSunDir, uMoonDir, uLightDir;
uniform vec3 uSunColor, uFogColor, uZenith;
uniform float uSunGlow;     // 1 while the sun is above the horizon
uniform float uCloud;
uniform vec3 uAmbCloud;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float fbm4(vec2 p) {
  float s = 0.5 * vnoise(p); p = p * 2.02 + 17.1;
  s += 0.25 * vnoise(p); p = p * 2.03 + 9.2;
  s += 0.125 * vnoise(p); p = p * 2.01 + 3.7;
  s += 0.0625 * vnoise(p);
  return s / 0.9375;
}
float cloudFbm(vec2 p) {
  float s = 0.5 * vnoise(p); p = p * 2.03 + vec2(17.1, 3.4);
  s += 0.25 * vnoise(p); p = p * 2.01 + vec2(5.3, 11.8);
  s += 0.125 * vnoise(p); p = p * 2.05 + vec2(9.2, 4.1);
  s += 0.0625 * vnoise(p);
  return s / 0.9375;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 dir = normalize(uFwd + uRight * (ndc.x * uAspect * uTanHalf) + uUp * (ndc.y * uTanHalf));
  float up = dir.y;

  // ---- base gradient ----------------------------------------------
  float t = pow(clamp(up, 0.0, 1.0), 0.48);
  vec3 col = mix(uFogColor, uZenith, t);
  // extra glowing haze band hugging the horizon
  float hband = pow(1.0 - clamp(up, 0.0, 1.0), 9.0);
  col = mix(col, uFogColor * 1.06, hband * 0.35);
  // below the horizon: fade into a slightly darker haze
  col = mix(col, uFogColor * vec3(0.74, 0.77, 0.82), smoothstep(0.0, -0.25, up));

  // ---- sun ----------------------------------------------------------
  float sd = max(dot(dir, uSunDir), 0.0);
  vec3 sunTint = uSunColor * 0.30 + vec3(0.42);
  vec3 glow = sunTint * (pow(sd, 1400.0) * 1.5 + pow(sd, 160.0) * 0.50
                       + pow(sd, 18.0) * 0.20 + pow(sd, 3.0) * 0.06);
  // wide horizon scattering around the sun's azimuth
  vec2 dh = normalize(dir.xz + vec2(1e-5));
  vec2 sh = normalize(uSunDir.xz + vec2(1e-5));
  float az = max(dot(dh, sh), 0.0);
  glow += sunTint * pow(az, 4.0) * pow(1.0 - clamp(up, 0.0, 1.0), 6.0) * 0.22;
  col += glow * uSunGlow;
  float disk = smoothstep(0.99965, 0.99988, sd);
  col += (vec3(1.0, 0.97, 0.90) * 14.0 + uSunColor * 6.0) * disk * uSunGlow;

  // ---- moon ---------------------------------------------------------
  float md = max(dot(dir, uMoonDir), 0.0);
  if (uNight > 0.01) {
    float moonDisk = smoothstep(0.99962, 0.99985, md);
    vec3 moonCol = vec3(0.80, 0.84, 0.92);
    if (moonDisk > 0.0) {
      float maria = fbm4(dir.xz * 42.0 + 3.0);
      moonCol = mix(moonCol, vec3(0.50, 0.54, 0.64), smoothstep(0.42, 0.62, maria));
    }
    col += moonCol * moonDisk * (2.6 * uNight);
    col += vec3(0.32, 0.40, 0.62) * (pow(md, 300.0) * 0.42 + pow(md, 24.0) * 0.075) * uNight;
  }

  // ---- stars --------------------------------------------------------
  if (up > 0.0 && uNight > 0.01) {
    vec2 sp = vec2(atan(dir.z, dir.x) * 1.91, asin(clamp(dir.y, -1.0, 1.0)) * 3.2) * 88.0;
    vec2 cell = floor(sp);
    vec2 f = fract(sp) - 0.5;
    float rnd = hash21(cell);
    float star = smoothstep(0.22, 0.02, length(f + (vec2(hash21(cell + 7.0), hash21(cell + 13.0)) - 0.5) * 0.5));
    star *= step(0.90, rnd) * step(rnd, 0.996);
    float tw = 0.62 + 0.38 * sin(uTime * (1.5 + rnd * 5.0) + rnd * 60.0);
    vec3 starCol = mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.86, 0.68), fract(rnd * 17.0));
    col += starCol * star * tw * (0.35 + 2.4 * fract(rnd * 53.0)) * uNight * smoothstep(0.0, 0.18, up);
    // faint milky band
    float band = exp(-pow(dot(dir, normalize(vec3(0.55, 0.25, -0.8))) * 3.4, 2.0));
    float mw = fbm4(vec2(atan(dir.z, dir.x), dir.y * 3.0) * 5.0);
    col += vec3(0.10, 0.13, 0.22) * band * smoothstep(0.35, 0.75, mw) * 0.22 * uNight;
  }

  // ---- clouds -------------------------------------------------------
  if (up > 0.004) {
    float hzFade = smoothstep(0.004, 0.17, up);
    vec2 p = dir.xz / (up + 0.10);
    vec2 q = p * 0.92 + vec2(uTime * 0.0038, uTime * 0.0015);
    vec2 ls = normalize(uLightDir.xz + vec2(1e-4)) * 0.22;

    // high, streaky cirrus veil
    vec2 cq = q * vec2(0.45, 1.9) + vec2(3.1, 8.7);
    float cir = 0.55 * vnoise(cq * 1.15 + vec2(uTime * 0.002, 0.0))
              + 0.30 * vnoise(cq * 2.6 + 5.0) + 0.15 * vnoise(cq * 6.1 - 2.0);
    float cirCover = smoothstep(0.56, 0.86, cir) * 0.34 * (0.4 + 0.6 * uCloud);

    // cumulus layer with billowy domain warp
    float base = cloudFbm(q * 1.15 + 11.3);
    float warp = vnoise(q * 2.3 + 3.7) - 0.5;
    float shape = base + warp * 0.14;
    float th = 0.80 - uCloud * 0.66;
    float cover = smoothstep(th, th + 0.15, shape);
    float dens = smoothstep(th, th + 0.42, shape);
    // self-shadow: is the cloud thicker toward the light?
    float sl = cloudFbm((q + ls) * 1.15 + 11.3) + warp * 0.10;
    float lightK = clamp(0.60 + (shape - sl) * 3.4, 0.0, 1.0);
    vec3 litCol = mix(vec3(0.90, 0.92, 0.96), uSunColor * 0.75 + vec3(0.30), 0.45);
    vec3 shadowCol = mix(uFogColor * 0.60, uAmbCloud * 0.95, 0.55);
    vec3 ccol = mix(shadowCol, litCol, clamp(lightK * (1.0 - dens * 0.35) + 0.10, 0.0, 1.0));
    ccol += uSunColor * 0.16 * lightK;
    // silver lining when looking toward the sun
    ccol += uSunColor * pow(sd, 8.0) * (1.0 - cover * 0.6) * 0.65 * uSunGlow;

    // night: cool moonlit clouds with a rim toward the moon
    vec3 moonLit = vec3(0.070, 0.090, 0.155) * (0.55 + 0.65 * lightK);
    moonLit += vec3(0.22, 0.28, 0.42) * pow(md, 12.0) * 0.55;
    ccol = mix(ccol, moonLit, uNight * 0.85);

    // cirrus colour (warm by day, faint at night)
    vec3 cirCol = mix(uFogColor, uSunColor * 0.55 + vec3(0.38), 0.5) + uSunColor * 0.22 * uSunGlow;
    cirCol = mix(cirCol, vec3(0.085, 0.105, 0.17), uNight * 0.85);
    col += cirCol * cirCover * hzFade * (1.0 - cover) * 0.62;

    col = mix(col, ccol, cover * hzFade * 0.95);
  }

  // sun glow bleeding through the haze near the horizon
  col += uFogColor * 0.05 * uSunGlow * pow(sd, 6.0);

  oColor = vec4(col, 1.0);
}`;

  // ---------------- post processing ----------------------------------
  const fullVS = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

  const brightFS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 oColor;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uThreshold;
void main() {
  vec3 c = texture(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2( 1.0, -1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2(-1.0,  1.0)).rgb;
  c += texture(uTex, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  c *= 0.25;
  float l = max(c.r, max(c.g, c.b));
  float k = smoothstep(uThreshold, uThreshold + 0.55, l);
  oColor = vec4(c * k, 1.0);
}`;

  const blurFS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 oColor;
uniform sampler2D uTex;
uniform vec2 uDir;
void main() {
  vec3 c = texture(uTex, vUv).rgb * 0.227027;
  c += (texture(uTex, vUv + uDir * 1.384615).rgb + texture(uTex, vUv - uDir * 1.384615).rgb) * 0.316216;
  c += (texture(uTex, vUv + uDir * 3.230769).rgb + texture(uTex, vUv - uDir * 3.230769).rgb) * 0.070270;
  oColor = vec4(c, 1.0);
}`;

  const compositeFS = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 oColor;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2 uTexel;
uniform float uBloomAmt, uExposure, uTime, uSpeedBlur, uVignette;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  float r2 = dot(c, c);

  // radial speed blur toward the edges while accelerating hard
  vec3 scene;
  if (uSpeedBlur > 0.001) {
    vec3 acc = vec3(0.0);
    float tot = 0.0;
    for (int i = 0; i < 6; i++) {
      float k = float(i) / 5.0;
      float s = 1.0 - k * uSpeedBlur * 0.045 * smoothstep(0.02, 0.42, r2);
      float w = 1.0 - k * 0.55;
      acc += texture(uScene, 0.5 + c * s).rgb * w;
      tot += w;
    }
    scene = acc / tot;
  } else {
    scene = texture(uScene, uv).rgb;
  }
  // faint chromatic fringing at the far corners
  float ca = r2 * 0.010;
  scene.r = mix(scene.r, texture(uScene, 0.5 + c * (1.0 + ca)).r, 0.5);
  scene.b = mix(scene.b, texture(uScene, 0.5 + c * (1.0 - ca)).b, 0.5);

  // bloom (two radii combined)
  vec3 bloom = texture(uBloom, uv).rgb;
  bloom += texture(uBloom, uv + vec2(uTexel.x * 3.0, 0.0)).rgb;
  bloom += texture(uBloom, uv - vec2(uTexel.x * 3.0, 0.0)).rgb;
  bloom += texture(uBloom, uv + vec2(0.0, uTexel.y * 3.0)).rgb;
  bloom += texture(uBloom, uv - vec2(0.0, uTexel.y * 3.0)).rgb;
  bloom /= 5.0;

  vec3 col = scene + bloom * uBloomAmt;

  // exposure + filmic curve
  col *= uExposure;
  col = aces(col);

  // grade: cool shadows, warm highlights, gentle contrast
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, 1.10);
  col += vec3(-0.010, 0.0, 0.024) * (1.0 - smoothstep(0.0, 0.45, l));
  col += vec3(0.018, 0.009, -0.010) * smoothstep(0.45, 1.0, l);
  col = mix(col, col * col * (3.0 - 2.0 * col), 0.20);

  // vignette
  col *= 1.0 - uVignette * smoothstep(0.10, 0.78, r2);

  // film grain + dither (kills banding in the sky gradient)
  float g = hash21(gl_FragCoord.xy + fract(uTime) * 137.0) - 0.5;
  col += g * 0.018;
  col = pow(max(col, 0.0), vec3(1.0 / 2.2));
  // ordered-ish dither in gamma space
  col += (hash21(gl_FragCoord.xy * 1.7 + 3.1) - 0.5) / 255.0;

  oColor = vec4(col, 1.0);
}`;

  DD.SkyPost = {
    skyVS: skyVS, skyFS: skyFS,
    fullVS: fullVS, brightFS: brightFS, blurFS: blurFS, compositeFS: compositeFS
  };
})(window.DD = window.DD || {});
