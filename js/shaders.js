/* ------------------------------------------------------------------
   shaders.js -- GLSL ES 3.00 for terrain, props, car, water, road
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';

  const COMMON = `
precision highp float;
uniform vec3 uCamPos;
uniform vec3 uLightDir;     // active light (sun by day, moon by night)
uniform vec3 uSunColor;     // active light colour * intensity
uniform vec3 uAmbSky;
uniform vec3 uAmbGround;
uniform vec3 uFogColor;
uniform vec3 uZenith;
uniform float uFogDensity;
uniform float uTime;
uniform float uNight;
// weather state shared by every surface shader
uniform float uWet;         // 0..1 rain-soaked ground / road / car
uniform float uSnowCover;   // 0..1 settled snow on upward-facing surfaces
uniform float uRainAmt;     // 0..1 active rainfall (puddle ripples, water pocks)
uniform float uLights;      // 0..1 headlights needed (night OR low visibility)
uniform float uOvercast;    // 0..1 thick cloud deck (fades cloud shadows)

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
float fbm3(vec2 p) {
  float s = 0.5 * vnoise(p); p = p * 2.03 + 13.7;
  s += 0.25 * vnoise(p); p = p * 2.01 + 7.3;
  s += 0.125 * vnoise(p);
  return s / 0.875;
}

// drifting cloud shadows on the ground (slow noise, darker patches)
float cloudShadow(vec3 world) {
  if (uNight > 0.95) return 0.0;
  vec2 p = world.xz * 0.00135 + uTime * vec2(0.010, 0.005);
  float c = vnoise(p * 2.6 + 7.3);
  return smoothstep(0.62, 0.82, c) * (1.0 - uNight) * (1.0 - 0.65 * clamp(uOvercast, 0.0, 1.0));
}

vec3 applyFog(vec3 col, vec3 world) {
  vec3 d = world - uCamPos;
  float dist = length(d);
  float f = 1.0 - exp(-pow(dist * uFogDensity, 2.0));
  f = clamp(f, 0.0, 1.0);
  vec3 dir = d / max(dist, 1e-4);
  vec2 lh = normalize(uLightDir.xz + vec2(1e-4));
  float s = pow(max(dot(normalize(dir.xz), lh), 0.0), 5.0) * (1.0 - clamp(dir.y * 1.5, 0.0, 1.0));
  vec3 fogc = uFogColor + uSunColor * 0.16 * s;
  return mix(col, fogc, f);
}

// simple sky reflection gradient used on wet / glossy surfaces
vec3 skyReflect(vec3 R) {
  return mix(uFogColor, uZenith * 0.85 + uAmbSky * 0.30, pow(clamp(R.y, 0.0, 1.0), 0.62));
}

vec3 shade(vec3 albedo, vec3 N, vec3 V, float wrap, float specAmt, float gloss) {
  vec3 L = uLightDir;
  float ndl = clamp((dot(N, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
  vec3 amb = mix(uAmbGround, uAmbSky, N.y * 0.5 + 0.5);
  vec3 col = albedo * (uSunColor * ndl + amb);
  vec3 H = normalize(L + V);
  float sp = pow(max(dot(N, H), 0.0), gloss) * specAmt;
  col += uSunColor * sp;
  return col;
}

// same as shade() but also darkens direct light under drifting cloud shadows
vec3 shadeWorld(vec3 albedo, vec3 N, vec3 V, float wrap, float specAmt, float gloss, vec3 world) {
  vec3 L = uLightDir;
  float ndl = clamp((dot(N, L) + wrap) / (1.0 + wrap), 0.0, 1.0);
  vec3 amb = mix(uAmbGround, uAmbSky, N.y * 0.5 + 0.5);
  float cs = 1.0 - 0.42 * cloudShadow(world);
  vec3 col = albedo * (uSunColor * ndl * cs + amb);
  vec3 H = normalize(L + V);
  float sp = pow(max(dot(N, H), 0.0), gloss) * specAmt * cs;
  col += uSunColor * sp;
  return col;
}
`;

  // ---------------- terrain ------------------------------------------
  const terrainVS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
uniform mat4 uViewProj;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
void main() {
  vWorld = aPos;
  vNormal = aNormal;
  vColor = aColor;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

  const terrainFS = `#version 300 es
${COMMON}
in vec3 vWorld;
in vec3 vNormal;
in vec3 vColor;
out vec4 oColor;

void main() {
  vec3 N = normalize(vNormal);
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  float detailFade = exp(-dist * 0.0024);

  // material hints derived from the biome vertex tint (authored in sRGB-ish space)
  float snowM = smoothstep(0.015, 0.10, vColor.b - vColor.r) * smoothstep(0.52, 0.68, vColor.r);
  float sandM = smoothstep(0.10, 0.28, vColor.r - vColor.b) * smoothstep(0.42, 0.60, vColor.r);
  float vegM = clamp(smoothstep(0.015, 0.09, vColor.g - vColor.r) * (1.0 - snowM), 0.0, 1.0);

  // vertex colours are sRGB-ish; work in linear light
  vec3 albedo = pow(max(vColor, vec3(0.0)), vec3(2.2));

  // multi-scale tonal breakup so the ground never reads as flat paint
  float macro = fbm3(vWorld.xz * 0.021 + 5.0);
  float mid   = 0.62 * vnoise(vWorld.xz * 0.19 + 31.0) + 0.38 * vnoise(vWorld.xz * 0.47 + 7.0);
  float fine  = 0.60 * vnoise(vWorld.xz * 1.7) + 0.40 * vnoise(vWorld.xz * 4.9 + 3.0);
  albedo *= (0.78 + 0.46 * macro) * (0.80 + 0.38 * mid);
  albedo *= mix(1.0, 0.86 + 0.28 * fine, 0.35 + 0.65 * detailFade);

  // grass / earth patchiness and sun-bleached streaks (vegetated biomes only)
  if (vegM > 0.01) {
    float grassy = smoothstep(0.42, 0.68, vnoise(vWorld.xz * 0.045 + 17.0) * 0.6 + mid * 0.4);
    albedo = mix(albedo, albedo * vec3(1.18, 1.10, 0.80), grassy * vegM * 0.55);
    float streak = smoothstep(0.54, 0.78,
        vnoise(vWorld.xz * 0.09 + 71.0) * 0.6 + vnoise(vec2(vWorld.x * 0.21, vWorld.z * 0.52) - 13.0) * 0.4);
    albedo = mix(albedo, albedo * vec3(1.32, 1.15, 0.72), streak * (0.20 * vegM + 0.10));
    // darker cushions of longer grass
    float clump = smoothstep(0.55, 0.80, vnoise(vWorld.xz * 0.9 + 3.0) * 0.6 + vnoise(vWorld.xz * 2.7 - 8.0) * 0.4);
    albedo *= mix(1.0, 0.78, clump * vegM * detailFade * 0.85);
  }

  // wind ripples on sand (faint albedo + normal perturbation, fades with distance)
  float ripK = sandM * detailFade * (1.0 - smoothstep(0.20, 0.55, 1.0 - N.y));
  if (ripK > 0.01) {
    vec2 rdDir = vec2(0.80, 0.60);
    float rc = dot(rdDir, vWorld.xz);
    float warp = vnoise(vWorld.xz * 0.11 + 9.0) * 3.2;
    float rip = sin(rc * 7.5 + warp) + 0.4 * sin(rc * 15.0 + warp * 1.7 + 1.0);
    albedo *= 1.0 + 0.080 * rip * ripK;
    N = normalize(N + vec3(rdDir.x, 0.0, rdDir.y) * cos(rc * 7.5 + warp) * 0.075 * ripK);
  }

  // high-altitude snow caps
  float snowCap = smoothstep(58.0, 92.0, vWorld.y + (macro - 0.5) * 34.0) * smoothstep(0.10, 0.50, N.y);
  snowCap = max(snowCap, smoothstep(0.58, 0.82, 1.0 - N.y) * smoothstep(70.0, 105.0, vWorld.y));
  snowCap *= 1.0 - sandM * 0.75;
  vec3 snowCol = pow(vec3(0.92, 0.95, 0.99), vec3(2.2)) * (0.90 + 0.14 * mid);
  float snowMix = clamp(max(snowCap * 0.94, snowM * 0.55), 0.0, 1.0);

  // stratified rock on steep faces
  float slope = 1.0 - N.y;
  float rockM = smoothstep(0.26, 0.50, slope + (macro - 0.5) * 0.16);
  if (rockM > 0.01) {
    float strata = 0.65 * vnoise(vec2(vWorld.y * 0.32, (vWorld.x + vWorld.z) * 0.055))
                 + 0.35 * vnoise(vec2(vWorld.y * 0.95, (vWorld.x - vWorld.z) * 0.14));
    float crev = smoothstep(0.55, 0.80, vnoise(vec2(vWorld.y * 0.55 + 4.0, (vWorld.x + vWorld.z) * 0.09)));
    vec3 rockCol = pow(vec3(0.46, 0.42, 0.37), vec3(2.2)) * (0.55 + 0.95 * strata) * (1.0 - 0.32 * crev);
    rockCol = mix(rockCol, rockCol * vec3(1.22, 0.95, 0.68), smoothstep(0.56, 0.82, strata) * 0.38);
    albedo = mix(albedo, rockCol, rockM * (1.0 - snowMix * 0.6) * 0.88);
  }
  albedo = mix(albedo, snowCol, snowMix);

  // ---- weather: settled snow cover on flat / upward ground ----------
  float wxSnow = clamp(uSnowCover, 0.0, 1.0)
               * smoothstep(0.34, 0.86, N.y + (mid - 0.5) * 0.34 + (macro - 0.5) * 0.16);
  wxSnow *= 1.0 - rockM * 0.55;                 // steep rock sheds snow
  vec3 wxSnowCol = snowCol * (0.93 + 0.07 * fine) * 0.96;
  albedo = mix(albedo, wxSnowCol, wxSnow * 0.94);

  // ---- weather: rain soaks and darkens the ground -------------------
  float damp = clamp(uWet, 0.0, 1.0) * (1.0 - wxSnow * 0.86) * (1.0 - snowMix * 0.8);
  albedo *= mix(1.0, 0.58, damp * (0.72 + 0.28 * (1.0 - vegM * 0.5)));

  // darkening and gloss right at the waterline (always wet)
  float wet = smoothstep(4.05, 3.05, vWorld.y);
  albedo *= mix(1.0, 0.50, wet);

  float spec = mix(0.02, 0.30, wet) + 0.10 * snowMix + 0.05 * sandM
             + damp * 0.30 + wxSnow * 0.08;
  float gloss = mix(26.0, 84.0, max(wet, max(damp * 0.85, wxSnow * 0.25)));
  vec3 col = shadeWorld(albedo, N, V, 0.0, spec, gloss, vWorld);

  // grazing sky reflection on wet banks and snow
  vec3 R = reflect(-V, N);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
  col += skyReflect(R) * fres * (0.07 + 0.42 * wet + 0.12 * snowMix + 0.34 * damp + 0.05 * wxSnow);

  // snow crystal glints (alpine caps and fresh weather snow)
  float glintM = max(snowMix, wxSnow * 0.8);
  if (glintM > 0.01 && detailFade > 0.02) {
    float glint = smoothstep(0.86, 0.99, vnoise(vWorld.xz * 13.0 + vWorld.y * 3.0));
    col += uSunColor * glint * glintM * detailFade * 0.55 * max(dot(N, uLightDir), 0.0);
  }

  col = applyFog(col, vWorld);
  oColor = vec4(col, 1.0);
}`;

  // ---------------- props (instanced) --------------------------------
  const propVS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
layout(location=4) in vec4 iM0;
layout(location=5) in vec4 iM1;
layout(location=6) in vec4 iM2;
layout(location=7) in vec4 iM3;
layout(location=8) in vec4 iTint;   // rgb tint, a = wind sway amplitude
uniform mat4 uViewProj;
uniform float uTime;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
out float vSway;

void main() {
  mat4 M4 = mat4(iM0, iM1, iM2, iM3);
  vec3 wp = (M4 * vec4(aPos, 1.0)).xyz;

  // wind: secondary branches and blades bend more the higher they are
  float sway = iTint.a;
  if (sway > 0.001) {
    float k = pow(max(aPos.y, 0.0), 1.5);
    float wave = sin(uTime * 1.6 + wp.x * 0.32 + wp.z * 0.27) * 0.62
               + sin(uTime * 2.8 + wp.z * 0.55 + aPos.y * 0.45) * 0.38;
    wp.xz += vec2(0.82, 0.57) * wave * k * sway * 0.085;
  }

  vWorld = wp;
  vNormal = normalize((M4 * vec4(aNormal, 0.0)).xyz);
  vColor = aColor * iTint.rgb;
  vSway = sway;
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

  const propFS = `#version 300 es
${COMMON}
in vec3 vWorld;
in vec3 vNormal;
in vec3 vColor;
in float vSway;
out vec4 oColor;

void main() {
  vec3 N = normalize(vNormal);
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / dist;

  // material hints from the authored colours and the per-instance flag channel:
  //   >= 0 : wind sway amplitude,  -1 : galvanised steel,  -2 : emissive lamp,  -3 : tunnel interior
  float flag = vSway;
  float steel = step(flag, -0.5) * (1.0 - step(flag, -1.5));
  float emissive = step(flag, -1.5) * (1.0 - step(flag, -2.5));
  float interior = step(flag, -2.5) * (1.0 - step(flag, -3.5));
  float solidFlag = step(flag, -0.5);
  float foliage = smoothstep(0.015, 0.07, vColor.g - vColor.r * 0.92) * (1.0 - solidFlag);
  float grassK = smoothstep(0.40, 0.85, max(flag, 0.0));
  float redRefl = step(0.80, vColor.r) * step(vColor.g, 0.35) * step(vColor.b, 0.15);

  float variation = 0.86 + 0.28 * vnoise(vWorld.xz * 0.7 + vWorld.y * 0.4);
  vec3 base = pow(max(vColor, vec3(0.0)), vec3(2.2));
  vec3 albedo = base * variation;

  // lamp strips / lamp orbs (always on, brighter at night so bloom picks them up)
  if (emissive > 0.5) {
    vec3 glow = base * vec3(1.0, 0.90, 0.74) * (1.9 + 4.2 * uNight);
    oColor = vec4(applyFog(glow, vWorld), 1.0);
    return;
  }

  // tunnel lining: concrete lit by the tunnel lamps instead of direct sun
  if (interior > 0.5) {
    vec3 lamp = vec3(1.0, 0.86, 0.68);
    vec3 col = albedo * (lamp * 0.96 + uAmbSky * 0.12 + uAmbGround * 0.08);
    float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    col += lamp * rim * 0.016;
    oColor = vec4(applyFog(col, vWorld), 1.0);
    return;
  }

  // city buildings (flag -4): windows (dark blue vertex colour) get sky
  // reflections by day and warm lit-room glow at night; masonry walls are
  // matte with faint floor banding
  float building = step(abs(flag + 4.0), 0.25);
  if (building > 0.5) {
    float glass = step(vColor.r, 0.18);
    if (glass > 0.5) {
      // one random state per roughly window-sized cell on this facade
      float fy = floor(vWorld.y * 0.34);
      float along = abs(N.x) > 0.5 ? vWorld.z : vWorld.x;
      float bx = floor(along * 0.42 + N.x * 3.0 + N.z * 3.0);
      float r1 = hash21(vec2(fy * 1.37 + 3.1, bx * 2.11 + 7.7));
      float r2 = hash21(vec2(fy * 0.73 + bx * 5.3, 1.9));
      float lit = step(0.50, r1 * 0.62 + r2 * 0.38);
      vec3 R = reflect(-V, N);
      float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      // warm tungsten / soft cream, with the odd cool office fluorescent
      vec3 warm = mix(vec3(1.0, 0.68, 0.34), vec3(1.0, 0.86, 0.66), smoothstep(0.25, 0.68, r1));
      vec3 litCol = mix(warm, vec3(0.74, 0.86, 1.0), step(0.87, r2));
      vec3 col = albedo * (uSunColor * 0.22 + uAmbSky * 0.9);
      col += skyReflect(R) * (0.34 + 0.44 * fres) * (1.0 - 0.55 * uNight);
      vec3 Hh = normalize(uLightDir + V);
      col += uSunColor * pow(max(dot(N, Hh), 0.0), 64.0) * 0.9 * (1.0 - uNight);
      float on = smoothstep(0.08, 0.48, uNight);
      col = mix(col, litCol * (1.10 + 0.55 * uNight) * (0.72 + 0.45 * r2), on * lit);
      oColor = vec4(applyFog(col, vWorld), 1.0);
      return;
    }
    float band = 0.95 + 0.05 * cos(vWorld.y * 2.05);
    // snow settles on roofs and upward ledges
    float roofSnow = smoothstep(0.45, 0.88, N.y) * clamp(uSnowCover, 0.0, 1.0);
    vec3 bAlbedo = mix(albedo * band, vec3(0.80, 0.86, 0.95) * (0.90 + 0.10 * variation), roofSnow * 0.90);
    bAlbedo *= mix(1.0, 0.68, clamp(uWet, 0.0, 1.0) * (1.0 - roofSnow * 0.9));
    vec3 wcol = shadeWorld(bAlbedo, N, V, 0.12, 0.05 + roofSnow * 0.12, mix(18.0, 46.0, roofSnow), vWorld);
    oColor = vec4(applyFog(wcol, vWorld), 1.0);
    return;
  }

  // thin grass blades scatter light diffusely: tilt normals upward softly
  N = normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.50 * grassK));

  // foliage colour variation (fine mottling)
  float leafVar = vnoise(vWorld.xz * 2.1 + vWorld.y * 1.7);
  albedo *= mix(1.0, 0.80 + 0.42 * leafVar, foliage * 0.75);

  // weather snow caps on canopies, rocks, posts and grass; rain darkens surfaces
  float snowCap = clamp(uSnowCover, 0.0, 1.0)
                * smoothstep(0.30, 0.86, N.y + (leafVar - 0.5) * 0.28);
  snowCap *= mix(1.0, 0.62, grassK);
  snowCap *= mix(1.0, 0.72, foliage * step(flag, -0.5));   // railings/posts collect a little less
  vec3 snowLin = vec3(0.80, 0.86, 0.95) * (0.90 + 0.12 * leafVar);
  albedo = mix(albedo, snowLin, snowCap * 0.90);
  albedo *= mix(1.0, 0.70, clamp(uWet, 0.0, 1.0) * (1.0 - snowCap * 0.85) * (0.65 + 0.35 * foliage));

  // wrapped diffuse makes needle cones and leaf clumps read softly
  vec3 col = shadeWorld(albedo, N, V, 0.36 * foliage + 0.30 * grassK, 0.04 + snowCap * 0.08, mix(20.0, 48.0, snowCap), vWorld);

  // translucency: sunlight passing through needles / leaves when looking toward the sun
  float back = pow(max(dot(-V, uLightDir), 0.0), 1.6);
  float sunUp = clamp(uLightDir.y * 4.0 + 0.4, 0.0, 1.0);
  col += albedo * uSunColor * back * (0.62 + 0.38 * grassK) * foliage * (0.35 + 0.65 * sunUp);
  // soft sky fill on upward foliage
  col += mix(uAmbGround, uAmbSky, 0.75) * albedo * (0.75 + 0.45 * grassK) * foliage * (0.55 + 0.45 * max(N.y, 0.0));

  // galvanised steel railing: sky reflection + fresnel sheen and a sharp sun glint
  if (steel > 0.5) {
    float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    vec3 R = reflect(-V, N);
    col += skyReflect(R) * (0.26 + 0.42 * fres) * (0.55 + albedo * 3.4);
    vec3 Hh = normalize(uLightDir + V);
    col += uSunColor * pow(max(dot(N, Hh), 0.0), 70.0) * 1.15;
  }

  // post reflector band lights up after dark
  col += vec3(1.0, 0.16, 0.05) * redRefl * (0.35 + 2.4 * uNight + 0.6 * back);

  col = applyFog(col, vWorld);
  oColor = vec4(col, 1.0);
}`;

  // ---------------- car ----------------------------------------------
  const carVS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec3 aColor;
uniform mat4 uViewProj;
uniform mat4 uModel;
out vec3 vWorld;
out vec3 vNormal;
out vec3 vColor;
void main() {
  vec4 wp = uModel * vec4(aPos, 1.0);
  vWorld = wp.xyz;
  vNormal = normalize(mat3(uModel) * aNormal);
  vColor = aColor;
  gl_Position = uViewProj * wp;
}`;

  const carFS = `#version 300 es
${COMMON}
uniform vec3 uPaint;
uniform float uBrake;
uniform float uTunnel;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vColor;
out vec4 oColor;
void main() {
  vec3 N = normalize(vNormal);
  vec3 toCam = uCamPos - vWorld;
  vec3 V = toCam / max(length(toCam), 1e-4);

  vec3 albedo = pow(max(vColor, vec3(0.0)), vec3(2.2));
  vec3 paintLin = pow(max(uPaint, vec3(0.0)), vec3(2.2));

  float isPaint = step(0.35, vColor.r - vColor.b) * step(vColor.r, 0.70) * step(0.50, vColor.r);
  float isGlass = step(0.12, vColor.b - vColor.r) * step(vColor.r, 0.12);
  float isLamp  = step(0.95, vColor.r) * step(0.86, vColor.g);
  float isTail  = step(0.60, vColor.r) * step(0.10, vColor.r) * step(vColor.g, 0.08);
  float isMetal = smoothstep(0.02, 0.06, vColor.b - vColor.r) * step(0.30, vColor.r)
                * (1.0 - isGlass) * (1.0 - isPaint);
  albedo = mix(albedo, paintLin, isPaint);

  // base diffuse + direct light (inside tunnels: warm overhead lamp strips instead of sun + sky)
  float tunK = clamp(uTunnel, 0.0, 1.0);
  vec3 tunLamp = vec3(1.0, 0.85, 0.64);
  vec3 Ldir = normalize(mix(uLightDir, vec3(0.05, 1.0, 0.30), tunK));
  vec3 keyCol = mix(uSunColor, tunLamp * 1.05, tunK);
  float ndl = max(dot(N, Ldir), 0.0);
  vec3 amb = mix(mix(uAmbGround, uAmbSky, N.y * 0.5 + 0.5), tunLamp * 0.36, tunK);
  vec3 col = albedo * (keyCol * ndl + amb);
  // paint clearcoat: faint per-pixel flake variation in brightness
  col *= 1.0 + 0.06 * (vnoise(vWorld.xz * 55.0 + vWorld.y * 40.0) - 0.5) * isPaint;

  vec3 R = reflect(-V, N);
  vec3 tunEnv = tunLamp * (0.20 + 0.70 * smoothstep(-0.25, 0.65, R.y)) + vec3(0.05, 0.045, 0.04);
  vec3 skyR = mix(skyReflect(R), tunEnv, tunK);
  float ndv = max(dot(N, V), 0.0);
  float fres = pow(1.0 - ndv, 5.0);

  // clearcoat reflection + specular highlights on the body paint
  col = mix(col, col + skyR, isPaint * (0.04 + 0.42 * fres) * 0.62);
  vec3 H = normalize(Ldir + V);
  float nh = max(dot(N, H), 0.0);
  col += keyCol * isPaint * (pow(nh, 190.0) * 1.5 + pow(nh, 28.0) * 0.08);

  // glass: deep tint with strong tilted sky reflection
  vec3 glassCol = albedo * (0.30 + 0.50 * amb);
  glassCol += keyCol * pow(nh, 120.0) * 0.9;
  col = mix(col, glassCol, isGlass);
  col = mix(col, col * 0.35 + skyR * (0.26 + 0.48 * fres) + vec3(0.010, 0.016, 0.028) * (1.0 - tunK * 0.7), isGlass);

  // chrome / wheels: mirror-ish sky + narrow sun glint
  col = mix(col, col * 1.1 + skyR * (0.10 + 0.75 * fres), isMetal * 0.7);
  col += keyCol * isMetal * pow(nh, 70.0) * 2.0;

  // lamps + tail lights
  col += albedo * isLamp * (3.0 + 3.8 * uNight);
  col += vec3(1.0, 0.06, 0.025) * isTail * (0.55 + 2.1 * uNight + 1.5 * uBrake);

  // weather: rain beads make the paint glossier, snow dusts the upper panels
  float wetK = clamp(uWet, 0.0, 1.0);
  col += skyR * isPaint * wetK * (0.05 + 0.10 * fres);
  float snowDust = clamp(uSnowCover, 0.0, 1.0) * smoothstep(0.52, 0.95, N.y)
                 * (1.0 - isGlass) * (1.0 - isLamp) * (1.0 - isTail) * (1.0 - tunK);
  vec3 dustCol = vec3(0.72, 0.78, 0.87) * (keyCol * ndl * 0.75 + amb * 1.15);
  col = mix(col, dustCol, snowDust * 0.52);

  col = applyFog(col, vWorld);
  oColor = vec4(col, 1.0);
}`;

  // ---------------- water --------------------------------------------
  const waterVS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uViewProj;
uniform vec2 uOffset;
out vec3 vWorld;
void main() {
  vec3 wp = vec3(aPos.x * 5000.0 + uOffset.x, 3.0, aPos.z * 5000.0 + uOffset.y);
  vWorld = wp;
  gl_Position = uViewProj * vec4(wp, 1.0);
}`;

  const waterFS = `#version 300 es
${COMMON}
in vec3 vWorld;
out vec4 oColor;

float waveH(vec2 p) {
  float t = uTime;
  float h = vnoise(p * 0.13 + vec2(t * 0.045, t * 0.030));
  h += 0.45 * vnoise(p * 0.37 + vec2(-t * 0.085, t * 0.055));
  h += 0.18 * vnoise(p * 1.15 + vec2(t * 0.160, -t * 0.120));
  h += 0.07 * vnoise(p * 3.10 + vec2(-t * 0.300, t * 0.240));
  return h;
}

void main() {
  vec2 p = vWorld.xz;
  float e = 0.22;
  float h0 = waveH(p);
  float hx = waveH(p + vec2(e, 0.0));
  float hz = waveH(p + vec2(0.0, e));
  vec3 N = normalize(vec3((h0 - hx) * 2.6, 1.0, (h0 - hz) * 2.6));
  // rain pocks roughen the surface with lots of tiny fast ripples
  if (uRainAmt > 0.01) {
    vec2 rp = p * 2.6;
    vec2 pr = vec2(vnoise(rp + vec2(uTime * 2.3, uTime * 0.9)),
                   vnoise(rp * 1.37 + vec2(-uTime * 1.7, uTime * 2.6) + 7.0)) - 0.5;
    N = normalize(N + vec3(pr.x, 0.0, pr.y) * (0.28 * clamp(uRainAmt, 0.0, 1.0)));
  }
  vec3 toCam = uCamPos - vWorld;
  float dist = length(toCam);
  vec3 V = toCam / max(dist, 1e-4);
  float ndv = max(dot(N, V), 0.0);
  float fres = 0.03 + 0.85 * pow(1.0 - ndv, 5.0);

  // water body colour (darker troughs, clearer crests)
  vec3 deep = vec3(0.009, 0.040, 0.058);
  vec3 shallow = vec3(0.022, 0.120, 0.132);
  float crest = clamp(h0 * 0.75 + 0.12, 0.0, 1.0);
  vec3 body = mix(deep, shallow, crest * 0.65) * (uAmbSky * 1.7 + uSunColor * 0.38);

  vec3 R = reflect(-V, N);
  vec3 refl = skyReflect(R);
  vec3 col = mix(body, refl, fres);

  // sun / moon glitter path (sharp core + soft halo)
  vec3 H = normalize(uLightDir + V);
  float nh = max(dot(N, H), 0.0);
  col += uSunColor * (pow(nh, 280.0) * 3.2 + pow(nh, 36.0) * 0.20);

  // thin bright capillary wave highlights (distance-faded to avoid noise)
  float glit = smoothstep(0.80, 0.97, vnoise(p * 1.7 + uTime * 0.35));
  col += uSunColor * glit * 0.10 * exp(-dist * 0.0035) * (0.3 + 0.7 * fres);

  col = applyFog(col, vWorld);
  oColor = vec4(col, 1.0);
}`;

  // ---------------- road ---------------------------------------------
  const roadVS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in float aT;
layout(location=3) in float aS;
layout(location=4) in float aM;
layout(location=5) in float aM2;
uniform mat4 uViewProj;
out vec3 vWorld;
out vec3 vNormal;
out float vTRaw;
out float vS;
out float vM;
out float vM2;
void main() {
  vWorld = aPos; vNormal = aNormal; vTRaw = aT; vS = aS; vM = aM; vM2 = aM2;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;

  const roadFS = `#version 300 es
${COMMON}
uniform vec3 uCarPos;
uniform vec3 uCarFwd;
uniform vec4 uTunnelA;
uniform vec4 uTunnelB;
uniform vec3 uCar2Pos;
uniform vec3 uCar2Fwd;
uniform float uCar2On;
in vec3 vWorld;
in vec3 vNormal;
in float vTRaw;
in float vS;
in float vM;
in float vM2;
out vec4 oColor;

float band(float x, float c, float w) {
  return 1.0 - smoothstep(w * 0.55, w, abs(x - c));
}

float tunnelMask(float s, vec4 tn) {
  if (tn.x > tn.y) return 0.0;
  return smoothstep(tn.x - 1.4, tn.x + 1.8, s) * (1.0 - smoothstep(tn.y - 1.8, tn.y + 1.4, s));
}

vec3 carEffect(vec3 col, vec3 albedo, vec3 rel, vec3 fwd, float shadowOn, float headOn) {
  float fd = dot(rel.xz, fwd.xz);
  float sd = dot(rel.xz, vec2(-fwd.z, fwd.x));
  float sh = exp(-(fd * fd) / 2.6 - (sd * sd) / 1.15);
  float sh2 = exp(-((fd - 0.5) * (fd - 0.5)) / 9.0 - (sd * sd) / 1.7);
  col *= 1.0 - shadowOn * (0.82 * sh + 0.26 * sh2 * (1.0 - uNight * 0.6));
  float reach = 40.0;
  float fk = clamp(fd / reach, 0.0, 1.0);
  float beamOn = smoothstep(reach, 4.0, fd) * smoothstep(0.4, 4.0, fd);
  float spread = mix(2.5, 12.5, fk);
  float off = mix(0.35, 2.7, fk);
  float cone = exp(-pow((sd + off) / spread, 2.0) * 1.6) + exp(-pow((sd - off) / spread, 2.0) * 1.6);
  cone = pow(cone, 0.85);
  float head = beamOn * cone * headOn * 1.40;
  col += (albedo * 1.3 + vec3(0.009)) * vec3(1.0, 0.88, 0.68) * head * 2.6;
  col += albedo * vec3(1.0, 0.85, 0.65) * headOn * 0.45
       * smoothstep(8.0, 0.0, abs(fd - 1.6)) * smoothstep(4.2, 0.0, abs(sd));
  return col;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 toCam = uCamPos - vWorld;
  float camDist = length(toCam);
  vec3 V = toCam / max(camDist, 1e-4);
  // vTRaw is the world lateral offset and vM / vM2 are the two branch
  // centres of the widened split ribbon; plain strips pass aT as a local
  // coordinate with vM = vM2 = 0. Map each pixel to its nearest branch.
  float tA = vTRaw - vM;
  float tB = vTRaw - vM2;
  float vT = abs(tA) < abs(tB) ? tA : tB;
  float at = abs(vT);
  float gravelM = smoothstep(7.10, 7.32, at);
  float paved = 1.0 - gravelM;
  float distFade = exp(-camDist * 0.0016);

  // --- asphalt: broad patches, medium blotches, aggregate grain ----
  float tone = 0.62 * vnoise(vec2(vT * 0.10, vS * 0.028))
             + 0.38 * vnoise(vec2(vT * 0.31, vS * 0.083) + 5.0);
  float blotch = vnoise(vec2(vT * 0.85, vS * 0.33) + 4.0);
  float agg = vnoise(vec2(vT * 7.5, vS * 7.5)) * 0.62
            + vnoise(vec2(vT * 23.0, vS * 23.0)) * 0.38;
  vec3 asphalt = vec3(0.045, 0.048, 0.054) * (0.70 + 0.58 * tone) * (0.84 + 0.30 * blotch);
  asphalt *= 1.0 + (agg - 0.5) * 0.55 * (0.40 + 0.60 * distFade);

  // polished wheel tracks
  float track = clamp(band(at, 1.72, 0.95) + band(at, 5.35, 0.95), 0.0, 1.0);
  asphalt *= 1.0 - 0.16 * track;

  // dark tar repair seam running along the centre-ish line
  float seam = band(vT, 3.55, 0.035) * smoothstep(0.55, 0.75, vnoise(vec2(vT * 2.0, vS * 0.05)));
  asphalt *= 1.0 - 0.35 * seam;

  // gravel shoulder (only shaded where the shoulder strip is visible)
  vec3 gravel = asphalt;
  if (gravelM > 0.01) {
    float sg = vnoise(vec2(vT * 4.7, vS * 4.7)) * 0.6 + vnoise(vec2(vT * 13.0, vS * 13.0)) * 0.4;
    gravel = mix(vec3(0.085, 0.078, 0.070), vec3(0.150, 0.136, 0.118), sg);
    gravel = mix(gravel, asphalt, 0.25);
  }

  vec3 albedo = mix(asphalt, gravel, gravelM);

  // --- weather masks: standing water, rain sheen, plough-cleared snow --
  float wetWx = clamp(uWet, 0.0, 1.0);
  float snowWx = clamp(uSnowCover, 0.0, 1.0);
  float rainWx = clamp(uRainAmt, 0.0, 1.0);
  float pnoise = 0.60 * vnoise(vec2(vT * 0.52 + 3.0, vS * 0.15))
               + 0.40 * vnoise(vec2(vT * 1.35, vS * 0.47) + 11.0);
  // water gathers in wheel ruts and shallow hollows
  float puddle = smoothstep(0.50, 0.68, pnoise + track * 0.07)
               * wetWx * paved * (1.0 - snowWx * 0.9);
  puddle = clamp(puddle, 0.0, 1.0);
  float slushN = vnoise(vec2(vT * 0.8 + 5.0, vS * 0.22));
  float shoulderSnow = smoothstep(5.05, 6.80, at);
  float trackSnow = smoothstep(0.55, 0.78, slushN) * smoothstep(2.5, 5.7, at) * (1.0 - 0.84 * track);
  float roadSnow = snowWx * clamp(shoulderSnow * 0.94 + trackSnow * 0.74 + gravelM * 0.82, 0.0, 1.0);
  roadSnow = clamp(roadSnow, 0.0, 1.0);
  vec3 snowRoadCol = vec3(0.62, 0.67, 0.75) * (0.86 + 0.22 * agg);

  // --- markings: worn paint, realistic widths ------------------------
  float wear = 0.50 + 0.50 * smoothstep(0.25, 0.68,
      vnoise(vec2(vT * 2.1, vS * 0.8)) * 0.6 + blotch * 0.4);
  float edgeLine = band(at, 6.35, 0.11);
  float dashS = fract(vS / 14.0);
  float dash = smoothstep(0.0, 0.015, dashS) * (1.0 - smoothstep(0.36, 0.375, dashS));
  float centreDash = band(vT, 0.0, 0.085) * dash;
  float white = clamp((edgeLine + centreDash) * paved, 0.0, 1.0) * wear;
  white *= (1.0 - roadSnow * 0.90) * (1.0 - puddle * 0.30);
  vec3 paint = mix(vec3(0.52, 0.53, 0.52), vec3(0.66, 0.64, 0.58), 0.35);
  albedo = mix(albedo, paint, white * 0.90);

  // oil stain down the lane centres
  float oil = 0.0;
  if (at > 2.9 && at < 4.1) {
    oil = band(at, 3.48, 0.55) * smoothstep(0.62, 0.86, vnoise(vec2(vT * 0.7, vS * 0.21) + 5.0));
    albedo *= 1.0 - 0.30 * oil;
  }

  // wet asphalt is darker and richer; snow lies on shoulders and slush patches
  albedo *= mix(1.0, 0.56, wetWx * (0.72 + 0.28 * blotch) * (1.0 - puddle * 0.25));
  albedo = mix(albedo, snowRoadCol, roadSnow);
  albedo *= mix(1.0, 0.66, puddle);

  // --- rain ripples in puddles ----------------------------------------
  vec3 Nw = N;
  float ring = 0.0;
  if (puddle > 0.01) {
    vec2 rp = vec2(vT * 3.4, vS * 2.1);
    vec2 rn = vec2(vnoise(rp + vec2(uTime * 1.9, uTime * 0.7)),
                   vnoise(rp * 1.3 + vec2(-uTime * 1.4, uTime * 2.2) + 5.0)) - 0.5;
    Nw = normalize(Nw + vec3(rn.x, 0.0, rn.y) * (0.09 + 0.20 * rainWx) * puddle);
    // one expanding raindrop ring per small cell
    vec2 rc = vec2(vT, vS) * 2.3;
    vec2 rci = floor(rc);
    vec2 rcf = fract(rc) - 0.5;
    float rrnd = hash21(rci + 1.7);
    float rph = fract(uTime * (0.85 + 0.55 * rrnd) + rrnd * 9.0);
    vec2 rcen = (vec2(hash21(rci + 4.1), hash21(rci + 8.3)) - 0.5) * 0.42;
    float rr = length(rcf - rcen);
    ring = smoothstep(0.058, 0.0, abs(rr - rph * 0.35)) * (1.0 - rph) * smoothstep(0.12, 0.5, rainWx) * puddle;
  }

  // --- lighting ------------------------------------------------------
  float specAmt = mix(0.10, 0.50, white) + 0.06 + wetWx * 0.34 + puddle * 1.5 + roadSnow * 0.07;
  float glossK = mix(42.0, 170.0, clamp(puddle + wetWx * 0.22, 0.0, 1.0));
  vec3 col = shadeWorld(albedo, Nw, V, 0.0, specAmt, glossK, vWorld);

  // grazing-angle sky sheen + mirror-like puddles
  float graze = pow(1.0 - max(dot(Nw, V), 0.0), 5.0);
  vec3 Rr = reflect(-V, Nw);
  float wetish = smoothstep(0.50, 0.78, tone) * 0.35;
  col += skyReflect(Rr) * graze * (0.20 + wetish + wetWx * 0.48) * (1.0 - gravelM * 0.5)
       * (1.0 - roadSnow * 0.7) * (1.0 - puddle * 0.45);
  col = mix(col, skyReflect(Rr) * (0.80 + 0.20 * graze) + uSunColor * 0.035, puddle * 0.50);
  col += skyReflect(Rr) * ring * 0.55;

  // --- inside tunnels: swap sunlight for warm lamp pools --------------
  float tunA = tunnelMask(vS, uTunnelA);
  float tunB = tunnelMask(vS, uTunnelB);
  float tunK = max(tunA, tunB);
  if (tunK > 0.001) {
    float tunStart = tunA > tunB ? uTunnelA.x : uTunnelB.x;
    float pool = pow(0.5 + 0.5 * cos((vS - tunStart) * 0.785398), 1.5);
    vec3 tcol = albedo * (vec3(1.0, 0.86, 0.68) * (0.92 + 0.55 * pool) + uAmbSky * 0.30);
    tcol += skyReflect(Rr) * graze * 0.045;
    col = mix(col, tcol, tunK);
  }

  // --- car contact shadows + twin headlight beams (on in poor visibility)
  float beamK = clamp(uLights, 0.0, 1.0);
  col = carEffect(col, albedo, vWorld - uCarPos, uCarFwd, 1.0, beamK);
  if (uCar2On > 0.5) {
    col = carEffect(col, albedo, vWorld - uCar2Pos, uCar2Fwd, 1.0, beamK);
  }

  col = applyFog(col, vWorld);
  oColor = vec4(col, 1.0);
}`;

  DD.Shaders = {
    terrainVS: terrainVS, terrainFS: terrainFS,
    propVS: propVS, propFS: propFS,
    carVS: carVS, carFS: carFS,
    waterVS: waterVS, waterFS: waterFS,
    roadVS: roadVS, roadFS: roadFS
  };
})(window.DD = window.DD || {});
