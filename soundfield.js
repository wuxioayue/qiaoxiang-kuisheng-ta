/* 侨乡葵声塔 · 声景读谱
 * 三层机制：声景触发 / 建筑读谱 / 音画耦合（见 GLOSSARY.md）
 * 浏览器安全策略：AudioContext 仅在用户手势内创建与恢复，绝无自动播放。
 */
(function () {
  "use strict";

  var field = document.getElementById("field");
  var ctx = field.getContext("2d");
  var specCanvas = document.getElementById("spectrum");
  var specCtx = specCanvas.getContext("2d");
  var waveCanvas = document.getElementById("waveform");
  var waveCtx = waveCanvas.getContext("2d");
  var statusLed = document.getElementById("statusLed");
  var statusText = document.getElementById("statusText");
  var dbText = document.getElementById("dbText");
  var hzText = document.getElementById("hzText");
  var modeText = document.getElementById("modeText");

  var SOURCES = {
    sketch: "/static/img/sketch.png",
    tower: "/static/img/tower.png"
  };
  var MATERIALS = [
    { id: "leaf",  zh: "葵叶",   inst: "竖琴",   color: [214, 190, 138] },
    { id: "metal", zh: "金属环", inst: "钟",     color: [232, 214, 166] },
    { id: "rope",  zh: "麻绳",   inst: "木琴",   color: [186, 156, 116] },
    { id: "tower", zh: "楼阁塔", inst: "管风琴", color: [206, 164, 106] },
    { id: "arch",  zh: "骑楼拱", inst: "弦乐",   color: [164, 152, 132] },
    { id: "sand",  zh: "沙地",   inst: "低音",   color: [148, 118, 82]  },
    { id: "sky",   zh: "留白",   inst: "轻弦",   color: [120, 132, 128] }
  ];
  var MAT_BY_ID = {};
  MATERIALS.forEach(function (m) { MAT_BY_ID[m.id] = m; });

  var DIMENSIONS = {
    nature:  { zh: "自然", root: 62, scale: [0, 2, 4, 7, 9], tint: [176, 198, 156], weight: { leaf: 1.5, sky: 1.4, sand: 0.8 } },
    life:    { zh: "生活", root: 67, scale: [0, 2, 5, 7, 9], tint: [222, 186, 128], weight: { arch: 1.5, rope: 1.3 } },
    culture: { zh: "文化", root: 60, scale: [0, 2, 4, 7, 11], tint: [214, 170, 112], weight: { tower: 1.5, metal: 1.4 } },
    build:   { zh: "建筑", root: 57, scale: [0, 3, 5, 7, 10], tint: [208, 178, 128], weight: { tower: 1.4, arch: 1.4, sand: 1.2 } },
    history: { zh: "历史", root: 53, scale: [0, 2, 3, 7, 8], tint: [186, 146, 102], weight: { sand: 1.6, metal: 1.3, tower: 1.2 } }
  };

  var state = {
    source: "sketch",
    reading: "horizontal",
    bpm: 72,
    density: 14,
    dimension: "culture",
    scoring: false,
    enabled: {},
    particles: [],
    pressureActive: false,
    pressureLevel: 0,
    glow: 0,
    phase: 0,
    fps: 0
  };
  MATERIALS.forEach(function (m) { state.enabled[m.id] = true; });

  /* ---------- 音频引擎（Web Audio API 实时合成） ---------- */
  var audio = null;
  var analyser = null;
  var mediaDest = null;
  var freqData = null;
  var timeData = null;
  var fieldBuffer = null;
  var reverb = null;

  function makeImpulse(ac, seconds, decay) {
    var len = Math.floor(ac.sampleRate * seconds);
    var buf = ac.createBuffer(2, len, ac.sampleRate);
    for (var c = 0; c < 2; c++) {
      var d = buf.getChannelData(c);
      for (var i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
      }
    }
    return buf;
  }

  function ensureAudio() {
    if (audio) {
      if (audio.state === "suspended") audio.resume();
      return audio;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    audio = new AC();
    var master = audio.createGain();
    master.gain.value = 0.72;

    analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.78;
    freqData = new Uint8Array(analyser.frequencyBinCount);
    timeData = new Uint8Array(analyser.fftSize);

    reverb = audio.createConvolver();
    reverb.buffer = makeImpulse(audio, 1.35, 2.6);
    var wet = audio.createGain();
    wet.gain.value = 0.26;

    mediaDest = audio.createMediaStreamDestination();
    master.connect(analyser);
    analyser.connect(audio.destination);
    analyser.connect(mediaDest);
    master.connect(reverb);
    reverb.connect(wet);
    wet.connect(analyser);

    audio._master = master;
    // 预解码实物原声（仅加载，不播放）
    fetch("/static/audio/0001.wav").then(function (r) { return r.arrayBuffer(); })
      .then(function (b) { return audio.decodeAudioData(b); })
      .then(function (buf) { fieldBuffer = buf; })
      .catch(function () {});
    return audio;
  }

  function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

  function noteFromPosition(ny) {
    var dim = DIMENSIONS[state.dimension];
    var idx = Math.min(10, Math.max(0, Math.floor((1 - ny) * 11)));
    var oct = Math.floor(idx / dim.scale.length);
    var semi = dim.scale[idx % dim.scale.length];
    return dim.root + oct * 12 + semi;
  }

  function playMaterial(id, ny, vel) {
    if (!state.enabled[id]) return;
    var ac = ensureAudio();
    if (!ac || ac.state !== "running") return;
    var now = ac.currentTime;
    var midi = noteFromPosition(ny);
    if (id === "sand") midi -= 12;
    var f = midiToFreq(midi);
    var dim = DIMENSIONS[state.dimension];
    var w = (dim.weight && dim.weight[id]) || 1;
    var g = (vel || 0.55) * 0.16 * w;
    var out = ac.createGain();
    out.connect(ac._master);

    function env(peak, attack, decay) {
      out.gain.setValueAtTime(0.0001, now);
      out.gain.linearRampToValueAtTime(peak, now + attack);
      out.gain.exponentialRampToValueAtTime(0.0001, now + attack + decay);
    }

    if (id === "leaf") {                       // 竖琴拨弦
      env(g, 0.006, 1.15);
      [1, 2, 3].forEach(function (h, i) {
        var o = ac.createOscillator();
        o.type = i === 0 ? "triangle" : "sine";
        o.frequency.value = f * h;
        var hg = ac.createGain(); hg.gain.value = 1 / (i + 1.4);
        o.connect(hg); hg.connect(out);
        o.start(now); o.stop(now + 1.3);
      });
    } else if (id === "metal") {               // FM 钟
      env(g * 0.85, 0.003, 1.75);
      var car = ac.createOscillator(), mod = ac.createOscillator();
      var mg = ac.createGain();
      car.frequency.value = f * 2; mod.frequency.value = f * 2 * 2.76;
      mg.gain.setValueAtTime(f * 3.2, now);
      mg.gain.exponentialRampToValueAtTime(1, now + 0.9);
      mod.connect(mg); mg.connect(car.frequency);
      car.connect(out);
      car.start(now); mod.start(now);
      car.stop(now + 1.9); mod.stop(now + 1.9);
    } else if (id === "rope") {                // 木琴
      env(g * 0.9, 0.003, 0.42);
      var o1 = ac.createOscillator(); o1.type = "sine"; o1.frequency.value = f;
      var o2 = ac.createOscillator(); o2.type = "sine"; o2.frequency.value = f * 3.98;
      var g2 = ac.createGain(); g2.gain.value = 0.22;
      o1.connect(out); o2.connect(g2); g2.connect(out);
      o1.start(now); o2.start(now); o1.stop(now + 0.5); o2.stop(now + 0.5);
    } else if (id === "tower") {               // 管风琴
      env(g * 0.6, 0.07, 1.35);
      [1, 2, 4].forEach(function (h) {
        var o = ac.createOscillator(); o.type = "triangle"; o.frequency.value = f * h;
        var hg = ac.createGain(); hg.gain.value = 1 / h;
        o.connect(hg); hg.connect(out);
        o.start(now); o.stop(now + 1.5);
      });
    } else if (id === "arch") {                // 弦乐垫
      env(g * 0.5, 0.16, 1.25);
      var lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1100;
      lp.connect(out);
      [-4, 4].forEach(function (det) {
        var o = ac.createOscillator(); o.type = "sawtooth";
        o.frequency.value = f; o.detune.value = det;
        o.connect(lp); o.start(now); o.stop(now + 1.5);
      });
    } else if (id === "sand") {                // 低音
      env(g * 0.8, 0.01, 0.75);
      var ob = ac.createOscillator(); ob.type = "sine"; ob.frequency.value = f;
      ob.connect(out); ob.start(now); ob.stop(now + 0.85);
    } else {                                   // 留白
      env(g * 0.28, 0.2, 1.5);
      var os = ac.createOscillator(); os.type = "sine"; os.frequency.value = f * 2;
      os.connect(out); os.start(now); os.stop(now + 1.8);
    }
  }

  /* 声景触发：实物原声 0001.wav + 压力响应 */
  function triggerSoundscape(clientX, clientY) {
    var ac = ensureAudio();
    state.pressureActive = true;
    state.pressureLevel = 1;
    state.glow = 1;
    statusLed.classList.add("live");
    statusText.textContent = "FSR402 已触发 · 葵叶风声与海浪声播放中";
    setLed("PRESSURE TRIGGER · 0001.WAV");

    // 沙地粒子脉冲
    state.particles.forEach(function (p) {
      if (p.material === "sand" || p.ny > 0.74) p.energy = Math.min(1, p.energy + 0.9);
    });
    playMaterial("sand", 0.9, 1.0);

    if (fieldBuffer) {
      var src = ac.createBufferSource();
      src.buffer = fieldBuffer;
      var lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 4200;
      var vol = ac.createGain(); vol.gain.value = 0.9;
      src.connect(lp); lp.connect(vol); vol.connect(ac._master);
      src.onended = function () {
        state.pressureActive = false;
        state.glow = 0.18;
        statusLed.classList.toggle("live", state.scoring);
        statusText.textContent = state.scoring ? "建筑读谱进行中" : "触碰沙地触发原声 · 点击建筑演奏";
        setLed("READY");
      };
      src.start();
    } else {
      setTimeout(function () {
        state.pressureActive = false;
        state.glow = 0.18;
        statusLed.classList.toggle("live", state.scoring);
        statusText.textContent = state.scoring ? "建筑读谱进行中" : "触碰沙地触发原声 · 点击建筑演奏";
      }, 8400);
    }
  }

  /* ---------- 源图采样 → 建筑粒子点云 ---------- */
  function materialAt(nx, ny, r, g, b) {
    if (ny > 0.81) return "sand";
    if (ny < 0.34) return "leaf";
    if (ny < 0.58) {
      if (Math.abs(nx - 0.5) < 0.065) return "rope";
      if (r > 175 && g > 150 && b > 100 && (r - b) > 48) return "metal";
      return "leaf";
    }
    if (Math.abs(nx - 0.5) < 0.085) return "tower";
    if (Math.abs(nx - 0.5) > 0.20 && ny < 0.78) return "tower";
    if (ny > 0.76) return "sand";
    return "arch";
  }

  function sampleSource(key) {
    var img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = function () {
      var SW = 480, SH = 270;
      var off = document.createElement("canvas");
      off.width = SW; off.height = SH;
      var oc = off.getContext("2d");
      // 两种线稿均按 contain 完整适配，保留塔顶、葵叶与沙地
      var ir = img.width / img.height, cr = SW / SH;
      var dw, dh, dx, dy;
      if (ir > cr) { dw = SW; dh = SW / ir; dx = 0; dy = (SH - dh) / 2; }
      else { dh = SH; dw = SH * ir; dx = (SW - dw) / 2; dy = 0; }
      oc.drawImage(img, dx, dy, dw, dh);
      var data = oc.getImageData(0, 0, SW, SH).data;
      var pts = [];
      var step = 1;
      for (var y = 0; y < SH; y += step) {
        for (var x = 0; x < SW; x += step) {
          var i = (y * SW + x) * 4;
          var r = data[i], g = data[i + 1], b = data[i + 2];
          var lum = 0.299 * r + 0.587 * g + 0.114 * b;
          var nx = x / SW, ny = y / SH;
          var keep = false;
          // 画稿内相对坐标 u,v，用于材质分区与画稿裁边
          var u = (nx - dx / SW) / (dw / SW);
          var v = (ny - dy / SH) / (dh / SH);
          if (key === "sketch") {
            // 线稿临摹图：白底黑线，裁掉图框外的标题与标注文字
            keep = u > 0.10 && u < 0.90 && v > 0.09 && v < 0.93 && lum < 204;
          } else {
            keep = u > 0.05 && u < 0.95 && v > 0.05 && v < 0.95 && lum < 180;
          }
          if (!keep) continue;
          var mu = u, mv = v;
          var mat = materialAt(mu, mv, r, g, b);
          pts.push({
            nx: nx, ny: ny,
            material: mat,
            lum: lum,
            energy: 0,
            phase: Math.random() * Math.PI * 2,
            size: 1.05 + Math.random() * 0.9
          });
        }
      }
      // 控制上限，均匀抽稀
      if (pts.length > 5600) {
        var stride = pts.length / 5600;
        var reduced = [];
        for (var k = 0; k < 5600; k++) reduced.push(pts[Math.floor(k * stride)]);
        pts = reduced;
      }
      state.particles = pts;
      document.getElementById("particleCount").textContent = pts.length;
    };
    img.src = SOURCES[key];
  }

  /* ---------- 读法引擎 ---------- */
  var stepAcc = 0;
  var readProgress = 0;
  var lastTs = 0;

  function emitAt(progress) {
    var chosen = [];
    for (var i = 0; i < state.particles.length; i++) {
      var p = state.particles[i];
      var d;
      if (state.reading === "horizontal") {
        d = Math.abs(p.ny - (1 - progress));
      } else if (state.reading === "vertical") {
        d = Math.abs(p.nx - progress);
      } else {
        var ang = Math.atan2(p.ny - 0.60, p.nx - 0.50);
        var target = progress * Math.PI * 2 - Math.PI;
        d = Math.abs(Math.atan2(Math.sin(ang - target), Math.cos(ang - target))) / Math.PI;
      }
      if (d < 0.06) chosen.push({ p: p, d: d });
    }
    chosen.sort(function (a, b) { return a.d - b.d; });
    var n = Math.min(state.density, chosen.length);
    for (var j = 0; j < n; j++) {
      var item = chosen[Math.floor(Math.random() * Math.min(n, 12))];
      item.p.energy = 1;
      playMaterial(item.p.material, item.p.ny, 0.32 + Math.random() * 0.28);
    }
  }

  function updateReading(dt) {
    if (!state.scoring) return;
    var beat = 60 / state.bpm;
    stepAcc += dt;
    if (stepAcc >= beat) {
      stepAcc -= beat;
      readProgress = (readProgress + 1 / 32) % 1;
      emitAt(readProgress);
    }
  }

  /* ---------- 渲染：音画耦合 ---------- */
  function resize() {
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var rect = field.getBoundingClientRect();
    field.width = Math.max(640, Math.floor(rect.width * dpr));
    field.height = Math.max(360, Math.floor(rect.height * dpr));
    specCanvas.width = 264; specCanvas.height = 80;
    waveCanvas.width = Math.max(640, Math.floor(waveCanvas.clientWidth * dpr));
    waveCanvas.height = 108;
  }

  function render(ts) {
    field.dataset.audioState = audio ? audio.state : "idle";
    field.dataset.peak = freqData ? Math.max.apply(null, Array.prototype.slice.call(freqData.slice(0, 120))) : 0;
    var dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
    lastTs = ts;
    state.phase += dt;
    updateReading(dt);

    var W = field.width, H = field.height;
    ctx.fillStyle = "rgba(6, 6, 8, 0.34)";
    ctx.fillRect(0, 0, W, H);

    var low = 0, mid = 0, high = 0;
    if (analyser) {
      analyser.getByteFrequencyData(freqData);
      analyser.getByteTimeDomainData(timeData);
      for (var b = 0; b < 10; b++) low += freqData[b];
      for (var b2 = 10; b2 < 60; b2++) mid += freqData[b2];
      for (var b3 = 60; b3 < 180; b3++) high += freqData[b3];
      low /= 10 * 255; mid /= 50 * 255; high /= 120 * 255;
    }

    var dim = DIMENSIONS[state.dimension];
    var tint = dim.tint;
    // 按压暖光
    if (state.glow > 0.01) {
      var gr = ctx.createRadialGradient(W * 0.5, H * 0.52, 0, W * 0.5, H * 0.52, W * 0.44);
      gr.addColorStop(0, "rgba(232, 184, 112, " + (0.30 * state.glow).toFixed(3) + ")");
      gr.addColorStop(0.55, "rgba(190, 138, 74, " + (0.10 * state.glow).toFixed(3) + ")");
      gr.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, W, H);
      state.glow *= Math.pow(0.45, dt);
    }

    var pts = state.particles;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      p.energy *= Math.pow(0.12, dt);
      var band = (p.material === "sand") ? low :
                 (p.material === "leaf" || p.material === "metal") ? high : mid;
      var sway = (p.material === "leaf" || p.material === "metal") ? 1 : 0.35;
      var ox = Math.sin(state.phase * 2.1 + p.phase) * (2 + band * 13) * sway;
      var oy = Math.cos(state.phase * 1.6 + p.phase) * (1.5 + band * 7) * sway;
      var x = p.nx * W + ox, y = p.ny * H + oy;
      var alpha = Math.min(1, 0.40 + (255 - p.lum) / 320 + p.energy * 0.95 + band * 0.45);
      var cr = Math.min(255, Math.round(tint[0] * 0.72 + 52 * p.energy + band * 30));
      var cg = Math.min(255, Math.round(tint[1] * 0.72 + 40 * p.energy + band * 22));
      var cb = Math.min(255, Math.round(tint[2] * 0.68 + 22 * p.energy + band * 12));
      ctx.fillStyle = "rgba(" + cr + "," + cg + "," + cb + "," + alpha.toFixed(3) + ")";
      var s = p.size * (1 + p.energy * 1.7 + band * 0.6) * (W / 1100);
      ctx.fillRect(x, y, Math.max(1.1, s), Math.max(1.1, s));
      if (p.energy > 0.55) {
        ctx.fillStyle = "rgba(245, 214, 156, " + ((p.energy - 0.55) * 0.28).toFixed(3) + ")";
        ctx.beginPath(); ctx.arc(x, y, s * 3.4, 0, Math.PI * 2); ctx.fill();
      }
    }

    // 读法扫描指示
    if (state.scoring) {
      ctx.strokeStyle = "rgba(214, 178, 124, 0.32)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (state.reading === "horizontal") {
        var yy = (1 - readProgress) * H;
        ctx.moveTo(0, yy); ctx.lineTo(W, yy);
      } else if (state.reading === "vertical") {
        var xx = readProgress * W;
        ctx.moveTo(xx, 0); ctx.lineTo(xx, H);
      } else {
        var ang = readProgress * Math.PI * 2 - Math.PI;
        ctx.arc(W * 0.5, H * 0.60, W * 0.24, ang - 0.35, ang + 0.35);
      }
      ctx.stroke();
    }

    drawSpectrum(low, mid, high);
    drawWaveform();
    if (recState.active) drawRecordFrame();
    requestAnimationFrame(render);
  }

  function drawSpectrum(low, mid, high) {
    var w = specCanvas.width, h = specCanvas.height;
    specCtx.clearRect(0, 0, w, h);
    var bars = 36;
    for (var i = 0; i < bars; i++) {
      var v = freqData ? freqData[Math.floor(i * 2.2)] / 255 : 0;
      var bh = Math.max(2, v * h);
      specCtx.fillStyle = "rgba(214, 178, 124, " + (0.35 + v * 0.65).toFixed(2) + ")";
      specCtx.fillRect(i * (w / bars), h - bh, w / bars - 2, bh);
    }
    var db = freqData ? Math.round(42 + (low * 0.5 + mid * 0.35 + high * 0.15) * 52) : 42;
    var hz = freqData ? Math.round(60 + mid * 880 + high * 2600) : 60;
    dbText.textContent = db + " dB(A)";
    hzText.textContent = "60–" + hz + " Hz";
  }

  function drawWaveform() {
    var w = waveCanvas.width, h = waveCanvas.height;
    waveCtx.clearRect(0, 0, w, h);
    waveCtx.strokeStyle = "rgba(214, 178, 124, 0.75)";
    waveCtx.lineWidth = 1.4;
    waveCtx.beginPath();
    for (var x = 0; x < w; x += 3) {
      var idx = Math.floor(x / w * (timeData ? timeData.length : 1));
      var v = timeData ? (timeData[idx] - 128) / 128 : Math.sin(x * 0.02 + state.phase) * 0.06;
      var y = h / 2 + v * h * 0.42;
      if (x === 0) waveCtx.moveTo(x, y); else waveCtx.lineTo(x, y);
    }
    waveCtx.stroke();
  }

  function setLed(text) { if (text) modeText.textContent = text; }

  /* ---------- 交互绑定 ---------- */
  function hitParticle(clientX, clientY) {
    var rect = field.getBoundingClientRect();
    var nx = (clientX - rect.left) / rect.width;
    var ny = (clientY - rect.top) / rect.height;
    var best = null, bestD = 0.035;
    for (var i = 0; i < state.particles.length; i++) {
      var p = state.particles[i];
      var d = Math.hypot(p.nx - nx, p.ny - ny);
      if (d < bestD) { bestD = d; best = p; }
    }
    if (best) {
      best.energy = 1;
      playMaterial(best.material, best.ny, 0.85);
    } else {
      // 空白处按最近高度取音
      playMaterial("arch", ny, 0.45);
    }
  }

  var dragging = false;
  field.addEventListener("pointerdown", function (e) {
    ensureAudio();
    dragging = true;
    hitParticle(e.clientX, e.clientY);
  });
  field.addEventListener("pointermove", function (e) {
    if (dragging) hitParticle(e.clientX, e.clientY);
  });
  window.addEventListener("pointerup", function () { dragging = false; });

  document.querySelector(".pressure-zone").addEventListener("click", function (e) {
    if (state.pressureActive) return;
    triggerSoundscape(e.clientX, e.clientY);
  });

  document.querySelectorAll(".read-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".read-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.reading = btn.dataset.reading;
      setLed("读法 · " + btn.dataset.label);
    });
  });
  document.getElementById("bpm").addEventListener("input", function (e) {
    state.bpm = +e.target.value;
    document.getElementById("bpmVal").textContent = state.bpm + " BPM";
  });
  document.getElementById("density").addEventListener("input", function (e) {
    state.density = +e.target.value;
    document.getElementById("densityVal").textContent = state.density;
  });
  var scoreBtn = document.getElementById("scoreToggle");
  function setScoring(on) {
    if (on) ensureAudio();
    state.scoring = !!on;
    scoreBtn.classList.toggle("active", state.scoring);
    scoreBtn.textContent = state.scoring ? "暂停读谱" : "开始读谱";
    statusLed.classList.toggle("live", state.scoring || state.pressureActive);
    statusText.textContent = state.scoring ? "建筑读谱进行中" : "触碰沙地触发原声 · 点击建筑演奏";
    setLed(state.scoring ? "READING · " + state.reading.toUpperCase() : "READY");
  }
  scoreBtn.addEventListener("click", function () { setScoring(!state.scoring); });

  var trackBox = document.getElementById("trackList");
  MATERIALS.forEach(function (m) {
    var b = document.createElement("button");
    b.className = "track on";
    b.innerHTML = '<span class="dot"></span>' + m.zh + ' · ' + m.inst;
    b.addEventListener("click", function () {
      state.enabled[m.id] = !state.enabled[m.id];
      b.classList.toggle("on", state.enabled[m.id]);
    });
    trackBox.appendChild(b);
  });

  document.querySelectorAll(".src-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".src-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.source = btn.dataset.src;
      sampleSource(state.source);
      setLed("源图 · " + btn.textContent);
    });
  });
  document.querySelectorAll(".dim-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      document.querySelectorAll(".dim-btn").forEach(function (b) { b.classList.remove("active"); });
      btn.classList.add("active");
      state.dimension = btn.dataset.dim;
      setLed("情绪维度 · " + DIMENSIONS[state.dimension].zh);
    });
  });

  /* ---------- 录制与导出：合成完整音画 + 多级格式回退 + 页面内预览与下载 ---------- */
  var REC_W = 1280, REC_H = 720;
  var recCanvas = document.createElement("canvas");
  recCanvas.width = REC_W; recCanvas.height = REC_H;
  var recCtx = recCanvas.getContext("2d");

  var recState = {
    active: false, startedAt: 0, timer: null,
    chunks: [], recorder: null, stream: null,
    pcmL: [], pcmR: [], pcmNode: null, silentGain: null,
    frames: [], frameAt: 0, fps: 12,
    urls: []
  };
  var VIDEO_MIMES = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm;codecs=vp8",
    "video/webm",
    "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
    "video/mp4"
  ];

  function pickVideoMime() {
    if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
    for (var i = 0; i < VIDEO_MIMES.length; i++) {
      if (MediaRecorder.isTypeSupported(VIDEO_MIMES[i])) return VIDEO_MIMES[i];
    }
    return "";
  }

  function drawRecordFrame() {
    var c = recCtx;
    c.fillStyle = "#0b0b0e";
    c.fillRect(0, 0, REC_W, REC_H);
    c.fillStyle = "#e6cfa4";
    c.font = '600 25px "Helvetica Neue", Arial, sans-serif';
    c.fillText("侨乡葵声塔 · 声景读谱", 36, 48);
    c.fillStyle = "#8a8070";
    c.font = '12px "Helvetica Neue", Arial, sans-serif';
    c.fillText("LISTEN TO THE TOWER / INTERACTIVE SOUNDSCAPE", 36, 70);

    var stageX = 36, stageY = 88, stageW = REC_W - 72, stageH = 468;
    var scale = Math.min(stageW / field.width, stageH / field.height);
    var dw = field.width * scale, dh = field.height * scale;
    c.drawImage(field, stageX + (stageW - dw) / 2, stageY + (stageH - dh) / 2, dw, dh);
    c.strokeStyle = "#3a342b";
    c.lineWidth = 1;
    c.strokeRect(stageX, stageY, stageW, stageH);

    c.fillStyle = "#c8a86e";
    c.font = '13px "Helvetica Neue", Arial, sans-serif';
    c.fillText("FSR402 → ARDUINO NANO → DFPLAYER MINI → 8Ω   ·   " + modeText.textContent, stageX, 582);
    c.fillStyle = "#8a8070";
    c.font = '12px "Helvetica Neue", Arial, sans-serif';
    c.fillText(statusText.textContent, stageX, 606);

    c.drawImage(specCanvas, stageX, 622, 260, 64);
    c.drawImage(waveCanvas, stageX + 276, 622, stageW - 276, 64);
    c.fillStyle = "#c8a86e";
    c.font = '12px "Helvetica Neue", Arial, sans-serif';
    c.fillText(dbText.textContent + "   " + hzText.textContent + "   ·   粒子 " +
      document.getElementById("particleCount").textContent + "   ·   " +
      DIMENSIONS[state.dimension].zh + "   ·   " + state.reading.toUpperCase(), stageX, 708);

    // 同步抽帧供服务端合成通用 MP4（微信 / iOS 不支持前端 Blob 下载）
    var now = Date.now();
    if (recState.active && now - recState.frameAt >= 1000 / recState.fps) {
      recState.frameAt = now;
      if (recState.frames.length < 720) {
        recState.frames.push(recCanvas.toDataURL("image/jpeg", 0.72).split(",")[1]);
      }
    }
  }

  function startPcmCapture() {
    if (!audio || !analyser || !audio.createScriptProcessor) return;
    recState.pcmL = []; recState.pcmR = [];
    var proc = audio.createScriptProcessor(4096, 2, 2);
    var silent = audio.createGain();
    silent.gain.value = 0;
    proc.onaudioprocess = function (e) {
      if (!recState.active) return;
      var ch0 = e.inputBuffer.getChannelData(0);
      var ch1 = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : ch0;
      recState.pcmL.push(new Float32Array(ch0));
      recState.pcmR.push(new Float32Array(ch1));
    };
    analyser.connect(proc);
    proc.connect(silent);
    silent.connect(audio.destination);
    recState.pcmNode = proc; recState.silentGain = silent;
  }

  function stopPcmCapture() {
    try { analyser.disconnect(recState.pcmNode); } catch (e) {}
    try { if (recState.pcmNode) recState.pcmNode.disconnect(); } catch (e) {}
    try { if (recState.silentGain) recState.silentGain.disconnect(); } catch (e) {}
    recState.pcmNode = null; recState.silentGain = null;
  }

  function encodeWav() {
    var L = recState.pcmL, R = recState.pcmR;
    var total = 0;
    for (var k = 0; k < L.length; k++) total += L[k].length;
    if (!total || !audio) return null;
    var buf = new ArrayBuffer(44 + total * 4);
    var v = new DataView(buf);
    function writeStr(off, str) {
      for (var i = 0; i < str.length; i++) v.setUint8(off + i, str.charCodeAt(i));
    }
    writeStr(0, "RIFF"); v.setUint32(4, 36 + total * 4, true); writeStr(8, "WAVE");
    writeStr(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
    v.setUint16(22, 2, true); v.setUint32(24, audio.sampleRate, true);
    v.setUint32(28, audio.sampleRate * 4, true); v.setUint16(32, 4, true);
    v.setUint16(34, 16, true); writeStr(36, "data"); v.setUint32(40, total * 4, true);
    var off = 44;
    for (var a = 0; a < L.length; a++) {
      var lch = L[a], rch = R[a] || lch;
      for (var i = 0; i < lch.length; i++) {
        var l = Math.max(-1, Math.min(1, lch[i]));
        var r = Math.max(-1, Math.min(1, rch[i]));
        v.setInt16(off, l < 0 ? l * 0x8000 : l * 0x7FFF, true); off += 2;
        v.setInt16(off, r < 0 ? r * 0x8000 : r * 0x7FFF, true); off += 2;
      }
    }
    return new Blob([buf], { type: "audio/wav" });
  }

  function fmtDur(sec) {
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return (m < 10 ? "0" : "") + m + ":" + (s < 10 ? "0" : "") + s;
  }
  function fmtSize(bytes) {
    return bytes > 1048576 ? (bytes / 1048576).toFixed(2) + " MB" :
      (bytes / 1024).toFixed(0) + " KB";
  }

  function showExportPanel(videoBlob, wavBlob, mime, duration, short) {
    var panel = document.getElementById("exportPanel");
    var preview = document.getElementById("exportPreview");
    var actions = document.getElementById("exportActions");
    var info = document.getElementById("exportInfo");
    preview.innerHTML = "";
    actions.innerHTML = "";
    recState.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    recState.urls = [];

    function addButton(blob, label, filename) {
      if (!blob) return;
      var url = URL.createObjectURL(blob);
      recState.urls.push(url);
      var a = document.createElement("a");
      a.className = "dl-btn";
      a.href = url;
      a.download = filename;
      a.textContent = label + "（" + fmtSize(blob.size) + "）";
      actions.appendChild(a);
    }

    var base = "侨乡葵声塔-声景读谱-" + new Date().toISOString().slice(0, 10);
    if (videoBlob) {
      var vurl = URL.createObjectURL(videoBlob);
      recState.urls.push(vurl);
      var video = document.createElement("video");
      video.controls = true; video.playsInline = true; video.src = vurl;
      preview.appendChild(video);
      var ext = mime.indexOf("mp4") >= 0 ? "mp4" : "webm";
      addButton(videoBlob, "下载音画视频 (" + ext.toUpperCase() + ")", base + "." + ext);
      info.textContent = "音画同步录制完成 · 时长 " + fmtDur(duration) +
        " · 视频格式 " + ext.toUpperCase() + " · 含实时合成音轨";
    } else {
      info.textContent = short
        ? "录制时间过短，未生成完整视频，已为你导出音频（WAV）。时长 " + fmtDur(duration)
        : "当前浏览器不支持视频录制，已为你导出完整音轨（WAV）。时长 " + fmtDur(duration);
    }
    if (wavBlob) addButton(wavBlob, "下载通用音频 (WAV)", base + ".wav");
    panel.hidden = false;
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setLed("EXPORT READY · 可在下方预览与下载");
  }

  function finishExport(chunks, mime, wavBlob, duration) {
    var videoBlob = null;
    if (chunks && chunks.length) {
      var vm = mime || "video/webm";
      videoBlob = new Blob(chunks, { type: vm });
      if (videoBlob.size < 1024) videoBlob = null;
    }
    showExportPanel(videoBlob, wavBlob, mime || "", duration, !!(!videoBlob && chunks && chunks.length));
    // 尝试触发一次自动下载；移动端或内嵌预览被拦截时，结果面板仍提供显式下载按钮
    if (videoBlob) {
      var first = document.querySelector("#exportActions .dl-btn");
      if (first) first.click();
    }
  }

  function sendToServer(frames, wavBlob, duration) {
    return new Promise(function (resolve, reject) {
      if (!frames.length || !wavBlob) { reject(new Error("no capture")); return; }
      var reader = new FileReader();
      reader.onload = function () {
        fetch("/api/export", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            frames: frames,
            wav: String(reader.result).split(",")[1],
            fps: recState.fps,
            duration: duration
          })
        }).then(function (r) {
          return r.json().then(function (j) {
            if (!r.ok) throw new Error(j.error || "server error");
            return j;
          });
        }).then(resolve).catch(reject);
      };
      reader.onerror = reject;
      reader.readAsDataURL(wavBlob);
    });
  }

  function showServerExport(res, duration) {
    var panel = document.getElementById("exportPanel");
    var preview = document.getElementById("exportPreview");
    var actions = document.getElementById("exportActions");
    var info = document.getElementById("exportInfo");
    preview.innerHTML = ""; actions.innerHTML = "";
    recState.urls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    recState.urls = [];
    var video = document.createElement("video");
    video.controls = true; video.playsInline = true;
    video.setAttribute("playsinline", "");
    video.src = res.mp4;
    preview.appendChild(video);
    function addLink(href, label) {
      var a = document.createElement("a");
      a.className = "dl-btn";
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = label;
      actions.appendChild(a);
    }
    addLink(res.download, "打开 / 保存 MP4 视频（" + fmtSize(res.size) + "）");
    addLink(res.mp4, "新窗口播放 MP4");
    addLink(res.wav, "下载通用音频 WAV");
    info.textContent = "音画同步录制完成 · 时长 " + fmtDur(duration) +
      " · 已合成通用 MP4（H.264 + AAC，微信与手机可直接播放和保存）";
    panel.hidden = false;
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setLed("EXPORT READY · MP4");
  }

  function resolveExport(chunks, mime, wavBlob, duration) {
    var frames = recState.frames.slice();
    if (/^https?:$/.test(location.protocol) && frames.length > 1 && wavBlob) {
      var panel = document.getElementById("exportPanel");
      document.getElementById("exportPreview").innerHTML = "";
      document.getElementById("exportActions").innerHTML = "";
      document.getElementById("exportInfo").textContent = "正在服务端合成通用 MP4（H.264 + AAC），请稍候…";
      panel.hidden = false;
      statusText.textContent = "正在合成通用 MP4…";
      sendToServer(frames, wavBlob, duration).then(function (res) {
        statusText.textContent = "建筑读谱进行中";
        showServerExport(res, duration);
      }).catch(function () {
        statusText.textContent = "建筑读谱进行中";
        finishExport(chunks, mime, wavBlob, duration);
      });
    } else {
      finishExport(chunks, mime, wavBlob, duration);
    }
  }

  var recBtn = document.getElementById("recBtn");
  recBtn.addEventListener("click", function () {
    if (recState.active) {
      recState.active = false;
      clearInterval(recState.timer);
      stopPcmCapture();
      recBtn.classList.remove("active");
      recBtn.textContent = "录制导出";
      var duration = (Date.now() - recState.startedAt) / 1000;
      var wavBlob = encodeWav();
      if (recState.recorder && recState.recorder.state !== "inactive") {
        var rec = recState.recorder;
        rec.onstop = function () {
          resolveExport(recState.chunks, rec.mimeType || "", wavBlob, duration);
          if (recState.stream) recState.stream.getTracks().forEach(function (t) { t.stop(); });
          recState.stream = null; recState.recorder = null;
        };
        rec.stop();
      } else {
        resolveExport([], "", wavBlob, duration);
      }
      return;
    }

    ensureAudio();
    setScoring(true); // 录制即自动开始读谱，避免导出静音
    recState.active = true;
    recState.startedAt = Date.now();
    recState.chunks = [];
    recState.frames = [];
    recState.frameAt = 0;
    startPcmCapture();

    var mime = pickVideoMime();
    if (typeof recCanvas.captureStream === "function" && mime) {
      var stream = recCanvas.captureStream(30);
      if (mediaDest && mediaDest.stream) {
        mediaDest.stream.getAudioTracks().forEach(function (t) { stream.addTrack(t); });
      }
      recState.stream = stream;
      try {
        var rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2500000 });
        rec.ondataavailable = function (e) { if (e.data && e.data.size) recState.chunks.push(e.data); };
        rec.start(250);
        recState.recorder = rec;
      } catch (err) {
        recState.recorder = null;
      }
    }
    recBtn.classList.add("active");
    recBtn.textContent = "● 录制 00:00";
    setLed("RECORDING · 音画同步采集中");
    statusText.textContent = "录制中 · 再次点击停止并导出";
    recState.timer = setInterval(function () {
      var sec = (Date.now() - recState.startedAt) / 1000;
      recBtn.textContent = "● 录制 " + fmtDur(sec);
      if (sec >= 60) recBtn.click();
    }, 250);
  });

  var exportClose = document.getElementById("exportClose");
  if (exportClose) {
    exportClose.addEventListener("click", function () {
      document.getElementById("exportPanel").hidden = true;
      setLed("READY");
    });
  }

  window.addEventListener("resize", resize);
  resize();
  sampleSource(state.source);
  requestAnimationFrame(render);
})();
