/* ------------------------------------------------------------------
   audio.js -- procedural WebAudio soundscape (no samples / files)
   engine + tyres + wind + biome ambience + tunnel reverb + pass-bys
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const M = DD.M;
  const clamp = M.clamp;
  const VOLUME = 1.05;

  // soft-clip transfer curve for the engine
  function tanhCurve(n) {
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i / (n - 1)) * 2 - 1;
      c[i] = Math.tanh(x * 1.55);
    }
    return c;
  }

  // looping noise buffer: kind = 'white' | 'pink' | 'brown'
  function makeNoise(ctx, seconds, kind, seed) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    const rnd = M.rng(seed);
    let b0 = 0, b1 = 0, b2 = 0, br = 0;
    for (let i = 0; i < len; i++) {
      const w = rnd() * 2 - 1;
      let v;
      if (kind === 'pink') {
        b0 = 0.99765 * b0 + w * 0.0990460;
        b1 = 0.96300 * b1 + w * 0.2965164;
        b2 = 0.57000 * b2 + w * 1.0526913;
        v = (b0 + b1 + b2 + w * 0.1848) * 0.22;
      } else if (kind === 'brown') {
        br = (br + 0.02 * w) / 1.02;
        v = br * 3.2;
      } else {
        v = w;
      }
      d[i] = v;
    }
    let peak = 0, mean = 0;
    for (let i = 0; i < len; i++) mean += d[i];
    mean /= len;
    for (let i = 0; i < len; i++) {
      d[i] -= mean;
      const a = Math.abs(d[i]);
      if (a > peak) peak = a;
    }
    const g = peak > 1e-6 ? 0.92 / peak : 1;
    for (let i = 0; i < len; i++) d[i] *= g;
    return buf;
  }

  // dark tunnel impulse response: decaying low-passed noise + sparse early slaps
  function makeIR(ctx, seconds, seed) {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      const rnd = M.rng(seed + ch * 977);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // smoother, denser reverb tail for the longer tunnel impulse response
        const env = Math.pow(1 - t, 2.0) * Math.exp(-t * 3.2);
        lp += ((rnd() * 2 - 1) - lp) * 0.26;
        d[i] = lp * env;
      }
      const slaps = [[21, 1.1], [43, 0.7], [71, 0.5], [103, 0.32]];
      for (let k = 0; k < slaps.length; k++) {
        const idx = Math.floor(ctx.sampleRate * (slaps[k][0] + ch * 4) / 1000);
        if (idx < len) d[idx] += slaps[k][1] * (ch ? 0.82 : 1) * (1 - idx / len);
      }
    }
    return buf;
  }

  function makePan(ctx, v) {
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = v;
      return p;
    }
    const g = ctx.createGain();
    g.gain.value = 1;
    return g;
  }

  // ====================================================================
  function AudioEngine() {
    const AC = window.AudioContext || window.webkitAudioContext;
    this.supported = !!AC;
    this.failed = false;
    this.enabled = true;
    this.hidden = false;
    this.ctx = null;
    this.n = null;
    this.onState = null;

    // smoothed vehicle params
    this.engFreq = 34; this.engCut = 360; this.engBus = 0;
    this.roadBus = 0; this.roadHiss = 0;
    this.windBus = 0; this.windHi = 0;
    this.revGain = 0;

    // smoothed environment params
    this.b = { snow: 0, desert: 0, forest: 0, meadow: 1, volc: 0, coast: 0 };
    this.bT = { snow: 0, desert: 0, forest: 0, meadow: 1, volc: 0, coast: 0 };
    this.nightK = 0; this.dayK = 1; this.warmK = 0;
    this.waterK = 0; this.waterT = 0; this.bridgeK = 0; this.bridgeT = 0;
    // smoothed weather params (set from main.js every frame)
    this.rainK = 0; this.snowK = 0; this.stormK = 0; this.cloudK = 0;
    this.windK = 0; this.fogK = 0;
    this.rainHi = 0; this.rainMid = 0; this.rainLow = 0; this.wxWind = 0;
    this.slowT = 0;
    this.prevS = null;

    // event timeline (audio seconds, advances even while the context is locked)
    this.animT = 0;
    this.rnd = M.rng(0x0a0d10);
    this.nextBird = 0.8; this.nextCricket = 0.4; this.nextOwl = 6.0;
    this._lbuf = null;
  }

  // ---------------- graph ---------------------------------------------
  AudioEngine.prototype.init = function () {
    if (this.ctx || !this.supported || this.failed) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    let ctx;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
    } catch (err) {
      try { ctx = new AC(); } catch (err2) {
        this.failed = true; this.supported = false; this.emit(); return;
      }
    }
    this.ctx = ctx;
    const n = this.n = {};
    const self = this;

    function loop(buf, offset) {
      const s = ctx.createBufferSource();
      s.buffer = buf; s.loop = true;
      s.start(0, offset || 0);
      return s;
    }
    function bp(type, freq, q) {
      const f = ctx.createBiquadFilter();
      f.type = type; f.frequency.value = freq; f.Q.value = q;
      return f;
    }
    function gain(v) {
      const g = ctx.createGain();
      g.gain.value = v;
      return g;
    }
    function meter(src, name) {
      const a = ctx.createAnalyser();
      a.fftSize = 1024; a.smoothingTimeConstant = 0.3;
      src.connect(a);
      n[name] = a;
      return a;
    }
    function osc(type, freq) {
      const o = ctx.createOscillator();
      o.type = type; o.frequency.value = freq;
      o.start(0);
      return o;
    }

    n.white = makeNoise(ctx, 3.1, 'white', 101);
    n.pink = makeNoise(ctx, 4.3, 'pink', 202);
    n.brown = makeNoise(ctx, 5.3, 'brown', 303);

    // ---- master chain: buses -> master -> limiter -> out / meter / recording
    n.master = gain(0);
    n.comp = ctx.createDynamicsCompressor();
    n.comp.threshold.value = -14; n.comp.knee.value = 16; n.comp.ratio.value = 4;
    n.comp.attack.value = 0.006; n.comp.release.value = 0.22;
    n.master.connect(n.comp);
    n.comp.connect(ctx.destination);
    n.anaMaster = ctx.createAnalyser(); n.anaMaster.fftSize = 1024;
    n.comp.connect(n.anaMaster);
    try {
      n.mediaDest = ctx.createMediaStreamDestination();
      n.comp.connect(n.mediaDest);
    } catch (err) { n.mediaDest = null; }

    // gentle fade-in when the context starts running
    const t0 = ctx.currentTime;
    n.master.gain.setValueAtTime(0.0001, t0);
    n.master.gain.linearRampToValueAtTime(this.enabled ? VOLUME : 0.0001, t0 + 1.1);

    // ---- dry bus + tunnel reverb (convolution tail + discrete slap echo)
    n.dry = gain(1); n.dry.connect(n.master);
    n.revSend = gain(0);
    n.revLP = bp('lowpass', 3200, 0.5);
    n.conv = ctx.createConvolver();
    n.conv.buffer = makeIR(ctx, 2.6, 0x51a7);
    n.revWet = gain(1.05);
    n.revSend.connect(n.revLP); n.revLP.connect(n.conv); n.conv.connect(n.revWet); n.revWet.connect(n.master);
    n.echo = ctx.createDelay(0.6); n.echo.delayTime.value = 0.20;
    n.echoLP = bp('lowpass', 1500, 0.5);
    n.echoFb = gain(0.46);
    n.echoOut = gain(0.78);
    n.revSend.connect(n.echo); n.echo.connect(n.echoLP);
    n.echoLP.connect(n.echoFb); n.echoFb.connect(n.echo);
    n.echoLP.connect(n.echoOut); n.echoOut.connect(n.master);

    // ---- engine: three saws -> soft clip -> lowpass -> bus
    n.engPre = gain(0.5);
    n.engShaper = ctx.createWaveShaper();
    n.engShaper.curve = tanhCurve(2048);
    n.engShaper.oversample = '2x';
    n.engLP = bp('lowpass', 500, 0.9);
    n.engBus = gain(0);
    n.engOscA = osc('sawtooth', 34); n.engGainA = gain(0.48);
    n.engOscB = osc('sawtooth', 68); n.engGainB = gain(0.15);
    n.engOscC = osc('sawtooth', 17); n.engGainC = gain(0.42);
    n.engOscA.connect(n.engGainA); n.engGainA.connect(n.engPre);
    n.engOscB.connect(n.engGainB); n.engGainB.connect(n.engPre);
    n.engOscC.connect(n.engGainC); n.engGainC.connect(n.engPre);
    n.engPre.connect(n.engShaper); n.engShaper.connect(n.engLP); n.engLP.connect(n.engBus);
    n.engAna = meter(n.engBus, 'engMeter');
    n.engAna.connect(n.dry);
    n.engBus.connect(n.revSend);

    // ---- tyres: low rumble (pink) + tread hiss (white)
    n.roadBus = gain(0);
    n.roadLP = bp('lowpass', 700, 0.5);
    n.roadBP = bp('bandpass', 2500, 0.5);
    n.roadLPGain = gain(0.62);
    n.roadBPGain = gain(0);
    const pinkSrc = ctx.createBufferSource(); pinkSrc.buffer = n.pink; pinkSrc.loop = true; pinkSrc.start(0, 0.3);
    pinkSrc.connect(n.roadLP); n.roadLP.connect(n.roadLPGain); n.roadLPGain.connect(n.roadBus);
    const whiteSrc = ctx.createBufferSource(); whiteSrc.buffer = n.white; whiteSrc.loop = true; whiteSrc.start(0, 0.7);
    whiteSrc.connect(n.roadBP); n.roadBP.connect(n.roadBPGain); n.roadBPGain.connect(n.roadBus);
    n.roadAna = meter(n.roadBus, 'roadMeter');
    n.roadAna.connect(n.dry);
    n.roadBus.connect(n.revSend);

    // ---- wind: brown body + white hiss (boost)
    n.windBus = gain(0);
    n.windBP = bp('bandpass', 480, 0.45);
    n.windHiGain = gain(0);
    loop(n.brown, 0.5).connect(n.windBP);
    n.windBP.connect(n.windBus);
    const wSrc = ctx.createBufferSource(); wSrc.buffer = n.white; wSrc.loop = true; wSrc.start(0, 1.1);
    const wHi = bp('bandpass', 1250, 0.55);
    wSrc.connect(wHi); wHi.connect(n.windHiGain); n.windHiGain.connect(n.windBus);
    n.windAna = meter(n.windBus, 'windMeter');
    n.windAna.connect(n.dry);

    // ---- fx bus (pass-bys, bridge joints, whooshes)
    n.fxSum = gain(1);
    n.fxAna = meter(n.fxSum, 'fxMeter');
    n.fxAna.connect(n.dry);
    n.fxSum.connect(n.revSend);

    // ---- biome ambience layers -> ambBus
    n.ambBus = gain(1);
    n.ambAna = meter(n.ambBus, 'ambMeter');
    n.ambAna.connect(n.dry);

    // leaves / grass rustle
    n.rustleGain = gain(0);
    const rustle = loop(n.white, 0.2);
    const rustleBP = bp('bandpass', 3400, 0.7);
    rustle.connect(rustleBP); rustleBP.connect(n.rustleGain); n.rustleGain.connect(n.ambBus);

    // night cricket bed (narrow noise band amplitude-modulated at ~26 Hz)
    n.cricketsGain = gain(0);
    n.cbAmp = gain(0.42);
    const cb1 = bp('bandpass', 4650, 3.6);
    loop(n.white, 0.9).connect(cb1); cb1.connect(n.cbAmp); n.cbAmp.connect(n.cricketsGain); n.cricketsGain.connect(n.ambBus);
    const lfo1 = osc('sine', 25.5);
    n.cbLfo = gain(0.42);
    lfo1.connect(n.cbLfo); n.cbLfo.connect(n.cbAmp.gain);

    // desert daytime cicada shimmer
    n.cicadaGain = gain(0);
    n.ciAmp = gain(0.45);
    const ci1 = bp('bandpass', 4250, 4.2);
    loop(n.white, 1.7).connect(ci1); ci1.connect(n.ciAmp); n.ciAmp.connect(n.cicadaGain); n.cicadaGain.connect(n.ambBus);
    const lfo2 = osc('sine', 104);
    n.ciLfo = gain(0.45);
    lfo2.connect(n.ciLfo); n.ciLfo.connect(n.ciAmp.gain);

    // water: wave body + shore lap
    n.waterGain = gain(0);
    n.lapGain = gain(0);
    const wav1 = bp('bandpass', 620, 0.34);
    const wavSrc = ctx.createBufferSource(); wavSrc.buffer = n.pink; wavSrc.loop = true; wavSrc.start(0, 1.9);
    wavSrc.connect(wav1); wav1.connect(n.waterGain); n.waterGain.connect(n.ambBus);
    const lap1 = bp('bandpass', 1700, 1.1);
    const lapSrc = ctx.createBufferSource(); lapSrc.buffer = n.white; lapSrc.loop = true; lapSrc.start(0, 2.1);
    lapSrc.connect(lap1); lap1.connect(n.lapGain); n.lapGain.connect(n.ambBus);

    // volcanic rumble + snow wind moan
    n.volcGain = gain(0);
    const volcLP = bp('lowpass', 74, 0.7);
    loop(n.brown, 1.3).connect(volcLP); volcLP.connect(n.volcGain); n.volcGain.connect(n.ambBus);
    n.snowGain = gain(0);
    const snowBP = bp('bandpass', 178, 3.0);
    loop(n.brown, 2.4).connect(snowBP); snowBP.connect(n.snowGain); n.snowGain.connect(n.ambBus);

    // ---- weather layers: rain hiss + body + storm rumble + gusting wind
    n.rainBus = gain(1);
    n.rainHiGain = gain(0);
    n.rainMidGain = gain(0);
    n.rainLowGain = gain(0);
    const rHi = bp('bandpass', 3100, 0.32);
    loop(n.white, 0.62).connect(rHi); rHi.connect(n.rainHiGain); n.rainHiGain.connect(n.rainBus);
    const rMid = bp('bandpass', 980, 0.42);
    loop(n.pink, 2.25).connect(rMid); rMid.connect(n.rainMidGain); n.rainMidGain.connect(n.rainBus);
    const rLow = bp('lowpass', 200, 0.6);
    loop(n.brown, 1.73).connect(rLow); rLow.connect(n.rainLowGain); n.rainLowGain.connect(n.rainBus);
    n.rainAna = meter(n.rainBus, 'rainMeter');
    n.rainAna.connect(n.dry);
    // weather wind is separate from the speed wind so it is audible at rest
    n.wxWindGain = gain(0);
    n.wxWindBP = bp('bandpass', 300, 0.55);
    loop(n.brown, 0.95).connect(n.wxWindBP); n.wxWindBP.connect(n.wxWindGain); n.wxWindGain.connect(n.ambBus);

    ctx.onstatechange = function () {
      if (ctx.state === 'running') self.applyMaster();
      self.emit();
    };
    this.emit();
  };

  // ---------------- lifecycle / UI state ------------------------------
  AudioEngine.prototype.uiState = function () {
    if (!this.supported || this.failed) return 'off';
    if (!this.enabled) return 'muted';
    if (this.ctx && this.ctx.state === 'running') return 'on';
    return 'locked';
  };
  AudioEngine.prototype.emit = function () {
    if (this.onState) { try { this.onState(this.uiState()); } catch (err) {} }
  };
  AudioEngine.prototype.applyMaster = function () {
    const ctx = this.ctx, n = this.n;
    if (!ctx || !n) return;
    const t = ctx.currentTime;
    const target = this.enabled ? VOLUME : 0.0001;
    try {
      n.master.gain.cancelScheduledValues(t);
      n.master.gain.setTargetAtTime(target, t, 0.07);
    } catch (err) { n.master.gain.value = target; }
  };
  AudioEngine.prototype.start = function () {
    if (!this.supported) { this.emit(); return; }
    if (!this.ctx) this.init();
    if (!this.ctx) return;
    if (this.enabled && this.ctx.state !== 'running') {
      const self = this;
      try {
        const pr = this.ctx.resume();
        if (pr && pr.then) pr.then(function () { self.emit(); }).catch(function () { self.emit(); });
      } catch (err) {}
    }
    this.emit();
  };
  AudioEngine.prototype.unlock = function () {
    if (!this.supported || this.failed) return;
    if (!this.ctx) this.init();
    if (!this.ctx) return;
    if (this.enabled && this.ctx.state === 'suspended' && !this.hidden) {
      const self = this;
      try {
        const pr = this.ctx.resume();
        if (pr && pr.then) pr.then(function () { self.emit(); }).catch(function () {});
      } catch (err) {}
    }
    this.emit();
  };
  AudioEngine.prototype.setEnabled = function (on) {
    this.enabled = !!on;
    if (this.enabled) {
      if (!this.ctx) this.init();
      if (this.ctx && this.ctx.state !== 'running' && !this.hidden) {
        const self = this;
        try {
          const pr = this.ctx.resume();
          if (pr && pr.then) pr.then(function () { self.emit(); }).catch(function () {});
        } catch (err) {}
      }
      this.applyMaster();
    } else {
      this.applyMaster();
      const self = this;
      setTimeout(function () {
        if (!self.enabled && self.ctx && self.ctx.state === 'running') {
          try { self.ctx.suspend().catch(function () {}); } catch (err) {}
        }
      }, 380);
    }
    this.emit();
  };
  AudioEngine.prototype.setHidden = function (hidden) {
    this.hidden = !!hidden;
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.hidden) {
      if (ctx.state === 'running') { try { ctx.suspend().catch(function () {}); } catch (err) {} }
    } else if (this.enabled && ctx.state === 'suspended') {
      try { ctx.resume().catch(function () {}); } catch (err) {}
    }
    this.emit();
  };
  AudioEngine.prototype.getRecordTrack = function () {
    if (!this.ctx) this.start();
    if (!this.n || !this.n.mediaDest) return null;
    const tr = this.n.mediaDest.stream.getAudioTracks();
    return tr.length ? tr[0] : null;
  };
  AudioEngine.prototype.levels = function () {
    const out = {
      state: this.ctx ? this.ctx.state : 'none', ui: this.uiState(), enabled: this.enabled,
      t: this.ctx ? +this.ctx.currentTime.toFixed(2) : 0,
      weather: {
        rain: +this.rainK.toFixed(2), snow: +this.snowK.toFixed(2), storm: +this.stormK.toFixed(2),
        cloud: +this.cloudK.toFixed(2), wind: +this.windK.toFixed(2), fog: +this.fogK.toFixed(2)
      }
    };
    if (!this.ctx || !this.n) return out;
    const buf = this._lbuf || (this._lbuf = new Float32Array(1024));
    const map = { master: 'anaMaster', engine: 'engMeter', road: 'roadMeter', wind: 'windMeter', amb: 'ambMeter', fx: 'fxMeter', rain: 'rainMeter' };
    for (const k in map) {
      const a = this.n[map[k]];
      if (!a) continue;
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      out[k] = +Math.sqrt(s / buf.length).toFixed(4);
    }
    out.tunnel = +this.revGain.toFixed(2); out.water = +this.waterK.toFixed(2);
    out.bridge = +this.bridgeK.toFixed(2); out.engHz = +this.engFreq.toFixed(1);
    return out;
  };

  // ---------------- one-shot voices -----------------------------------
  AudioEngine.prototype.playBird = function (amp) {
    const ctx = this.ctx, rnd = this.rnd;
    const t0 = ctx.currentTime + 0.03;
    const panner = makePan(ctx, (rnd() * 2 - 1) * 0.85);
    const env = ctx.createGain(); env.gain.value = 0;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.connect(env); env.connect(panner); panner.connect(this.n.ambBus);
    const base = 2300 + rnd() * 1900;
    const r = rnd();
    let t = t0;
    if (r < 0.44) {
      // 2-4 syllable tweet
      const nSyl = 2 + ((rnd() * 3) | 0);
      for (let i = 0; i < nSyl; i++) {
        const dur = 0.055 + rnd() * 0.055;
        const f1 = base * (0.9 + rnd() * 0.25);
        const f2 = f1 * (1.10 + rnd() * 0.24);
        const f3 = f1 * (0.94 + rnd() * 0.10);
        osc.frequency.setValueAtTime(f1, t);
        osc.frequency.exponentialRampToValueAtTime(f2, t + dur * 0.5);
        osc.frequency.exponentialRampToValueAtTime(f3, t + dur);
        env.gain.setValueAtTime(0.0001, t);
        env.gain.exponentialRampToValueAtTime(amp, t + Math.min(0.018, dur * 0.3));
        env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        t += dur + 0.024 + rnd() * 0.035;
      }
    } else if (r < 0.74) {
      // descending/rising whistle
      const dur = 0.22 + rnd() * 0.18;
      osc.frequency.setValueAtTime(base * 1.35, t);
      osc.frequency.exponentialRampToValueAtTime(base * 1.62, t + dur * 0.3);
      osc.frequency.exponentialRampToValueAtTime(base * 0.86, t + dur);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(amp * 0.9, t + dur * 0.2);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      t += dur;
    } else {
      // quick trill
      const nSyl = 4 + ((rnd() * 4) | 0);
      const dur = 0.034 + rnd() * 0.02;
      for (let i = 0; i < nSyl; i++) {
        const f = base * (1 + i * 0.012);
        osc.frequency.setValueAtTime(f * 0.92, t);
        osc.frequency.exponentialRampToValueAtTime(f * 1.14, t + dur * 0.55);
        osc.frequency.exponentialRampToValueAtTime(f * 0.96, t + dur);
        env.gain.setValueAtTime(0.0001, t);
        env.gain.exponentialRampToValueAtTime(amp, t + 0.008);
        env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        t += dur + 0.022;
      }
    }
    osc.start(t0); osc.stop(t + 0.05);
    osc.onended = function () {
      try { osc.disconnect(); env.disconnect(); panner.disconnect(); } catch (err) {}
    };
  };

  AudioEngine.prototype.playOwl = function (amp) {
    const ctx = this.ctx;
    const t0 = ctx.currentTime + 0.04;
    const panner = makePan(ctx, (this.rnd() * 2 - 1) * 0.5);
    const env = ctx.createGain(); env.gain.value = 0;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.connect(env); env.connect(panner); panner.connect(this.n.ambBus);
    let t = t0;
    const f = 368 + this.rnd() * 30;
    for (let k = 0; k < 2; k++) {
      const dur = k === 0 ? 0.30 : 0.46;
      osc.frequency.setValueAtTime(f * (k ? 0.97 : 1.04), t);
      osc.frequency.exponentialRampToValueAtTime(f * (k ? 0.88 : 0.93), t + dur);
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(amp * (k ? 0.9 : 1), t + 0.09);
      env.gain.setValueAtTime(amp * (k ? 0.9 : 1), t + dur * 0.55);
      env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      t += dur + 0.16;
    }
    osc.start(t0); osc.stop(t + 0.08);
    osc.onended = function () {
      try { osc.disconnect(); env.disconnect(); panner.disconnect(); } catch (err) {}
    };
  };

  AudioEngine.prototype.playCricket = function (amp) {
    const ctx = this.ctx, rnd = this.rnd;
    const t0 = ctx.currentTime + 0.02;
    const panner = makePan(ctx, (rnd() * 2 - 1) * 0.9);
    const env = ctx.createGain(); env.gain.value = 0;
    const osc = ctx.createOscillator(); osc.type = 'sine';
    osc.frequency.value = 3900 + rnd() * 900;
    osc.connect(env); env.connect(panner); panner.connect(this.n.ambBus);
    const nP = 2 + ((rnd() * 3) | 0);
    const pp = 0.021 + rnd() * 0.008;
    const pd = 0.011 + rnd() * 0.005;
    let t = t0;
    for (let i = 0; i < nP; i++) {
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(amp, t + 0.004);
      env.gain.exponentialRampToValueAtTime(0.0001, t + pd);
      t += pp;
    }
    osc.start(t0); osc.stop(t + 0.04);
    osc.onended = function () {
      try { osc.disconnect(); env.disconnect(); panner.disconnect(); } catch (err) {}
    };
  };

  // oncoming car whoosh (Doppler drop + noise swell, panning left -> right)
  AudioEngine.prototype.passBy = function (tp) {
    const ctx = this.ctx, n = this.n;
    if (!ctx || !n || ctx.state !== 'running') return;
    const rnd = this.rnd;
    const t = ctx.currentTime + 0.02;
    const tpS = Math.max(0.08, tp);
    const tEnd = t + tpS + 1.25;

    const out = ctx.createGain(); out.gain.value = 0;
    const pan = makePan(ctx, -0.15);

    const oscE = ctx.createOscillator(); oscE.type = 'sawtooth';
    const f0 = 82 + rnd() * 26;
    oscE.frequency.setValueAtTime(f0 * 1.14, t);
    oscE.frequency.linearRampToValueAtTime(f0, t + tpS);
    oscE.frequency.exponentialRampToValueAtTime(f0 * 0.80, t + tpS + 0.45);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.9;
    lp.frequency.setValueAtTime(1550, t);
    lp.frequency.exponentialRampToValueAtTime(920, t + tpS);
    lp.frequency.exponentialRampToValueAtTime(380, t + tpS + 0.7);
    const eg = ctx.createGain(); eg.gain.value = 0.5;
    oscE.connect(lp); lp.connect(eg); eg.connect(out);

    const ns = ctx.createBufferSource(); ns.buffer = n.white; ns.loop = true;
    const bpF = ctx.createBiquadFilter(); bpF.type = 'bandpass'; bpF.Q.value = 0.75;
    bpF.frequency.setValueAtTime(1350, t);
    bpF.frequency.exponentialRampToValueAtTime(980, t + tpS);
    bpF.frequency.exponentialRampToValueAtTime(520, t + tpS + 0.6);
    const ng = ctx.createGain(); ng.gain.value = 1.0;
    ns.connect(bpF); bpF.connect(ng); ng.connect(out);

    out.gain.setValueAtTime(0.0001, t);
    out.gain.exponentialRampToValueAtTime(0.070, t + tpS * 0.72);
    out.gain.exponentialRampToValueAtTime(0.170, t + tpS);
    out.gain.exponentialRampToValueAtTime(0.050, t + tpS + 0.32);
    out.gain.exponentialRampToValueAtTime(0.0001, t + tpS + 1.15);
    pan.pan.setValueAtTime(-0.15, t);
    pan.pan.linearRampToValueAtTime(0.22, t + tpS);
    pan.pan.linearRampToValueAtTime(0.88, t + tpS + 0.55);
    out.connect(pan); pan.connect(n.fxSum);

    oscE.start(t); ns.start(t, rnd() * 2.0);
    oscE.stop(tEnd); ns.stop(tEnd);
    oscE.onended = function () {
      try { oscE.disconnect(); lp.disconnect(); eg.disconnect(); ns.disconnect(); bpF.disconnect(); ng.disconnect(); out.disconnect(); pan.disconnect(); } catch (err) {}
    };
  };

  // bridge expansion-joint "ka-thunk"
  AudioEngine.prototype.thump = function (strength) {
    const ctx = this.ctx, n = this.n;
    if (!ctx || !n || ctx.state !== 'running') return;
    for (let k = 0; k < 2; k++) {
      const t = ctx.currentTime + 0.012 + k * 0.085;
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(74 - k * 8, t);
      o.frequency.exponentialRampToValueAtTime(42 - k * 4, t + 0.11);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.14 * strength * (k ? 0.78 : 1), t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      o.connect(g); g.connect(n.fxSum);
      o.start(t); o.stop(t + 0.16);
      o.onended = function () { try { o.disconnect(); g.disconnect(); } catch (err) {} };

      const ns = ctx.createBufferSource(); ns.buffer = n.white;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 420; lp.Q.value = 0.7;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, t);
      ng.gain.exponentialRampToValueAtTime(0.085 * strength, t + 0.005);
      ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
      ns.connect(lp); lp.connect(ng); ng.connect(n.fxSum);
      ns.start(t, this.rnd() * 2.0); ns.stop(t + 0.08);
      ns.onended = function () { try { ns.disconnect(); lp.disconnect(); ng.disconnect(); } catch (err) {} };
    }
  };

  // thunder: rolling low rumble + optional sharp crack for a close strike.
  // `delay` lets the flash arrive first and the sound catch up afterwards.
  AudioEngine.prototype.playThunder = function (delay, strength) {
    const ctx = this.ctx, n = this.n;
    if (!ctx || !n) return;
    strength = clamp(strength === undefined ? 0.8 : strength, 0.15, 1.2);
    const rnd = this.rnd;
    const t0 = ctx.currentTime + Math.max(0.02, delay || 0);
    const dur = 2.8 + rnd() * 1.8 + strength * 0.9;
    const out = n.fxSum || n.dry;
    const self = this;

    function rumble(start, length, peak, cutoff, rate) {
      const src = ctx.createBufferSource();
      src.buffer = n.brown; src.loop = true; src.playbackRate.value = rate;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
      lp.frequency.setValueAtTime(cutoff, start);
      lp.frequency.exponentialRampToValueAtTime(70, start + length * 0.85);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, start);
      g.gain.exponentialRampToValueAtTime(peak, start + 0.05);
      g.gain.exponentialRampToValueAtTime(peak * 0.38, start + 0.28);
      g.gain.exponentialRampToValueAtTime(peak * (0.62 + 0.2 * rnd()), start + 0.58 + rnd() * 0.3);
      g.gain.exponentialRampToValueAtTime(peak * 0.22, start + length * 0.46 + rnd() * 0.25);
      g.gain.exponentialRampToValueAtTime(peak * (0.24 + 0.12 * rnd()), start + length * 0.68 + rnd() * 0.25);
      g.gain.exponentialRampToValueAtTime(0.0001, start + length);
      src.connect(lp); lp.connect(g); g.connect(out);
      src.start(start, rnd() * 2.4); src.stop(start + length + 0.2);
      src.onended = function () { try { src.disconnect(); lp.disconnect(); g.disconnect(); } catch (err) {} };
    }
    rumble(t0, dur, 0.34 * strength, 240 + 200 * strength, 0.74 + rnd() * 0.24);
    if (strength > 0.35) {
      rumble(t0 + 0.28 + rnd() * 0.2, dur * 0.72, 0.20 * strength, 180 + 130 * strength, 0.66 + rnd() * 0.2);
    }
    if (strength > 0.5) {
      // close-strike crack: broadband snap that decays quickly
      const ns = ctx.createBufferSource(); ns.buffer = n.white;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 950 + 500 * rnd(); bp.Q.value = 0.45;
      const ng = ctx.createGain();
      const tc = t0 + 0.02, pick = 0.30 * strength, tail = 0.55 + rnd() * 0.25;
      ng.gain.setValueAtTime(0.0001, tc);
      ng.gain.exponentialRampToValueAtTime(pick, tc + 0.008);
      ng.gain.exponentialRampToValueAtTime(pick * 0.18, tc + 0.12);
      ng.gain.exponentialRampToValueAtTime(0.0001, tc + tail);
      ns.connect(bp); bp.connect(ng); ng.connect(out);
      ns.start(tc, rnd() * 2.0); ns.stop(tc + tail + 0.1);
      ns.onended = function () { try { ns.disconnect(); bp.disconnect(); ng.disconnect(); } catch (err) {} };
    }
  };

  // ---------------- per-frame control --------------------------------
  AudioEngine.prototype.update = function (dt, st) {
    if (dt > 0.1) dt = 0.1;
    this.animT += dt;
    const s = st.s, rnd = this.rnd;
    const ctx = this.ctx, n = this.n;

    // ----- slow environment probes: biome, nearby water, bridges, joints
    this.slowT -= dt;
    if (this.slowT <= 0) {
      this.slowT = 0.16;
      const b = DD.Biome.at(st.wx, st.wz);
      const ws = b.snow + b.desert + b.forest + b.meadow + b.volc + b.coast + 1e-4;
      this.bT.snow = b.snow / ws; this.bT.desert = b.desert / ws; this.bT.forest = b.forest / ws;
      this.bT.meadow = b.meadow / ws; this.bT.volc = b.volc / ws; this.bT.coast = b.coast / ws;

      const W = DD.Terrain.WATER;
      const y1 = DD.Terrain.height(s, 46), y2 = DD.Terrain.height(s, -46);
      const y3 = DD.Terrain.height(s, 84), y4 = DD.Terrain.height(s, -84);
      let wk = ((W - y1) + (W - y2) + 0.7 * ((W - y3) + (W - y4))) / 8.5;
      let br = 0;
      const sites = DD.Structs.near(s, 10);
      for (let i = 0; i < sites.length; i++) {
        const site = sites[i];
        if (site.type === 'bridge' && s >= site.s0 - 2.0 && s <= site.s1 + 2.0) br = 1;
      }
      wk = clamp(Math.max(wk, br * 0.9), 0, 1);
      this.waterT = wk;
      this.bridgeT = br;
    }
    const envK = 1 - Math.exp(-dt * 0.85);
    for (const k in this.b) this.b[k] += (this.bT[k] - this.b[k]) * envK;
    this.waterK += (this.waterT - this.waterK) * (1 - Math.exp(-dt * 0.75));
    this.bridgeK += (this.bridgeT - this.bridgeK) * (1 - Math.exp(-dt * 3.0));
    const slow = 1 - Math.exp(-dt * 1.5);
    this.nightK += ((st.night || 0) - this.nightK) * slow;
    this.dayK += ((st.dayK !== undefined ? st.dayK : 1 - (st.night || 0)) - this.dayK) * slow;
    this.warmK += ((st.warm || 0) - this.warmK) * slow;

    // weather mix (rain / snow / storm / cloud / wind / fog)
    const wxIn = st.weather || {};
    const wSl = 1 - Math.exp(-dt * 1.25);
    this.rainK += ((wxIn.rain || 0) - this.rainK) * wSl;
    this.snowK += ((wxIn.snow || 0) - this.snowK) * wSl;
    this.stormK += ((wxIn.storm || 0) - this.stormK) * wSl;
    this.cloudK += ((wxIn.cloud || 0) - this.cloudK) * wSl;
    this.windK += ((wxIn.wind || 0) - this.windK) * wSl;
    this.fogK += ((wxIn.fog || 0) - this.fogK) * wSl;

    // ----- bridge expansion joints (crossed while driving forward)
    const prevS = this.prevS;
    if (prevS !== null && s > prevS && s - prevS < 12) {
      const sites = DD.Structs.near(s, 14);
      for (let i = 0; i < sites.length; i++) {
        const site = sites[i];
        if (site.type !== 'bridge') continue;
        if (prevS < site.s0 + 1.1 && s >= site.s0 + 1.1) this.thump(0.9);
        if (prevS < site.s1 - 1.1 && s >= site.s1 - 1.1) this.thump(0.75);
      }
    }
    this.prevS = s;

    // ----- oncoming traffic whoosh trigger (~34 m before meeting)
    if (st.traffic) {
      const spNow = st.speed;
      for (let i = 0; i < st.traffic.length; i++) {
        const tc = st.traffic[i];
        const rel = tc.s - s;
        const prev = tc._aRel;
        tc._aRel = rel;
        const closing = Math.max(8, spNow + tc.speed);
        if (prev === undefined) {
          if (rel > 4 && rel <= 34) this.passBy(clamp(rel / closing, 0.12, 1.2));
        } else if (prev > 34 && rel <= 34 && prev < 220) {
          this.passBy(clamp(rel / closing, 0.12, 1.2));
        }
      }
    }

    // ----- vehicle parameters
    const sp = Math.max(0, st.speed || 0);
    const boost = st.boost || 0;
    const tun = clamp(st.tunnelK || 0, 0, 1);
    const motion = clamp(sp / 2.5, 0, 1);
    const spK = clamp((sp - 4) / 44, 0, 1.15);
    const b = this.b;

    // engine: simulated 4-speed gearbox, firing frequency from rpm
    const BASES = [850, 1000, 1300, 1500];
    const SPANS = [2600, 2800, 2900, 2800];
    const UPS = [0, 12.5, 23.5, 36.0, 90.0];
    let gear = 0;
    while (gear < 3 && sp > UPS[gear + 1]) gear++;
    const gf = clamp((sp - UPS[gear]) / (UPS[gear + 1] - UPS[gear]), 0, 1);
    const load = clamp(0.30 + 0.55 * boost + clamp(st.accel || 0, -3, 4) * 0.06, 0, 1);
    const idle = sp < 1.5;
    const rpm = BASES[gear] + gf * SPANS[gear] + load * 220;
    const fT = idle ? 26 : rpm / 38;
    const cutT = idle ? 200 : clamp(210 + fT * 10 + load * 260 + boost * 430, 200, 1900);
    const engT = idle ? 0.075
      : (0.100 + 0.100 * spK + 0.058 * load + 0.070 * boost) * (1 + 0.40 * tun);
    this.engFreq += (fT - this.engFreq) * (1 - Math.exp(-dt * (fT < this.engFreq ? 9.5 : 6.5)));
    this.engCut += (cutT - this.engCut) * (1 - Math.exp(-dt * 5.0));
    this.engBus += (engT - this.engBus) * (1 - Math.exp(-dt * 6.0));

    const roadT = (0.045 + 0.50 * Math.pow(spK, 1.15)) * (1 + 0.28 * boost)
                * (1 - 0.30 * b.snow) * (1 + 0.42 * tun) * motion;
    const hissT = spK * (0.85 + 0.5 * boost) * (1 - 0.55 * b.snow) * (1 - 0.50 * tun) * motion;
    this.roadBus += (roadT - this.roadBus) * (1 - Math.exp(-dt * 5.0));
    this.roadHiss += (hissT - this.roadHiss) * (1 - Math.exp(-dt * 5.0));

    const gust = 0.72 + 0.28 * Math.sin(this.animT * 0.47 + Math.sin(this.animT * 0.19) * 2.3)
               * (0.6 + 0.4 * Math.sin(this.animT * 0.11 + 1.0));
    const windT = (0.055 + 0.56 * Math.pow(spK, 1.55)) * gust * (1 - tun)
                * (1 + 0.22 * this.bridgeK) * (1 - 0.22 * b.forest) * motion;
    const windHiT = (boost * 0.10 * gust * (1 - tun) + b.snow * 0.006) * motion;
    this.windBus += (windT - this.windBus) * (1 - Math.exp(-dt * 3.5));
    this.windHi += (windHiT - this.windHi) * (1 - Math.exp(-dt * 4.0));
    this.revGain += (tun - this.revGain) * (1 - Math.exp(-dt * 4.0));

    // ----- ambience levels
    const dry = 1 - 0.94 * tun;
    const nature = 1 - 0.85 * b.snow - 0.65 * b.volc;
    const rLife = (0.55 * b.forest + 0.75 * b.meadow + 0.30 * b.desert + 0.22 * b.coast) * Math.max(0, nature);
    // bad weather hushes birds, crickets and cicadas
    const wxMute = clamp(1.0 - (this.rainK * 0.82 + this.stormK * 0.24 + this.snowK * 0.55
                             + this.cloudK * 0.22 + this.fogK * 0.18), 0.0, 1.0);
    const nightLife = this.nightK * rLife * dry * wxMute;
    const dayLife = this.dayK * rLife * dry * wxMute;
    const birdK = dayLife * (0.78 + 0.42 * this.warmK) + this.dayK * b.snow * 0.05 * dry * wxMute;
    const owlK = this.nightK * (0.85 * b.forest + 0.55 * b.meadow) * dry * wxMute;

    // rain bed: bright hiss + soft pink body + low rumble under storms
    const rainHiT = (0.095 * this.rainK + 0.055 * this.stormK) * (0.82 + 0.18 * gust) * dry;
    const rainMidT = (0.155 * this.rainK + 0.080 * this.stormK) * (0.86 + 0.14 * gust) * dry;
    const rainLowT = (0.020 * this.rainK + 0.160 * this.stormK) * (0.72 + 0.28 * gust) * (1 - 0.55 * tun);
    const wxWindT = (0.045 * this.windK + 0.085 * this.stormK) * (0.55 + 0.45 * gust) * (1 - 0.80 * tun);
    const wGl = 1 - Math.exp(-dt * 2.6);
    this.rainHi += (rainHiT - this.rainHi) * wGl;
    this.rainMid += (rainMidT - this.rainMid) * wGl;
    this.rainLow += (rainLowT - this.rainLow) * wGl;
    this.wxWind += (wxWindT - this.wxWind) * wGl;
    const wave = Math.pow(0.5 + 0.5 * Math.sin(this.animT * 0.85 + Math.sin(this.animT * 0.23) * 1.6), 1.6);
    // coast stretches always carry the surf in and out, on top of lake/bridge proximity
    const wk = Math.min(1, this.waterK + b.coast * 0.55) * dry;

    // ----- apply to nodes
    if (ctx && n) {
      n.engOscA.frequency.value = this.engFreq;
      n.engOscB.frequency.value = this.engFreq * 2.006 + 0.7;
      n.engOscC.frequency.value = this.engFreq * 0.5;
      n.engLP.frequency.value = this.engCut;
      n.engBus.gain.value = this.engBus;

      n.roadLP.frequency.value = 300 + 600 * Math.min(spK, 1.15) + 170 * tun + 55 * Math.sin(this.animT * 0.7);
      n.roadBus.gain.value = this.roadBus;
      n.roadBPGain.gain.value = 0.14 * this.roadHiss;

      n.windBP.frequency.value = 300 + 480 * Math.min(spK, 1.15) + 140 * boost + 36 * Math.sin(this.animT * 0.9);
      n.windBus.gain.value = this.windBus;
      n.windHiGain.gain.value = this.windHi;

      n.revSend.gain.value = 1.15 * this.revGain;
      n.dry.gain.value = 1 - 0.22 * this.revGain;

      n.rustleGain.gain.value = (0.050 * b.forest + 0.032 * b.meadow + 0.016 * b.desert) * (0.55 + 0.45 * gust) * dry;
      n.cricketsGain.gain.value = 0.24 * nightLife;
      n.cicadaGain.gain.value = 0.075 * this.dayK * b.desert * dry * wxMute * (0.6 + 0.4 * Math.sin(this.animT * 0.13 + 1.0));
      n.waterGain.gain.value = wk * (0.065 + 0.105 * wave) * (1 + 0.35 * this.rainK);
      n.lapGain.gain.value = wk * (0.008 + 0.022 * Math.pow(1 - wave, 2.0));
      n.volcGain.gain.value = b.volc * (0.16 + 0.20 * (0.5 + 0.5 * Math.sin(this.animT * 0.31 + Math.sin(this.animT * 0.13) * 2.0))) * (1 - 0.5 * tun);
      n.snowGain.gain.value = b.snow * (0.04 + 0.06 * gust + 0.06 * spK) * dry;
      n.rainHiGain.gain.value = this.rainHi;
      n.rainMidGain.gain.value = this.rainMid;
      n.rainLowGain.gain.value = this.rainLow;
      n.wxWindGain.gain.value = this.wxWind;
      n.wxWindBP.frequency.value = 245 + 170 * gust + 90 * this.stormK;
    }

    // ----- scheduled ambience voices (only while the context runs)
    if (!ctx || !n || ctx.state !== 'running') return;

    if (this.animT >= this.nextBird) {
      if (birdK > 0.07) this.playBird(birdK * (0.045 + 0.045 * rnd()));
      this.nextBird = this.animT + 0.45 + rnd() * (2.8 - Math.min(1.9, birdK * 1.9));
    }
    if (this.animT >= this.nextCricket) {
      if (nightLife > 0.10) this.playCricket(0.020 + nightLife * 0.050);
      this.nextCricket = this.animT + (0.24 + rnd() * 0.85) / (0.45 + nightLife * 1.1);
    }
    if (this.animT >= this.nextOwl) {
      if (owlK > 0.30 && rnd() < 0.75) this.playOwl(0.035 + 0.030 * owlK);
      this.nextOwl = this.animT + 8 + rnd() * 12;
    }
  };

  DD.AudioEngine = AudioEngine;
})(window.DD = window.DD || {});
