/* ------------------------------------------------------------------
   main.js -- endless auto-drive simulation, camera, day/night, HUD
   ------------------------------------------------------------------ */
(function () {
  'use strict';
  const M = window.DD.M, Road = window.DD.Road, Biome = window.DD.Biome, TS = window.DD.TerrainSys;
  const TAU = Math.PI * 2;
  const $ = function (id) { return document.getElementById(id); };
  const canvas = $('canvas');
  const clamp = M.clamp, smoothstep = M.smoothstep;

  let renderer;
  try {
    renderer = new window.DD.Renderer(canvas);
  } catch (err) {
    console.error(err);
    $('loader').innerHTML = '<div style="color:#f0b0a0;max-width:70%;text-align:center;line-height:1.9">' +
      'WebGL2 を初期化できませんでした<br>' + String(err.message || err) + '</div>';
    return;
  }

  // ---------------- procedural sound ----------------------------------
  const audio = window.DD.AudioEngine ? new window.DD.AudioEngine() : null;
  const sndEl = $('snd'), sndTx = $('snd-text');
  let sndHideTimer = 0, sndState = '';
  function updateSoundUI(state) {
    if (!sndEl || state === sndState) return;
    sndState = state;
    clearTimeout(sndHideTimer);
    sndEl.classList.remove('locked', 'on', 'muted', 'off', 'gone');
    if (state === 'locked') {
      sndEl.classList.add('locked');
      sndTx.textContent = 'CLICK OR PRESS ANY KEY — SOUND ON';
    } else if (state === 'muted') {
      sndEl.classList.add('muted');
      sndTx.textContent = 'SOUND OFF — PRESS M';
    } else if (state === 'on') {
      sndEl.classList.add('on');
      sndTx.textContent = 'SOUND ON';
      sndHideTimer = setTimeout(function () { sndEl.classList.add('gone'); }, 2600);
    } else {
      sndEl.classList.add('off', 'gone');
      sndTx.textContent = 'AUDIO UNAVAILABLE';
    }
  }
  if (audio) audio.onState = updateSoundUI;
  updateSoundUI(audio ? audio.uiState() : 'off');

  // ---------------- canvas sizing ------------------------------------
  let forcedDpr = 0;
  function resize() {
    const cap = forcedDpr || Math.min(window.devicePixelRatio || 1, 1.75);
    const w = Math.max(1, Math.round(canvas.clientWidth * cap));
    const h = Math.max(1, Math.round(canvas.clientHeight * cap));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
    }
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', resize);
  resize();

  // ---------------- simulation state ---------------------------------
  const DAY_CYCLE = 150;          // seconds for a full day
  const SIM = {
    s: 4700,                       // start in a forest stretch
    s0: 4700,
    speed: 27, targetSpeed: 33, accel: 0,
    laneT: -3.5, steer: 0,
    spin: 0, yaw: 0,
    dayT: 0.385,                   // 0 = midnight, 0.25 = sunrise, 0.5 = noon
    time: 0, paused: false, camMode: 0, bloom: true,
    boost: 0, journey: 0
  };
  const CHUNK = TS.CHUNK_LEN;
  const CHUNKS_AHEAD = 11;

  function laneOffset(s) {
    return -3.5 + 0.55 * Math.sin(s * 0.011) + 0.28 * Math.sin(s * 0.029 + 1.3);
  }
  function roadSurface(s, t) {
    const at = Math.abs(t);
    if (at <= 7.2) return Road.y(s) + 0.075 - 0.045 * (at / 7.2) * (at / 7.2);
    return Road.y(s) + 0.030 - 0.165 * (at - 7.2);
  }

  // ---------------- oncoming traffic --------------------------------
  const traffic = [];
  const TRAFFIC_PAINTS = [
    [0.70, 0.71, 0.74], [0.86, 0.86, 0.84], [0.10, 0.22, 0.46],
    [0.78, 0.60, 0.12], [0.28, 0.30, 0.33], [0.46, 0.08, 0.08]
  ];
  let trafficRnd = M.rng(0x51a7c0de);
  let nextTrafficS = SIM.s + 90;

  function spawnTraffic(sAt, speed) {
    const tc = {
      s: sAt, t: 3.5,
      speed: speed || (24 + trafficRnd() * 8),
      paint: TRAFFIC_PAINTS[(trafficRnd() * TRAFFIC_PAINTS.length) | 0],
      travel: 0
    };
    tc.t = -laneOffset(tc.s);
    traffic.push(tc);
    return tc;
  }

  // ---------------- chunks -------------------------------------------
  const chunks = new Map();
  function ensureChunks(buildAll) {
    const minK = Math.floor((SIM.s - 90) / CHUNK);
    const maxK = Math.floor((SIM.s + CHUNK * CHUNKS_AHEAD) / CHUNK);
    chunks.forEach(function (c, k) {
      if (k < minK || k > maxK) {
        renderer.freeChunk(c.gl);
        chunks.delete(k);
      }
    });
    // at most one chunk per frame so generation never causes a hitch
    let budget = buildAll ? 999 : 1;
    for (let k = minK; k <= maxK && budget > 0; k++) {
      if (!chunks.has(k)) {
        const ch = TS.makeChunk(k);
        const glc = renderer.createChunk(ch);
        chunks.set(k, { gl: glc, key: k });
        budget--;
      }
    }
  }

  // ---------------- camera -------------------------------------------
  // rigid cameras are mounted on the car; pos / look are car-local metres
  // (forward = -z, right = +x, up = +y) and follow yaw / pitch / roll exactly
  const CAMS = [
    { name: 'chase far', dist: 10.6, h: 3.55, look: 14, lookH: 1.95, lag: 4.2, lagLook: 7.5, fov: 58, hood: false },
    { name: 'chase near', dist: 6.8, h: 1.85, look: 13, lookH: 1.35, lag: 6.0, lagLook: 9.0, fov: 60, hood: false },
    { name: 'hood', dist: -1.5, h: 1.5, look: 26, lookH: 1.62, lag: 30, lagLook: 30, fov: 66, hood: true },
    { name: 'driver seat', rigid: true, pos: [0.36, 1.10, -0.18], look: [0.28, 0.99, -22], fov: 64, shakeK: 0.45 },
    { name: 'wheel', rigid: true, pos: [-1.42, 0.50, 2.05], look: [-0.35, 0.75, -4.0], fov: 58, shakeK: 0.9 },
    { name: 'roof', rigid: true, pos: [0, 1.52, 0.15], look: [0, 1.12, -20], fov: 62, shakeK: 0.55 },
    { name: 'nose reverse', rigid: true, pos: [0.60, 1.32, -5.6], look: [-0.05, 0.82, 0.4], fov: 48, shakeK: 0.35 },
    { name: 'passenger', rigid: true, pos: [0.36, 1.13, -0.26], look: [-2.20, 1.13, -0.90], fov: 74, shakeK: 0.5 }
  ];
  const cam = {
    pos: M.v3(0, 0, 0), look: M.v3(0, 0, 0), yaw: 0, fov: 60, init: false
  };
  function localPt(mat, x, y, z) {
    return M.v3(mat[0] * x + mat[4] * y + mat[8] * z + mat[12],
                mat[1] * x + mat[5] * y + mat[9] * z + mat[13],
                mat[2] * x + mat[6] * y + mat[10] * z + mat[14]);
  }

  function angLerp(a, b, t) {
    let d = (b - a) % TAU;
    if (d > Math.PI) d -= TAU;
    if (d < -Math.PI) d += TAU;
    return a + d * t;
  }

  // scratch matrices
  const matView = M.mat4(), matProj = M.mat4(), matVP = M.mat4();
  const carMat = M.mat4();
  const wheelMats = [M.mat4(), M.mat4(), M.mat4(), M.mat4()];
  const ROAD_STEP_HALF = 0.5;

  let roadData = null;
  let lastEnv = null;
  let hudTimer = 0, fpsFrames = 0, fpsTime = 0, fps = 0;
  let frameCount = 0;

  // ---------------- simulation step ----------------------------------
  function step(dt) {
    SIM.time += dt;
    SIM.dayT = (SIM.dayT + dt / DAY_CYCLE) % 1;

    // speed profile: cruising with occasional boost stretches
    const boostWave = smoothstep(0.55, 0.92, Math.sin(SIM.s * 0.00105 - 0.6));
    SIM.boost = boostWave;
    const cruise = 31.5 + 5.0 * Math.sin(SIM.s * 0.0017 + 0.5) + 11.0 * boostWave;
    SIM.targetSpeed = cruise;
    const rate = SIM.speed < SIM.targetSpeed ? 4.2 : 6.5;
    SIM.accel = clamp((SIM.targetSpeed - SIM.speed) * 1.4, -rate, rate);
    SIM.speed = Math.max(6, SIM.speed + SIM.accel * dt);
    SIM.s += SIM.speed * dt;
    SIM.spin = -SIM.s / 0.44;

    // lateral lane position (smooth, analytic)
    SIM.laneT = laneOffset(SIM.s);
    const dl = (laneOffset(SIM.s + ROAD_STEP_HALF) - laneOffset(SIM.s - ROAD_STEP_HALF)) / (ROAD_STEP_HALF * 2);

    const fr = Road.frame(SIM.s, {});
    // actual heading including lane drift
    const fx = fr.f.x + fr.r.x * dl, fz = fr.f.z + fr.r.z * dl;
    const yaw = Math.atan2(-fx, -fz);
    SIM.yaw = yaw;

    // steering angle from path curvature (for the front wheels)
    const s2 = SIM.s + 3.0;
    const fr2 = Road.frame(s2, {});
    const dl2 = (laneOffset(s2 + ROAD_STEP_HALF) - laneOffset(s2 - ROAD_STEP_HALF)) / (ROAD_STEP_HALF * 2);
    const yaw2 = Math.atan2(-(fr2.f.x + fr2.r.x * dl2), -(fr2.f.z + fr2.r.z * dl2));
    let dyaw = (yaw2 - yaw) % TAU;
    if (dyaw > Math.PI) dyaw -= TAU; if (dyaw < -Math.PI) dyaw += TAU;
    const curv = dyaw / 3.0;
    SIM.steer = clamp(Math.atan(2.70 * curv) + Math.atan(dl) * 0.5, -0.5, 0.5);

    // oncoming traffic: advance, despawn behind, spawn occasionally ahead
    for (let i = traffic.length - 1; i >= 0; i--) {
      const tc = traffic[i];
      tc.s -= tc.speed * dt;
      tc.t = -laneOffset(tc.s);
      tc.travel += tc.speed * dt;
      if (tc.s < SIM.s - 70) traffic.splice(i, 1);
    }
    if (SIM.s > nextTrafficS && traffic.length < 2) {
      spawnTraffic(SIM.s + 390 + trafficRnd() * 70);
      nextTrafficS = SIM.s + 250 + trafficRnd() * 430;
    }
  }

  // build a drivable car state (body + wheels) for an oncoming vehicle
  function buildTrafficState(tc) {
    const fr = Road.frame(tc.s, {});
    const lane = tc.t;
    const dl = (laneOffset(tc.s + ROAD_STEP_HALF) - laneOffset(tc.s - ROAD_STEP_HALF)) / (ROAD_STEP_HALF * 2);
    // travels toward decreasing s: forward vector = -(f + r * dl)
    let fx = -(fr.f.x + fr.r.x * dl), fz = -(fr.f.z + fr.r.z * dl);
    const fl = Math.sqrt(fx * fx + fz * fz) || 1;
    fx /= fl; fz /= fl;
    const yaw = Math.atan2(-fx, -fz);
    const pos = M.v3(fr.p.x + fr.r.x * lane, roadSurface(tc.s, lane), fr.p.z + fr.r.z * lane);
    const pitch = clamp(Math.atan(-Road.dy(tc.s)), -0.2, 0.2);
    const mat = M.mat4();
    M.fromRotationTranslationScale(mat, yaw, pitch, 0, pos, 1, 1, 1);
    const wheels = [];
    const offs = [[-0.95, 0.42, -1.35, 1], [0.95, 0.42, -1.35, 1],
                  [-0.95, 0.42, 1.35, 0], [0.95, 0.42, 1.35, 0]];
    const spin = -tc.travel / 0.44;
    for (let i = 0; i < 4; i++) {
      const o = offs[i];
      const wx = mat[0] * o[0] + mat[4] * o[1] + mat[8] * o[2] + mat[12];
      const wy = mat[1] * o[0] + mat[5] * o[1] + mat[9] * o[2] + mat[13];
      const wz = mat[2] * o[0] + mat[6] * o[1] + mat[10] * o[2] + mat[14];
      const wm = M.mat4();
      M.fromRotationTranslationScale(wm, yaw, spin, 0, M.v3(wx, wy, wz), 1, 1, 1);
      wheels.push(wm);
    }
    return { bodyMat: mat, wheels: wheels, paint: tc.paint, brake: 0,
             tunnel: DD.Structs.tunnelAt(tc.s),
             pos: pos, fwd: M.v3(fx, 0, fz) };
  }

  // ---------------- environment / lighting ---------------------------
  function mixc(a, b, t) { return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]; }
  function scalec(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }

  function computeEnv(carX, carZ) {
    const sunAngle = (SIM.dayT - 0.25) * TAU;
    const sy = Math.sin(sunAngle) * 0.92;
    const hy = Math.sqrt(Math.max(0, 1 - sy * sy));
    const az = -2.2 + sunAngle * 0.42;
    const sunDir = M.v3(Math.cos(az) * hy, sy, Math.sin(az) * hy);
    const moonDir = M.v3(-sunDir.x, -sunDir.y, -sunDir.z);

    const dayK = smoothstep(-0.08, 0.24, sy);
    const night = 1 - smoothstep(-0.08, 0.10, sy);
    const warm = 1 - smoothstep(0.02, 0.34, Math.abs(sy));
    const sunUp = sy > -0.02;
    const lightDir = (sy > -0.02) ? sunDir : moonDir;

    let sunColor;
    if (sunUp) {
      const k = smoothstep(0.04, 0.42, sy);
      sunColor = scalec(mixc([2.05, 0.76, 0.32], [1.42, 1.24, 1.00], k),
                        smoothstep(-0.02, 0.10, sy));
    } else {
      sunColor = scalec([0.085, 0.115, 0.20], smoothstep(0.0, 0.25, -sy));
    }

    const ambSky = mixc([0.026, 0.038, 0.085],
                        mixc([0.145, 0.225, 0.42], [0.15, 0.12, 0.24], warm * 0.75), dayK);
    const ambGround = mixc([0.010, 0.013, 0.024], [0.070, 0.066, 0.052], dayK);

    const haze = Biome.haze(carX, carZ);
    const fogNight = [0.012, 0.020, 0.048];
    const warmFog = [1.18, 0.56, 0.32];
    let fogDay = [haze[0] * 0.94, haze[1] * 0.95, haze[2] * 0.97];
    const hb = haze[0] * 0.95;
    fogDay = mixc(fogDay, [warmFog[0] * hb, warmFog[1] * hb, warmFog[2] * hb], warm * 0.72);
    const fog = mixc(fogNight, fogDay, smoothstep(-0.14, 0.02, sy));

    const zenNight = [0.005, 0.010, 0.032];
    const zenDay = [0.045, 0.175, 0.60];
    const zenWarm = [0.14, 0.11, 0.38];
    const zenith = mixc(zenNight, mixc(zenDay, zenWarm, warm * 0.65), smoothstep(-0.12, 0.15, sy));

    return {
      sunDir: sunDir, moonDir: moonDir, lightDir: lightDir, sunColor: sunColor,
      ambSky: ambSky, ambGround: ambGround, fog: fog, zenith: zenith,
      night: night, sunGlow: smoothstep(-0.10, 0.01, sy),
      cloud: 0.40 + 0.14 * Math.sin(SIM.s * 0.0008 + 0.7) + 0.05 * Math.sin(SIM.time * 0.03),
      fogDensity: 0.0022, warm: warm, dayK: dayK
    };
  }

  // ---------------- passenger: Hatsune ---------------------------------
  // Rendered with the existing car shader (no new shader / renderer code):
  // each part is its own small static mesh under the car's body matrix.
  const HAT = window.DD.MeshLib.HATSUNE;
  const hatsuneGL = {};
  (function () {
    const built = window.DD.MeshLib.makeHatsune();
    for (const k in built) hatsuneGL[k] = renderer.makeStaticMesh(built[k]);
  })();
  const HAT_PARTS = ['seat', 'body', 'head', 'eyes', 'tailL', 'tailR'];

  const PASS = {
    enabled: true, ready: false, resync: true,
    bob: 0, glanceAmt: 0, glancing: false, glanceT: 0, glanceDur: 0, glanceCool: 17,
    restYaw: 1.00, glanceYaw: 0.20,
    headYaw: 0, headNod: 0, headTilt: 0, eyeScale: 1,
    blink: false, blinkT: 0, blinkTimer: 2.4,
    tailL: { x: 0, z: 0 }, tailR: { x: 0, z: 0 },
    prevBiome: '', prevMile: 0, phase: '', phaseCand: '', phaseHold: 0,
    boostArmed: true, tunnelIn: false, tunnelMode: 'enter',
    sayEnabled: true, lastSay: -999, bubbleT: 0, bubbleDur: 0, bubbleOn: false,
    bubbleCat: '', bubbleText: ''
  };
  const passRnd = M.rng(0xba7c0de1);
  function prand() { return passRnd(); }
  const bubbleEl = $('hatsune'), bubbleTx = $('hatsune-text');

  // matrix helpers (M.multiply does not allow aliasing, always use scratch outputs)
  function matTrans(out, x, y, z) { M.identity(out); out[12] = x; out[13] = y; out[14] = z; return out; }
  const ZERO3 = M.v3(0, 0, 0);
  function matRot(out, yaw, pitch, roll) { return M.fromRotationTranslationScale(out, yaw, pitch, roll, ZERO3, 1, 1, 1); }
  function matScaleY(out, sy) { M.identity(out); out[5] = sy; return out; }
  function matUniform(out, s) { M.identity(out); out[0] = s; out[5] = s; out[10] = s; return out; }
  function matCopy(out, a) { for (let i = 0; i < 16; i++) out[i] = a[i]; return out; }

  const hatMats = { seat: M.mat4(), body: M.mat4(), head: M.mat4(), eyes: M.mat4(), tailL: M.mat4(), tailR: M.mat4() };
  const hatA = M.mat4(), hatB = M.mat4(), hatC = M.mat4(), hatD = M.mat4(), hatE = M.mat4();

  // Hatsune's short lines (3-4 variants per scene, picked at random)
  const HAT_LINES = {
    biome: {
      'FOREST': [
        'ご主人様、森の匂いがしてきましたね',
        '木漏れ日がきれいですよ、ご主人様',
        'この森、どこまでも続きそうですね',
        '緑がたくさんで、深呼吸したくなりますね'
      ],
      'MEADOW': [
        '草原に出ましたね、ご主人様',
        '風が気持ちよさそうですね',
        'のどかな景色です。いいドライブ日和ですね',
        '遠くまで草が広がっていますね'
      ],
      'SNOWFIELDS': [
        '雪原ですよ、ご主人様。一面の銀世界ですね',
        '雪のきらめき、きれいですね',
        'タイヤが滑らないか、少し心配ですね',
        '冷えそうです……暖房、強めましょうか'
      ],
      'DESERT': [
        '砂漠に来ましたね。陽射しが強いです',
        '砂の海ですね、ご主人様',
        '蜃気楼が見えそうですね',
        'オアシスはあるんでしょうか'
      ],
      'COAST': [
        'ご主人様、海ですよ！ 潮の香りがしますね',
        '波の音が聞こえますね。このまま夕日まで走りましょう',
        'あの岬を回ったら、また景色が変わりそうですね',
        'ヤシの木と砂浜、夏みたいですね。海沿いのドライブ、最高です'
      ],
      'VOLCANIC WASTE': [
        '火山地帯みたいです……少し緊張しますね',
        '大地が赤く見えますね、ご主人様',
        'ここは足元に気をつけて……車ですけど',
        '溶岩の匂いがする気がします'
      ]
    },
    phase: {
      dawn: [
        '朝焼けですよ、ご主人様',
        '夜明けの空、きれいですね',
        '新しい一日の始まりですね',
        'おはようございます、ご主人様'
      ],
      dusk: [
        'ご主人様、夕焼けがきれいですよ',
        '空がオレンジ色に染まっていますね',
        '夕暮れのドライブ、いいですね',
        'もうすぐ夜ですね、ご主人様'
      ],
      night: [
        '夜になりましたね。星空がきれいです',
        'ヘッドライトの灯りが心強いですね',
        '夜のドライブも素敵ですね、ご主人様',
        '月がきれいですよ'
      ],
      twilight: [
        '薄暗くなってきましたね',
        '夕闇が近づいていますね',
        '空の色が変わりはじめましたね',
        'そろそろ夜ですね、ご主人様'
      ],
      day: [
        'お昼になりましたね。お腹すいてきませんか？',
        'いいお天気ですね、ご主人様',
        '日差しがぽかぽかです',
        '青空が広がっていますね'
      ]
    },
    boost: [
      'ふふ、ブーストですね。つかまっていてくださいね',
      '加速しますよ、ご主人様！',
      'きゃっ……！ スピードが出ますね',
      'つかまってくださいね、ご主人様'
    ],
    tunnelIn: [
      'トンネルですね。灯りがきれいです',
      'トンネルに入りますよ、ご主人様',
      '音が響きますね',
      '暗いので、前をよく見てくださいね'
    ],
    tunnelOut: [
      'トンネルを抜けましたね',
      '外の空気が気持ちいいですね',
      'トンネルを抜けたら、海が見えるかもしれませんね',
      'やっと明るくなりましたね、ご主人様'
    ],
    milestone: [
      '{km}km 走破ですね、ご主人様。いい調子ですよ',
      '距離計が {km}km を指しました。お疲れさまです',
      '{km}km 達成です！ この調子で参りましょうね',
      'あっ、{km}km いきましたよ、ご主人様'
    ]
  };

  function hideBubble() {
    PASS.bubbleOn = false;
    if (bubbleEl) bubbleEl.classList.remove('on');
  }
  function trySay(cat, key, km) {
    if (!PASS.enabled || !PASS.sayEnabled) return false;
    if (SIM.time - PASS.lastSay < 20) return false;
    const bank = HAT_LINES[cat];
    const list = (bank && key !== undefined && bank[key]) ? bank[key] : bank;
    if (!list || !list.length) return false;
    let text = list[(prand() * list.length) | 0];
    if (km !== undefined) text = text.replace('{km}', String(km));
    PASS.lastSay = SIM.time;
    PASS.bubbleCat = cat + (key !== undefined ? ':' + key : '');
    PASS.bubbleText = text;
    PASS.bubbleT = 0;
    PASS.bubbleDur = 3.6 + Math.min(2.2, text.length * 0.055);
    PASS.bubbleOn = true;
    if (bubbleTx) bubbleTx.textContent = text;
    if (bubbleEl) bubbleEl.classList.add('on');
    return true;
  }
  function phaseLabel(env) {
    if (env.warm > 0.45) return SIM.dayT < 0.5 ? 'dawn' : 'dusk';
    if (env.night > 0.6) return 'night';
    if (env.night > 0.2) return 'twilight';
    return 'day';
  }

  function updatePassenger(dt, carPos, env, tunnelK) {
    const animDt = SIM.paused ? 0 : dt;
    const t = SIM.time;
    // speech bubble timer
    if (animDt > 0 && PASS.bubbleOn) {
      PASS.bubbleT += animDt;
      if (PASS.bubbleT >= PASS.bubbleDur) hideBubble();
    }
    // body bob: small vertical motion from speed and road ripple
    const spK = clamp(SIM.speed / 36, 0, 1.2);
    PASS.bob = (Math.sin(t * 7.3) * 0.0040 + Math.sin(t * 12.9 + 0.8) * 0.0022 +
                Math.sin(SIM.s * 0.37) * 0.0024) * (0.45 + 0.55 * spK);
    // glance: every 15-35 s turn the head toward the driver (+x) for 2-3 s
    if (PASS.glancing) {
      PASS.glanceT += animDt;
      const g = PASS.glanceT, D = PASS.glanceDur;
      const raw = smoothstep(0, 0.9, g) * (1 - smoothstep(D - 0.95, D, g));
      PASS.glanceAmt += (raw - PASS.glanceAmt) * (1 - Math.exp(-animDt * 3.5));
      if (g >= D) { PASS.glancing = false; PASS.glanceCool = 15 + prand() * 20; PASS.glanceAmt = 0; }
    } else {
      PASS.glanceCool -= animDt;
      if (PASS.glanceCool <= 0) { PASS.glancing = true; PASS.glanceT = 0; PASS.glanceDur = 2.0 + prand() * 1.0; }
      PASS.glanceAmt += (0 - PASS.glanceAmt) * (1 - Math.exp(-animDt * 3.0));
    }
    // resting pose: the head is already angled toward the driver right beside her,
    // and the periodic glance turns it the rest of the way toward the driver seat
    PASS.headYaw = -(PASS.restYaw + PASS.glanceAmt * PASS.glanceYaw) +
                   Math.sin(t * 0.83) * 0.016 + Math.sin(t * 2.1 + 0.4) * 0.006;
    PASS.headNod = Math.sin(t * 1.17 + 0.6) * 0.014 - PASS.glanceAmt * 0.035;
    PASS.headTilt = -PASS.glanceAmt * 0.06 + Math.sin(t * 0.61 + 1.9) * 0.012;
    // blink: every few seconds squash the eyes briefly
    if (!PASS.blink) {
      PASS.blinkTimer -= animDt;
      if (PASS.blinkTimer <= 0) { PASS.blink = true; PASS.blinkT = 0; PASS.blinkTimer = 2.6 + prand() * 2.8; }
    }
    if (PASS.blink) {
      PASS.blinkT += animDt;
      const b = PASS.blinkT, CLOSED = 0.13;
      if (b < 0.05) PASS.eyeScale = 1 - (1 - CLOSED) * (b / 0.05);
      else if (b < 0.09) PASS.eyeScale = CLOSED;
      else if (b < 0.16) PASS.eyeScale = CLOSED + (1 - CLOSED) * ((b - 0.09) / 0.07);
      else { PASS.eyeScale = 1; PASS.blink = false; }
    }
    // twin tails: lagged first-order response to steering and acceleration
    const latT = clamp(SIM.steer * 1.45 + Math.sin(t * 1.9) * 0.035, -0.55, 0.55);
    const fwdT = clamp(-SIM.accel * 0.075 + Math.sin(t * 5.1 + 0.3) * 0.022, -0.4, 0.4);
    PASS.tailL.x += (fwdT - PASS.tailL.x) * (1 - Math.exp(-animDt * 2.8));
    PASS.tailL.z += (latT - PASS.tailL.z) * (1 - Math.exp(-animDt * 2.6));
    PASS.tailR.x += (fwdT - PASS.tailR.x) * (1 - Math.exp(-animDt * 3.2));
    PASS.tailR.z += (latT - PASS.tailR.z) * (1 - Math.exp(-animDt * 3.0));

    if (animDt <= 0) return;
    // ---- speech triggers: only existing state changes, >= 20 s apart ----
    const biome = Biome.name(carPos.x, carPos.z);
    const mile = Math.floor(SIM.s / 5000);
    const phase = phaseLabel(env);
    if (!PASS.ready || PASS.resync) {
      PASS.ready = true; PASS.resync = false;
      PASS.prevBiome = biome; PASS.prevMile = mile;
      PASS.phase = phase; PASS.phaseCand = phase; PASS.phaseHold = 0;
      PASS.tunnelIn = tunnelK > 0.5;
      PASS.boostArmed = SIM.boost < 0.3;
      return;
    }
    if (biome !== PASS.prevBiome) { PASS.prevBiome = biome; trySay('biome', biome); }
    if (phase !== PASS.phase) {
      if (phase !== PASS.phaseCand) { PASS.phaseCand = phase; PASS.phaseHold = 0; }
      PASS.phaseHold += animDt;
      if (PASS.phaseHold > 0.8) { PASS.phase = phase; trySay('phase', phase); }
    } else { PASS.phaseCand = phase; PASS.phaseHold = 0; }
    if (PASS.boostArmed && SIM.boost > 0.55) { PASS.boostArmed = false; trySay('boost'); }
    else if (!PASS.boostArmed && SIM.boost < 0.28) PASS.boostArmed = true;
    if (!PASS.tunnelIn && tunnelK > 0.5) {
      PASS.tunnelIn = true;
      PASS.tunnelMode = prand() < 0.5 ? 'enter' : 'exit';
      if (PASS.tunnelMode === 'enter') trySay('tunnelIn');
    } else if (PASS.tunnelIn && tunnelK < 0.15) {
      PASS.tunnelIn = false;
      if (PASS.tunnelMode === 'exit') trySay('tunnelOut');
    }
    if (mile !== PASS.prevMile) {
      PASS.prevMile = mile;
      if (mile > 0) trySay('milestone', undefined, mile * 5);
    }
  }

  function computeHatsuneMats() {
    // cabin mat + seat: car-local geometry, rigid on the car floor
    matCopy(hatMats.seat, carMat);
    // character root: model space (hip at HAT.x, hipY, HAT.z) -> car-local seat
    //   carFromModel = T(x, seatY, z) * S(scale) * T(-x, -hipY, -z)
    matTrans(hatA, -HAT.x, -HAT.hipY, -HAT.z);
    matUniform(hatB, HAT.scale);
    matTrans(hatC, HAT.x, HAT.seatY, HAT.z);
    M.multiply(hatD, hatC, hatB);
    M.multiply(hatE, hatD, hatA);
    // body: car matrix + small car-local vertical bob, then into model space
    matTrans(hatA, 0, PASS.bob, 0);
    M.multiply(hatD, carMat, hatA);
    M.multiply(hatMats.body, hatD, hatE);
    // head: turn about the neck pivot, then offset to the head centre
    const P = HAT.pivot, H = HAT.head;
    matTrans(hatA, P[0], P[1], P[2]);
    matRot(hatB, PASS.headYaw, PASS.headNod, PASS.headTilt);
    matTrans(hatC, H[0] - P[0], H[1] - P[1], H[2] - P[2]);
    M.multiply(hatD, hatA, hatB);
    M.multiply(hatE, hatD, hatC);
    M.multiply(hatMats.head, hatMats.body, hatE);
    // eyes: scale y about the eye line to blink
    matTrans(hatA, 0, HAT.eyeY, 0);
    matScaleY(hatB, PASS.eyeScale);
    matTrans(hatC, 0, -HAT.eyeY, 0);
    M.multiply(hatD, hatA, hatB);
    M.multiply(hatE, hatD, hatC);
    M.multiply(hatMats.eyes, hatMats.head, hatE);
    // twin tails: root-pivoted lagged rotation on top of the head matrix
    for (let i = 0; i < 2; i++) {
      const tail = i === 0 ? PASS.tailL : PASS.tailR;
      const root = i === 0 ? HAT.tailL : HAT.tailR;
      const restZ = (i === 0 ? -1 : 1) * 0.20, restX = -0.06;
      matTrans(hatA, root[0], root[1], root[2]);
      matRot(hatB, 0, restX + tail.x, restZ + tail.z);
      M.multiply(hatD, hatA, hatB);
      M.multiply(hatMats[i === 0 ? 'tailL' : 'tailR'], hatMats.head, hatD);
    }
  }

  function drawPassenger(carState, st) {
    if (!PASS.enabled) return;
    computeHatsuneMats();
    const gl = renderer.gl, p = renderer.prog.car;
    gl.useProgram(p.p);
    renderer.setCommon(p, st);
    gl.uniform3f(p.u.uPaint, carState.paint[0], carState.paint[1], carState.paint[2]);
    gl.uniform1f(p.u.uBrake, 0);
    if (p.u.uTunnel) gl.uniform1f(p.u.uTunnel, carState.tunnel || 0);
    for (let i = 0; i < HAT_PARTS.length; i++) {
      const name = HAT_PARTS[i], m = hatsuneGL[name];
      gl.uniformMatrix4fv(p.u.uModel, false, hatMats[name]);
      gl.bindVertexArray(m.vao);
      gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  }

  // ---------------- per-frame update --------------------------------
  function update(dt) {
    if (!SIM.paused) step(dt);
    ensureChunks(false);

    // ----- car transform
    const fr = Road.frame(SIM.s, {});
    const lane = SIM.laneT;
    const carPos = M.v3(fr.p.x + fr.r.x * lane, roadSurface(SIM.s, lane), fr.p.z + fr.r.z * lane);

    const pitch = clamp(Math.atan(Road.dy(SIM.s)) + SIM.accel * 0.0032, -0.2, 0.2);
    const roll = clamp(-SIM.steer * 0.13 * (SIM.speed / 34), -0.12, 0.12);
    M.fromRotationTranslationScale(carMat, SIM.yaw, pitch, roll, carPos, 1, 1, 1);

    // wheels
    const wheelOff = [[-0.95, 0.42, -1.35, 1], [0.95, 0.42, -1.35, 1],
                      [-0.95, 0.42, 1.35, 0], [0.95, 0.42, 1.35, 0]];
    for (let i = 0; i < 4; i++) {
      const o = wheelOff[i];
      const wx = carMat[0] * o[0] + carMat[4] * o[1] + carMat[8] * o[2] + carMat[12];
      const wy = carMat[1] * o[0] + carMat[5] * o[1] + carMat[9] * o[2] + carMat[13];
      const wz = carMat[2] * o[0] + carMat[6] * o[1] + carMat[10] * o[2] + carMat[14];
      M.fromRotationTranslationScale(wheelMats[i], SIM.yaw + (o[3] ? SIM.steer : 0),
        SIM.spin, 0, M.v3(wx, wy, wz), 1, 1, 1);
    }

    const tunnelK = DD.Structs.tunnelAt(SIM.s);
    const carState = {
      bodyMat: carMat, wheels: wheelMats,
      paint: [0.62, 0.105, 0.075], brake: SIM.accel < -1.2 ? 1 : 0,
      tunnel: tunnelK
    };

    // ----- camera
    const cm = CAMS[SIM.camMode];
    const camYawTarget = SIM.yaw;
    if (!cam.init) cam.yaw = camYawTarget;
    cam.yaw = angLerp(cam.yaw, camYawTarget, 1 - Math.exp(-dt * (cm.hood || cm.rigid ? 22 : 3.4)));
    const cf = M.v3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
    const cr = M.v3(Math.cos(cam.yaw), 0, -Math.sin(cam.yaw));

    const speedK = clamp((SIM.speed - 24) / 20, 0, 1.2);
    const fovTarget = cm.fov + speedK * 5.5 + SIM.boost * 3.0;
    if (!cam.init) cam.fov = fovTarget;
    cam.fov += (fovTarget - cam.fov) * (1 - Math.exp(-dt * 3.0));

    // position is derived directly from the smoothed heading (no trailing spring),
    // the heading lag alone gives a pleasant swing through corners
    let desPos, desLook;
    const camUp = cm.rigid ? M.norm(M.v3(carMat[4], carMat[5], carMat[6])) : M.v3(0, 1, 0);
    if (cm.rigid) {
      // car-mounted: transform the local mount point through the full car matrix
      desPos = localPt(carMat, cm.pos[0], cm.pos[1], cm.pos[2]);
      desLook = localPt(carMat, cm.look[0], cm.look[1], cm.look[2]);
      cam.pos.x = desPos.x; cam.pos.y = desPos.y; cam.pos.z = desPos.z;
      cam.look.x = desLook.x; cam.look.y = desLook.y; cam.look.z = desLook.z;
      cam.init = true;
    } else if (cm.hood) {
      desPos = M.v3(carPos.x + cf.x * (-cm.dist),
                    carPos.y + cm.h + Math.sin(pitch) * 0.9,
                    carPos.z + cf.z * (-cm.dist));
      desLook = M.v3(carPos.x + cf.x * cm.look, carPos.y + cm.lookH + Math.sin(pitch) * 6.0, carPos.z + cf.z * cm.look);
    } else {
      const back = cm.dist;
      const groundY = Road.y(SIM.s - back * 0.8) + 1.25;
      desPos = M.v3(carPos.x - cf.x * back + cr.x * 0.35,
                    Math.max(carPos.y + cm.h, groundY),
                    carPos.z - cf.z * back + cr.z * 0.35);
      desLook = M.v3(carPos.x + cf.x * cm.look, carPos.y + cm.lookH, carPos.z + cf.z * cm.look);
    }
    if (!cm.rigid) {
      if (!cam.init) { cam.pos = desPos; cam.look = desLook; cam.init = true; }
      // soften only vertical motion (hills / bumps)
      cam.pos.x = desPos.x; cam.pos.z = desPos.z;
      cam.pos.y += (desPos.y - cam.pos.y) * (1 - Math.exp(-dt * 6));
      cam.look.x = desLook.x; cam.look.z = desLook.z;
      cam.look.y += (desLook.y - cam.look.y) * (1 - Math.exp(-dt * 9));
    }

    // tiny high-speed shake
    const shake = (SIM.boost * 0.018 + speedK * 0.006) * (cm.rigid ? cm.shakeK : (cm.hood ? 0.4 : 1));
    const camPos = M.v3(cam.pos.x + Math.sin(SIM.time * 31.0) * shake * 0.3,
                        cam.pos.y + Math.sin(SIM.time * 43.0 + 1.1) * shake,
                        cam.pos.z);
    const lookPos = M.v3(cam.look.x + Math.sin(SIM.time * 27.0) * shake * 1.6,
                          cam.look.y + Math.sin(SIM.time * 35.0 + 0.7) * shake,
                          cam.look.z);

    // ----- view matrices
    const aspect = canvas.width / canvas.height;
    const tanHalf = Math.tan(cam.fov * Math.PI / 360);
    M.perspective(matProj, cam.fov * Math.PI / 180, aspect, 0.18, 3000);
    M.lookAt(matView, camPos, lookPos, camUp);
    M.multiply(matVP, matProj, matView);
    const fwd = M.norm(M.sub(lookPos, camPos));
    const right = M.norm(M.cross(fwd, M.v3(0, 1, 0)));
    const up = M.cross(right, fwd);

    // ----- environment
    const env = computeEnv(carPos.x, carPos.z);
    lastEnv = env;
    updatePassenger(dt, carPos, env, tunnelK);

    // ----- oncoming cars + structure uniforms
    const trafficStates = [];
    let nearestOther = null, nearestD = 1e9;
    for (let i = 0; i < traffic.length; i++) {
      const ts = buildTrafficState(traffic[i]);
      trafficStates.push(ts);
      const d = Math.abs(traffic[i].s - SIM.s);
      if (d < nearestD) { nearestD = d; nearestOther = ts; }
    }
    const tunnelList = DD.Structs.tunnelsAround(SIM.s, 70, 580).map(function (t) {
      return [t.s0, t.s1];
    });

    const st = {
      viewProj: matVP, camPos: camPos, cam: cam,
      right: right, up: up, fwd: fwd, tanHalf: tanHalf, aspect: aspect,
      lightDir: env.lightDir, sunDir: env.sunDir, moonDir: env.moonDir,
      sunColor: env.sunColor, ambSky: env.ambSky, ambGround: env.ambGround,
      fog: env.fog, zenith: env.zenith, night: env.night, sunGlow: env.sunGlow,
      cloud: env.cloud, fogDensity: env.fogDensity,
      carPos: carPos, carFwd: M.v3(-Math.sin(SIM.yaw), 0, -Math.cos(SIM.yaw)),
      tunnels: tunnelList, car2: nearestOther,
      time: SIM.time, clearColor: env.fog
    };

    // ----- sound
    if (audio) {
      audio.update(dt, {
        s: SIM.s, wx: carPos.x, wz: carPos.z,
        speed: SIM.paused ? 0 : SIM.speed,
        accel: SIM.paused ? 0 : SIM.accel,
        boost: SIM.paused ? 0 : SIM.boost,
        paused: SIM.paused, tunnelK: tunnelK,
        night: env.night, dayK: env.dayK, warm: env.warm,
        traffic: traffic
      });
    }

    // ----- draw
    renderer.setSize(canvas.width, canvas.height);
    renderer.beginFrame(st);
    renderer.drawSky();
    const list = Array.from(chunks.values());
    for (let i = 0; i < list.length; i++) renderer.drawTerrain(list[i].gl);
    for (let i = 0; i < list.length; i++) renderer.drawChunkProps(list[i].gl);
    roadData = TS.buildRoad(SIM.s);
    renderer.drawRoad(roadData);
    renderer.drawCar(carState, st);
    drawPassenger(carState, st);
    renderer.drawTraffic(trafficStates, st);
    renderer.drawWater(camPos.x, camPos.z);
    renderer.endFrame({
      threshold: 0.82,
      bloom: (SIM.bloom ? 0.32 : 0.0) * (1.0 + env.night * 0.4),
      exposure: 1.0 + env.night * 0.12,
      time: SIM.time,
      speedBlur: SIM.boost * clamp(SIM.speed / 42, 0, 1),
      vignette: 0.42
    });

    // ----- HUD
    hudTimer += dt; fpsFrames++; fpsTime += dt;
    if (hudTimer > 0.15) {
      fps = fpsFrames / Math.max(fpsTime, 1e-3);
      fpsFrames = 0; fpsTime = 0; hudTimer = 0;
      updateHud(carPos);
    }

    if (frameCount === 1) {
      $('loader').classList.add('hide');
      if (audio) audio.start();
    }
    frameCount++;
  }

  function updateHud(carPos) {
    $('spd').textContent = String(Math.round(SIM.speed * 3.6)).padStart(3, '0');
    $('dist').textContent = (Math.max(0, SIM.s - SIM.s0) / 1000).toFixed(2);
    const hours = (SIM.dayT * 24 + 24) % 24;
    const hh = Math.floor(hours), mm = Math.floor((hours - hh) * 60);
    $('clock').textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
    const night = lastEnv ? lastEnv.night : 0;
    let phase = 'DAY';
    if (lastEnv && lastEnv.warm > 0.45) phase = (SIM.dayT < 0.5 ? 'DAWN' : 'DUSK');
    else if (night > 0.6) phase = 'NIGHT';
    else if (night > 0.2) phase = 'TWILIGHT';
    $('phase').textContent = phase;
    $('biome').textContent = Biome.name(carPos.x, carPos.z);
    $('fps').textContent = fps.toFixed(0) + ' FPS';
    const boostEl = $('boost');
    if (SIM.boost > 0.55) boostEl.classList.add('on'); else boostEl.classList.remove('on');
  }

  // ---------------- input --------------------------------------------
  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      const el = document.documentElement;
      if (el.requestFullscreen) el.requestFullscreen().catch(function () {});
    } else if (document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  function audioGesture() { if (audio) audio.unlock(); }
  window.addEventListener('pointerdown', audioGesture, true);
  window.addEventListener('touchstart', audioGesture, true);
  document.addEventListener('visibilitychange', function () {
    if (audio) audio.setHidden(document.hidden);
  });

  window.addEventListener('keydown', function (e) {
    if (audio) audio.unlock();
    if (e.repeat) return;
    switch (e.code) {
      case 'KeyF': toggleFullscreen(); break;
      case 'KeyH': $('hud').classList.toggle('hide'); break;
      case 'KeyB': SIM.bloom = !SIM.bloom; break;
      case 'KeyC': SIM.camMode = (SIM.camMode + 1) % CAMS.length; cam.init = (SIM.camMode === 2); break;
      case 'KeyP': SIM.paused = !SIM.paused; break;
      case 'KeyT': SIM.dayT = (SIM.dayT + 0.10) % 1; break;
      case 'KeyV': startRecording(); break;
      case 'KeyM': if (audio) audio.setEnabled(!audio.enabled); break;
      case 'KeyN': PASS.sayEnabled = !PASS.sayEnabled; if (!PASS.sayEnabled) hideBubble(); break;
      default: break;
    }
  });

  // ---------------- recording (V) ------------------------------------
  let recording = false;
  function startRecording() {
    if (recording) return;
    if (!(window.MediaRecorder && canvas.captureStream)) {
      console.warn('[rec] MediaRecorder is not available in this browser');
      return;
    }
    const SECONDS = 60;
    const recUI = $('rec'), recLabel = $('rec-label'), hud = $('hud');
    forcedDpr = 1; resize();
    const stream = canvas.captureStream(60);
    // mix the live procedural soundscape into the recording when available
    let recTrack = null;
    if (audio) {
      try { recTrack = audio.getRecordTrack(); } catch (err) { recTrack = null; }
    }
    if (recTrack) {
      try { stream.addTrack(recTrack); } catch (err) { recTrack = null; }
    }
    const types = recTrack
      ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
      : ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
    let mime = '';
    for (let i = 0; i < types.length; i++) {
      if (MediaRecorder.isTypeSupported(types[i])) { mime = types[i]; break; }
    }
    let rec;
    const chunksOut = [];
    try {
      const opts = { mimeType: mime, videoBitsPerSecond: 20000000 };
      if (recTrack) opts.audioBitsPerSecond = 160000;
      rec = new MediaRecorder(stream, opts);
    } catch (err) {
      console.warn('[rec] could not start recorder', err);
      stream.getVideoTracks().forEach(function (t) { t.stop(); });
      forcedDpr = 0; resize(); return;
    }
    recording = true;
    rec.ondataavailable = function (e) { if (e.data && e.data.size) chunksOut.push(e.data); };
    rec.onstop = function () {
      stream.getVideoTracks().forEach(function (t) { t.stop(); });
      const blob = new Blob(chunksOut, { type: 'video/webm' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'procedural-drive-' + canvas.width + 'x' + canvas.height + '.webm';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 8000);
      recUI.classList.remove('on');
      hud.classList.remove('hide');
      forcedDpr = 0; resize();
      recording = false;
    };
    hud.classList.add('hide');
    recUI.classList.add('on');
    const t0 = performance.now();
    recLabel.textContent = 'REC 0%';
    const timer = setInterval(function () {
      const p = Math.min(1, (performance.now() - t0) / (SECONDS * 1000));
      recLabel.textContent = 'REC ' + Math.round(p * 100) + '%  ' + SECONDS + 's  ' +
                             canvas.width + 'x' + canvas.height;
      if (p >= 1) {
        clearInterval(timer);
        if (rec.state !== 'inactive') rec.stop();
      }
    }, 150);
    rec.start(250);
  }

  // ---------------- debug / automation hooks -------------------------
  window.DriveDemo = {
    sim: SIM, cam: cam, CAMS: CAMS,
    setDay: function (v) { SIM.dayT = ((v % 1) + 1) % 1; },
    setCam: function (i) { SIM.camMode = i % CAMS.length; cam.init = (SIM.camMode === 2); },
    teleport: function (s) {
      SIM.s = s; cam.init = false; traffic.length = 0; nextTrafficS = s + 70;
      ensureChunks(true);
    },
    setSpeed: function (v) { SIM.speed = v; },
    setPaused: function (b) { SIM.paused = !!b; },
    spawnTraffic: function (dist, speed) { return spawnTraffic(SIM.s + (dist === undefined ? 110 : dist), speed); },
    traffic: traffic,
    audio: audio,
    audioInfo: function () { return audio ? audio.levels() : null; },
    setSound: function (on) { if (audio) audio.setEnabled(!!on); },
    setPassenger: function (on) {
      PASS.enabled = !!on;
      PASS.resync = true;
      if (!PASS.enabled) hideBubble();
    },
    passengerInfo: function () {
      return {
        enabled: PASS.enabled,
        bob: +PASS.bob.toFixed(4),
        headYaw: +PASS.headYaw.toFixed(3), headYawDeg: +(PASS.headYaw * 180 / Math.PI).toFixed(1),
        headNod: +PASS.headNod.toFixed(3), headTilt: +PASS.headTilt.toFixed(3),
        glancing: PASS.glancing, glanceAmount: +PASS.glanceAmt.toFixed(3),
        blink: PASS.blink, eyeScale: +PASS.eyeScale.toFixed(3),
        tailL: { x: +PASS.tailL.x.toFixed(3), z: +PASS.tailL.z.toFixed(3) },
        tailR: { x: +PASS.tailR.x.toFixed(3), z: +PASS.tailR.z.toFixed(3) },
        inTunnel: PASS.tunnelIn, tunnelMode: PASS.tunnelMode,
        speech: {
          enabled: PASS.sayEnabled, visible: PASS.bubbleOn, text: PASS.bubbleText,
          remaining: PASS.bubbleOn ? +Math.max(0, PASS.bubbleDur - PASS.bubbleT).toFixed(2) : 0,
          category: PASS.bubbleCat
        }
      };
    },
    env: function () { return lastEnv; },
    info: function () {
      let tris = 0;
      chunks.forEach(function (c) { tris += DD.TerrainSys.GRID_IDX.length / 3; });
      return { chunks: chunks.size, terrainTris: tris, fps: fps, hdr: renderer.hdr };
    }
  };

  // ---------------- main loop ----------------------------------------
  let lastT = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    if (!lastT) lastT = now;
    let dt = (now - lastT) / 1000;
    lastT = now;
    if (dt > 0.1) dt = 0.1;   // tab-switch safety
    if (dt <= 0) dt = 1 / 60;
    update(dt);
  }
  ensureChunks(true);
  requestAnimationFrame(frame);
})();
