/* ------------------------------------------------------------------
   renderer.js -- WebGL2 programs, buffers, render targets, draw calls
   ------------------------------------------------------------------ */
(function (DD) {
  'use strict';
  const S = DD.Shaders, SP = DD.SkyPost;

  function compile(gl, type, src, label) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(sh);
      console.error('[shader ' + label + '] ' + log);
      const lines = src.split('\n');
      const m = /ERROR: \d+:(\d+)/.exec(log || '');
      if (m) {
        const ln = parseInt(m[1], 10);
        for (let i = Math.max(0, ln - 3); i < Math.min(lines.length, ln + 2); i++) {
          console.error((i + 1) + ': ' + lines[i]);
        }
      }
      throw new Error('shader compile failed: ' + label);
    }
    return sh;
  }

  function Prog(gl, name, vsSrc, fsSrc) {
    this.name = name;
    const vs = compile(gl, gl.VERTEX_SHADER, vsSrc, name + '.vs');
    const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc, name + '.fs');
    const p = gl.createProgram();
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error('link failed ' + name + ': ' + gl.getProgramInfoLog(p));
    }
    gl.deleteShader(vs); gl.deleteShader(fs);
    this.p = p;
    this.u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      const nm = info.name.replace(/\[0\]$/, '');
      this.u[nm] = gl.getUniformLocation(p, nm);
    }
  }

  function Renderer(canvas) {
    const gl = canvas.getContext('webgl2', {
      antialias: false, alpha: false, depth: true, stencil: false,
      powerPreference: 'high-performance', preserveDrawingBuffer: false
    });
    if (!gl) throw new Error('WebGL2 not available');
    this.gl = gl;
    this.canvas = canvas;

    const floatOK = !!gl.getExtension('EXT_color_buffer_float');
    this.hdr = floatOK;
    const colorFmt = floatOK ? gl.RGBA16F : gl.RGBA8;
    const colorType = floatOK ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    this.colorFmt = colorFmt; this.colorType = colorType;

    this.prog = {
      terrain: new Prog(gl, 'terrain', S.terrainVS, S.terrainFS),
      prop: new Prog(gl, 'prop', S.propVS, S.propFS),
      car: new Prog(gl, 'car', S.carVS, S.carFS),
      road: new Prog(gl, 'road', S.roadVS, S.roadFS),
      water: new Prog(gl, 'water', S.waterVS, S.waterFS),
      sky: new Prog(gl, 'sky', SP.skyVS, SP.skyFS),
      bright: new Prog(gl, 'bright', SP.fullVS, SP.brightFS),
      blur: new Prog(gl, 'blur', SP.fullVS, SP.blurFS),
      composite: new Prog(gl, 'composite', SP.fullVS, SP.compositeFS)
    };

    // fullscreen triangle
    this.fsVAO = gl.createVertexArray();
    gl.bindVertexArray(this.fsVAO);
    const fsVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, fsVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    // water quad
    this.waterVAO = gl.createVertexArray();
    gl.bindVertexArray(this.waterVAO);
    const wVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, wVBO);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), gl.STATIC_DRAW);
    const wEBO = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wEBO);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 2, 1, 0, 3, 2]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    gl.bindVertexArray(null);

    // terrain index buffer is shared by all chunks
    this.terrainEBO = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainEBO);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, DD.TerrainSys.GRID_IDX, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);

    // static prop meshes
    this.propMeshes = {};
    const lib = DD.MeshLib;
    const builders = {
      pine: lib.makePine, broadleaf: lib.makeBroadleaf, palm: lib.makePalm,
      cactus: lib.makeCactus, rock: lib.makeRock, deadtree: lib.makeDeadTree,
      bush: lib.makeBush, post: lib.makePost, rail: lib.makeRail,
      grass: lib.makeGrass, flower: lib.makeFlower,
      tunnelSeg: lib.makeTunnelSegment, tunnelLamp: lib.makeTunnelLamp,
      portal: lib.makePortal, bridgeDeck: lib.makeBridgeDeck,
      bridgePier: lib.makeBridgePier, abutment: lib.makeAbutment,
      lampPost: lib.makeLampPost, lampOrb: lib.makeLampOrb,
      bldTower: lib.makeBldTower, bldOffice: lib.makeBldOffice,
      bldMid: lib.makeBldMid, bldLow: lib.makeBldLow,
      bldPad: lib.makeCitySlab, cityWalk: lib.makeCitySlab
    };
    for (const type in builders) this.propMeshes[type] = this.makeStaticMesh(builders[type]());

    this.carBody = this.makeStaticMesh(lib.makeCarBody());
    this.carWheel = this.makeStaticMesh(lib.makeWheel());
    this.carBodyHi = this.makeStaticMesh(lib.makePlayerCar());
    this.carWheelHi = this.makeStaticMesh(lib.makePlayerWheel());

    // road dynamic buffers (sized for two branch ribbons inside forks)
    const maxVerts = DD.TerrainSys.ROAD_CAP_VERTS;
    this.roadVAO = gl.createVertexArray();
    gl.bindVertexArray(this.roadVAO);
    this.roadVBO = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.roadVBO);
    gl.bufferData(gl.ARRAY_BUFFER, maxVerts * 40, gl.DYNAMIC_DRAW);
    this.roadEBO = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.roadEBO);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, DD.TerrainSys.ROAD_CAP_INDEX * 2, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 40, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 40, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 40, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 40, 28);
    gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 1, gl.FLOAT, false, 40, 32);
    gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 1, gl.FLOAT, false, 40, 36);
    gl.bindVertexArray(null);

    this.targets = null;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
    gl.frontFace(gl.CCW);
    gl.disable(gl.BLEND);
  }

  Renderer.prototype.makeStaticMesh = function (built) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, built.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 24);
    const ebo = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, built.index, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao: vao, count: built.index.length, vbo: vbo, ebo: ebo };
  };

  // ---------------- render targets -----------------------------------
  Renderer.prototype.setSize = function (w, h) {
    if (this.targets && this.targets.w === w && this.targets.h === h) return;
    const gl = this.gl;
    if (this.targets) this.freeTargets();
    const fmt = this.colorFmt, type = this.colorType;

    function texture(tw, th) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, fmt, tw, th, 0, gl.RGBA, type, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return t;
    }
    function target(tw, th, withDepth) {
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      const tex = texture(tw, th);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      let rb = null;
      if (withDepth) {
        rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, tw, th);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      }
      return { fbo: fbo, tex: tex, rb: rb };
    }

    const scene = target(w, h, true);
    const bw = Math.max(1, Math.floor(w / 2)), bh = Math.max(1, Math.floor(h / 2));
    const bloomA = target(bw, bh, false);
    const bloomB = target(bw, bh, false);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.targets = { w: w, h: h, bw: bw, bh: bh, scene: scene, bloomA: bloomA, bloomB: bloomB };
  };

  Renderer.prototype.freeTargets = function () {
    const gl = this.gl, t = this.targets;
    if (!t) return;
    for (const k of ['scene', 'bloomA', 'bloomB']) {
      gl.deleteFramebuffer(t[k].fbo);
      gl.deleteTexture(t[k].tex);
      if (t[k].rb) gl.deleteRenderbuffer(t[k].rb);
    }
    this.targets = null;
  };

  // ---------------- chunks -------------------------------------------
  Renderer.prototype.createChunk = function (chunk) {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, chunk.data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.terrainEBO);
    gl.bindVertexArray(null);

    const groups = [];
    for (const g of chunk.groups) {
      const mesh = this.propMeshes[g.type];
      if (!mesh) continue;
      const gvao = gl.createVertexArray();
      gl.bindVertexArray(gvao);
      // mesh attributes
      gl.bindBuffer(gl.ARRAY_BUFFER, this.meshVBO(mesh));
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, 24);
      // instance attributes
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ARRAY_BUFFER, g.data, gl.STATIC_DRAW);
      for (let k = 0; k < 4; k++) {
        const loc = 4 + k;
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 80, k * 16);
        gl.vertexAttribDivisor(loc, 1);
      }
      gl.enableVertexAttribArray(8);
      gl.vertexAttribPointer(8, 4, gl.FLOAT, false, 80, 64);
      gl.vertexAttribDivisor(8, 1);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.meshEBO(mesh));
      gl.bindVertexArray(null);
      groups.push({ vao: gvao, ibo: ibo, mesh: mesh, count: g.count });
    }
    return { terrainVAO: vao, terrainVBO: vbo, groups: groups };
  };

  Renderer.prototype.meshVBO = function (mesh) { return mesh.vbo; };
  Renderer.prototype.meshEBO = function (mesh) { return mesh.ebo; };

  Renderer.prototype.freeChunk = function (g) {
    const gl = this.gl;
    gl.deleteVertexArray(g.terrainVAO);
    gl.deleteBuffer(g.terrainVBO);
    for (const gr of g.groups) {
      gl.deleteVertexArray(gr.vao);
      gl.deleteBuffer(gr.ibo);
    }
  };

  // ---------------- uniforms / frame ---------------------------------
  Renderer.prototype.setCommon = function (p, st) {
    const gl = this.gl, u = p.u;
    if (u.uViewProj) gl.uniformMatrix4fv(u.uViewProj, false, st.viewProj);
    if (u.uCamPos) gl.uniform3f(u.uCamPos, st.camPos.x, st.camPos.y, st.camPos.z);
    if (u.uLightDir) gl.uniform3f(u.uLightDir, st.lightDir.x, st.lightDir.y, st.lightDir.z);
    if (u.uSunColor) gl.uniform3f(u.uSunColor, st.sunColor[0], st.sunColor[1], st.sunColor[2]);
    if (u.uAmbSky) gl.uniform3f(u.uAmbSky, st.ambSky[0], st.ambSky[1], st.ambSky[2]);
    if (u.uAmbGround) gl.uniform3f(u.uAmbGround, st.ambGround[0], st.ambGround[1], st.ambGround[2]);
    if (u.uFogColor) gl.uniform3f(u.uFogColor, st.fog[0], st.fog[1], st.fog[2]);
    if (u.uZenith) gl.uniform3f(u.uZenith, st.zenith[0], st.zenith[1], st.zenith[2]);
    if (u.uFogDensity) gl.uniform1f(u.uFogDensity, st.fogDensity);
    if (u.uTime) gl.uniform1f(u.uTime, st.time);
    if (u.uNight) gl.uniform1f(u.uNight, st.night);
    // weather uniforms (ignored by programs that do not declare them)
    if (u.uWet) gl.uniform1f(u.uWet, st.wet || 0);
    if (u.uSnowCover) gl.uniform1f(u.uSnowCover, st.snowCover || 0);
    if (u.uRainAmt) gl.uniform1f(u.uRainAmt, st.rain || 0);
    if (u.uLights) gl.uniform1f(u.uLights, st.lights === undefined ? st.night : st.lights);
    if (u.uOvercast) gl.uniform1f(u.uOvercast, st.overcast || 0);
  };

  Renderer.prototype.beginFrame = function (st) {
    const gl = this.gl, t = this.targets;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.CULL_FACE);
    gl.depthMask(true);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.scene.fbo);
    gl.viewport(0, 0, t.w, t.h);
    gl.clearColor(st.clearColor[0], st.clearColor[1], st.clearColor[2], 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    this.st = st;
  };

  Renderer.prototype.drawSky = function () {
    const gl = this.gl, st = this.st, p = this.prog.sky;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.useProgram(p.p);
    gl.uniform3f(p.u.uRight, st.right.x, st.right.y, st.right.z);
    gl.uniform3f(p.u.uUp, st.up.x, st.up.y, st.up.z);
    gl.uniform3f(p.u.uFwd, st.fwd.x, st.fwd.y, st.fwd.z);
    gl.uniform1f(p.u.uTanHalf, st.tanHalf);
    gl.uniform1f(p.u.uAspect, st.aspect);
    gl.uniform3f(p.u.uMoonDir, st.moonDir.x, st.moonDir.y, st.moonDir.z);
    gl.uniform1f(p.u.uSunGlow, st.sunGlow);
    gl.uniform1f(p.u.uCloud, st.cloud);
    gl.uniform3f(p.u.uZenith, st.zenith[0], st.zenith[1], st.zenith[2]);
    gl.uniform3f(p.u.uAmbCloud, st.ambSky[0], st.ambSky[1], st.ambSky[2]);
    gl.uniform3f(p.u.uSunDir, st.sunDir.x, st.sunDir.y, st.sunDir.z);
    if (p.u.uGray) gl.uniform1f(p.u.uGray, st.overcast || 0);
    if (p.u.uStorm) gl.uniform1f(p.u.uStorm, st.storm || 0);
    if (p.u.uFlash) gl.uniform1f(p.u.uFlash, st.flash || 0);
    this.setCommon(p, st);
    gl.bindVertexArray(this.fsVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.enable(gl.CULL_FACE);
  };

  Renderer.prototype.drawTerrain = function (g) {
    const gl = this.gl, p = this.prog.terrain;
    gl.useProgram(p.p);
    this.setCommon(p, this.st);
    gl.bindVertexArray(g.terrainVAO);
    gl.drawElements(gl.TRIANGLES, DD.TerrainSys.GRID_IDX.length, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  };

  Renderer.prototype.drawChunkProps = function (g) {
    const gl = this.gl, p = this.prog.prop;
    if (!g.groups.length) return;
    gl.useProgram(p.p);
    this.setCommon(p, this.st);
    for (const gr of g.groups) {
      gl.bindVertexArray(gr.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, gr.mesh.count, gl.UNSIGNED_SHORT, 0, gr.count);
    }
    gl.bindVertexArray(null);
  };

  Renderer.prototype.drawRoad = function (road) {
    const gl = this.gl, p = this.prog.road;
    gl.bindVertexArray(this.roadVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.roadVBO);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, road.data);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.roadEBO);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, road.index);
    gl.useProgram(p.p);
    this.setCommon(p, this.st);
    if (p.u.uCarPos) gl.uniform3f(p.u.uCarPos, this.st.carPos.x, this.st.carPos.y, this.st.carPos.z);
    if (p.u.uCarFwd) gl.uniform3f(p.u.uCarFwd, this.st.carFwd.x, 0, this.st.carFwd.z);
    const ts = this.st.tunnels || [];
    for (let i = 0; i < 2; i++) {
      const tn = ts[i] || [-99999, -99998];
      const loc = i === 0 ? p.u.uTunnelA : p.u.uTunnelB;
      if (loc) gl.uniform4f(loc, tn[0], tn[1], 0, 0);
    }
    const c2 = this.st.car2;
    if (p.u.uCar2Pos) gl.uniform3f(p.u.uCar2Pos, c2 ? c2.pos.x : 0, c2 ? c2.pos.y : -9999, c2 ? c2.pos.z : 0);
    if (p.u.uCar2Fwd) gl.uniform3f(p.u.uCar2Fwd, c2 ? c2.fwd.x : 0, 0, c2 ? c2.fwd.z : -1);
    if (p.u.uCar2On) gl.uniform1f(p.u.uCar2On, c2 ? 1 : 0);
    gl.drawElements(gl.TRIANGLES, road.count, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  };

  Renderer.prototype.drawWater = function (camX, camZ) {
    const gl = this.gl, p = this.prog.water, st = this.st;
    gl.useProgram(p.p);
    this.setCommon(p, st);
    gl.uniform2f(p.u.uOffset, camX, camZ);
    gl.bindVertexArray(this.waterVAO);
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  };

  Renderer.prototype.drawCar = function (car, st) {
    const gl = this.gl, p = this.prog.car;
    gl.useProgram(p.p);
    this.setCommon(p, st);
    gl.uniform3f(p.u.uPaint, car.paint[0], car.paint[1], car.paint[2]);
    gl.uniform1f(p.u.uBrake, car.brake);
    if (p.u.uTunnel) gl.uniform1f(p.u.uTunnel, car.tunnel || 0);

    gl.uniformMatrix4fv(p.u.uModel, false, car.bodyMat);
    gl.bindVertexArray(this.carBodyHi.vao);
    gl.drawElements(gl.TRIANGLES, this.carBodyHi.count, gl.UNSIGNED_SHORT, 0);

    gl.bindVertexArray(this.carWheelHi.vao);
    for (let i = 0; i < car.wheels.length; i++) {
      gl.uniformMatrix4fv(p.u.uModel, false, car.wheels[i]);
      gl.drawElements(gl.TRIANGLES, this.carWheelHi.count, gl.UNSIGNED_SHORT, 0);
    }
    gl.bindVertexArray(null);
  };

  Renderer.prototype.drawTraffic = function (cars, st) {
    if (!cars || !cars.length) return;
    const gl = this.gl, p = this.prog.car;
    gl.useProgram(p.p);
    this.setCommon(p, st);
    for (let k = 0; k < cars.length; k++) {
      const c = cars[k];
      gl.uniform3f(p.u.uPaint, c.paint[0], c.paint[1], c.paint[2]);
      gl.uniform1f(p.u.uBrake, c.brake || 0);
      if (p.u.uTunnel) gl.uniform1f(p.u.uTunnel, c.tunnel || 0);
      gl.uniformMatrix4fv(p.u.uModel, false, c.bodyMat);
      gl.bindVertexArray(this.carBody.vao);
      gl.drawElements(gl.TRIANGLES, this.carBody.count, gl.UNSIGNED_SHORT, 0);
      gl.bindVertexArray(this.carWheel.vao);
      for (let i = 0; i < c.wheels.length; i++) {
        gl.uniformMatrix4fv(p.u.uModel, false, c.wheels[i]);
        gl.drawElements(gl.TRIANGLES, this.carWheel.count, gl.UNSIGNED_SHORT, 0);
      }
    }
    gl.bindVertexArray(null);
  };

  // ---------------- post ---------------------------------------------
  Renderer.prototype.endFrame = function (post) {
    const gl = this.gl, t = this.targets, P = this.prog;

    // ---- bright pass -> bloomA
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.disable(gl.CULL_FACE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.bloomA.fbo);
    gl.viewport(0, 0, t.bw, t.bh);
    gl.useProgram(P.bright.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.scene.tex);
    gl.uniform1i(P.bright.u.uTex, 0);
    gl.uniform2f(P.bright.u.uTexel, 1 / t.bw, 1 / t.bh);
    gl.uniform1f(P.bright.u.uThreshold, post.threshold);
    gl.bindVertexArray(this.fsVAO);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- blur H: bloomA -> bloomB
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.bloomB.fbo);
    gl.useProgram(P.blur.p);
    gl.uniform1i(P.blur.u.uTex, 0);
    gl.bindTexture(gl.TEXTURE_2D, t.bloomA.tex);
    gl.uniform2f(P.blur.u.uDir, 1.25 / t.bw, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- blur V: bloomB -> bloomA (wider radius)
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.bloomA.fbo);
    gl.bindTexture(gl.TEXTURE_2D, t.bloomB.tex);
    gl.uniform2f(P.blur.u.uDir, 0, 1.9 / t.bh);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // ---- composite -> canvas
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, t.w, t.h);
    gl.useProgram(P.composite.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.scene.tex);
    gl.uniform1i(P.composite.u.uScene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, t.bloomA.tex);
    gl.uniform1i(P.composite.u.uBloom, 1);
    gl.uniform2f(P.composite.u.uTexel, 1 / t.bw, 1 / t.bh);
    gl.uniform1f(P.composite.u.uBloomAmt, post.bloom);
    gl.uniform1f(P.composite.u.uExposure, post.exposure);
    gl.uniform1f(P.composite.u.uTime, post.time);
    gl.uniform1f(P.composite.u.uSpeedBlur, post.speedBlur);
    gl.uniform1f(P.composite.u.uVignette, post.vignette);
    // weather overlays
    const uc = P.composite.u;
    if (uc.uAspect) gl.uniform1f(uc.uAspect, t.w / t.h);
    if (uc.uRainAmt) gl.uniform1f(uc.uRainAmt, post.rain || 0);
    if (uc.uSnowAmt) gl.uniform1f(uc.uSnowAmt, post.snow || 0);
    if (uc.uFogAmt) gl.uniform1f(uc.uFogAmt, post.mist || 0);
    if (uc.uFlash) gl.uniform1f(uc.uFlash, post.flash || 0);
    if (uc.uShelter) gl.uniform1f(uc.uShelter, post.shelter || 0);
    const rt = post.rainTint || [0.78, 0.85, 0.94], stn = post.snowTint || [0.96, 0.98, 1.0];
    const mc = post.mistColor || [0.55, 0.60, 0.65];
    if (uc.uRainTint) gl.uniform3f(uc.uRainTint, rt[0], rt[1], rt[2]);
    if (uc.uSnowTint) gl.uniform3f(uc.uSnowTint, stn[0], stn[1], stn[2]);
    if (uc.uMistColor) gl.uniform3f(uc.uMistColor, mc[0], mc[1], mc[2]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
  };

  DD.Renderer = Renderer;
})(window.DD = window.DD || {});
